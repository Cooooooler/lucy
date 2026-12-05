import { describe, expectTypeOf, it } from 'vitest';
import type {
  AiStreamEvent,
  ApiResponse,
  components,
  CursorPageResult,
  ErrorCodeValue,
  PageQuery,
  PageResult,
} from '../src/index.js';

/**
 * 契约的**类型级**断言。
 *
 * 为什么需要它：这些形状漂移在运行期完全看不出来——后端改了 DTO，openapi.ts 重新生成，
 * 消费方照样编译通过（只是少了个字段或被放宽成可选），直到某个页面读到 undefined 才暴露。
 * 类型测试把「出网形状」钉在类型层：改错就该在 `pnpm test` 里红。
 *
 * 只断对外形状与负向约束（不得泄漏的字段），不重复 tsc 已能保证的东西。
 */
describe('共享响应信封', () => {
  it('ApiResponse 是 {code,message,data} 三段式', () => {
    expectTypeOf<ApiResponse<{ id: string }>>().toEqualTypeOf<{
      code: number;
      message: string;
      data: { id: string };
    }>();
  });

  it('不显式传泛型时 data 是 unknown 而不是 any', () => {
    expectTypeOf<ApiResponse['data']>().toEqualTypeOf<unknown>();
  });
});

describe('分页契约', () => {
  it('PageQuery 只有 page/pageSize', () => {
    expectTypeOf<PageQuery>().toEqualTypeOf<{
      page: number;
      pageSize: number;
    }>();
  });

  it('PageResult 是 list + total + page + pageSize（offset 分页）', () => {
    expectTypeOf<PageResult<{ id: 1 }>>().toEqualTypeOf<{
      list: { id: 1 }[];
      total: number;
      page: number;
      pageSize: number;
    }>();
  });

  it('CursorPageResult 只有 list + nextCursor，末页为 null（不暴露 total）', () => {
    expectTypeOf<CursorPageResult<string>>().toEqualTypeOf<{
      list: string[];
      nextCursor: string | null;
    }>();
  });
});

describe('错误码', () => {
  it('OK 是字面量 0（前端据此判定业务成功）', () => {
    type OkIsZero = 0 extends ErrorCodeValue ? true : false;
    expectTypeOf<OkIsZero>().toEqualTypeOf<true>();
  });

  it('ErrorCodeValue 收敛为数字，不会退化成 string', () => {
    type AllNumeric = ErrorCodeValue extends number ? true : false;
    expectTypeOf<AllNumeric>().toEqualTypeOf<true>();
  });
});

describe('SSE 事件联合', () => {
  it('按 type 收窄后各自拿到自己的 data 形状', () => {
    const event = {} as AiStreamEvent;

    if (event.type === 'delta') {
      expectTypeOf(event.role).toEqualTypeOf<'ai'>();
      expectTypeOf(event.data.content).toEqualTypeOf<string | undefined>();
      expectTypeOf(event.data.thinking).toEqualTypeOf<string | undefined>();
    } else if (event.type === 'done') {
      expectTypeOf(event.data.finish_reason).toEqualTypeOf<'stop' | 'length'>();
      expectTypeOf(event.data.truncated).toEqualTypeOf<boolean | undefined>();
    } else {
      expectTypeOf(event.data.code).toEqualTypeOf<number>();
      expectTypeOf(event.data.message).toEqualTypeOf<string>();
    }
  });
});

describe('出网契约不得泄漏内部字段', () => {
  it('UserListItemDto 不含 passwordHash', () => {
    type Leaks =
      'passwordHash' extends keyof components['schemas']['UserListItemDto']
        ? true
        : false;
    expectTypeOf<Leaks>().toEqualTypeOf<false>();
  });

  it('ConversationItemDto（列表项）不含 userId', () => {
    type Leaks =
      'userId' extends keyof components['schemas']['ConversationItemDto']
        ? true
        : false;
    expectTypeOf<Leaks>().toEqualTypeOf<false>();
  });

  it('ConversationDetailDto 带 messages（详情与列表项刻意分开）', () => {
    type HasMessages =
      'messages' extends keyof components['schemas']['ConversationDetailDto']
        ? true
        : false;
    expectTypeOf<HasMessages>().toEqualTypeOf<true>();
  });

  it('KnowledgeDocumentListItemDto 不含解析全文 content（列表做列投影）', () => {
    type Leaks =
      'content' extends keyof components['schemas']['KnowledgeDocumentListItemDto']
        ? true
        : false;
    expectTypeOf<Leaks>().toEqualTypeOf<false>();
  });
});
