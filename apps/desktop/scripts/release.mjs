#!/usr/bin/env node
/* global process, console */
// 一键发布：升版本 → 提交 → 打 v* tag → 推送 main 与 tag（触发 GitHub Actions Release 工作流）。
// 用法：在 apps/desktop 下执行 `npm run release -- 0.2.1`（可选 --dry-run / --no-push）。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(SCRIPT_DIR, '..');
const REPO_ROOT = path.resolve(APP_DIR, '..', '..');
const ACTIONS_URL = 'https://github.com/CR903/SqlDiff/actions';
const RELEASES_URL = 'https://github.com/CR903/SqlDiff/releases';

/** 解析命令行参数：只接受一个版本号与 --dry-run / --no-push / -h/--help。 */
export function parseReleaseArgs(argv) {
  const out = { version: null, dryRun: false, noPush: false, help: false };
  for (const arg of argv) {
    if (arg === '-h' || arg === '--help') out.help = true;
    else if (arg === '--dry-run') out.dryRun = true;
    else if (arg === '--no-push') out.noPush = true;
    else if (arg.startsWith('-')) throw new Error(`未知参数：${arg}`);
    else if (out.version) throw new Error(`只能指定一个版本号（多余参数：${arg}）`);
    else out.version = arg;
  }
  return out;
}

/** 解析 x.y.z（可带 v 前缀；预发布/构建元数据后缀会被忽略用于比较）。非法返回 null。 */
export function parseSemver(raw) {
  if (typeof raw !== 'string') return null;
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+][0-9A-Za-z.-]+)?$/.exec(raw.trim());
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** 比较两个 semver：a>b 返回 1，a<b 返回 -1，相等返回 0。 */
export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) throw new Error(`非法版本号：${String(!pa ? a : b)}`);
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] > pb[i]) return 1;
    if (pa[i] < pb[i]) return -1;
  }
  return 0;
}

/** 校验发布版本（必须为 x.y.z 且严格大于当前版本），返回归一化后的 x.y.z。 */
export function validateReleaseVersion(raw, current) {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new Error('缺少版本号，例如：npm run release -- 0.2.1');
  }
  const trimmed = raw.trim().replace(/^v/, '');
  if (!/^\d+\.\d+\.\d+$/.test(trimmed)) {
    throw new Error(`版本号须为 x.y.z 格式（可带 v 前缀），收到：${raw}`);
  }
  if (!parseSemver(current)) {
    throw new Error(`当前 package.json 版本号非法：${String(current)}`);
  }
  const cmp = compareSemver(trimmed, current);
  if (cmp === 0) throw new Error(`目标版本与当前版本相同：${trimmed}`);
  if (cmp < 0) throw new Error(`目标版本 ${trimmed} 必须大于当前版本 ${current}`);
  return trimmed;
}

/** 生成 tag 名：v + version。 */
export function tagName(version) {
  return `v${version}`;
}

function exec(cmd, args, opts = {}) {
  const { cwd = REPO_ROOT, inherit = false, allowFail = false } = opts;
  try {
    return execFileSync(cmd, args, {
      cwd,
      encoding: 'utf8',
      stdio: inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    if (allowFail) return null;
    const stderr = err && typeof err === 'object' && 'stderr' in err ? String(err.stderr || '') : '';
    throw new Error(`${cmd} ${args.join(' ')} 失败${stderr ? `：${stderr.trim()}` : ''}`);
  }
}

function npmBin() {
  return process.platform === 'win32' ? 'npm.cmd' : 'npm';
}

function printHelp() {
  console.log(`用法：npm run release -- <x.y.z> [--dry-run] [--no-push]

流程：校验版本/分支/工作树 → npm version 升版本 → git commit "chore(release): vX.Y.Z"
     → git tag vX.Y.Z → git push origin main + tag（触发 GitHub Actions Release 工作流）

选项：
  --dry-run   只打印将执行的步骤，不改文件、不提交、不推送
  --no-push   本地完成提交与 tag，但不推送（之后可手动 git push origin main && git push origin vX.Y.Z）
  -h, --help  显示帮助

发布页：${RELEASES_URL}
Actions：${ACTIONS_URL}`);
}

function main() {
  let args;
  try {
    args = parseReleaseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`错误：${err.message}`);
    console.error('用 --help 查看用法。');
    process.exitCode = 1;
    return;
  }
  if (args.help) {
    printHelp();
    return;
  }

  const pkgPath = path.join(APP_DIR, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const version = validateReleaseVersion(args.version, pkg.version);
  const tag = tagName(version);

  const branch = String(exec('git', ['rev-parse', '--abbrev-ref', 'HEAD']) || '').trim();
  if (branch !== 'main') throw new Error(`当前分支为 ${branch}，请切到 main 再发布`);
  const dirty = String(exec('git', ['status', '--porcelain', '--untracked-files=no']) || '').trim();
  if (dirty) throw new Error(`工作树存在未提交的受跟踪改动，请先提交/清理后再发布：\n${dirty}`);
  if (exec('git', ['rev-parse', '-q', '--verify', `refs/tags/${tag}`], { allowFail: true }) !== null) {
    throw new Error(`本地已存在 tag ${tag}`);
  }
  try {
    const remote = String(exec('git', ['ls-remote', '--tags', 'origin', `refs/tags/${tag}`]) || '').trim();
    if (remote) throw new Error(`远端已存在 tag ${tag}`);
  } catch (err) {
    if (String(err.message || '').includes('远端已存在')) throw err;
    console.warn(`[warn] 无法检查远端 tag（${err.message}），继续执行`);
  }

  const steps = [
    `npm version ${version} --no-git-tag-version  (cwd: apps/desktop)`,
    `git add apps/desktop/package.json apps/desktop/package-lock.json`,
    `git commit -m "chore(release): ${tag}"`,
    `git tag -a ${tag} -m "Release ${tag}"`,
    ...(args.noPush ? ['(跳过推送：--no-push)'] : ['git push origin main', `git push origin ${tag}`]),
  ];
  console.log(`发布版本：${pkg.version} → ${version}（tag: ${tag}）`);
  if (args.dryRun) {
    console.log('步骤（--dry-run，不执行）：');
    for (const step of steps) console.log(`  - ${step}`);
    return;
  }

  exec(npmBin(), ['version', version, '--no-git-tag-version'], { cwd: APP_DIR, inherit: true });
  exec('git', ['add', 'apps/desktop/package.json', 'apps/desktop/package-lock.json'], { inherit: true });
  exec('git', ['commit', '-m', `chore(release): ${tag}`], { inherit: true });
  exec('git', ['tag', '-a', tag, '-m', `Release ${tag}`], { inherit: true });
  if (!args.noPush) {
    exec('git', ['push', 'origin', 'main'], { inherit: true });
    exec('git', ['push', 'origin', tag], { inherit: true });
  }
  console.log('\n完成：');
  console.log(`  - 已创建 tag ${tag}${args.noPush ? '（未推送）' : ' 并推送'}`);
  if (args.noPush) {
    console.log(`  - 手动推送：git push origin main && git push origin ${tag}`);
  } else {
    console.log(`  - GitHub Actions 将开始构建并发布：${ACTIONS_URL}`);
    console.log(`  - 工作流完成后到 Releases 确认产物已发布（releaseType=release，无需手动 Publish）：${RELEASES_URL}`);
  }
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  try {
    main();
  } catch (err) {
    console.error(`\n发布失败：${err.message}`);
    process.exitCode = 1;
  }
}
