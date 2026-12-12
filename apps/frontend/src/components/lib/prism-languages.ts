import javascript from 'react-syntax-highlighter/dist/esm/languages/prism/javascript.js';
import markup from 'react-syntax-highlighter/dist/esm/languages/prism/markup.js';
import tsx from 'react-syntax-highlighter/dist/esm/languages/prism/tsx.js';
import typescript from 'react-syntax-highlighter/dist/esm/languages/prism/typescript.js';
import SyntaxHighlighter from 'react-syntax-highlighter/dist/esm/prism-light.js';

/** 高频语言：对话里的代码块九成是这几种，随组件静态加载 */
const CORE_LANGUAGES: Record<string, unknown> = {
  javascript,
  markup,
  tsx,
  typescript,
};

/**
 * 低频语言：一语言一个加载器。路径写成静态字面量，Vite 才能各切一个 chunk —— 拼路径
 * （`languages/prism/${lang}`）既不可静态分析，也正是 `@ant-design/x` CodeHighlighter 报
 * "Failed to resolve module specifier" 的原因。
 */
const LAZY_LOADERS: Record<string, () => Promise<{ default: unknown }>> = {
  bash: () =>
    import('react-syntax-highlighter/dist/esm/languages/prism/bash.js'),
  css: () => import('react-syntax-highlighter/dist/esm/languages/prism/css.js'),
  diff: () =>
    import('react-syntax-highlighter/dist/esm/languages/prism/diff.js'),
  docker: () =>
    import('react-syntax-highlighter/dist/esm/languages/prism/docker.js'),
  go: () => import('react-syntax-highlighter/dist/esm/languages/prism/go.js'),
  java: () =>
    import('react-syntax-highlighter/dist/esm/languages/prism/java.js'),
  json: () =>
    import('react-syntax-highlighter/dist/esm/languages/prism/json.js'),
  jsx: () => import('react-syntax-highlighter/dist/esm/languages/prism/jsx.js'),
  markdown: () =>
    import('react-syntax-highlighter/dist/esm/languages/prism/markdown.js'),
  python: () =>
    import('react-syntax-highlighter/dist/esm/languages/prism/python.js'),
  rust: () =>
    import('react-syntax-highlighter/dist/esm/languages/prism/rust.js'),
  scss: () =>
    import('react-syntax-highlighter/dist/esm/languages/prism/scss.js'),
  sql: () => import('react-syntax-highlighter/dist/esm/languages/prism/sql.js'),
  yaml: () =>
    import('react-syntax-highlighter/dist/esm/languages/prism/yaml.js'),
};

/** 已注册（可分词）的语言；低频语言加载成功后加入 */
const ready = new Set(Object.keys(CORE_LANGUAGES));
/** 在途/已完成的加载任务，同一语言只导入一次 */
const loading = new Map<string, Promise<boolean>>();
const listeners = new Set<() => void>();

for (const [name, language] of Object.entries(CORE_LANGUAGES)) {
  SyntaxHighlighter.registerLanguage(name, language);
}

/** 供 useSyncExternalStore 订阅：语言注册表变化（低频语言加载完成）时通知 */
export function subscribeLanguages(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 该语言现在分词得出来吗（未注册的语言由调用方渲染成纯文本） */
export function isLanguageReady(language: string): boolean {
  return ready.has(language);
}

/** 该语言是否值得等一次按需加载（未收录的语言不该白等一次网络往返） */
export function isLazyLanguage(language: string): boolean {
  return language in LAZY_LOADERS;
}

/**
 * 按需加载一个低频语言包。成功返回 true 并通知订阅者重渲染；失败返回 false 且不标记就绪，
 * 于是调用方继续渲染纯文本，下次渲染还会重试。
 */
export function loadLanguage(language: string): Promise<boolean> {
  const cached = loading.get(language);
  if (cached) return cached;

  const loader = LAZY_LOADERS[language];
  if (!loader) return Promise.resolve(false);

  const task = loader()
    .then((module) => {
      SyntaxHighlighter.registerLanguage(language, module.default);
      ready.add(language);
      for (const listener of listeners) listener();
      return true;
    })
    .catch(() => {
      loading.delete(language);
      return false;
    });

  loading.set(language, task);
  return task;
}
