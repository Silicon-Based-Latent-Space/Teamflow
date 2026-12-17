import { decryptJson, encryptJson } from './secret-box';

describe('secret-box', () => {
  const secret = 'unit-test-jwt-secret-0123456789abcdef';

  it('round-trips JSON without leaking plaintext and uses a fresh IV', () => {
    const payload = {
      webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/super-secret-token',
      secret: 'sign-secret',
    };
    const encrypted = encryptJson(payload, secret);
    expect(encrypted.startsWith('v1.')).toBe(true);
    expect(encrypted).not.toContain('super-secret-token');
    expect(encrypted).not.toContain('sign-secret');
    expect(decryptJson(encrypted, secret)).toEqual(payload);
    expect(encryptJson(payload, secret)).not.toBe(encrypted);
  });

  it('rejects tampered payloads, wrong keys and unknown versions', () => {
    const encrypted = encryptJson({ hello: 'world' }, secret);
    const parts = encrypted.split('.');
    const tampered = [...parts];
    tampered[3] = `${parts[3]!.slice(0, -2)}AA`;
    expect(() => decryptJson(tampered.join('.'), secret)).toThrow();
    expect(() => decryptJson(encrypted, `${secret}-other`)).toThrow();
    expect(() => decryptJson('v2.a.b.c', secret)).toThrow('Unsupported encrypted payload');
  });
});
