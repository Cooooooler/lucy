import { errorMessageOf } from '@/api/client';
import type {
  CreateModelProviderRequest,
  ModelProvider,
  ModelProviderProtocol,
  ModelProviderType,
  ModelProviderVendor,
  OllamaModel,
} from '@/api/types';
import {
  BLOCKED_BASE_URL_MESSAGE,
  classifyBaseUrlHost,
  PRIVATE_BASE_URL_MESSAGE,
} from '@/components/model-provider/base-url-guard.ts';
import { ContextLengthField } from '@/components/model-provider/context-length-field.tsx';
import {
  fromContextLengthK,
  toContextLengthK,
} from '@/components/model-provider/context-length.ts';
import {
  MODEL_TYPE_OPTIONS,
  PROTOCOL_OPTIONS,
  VENDOR_DEFAULT_BASE_URL,
  VENDOR_DEFAULT_BASE_URLS,
  VENDOR_OPTIONS,
} from '@/components/model-provider/model-provider-labels.ts';
import {
  useCreateModelProvider,
  useOllamaModels,
  useUpdateModelProvider,
} from '@/hooks/use-model-provider';
import { ReloadOutlined } from '@ant-design/icons';
import {
  MODEL_API_KEY_MAX_LENGTH,
  MODEL_BASE_URL_MAX_LENGTH,
  MODEL_PROVIDER_NAME_MAX_LENGTH,
} from '@lucy/shared';
import { useDebounce } from 'ahooks';
import {
  App,
  AutoComplete,
  Button,
  Drawer,
  Form,
  Input,
  Segmented,
  Select,
  Tooltip,
} from 'antd';
import { useMemo, useState, type FC } from 'react';

type ModelProviderFormDrawerProps = {
  open: boolean;
  mode: 'create' | 'edit';
  /** 编辑态的当前模型；创建态不传 */
  model?: ModelProvider;
  onClose: () => void;
};

type FormValues = {
  name: string;
  vendor: ModelProviderVendor;
  type: ModelProviderType;
  apiKey?: string;
  baseUrl: string;
  protocol: ModelProviderProtocol;
  contextLength: number;
};

// 正则提到模块作用域：isHttpUrl 在渲染期被调用，写在函数体里每次都会新建 RegExp
const HTTP_URL_RE = /^https?:\/\/\S+$/;

/** 表单里的地址是否已经成形到可以外呼（避免每敲一个字符都发请求） */
const isHttpUrl = (value: unknown): value is string =>
  typeof value === 'string' && HTTP_URL_RE.test(value.trim());

/** 模型类型 ↔ Ollama capability：嵌入模型与对话模型不能互相顶替 */
function capabilityOf(type: ModelProviderType): string {
  return type === 'text-embedding' ? 'embedding' : 'completion';
}

/**
 * 本机模型 → 下拉选项。
 *
 * 按当前「模型类型」过滤；老版本 Ollama 不报 capabilities，此时不过滤——
 * 宁可多列，也不要给出一个空列表让用户以为没有模型。
 */
function ollamaOptions(models: OllamaModel[], type: ModelProviderType) {
  const wanted = capabilityOf(type);
  return models.flatMap((m) =>
    m.capabilities.length === 0 || m.capabilities.includes(wanted)
      ? [
          {
            value: m.name,
            label: (
              <div className="flex items-center justify-between gap-3">
                <span>{m.name}</span>
                <span className="text-xs text-gray-400">
                  {[m.parameterSize, m.quantizationLevel]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </div>
            ),
          },
        ]
      : [],
  );
}

/** 本机模型下拉的空态文案：区分「地址没填好 / 查询中 / 查失败 / 真没有匹配」 */
function ollamaNoOptionsText(
  lookupUrl: string | undefined,
  isFetching: boolean,
  isError: boolean,
): string {
  if (!lookupUrl) return '先填好 API Base URL 再查询本机模型';
  if (isFetching) return '查询中…';
  if (isError) return '未取到本机模型，可手动输入';
  return '本机没有该类型可用的模型';
}

type ModelNameInputProps = {
  vendor: ModelProviderVendor;
  type: ModelProviderType;
  /** 以下三项由 Form.Item 注入，转交给 AutoComplete/Input */
  id?: string;
  value?: string;
  onChange?: (value: string) => void;
};

/**
 * 模型名称输入：ollama 时挂本机模型下拉。
 *
 * 单独成组件，是为了把 `Form.useWatch('baseUrl')` 的订阅关在这一项里：挂在抽屉根部时
 * Base URL 每敲一个字符都会让整份抽屉（7 个 Form.Item、滑块、下拉）重渲染一次——
 * `useDebounce` 只减少了外呼，减少不了渲染。
 *
 * 下拉是**懒加载**的：不打开发下拉就不外呼，改地址也不消耗限流配额；地址再防抖 400ms，
 * 因为点开下拉的瞬间地址可能正改到一半。
 */
const ModelNameInput: FC<ModelNameInputProps> = ({
  vendor,
  type,
  id,
  value,
  onChange,
}) => {
  const form = Form.useFormInstance<FormValues>();
  const [modelsOpen, setModelsOpen] = useState(false);
  const baseUrlValue = Form.useWatch('baseUrl', form);
  const debouncedBaseUrl = useDebounce(baseUrlValue, { wait: 400 });
  const lookupUrl =
    vendor === 'ollama' && isHttpUrl(debouncedBaseUrl)
      ? debouncedBaseUrl.trim()
      : undefined;
  // key 只跟地址走，开合只控制要不要发：关闭态点刷新才不会落到空地址那一格缓存
  const catalog = useOllamaModels(lookupUrl, { enabled: modelsOpen });
  const options = useMemo(
    () => ollamaOptions(catalog.data?.models ?? [], type),
    [catalog.data, type],
  );

  /** 选中本机模型：顺带回填 Ollama 自报的上下文长度（换算成 k；用户仍可改） */
  const handleSelect = (picked: string) => {
    const hit = catalog.data?.models.find((m) => m.name === picked);
    if (!hit || hit.contextLength <= 0) return;
    form.setFieldValue('contextLength', toContextLengthK(hit.contextLength));
    // setFieldValue 不校验：补一次，否则字段会在有值的情况下留着红色的必填报错
    void form.validateFields(['contextLength']).catch(() => undefined);
  };

  return (
    <AutoComplete
      id={id}
      value={value}
      onChange={onChange}
      options={options}
      placeholder={
        vendor === 'ollama'
          ? '选择本机模型，或直接输入模型名'
          : '如 gpt-4o-mini'
      }
      onSelect={handleSelect}
      onOpenChange={setModelsOpen}
      notFoundContent={
        vendor === 'ollama'
          ? ollamaNoOptionsText(lookupUrl, catalog.isFetching, catalog.isError)
          : undefined
      }
    >
      <Input
        maxLength={MODEL_PROVIDER_NAME_MAX_LENGTH}
        suffix={
          // 手填/改完地址后不必关掉下拉再打开：点后缀图标强制重查一次
          vendor === 'ollama' ? (
            <Tooltip
              title={
                catalog.isError
                  ? '重新查询本机模型（上次失败，也可手动输入）'
                  : '重新查询本机模型'
              }
            >
              <ReloadOutlined
                aria-label="重新查询本机模型"
                role="button"
                spin={catalog.isFetching}
                className="cursor-pointer text-gray-400 hover:text-[#45b7d1]"
                onClick={() => {
                  if (lookupUrl) void catalog.refetch();
                }}
              />
            </Tooltip>
          ) : undefined
        }
      />
    </AutoComplete>
  );
};

/**
 * 单例模型表单抽屉：创建/编辑共用一套 Form 与 mutation。
 *
 * 开关与目标由路由持有（卡片/工具栏只发意图）。`destroyOnHidden` + `preserve={false}` +
 * `key={mode + id}` 保证切换对象时不残留上一次的字段值。
 * 编辑态 API Key 留空表示不修改（沿用后端 PATCH 语义）。
 */
export const ModelProviderFormDrawer: FC<ModelProviderFormDrawerProps> = ({
  open,
  mode,
  model,
  onClose,
}) => {
  const { message } = App.useApp();
  const [form] = Form.useForm<FormValues>();
  // 两个 mutation 无条件调用，保证 hooks 顺序稳定；按 mode 选用
  const createMutation = useCreateModelProvider();
  const updateMutation = useUpdateModelProvider();
  const isEdit = mode === 'edit';
  // 协议只对 OpenAI 生效（responses → ChatOpenAI.useResponsesApi），故仅 OpenAI 的 LLM 展示
  const type = Form.useWatch('type', form) ?? model?.type ?? 'llm';
  const vendor = Form.useWatch('vendor', form) ?? model?.vendor ?? 'openai';
  const showProtocol = type === 'llm' && vendor === 'openai';
  // ollama 通常免鉴权，Key 选填；其余供应商必填
  const apiKeyRequired = vendor !== 'ollama';
  /** 切换供应商时回填默认 Base URL（用户已手填其它值则不覆盖） */
  const handleVendorChange = (next: ModelProviderVendor) => {
    const current = form.getFieldValue('baseUrl') as string | undefined;
    if (!current || VENDOR_DEFAULT_BASE_URLS.has(current)) {
      form.setFieldValue('baseUrl', VENDOR_DEFAULT_BASE_URL[next]);
      // setFieldValue 不触发校验：不补这一次，之前残留的必填报错会一直挂在有值的字段上，
      // 新地址的私网/回环提示也不会出现。hard error 由 antd 自己展示，这里吞掉 rejection。
      void form.validateFields(['baseUrl']).catch(() => undefined);
    }
  };

  const handleSubmit = async () => {
    let values: FormValues;
    try {
      values = await form.validateFields();
    } catch {
      // 校验未通过：表单自身会展示错误提示
      return;
    }
    const apiKey = values.apiKey?.trim();
    // 协议只对 OpenAI 的 LLM 有意义：其余情况不发送（创建时后端取默认，编辑时保留原值）
    const sendProtocol = values.type === 'llm' && values.vendor === 'openai';
    const base: Omit<CreateModelProviderRequest, 'apiKey'> = {
      name: values.name.trim(),
      type: values.type,
      vendor: values.vendor,
      baseUrl: values.baseUrl.trim(),
      // 表单以 k 录入，接口/数据库要 token 数
      contextLength: fromContextLengthK(values.contextLength),
      ...(sendProtocol ? { protocol: values.protocol } : {}),
    };
    try {
      if (isEdit && model) {
        // 编辑态省略 apiKey 表示不修改（后端 PATCH 语义）
        await updateMutation.mutateAsync({
          id: model.id,
          input: apiKey ? { ...base, apiKey } : base,
        });
      } else {
        if (values.vendor !== 'ollama' && !apiKey) {
          form.setFields([{ name: 'apiKey', errors: ['请输入 API Key'] }]);
          return;
        }
        // ollama 留空则不发送 apiKey（后端存空串）
        await createMutation.mutateAsync(apiKey ? { ...base, apiKey } : base);
      }
      onClose();
    } catch (e) {
      message.error(
        errorMessageOf(
          e,
          isEdit ? '更新失败，请稍后重试' : '创建失败，请稍后重试',
        ),
      );
    }
  };

  return (
    <Drawer
      title={isEdit ? '编辑模型' : '新增模型'}
      size="large"
      open={open}
      destroyOnHidden
      onClose={onClose}
      footer={
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>取消</Button>
          <Button
            type="primary"
            loading={
              isEdit ? updateMutation.isPending : createMutation.isPending
            }
            onClick={handleSubmit}
          >
            {isEdit ? '保存' : '创建'}
          </Button>
        </div>
      }
    >
      <Form
        key={mode + (model?.id ?? '')}
        form={form}
        layout="vertical"
        preserve={false}
        initialValues={{
          name: model?.name ?? '',
          vendor: model?.vendor ?? 'openai',
          type: model?.type ?? 'llm',
          baseUrl: model?.baseUrl ?? '',
          protocol: model?.protocol ?? 'chat-completions',
          // 默认 32k（= 32000 token）：与 UI 的整数 k 同口径
          contextLength: toContextLengthK(model?.contextLength ?? 32_000),
        }}
      >
        <Form.Item
          name="name"
          label="模型名称"
          rules={[
            { required: true, whitespace: true, message: '请输入模型名称' },
          ]}
        >
          <ModelNameInput vendor={vendor} type={type} />
        </Form.Item>
        <Form.Item
          name="vendor"
          label="模型供应商"
          rules={[{ required: true, message: '请选择模型供应商' }]}
        >
          <Select options={VENDOR_OPTIONS} onChange={handleVendorChange} />
        </Form.Item>
        <Form.Item name="type" label="模型类型" rules={[{ required: true }]}>
          <Select options={MODEL_TYPE_OPTIONS} />
        </Form.Item>
        <Form.Item
          name="apiKey"
          label="API Key"
          rules={
            isEdit || !apiKeyRequired
              ? []
              : [{ required: true, message: '请输入 API Key' }]
          }
        >
          <Input.Password
            maxLength={MODEL_API_KEY_MAX_LENGTH}
            autoComplete="new-password"
            placeholder={
              isEdit
                ? '留空表示不修改'
                : apiKeyRequired
                  ? '请输入 API Key'
                  : 'Ollama 可留空'
            }
          />
        </Form.Item>
        <Form.Item
          name="baseUrl"
          label="API Base URL"
          // 不给 dependencies={['vendor']}：antd 的依赖校验用的是回填**之前**的值，会留下
          // 一条永不清除的必填报错；回填后的校验由 handleVendorChange 显式发起。
          rules={[
            {
              required: true,
              whitespace: true,
              message: '请输入 API Base URL',
            },
            { type: 'url', message: '请输入合法的 http/https 地址' },
            // 链路本地/云元数据：后端任何策略下都拒绝，硬错误
            {
              validator: async (_rule, value: unknown) => {
                if (
                  typeof value === 'string' &&
                  classifyBaseUrlHost(value) === 'blocked'
                ) {
                  throw new Error(BLOCKED_BASE_URL_MESSAGE);
                }
              },
            },
            // 私网/回环：所有 vendor（含 ollama）都只给警告——服务端白名单前端不可见，
            // 最终是否放行由后端裁决（未放行时 400 会带同样的原因）
            {
              warningOnly: true,
              validator: async (_rule: unknown, value: unknown) => {
                if (
                  typeof value === 'string' &&
                  classifyBaseUrlHost(value) === 'private'
                ) {
                  throw new Error(PRIVATE_BASE_URL_MESSAGE);
                }
              },
            },
          ]}
        >
          <Input
            maxLength={MODEL_BASE_URL_MAX_LENGTH}
            placeholder={`如 ${VENDOR_DEFAULT_BASE_URL[vendor]}`}
          />
        </Form.Item>
        {showProtocol ? (
          <Form.Item name="protocol" label="API 协议">
            <Segmented options={PROTOCOL_OPTIONS} block />
          </Form.Item>
        ) : null}
        <Form.Item
          name="contextLength"
          label="模型上下文长度（k）"
          rules={[{ required: true, message: '请输入上下文长度' }]}
        >
          <ContextLengthField />
        </Form.Item>
      </Form>
    </Drawer>
  );
};
