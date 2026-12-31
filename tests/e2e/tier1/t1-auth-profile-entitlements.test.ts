import { describe, expect, it } from 'vitest';
import {
  AuthTokenResponseSchema,
  DeleteUserResponseSchema,
  FEATURE_KEYS,
  HealthResponseSchema,
  MEMBERSHIP_TIERS,
  UserPhysiologyProfileSchema,
  UserProfileSchema,
  canAccessFeature,
} from '@forgestride/shared-types';
import {
  apiRequest,
  assertRequestId,
  assertSchema,
  expectErrorEnvelope,
  isJsonMediaType,
} from '../helpers/api-client';
import {
  assertValidHs256Jwt,
  buildRevokedRouteChecks,
  decodeJwtPayload,
  deleteCurrentUser,
  encodeBase64UrlJson,
  getMockOtpCode,
  loginWithAppleMock,
  loginWithSmsMock,
  logoutSession,
  makeUniqueCnPhone,
  refreshSession,
  requestSmsOtp,
  verifySmsOtp,
} from '../helpers/auth';
import { loadSharedTypes, requirePublicValue } from '../helpers/public-exports';
import {
  listFilesRecursive,
  readRepoFileByAbsPath,
  readRepoText,
  repoFileExists,
  repoPath,
  stripCodeComments,
} from '../helpers/repo-paths';
import { EXPECTED_FEATURE_KEYS, EXPECTED_FREE_TIER_LIMITS } from '../helpers/test-data';

describe('Tier 1 — Auth, Profile, Onboarding & Entitlements (F-01..F-06, F-62, F-64)', () => {
  it('[F-01] Sign in with Apple creates new founding_free user and recognizes returning apple_sub', async () => {
    const mockToken = process.env.E2E_MOCK_APPLE_TOKEN ?? `mock-apple:${crypto.randomUUID()}`;
    const first = await loginWithAppleMock(mockToken, '铁步内测官');
    expect(first.status).toBe(200);
    assertRequestId(first, 'POST /v1/auth/apple (first)');
    const firstData = assertSchema(
      AuthTokenResponseSchema,
      first.data,
      'POST /v1/auth/apple (first)'
    );
    expect(firstData.isNewUser).toBe(true);
    expect(firstData.user.membershipTier).toBe('founding_free');
    expect(firstData.user.appleLinked).toBe(true);
    expect(firstData.expiresInSec).toBe(900);

    const { payload: claims } = assertValidHs256Jwt(firstData.accessToken, 900);
    expect(claims.sub).toBe(firstData.user.id);
    expect(claims.tier).toBe('founding_free');

    const second = await loginWithAppleMock(mockToken);
    expect(second.status).toBe(200);
    assertRequestId(second, 'POST /v1/auth/apple (returning)');
    const secondData = assertSchema(
      AuthTokenResponseSchema,
      second.data,
      'POST /v1/auth/apple (returning)'
    );
    expect(secondData.isNewUser).toBe(false);
    expect(secondData.user.id).toBe(firstData.user.id);
  });

  it('[F-02] SMS OTP send accepts valid CN E.164 phone, returns JSON without OTP/hash leak, and echoes request id', async () => {
    const phone = makeUniqueCnPhone(20001);
    const res = await requestSmsOtp(phone);
    expect(res.status).toBe(200);
    assertRequestId(res, 'POST /v1/auth/sms/send');
    expect(isJsonMediaType(res.headers.get('content-type') ?? '')).toBe(true);
    expect(res.data).not.toBeNull();
    expect(typeof res.data).toBe('object');
    expect(Array.isArray(res.data)).toBe(false);
    expect(Object.keys(res.data).length).toBeGreaterThan(0);
    expect('code' in res.data).toBe(false);
    expect('phoneHash' in res.data).toBe(false);
    expect('phoneEncrypted' in res.data).toBe(false);
    expect(res.rawText).not.toContain(phone);
    expect(res.rawText).not.toContain(getMockOtpCode());
  });

  it('[F-03] SMS OTP verify creates masked phone user, returns HS256 15m JWT pair, rejects tampered sig, and enforces cooldown', async () => {
    const phone = makeUniqueCnPhone(30001);
    const sendRes = await requestSmsOtp(phone);
    expect(sendRes.status).toBe(200);
    assertRequestId(sendRes, 'POST /v1/auth/sms/send');

    const verifyFirst = await verifySmsOtp(phone, getMockOtpCode());
    expect(verifyFirst.status).toBe(200);
    assertRequestId(verifyFirst, 'POST /v1/auth/sms/verify');
    const authData = assertSchema(
      AuthTokenResponseSchema,
      verifyFirst.data,
      'POST /v1/auth/sms/verify'
    );
    expect(authData.isNewUser).toBe(true);
    expect(authData.user.membershipTier).toBe('founding_free');
    expect(authData.expiresInSec).toBe(900);
    const expectedLast4 = phone.slice(-4);
    expect(authData.user.phoneMasked).toMatch(
      new RegExp(`^\\+86\\s?\\d{3}\\*{4}${expectedLast4}$`)
    );
    expect(verifyFirst.rawText).not.toContain(phone);

    const { payload: claims } = assertValidHs256Jwt(authData.accessToken, 900);
    expect(claims.sub).toBe(authData.user.id);
    expect(claims.tier).toBe('founding_free');

    // Tampered JWT signature (flip sig[0], which always modifies 6 real signature bits) must return 401
    const jwtParts = authData.accessToken.split('.');
    const sig = jwtParts[2]!;
    const flippedFirstChar = sig[0] === 'A' ? 'B' : 'A';
    const tamperedSigJwt = `${jwtParts[0]}.${jwtParts[1]}.${flippedFirstChar}${sig.slice(1)}`;
    const tamperedRes = await apiRequest('GET', '/v1/users/me', { token: tamperedSigJwt });
    expectErrorEnvelope(tamperedRes, 401, 'GET /v1/users/me with tampered JWT signature');

    // Non-canonical trailing padding bit in 43rd HS256 base64url char (same decoded 32 bytes) must return 401
    const base64UrlAlphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const lastIdx = base64UrlAlphabet.indexOf(sig[42]!);
    expect(lastIdx).toBeGreaterThanOrEqual(0);
    expect(lastIdx % 4).toBe(0);
    const nonCanonicalSigJwt = `${jwtParts[0]}.${jwtParts[1]}.${sig.slice(0, -1)}${base64UrlAlphabet[lastIdx ^ 1]!}`;
    const nonCanonicalMeRes = await apiRequest('GET', '/v1/users/me', { token: nonCanonicalSigJwt });
    expectErrorEnvelope(nonCanonicalMeRes, 401, 'GET /v1/users/me with non-canonical JWT signature');
    const nonCanonicalLogoutRes = await apiRequest('POST', '/v1/auth/logout', {
      token: nonCanonicalSigJwt,
      body: { refreshToken: authData.refreshToken },
    });
    expectErrorEnvelope(nonCanonicalLogoutRes, 401, 'POST /v1/auth/logout with non-canonical JWT signature');

    // Tampered JWT payload claim with UNCHANGED original signature must also return 401
    const forgedPayload = { ...decodeJwtPayload(authData.accessToken), tier: 'pro' };
    const tamperedPayloadJwt = `${jwtParts[0]}.${encodeBase64UrlJson(forgedPayload)}.${sig}`;
    const tamperedPayloadRes = await apiRequest('GET', '/v1/users/me', { token: tamperedPayloadJwt });
    expectErrorEnvelope(tamperedPayloadRes, 401, 'GET /v1/users/me with tampered JWT payload claim');

    // Note: immediate returning SMS login is intentionally rate-limited by the 60s send cooldown
    // (returning-user isNewUser=false is verified via Apple Sign-In in [F-01]).
    const cooldownRes = await requestSmsOtp(phone);
    expectErrorEnvelope(cooldownRes, 429, 'POST /v1/auth/sms/send within 60s cooldown');
  });

  it('[F-04] Refresh token rotates with 30-day sliding window and logout revokes active session', async () => {
    const { session } = await loginWithSmsMock(makeUniqueCnPhone(40001));
    const rotated = await refreshSession(session.refreshToken);
    expect(rotated.status).toBe(200);
    assertRequestId(rotated, 'POST /v1/auth/refresh');
    expect(typeof rotated.data.accessToken).toBe('string');
    expect(typeof rotated.data.refreshToken).toBe('string');
    expect(rotated.data.refreshToken).not.toBe(session.refreshToken);
    assertValidHs256Jwt(rotated.data.accessToken, 900);
    // Optionality matches M1 contract: packages/shared-types/src/api.ts:193-246 omits both
    // a standalone RefreshResponseSchema and a refreshExpiresAt field.
    if (rotated.data.expiresInSec !== undefined) {
      expect(rotated.data.expiresInSec).toBe(900);
    }
    if (rotated.data.user !== undefined) {
      assertSchema(UserProfileSchema, rotated.data.user, 'POST /v1/auth/refresh user');
    }
    if (rotated.data.refreshExpiresAt !== undefined) {
      const ttlDays = (Date.parse(rotated.data.refreshExpiresAt) - Date.now()) / 86_400_000;
      expect(ttlDays).toBeGreaterThan(29);
      expect(ttlDays).toBeLessThanOrEqual(31);
    }

    const logoutRes = await logoutSession(rotated.data.refreshToken, rotated.data.accessToken);
    expect([200, 204]).toContain(logoutRes.status);
    assertRequestId(logoutRes, 'POST /v1/auth/logout');

    const afterLogout = await refreshSession(rotated.data.refreshToken);
    expectErrorEnvelope(afterLogout, 401, 'POST /v1/auth/refresh after logout');

    const replayOld = await refreshSession(session.refreshToken);
    expectErrorEnvelope(replayOld, 401, 'POST /v1/auth/refresh replaying rotated token');
  });

  it('[F-05] Onboarding physiology schema validates realistic profiles and PATCH /v1/users/me persists all fields', async () => {
    const valid = UserPhysiologyProfileSchema.safeParse({
      sex: 'male',
      bodyweightKg: 75,
      hrRest: 58,
      hrMax: 192,
      thresholdPaceSecPerKm: 285,
      proteinTargetGPerKg: 1.8,
    });
    expect(valid.success).toBe(true);

    // Check onboarding screen exists with non-comment medical disclaimer text
    expect(repoFileExists('apps', 'mobile', 'app', 'onboarding.tsx')).toBe(true);
    const onboardingSrc = stripCodeComments(
      readRepoText('apps', 'mobile', 'app', 'onboarding.tsx'),
      'onboarding.tsx'
    );
    expect(onboardingSrc).toMatch(/不构成医疗|非医疗|训练参考/);

    const { session } = await loginWithSmsMock(makeUniqueCnPhone(50001));
    const patchPayload = {
      nickname: '上海双修选手',
      sex: 'male' as const,
      birthYear: 1994,
      heightCm: 178,
      currentWeightKg: 75,
      hrRest: 58,
      hrMax: 192,
      thresholdPaceSecPerKm: 285,
      proteinTargetGPerKg: 1.8,
    };
    const patchRes = await apiRequest<Record<string, unknown>>('PATCH', '/v1/users/me', {
      token: session.accessToken,
      body: patchPayload,
    });
    expect(patchRes.status).toBe(200);
    assertRequestId(patchRes, 'PATCH /v1/users/me');
    assertSchema(UserProfileSchema, patchRes.data, 'PATCH /v1/users/me');

    // Verify persistence via a fresh GET /v1/users/me
    const getRes = await apiRequest<Record<string, unknown>>('GET', '/v1/users/me', {
      token: session.accessToken,
    });
    expect(getRes.status).toBe(200);
    assertRequestId(getRes, 'GET /v1/users/me');
    const persisted = assertSchema(UserProfileSchema, getRes.data, 'GET /v1/users/me');
    expect(persisted.nickname).toBe(patchPayload.nickname);
    expect(persisted.sex).toBe(patchPayload.sex);
    expect(persisted.birthYear).toBe(patchPayload.birthYear);
    expect(persisted.heightCm).toBe(patchPayload.heightCm);
    expect(persisted.currentWeightKg).toBe(patchPayload.currentWeightKg);
    expect(persisted.hrRest).toBe(patchPayload.hrRest);
    expect(persisted.hrMax).toBe(patchPayload.hrMax);
    expect(persisted.thresholdPaceSecPerKm).toBe(patchPayload.thresholdPaceSecPerKm);
    expect(persisted.proteinTargetGPerKg).toBe(patchPayload.proteinTargetGPerKg);
  });

  it('[F-06] Onboarding HealthKit adapter exists with isAvailable, requestPermissions, queryIncrementalChanges, and exportStrengthWorkout', () => {
    const serviceFiles = listFilesRecursive(repoPath('apps', 'mobile', 'src', 'services'));
    const hkFile = serviceFiles.find((f) => f.toLowerCase().includes('healthkit'));
    expect(hkFile, 'Missing apps/mobile/src/services/*healthkit* adapter (pending M5)').toBeTruthy();
    const hkSrc = stripCodeComments(readRepoFileByAbsPath(hkFile!), hkFile!);
    for (const method of [
      'isAvailable',
      'requestPermissions',
      'queryIncrementalChanges',
      'exportStrengthWorkout',
    ]) {
      expect(hkSrc, `HealthKit adapter missing method "${method}"`).toContain(method);
    }

    const onboardingExists = repoFileExists('apps', 'mobile', 'app', 'onboarding.tsx');
    expect(onboardingExists, 'Missing apps/mobile/app/onboarding.tsx (pending M5)').toBe(true);
    const onboardingSrc = stripCodeComments(
      readRepoText('apps', 'mobile', 'app', 'onboarding.tsx'),
      'onboarding.tsx'
    );
    expect(onboardingSrc).toMatch(/跳过|Skip|稍后/);
  });

  it('[F-62] FEATURE_KEYS has exact 11 keys, canAccessFeature enforces tiers, and FREE_TIER_LIMITS matches locked spec', async () => {
    expect([...MEMBERSHIP_TIERS]).toEqual(['founding_free', 'free', 'pro']);
    expect([...FEATURE_KEYS]).toEqual([...EXPECTED_FEATURE_KEYS]);

    for (const key of EXPECTED_FEATURE_KEYS) {
      expect(canAccessFeature('founding_free', key)).toBe(true);
      expect(canAccessFeature('pro', key)).toBe(true);
      expect(canAccessFeature('free', key)).toBe(false);
    }

    const shared = await loadSharedTypes();
    const freeTierLimits = requirePublicValue<Record<string, unknown>>(
      shared,
      '@forgestride/shared-types',
      'FREE_TIER_LIMITS'
    );
    expect(freeTierLimits).toEqual(EXPECTED_FREE_TIER_LIMITS);
  });

  it('[F-62] GET/PATCH /v1/users/me persists preferences and never leaks raw phone', async () => {
    const { phone, session } = await loginWithSmsMock(makeUniqueCnPhone(62001));
    const patchRes = await apiRequest<Record<string, unknown>>('PATCH', '/v1/users/me', {
      token: session.accessToken,
      body: {
        themeMode: 'light',
        watermarkDefault: false,
        healthkitWriteEnabled: true,
      },
    });
    expect(patchRes.status).toBe(200);
    assertRequestId(patchRes, 'PATCH /v1/users/me preferences');
    assertSchema(UserProfileSchema, patchRes.data, 'PATCH /v1/users/me preferences');

    const meRes = await apiRequest<Record<string, unknown>>('GET', '/v1/users/me', {
      token: session.accessToken,
    });
    expect(meRes.status).toBe(200);
    assertRequestId(meRes, 'GET /v1/users/me preferences');
    const profile = assertSchema(UserProfileSchema, meRes.data, 'GET /v1/users/me preferences');
    expect(profile.membershipTier).toBe('founding_free');
    expect(profile.themeMode).toBe('light');
    expect(profile.watermarkDefault).toBe(false);
    expect(profile.healthkitWriteEnabled).toBe(true);
    expect(meRes.rawText).not.toContain(phone);
    expect('phoneHash' in meRes.data).toBe(false);
    expect('phoneEncrypted' in meRes.data).toBe(false);
  });

  it('[F-64] DELETE /v1/users/me soft-deletes account and invalidates access & refresh tokens across all routes', async () => {
    const { session } = await loginWithSmsMock(makeUniqueCnPhone(64001));
    const delRes = await deleteCurrentUser(session.accessToken);
    expect([200, 204]).toContain(delRes.status);
    assertRequestId(delRes, 'DELETE /v1/users/me');
    if (delRes.status === 200) {
      assertSchema(DeleteUserResponseSchema, delRes.data, 'DELETE /v1/users/me');
    }

    for (const [method, path, body] of buildRevokedRouteChecks('f64-revoked-check')) {
      const res = await apiRequest(method, path, { token: session.accessToken, body });
      expectErrorEnvelope(res, 401, `${method} ${path} after account deletion`);
    }

    const refreshAfter = await refreshSession(session.refreshToken);
    expectErrorEnvelope(refreshAfter, 401, 'POST /v1/auth/refresh after account deletion');
  });

  it('[F-01..F-04] Health endpoints return valid HealthResponseSchema on both /health and /v1/health', async () => {
    const rootHealth = await apiRequest<Record<string, unknown>>('GET', '/health');
    expect(rootHealth.status).toBe(200);
    assertRequestId(rootHealth, 'GET /health');
    const rootBody = assertSchema(HealthResponseSchema, rootHealth.data, 'GET /health');
    expect(rootBody.status).toBe('ok');

    const v1Health = await apiRequest<Record<string, unknown>>('GET', '/v1/health');
    expect(v1Health.status).toBe(200);
    assertRequestId(v1Health, 'GET /v1/health');
    const v1Body = assertSchema(HealthResponseSchema, v1Health.data, 'GET /v1/health');
    expect(v1Body.status).toBe('ok');
  });
});
