import { describe, expect, it } from 'vitest';
import {
  SyncMutationsResponseSchema,
  UserProfileSchema,
} from '@forgestride/shared-types';
import { getHeatmapBand } from '@forgestride/science-engine';
import {
  apiRequest,
  assertRequestId,
  assertSchema,
  expectErrorEnvelope,
} from '../helpers/api-client';
import {
  getMockOtpCode,
  loginWithSmsMock,
  makeUniqueCnPhone,
  refreshSession,
  requestSmsOtp,
  verifySmsOtp,
} from '../helpers/auth';
import {
  analyzeOutboxQueueSource,
  findTouchTargetViolations,
} from '../helpers/mobile-ast-checks';
import {
  getExpoPublicConfig,
  listFilesRecursive,
  readRepoFileByAbsPath,
  readRepoText,
  repoPath,
  stripCodeComments,
} from '../helpers/repo-paths';
import { FORBIDDEN_ANALYTICS_PII_FIELDS, uniqueClientId } from '../helpers/test-data';
import {
  compositeHexOver,
  contrastRatio,
  parseTokenObjectFromSource,
} from '../helpers/wcag';

describe('Tier 2 — API Security, Rate Limits, LWW/DeadLetter, WCAG 2.1, Touch Targets & M5–M7 Specs', () => {
  it('[F-01..F-04] Unauthenticated protected endpoints return 401 with standard error envelope', async () => {
    const res = await apiRequest('GET', '/v1/users/me');
    expectErrorEnvelope(res, 401, 'GET /v1/users/me without token');

    const invalidToken = await apiRequest('GET', '/v1/sessions', { token: 'not-a-valid-jwt' });
    expectErrorEnvelope(invalidToken, 401, 'GET /v1/sessions with invalid JWT');
  });

  it('[F-02][F-03] SMS OTP enforces 60s send cooldown (429), 5 failed attempts lockout, and rejects OTP reuse', async () => {
    const phone = makeUniqueCnPhone(72001);
    const firstSend = await requestSmsOtp(phone);
    expect(firstSend.status).toBe(200);
    assertRequestId(firstSend, 'POST /v1/auth/sms/send (1st)');

    const immediateResend = await requestSmsOtp(phone);
    expectErrorEnvelope(immediateResend, 429, 'POST /v1/auth/sms/send cooldown');

    const badVerifyPhone = makeUniqueCnPhone(72002);
    const badSend = await requestSmsOtp(badVerifyPhone);
    expect(badSend.status).toBe(200);
    for (let i = 0; i < 5; i++) {
      const fail = await verifySmsOtp(badVerifyPhone, '000000');
      expectErrorEnvelope(fail, [401, 429], `OTP failed attempt #${i + 1}`);
    }
    const sixth = await verifySmsOtp(badVerifyPhone, getMockOtpCode());
    expectErrorEnvelope(sixth, [401, 429], 'OTP verify after 5 failed attempts');

    const reusePhone = makeUniqueCnPhone(72003);
    const reuseSend = await requestSmsOtp(reusePhone);
    expect(reuseSend.status).toBe(200);
    const okVerify = await verifySmsOtp(reusePhone, getMockOtpCode());
    expect(okVerify.status).toBe(200);
    const reused = await verifySmsOtp(reusePhone, getMockOtpCode());
    expectErrorEnvelope(reused, 401, 'OTP reuse');
  });

  it('[F-04] Refresh token replay after rotation returns 401 and revokes rotated token family', async () => {
    const { session } = await loginWithSmsMock(makeUniqueCnPhone(74001));
    const rotated = await refreshSession(session.refreshToken);
    expect(rotated.status).toBe(200);

    // Replay old token -> 401
    const replay = await refreshSession(session.refreshToken);
    expectErrorEnvelope(replay, 401, 'POST /v1/auth/refresh replay');

    // Rotated descendant token should also be revoked (family revocation)
    const descendant = await refreshSession(rotated.data.refreshToken);
    expectErrorEnvelope(descendant, 401, 'POST /v1/auth/refresh descendant after replay');
  });

  it('[F-62] PATCH /v1/users/me rejects membershipTier mass-assignment strictly with 400/422 error envelope', async () => {
    const { session } = await loginWithSmsMock(makeUniqueCnPhone(76201));
    const patchRes = await apiRequest('PATCH', '/v1/users/me', {
      token: session.accessToken,
      body: { membershipTier: 'pro', nickname: 'SafeUpdate' },
    });
    // UpdateUserProfileSchema is z.strictObject -> 200 MUST be rejected!
    expectErrorEnvelope(patchRes, [400, 422], 'PATCH /v1/users/me with forbidden membershipTier');

    const meRes = await apiRequest('GET', '/v1/users/me', {
      token: session.accessToken,
    });
    expect(meRes.status).toBe(200);
    const profile = assertSchema(UserProfileSchema, meRes.data, 'GET /v1/users/me');
    expect(profile.membershipTier).toBe('founding_free');
  });

  it('[F-14] Built-in system exercises are immutable (PATCH returns 403)', async () => {
    const { session } = await loginWithSmsMock(makeUniqueCnPhone(71401));
    const res = await apiRequest('PATCH', '/v1/exercises/barbell_back_squat', {
      token: session.accessToken,
      body: { nameZh: '非法篡改系统动作' },
    });
    expectErrorEnvelope(res, 403, 'PATCH built-in exercise');
  });

  it('[F-25] POST /v1/sync/mutations returns DeadLetter status=rejected with errorCode/errorMessage without blocking siblings, and real serverRecord on LWW conflict', async () => {
    const { session } = await loginWithSmsMock(makeUniqueCnPhone(72501));
    const clientId = uniqueClientId('lww-sess');

    const batchRes = await apiRequest('POST', '/v1/sync/mutations', {
      token: session.accessToken,
      body: {
        mutations: [
          {
            kind: 'upsert_strength_session',
            mutationId: 'bad-mut-1',
            clientUpdatedAt: '2026-11-05T10:00:00Z',
            payload: {
              clientId: uniqueClientId('bad'),
              title: 'Invalid Negative Reps',
              startedAt: '2026-11-05T09:00:00Z',
              endedAt: '2026-11-05T09:30:00Z',
              durationMin: 30,
              sets: [
                {
                  exerciseId: 'nonexistent_exercise_xyz',
                  setIndex: 1,
                  setType: 'working',
                  weightInputKg: 50,
                  reps: -5,
                  isCompleted: true,
                },
              ],
            },
          },
          {
            kind: 'upsert_strength_session',
            mutationId: 'good-mut-2',
            clientUpdatedAt: '2026-11-05T10:00:00Z',
            payload: {
              clientId,
              title: 'Valid Newer Session',
              startedAt: '2026-11-05T09:00:00Z',
              endedAt: '2026-11-05T10:00:00Z',
              durationMin: 60,
              sets: [
                {
                  clientId: uniqueClientId('ok-set'),
                  exerciseId: 'barbell_bench_press',
                  setIndex: 1,
                  setType: 'working',
                  weightInputKg: 80,
                  reps: 8,
                  isCompleted: true,
                },
              ],
            },
          },
        ],
      },
    });
    expect(batchRes.status).toBe(200);
    assertRequestId(batchRes, 'POST /v1/sync/mutations (DeadLetter batch)');
    const batch = assertSchema(
      SyncMutationsResponseSchema,
      batchRes.data,
      'POST /v1/sync/mutations (DeadLetter batch)'
    );
    expect(batch.results[0]?.status).toBe('rejected');
    expect(typeof batch.results[0]?.errorCode).toBe('string');
    expect(batch.results[0]!.errorCode!.length).toBeGreaterThan(0);
    expect(typeof batch.results[0]?.errorMessage).toBe('string');
    expect(batch.results[0]!.errorMessage!.length).toBeGreaterThan(0);
    expect(batch.results[1]?.status).toBe('accepted');

    // Older clientUpdatedAt triggers LWW conflict with real non-empty serverRecord
    const staleRes = await apiRequest('POST', '/v1/sync/mutations', {
      token: session.accessToken,
      body: {
        mutations: [
          {
            kind: 'upsert_strength_session',
            mutationId: 'stale-mut-3',
            clientUpdatedAt: '2026-11-05T08:00:00Z',
            payload: {
              clientId,
              title: 'Stale Overwrite Attempt',
              startedAt: '2026-11-05T09:00:00Z',
              endedAt: '2026-11-05T10:00:00Z',
              durationMin: 60,
              sets: [
                {
                  clientId: uniqueClientId('stale-set'),
                  exerciseId: 'barbell_bench_press',
                  setIndex: 1,
                  setType: 'working',
                  weightInputKg: 60,
                  reps: 5,
                  isCompleted: true,
                },
              ],
            },
          },
        ],
      },
    });
    expect(staleRes.status).toBe(200);
    const stale = assertSchema(
      SyncMutationsResponseSchema,
      staleRes.data,
      'POST /v1/sync/mutations (LWW conflict)'
    );
    expect(stale.results[0]?.status).toBe('conflict');
    const serverRec = stale.results[0]?.serverRecord;
    expect(serverRec && typeof serverRec === 'object' && !Array.isArray(serverRec)).toBe(true);
    expect(Object.keys(serverRec as Record<string, unknown>).length).toBeGreaterThan(0);
    expect((serverRec as Record<string, unknown>).title).toBe('Valid Newer Session');
  });

  it('[F-66] POST /v1/analytics/events rejects unknown events, all 39 forbidden PII/HealthKit keys, and PII string values', async () => {
    const { session } = await loginWithSmsMock(makeUniqueCnPhone(76601));

    const unknownEvent = await apiRequest('POST', '/v1/analytics/events', {
      token: session.accessToken,
      body: {
        events: [
          {
            eventName: 'unauthorized_tracker_ping',
            occurredAt: new Date().toISOString(),
            properties: {},
          },
        ],
      },
    });
    expectErrorEnvelope(unknownEvent, [400, 422], 'Unknown analytics event name');

    // Base payload satisfies all 4 mandatory WorkoutCompletedPropsSchema fields
    // (packages/shared-types/src/api.ts:1148-1153) so a non-strict z.object() server
    // that silently strips unknown PII keys returns 200 and FAILS these assertions.
    const validWorkoutCompletedProps = {
      type: 'strength' as const,
      duration_min: 60,
      is_offline_created: false,
      pr_count: 1,
    };

    // Test ALL 39 forbidden PII / HealthKit / HR / GPS / body-composition keys
    for (const badField of FORBIDDEN_ANALYTICS_PII_FIELDS) {
      const piiRes = await apiRequest('POST', '/v1/analytics/events', {
        token: session.accessToken,
        body: {
          events: [
            {
              eventName: 'workout_completed',
              occurredAt: new Date().toISOString(),
              properties: { ...validWorkoutCompletedProps, [badField]: 'leaked-value' },
            },
          ],
        },
      });
      expectErrorEnvelope(
        piiRes,
        [400, 422],
        `Forbidden analytics key "${badField}"`
      );
    }

    // NOTE: api.ts:1127-1311 uses a closed per-event strict allowlist with zero free-string
    // property keys, so passing PII/GPS/JWT strings under `reason` exercises strict
    // unknown-key rejection alongside the valid mandatory base payload.
    const badValues: Array<[string, string]> = [
      ['CN mobile', '13812345678'],
      ['E.164 phone', '+86 138 1234 5678'],
      ['email', 'athlete@example.com'],
      ['GPS coordinate', '31.2304, 121.4737'],
      ['JWT token', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123signature'],
    ];
    for (const [label, value] of badValues) {
      const valRes = await apiRequest('POST', '/v1/analytics/events', {
        token: session.accessToken,
        body: {
          events: [
            {
              eventName: 'workout_completed',
              occurredAt: new Date().toISOString(),
              properties: { ...validWorkoutCompletedProps, reason: value },
            },
          ],
        },
      });
      expectErrorEnvelope(
        valRes,
        [400, 422],
        `Forbidden analytics value (${label}) under benign key`
      );
    }
  });

  it('[F-08] WCAG 2.1 contrast ratio >= 4.5:1 across Dark Tactical & Swiss Light tokens, alpha badges, and heatmap band colors', () => {
    const tokensSrc = readRepoText('apps', 'mobile', 'src', 'theme', 'tokens.ts');
    const dark = parseTokenObjectFromSource(tokensSrc, 'DARK_TOKENS');
    const light = parseTokenObjectFromSource(tokensSrc, 'LIGHT_TOKENS');

    const fgKeys = [
      'textPrimary',
      'textSecondary',
      'textMuted',
      'brandAccent',
      'semanticCardio',
      'semanticCaution',
      'semanticDanger',
    ] as const;
    const bgKeys = ['bgCanvas', 'bgSurface', 'bgElevated'] as const;

    const failures: string[] = [];
    for (const [mode, palette] of [['dark', dark], ['light', light]] as const) {
      for (const fg of fgKeys) {
        for (const bg of bgKeys) {
          const ratio = contrastRatio(palette[fg]!, palette[bg]!);
          if (ratio < 4.5) {
            failures.push(
              `${mode} ${fg}(${palette[fg]}) on ${bg}(${palette[bg]}) = ${ratio.toFixed(2)}:1`
            );
          }
        }
      }
      const btnRatio = contrastRatio(palette.brandAccentText!, palette.brandAccent!);
      if (btnRatio < 4.5) {
        failures.push(
          `${mode} brandAccentText(${palette.brandAccentText}) on brandAccent(${palette.brandAccent}) = ${btnRatio.toFixed(2)}:1`
        );
      }
    }

    // Alpha-composited badges actually rendered in today.tsx (0x22 = 34/255 ≈ 0.1333) for BOTH dark & light
    const badgeAlpha = 0x22 / 255;
    for (const [mode, palette] of [['dark', dark], ['light', light]] as const) {
      for (const fg of ['semanticCaution', 'semanticDanger', 'brandAccent', 'semanticCardio'] as const) {
        const compBg = compositeHexOver(palette[fg]!, badgeAlpha, palette.bgSurface!);
        const r = contrastRatio(palette[fg]!, compBg);
        if (r < 4.5) {
          failures.push(
            `${mode} badge ${fg}(${palette[fg]}) on composited(${compBg}) = ${r.toFixed(2)}:1`
          );
        }
      }
    }

    // Heatmap band colors from @forgestride/science-engine getHeatmapBand()
    for (const pct of [95, 75, 50, 20]) {
      const band = getHeatmapBand(pct);
      for (const bg of bgKeys) {
        const darkRatio = contrastRatio(band.colorDark, dark[bg]!);
        if (darkRatio < 4.5) {
          failures.push(
            `heatmap dark ${band.id}(${band.colorDark}) on ${bg}(${dark[bg]}) = ${darkRatio.toFixed(2)}:1`
          );
        }
        const lightRatio = contrastRatio(band.colorLight, light[bg]!);
        if (lightRatio < 4.5) {
          failures.push(
            `heatmap light ${band.id}(${band.colorLight}) on ${bg}(${light[bg]}) = ${lightRatio.toFixed(2)}:1`
          );
        }
      }
    }

    expect(failures, `WCAG 2.1 < 4.5:1 failures:\n${failures.join('\n')}`).toEqual([]);
  });

  it('[F-09] Touch targets across all 4 mobile tabs enforce minimum >= 44pt height', () => {
    const tabFiles = ['today.tsx', 'train.tsx', 'insights.tsx', 'profile.tsx'];
    const violations: string[] = [];

    for (const file of tabFiles) {
      const raw = readRepoText('apps', 'mobile', 'app', '(tabs)', file);
      violations.push(...findTouchTargetViolations(raw, file, 44));
    }

    expect(
      violations,
      `PRD §4.2 >=44pt touch target violations:\n${violations.join('\n')}`
    ).toEqual([]);
  });

  it('[F-24] Outbox queue source implements 2->4->8->16->32->60s capped backoff, crash recovery, and dead_letter isolation (M5)', () => {
    const dbFiles = listFilesRecursive(repoPath('apps', 'mobile', 'src', 'db'));
    const outboxFile = dbFiles.find((f) => f.toLowerCase().includes('outbox'));
    expect(outboxFile, 'Missing apps/mobile/src/db/*outbox* queue module (pending M5)').toBeTruthy();
    const raw = readRepoFileByAbsPath(outboxFile!);
    const analysis = analyzeOutboxQueueSource(raw, outboxFile!);

    expect(
      analysis.hasExecutableFunction,
      'Outbox queue module must define executable function/arrow/method code'
    ).toBe(true);
    expect(
      analysis.missingStatuses,
      `Outbox queue module missing executable AST status literals: ${analysis.missingStatuses.join(', ')}`
    ).toEqual([]);
    expect(
      analysis.hasCappedExponentialBackoff,
      'Outbox queue module must compute capped 60_000ms Math.min exponential backoff (2**/Math.pow/1<< or [2,4,8,16,32,60] schedule) inside the backoff function body'
    ).toBe(true);
  });

  it('[F-57][F-58] Poster renderer locks exact pixel sizes (no pixelRatio scaling) and enforces font-preload gate (M6)', () => {
    const serviceFiles = listFilesRecursive(repoPath('apps', 'mobile', 'src', 'services'));
    const posterFile = serviceFiles.find((f) => f.toLowerCase().includes('poster'));
    expect(posterFile, 'Missing poster-renderer service (pending M6)').toBeTruthy();
    const src = stripCodeComments(readRepoFileByAbsPath(posterFile!), posterFile!);
    expect(src).toContain('1242');
    expect(src).toContain('1656');
    expect(src).toContain('1080');
    expect(src).toContain('1920');
    expect(src).toMatch(/cleanupTempFiles/);
    expect(src).toMatch(/hasAlpha/);
    expect(src).toMatch(/fontsLoaded|fontLoaded|useFonts/);
    expect(src, 'Poster renderer must not scale locked export pixel sizes by PixelRatio.get()').not.toMatch(
      /PixelRatio\.get\s*\(/
    );
  });

  it('[F-65] Expo public config includes HealthKit, Sign-in with Apple entitlement/flag, and privacy manifest separately (M7)', () => {
    const config = getExpoPublicConfig();
    const ios = (config.ios ?? {}) as Record<string, unknown>;
    const entitlements = (ios.entitlements ?? {}) as Record<string, unknown>;
    expect(entitlements['com.apple.developer.healthkit']).toBe(true);
    expect(entitlements['com.apple.developer.applesignin']).toEqual(['Default']);
    expect(ios.usesAppleSignIn).toBe(true);
    expect(ios.privacyManifests && typeof ios.privacyManifests === 'object').toBe(true);
  });
});
