// 能力域：共用 UI 骨架与工具函数（页面骨架/工具栏/通栏条/卡片外壳/网格布局/类名与字节格式化/接口消息桥）——同域无 vi.mock，合并为一个 spec。
import { emitApiSuccessMessage } from '@/api/messages';
import { ApiMessageBridge } from '@/components/ApiMessageBridge';
import { CardShell } from '@/components/card-list/CardShell';
import { FullBleedBar } from '@/components/full-bleed-bar';
import {
  columnWidthOperand,
  computeGridLayout,
  GRID_GAP,
  GRID_MAX_COLUMNS,
  GRID_MIN_COLUMN_WIDTH,
  GRID_TOP_GAP,
} from '@/components/grid-layout';
import { cn, formatBytes } from '@/components/lib/utils';
import { PageShell } from '@/components/page-shell';
import { PageToolbar } from '@/components/page-toolbar';
import { act, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { App as AntdApp } from 'antd';
import { createRef } from 'react';
import { describe, expect, it, vi } from 'vitest';

describe('共用 UI 组件与工具', () => {
  describe('page-shell.test.tsx', () => {
    describe('components/PageShell', () => {
      it('默认（content）不接管高度，但提供居中限宽与分档内边距', () => {
        render(<PageShell>内容</PageShell>);
        const shell = screen.getByText('内容');
        // 限宽走居中内边距（.lucy-page-gutter）而非 max-w + mx-auto：容器保持满宽，
        // 滚动条才能贴到内容区右缘（见 index.css）
        expect(shell.className).toContain('lucy-page-gutter');
        expect(shell.className).toContain('w-full');
        expect(shell.className).not.toContain('max-w-[1600px]');
        // content 模式不该写 h-full，否则短内容页会被拉成满高
        expect(shell.className).not.toContain('h-full');
      });

      it('height=fill 时接管剩余高度并建立纵向 flex（供内部滚动容器消费）', () => {
        render(<PageShell height="fill">内容</PageShell>);
        const shell = screen.getByText('内容');
        expect(shell.className).toContain('h-full');
        expect(shell.className).toContain('flex');
        expect(shell.className).toContain('flex-col');
        expect(shell.className).toContain('min-h-0');
      });

      it('bleed 豁免宽度与内边距，但保留高度模式（贴边分栏布局用）', () => {
        render(
          <PageShell height="fill" bleed>
            内容
          </PageShell>,
        );
        const shell = screen.getByText('内容');
        expect(shell.className).not.toContain('lucy-page-gutter');
        expect(shell.className).toContain('h-full');
      });

      it('scrollable 时由自身接管纵向滚动（满宽容器，滚动条贴内容区右缘）', () => {
        render(<PageShell scrollable>内容</PageShell>);
        const shell = screen.getByText('内容');
        expect(shell.className).toContain('overflow-y-auto');
        // 没有确定高度就滚不起来：按 fill 处理
        expect(shell.className).toContain('h-full');
        expect(shell.className).toContain('min-h-0');
        // 满宽 + 居中内边距：容器不收窄，滚动条才能贴到内容区右缘
        expect(shell.className).toContain('w-full');
        expect(shell.className).toContain('lucy-page-gutter');
        expect(shell.className).not.toContain('max-w-[1600px]');
        // 滚动容器的子项不能被 flex-shrink 压扁，否则内容撑不开高度、滚不动
        expect(shell.className).not.toContain('flex-col');
      });

      it('把 ref 转发到容器节点（虚拟列表据此把它当 scrollElement）', () => {
        const ref = createRef<HTMLDivElement>();
        render(
          <PageShell scrollable ref={ref}>
            内容
          </PageShell>,
        );
        expect(ref.current).toBe(screen.getByText('内容'));
      });

      it('className 透传并覆盖默认（twMerge 去冲突）', () => {
        render(<PageShell className="pt-1">内容</PageShell>);
        const shell = screen.getByText('内容');
        expect(shell.className).toContain('pt-1');
        expect(shell.className).toContain('lucy-page-gutter');
      });
    });
  });

  describe('page-toolbar.test.tsx', () => {
    describe('components/PageToolbar', () => {
      it('按槽位渲染左侧内容、操作按钮与搜索框', () => {
        render(
          <PageToolbar
            left={<span>筛选</span>}
            actions={<button>新增</button>}
            search={<input placeholder="搜索" />}
          />,
        );

        expect(screen.getByText('筛选')).toBeInTheDocument();
        expect(
          screen.getByRole('button', { name: '新增' }),
        ).toBeInTheDocument();
        expect(screen.getByPlaceholderText('搜索')).toBeInTheDocument();
      });

      it('操作与搜索都未提供时不渲染右侧操作区', () => {
        const { container } = render(<PageToolbar left={<span>筛选</span>} />);

        expect(screen.getByText('筛选')).toBeInTheDocument();
        expect(container.querySelector('.w-sm')).toBeNull();
      });

      it('只有搜索框时仍渲染右侧操作区', () => {
        const { container } = render(
          <PageToolbar search={<input placeholder="搜索" />} />,
        );

        expect(screen.getByPlaceholderText('搜索')).toBeInTheDocument();
        expect(container.querySelector('.w-sm')).toBeInTheDocument();
      });

      it('只有操作按钮时不套搜索框宽度，右侧保持自然宽度', () => {
        const { container } = render(
          <PageToolbar actions={<button>新增</button>} />,
        );

        const button = screen.getByRole('button', { name: '新增' });
        expect(button).toBeInTheDocument();
        expect(container.querySelector('.w-sm')).toBeNull();
        expect(button.parentElement?.className).toContain('shrink-0');
      });

      it('与 PageShell 平级：不挂 100vw 伪元素，并抬到滚动列表之上', () => {
        render(<PageToolbar left={<span>筛选</span>} />);
        const bar = screen
          .getByText('筛选')
          .closest('.lucy-page-gutter') as HTMLElement;

        expect(bar.className).not.toContain('lucy-full-bleed-bar');
        expect(bar.className).toContain('z-10');
      });
    });
  });

  describe('full-bleed-bar.test.tsx', () => {
    describe('components/FullBleedBar', () => {
      it('挂上通栏底色的 class（底色由 index.css 的 ::before 铺到 100vw）', () => {
        render(<FullBleedBar>内容</FullBleedBar>);
        expect(
          screen.getByText('内容').closest('.lucy-full-bleed-bar'),
        ).toBeInTheDocument();
      });

      it('外层 relative + 内层 flex：底色绝对定位需要 relative 参照', () => {
        render(<FullBleedBar>内容</FullBleedBar>);
        const bar = screen
          .getByText('内容')
          .closest('.lucy-full-bleed-bar') as HTMLElement;
        expect(bar.className).toContain('relative');
        // 控件分布在内层（外层只负责底色通栏，不参与布局撑开）
        const inner = bar.firstElementChild as HTMLElement;
        expect(inner.className).toContain('flex');
        expect(inner.className).toContain('justify-between');
      });

      it('isolate 建立层叠上下文：否则 ::before 的 z-index:-1 冒泡到祖先负层、底色被背景遮住', () => {
        render(<FullBleedBar>内容</FullBleedBar>);
        const bar = screen
          .getByText('内容')
          .closest('.lucy-full-bleed-bar') as HTMLElement;
        // position:relative + z-index:auto 不形成层叠上下文，伪元素负层会向上冒泡，
        // 被祖先不透明背景盖住（实测底色整条不可见）。isolate 是必需项，不可移除。
        expect(bar.className).toContain('isolate');
      });

      it('底色始终画在盒子自身：窄盒子再靠伪元素补出视口两端', () => {
        render(<FullBleedBar>内容</FullBleedBar>);
        const bar = screen
          .getByText('内容')
          .closest('.lucy-full-bleed-bar') as HTMLElement;
        // 盒子自身底色 + ::before 补宽两者都在，任一失效都不至于把工具条底色整条丢掉
        expect(bar.className).toContain('bg-(--ant-color-bg-container)');
        expect(bar.className).toContain('lucy-full-bleed-bar');
      });

      it('bleedToViewport=false：不挂伪元素（容器层级用法），底色只由盒子自身承担', () => {
        render(<FullBleedBar bleedToViewport={false}>内容</FullBleedBar>);
        const bar = screen.getByText('内容').parentElement as HTMLElement;
        // 与 PageShell 平级时盒子已占满内容区，100vw 伪元素会以自身盒子居中而错位
        // （副菜单场景下左溢进副菜单、右溢出视口），故这类用法必须不挂该 class
        expect(bar.className).not.toContain('lucy-full-bleed-bar');
        expect(bar.className).not.toContain('isolate');
        expect(bar.className).toContain('bg-(--ant-color-bg-container)');
        expect(bar.className).toContain('relative');
      });

      it('className / innerClassName 透传', () => {
        render(
          <FullBleedBar className="py-6" innerClassName="px-4">
            内容
          </FullBleedBar>,
        );
        const bar = screen
          .getByText('内容')
          .closest('.lucy-full-bleed-bar') as HTMLElement;
        expect(bar.className).toContain('py-6');
        expect((bar.firstElementChild as HTMLElement).className).toContain(
          'px-4',
        );
      });
    });
  });

  describe('card-list/CardShell.test.tsx', () => {
    describe('CardShell', () => {
      it('未传 openLink 时不渲染热区（模型供应商卡片不受影响）', () => {
        const { container } = render(
          <CardShell title="产品文档">正文</CardShell>,
        );
        expect(container.querySelector('a')).toBeNull();
      });

      it('openLink 渲染为整卡的首个子元素（DOM 顺序在角标与操作栏之前）', () => {
        render(
          <CardShell
            title="产品文档"
            openLink={
              <a href="/knowledge/kb1" className="absolute inset-0">
                打开
              </a>
            }
            badge={<button type="button">公开</button>}
            actions={<button type="button">删除</button>}
          >
            正文
          </CardShell>,
        );

        const link = screen.getByRole('link', { name: '打开' });
        const card = link.parentElement;
        expect(card).not.toBeNull();
        // 首个子元素 = 热区：角标与操作栏在其后且有定位，绘制顺序天然压住它
        expect(card?.firstElementChild).toBe(link);
        // 覆盖整卡靠调用方给的定位类（本组件不动传入的节点）
        expect(link).toHaveClass('absolute', 'inset-0');
      });

      it('角标与操作栏的点击不会被热区吃掉（无需 stopPropagation）', async () => {
        const onBadge = vi.fn();
        const onAction = vi.fn();
        render(
          <CardShell
            title="产品文档"
            openLink={<a href="/knowledge/kb1">打开</a>}
            badge={
              <button type="button" onClick={onBadge}>
                公开
              </button>
            }
            actions={
              <button type="button" onClick={onAction}>
                删除
              </button>
            }
          >
            正文
          </CardShell>,
        );

        await userEvent.click(screen.getByRole('button', { name: '公开' }));
        await userEvent.click(screen.getByRole('button', { name: '删除' }));

        expect(onBadge).toHaveBeenCalledTimes(1);
        expect(onAction).toHaveBeenCalledTimes(1);
      });
    });
  });

  describe('grid-layout.test.ts', () => {
    describe('GRID_TOP_GAP', () => {
      it('顶部留白让第一行卡片不贴着工具栏', () => {
        expect(GRID_TOP_GAP).toBeGreaterThan(0);
      });
    });

    describe('columnWidthOperand', () => {
      it('只扣列间距，内边距由 PageShell 承担', () => {
        // 内边距来自 PageShell，虚拟卡片的包含块已是滚动容器的内容盒，不再重复扣除
        expect(columnWidthOperand(3, 16)).toBe('(100% - 32px) / 3'); // 2*16
        // 单列没有列间距 → 与内容盒等宽
        expect(columnWidthOperand(1, 16)).toBe('(100% - 0px) / 1');
      });
    });

    describe('computeGridLayout', () => {
      it('窄屏单列', () => {
        const layout = computeGridLayout(375);
        expect(layout.columns).toBe(1);
        expect(layout.columnWidth).toBe(375);
      });

      it('中屏两列，列宽扣掉列间距', () => {
        const layout = computeGridLayout(768);
        expect(layout.columns).toBe(2);
        expect(layout.columnWidth).toBe((768 - GRID_GAP) / 2);
      });

      it('宽屏最多到上限列数', () => {
        expect(computeGridLayout(1280).columns).toBe(4);
        expect(computeGridLayout(3840).columns).toBe(GRID_MAX_COLUMNS);
      });

      it('列宽不小于最小列宽（满足 auto-fill 语义）', () => {
        for (const width of [375, 640, 768, 1024, 1280, 1600, 2560]) {
          const layout = computeGridLayout(width);
          expect(layout.columnWidth).toBeGreaterThanOrEqual(
            GRID_MIN_COLUMN_WIDTH - 1,
          );
        }
      });

      it('宽度为 0 时退化为单列且不出现负值', () => {
        const layout = computeGridLayout(0);
        expect(layout.columns).toBe(1);
        expect(layout.columnWidth).toBe(0);
      });
    });
  });

  describe('lib/utils.test.ts', () => {
    describe('cn', () => {
      it('合并类名并去重', () => {
        expect(cn('a', 'b')).toBe('a b');
      });

      it('忽略假值（false/null/undefined）', () => {
        expect(cn('a', false, null, undefined, 'b')).toBe('a b');
      });

      it('用 tailwind-merge 解决类名冲突（保留后者）', () => {
        expect(cn('px-2', 'px-4')).toBe('px-4');
      });
    });

    describe('formatBytes', () => {
      it('按 1024 进制给出人类可读大小（B 不带小数，其余保留 1 位）', () => {
        expect(formatBytes(0)).toBe('0 B');
        expect(formatBytes(512)).toBe('512 B');
        expect(formatBytes(1024)).toBe('1.0 KB');
        expect(formatBytes(1536)).toBe('1.5 KB');
        expect(formatBytes(1024 ** 2 * 2.5)).toBe('2.5 MB');
        expect(formatBytes(1024 ** 3)).toBe('1.0 GB');
      });

      it('非法输入兜底为 0 B（负数/NaN/Infinity）', () => {
        expect(formatBytes(-1)).toBe('0 B');
        expect(formatBytes(Number.NaN)).toBe('0 B');
        expect(formatBytes(Number.POSITIVE_INFINITY)).toBe('0 B');
      });
    });
  });

  describe('ApiMessageBridge.test.tsx', () => {
    /** 桥挂在 AntdApp 内（与 main.tsx 一致），收到后端广播即 message.success 展示 */
    function renderBridge() {
      return render(
        <AntdApp>
          <ApiMessageBridge />
        </AntdApp>,
      );
    }

    describe('ApiMessageBridge', () => {
      it('收到广播后弹出后端文案', async () => {
        renderBridge();
        act(() => {
          emitApiSuccessMessage('知识库已删除');
        });
        expect(await screen.findByText('知识库已删除')).toBeInTheDocument();
      });

      it('卸载后不再响应（无泄漏、无报错）', async () => {
        const { unmount } = renderBridge();
        unmount();
        act(() => {
          emitApiSuccessMessage('知识库已删除');
        });
        expect(screen.queryByText('知识库已删除')).not.toBeInTheDocument();
      });
    });
  });
});
