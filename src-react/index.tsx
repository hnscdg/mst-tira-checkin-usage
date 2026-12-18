// DSH client bundle entry.
// Must resolve the exact shape: window.__ModuleLoader__.load({ id, factory(require) { return { inject, apply } } })
import React from 'react';

import CheckinPage from './CheckinPage';
import CreditsDock from './CreditsDock';
import { NS, PANEL_ID } from './constants';
import { PanelIcon } from './components';
import { injectStyle } from './host';
import { en, zh } from './i18n';
import { CSS } from './styles';
import type { PluginContext } from './types';

// react is a platform seed word injected via factory(require) — never bundled.
const useReact = React;

export function apply(ctx: PluginContext): void {
  ctx.effect(() => injectStyle('mst-tira-checkin-usage-styles', CSS), 'mst-tira-checkin-usage: styles');

  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'mst-tira-checkin-usage: dictionaries');
  const t = ctx.locale.bind(NS);

  ctx.effect(() => {
    const offPanel = ctx.slots.inject('sidebar.panellist', () =>
      ctx.slots.register(
        { name: 'sidebar.panellist', id: PANEL_ID, order: 4, label: () => t('panel'), locale: NS },
        PanelIcon,
      ),
    );
    const offMain = ctx.slots.inject('main', () =>
      ctx.slots.register({ name: 'main', key: PANEL_ID, locale: NS }, () => React.createElement(CheckinPage, { t })),
    );
    // 输入框工具栏右侧（模型选择器旁）：只显示当前选中模型所属平台的积分。
    const offDock = ctx.slots.inject('conversation.input.right', () =>
      ctx.slots.register(
        { name: 'conversation.input.right', id: 'mst-tira-credits', order: 6, locale: NS },
        (props: { useProjection?: (key: 'modelSelection') => unknown }) =>
          React.createElement(CreditsDock, { t, useProjection: props.useProjection }),
      ),
    );
    return () => {
      offPanel();
      offMain();
      offDock();
    };
  }, 'mst-tira-checkin-usage: slots');
}

export const inject: string[] = ['slots', 'locale', 'layout'];

export const PLUGIN_ID = '@local/mst-tira-checkin-usage';
export const _reactReady = Boolean(useReact);
