import { QueryClient } from '@tanstack/react-query';

/**
 * 查询缓存寿命（gcTime）：最后一个观察者卸载后数据保留多久。
 *
 * 列表类查询把它**同时**用作 `staleTime`，让新鲜期与缓存寿命等长：「缓存还在但已过期」
 * 的窗口因此不存在——要么直接复用，要么缓存已被回收、回访只取第一页。两者不一致时
 * （如新鲜期 3 分钟 / 寿命 5 分钟）那两分钟里无限查询会把已加载分页按游标串行重取
 * 一遍，用户看到的是「回到列表先空一下，再逐页补齐」。
 */
export const QUERY_GC_TIME = 5 * 60 * 1000;

/**
 * 全局 QueryClient 默认配置。
 *
 * 默认策略是「挂载即取新」：`staleTime: 0` 让数据一挂载就视为过期，`gcTime` 让查询
 * 在没人观察时回收；列表类查询自行声明与 `QUERY_GC_TIME` 等长的新鲜期。
 * - queries.retry=1：网络抖动重试一次，避免瞬时失败直接报错
 * - refetchOnWindowFocus=false：切回窗口不强制刷新，避免打扰（默认值就是 true，必须显式关）
 * - mutations.retry=false：写操作不自动重试，防止重复提交（如注册/发送）
 */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      staleTime: 0,
      gcTime: QUERY_GC_TIME,
      refetchOnWindowFocus: false,
    },
    mutations: {
      retry: false,
    },
  },
});
