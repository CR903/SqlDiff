// sync-github（GitHub Gist 客户端）单测：注入 fake fetch 覆盖成功/各错误码/网络异常、
// create/update payload（public:false、单文件 PATCH）与 token 不泄露。

import { describe, expect, it } from 'vitest';
import {
  assertGistId,
  createGithubClient,
  githubErrorMessage,
  isValidGistId,
  type GithubFetchInit,
  type GithubFetchLike,
} from '../../src-main/sync-github';
import { SYNC_SCHEMA, serializeSyncDocument, type SyncDocument } from '../../src-core/sync';

const TOKEN = 'fake-ghp-token-should-not-leak';

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

type Handler = (call: Call) =>
  | { status: number; json?: unknown }
  | { throws: true };

function makeFetch(handler: Handler): { calls: Call[]; fetchFn: GithubFetchLike } {
  const calls: Call[] = [];
  const fetchFn: GithubFetchLike = async (url: string, init?: GithubFetchInit) => {
    const call: Call = {
      url,
      method: init?.method ?? 'GET',
      headers: init?.headers ?? {},
      body: init?.body ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    const result = handler(call);
    if ('throws' in result) throw new Error('socket hang up');
    return {
      ok: result.status >= 200 && result.status < 300,
      status: result.status,
      json: async () => result.json ?? {},
    };
  };
  return { calls, fetchFn };
}

function makeDoc(): SyncDocument {
  return {
    schema: SYNC_SCHEMA,
    version: 1,
    deviceId: 'dev-1',
    generatedAt: '2026-12-31T00:00:00.000Z',
    collections: { appearance: { current: { updatedAt: 't', value: { themeMode: 'dark' } } } },
  };
}

describe('createGithubClient 基础校验', () => {
  it('空 token 抛错', () => {
    expect(() => createGithubClient('')).toThrow('GitHub Token 不能为空');
    expect(() => createGithubClient('   ')).toThrow('GitHub Token 不能为空');
  });

  it('gistId 校验', () => {
    expect(isValidGistId('abc123')).toBe(true);
    expect(isValidGistId('a-b_c')).toBe(true);
    expect(isValidGistId('')).toBe(false);
    expect(isValidGistId('a/b')).toBe(false);
    expect(isValidGistId('a b')).toBe(false);
    expect(isValidGistId('../x')).toBe(false);
    expect(assertGistId(' abc123 ')).toBe('abc123');
    expect(() => assertGistId('a/b')).toThrow('Gist ID 格式非法');
  });

  it('状态码映射为可读中文且不含 token', () => {
    expect(githubErrorMessage(401)).toContain('Token 无效或已过期');
    expect(githubErrorMessage(403)).toContain('权限不足或请求被限流');
    expect(githubErrorMessage(404)).toContain('Gist 不存在或无权访问');
    expect(githubErrorMessage(422)).toContain('HTTP 422');
    expect(githubErrorMessage(503)).toContain('HTTP 503');
    for (const status of [401, 403, 404, 422, 500]) {
      expect(githubErrorMessage(status)).not.toContain(TOKEN);
    }
  });
});

describe('getUser', () => {
  it('GET /user 携带认证头并返回 login', async () => {
    const { calls, fetchFn } = makeFetch(() => ({ status: 200, json: { login: 'octocat' } }));
    const client = createGithubClient(TOKEN, fetchFn);
    await expect(client.getUser()).resolves.toEqual({ login: 'octocat' });
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe('GET');
    expect(calls[0].url).toBe('https://api.github.com/user');
    expect(calls[0].headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(calls[0].headers.Accept).toBe('application/vnd.github+json');
    expect(calls[0].headers['X-GitHub-Api-Version']).toBe('2022-11-28');
  });

  it('缺少 login 抛数据格式异常', async () => {
    const { fetchFn } = makeFetch(() => ({ status: 200, json: { id: 1 } }));
    await expect(createGithubClient(TOKEN, fetchFn).getUser()).rejects.toThrow('缺少 login');
  });

  it.each([
    [401, 'Token 无效或已过期'],
    [403, '权限不足或请求被限流'],
    [404, 'Gist 不存在或无权访问'],
    [500, 'HTTP 500'],
  ])('HTTP %i 映射错误：%s，且不泄露 token', async (status, expected) => {
    const { fetchFn } = makeFetch(() => ({ status, json: {} }));
    const err = await createGithubClient(TOKEN, fetchFn)
      .getUser()
      .catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain(expected);
    expect((err as Error).message).not.toContain(TOKEN);
  });

  it('网络异常映射为网络错误（不泄露 token）', async () => {
    const { fetchFn } = makeFetch(() => ({ throws: true }));
    const err = await createGithubClient(TOKEN, fetchFn)
      .getUser()
      .catch((e: Error) => e);
    expect((err as Error).message).toBe('网络错误，无法连接 GitHub');
    expect((err as Error).message).not.toContain(TOKEN);
  });

  it('响应 json 解析失败抛数据格式异常', async () => {
    const fetchFn: GithubFetchLike = async () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw new Error('bad json');
      },
    });
    await expect(createGithubClient(TOKEN, fetchFn).getUser()).rejects.toThrow(
      'GitHub 返回数据格式异常',
    );
  });
});

describe('getGistFile', () => {
  it('读取同步文件内容', async () => {
    const { calls, fetchFn } = makeFetch(() => ({
      status: 200,
      json: { files: { 'sqldiff-sync.json': { content: '{"a":1}' } } },
    }));
    const res = await createGithubClient(TOKEN, fetchFn).getGistFile('gist123');
    expect(res).toEqual({ gistId: 'gist123', exists: true, content: '{"a":1}' });
    expect(calls[0].url).toBe('https://api.github.com/gists/gist123');
    expect(calls[0].method).toBe('GET');
  });

  it('Gist 存在但文件缺失 → exists:false / content:null', async () => {
    const { fetchFn } = makeFetch(() => ({ status: 200, json: { files: { other: { content: 'x' } } } }));
    await expect(createGithubClient(TOKEN, fetchFn).getGistFile('gist123')).resolves.toEqual({
      gistId: 'gist123',
      exists: false,
      content: null,
    });
  });

  it('文件被截断 → 明确错误', async () => {
    const { fetchFn } = makeFetch(() => ({
      status: 200,
      json: { files: { 'sqldiff-sync.json': { content: 'x', truncated: true } } },
    }));
    await expect(createGithubClient(TOKEN, fetchFn).getGistFile('gist123')).rejects.toThrow(
      'Gist 文件内容被截断',
    );
  });

  it('404 → Gist 不存在或无权访问；非法 gistId 不发请求', async () => {
    const { calls, fetchFn } = makeFetch(() => ({ status: 404, json: {} }));
    await expect(createGithubClient(TOKEN, fetchFn).getGistFile('missing')).rejects.toThrow(
      'Gist 不存在或无权访问',
    );
    expect(calls).toHaveLength(1);
    const { calls: calls2, fetchFn: fetch2 } = makeFetch(() => ({ status: 200, json: {} }));
    await expect(createGithubClient(TOKEN, fetch2).getGistFile('a/b')).rejects.toThrow(
      'Gist ID 格式非法',
    );
    expect(calls2).toHaveLength(0);
  });
});

describe('createGist / updateGist payload', () => {
  it('createGist POST /gists：public:false、description、单文件内容为序列化文档', async () => {
    const { calls, fetchFn } = makeFetch(() => ({ status: 201, json: { id: 'newgist1' } }));
    const doc = makeDoc();
    const created = await createGithubClient(TOKEN, fetchFn).createGist(doc);
    expect(created).toEqual({ gistId: 'newgist1' });
    expect(calls[0].method).toBe('POST');
    expect(calls[0].url).toBe('https://api.github.com/gists');
    expect(calls[0].body).toEqual({
      description: 'SqlDiff sync config',
      public: false,
      files: { 'sqldiff-sync.json': { content: serializeSyncDocument(doc) } },
    });
  });

  it('createGist 接受字符串内容与自定义文件名', async () => {
    const { calls, fetchFn } = makeFetch(() => ({ status: 201, json: { id: 'g2' } }));
    await createGithubClient(TOKEN, fetchFn).createGist('{"raw":true}', 'custom.json');
    expect(calls[0].body).toEqual({
      description: 'SqlDiff sync config',
      public: false,
      files: { 'custom.json': { content: '{"raw":true}' } },
    });
  });

  it('createGist 响应缺 id 报错', async () => {
    const { fetchFn } = makeFetch(() => ({ status: 201, json: {} }));
    await expect(createGithubClient(TOKEN, fetchFn).createGist(makeDoc())).rejects.toThrow(
      '缺少 Gist ID',
    );
  });

  it('updateGist PATCH /gists/:id 只提交本文件，保留其他文件', async () => {
    const { calls, fetchFn } = makeFetch(() => ({ status: 200, json: { id: 'gist123' } }));
    const doc = makeDoc();
    await createGithubClient(TOKEN, fetchFn).updateGist('gist123', doc);
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe('PATCH');
    expect(calls[0].url).toBe('https://api.github.com/gists/gist123');
    expect(calls[0].body).toEqual({
      files: { 'sqldiff-sync.json': { content: serializeSyncDocument(doc) } },
    });
    expect(Object.keys((calls[0].body as { files: Record<string, unknown> }).files)).toEqual([
      'sqldiff-sync.json',
    ]);
  });

  it('updateGist 错误码映射与 token 不泄露', async () => {
    const { fetchFn } = makeFetch(() => ({ status: 403, json: {} }));
    const err = await createGithubClient(TOKEN, fetchFn)
      .updateGist('gist123', makeDoc())
      .catch((e: Error) => e);
    expect((err as Error).message).toContain('权限不足或请求被限流');
    expect((err as Error).message).not.toContain(TOKEN);
    await expect(createGithubClient(TOKEN, fetchFn).updateGist('bad/id', makeDoc())).rejects.toThrow(
      'Gist ID 格式非法',
    );
  });
});
