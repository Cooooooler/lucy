#!/usr/bin/env node
/**
 * 发布产物门禁：把每个「可发布包」真实 pack 成 tarball，再断言 package.json 里声明的
 * 每个入口（exports 各条件、main/module/types、bin）**都真的在 tarball 里**。
 *
 * 挡的是只有消费者才会踩到的静默故障：@coool/redis-nest 的 exports.types 曾指向
 * ./src/index.ts，而 files 只有 ["dist"] —— 包能装、import 能跑，但 moduleResolution
 * 为 node16/nodenext/bundler 的消费者解析类型时直接失败，而 CI 里没有任何东西能发现。
 *
 * 同时挡依赖协议泄漏：dependencies / peerDependencies 里出现 catalog:/workspace:/file:/link:
 * 会让 registry 上的包不可安装（本仓全用 pnpm catalog，pack 时已被 pnpm 替换，这里只是设防）。
 *
 * 用法：node scripts/verify-packed.mjs
 * 退出码：0 全部通过；1 有包不合格（打印每个失败项）。
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname.replace(
  /^\/([A-Za-z]:)/,
  '$1',
);
const PACKAGES_DIR = join(ROOT, 'packages');

function run(cmd, args, cwd) {
  // Windows 上 pnpm 是 .cmd shim，Node 20+ 不允许不经 shell 直接 spawn 它（EINVAL/ENOENT），
  // 因此只在 win32 走 shell 并对含空格的参数补引号；CI（ubuntu）走无 shell 的直连。
  const res =
    process.platform === 'win32'
      ? spawnSync(
          [cmd, ...args].map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' '),
          { cwd, encoding: 'utf8', shell: true },
        )
      : spawnSync(cmd, args, { cwd, encoding: 'utf8' });
  if (res.error) throw new Error(`${cmd} 无法执行：${res.error.message}`);
  return res;
}

/** packages/* 里未声明 private 的包才需要发布，才值得校验 */
function publishablePackages() {
  return readdirSync(PACKAGES_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => ({
      dir: join(PACKAGES_DIR, d.name),
      manifest: JSON.parse(
        readFileSync(join(PACKAGES_DIR, d.name, 'package.json'), 'utf8'),
      ),
    }))
    .filter((p) => p.manifest.private !== true);
}

/** 把 manifest 里所有「入口声明」摊平成一维路径列表 */
function entryTargets(manifest) {
  const out = [];
  const walk = (value) => {
    if (typeof value === 'string') {
      if (value.startsWith('./') || value.startsWith('/')) out.push(value);
      return;
    }
    if (value && typeof value === 'object') Object.values(value).forEach(walk);
  };
  walk(manifest.exports);
  for (const key of ['main', 'module', 'types', 'typings']) walk(manifest[key]);
  walk(manifest.bin);
  return [...new Set(out)];
}

/** './src/index.ts' → 'src/index.ts'；含 * 的按 glob 匹配已发布文件列表 */
function matches(target, files) {
  const normalized = target.replace(/^\.\//, '').replace(/^\//, '');
  if (!normalized.includes('*')) return files.has(normalized);
  const pattern = new RegExp(
    '^' +
      normalized.replace(/[.+^$${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') +
      '$',
  );
  return [...files].some((f) => pattern.test(f));
}

const failures = [];
for (const { dir, manifest } of publishablePackages()) {
  const tmp = mkdtempSync(join(tmpdir(), 'verify-packed-'));
  try {
    const pack = run('pnpm', ['pack', '--pack-destination', tmp], dir);
    const tarball = readdirSync(tmp).find((f) => f.endsWith('.tgz'));
    if (!tarball) {
      failures.push(
        `${manifest.name}: pnpm pack 没有产出 tarball\n${pack.stderr || pack.stdout}`,
      );
      continue;
    }
    const tgz = join(tmp, tarball);

    // tarball 里的文件列表（去掉 npm 的 package/ 前缀）
    const listing = run('tar', ['-tzf', tgz], dir)
      .stdout.split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    const files = new Set(
      listing
        .filter((l) => l.startsWith('package/'))
        .map((l) => l.slice('package/'.length))
        .filter((l) => !l.endsWith('/')),
    );

    // 以 tarball 内的 manifest 为准：pnpm 会在 pack 时替换 catalog: 等协议
    const packedManifest = JSON.parse(
      run('tar', ['-xOzf', tgz, 'package/package.json'], dir).stdout,
    );

    for (const target of entryTargets(packedManifest)) {
      if (!matches(target, files))
        failures.push(
          `${manifest.name}: 入口 ${target} 不在 tarball 里（${tarball}）`,
        );
    }

    for (const field of ['dependencies', 'peerDependencies']) {
      for (const [name, range] of Object.entries(packedManifest[field] ?? {})) {
        if (/^(catalog|workspace|file|link):/.test(String(range))) {
          failures.push(
            `${manifest.name}: ${field}.${name} = ${range}，发布后会不可安装`,
          );
        }
      }
    }

    console.log(
      `✔ ${manifest.name}  ${files.size} 个文件  ${entryTargets(packedManifest).length} 个入口`,
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

if (failures.length) {
  console.error('\n发布产物校验失败：');
  for (const f of failures) console.error('  ✘ ' + f);
  process.exit(1);
}
console.log('\n发布产物校验通过。');
