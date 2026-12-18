import React from 'react';

import type { AuthMethod, CheckinRow, Endpoints, PlatformRow } from './types';

type Translate = (key: string) => string;

/** 配置编辑器里正在编辑的三项内容。 */
export interface Draft {
  chat: string;
  models: string;
}

export const EMPTY_DRAFT: Draft = { chat: '', models: '' };

export function PanelIcon(): React.ReactElement {
  return React.createElement(
    'svg',
    { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
    React.createElement('rect', { x: 1.5, y: 2.5, width: 13, height: 11, rx: 2, stroke: 'currentColor', strokeWidth: 1.3 }),
    React.createElement('path', { d: 'M4.5 6.5h4M4.5 9h7', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round' }),
    React.createElement('circle', { cx: 11.5, cy: 6.2, r: 1.5, stroke: 'currentColor', strokeWidth: 1.3 }),
  );
}

export function Tag({ tone, children }: { tone?: 'ok' | 'warn' | 'accent'; children?: React.ReactNode }): React.ReactElement {
  const suffix = tone === undefined ? '' : ` mst-tirc__tag--${tone}`;
  return React.createElement('span', { className: `mst-tirc__tag${suffix}` }, children);
}

function rowResultLabel(status: CheckinRow['status'], t: Translate): string {
  if (status === 'claimed') return t('rowClaimed');
  if (status === 'already') return t('rowAlready');
  if (status === 'device-already') return t('rowDevice');
  if (status === 'disabled') return t('rowDisabled');
  return t('rowFailed');
}

/** 积分是上游的精确余额；面板只显示整数，避免出现小数尾数。 */
function formatCredits(value?: number): string {
  if (value === undefined || !Number.isFinite(value)) return '—';
  return String(Math.round(value));
}

/** 凭据获取方式的展示名。 */
export function methodLabel(method: AuthMethod, t: Translate): string {
  if (method === 'local') return t('methodLocal');
  return t('methodAuthorize');
}

function Field({
  label,
  value,
  placeholder,
  secret,
  onChange,
}: {
  label: string;
  value: string;
  placeholder: string;
  secret?: boolean;
  onChange: (value: string) => void;
}): React.ReactElement {
  return React.createElement(
    'label',
    { className: 'mst-tirc__field' },
    React.createElement('span', { className: 'mst-tirc__fieldLabel' }, label),
    React.createElement('input', {
      className: 'mst-tirc__input',
      type: secret === true ? 'password' : 'url',
      value,
      placeholder,
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => onChange(event.target.value),
    }),
  );
}

export function PlatformRowView({
  row,
  t,
  busy,
  editing,
  draft,
  onDraftChange,
  onStartEdit,
  onCancelEdit,
  onSave,
  onClearToken,
  onCheckin,
  onAuthMethod,
  lastResult,
}: {
  row: PlatformRow;
  t: Translate;
  busy: boolean;
  editing: boolean;
  draft: Draft;
  onDraftChange: (patch: Partial<Draft>) => void;
  onStartEdit: () => void;
  onCancelEdit: () => void;
  onSave: () => void;
  onClearToken: () => void;
  onCheckin: () => void;
  onAuthMethod: (method: AuthMethod) => void;
  lastResult?: CheckinRow;
}): React.ReactElement {
  const credits = row.usage?.total ?? row.checkin?.credits;
  const checkedIn = row.checkin?.checkedIn === true;

  return React.createElement(
    'div',
    { className: 'mst-tirc__row' },
    React.createElement(
      'div',
      { className: 'mst-tirc__rowmain' },
      React.createElement(
        'div',
        { className: 'mst-tirc__name' },
        row.displayName,
        row.verified ? React.createElement(Tag, { tone: 'accent' }, t('verified')) : React.createElement(Tag, { tone: 'warn' }, t('unverified')),
      ),
      React.createElement('p', { className: 'mst-tirc__desc' }, row.description),
      React.createElement(
        'div',
        { className: 'mst-tirc__tags' },
        React.createElement(Tag, { tone: row.status === 'ready' ? 'ok' : 'warn' }, row.status === 'ready' ? t('statusReady') : t('statusUnconfigured')),
        row.credential.sourceLabel !== undefined ? React.createElement(Tag, null, `${t('source')}: ${row.credential.sourceLabel}`) : null,
        row.checkinSupported ? React.createElement(Tag, null, t('checkinSupported')) : null,
        row.modelSupported ? React.createElement(Tag, { tone: 'accent' }, t('modelSupported')) : React.createElement(Tag, { tone: 'warn' }, t('needsEndpoint')),
        row.checkinSupported
          ? React.createElement(Tag, { tone: checkedIn ? 'ok' : undefined }, checkedIn ? t('checkedIn') : t('notCheckedIn'))
          : null,
        lastResult !== undefined ? React.createElement(Tag, { tone: lastResult.status === 'claimed' ? 'ok' : 'warn' }, rowResultLabel(lastResult.status, t)) : null,
      ),
      lastResult?.message !== undefined && lastResult.status !== 'claimed'
        ? React.createElement('p', { className: 'mst-tirc__result mst-tirc__muted' }, lastResult.message)
        : null,
      React.createElement(
        'label',
        { className: 'mst-tirc__method' },
        React.createElement('span', { className: 'mst-tirc__fieldLabel' }, t('authMethod')),
        React.createElement(
          'select',
          {
            className: 'mst-tirc__select',
            value: row.authMethods.selected,
            disabled: busy,
            onChange: (event: React.ChangeEvent<HTMLSelectElement>) => onAuthMethod(event.target.value as AuthMethod),
          },
          row.authMethods.available.map((method) =>
            React.createElement('option', { key: method, value: method }, methodLabel(method, t)),
          ),
        ),
      ),
      editing
        ? React.createElement(
            'div',
            { className: 'mst-tirc__editor' },
            React.createElement(Field, {
              label: t('chatUrl'),
              value: draft.chat,
              placeholder: row.defaultEndpoints.chat || 'https://…/v1/chat/completions',
              onChange: (value: string) => onDraftChange({ chat: value }),
            }),
            React.createElement(Field, {
              label: t('modelsUrl'),
              value: draft.models,
              placeholder: row.defaultEndpoints.models || 'https://…/v1/models',
              onChange: (value: string) => onDraftChange({ models: value }),
            }),
            React.createElement(
              'div',
              { className: 'mst-tirc__editorActions' },
              React.createElement('button', { className: 'mst-tirc__btn mst-tirc__btn--primary', onClick: onSave, disabled: busy }, t('save')),
              React.createElement('button', { className: 'mst-tirc__btn', onClick: onCancelEdit }, t('cancel')),
            ),
          )
        : null,
    ),
    React.createElement(
      'div',
      { className: 'mst-tirc__rowside' },
      React.createElement(
        'div',
        { className: 'mst-tirc__metrics' },
        React.createElement(
          'div',
          null,
          React.createElement('div', { className: 'mst-tirc__metricValue' }, formatCredits(credits)),
          React.createElement('div', { className: 'mst-tirc__metricLabel' }, t('credits')),
        ),
      ),
      row.checkinSupported && row.status === 'ready' && !editing
        ? React.createElement(
            'button',
            { className: 'mst-tirc__btn mst-tirc__btn--primary', onClick: onCheckin, disabled: busy },
            busy ? t('checking') : t('checkin'),
          )
        : null,
      !editing ? React.createElement('button', { className: 'mst-tirc__btn', onClick: onStartEdit, disabled: busy }, t('configure')) : null,
      row.status === 'ready' && !editing
        ? React.createElement('button', { className: 'mst-tirc__btn mst-tirc__btn--danger', onClick: onClearToken, disabled: busy }, t('clear'))
        : null,
    ),
  );
}

/** 把一行现有的端点覆盖整理成草稿。 */
export function draftFrom(row: PlatformRow): Draft {
  return {
    chat: row.endpoints.chat === row.defaultEndpoints.chat ? '' : row.endpoints.chat,
    models: row.endpoints.models === row.defaultEndpoints.models ? '' : row.endpoints.models,
  };
}

/** 合并草稿到端口覆盖表。空字符串表示「用默认值」。 */
export function applyDraft(overrides: Record<string, unknown>, id: string, draft: Draft): Record<string, unknown> {
  const next: Record<string, unknown> = { ...overrides };
  const entry: Partial<Endpoints> = {};
  if (draft.chat.trim() !== '') entry.chat = draft.chat.trim();
  if (draft.models.trim() !== '') entry.models = draft.models.trim();

  if (entry.chat === undefined && entry.models === undefined) delete next[id];
  else next[id] = entry;
  return next;
}
