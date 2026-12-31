import { createHmac, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Prisma } from '@prisma/client';
import { Hono } from 'hono';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { ExerciseRecordSchema, TemplateRecordSchema } from '@forgestride/shared-types';
import { createApp } from '../app';
import { loadConfig } from '../config/env';
import {
  computePhoneHash,
  decryptPhone,
  encryptPhone,
  sha256Hex,
  signAccessToken,
  verifyAccessToken,
  verifyAccessTokenForLogout,
} from '../lib/crypto';
import { hasLoneSurrogate } from '../lib/validation';
import { handleError } from '../middlewares/error-handler';
import { createClientIpResolver } from '../middlewares/rate-limit';
import { createAppleJwksVerifier, createMockAppleAuthVerifier } from '../services/apple-auth';
import { createMockSmsProvider, type SmsProvider } from '../services/sms-provider';
import type { AppEnvContext } from '../types';
import {
  TEST_RAW_ENV_BASE,
  authHeader,
  createTestEnv,
  createTestHarness,
  jsonHeaders,
  loginViaSms,
  randomTestIp,
  randomTestPhone,
} from './helpers';

describe('Iteration 2 Regression Suite — Security, Hygiene, Overflow, Concurrency & RFC 9110', () => {
  const harness = createTestHarness({
    envOverrides: { MOCK_OTP_CODE: '135790' },
  });
  const { app, prisma, env } = harness;

  afterEach(async () => {
    await harness.resetTrackers();
  });

  afterAll(async () => {
    await harness.dispose();
  });

  it('FIX-01: rejects lone UTF-16 surrogates in helpers, paths/queries, JSON keys/values, and text/plain logout; preserves 💪; maps Prisma InvalidArg/Unknown errors safely', async () => {
    expect(hasLoneSurrogate('')).toBe(false);
    expect(hasLoneSurrogate('铁步 💪')).toBe(false);
    expect(hasLoneSurrogate('\uD800')).toBe(true);
    expect(hasLoneSurrogate('a\uD800b')).toBe(true);
    expect(hasLoneSurrogate('\uDC00')).toBe(true);
    expect(hasLoneSurrogate('\uDC00\uD800')).toBe(true);
    expect(hasLoneSurrogate('\uD83D\uD83D\uDCAA')).toBe(true);
    expect(hasLoneSurrogate('\uD83D\uDCAA\uD800')).toBe(true);

    const { auth } = await loginViaSms(harness);
    const h = jsonHeaders(auth.accessToken);

    // Lone surrogates in PATCH /v1/users/me, POST /v1/exercises, POST /v1/templates, JSON keys, and SMS verify
    const badPayloads: Array<[string, string, string]> = [
      ['PATCH', '/v1/users/me', '{"nickname":"hi\\uD800there"}'],
      ['PATCH', '/v1/users/me', '{"nickname":"hi\\uDC00there"}'],
      ['PATCH', '/v1/users/me', '{"bad\\uD800key":"value"}'],
      [
        'POST',
        '/v1/exercises',
        JSON.stringify({
          nameZh: 'bad\uD800ex',
          nameEn: 'Bad Ex',
          category: 'push',
          equipment: 'barbell',
          mechanics: 'compound',
          weightMode: 'total',
          bodyweightFactor: 0,
          primaryMuscles: [{ muscleId: 'chest', weight: 1 }],
        }),
      ],
      [
        'POST',
        '/v1/exercises',
        JSON.stringify({
          nameZh: '坏别名',
          nameEn: 'Bad Alias',
          aliases: ['ok', 'bad\uDC00a'],
          category: 'push',
          equipment: 'barbell',
          mechanics: 'compound',
          weightMode: 'total',
          bodyweightFactor: 0,
          primaryMuscles: [{ muscleId: 'chest', weight: 1 }],
        }),
      ],
      [
        'POST',
        '/v1/templates',
        '{"name":"bad\\uD800tpl","exercises":[{"exerciseId":"barbell_back_squat","orderIndex":0}]}',
      ],
      [
        'POST',
        '/v1/templates',
        '{"name":"bad\\uDC00tpl","exercises":[{"exerciseId":"barbell_back_squat","orderIndex":0}]}',
      ],
      ['POST', '/v1/auth/sms/verify', '{"phone":"+8613900001111","code":"135790","nickname":"bad\\uD800n"}'],
    ];

    for (const [method, path, body] of badPayloads) {
      const res = await app.request(path, { method, headers: h, body });
      expect(res.status, `${method} ${path} ${body}`).toBe(400);
      const errJson = (await res.json()) as { error: { code: string } };
      expect(errJson.error.code).toBe('INVALID_INPUT');
    }

    // Valid emoji surrogate pair preserved cleanly
    const emojiNick = await app.request('/v1/users/me', {
      method: 'PATCH',
      headers: h,
      body: JSON.stringify({ nickname: '铁步勇士 💪' }),
    });
    expect(emojiNick.status).toBe(200);
    expect(((await emojiNick.json()) as { nickname: string }).nickname).toBe('铁步勇士 💪');

    const emojiTpl = await app.request('/v1/templates', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({
        name: '练腿日 💪',
        exercises: [{ exerciseId: 'barbell_back_squat', orderIndex: 0 }],
      }),
    });
    expect(emojiTpl.status).toBe(201);
    expect(((await emojiTpl.json()) as { name: string }).name).toBe('练腿日 💪');

    // text/plain logout hygiene bypass checks: NUL byte, lone surrogate, and depth > 32
    const deepNested = `${'{"a":'.repeat(40)}{}${'}'.repeat(40)}`;
    const logoutBadBodies = [
      '{"refreshToken":"abc\\u0000def"}',
      '{"refreshToken":"abc\\uD800def"}',
      deepNested,
      `${'{"a":'.repeat(5000)}{}${'}'.repeat(5000)}`,
    ];
    for (const body of logoutBadBodies) {
      const res = await app.request('/v1/auth/logout', {
        method: 'POST',
        headers: { 'content-type': 'text/plain' },
        body,
      });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('INVALID_INPUT');
    }

    // Error handler defense-in-depth mapping for InvalidArg and Unknown PG SQLSTATEs without leaking SQL
    const errApp = new Hono<AppEnvContext>();
    errApp.onError(handleError);
    errApp.get('/invalid-arg', () => {
      throw new Prisma.PrismaClientKnownRequestError('SELECT * FROM users secret_sql', {
        code: 'InvalidArg',
        clientVersion: '6.19.3',
      });
    });
    for (const sqlState of ['22003', '23514', '22P02']) {
      errApp.get(`/unknown-${sqlState}`, () => {
        throw new Prisma.PrismaClientUnknownRequestError(
          `Error occurred during query execution: code: "${sqlState}", table: "secret_table", SQL: SELECT 1`,
          { clientVersion: '6.19.3' },
        );
      });
    }
    for (const p of ['/invalid-arg', '/unknown-22003', '/unknown-23514', '/unknown-22P02']) {
      const res = await errApp.request(p);
      expect(res.status, p).toBe(400);
      const raw = await res.text();
      const parsed = JSON.parse(raw) as { error: { code: string } };
      expect(parsed.error.code).toBe('VALIDATION_ERROR');
      expect(raw).not.toContain('secret_sql');
      expect(raw).not.toContain('secret_table');
      expect(raw).not.toContain('SELECT');
    }
  });

  it('FIX-02: guards PG SMALLINT/INTEGER overflows on templates and sub-scale Decimal(4,3)/(5,3) + aliases cap on exercises', async () => {
    const { auth } = await loginViaSms(harness);
    const h = jsonHeaders(auth.accessToken);

    // Templates overflow rejected 400
    for (const badBody of [
      { sortOrder: 2_147_483_648, name: 'BadSort', exercises: [{ exerciseId: 'barbell_back_squat', orderIndex: 0 }] },
      { name: 'BadOrder', exercises: [{ exerciseId: 'barbell_back_squat', orderIndex: 32_768 }] },
    ]) {
      const res = await app.request('/v1/templates', {
        method: 'POST',
        headers: h,
        body: JSON.stringify(badBody),
      });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('VALIDATION_ERROR');
    }

    // Templates max valid PG values succeed
    const okTplRes = await app.request('/v1/templates', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({
        name: 'MaxBounds',
        sortOrder: 2_147_483_647,
        exercises: [{ exerciseId: 'barbell_back_squat', orderIndex: 32_767 }],
      }),
    });
    expect(okTplRes.status).toBe(201);
    const okTpl = TemplateRecordSchema.parse(await okTplRes.json());

    // PATCH overflow rejected 400
    expect(
      (
        await app.request(`/v1/templates/${okTpl.id}`, {
          method: 'PATCH',
          headers: h,
          body: JSON.stringify({ sortOrder: 2_147_483_648 }),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await app.request(`/v1/templates/${okTpl.id}`, {
          method: 'PATCH',
          headers: h,
          body: JSON.stringify({ exercises: [{ exerciseId: 'barbell_back_squat', orderIndex: 32_768 }] }),
        })
      ).status,
    ).toBe(400);

    // Exercises sub-scale decimal 0.0001 rejected 400 on POST and PATCH
    const bwBase = {
      nameZh: '自重测试',
      nameEn: 'BW Test',
      category: 'push',
      equipment: 'bodyweight',
      mechanics: 'compound',
      weightMode: 'bodyweight',
      bodyweightFactor: 0.7,
      primaryMuscles: [{ muscleId: 'chest', weight: 1 }],
    };
    expect(
      (
        await app.request('/v1/exercises', {
          method: 'POST',
          headers: h,
          body: JSON.stringify({ ...bwBase, bodyweightFactor: 0.0001 }),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await app.request('/v1/exercises', {
          method: 'POST',
          headers: h,
          body: JSON.stringify({ ...bwBase, radarAxis: 'upper_push', radarBenchmarkRatio: 0.0001 }),
        })
      ).status,
    ).toBe(400);

    // Aliases > 100 rejected 400; 100 accepted
    expect(
      (
        await app.request('/v1/exercises', {
          method: 'POST',
          headers: h,
          body: JSON.stringify({
            ...bwBase,
            aliases: Array.from({ length: 101 }, (_, i) => `a${i}`),
          }),
        })
      ).status,
    ).toBe(400);

    // Minimum positive scale 0.001 + 100 aliases accepted
    const validMinRes = await app.request('/v1/exercises', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({
        ...bwBase,
        bodyweightFactor: 0.001,
        radarAxis: 'upper_push',
        radarBenchmarkRatio: 0.001,
        aliases: Array.from({ length: 100 }, (_, i) => `a${i}`),
      }),
    });
    expect(validMinRes.status).toBe(201);
    const validMin = ExerciseRecordSchema.parse(await validMinRes.json());
    expect(validMin.bodyweightFactor).toBe(0.001);
    expect(validMin.radarBenchmarkRatio).toBe(0.001);

    // PATCH sub-scale decimals rejected 400
    expect(
      (
        await app.request(`/v1/exercises/${validMin.id}`, {
          method: 'PATCH',
          headers: h,
          body: JSON.stringify({ bodyweightFactor: 0.0001 }),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await app.request(`/v1/exercises/${validMin.id}`, {
          method: 'PATCH',
          headers: h,
          body: JSON.stringify({ radarBenchmarkRatio: 0.0005 }),
        })
      ).status,
    ).toBe(400);
  });

  it('FIX-03: createAppleJwksVerifier enforces requiredClaims [exp, sub], non-blank sub, and strict nonce checks against local RSA-2048 JWKS server', async () => {
    const { publicKey, privateKey } = await generateKeyPair('RS256', { modulusLength: 2048 });
    const pubJwk = await exportJWK(publicKey);
    pubJwk.kid = 'test-apple-key-1';
    pubJwk.use = 'sig';
    pubJwk.alg = 'RS256';

    const jwksServer = createServer((req, res) => {
      if (req.url === '/auth/keys') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ keys: [pubJwk] }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => jwksServer.listen(0, '127.0.0.1', resolve));
    try {
      const addr = jwksServer.address() as AddressInfo;
      const verifier = createAppleJwksVerifier({
        appleBundleId: 'com.forgestride.app',
        appleJwksUrl: `http://127.0.0.1:${addr.port}/auth/keys`,
      });

      const signToken = (claims: Record<string, unknown>, includeExp = true, includeSub = true) => {
        const jwt = new SignJWT(claims)
          .setProtectedHeader({ alg: 'RS256', kid: 'test-apple-key-1' })
          .setIssuer('https://appleid.apple.com')
          .setAudience('com.forgestride.app')
          .setIssuedAt();
        if (includeSub) jwt.setSubject(typeof claims.sub === 'string' ? claims.sub : 'apple-sub-ok');
        if (includeExp) jwt.setExpirationTime('10m');
        return jwt.sign(privateKey);
      };

      // Valid token with matching SHA-256 nonce (lowercase and uppercase hex)
      const validNonceToken = await signToken({ nonce: sha256Hex('client-nonce-1'), email: 'a@b.com' });
      const verifiedOk = await verifier.verifyIdentityToken(validNonceToken, 'client-nonce-1');
      expect(verifiedOk.sub).toBe('apple-sub-ok');
      expect(verifiedOk.email).toBe('a@b.com');

      const upperNonceToken = await signToken({ nonce: sha256Hex('client-nonce-2').toUpperCase() });
      expect((await verifier.verifyIdentityToken(upperNonceToken, 'client-nonce-2')).sub).toBe('apple-sub-ok');

      // Token omitting nonce when caller expects nonce -> 401
      const noNonceToken = await signToken({});
      await expect(verifier.verifyIdentityToken(noNonceToken, 'client-nonce-1')).rejects.toMatchObject({
        status: 401,
        code: 'INVALID_APPLE_TOKEN',
      });
      // Token omitting nonce when caller also omits nonce -> allowed
      expect((await verifier.verifyIdentityToken(noNonceToken)).sub).toBe('apple-sub-ok');

      // Non-string payload.nonce rejected whether caller passes nonce or not
      const numNonceToken = await signToken({ nonce: 12345 });
      await expect(verifier.verifyIdentityToken(numNonceToken, 'client-nonce-1')).rejects.toMatchObject({
        status: 401,
        code: 'INVALID_APPLE_TOKEN',
      });
      await expect(verifier.verifyIdentityToken(numNonceToken)).rejects.toMatchObject({
        status: 401,
        code: 'INVALID_APPLE_TOKEN',
      });

      // Wrong nonce / missing caller nonce when token has nonce / empty caller nonce -> 401
      await expect(verifier.verifyIdentityToken(validNonceToken, 'wrong-nonce')).rejects.toMatchObject({
        status: 401,
        code: 'INVALID_APPLE_TOKEN',
      });
      await expect(verifier.verifyIdentityToken(validNonceToken)).rejects.toMatchObject({
        status: 401,
        code: 'INVALID_APPLE_TOKEN',
      });
      await expect(verifier.verifyIdentityToken(noNonceToken, '')).rejects.toMatchObject({
        status: 401,
        code: 'INVALID_APPLE_TOKEN',
      });

      // Missing exp, missing sub, whitespace-only sub -> 401
      const noExpToken = await signToken({}, false, true);
      await expect(verifier.verifyIdentityToken(noExpToken)).rejects.toMatchObject({
        status: 401,
        code: 'INVALID_APPLE_TOKEN',
      });
      const noSubToken = await signToken({}, true, false);
      await expect(verifier.verifyIdentityToken(noSubToken)).rejects.toMatchObject({
        status: 401,
        code: 'INVALID_APPLE_TOKEN',
      });
      const blankSubToken = await signToken({ sub: '   ' }, true, true);
      await expect(verifier.verifyIdentityToken(blankSubToken)).rejects.toMatchObject({
        status: 401,
        code: 'INVALID_APPLE_TOKEN',
      });
    } finally {
      await new Promise<void>((resolve) => jwksServer.close(() => resolve()));
    }
  });

  it('FIX-04: verifyAccessToken requires [exp, iat, sub] and decryptPhone enforces strict canonical base64', async () => {
    const validSub = '00000000-0000-4000-8000-000000000001';
    const nowSec = Math.floor(Date.now() / 1000);

    const noExp = await new SignJWT({ tier: 'founding_free' })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(validSub)
      .setIssuer(env.jwtIssuer)
      .setAudience(env.jwtAudience)
      .setIssuedAt(nowSec)
      .sign(env.jwtSecretBytes);
    await expect(verifyAccessToken(noExp, env)).rejects.toThrow();

    const noIat = await new SignJWT({ tier: 'founding_free' })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(validSub)
      .setIssuer(env.jwtIssuer)
      .setAudience(env.jwtAudience)
      .setExpirationTime(nowSec + 900)
      .sign(env.jwtSecretBytes);
    await expect(verifyAccessToken(noIat, env)).rejects.toThrow();

    const noSub = await new SignJWT({ tier: 'founding_free' })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setIssuer(env.jwtIssuer)
      .setAudience(env.jwtAudience)
      .setIssuedAt(nowSec)
      .setExpirationTime(nowSec + 900)
      .sign(env.jwtSecretBytes);
    await expect(verifyAccessToken(noSub, env)).rejects.toThrow();

    const key = env.phoneEncryptionKeyBytes;
    const encrypted = encryptPhone('+8613800138000', key);
    expect(decryptPhone(encrypted, key)).toBe('+8613800138000');

    const [ver, iv, tag, ct] = encrypted.split(':');
    // Junk chars dropped by lenient Buffer.from(..., 'base64') must throw
    expect(() => decryptPhone(`${ver}:${iv}!@#:${tag}:${ct}`, key)).toThrow();
    expect(() => decryptPhone(`${ver}:${iv}:${tag}!:${ct}`, key)).toThrow();
    expect(() => decryptPhone(`${ver}:${iv}:${tag}:${ct} `, key)).toThrow();
    // Unpadded base64 must throw
    expect(() => decryptPhone(`${ver}:${iv}:${tag?.replace(/=+$/, '')}:${ct}`, key)).toThrow();
    // Non-canonical trailing padding bit in 12-byte IV (16 b64 chars, no padding) — alter char length
    expect(() => decryptPhone(`${ver}:${iv?.slice(0, -1)}:${tag}:${ct}`, key)).toThrow();
  });

  it('FIX-05: env.ts rejects hex/base64/base64url/UTF-8 secret reuse and all pairwise reuse in production', () => {
    const rawKeyBytes = randomBytes(32);
    const hexKey = rawKeyBytes.toString('hex');
    const b64Key = rawKeyBytes.toString('base64');
    const b64UrlKey = rawKeyBytes.toString('base64url');
    const prodValid: Record<string, string> = {
      ...TEST_RAW_ENV_BASE,
      NODE_ENV: 'production',
      ALLOW_AUTH_MOCKS: 'false',
      JWT_SECRET: randomBytes(32).toString('base64url'),
      PHONE_ENCRYPTION_KEY: hexKey,
      PHONE_HASH_SECRET: randomBytes(32).toString('base64url'),
      OTP_HASH_SECRET: randomBytes(32).toString('base64url'),
    };
    expect(loadConfig(prodValid).nodeEnv).toBe('production');

    // JWT_SECRET reusing PHONE_ENCRYPTION_KEY in hex, uppercase hex, base64, base64url
    expect(() => loadConfig({ ...prodValid, JWT_SECRET: hexKey })).toThrow(/reuse/);
    expect(() => loadConfig({ ...prodValid, JWT_SECRET: hexKey.toUpperCase() })).toThrow(/reuse/);
    expect(() => loadConfig({ ...prodValid, JWT_SECRET: b64Key })).toThrow(/reuse/);
    expect(() => loadConfig({ ...prodValid, JWT_SECRET: b64UrlKey })).toThrow(/reuse/);
    // Cross-encoding: PHONE_ENCRYPTION_KEY in base64, JWT_SECRET in hex of same 32 bytes
    expect(() =>
      loadConfig({ ...prodValid, PHONE_ENCRYPTION_KEY: b64Key, JWT_SECRET: hexKey }),
    ).toThrow(/reuse/);

    // Pairwise reuse in production across all 4 secrets
    const shared = randomBytes(32).toString('base64url');
    expect(() =>
      loadConfig({ ...prodValid, JWT_SECRET: shared, PHONE_HASH_SECRET: shared }),
    ).toThrow(/reuse/);
    expect(() =>
      loadConfig({ ...prodValid, JWT_SECRET: shared, OTP_HASH_SECRET: shared }),
    ).toThrow(/reuse/);
    expect(() =>
      loadConfig({ ...prodValid, PHONE_HASH_SECRET: shared, OTP_HASH_SECRET: shared }),
    ).toThrow(/reuse/);
    expect(() =>
      loadConfig({ ...prodValid, PHONE_HASH_SECRET: hexKey }),
    ).toThrow(/reuse/);
    expect(() =>
      loadConfig({ ...prodValid, OTP_HASH_SECRET: b64Key }),
    ).toThrow(/reuse/);
  });

  it('FIX-06: bodyLimitMiddleware rejects malformed Content-Length (400) and lying small Content-Length with >2 MiB stream (413)', async () => {
    const oversizedChunk = new TextEncoder().encode('z'.repeat(1024 * 1024));
    const makeStream = (extraBytes = 100) =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(oversizedChunk);
          controller.enqueue(oversizedChunk);
          controller.enqueue(new TextEncoder().encode('x'.repeat(extraBytes)));
          controller.close();
        },
      });

    const prevIp = harness.ipState.current;
    const probeIp = randomTestIp();
    harness.trackedRequestIps.add(probeIp);
    harness.ipState.current = probeIp;
    try {
      for (const badCl of ['abc', '-5', '10, 10', '10.5']) {
        const req = new Request('http://localhost/v1/auth/sms/send', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'content-length': badCl,
          },
          body: makeStream(),
          // @ts-expect-error Node 22 fetch requires duplex for ReadableStream
          duplex: 'half',
        });
        const res = await app.request(req);
        expect(res.status, `Content-Length: ${badCl}`).toBe(400);
        expect(((await res.json()) as { error: { code: string } }).error.code).toBe('VALIDATION_ERROR');
      }

      // Zero sms_otp_codes rows created by this test's malformed Content-Length probes (hermetic)
      expect(await prisma.smsOtpCode.count({ where: { requestIp: probeIp } })).toBe(0);
    } finally {
      harness.ipState.current = prevIp;
    }

    // Huge Content-Length integer -> 413
    const hugeRes = await app.request('/v1/auth/sms/send', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': '99999999999999999999999999999',
      },
      body: '{}',
    });
    expect(hugeRes.status).toBe(413);
    expect(((await hugeRes.json()) as { error: { code: string } }).error.code).toBe('PAYLOAD_TOO_LARGE');

    // Lying small Content-Length with >2 MiB stream -> 413 PAYLOAD_TOO_LARGE (NOT 400 INVALID_JSON)
    const lyingReq = new Request('http://localhost/v1/auth/sms/send', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': '10',
      },
      body: makeStream(16),
      // @ts-expect-error Node 22 fetch requires duplex for ReadableStream
      duplex: 'half',
    });
    const lyingRes = await app.request(lyingReq);
    expect(lyingRes.status).toBe(413);
    expect(((await lyingRes.json()) as { error: { code: string } }).error.code).toBe('PAYLOAD_TOO_LARGE');

    // Small valid body with inaccurate Content-Length still parses cleanly after header cleanup
    const smallLyingRes = await app.request('/v1/auth/logout', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': '50',
      },
      body: '{}',
    });
    expect(smallLyingRes.status).toBe(204);
  });

  it('FIX-07: TRUST_PROXY=true prefers rightmost valid X-Forwarded-For over X-Real-IP', async () => {
    const resolver = createClientIpResolver(true);
    const probeApp = new Hono<AppEnvContext>();
    probeApp.get('/ip', (c) => c.json({ ip: resolver(c) }));

    const r1 = await probeApp.request('/ip', {
      headers: {
        'x-forwarded-for': '198.51.100.1, 192.0.2.99',
        'x-real-ip': '203.0.113.5',
      },
    });
    expect(((await r1.json()) as { ip: string }).ip).toBe('192.0.2.99');

    const r2 = await probeApp.request('/ip', {
      headers: {
        'x-forwarded-for': '198.51.100.1, not-an-ip',
        'x-real-ip': '203.0.113.5',
      },
    });
    expect(((await r2.json()) as { ip: string }).ip).toBe('198.51.100.1');

    const r3 = await probeApp.request('/ip', {
      headers: { 'x-real-ip': '203.0.113.5' },
    });
    expect(((await r3.json()) as { ip: string }).ip).toBe('203.0.113.5');

    // End-to-end rate limit check: rotating X-Real-IP cannot bypass constant X-Forwarded-For
    const proxyEnv = createTestEnv({ TRUST_PROXY: 'true' });
    const proxyApp = createApp({
      env: proxyEnv,
      prisma,
      smsProvider: createMockSmsProvider(proxyEnv),
      appleAuthVerifier: createMockAppleAuthVerifier(proxyEnv),
      rateLimits: { smsSendBurstMax: 2 },
    });
    const statuses: number[] = [];
    for (let i = 0; i < 4; i += 1) {
      const p = randomTestPhone();
      harness.trackedPhoneHashes.add(computePhoneHash(p, proxyEnv.phoneHashKeyBytes));
      harness.trackedRequestIps.add('192.0.2.99');
      const res = await proxyApp.request('/v1/auth/sms/send', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-forwarded-for': '192.0.2.99',
          'x-real-ip': `198.51.100.${50 + i}`,
        },
        body: JSON.stringify({ phone: p }),
      });
      statuses.push(res.status);
    }
    expect(statuses).toEqual([200, 200, 429, 429]);
  });

  it('FIX-08: logout enforces IP rate limiting and allows expired valid Bearer to revoke own refreshToken while rejecting tampered/deleted/allDevices/foreign', async () => {
    const { auth: userA } = await loginViaSms(harness);
    const { auth: userB } = await loginViaSms(harness);

    const signCustom = (sub: string, issuer = env.jwtIssuer, secret = env.jwtSecretBytes) =>
      new SignJWT({ tier: 'founding_free' })
        .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
        .setSubject(sub)
        .setIssuer(issuer)
        .setAudience(env.jwtAudience)
        .setIssuedAt(Math.floor(Date.now() / 1000) - 3600)
        .setExpirationTime(Math.floor(Date.now() / 1000) - 60)
        .sign(secret);

    const expiredA = await signCustom(userA.user.id);
    const wrongIssA = await signCustom(userA.user.id, 'evil-issuer');
    const tamperedA = `${expiredA.slice(0, -4)}AAAA`;

    // Tampered / wrong issuer / malformed Authorization -> 401
    expect(
      (
        await app.request('/v1/auth/logout', {
          method: 'POST',
          headers: jsonHeaders(tamperedA),
          body: JSON.stringify({ refreshToken: userA.refreshToken }),
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await app.request('/v1/auth/logout', {
          method: 'POST',
          headers: jsonHeaders(wrongIssA),
          body: JSON.stringify({ refreshToken: userA.refreshToken }),
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await app.request('/v1/auth/logout', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: 'Basic abc' },
          body: JSON.stringify({ refreshToken: userA.refreshToken }),
        })
      ).status,
    ).toBe(401);

    // Expired valid Bearer + allDevices:true or omitted refreshToken -> 401
    expect(
      (
        await app.request('/v1/auth/logout', {
          method: 'POST',
          headers: jsonHeaders(expiredA),
          body: JSON.stringify({ allDevices: true }),
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await app.request('/v1/auth/logout', {
          method: 'POST',
          headers: jsonHeaders(expiredA),
          body: '{}',
        })
      ).status,
    ).toBe(401);

    // Expired valid Bearer for A + B's refreshToken -> 403 (ownership preserved!)
    expect(
      (
        await app.request('/v1/auth/logout', {
          method: 'POST',
          headers: jsonHeaders(expiredA),
          body: JSON.stringify({ refreshToken: userB.refreshToken }),
        })
      ).status,
    ).toBe(403);

    // Expired valid Bearer for A + A's refreshToken -> 204 and revokes family!
    const okExpired = await app.request('/v1/auth/logout', {
      method: 'POST',
      headers: jsonHeaders(expiredA),
      body: JSON.stringify({ refreshToken: userA.refreshToken }),
    });
    expect(okExpired.status).toBe(204);
    expect(
      await prisma.authRefreshToken.count({ where: { userId: userA.user.id, revokedAt: null } }),
    ).toBe(0);

    // Expired valid Bearer for soft-deleted user -> 401
    await prisma.user.update({ where: { id: userB.user.id }, data: { deletedAt: new Date() } });
    const expiredB = await signCustom(userB.user.id);
    expect(
      (
        await app.request('/v1/auth/logout', {
          method: 'POST',
          headers: jsonHeaders(expiredB),
          body: JSON.stringify({ refreshToken: userB.refreshToken }),
        })
      ).status,
    ).toBe(401);

    // Logout rate limiter enforces logoutMax
    const rlHarness = createTestHarness({ rateLimits: { logoutMax: 2 } });
    try {
      rlHarness.ipState.current = randomTestIp();
      const s1 = await rlHarness.app.request('/v1/auth/logout', { method: 'POST' });
      const s2 = await rlHarness.app.request('/v1/auth/logout', { method: 'POST' });
      const s3 = await rlHarness.app.request('/v1/auth/logout', { method: 'POST' });
      expect([s1.status, s2.status, s3.status]).toEqual([204, 204, 429]);
    } finally {
      await rlHarness.dispose();
    }
  });

  it('FIX-09: SMS send provider failure deletes OTP row so transient outages do not trigger 60s cooldown or burn caps', async () => {
    let shouldFail = true;
    const flakySms: SmsProvider = {
      async sendOtp() {
        if (shouldFail) throw new Error('provider down');
        return { providerMessageId: 'recovered-1' };
      },
    };
    const localIp = randomTestIp();
    const flakyApp = createApp({
      env,
      prisma,
      smsProvider: flakySms,
      appleAuthVerifier: createMockAppleAuthVerifier(env),
      getClientIp: () => localIp,
    });
    harness.trackedRequestIps.add(localIp);

    const phone = randomTestPhone();
    const phoneHash = computePhoneHash(phone, env.phoneHashKeyBytes);
    harness.trackedPhoneHashes.add(phoneHash);

    // Burn 6 failing attempts — none should stick or trigger 60s cooldown / 5-per-hour cap
    for (let i = 0; i < 6; i += 1) {
      const failRes = await flakyApp.request('/v1/auth/sms/send', {
        method: 'POST',
        headers: jsonHeaders(),
        body: JSON.stringify({ phone }),
      });
      expect(failRes.status).toBe(502);
      expect(await prisma.smsOtpCode.count({ where: { phoneHash } })).toBe(0);
    }

    // Immediate retry once provider recovers succeeds 200
    shouldFail = false;
    const okRes = await flakyApp.request('/v1/auth/sms/send', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({ phone }),
    });
    expect(okRes.status).toBe(200);
    expect(await prisma.smsOtpCode.count({ where: { phoneHash } })).toBe(1);
  });

  it('FIX-10: Apple binding rejects overwriting an already-linked differing appleSub with 409 APPLE_ALREADY_LINKED (including concurrent race)', async () => {
    const { auth: smsUser } = await loginViaSms(harness);
    const subA = `sub-a-${Date.now()}`;
    const subB = `sub-b-${Date.now()}`;

    const bindA = await app.request('/v1/auth/apple', {
      method: 'POST',
      headers: jsonHeaders(smsUser.accessToken),
      body: JSON.stringify({ identityToken: `mock-apple:${subA}` }),
    });
    expect(bindA.status).toBe(200);

    // Same sub idempotent -> 200
    const bindSame = await app.request('/v1/auth/apple', {
      method: 'POST',
      headers: jsonHeaders(smsUser.accessToken),
      body: JSON.stringify({ identityToken: `mock-apple:${subA}` }),
    });
    expect(bindSame.status).toBe(200);

    // Different sub -> 409 APPLE_ALREADY_LINKED, DB stays subA
    const bindDiff = await app.request('/v1/auth/apple', {
      method: 'POST',
      headers: jsonHeaders(smsUser.accessToken),
      body: JSON.stringify({ identityToken: `mock-apple:${subB}` }),
    });
    expect(bindDiff.status).toBe(409);
    expect(((await bindDiff.json()) as { error: { code: string } }).error.code).toBe(
      'APPLE_ALREADY_LINKED',
    );
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: smsUser.user.id } })).appleSub,
    ).toBe(subA);

    // Concurrent race on unlinked user: exactly 1 succeeds (200) and 1 gets 409 APPLE_ALREADY_LINKED
    const { auth: raceUser } = await loginViaSms(harness);
    const rSub1 = `race-1-${Date.now()}`;
    const rSub2 = `race-2-${Date.now()}`;
    const race = await Promise.all([
      app.request('/v1/auth/apple', {
        method: 'POST',
        headers: jsonHeaders(raceUser.accessToken),
        body: JSON.stringify({ identityToken: `mock-apple:${rSub1}` }),
      }),
      app.request('/v1/auth/apple', {
        method: 'POST',
        headers: jsonHeaders(raceUser.accessToken),
        body: JSON.stringify({ identityToken: `mock-apple:${rSub2}` }),
      }),
    ]);
    expect(race.map((r) => r.status).sort()).toEqual([200, 409]);
    const loser = race.find((r) => r.status === 409);
    expect(((await loser?.json()) as { error: { code: string } }).error.code).toBe(
      'APPLE_ALREADY_LINKED',
    );
  });

  it('FIX-11: FOR UPDATE serializes conflicting PATCH /v1/exercises/:id and PATCH /v1/templates/:id bumps updatedAt on exercises-only update', async () => {
    const { auth } = await loginViaSms(harness);
    const h = jsonHeaders(auth.accessToken);

    const exRes = await app.request('/v1/exercises', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({
        nameZh: '并发测试动作',
        nameEn: 'Race Exercise',
        category: 'push',
        equipment: 'barbell',
        mechanics: 'compound',
        weightMode: 'total',
        bodyweightFactor: 0,
        primaryMuscles: [{ muscleId: 'chest', weight: 1 }],
        secondaryMuscles: [{ muscleId: 'triceps', weight: 0.3 }],
      }),
    });
    expect(exRes.status).toBe(201);
    const ex = ExerciseRecordSchema.parse(await exRes.json());

    // Race primary=[quads] vs secondary=[quads] -> serialized by FOR UPDATE so overlap NEVER commits
    const exRace = await Promise.all([
      app.request(`/v1/exercises/${ex.id}`, {
        method: 'PATCH',
        headers: h,
        body: JSON.stringify({ primaryMuscles: [{ muscleId: 'quads', weight: 1 }] }),
      }),
      app.request(`/v1/exercises/${ex.id}`, {
        method: 'PATCH',
        headers: h,
        body: JSON.stringify({ secondaryMuscles: [{ muscleId: 'quads', weight: 0.3 }] }),
      }),
    ]);
    expect(exRace.map((r) => r.status).sort()).toEqual([200, 400]);

    const exAfter = await prisma.exercise.findUniqueOrThrow({ where: { id: ex.id } });
    const primSet = new Set((exAfter.primaryMuscles as Array<{ muscleId: string }>).map((m) => m.muscleId));
    const secSet = new Set((exAfter.secondaryMuscles as Array<{ muscleId: string }>).map((m) => m.muscleId));
    for (const id of primSet) {
      expect(secSet.has(id)).toBe(false);
    }

    // Template exercises-only PATCH bumps updatedAt
    const tplRes = await app.request('/v1/templates', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({
        name: 'BumpTest',
        exercises: [{ exerciseId: 'barbell_back_squat', orderIndex: 0 }],
      }),
    });
    expect(tplRes.status).toBe(201);
    const tpl = TemplateRecordSchema.parse(await tplRes.json());
    await new Promise((resolve) => setTimeout(resolve, 15));

    const tplPatchRes = await app.request(`/v1/templates/${tpl.id}`, {
      method: 'PATCH',
      headers: h,
      body: JSON.stringify({
        exercises: [{ exerciseId: 'barbell_bench_press', orderIndex: 0 }],
      }),
    });
    expect(tplPatchRes.status).toBe(200);
    const tplPatched = TemplateRecordSchema.parse(await tplPatchRes.json());
    expect(new Date(tplPatched.updatedAt).getTime()).toBeGreaterThan(
      new Date(tpl.updatedAt).getTime(),
    );

    // Concurrent PATCH + DELETE on template: no 500, and final row is soft-deleted
    const tplRace = await Promise.all([
      app.request(`/v1/templates/${tpl.id}`, {
        method: 'PATCH',
        headers: h,
        body: JSON.stringify({ name: 'RaceName' }),
      }),
      app.request(`/v1/templates/${tpl.id}`, {
        method: 'DELETE',
        headers: authHeader(auth.accessToken),
      }),
    ]);
    const deleteStatus = tplRace[1].status;
    const patchStatus = tplRace[0].status;
    expect(deleteStatus).toBe(204);
    expect([200, 404]).toContain(patchStatus);
    expect((await prisma.workoutTemplate.findUniqueOrThrow({ where: { id: tpl.id } })).deletedAt).not.toBeNull();
  });

  it('FIX-12: strict RFC 9110 If-None-Match parser rejects malformed headers while matching valid tags', async () => {
    const { auth } = await loginViaSms(harness);
    const listRes = await app.request('/v1/exercises', { headers: authHeader(auth.accessToken) });
    expect(listRes.status).toBe(200);
    const etag = listRes.headers.get('etag') as string;
    const strong = etag.replace(/^W\//, '');

    const should304 = [
      etag,
      strong,
      `"foo", ${etag}`,
      `"a,b", ${strong}`,
      '*',
      ' * ',
    ];
    for (const inm of should304) {
      const res = await app.request('/v1/exercises', {
        headers: { ...authHeader(auth.accessToken), 'if-none-match': inm },
      });
      expect(res.status, `Expected 304 for If-None-Match: ${inm}`).toBe(304);
    }

    const should200 = [
      etag.replace(/^W\//, 'w/'),
      etag.replace(/^W\//, 'W/ '),
      `garbage${strong}trailing`,
      '"other", *',
      `"foo", ${etag},`,
      `${etag} extra`,
      `bad, ${etag}`,
      '""',
      'W/""',
      '"*"',
      `"foo bar", ${etag}`,
    ];
    for (const inm of should200) {
      const res = await app.request('/v1/exercises', {
        headers: { ...authHeader(auth.accessToken), 'if-none-match': inm },
      });
      expect(res.status, `Expected 200 for If-None-Match: ${inm}`).toBe(200);
    }
  });

  it('ITER3-01: RFC 6838 +json media types cannot bypass NUL, lone surrogate, or depth > 32 guards', async () => {
    const { auth } = await loginViaSms(harness);
    const mediaTypes = [
      'application/merge-patch+json',
      'application/problem+json; charset=utf-8',
      'application/vnd.api+json',
      'APPLICATION/LD+JSON',
    ];
    const deepNested = `${'{"a":'.repeat(35)}{}${'}'.repeat(35)}`;

    for (const contentType of mediaTypes) {
      const headers = {
        ...authHeader(auth.accessToken),
        'content-type': contentType,
      };
      // NUL byte inside aliases JSONB (previously 500 via PG 22P05)
      const nulRes = await app.request('/v1/exercises', {
        method: 'POST',
        headers,
        body: '{"nameZh":"测","nameEn":"T","aliases":["ok\\u0000bad"],"category":"push","equipment":"barbell","mechanics":"compound","weightMode":"total","bodyweightFactor":0,"primaryMuscles":[{"muscleId":"chest","weight":1}]}',
      });
      expect(nulRes.status, `${contentType} NUL`).toBe(400);
      expect(((await nulRes.json()) as { error: { code: string } }).error.code).toBe('INVALID_INPUT');

      // Lone surrogate inside JSON value
      const surRes = await app.request('/v1/exercises', {
        method: 'POST',
        headers,
        body: '{"nameZh":"bad\\uD800ex","nameEn":"T","category":"push","equipment":"barbell","mechanics":"compound","weightMode":"total","bodyweightFactor":0,"primaryMuscles":[{"muscleId":"chest","weight":1}]}',
      });
      expect(surRes.status, `${contentType} surrogate`).toBe(400);
      expect(((await surRes.json()) as { error: { code: string } }).error.code).toBe('INVALID_INPUT');

      // NUL byte in unrecognized key on non-strict template schema (previously 201)
      const tplNulRes = await app.request('/v1/templates', {
        method: 'POST',
        headers,
        body: '{"name":"ok","extra":"\\u0000","exercises":[{"exerciseId":"barbell_back_squat","orderIndex":0}]}',
      });
      expect(tplNulRes.status, `${contentType} template extra NUL`).toBe(400);
      expect(((await tplNulRes.json()) as { error: { code: string } }).error.code).toBe('INVALID_INPUT');

      // Nesting depth > 32
      const deepRes = await app.request('/v1/templates', {
        method: 'POST',
        headers,
        body: `{"name":"ok","extra":${deepNested},"exercises":[{"exerciseId":"barbell_back_squat","orderIndex":0}]}`,
      });
      expect(deepRes.status, `${contentType} depth > 32`).toBe(400);
      expect(((await deepRes.json()) as { error: { code: string } }).error.code).toBe('INVALID_INPUT');
    }

    expect(await prisma.exercise.count({ where: { ownerUserId: auth.user.id } })).toBe(0);
    expect(await prisma.workoutTemplate.count({ where: { userId: auth.user.id } })).toBe(0);
  });

  it('ITER3-02: error-handler anchors SQLSTATE matching (benign digits stay 500) and maps 22P05/22003/23514/22P02/22021 to 400', async () => {
    const errApp = new Hono<AppEnvContext>();
    errApp.onError(handleError);

    errApp.get('/benign-port', () => {
      throw new Prisma.PrismaClientUnknownRequestError(
        'Connection refused on port 22003 at internal host',
        { clientVersion: '6.19.3' },
      );
    });
    errApp.get('/benign-req', () => {
      throw new Prisma.PrismaClientUnknownRequestError(
        'Unexpected panic near request 99235140',
        { clientVersion: '6.19.3' },
      );
    });
    errApp.get('/benign-longer-code', () => {
      throw new Prisma.PrismaClientUnknownRequestError('PostgresError { code: "220030" }', {
        clientVersion: '6.19.3',
      });
    });

    for (const sqlState of ['22P05', '22003', '23514', '22P02', '22021']) {
      errApp.get(`/pg-unknown-${sqlState}`, () => {
        throw new Prisma.PrismaClientUnknownRequestError(
          `ConnectorError(ConnectorError { kind: QueryError(PostgresError { code: "${sqlState}", message: "secret_detail", detail: Some("secret_table") }) })`,
          { clientVersion: '6.19.3' },
        );
      });
    }
    errApp.get('/p2010-22p05', () => {
      throw new Prisma.PrismaClientKnownRequestError('Raw query failed', {
        code: 'P2010',
        clientVersion: '6.19.3',
        meta: { code: '22P05', message: 'unsupported Unicode escape sequence' },
      });
    });

    for (const p of ['/benign-port', '/benign-req', '/benign-longer-code']) {
      const res = await errApp.request(p);
      expect(res.status, p).toBe(500);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('INTERNAL_ERROR');
    }

    for (const sqlState of ['22P05', '22003', '23514', '22P02', '22021']) {
      const res = await errApp.request(`/pg-unknown-${sqlState}`);
      expect(res.status, sqlState).toBe(400);
      const raw = await res.text();
      expect((JSON.parse(raw) as { error: { code: string } }).error.code).toBe('VALIDATION_ERROR');
      expect(raw).not.toContain('secret_detail');
      expect(raw).not.toContain('secret_table');
    }

    const p2010Res = await errApp.request('/p2010-22p05');
    expect(p2010Res.status).toBe(400);
    expect(((await p2010Res.json()) as { error: { code: string } }).error.code).toBe('INVALID_INPUT');
  });

  it('ITER3-03: env.ts rejects padded & unpadded base64url secret reuse against PHONE_ENCRYPTION_KEY and pairwise in production', () => {
    // Deterministic 32-byte key whose standard base64 contains '+' and '/' (differs from base64url)
    const keyBytes = Buffer.from(
      Array.from({ length: 32 }, (_, i) => (i * 37 + 0xfb) & 0xff),
    );
    const hexKey = keyBytes.toString('hex');
    const b64Key = keyBytes.toString('base64');
    const b64UrlKey = keyBytes.toString('base64url');
    const b64UrlPadded = `${b64UrlKey}=`;
    expect(b64Key).toMatch(/[+/]/);
    expect(b64UrlKey).toMatch(/[-_]/);

    const distinctPhoneHex = randomBytes(32).toString('hex');
    const prodValid: Record<string, string> = {
      ...TEST_RAW_ENV_BASE,
      NODE_ENV: 'production',
      ALLOW_AUTH_MOCKS: 'false',
      JWT_SECRET: randomBytes(32).toString('base64url'),
      PHONE_ENCRYPTION_KEY: distinctPhoneHex,
      PHONE_HASH_SECRET: randomBytes(32).toString('base64url'),
      OTP_HASH_SECRET: randomBytes(32).toString('base64url'),
    };

    // Padded & unpadded base64url (incl. whitespace) vs PHONE_ENCRYPTION_KEY (prod + dev)
    expect(() =>
      loadConfig({ ...prodValid, PHONE_ENCRYPTION_KEY: hexKey, JWT_SECRET: b64UrlPadded }),
    ).toThrow(/reuse/);
    expect(() =>
      loadConfig({ ...prodValid, PHONE_ENCRYPTION_KEY: b64Key, JWT_SECRET: b64UrlPadded }),
    ).toThrow(/reuse/);
    expect(() =>
      loadConfig({ ...prodValid, PHONE_ENCRYPTION_KEY: hexKey, PHONE_HASH_SECRET: b64UrlPadded }),
    ).toThrow(/reuse/);
    expect(() =>
      loadConfig({ ...prodValid, PHONE_ENCRYPTION_KEY: hexKey, OTP_HASH_SECRET: b64UrlPadded }),
    ).toThrow(/reuse/);
    expect(() =>
      loadConfig({ ...prodValid, PHONE_ENCRYPTION_KEY: hexKey, JWT_SECRET: `  ${b64UrlPadded}  ` }),
    ).toThrow(/reuse/);
    expect(() =>
      loadConfig({
        ...TEST_RAW_ENV_BASE,
        NODE_ENV: 'development',
        PHONE_ENCRYPTION_KEY: hexKey,
        JWT_SECRET: b64UrlPadded,
      }),
    ).toThrow(/reuse/);

    // Pairwise reuse across JWT_SECRET / PHONE_HASH_SECRET / OTP_HASH_SECRET with distinct PHONE_ENCRYPTION_KEY
    const pairwiseCases: Array<Record<string, string>> = [
      { JWT_SECRET: b64UrlKey, PHONE_HASH_SECRET: b64Key },
      { JWT_SECRET: b64UrlKey, PHONE_HASH_SECRET: hexKey },
      { JWT_SECRET: b64UrlPadded, PHONE_HASH_SECRET: hexKey },
      { JWT_SECRET: b64UrlKey, OTP_HASH_SECRET: b64Key },
      { PHONE_HASH_SECRET: hexKey, OTP_HASH_SECRET: b64UrlKey },
      { PHONE_HASH_SECRET: b64Key, OTP_HASH_SECRET: b64UrlKey },
      { PHONE_HASH_SECRET: b64Key, OTP_HASH_SECRET: b64UrlPadded },
    ];
    for (const override of pairwiseCases) {
      expect(
        () => loadConfig({ ...prodValid, ...override }),
        JSON.stringify(Object.keys(override)),
      ).toThrow(/reuse/);
    }
  });

  it('ITER3-04: rate-limit canonicalizes IPv6 and IPv4-mapped IPv6 spellings into shared rate-limit buckets', async () => {
    const resolver = createClientIpResolver(true);
    const probeApp = new Hono<AppEnvContext>();
    probeApp.get('/ip', (c) => c.json({ ip: resolver(c) }));

    const resolveHeaderIp = async (xff: string) => {
      const res = await probeApp.request('/ip', { headers: { 'x-forwarded-for': xff } });
      return ((await res.json()) as { ip: string }).ip;
    };

    for (const v6 of ['2001:db8::1', '2001:0db8::1', '2001:DB8::1', '2001:db8:0:0:0:0:0:1']) {
      expect(await resolveHeaderIp(v6), v6).toBe('2001:db8::1');
    }
    for (const lo of ['::1', '0:0:0:0:0:0:0:1', '0000::1']) {
      expect(await resolveHeaderIp(lo), lo).toBe('::1');
    }
    for (const mapped of [
      '::ffff:10.95.8.8',
      '::FFFF:10.95.8.8',
      '::ffff:0a5f:0808',
      '0:0:0:0:0:ffff:10.95.8.8',
      '10.95.8.8',
    ]) {
      expect(await resolveHeaderIp(mapped), mapped).toBe('10.95.8.8');
    }
    // Zone ID does not throw and normalizes case
    expect(await resolveHeaderIp('FE80::1%ETH0')).toBe('fe80::1%eth0');

    // End-to-end rate limit check: variants share the exact same bucket and DB requestIp
    const proxyEnv = createTestEnv({ TRUST_PROXY: 'true' });
    const proxyApp = createApp({
      env: proxyEnv,
      prisma,
      smsProvider: createMockSmsProvider(proxyEnv),
      appleAuthVerifier: createMockAppleAuthVerifier(proxyEnv),
      rateLimits: { smsSendBurstMax: 2 },
    });

    const v6Variants = ['2001:db8::77', '2001:0db8::77', '2001:DB8::77', '2001:db8:0:0:0:0:0:77'];
    harness.trackedRequestIps.add('2001:db8::77');
    const v6Statuses: number[] = [];
    for (const ip of v6Variants) {
      const p = randomTestPhone();
      harness.trackedPhoneHashes.add(computePhoneHash(p, proxyEnv.phoneHashKeyBytes));
      const res = await proxyApp.request('/v1/auth/sms/send', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
        body: JSON.stringify({ phone: p }),
      });
      v6Statuses.push(res.status);
    }
    expect(v6Statuses).toEqual([200, 200, 429, 429]);

    const mappedVariants = ['::ffff:10.95.8.8', '::FFFF:10.95.8.8', '::ffff:0a5f:0808'];
    harness.trackedRequestIps.add('10.95.8.8');
    const mappedStatuses: number[] = [];
    for (const ip of mappedVariants) {
      const p = randomTestPhone();
      harness.trackedPhoneHashes.add(computePhoneHash(p, proxyEnv.phoneHashKeyBytes));
      const res = await proxyApp.request('/v1/auth/sms/send', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
        body: JSON.stringify({ phone: p }),
      });
      mappedStatuses.push(res.status);
    }
    expect(mappedStatuses).toEqual([200, 200, 429]);
  });

  it('ITER3-05: enforces exact typ JWT on expired logout token, rejects empty payload.nonce on Apple JWKS, and rejects 100-digit Content-Length', async () => {
    const { auth } = await loginViaSms(harness);
    const expiredLowerTyp = await new SignJWT({ tier: 'founding_free' })
      .setProtectedHeader({ alg: 'HS256', typ: 'jwt' })
      .setSubject(auth.user.id)
      .setIssuer(env.jwtIssuer)
      .setAudience(env.jwtAudience)
      .setIssuedAt(Math.floor(Date.now() / 1000) - 3600)
      .setExpirationTime(Math.floor(Date.now() / 1000) - 60)
      .sign(env.jwtSecretBytes);
    await expect(verifyAccessTokenForLogout(expiredLowerTyp, env)).rejects.toThrow();

    const logoutRes = await app.request('/v1/auth/logout', {
      method: 'POST',
      headers: jsonHeaders(expiredLowerTyp),
      body: JSON.stringify({ refreshToken: auth.refreshToken }),
    });
    expect(logoutRes.status).toBe(401);

    // 100-digit Content-Length -> 413 PAYLOAD_TOO_LARGE
    const hundredDigitCl = await app.request('/v1/auth/sms/send', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': '9'.repeat(100),
      },
      body: '{}',
    });
    expect(hundredDigitCl.status).toBe(413);
    expect(((await hundredDigitCl.json()) as { error: { code: string } }).error.code).toBe(
      'PAYLOAD_TOO_LARGE',
    );

    // Apple JWKS rejects empty-string payload.nonce when caller omits nonce
    const { publicKey, privateKey } = await generateKeyPair('RS256', { modulusLength: 2048 });
    const pubJwk = await exportJWK(publicKey);
    pubJwk.kid = 'test-apple-key-iter3';
    pubJwk.use = 'sig';
    pubJwk.alg = 'RS256';
    const jwksServer = createServer((req, res) => {
      if (req.url === '/auth/keys') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ keys: [pubJwk] }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => jwksServer.listen(0, '127.0.0.1', resolve));
    try {
      const addr = jwksServer.address() as AddressInfo;
      const verifier = createAppleJwksVerifier({
        appleBundleId: 'com.forgestride.app',
        appleJwksUrl: `http://127.0.0.1:${addr.port}/auth/keys`,
      });
      const emptyNonceToken = await new SignJWT({ nonce: '' })
        .setProtectedHeader({ alg: 'RS256', kid: 'test-apple-key-iter3' })
        .setIssuer('https://appleid.apple.com')
        .setAudience('com.forgestride.app')
        .setSubject('apple-sub-empty-nonce')
        .setIssuedAt()
        .setExpirationTime('10m')
        .sign(privateKey);
      await expect(verifier.verifyIdentityToken(emptyNonceToken)).rejects.toMatchObject({
        status: 401,
        code: 'INVALID_APPLE_TOKEN',
      });
    } finally {
      await new Promise<void>((resolve) => jwksServer.close(() => resolve()));
    }
  });

  it('JWT-CANONICAL-01: enforces canonical unpadded base64url across header, payload, and HS256 signature on verifyAccessToken, verifyAccessTokenForLogout, GET /v1/users/me, and POST /v1/auth/logout', async () => {
    const base64Url = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const userId = '00000000-0000-4000-8000-000000000001';
    const signHs256Raw = (headerB64: string, payloadB64: string): string => {
      const sigB64 = createHmac('sha256', env.jwtSecretBytes)
        .update(`${headerB64}.${payloadB64}`, 'utf8')
        .digest('base64url');
      return `${headerB64}.${payloadB64}.${sigB64}`;
    };

    const mutateTrailingPadBit = (segment: string, bitXor: number): string => {
      const lastChar = segment[segment.length - 1]!;
      const idx = base64Url.indexOf(lastChar);
      expect(idx).toBeGreaterThanOrEqual(0);
      return `${segment.slice(0, -1)}${base64Url[idx ^ bitXor]!}`;
    };

    // Valid token passes both verifiers
    const validToken = await signAccessToken({ id: userId, membershipTier: 'founding_free' }, env);
    await expect(verifyAccessToken(validToken, env)).resolves.toEqual({
      sub: userId,
      tier: 'founding_free',
    });
    await expect(verifyAccessTokenForLogout(validToken, env)).resolves.toEqual({
      payload: { sub: userId, tier: 'founding_free' },
      expired: false,
    });

    const [validHeader, validPayload, validSig] = validToken.split('.');
    expect(validSig).toHaveLength(43);
    const sigLastIdx = base64Url.indexOf(validSig![42]!);
    expect(sigLastIdx % 4).toBe(0);

    // Deterministically flip the 2 unused trailing padding bits on sig[42] (same decoded 32 bytes)
    for (const mask of [1, 2, 3]) {
      const nonCanonicalSig = `${validSig!.slice(0, -1)}${base64Url[sigLastIdx ^ mask]!}`;
      expect(Buffer.from(nonCanonicalSig, 'base64url').equals(Buffer.from(validSig!, 'base64url'))).toBe(true);
      const mutated = `${validHeader}.${validPayload}.${nonCanonicalSig}`;
      await expect(verifyAccessToken(mutated, env)).rejects.toThrow(/non-canonical/i);
      await expect(verifyAccessTokenForLogout(mutated, env)).rejects.toThrow(/non-canonical/i);
    }

    // Non-canonical trailing padding bits in header and payload (len % 4 === 2 and len % 4 === 3), re-signed validly
    const nowSec = Math.floor(Date.now() / 1000);
    const baseClaims = {
      sub: userId,
      tier: 'founding_free',
      iss: env.jwtIssuer,
      aud: env.jwtAudience,
      iat: nowSec,
      exp: nowSec + 900,
    };

    const headerLen3 = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT', x: '1' })).toString('base64url');
    expect(headerLen3.length % 4).toBe(3);
    const headerLen2 = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT', x: '123' })).toString('base64url');
    expect(headerLen2.length % 4).toBe(2);
    const validClaimsB64 = Buffer.from(JSON.stringify(baseClaims)).toString('base64url');

    for (const [hdr, xorMask] of [
      [headerLen3, 1],
      [headerLen2, 8],
    ] as const) {
      const mutatedHdr = mutateTrailingPadBit(hdr, xorMask);
      expect(Buffer.from(mutatedHdr, 'base64url').equals(Buffer.from(hdr, 'base64url'))).toBe(true);
      const tok = signHs256Raw(mutatedHdr, validClaimsB64);
      await expect(verifyAccessToken(tok, env)).rejects.toThrow(/non-canonical/i);
      await expect(verifyAccessTokenForLogout(tok, env)).rejects.toThrow(/non-canonical/i);
    }

    const headerCanon = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    let payloadLen2 = '';
    let payloadLen3 = '';
    for (const pad of ['', 'a', 'aa', 'aaa']) {
      const candidate = Buffer.from(JSON.stringify({ ...baseClaims, x: pad })).toString('base64url');
      if (candidate.length % 4 === 2 && !payloadLen2) payloadLen2 = candidate;
      if (candidate.length % 4 === 3 && !payloadLen3) payloadLen3 = candidate;
    }
    expect(payloadLen2.length % 4).toBe(2);
    expect(payloadLen3.length % 4).toBe(3);
    for (const [pld, xorMask] of [
      [payloadLen2, 1],
      [payloadLen3, 2],
    ] as const) {
      const mutatedPld = mutateTrailingPadBit(pld, xorMask);
      expect(Buffer.from(mutatedPld, 'base64url').equals(Buffer.from(pld, 'base64url'))).toBe(true);
      const tok = signHs256Raw(headerCanon, mutatedPld);
      await expect(verifyAccessToken(tok, env)).rejects.toThrow(/non-canonical/i);
      await expect(verifyAccessTokenForLogout(tok, env)).rejects.toThrow(/non-canonical/i);
    }

    // Reject '=' padding, wrong segment counts, and wrong-length signatures
    const malformedTokens = [
      `${validHeader}=.${validPayload}.${validSig}`,
      `${validHeader}.${validPayload}=.${validSig}`,
      `${validHeader}.${validPayload}.${validSig}=`,
      `${validHeader}.${validPayload}`,
      `${validHeader}.${validPayload}.${validSig}.extra`,
      `${validHeader}.${validPayload}.${validSig!.slice(0, 42)}`,
      `${validHeader}.${validPayload}.${validSig}A`,
      '..',
    ];
    for (const badToken of malformedTokens) {
      await expect(verifyAccessToken(badToken, env)).rejects.toThrow();
      await expect(verifyAccessTokenForLogout(badToken, env)).rejects.toThrow();
    }

    // HTTP integration: GET /v1/users/me and POST /v1/auth/logout reject idx ^ 1/2/3 with 401 without revoking refresh token
    const { auth } = await loginViaSms(harness);
    const httpParts = auth.accessToken.split('.');
    const httpSig = httpParts[2]!;
    const httpLastIdx = base64Url.indexOf(httpSig[42]!);
    expect(httpLastIdx % 4).toBe(0);

    for (const mask of [1, 2, 3]) {
      const mutatedJwt = `${httpParts[0]}.${httpParts[1]}.${httpSig.slice(0, -1)}${base64Url[httpLastIdx ^ mask]!}`;
      const meRes = await app.request('/v1/users/me', {
        method: 'GET',
        headers: authHeader(mutatedJwt),
      });
      expect(meRes.status).toBe(401);

      const logoutRes = await app.request('/v1/auth/logout', {
        method: 'POST',
        headers: jsonHeaders(mutatedJwt),
        body: JSON.stringify({ refreshToken: auth.refreshToken }),
      });
      expect(logoutRes.status).toBe(401);
    }

    const okMeRes = await app.request('/v1/users/me', {
      method: 'GET',
      headers: authHeader(auth.accessToken),
    });
    expect(okMeRes.status).toBe(200);
  });
});
