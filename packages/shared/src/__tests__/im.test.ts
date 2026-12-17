import { describe, expect, it } from 'vitest';
import { IM_PROVIDERS, IM_PROVIDER_SLUGS, imProviderFromSlug } from '../enums';
import {
  feishuImConfigSchema,
  imBindingEnabledSchema,
  qqImConfigSchema,
  wechatClawbotVerifyCodeSchema,
  wecomImConfigSchema,
} from '../schemas';
import { notificationHref, notificationSummary } from '../notification-text';

describe('IM provider catalog', () => {
  it('maps every provider to a unique slug and back', () => {
    const slugs = IM_PROVIDERS.map((provider) => IM_PROVIDER_SLUGS[provider]);
    expect(new Set(slugs).size).toBe(IM_PROVIDERS.length);
    for (const provider of IM_PROVIDERS) {
      expect(imProviderFromSlug(IM_PROVIDER_SLUGS[provider])).toBe(provider);
    }
    expect(imProviderFromSlug('slack')).toBeNull();
  });
});

describe('IM binding config schemas', () => {
  it('accepts official Feishu/Lark webhook hosts only', () => {
    expect(
      feishuImConfigSchema.parse({
        webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/abc-123',
        secret: 'sign-secret',
      }),
    ).toEqual({
      webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/abc-123',
      secret: 'sign-secret',
    });
    expect(
      feishuImConfigSchema.safeParse({
        webhookUrl: 'https://open.larksuite.com/open-apis/bot/v2/hook/x',
      }).success,
    ).toBe(true);
    for (const bad of [
      'http://open.feishu.cn/open-apis/bot/v2/hook/x',
      'https://evil.example.com/open-apis/bot/v2/hook/x',
      'https://open.feishu.cn/other/path',
      'https://user:pass@open.feishu.cn/open-apis/bot/v2/hook/x',
    ]) {
      expect(feishuImConfigSchema.safeParse({ webhookUrl: bad }).success).toBe(false);
    }
  });

  it('accepts official WeCom group bot webhooks only', () => {
    const valid = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abc';
    expect(wecomImConfigSchema.parse({ webhookUrl: valid }).webhookUrl).toBe(valid);
    for (const bad of [
      'https://qyapi.weixin.qq.com/cgi-bin/webhook/send',
      'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=',
      'https://qyapi.weixin.qq.com/other?key=abc',
      'https://evil.example.com/cgi-bin/webhook/send?key=abc',
      'http://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abc',
    ]) {
      expect(wecomImConfigSchema.safeParse({ webhookUrl: bad }).success).toBe(false);
    }
  });

  it('validates QQ bot config and rejects unknown keys', () => {
    const config = {
      appId: '102345678',
      appSecret: 'secret-value',
      targetType: 'group',
      targetId: 'GROUP_OPENID_1',
    };
    expect(qqImConfigSchema.parse(config)).toEqual(config);
    expect(qqImConfigSchema.safeParse({ ...config, targetType: 'channel' }).success).toBe(false);
    expect(qqImConfigSchema.safeParse({ ...config, targetId: 'has space' }).success).toBe(false);
    expect(qqImConfigSchema.safeParse({ ...config, extra: true }).success).toBe(false);
  });

  it('validates enable toggle and ClawBot verify code', () => {
    expect(imBindingEnabledSchema.parse({ enabled: false })).toEqual({ enabled: false });
    expect(imBindingEnabledSchema.safeParse({ enabled: 'yes' }).success).toBe(false);
    expect(wechatClawbotVerifyCodeSchema.parse({ verifyCode: '1234' })).toEqual({
      verifyCode: '1234',
    });
    expect(wechatClawbotVerifyCodeSchema.safeParse({ verifyCode: 'abcd' }).success).toBe(false);
  });
});

describe('notification text helpers', () => {
  it('summarizes task and report notifications', () => {
    expect(
      notificationSummary('TASK_OVERDUE', { taskTitle: '写报告', projectName: '毕设' }),
    ).toEqual({ title: '任务「写报告」已逾期', detail: '毕设' });
    expect(
      notificationSummary('WEEKLY_REPORT', { projectName: '毕设', weekStart: '2026-12-14' }),
    ).toEqual({ title: '「毕设」周报已生成', detail: '2026-12-14 当周' });
  });

  it('builds in-app links from notification payloads', () => {
    expect(notificationHref('TASK_ASSIGNED', { projectId: 'p1', taskId: 't1' })).toBe(
      '/projects/p1?task=t1',
    );
    expect(notificationHref('WEEKLY_REPORT', { projectId: 'p1', reportId: 'r1' })).toBe(
      '/projects/p1/reports',
    );
    expect(notificationHref('INVITE', { inviteUrl: 'http://localhost/invites/abc?x=1' })).toBe(
      '/invites/abc?x=1',
    );
    expect(notificationHref('MENTION', {})).toBeNull();
  });
});
