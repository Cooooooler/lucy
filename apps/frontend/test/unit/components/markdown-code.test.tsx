import {
  MARKDOWN_COMPONENTS,
  STREAMING_MARKDOWN_COMPONENTS,
} from '@/components/code-block';
import {
  isCoreLanguage,
  isExtraLanguage,
  loadExtraLanguages,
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

  it('低频语言：语言包懒加载落地后自动补上高亮', async () => {
    expect(isExtraLanguage('python')).toBe(true);

    const { container } = render(
      <StaticCode {...props('python', PY_SOURCE)} />,
    );

    // 首帧是纯文本，语言包到位后重渲染出 token（无需用户操作）
    await waitFor(() => expect(tokenSpans(container)).toBeGreaterThan(1));
  });

  it('语言包助手：核心/低频判定与整批加载幂等', async () => {
    expect(isCoreLanguage('typescript')).toBe(true);
    expect(isCoreLanguage('python')).toBe(false);
    expect(isExtraLanguage('typescript')).toBe(false);
    expect(isExtraLanguage('fortran')).toBe(false);

    // 整批只导入一次：重复调用拿到同一个 Promise
    expect(loadExtraLanguages()).toBe(loadExtraLanguages());
    await loadExtraLanguages();
  });
});
