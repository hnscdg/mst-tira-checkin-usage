export interface CredentialState {
  configured: boolean;
  source?: string;
  sourceLabel?: string;
  credentialKey?: string;
  methods?: string[];
}

export interface CheckinState {
  enabled?: boolean;
  checkedIn?: boolean;
  credits?: number;
  error?: string;
}

export interface UsageWindow {
  label?: string;
  remaining?: number;
  limit?: number;
  consumed?: number;
  percentage?: number;
}

export interface UsageState {
  total?: number;
  limit?: number;
  consumed?: number;
  unavailable?: boolean;
  error?: string;
  /** 展示单位：credits = 积分，balance = 账户余额（元），percent = 剩余额度百分比。 */
  unit?: 'credits' | 'balance' | 'percent';
  balance?: {
    total?: number;
    cash?: number;
    gift?: number;
    voucher?: number;
    usedTokens?: number;
    packagePoints?: number;
  };
  quota?: {
    total?: number;
    limit?: number;
    consumed?: number;
    planName?: string;
    label?: string;
    windows?: UsageWindow[];
  };
}

export interface Endpoints {
  chat: string;
  models: string;
}

export type AuthMethod = 'local' | 'authorize';

export interface AuthMethods {
  available: AuthMethod[];
  selected: AuthMethod;
  default: AuthMethod;
}

export interface PlatformRow {
  id: string;
  displayName: string;
  description: string;
  verified: boolean;
  checkinSupported: boolean;
  /** 平台不支持签到时，上游限制的具体原因（例如要求客户端签名）。 */
  checkinUnavailableReason?: string;
  /** 目录里的默认签到地址，配置面板用它当占位。 */
  checkinDefaults?: { statusUrl: string; claimUrl: string };
  /** 目录里的默认积分地址，配置面板用它当占位。 */
  usageDefaultUrl?: string;
  modelSupported: boolean;
  endpoints: Endpoints;
  defaultEndpoints: Endpoints;
  /** 当前保存的端点覆盖，配置面板用它回填。 */
  overrides?: Record<string, unknown>;
  authMethods: AuthMethods;
  status: 'ready' | 'unconfigured';
  credential: CredentialState;
  /** 上游风控冷却：有值时签到/积分请求全部暂停，直到 until。 */
  restriction?: { until: number; message?: string };
  checkin?: CheckinState;
  usage?: UsageState;
}

export interface SummaryResponse {
  platforms: PlatformRow[];
  totals: { configured: number; total: number; sourceLabels: Record<string, string> };
}

export interface CheckinRow {
  accountId: string;
  accountName: string;
  status: 'claimed' | 'already' | 'device-already' | 'disabled' | 'restricted' | 'failed';
  /** status 为 restricted 时，预计解禁的时间戳（毫秒）。 */
  restrictedUntil?: number;
  credit?: number;
  message?: string;
}

export interface AuthNotice {
  message: string;
  url?: string;
}

export interface AuthPrompt {
  kind: 'text' | 'secret';
  message: string;
  placeholder?: string;
}

/** 一次浏览器授权的状态：面板轮询它来驱动登录交互。 */
export interface AuthSession {
  status: 'idle' | 'running' | 'authorized' | 'cancelled' | 'failed';
  message?: string;
  notice?: AuthNotice;
  prompt?: AuthPrompt;
}

export interface Settings {
  autoCheckin: boolean;
  autoCheckinMinuteOfDay: number;
  overrides: Record<string, unknown>;
  authMethods: Record<string, AuthMethod>;
}

export interface PluginContext {
  effect: (factory: () => (() => void) | void, label?: string) => void;
  locale: {
    register: (ns: string, dict: Record<string, unknown>) => () => void;
    bind: (ns: string) => (key: string, vars?: Record<string, unknown>) => string;
  };
  slots: {
    inject: (owner: string, install: () => unknown) => () => void;
    register: (decl: Record<string, unknown>, component: unknown) => () => void;
  };
}
