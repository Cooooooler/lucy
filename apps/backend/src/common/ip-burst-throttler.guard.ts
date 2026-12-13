import { Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  ThrottlerGuard,
  type ThrottlerModuleOptions,
  type ThrottlerStorage,
} from '@nestjs/throttler';
import { RATE_LIMIT_MESSAGE } from './messages.js';

/**
 * 认证前那层的 storage 私有 token：不复用 `ThrottlerStorage`（`ThrottlerModule` 带 @Global，
 * 同一个 token 全局已有一份，两处同名 provider 的优先级取决于实例化时机，注入来源不可预测）。
 */
export const IP_BURST_STORAGE = Symbol('IP_BURST_STORAGE');

/**
 * 认证前的粗粒度 IP 闸门：只按 IP，600 次/分钟/处理器（不含任何身份维度）。
 *
 * 为什么需要它：按用户分桶的那层必须排在认证守卫之后（要读认证后写入 CLS 的身份），
 * 于是「认证失败 / 越权」的请求到不了那一层——没有这层时，用无效 token 洪泛已保护路由
 * 完全不受限。这一层用独立命名限流器 `ip`：`@Throttle({ default: … })` 只覆盖 `default`，
 * 各端点的细配额仍只属于按用户那层，两层不会互相顶掉（否则同一 IP 上的用户又会共享配额）。
 *
 * 自建 storage（按私有 token 注册 ThrottlerStorageService）而不是 import ThrottlerModule.forRoot：
 * 那个模块带 @Global，第二份 forRoot 会与按用户那层抢同一份 THROTTLER_OPTIONS/Storage——
 * 实测两层共用配置后，IP 层被 100 次/分钟的默认配额接管，连不同用户都互相挤占。
 */
const BURST_OPTIONS: ThrottlerModuleOptions = {
  // 600 次/分钟/处理器/IP（ThrottlerGuard 的计数键含「类-方法」维度，所以不是全局 600）。
  // 刻意比原先的全局 100 次/分钟/处理器宽 6 倍：同一 IP 之后可能有 NAT / 反代下的多个用户，
  // 收紧到这个数量级又会退化成「同 IP 互相挤占」（issue #165 的原始现象）；细配额由按用户
  // 那层负责，这一层只要洪泛有上界。探针等 @SkipThrottle 标注的处理器不进这一层。
  throttlers: [{ name: 'ip', ttl: 60_000, limit: 600 }],
  // 客户端看到的配额来自按用户那层；这一层只做洪泛兜底，不回 X-RateLimit 头，
  // 否则同一个响应里会出现两组相互矛盾的配额头
  setHeaders: false,
  errorMessage: RATE_LIMIT_MESSAGE,
};

@Injectable()
export class IpBurstThrottlerGuard extends ThrottlerGuard {
  // @Inject 两个都要写：ThrottlerGuard 用 @Inject(THROTTLER_OPTIONS / ThrottlerStorage) 标注了
  // 自己的形参，而装饰器元数据在原型链上可见（Reflect.getMetadata 会向上找），基类的 token 会落到
  // 子类**同下标**的形参上（index 0 被当成 THROTTLER_OPTIONS，DI 直接失败）。实测过「只标 storage、
  // 让 Reflector 走类型元数据」的写法：整套 e2e 立刻全红（守卫拿不到 Reflector），所以这里不省。
  constructor(
    @Inject(Reflector) reflector: Reflector,
    @Inject(IP_BURST_STORAGE) storage: ThrottlerStorage,
  ) {
    super(BURST_OPTIONS, storage, reflector);
  }
}
