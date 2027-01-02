/** API 1 · sandbox callback subset. Optional fields depend on the event source. */
export interface Context {
  config: Readonly<Record<string, string | number | boolean>>;
  sessionKey?: string;
  signal?: AbortSignal;
}

export interface CommandContext extends Context {
  command: string;
  rawText: string;
  args: string;
  isOwner?: boolean;
  senderName?: string;
  senderId?: string;
}

export interface Message extends Context {
  text: string;
  senderName?: string;
  senderId?: string;
}

export interface Wake extends Context {
  recentUserText?: string;
  isOwnerSession?: boolean;
  reason?: string;
  unreadCount?: number;
}

export interface Tick {
  nowMs: number;
  minuteKey: string;
  config: Context['config'];
  signal?: AbortSignal;
}

export type HostAccess = 'storage' | 'model' | 'media' | 'policy';

export type HostRequest =
  | { kind: 'get' | 'increment' | 'remove'; key: string; previousKey?: string }
  | { kind: 'set'; key: string; value: string }
  | { kind: 'model'; prompt: string }
  | { kind: 'image'; base64: string }
  | { kind: 'face'; id: number };

export type Result =
  | {
      handled?: boolean;
      reply?: string;
      recordToHistory?: boolean;
      recordUserMessage?: boolean;
      historySummary?: string;
    }
  | { handled: true; hostRequest: HostRequest };

export interface SettingOption {
  label: string;
  value: string;
}

export interface SettingField {
  key: string;
  label: string;
  type: 'text' | 'number' | 'boolean' | 'password' | 'textarea' | 'select';
  default?: string | number | boolean;
  secret?: boolean;
  min?: number;
  max?: number;
  step?: number;
  options?: SettingOption[];
}

export interface MenuCommandMeta {
  command?: string;
  cmd?: string;
  usage?: string;
  description?: string;
  desc?: string;
  scope?: 'all' | 'group' | 'private';
  ownerOnly?: boolean;
}

export interface SetupGuideResult {
  title?: string;
  summary?: string;
  notice?: string;
  panelAction?: string;
  panelTitle?: string;
  panelHeight?: number;
  checks?: Array<{
    id: string;
    label: string;
    status: 'ok' | 'warn' | 'missing' | 'info';
    detail?: string;
    actionId?: string;
    actionLabel?: string;
  }>;
  steps?: Array<{
    title: string;
    detail?: string;
    command?: string;
    actionId?: string;
    actionLabel?: string;
  }>;
}

type Callback<T, R> = (ctx: T) => R | Promise<R>;

export interface Plugin {
  id: string;
  name: string;
  description: string;
  version: string;
  module: 'daily' | 'behavior' | 'ops' | 'channels';
  capsuleId?: string;
  capsuleLabel?: string;
  menuGroup?: string;
  menuAliases?: string[];
  capabilities: ('network' | 'filesystem' | 'process' | 'dynamic-code' | 'plugin-config' | 'onebot' | 'external-mcp')[];
  hostAccess?: HostAccess[];
  settings?: SettingField[];
  menuCommands?: MenuCommandMeta[];
  commands?: Record<string, Callback<CommandContext, Result>>;
  actions?: Record<
    string,
    {
      label: string;
      description?: string;
      hidden?: boolean;
      timeoutMs?: number;
      run: Callback<{ config: Record<string, unknown>; payload: Record<string, unknown> }, unknown>;
    }
  >;
  setupGuide?: Callback<{ config: Readonly<Record<string, string | number | boolean>> }, SetupGuideResult>;
  hooks?: {
    onMessage?: Callback<Message, { block?: boolean; reply?: string; recordToHistory?: boolean; historySummary?: string }>;
    onBeforeWake?: Callback<Wake, { skip?: boolean; extraPrompt?: string }>;
    onTick?: Callback<Tick, { deliveries: Array<{ target: 'owner_private'; text: string }> }>;
  };
}
