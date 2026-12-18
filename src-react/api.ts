import { API_BASE } from './constants';
import type { CheckinRow, Settings, SummaryResponse } from './types';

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
    throw new Error(message);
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

export function fetchSettings(): Promise<Settings> {
  return request<Settings>('settings');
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
