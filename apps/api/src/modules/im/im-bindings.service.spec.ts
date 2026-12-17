import type { ImBindingStatus, ImProvider, Prisma, UserImBinding } from '@prisma/client';
import { decryptJson, encryptJson } from '../../common/secret-box';
import { DomainError } from '../../common/domain-error';
import type { ClawbotService } from './clawbot.service';
import type { ImBindingStore } from './im-binding-store';
import { ImBindingsService } from './im-bindings.service';
import type { ImMessageSender } from './im-message-sender';
import { ImDeliveryError } from './im-provider-client';
import type { ImConfig } from './im-types';

const SECRET = 'unit-test-jwt-secret-0123456789abcdef';

class FakeStore {
  rows = new Map<string, UserImBinding>();
  private seq = 0;

  private key(userId: string, provider: ImProvider): string {
    return `${userId}:${provider}`;
  }

  insert(params: {
    userId: string;
    provider: ImProvider;
    config: ImConfig;
    status?: ImBindingStatus;
    enabled?: boolean;
  }): UserImBinding {
    this.seq += 1;
    const now = new Date();
    const row: UserImBinding = {
      id: `binding-${this.seq}`,
      userId: params.userId,
      provider: params.provider,
      enabled: params.enabled ?? true,
      status: params.status ?? 'ACTIVE',
      configCipher: encryptJson(params.config, SECRET),
      stateCipher: null,
      targetHint: '测试绑定',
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

  async findManyByUser(userId: string): Promise<UserImBinding[]> {
    return [...this.rows.values()].filter((row) => row.userId === userId);
  }

  async upsertConfig(
    userId: string,
    provider: ImProvider,
    config: ImConfig,
    targetHint: string,
  ): Promise<UserImBinding> {
    const existing = this.rows.get(this.key(userId, provider));
    if (!existing) {
      const row = this.insert({ userId, provider, config });
      row.targetHint = targetHint;
      return row;
    }
    existing.configCipher = encryptJson(config, SECRET);
    existing.stateCipher = null;
    existing.targetHint = targetHint;
    existing.enabled = true;
    existing.status = 'ACTIVE';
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

  async delete(userId: string, provider: ImProvider): Promise<number> {
    return this.rows.delete(this.key(userId, provider)) ? 1 : 0;
  }

  async markDelivered(id: string): Promise<void> {
    const row = [...this.rows.values()].find((item) => item.id === id);
    if (row) {
      row.lastDeliveredAt = new Date();
      row.lastErrorCode = null;
      row.lastErrorAt = null;
    }
  }

  async markError(id: string, code: string): Promise<void> {
    const row = [...this.rows.values()].find((item) => item.id === id);
    if (row) {
      row.lastErrorCode = code;
      row.lastErrorAt = new Date();
    }
  }

  decryptConfig<T extends ImConfig = ImConfig>(binding: UserImBinding): T {
    return decryptJson<T>(binding.configCipher, SECRET);
  }
}

function createService() {
  const store = new FakeStore();
  const sender = { send: jest.fn<Promise<void>, [UserImBinding, string]>() };
  sender.send.mockResolvedValue(undefined);
  const clawbot = { ensurePolling: jest.fn(), stopPolling: jest.fn() };
  const service = new ImBindingsService(
    store as unknown as ImBindingStore,
    sender as unknown as ImMessageSender,
    clawbot as unknown as ClawbotService,
  );
  return { store, sender, clawbot, service };
}

describe('ImBindingsService', () => {
  it('isolates bindings per account: other users cannot list, test, toggle or delete them', async () => {
    const { service } = createService();
    await service.upsertWecom('user-a', {
      webhookUrl: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=secret-a',
    });

    const mine = await service.list('user-a');
    expect(mine.items).toHaveLength(1);
    expect(mine.items[0]).toMatchObject({
      provider: 'WECOM',
      enabled: true,
      status: 'ACTIVE',
      targetHint: '企业微信群机器人',
    });
    expect((await service.list('user-b')).items).toEqual([]);

    await expect(service.test('user-b', 'WECOM')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
    });
    await expect(service.remove('user-b', 'WECOM')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
    });
    await expect(service.setEnabled('user-b', 'WECOM', false)).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
    });
  });

  it('never returns secrets or ciphertext in DTOs, and stores configs encrypted', async () => {
    const { service, store, sender } = createService();
    const webhookUrl = 'https://open.feishu.cn/open-apis/bot/v2/hook/secret-hook-token';
    const dto = await service.upsertFeishu('user-a', { webhookUrl, secret: 'sign-secret-1' });
    const serialized = JSON.stringify(dto);
    expect(serialized).not.toContain('secret-hook-token');
    expect(serialized).not.toContain('sign-secret-1');
    expect(serialized).not.toContain('Cipher');
    expect(dto.targetHint).toBe('飞书群机器人');

    const row = store.rows.get('user-a:FEISHU')!;
    expect(row.configCipher).not.toContain('secret-hook-token');
    expect(store.decryptConfig(row)).toEqual({ webhookUrl, secret: 'sign-secret-1' });

    sender.send.mockResolvedValue(undefined);
    await service.test('user-a', 'FEISHU');
    expect(sender.send).toHaveBeenCalledWith(row, expect.stringContaining('测试消息'));
  });

  it('updates an existing binding in place and resets previous error state', async () => {
    const { service, store } = createService();
    const row = store.insert({
      userId: 'user-a',
      provider: 'QQ',
      config: { appId: 'old', appSecret: 'old-secret', targetType: 'user', targetId: 'OLD' },
      enabled: false,
      status: 'NEEDS_RELOGIN',
    });
    await store.markError(row.id, 'IM_DELIVERY_FAILED');
    const dto = await service.upsertQq('user-a', {
      appId: 'new-app',
      appSecret: 'new-secret',
      targetType: 'group',
      targetId: 'NEW_GROUP',
    });
    expect(dto).toMatchObject({
      provider: 'QQ',
      enabled: true,
      status: 'ACTIVE',
      targetHint: 'QQ 群机器人',
      lastErrorCode: null,
    });
    expect(store.rows.get('user-a:QQ')!.id).toBe(row.id);
    expect(store.decryptConfig(row)).toEqual({
      appId: 'new-app',
      appSecret: 'new-secret',
      targetType: 'group',
      targetId: 'NEW_GROUP',
    });

    const single = await service.upsertQq('user-b', {
      appId: 'app',
      appSecret: 'secret',
      targetType: 'user',
      targetId: 'OPENID',
    });
    expect(single.targetHint).toBe('QQ 单聊机器人');
  });

  it('starts and stops ClawBot polling with enable state and blocks enabling an expired token', async () => {
    const { service, store, clawbot } = createService();
    store.insert({
      userId: 'user-a',
      provider: 'WECHAT_CLAWBOT',
      config: {
        botToken: 't',
        baseUrl: 'https://ilinkai.weixin.qq.com',
        ilinkBotId: 'b',
        ilinkUserId: 'u',
      },
      status: 'PENDING_ACTIVATION',
    });
    await service.setEnabled('user-a', 'WECHAT_CLAWBOT', true);
    expect(clawbot.ensurePolling).toHaveBeenCalledWith('user-a');
    await service.setEnabled('user-a', 'WECHAT_CLAWBOT', false);
    expect(clawbot.stopPolling).toHaveBeenCalledWith('user-a');

    const expired = store.insert({
      userId: 'user-b',
      provider: 'WECHAT_CLAWBOT',
      config: {
        botToken: 't',
        baseUrl: 'https://ilinkai.weixin.qq.com',
        ilinkBotId: 'b',
        ilinkUserId: 'u',
      },
      status: 'NEEDS_RELOGIN',
    });
    await expect(service.setEnabled('user-b', 'WECHAT_CLAWBOT', true)).rejects.toMatchObject({
      code: 'IM_CLAWBOT_TOKEN_EXPIRED',
      status: 409,
    });
    expect(expired.status).toBe('NEEDS_RELOGIN');

    await service.remove('user-a', 'WECHAT_CLAWBOT');
    expect(clawbot.stopPolling).toHaveBeenLastCalledWith('user-a');
    expect(store.rows.has('user-a:WECHAT_CLAWBOT')).toBe(false);
  });

  it('maps delivery failures to registered error codes and records them on the binding', async () => {
    const { service, store, sender } = createService();
    const row = store.insert({
      userId: 'user-a',
      provider: 'FEISHU',
      config: { webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/token' },
    });
    const cases: Array<[string, string, number]> = [
      ['IM_CLAWBOT_NOT_ACTIVATED', 'IM_CLAWBOT_NOT_ACTIVATED', 422],
      ['IM_CLAWBOT_TOKEN_EXPIRED', 'IM_CLAWBOT_TOKEN_EXPIRED', 409],
      ['IM_DELIVERY_FAILED', 'IM_DELIVERY_FAILED', 502],
    ];
    for (const [senderCode, expectedCode, expectedStatus] of cases) {
      sender.send.mockRejectedValueOnce(new ImDeliveryError(senderCode, 'upstream failed'));
      const promise = service.test('user-a', 'FEISHU');
      await expect(promise).rejects.toBeInstanceOf(DomainError);
      await expect(promise).rejects.toMatchObject({
        code: expectedCode,
        status: expectedStatus,
      });
      expect(row.lastErrorCode).toBe(expectedCode);
    }

    sender.send.mockResolvedValueOnce(undefined);
    await expect(service.test('user-a', 'FEISHU')).resolves.toEqual({ ok: true });
    expect(row.lastErrorCode).toBeNull();
    expect(row.lastDeliveredAt).toBeInstanceOf(Date);
  });
});
