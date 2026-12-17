import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import type { UserImBinding } from '@prisma/client';
import { randomBytes } from 'node:crypto';
import { DomainError } from '../../common/domain-error';
import { ImBindingStore } from './im-binding-store';
import { IM_FETCH, ImDeliveryError, type FetchLike } from './im-provider-client';
import { isRecord, readString } from './im-types';
import type { ClawbotImConfig } from './im-types';

// 官方协议基线：@tencent-weixin/openclaw-weixin@2.4.10（npm 官方包）
const FIXED_BASE_URL = 'https://ilinkai.weixin.qq.com';
const ILINK_APP_ID = 'bot';
const CHANNEL_VERSION = '2.4.10';
const ILINK_APP_CLIENT_VERSION = String((2 << 16) | (4 << 8) | 10);
const BOT_AGENT = 'TeamFlow/0.1.0';

const QR_SESSION_RETENTION_MS = 2 * 60_000;
const SEND_TIMEOUT_MS = 15_000;
const LIFECYCLE_TIMEOUT_MS = 5_000;
const MAX_FAILURES = 3;
const STALE_TOKEN_CODE = -14;

export interface ClawbotTimings {
  qrSessionTtlMs: number;
  qrPollTimeoutMs: number;
  qrPollIntervalMs: number;
  longPollTimeoutMs: number;
  retryDelayMs: number;
  backoffDelayMs: number;
  emptyPollDelayMs: number;
}

const DEFAULT_CLAWBOT_TIMINGS: ClawbotTimings = {
  qrSessionTtlMs: 5 * 60_000,
  qrPollTimeoutMs: 35_000,
  qrPollIntervalMs: 1_000,
  longPollTimeoutMs: 35_000,
  retryDelayMs: 2_000,
  backoffDelayMs: 30_000,
  emptyPollDelayMs: 300,
};

export type ClawbotQrStatus =
  | 'wait'
  | 'scanned'
  | 'need_verifycode'
  | 'verify_code_blocked'
  | 'expired'
  | 'confirmed'
  | 'error';

export interface ClawbotQrSessionDto {
  status: ClawbotQrStatus;
  qrcodeUrl: string | null;
  message: string | null;
  expiresInSeconds: number;
}

interface QrLoginSession {
  qrcode: string;
  qrcodeUrl: string;
  baseUrl: string;
  status: ClawbotQrStatus;
  message: string | null;
  pendingVerifyCode: string | null;
  expiresAt: number;
  abort: AbortController;
  done: boolean;
}

interface JsonResult {
  status: number;
  data: Record<string, unknown> | null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function linkedSignal(
  timeoutMs: number,
  external?: AbortSignal,
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onExternalAbort = () => controller.abort();
  if (external) {
    if (external.aborted) controller.abort();
    else external.addEventListener('abort', onExternalAbort, { once: true });
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      external?.removeEventListener('abort', onExternalAbort);
    },
  };
}

function commonHeaders(): Record<string, string> {
  return {
    'iLink-App-Id': ILINK_APP_ID,
    'iLink-App-ClientVersion': ILINK_APP_CLIENT_VERSION,
  };
}

function ilinkHeaders(token?: string): Record<string, string> {
  const randomUint32 = randomBytes(4).readUInt32BE(0).toString();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    AuthorizationType: 'ilink_bot_token',
    'X-WECHAT-UIN': Buffer.from(randomUint32, 'utf8').toString('base64'),
    ...commonHeaders(),
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

function baseInfo(): Record<string, string> {
  return { channel_version: CHANNEL_VERSION, bot_agent: BOT_AGENT };
}

function normalizeClawbotBaseUrl(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    const host = url.hostname.toLowerCase();
    if (host !== 'weixin.qq.com' && !host.endsWith('.weixin.qq.com')) return null;
    return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
  } catch {
    return null;
  }
}

function responseCode(data: Record<string, unknown> | null): number {
  if (!data) return 0;
  if (typeof data.ret === 'number' && data.ret !== 0) return data.ret;
  if (typeof data.errcode === 'number' && data.errcode !== 0) return data.errcode;
  return 0;
}

@Injectable()
export class ClawbotService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(ClawbotService.name);
  private readonly qrSessions = new Map<string, QrLoginSession>();
  private readonly loops = new Map<string, AbortController>();
  private readonly timings: ClawbotTimings;
  private shuttingDown = false;

  constructor(
    @Inject(IM_FETCH) private readonly fetchImpl: FetchLike,
    private readonly store: ImBindingStore,
    @Optional() timings?: Partial<ClawbotTimings>,
  ) {
    this.timings = { ...DEFAULT_CLAWBOT_TIMINGS, ...timings };
  }

  async onApplicationBootstrap(): Promise<void> {
    try {
      const bindings = await this.store.findEnabledClawbot();
      for (const binding of bindings) this.ensurePolling(binding.userId);
    } catch (error) {
      this.logger.warn(`ClawBot poller bootstrap skipped: ${(error as Error).message}`);
    }
  }

  onApplicationShutdown(): void {
    this.shuttingDown = true;
    for (const session of this.qrSessions.values()) session.abort.abort();
    this.qrSessions.clear();
    for (const controller of this.loops.values()) controller.abort();
    this.loops.clear();
  }

  async startQrLogin(userId: string): Promise<ClawbotQrSessionDto> {
    this.purgeQrSessions();
    this.abortQrSession(userId);
    const startedAt = Date.now();
    const { signal, cleanup } = linkedSignal(SEND_TIMEOUT_MS);
    let result: JsonResult;
    try {
      result = await this.requestJson(
        `${FIXED_BASE_URL}/ilink/bot/get_bot_qrcode?bot_type=3`,
        {
          method: 'POST',
          headers: ilinkHeaders(),
          body: JSON.stringify({ local_token_list: [] }),
        },
        signal,
      );
    } catch {
      throw new DomainError(
        'IM_DELIVERY_FAILED',
        502,
        '请求微信 ClawBot 登录二维码失败，请稍后重试',
      );
    } finally {
      cleanup();
    }
    const qrcode = readString(result.data?.qrcode);
    const qrcodeUrl = readString(result.data?.qrcode_img_content);
    if (result.status < 200 || result.status >= 300 || !qrcode || !qrcodeUrl) {
      throw new DomainError('IM_DELIVERY_FAILED', 502, '微信 ClawBot 未返回有效的登录二维码');
    }
    const session: QrLoginSession = {
      qrcode,
      qrcodeUrl,
      baseUrl: FIXED_BASE_URL,
      status: 'wait',
      message: null,
      pendingVerifyCode: null,
      expiresAt: startedAt + this.timings.qrSessionTtlMs,
      abort: new AbortController(),
      done: false,
    };
    this.qrSessions.set(userId, session);
    void this.runQrLoop(userId, session);
    return this.toQrDto(session);
  }

  getQrStatus(userId: string): ClawbotQrSessionDto {
    this.purgeQrSessions();
    const session = this.qrSessions.get(userId);
    if (!session) {
      throw new DomainError('IM_CLAWBOT_QR_EXPIRED', 410, '二维码会话已过期，请重新生成');
    }
    if (!session.done && session.status !== 'confirmed' && Date.now() >= session.expiresAt) {
      session.status = 'expired';
      session.message = '二维码已过期，请刷新重试';
      session.done = true;
      session.abort.abort();
    }
    return this.toQrDto(session);
  }

  submitVerifyCode(userId: string, verifyCode: string): ClawbotQrSessionDto {
    const session = this.qrSessions.get(userId);
    if (!session || session.done || Date.now() >= session.expiresAt) {
      throw new DomainError('IM_CLAWBOT_QR_EXPIRED', 410, '二维码会话已过期，请重新生成');
    }
    session.pendingVerifyCode = verifyCode;
    session.status = 'scanned';
    session.message = null;
    return this.toQrDto(session);
  }

  ensurePolling(userId: string): void {
    if (this.shuttingDown) return;
    const existing = this.loops.get(userId);
    if (existing && !existing.signal.aborted) return;
    const controller = new AbortController();
    this.loops.set(userId, controller);
    void this.runUpdatesLoop(userId, controller)
      .catch((error) => {
        this.logger.warn(`ClawBot updates loop stopped: ${(error as Error).message}`);
      })
      .finally(() => {
        if (this.loops.get(userId) === controller) this.loops.delete(userId);
      });
  }

  stopPolling(userId: string): void {
    const controller = this.loops.get(userId);
    if (controller) {
      controller.abort();
      this.loops.delete(userId);
    }
  }

  async sendMessage(binding: UserImBinding, config: ClawbotImConfig, text: string): Promise<void> {
    const state = this.store.decryptState(binding);
    const target = this.pickTarget(config, state);
    if (!target) {
      throw new ImDeliveryError(
        'IM_CLAWBOT_NOT_ACTIVATED',
        '请先在微信中给 ClawBot 机器人发送任意一条消息，以激活推送',
      );
    }
    const baseUrl = normalizeClawbotBaseUrl(config.baseUrl);
    if (!baseUrl) {
      throw new ImDeliveryError('IM_DELIVERY_FAILED', '微信 ClawBot 服务地址无效，请重新扫码绑定');
    }
    const body = {
      msg: {
        from_user_id: '',
        to_user_id: target.userId,
        client_id: `teamflow-${Date.now()}-${randomBytes(4).toString('hex')}`,
        message_type: 2,
        message_state: 2,
        context_token: target.contextToken,
        item_list: [{ type: 1, text_item: { text: text.slice(0, 4000) } }],
      },
      base_info: baseInfo(),
    };
    const { signal, cleanup } = linkedSignal(SEND_TIMEOUT_MS);
    let result: JsonResult;
    try {
      result = await this.requestJson(
        `${baseUrl}/ilink/bot/sendmessage`,
        {
          method: 'POST',
          headers: ilinkHeaders(config.botToken),
          body: JSON.stringify(body),
        },
        signal,
      );
    } catch {
      throw new ImDeliveryError('IM_DELIVERY_FAILED', '微信 ClawBot 请求失败（网络错误或超时）');
    } finally {
      cleanup();
    }
    if (result.status < 200 || result.status >= 300) {
      throw new ImDeliveryError('IM_DELIVERY_FAILED', `微信 ClawBot 返回 HTTP ${result.status}`);
    }
    const code = responseCode(result.data);
    if (code === STALE_TOKEN_CODE) {
      await this.store.updateFields(binding.userId, 'WECHAT_CLAWBOT', {
        status: 'NEEDS_RELOGIN',
        lastErrorCode: 'IM_CLAWBOT_TOKEN_EXPIRED',
        lastErrorAt: new Date(),
      });
      this.stopPolling(binding.userId);
      throw new ImDeliveryError(
        'IM_CLAWBOT_TOKEN_EXPIRED',
        '微信 ClawBot 连接已失效，请重新扫码绑定',
      );
    }
    if (code !== 0) {
      throw new ImDeliveryError('IM_DELIVERY_FAILED', `微信 ClawBot 返回错误（ret=${code}）`);
    }
  }

  private pickTarget(
    config: ClawbotImConfig,
    state: { contexts: Record<string, string>; lastContact: string | null },
  ): { userId: string; contextToken: string } | null {
    const order = [config.ilinkUserId, state.lastContact, ...Object.keys(state.contexts)];
    for (const candidate of order) {
      if (!candidate) continue;
      const contextToken = state.contexts[candidate];
      if (contextToken) return { userId: candidate, contextToken };
    }
    return null;
  }

  private async runQrLoop(userId: string, session: QrLoginSession): Promise<void> {
    try {
      while (!session.abort.signal.aborted && !session.done && Date.now() < session.expiresAt) {
        if (session.status === 'need_verifycode' && !session.pendingVerifyCode) {
          await sleep(300);
          continue;
        }
        const params = new URLSearchParams({ qrcode: session.qrcode });
        if (session.pendingVerifyCode) params.set('verify_code', session.pendingVerifyCode);
        const { signal, cleanup } = linkedSignal(
          this.timings.qrPollTimeoutMs,
          session.abort.signal,
        );
        let result: JsonResult | null = null;
        try {
          result = await this.requestJson(
            `${session.baseUrl}/ilink/bot/get_qrcode_status?${params.toString()}`,
            { method: 'GET', headers: commonHeaders() },
            signal,
          );
        } catch {
          result = null;
        } finally {
          cleanup();
        }
        if (session.abort.signal.aborted || session.done) break;
        if (!result || result.status >= 500 || !result.data) {
          await sleep(this.timings.qrPollIntervalMs);
          continue;
        }
        if (result.status < 200 || result.status >= 300) {
          this.failQrSession(session, '微信 ClawBot 登录状态查询失败，请刷新二维码重试');
          return;
        }
        const status = readString(result.data.status);
        switch (status) {
          case 'wait':
            break;
          case 'scaned':
            if (session.status !== 'scanned') {
              session.status = 'scanned';
              session.message = null;
            }
            session.pendingVerifyCode = null;
            break;
          case 'need_verifycode':
            session.status = 'need_verifycode';
            session.message = session.pendingVerifyCode
              ? '配对码不正确，请重新输入手机微信显示的数字'
              : '请输入手机微信显示的数字配对码';
            session.pendingVerifyCode = null;
            break;
          case 'verify_code_blocked':
            session.status = 'verify_code_blocked';
            session.message = '配对码多次输入错误，请稍后刷新二维码重试';
            session.pendingVerifyCode = null;
            session.done = true;
            break;
          case 'expired':
            session.status = 'expired';
            session.message = '二维码已过期，请刷新重试';
            session.done = true;
            break;
          case 'scaned_but_redirect': {
            const host = readString(result.data.redirect_host);
            const candidate = host
              ? normalizeClawbotBaseUrl(/^https?:\/\//i.test(host) ? host : `https://${host}`)
              : null;
            if (candidate) session.baseUrl = candidate;
            break;
          }
          case 'binded_redirect':
            this.failQrSession(session, '该微信已绑定其他 ClawBot 连接，请先在微信中解除后重试');
            return;
          case 'confirmed':
            await this.completeQrLogin(userId, session, result.data);
            return;
          default:
            break;
        }
        await sleep(this.timings.qrPollIntervalMs);
      }
      if (!session.done && !session.abort.signal.aborted && Date.now() >= session.expiresAt) {
        session.status = 'expired';
        session.message = '二维码已过期，请刷新重试';
        session.done = true;
      }
    } catch (error) {
      this.logger.warn(`ClawBot QR loop failed: ${(error as Error).message}`);
      this.failQrSession(session, '微信 ClawBot 登录流程异常，请刷新二维码重试');
    }
  }

  private async completeQrLogin(
    userId: string,
    session: QrLoginSession,
    data: Record<string, unknown>,
  ): Promise<void> {
    const botToken = readString(data.bot_token);
    const ilinkBotId = readString(data.ilink_bot_id);
    const ilinkUserId = readString(data.ilink_user_id) ?? '';
    const baseUrl = normalizeClawbotBaseUrl(readString(data.baseurl) ?? FIXED_BASE_URL);
    if (!botToken || !ilinkBotId || !baseUrl) {
      this.failQrSession(session, '微信 ClawBot 登录响应不完整，请刷新二维码重试');
      return;
    }
    try {
      await this.store.upsertClawbotConfig(
        userId,
        { botToken, baseUrl, ilinkBotId, ilinkUserId },
        '微信 ClawBot',
      );
      session.status = 'confirmed';
      session.message = '已绑定，请在微信里给机器人发送一条消息以激活推送';
      session.pendingVerifyCode = null;
      session.done = true;
      this.ensurePolling(userId);
    } catch (error) {
      this.logger.error(`ClawBot binding persist failed: ${(error as Error).message}`);
      this.failQrSession(session, '保存微信 ClawBot 绑定失败，请刷新二维码重试');
    }
  }

  private async runUpdatesLoop(userId: string, controller: AbortController): Promise<void> {
    let failures = 0;
    let tokenExpired = false;
    let lastConfig: ClawbotImConfig | null = null;
    let lastBaseUrl: string | null = null;
    let lifecycleStarted = false;
    try {
      while (!controller.signal.aborted) {
        const binding = await this.store.find(userId, 'WECHAT_CLAWBOT');
        if (!binding || !binding.enabled || binding.status === 'NEEDS_RELOGIN') break;
        const config = this.store.decryptConfig<ClawbotImConfig>(binding);
        const baseUrl = normalizeClawbotBaseUrl(config.baseUrl);
        if (!baseUrl) break;
        lastConfig = config;
        lastBaseUrl = baseUrl;
        if (!lifecycleStarted) {
          lifecycleStarted = true;
          await this.notifyLifecycle(baseUrl, config.botToken, 'ilink/bot/msg/notifystart');
        }
        const state = this.store.decryptState(binding);
        const { signal, cleanup } = linkedSignal(this.timings.longPollTimeoutMs, controller.signal);
        let result: JsonResult | null = null;
        let requestFailed = false;
        try {
          result = await this.requestJson(
            `${baseUrl}/ilink/bot/getupdates`,
            {
              method: 'POST',
              headers: ilinkHeaders(config.botToken),
              body: JSON.stringify({ get_updates_buf: state.getUpdatesBuf, base_info: baseInfo() }),
            },
            signal,
          );
        } catch {
          requestFailed = true;
        } finally {
          cleanup();
        }
        if (controller.signal.aborted) break;
        if (requestFailed || !result) {
          failures += 1;
          await sleep(
            failures >= MAX_FAILURES ? this.timings.backoffDelayMs : this.timings.retryDelayMs,
          );
          continue;
        }
        if (result.status < 200 || result.status >= 300 || !result.data) {
          failures += 1;
          await sleep(
            failures >= MAX_FAILURES ? this.timings.backoffDelayMs : this.timings.retryDelayMs,
          );
          continue;
        }
        const code = responseCode(result.data);
        if (code === STALE_TOKEN_CODE) {
          await this.store.updateFields(userId, 'WECHAT_CLAWBOT', {
            status: 'NEEDS_RELOGIN',
            lastErrorCode: 'IM_CLAWBOT_TOKEN_EXPIRED',
            lastErrorAt: new Date(),
          });
          tokenExpired = true;
          break;
        }
        if (code !== 0) {
          failures += 1;
          await sleep(
            failures >= MAX_FAILURES ? this.timings.backoffDelayMs : this.timings.retryDelayMs,
          );
          continue;
        }
        failures = 0;
        let changed = false;
        const nextBuf = readString(result.data.get_updates_buf);
        if (nextBuf && nextBuf !== state.getUpdatesBuf) {
          state.getUpdatesBuf = nextBuf;
          changed = true;
        }
        const msgs = Array.isArray(result.data.msgs) ? result.data.msgs : [];
        let receivedContext = false;
        for (const rawMessage of msgs) {
          if (!isRecord(rawMessage) || rawMessage.message_type !== 1) continue;
          const fromUserId = readString(rawMessage.from_user_id);
          const contextToken = readString(rawMessage.context_token);
          if (!fromUserId || !contextToken) continue;
          state.contexts[fromUserId] = contextToken;
          state.lastContact = fromUserId;
          receivedContext = true;
          changed = true;
        }
        if (changed && !controller.signal.aborted) {
          await this.store.updateState(userId, 'WECHAT_CLAWBOT', state);
        }
        if (receivedContext && binding.status === 'PENDING_ACTIVATION') {
          await this.store.updateFields(userId, 'WECHAT_CLAWBOT', {
            status: 'ACTIVE',
            lastErrorCode: null,
            lastErrorAt: null,
          });
        }
        if (msgs.length === 0) await sleep(this.timings.emptyPollDelayMs);
      }
    } finally {
      if (!tokenExpired && lastConfig && lastBaseUrl && !this.shuttingDown) {
        await this.notifyLifecycle(lastBaseUrl, lastConfig.botToken, 'ilink/bot/msg/notifystop');
      }
    }
  }

  private async notifyLifecycle(
    baseUrl: string,
    token: string,
    endpoint: 'ilink/bot/msg/notifystart' | 'ilink/bot/msg/notifystop',
  ): Promise<void> {
    const { signal, cleanup } = linkedSignal(LIFECYCLE_TIMEOUT_MS);
    try {
      await this.requestJson(
        `${baseUrl}/${endpoint}`,
        {
          method: 'POST',
          headers: ilinkHeaders(token),
          body: JSON.stringify({ base_info: baseInfo() }),
        },
        signal,
      );
    } catch {
      // 生命周期通知按官方实现为 best-effort，失败不阻断消息循环
    } finally {
      cleanup();
    }
  }

  private async requestJson(
    url: string,
    init: RequestInit,
    signal: AbortSignal,
  ): Promise<JsonResult> {
    const response = await this.fetchImpl(url, { ...init, signal, redirect: 'error' });
    const raw = await response.text().catch(() => '');
    let data: Record<string, unknown> | null = null;
    try {
      const parsed: unknown = raw ? JSON.parse(raw) : null;
      if (isRecord(parsed)) data = parsed;
    } catch {
      data = null;
    }
    return { status: response.status, data };
  }

  private failQrSession(session: QrLoginSession, message: string): void {
    session.status = 'error';
    session.message = message;
    session.done = true;
  }

  private abortQrSession(userId: string): void {
    const existing = this.qrSessions.get(userId);
    if (existing) {
      existing.abort.abort();
      this.qrSessions.delete(userId);
    }
  }

  private purgeQrSessions(): void {
    const now = Date.now();
    for (const [userId, session] of this.qrSessions) {
      if (now > session.expiresAt + QR_SESSION_RETENTION_MS) {
        session.abort.abort();
        this.qrSessions.delete(userId);
      }
    }
  }

  private toQrDto(session: QrLoginSession): ClawbotQrSessionDto {
    return {
      status: session.status,
      qrcodeUrl: session.done && session.status !== 'confirmed' ? null : session.qrcodeUrl,
      message: session.message,
      expiresInSeconds: Math.max(0, Math.ceil((session.expiresAt - Date.now()) / 1000)),
    };
  }
}
