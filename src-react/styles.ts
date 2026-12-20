/** 全部颜色走 DSH 主题令牌，令牌缺失时回退到深浅都能看的字面色。 */
export const CSS = `
.mst-tirc {
  --mst-line: var(--dsw-alias-border-neutral, rgba(128,128,128,.28));
  --mst-muted: var(--dsw-alias-text-neutral-secondary, rgba(120,120,120,.95));
  --mst-text: var(--dsw-alias-text-neutral, currentColor);
  --mst-bg-subtle: var(--dsw-alias-bg-neutral-subtle, rgba(128,128,128,.06));
  --mst-accent: var(--dsw-alias-brand-primary, #b3352b);
  --mst-ok: var(--dsw-alias-text-success, #2f7d32);
  --mst-warn: var(--dsw-alias-text-warning, #b26a00);

  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 20px 24px 32px;
  color: var(--mst-text);
  font-size: 13px;
  line-height: 1.6;
  overflow-y: auto;
  height: 100%;
  box-sizing: border-box;
}

.mst-tirc__head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; }
.mst-tirc__title { font-size: 18px; font-weight: 600; letter-spacing: .02em; margin: 0; }
.mst-tirc__sub { color: var(--mst-muted); margin: 4px 0 0; }
.mst-tirc__actions { display: flex; align-items: center; gap: 8px; flex: none; }

.mst-tirc__btn {
  appearance: none;
  border: 1px solid var(--mst-line);
  background: transparent;
  color: inherit;
  border-radius: 6px;
  padding: 5px 12px;
  font-size: 12px;
  cursor: pointer;
  transition: background .15s ease, border-color .15s ease;
  font-family: inherit;
}
.mst-tirc__btn:hover:not(:disabled) { background: var(--mst-bg-subtle); }
.mst-tirc__btn:disabled { opacity: .5; cursor: not-allowed; }
.mst-tirc__btn--primary { border-color: var(--mst-accent); color: var(--mst-accent); font-weight: 600; }
.mst-tirc__btn--primary:hover:not(:disabled) { background: color-mix(in srgb, var(--mst-accent) 10%, transparent); }
.mst-tirc__btn--danger { color: var(--mst-warn); }
.mst-tirc__btn--sm { padding: 3px 9px; font-size: 11px; border-radius: 5px; }
.mst-tirc__btn--ghost { border-color: transparent; color: var(--mst-muted); padding-left: 6px; padding-right: 6px; }
.mst-tirc__btn--ghost:hover:not(:disabled) { color: var(--mst-warn); background: transparent; }

.mst-tirc__list { display: flex; flex-direction: column; gap: 10px; }

/* 分组：可用模型的在上，纯签到的在下；标题条本身不占卡片样式。 */
.mst-tirc__group { display: flex; flex-direction: column; gap: 2px; }
.mst-tirc__group--checkin { margin-top: 4px; padding-top: 6px; border-top: 1px dashed var(--mst-line); }
.mst-tirc__groupTitle { font-weight: 600; font-size: 13px; }
.mst-tirc__group--model .mst-tirc__groupTitle { color: var(--mst-accent); }
.mst-tirc__group--checkin .mst-tirc__groupTitle { color: var(--mst-muted); }
.mst-tirc__groupHint { color: var(--mst-muted); font-size: 12px; margin: 0 0 4px; }

/* 每个平台一张卡片：正文全宽，操作统一收在底部一行。 */
.mst-tirc__row {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 13px;
  border: 1px solid var(--mst-line);
  border-radius: 10px;
  background: var(--mst-bg-subtle);
}
.mst-tirc__rowhead { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
.mst-tirc__name { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-weight: 600; font-size: 14px; min-width: 0; }
.mst-tirc__desc { color: var(--mst-muted); margin: 0; font-size: 12px; }

.mst-tirc__tags { display: flex; flex-wrap: wrap; gap: 6px; }
.mst-tirc__tag {
  border: 1px solid var(--mst-line);
  border-radius: 4px;
  padding: 1px 7px;
  font-size: 11px;
  color: var(--mst-muted);
  white-space: nowrap;
}
.mst-tirc__tag--ok { color: var(--mst-ok); border-color: color-mix(in srgb, var(--mst-ok) 45%, transparent); }
.mst-tirc__tag--warn { color: var(--mst-warn); border-color: color-mix(in srgb, var(--mst-warn) 45%, transparent); }
.mst-tirc__tag--accent { color: var(--mst-accent); border-color: color-mix(in srgb, var(--mst-accent) 45%, transparent); }

.mst-tirc__amount { display: flex; align-items: baseline; gap: 4px; flex: none; }
.mst-tirc__amountValue { font-size: 15px; font-weight: 600; font-variant-numeric: tabular-nums; }
.mst-tirc__amountUnit { font-size: 11px; color: var(--mst-muted); }
.mst-tirc__notes { display: flex; flex-wrap: wrap; gap: 2px 12px; font-size: 11px; color: var(--mst-muted); font-variant-numeric: tabular-nums; }

.mst-tirc__auth { display: flex; flex-direction: column; gap: 6px; }
.mst-tirc__authNotice { font-size: 12px; color: var(--mst-muted); }
.mst-tirc__authPrompt { display: flex; gap: 6px; align-items: center; }
.mst-tirc__authResult { font-size: 12px; color: var(--mst-warn); }
.mst-tirc__linkBtn {
  border: none;
  background: none;
  padding: 0 0 0 6px;
  color: var(--mst-accent);
  font-size: 12px;
  font-family: inherit;
  cursor: pointer;
  text-decoration: underline;
}

.mst-tirc__editor { display: flex; flex-direction: column; gap: 10px; margin-top: 2px; }
.mst-tirc__field { display: flex; flex-direction: column; gap: 4px; }
.mst-tirc__fieldLabel { font-size: 11px; color: var(--mst-muted); }
.mst-tirc__controls { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.mst-tirc__method { display: flex; align-items: center; gap: 6px; }
.mst-tirc__rowActions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-left: auto; }
.mst-tirc__select {
  border: 1px solid var(--mst-line);
  background: transparent;
  color: inherit;
  border-radius: 6px;
  padding: 3px 8px;
  font-size: 12px;
  font-family: inherit;
  cursor: pointer;
}
.mst-tirc__select:focus { outline: 2px solid color-mix(in srgb, var(--mst-accent) 45%, transparent); outline-offset: 1px; }
.mst-tirc__editorActions { display: flex; gap: 8px; }
.mst-tirc__input {
  flex: 1;
  border: 1px solid var(--mst-line);
  background: transparent;
  color: inherit;
  border-radius: 6px;
  padding: 6px 10px;
  font-size: 12px;
  font-family: inherit;
}
.mst-tirc__input:focus { outline: 2px solid color-mix(in srgb, var(--mst-accent) 45%, transparent); outline-offset: 1px; }

.mst-tirc__notice {
  border: 1px solid var(--mst-line);
  border-radius: 6px;
  padding: 10px 12px;
  background: var(--mst-bg-subtle);
  color: var(--mst-muted);
}
.mst-tirc__notice--error { color: var(--mst-warn); border-color: color-mix(in srgb, var(--mst-warn) 45%, transparent); }

.mst-tirc__section { border-top: 1px solid var(--mst-line); padding-top: 14px; }
.mst-tirc__sectionTitle { font-weight: 600; margin-bottom: 8px; }
.mst-tirc__switch { display: flex; align-items: center; gap: 10px; cursor: pointer; }
.mst-tirc__switch input { width: 16px; height: 16px; accent-color: var(--mst-accent); cursor: pointer; }
.mst-tirc__hint { color: var(--mst-muted); margin-top: 6px; }
.mst-tirc__dangerZone {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px dashed var(--mst-line);
}
.mst-tirc__muted { color: var(--mst-muted); }
.mst-tirc__result { font-size: 12px; }

/* 输入框下方的积分合计（conversation.composer.dock）。 */
.mst-tirc__dock {
  --mst-muted: var(--dsw-alias-text-neutral-secondary, rgba(120,120,120,.95));
  --mst-text: var(--dsw-alias-text-neutral, currentColor);
  --mst-warn: var(--dsw-alias-text-warning, #b26a00);

  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 8px;
  padding: 2px 4px 4px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--mst-muted);
  font-variant-numeric: tabular-nums;
}
.mst-tirc__dockLabel { white-space: nowrap; }
.mst-tirc__dockValue { font-weight: 600; color: var(--mst-text); }
.mst-tirc__dockItems { display: inline-flex; flex-wrap: wrap; gap: 2px 10px; }
.mst-tirc__dockItem { white-space: nowrap; }
.mst-tirc__dock--error { color: var(--mst-warn); }
`;
