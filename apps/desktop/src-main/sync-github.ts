// GitHub Gist 客户端（仅主进程；注入 fetch 便于单测，不引入第三方 SDK）。
//
// - 私有 Gist（public:false）中单文件 `sqldiff-sync.json`；
// - 错误统一映射为可读中文；token 只出现在 Authorization 头，绝不进入错误文本；
// - PATCH 只提交本文件名，保留 Gist 内其他文件。

import {
  SYNC_FILE,
  serializeSyncDocument,
  type SyncDocument,
} from '../src-core/sync';

const API_BASE = 'https://api.github.com';
const API_VERSION = '2022-11-28';
const REQUEST_TIMEOUT_MS = 15_000;

export interface GithubFetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}

export interface GithubFetchResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

export type GithubFetchLike = (url: string, init?: GithubFetchInit) => Promise<GithubFetchResponse>;

export interface GithubGistFileResult {
  gistId: string;
  exists: boolean;
  content: string | null;
}

export interface GithubClient {
  getUser(): Promise<{ login: string }>;
  getGistFile(gistId: string, filename?: string): Promise<GithubGistFileResult>;
  createGist(doc: SyncDocument | string, filename?: string): Promise<{ gistId: string }>;
  updateGist(gistId: string, doc: SyncDocument | string, filename?: string): Promise<void>;
}

const defaultFetch: GithubFetchLike = (url, init) => globalThis.fetch(url, init);

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function isValidGistId(raw: unknown): boolean {
  return typeof raw === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(raw.trim());
}

export function assertGistId(raw: unknown): string {
  if (typeof raw !== 'string' || !isValidGistId(raw)) {
    throw new Error('Gist ID 格式非法（仅允许字母、数字、下划线与连字符）');
  }
  return raw.trim();
}

/** 按 HTTP 状态码映射为可读中文错误；永不包含 token。 */
export function githubErrorMessage(status: number): string {
  if (status === 401) return 'GitHub Token 无效或已过期';
  if (status === 403) return 'GitHub 权限不足或请求被限流（请确认 Token 含 gist 权限）';
  if (status === 404) return 'Gist 不存在或无权访问';
  if (status === 422) return 'GitHub 请求参数非法（HTTP 422）';
  return `GitHub 请求失败（HTTP ${status}）`;
}

function timeoutSignal(): AbortSignal | undefined {
  try {
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      return AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    }
  } catch {
    // 忽略：环境不支持超时信号时直接请求。
  }
  return undefined;
}

function contentOf(doc: SyncDocument | string): string {
  return typeof doc === 'string' ? doc : serializeSyncDocument(doc);
}

export function createGithubClient(
  token: string,
  fetchFn: GithubFetchLike = defaultFetch,
): GithubClient {
  if (typeof token !== 'string' || token.trim().length === 0) {
    throw new Error('GitHub Token 不能为空');
  }
  const authToken = token.trim();

  async function request(
    method: string,
    url: string,
    body?: unknown,
  ): Promise<{ status: number; data: unknown }> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${authToken}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': API_VERSION,
      'Content-Type': 'application/json',
    };
    const init: GithubFetchInit = { method, headers };
    if (body !== undefined) init.body = JSON.stringify(body);
    const signal = timeoutSignal();
    if (signal) init.signal = signal;
    let res: GithubFetchResponse;
    try {
      res = await fetchFn(url, init);
    } catch {
      throw new Error('网络错误，无法连接 GitHub');
    }
    if (!res || typeof res.status !== 'number') {
      throw new Error('GitHub 请求失败：响应无效');
    }
    if (!res.ok) {
      throw new Error(githubErrorMessage(res.status));
    }
    let data: unknown = null;
    try {
      data = await res.json();
    } catch {
      throw new Error('GitHub 返回数据格式异常');
    }
    return { status: res.status, data };
  }

  return {
    async getUser(): Promise<{ login: string }> {
      const { data } = await request('GET', `${API_BASE}/user`);
      if (!isRecord(data) || typeof data.login !== 'string' || data.login.trim() === '') {
        throw new Error('GitHub 返回数据格式异常（缺少 login）');
      }
      return { login: data.login };
    },

    async getGistFile(gistId: string, filename: string = SYNC_FILE): Promise<GithubGistFileResult> {
      const id = assertGistId(gistId);
      const { data } = await request('GET', `${API_BASE}/gists/${encodeURIComponent(id)}`);
      if (!isRecord(data)) throw new Error('GitHub 返回数据格式异常');
      const files = isRecord(data.files) ? data.files : {};
      const file = files[filename];
      if (!isRecord(file)) {
        return { gistId: id, exists: false, content: null };
      }
      if (file.truncated === true) {
        throw new Error('Gist 文件内容被截断，无法读取');
      }
      const content = typeof file.content === 'string' ? file.content : null;
      return { gistId: id, exists: true, content };
    },

    async createGist(
      doc: SyncDocument | string,
      filename: string = SYNC_FILE,
    ): Promise<{ gistId: string }> {
      const { data } = await request('POST', `${API_BASE}/gists`, {
        description: 'SqlDiff sync config',
        public: false,
        files: { [filename]: { content: contentOf(doc) } },
      });
      if (!isRecord(data) || typeof data.id !== 'string' || data.id.trim() === '') {
        throw new Error('GitHub 返回数据格式异常（缺少 Gist ID）');
      }
      return { gistId: data.id.trim() };
    },

    async updateGist(
      gistId: string,
      doc: SyncDocument | string,
      filename: string = SYNC_FILE,
    ): Promise<void> {
      const id = assertGistId(gistId);
      await request('PATCH', `${API_BASE}/gists/${encodeURIComponent(id)}`, {
        files: { [filename]: { content: contentOf(doc) } },
      });
    },
  };
}
