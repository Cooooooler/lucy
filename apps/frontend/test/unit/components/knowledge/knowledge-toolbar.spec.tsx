// 能力域：知识库工具栏一族（列表工具栏、文档页工具栏、上传按钮）——三者无 vi.mock，合并为一个 spec。
import { DocumentToolbar } from '@/components/knowledge/DocumentToolbar';
import { DocumentUploadButton } from '@/components/knowledge/DocumentUploadButton';
import {
  KnowledgeToolbar,
  VISIBILITY_OPTIONS,
} from '@/components/knowledge/KnowledgeToolbar';
import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { App as AntdApp } from 'antd';
import { beforeEach, describe, expect, it, vi } from 'vitest';

describe('知识库工具栏', () => {
  describe('knowledge/KnowledgeToolbar.test.tsx', () => {
    /** 渲染 KnowledgeToolbar 的工厂函数，包裹 AntdApp 以承载 message 上下文 */
    function renderKnowledgeToolbar(
      props: Partial<{
        visibility: 'all' | 'private' | 'public';
        onVisibilityChange: () => void;
        onSearch: (value: string) => void;
        onRefresh: () => void;
        defaultKeyword?: string;
        onCreate: () => void;
      }> = {},
    ) {
      return render(
        <AntdApp>
          <KnowledgeToolbar
            visibility={props.visibility ?? 'all'}
            onVisibilityChange={props.onVisibilityChange ?? (() => {})}
            onSearch={props.onSearch ?? (() => {})}
            onRefresh={props.onRefresh ?? (() => {})}
            defaultKeyword={props.defaultKeyword}
            onCreate={props.onCreate ?? (() => {})}
          />
        </AntdApp>,
      );
    }

    describe('KnowledgeToolbar', () => {
      beforeEach(() => {
        vi.clearAllMocks();
      });

      it('渲染三个可见性选项', () => {
        renderKnowledgeToolbar();
        for (const opt of VISIBILITY_OPTIONS) {
          expect(screen.getByText(opt.label)).toBeInTheDocument();
        }
      });

      it('点击可见性选项触发回调', async () => {
        const onVisibilityChange = vi.fn();
        renderKnowledgeToolbar({ onVisibilityChange });
        await userEvent.click(screen.getByText('公开'));
        expect(onVisibilityChange).toHaveBeenCalledWith('public');
      });

      it('私有选项初始选中时渲染正确', () => {
        renderKnowledgeToolbar({ visibility: 'private' });
        expect(screen.getByText('私有')).toBeInTheDocument();
      });

      it('点击「新增知识库」触发 onCreate（抽屉由路由持有）', async () => {
        const onCreate = vi.fn();
        renderKnowledgeToolbar({ onCreate });
        await userEvent.click(screen.getByText('新增知识库'));
        expect(onCreate).toHaveBeenCalledTimes(1);
      });

      it('工具栏不再自持表单抽屉', async () => {
        renderKnowledgeToolbar();
        await userEvent.click(screen.getByText('新增知识库'));
        expect(screen.queryByText('名称')).not.toBeInTheDocument();
        expect(screen.queryByText('描述')).not.toBeInTheDocument();
        expect(screen.queryByText('可见性')).not.toBeInTheDocument();
      });

      it('点击刷新按钮触发 onRefresh（缓存操作由路由持有）', async () => {
        const onRefresh = vi.fn();
        renderKnowledgeToolbar({ onRefresh });
        await userEvent.click(screen.getByRole('button', { name: '刷新' }));
        expect(onRefresh).toHaveBeenCalledTimes(1);
      });

      it('搜索触发 onSearch 并 trim', async () => {
        const onSearch = vi.fn();
        renderKnowledgeToolbar({ onSearch });
        const input = screen.getByPlaceholderText('按名称搜索知识库');
        await userEvent.type(input, '  测试  ');
        const buttons = screen.getAllByRole('button');
        const searchButton = buttons.find((b) =>
          b.querySelector('[aria-label="search"]'),
        )!;
        await userEvent.click(searchButton);
        expect(onSearch).toHaveBeenCalledWith('测试');
      });

      it('defaultKeyword 作为搜索框初始值（返回恢复）', () => {
        renderKnowledgeToolbar({ defaultKeyword: '产品' });
        expect(screen.getByPlaceholderText('按名称搜索知识库')).toHaveValue(
          '产品',
        );
      });

      it('工具条与 PageShell 平级：不挂 100vw 伪元素（机制上不依赖盒子与视口同宽）', () => {
        renderKnowledgeToolbar();
        expect(
          screen.getByText('新增知识库').closest('.lucy-full-bleed-bar'),
        ).toBeNull();
      });

      it('抬到滚动列表之上（z-10）：否则卡片按树序盖住 shadow-lg', () => {
        renderKnowledgeToolbar();
        const bar = screen.getByText('新增知识库').closest('.lucy-page-gutter');
        expect(bar?.className).toContain('z-10');
      });
    });
  });

  describe('knowledge/DocumentToolbar.test.tsx', () => {
    type ToolbarProps = Parameters<typeof DocumentToolbar>[0];

    function renderDocumentToolbar(overrides: Partial<ToolbarProps> = {}) {
      const props: ToolbarProps = {
        kbName: '产品文档',
        kbDescription: '这是一段描述',
        backLink: <a href="/knowledge">返回</a>,
        ...overrides,
      };
      return { ...render(<DocumentToolbar {...props} />), props };
    }

    describe('DocumentToolbar', () => {
      it('展示知识库名称与描述，并渲染路由注入的返回入口', () => {
        renderDocumentToolbar();

        expect(screen.getByText('产品文档')).toBeInTheDocument();
        expect(screen.getByText('这是一段描述')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: '返回' })).toHaveAttribute(
          'href',
          '/knowledge',
        );
      });

      it('知识库信息未就绪时占位，不渲染空标题', () => {
        renderDocumentToolbar({ kbName: undefined, kbDescription: undefined });

        expect(screen.getByText('知识库')).toBeInTheDocument();
      });

      it('描述为空时不渲染描述行', () => {
        renderDocumentToolbar({ kbDescription: undefined });

        expect(screen.queryByText('这是一段描述')).not.toBeInTheDocument();
      });
    });
  });

  describe('knowledge/DocumentUploadButton.test.tsx', () => {
    type ButtonProps = Parameters<typeof DocumentUploadButton>[0];

    function renderButton(overrides: Partial<ButtonProps> = {}) {
      const props: ButtonProps = {
        onUpload: vi.fn(),
        isUploading: false,
        ...overrides,
      };
      return { ...render(<DocumentUploadButton {...props} />), props };
    }

    describe('DocumentUploadButton', () => {
      it('选择文件后回调 onUpload（beforeUpload 返回 false，不自动发请求）', async () => {
        const { props, container } = renderButton();
        const input = container.querySelector('input[type="file"]');
        expect(input).not.toBeNull();
        const file = new File(['hello'], 'intro.md', { type: 'text/markdown' });

        await userEvent.upload(input as HTMLInputElement, file);

        expect(props.onUpload).toHaveBeenCalledWith(file);
      });

      it('限定可解析的文档类型', () => {
        const { container } = renderButton();

        expect(container.querySelector('input[type="file"]')).toHaveAttribute(
          'accept',
          '.txt,.md,.pdf,.docx',
        );
      });

      it('上传中禁用上传按钮（避免并发上传同一个知识库）', () => {
        renderButton({ isUploading: true });

        expect(screen.getByRole('button', { name: /上传文档/ })).toBeDisabled();
      });
    });
  });
});
