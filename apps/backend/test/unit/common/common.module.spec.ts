import { CommonModule } from '@/common/common.module.js';
import { ApiResponseInterceptor } from '@/common/interceptors/api-response.interceptor.js';
import { TimeoutInterceptor } from '@/common/interceptors/timeout.interceptor.js';
import { ClassSerializerInterceptor } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ThrottlerGuard } from '@nestjs/throttler';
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

  it('注册全局限流 ThrottlerGuard（APP_GUARD）', () => {
    expect(providersOf()).toContainEqual({
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    });
  });
});
