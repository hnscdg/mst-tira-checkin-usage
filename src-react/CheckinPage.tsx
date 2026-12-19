import React from 'react';

import {
  answerAuthorization,
  cancelAuthorization,
  checkinAll,
  checkinOne,
  clearToken,
  fetchAuthorization,
  fetchSettings,
  fetchSummary,
  saveAuthMethod,
  saveOverrides,
  saveSettings,
  startAuthorization,
  restartDsh,
} from './api';
import { applyDraft, draftFrom, EMPTY_DRAFT, PlatformRowView } from './components';
import type { Draft } from './components';
import type { AuthMethod, AuthSession, CheckinRow, PlatformRow, Settings, SummaryResponse } from './types';

type Translate = (key: string) => string;

export default function CheckinPage({ t }: { t: Translate }): React.ReactElement {
  const [summary, setSummary] = React.useState<SummaryResponse>();
  const [settings, setSettings] = React.useState<Settings>();
  const [error, setError] = React.useState<string>();
  const [loading, setLoading] = React.useState(true);
  const [busy, setBusy] = React.useState<string>();
  const [editing, setEditing] = React.useState<string>();
  const [draft, setDraft] = React.useState<Draft>(EMPTY_DRAFT);
  const [results, setResults] = React.useState<Record<string, CheckinRow>>({});
  const [auth, setAuth] = React.useState<Record<string, AuthSession>>({});
  // 已经打开过的授权页面不重复弹：轮询会一直看到同一条通知。
  const openedUrls = React.useRef<Record<string, boolean>>({});

  const load = React.useCallback(async () => {
    setLoading(true);
    setError(undefined);
    try {
      const [nextSummary, nextSettings] = await Promise.all([fetchSummary(), fetchSettings()]);
      setSummary(nextSummary);
      setSettings(nextSettings);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [nextSummary, nextSettings] = await Promise.all([fetchSummary(), fetchSettings()]);
        if (!alive) return;
        setSummary(nextSummary);
        setSettings(nextSettings);
      } catch (cause) {
        if (!alive) return;
        setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  const runAll = async () => {
    setBusy('__all__');
    setError(undefined);
    try {
      const { rows } = await checkinAll();
      const next: Record<string, CheckinRow> = {};
      for (const row of rows) next[row.accountId] = row;
      setResults((previous) => ({ ...previous, ...next }));
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(undefined);
    }
  };

  const runOne = async (id: string) => {
    setBusy(id);
    setError(undefined);
    try {
      const { row } = await checkinOne(id);
      setResults((previous) => ({ ...previous, [id]: row }));
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(undefined);
    }
  };

  /** 保存端点覆盖；凭据只通过本地客户端或浏览器授权获得。 */
  const saveRow = async (row: PlatformRow) => {
    setBusy(row.id);
    setError(undefined);
    try {
      const merged = applyDraft((settings?.overrides ?? {}) as Record<string, unknown>, row.id, draft);
      const next = await saveOverrides(merged);
      setSettings(next);
      setEditing(undefined);
      setDraft(EMPTY_DRAFT);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(undefined);
    }
  };

  const removeToken = async (id: string) => {
    setBusy(id);
    setError(undefined);
    try {
      await clearToken(id);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(undefined);
    }
  };

  const setAuthMethod = async (id: string, method: AuthMethod) => {
    setBusy(id);
    setError(undefined);
    try {
      const merged = { ...(settings?.authMethods ?? {}), [id]: method };
      setSettings(await saveAuthMethod(merged));
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(undefined);
    }
  };

  const toggleAuto = async (enabled: boolean) => {
    try {
      setSettings(await saveSettings({ autoCheckin: enabled }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  /** 发起浏览器授权：面板自己当界面，登录就发生在面板里。 */
  const login = async (id: string) => {
    setBusy(id);
    setError(undefined);
    try {
      const started = await startAuthorization(id);
      if (started?.started !== true) {
        setError(started?.message ?? '无法开始授权');
        setAuth((previous) => ({ ...previous, [id]: { status: 'failed', message: started?.message ?? '无法开始授权' } }));
        return;
      }
      openedUrls.current[id] = false;
      setAuth((previous) => ({ ...previous, [id]: { status: 'running' } }));
    } catch (cause) {
      const status = (cause as { status?: number })?.status;
      const message =
        status === 404
          ? '宿主还在跑旧版插件：重启 DSH 后再点一次（侧栏再按 Ctrl+R 刷新）'
          : cause instanceof Error
            ? cause.message
            : String(cause);
      setError(message);
      // 错误也要显示在点的那一行里，不然窄侧栏里根本看不到。
      setAuth((previous) => ({ ...previous, [id]: { status: 'failed', message } }));
    } finally {
      setBusy(undefined);
    }
  };

  const answer = async (id: string, value: string) => {
    try {
      await answerAuthorization(id, value);
      setAuth((previous) => ({ ...previous, [id]: { ...previous[id], prompt: undefined } }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const cancelAuth = async (id: string) => {
    try {
      await cancelAuthorization(id);
      setAuth((previous) => ({ ...previous, [id]: { status: 'cancelled', message: '已取消' } }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const openUrl = (id: string, url: string) => {
    if (url === '' || openedUrls.current[id] === true) return;
    openedUrls.current[id] = true;
    window.open(url, '_blank', 'noopener');
  };

  /** 重新加载插件界面：走 DSH 前端标准的整页重载路径（与宿主 reloadPage 一致）。 */
  const reloadPlugin = () => {
    window.location.reload();
  };

  /** 重启 DSH 应用与 Host：会中断当前会话，必须二次确认。 */
  const restartDshHost = async () => {
    if (!window.confirm(t('restartDshConfirm'))) return;
    setError(undefined);
    try {
      await restartDsh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  // 轮询进行中的授权：先拿到「打开页面」，再拿到「粘贴令牌」的提问。
  React.useEffect(() => {
    const running = Object.keys(auth).filter((key) => auth[key]?.status === 'running');
    if (running.length === 0) return undefined;
    const timer = window.setInterval(() => {
      for (const key of running) {
        void fetchAuthorization(key)
          .then((next) => {
            setAuth((previous) => ({ ...previous, [key]: next }));
            if (next.notice?.url !== undefined) openUrl(key, next.notice.url);
            if (next.status === 'authorized') void load();
          })
          .catch(() => {
            // 轮询失败不打断流程，下一次再试。
          });
      }
    }, 800);
    return () => window.clearInterval(timer);
  }, [auth, load]);

  const platforms: PlatformRow[] = summary?.platforms ?? [];

  return React.createElement(
    'div',
    { className: 'mst-tirc' },
    React.createElement(
      'div',
      { className: 'mst-tirc__head' },
      React.createElement(
        'div',
        null,
        React.createElement('h2', { className: 'mst-tirc__title' }, t('title')),
        React.createElement('p', { className: 'mst-tirc__sub' }, t('subtitle')),
      ),
      React.createElement(
        'div',
        { className: 'mst-tirc__actions' },
        React.createElement('button', { className: 'mst-tirc__btn', onClick: load, disabled: loading }, t('refresh')),
        React.createElement(
          'button',
          { className: 'mst-tirc__btn', onClick: reloadPlugin, title: t('reloadPluginHint') },
          t('reloadPlugin'),
        ),
        React.createElement(
          'button',
          { className: 'mst-tirc__btn mst-tirc__btn--primary', onClick: runAll, disabled: busy !== undefined || platforms.length === 0 },
          busy === '__all__' ? t('checking') : t('checkinAll'),
        ),
      ),
    ),

    error !== undefined ? React.createElement('div', { className: 'mst-tirc__notice mst-tirc__notice--error' }, `${t('errorTitle')}: ${error}`) : null,
    loading && platforms.length === 0 ? React.createElement('div', { className: 'mst-tirc__notice' }, t('loading')) : null,
    !loading && platforms.length === 0 ? React.createElement('div', { className: 'mst-tirc__notice' }, t('empty')) : null,

    React.createElement(
      'div',
      { className: 'mst-tirc__list' },
      platforms.map((row) =>
        React.createElement(PlatformRowView, {
          key: row.id,
          row,
          t,
          busy: busy === row.id,
          editing: editing === row.id,
          draft,
          lastResult: results[row.id],
          onDraftChange: (patch: Partial<Draft>) => setDraft((previous) => ({ ...previous, ...patch })),
          onStartEdit: () => {
            setEditing(row.id);
            setDraft(draftFrom(row));
          },
          onCancelEdit: () => {
            setEditing(undefined);
            setDraft(EMPTY_DRAFT);
          },
          onSave: () => saveRow(row),
          onClearToken: () => removeToken(row.id),
          onCheckin: () => runOne(row.id),
          onAuthMethod: (method: AuthMethod) => setAuthMethod(row.id, method),
          onLogin: () => login(row.id),
          onAnswer: (value: string) => answer(row.id, value),
          onCancelAuth: () => cancelAuth(row.id),
          onOpenUrl: (url: string) => openUrl(row.id, url),
          auth: auth[row.id],
        }),
      ),
    ),

    React.createElement(
      'div',
      { className: 'mst-tirc__section' },
      React.createElement('div', { className: 'mst-tirc__sectionTitle' }, t('settingsTitle')),
      React.createElement(
        'label',
        { className: 'mst-tirc__switch' },
        React.createElement('input', {
          type: 'checkbox',
          checked: settings?.autoCheckin === true,
          onChange: (event: React.ChangeEvent<HTMLInputElement>) => toggleAuto(event.target.checked),
          disabled: settings === undefined,
        }),
        React.createElement('span', null, t('autoCheckin')),
      ),
      React.createElement('p', { className: 'mst-tirc__hint' }, t('autoCheckinHint')),
      React.createElement('p', { className: 'mst-tirc__hint' }, t('configureHint')),
      React.createElement(
        'div',
        { className: 'mst-tirc__dangerZone' },
        React.createElement(
          'button',
          { className: 'mst-tirc__btn mst-tirc__btn--danger', onClick: restartDshHost, title: t('restartDshHint') },
          t('restartDsh'),
        ),
        React.createElement('span', { className: 'mst-tirc__hint' }, t('restartDshHint')),
      ),
    ),
  );
}
