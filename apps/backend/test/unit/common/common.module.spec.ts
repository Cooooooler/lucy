import { CommonModule } from '@/common/common.module.js';
import { ApiResponseInterceptor } from '@/common/interceptors/api-response.interceptor.js';
import { TimeoutInterceptor } from '@/common/interceptors/timeout.interceptor.js';
import { ClassSerializerInterceptor } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ClsModule } from 'nestjs-cls';

/**
 * 只钉「顺序」这类无法由 e2e 反推的契约：拦截器链顺序错了，
 * 信封会套在错误的层级上，e2e 也只会看到形状异常而说不出原因。
 * 「某某 provider 有没有被注册」属于框架装配自证，不在此测。
 */
describe('CommonModule 拦截器链', () => {
  const providersOf = () =>
    (Reflect.getMetadata('providers', CommonModule) ?? []) as Array<{
      provide?: unknown;
      useClass?: unknown;
    }>;

  it('全局注册信封/序列化/超时拦截器，且顺序固定', () => {
    const interceptorClasses = providersOf()
      .filter((p) => p.provide === APP_INTERCEPTOR)
      .map((p) => p.useClass);
    // 顺序即拦截器链顺序：后注册者的响应 map 先执行，
    // 因此序列化必须排在 ApiResponseInterceptor 之后，否则它看到的已是 {code,message,data} 信封；
    // TimeoutInterceptor 排在最后，超时作用于未包信封的处理器结果。
    expect(interceptorClasses).toEqual([
      ApiResponseInterceptor,
      ClassSerializerInterceptor,
      TimeoutInterceptor,
    ]);
  });

  it('导入 ClsModule（请求上下文）', () => {
    const imports = (Reflect.getMetadata('imports', CommonModule) ??
      []) as Array<{ module?: unknown }>;
    expect(imports.some((m) => m?.module === ClsModule)).toBe(true);
  });

  it('不**直接**注册 APP_GUARD：按用户分桶的限流守卫必须晚于 JwtAuthGuard，注册点在 RateLimitModule', () => {
    // 这里只断言「providers 里没有 APP_GUARD」。CommonModule 的 imports 里确实有一个限流模块
    // （认证前的 IP 闸门 IpBurstRateLimitModule，它本来就该早于认证），两层的相对顺序见
    // test/unit/common/rate-limit.spec.ts。
    // 为什么按用户那层不能放这里：它读认证后写入的身份，而全局守卫顺序 = 模块扫描顺序，
    // CommonModule 被 AuthModule 等广泛导入，放在这里会随别人的导入顺序悄悄提前。
    expect(providersOf().some((p) => p.provide === APP_GUARD)).toBe(false);
  });
});
