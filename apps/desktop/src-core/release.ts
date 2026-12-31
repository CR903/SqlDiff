// 检查更新/更新管理纯逻辑（浏览器安全，无 Node / Electron 依赖）。
//
// - 版本号解析与比较：只接受 `v?x.y.z`（可带 `-pre` / `+build` 后缀，比较时忽略预发布）。
// - GitHub Release JSON 解析：校验 tag_name / html_url，过滤非法资产项。
// - 平台/架构资产选择：Windows `.exe`；macOS `.dmg` 优先匹配当前架构，无匹配回退首个 dmg。
// - 下载 URL 白名单：仅 https 且属于 GitHub 域名集合。

export const UPDATE_REPO_OWNER = 'CR903';
export const UPDATE_REPO_NAME = 'SqlDiff';
export const RELEASE_API_URL = `https://api.github.com/repos/${UPDATE_REPO_OWNER}/${UPDATE_REPO_NAME}/releases/latest`;
export const RELEASE_PAGE_URL = `https://github.com/${UPDATE_REPO_OWNER}/${UPDATE_REPO_NAME}/releases/latest`;

/** 下载/更新仅允许访问的 GitHub 域名白名单（精确匹配 hostname）。 */
export const ALLOWED_UPDATE_HOSTS: ReadonlyArray<string> = [
  'api.github.com',
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
];

export interface ReleaseAsset {
  name: string;
  browser_download_url: string;
  size?: number;
  /** GitHub Release API 提供的 `sha256:<hex>` 摘要（用于镜像加速下载后的完整性校验）。 */
  digest?: string;
}

export interface UpdateMirrorPreset {
  id: string;
  label: string;
  /** 镜像前缀：下载地址 = prefix + 原始 GitHub 下载地址（仅 HTTPS，拼接后仍需 SHA-256 校验）。 */
  prefix: string;
}

/** 内置下载加速镜像（可在设置/更新弹窗中切换；失败或不匹配会自动回退官方直连）。 */
export const UPDATE_MIRROR_PRESETS: ReadonlyArray<UpdateMirrorPreset> = [
  { id: 'gh-proxy-org', label: 'gh-proxy.org（推荐）', prefix: 'https://gh-proxy.org/' },
  { id: 'gh-proxy-com', label: 'gh-proxy.com', prefix: 'https://gh-proxy.com/' },
  { id: 'ghproxy-cfd', label: 'ghproxy.cfd', prefix: 'https://ghproxy.cfd/' },
];

/** 预设镜像前缀列表（顺序即自动模式的尝试顺序）。 */
export const UPDATE_MIRROR_PREFIXES: ReadonlyArray<string> = UPDATE_MIRROR_PRESETS.map(
  (preset) => preset.prefix,
);

export const DOWNLOAD_MIRROR_AUTO = 'auto';
export const DOWNLOAD_MIRROR_DIRECT = 'direct';

/** 规范化镜像前缀：仅允许 https、无凭据/查询串/锚点、无空白、自动补齐结尾 `/`；非法返回 null。 */
export function normalizeMirrorPrefix(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed) || trimmed.length > 200) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') return null;
  if (url.search !== '' || url.hash !== '') return null;
  if (!url.hostname) return null;
  let pathname = url.pathname || '/';
  if (!pathname.endsWith('/')) pathname += '/';
  return `${url.origin}${pathname}`;
}

/** 归一化下载镜像配置：合法值 `auto` / `direct` / 规范化前缀；其它非法输入回退 `auto`。 */
export function normalizeDownloadMirror(raw: unknown): string {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed === DOWNLOAD_MIRROR_AUTO) return DOWNLOAD_MIRROR_AUTO;
    if (trimmed === DOWNLOAD_MIRROR_DIRECT) return DOWNLOAD_MIRROR_DIRECT;
  }
  return normalizeMirrorPrefix(raw) ?? DOWNLOAD_MIRROR_AUTO;
}

/** 解析 GitHub Release asset digest 中的 sha256（返回小写 64 位 hex；非 sha256/非法返回 null）。 */
export function parseAssetSha256(digest: unknown): string | null {
  if (typeof digest !== 'string') return null;
  const m = /^sha256:([0-9a-fA-F]{64})$/.exec(digest.trim());
  return m ? m[1].toLowerCase() : null;
}

/**
 * 构造下载候选 URL（按顺序尝试）：
 * - 原始地址必须通过 GitHub 域名白名单；
 * - 仅当资产带合法 sha256 摘要时才允许镜像：`auto` 按预设顺序尝试全部镜像后回退直连；
 *   指定前缀（预设/自定义）则只尝试该镜像 + 直连；`direct` 只走官方直连；
 * - 没有摘要时只允许官方直连，防止未校验的第三方内容被安装。
 */
export function buildDownloadCandidates(
  asset: Pick<ReleaseAsset, 'browser_download_url' | 'digest'>,
  mirrorConfig: unknown = DOWNLOAD_MIRROR_AUTO,
): string[] {
  const direct = asset.browser_download_url;
  if (!isAllowedDownloadUrl(direct)) return [];
  if (!parseAssetSha256(asset.digest)) return [direct];
  const config = normalizeDownloadMirror(mirrorConfig);
  if (config === DOWNLOAD_MIRROR_DIRECT) return [direct];
  const prefixes = config === DOWNLOAD_MIRROR_AUTO ? UPDATE_MIRROR_PREFIXES : [config];
  const candidates: string[] = [];
  for (const prefix of prefixes) {
    const url = `${prefix}${direct}`;
    if (!candidates.includes(url)) candidates.push(url);
  }
  return [...candidates, direct];
}

export interface ReleaseInfo {
  version: string;
  tagName: string;
  name?: string;
  notes: string;
  htmlUrl: string;
  publishedAt?: string;
  assets: ReleaseAsset[];
}

export type ReleasePlatform = 'win32' | 'darwin' | 'other';

export class ReleaseParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReleaseParseError';
  }
}

const VERSION_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/** 解析 `v?x.y.z`（忽略预发布标签），返回三元组；非法输入抛 ReleaseParseError。 */
export function parseVersion(raw: unknown): [number, number, number] {
  if (typeof raw !== 'string') {
    throw new ReleaseParseError('版本号必须为字符串');
  }
  const m = VERSION_RE.exec(raw.trim());
  if (!m) {
    throw new ReleaseParseError(`版本号格式非法：${raw}`);
  }
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** 去空白/前导 v，返回规范化的 `x.y.z`（忽略预发布与 build 元数据）。 */
export function normalizeVersion(raw: unknown): string {
  const [major, minor, patch] = parseVersion(raw);
  return `${major}.${minor}.${patch}`;
}

/** candidate 是否严格高于 current（逐段数值比较）；任一非法返回 false。 */
export function isNewerVersion(candidate: unknown, current: unknown): boolean {
  let c: [number, number, number];
  let cur: [number, number, number];
  try {
    c = parseVersion(candidate);
    cur = parseVersion(current);
  } catch {
    return false;
  }
  for (let i = 0; i < 3; i += 1) {
    if (c[i] !== cur[i]) return c[i] > cur[i];
  }
  return false;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function parseHttpsUrl(raw: unknown): URL | null {
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== 'https:') return null;
    return url;
  } catch {
    return null;
  }
}

function parseAsset(raw: unknown): ReleaseAsset | null {
  if (!isRecord(raw)) return null;
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!name) return null;
  const url = parseHttpsUrl(raw.browser_download_url);
  if (!url) return null;
  const asset: ReleaseAsset = {
    name,
    browser_download_url: url.toString(),
  };
  if (typeof raw.size === 'number' && Number.isFinite(raw.size) && raw.size >= 0) {
    asset.size = raw.size;
  }
  if (typeof raw.digest === 'string') {
    const sha256 = parseAssetSha256(raw.digest);
    if (sha256) asset.digest = `sha256:${sha256}`;
  }
  return asset;
}

/** 校验并解析 GitHub `releases/latest` JSON；非法关键字段抛 ReleaseParseError。 */
export function parseGithubRelease(raw: unknown): ReleaseInfo {
  if (!isRecord(raw)) {
    throw new ReleaseParseError('Release 数据必须为对象');
  }
  const tagName = typeof raw.tag_name === 'string' ? raw.tag_name.trim() : '';
  if (!tagName) {
    throw new ReleaseParseError('Release 缺少 tag_name');
  }
  // tag_name 必须可解析为版本号，否则视为无效发布。
  const version = normalizeVersion(tagName);

  const html = parseHttpsUrl(raw.html_url);
  if (!html || html.hostname !== 'github.com') {
    throw new ReleaseParseError('Release 缺少合法的 github.com html_url');
  }

  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : undefined;
  const notes = typeof raw.body === 'string' ? raw.body : '';
  const publishedAt =
    typeof raw.published_at === 'string' && raw.published_at.trim()
      ? raw.published_at.trim()
      : undefined;
  const assets = Array.isArray(raw.assets)
    ? raw.assets.map(parseAsset).filter((a): a is ReleaseAsset => a !== null)
    : [];

  return {
    version,
    tagName,
    ...(name !== undefined ? { name } : {}),
    notes,
    htmlUrl: html.toString(),
    ...(publishedAt !== undefined ? { publishedAt } : {}),
    assets,
  };
}

function normalizeArch(arch: string): string {
  const a = arch.trim().toLowerCase();
  if (a === 'arm64' || a === 'aarch64') return 'arm64';
  if (a === 'x64' || a === 'amd64' || a === 'x86_64') return 'x64';
  return a;
}

function assetMatchesArch(name: string, arch: string): boolean {
  const n = name.toLowerCase();
  const a = normalizeArch(arch);
  if (a === 'arm64') return /(arm64|aarch64)/.test(n);
  if (a === 'x64') return /(x64|x86[_-]?64)/.test(n);
  return false;
}

/**
 * 按平台/架构从 Release 资产中选择安装包：
 * - win32：优先 `SetUp`/`Setup` 或含版本号的 `.exe`；
 * - darwin：`.dmg` 优先匹配当前架构（arm64 / x64，含 x86_64），无匹配回退首个 dmg；
 * - 其他平台或资产列表为空：返回 null。
 */
export function pickReleaseAsset(
  info: Pick<ReleaseInfo, 'version' | 'assets'>,
  platform: ReleasePlatform,
  arch: string,
): ReleaseAsset | null {
  const assets = info.assets ?? [];
  if (platform === 'win32') {
    const exes = assets.filter((a) => a.name.toLowerCase().endsWith('.exe'));
    if (exes.length === 0) return null;
    const version = info.version.toLowerCase();
    const preferred = exes.find((a) => {
      const n = a.name.toLowerCase();
      return n.includes('setup') || (version !== '' && n.includes(version));
    });
    return preferred ?? exes[0];
  }
  if (platform === 'darwin') {
    const dmgs = assets.filter((a) => a.name.toLowerCase().endsWith('.dmg'));
    if (dmgs.length === 0) return null;
    const archMatch = dmgs.find((a) => assetMatchesArch(a.name, arch));
    if (archMatch) return archMatch;
    // 无架构匹配时回退首个 dmg（renderer 可提示架构可能不匹配）。
    return dmgs[0];
  }
  return null;
}

/** 下载 URL 是否允许：必须 https，hostname 精确命中 GitHub 域名白名单。 */
export function isAllowedDownloadUrl(raw: unknown): boolean {
  const url = parseHttpsUrl(raw);
  if (!url) return false;
  if (url.username !== '' || url.password !== '') return false;
  if (url.port !== '' && url.port !== '443') return false;
  if (/\s/.test(raw as string)) return false;
  return ALLOWED_UPDATE_HOSTS.includes(url.hostname.toLowerCase());
}
