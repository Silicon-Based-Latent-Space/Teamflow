import type { ImBindingStatus, ImProvider, UserImBinding } from '@prisma/client';
import type { ConfigService } from '@nestjs/config';
import { decryptJson, encryptJson } from '../../common/secret-box';
import type { ImBindingStore } from './im-binding-store';
import { ImDeliveryService, type DeliverableNotification } from './im-delivery.service';
import type { ImMessageSender } from './im-message-sender';
import { ImDeliveryError } from './im-provider-client';
import type { ImConfig } from './im-types';

const SECRET = 'unit-test-jwt-secret-0123456789abcdef';

class FakeStore {
  rows = new Map<string, UserImBinding>();
  private seq = 0;
  findEnabledShouldThrow = false;

  insert(params: {
    userId: string;
    provider: ImProvider;
    config: ImConfig;
    enabled?: boolean;
    status?: ImBindingStatus;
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
    this.rows.set(row.id, row);
    return row;
  }

  async findEnabledByUser(userId: string): Promise<UserImBinding[]> {
    if (this.findEnabledShouldThrow) {
      this.findEnabledShouldThrow = false;
      throw new Error('database unavailable');
    }
    return [...this.rows.values()].filter((row) => row.userId === userId && row.enabled);
  }

  async markDelivered(id: string): Promise<void> {
    const row = this.rows.get(id);
    if (row) {
      row.lastDeliveredAt = new Date();
      row.lastErrorCode = null;
      row.lastErrorAt = null;
    }
  }

  async markError(id: string, code: string): Promise<void> {
    const row = this.rows.get(id);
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
  const config = {
    get: (key: string) => (key === 'APP_URL' ? 'https://teamflow.example.com/' : undefined),
  };
  const service = new ImDeliveryService(
    store as unknown as ImBindingStore,
    sender as unknown as ImMessageSender,
    config as unknown as ConfigService,
  );
  return { store, sender, service };
}

const OVERDUE: DeliverableNotification = {
  userId: 'user-a',
  type: 'TASK_OVERDUE',
  payload: { projectId: 'p1', taskId: 't1', taskTitle: '写周报', projectName: '毕设' },
};

describe('ImDeliveryService', () => {
  it("delivers only to the recipient's own enabled bindings with a formatted message", async () => {
    const { store, sender, service } = createService();
    const mine = store.insert({
      userId: 'user-a',
      provider: 'FEISHU',
      config: { webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/a' },
    });
    const other = store.insert({
      userId: 'user-b',
      provider: 'WECOM',
      config: { webhookUrl: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=b' },
    });
    const disabled = store.insert({
      userId: 'user-a',
      provider: 'QQ',
      config: { appId: 'app', appSecret: 'secret', targetType: 'user', targetId: 'OPENID' },
      enabled: false,
    });

    await service.deliver(OVERDUE);

    expect(sender.send).toHaveBeenCalledTimes(1);
    expect(sender.send).toHaveBeenCalledWith(
      mine,
      '【TeamFlow】任务「写周报」已逾期\n毕设\n查看详情：https://teamflow.example.com/projects/p1?task=t1',
    );
    expect(mine.lastDeliveredAt).toBeInstanceOf(Date);
    expect(mine.lastErrorCode).toBeNull();
    expect(other.lastDeliveredAt).toBeNull();
    expect(disabled.lastDeliveredAt).toBeNull();
  });

  it('keeps going when one binding fails and records the error code', async () => {
    const { store, sender, service } = createService();
    const failing = store.insert({
      userId: 'user-a',
      provider: 'FEISHU',
      config: { webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/a' },
    });
    const healthy = store.insert({
      userId: 'user-a',
      provider: 'WECOM',
      config: { webhookUrl: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=b' },
    });
    sender.send
      .mockRejectedValueOnce(new ImDeliveryError('IM_CLAWBOT_NOT_ACTIVATED', '请先激活'))
      .mockResolvedValueOnce(undefined);

    await service.dispatch([OVERDUE]);

    expect(sender.send).toHaveBeenCalledTimes(2);
    expect(failing.lastErrorCode).toBe('IM_CLAWBOT_NOT_ACTIVATED');
    expect(failing.lastErrorAt).toBeInstanceOf(Date);
    expect(failing.lastDeliveredAt).toBeNull();
    expect(healthy.lastDeliveredAt).toBeInstanceOf(Date);
    expect(healthy.lastErrorCode).toBeNull();
  });

  it('maps unexpected sender errors to IM_DELIVERY_FAILED', async () => {
    const { store, sender, service } = createService();
    const row = store.insert({
      userId: 'user-a',
      provider: 'QQ',
      config: { appId: 'app', appSecret: 'secret', targetType: 'group', targetId: 'G1' },
    });
    sender.send.mockRejectedValueOnce(new Error('boom'));
    await service.deliver(OVERDUE);
    expect(row.lastErrorCode).toBe('IM_DELIVERY_FAILED');
  });

  it('formats weekly report notifications with week range, report summary and link', async () => {
    const { service } = createService();
    const summary =
      '本周新增 5 个任务，完成 3 个；当前 2 个待推进，其中 1 个逾期。建议优先关注「答辩演示」。';
    const text = service.formatMessage({
      userId: 'user-a',
      type: 'WEEKLY_REPORT',
      payload: {
        projectId: 'p9',
        reportId: 'r9',
        projectName: '社团官网',
        weekStart: '2026-12-14',
        weekEnd: '2026-12-20',
        metrics: { createdTasks: 5, completedTasks: 3, activeTasks: 2, overdueTasks: 1 },
        summary,
      },
    });
    expect(text).toBe(
      `【TeamFlow 周报】社团官网 · 2026-12-14 ~ 2026-12-20\n${summary}\n查看详情：https://teamflow.example.com/projects/p9/reports`,
    );
  });

  it('falls back to a compact metrics sentence for older weekly payloads without summary', async () => {
    const { service } = createService();
    const text = service.formatMessage({
      userId: 'user-a',
      type: 'WEEKLY_REPORT',
      payload: {
        projectId: 'p9',
        reportId: 'r9',
        projectName: '社团官网',
        weekStart: '2026-12-14',
        metrics: { createdTasks: 5, completedTasks: 3, activeTasks: 2, overdueTasks: 1 },
      },
    });
    expect(text).toBe(
      '【TeamFlow 周报】社团官网 · 2026-12-14 当周\n本周新增 5 个任务，完成 3 个；当前 2 个待推进，其中 1 个逾期。\n查看详情：https://teamflow.example.com/projects/p9/reports',
    );
  });

  it('does not let one lookup failure block later notifications', async () => {
    const { store, sender, service } = createService();
    store.insert({
      userId: 'user-b',
      provider: 'WECOM',
      config: { webhookUrl: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=b' },
    });
    store.findEnabledShouldThrow = true;
    await expect(
      service.dispatch([
        { ...OVERDUE, userId: 'user-a' },
        { ...OVERDUE, userId: 'user-b' },
      ]),
    ).resolves.toBeUndefined();
    expect(sender.send).toHaveBeenCalledTimes(1);
    expect(sender.send.mock.calls[0]![0].userId).toBe('user-b');
  });

  it('ignores non-object notification payloads safely', async () => {
    const { service } = createService();
    expect(service.formatMessage({ userId: 'user-a', type: 'MENTION', payload: null })).toContain(
      '【TeamFlow】',
    );
  });
});
