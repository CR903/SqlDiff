// 外部链接白名单：renderer 只能让主进程打开 SqlDiff 自己的 GitHub 仓库页面。
// 纯函数便于单测；主进程 handler 仅在这个校验通过后才调用 shell.openExternal。
// 规则：仅 https、hostname 必须是 github.com（拒绝端口与用户信息）、
// pathname 为 /CR903/SqlDiff 或以 /CR903/SqlDiff/ 开头（允许 releases / issues 等子路径）。

export const ALLOWED_EXTERNAL_HOST = 'github.com';
export const ALLOWED_EXTERNAL_PATH = '/CR903/SqlDiff';

export function isAllowedExternalUrl(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const text = raw.trim();
  if (!text) return false;
  // 拒绝内嵌空白/控制字符：URL 解析会静默剥离制表符/换行，但传给 shell.openExternal 的必须是纯 URL 字符串。
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) return false;
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') return false;
  if (url.hostname !== ALLOWED_EXTERNAL_HOST) return false;
  if (url.port !== '') return false;
  if (url.username !== '' || url.password !== '') return false;
  return (
    url.pathname === ALLOWED_EXTERNAL_PATH || url.pathname.startsWith(`${ALLOWED_EXTERNAL_PATH}/`)
  );
}

/** 校验后调用注入的 open 实现；非法 URL 不触发 open，返回 false。 */
export async function openAllowedExternal(
  raw: unknown,
  open: (url: string) => Promise<void> | void,
): Promise<boolean> {
  if (!isAllowedExternalUrl(raw)) return false;
  try {
    await open((raw as string).trim());
    return true;
  } catch {
    return false;
  }
}
