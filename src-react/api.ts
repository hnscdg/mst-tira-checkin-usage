import { API_BASE } from './constants';
import type { AuthSession, CheckinRow, Settings, SummaryResponse } from './types';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE}/${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
  });
  const text = await response.text();
  let payload: unknown;
  try {
    payload = text === '' ? {} : JSON.parse(text);
  } catch {
    throw new Error(`服务返回了非 JSON 内容（${response.status}）`);
  }
  if (!response.ok) {
    const message = (payload as { error?: string })?.error ?? `请求失败（${response.status}）`;
    // 把状态码带出去：404 多半意味着宿主还在跑旧版插件，光说「接口不存在」没用。
    const error = new Error(message) as Error & { status?: number };
    error.status = response.status;
    throw error;
  }
  return payload as T;
}

export function fetchSummary(signal?: AbortSignal): Promise<SummaryResponse> {
  return request<SummaryResponse>('summary', signal === undefined ? undefined : { signal });
}

export function checkinOne(id: string): Promise<{ row: CheckinRow }> {
  return request<{ row: CheckinRow }>(`checkin?id=${encodeURIComponent(id)}`, { method: 'POST' });
}

export function checkinAll(): Promise<{ rows: CheckinRow[] }> {
  return request<{ rows: CheckinRow[] }>('checkin-all', { method: 'POST' });
}

export function clearToken(id: string): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(`credential?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
}

/* 授权：面板自己当宿主授权流程的界面。 */

/** 发起一次浏览器授权。 */
export function startAuthorization(id: string): Promise<{ started: boolean; status?: string; message?: string }> {
  return request(`authorize?id=${encodeURIComponent(id)}`, { method: 'POST' });
}

/** 轮询授权状态：先看到通知，再看到提问，最后看到结果。 */
export function fetchAuthorization(id: string): Promise<AuthSession> {
  return request<AuthSession>(`authorize?id=${encodeURIComponent(id)}`);
}

/** 回答流程的提问（粘贴的 token）。 */
export function answerAuthorization(id: string, value: string): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>('authorize/answer', { method: 'POST', body: JSON.stringify({ id, value }) });
}

/** 中途取消。 */
export function cancelAuthorization(id: string): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>('authorize/cancel', { method: 'POST', body: JSON.stringify({ id }) });
}

export function fetchSettings(): Promise<Settings> {
  return request<Settings>('settings');
}

/** 登录按钮的第一步：只读本地客户端登录态（不发起授权流程）。 */
export function refreshLocal(id: string): Promise<{ ok: boolean; source?: string; sourceLabel?: string }> {
  return request(`refresh-local?id=${encodeURIComponent(id)}`, { method: 'POST' });
}

export function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  return request<Settings>('settings', { method: 'POST', body: JSON.stringify(patch) });
}

/** 保存某平台的端点覆盖。`overrides` 是整体替换，调用方负责合并。 */
export function saveOverrides(overrides: Record<string, unknown>): Promise<Settings> {
  return request<Settings>('settings', { method: 'POST', body: JSON.stringify({ overrides }) });
}

/** 保存某平台的凭据获取方式。`authMethods` 是整体替换，调用方负责合并。 */
export function saveAuthMethod(authMethods: Record<string, string>): Promise<Settings> {
  return request<Settings>('settings', { method: 'POST', body: JSON.stringify({ authMethods }) });
}
