import {
  BLOCKED_BASE_URL_MESSAGE,
  PRIVATE_BASE_URL_MESSAGE,
} from '@/components/model-provider/base-url-guard';
import {
  CONTEXT_LENGTH_K_MAX,
  CONTEXT_SLIDER_MAX,
  contextLengthKToSlider,
  sliderToContextLengthK,
} from '@/components/model-provider/context-length';
import { ModelProviderFormDrawer } from '@/components/model-provider/ModelProviderFormDrawer';
import { makeModel } from '@test/support/model-provider-test-fixture';
import { render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { App as AntdApp } from 'antd';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mutations = vi.hoisted(() => ({
  create: { mutateAsync: vi.fn(), isPending: false },
  update: { mutateAsync: vi.fn(), isPending: false },
}));

// 本机模型目录：按 baseUrl 记录最近一次查询参数，便于断言「什么时候查、查的哪个地址」
const ollama = vi.hoisted(() => ({
  lastBaseUrl: undefined as string | undefined,
  lastEnabled: undefined as boolean | undefined,
  refetch: vi.fn(),
  result: {
    data: undefined,
    isFetching: false,
    isError: false,
  } as { data?: { models: unknown[] }; isFetching: boolean; isError: boolean },
}));

vi.mock('@/hooks/use-model-provider', () => ({
  useCreateModelProvider: () => mutations.create,
  useUpdateModelProvider: () => mutations.update,
  // key 只跟地址走，开合单独传给 enabled：两个都记下来，才能钉住「关闭态刷新仍查同一地址」
  useOllamaModels: (
    baseUrl: string | undefined,
    options?: { enabled?: boolean },
  ) => {
    ollama.lastBaseUrl = baseUrl;
    ollama.lastEnabled = options?.enabled;
    return { ...ollama.result, refetch: ollama.refetch };
  },
}));

/** 两个嵌入模型 + 两个对话模型：用来验证「按模型类型过滤」 */
const LOCAL_MODELS = [
  {
    name: 'bge-m3:latest',
    parameterSize: '566.70M',
    quantizationLevel: 'F16',
    contextLength: 8192,
    capabilities: ['embedding'],
  },
  {
    name: 'qwen3.5:9b',
    parameterSize: '9.7B',
    quantizationLevel: 'Q4_K_M',
    contextLength: 262144,
    capabilities: ['completion', 'tools'],
  },
];

type DrawerProps = Parameters<typeof ModelProviderFormDrawer>[0];

function renderDrawer(overrides: Partial<DrawerProps> = {}) {
  const props: DrawerProps = {
    open: true,
    mode: 'create',
    onClose: vi.fn(),
    ...overrides,
  };
  return {
    ...render(
      <AntdApp>
        <ModelProviderFormDrawer {...props} />
      </AntdApp>,
    ),
    props,
  };
}

describe('ModelProviderFormDrawer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mutations.create.mutateAsync.mockResolvedValue(undefined);
    mutations.update.mutateAsync.mockResolvedValue(undefined);
    mutations.create.isPending = false;
    mutations.update.isPending = false;
    ollama.lastBaseUrl = undefined;
    ollama.lastEnabled = undefined;
    ollama.result = { data: undefined, isFetching: false, isError: false };
  });

  it('创建态校验失败时不提交', async () => {
    renderDrawer();
    await userEvent.click(
      await screen.findByRole('button', { name: /创\s*建/ }),
    );
    expect(await screen.findByText('请输入模型名称')).toBeInTheDocument();
    expect(mutations.create.mutateAsync).not.toHaveBeenCalled();
  });

  it('创建态提交发送完整字段（含 protocol）', async () => {
    const { props } = renderDrawer();
    await userEvent.type(
      await screen.findByLabelText('模型名称'),
      'gpt-4o-mini',
    );
    await userEvent.type(screen.getByLabelText('API Key'), 'sk-secret');
    await userEvent.type(
      screen.getByLabelText('API Base URL'),
      'https://api.openai.com/v1',
    );
    await userEvent.click(screen.getByRole('button', { name: /创\s*建/ }));

    expect(mutations.create.mutateAsync).toHaveBeenCalledWith({
      name: 'gpt-4o-mini',
      type: 'llm',
      vendor: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      contextLength: 32_000,
      protocol: 'chat-completions',
      apiKey: 'sk-secret',
    });
    expect(props.onClose).toHaveBeenCalled();
  });

  it('选择 Ollama 后 API Key 选填，Base URL 自动回填且提交不发送 apiKey', async () => {
    renderDrawer();
    await userEvent.type(await screen.findByLabelText('模型名称'), 'qwen2.5');
    await userEvent.click(screen.getByLabelText('模型供应商'));
    await userEvent.click(await screen.findByText('Ollama'));

    // 切换到 Ollama 自动回填默认 Base URL，且协议字段（仅 OpenAI 有意义）隐藏
    expect(screen.getByLabelText('API Base URL')).toHaveValue(
      'http://localhost:11434',
    );
    expect(screen.getByPlaceholderText('Ollama 可留空')).toBeInTheDocument();
    expect(screen.queryByText('API 协议')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /创\s*建/ }));

    expect(mutations.create.mutateAsync).toHaveBeenCalledWith({
      name: 'qwen2.5',
      type: 'llm',
      vendor: 'ollama',
      baseUrl: 'http://localhost:11434',
      contextLength: 32_000,
    });
  });

  it('编辑态预填且不传 apiKey 表示不修改', async () => {
    const model = makeModel('m1', 'existing-model');
    renderDrawer({ mode: 'edit', model });

    expect(
      await screen.findByDisplayValue('existing-model'),
    ).toBeInTheDocument();
    expect(screen.getByPlaceholderText('留空表示不修改')).toBeInTheDocument();
    // 上下文长度按 k 回填（夹具 128000 token → 128k），与提交时的 ×1000 互为逆运算
    expect(screen.getByLabelText('模型上下文长度（k）')).toHaveValue('128');

    await userEvent.click(screen.getByRole('button', { name: /保\s*存/ }));

    const [call] = mutations.update.mutateAsync.mock.calls;
    const variables = call[0] as { id: string; input: Record<string, unknown> };
    expect(variables.id).toBe('m1');
    expect(variables.input).not.toHaveProperty('apiKey');
  });

  it('编辑态填写 apiKey 时随请求提交', async () => {
    const model = makeModel('m1', 'existing-model');
    renderDrawer({ mode: 'edit', model });
    await userEvent.type(await screen.findByLabelText('API Key'), 'sk-new');
    await userEvent.click(screen.getByRole('button', { name: /保\s*存/ }));

    const [call] = mutations.update.mutateAsync.mock.calls;
    const variables = call[0] as { input: Record<string, unknown> };
    expect(variables.input.apiKey).toBe('sk-new');
  });

  it('非 LLM 类型隐藏「API 协议」', async () => {
    renderDrawer({
      mode: 'edit',
      model: makeModel('m1', 'tts-model', { type: 'tts' }),
    });
    expect(await screen.findByText('模型类型')).toBeInTheDocument();
    expect(screen.queryByText('API 协议')).not.toBeInTheDocument();
  });

  it('私网 Base URL 给警告但仍可提交（服务端白名单不可见）', async () => {
    renderDrawer();
    await userEvent.type(
      await screen.findByLabelText('模型名称'),
      'lan-openai',
    );
    await userEvent.type(screen.getByLabelText('API Key'), 'sk-secret');
    await userEvent.type(
      screen.getByLabelText('API Base URL'),
      'http://127.0.0.1:8000/v1',
    );

    expect(
      await screen.findByText(PRIVATE_BASE_URL_MESSAGE),
    ).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /创\s*建/ }));
    expect(mutations.create.mutateAsync).toHaveBeenCalledWith({
      name: 'lan-openai',
      type: 'llm',
      vendor: 'openai',
      baseUrl: 'http://127.0.0.1:8000/v1',
      contextLength: 32_000,
      protocol: 'chat-completions',
      apiKey: 'sk-secret',
    });
  });

  it('切供应商自动回填 Base URL 后清掉旧的必填报错（只 setFieldValue 不校验会留一条红字）', async () => {
    renderDrawer();
    await screen.findByLabelText('模型名称');
    // 先制造一条必填报错
    await userEvent.click(screen.getByRole('button', { name: /创\s*建/ }));
    expect(await screen.findByText('请输入 API Base URL')).toBeInTheDocument();

    // 切到 Ollama 自动回填默认 Base URL：字段有值了，红色必填报错必须消失
    await userEvent.click(screen.getByLabelText('模型供应商'));
    await userEvent.click(await screen.findByText('Ollama'));
    expect(screen.getByLabelText('API Base URL')).toHaveValue(
      'http://localhost:11434',
    );
    const item = screen
      .getByLabelText('API Base URL')
      .closest('.ant-form-item') as HTMLElement;
    expect(item).not.toHaveClass('ant-form-item-has-error');
    // 回填后的新地址照常算出私网提示
    expect(
      await screen.findByText(PRIVATE_BASE_URL_MESSAGE),
    ).toBeInTheDocument();
  });

  it('ollama：下拉按模型类型过滤，选中后回填名称与上下文长度（k）', async () => {
    ollama.result = {
      data: { models: LOCAL_MODELS },
      isFetching: false,
      isError: false,
    };
    renderDrawer();
    // 切到 Ollama：地址自动回填 http://localhost:11434
    await userEvent.click(await screen.findByLabelText('模型供应商'));
    await userEvent.click(await screen.findByText('Ollama'));
    // 类型 = 文本嵌入 → 只列 embedding 模型
    await userEvent.click(screen.getByLabelText('模型类型'));
    await userEvent.click(await screen.findByText('文本嵌入'));

    // 懒加载：地址就绪也不外呼（enabled 由「下拉是否打开」决定），防抖窗口过去依旧不查
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(ollama.lastEnabled).toBe(false);

    // 关闭态点刷新也查的是同一个地址（key 不被开合切成空地址那一格缓存）
    await userEvent.click(screen.getByLabelText('重新查询本机模型'));
    expect(ollama.refetch).toHaveBeenCalled();
    expect(ollama.lastBaseUrl).toBe('http://localhost:11434');

    // 点开下拉才查
    const name = screen.getByLabelText('模型名称');
    await userEvent.click(name);
    await waitFor(() => expect(ollama.lastEnabled).toBe(true));
    expect(ollama.lastBaseUrl).toBe('http://localhost:11434');

    await userEvent.type(name, 'bge');
    // 只看渲染出来的选项：rc-select 另有一份隐藏的无障碍列表，文本会重复
    const visibleOptions = () =>
      Array.from(document.querySelectorAll('.ant-select-item-option')).map(
        (el) => el.textContent ?? '',
      );
    await waitFor(() =>
      expect(visibleOptions().join('|')).toContain('bge-m3:latest'),
    );
    // 对话模型被类型过滤掉，不出现在下拉里
    expect(visibleOptions().join('|')).not.toContain('qwen3.5:9b');

    const option = Array.from(
      document.querySelectorAll('.ant-select-item-option'),
    ).find((el) => el.textContent?.includes('bge-m3:latest'));
    await userEvent.click(option as HTMLElement);
    expect(name).toHaveValue('bge-m3:latest');
    // 8192 token → 8k（整数 k，向下取整）
    expect(screen.getByLabelText('模型上下文长度（k）')).toHaveValue('8');

    // 后缀「重新查询」：不必关掉下拉再打开，点一下就强制重查
    await userEvent.click(screen.getByLabelText('重新查询本机模型'));
    expect(ollama.refetch).toHaveBeenCalled();
  });

  it('ollama 但地址没填好时，下拉提示先填地址且不外呼', async () => {
    // 空目录 + 无数据：下拉里应当出现「先填地址」而不是「本机没有模型」
    ollama.result = { data: undefined, isFetching: false, isError: false };
    renderDrawer({
      mode: 'edit',
      model: makeModel('m1', 'bge-m3:latest', {
        vendor: 'ollama',
        baseUrl: '',
        type: 'text-embedding',
      }),
    });
    await screen.findByDisplayValue('bge-m3:latest');

    // 打字才会让 AutoComplete 打开空态下拉（无选项时点一下不一定展开）
    await userEvent.type(screen.getByLabelText('模型名称'), '·');
    const dropdowns = Array.from(
      document.querySelectorAll('.ant-select-dropdown'),
    ).map((el) => el.textContent ?? '');
    expect(dropdowns.join('|')).toContain('先填好 API Base URL 再查询本机模型');
    expect(ollama.lastBaseUrl).toBeUndefined();
  });

  it('上下文长度可拖动选择：位置与值联动、刻度可读、输入框联动', async () => {
    renderDrawer({
      mode: 'edit',
      model: makeModel('m1', 'gpt-4o-mini', { contextLength: 32_768 }),
    });
    await screen.findByDisplayValue('gpt-4o-mini');

    // 存量 32768 向下取整成 32k（不出现小数），滑块位置与之对应
    const input = screen.getByLabelText('模型上下文长度（k）');
    expect(input).toHaveValue('32');
    expect(screen.getByRole('slider')).toHaveAttribute(
      'aria-valuenow',
      String(contextLengthKToSlider(32)),
    );
    // 常用档位刻度
    expect(screen.getByText('8k')).toBeInTheDocument();
    expect(screen.getByText('128k')).toBeInTheDocument();
    expect(screen.getByText('1M')).toBeInTheDocument();

    // 输入框填滑块够不到的具体值，滑块跟着走（两者绑定同一个表单值）
    await userEvent.clear(input);
    await userEvent.type(input, '200');
    expect(input).toHaveValue('200');
    expect(screen.getByRole('slider')).toHaveAttribute(
      'aria-valuenow',
      String(contextLengthKToSlider(200)),
    );
  });

  it('k 只取整数：位置换算与两端边界', () => {
    expect(CONTEXT_LENGTH_K_MAX).toBe(10_000);
    // 位置 0 是 1k，位置上限是 10000k（10M token），中间结果都是整数
    expect(sliderToContextLengthK(0)).toBe(1);
    expect(sliderToContextLengthK(CONTEXT_SLIDER_MAX)).toBe(
      CONTEXT_LENGTH_K_MAX,
    );
    for (const position of [0, 100, 376, 500, 700, 999]) {
      expect(Number.isInteger(sliderToContextLengthK(position))).toBe(true);
    }
    // 32k 附近：对数刻度下约 4 个位置换 1k（线性刻度在这个量级会跳几十 k）
    expect(sliderToContextLengthK(contextLengthKToSlider(32) + 4)).toBe(33);
    // 小于 1k 的值钉在最左端（契约允许，但 UI 不再提供小数）
    expect(contextLengthKToSlider(0)).toBe(0);
  });

  it('非 ollama 供应商即使打开下拉也不查本机模型', async () => {
    ollama.result = {
      data: { models: LOCAL_MODELS },
      isFetching: false,
      isError: false,
    };
    renderDrawer();

    // 点开下拉也不查：非 ollama 没有本机模型目录
    await userEvent.click(screen.getByLabelText('模型名称'));
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(ollama.lastBaseUrl).toBeUndefined();
    // 也没有「重新查询」入口可点
    expect(screen.queryByLabelText('重新查询本机模型')).not.toBeInTheDocument();
  });

  it('链路本地/云元数据 Base URL 直接阻止提交', async () => {
    renderDrawer();
    await userEvent.type(await screen.findByLabelText('模型名称'), 'metadata');
    await userEvent.type(screen.getByLabelText('API Key'), 'sk-secret');
    await userEvent.type(
      screen.getByLabelText('API Base URL'),
      'http://169.254.169.254/latest/meta-data',
    );
    await userEvent.click(screen.getByRole('button', { name: /创\s*建/ }));

    expect(
      await screen.findByText(BLOCKED_BASE_URL_MESSAGE),
    ).toBeInTheDocument();
    expect(mutations.create.mutateAsync).not.toHaveBeenCalled();
  });

  it('切换为 Ollama 后私网地址仍然警告（白名单对所有 vendor 生效）', async () => {
    renderDrawer();
    await userEvent.type(
      await screen.findByLabelText('API Base URL'),
      'http://127.0.0.1:8000/v1',
    );
    expect(
      await screen.findByText(PRIVATE_BASE_URL_MESSAGE),
    ).toBeInTheDocument();

    await userEvent.click(screen.getByLabelText('模型供应商'));
    await userEvent.click(await screen.findByText('Ollama'));

    await waitFor(() => {
      expect(screen.getByText(PRIVATE_BASE_URL_MESSAGE)).toBeInTheDocument();
    });
  });
});
