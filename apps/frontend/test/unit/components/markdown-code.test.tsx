import {
  MARKDOWN_COMPONENTS,
  STREAMING_MARKDOWN_COMPONENTS,
} from '@/components/code-block';
import {
  isLanguageReady,
  isLazyLanguage,
  loadLanguage,
} from '@/components/lib/prism-languages';
import type { ComponentProps } from '@ant-design/x-markdown';
import { render, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

/**
 * 聊天代码块：语言标签 / 复制按钮 / prism 分词 / 低频语言懒加载 / 流式态不分词。
 *
 * 为什么要有单测：这条链路失败时**不会报任何错**，只是静默退化成纯文本；而 e2e 在
 * dev server 上跑，语言包加载顺序与打包产物不同（e2e 也补了用例，两者互补）。
 */

const TS_SOURCE = 'const answer: number = 42;';

/** 低频语言表：与 components/lib/prism-languages.ts 的 LAZY_LOADERS 保持一致 */
const LOADABLE = [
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
] as const;
const PY_SOURCE = ['def add(a, b):', '    return a + b'].join('\n');

/** XMarkdown 注入的 domNode/streamStatus 与本组件无关，这里用最小占位 */
const props = (lang: string, content: string, block = true) =>
  ({ block, lang, children: content }) as unknown as ComponentProps;

const tokenSpans = (root: HTMLElement) =>
  root.querySelectorAll('pre code span span').length;

// 不按 aria-label 找：文案来自 XProvider 的 locale，单测里没有 Provider（默认英文）
const copyButton = (root: HTMLElement) =>
  root.querySelector('.ant-actions-copy');

const StaticCode = MARKDOWN_COMPONENTS.code;
const StreamingCode = STREAMING_MARKDOWN_COMPONENTS.code;

describe('聊天代码块', () => {
  it('静止态：语言标签 + 复制按钮 + prism token', () => {
    const { container, getByText } = render(
      <StaticCode {...props('ts title="示例"', TS_SOURCE)} />,
    );

    // info string 里的首个词经别名表归一化后作为标签（title= 之类的参数要丢掉）
    expect(getByText('typescript')).toBeTruthy();
    expect(copyButton(container)).toBeTruthy();
    expect(tokenSpans(container)).toBeGreaterThan(1);
  });

  it('流式态：只渲染纯文本，不做分词', () => {
    const { container, getByText } = render(
      <StreamingCode {...props('typescript', TS_SOURCE)} />,
    );

    // 壳（标签/复制）保留，但正文不该出现 prism token
    expect(getByText('typescript')).toBeTruthy();
    expect(tokenSpans(container)).toBe(0);
    expect(container.querySelector('pre code')?.textContent).toBe(TS_SOURCE);
  });

  it('未收录的语言：标签兜底 text，正文纯文本且不触发加载', () => {
    const { container, getByText } = render(
      <StaticCode {...props('fortran', 'print *, "hi"')} />,
    );

    expect(getByText('text')).toBeTruthy();
    expect(tokenSpans(container)).toBe(0);
  });

  it('低频语言：语言包加载落地后自动补上高亮，重挂也不回退', async () => {
    expect(isLazyLanguage('python')).toBe(true);

    const first = render(<StaticCode {...props('python', PY_SOURCE)} />);
    // 首帧是纯文本，语言包到位后重渲染出 token（无需用户操作）
    await waitFor(() => expect(tokenSpans(first.container)).toBeGreaterThan(1));

    // 重挂（流式态 → 静止态切换就是这条路径）后首帧就该是高亮：
    // 就绪态派生自模块级注册表，不会随组件卸载归零
    const second = render(<StaticCode {...props('python', PY_SOURCE)} />);
    expect(tokenSpans(second.container)).toBeGreaterThan(1);
  });

  it('语言包注册表：核心语言已就绪，低频语言按需加载且幂等', async () => {
    expect(isLanguageReady('typescript')).toBe(true);
    expect(isLanguageReady('javascript')).toBe(true);
    expect(isLanguageReady('fortran')).toBe(false);
    expect(isLazyLanguage('typescript')).toBe(false);
    expect(isLazyLanguage('fortran')).toBe(false);

    // 同一语言只导入一次：拿到同一个 Promise；未收录的语言直接返回 false
    expect(loadLanguage('python')).toBe(loadLanguage('python'));
    await expect(loadLanguage('python')).resolves.toBe(true);
    expect(isLanguageReady('python')).toBe(true);
    await expect(loadLanguage('fortran')).resolves.toBe(false);

    // 加载器表里每一条路径都要真能解析（写错路径只会在用户看到该语言时才暴露）
    const rest = LOADABLE.filter((name) => name !== 'python');
    const results = await Promise.all(rest.map((name) => loadLanguage(name)));
    expect(results).toEqual(rest.map(() => true));
    expect(rest.every((name) => isLanguageReady(name))).toBe(true);
  });
});
