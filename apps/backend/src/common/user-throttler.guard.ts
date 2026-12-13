import { Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  ThrottlerGuard,
  getOptionsToken,
  getStorageToken,
  type ThrottlerModuleOptions,
  type ThrottlerStorage,
} from '@nestjs/throttler';
import type { Request } from 'express';
import { ClsService } from 'nestjs-cls';

/**
 * 限流分桶键：已登录按 userId，未登录回退 IP。
 *
 * 分桶键最终进 `generateKey` 的哈希（`类-方法-限流器名-tracker`），所以本方法只决定
 * 「谁和谁共享同一份配额」。身份来源有优先级：先 `req.user.userId`（passport 认证成功后
 * 写入的权威结果），再 CLS 的 `userId`（同一份身份在日志里的出口）。
 * 为什么不是只读 CLS：JwtAuthGuard 写 CLS 是尽力而为（`try/catch` + `isActive()` 判定），
 * 中间件没挂上或写入失败时，只读 CLS 会静默退回「按 IP 分桶」——反代后所有用户共享网关
 * 那一个 IP 的配额（issue #165 的原始现象），而且没有任何信号。已登录请求若仍按 IP 分桶，
 * 就是这条链断了。
 *
 * `u:` / `ip:` 前缀让两类键在哈希前就区分开：用户 ID 是字符串，理论上可能与某个 IP
 * 字面量相同，前缀把这种碰撞成本降为零。
 */
@Injectable()
export class UserThrottlerGuard extends ThrottlerGuard {
  // 前三个形参与基类同下标，必须显式给 token：前两个是 type-only 类型（metadata 里是两个 Object），
  // 能解析成功原本只靠基类 @Inject 元数据在原型链上恰好同下标；Reflector 同理会拿到基类 index 2
  // 的 token。基类调整形参顺序或数量就会错位，所以显式写明。
  constructor(
    @Inject(getOptionsToken()) options: ThrottlerModuleOptions,
    @Inject(getStorageToken()) storageService: ThrottlerStorage,
    @Inject(Reflector) reflector: Reflector,
    private readonly cls: ClsService,
  ) {
    super(options, storageService, reflector);
  }

  // 不用 async：分桶键全部同步可得（写 async 只会换来一条 require-await 告警）
  protected override getTracker(req: Request): Promise<string> {
    const userId = this.identityOf(req);
    // IP 取 `req.ip`：express 在 trust proxy 生效时已按真实客户端地址解析（见 main.ts）
    return Promise.resolve(userId ? `u:${userId}` : `ip:${req.ip ?? ''}`);
  }

  private identityOf(req: Request): string | null {
    // passport 把认证结果挂在 req.user 上（本守卫跑在 JwtAuthGuard 之后）
    const authenticated = (req as { user?: { userId?: unknown } }).user?.userId;
    if (typeof authenticated === 'string' && authenticated)
      return authenticated;
    if (!this.cls.isActive()) return null;
    const fromCls = this.cls.get<string | null>('userId');
    return typeof fromCls === 'string' && fromCls ? fromCls : null;
  }
}
