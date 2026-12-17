import type { ImBindingStatus, ImProvider, Prisma, UserImBinding } from '@prisma/client';
import { decryptJson, encryptJson } from '../../common/secret-box';
import { emptyClawbotState, isRecord } from './im-types';
import type { ClawbotImConfig, ClawbotImState, ImConfig } from './im-types';
import { ClawbotService, type ClawbotTimings } from './clawbot.service';
import type { ImBindingStore } from './im-binding-store';
import type { FetchLike } from './im-provider-client';

const SECRET = 'unit-test-jwt-secret-0123456789abcdef';

class FakeStore {
  rows = new Map<string, UserImBinding>();
  private seq = 0;

  private key(userId: string, provider: ImProvider): string {
    return `${userId}:${provider}`;
  }

  insert(params: {
    userId: string;
    provider?: ImProvider;
    config: ImConfig;
    state?: ClawbotImState;
    status?: ImBindingStatus;
    enabled?: boolean;
  }): UserImBinding {
    this.seq += 1;
    const now = new Date();
    const row: UserImBinding = {
      id: `binding-${this.seq}`,
      userId: params.userId,
      provider: params.provider ?? 'WECHAT_CLAWBOT',
      enabled: params.enabled ?? true,
      status: params.status ?? 'ACTIVE',
      configCipher: encryptJson(params.config, SECRET),
      stateCipher: params.state ? encryptJson(params.state, SECRET) : null,
      targetHint: '微信 ClawBot',
      lastErrorCode: null,
      lastErrorAt: null,
      lastDeliveredAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.rows.set(this.key(row.userId, row.provider), row);
    return row;
  }

  async find(userId: string, provider: ImProvider): Promise<UserImBinding | null> {
    return this.rows.get(this.key(userId, provider)) ?? null;
  }

  async findEnabledClawbot(): Promise<UserImBinding[]> {
    return [...this.rows.values()].filter(
      (row) => row.provider === 'WECHAT_CLAWBOT' && row.enabled && row.status !== 'NEEDS_RELOGIN',
    );
  }

  async upsertClawbotConfig(
    userId: string,
    config: ClawbotImConfig,
    targetHint: string,
  ): Promise<UserImBinding> {
    const existing = this.rows.get(this.key(userId, 'WECHAT_CLAWBOT'));
    if (!existing) {
      return this.insert({ userId, config, status: 'PENDING_ACTIVATION' });
    }
    existing.configCipher = encryptJson(config, SECRET);
    existing.stateCipher = null;
    existing.targetHint = targetHint;
    existing.enabled = true;
    existing.status = 'PENDING_ACTIVATION';
    existing.lastErrorCode = null;
    existing.lastErrorAt = null;
    return existing;
  }

  async updateFields(
    userId: string,
    provider: ImProvider,
    data: Prisma.UserImBindingUncheckedUpdateManyInput,
  ): Promise<void> {
    const row = this.rows.get(this.key(userId, provider));
    if (row) Object.assign(row, data);
  }

  async updateState(userId: string, provider: ImProvider, state: ClawbotImState): Promise<void> {
    const row = this.rows.get(this.key(userId, provider));
    if (row) row.stateCipher = encryptJson(state, SECRET);
  }

  decryptConfig<T extends ImConfig = ImConfig>(binding: UserImBinding): T {
    return decryptJson<T>(binding.configCipher, SECRET);
  }

  decryptState(binding: UserImBinding): ClawbotImState {
    if (!binding.stateCipher) return emptyClawbotState();
    const raw = decryptJson<unknown>(binding.stateCipher, SECRET);
    return isRecord(raw)
      ? {
          getUpdatesBuf: typeof raw.getUpdatesBuf === 'string' ? raw.getUpdatesBuf : '',
          contexts: isRecord(raw.contexts) ? (raw.contexts as Record<string, string>) : {},
          lastContact: typeof raw.lastContact === 'string' ? raw.lastContact : null,
        }
      : emptyClawbotState();
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const FAST_TIMINGS: Partial<ClawbotTimings> = {
  qrPollIntervalMs: 5,
  qrPollTimeoutMs: 500,
  longPollTimeoutMs: 500,
  retryDelayMs: 5,
  backoffDelayMs: 10,
  emptyPollDelayMs: 5,
  qrSessionTtlMs: 60_000,
};

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('waitFor timed out');
}

const CLAWBOT_CONFIG: ClawbotImConfig = {
  botToken: 'bot-token-1',
  baseUrl: 'https://ilinkai.weixin.qq.com',
  ilinkBotId: 'bot-id-1',
  ilinkUserId: 'wx-user-1',
};

describe('ClawbotService', () => {
  let store: FakeStore;
  let service: ClawbotService | null = null;

  beforeEach(() => {
    store = new FakeStore();
  });

  afterEach(() => {
    service?.onApplicationShutdown();
    service = null;
  });

  function createService(fetchImpl: FetchLike): ClawbotService {
    service = new ClawbotService(fetchImpl, store as unknown as ImBindingStore, FAST_TIMINGS);
    return service;
  }

  it('runs QR login with verify code, persists the binding, and activates on first inbound message', async () => {
    const statusUrls: string[] = [];
    let pollCount = 0;
    let updates = 0;
    const fetchImpl: FetchLike = async (input) => {
      const url = input.toString();
      if (url.includes('/ilink/bot/get_bot_qrcode')) {
        return jsonResponse({
          qrcode: 'qr-1',
          qrcode_img_content: 'https://liteapp.weixin.qq.com/q/qr-1',
        });
      }
      if (url.includes('/ilink/bot/get_qrcode_status')) {
        statusUrls.push(url);
        pollCount += 1;
        if (pollCount === 1) return jsonResponse({ status: 'wait' });
        if (pollCount === 2) return jsonResponse({ status: 'need_verifycode' });
        if (url.includes('verify_code=1234')) return jsonResponse({ status: 'scaned' });
        return jsonResponse({
          status: 'confirmed',
          bot_token: CLAWBOT_CONFIG.botToken,
          ilink_bot_id: CLAWBOT_CONFIG.ilinkBotId,
          ilink_user_id: CLAWBOT_CONFIG.ilinkUserId,
          baseurl: CLAWBOT_CONFIG.baseUrl,
        });
      }
      if (url.includes('/ilink/bot/msg/notifystart') || url.includes('/ilink/bot/msg/notifystop')) {
        return jsonResponse({ ret: 0 });
      }
      if (url.includes('/ilink/bot/getupdates')) {
        updates += 1;
        if (updates === 1) {
          return jsonResponse({
            ret: 0,
            msgs: [{ message_type: 1, from_user_id: 'wx-user-1', context_token: 'ctx-1' }],
            get_updates_buf: 'buf-1',
          });
        }
        return jsonResponse({ ret: 0, msgs: [], get_updates_buf: 'buf-1' });
      }
      throw new Error(`Unexpected URL ${url}`);
    };

    const clawbot = createService(fetchImpl);
    const started = await clawbot.startQrLogin('user-1');
    expect(started.status).toBe('wait');
    expect(started.qrcodeUrl).toBe('https://liteapp.weixin.qq.com/q/qr-1');

    await waitFor(() => clawbot.getQrStatus('user-1').status === 'need_verifycode');
    expect(clawbot.getQrStatus('user-1').message).toContain('数字配对码');

    clawbot.submitVerifyCode('user-1', '1234');
    await waitFor(() => clawbot.getQrStatus('user-1').status === 'confirmed');
    expect(statusUrls.some((url) => url.includes('verify_code=1234'))).toBe(true);

    const row = store.rows.get('user-1:WECHAT_CLAWBOT');
    expect(row).toBeDefined();
    expect(store.decryptConfig<ClawbotImConfig>(row!)).toEqual(CLAWBOT_CONFIG);

    await waitFor(() => store.rows.get('user-1:WECHAT_CLAWBOT')?.status === 'ACTIVE');
    const state = store.decryptState(store.rows.get('user-1:WECHAT_CLAWBOT')!);
    expect(state.getUpdatesBuf).toBe('buf-1');
    expect(state.contexts['wx-user-1']).toBe('ctx-1');
    expect(state.lastContact).toBe('wx-user-1');

    clawbot.stopPolling('user-1');
  });

  it('reports expired and invalid QR sessions with stable error codes', async () => {
    const fetchImpl: FetchLike = async (input) => {
      const url = input.toString();
      if (url.includes('/ilink/bot/get_bot_qrcode')) {
        return jsonResponse({
          qrcode: 'qr-2',
          qrcode_img_content: 'https://liteapp.weixin.qq.com/q/qr-2',
        });
      }
      if (url.includes('/ilink/bot/get_qrcode_status')) {
        return jsonResponse({ status: 'expired' });
      }
      return jsonResponse({ ret: 0 });
    };
    const clawbot = createService(fetchImpl);
    expect(() => clawbot.getQrStatus('nobody')).toThrow('二维码会话已过期');
    await clawbot.startQrLogin('user-2');
    await waitFor(() => clawbot.getQrStatus('user-2').status === 'expired');
    expect(clawbot.getQrStatus('user-2').qrcodeUrl).toBeNull();
  });

  it('sends messages with the stored context token using official headers and body', async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fetchImpl: FetchLike = async (input, init) => {
      calls.push({ url: input.toString(), init });
      return jsonResponse({ ret: 0 });
    };
    const binding = store.insert({
      userId: 'user-1',
      config: CLAWBOT_CONFIG,
      state: { getUpdatesBuf: '', contexts: { 'wx-user-1': 'ctx-9' }, lastContact: 'wx-user-1' },
    });
    const clawbot = createService(fetchImpl);
    await clawbot.sendMessage(binding, CLAWBOT_CONFIG, 'hello from TeamFlow');

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://ilinkai.weixin.qq.com/ilink/bot/sendmessage');
    const headers = calls[0]!.init?.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer bot-token-1');
    expect(headers.AuthorizationType).toBe('ilink_bot_token');
    expect(headers['iLink-App-Id']).toBe('bot');
    expect(headers['iLink-App-ClientVersion']).toBe('132106');
    expect(headers['X-WECHAT-UIN']).toBeTruthy();
    const body = JSON.parse(String(calls[0]!.init?.body)) as {
      msg: Record<string, unknown>;
      base_info: Record<string, string>;
    };
    expect(body.base_info).toEqual({ channel_version: '2.4.10', bot_agent: 'TeamFlow/0.1.0' });
    expect(body.msg).toMatchObject({
      from_user_id: '',
      to_user_id: 'wx-user-1',
      message_type: 2,
      message_state: 2,
      context_token: 'ctx-9',
      item_list: [{ type: 1, text_item: { text: 'hello from TeamFlow' } }],
    });
    expect(String(body.msg.client_id)).toMatch(/^teamflow-/);
  });

  it('requires an inbound message before the first push and guards the base URL host', async () => {
    let fetchCalls = 0;
    const fetchImpl: FetchLike = async () => {
      fetchCalls += 1;
      return jsonResponse({ ret: 0 });
    };
    const binding = store.insert({ userId: 'user-1', config: CLAWBOT_CONFIG });
    const clawbot = createService(fetchImpl);

    await expect(clawbot.sendMessage(binding, CLAWBOT_CONFIG, 'hi')).rejects.toMatchObject({
      code: 'IM_CLAWBOT_NOT_ACTIVATED',
    });
    expect(fetchCalls).toBe(0);

    const unsafeBinding = store.insert({
      userId: 'user-9',
      config: { ...CLAWBOT_CONFIG, baseUrl: 'https://evil.example.com' },
      state: { getUpdatesBuf: '', contexts: { 'wx-user-1': 'ctx-1' }, lastContact: 'wx-user-1' },
    });
    await expect(
      clawbot.sendMessage(
        unsafeBinding,
        { ...CLAWBOT_CONFIG, baseUrl: 'https://evil.example.com' },
        'hi',
      ),
    ).rejects.toMatchObject({ code: 'IM_DELIVERY_FAILED' });
    expect(fetchCalls).toBe(0);
  });

  it('marks the binding NEEDS_RELOGIN when sendmessage returns ret=-14', async () => {
    const fetchImpl: FetchLike = async () => jsonResponse({ ret: -14, errmsg: 'session timeout' });
    const config: ClawbotImConfig = CLAWBOT_CONFIG;
    const binding = store.insert({
      userId: 'user-1',
      config,
      state: { getUpdatesBuf: '', contexts: { 'wx-user-1': 'ctx-1' }, lastContact: 'wx-user-1' },
    });
    const clawbot = createService(fetchImpl);
    await expect(clawbot.sendMessage(binding, config, 'hi')).rejects.toMatchObject({
      code: 'IM_CLAWBOT_TOKEN_EXPIRED',
    });
    const row = store.rows.get('user-1:WECHAT_CLAWBOT')!;
    expect(row.status).toBe('NEEDS_RELOGIN');
    expect(row.lastErrorCode).toBe('IM_CLAWBOT_TOKEN_EXPIRED');
  });

  it('stops the updates loop and records NEEDS_RELOGIN when getupdates returns ret=-14', async () => {
    store.insert({
      userId: 'user-1',
      config: CLAWBOT_CONFIG,
      status: 'ACTIVE',
    });
    let updateCalls = 0;
    const fetchImpl: FetchLike = async (input) => {
      const url = input.toString();
      if (url.includes('/ilink/bot/msg/notifystart')) return jsonResponse({ ret: 0 });
      if (url.includes('/ilink/bot/getupdates')) {
        updateCalls += 1;
        return jsonResponse({ ret: -14, errmsg: 'session timeout' });
      }
      return jsonResponse({ ret: 0 });
    };
    const clawbot = createService(fetchImpl);
    clawbot.ensurePolling('user-1');
    await waitFor(() => store.rows.get('user-1:WECHAT_CLAWBOT')?.status === 'NEEDS_RELOGIN');
    const callsAtStop = updateCalls;
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(updateCalls).toBe(callsAtStop);
    expect(store.rows.get('user-1:WECHAT_CLAWBOT')?.lastErrorCode).toBe('IM_CLAWBOT_TOKEN_EXPIRED');
  });

  it('keeps polling across transient failures and recovers with the saved cursor', async () => {
    store.insert({
      userId: 'user-1',
      config: CLAWBOT_CONFIG,
      status: 'PENDING_ACTIVATION',
      state: { getUpdatesBuf: 'cursor-0', contexts: {}, lastContact: null },
    });
    const cursors: string[] = [];
    let attempts = 0;
    const fetchImpl: FetchLike = async (input, init) => {
      const url = input.toString();
      if (url.includes('/ilink/bot/msg/notifystart')) return jsonResponse({ ret: 0 });
      if (url.includes('/ilink/bot/getupdates')) {
        attempts += 1;
        const body = JSON.parse(String(init?.body)) as { get_updates_buf: string };
        cursors.push(body.get_updates_buf);
        if (attempts === 1) throw new TypeError('network down');
        if (attempts === 2) return jsonResponse({ ret: 0, msgs: [], get_updates_buf: 'cursor-1' });
        return jsonResponse({ ret: 0, msgs: [], get_updates_buf: 'cursor-1' });
      }
      return jsonResponse({ ret: 0 });
    };
    const clawbot = createService(fetchImpl);
    clawbot.ensurePolling('user-1');
    await waitFor(() => attempts >= 3);
    expect(cursors[0]).toBe('cursor-0');
    expect(cursors[cursors.length - 1]).toBe('cursor-1');
    clawbot.stopPolling('user-1');
  });
});
