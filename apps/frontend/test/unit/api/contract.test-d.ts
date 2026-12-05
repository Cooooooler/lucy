import type {
  Conversation,
  ConversationItem,
  LoginRequest,
  LoginResult,
  User,
} from '@/api/types';
import type { components } from '@lucy/shared';
import { describe, expectTypeOf, it } from 'vitest';

/**
 * 前端契约别名的类型级断言。
 *
 * 别名层是「生成的契约」与「页面代码」之间唯一的解释器：把 User 重新指回实体、
 * 或让列表项复用详情契约，都能编译通过却把 passwordHash / userId 带进前端类型。
 * 这里把「哪个别名对应哪个 DTO」钉死。
 */
describe('前端契约别名', () => {
  it('别名指向的 DTO 就是约定的那一个', () => {
    expectTypeOf<User>().toEqualTypeOf<
      components['schemas']['UserListItemDto']
    >();
    expectTypeOf<LoginRequest>().toEqualTypeOf<
      components['schemas']['LoginDto']
    >();
    expectTypeOf<LoginResult>().toEqualTypeOf<
      components['schemas']['LoginResultDto']
    >();
    expectTypeOf<Conversation>().toEqualTypeOf<
      components['schemas']['ConversationDetailDto']
    >();
    expectTypeOf<ConversationItem>().toEqualTypeOf<
      components['schemas']['ConversationItemDto']
    >();
  });

  it('User 没有指回实体（否则 passwordHash 会进前端类型）', () => {
    type Leaks = 'passwordHash' extends keyof User ? true : false;
    expectTypeOf<Leaks>().toEqualTypeOf<false>();
  });

  it('会话列表项与详情契约保持分离：列表项不带 userId', () => {
    type Leaks = 'userId' extends keyof ConversationItem ? true : false;
    expectTypeOf<Leaks>().toEqualTypeOf<false>();
  });
});
