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

/** 低频语言名（与代码块别名表归一化后的值一致）：首次出现时整批懒加载 */
const EXTRA_LANGUAGE_NAMES = new Set([
  'bash',
  'css',
  'diff',
  'docker',
  'go',
  'java',
  'json',
  'jsx',
  'markdown',
  'python',
  'rust',
  'scss',
  'sql',
  'yaml',
]);

for (const [name, language] of Object.entries(CORE_LANGUAGES)) {
  SyntaxHighlighter.registerLanguage(name, language);
}

let extraLoading: Promise<void> | undefined;

/** 该语言是否已经静态注册（高频语言），不需要走懒加载 */
export function isCoreLanguage(language: string): boolean {
  return language in CORE_LANGUAGES;
}

/** 该语言是否属于低频批次（未注册的语言不该白等一次动态导入） */
export function isExtraLanguage(language: string): boolean {
  return EXTRA_LANGUAGE_NAMES.has(language);
}

/**
 * 首次遇到低频语言时整批加载语言包。整批只导入一次（模块级 Promise 去重）；
 * 失败时清掉缓存，让下一次渲染还能重试。
 */
export function loadExtraLanguages(): Promise<void> {
  extraLoading ??= import('./prism-extra-languages.js')
    .then(({ PRISM_EXTRA_LANGUAGES }) => {
      for (const [name, language] of Object.entries(PRISM_EXTRA_LANGUAGES)) {
        SyntaxHighlighter.registerLanguage(name, language);
      }
    })
    .catch(() => {
      extraLoading = undefined;
    });
  return extraLoading;
}
