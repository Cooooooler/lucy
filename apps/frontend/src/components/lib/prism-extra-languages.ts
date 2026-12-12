import bash from 'react-syntax-highlighter/dist/esm/languages/prism/bash.js';
import css from 'react-syntax-highlighter/dist/esm/languages/prism/css.js';
import diff from 'react-syntax-highlighter/dist/esm/languages/prism/diff.js';
import docker from 'react-syntax-highlighter/dist/esm/languages/prism/docker.js';
import go from 'react-syntax-highlighter/dist/esm/languages/prism/go.js';
import java from 'react-syntax-highlighter/dist/esm/languages/prism/java.js';
import json from 'react-syntax-highlighter/dist/esm/languages/prism/json.js';
import jsx from 'react-syntax-highlighter/dist/esm/languages/prism/jsx.js';
import markdown from 'react-syntax-highlighter/dist/esm/languages/prism/markdown.js';
import python from 'react-syntax-highlighter/dist/esm/languages/prism/python.js';
import rust from 'react-syntax-highlighter/dist/esm/languages/prism/rust.js';
import scss from 'react-syntax-highlighter/dist/esm/languages/prism/scss.js';
import sql from 'react-syntax-highlighter/dist/esm/languages/prism/sql.js';
import yaml from 'react-syntax-highlighter/dist/esm/languages/prism/yaml.js';

/**
 * 低频 prism 语言包：由 `prism-languages.ts` 在代码块首次出现对应语言时整批动态导入，
 * 单独成文件才有独立 chunk —— 放进静态依赖会把十几个用不到的语言塞进每次进对话页的下载量。
 */
export const PRISM_EXTRA_LANGUAGES: Record<string, unknown> = {
  bash,
  css,
  diff,
  docker,
  go,
  java,
  json,
  jsx,
  markdown,
  python,
  rust,
  scss,
  sql,
  yaml,
};
