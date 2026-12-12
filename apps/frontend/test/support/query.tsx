import { queryClient } from '@/queryClient';
import {
  QueryClient,
  QueryClientProvider,
  type QueryKey,
} from '@tanstack/react-query';
import type { ReactNode } from 'react';

/**
 * 测试用 QueryClient：沿用应用的真实默认配置，只把 retry 关掉（避免失败用例等待退避而超时）。
 *
 * 必须沿用真实默认而不是留空：hook 里没声明、靠全局默认继承的那部分配置（`gcTime`、
 * `refetchOnWindowFocus`、`staleTime`）只有在测试 client 也带上时才存在，否则从缓存里读到的
 * 是库默认值——断言会「碰巧」通过，却完全没验证到应用的配置。
 */
export function createTestQueryClient(): QueryClient {
  const defaults = queryClient.getDefaultOptions();
  return new QueryClient({
    defaultOptions: {
      ...defaults,
      queries: { ...defaults.queries, retry: false },
      mutations: { ...defaults.mutations, retry: false },
    },
  });
}

/**
 * 读出某条查询在缓存里的实际策略（`staleTime` / `gcTime`）。
 *
 * `Query.options` 的公开类型不含这两项，但运行时由 observer 选项合并而来；要断言缓存
 * 策略只能从这里读。查询不在缓存里时返回空对象（断言会因此失败，不会因为两侧都是
 * undefined 而误绿）。
 */
export function readCachePolicy(
  client: QueryClient,
  queryKey: QueryKey,
): { staleTime?: number; gcTime?: number } {
  return (client.getQueryCache().find({ queryKey })?.options ?? {}) as {
    staleTime?: number;
    gcTime?: number;
  };
}

/**
 * 以 QueryClientProvider 包裹 children 的 wrapper，供 `renderHook` 的 `wrapper` 选项使用。
 *
 * 需要注入预置缓存的用例传自己的 client，否则每次拿一个全新的测试 client。
 */
export function createQueryWrapper(client = createTestQueryClient()) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}
