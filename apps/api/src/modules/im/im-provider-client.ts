import { createHmac } from 'node:crypto';
import { isRecord } from './im-types';
import type { FeishuImConfig, QqImConfig, WecomImConfig } from './im-types';

export const IM_FETCH = Symbol('IM_FETCH');

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

const REQUEST_TIMEOUT_MS = 8000;
const QQ_TOKEN_URL = 'https://api.bot.qq.com/app/getAppAccessToken';
const QQ_API_BASE = 'https://api.bot.qq.com';
const QQ_TOKEN_INVALID_CODES = new Set([11241, 11243, 11251]);

export class ImDeliveryError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ImDeliveryError';
  }
}

function truncateUtf8(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  const chars = Array.from(text);
  const suffix = '…';
  let end = chars.length;
  while (end > 0 && Buffer.byteLength(chars.slice(0, end).join('') + suffix, 'utf8') > maxBytes) {
    end -= 1;
  }
  return chars.slice(0, end).join('') + suffix;
}

function fetchFailureReason(error: unknown): string {
  if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
    return '请求超时';
  }
  return '网络错误';
}

function numericField(record: Record<string, unknown>, key: string): number | null {
  const value = record[key];
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return null;
}

/** 飞书自定义机器人签名：HMAC-SHA256(key=`${timestamp}\n${secret}`, msg='') → base64。 */
export function feishuSign(timestamp: string, secret: string): string {
  return createHmac('sha256', `${timestamp}\n${secret}`).update('').digest('base64');
}

export interface ImProviderClientOptions {
  fetchImpl?: FetchLike;
  now?: () => number;
}

/**
 * 无状态 IM 平台的出站适配器（飞书 / 企业微信 / QQ 机器人）。
 * 只允许向各平台官方域名发请求，并校验业务返回码，避免 HTTP 200 被误判为成功。
 */
export class ImProviderClient {
  private readonly fetchImpl: FetchLike;
  private readonly now: () => number;
  private readonly qqTokens = new Map<string, { token: string; expiresAt: number }>();

  constructor(options: ImProviderClientOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? Date.now;
  }

  async sendFeishu(config: FeishuImConfig, text: string): Promise<void> {
    const body: Record<string, unknown> = {
      msg_type: 'text',
      content: { text: truncateUtf8(text, 4000) },
    };
    if (config.secret) {
      const timestamp = String(Math.floor(this.now() / 1000));
      body.timestamp = timestamp;
      body.sign = feishuSign(timestamp, config.secret);
    }
    const data = await this.postJson(config.webhookUrl, body, '飞书机器人');
    const code = numericField(data, 'code') ?? numericField(data, 'StatusCode');
    if (code !== 0) {
      const detail = typeof data.msg === 'string' ? data.msg : data.StatusMessage;
      throw new ImDeliveryError(
        'IM_DELIVERY_FAILED',
        `飞书机器人返回错误（code=${String(code ?? 'unknown')}）${typeof detail === 'string' ? `：${detail.slice(0, 120)}` : ''}`,
      );
    }
  }

  async sendWecom(config: WecomImConfig, text: string): Promise<void> {
    const data = await this.postJson(
      config.webhookUrl,
      { msgtype: 'text', text: { content: truncateUtf8(text, 1900) } },
      '企业微信机器人',
    );
    const code = numericField(data, 'errcode');
    if (code !== 0) {
      const detail = typeof data.errmsg === 'string' ? data.errmsg.slice(0, 120) : '';
      throw new ImDeliveryError(
        'IM_DELIVERY_FAILED',
        `企业微信机器人返回错误（errcode=${String(code ?? 'unknown')}）${detail ? `：${detail}` : ''}`,
      );
    }
  }

  async sendQq(config: QqImConfig, text: string): Promise<void> {
    const path =
      config.targetType === 'group'
        ? `/v2/groups/${encodeURIComponent(config.targetId)}/messages`
        : `/v2/users/${encodeURIComponent(config.targetId)}/messages`;
    const url = `${QQ_API_BASE}${path}`;
    const body = { content: truncateUtf8(text, 1900), msg_type: 0 };
    let token = await this.getQqAccessToken(config.appId, config.appSecret);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const response = await this.fetchQqJson(url, body, token);
      if (response.tokenInvalid && attempt === 0) {
        this.qqTokens.delete(config.appId);
        token = await this.getQqAccessToken(config.appId, config.appSecret);
        continue;
      }
      if (response.errorCode !== null && response.errorCode !== 0) {
        const detail = typeof response.data?.message === 'string' ? response.data.message : '';
        throw new ImDeliveryError(
          'IM_DELIVERY_FAILED',
          `QQ 机器人返回错误（err_code=${response.errorCode}）${detail ? `：${detail.slice(0, 120)}` : ''}`,
        );
      }
      if (response.httpStatus < 200 || response.httpStatus >= 300) {
        throw new ImDeliveryError('IM_DELIVERY_FAILED', `QQ 机器人 HTTP ${response.httpStatus}`);
      }
      if (!response.data) {
        throw new ImDeliveryError('IM_DELIVERY_FAILED', 'QQ 机器人返回了无法解析的响应');
      }
      return;
    }
    throw new ImDeliveryError(
      'IM_DELIVERY_FAILED',
      'QQ 机器人访问凭证失效，请检查 AppID/AppSecret',
    );
  }

  private async getQqAccessToken(appId: string, appSecret: string): Promise<string> {
    const cached = this.qqTokens.get(appId);
    if (cached && cached.expiresAt > this.now()) return cached.token;
    const data = await this.postJson(
      QQ_TOKEN_URL,
      { appId, clientSecret: appSecret },
      'QQ 机器人令牌',
    );
    const token = typeof data.access_token === 'string' ? data.access_token : null;
    if (!token) {
      const code = numericField(data, 'code');
      throw new ImDeliveryError(
        'IM_DELIVERY_FAILED',
        `QQ 机器人获取访问凭证失败（code=${String(code ?? 'unknown')}），请检查 AppID 与 AppSecret`,
      );
    }
    const expiresIn = numericField(data, 'expires_in') ?? 7200;
    const ttlSeconds = Math.max(expiresIn - 60, 30);
    this.qqTokens.set(appId, { token, expiresAt: this.now() + ttlSeconds * 1000 });
    return token;
  }

  private async fetchQqJson(
    url: string,
    body: unknown,
    token: string,
  ): Promise<{
    httpStatus: number;
    data: Record<string, unknown> | null;
    errorCode: number | null;
    tokenInvalid: boolean;
  }> {
    const { signal, cleanup } = timeoutSignal(REQUEST_TIMEOUT_MS);
    try {
      const response = await this.fetchImpl(url, {
        method: 'POST',
        headers: {
          authorization: `QQBot ${token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
        redirect: 'error',
        signal,
      });
      const raw = await response.text().catch(() => '');
      let data: Record<string, unknown> | null = null;
      try {
        const parsed: unknown = raw ? JSON.parse(raw) : null;
        if (isRecord(parsed)) data = parsed;
      } catch {
        data = null;
      }
      const errorCode = data
        ? (numericField(data, 'err_code') ?? numericField(data, 'code'))
        : null;
      return {
        httpStatus: response.status,
        data,
        errorCode,
        tokenInvalid:
          (errorCode !== null && QQ_TOKEN_INVALID_CODES.has(errorCode)) || response.status === 401,
      };
    } catch {
      throw new ImDeliveryError('IM_DELIVERY_FAILED', 'QQ 机器人请求失败（网络错误或超时）');
    } finally {
      cleanup();
    }
  }

  private async postJson(
    url: string,
    body: unknown,
    label: string,
  ): Promise<Record<string, unknown>> {
    const { signal, cleanup } = timeoutSignal(REQUEST_TIMEOUT_MS);
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        redirect: 'error',
        signal,
      });
    } catch (error) {
      throw new ImDeliveryError(
        'IM_DELIVERY_FAILED',
        `${label}请求失败（${fetchFailureReason(error)}）`,
      );
    } finally {
      cleanup();
    }
    const raw = await response.text().catch(() => '');
    let data: Record<string, unknown> | null = null;
    try {
      const parsed: unknown = raw ? JSON.parse(raw) : null;
      if (isRecord(parsed)) data = parsed;
    } catch {
      data = null;
    }
    if (!response.ok) {
      throw new ImDeliveryError('IM_DELIVERY_FAILED', `${label}返回 HTTP ${response.status}`);
    }
    if (!data) {
      throw new ImDeliveryError('IM_DELIVERY_FAILED', `${label}返回了无法解析的响应`);
    }
    return data;
  }
}

function timeoutSignal(timeoutMs: number): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return {
    signal: controller.signal,
    cleanup: () => clearTimeout(timer),
  };
}
