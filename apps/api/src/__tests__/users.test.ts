import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { DeleteUserResponseSchema, UserProfileSchema } from '@forgestride/shared-types';
import { authHeader, createTestHarness, jsonHeaders, loginViaSms } from './helpers';

describe('Matrix D — Users Profile CRUD & Soft Delete', () => {
  const harness = createTestHarness({ envOverrides: { MOCK_OTP_CODE: '123456' } });
  const { app, prisma } = harness;

  afterEach(async () => {
    await harness.resetTrackers();
  });

  afterAll(async () => {
    await harness.dispose();
  });

  it('USR-01: GET /v1/users/me requires auth and omits sensitive PII internals', async () => {
    expect((await app.request('/v1/users/me')).status).toBe(401);

    const { auth } = await loginViaSms(harness);
    const res = await app.request('/v1/users/me', { headers: authHeader(auth.accessToken) });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const raw = await res.text();
    expect(raw).not.toContain('phoneHash');
    expect(raw).not.toContain('phoneEncrypted');
    expect(raw).not.toContain('appleSub');
    const profile = UserProfileSchema.parse(JSON.parse(raw));
    expect(profile.id).toBe(auth.user.id);
  });

  it('USR-02: PATCH /v1/users/me updates fields, stores avatarUrl verbatim (no SSRF fetch), and rejects unknown keys', async () => {
    const { auth } = await loginViaSms(harness);
    const patchRes = await app.request('/v1/users/me', {
      method: 'PATCH',
      headers: jsonHeaders(auth.accessToken),
      body: JSON.stringify({
        nickname: 'Updated Athlete',
        sex: 'male',
        birthYear: 1995,
        heightCm: 180.5,
        currentWeightKg: 76.2,
        proteinTargetGPerKg: 2.0,
        timezone: 'Asia/Shanghai',
        healthkitWriteEnabled: true,
        themeMode: 'light',
        watermarkDefault: false,
        avatarUrl: 'https://example.invalid/unreachable-avatar.png',
      }),
    });
    expect(patchRes.status).toBe(200);
    const updated = UserProfileSchema.parse(await patchRes.json());
    expect(updated.heightCm).toBe(180.5);
    expect(updated.currentWeightKg).toBe(76.2);
    expect(updated.proteinTargetGPerKg).toBe(2);
    expect(updated.themeMode).toBe('light');
    expect(updated.healthkitWriteEnabled).toBe(true);
    expect(updated.watermarkDefault).toBe(false);
    expect(updated.avatarUrl).toBe('https://example.invalid/unreachable-avatar.png');

    // Empty PATCH returns 200 cleanly
    const emptyPatch = await app.request('/v1/users/me', {
      method: 'PATCH',
      headers: jsonHeaders(auth.accessToken),
      body: '{}',
    });
    expect(emptyPatch.status).toBe(200);

    // strictObject blocks membershipTier / deletedAt
    const illegal = await app.request('/v1/users/me', {
      method: 'PATCH',
      headers: jsonHeaders(auth.accessToken),
      body: JSON.stringify({ membershipTier: 'pro' }),
    });
    expect(illegal.status).toBe(400);
  });

  it('USR-03: PATCH /v1/users/me enforces merged hrMax > hrRest and valid IANA timezone', async () => {
    const { auth } = await loginViaSms(harness);
    expect(
      (
        await app.request('/v1/users/me', {
          method: 'PATCH',
          headers: jsonHeaders(auth.accessToken),
          body: JSON.stringify({ hrMax: 120 }),
        })
      ).status,
    ).toBe(200);

    // DB hrMax is now 120 -> patching hrRest=120 alone must fail 400
    expect(
      (
        await app.request('/v1/users/me', {
          method: 'PATCH',
          headers: jsonHeaders(auth.accessToken),
          body: JSON.stringify({ hrRest: 120 }),
        })
      ).status,
    ).toBe(400);

    // Invalid timezone rejected
    expect(
      (
        await app.request('/v1/users/me', {
          method: 'PATCH',
          headers: jsonHeaders(auth.accessToken),
          body: JSON.stringify({ timezone: 'Mars/Olympus' }),
        })
      ).status,
    ).toBe(400);
  });

  it('USR-04: DELETE /v1/users/me soft-deletes, revokes tokens, invalidates unexpired JWT, and blocks re-login', async () => {
    const { phone, auth } = await loginViaSms(harness);
    const delRes = await app.request('/v1/users/me', {
      method: 'DELETE',
      headers: authHeader(auth.accessToken),
    });
    expect(delRes.status).toBe(200);
    const delBody = DeleteUserResponseSchema.parse(await delRes.json());
    expect(delBody.deleted).toBe(true);

    const row = await prisma.user.findUniqueOrThrow({ where: { id: auth.user.id } });
    expect(row.deletedAt).not.toBeNull();
    expect(
      await prisma.authRefreshToken.count({ where: { userId: auth.user.id, revokedAt: null } }),
    ).toBe(0);

    // Unexpired access token immediately rejected 401
    for (const path of ['/v1/users/me', '/v1/exercises', '/v1/templates']) {
      expect((await app.request(path, { headers: authHeader(auth.accessToken) })).status).toBe(401);
    }

    // Refresh token rejected 401
    expect(
      (
        await app.request('/v1/auth/refresh', {
          method: 'POST',
          headers: jsonHeaders(),
          body: JSON.stringify({ refreshToken: auth.refreshToken }),
        })
      ).status,
    ).toBe(401);

    // Re-login via same phone returns 403 ACCOUNT_DELETED
    harness.clock.offsetMs += 65_000;
    await app.request('/v1/auth/sms/send', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({ phone }),
    });
    const reVerify = await app.request('/v1/auth/sms/verify', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({ phone, code: '123456' }),
    });
    expect(reVerify.status).toBe(403);
  });
});
