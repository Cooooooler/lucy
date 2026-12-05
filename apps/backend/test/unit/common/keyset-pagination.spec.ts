import { decodeCursor, encodeCursor } from '@/common/pagination/cursor.js';
import { KeysetPaginator } from '@/common/pagination/keyset-paginator.js';
import {
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
} from '@/common/pagination/pagination.constants.js';
import { BadRequestException } from '@nestjs/common';
import type { SelectQueryBuilder } from 'typeorm';

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';

const cursorOf = (payload: unknown) =>
  Buffer.from(JSON.stringify(payload)).toString('base64url');

describe('cursor', () => {
  it('编码后可无损解码时间戳、id 与排序键', () => {
    const ts = new Date('2026-01-02T03:04:05.678Z');
    const cursor = encodeCursor(ts, ID, 'updatedAt');
    const decoded = decodeCursor(cursor, 'updatedAt');
    expect(decoded.timestamp.toISOString()).toBe(ts.toISOString());
    expect(decoded.id).toBe(ID);
  });

  it('游标为 URL 安全字符', () => {
    const cursor = encodeCursor(
      new Date('2026-01-02T03:04:05.678Z'),
      ID,
      'createdAt',
    );
    expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it('合法 UUID 大小写均可通过', () => {
    const lower = cursorOf({
      t: '2026-01-01T00:00:00.000Z',
      i: ID,
      k: 'createdAt',
    });
    const upper = cursorOf({
      t: '2026-01-01T00:00:00.000Z',
      i: ID.toUpperCase(),
      k: 'createdAt',
    });
    expect(decodeCursor(lower, 'createdAt').id).toBe(ID);
    expect(decodeCursor(upper, 'createdAt').id).toBe(ID.toUpperCase());
  });

  it('排序键不匹配的游标抛 400（两个列表的游标不可互换）', () => {
    // 知识库/文档按 created_at 签出的游标拿到会话列表（updated_at）用：不拦就会拿错列
    // 做行比较，静默返回错误或空的页
    const byCreatedAt = encodeCursor(new Date(), ID, 'createdAt');
    expect(() => decodeCursor(byCreatedAt, 'updatedAt')).toThrow(
      BadRequestException,
    );
    expect(decodeCursor(byCreatedAt, 'createdAt').id).toBe(ID);
  });

  it('缺少排序键字段的旧游标抛 400', () => {
    const legacy = cursorOf({ t: '2026-01-01T00:00:00.000Z', i: ID });
    expect(() => decodeCursor(legacy, 'createdAt')).toThrow(
      BadRequestException,
    );
  });

  it('排序键取值非法抛 400', () => {
    const bad = cursorOf({ t: '2026-01-01T00:00:00.000Z', i: ID, k: 'name' });
    expect(() => decodeCursor(bad, 'createdAt')).toThrow(BadRequestException);
  });

  it('非法 base64/JSON 抛 400', () => {
    expect(() => decodeCursor('!!!not-base64!!!', 'createdAt')).toThrow(
      BadRequestException,
    );
    expect(() => decodeCursor('abc', 'createdAt')).toThrow(BadRequestException);
  });

  it('字段缺失或类型错误抛 400', () => {
    const missingId = cursorOf({
      t: '2026-01-01T00:00:00.000Z',
      k: 'createdAt',
    });
    const badTime = cursorOf({ t: 'not-a-date', i: ID, k: 'createdAt' });
    const emptyId = cursorOf({
      t: '2026-01-01T00:00:00.000Z',
      i: '',
      k: 'createdAt',
    });
    const notObject = cursorOf('str');
    expect(() => decodeCursor(missingId, 'createdAt')).toThrow(
      BadRequestException,
    );
    expect(() => decodeCursor(badTime, 'createdAt')).toThrow(
      BadRequestException,
    );
    expect(() => decodeCursor(emptyId, 'createdAt')).toThrow(
      BadRequestException,
    );
    expect(() => decodeCursor(notObject, 'createdAt')).toThrow(
      BadRequestException,
    );
  });

  it('id 非 UUID 抛 400（伪造游标不该变成 500）', () => {
    // 非 UUID 的 id 一旦进入 SQL，Postgres 会在 `uuid = character varying` 比较时报 22P02
    const notUuid = cursorOf({
      t: '2026-01-01T00:00:00.000Z',
      i: 'abc',
      k: 'createdAt',
    });
    const truncated = cursorOf({
      t: '2026-01-01T00:00:00.000Z',
      i: ID.slice(0, 8),
      k: 'createdAt',
    });
    const numeric = cursorOf({
      t: '2026-01-01T00:00:00.000Z',
      i: 123,
      k: 'createdAt',
    });
    expect(() => decodeCursor(notUuid, 'createdAt')).toThrow(
      BadRequestException,
    );
    expect(() => decodeCursor(truncated, 'createdAt')).toThrow(
      BadRequestException,
    );
    expect(() => decodeCursor(numeric, 'createdAt')).toThrow(
      BadRequestException,
    );
  });
});

/**
 * KeysetPaginator 的单测：装配语义（排序键、多取一条、游标谓词）此前只通过 KnowledgeService
 * 的调用间接触发，这里直接钉住它自己的契约。
 * `createdAt` 与 `updatedAt` 刻意取不同的时间，以便断言游标编的是**排序键**那一列。
 */
type Row = { id: string; createdAt: Date; updatedAt: Date };

type SortKey = 'createdAt' | 'updatedAt';

const row = (index: number): Row => ({
  id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
  createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, 0, index)),
  updatedAt: new Date(Date.UTC(2026, 5, 1, 0, 0, 0, index)),
});

/**
 * 主别名 + 实体元数据 stub：只实现 KeysetPaginator 用到的能力（`hasMetadata` 与
 * 属性名 → 列名）。列名默认与实体的 `name:` 映射一致，可用 `columns` 模拟改过列名
 * 或换过命名策略的实体。
 */
function makeAlias(
  name: string,
  columns: Partial<Record<SortKey | 'id', string>> = {},
) {
  const mapping: Record<SortKey | 'id', string> = {
    createdAt: 'created_at',
    updatedAt: 'updated_at',
    id: 'id',
    ...columns,
  };
  return {
    name,
    hasMetadata: true,
    metadata: {
      name: `${name}Entity`,
      findColumnWithPropertyName: (property: string) =>
        property in mapping
          ? { databaseName: mapping[property as SortKey | 'id'] }
          : undefined,
    },
  };
}

/** 可链式 QueryBuilder stub：记录调用、返回预置行（`as never` 传参，与 service spec 一致） */
function makeQueryBuilder(rows: Row[], alias = makeAlias('kb')) {
  const qb = {
    expressionMap: { mainAlias: alias },
    orderBy: vi.fn(),
    addOrderBy: vi.fn(),
    andWhere: vi.fn(),
    take: vi.fn(),
    getMany: vi.fn().mockResolvedValue(rows),
  };
  qb.orderBy.mockReturnValue(qb);
  qb.addOrderBy.mockReturnValue(qb);
  qb.andWhere.mockReturnValue(qb);
  qb.take.mockReturnValue(qb);
  return qb;
}

describe('KeysetPaginator', () => {
  const paginator = new KeysetPaginator();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('默认按不可变的 created_at 降序 + id 决胜排序，并多取一条（默认 20 → take(21)）', async () => {
    const qb = makeQueryBuilder([row(1)]);

    await paginator.fetchPage(qb as never, undefined, undefined);

    expect(qb.orderBy).toHaveBeenCalledWith('kb.created_at', 'DESC');
    expect(qb.addOrderBy).toHaveBeenCalledWith('kb.id', 'DESC');
    expect(qb.take).toHaveBeenCalledWith(DEFAULT_PAGE_SIZE + 1);
    // 首页不追加游标谓词
    expect(qb.andWhere).not.toHaveBeenCalled();
  });

  it('别名与列名都取自 QueryBuilder 与实体元数据（不额外传参，也不写死列名）', async () => {
    const qb = makeQueryBuilder(
      [row(1)],
      makeAlias('x', { createdAt: 'created_on' }),
    );

    await paginator.fetchPage(qb as never, undefined, undefined);

    expect(qb.orderBy).toHaveBeenCalledWith('x.created_on', 'DESC');
    expect(qb.addOrderBy).toHaveBeenCalledWith('x.id', 'DESC');
  });

  it('sortKey=updatedAt 时按 updated_at 排序，游标编码该列的时间戳（会话列表按最近活跃）', async () => {
    const rows = [row(1), row(2), row(3)];
    const qb = makeQueryBuilder(rows, makeAlias('c'));

    const page = await paginator.fetchPage(
      qb as never,
      undefined,
      2,
      'updatedAt',
    );

    expect(qb.orderBy).toHaveBeenCalledWith('c.updated_at', 'DESC');
    expect(qb.addOrderBy).toHaveBeenCalledWith('c.id', 'DESC');
    expect(page.list).toEqual([rows[0], rows[1]]);
    // 游标里必须是 updatedAt（而不是 createdAt）：否则下一页会用错列做行比较
    expect(page.nextCursor).toBe(
      encodeCursor(rows[1].updatedAt, rows[1].id, 'updatedAt'),
    );

    const cursor = page.nextCursor!;
    const next = makeQueryBuilder([], makeAlias('c'));
    await paginator.fetchPage(next as never, cursor, 2, 'updatedAt');

    expect(next.andWhere).toHaveBeenCalledWith(
      '(c.updated_at, c.id) < (:cursorTs, :cursorId)',
      { cursorTs: rows[1].updatedAt, cursorId: rows[1].id },
    );
  });

  it('泛型只要求排序键那一列：只带 createdAt 的实体也能用默认排序（编译期契约）', async () => {
    // 这里的 qb 刻意不用 `as never`：泛型若回到「必须同时具备 createdAt 与 updatedAt」，
    // 本用例会编译失败 —— 这是它存在的唯一理由
    const rows = [row(1)];
    const stub = makeQueryBuilder(rows);
    const qb = stub as unknown as SelectQueryBuilder<
      Pick<Row, 'id' | 'createdAt'>
    >;

    const page = await paginator.fetchPage(qb, undefined, 5);

    expect(page.list).toEqual(rows);
    // 断言走 stub：`qb` 是真实类型，取它的方法会被 @typescript-eslint/unbound-method 拦下
    expect(stub.orderBy).toHaveBeenCalledWith('kb.created_at', 'DESC');
  });

  it('limit 超过上限时按 MAX_PAGE_SIZE 钳制（@Max 只管 HTTP 入参，复用方绕过它）', async () => {
    const qb = makeQueryBuilder([]);

    await paginator.fetchPage(qb as never, undefined, 10 ** 9);

    expect(qb.take).toHaveBeenCalledWith(MAX_PAGE_SIZE + 1);
  });

  it('limit 为 0/负数/非数值时在入口归一化（不把非法值拼进 LIMIT）', async () => {
    const zero = makeQueryBuilder([]);
    await paginator.fetchPage(zero as never, undefined, 0);
    expect(zero.take).toHaveBeenCalledWith(2);

    const negative = makeQueryBuilder([]);
    await paginator.fetchPage(negative as never, undefined, -5);
    expect(negative.take).toHaveBeenCalledWith(2);

    const notANumber = makeQueryBuilder([]);
    await paginator.fetchPage(notANumber as never, undefined, Number.NaN);
    expect(notANumber.take).toHaveBeenCalledWith(DEFAULT_PAGE_SIZE + 1);
  });

  it('带游标时追加行比较谓词（解码后按原始列比较）', async () => {
    const qb = makeQueryBuilder([row(2)], makeAlias('d'));
    const cursor = encodeCursor(row(5).createdAt, row(5).id, 'createdAt');

    await paginator.fetchPage(qb as never, cursor, 3);

    expect(qb.andWhere).toHaveBeenCalledWith(
      '(d.created_at, d.id) < (:cursorTs, :cursorId)',
      { cursorTs: row(5).createdAt, cursorId: row(5).id },
    );
    expect(qb.take).toHaveBeenCalledWith(4);
  });

  it('多取到一条时裁到 limit，并用最后一条生成下一页游标', async () => {
    const rows = [row(1), row(2), row(3)];
    const qb = makeQueryBuilder(rows);

    const page = await paginator.fetchPage(qb as never, undefined, 2);

    expect(page.list).toEqual([row(1), row(2)]);
    expect(page.nextCursor).toBe(
      encodeCursor(row(2).createdAt, row(2).id, 'createdAt'),
    );
  });

  it('结果不多于 limit 时 nextCursor 为 null（末页）', async () => {
    const qb = makeQueryBuilder([row(1), row(2)]);

    const page = await paginator.fetchPage(qb as never, undefined, 5);

    expect(page.list).toEqual([row(1), row(2)]);
    expect(page.nextCursor).toBeNull();
  });

  it('空结果返回空列表与 null 游标', async () => {
    const qb = makeQueryBuilder([]);

    const page = await paginator.fetchPage(qb as never, undefined, 5);

    expect(page).toEqual({ list: [], nextCursor: null });
  });

  it('非法游标在解码入口就抛 400（不把非法输入带进 SQL）', async () => {
    const qb = makeQueryBuilder([]);

    await expect(
      paginator.fetchPage(qb as never, 'not-a-cursor', 5),
    ).rejects.toBeInstanceOf(BadRequestException);
    // 排序是内存里的 QueryBuilder 状态，无害；关键是没有任何查询真正发出去
    expect(qb.andWhere).not.toHaveBeenCalled();
    expect(qb.getMany).not.toHaveBeenCalled();
  });

  it('实体缺排序键对应的列时直接抛错（不静默拼出不存在的列）', async () => {
    // 元数据解析不出属性对应的列：泛型约束过了（有 createdAt 属性），但列映射不存在
    const qb = makeQueryBuilder([], {
      name: 'kb',
      hasMetadata: true,
      metadata: {
        name: 'LegacyEntity',
        findColumnWithPropertyName: () => undefined,
      },
    });

    await expect(
      paginator.fetchPage(qb as never, undefined, 5),
    ).rejects.toThrow('LegacyEntity');
    expect(qb.getMany).not.toHaveBeenCalled();
  });
});
