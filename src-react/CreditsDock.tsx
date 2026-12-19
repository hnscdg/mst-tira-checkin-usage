import React from 'react';

import { fetchSummary } from './api';
import type { PlatformRow, SummaryResponse } from './types';

type Translate = (key: string) => string;

/**
 * 积分读数刷新间隔：8 小时。
 *
 * 原来 5 分钟一次 —— 和自动签到叠在一起，一天几百次请求，正是上游判定
 * 「异常调用」的典型形状（小浣熊直接回 200109 停用账号）。
 */
const REFRESH_MS = 8 * 60 * 60 * 1000;

/** modelSelection 投影的 localStorage 形状：当前选中的 next 优先于 lastUsed。 */
interface ModelSelectionProjection {
  next?: { provider?: string };
  lastUsed?: { provider?: string };
}

/** 与面板同一条规则：优先用量余额，其次签到返回的积分。 */
function creditsOf(row: PlatformRow): number | undefined {
  const value = row.usage?.total ?? row.checkin?.credits;
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** 选中 provider → 平台 id（mst-workbuddy → workbuddy；workbuddy → workbuddy）。 */
export function platformOfProvider(provider: string | undefined): string | undefined {
  if (typeof provider !== 'string' || provider === '') return undefined;
  const base = provider.replace(/-vision$/, '').toLowerCase();
  // 兼容 mst-workbuddy、dsh-tira-workbuddy、workbuddy 等所有拼写。
  if (base.includes('workbuddy')) return 'workbuddy';
  if (base.includes('trae')) return 'trae';
  return base.replace(/^(mst-|dsh-|tira-)+/, '');
}

/** 当前选中平台那一行；没有匹配时返回 undefined。 */
export function selectedPlatform(summary: SummaryResponse | undefined, provider: string | undefined) {
  const id = platformOfProvider(provider);
  if (id === undefined) return undefined;
  return summary?.platforms.find((row) => row.id === id);
}

/**
 * 输入框下方的积分读数：只显示当前选中模型所属平台的积分。
 *
 * 注册在 `conversation.composer.dock`。current provider 来自宿主标准投影
 * `modelSelection`（与 DSH 自带的积分 badge 同源），不读其它插件的 DOM。
 */
export default function CreditsDock({
  t,
  useProjection,
}: {
  t: Translate;
  useProjection?: (key: 'modelSelection') => unknown;
}): React.ReactElement | null {
  const [summary, setSummary] = React.useState<SummaryResponse>();
  const [failed, setFailed] = React.useState(false);
  /** 上次发起读取的时间：窗口聚焦时只在超间隔后才重拉，免得切窗口把间隔抹平。 */
  const loadedAt = React.useRef(0);

  React.useEffect(() => {
    let alive = true;
    const controller = new AbortController();
    const load = async () => {
      loadedAt.current = Date.now();
      try {
        const next = await fetchSummary(controller.signal);
        if (!alive) return;
        setSummary(next);
        setFailed(false);
      } catch {
        if (alive && !controller.signal.aborted) setFailed(true);
      }
    };
    const loadIfStale = () => {
      if (Date.now() - loadedAt.current >= REFRESH_MS) void load();
    };
    void load();
    const timer = window.setInterval(() => void load(), REFRESH_MS);
    window.addEventListener('focus', loadIfStale);
    return () => {
      alive = false;
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener('focus', loadIfStale);
    };
  }, []);

  const raw = useProjection?.('modelSelection');
  const projection = raw as ModelSelectionProjection | undefined;
  const provider = projection?.next?.provider ?? projection?.lastUsed?.provider;
  const row = selectedPlatform(summary, provider);
  const credits = row === undefined ? undefined : creditsOf(row);

  if (credits === undefined) {
    if (summary === undefined || provider === undefined) {
      return React.createElement(
        'div',
        { className: failed ? 'mst-tirc__dock mst-tirc__dock--error' : 'mst-tirc__dock mst-tirc__dock--loading' },
        failed ? t('dockFailed') : t('dockLoading'),
      );
    }
    return null;
  }

  return React.createElement(
    'div',
    { className: 'mst-tirc__dock', 'data-mst-tira-credits': 'true' },
    React.createElement('span', { className: 'mst-tirc__dockLabel' }, row?.displayName ?? ''),
    React.createElement('span', { className: 'mst-tirc__dockValue' }, Math.round(credits).toLocaleString('en-US')),
  );
}
