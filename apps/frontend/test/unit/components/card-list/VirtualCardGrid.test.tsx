import { VirtualCardGrid } from '@/components/card-list/VirtualCardGrid';
import {
  columnWidthOperand,
  computeGridLayout,
  GRID_TOP_GAP,
} from '@/components/grid-layout';
import { render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const useVirtualizerMock = vi.hoisted(() => vi.fn());

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: useVirtualizerMock,
}));

const virtualizerStub = {
  getVirtualItems: vi.fn(),
  getTotalSize: vi.fn(() => 0),
  measureElement: vi.fn(),
  scrollToIndex: vi.fn(),
  /** 恢复路径：返回 [目标 offset, align] */
  getOffsetForIndex: vi.fn(() => [123, 'start'] as const),
  scrollOffset: null as number | null,
};

/** 通用网格对条目只要求 `id`；名称用于断言「渲染了什么」 */
type ProbeItem = { id: string; name: string };

type GridProps = ComponentProps<typeof VirtualCardGrid<ProbeItem>>;

const probeItem = (id: string, name: string): ProbeItem => ({ id, name });

const renderProbe = (item: ProbeItem) => (
  <div data-testid={`probe-${item.id}`}>{item.name}</div>
);

/** 宽度可控的滚动容器（jsdom 没有布局盒，clientWidth 恒为 0） */
function makeSizedElement(clientWidth: number): HTMLDivElement {
  const element = document.createElement('div');
  // jsdom 31 起，getComputedStyle 对未挂载元素不再返回内联样式推导值，挂进文档才能读到 padding
  document.body.appendChild(element);
  Object.defineProperty(element, 'clientWidth', {
    value: clientWidth,
    configurable: true,
  });
  return element;
}

/** scrollTop 可读写的滚动容器（jsdom 的 setter 不保存值） */
function makeScrollableElement(): HTMLDivElement {
  const element = document.createElement('div');
  let scrollTop = 0;
  Object.defineProperty(element, 'scrollTop', {
    get: () => scrollTop,
    set: (value: number) => {
      scrollTop = value;
    },
    configurable: true,
  });
  return element;
}

function renderGrid(overrides: Partial<GridProps> = {}) {
  const props: GridProps = {
    scrollElement: null,
    items: [],
    isLoading: false,
    isError: false,
    error: null,
    hasNextPage: false,
    isFetchingNextPage: false,
    isFetchNextPageError: false,
    isPlaceholderData: false,
    fetchNextPage: vi.fn(),
    refetch: vi.fn(),
    hasFilter: false,
    emptyLabel: { filtered: '没有匹配的条目', initial: '暂无条目' },
    renderItem: renderProbe,
    ...overrides,
  };
  return { ...render(<VirtualCardGrid {...props} />), props };
}

/** 让虚拟化器认为「索引 0 的条目可见」 */
function makeFirstItemVisible() {
  virtualizerStub.getVirtualItems.mockReturnValue([
    { index: 0, start: 0, size: 200, lane: 0, key: 0 },
  ]);
}

describe('VirtualCardGrid', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    virtualizerStub.getVirtualItems.mockReturnValue([]);
    virtualizerStub.getTotalSize.mockReturnValue(0);
    virtualizerStub.scrollToIndex.mockReset();
    virtualizerStub.getOffsetForIndex.mockReset();
    virtualizerStub.getOffsetForIndex.mockReturnValue([123, 'start']);
    virtualizerStub.scrollOffset = null;
    useVirtualizerMock.mockReturnValue(virtualizerStub);
  });

  it('加载中渲染 6 个轻量骨架卡片（等高、列宽与真实网格同源）', () => {
    // 给容器一个真实宽度：1000px → computeGridLayout: 3 列、gap 16
    const { container } = renderGrid({
      isLoading: true,
      // 有数据也不渲染：加载态只出骨架（不是 antd Skeleton/Card 的重结构）
      items: [probeItem('a', '条目 A')],
      scrollElement: makeSizedElement(1000),
    });

    const skeletons = [
      ...container.querySelectorAll('div.animate-pulse'),
    ] as HTMLElement[];
    expect(skeletons).toHaveLength(6);
    // 加载态下条目内容不出现（骨架负责占位）
    expect(screen.queryByTestId('probe-a')).not.toBeInTheDocument();
    // jsdom 31 会解析并重排 calc()：同一表达式经 DOM 往返后序列化结果不同
    // （`(100% - 32px) / 3` → `33.3333% - 10.6667px`）。先让期望值走一遍同样的序列化，
    // 再与骨架比对——旧实现多扣一次 PageShell padding 时两者不相等，原断言语义不变。
    const layout = computeGridLayout(1000);
    const probe = document.createElement('div');
    probe.style.width = `calc(${columnWidthOperand(layout.columns, layout.gap)})`;

    // 与卡片同一等高约束：否则冷加载完成瞬间会跳高
    for (const skeleton of skeletons) {
      // 骨架是单个空 div：不再挂 antd Card/Skeleton 的嵌套子结构
      expect(skeleton.childElementCount).toBe(0);
      expect(skeleton.style.height).toBe('210px');
      // 列宽只减列间距（gap 16 × 2 = 32px）：容器的 padding 由 PageShell 承担，
      // 卡片的 100% 已是内容盒宽度。若再扣一次 2·padding（旧实现的 bug），此处会不等。
      expect(skeleton.style.width).toBe(probe.style.width);
    }

    // 顶部留白与虚拟网格同源（paddingStart: GRID_TOP_GAP）：少了这段，
    // 冷加载完成那一刻整个网格会整体上移，第一行卡片贴上工具栏
    const grid = skeletons[0].parentElement as HTMLElement;
    expect(grid.style.paddingTop).toBe(`${GRID_TOP_GAP}px`);
  });

  it('失败时渲染错误态并可重试（展示服务端业务文案）', async () => {
    // 模拟 hook-fetch 克隆后的错误：只有字段可用（见 api/client.ts 的 errorMessageOf）
    const apiError = Object.assign(new Error('列表加载失败'), {
      name: 'ApiError',
      status: 500,
    });
    const { props } = renderGrid({ isError: true, error: apiError });
    expect(screen.getByText('加载失败')).toBeInTheDocument();
    expect(screen.getByText('列表加载失败')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /重\s*试/ }));
    expect(props.refetch).toHaveBeenCalledTimes(1);
  });

  it('失败且是技术性错误时走兜底文案（不把英文报错甩给用户）', () => {
    renderGrid({ isError: true, error: new TypeError('Failed to fetch') });
    expect(screen.getByText('加载失败')).toBeInTheDocument();
    expect(screen.getByText('请稍后重试')).toBeInTheDocument();
    expect(screen.queryByText(/Failed to fetch/)).not.toBeInTheDocument();
  });

  it('空列表且有过滤条件时用「无匹配」文案', () => {
    renderGrid({
      hasFilter: true,
      emptyLabel: { filtered: '没有匹配的知识库', initial: '暂无知识库' },
    });
    expect(screen.getByText('没有匹配的知识库')).toBeInTheDocument();
  });

  it('空列表且无过滤条件时用「暂无数据」文案', () => {
    renderGrid({
      emptyLabel: { filtered: '没有匹配的知识库', initial: '暂无知识库' },
    });
    expect(screen.getByText('暂无知识库')).toBeInTheDocument();
  });

  it('渲染可视窗口内的条目并在末尾提示已加载全部', () => {
    const items = [probeItem('a', '条目 A'), probeItem('b', '条目 B')];
    virtualizerStub.getVirtualItems.mockReturnValue([
      { index: 0, start: 0, size: 200, lane: 0, key: 0 },
      { index: 1, start: 200, size: 200, lane: 1, key: 1 },
    ]);
    virtualizerStub.getTotalSize.mockReturnValue(400);
    renderGrid({ items, hasNextPage: false });
    expect(screen.getByText('条目 A')).toBeInTheDocument();
    expect(screen.getByText('条目 B')).toBeInTheDocument();
    expect(screen.getByText('已加载全部')).toBeInTheDocument();
  });

  it('条目宽度与位置交给 CSS calc（拖拽窗口不再逐像素重渲染）', () => {
    const items = [probeItem('a', '条目 A'), probeItem('b', '条目 B')];
    makeFirstItemVisible();
    // 两个不同列：验证非首列的偏移仍走 calc
    virtualizerStub.getVirtualItems.mockReturnValue([
      { index: 0, start: 0, size: 200, lane: 0, key: 0 },
      { index: 1, start: 0, size: 200, lane: 1, key: 1 },
    ]);
    const { container } = renderGrid({ items, hasNextPage: false });

    const wrappers = container.querySelectorAll('[data-index]');
    const first = wrappers[0] as HTMLElement;
    const second = wrappers[1] as HTMLElement;
    // 列宽始终是 calc 算式（随容器宽度重排，不经过 React）
    expect(first.style.width).toContain('calc(');
    expect(second.style.width).toContain('calc(');
    // 首列贴齐内容盒左缘（内边距由 PageShell 提供，此处不重复补）
    expect(first.style.left).toBe('0px');
    // 非首列按「列宽 + 列间距」用 calc 偏移
    expect(second.style.left).toContain('calc(');
  });

  it('接近末尾时触发预取，且不显示已加载全部', async () => {
    const items = [probeItem('a', '条目 A')];
    makeFirstItemVisible();
    const { props } = renderGrid({ items, hasNextPage: true });
    await waitFor(() => expect(props.fetchNextPage).toHaveBeenCalled());
    expect(screen.queryByText('已加载全部')).not.toBeInTheDocument();
  });

  it('取下一页失败：页脚就地提示 + 重试，且不再自动重发（不会形成失败重试风暴）', async () => {
    const items = [probeItem('a', '条目 A')];
    makeFirstItemVisible();
    const { props } = renderGrid({
      items,
      hasNextPage: true,
      isFetchNextPageError: true,
    });

    // 列表仍在（不是整页错误态）
    expect(screen.getByText('条目 A')).toBeInTheDocument();
    expect(screen.queryByText('加载失败')).toBeInTheDocument();
    expect(screen.queryByText('已加载全部')).not.toBeInTheDocument();
    // hook 侧已闩住：不会因为 isFetchingNextPage 由 true→false 而立刻重发
    expect(props.fetchNextPage).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: /重\s*试/ }));
    expect(props.fetchNextPage).toHaveBeenCalledTimes(1);
  });

  it('加载下一页时显示加载中', () => {
    const items = [probeItem('a', '条目 A')];
    makeFirstItemVisible();
    renderGrid({ items, hasNextPage: true, isFetchingNextPage: true });
    expect(screen.getByText('加载中')).toBeInTheDocument();
  });

  it('换筛选的占位期间不预取（旧游标配新条件会拉错页），数据落地后恢复预取', async () => {
    const items = [probeItem('a', '条目 A')];
    makeFirstItemVisible();
    const { props, rerender } = renderGrid({
      items,
      hasNextPage: true,
      isPlaceholderData: true,
    });

    // 列表保持可见（不换骨架），只给轻量提示
    expect(screen.getByText('条目 A')).toBeInTheDocument();
    expect(screen.getByText('加载中')).toBeInTheDocument();
    expect(props.fetchNextPage).not.toHaveBeenCalled();

    // 仅翻转占位标记（数据不变）：此时才允许预取
    rerender(<VirtualCardGrid {...props} isPlaceholderData={false} />);
    await waitFor(() => expect(props.fetchNextPage).toHaveBeenCalled());
  });

  it('传入滚动记忆时把锚点交给虚拟化并恢复，随后消费掉', () => {
    const items = [probeItem('a', '条目 A')];
    makeFirstItemVisible();
    const scrollElement = makeScrollableElement();
    const consumeRestore = vi.fn();
    renderGrid({
      items,
      scrollElement,
      scrollMemory: {
        restoreOffset: 480,
        consumeRestore,
        resetToTop: vi.fn(),
      },
    });

    expect(
      (useVirtualizerMock.mock.calls.at(-1)?.[0] as { initialOffset?: number })
        .initialOffset,
    ).toBe(480);
    expect(scrollElement.scrollTop).toBe(480);
    expect(consumeRestore).toHaveBeenCalledTimes(1);
  });
});
