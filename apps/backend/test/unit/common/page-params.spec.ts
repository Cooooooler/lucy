import { CursorQueryDto } from '@/common/pagination/dto/cursor-query.dto.js';
import { PageQueryDto } from '@/common/pagination/dto/page-query.dto.js';
import {
  resolvePageNumber,
  resolvePageSize,
} from '@/common/pagination/page-params.js';
import {
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
} from '@/common/pagination/pagination.constants.js';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

/**
 * 两条分页路径共用的入参守卫：这里钉住的是「越界值不会进 SQL」这一契约，
 * 各 service / KeysetPaginator 的用例只验证它们确实走了这里。
 */
describe('resolvePageSize', () => {
  it('未传时取默认值', () => {
    expect(resolvePageSize(undefined)).toBe(DEFAULT_PAGE_SIZE);
  });

  it('NaN 回退默认值，不拼进 LIMIT', () => {
    expect(resolvePageSize(Number.NaN)).toBe(DEFAULT_PAGE_SIZE);
  });

  it('±Infinity 按越界钳到边界（不是当「未传」回退默认值）', () => {
    expect(resolvePageSize(Number.POSITIVE_INFINITY)).toBe(MAX_PAGE_SIZE);
    expect(resolvePageSize(Number.NEGATIVE_INFINITY)).toBe(1);
  });

  it('0 与负数钳到下界 1', () => {
    expect(resolvePageSize(0)).toBe(1);
    expect(resolvePageSize(-5)).toBe(1);
  });

  it('超过上限钳到 MAX_PAGE_SIZE（挡全量 LIMIT 扫描）', () => {
    expect(resolvePageSize(10 ** 9)).toBe(MAX_PAGE_SIZE);
    expect(resolvePageSize(MAX_PAGE_SIZE + 1)).toBe(MAX_PAGE_SIZE);
  });

  it('区间内的合法值原样返回（含边界）', () => {
    expect(resolvePageSize(1)).toBe(1);
    expect(resolvePageSize(7)).toBe(7);
    expect(resolvePageSize(MAX_PAGE_SIZE)).toBe(MAX_PAGE_SIZE);
  });

  it('小数截断为整数（`LIMIT 2.5` 是非法 SQL）', () => {
    expect(resolvePageSize(2.9)).toBe(2);
  });
});

describe('resolvePageNumber', () => {
  it('未传或非数值回退第 1 页', () => {
    expect(resolvePageNumber(undefined)).toBe(1);
    expect(resolvePageNumber(Number.NaN)).toBe(1);
  });

  it('小于 1 的页码回退第 1 页（负 OFFSET 会让 Postgres 报错）', () => {
    expect(resolvePageNumber(0)).toBe(1);
    expect(resolvePageNumber(-3)).toBe(1);
  });

  it('合法页码原样返回，不设上界（深翻页由 OFFSET 语义决定）', () => {
    expect(resolvePageNumber(1)).toBe(1);
    expect(resolvePageNumber(1000)).toBe(1000);
    expect(resolvePageNumber(10 ** 9)).toBe(10 ** 9);
  });

  it('非安全整数回退第 1 页（1e300 会让 OFFSET 溢出 Postgres int8 变 500）', () => {
    // `Number.isFinite`/`@IsInt` 都放行 1e300：(page-1)*pageSize ≈ 1e302 超过 int8 上限，
    // Postgres 报 bigint out of range，被全局过滤器兜成 500
    expect(resolvePageNumber(1e300)).toBe(1);
    expect(resolvePageNumber(Number.MAX_SAFE_INTEGER + 1)).toBe(1);
    expect(resolvePageNumber(Number.POSITIVE_INFINITY)).toBe(1);
  });
});

describe('CursorQueryDto', () => {
  it('空 body 合法（cursor/limit 均可选）', async () => {
    expect(await validate(plainToInstance(CursorQueryDto, {}))).toHaveLength(0);
  });

  it('合法 base64url 游标通过', async () => {
    const dto = plainToInstance(CursorQueryDto, {
      cursor: 'eyJ0IjoiMjAyNi0wMS0wMVQwMDowMDowMC4wMDBaIiwiaSI6ImFiYyJ9',
    });
    expect(await validate(dto)).toHaveLength(0);
  });

  it('游标含 base64url 之外的字符校验失败', async () => {
    const dto = plainToInstance(CursorQueryDto, { cursor: 'abc+def/ghi=' });
    expect(await validate(dto)).not.toHaveLength(0);
  });

  it('游标超长（>512）校验失败', async () => {
    const dto = plainToInstance(CursorQueryDto, { cursor: 'a'.repeat(513) });
    expect(await validate(dto)).not.toHaveLength(0);
  });

  it('游标非字符串校验失败', async () => {
    const dto = plainToInstance(CursorQueryDto, { cursor: 123 });
    expect(await validate(dto)).not.toHaveLength(0);
  });

  it("limit='10' 被转换为 number 10 并通过校验", async () => {
    const dto = plainToInstance(CursorQueryDto, { limit: '10' });
    expect(dto.limit).toBe(10);
    expect(await validate(dto)).toHaveLength(0);
  });

  it('limit=0 / limit=101 校验失败（1..100）', async () => {
    expect(
      await validate(plainToInstance(CursorQueryDto, { limit: 0 })),
    ).not.toHaveLength(0);
    expect(
      await validate(plainToInstance(CursorQueryDto, { limit: 101 })),
    ).not.toHaveLength(0);
  });
});

describe('PageQueryDto', () => {
  it('空 body 合法（page/pageSize 均可选）', async () => {
    expect(await validate(plainToInstance(PageQueryDto, {}))).toHaveLength(0);
  });

  it("'2' 被转换为 number 2 并通过校验", async () => {
    const dto = plainToInstance(PageQueryDto, { page: '2', pageSize: '20' });
    expect(dto.page).toBe(2);
    expect(dto.pageSize).toBe(20);
    expect(await validate(dto)).toHaveLength(0);
  });

  it('page=0 校验失败（最小为 1）', async () => {
    const dto = plainToInstance(PageQueryDto, { page: 0 });
    expect(await validate(dto)).not.toHaveLength(0);
  });

  it("page='abc' 校验失败（非整数）", async () => {
    const dto = plainToInstance(PageQueryDto, { page: 'abc' });
    expect(await validate(dto)).not.toHaveLength(0);
  });

  it('page=1e300 校验失败（@IsInt 基于 Number.isInteger，会放行非安全整数）', async () => {
    // 放过去的话服务层只能静默降级成第 1 页：200 返回的不是请求的那一页，客户端只能从
    // 响应里的 page 字段察觉
    const dto = plainToInstance(PageQueryDto, { page: 1e300 });
    expect(dto.page).toBe(1e300);
    expect(await validate(dto)).not.toHaveLength(0);
  });

  it('page 上界为 Number.MAX_SAFE_INTEGER（可表示整数的天花板，不是产品上界）', async () => {
    expect(
      await validate(
        plainToInstance(PageQueryDto, { page: Number.MAX_SAFE_INTEGER }),
      ),
    ).toHaveLength(0);
    expect(
      await validate(
        plainToInstance(PageQueryDto, { page: Number.MAX_SAFE_INTEGER + 1 }),
      ),
    ).not.toHaveLength(0);
  });

  it('pageSize>100 校验失败（最大 100）', async () => {
    const dto = plainToInstance(PageQueryDto, { pageSize: 101 });
    expect(await validate(dto)).not.toHaveLength(0);
  });
});
