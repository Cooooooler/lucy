// 能力域：模型供应商 UI（卡片、工具栏、Base URL 主机分类守卫）——三者无 vi.mock，合并为一个 spec。
import { classifyBaseUrlHost } from '@/components/model-provider/base-url-guard';
import { ModelProviderCard } from '@/components/model-provider/ModelProviderCard';
import { ModelProviderToolbar } from '@/components/model-provider/ModelProviderToolbar';
import {
  baseModel,
  makeModel,
} from '@test/support/model-provider-test-fixture';
import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

describe('模型供应商 UI', () => {
  describe('model-provider/ModelProviderCard.test.tsx', () => {
    type CardProps = Parameters<typeof ModelProviderCard>[0];

    function renderCard(overrides: Partial<CardProps> = {}) {
      const handlers = {
        onEdit: vi.fn(),
        onDelete: vi.fn(),
        onTest: vi.fn(),
        isUpdatePending: false,
        isDeletePending: false,
        isTestPending: false,
      };
      const props: CardProps = { model: baseModel, ...handlers, ...overrides };
      return { ...render(<ModelProviderCard {...props} />), props };
    }

    describe('ModelProviderCard', () => {
      it('渲染名称、类型、供应商、Base URL、协议、上下文长度与脱敏 Key', () => {
        renderCard();
        expect(screen.getByText('gpt-4o-mini')).toBeInTheDocument();
        expect(screen.getByText('LLM')).toBeInTheDocument();
        expect(screen.getByText('OpenAI')).toBeInTheDocument();
        expect(
          screen.getByText('https://api.openai.com/v1'),
        ).toBeInTheDocument();
        expect(screen.getByText('Chat Completions')).toBeInTheDocument();
        expect(screen.getByText('上下文 128,000 tokens')).toBeInTheDocument();
        expect(screen.getByText('••••••abcd')).toBeInTheDocument();
      });

      it('非 LLM 不显示协议、类型标签映射正确', () => {
        renderCard({
          model: makeModel('m2', 'embed', { type: 'text-embedding' }),
        });
        expect(screen.getByText('文本嵌入')).toBeInTheDocument();
        expect(screen.queryByText('Chat Completions')).not.toBeInTheDocument();
      });

      it('操作栏三个按钮各自上报意图', async () => {
        const { props } = renderCard();
        await userEvent.click(screen.getByLabelText('测试连接'));
        await userEvent.click(screen.getByLabelText('编辑模型'));
        await userEvent.click(screen.getByLabelText('删除模型'));
        expect(props.onTest).toHaveBeenCalledWith(baseModel);
        expect(props.onEdit).toHaveBeenCalledWith(baseModel);
        expect(props.onDelete).toHaveBeenCalledWith(baseModel);
      });

      it('pending 时禁用对应按钮', () => {
        renderCard({
          isTestPending: true,
          isDeletePending: true,
          isUpdatePending: true,
        });
        expect(screen.getByLabelText('测试连接')).toBeDisabled();
        expect(screen.getByLabelText('编辑模型')).toBeDisabled();
        expect(screen.getByLabelText('删除模型')).toBeDisabled();
      });
    });
  });

  describe('model-provider/ModelProviderToolbar.test.tsx', () => {
    type ToolbarProps = Parameters<typeof ModelProviderToolbar>[0];

    function renderToolbar(overrides: Partial<ToolbarProps> = {}) {
      const props: ToolbarProps = {
        vendor: 'all',
        onVendorChange: vi.fn(),
        onSearch: vi.fn(),
        onRefresh: vi.fn(),
        defaultKeyword: '',
        onCreate: vi.fn(),
        onOpenDefaults: vi.fn(),
        ...overrides,
      };
      return { ...render(<ModelProviderToolbar {...props} />), props };
    }

    describe('ModelProviderToolbar', () => {
      it('点击「新增模型」触发 onCreate', async () => {
        const { props } = renderToolbar();
        await userEvent.click(screen.getByText('新增模型'));
        expect(props.onCreate).toHaveBeenCalledTimes(1);
      });

      it('点击「默认模型设置」触发 onOpenDefaults', async () => {
        const { props } = renderToolbar();
        await userEvent.click(screen.getByText('默认模型设置'));
        expect(props.onOpenDefaults).toHaveBeenCalledTimes(1);
      });

      it('搜索会 trim 后上报', async () => {
        const { props } = renderToolbar();
        await userEvent.type(
          screen.getByPlaceholderText('按名称搜索模型'),
          '  gpt  {Enter}',
        );
        expect(props.onSearch).toHaveBeenCalledWith('gpt');
      });

      it('切换供应商过滤上报对应值', async () => {
        const { props } = renderToolbar();
        await userEvent.click(screen.getByText('OpenAI'));
        expect(props.onVendorChange).toHaveBeenCalledWith('openai');
      });

      it('点击刷新触发 onRefresh', async () => {
        const { props } = renderToolbar();
        await userEvent.click(screen.getByRole('button', { name: '刷新' }));
        expect(props.onRefresh).toHaveBeenCalledTimes(1);
      });

      it('defaultKeyword 作为搜索框初始值', () => {
        renderToolbar({ defaultKeyword: 'gpt' });
        expect(screen.getByPlaceholderText('按名称搜索模型')).toHaveValue(
          'gpt',
        );
      });

      it('工具条与 PageShell 平级：不挂 100vw 伪元素（副菜单下底色会溢进副菜单列）', () => {
        renderToolbar();
        expect(
          screen.getByText('新增模型').closest('.lucy-full-bleed-bar'),
        ).toBeNull();
      });

      it('抬到滚动列表之上（z-10）：否则列表项按树序盖住 shadow-lg', () => {
        renderToolbar();
        const bar = screen.getByText('新增模型').closest('.lucy-page-gutter');
        expect(bar?.className).toContain('z-10');
      });
    });
  });

  describe('model-provider/base-url-guard.test.ts', () => {
    describe('classifyBaseUrlHost', () => {
      it.each([
        'https://api.openai.com/v1',
        'https://api.anthropic.com',
        'http://8.8.8.8/v1',
        'http://vllm.lan:8000/v1',
        'http://172.32.0.1/v1',
        'http://100.128.0.1/v1',
        'http://[2001:4860:4860::8888]/',
      ])('公网主机：%s', (url) => {
        expect(classifyBaseUrlHost(url)).toBe('public');
      });

      it.each([
        ['localhost', 'http://localhost:11434'],
        ['localhost（FQDN 尾点）', 'http://localhost./'],
        ['*.localhost', 'http://a.localhost:11434'],
        ['回环 IPv4', 'http://127.0.0.1:8000/v1'],
        ['10/8', 'http://10.0.0.5/v1'],
        ['172.16/12', 'http://172.20.1.1/v1'],
        ['192.168/16', 'http://192.168.1.10:8080/v1'],
        ['CGNAT', 'http://100.64.0.1/'],
        ['IETF 协议分配段', 'http://192.0.0.9/'],
        ['TEST-NET-1', 'http://192.0.2.1/'],
        ['TEST-NET-2', 'http://198.51.100.7/'],
        ['TEST-NET-3', 'http://203.0.113.9/'],
        ['IPv6 回环', 'http://[::1]:11434'],
        ['IPv6 ULA', 'http://[fc00::1]/'],
        ['IPv6 site-local（已废弃）', 'http://[fec0::1]/'],
        ['IPv6 组播', 'http://[ff02::1]/'],
        ['IPv6 文档段', 'http://[2001:db8::1]/'],
        [
          'IPv4 映射的回环（URL 归一化为十六进制）',
          'http://[::ffff:127.0.0.1]/',
        ],
        ['NAT64 内嵌私网', 'http://[64:ff9b::192.168.1.10]/'],
        ['RFC 8215 本地 NAT64 内嵌私网', 'http://[64:ff9b:1::192.168.1.10]/'],
        ['6to4 内嵌私网', 'http://[2002:0a00:0001::]/'],
      ])('私网/回环主机：%s', (_label, url) => {
        expect(classifyBaseUrlHost(url)).toBe('private');
      });

      it.each([
        ['IPv4 链路本地/元数据', 'http://169.254.169.254/latest/meta-data'],
        ['未指定地址 IPv4', 'http://0.0.0.0/'],
        ['未指定地址 IPv6', 'http://[::]/'],
        ['阿里云元数据', 'http://100.100.100.200/'],
        ['IPv6 链路本地', 'http://[fe80::1]/'],
        ['AWS 元数据 IPv6', 'http://[fd00:ec2::254]/'],
        ['IPv4 映射的元数据', 'http://[::ffff:169.254.169.254]/'],
        [
          'GCP 元数据主机名',
          'http://metadata.google.internal/computeMetadata/v1/',
        ],
        ['GCP 元数据主机名（尾点）', 'http://metadata.google.internal./'],
      ])('受限主机：%s', (_label, url) => {
        expect(classifyBaseUrlHost(url)).toBe('blocked');
      });

      it.each(['', 'not a url', 'localhost:11434'])(
        '无法解析为 URL 时返回 null：%s',
        (value) => {
          expect(classifyBaseUrlHost(value)).toBeNull();
        },
      );

      it('重复分类同一输入时复用缓存且结果不变', () => {
        expect(classifyBaseUrlHost('http://127.0.0.1/')).toBe('private');
        expect(classifyBaseUrlHost('http://127.0.0.1/')).toBe('private');
        expect(classifyBaseUrlHost('http://8.8.8.8/')).toBe('public');
        expect(classifyBaseUrlHost('http://127.0.0.1/')).toBe('private');
      });
    });
  });
});
