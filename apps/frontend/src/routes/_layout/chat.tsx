import { errorStatusOf } from '@/api/client';
import { PageShell } from '@/components/page-shell';
import {
  useConversationList,
  useCreateConversation,
  useDeleteConversation,
  useRenameConversation,
} from '@/hooks/use-ai';
import { type ChatMessage, useChatStream } from '@/hooks/use-chat';
import { useLlmModelProviders } from '@/hooks/use-model-provider';
import { authStore } from '@/stores/auth.ts';
import {
  AppstoreOutlined,
  BugOutlined,
  CodeOutlined,
  DeleteOutlined,
  DownOutlined,
  EditOutlined,
  FileTextOutlined,
  OllamaFilled,
  OpenAIOutlined,
  PlusOutlined,
  RobotOutlined,
  SearchOutlined,
  UserOutlined,
} from '@ant-design/icons';
import {
  Actions,
  Bubble,
  type BubbleProps,
  type ConversationItemType,
  Conversations,
  type ConversationsProps,
  Prompts,
  Sender,
  type SenderProps,
  Think,
  Welcome,
} from '@ant-design/x';
import XMarkdown, { type ComponentProps } from '@ant-design/x-markdown';
import type { RoleType } from '@ant-design/x/es/bubble/interface';
import type { ThinkProps } from '@ant-design/x/es/think/Think';
import { CONVERSATION_TITLE_MAX_LENGTH } from '@lucy/shared';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useSelector } from '@tanstack/react-store';
import { useBoolean } from 'ahooks';
import {
  Alert,
  App,
  Avatar,
  Button,
  Dropdown,
  Flex,
  Input,
  type InputRef,
  Result,
  Spin,
  Splitter,
  Typography,
} from 'antd';
import dayjs from 'dayjs';
import {
  type ComponentRef,
  type CSSProperties,
  type FC,
  type ReactNode,
  type UIEvent,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import bash from 'react-syntax-highlighter/dist/esm/languages/prism/bash.js';
import css from 'react-syntax-highlighter/dist/esm/languages/prism/css.js';
import diff from 'react-syntax-highlighter/dist/esm/languages/prism/diff.js';
import docker from 'react-syntax-highlighter/dist/esm/languages/prism/docker.js';
import go from 'react-syntax-highlighter/dist/esm/languages/prism/go.js';
import java from 'react-syntax-highlighter/dist/esm/languages/prism/java.js';
import javascript from 'react-syntax-highlighter/dist/esm/languages/prism/javascript.js';
import json from 'react-syntax-highlighter/dist/esm/languages/prism/json.js';
import jsx from 'react-syntax-highlighter/dist/esm/languages/prism/jsx.js';
import markdown from 'react-syntax-highlighter/dist/esm/languages/prism/markdown.js';
import markup from 'react-syntax-highlighter/dist/esm/languages/prism/markup.js';
import python from 'react-syntax-highlighter/dist/esm/languages/prism/python.js';
import rust from 'react-syntax-highlighter/dist/esm/languages/prism/rust.js';
import scss from 'react-syntax-highlighter/dist/esm/languages/prism/scss.js';
import sql from 'react-syntax-highlighter/dist/esm/languages/prism/sql.js';
import tsx from 'react-syntax-highlighter/dist/esm/languages/prism/tsx.js';
import typescript from 'react-syntax-highlighter/dist/esm/languages/prism/typescript.js';
import yaml from 'react-syntax-highlighter/dist/esm/languages/prism/yaml.js';
import SyntaxHighlighter from 'react-syntax-highlighter/dist/esm/prism-light.js';

const { Text } = Typography;

/** 空状态快捷提问：点击只填入输入框（保留修改余地），不直接发送 */
const QUICK_PROMPTS = [
  {
    key: 'summary',
    icon: <FileTextOutlined />,
    label: '总结知识库里最近上传的文档',
  },
  { key: 'code', icon: <CodeOutlined />, label: '解释这段代码的性能瓶颈' },
  { key: 'debug', icon: <BugOutlined />, label: '帮我排查一个线上报错' },
  { key: 'write', icon: <EditOutlined />, label: '写一段产品更新说明' },
];

/**
 * 词槽模式（slotConfig）的助手模板：选中后输入框变成「skill 标签 + 内联填空」，
 * 提交时由 Sender 把填写结果拼成一段完整文本（onSubmit 第一个参数）。
 * 关闭 skill 标签即回到普通自由输入。
 */
type ChatAssistant = {
  key: string;
  label: string;
  icon: ReactNode;
  skill: NonNullable<SenderProps['skill']>;
  slotConfig: NonNullable<SenderProps['slotConfig']>;
};

type SlotNode = NonNullable<SenderProps['slotConfig']>[number];

/** 词槽节点构造器：模板里只写文案与选项，避免每个模板重复同一套对象字面量 */
const slotText = (value: string): SlotNode => ({ type: 'text', value });

const slotSelect = (
  key: string,
  options: string[],
  placeholder: string,
): SlotNode => ({
  type: 'select',
  key,
  props: { defaultValue: options[0], options, placeholder },
});

const slotFill = (
  key: string,
  defaultValue: string,
  placeholder: string,
): SlotNode => ({ type: 'content', key, props: { defaultValue, placeholder } });

const CHAT_ASSISTANTS: ChatAssistant[] = [
  {
    key: 'writing',
    label: '写作助手',
    icon: <EditOutlined />,
    skill: { value: 'writing', title: '写作助手' },
    slotConfig: [
      slotText('请帮我写一篇关于'),
      slotSelect('topic', ['校园', '旅行', '阅读'], '请输入主题'),
      slotText('的文章。要求是'),
      slotFill('words', '800', '[请输入字数]'),
      slotText('字。'),
    ],
  },
  {
    key: 'code',
    label: '代码助手',
    icon: <CodeOutlined />,
    skill: { value: 'code', title: '代码助手' },
    slotConfig: [
      slotText('请使用'),
      slotSelect('lang', ['TypeScript', 'Python', 'Java'], '请选择语言'),
      slotText('写一个'),
      slotFill('target', '小游戏', '[请输入要写的东西]'),
      slotText('。'),
    ],
  },
  {
    key: 'search',
    label: '深度搜索',
    icon: <SearchOutlined />,
    skill: { value: 'search', title: '深度搜索' },
    slotConfig: [
      slotText('请帮我搜索关于'),
      slotSelect('category', ['AI', '技术', '娱乐'], '请选择类别'),
      slotText('的新闻，并给出要点总结。'),
    ],
  },
];

/** 助手下拉菜单项：静态数据，放模块级避免每次渲染重建（Dropdown 会因此重渲染） */
const ASSISTANT_MENU_ITEMS = CHAT_ASSISTANTS.map((a) => ({
  key: a.key,
  icon: a.icon,
  label: a.label,
}));

/**
 * 代码块配色：颜色全部取 index.css 里的 --lucy-code-* 变量，亮/暗各一套，因此不必随主题切换；
 * 版式（等宽字体、横向滚动、行高）取自 antd 的 --ant-font-family-code 与 RSH 约定。
 */
const CODE_THEME: Record<string, CSSProperties> = {
  'pre[class*="language-"]': {
    margin: 0,
    padding: '12px 16px',
    background: 'var(--lucy-code-bg)',
    color: 'var(--lucy-code-text)',
    fontFamily: 'var(--ant-font-family-code)',
    fontSize: 12.5,
    lineHeight: 1.6,
    // 长行横向滚动而不是折行/被外层裁掉（Tailwind preflight 把 code/pre 设成等宽字体，
    // 这里连 whiteSpace 一起钉回 prism 的语义）
    whiteSpace: 'pre',
    minWidth: '100%',
    overflow: 'auto',
  },
  'code[class*="language-"]': {
    background: 'transparent',
    color: 'inherit',
    fontFamily: 'var(--ant-font-family-code)',
    fontSize: 'inherit',
    lineHeight: 2,
  },
  comment: { color: 'var(--lucy-code-muted)' },
  prolog: { color: 'var(--lucy-code-muted)' },
  doctype: { color: 'var(--lucy-code-muted)' },
  punctuation: { color: 'var(--lucy-code-muted)' },
  keyword: { color: 'var(--lucy-code-keyword)' },
  operator: { color: 'var(--lucy-code-keyword)' },
  builtin: { color: 'var(--lucy-code-number)' },
  boolean: { color: 'var(--lucy-code-number)' },
  number: { color: 'var(--lucy-code-number)' },
  'attr-name': { color: 'var(--lucy-code-number)' },
  string: { color: 'var(--lucy-code-string)' },
  'attr-value': { color: 'var(--lucy-code-string)' },
  function: { color: 'var(--lucy-code-function)' },
  'class-name': { color: 'var(--lucy-code-function)' },
  tag: { color: 'var(--lucy-code-tag)' },
};

/** 从 `language-xxx` 类名取语言标记（模块级，避免流式期间每帧重建 RegExp） */
const LANGUAGE_CLASS = /language-([\w+#.-]+)/;

/**
 * prism 只认自己的语言名，而 XMarkdown 交来的 `lang` 是 fenced code 的 info string
 * （可能是 `ts title="x"`、`js {1,3}` 或大写 `TS`）。这里只取首个词、转小写并映射常用别名；
 * 未收录的语言返回空串，代码块退化成不做高亮的纯 `<pre>`。
 */
const PRISM_LANG_ALIASES: Record<string, string> = {
  ts: 'typescript',
  typescript: 'typescript',
  tsx: 'tsx',
  js: 'javascript',
  jsx: 'jsx',
  mjs: 'javascript',
  javascript: 'javascript',
  json: 'json',
  bash: 'bash',
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  python: 'python',
  py: 'python',
  java: 'java',
  go: 'go',
  rust: 'rust',
  sql: 'sql',
  css: 'css',
  scss: 'scss',
  html: 'markup',
  xml: 'markup',
  yml: 'yaml',
  yaml: 'yaml',
  md: 'markdown',
  markdown: 'markdown',
  diff: 'diff',
  dockerfile: 'docker',
};

function normalizeLang(info: string | undefined): string {
  const key = (info ?? '').trim().toLowerCase().split(/\s+/)[0];
  return PRISM_LANG_ALIASES[key] ?? '';
}

/**
 * 这里按需静态注册 prism 语言包，而不是继续用 `@ant-design/x` 的 CodeHighlighter：
 * 后者「轻量模式」按语言名拼路径动态导入（`languages/prism/${lang}`），浏览器解析不了这类裸模块
 * 说明符、每次渲染都刷一条报错；而换它的全量模式又会把整份 refractor（全部 300 种语言，
 * 631 kB / 228 kB gzip）静态拖进 /chat。注册表只放代码块里真会出现的语言，未注册的语言
 * 由 RSH 自己兜底成纯文本。
 */
const PRISM_LANGUAGES: Record<string, unknown> = {
  bash,
  css,
  diff,
  docker,
  go,
  java,
  javascript,
  json,
  jsx,
  markdown,
  markup,
  python,
  rust,
  scss,
  sql,
  tsx,
  typescript,
  yaml,
};

for (const [name, language] of Object.entries(PRISM_LANGUAGES)) {
  SyntaxHighlighter.registerLanguage(name, language);
}

/**
 * 代码块渲染：块级 code 渲染成「语言标签 + 复制按钮 + 语法高亮」，行内 code 保持原样。
 * 组件与映射表都放在模块级，避免每次渲染产生新引用导致子树重建。
 */
const MarkdownCode: FC<ComponentProps> = ({
  className,
  children,
  block,
  lang,
}) => {
  const code = typeof children === 'string' ? children : '';

  if (!block || !code) {
    return <code className={className}>{children}</code>;
  }
  const language = normalizeLang(
    lang || LANGUAGE_CLASS.exec(className ?? '')?.[1],
  );
  // 行尾那个换行是 fenced code 自带的分隔符，渲染时会多出一行空白
  const source = code.replace(/\n$/, '');

  return (
    // 气泡底色也是灰的，加一道极浅描边 + 圆角把代码块和正文分开
    <div className="my-1 overflow-hidden rounded-lg border border-solid border-(--ant-color-border-secondary)">
      <div className="flex items-center justify-between bg-(--ant-color-fill-content) px-3 py-3 text-(--ant-color-text)">
        <span className="text-sm leading-[22px] font-semibold">
          {language || 'text'}
        </span>
        <Actions.Copy text={code} />
      </div>
      <div className="overflow-hidden bg-(--ant-color-bg-container)">
        {language ? (
          <SyntaxHighlighter language={language} style={CODE_THEME} wrapLines>
            {source}
          </SyntaxHighlighter>
        ) : (
          <pre
            className="m-0 overflow-auto px-4 py-3 text-[12.5px]"
            style={CODE_THEME['pre[class*="language-"]']}
          >
            <code>{source}</code>
          </pre>
        )}
      </div>
    </div>
  );
};

const MARKDOWN_COMPONENTS = { code: MarkdownCode };

/** 思考折叠块：思考进行中展开并闪烁；完成/历史默认收起，用户可手动切换 */
const ThinkingBlock = ({
  children,
  thinkingActive,
}: Readonly<ThinkProps & { thinkingActive: boolean }>) => {
  // override 记录用户手动切换；未手动时展开状态跟随 thinkingActive（思考中展开、完成/历史收起）
  const [override, setOverride] = useState<boolean | null>(null);
  const expanded = override ?? thinkingActive;
  return (
    <Think
      title="深度思考"
      loading={thinkingActive}
      blink={thinkingActive}
      expanded={expanded}
      onExpand={(v) => setOverride(v)}
    >
      {children}
    </Think>
  );
};

/**
 * 单条消息正文。必须是独立组件（PascalCase）：模块级普通函数每次调用都新建
 * `<XMarkdown>` 元素，流式期间每条 delta 会让全部历史消息整段重新解析 markdown；
 * 抽成组件后 React Compiler 可按 props 缓存，只有正在流式的那条需要重新解析。
 */
const MessageBody: FC<{
  content: string;
  thinking?: string;
  streaming?: boolean;
  truncated?: boolean;
}> = ({ content, thinking, streaming, truncated }) => {
  // 流式期间每条 delta 都会改动 content / thinking，整篇 markdown 解析是主要开销；
  // 用 deferred 值让输入等交互优先响应，连续 delta 只渲染最后一次
  const deferredContent = useDeferredValue(content);
  const deferredThinking = useDeferredValue(thinking);
  // 思考进行中 = 还在流式且尚未产出回答（用原始值判断，避免 defer 造成状态滞后）
  const thinkingActive = Boolean(thinking) && Boolean(streaming) && !content;
  return (
    <div className={'flex flex-col gap-2'}>
      {thinking ? (
        <ThinkingBlock thinkingActive={thinkingActive}>
          <XMarkdown
            content={deferredThinking}
            components={MARKDOWN_COMPONENTS}
          />
        </ThinkingBlock>
      ) : null}
      <XMarkdown content={deferredContent} components={MARKDOWN_COMPONENTS} />
      {truncated ? (
        <div className="text-xs text-amber-600">
          ⚠️ 回复被截断（已达长度上限），可重新发送后再试
        </div>
      ) : null}
    </div>
  );
};

const renderMarkdown: BubbleProps['contentRender'] = (content, info) => {
  // info.extraInfo 为完整 ChatMessage：ai 消息若带 thinking（深度思考）则用 Think 折叠展示
  const msg = (info?.extraInfo ?? {}) as ChatMessage;
  return (
    <MessageBody
      content={content}
      thinking={msg.thinking}
      streaming={msg.streaming}
      truncated={msg.truncated}
    />
  );
};

const ChatPage = () => {
  const { id } = Route.useSearch();
  const navigate = useNavigate();
  const conversations = useConversationList();
  const rename = useRenameConversation();
  const remove = useDeleteConversation();
  const { modal } = App.useApp();
  const [renamingKey, setRenamingKey] = useState<string | null>(null);

  const items = (conversations.data?.list ?? []).map((c) => ({
    key: c.id,
    label:
      renamingKey === c.id ? (
        <InlineRenameInput
          defaultValue={c.title ?? ''}
          onConfirm={(title) => {
            if (title) rename.mutate({ id: c.id, title });
            setRenamingKey(null);
          }}
          onCancel={() => setRenamingKey(null)}
        />
      ) : (
        (c.title ?? '新会话')
      ),
  }));

  function handleDelete(target: ConversationItemType) {
    modal.confirm({
      title: '删除会话',
      content: '删除后不可恢复，确认删除该会话？',
      okText: '删除',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: async () => {
        await remove.mutateAsync(target.key);
        // 删除的是当前会话时，回到新建会话
        if (target.key === id) {
          await navigate({
            to: '/chat',
            search: { id: undefined },
            replace: true,
          });
        }
      },
    });
  }

  const menuConfig: ConversationsProps['menu'] = (conversation) => ({
    items: [
      {
        label: '重命名',
        key: 'rename',
        icon: <EditOutlined />,
      },
      {
        label: '删除会话',
        key: 'delete',
        icon: <DeleteOutlined />,
        danger: true,
      },
    ],
    onClick: (itemInfo) => {
      itemInfo.domEvent.stopPropagation();
      if (itemInfo.key === 'rename') {
        setRenamingKey(conversation.key);
      } else if (itemInfo.key === 'delete') {
        handleDelete(conversation);
      }
    },
  });

  return (
    <PageShell height="fill" bleed>
      <Splitter className="h-full" collapsible={{ motion: true }}>
        <Splitter.Panel defaultSize="15%" min="15%" max="40%">
          <Conversations
            menu={menuConfig}
            items={items}
            activeKey={id}
            onActiveChange={(key) =>
              navigate({ to: '/chat', search: { id: key }, replace: true })
            }
            creation={{
              label: <Text ellipsis>新建会话</Text>,
              icon: <PlusOutlined />,
              onClick: () =>
                navigate({
                  to: '/chat',
                  search: { id: undefined },
                  replace: true,
                }),
            }}
          />
        </Splitter.Panel>
        <Splitter.Panel>
          <ChatMessagesArea id={id} />
        </Splitter.Panel>
      </Splitter>
    </PageShell>
  );
};

/**
 * # 行内重命名输入
 * 回车确认；失焦（点击外部）取消并恢复原标题。
 * doneRef 防止 Enter 提交后紧接着的 onBlur 又把取消分支执行一遍。
 */
const InlineRenameInput = ({
  defaultValue,
  onConfirm,
  onCancel,
}: Readonly<{
  defaultValue: string;
  onConfirm: (title: string) => void;
  onCancel: () => void;
}>) => {
  const [value, setValue] = useState(defaultValue);
  const inputRef = useRef<InputRef>(null);
  const doneRef = useRef(false);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  function commit() {
    if (doneRef.current) return;
    doneRef.current = true;
    onConfirm(value.trim());
  }

  function cancel() {
    if (doneRef.current) return;
    doneRef.current = true;
    onCancel();
  }

  return (
    <Input
      ref={inputRef}
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onPressEnter={commit}
      onBlur={cancel}
      onClick={(e) => e.stopPropagation()}
      size="small"
      className="w-full"
      maxLength={CONVERSATION_TITLE_MAX_LENGTH}
    />
  );
};

const ChatMessagesArea: FC<{ id: string | undefined }> = ({ id }) => {
  const {
    messages,
    streaming,
    isLoading,
    error,
    send,
    stop,
    modelProviderId: conversationModelId,
  } = useChatStream(id);
  const [value, setValue] = useState('');
  const [reasoning, setReasoning] = useState(true);
  const [creating, { setTrue: setCreatingTrue, setFalse: setCreatingFalse }] =
    useBoolean(false);
  const navigate = useNavigate();
  const create = useCreateConversation();
  const listRef = useRef<ComponentRef<typeof Bubble.List>>(null);
  const [atBottom, setAtBottom] = useState(true);

  // 模型选择：只列 LLM 类型（其它类型不能对话）。会话已带默认模型则用它，否则自动选最近配置的一个
  const { models, isLoading: modelsLoading } = useLlmModelProviders();
  const hasModels = models.length > 0;
  const defaultModelId = conversationModelId ?? models[0]?.id;
  // 用户在当前会话内的手动选择。以会话 id 归属，切换会话即失效回落默认——
  // 用赋值而非 effect 同步，避免 set-state-in-effect 的额外渲染
  const [modelOverride, setModelOverride] = useState<{
    conversationId?: string;
    id: string;
  }>();
  const modelProviderId =
    modelOverride && modelOverride.conversationId === id
      ? modelOverride.id
      : defaultModelId;
  const currentModelName = models.find((m) => m.id === modelProviderId)?.name;
  // 模型下拉项按 models 缓存：models 已在 hook 里保持引用稳定
  const modelMenuItems = useMemo(
    () => models.map((m) => ({ key: m.id, label: m.name })),
    [models],
  );

  // 词槽模式：选中助手后输入框变成「skill 标签 + 内联填空」，关掉 skill 标签回到自由输入。
  // 这两个派生值不手工记忆化：项目启用 React Compiler，普通表达式同样会被缓存
  const [assistantKey, setAssistantKey] = useState<string | null>(null);
  const assistant = CHAT_ASSISTANTS.find((a) => a.key === assistantKey);
  // 关闭按钮要能回到自由输入，因此 onClose 在这里补上；模板本身放在模块级
  const skill = assistant
    ? {
        ...assistant.skill,
        closable: { onClose: () => setAssistantKey(null) },
      }
    : undefined;
  const senderRef = useRef<ComponentRef<typeof Sender>>(null);

  // 响应式订阅 user：登录态变化时 header 昵称即时更新（get() 读取不会随 store 变更重渲染）
  const user = useSelector(authStore, (s) => s.user);

  const roles: RoleType = useMemo(() => {
    return {
      ai: {
        placement: 'start' as const,
        avatar: <Avatar icon={<OllamaFilled />} />,
        contentRender: renderMarkdown,
        header: <Text ellipsis>AI</Text>,
      },
      user: {
        placement: 'end' as const,
        avatar: <Avatar icon={<UserOutlined />} />,
        header: (_, info) => {
          const msg = info.extraInfo as ChatMessage;
          return (
            <div className="flex gap-2">
              <Text ellipsis>{user?.nickname ?? user?.username ?? ''}</Text>
              <Text ellipsis>
                {dayjs(msg.createdAt).format('YYYY-MM-DD HH:mm')}
              </Text>
            </div>
          );
        },
      },
    };
  }, [user]);

  /**
   * # 滚动事件处理
   * @param e
   * Bubble.List 会把 onScroll 转发到内部滚动盒（scrollBoxNativeElement）。
   * autoScroll 开启时滚动盒是 column-reverse，scrollTop 语义反转（0 = 底部，向上滚为负值），须分别判定。
   * 初始态 true（autoScroll 加载即贴底），之后状态只由滚动事件驱动，避免 effect 中同步 setState。
   */
  function handleScroll(e: UIEvent<HTMLDivElement>) {
    const el = e.currentTarget;
    const isReverse = getComputedStyle(el).flexDirection === 'column-reverse';
    const next = isReverse
      ? el.scrollTop >= -24
      : el.scrollHeight - el.scrollTop - el.clientHeight < 24;
    // 值未变化时返回原 state，跳过无谓的滚动重渲染
    setAtBottom((prev) => (prev === next ? prev : next));
  }

  /** 清空输入框：普通模式清受控值，词槽模式由 Sender 内部重置 */
  function clearInput() {
    senderRef.current?.clear?.();
    setValue('');
  }

  /** # 发送消息
   * @param text
   * 首条消息无感创建会话：若 id 缺省，先创建会话，再对新会话 id 发送消息；否则直接发送。
   * 词槽模式下 text 是 Sender 拼好的完整句子，两者形态一致。
   */
  async function handleSubmit(text: string) {
    const content = text.trim();
    // 廉价校验放在清空之前：空内容 / 无可用模型时保留用户输入
    if (!content || !modelProviderId) return;
    if (id) {
      clearInput();
      await send(id, content, { reasoning, modelProviderId });
      return;
    }
    setCreatingTrue();
    try {
      const conv = await create.mutateAsync();
      // 让选择跟随新会话，避免导航到新 id 后回落成默认模型
      setModelOverride({ conversationId: conv.id, id: modelProviderId });
      await navigate({ to: '/chat', search: { id: conv.id }, replace: true });
      // 会话创建成功后再清空：创建失败时用户输入不会被吞掉
      clearInput();
      void send(conv.id, content, { reasoning, modelProviderId });
    } finally {
      setCreatingFalse();
    }
  }

  /** 快捷提问只填入输入框（不直接发送），并聚焦以便继续编辑 */
  function fillPrompt(text: string) {
    setValue(text);
    senderRef.current?.focus?.();
  }

  // 派生 items 缓存：messages 未变时保持引用稳定，避免 Bubble.List 因无关 state 重渲染
  const items = useMemo(
    () =>
      messages.map((m) => ({
        key: m.id,
        role: m.role,
        content: m.error ?? m.content,
        loading: Boolean(m.streaming && !m.content && !m.thinking),
        streaming: Boolean(m.streaming),
        extraInfo: m,
      })),
    [messages],
  );

  if (isLoading) {
    return (
      <Flex className="h-full w-full" align="center" justify="center">
        <Spin />
      </Flex>
    );
  }
  if (error) {
    const isNotFound = errorStatusOf(error) === 404;
    return (
      <Result
        status="warning"
        title={isNotFound ? '会话不存在' : '加载失败'}
        subTitle={isNotFound ? '请检查会话 ID' : '请稍后重试'}
      />
    );
  }

  return (
    <Flex vertical className="h-full w-full">
      {id ? (
        <div className="relative min-h-0 flex-1 pt-6">
          {/* 左右撑满：消息列跟随面板宽度，仅保留内边距 */}
          <div className="h-full w-full px-6">
            <Bubble.List
              ref={listRef}
              items={items}
              role={roles}
              autoScroll
              onScroll={handleScroll}
              className="h-full pb-4"
              classNames={{ scroll: 'scrollbar-hide' }}
            />
          </div>
          {!atBottom && (
            <Button
              color="cyan"
              shape="circle"
              icon={<DownOutlined />}
              className="absolute! bottom-9 left-1/2 z-10 -translate-x-1/2 shadow-md"
              onClick={() =>
                listRef.current?.scrollTo({ top: 'bottom', behavior: 'smooth' })
              }
            />
          )}
        </div>
      ) : (
        <div className="relative flex min-h-0 flex-1 flex-col items-center justify-center gap-10 px-6">
          <Welcome
            variant="borderless"
            icon={<img src="/favicon.svg" alt="" className="size-14" />}
            title="你好，我是 Lucy"
            description="基于你的知识库回答问题，也可以直接开始一段普通对话。"
          />
          {/* 词槽模式下输入框已有模板，不再给自由提问的快捷入口 */}
          {assistant ? null : (
            <Prompts
              wrap
              items={QUICK_PROMPTS}
              onItemClick={(info) => fillPrompt(String(info.data.label ?? ''))}
            />
          )}
        </div>
      )}
      {!modelsLoading && !hasModels ? (
        <div className="w-full px-6 pb-2">
          <Alert
            type="warning"
            showIcon
            title="尚未配置可用模型"
            description="请先在「模型管理」中添加模型，并在聊天页选择后再开始对话。"
            action={
              <Button
                size="small"
                onClick={() => navigate({ to: '/integration/model-provider' })}
              >
                去配置模型
              </Button>
            }
          />
        </div>
      ) : null}
      {/* pt-2 / pb-8：输入框与消息区、视口下缘都留出呼吸空间，不贴边；宽度撑满面板 */}
      <div className="w-full px-6 pt-2 pb-8">
        <Sender
          ref={senderRef}
          skill={skill}
          slotConfig={assistant?.slotConfig}
          // 始终受控：词槽模式下 onChange 拿到的是拼好的整句，这里只做镜像。
          // 这样关掉 skill 标签回到自由输入时，刚填好的内容仍留在输入框里
          value={value}
          onChange={setValue}
          onSubmit={(text) => {
            void handleSubmit(text);
          }}
          // 发送按钮挪进 footer 右侧：与胶囊工具条同一行
          suffix={false}
          footer={(actionNode) => {
            return (
              <Flex justify="space-between" align="center">
                <Flex gap="small" align="center">
                  {/* 助手模板：选中即进入词槽模式，skill 标签上的 × 回到自由输入 */}
                  <Dropdown
                    menu={{
                      items: ASSISTANT_MENU_ITEMS,
                      selectedKeys: assistant ? [assistant.key] : [],
                      onClick: ({ key }) => setAssistantKey(key),
                    }}
                  >
                    <Sender.Switch
                      value={false}
                      icon={assistant?.icon ?? <AppstoreOutlined />}
                    >
                      {assistant?.label ?? '选择助手'}
                    </Sender.Switch>
                  </Dropdown>
                  {/* 模型：胶囊下拉，显示当前模型 */}
                  <Dropdown
                    disabled={modelsLoading || !hasModels}
                    menu={{
                      items: modelMenuItems,
                      selectedKeys: modelProviderId ? [modelProviderId] : [],
                      onClick: ({ key }) =>
                        setModelOverride({ conversationId: id, id: key }),
                    }}
                  >
                    <Sender.Switch value={false} icon={<RobotOutlined />}>
                      <span className="inline-block max-w-36 truncate align-middle">
                        {modelsLoading
                          ? '模型：加载中…'
                          : `模型：${currentModelName ?? '未选择'}`}
                      </span>
                    </Sender.Switch>
                  </Dropdown>
                  <Sender.Switch
                    value={reasoning}
                    checkedChildren={
                      <>
                        深度思考：
                        <span className="inline-flex w-7 justify-center">
                          开启
                        </span>
                      </>
                    }
                    unCheckedChildren={
                      <>
                        深度思考：
                        <span className="inline-flex w-7 justify-center">
                          关闭
                        </span>
                      </>
                    }
                    onChange={setReasoning}
                    icon={<OpenAIOutlined />}
                  />
                </Flex>
                <Flex align="center">
                  {/* 用定高细线而非 antd Divider：后者是 inline-block + 相对定位 + em 高度，
                      在 Flex 行里既不与发送按钮同高，也做不到垂直居中 */}
                  <span
                    aria-hidden
                    className="mx-1 h-5 w-px shrink-0 bg-(--ant-color-border)"
                  />
                  {actionNode}
                </Flex>
              </Flex>
            );
          }}
          loading={streaming ?? creating}
          onCancel={stop}
          disabled={modelsLoading || !hasModels}
          placeholder={
            modelsLoading
              ? '正在加载模型…'
              : hasModels
                ? '输入消息，Enter 发送'
                : '请先配置模型'
          }
        />
      </div>
    </Flex>
  );
};

export const Route = createFileRoute('/_layout/chat')({
  // /chat?id=<conversationId>：可选 id，缺省时首条消息无感创建会话
  validateSearch: (search: Record<string, unknown>) => ({
    id: typeof search.id === 'string' ? search.id : undefined,
  }),
  component: ChatPage,
});
