import { createHmac } from 'node:crypto';
import {
  ImDeliveryError,
  ImProviderClient,
  feishuSign,
  type FetchLike,
} from './im-provider-client';

interface RecordedCall {
  url: string;
  init: RequestInit | undefined;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function mockFetch(handler: (call: RecordedCall) => Response | Promise<Response>) {
  const calls: RecordedCall[] = [];
  const fetchImpl: FetchLike = async (input, init) => {
    const call = { url: input.toString(), init };
    calls.push(call);
    return handler(call);
  };
  return { fetchImpl, calls };
}

function headerOf(call: RecordedCall, name: string): string | undefined {
  const headers = call.init?.headers;
  if (!headers) return undefined;
  const lookup = name.toLowerCase();
  if (headers instanceof Headers) return headers.get(name) ?? undefined;
  if (Array.isArray(headers)) {
    for (const entry of headers) {
      if (Array.isArray(entry) && entry[0]?.toLowerCase() === lookup) return entry[1];
    }
    return undefined;
  }
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lookup) return typeof value === 'string' ? value : undefined;
  }
  return undefined;
}

async function expectDeliveryError(action: Promise<unknown>, code: string, messagePart?: string) {
  await expect(action).rejects.toBeInstanceOf(ImDeliveryError);
  await expect(action).rejects.toMatchObject({
    code,
    ...(messagePart ? { message: expect.stringContaining(messagePart) } : {}),
  });
}

describe('ImProviderClient', () => {
  describe('Feishu', () => {
    it('signs and sends text using the official HMAC formula', async () => {
      const { fetchImpl, calls } = mockFetch(() => jsonResponse({ code: 0, msg: 'success' }));
      const client = new ImProviderClient({ fetchImpl, now: () => 1_700_000_000_000 });
      const webhookUrl = 'https://open.feishu.cn/open-apis/bot/v2/hook/hook-1';
      await client.sendFeishu({ webhookUrl, secret: 'sign-secret' }, 'hello');

      expect(calls).toHaveLength(1);
      expect(calls[0]!.url).toBe(webhookUrl);
      expect(calls[0]!.init?.method).toBe('POST');
      expect(calls[0]!.init?.redirect).toBe('error');
      const body = JSON.parse(String(calls[0]!.init?.body)) as Record<string, unknown>;
      expect(body.msg_type).toBe('text');
      expect(body.content).toEqual({ text: 'hello' });
      expect(body.timestamp).toBe('1700000000');
      const expectedSign = createHmac('sha256', '1700000000\nsign-secret')
        .update('')
        .digest('base64');
      expect(body.sign).toBe(expectedSign);
      expect(body.sign).toBe(feishuSign('1700000000', 'sign-secret'));
    });

    it('omits signature fields when no secret is configured and accepts legacy StatusCode', async () => {
      const { fetchImpl, calls } = mockFetch(() => jsonResponse({ StatusCode: 0 }));
      const client = new ImProviderClient({ fetchImpl });
      await client.sendFeishu(
        { webhookUrl: 'https://open.larksuite.com/open-apis/bot/v2/hook/hook-2' },
        'no signature',
      );
      const body = JSON.parse(String(calls[0]!.init?.body)) as Record<string, unknown>;
      expect(body.sign).toBeUndefined();
      expect(body.timestamp).toBeUndefined();
    });

    it('fails when the business code is non-zero even on HTTP 200', async () => {
      const { fetchImpl } = mockFetch(() => jsonResponse({ code: 19021, msg: 'sign match fail' }));
      const client = new ImProviderClient({ fetchImpl });
      const action = client.sendFeishu(
        { webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/hook-secret' },
        'hello',
      );
      await expect(action).rejects.toMatchObject({
        code: 'IM_DELIVERY_FAILED',
        message: expect.stringContaining('19021'),
      });
      await expect(action).rejects.not.toMatchObject({
        message: expect.stringContaining('hook-secret'),
      });
    });
  });

  describe('WeCom', () => {
    it('sends a text message and truncates oversized content', async () => {
      const { fetchImpl, calls } = mockFetch(() => jsonResponse({ errcode: 0, errmsg: 'ok' }));
      const client = new ImProviderClient({ fetchImpl });
      const webhookUrl = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=wecom-key';
      await client.sendWecom({ webhookUrl }, 'x'.repeat(5000));

      expect(calls[0]!.url).toBe(webhookUrl);
      const body = JSON.parse(String(calls[0]!.init?.body)) as {
        msgtype: string;
        text: { content: string };
      };
      expect(body.msgtype).toBe('text');
      expect(Buffer.byteLength(body.text.content, 'utf8')).toBeLessThanOrEqual(1900);
      expect(body.text.content.endsWith('…')).toBe(true);
    });

    it('rejects non-zero errcode', async () => {
      const { fetchImpl } = mockFetch(() =>
        jsonResponse({ errcode: 93000, errmsg: 'invalid webhook' }),
      );
      const client = new ImProviderClient({ fetchImpl });
      await expectDeliveryError(
        client.sendWecom(
          { webhookUrl: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=wecom-key' },
          'hi',
        ),
        'IM_DELIVERY_FAILED',
        '93000',
      );
    });
  });

  describe('QQ bot', () => {
    const qqConfig = {
      appId: 'app-1',
      appSecret: 'app-secret',
      targetType: 'group' as const,
      targetId: 'GROUP_OPENID',
    };

    function qqHandler(overrides: { messages?: Array<Response | Record<string, unknown>> } = {}) {
      const queued = [...(overrides.messages ?? [])];
      return (call: RecordedCall): Response => {
        if (call.url === 'https://api.bot.qq.com/app/getAppAccessToken') {
          return jsonResponse({ access_token: 'token-1', expires_in: '7200' });
        }
        const next = queued.shift();
        if (next instanceof Response) return next;
        if (next) return jsonResponse(next);
        return jsonResponse({ id: 'msg-1', timestamp: '2026-12-17T10:00:00+08:00' });
      };
    }

    it('exchanges app credentials for a token, caches it, and posts to the group endpoint', async () => {
      let now = 1_700_000_000_000;
      const { fetchImpl, calls } = mockFetch(qqHandler());
      const client = new ImProviderClient({ fetchImpl, now: () => now });

      await client.sendQq(qqConfig, 'hello');
      expect(calls[0]!.url).toBe('https://api.bot.qq.com/app/getAppAccessToken');
      expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({
        appId: 'app-1',
        clientSecret: 'app-secret',
      });
      expect(calls[1]!.url).toBe('https://api.bot.qq.com/v2/groups/GROUP_OPENID/messages');
      expect(headerOf(calls[1]!, 'authorization')).toBe('QQBot token-1');
      expect(JSON.parse(String(calls[1]!.init?.body))).toEqual({ content: 'hello', msg_type: 0 });

      now += 1000;
      await client.sendQq({ ...qqConfig, targetType: 'user', targetId: 'USER_OPENID' }, 'again');
      expect(calls).toHaveLength(3);
      expect(calls[2]!.url).toBe('https://api.bot.qq.com/v2/users/USER_OPENID/messages');
    });

    it('refreshes the token once when the platform reports an invalid token', async () => {
      const tokenResponses = [
        jsonResponse({ access_token: 'token-old', expires_in: '7200' }),
        jsonResponse({ access_token: 'token-new', expires_in: '7200' }),
      ];
      const { fetchImpl, calls } = mockFetch((call) => {
        if (call.url === 'https://api.bot.qq.com/app/getAppAccessToken') {
          return (
            tokenResponses.shift() ??
            jsonResponse({ code: 100016, message: 'invalid appid or secret' })
          );
        }
        const first = calls.filter((item) => item.url.endsWith('/messages')).length === 1;
        return first
          ? jsonResponse({ err_code: 11241, message: 'token invalid' })
          : jsonResponse({ id: 'msg-2', timestamp: '2026-12-17T10:00:00+08:00' });
      });
      const client = new ImProviderClient({ fetchImpl });
      await client.sendQq(qqConfig, 'retry me');
      const messageCalls = calls.filter((item) => item.url.endsWith('/messages'));
      expect(messageCalls).toHaveLength(2);
      expect(headerOf(messageCalls[0]!, 'authorization')).toBe('QQBot token-old');
      expect(headerOf(messageCalls[1]!, 'authorization')).toBe('QQBot token-new');
    });

    it('surfaces platform error codes without leaking the app secret', async () => {
      const { fetchImpl } = mockFetch(
        qqHandler({
          messages: [{ err_code: 40034100, message: '主动消息发送超过频控限制' }],
        }),
      );
      const client = new ImProviderClient({ fetchImpl });
      const action = client.sendQq(qqConfig, 'hello');
      await expect(action).rejects.toMatchObject({
        code: 'IM_DELIVERY_FAILED',
        message: expect.stringContaining('40034100'),
      });
      await expect(action).rejects.not.toMatchObject({
        message: expect.stringContaining('app-secret'),
      });
    });

    it('fails when credentials cannot be exchanged', async () => {
      const { fetchImpl } = mockFetch(() =>
        jsonResponse({ code: 100016, message: 'invalid appid or secret' }),
      );
      const client = new ImProviderClient({ fetchImpl });
      await expectDeliveryError(client.sendQq(qqConfig, 'hello'), 'IM_DELIVERY_FAILED', '100016');
    });
  });

  it('classifies network failures and timeouts as delivery errors', async () => {
    const failingFetch: FetchLike = async () => {
      const error = new Error('timed out');
      error.name = 'TimeoutError';
      throw error;
    };
    const client = new ImProviderClient({ fetchImpl: failingFetch });
    await expectDeliveryError(
      client.sendWecom(
        { webhookUrl: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=wecom-key' },
        'hi',
      ),
      'IM_DELIVERY_FAILED',
      '请求超时',
    );
  });
});
