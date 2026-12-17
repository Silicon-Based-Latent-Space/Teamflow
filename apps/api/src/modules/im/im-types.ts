export interface FeishuImConfig {
  webhookUrl: string;
  secret?: string;
}

export interface WecomImConfig {
  webhookUrl: string;
}

export interface QqImConfig {
  appId: string;
  appSecret: string;
  targetType: 'user' | 'group';
  targetId: string;
}

export interface ClawbotImConfig {
  botToken: string;
  baseUrl: string;
  ilinkBotId: string;
  ilinkUserId: string;
}

export type ImConfig = FeishuImConfig | WecomImConfig | QqImConfig | ClawbotImConfig;

export interface ClawbotImState {
  getUpdatesBuf: string;
  contexts: Record<string, string>;
  lastContact: string | null;
}

export function emptyClawbotState(): ClawbotImState {
  return { getUpdatesBuf: '', contexts: {}, lastContact: null };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}
