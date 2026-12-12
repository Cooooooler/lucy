/**
 * react-syntax-highlighter 不自带类型声明（DefinitelyTyped 那份只覆盖根入口与样式）。
 * 这里只声明本项目实际用到的两个入口：按需注册的 prism 轻量版高亮器，以及单个 prism 语言包。
 */
declare module 'react-syntax-highlighter/dist/esm/prism-light.js' {
  import type { CSSProperties, FC, ReactNode } from 'react';

  interface PrismLightProps {
    language: string;
    /** RSH 的样式表：键是 CSS 选择器（`pre[class*="language-"]`、`keyword` 等） */
    style?: Record<string, CSSProperties>;
    children?: ReactNode;
    wrapLines?: boolean;
    codeTagProps?: { style?: CSSProperties; className?: string };
  }

  const SyntaxHighlighter: FC<PrismLightProps> & {
    /** 注册一个 prism 语言包；键由语言包自身定义决定（别名如 `ts` 随之生效） */
    registerLanguage: (name: string, language: unknown) => void;
  };
  export default SyntaxHighlighter;
}

declare module 'react-syntax-highlighter/dist/esm/languages/prism/*' {
  const language: unknown;
  export default language;
}
