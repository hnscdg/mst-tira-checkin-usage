import React from 'react';

import type { AuthMethod, AuthSession, CheckinRow, PlatformRow, UsageState } from './types';

type Translate = (key: string) => string;

/** 配置编辑器里正在编辑的五项内容：对话、模型目录、签到（状态/领取）、积分。 */
export interface Draft {
  chat: string;
  models: string;
  checkinStatusUrl: string;
  checkinClaimUrl: string;
  usageUrl: string;
}

export const EMPTY_DRAFT: Draft = { chat: '', models: '', checkinStatusUrl: '', checkinClaimUrl: '', usageUrl: '' };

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
  if (status === 'restricted') return t('rowRestricted');
  return t('rowFailed');
}

/** 千分位整数；上游给的余额可能是小数，积分一律取整显示。 */
function formatNumber(value?: number): string {
  if (value === undefined || !Number.isFinite(value)) return '—';
  return Math.round(value).toLocaleString('en-US');
}

/** 解禁时间只到分钟：面板不需要秒级精度。 */
function unlockTime(until: number): string {
  const date = new Date(until);
  const pad = (value: number) => (value < 10 ? `0${value}` : String(value));
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 套餐额度明细：剩余 / 总额，末尾标出是哪个窗口。 */
function quotaNoteOf(quota: UsageState['quota'], t: Translate): string | undefined {
  if (quota === undefined) return undefined;
  const remaining = quota.total ?? quota.windows?.[0]?.remaining;
  if (remaining === undefined) return undefined;
  const head =
    quota.limit === undefined
      ? `${t('quotaLabel')} ${formatNumber(remaining)}`
      : `${t('quotaLabel')} ${formatNumber(remaining)} / ${formatNumber(quota.limit)}`;
  return quota.label === undefined ? head : `${head}（${quota.label}）`;
}

/** 账户余额明细：现金 + 赠金 + 代金券。 */
function balanceNoteOf(balance: UsageState['balance'], t: Translate): string | undefined {
  if (balance === undefined || typeof balance.total !== 'number') return undefined;
  return `${t('balanceLabel')} ¥${balance.total.toFixed(2)}`;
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
  onLogin,
  onAnswer,
  onCancelAuth,
  onOpenUrl,
  auth,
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
  onLogin: () => void;
  onAnswer: (value: string) => void;
  onCancelAuth: () => void;
  onOpenUrl: (url: string) => void;
  auth?: AuthSession;
  lastResult?: CheckinRow;
}): React.ReactElement {
  const [answer, setAnswer] = React.useState('');
  const credits = row.usage?.total ?? row.checkin?.credits;
  const checkedIn = row.checkin?.checkedIn === true;
  // 套餐额度与账户余额可能同时存在：主数字只放一个，另一个写成明细行。
  const notes = [quotaNoteOf(row.usage?.quota, t), balanceNoteOf(row.usage?.balance, t)].filter(
    (note): note is string => note !== undefined,
  );
  // 来源与能力都是次要事实，压成一行弱化文字，别让徽标刷屏。
  const meta: string[] = [];
  if (row.credential.sourceLabel !== undefined) meta.push(`${t('source')}: ${row.credential.sourceLabel}`);
  if (row.checkinSupported) meta.push(t('checkinSupported'));
  if (row.modelSupported) meta.push(t('modelSupported'));

  return React.createElement(
    'div',
    { className: 'mst-tirc__row' },
    React.createElement(
      'div',
      { className: 'mst-tirc__rowhead' },
      React.createElement(
        'div',
        { className: 'mst-tirc__name' },
        row.displayName,
        row.verified ? React.createElement(Tag, { tone: 'accent' }, t('verified')) : React.createElement(Tag, { tone: 'warn' }, t('unverified')),
      ),
      // 余额放在名字行右侧：不再单独占一列，行内宽度全部留给内容。
      React.createElement(
        'div',
        { className: 'mst-tirc__amount' },
        React.createElement('span', { className: 'mst-tirc__amountValue' }, formatNumber(credits)),
        React.createElement(
          'span',
          { className: 'mst-tirc__amountUnit' },
          row.usage?.unit === 'balance'
            ? t('balanceLabel')
            : row.usage?.unit === 'percent'
              ? t('percentLabel')
              : t('credits'),
        ),
      ),
    ),
    React.createElement(
      'p',
      { className: 'mst-tirc__desc' },
      row.description,
      meta.length > 0 ? ` · ${meta.join(' · ')}` : '',
    ),
    React.createElement(
      'div',
      { className: 'mst-tirc__tags' },
      React.createElement(Tag, { tone: row.status === 'ready' ? 'ok' : 'warn' }, row.status === 'ready' ? t('statusReady') : t('statusUnconfigured')),
      row.checkinSupported
        ? React.createElement(Tag, { tone: checkedIn ? 'ok' : undefined }, checkedIn ? t('checkedIn') : t('notCheckedIn'))
        : null,
      // 风控冷却单独一个徽标：写明几点恢复，别让用户以为再点一次就能好。
      row.restriction !== undefined
        ? React.createElement(Tag, { tone: 'warn' }, `${t('rowRestricted')} · ${t('restrictionUntil')} ${unlockTime(row.restriction.until)}`)
        : null,
      // 状态徽标已经写了「今日已签」时，结果同样是「already」就不再重复一个。
      lastResult !== undefined && lastResult.status !== 'restricted' && !(lastResult.status === 'already' && checkedIn)
        ? React.createElement(Tag, { tone: lastResult.status === 'claimed' ? 'ok' : 'warn' }, rowResultLabel(lastResult.status, t))
        : null,
      // 平台名旁边已经写了「需填地址」，这里就不再重复一个徽标。
      !row.modelSupported && row.verified ? React.createElement(Tag, { tone: 'warn' }, t('needsEndpoint')) : null,
      // 上游要求客户端签名这类「插件做不到」的情况，明确标出来，不留空白。
      row.checkinSupported === false && row.checkinUnavailableReason !== undefined
        ? React.createElement(Tag, { tone: 'warn' }, t('checkinUnavailable'))
        : null,
    ),
    // 套餐额度 / 账户余额明细排在徽标下面，弱化成一行小字。
    notes.length > 0
      ? React.createElement(
          'div',
          { className: 'mst-tirc__notes' },
          notes.map((note, index) => React.createElement('span', { key: index, className: 'mst-tirc__note' }, note)),
        )
      : null,
    row.checkinSupported === false && row.checkinUnavailableReason !== undefined
      ? React.createElement('p', { className: 'mst-tirc__notes mst-tirc__muted' }, row.checkinUnavailableReason)
      : null,
    row.restriction !== undefined
      ? React.createElement('p', { className: 'mst-tirc__notes mst-tirc__muted' }, t('restrictionHint'))
      : null,
    lastResult?.message !== undefined && lastResult.status !== 'claimed'
      ? React.createElement('p', { className: 'mst-tirc__result mst-tirc__muted' }, lastResult.message)
      : null,
    auth !== undefined && auth.status !== 'idle'
      ? React.createElement(
          'div',
          { className: 'mst-tirc__auth' },
          auth.notice !== undefined && auth.notice.message !== ''
            ? React.createElement(
                'p',
                { className: 'mst-tirc__authNotice' },
                auth.notice.message,
                auth.notice.url !== undefined && auth.notice.url !== ''
                  ? React.createElement(
                      'button',
                      { className: 'mst-tirc__linkBtn', onClick: () => onOpenUrl(auth.notice?.url ?? '') },
                      t('authOpenPage'),
                    )
                  : null,
              )
            : null,
          auth.prompt !== undefined
            ? React.createElement(
                'div',
                { className: 'mst-tirc__authPrompt' },
                React.createElement('input', {
                  className: 'mst-tirc__input',
                  type: auth.prompt.kind === 'secret' ? 'password' : 'text',
                  value: answer,
                  placeholder: auth.prompt.placeholder ?? t('authPlaceholder'),
                  onChange: (event: React.ChangeEvent<HTMLInputElement>) => setAnswer(event.target.value),
                }),
                React.createElement(
                  'button',
                  { className: 'mst-tirc__btn mst-tirc__btn--primary', onClick: () => onAnswer(answer), disabled: busy },
                  t('authSubmit'),
                ),
                React.createElement('button', { className: 'mst-tirc__btn', onClick: onCancelAuth }, t('authCancel')),
              )
            : null,
          auth.status !== 'running' && auth.message !== undefined && auth.message !== ''
            ? React.createElement('p', { className: 'mst-tirc__authResult' }, auth.message)
            : null,
        )
      : null,
    React.createElement(
      'div',
      { className: 'mst-tirc__controls' },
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
      // 操作按钮压成底部一行横排小按钮，占位最小；「清除凭据」弱化成文字。
      !editing
        ? React.createElement(
            'div',
            { className: 'mst-tirc__rowActions' },
            row.checkinSupported && row.status === 'ready' && row.restriction === undefined
              ? React.createElement(
                  'button',
                  { className: 'mst-tirc__btn mst-tirc__btn--sm mst-tirc__btn--primary', onClick: onCheckin, disabled: busy },
                  busy ? t('checking') : t('checkin'),
                )
              : null,
            React.createElement(
              'button',
              { className: 'mst-tirc__btn mst-tirc__btn--sm', onClick: onLogin, disabled: busy },
              row.status === 'ready' ? t('relogin') : t('login'),
            ),
            React.createElement(
              'button',
              { className: 'mst-tirc__btn mst-tirc__btn--sm', onClick: onStartEdit, disabled: busy },
              t('configure'),
            ),
            row.status === 'ready'
              ? React.createElement(
                  'button',
                  { className: 'mst-tirc__btn mst-tirc__btn--sm mst-tirc__btn--ghost', onClick: onClearToken, disabled: busy },
                  t('clear'),
                )
              : null,
          )
        : null,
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
          React.createElement(Field, {
            label: t('checkinStatusUrl'),
            value: draft.checkinStatusUrl,
            placeholder: row.checkinDefaults?.statusUrl || 'https://…/checkin/status',
            onChange: (value: string) => onDraftChange({ checkinStatusUrl: value }),
          }),
          React.createElement(Field, {
            label: t('checkinClaimUrl'),
            value: draft.checkinClaimUrl,
            placeholder: row.checkinDefaults?.claimUrl || 'https://…/checkin/claim',
            onChange: (value: string) => onDraftChange({ checkinClaimUrl: value }),
          }),
          React.createElement(Field, {
            label: t('usageUrl'),
            value: draft.usageUrl,
            placeholder: row.usageDefaultUrl || 'https://…/credits/summary',
            onChange: (value: string) => onDraftChange({ usageUrl: value }),
          }),
          React.createElement(
            'div',
            { className: 'mst-tirc__editorActions' },
            React.createElement('button', { className: 'mst-tirc__btn mst-tirc__btn--primary', onClick: onSave, disabled: busy }, t('save')),
            React.createElement('button', { className: 'mst-tirc__btn', onClick: onCancelEdit }, t('cancel')),
          ),
        )
      : null,
  );
}

/** 把一行现有的端点覆盖整理成草稿。 */
export function draftFrom(row: PlatformRow): Draft {
  const override = (row.overrides ?? {}) as Record<string, string | undefined>;
  return {
    chat: row.endpoints.chat === row.defaultEndpoints.chat ? '' : row.endpoints.chat,
    models: row.endpoints.models === row.defaultEndpoints.models ? '' : row.endpoints.models,
    checkinStatusUrl: typeof override.statusUrl === 'string' ? override.statusUrl : '',
    checkinClaimUrl: typeof override.claimUrl === 'string' ? override.claimUrl : '',
    usageUrl: typeof override.usageUrl === 'string' ? override.usageUrl : '',
  };
}

/** 合并草稿到端点覆盖表。空字符串表示「用默认值」。 */
export function applyDraft(overrides: Record<string, unknown>, id: string, draft: Draft): Record<string, unknown> {
  const next: Record<string, unknown> = { ...overrides };
  const entry: Record<string, string> = {};
  if (draft.chat.trim() !== '') entry.chat = draft.chat.trim();
  if (draft.models.trim() !== '') entry.models = draft.models.trim();
  if (draft.checkinStatusUrl.trim() !== '') entry.statusUrl = draft.checkinStatusUrl.trim();
  if (draft.checkinClaimUrl.trim() !== '') entry.claimUrl = draft.checkinClaimUrl.trim();
  if (draft.usageUrl.trim() !== '') entry.usageUrl = draft.usageUrl.trim();

  if (Object.keys(entry).length === 0) delete next[id];
  else next[id] = entry;
  return next;
}
