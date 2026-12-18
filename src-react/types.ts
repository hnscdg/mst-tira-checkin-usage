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

export interface UsageState {
  total?: number;
  limit?: number;
  consumed?: number;
  unavailable?: boolean;
  error?: string;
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
  modelSupported: boolean;
  endpoints: Endpoints;
  defaultEndpoints: Endpoints;
  authMethods: AuthMethods;
  status: 'ready' | 'unconfigured';
  credential: CredentialState;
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
  status: 'claimed' | 'already' | 'device-already' | 'disabled' | 'failed';
  credit?: number;
  message?: string;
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
