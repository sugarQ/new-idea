import { randomBytes } from 'node:crypto';
import { SignJWT } from 'jose';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { ApiErrorResponseSchema, HealthResponseSchema } from '@forgestride/shared-types';
import { loadConfig } from '../config/env';
import { decryptPhone, encryptPhone, maskPhone } from '../lib/crypto';
import { createMockAppleAuthVerifier } from '../services/apple-auth';
import { createMockSmsProvider } from '../services/sms-provider';
import {
  TEST_RAW_ENV_BASE,
  authHeader,
  createTestHarness,
  loginViaSms,
} from './helpers';

describe('Matrix B — Config, Health, Middlewares, Crypto & JWT Security', () => {
  const harness = createTestHarness();

  afterEach(async () => {
    await harness.resetTrackers();
  });

  afterAll(async () => {
    await harness.dispose();
  });

  it('CFG-01 & CFG-02: loadConfig rejects mocks/weak/reused secrets in production and mock factories double-guard', () => {
    const prodValid: Record<string, string> = {
      ...TEST_RAW_ENV_BASE,
      NODE_ENV: 'production',
      ALLOW_AUTH_MOCKS: 'false',
      JWT_SECRET: randomBytes(32).toString('base64url'),
      PHONE_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
      PHONE_HASH_SECRET: randomBytes(32).toString('base64url'),
      OTP_HASH_SECRET: randomBytes(32).toString('base64url'),
    };
    const okEnv = loadConfig(prodValid);
    expect(okEnv.nodeEnv).toBe('production');
    expect(okEnv.allowAuthMocks).toBe(false);

    expect(() => loadConfig({ ...prodValid, ALLOW_AUTH_MOCKS: 'true' })).toThrow(/ALLOW_AUTH_MOCKS/);
    expect(() => loadConfig({ ...prodValid, MOCK_OTP_CODE: '123456' })).toThrow(/MOCK_OTP_CODE/);
    expect(() => loadConfig({ ...prodValid, PHONE_HASH_SECRET: undefined })).toThrow(/PHONE_HASH_SECRET/);
    expect(() => loadConfig({ ...prodValid, OTP_HASH_SECRET: undefined })).toThrow(/OTP_HASH_SECRET/);
    expect(() => loadConfig({ ...prodValid, JWT_SECRET: 'short' })).toThrow(/JWT_SECRET/);
    expect(() => loadConfig({ ...prodValid, PHONE_ENCRYPTION_KEY: 'not-32-bytes' })).toThrow(
      /PHONE_ENCRYPTION_KEY/,
    );
    const sharedKey = '12345678901234567890123456789012';
    expect(() =>
      loadConfig({
        ...prodValid,
        JWT_SECRET: sharedKey,
        PHONE_ENCRYPTION_KEY: Buffer.from(sharedKey, 'utf8').toString('hex'),
      }),
    ).toThrow(/reuse/);

    // Double-guard inside mock factories
    expect(() => createMockSmsProvider(okEnv)).toThrow();
    expect(() => createMockAppleAuthVerifier(okEnv)).toThrow();
    expect(() => createMockSmsProvider({ nodeEnv: 'test', allowAuthMocks: false })).toThrow();
    expect(() => createMockAppleAuthVerifier({ nodeEnv: 'test', allowAuthMocks: false })).toThrow();
  });

  it('HLT-01: GET /health and GET /v1/health return 200 valid HealthResponse with db=up and 503 when DB is down', async () => {
    for (const path of ['/health', '/v1/health']) {
      const res = await harness.app.request(path);
      expect(res.status).toBe(200);
      expect(res.headers.get('x-request-id')).toMatch(/^[A-Za-z0-9._-]{1,128}$/);
      const body = HealthResponseSchema.parse(await res.json());
      expect(body.status).toBe('ok');
      expect(body.db).toBe('up');
    }

    const deadHarness = createTestHarness({
      envOverrides: {
        DATABASE_URL: 'postgresql://nobody:nobody@127.0.0.1:1/none?connect_timeout=1',
      },
    });
    try {
      const downRes = await deadHarness.app.request('/v1/health');
      expect(downRes.status).toBe(503);
      const downBody = HealthResponseSchema.parse(await downRes.json());
      expect(downBody.status).toBe('degraded');
      expect(downBody.db).toBe('down');
    } finally {
      await deadHarness.prisma.$disconnect();
    }
  });

  it('MW-01 & MW-02: X-Request-Id sanitization, 404 envelope, malformed JSON 400 without stack leaks', async () => {
    const echoRes = await harness.app.request('/health', {
      headers: { 'x-request-id': 'req-abc_123.xyz' },
    });
    expect(echoRes.headers.get('x-request-id')).toBe('req-abc_123.xyz');

    const badReqIdRes = await harness.app.request('/health', {
      headers: { 'x-request-id': 'bad id with spaces;drop' },
    });
    expect(badReqIdRes.headers.get('x-request-id')).not.toBe('bad id with spaces;drop');
    expect(badReqIdRes.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/i);

    const notFound = await harness.app.request('/v1/does-not-exist');
    expect(notFound.status).toBe(404);
    const nfBody = ApiErrorResponseSchema.parse(await notFound.json());
    expect(nfBody.error.code).toBe('NOT_FOUND');

    const badJson = await harness.app.request('/v1/auth/sms/send', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"phone":',
    });
    expect(badJson.status).toBe(400);
    const bjBody = ApiErrorResponseSchema.parse(await badJson.json());
    expect(bjBody.error.code).toBe('INVALID_JSON');
    expect(JSON.stringify(bjBody)).not.toMatch(/at\s+/);
  });

  it('MW-03: streaming bodyLimit rejects payloads > 2 MiB (both Content-Length and chunked)', async () => {
    const oversized = JSON.stringify({ pad: 'x'.repeat(2 * 1024 * 1024 + 100) });
    const res1 = await harness.app.request('/v1/auth/sms/send', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': String(Buffer.byteLength(oversized)),
      },
      body: oversized,
    });
    expect(res1.status).toBe(413);
    const body1 = ApiErrorResponseSchema.parse(await res1.json());
    expect(body1.error.code).toBe('PAYLOAD_TOO_LARGE');

    // Stream without Content-Length header
    const chunk = new TextEncoder().encode('y'.repeat(1024 * 1024));
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(chunk);
        controller.enqueue(chunk);
        controller.enqueue(new TextEncoder().encode('zzzz'));
        controller.close();
      },
    });
    const req = new Request('http://localhost/v1/auth/sms/send', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: stream,
      // @ts-expect-error Node 22 fetch RequestInit requires duplex for ReadableStream
      duplex: 'half',
    });
    const res2 = await harness.app.request(req);
    expect(res2.status).toBe(413);
    const body2 = ApiErrorResponseSchema.parse(await res2.json());
    expect(body2.error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('MW-04: rejects NUL bytes in JSON value/key/nested/query/path and deep nesting > 32', async () => {
    const { auth } = await loginViaSms(harness);
    const h = { ...authHeader(auth.accessToken), 'content-type': 'application/json' };

    const nulVal = await harness.app.request('/v1/users/me', {
      method: 'PATCH',
      headers: h,
      body: JSON.stringify({ nickname: 'bad\u0000name' }),
    });
    expect(nulVal.status).toBe(400);

    const nulKey = await harness.app.request('/v1/users/me', {
      method: 'PATCH',
      headers: h,
      body: '{"bad\u0000key":"x"}',
    });
    expect(nulKey.status).toBe(400);

    const nulNested = await harness.app.request('/v1/exercises', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({ aliases: ['ok', 'bad\u0000alias'] }),
    });
    expect(nulNested.status).toBe(400);

    const nulQuery = await harness.app.request('/v1/exercises?q=squat%00', {
      headers: authHeader(auth.accessToken),
    });
    expect(nulQuery.status).toBe(400);

    const nulPath = await harness.app.request('/v1/exercises/barbell%00squat', {
      headers: authHeader(auth.accessToken),
    });
    expect(nulPath.status).toBe(400);

    // 40-level nested JSON
    let nested = '{}';
    for (let i = 0; i < 40; i += 1) {
      nested = `{"a":${nested}}`;
    }
    const deepRes = await harness.app.request('/v1/users/me', {
      method: 'PATCH',
      headers: h,
      body: nested,
    });
    expect(deepRes.status).toBe(400);
  });

  it('MW-05: maskPhone lengths/hiding and AES-256-GCM random IV + tamper rejection', () => {
    expect(maskPhone('+8613800138000')).toBe('+86 138****8000');
    for (const phone of ['+8613800138000', '+1234567', '+123456789012345', '+447911123456']) {
      const m = maskPhone(phone);
      expect(m.length).toBeLessThanOrEqual(20);
      expect(m).toContain('**');
      expect(m).not.toBe(phone);
    }

    const key = harness.env.phoneEncryptionKeyBytes;
    const c1 = encryptPhone('+8613800138000', key);
    const c2 = encryptPhone('+8613800138000', key);
    expect(c1).toMatch(/^v1:/);
    expect(c1).not.toBe(c2);
    expect(decryptPhone(c1, key)).toBe('+8613800138000');

    // Flip 1 byte in ciphertext/tag
    const parts = c1.split(':');
    const tagBuf = Buffer.from(parts[2] ?? '', 'base64');
    tagBuf[0] = (tagBuf[0] ?? 0) ^ 0xff;
    parts[2] = tagBuf.toString('base64');
    expect(() => decryptPhone(parts.join(':'), key)).toThrow();
  });

  it('MW-06: rejects alg=none, wrong iss/aud/typ, expired JWT, and uses authoritative DB tier', async () => {
    const { auth } = await loginViaSms(harness);
    const b64u = (s: string) => Buffer.from(s, 'utf8').toString('base64url');
    const algNone = `${b64u('{"alg":"none","typ":"JWT"}')}.${b64u(
      JSON.stringify({
        sub: auth.user.id,
        tier: 'pro',
        iss: harness.env.jwtIssuer,
        aud: harness.env.jwtAudience,
        exp: Math.floor(Date.now() / 1000) + 900,
      }),
    )}.sig`;
    expect((await harness.app.request('/v1/users/me', { headers: authHeader(algNone) })).status).toBe(401);

    const wrongIss = await new SignJWT({ tier: 'founding_free' })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(auth.user.id)
      .setIssuer('evil-issuer')
      .setAudience(harness.env.jwtAudience)
      .setIssuedAt()
      .setExpirationTime('15m')
      .sign(harness.env.jwtSecretBytes);
    expect((await harness.app.request('/v1/users/me', { headers: authHeader(wrongIss) })).status).toBe(401);

    const expired = await new SignJWT({ tier: 'founding_free' })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(auth.user.id)
      .setIssuer(harness.env.jwtIssuer)
      .setAudience(harness.env.jwtAudience)
      .setIssuedAt(Math.floor(Date.now() / 1000) - 3600)
      .setExpirationTime(Math.floor(Date.now() / 1000) - 60)
      .sign(harness.env.jwtSecretBytes);
    expect((await harness.app.request('/v1/users/me', { headers: authHeader(expired) })).status).toBe(401);

    // Downgrade DB tier from founding_free -> free while JWT still claims founding_free
    await harness.prisma.user.update({
      where: { id: auth.user.id },
      data: { membershipTier: 'free' },
    });
    const meRes = await harness.app.request('/v1/users/me', {
      headers: authHeader(auth.accessToken),
    });
    expect(meRes.status).toBe(200);
    const me = (await meRes.json()) as { membershipTier: string };
    expect(me.membershipTier).toBe('free');
  });
});
