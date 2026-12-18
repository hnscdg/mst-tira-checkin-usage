import React from 'react';

import { checkinAll, checkinOne, clearToken, fetchSettings, fetchSummary, saveAuthMethod, saveOverrides, saveSettings } from './api';
import { applyDraft, draftFrom, EMPTY_DRAFT, PlatformRowView } from './components';
import type { Draft } from './components';
import type { AuthMethod, CheckinRow, PlatformRow, Settings, SummaryResponse } from './types';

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
    ),
  );
}
