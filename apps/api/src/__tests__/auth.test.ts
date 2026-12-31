import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { AuthTokenResponseSchema } from '@forgestride/shared-types';
import { computePhoneHash, decryptPhone } from '../lib/crypto';
import {
  authHeader,
  createTestHarness,
  jsonHeaders,
  loginViaSms,
  randomTestIp,
  randomTestPhone,
} from './helpers';

describe('Matrix C — Auth (SMS OTP, Apple Sign-In, Refresh Rotation & Logout)', () => {
  const harness = createTestHarness({
    envOverrides: { MOCK_OTP_CODE: '654321' },
  });
  const { app, prisma, env } = harness;

  afterEach(async () => {
    await harness.resetTrackers();
  });

  afterAll(async () => {
    await harness.dispose();
  });

  it('AU-01: SMS send stores only hashed phone/code (distinct per challenge even with fixed mock OTP) and leaks zero secrets', async () => {
    const phone = randomTestPhone();
    const phoneHash = computePhoneHash(phone, env.phoneHashKeyBytes);
    harness.trackedPhoneHashes.add(phoneHash);
    harness.ipState.current = randomTestIp();

    const r1 = await app.request('/v1/auth/sms/send', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({ phone }),
    });
    expect(r1.status).toBe(200);
    const rawBody1 = await r1.text();
    expect(rawBody1).not.toContain('654321');
    expect(rawBody1).not.toContain(phone);
    expect(JSON.parse(rawBody1)).toEqual({ sent: true, cooldownSec: 60, expiresInSec: 300 });

    const otp1 = await prisma.smsOtpCode.findFirstOrThrow({
      where: { phoneHash },
      orderBy: { createdAt: 'desc' },
    });
    expect(otp1.phoneHash).toBe(phoneHash);
    expect(otp1.codeHash).not.toBe('654321');
    expect(otp1.attempts).toBe(0);
    expect(otp1.consumedAt).toBeNull();

    // Advance past cooldown and send again -> distinct salted codeHash
    harness.clock.offsetMs += 65_000;
    const r2 = await app.request('/v1/auth/sms/send', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({ phone }),
    });
    expect(r2.status).toBe(200);
    const otp2 = await prisma.smsOtpCode.findFirstOrThrow({
      where: { phoneHash, id: { not: otp1.id } },
    });
    expect(otp2.codeHash).not.toBe(otp1.codeHash);
  });

  it('AU-02: SMS send enforces 60s cooldown and advisory lock under 5 parallel sends', async () => {
    const phone = randomTestPhone();
    harness.trackedPhoneHashes.add(computePhoneHash(phone, env.phoneHashKeyBytes));
    harness.ipState.current = randomTestIp();

    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        app.request('/v1/auth/sms/send', {
          method: 'POST',
          headers: jsonHeaders(),
          body: JSON.stringify({ phone }),
        }),
      ),
    );
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([200, 429, 429, 429, 429]);

    const cooldownRes = results.find((r) => r.status === 429);
    expect(Number(cooldownRes?.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
  });

  it('AU-03: SMS hourly phone cap (5) and IP cap (20) hold even with spoofed X-Forwarded-For', async () => {
    const phone = randomTestPhone();
    const phoneHash = computePhoneHash(phone, env.phoneHashKeyBytes);
    harness.trackedPhoneHashes.add(phoneHash);
    harness.ipState.current = randomTestIp();

    for (let i = 0; i < 5; i += 1) {
      const res = await app.request('/v1/auth/sms/send', {
        method: 'POST',
        headers: {
          ...jsonHeaders(),
          'x-forwarded-for': `203.0.113.${i + 1}`,
        },
        body: JSON.stringify({ phone }),
      });
      expect(res.status).toBe(200);
      await prisma.smsOtpCode.updateMany({
        where: { phoneHash },
        data: { createdAt: new Date(Date.now() - 120_000) },
      });
    }

    const sixth = await app.request('/v1/auth/sms/send', {
      method: 'POST',
      headers: {
        ...jsonHeaders(),
        'x-forwarded-for': '198.51.100.99',
      },
      body: JSON.stringify({ phone }),
    });
    expect(sixth.status).toBe(429);

    // Separate harness with high IP in-memory burst max to exercise DB-backed IP cap (20/h)
    const capHarness = createTestHarness({
      rateLimits: { smsSendBurstMax: 100, smsSendHourlyMax: 100 },
    });
    try {
      const sharedIp = randomTestIp();
      capHarness.ipState.current = sharedIp;
      for (let i = 0; i < 20; i += 1) {
        const p = randomTestPhone();
        capHarness.trackedPhoneHashes.add(computePhoneHash(p, capHarness.env.phoneHashKeyBytes));
        const res = await capHarness.app.request('/v1/auth/sms/send', {
          method: 'POST',
          headers: jsonHeaders(),
          body: JSON.stringify({ phone: p }),
        });
        expect(res.status).toBe(200);
      }
      const p21 = randomTestPhone();
      capHarness.trackedPhoneHashes.add(computePhoneHash(p21, capHarness.env.phoneHashKeyBytes));
      const res21 = await capHarness.app.request('/v1/auth/sms/send', {
        method: 'POST',
        headers: jsonHeaders(),
        body: JSON.stringify({ phone: p21 }),
      });
      expect(res21.status).toBe(429);
    } finally {
      await capHarness.dispose();
    }
  });

  it('AU-04: SMS verify locks after 5 wrong attempts (committed!), including under parallel brute-force', async () => {
    const phone = randomTestPhone();
    const phoneHash = computePhoneHash(phone, env.phoneHashKeyBytes);
    harness.trackedPhoneHashes.add(phoneHash);
    harness.ipState.current = randomTestIp();

    expect(
      (
        await app.request('/v1/auth/sms/send', {
          method: 'POST',
          headers: jsonHeaders(),
          body: JSON.stringify({ phone }),
        })
      ).status,
    ).toBe(200);

    for (let i = 1; i <= 4; i += 1) {
      const res = await app.request('/v1/auth/sms/verify', {
        method: 'POST',
        headers: jsonHeaders(),
        body: JSON.stringify({ phone, code: '000000' }),
      });
      expect(res.status).toBe(401);
      const row = await prisma.smsOtpCode.findFirstOrThrow({ where: { phoneHash } });
      expect(row.attempts).toBe(i);
    }

    const fifth = await app.request('/v1/auth/sms/verify', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({ phone, code: '000000' }),
    });
    expect(fifth.status).toBe(429);
    const lockedRow = await prisma.smsOtpCode.findFirstOrThrow({ where: { phoneHash } });
    expect(lockedRow.attempts).toBe(5);

    // 6th attempt with the CORRECT code still rejected 429
    const afterLock = await app.request('/v1/auth/sms/verify', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({ phone, code: '654321' }),
    });
    expect(afterLock.status).toBe(429);

    // Concurrent race test: 10 parallel wrong verifies -> attempts never exceeds 5
    const phone2 = randomTestPhone();
    const phoneHash2 = computePhoneHash(phone2, env.phoneHashKeyBytes);
    harness.trackedPhoneHashes.add(phoneHash2);
    harness.ipState.current = randomTestIp();
    await app.request('/v1/auth/sms/send', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({ phone: phone2 }),
    });
    await Promise.all(
      Array.from({ length: 10 }, () =>
        app.request('/v1/auth/sms/verify', {
          method: 'POST',
          headers: jsonHeaders(),
          body: JSON.stringify({ phone: phone2, code: '999999' }),
        }),
      ),
    );
    const raceRow = await prisma.smsOtpCode.findFirstOrThrow({ where: { phoneHash: phoneHash2 } });
    expect(raceRow.attempts).toBe(5);
  });

  it('AU-05: SMS verify rejects expired and replayed codes', async () => {
    const phone = randomTestPhone();
    const phoneHash = computePhoneHash(phone, env.phoneHashKeyBytes);
    harness.trackedPhoneHashes.add(phoneHash);
    harness.ipState.current = randomTestIp();

    await app.request('/v1/auth/sms/send', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({ phone }),
    });
    await prisma.smsOtpCode.updateMany({
      where: { phoneHash },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const expRes = await app.request('/v1/auth/sms/verify', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({ phone, code: '654321' }),
    });
    expect(expRes.status).toBe(401);

    // Replayed code after valid login
    const { phone: p2 } = await loginViaSms(harness);
    const replay = await app.request('/v1/auth/sms/verify', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({ phone: p2, code: '654321' }),
    });
    expect(replay.status).toBe(401);
  });

  it('AU-06 & AU-07: SMS verify creates founding_free user + ledger once with encrypted PII, then returning isNewUser=false', async () => {
    const phone = randomTestPhone();
    const { auth: first } = await loginViaSms(harness, phone, '铁人测试');
    expect(first.isNewUser).toBe(true);
    expect(first.expiresInSec).toBe(900);
    expect(first.user.membershipTier).toBe('founding_free');
    expect(first.user.phoneMasked).toMatch(/^\+86 139\*{4}\d{4}$/);
    expect(JSON.stringify(first)).not.toContain(phone);

    const dbUser = await prisma.user.findUniqueOrThrow({ where: { id: first.user.id } });
    expect(dbUser.phoneEncrypted?.startsWith('v1:')).toBe(true);
    expect(decryptPhone(dbUser.phoneEncrypted as string, env.phoneEncryptionKeyBytes)).toBe(phone);

    const ledger1 = await prisma.entitlementLedger.findMany({ where: { userId: first.user.id } });
    expect(ledger1).toHaveLength(1);
    expect(ledger1[0]?.provider).toBe('founding_grant');
    expect(ledger1[0]?.externalTxId).toBe(`founding:${first.user.id}`);

    // Returning user login
    harness.clock.offsetMs += 65_000;
    const { auth: second } = await loginViaSms(harness, phone);
    expect(second.isNewUser).toBe(false);
    expect(second.user.id).toBe(first.user.id);
    const ledger2 = await prisma.entitlementLedger.findMany({ where: { userId: first.user.id } });
    expect(ledger2).toHaveLength(1);
  });

  it('AU-08: Apple Sign-In signup, returning login, invalid token 401, binding & 409 conflict', async () => {
    const sub1 = `sub-${Date.now()}-1`;
    const r1 = await app.request('/v1/auth/apple', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({ identityToken: `mock-apple:${sub1}`, nickname: 'AppleUser' }),
    });
    expect(r1.status).toBe(200);
    const auth1 = AuthTokenResponseSchema.parse(await r1.json());
    harness.trackedUserIds.add(auth1.user.id);
    expect(auth1.isNewUser).toBe(true);
    expect(auth1.user.appleLinked).toBe(true);
    expect(auth1.user.phoneMasked).toBeNull();
    expect(auth1.user.membershipTier).toBe('founding_free');

    const r2 = await app.request('/v1/auth/apple', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({ identityToken: `mock-apple:${sub1}` }),
    });
    expect(r2.status).toBe(200);
    expect(((await r2.json()) as { isNewUser: boolean }).isNewUser).toBe(false);

    const bad = await app.request('/v1/auth/apple', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({ identityToken: 'invalid-token' }),
    });
    expect(bad.status).toBe(401);

    // Bind new Apple sub to SMS user
    const { auth: smsUser } = await loginViaSms(harness);
    const sub2 = `sub-${Date.now()}-2`;
    const bindOk = await app.request('/v1/auth/apple', {
      method: 'POST',
      headers: jsonHeaders(smsUser.accessToken),
      body: JSON.stringify({ identityToken: `mock-apple:${sub2}` }),
    });
    expect(bindOk.status).toBe(200);
    expect(AuthTokenResponseSchema.parse(await bindOk.json()).user.appleLinked).toBe(true);

    // Attempting to bind sub1 (already owned by auth1) to smsUser -> 409
    const bindConflict = await app.request('/v1/auth/apple', {
      method: 'POST',
      headers: jsonHeaders(smsUser.accessToken),
      body: JSON.stringify({ identityToken: `mock-apple:${sub1}` }),
    });
    expect(bindConflict.status).toBe(409);
  });

  it('AU-09, AU-10 & AU-11: refresh sliding rotation, reuse family revocation, concurrent race & expiry', async () => {
    const { auth } = await loginViaSms(harness);
    const r1 = auth.refreshToken;

    const rotRes = await app.request('/v1/auth/refresh', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({ refreshToken: r1 }),
    });
    expect(rotRes.status).toBe(200);
    const rotated = AuthTokenResponseSchema.parse(await rotRes.json());
    expect(rotated.isNewUser).toBe(false);
    expect(rotated.refreshToken).not.toBe(r1);
    const r2 = rotated.refreshToken;

    const rows = await prisma.authRefreshToken.findMany({ where: { userId: auth.user.id } });
    expect(rows).toHaveLength(2);
    expect(rows[0]?.familyId).toBe(rows[1]?.familyId);
    expect(rows.filter((r) => r.revokedAt !== null)).toHaveLength(1);

    // Reuse attack: replay R1 -> 401 and revokes R2 too!
    const reuseRes = await app.request('/v1/auth/refresh', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({ refreshToken: r1 }),
    });
    expect(reuseRes.status).toBe(401);
    const r2AfterReuse = await app.request('/v1/auth/refresh', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({ refreshToken: r2 }),
    });
    expect(r2AfterReuse.status).toBe(401);

    // Concurrent race on fresh login token
    const { auth: fresh } = await loginViaSms(harness);
    const race = await Promise.all([
      app.request('/v1/auth/refresh', {
        method: 'POST',
        headers: jsonHeaders(),
        body: JSON.stringify({ refreshToken: fresh.refreshToken }),
      }),
      app.request('/v1/auth/refresh', {
        method: 'POST',
        headers: jsonHeaders(),
        body: JSON.stringify({ refreshToken: fresh.refreshToken }),
      }),
    ]);
    const raceStatuses = race.map((r) => r.status).sort();
    expect(raceStatuses).toEqual([200, 401]);

    // Expired refresh token
    const { auth: expAuth } = await loginViaSms(harness);
    await prisma.authRefreshToken.updateMany({
      where: { userId: expAuth.user.id },
      data: { expiresAt: new Date(Date.now() - 10_000) },
    });
    const expRes = await app.request('/v1/auth/refresh', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({ refreshToken: expAuth.refreshToken }),
    });
    expect(expRes.status).toBe(401);
  });

  it('AU-12: logout handles empty body, single-device revocation, idempotency, and allDevices Bearer requirement', async () => {
    const { auth: dev1 } = await loginViaSms(harness);
    // Empty body safe 204
    const emptyRes = await app.request('/v1/auth/logout', { method: 'POST' });
    expect(emptyRes.status).toBe(204);

    // allDevices without Bearer -> 401
    const unauthAll = await app.request('/v1/auth/logout', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({ allDevices: true }),
    });
    expect(unauthAll.status).toBe(401);

    // Single device logout with no Bearer (works even if access token expired!)
    const single = await app.request('/v1/auth/logout', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({ refreshToken: dev1.refreshToken }),
    });
    expect(single.status).toBe(204);

    // Repeating logout is idempotent
    const repeat = await app.request('/v1/auth/logout', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({ refreshToken: dev1.refreshToken }),
    });
    expect(repeat.status).toBe(204);

    // Revoked token cannot refresh
    expect(
      (
        await app.request('/v1/auth/refresh', {
          method: 'POST',
          headers: jsonHeaders(),
          body: JSON.stringify({ refreshToken: dev1.refreshToken }),
        })
      ).status,
    ).toBe(401);

    // allDevices with Bearer revokes every active family
    const { phone, auth: s1 } = await loginViaSms(harness);
    harness.clock.offsetMs += 65_000;
    const { auth: s2 } = await loginViaSms(harness, phone);
    const allRes = await app.request('/v1/auth/logout', {
      method: 'POST',
      headers: jsonHeaders(s1.accessToken),
      body: JSON.stringify({ allDevices: true }),
    });
    expect(allRes.status).toBe(204);
    const activeCount = await prisma.authRefreshToken.count({
      where: { userId: s1.user.id, revokedAt: null },
    });
    expect(activeCount).toBe(0);
    expect(
      (
        await app.request('/v1/auth/refresh', {
          method: 'POST',
          headers: jsonHeaders(s2.accessToken),
          body: JSON.stringify({ refreshToken: s2.refreshToken }),
        })
      ).status,
    ).toBe(401);
  });
});
