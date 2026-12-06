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
// 后端 e2e 用 `*.e2e-spec.ts` 命名（不是 `.spec.ts` 后缀），漏掉这一支等于
// 那批文件从未进过巡检：`.only`/`.skip`/零断言守卫对它们完全失效
const TEST_FILE = /\.(spec|test)\.[cm]?[jt]sx?$|\.e2e-spec\.[cm]?[jt]sx?$/;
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
// 浏览器驱动的套件（test/e2e 冒烟、test/stack 跨栈）常见「一个场景一个文件」的写法——
// 冒烟是「一个 it 循环遍历全路由」，跨栈是一条黄金路径，行数与该形状无关，不参与碎片判定
const E2E_PATH = /(^|\/)test\/(e2e|stack)\//;
// 影子守卫：spec 文件名与某个源文件名相同时，它就是「跟着源文件长出来」的文件。
// 这是测试数量随源文件线性膨胀的直接机制（实测每新增 1 个 src 文件配套 1.19 个 spec）。
// 覆盖率是聚合口径（未开 perFile），所以「新加函数必须新加文件」并非门禁要求，
// 而是习惯；这里把习惯的默认路径切断。
const SHADOW_SOURCES = [
  { testRoot: 'apps/backend/test', srcRoot: 'apps/backend/src' },
  { testRoot: 'apps/frontend/test', srcRoot: 'apps/frontend/src' },
  { testRoot: 'apps/desktop/test', srcRoot: 'apps/desktop/src' },
];
// 显式豁免：在文件里写 `audit-allow: shadow-spec` 并说明理由
const ALLOW_SHADOW = /audit-allow:\s*shadow-spec/;
const SRC_FILE = /\.(ts|tsx|js|jsx|mjs|cjs)$/;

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

/** 与 walk 相同但不按测试文件过滤，用于收集源文件名 */
async function* walkAll(dir) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* walkAll(full);
    else yield full;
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
const shadowSpecs = [];
const perDir = new Map();
let total = 0;

/** 收集每个应用 src/ 下的文件名 stem，用于识别「影子 spec」 */
const srcStems = new Map();
for (const { srcRoot } of SHADOW_SOURCES) {
  const stems = new Set();
  for await (const file of walkAll(path.join(ROOT, srcRoot))) {
    if (!SRC_FILE.test(file)) continue;
    stems.add(path.basename(file).replace(SRC_FILE, ''));
  }
  srcStems.set(srcRoot, stems);
}

/** 该 spec 是否是某个源文件的影子（文件名去掉 .spec/.test 后与源文件 stem 相同） */
function shadowOwnerOf(file) {
  const stem = path.basename(file).replace(/\.(spec|test)\.[cm]?[jt]sx?$/, '');
  for (const { testRoot, srcRoot } of SHADOW_SOURCES) {
    const absTest = path.join(ROOT, testRoot);
    if (!file.startsWith(absTest)) continue;
    if (srcStems.get(srcRoot)?.has(stem)) return srcRoot;
  }
  return null;
}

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

    if (!E2E_PATH.test(rel) && !ALLOW_SHADOW.test(raw)) {
      const owner = shadowOwnerOf(file);
      if (owner) shadowSpecs.push({ file: rel, srcRoot: owner });
    }

    const dir = path.dirname(rel);
    perDir.set(dir, (perDir.get(dir) ?? 0) + 1);
  }
}

/** 基线：存量豁免。每条碎片都要理由，否则等于把守卫关掉。 */
async function readBaseline() {
  if (!existsSync(BASELINE_PATH)) {
    return { maxSpecsPerDir: {}, fragments: {}, shadows: {} };
  }
  const parsed = JSON.parse(await readFile(BASELINE_PATH, 'utf8'));
  return {
    maxSpecsPerDir: parsed.maxSpecsPerDir ?? {},
    fragments: parsed.fragments ?? {},
    shadows: parsed.shadows ?? {},
  };
}

const baseline = await readBaseline();
const newFragments = fragments.filter((f) => !(f.file in baseline.fragments));
const baselineFiles = new Set(fragments.map((f) => f.file));
const staleFragments = Object.keys(baseline.fragments).filter(
  (file) => !baselineFiles.has(file),
);

const newShadows = shadowSpecs.filter((s) => !(s.file in baseline.shadows));
const shadowFiles = new Set(shadowSpecs.map((s) => s.file));
const staleShadows = Object.keys(baseline.shadows).filter(
  (file) => !shadowFiles.has(file),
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
        .map((f) => [f.file, baseline.fragments[f.file] ?? '存量碎片，待合并']),
    ),
    shadows: Object.fromEntries(
      shadowSpecs
        .sort((a, b) => a.file.localeCompare(b.file))
        .map((s) => [
          s.file,
          baseline.shadows[s.file] ?? '存量影子 spec，待按能力合并',
        ]),
    ),
  };
  await writeFile(BASELINE_PATH, JSON.stringify(next, null, 2) + '\n');
  console.log(
    `已写入基线：${Object.keys(next.fragments).length} 条存量碎片、${Object.keys(next.shadows).length} 条存量影子 spec、${Object.keys(next.maxSpecsPerDir).length} 个超预算目录`,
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
if (newShadows.length > 0) {
  console.log(
    `\n新增影子 spec（${newShadows.length}）——spec 文件名不要跟随源文件，按能力命名并合并进同域文件：`,
  );
  for (const s of newShadows) console.log(`  - ${s.file}`);
}
if (staleShadows.length > 0) {
  console.log(
    `\n影子基线过期（${staleShadows.length}）——这些文件已按能力改名/合并，删掉对应条目：`,
  );
  for (const file of staleShadows) console.log(`  - ${file}`);
}
const hardViolations =
  zeroAssertion.length +
  delegationOnly.length +
  focused.length +
  skipped.length +
  newFragments.length +
  overBudget.length +
  newShadows.length;
if (
  hardViolations === 0 &&
  staleFragments.length === 0 &&
  staleShadows.length === 0
) {
  console.log(
    '未发现零断言、纯委托、聚焦、跳过、新增碎片、新增影子或超预算目录。',
  );
}

if (process.argv.includes('--fail') && hardViolations > 0) {
  process.exitCode = 1;
}
