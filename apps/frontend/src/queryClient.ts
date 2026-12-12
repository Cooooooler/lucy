import { QueryClient } from '@tanstack/react-query';

/** 查询缓存寿命（gcTime）：最后一个观察者卸载后数据保留多久。 */
export const QUERY_GC_TIME = 5 * 60 * 1000;

/**
 * 列表类查询的新鲜期：缓存存活期内永不视为过期。
 *
 * 两条时钟是独立的——`staleTime` 从上次成功获取起算，`gcTime` 从最后一个观察者卸载起算
 * ——所以任何有限新鲜期都会留出一段「缓存还在但已过期」的窗口；那段时间里回访，
 * 无限查询会把已加载分页按游标串行重取一遍（`infiniteQueryBehavior` 的
 * `remainingPages = 已加载页数`），用户看到回到列表先空一下再逐页补齐。取无穷大后
 * 只剩两态：缓存新鲜（直接复用，不重取）或缓存已被回收（回访只取第一页）。
 *
 * 用 `Infinity` 而不是 `'static'`：后者会让 `Query.isStatic()` 为真，而
 * `queryClient.refetchQueries` 会跳过 static 查询，于是 `invalidateQueries` /
 * `resetQueries` 对挂载中的列表变成空操作（刷新按钮、创建后重取都会哑火）。
 * 有限的新鲜度不在 staleTime 上表达，改由失效（写操作 invalidate/reset）与
 * gcTime 回收承担。
 */
export const LIST_STALE_TIME = Number.POSITIVE_INFINITY;

/**
 * 全局 QueryClient 默认配置。
 *
 * 默认策略是「挂载即取新」：`staleTime: 0` 让数据一挂载就视为过期，`gcTime` 让查询
 * 在没人观察时回收；列表类查询另行声明 `LIST_STALE_TIME`，只继承这里的 `gcTime`。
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
