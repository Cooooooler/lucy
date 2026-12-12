import {
  isLanguageReady,
  isLazyLanguage,
  loadLanguage,
  subscribeLanguages,
} from '@/components/lib/prism-languages';
import { Actions } from '@ant-design/x';
import type { ComponentProps } from '@ant-design/x-markdown';
import {
  type CSSProperties,
  type FC,
  useEffect,
  useSyncExternalStore,
} from 'react';
import SyntaxHighlighter from 'react-syntax-highlighter/dist/esm/prism-light.js';

/**
 * 聊天消息里的代码块：语言标签 + 复制按钮 + 语法高亮。
 * 单独成文件是为了能被单测直接渲染（chat 路由组件依赖 query/router，成本高得多）。
 */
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
 * 代码块：语言标签 + 复制按钮 + 语法高亮，行内 code 不经过这里。
 * `highlight` 为 false 时只渲染等宽纯文本——流式期间每条 delta 都会重跑一次 prism 分词，
 * 长代码块上是 O(n²) 的主线程开销，等文本不再变化时再分词。
 */
/** 只取 XMarkdown 交给 code 组件的字段：domNode / streamStatus 与本组件无关，也便于单测直接渲染 */
type CodeBlockProps = Pick<
  ComponentProps,
  'className' | 'children' | 'block' | 'lang'
> & {
  /** 静止态才分词；流式期间每条 delta 都分词会把长代码块拖成 O(n²) */
  highlight: boolean;
};

export const CodeBlock: FC<CodeBlockProps> = ({
  className,
  children,
  block,
  lang,
  highlight,
}) => {
  const code = typeof children === 'string' ? children : '';
  const language = normalizeLang(
    lang || LANGUAGE_CLASS.exec(className ?? '')?.[1],
  );

  // 就绪态从模块级注册表派生（不是组件 state）：流式态与静止态切换会让 CodeBlock 重挂，
  // 用 state 记会让已注册的语言先回退成纯文本一帧、还会丢掉横向滚动位置。
  const languageReady = useSyncExternalStore(subscribeLanguages, () =>
    isLanguageReady(language),
  );
  // 一出现就预取，和「现在要不要分词」解耦：流式期间不分词，但语言包可以先下载好，
  // 等文本稳定时不必再多等一轮网络往返。
  const needsLoad = !languageReady && isLazyLanguage(language);
  useEffect(() => {
    if (!needsLoad) return;
    // 失败时不置就绪：继续渲染纯文本，下次渲染还会重试
    void loadLanguage(language);
  }, [needsLoad, language]);

  if (!block || !code) {
    return <code className={className}>{children}</code>;
  }
  // 行尾那个换行是 fenced code 自带的分隔符，渲染时会多出一行空白
  const source = code.replace(/\n$/, '');
  const highlighted = highlight && languageReady;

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
        {highlighted ? (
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

/** 静止态：完整高亮 */
const MarkdownCode: FC<ComponentProps> = (props) => (
  <CodeBlock {...props} highlight />
);

/** 流式态：只渲染纯文本，避免每条 delta 都重新分词 */
const StreamingMarkdownCode: FC<ComponentProps> = (props) => (
  <CodeBlock {...props} highlight={false} />
);

// 两个映射表都是模块级常量：XMarkdown 的 components 引用一变，整篇 markdown 会重新解析
export const MARKDOWN_COMPONENTS = { code: MarkdownCode };
export const STREAMING_MARKDOWN_COMPONENTS = { code: StreamingMarkdownCode };
