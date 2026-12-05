#!/usr/bin/env node
/**
 * 测试巡检：找出会随规模膨胀、却几乎不带回归价值的用例与布局。
 *
 * 1. 零断言：文件里没有任何 `expect(...)`，测试跑通与否不表达约束。
 * 2. 纯委托：controller spec 的断言全部是 `toHaveBeenCalled*`，只验证「参数被转交」，
 *    真正的行为应由 e2e 覆盖。
 * 3. 聚焦/跳过：`it.only` / `describe.only` 会让 CI 只跑一个子集却仍然全绿；
 *    `.skip` / `.todo` 则会把用例静默从门禁里摘掉，必须在提交前显式处置。
 * 4. 碎片化：spec 文件过小（行数或 it 块不足）说明它只是跟着某个源文件长出来的
 *    一对一影子文件。测试规模应当随「行为」增长，而不是随源文件数线性膨胀。
 * 5. 目录预算：单个目录堆 spec 的数量上限，避免又长出一条与源码目录一一对应的树。
 *
 * 4/5 是棘轮式守卫：存量豁免记录在 scripts/test-audit-baseline.json（每条都要写理由），
 * 新增违规才判失败；存量违规消失后基线条目应删除，否则会报「基线过期」。
 * 用 `node scripts/audit-tests.mjs --write-baseline` 在当前状态下重建基线。
 *
 * 默认只报告（退出码 0）；加 `--fail` 时在发现问题的情况下以退出码 1 结束，便于接入 CI。
 */
import { existsSync } from 'node:fs';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';

const ROOT = process.cwd();
const BASELINE_PATH = path.join(ROOT, 'scripts/test-audit-baseline.json');
const TARGETS = [
  'apps/backend/test',
  'apps/frontend/test',
  'apps/desktop/test',
  'packages',
];
const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  'coverage',
  '.turbo',
  'out',
]);
const TEST_FILE = /\.(spec|test)\.[cm]?[jt]sx?$/;
const EXPECT = /\bexpect\s*\(/g;
const MOCK_ASSERT = /\btoHaveBeenCalled[A-Za-z]*/g;
const FOCUSED = /\b(?:it|test|describe)\.only\s*\(/g;
const SKIPPED = /\b(?:it|test|describe)\.(?:skip|todo)\s*\(/g;
// 显式豁免：controller spec 断言的是参数映射/转换（不是原样透传）时，在文件里写
// `audit-allow: delegation-only` 说明理由，跳过「纯委托」判定。
const ALLOW_DELEGATION = /audit-allow:\s*delegation-only/;
// 碎片守卫的阈值：低于任一阈值即视为「跟着源文件长出来的影子 spec」
const MIN_LINES = 40;
const MIN_IT_BLOCKS = 3;
// 目录预算默认上限；具体目录可在基线里收紧
const DEFAULT_MAX_SPECS_PER_DIR = 14;
const IT_BLOCK = /^\s*(?:it|test)(?:\.each)?\s*\(/gm;
// e2e 常见「一个 it + 循环遍历全路由」的写法，行数与该形状无关，不参与碎片判定
const E2E_PATH = /(^|\/)test\/e2e\//;

async function* walk(dir) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else if (TEST_FILE.test(entry.name)) yield full;
  }
}

/** 去掉注释后再计数，避免文档注释里的 `toHaveBeenCalledWith` 之类造成误报 */
function stripComments(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

function countMatches(text, re) {
  return (text.match(re) ?? []).length;
}

const zeroAssertion = [];
const delegationOnly = [];
const focused = [];
const skipped = [];
const fragments = [];
const perDir = new Map();
let total = 0;

for (const target of TARGETS) {
  for await (const file of walk(path.join(ROOT, target))) {
    total += 1;
    const raw = await readFile(file, 'utf8');
    const text = stripComments(raw);
    const expects = countMatches(text, EXPECT);
    const mockAsserts = countMatches(text, MOCK_ASSERT);
    const rel = path.relative(ROOT, file).replaceAll('\\', '/');

    if (countMatches(text, FOCUSED) > 0) focused.push(rel);
    if (countMatches(text, SKIPPED) > 0) skipped.push(rel);

    if (expects === 0) {
      zeroAssertion.push(rel);
    } else if (
      file.endsWith('.controller.spec.ts') &&
      mockAsserts >= expects &&
      !ALLOW_DELEGATION.test(raw)
    ) {
      delegationOnly.push(rel);
    }

    if (!E2E_PATH.test(rel)) {
      const lines = raw.split('\n').length;
      const itBlocks = countMatches(text, IT_BLOCK);
      if (lines < MIN_LINES || itBlocks < MIN_IT_BLOCKS) {
        fragments.push({ file: rel, lines, itBlocks });
      }
    }

    const dir = path.dirname(rel);
    perDir.set(dir, (perDir.get(dir) ?? 0) + 1);
  }
}

/** 基线：存量豁免。每条碎片都要理由，否则等于把守卫关掉。 */
async function readBaseline() {
  if (!existsSync(BASELINE_PATH)) {
    return { maxSpecsPerDir: {}, fragments: {} };
  }
  const parsed = JSON.parse(await readFile(BASELINE_PATH, 'utf8'));
  return {
    maxSpecsPerDir: parsed.maxSpecsPerDir ?? {},
    fragments: parsed.fragments ?? {},
  };
}

const baseline = await readBaseline();
const newFragments = fragments.filter((f) => !(f.file in baseline.fragments));
const baselineFiles = new Set(fragments.map((f) => f.file));
const staleFragments = Object.keys(baseline.fragments).filter(
  (file) => !baselineFiles.has(file),
);

const overBudget = [];
for (const [dir, count] of [...perDir].sort()) {
  const cap = baseline.maxSpecsPerDir[dir] ?? DEFAULT_MAX_SPECS_PER_DIR;
  if (count > cap) overBudget.push({ dir, count, cap });
}

if (process.argv.includes('--write-baseline')) {
  const next = {
    maxSpecsPerDir: Object.fromEntries(
      [...perDir]
        .filter(([, count]) => count > DEFAULT_MAX_SPECS_PER_DIR)
        .sort(([a], [b]) => a.localeCompare(b)),
    ),
    fragments: Object.fromEntries(
      fragments
        .sort((a, b) => a.file.localeCompare(b.file))
        .map((f) => [f.file, '存量碎片，合并进同域 spec 后删除本条目']),
    ),
  };
  await writeFile(BASELINE_PATH, JSON.stringify(next, null, 2) + '\n');
  console.log(
    `已写入基线：${Object.keys(next.fragments).length} 条存量碎片、${Object.keys(next.maxSpecsPerDir).length} 个超预算目录`,
  );
  process.exit(0);
}

console.log(`扫描测试文件：${total} 个`);
if (zeroAssertion.length > 0) {
  console.log(`\n零断言（${zeroAssertion.length}）：`);
  for (const file of zeroAssertion) console.log(`  - ${file}`);
}
if (delegationOnly.length > 0) {
  console.log(`\n纯委托 controller 断言（${delegationOnly.length}）：`);
  for (const file of delegationOnly) console.log(`  - ${file}`);
}
if (focused.length > 0) {
  console.log(`\n聚焦用例 .only（${focused.length}）：`);
  for (const file of focused) console.log(`  - ${file}`);
}
if (skipped.length > 0) {
  console.log(`\n跳过用例 .skip/.todo（${skipped.length}）：`);
  for (const file of skipped) console.log(`  - ${file}`);
}
if (newFragments.length > 0) {
  console.log(
    `\n新增碎片 spec（${newFragments.length}）——合并进同域 spec，或写进基线并说明理由：`,
  );
  for (const f of newFragments) {
    console.log(`  - ${f.file}（${f.lines} 行 / ${f.itBlocks} 个 it）`);
  }
}
if (overBudget.length > 0) {
  console.log(`\n目录超出 spec 数量预算（${overBudget.length}）：`);
  for (const d of overBudget) {
    console.log(`  - ${d.dir}：${d.count} 个（上限 ${d.cap}）`);
  }
}
if (staleFragments.length > 0) {
  console.log(
    `\n基线过期（${staleFragments.length}）——这些文件已不再碎片，删掉对应条目：`,
  );
  for (const file of staleFragments) console.log(`  - ${file}`);
}
const hardViolations =
  zeroAssertion.length +
  delegationOnly.length +
  focused.length +
  skipped.length +
  newFragments.length +
  overBudget.length;
if (hardViolations === 0 && staleFragments.length === 0) {
  console.log('未发现零断言、纯委托、聚焦、跳过、新增碎片或超预算目录。');
}

if (process.argv.includes('--fail') && hardViolations > 0) {
  process.exitCode = 1;
}
