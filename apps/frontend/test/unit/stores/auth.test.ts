import { queryClient } from '@/queryClient';
import {
  applyTokens,
  authStore,
  handleSessionExpired,
  isLoggedInStore,
  login,
  logout,
  registerSessionExpired,
} from '@/stores/auth';
import { readScrollOffset, writeScrollOffset } from '@coool/react-view-state';
import { makeUser } from '@test/support/fixtures';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const user = makeUser();

// 与 knowledgeKeys.baseList 同形：前缀 + 过滤参数，且带 3 分钟 staleTime
const knowledgeListKey = ['knowledge', 'bases', 'list', { limit: 20 }];

describe('authStore', () => {
  beforeEach(() => {
    logout();
    registerSessionExpired(() => {});
  });

  it('初始状态为空且未登录', () => {
    expect(authStore.get()).toEqual({ user: null, accessToken: null });
    expect(isLoggedInStore.get()).toBe(false);
  });

  it('login 写入用户并标记已登录，不带令牌', () => {
    login(user);
    expect(authStore.get()).toEqual({ user, accessToken: null });
    expect(isLoggedInStore.get()).toBe(true);
  });

  it('applyTokens 写入短效 token 并保留用户', () => {
    login(user);
    applyTokens('at-new');
    expect(authStore.get()).toEqual({ user, accessToken: 'at-new' });
  });

  it('logout 清空会话并恢复未登录', () => {
    login(user);
    applyTokens('at');
    logout();
    expect(authStore.get()).toEqual({ user: null, accessToken: null });
    expect(isLoggedInStore.get()).toBe(false);
  });

  it('logout 一并清空滚动位置记忆（避免下一个账号读到上一个账号的位置）', () => {
    writeScrollOffset('knowledge-list', 480);
    logout();
    expect(readScrollOffset('knowledge-list')).toBe(0);
  });

  it('logout 一并清空服务端查询缓存（避免下一个账号读到上一个账号的数据）', () => {
    login(user);
    queryClient.setQueryData(knowledgeListKey, { pages: [], pageParams: [] });
    logout();
    expect(queryClient.getQueryData(knowledgeListKey)).toBeUndefined();
    expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
  });

  it('默认会话过期回调为空操作', () => {
    login(user);
    expect(() => handleSessionExpired()).not.toThrow();
    expect(authStore.get().accessToken).toBeNull();
  });

  it('handleSessionExpired 调用已注册回调并清空会话', () => {
    const handler = vi.fn();
    registerSessionExpired(handler);
    login(user);
    handleSessionExpired();
    expect(handler).toHaveBeenCalledTimes(1);
    expect(authStore.get().user).toBeNull();
  });
});
