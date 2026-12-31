import { afterAll, afterEach, describe, expect, it } from 'vitest';
import {
  AnalyticsEventsResponseSchema,
  BodyLogRecordSchema,
  ExerciseTrendResponseSchema,
  HexagonInsightsResponseSchema,
  LoadSeriesResponseSchema,
  MUSCLE_IDS,
  MuscleVolumeResponseSchema,
  PrArchiveResponseSchema,
  SessionDetailSchema,
  SyncMutationsResponseSchema,
  TodayInsightsResponseSchema,
} from '@forgestride/shared-types';
import { neutralizeCsvCell } from '../services/export-service';
import {
  authHeader,
  createTestHarness,
  jsonHeaders,
  loginViaSms,
} from './helpers';

describe('M4 Integration — Golden A & B, All 6 Insights Endpoints, Body Logs, Export, Analytics & Tenant Security', () => {
  const harness = createTestHarness({
    envOverrides: { MOCK_OTP_CODE: '112233' },
  });
  const { app, prisma } = harness;

  afterEach(async () => {
    await harness.resetTrackers();
  });

  afterAll(async () => {
    await harness.dispose();
  });

  it('reproduces Golden Scenario A (75kg male Wed legs + Thu 10km tempo -> INT_01 danger, recovery %, and Gold hexagon radar)', async () => {
    const { auth } = await loginViaSms(harness);
    const h = jsonHeaders(auth.accessToken);

    // Freeze clock at Thursday 2026-11-05T05:00:00Z (18h after Wed end 2026-11-04T11:00:00Z)
    harness.clock.offsetMs = Date.parse('2026-11-05T05:00:00Z') - Date.now();

    expect(
      (
        await app.request('/v1/users/me', {
          method: 'PATCH',
          headers: h,
          body: JSON.stringify({
            sex: 'male',
            currentWeightKg: 75,
            hrRest: 58,
            hrMax: 192,
            timezone: 'UTC',
          }),
        })
      ).status,
    ).toBe(200);

    // Seed an earlier anchor session 30 days prior (2026-10-05) so athlete is past the 14d cold-start window
    const syncAnchor = await app.request('/v1/sync/mutations', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({
        mutations: [
          {
            kind: 'upsert_strength_session',
            mutationId: 'm_ga_anchor',
            clientUpdatedAt: '2026-10-05T11:00:00Z',
            payload: {
              clientId: 'ga-anchor-30d',
              title: '基线力量课',
              startedAt: '2026-10-05T10:00:00Z',
              endedAt: '2026-10-05T11:00:00Z',
              durationMin: 60,
              sessionRpe: 8.0,
              sets: [
                { exerciseId: 'barbell_bench_press', setIndex: 1, setType: 'working', weightInputKg: 75, reps: 6 },
                { exerciseId: 'pull_up', setIndex: 1, setType: 'working', weightInputKg: 0, reps: 9 },
                // farmers_carry 32.5kg per_hand -> W_eff = 65kg (carry uses W_eff, not Epley!)
                { exerciseId: 'farmers_carry', setIndex: 1, setType: 'working', weightInputKg: 32.5, reps: 10 },
              ],
            },
          },
          // Also seed Wed leg session (2026-11-04 10:00–11:00 UTC)
          {
            kind: 'upsert_strength_session',
            mutationId: 'm_ga_wed',
            clientUpdatedAt: '2026-11-04T11:05:00Z',
            payload: {
              clientId: 'ga-wed-legs',
              title: '下肢力量课',
              startedAt: '2026-11-04T10:00:00Z',
              endedAt: '2026-11-04T11:00:00Z',
              durationMin: 60,
              sessionRpe: 8.5,
              sets: [
                ...[1, 2, 3, 4].map((setIndex) => ({
                  exerciseId: 'barbell_back_squat',
                  setIndex,
                  setType: 'working' as const,
                  weightInputKg: 100,
                  reps: 6,
                  rpe: 8.5,
                  isCompleted: true,
                })),
                ...[1, 2, 3, 4].map((setIndex) => ({
                  exerciseId: 'barbell_rdl',
                  setIndex,
                  setType: 'working' as const,
                  weightInputKg: 80,
                  reps: 8,
                  rpe: 8.0,
                  isCompleted: true,
                })),
                ...[1, 2, 3].map((setIndex) => ({
                  exerciseId: 'leg_press',
                  setIndex,
                  setType: 'working' as const,
                  weightInputKg: 180,
                  reps: 10,
                  rpe: 9.0,
                  isCompleted: true,
                })),
              ],
            },
          },
          // Thu 10km tempo run ending at 2026-11-05T05:00:00Z (+18h after Wed legs)
          {
            kind: 'upsert_cardio_session',
            mutationId: 'm_ga_thu_run',
            clientUpdatedAt: '2026-11-05T05:00:00Z',
            payload: {
              clientId: 'ga-thu-10k',
              title: '10km 节奏跑',
              sportSubtype: 'run',
              source: 'fit_file',
              externalId: 'ga-fit-10k',
              startedAt: '2026-11-05T04:12:00Z',
              endedAt: '2026-11-05T05:00:00Z',
              durationMin: 48,
              distanceM: 10000,
              elevationGainM: 80,
              avgHr: 162,
              maxHr: 178,
            },
          },
        ],
      }),
    });
    expect(syncAnchor.status).toBe(200);
    const syncJson = SyncMutationsResponseSchema.parse(await syncAnchor.json());
    expect(syncJson.results.every((r) => r.status === 'accepted')).toBe(true);

    // Check Wed strength session computed values match Golden A
    const wedDetail = SessionDetailSchema.parse(
      await (await app.request('/v1/sessions/ga-wed-legs', { headers: h })).json(),
    );
    expect(wedDetail.loadAu).toBeCloseTo(88.12, 2);
    expect(wedDetail.muscleFatigue.quads).toBeCloseTo(78.13, 1);
    expect(wedDetail.muscleFatigue.glutes).toBeCloseTo(78.99, 1);
    expect(wedDetail.muscleFatigue.hamstrings).toBeCloseTo(65.16, 1);
    expect(wedDetail.strengthSets[0]?.e1rmKg).toBeCloseTo(120.0, 2);

    // Check Thu 10km tempo run computed values match Golden A
    const thuDetail = SessionDetailSchema.parse(
      await (await app.request('/v1/sessions/ga-thu-10k', { headers: h })).json(),
    );
    expect(thuDetail.loadAu).toBeCloseTo(68.77, 1);
    expect(thuDetail.loadConfidence).toBe('high');
    expect(thuDetail.cardioMetrics?.trimpScore).toBeCloseTo(105.81, 1);
    expect(thuDetail.cardioMetrics?.efficiencyFactor).toBeCloseTo(1.286, 3);
    expect(thuDetail.cardioMetrics?.estimatedVdot).toBeCloseTo(41.97, 2);

    // GET /v1/insights/today -> all 18 muscles, post-run recovery %, INT_01_LEG_HI_RUN danger!
    const todayCombined = TodayInsightsResponseSchema.parse(
      await (await app.request('/v1/insights/today?view=combined', { headers: h })).json(),
    );
    expect(Object.keys(todayCombined.recoveryByMuscle)).toHaveLength(18);
    expect(todayCombined.acwr.status).not.toBe('calibrating');
    expect(todayCombined.acwr.acwrDisplay).not.toBeNull();
    expect(todayCombined.recoveryByMuscle.calves.recoveryPct).toBeCloseTo(44.98, 1);
    expect(todayCombined.recoveryByMuscle.quads.recoveryPct).toBeCloseTo(10.21, 1);
    expect(todayCombined.recoveryByMuscle.quads.band.id).toBe('depleted');
    expect(todayCombined.recoveryByMuscle.hamstrings.recoveryPct).toBeCloseTo(26.68, 1);
    expect(todayCombined.recoveryByMuscle.glutes.recoveryPct).toBeCloseTo(28.07, 1);
    expect(todayCombined.recoveryByMuscle.tibialis.recoveryPct).toBeCloseTo(81.66, 1);
    expect(
      todayCombined.activeWarnings.some(
        (w) => w.ruleId === 'INT_01_LEG_HI_RUN' && w.severity === 'danger',
      ),
    ).toBe(true);
    expect(todayCombined.pendingCardioCount).toBe(1);

    // View filtering works
    const todayStrength = TodayInsightsResponseSchema.parse(
      await (await app.request('/v1/insights/today?view=strength_only', { headers: h })).json(),
    );
    expect(todayStrength.recoveryByMuscle.quads.recoveryPct).toBeCloseTo(56.06, 1);
    expect(todayStrength.recoveryByMuscle.calves.recoveryPct).toBe(100);

    // GET /v1/insights/muscle-volume (current, ISO week, YYYY-MM-DD)
    for (const wk of ['current', '2026-W45', '2026-11-05']) {
      const mvRes = await app.request(`/v1/insights/muscle-volume?week=${wk}`, { headers: h });
      expect(mvRes.status).toBe(200);
      const mvRaw = await mvRes.json();
      const mv = MuscleVolumeResponseSchema.parse(mvRaw);
      expect(mv.weekStart).toBe('2026-11-02');
      expect(mv.weekEnd).toBe('2026-11-08');
      expect(mv.items).toHaveLength(18);
      // Confirm extra cardioImpact field is stripped
      expect('cardioImpact' in (mvRaw.items[0] as Record<string, unknown>)).toBe(false);
    }

    // GET /v1/insights/hexagon -> all 6 axes unlocked, non-provisional, Gold tier, carry W_eff scored
    const hex = HexagonInsightsResponseSchema.parse(
      await (await app.request('/v1/insights/hexagon', { headers: h })).json(),
    );
    expect(hex.radar.isProvisional).toBe(false);
    expect(hex.radar.unlockedAxes).toHaveLength(6);
    expect(hex.radar.tier?.id).toBe('gold');
    expect(hex.radar.axisScores.upper_push).toBeCloseTo(70.0, 1);
    expect(hex.radar.axisScores.upper_pull).toBeCloseTo(65.0, 1);
    expect(hex.radar.axisScores.core_functional).toBeCloseTo(59.33, 1);
    expect(hex.radar.axisScores.aerobic_speed).toBeCloseTo(61.35, 1);
    // Note: seeded leg_press in exercises.seed.json has radarBenchmarkRatio=0.55 (PROJECT.md §3 #2),
    // so 180x10 (e1RM=240 kg) * 0.55 = 132 kg normalized -> 1.76xBW -> 72.25 (> barbell_back_squat 120 kg -> 64.29).
    expect(hex.radar.axisScores.lower_strength).toBeCloseTo(72.25, 2);
    // Single 10km run (68.77 AU / 4 weeks) in 28d window -> aerobic_endurance = 34.6569
    expect(hex.radar.axisScores.aerobic_endurance).toBeCloseTo(34.66, 1);
    expect(hex.radar.balanceModifier).toBeCloseTo(-2.16, 1);
    expect(hex.radar.totalScore).toBeCloseTo(58.27, 1);
    expect(hex.promotionTargets.length).toBeGreaterThanOrEqual(2);
    expect(hex.promotionTargets.length).toBeLessThanOrEqual(3);
  });

  it('reproduces Golden Scenario B (55kg female cold start day 6 -> calibrating, acwrDisplay null, zero warnings)', async () => {
    const { auth } = await loginViaSms(harness);
    const h = jsonHeaders(auth.accessToken);
    harness.clock.offsetMs = Date.parse('2026-11-02T06:00:00Z') - Date.now();

    expect(
      (
        await app.request('/v1/users/me', {
          method: 'PATCH',
          headers: h,
          body: JSON.stringify({
            sex: 'female',
            currentWeightKg: 55,
            hrRest: 62,
            hrMax: 194,
            timezone: 'UTC',
          }),
        })
      ).status,
    ).toBe(200);

    // Day 0 anchor (6 days prior: 2026-10-27), Day 5 upper (2026-11-01 10:00), Day 6 5km Z2 run (2026-11-02 06:00)
    const res = await app.request('/v1/sync/mutations', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({
        mutations: [
          {
            kind: 'upsert_cardio_session',
            mutationId: 'm_gb_day0',
            clientUpdatedAt: '2026-10-27T08:00:00Z',
            payload: {
              clientId: 'gb-day0-walk',
              title: '轻松徒步',
              sportSubtype: 'hike',
              source: 'manual',
              startedAt: '2026-10-27T07:00:00Z',
              endedAt: '2026-10-27T07:30:00Z',
              durationMin: 30,
              distanceM: 2500,
              rpe: 5,
            },
          },
          {
            kind: 'upsert_strength_session',
            mutationId: 'm_gb_upper',
            clientUpdatedAt: '2026-11-01T10:00:00Z',
            payload: {
              clientId: 'gb-upper',
              title: '上肢推拉',
              startedAt: '2026-11-01T09:15:00Z',
              endedAt: '2026-11-01T10:00:00Z',
              durationMin: 45,
              sessionRpe: 7.5,
              sets: [
                ...[1, 2, 3].map((setIndex) => ({
                  exerciseId: 'incline_db_press',
                  setIndex,
                  setType: 'working' as const,
                  weightInputKg: 10,
                  reps: 10,
                  rpe: 7.5,
                })),
                ...[1, 2, 3].map((setIndex) => ({
                  exerciseId: 'assisted_pull_up',
                  setIndex,
                  setType: 'working' as const,
                  weightInputKg: 15,
                  reps: 8,
                  rpe: 8.0,
                })),
                ...[1, 2, 3].map((setIndex) => ({
                  exerciseId: 'push_up',
                  setIndex,
                  setType: 'working' as const,
                  weightInputKg: 0,
                  reps: 12,
                  rpe: 7.0,
                })),
              ],
            },
          },
          {
            kind: 'upsert_cardio_session',
            mutationId: 'm_gb_run',
            clientUpdatedAt: '2026-11-02T06:00:00Z',
            payload: {
              clientId: 'gb-5k-easy',
              title: '5km Z2 轻松跑',
              sportSubtype: 'run',
              source: 'healthkit',
              startedAt: '2026-11-02T05:25:00Z',
              endedAt: '2026-11-02T06:00:00Z',
              durationMin: 35,
              distanceM: 5000,
              elevationGainM: 20,
              avgHr: 142,
            },
          },
        ],
      }),
    });
    expect(res.status).toBe(200);

    const upper = SessionDetailSchema.parse(
      await (await app.request('/v1/sessions/gb-upper', { headers: h })).json(),
    );
    expect(upper.loadAu).toBeCloseTo(60.39, 2);

    const run = SessionDetailSchema.parse(
      await (await app.request('/v1/sessions/gb-5k-easy', { headers: h })).json(),
    );
    expect(run.loadAu).toBeCloseTo(29.14, 1);
    expect(run.cardioMetrics?.efficiencyFactor).toBeCloseTo(1.006, 3);
    expect(run.cardioMetrics?.estimatedVdot).toBeCloseTo(25.57, 2);

    const today = TodayInsightsResponseSchema.parse(
      await (await app.request('/v1/insights/today', { headers: h })).json(),
    );
    expect(today.acwr.status).toBe('calibrating');
    expect(today.acwr.acwrDisplay).toBeNull();
    expect(today.acwr.daysSinceFirstWorkout).toBe(6);
    expect(today.activeWarnings).toHaveLength(0);
    expect(today.recoveryByMuscle.chest.recoveryPct).toBeCloseTo(65.43, 1);
  });

  it('covers all 7 PR types, exercise trend (slug & UUID), INT_05 same-day double, free-tier caps, body logs, export (no secret leak + CSV formula neutralization), and all 11 analytics events', async () => {
    const { auth: userA } = await loginViaSms(harness);
    const { auth: userB } = await loginViaSms(harness);
    const hA = jsonHeaders(userA.accessToken);
    const hB = jsonHeaders(userB.accessToken);

    harness.clock.offsetMs = Date.parse('2026-12-20T12:00:00Z') - Date.now();
    expect(
      (
        await app.request('/v1/users/me', {
          method: 'PATCH',
          headers: hA,
          body: JSON.stringify({ sex: 'male', currentWeightKg: 75, hrRest: 55, hrMax: 190, timezone: 'UTC' }),
        })
      ).status,
    ).toBe(200);

    // Sync workouts achieving ALL 7 PR types + same-day double training (INT_05) + CSV formula injection payload
    const syncRes = await app.request('/v1/sync/mutations', {
      method: 'POST',
      headers: hA,
      body: JSON.stringify({
        mutations: [
          {
            kind: 'upsert_strength_session',
            mutationId: 'm_all_str_1',
            clientUpdatedAt: '2026-12-01T10:00:00Z',
            payload: {
              clientId: 'pr-str-1',
              title: '=CMD|"/C calc"!A0',
              notes: '\t+SUM(1,2)',
              startedAt: '2026-12-01T08:00:00Z',
              endedAt: '2026-12-01T09:00:00Z',
              durationMin: 60,
              sets: [
                { exerciseId: 'barbell_bench_press', setIndex: 1, setType: 'working', weightInputKg: 80, reps: 5 },
              ],
            },
          },
          {
            kind: 'upsert_strength_session',
            mutationId: 'm_all_str_2',
            clientUpdatedAt: '2026-12-20T08:00:00Z',
            payload: {
              clientId: 'pr-str-2',
              title: '-1+1',
              notes: ' =HYPERLINK("http://evil")',
              startedAt: '2026-12-20T06:00:00Z',
              endedAt: '2026-12-20T07:00:00Z',
              durationMin: 60,
              sets: [
                { exerciseId: 'barbell_bench_press', setIndex: 1, setType: 'working', weightInputKg: 95, reps: 5 },
              ],
            },
          },
          // Same-day cardio -> INT_05_SAME_DAY_DOUBLE + 5k + EF PR
          {
            kind: 'upsert_cardio_session',
            mutationId: 'm_all_5k',
            clientUpdatedAt: '2026-12-20T11:00:00Z',
            payload: {
              clientId: 'pr-5k',
              title: '@SUM(A1:A2)',
              sportSubtype: 'run',
              source: 'fit_file',
              externalId: 'pr-5k-ext',
              startedAt: '2026-12-20T10:00:00Z',
              endedAt: '2026-12-20T10:25:00Z',
              durationMin: 25,
              distanceM: 5000,
              avgHr: 145,
            },
          },
          // 10k PR
          {
            kind: 'upsert_cardio_session',
            mutationId: 'm_all_10k',
            clientUpdatedAt: '2026-12-10T11:00:00Z',
            payload: {
              clientId: 'pr-10k',
              title: '\t=1+1',
              sportSubtype: 'run',
              source: 'gpx_file',
              externalId: 'pr-10k-ext',
              startedAt: '2026-12-10T10:00:00Z',
              endedAt: '2026-12-10T10:50:00Z',
              durationMin: 50,
              distanceM: 10000,
              avgHr: 158,
            },
          },
          // Half marathon PR
          {
            kind: 'upsert_cardio_session',
            mutationId: 'm_all_half',
            clientUpdatedAt: '2026-12-15T12:00:00Z',
            payload: {
              clientId: 'pr-half',
              title: '半马测试',
              sportSubtype: 'run',
              source: 'healthkit',
              externalId: 'pr-half-ext',
              startedAt: '2026-12-15T09:00:00Z',
              endedAt: '2026-12-15T10:45:00Z',
              durationMin: 105,
              distanceM: 21098,
              avgHr: 156,
            },
          },
        ],
      }),
    });
    expect(syncRes.status).toBe(200);

    // All 7 PR enum types present in GET /v1/insights/prs
    const prs = PrArchiveResponseSchema.parse(
      await (await app.request('/v1/insights/prs', { headers: hA })).json(),
    );
    const currentTypes = new Set(prs.current.map((p) => p.recordType));
    expect(currentTypes).toEqual(
      new Set([
        'e1rm',
        'max_weight',
        'session_volume',
        'cardio_5k',
        'cardio_10k',
        'cardio_half',
        'cardio_ef',
      ]),
    );
    // History includes superseded strength PR breakthroughs too
    expect(prs.history.length).toBeGreaterThan(prs.current.length);

    // Same-day double training warning INT_05
    const todayA = TodayInsightsResponseSchema.parse(
      await (await app.request('/v1/insights/today', { headers: hA })).json(),
    );
    expect(todayA.activeWarnings.some((w) => w.ruleId === 'INT_05_SAME_DAY_DOUBLE')).toBe(true);

    // Exercise trend by slug AND UUID
    const trendSlug = ExerciseTrendResponseSchema.parse(
      await (
        await app.request('/v1/insights/exercises/barbell_bench_press/trend?range=1M', {
          headers: hA,
        })
      ).json(),
    );
    expect(trendSlug.points).toHaveLength(2);
    expect(trendSlug.currentPrs.length).toBe(3);

    const trendUuid = ExerciseTrendResponseSchema.parse(
      await (
        await app.request(`/v1/insights/exercises/${trendSlug.exercise.id}/trend?range=ALL`, {
          headers: hA,
        })
      ).json(),
    );
    expect(trendUuid.points).toHaveLength(2);

    // Unknown exercise -> 404
    expect(
      (await app.request('/v1/insights/exercises/nonexistent_slug_xyz/trend', { headers: hA }))
        .status,
    ).toBe(404);

    // Body logs: 7d MA, leanMassKg, proteinStatus, old backfill does not overwrite currentWeightKg
    expect(
      (
        await app.request('/v1/body-logs/2026-12-19', {
          method: 'PUT',
          headers: hA,
          body: JSON.stringify({ weightKg: 76.0, bodyFatPct: 16.0, proteinGrams: 140, source: 'manual' }),
        })
      ).status,
    ).toBe(200);
    const putToday = BodyLogRecordSchema.parse(
      await (
        await app.request('/v1/body-logs/2026-12-20', {
          method: 'PUT',
          headers: hA,
          body: JSON.stringify({ weightKg: 74.0, bodyFatPct: 15.0, proteinGrams: 140, source: 'manual' }),
        })
      ).json(),
    );
    expect(putToday.weight7dMaKg).toBeCloseTo(75.0, 2);
    expect(putToday.leanMassKg).toBeCloseTo(62.9, 2);
    expect(putToday.proteinStatus).toBe('target');

    // Backfill older log (45 days ago) -> must NOT overwrite users.current_weight_kg (74.0)
    expect(
      (
        await app.request('/v1/body-logs/2026-11-01', {
          method: 'PUT',
          headers: hA,
          body: JSON.stringify({ weightKg: 82.0, source: 'manual' }),
        })
      ).status,
    ).toBe(200);
    const userAfterBackfill = (await prisma.user.findUniqueOrThrow({ where: { id: userA.user.id } }));
    expect(Number(userAfterBackfill.currentWeightKg)).toBe(74);

    // Invalid calendar date -> 400
    expect(
      (
        await app.request('/v1/body-logs/2026-02-30', {
          method: 'PUT',
          headers: hA,
          body: JSON.stringify({ weightKg: 74.0, source: 'manual' }),
        })
      ).status,
    ).toBe(400);

    // Free-tier caps: load-series capped to 7d, body-logs capped to 30d
    await prisma.user.update({
      where: { id: userA.user.id },
      data: { membershipTier: 'free' },
    });
    const loadFree = LoadSeriesResponseSchema.parse(
      await (await app.request('/v1/insights/load-series?range=90d', { headers: hA })).json(),
    );
    expect(loadFree.limitedByFreeTier).toBe(true);
    expect(loadFree.series).toHaveLength(7);

    const bodyFreeRes = await app.request('/v1/body-logs?range=all', { headers: hA });
    expect(bodyFreeRes.status).toBe(200);
    const bodyFree = (await bodyFreeRes.json()) as { items: Array<{ localDate: string }>; limitedByFreeTier: boolean };
    expect(bodyFree.limitedByFreeTier).toBe(true);
    expect(bodyFree.items).toHaveLength(2);
    expect(bodyFree.items.every((i) => i.localDate !== '2026-11-01')).toBe(true);

    // Export JSON — zero secret leaks
    const expJsonRes = await app.request('/v1/export/archive?format=json', { headers: hA });
    expect(expJsonRes.status).toBe(200);
    expect(expJsonRes.headers.get('content-disposition')).toContain('attachment;');
    expect(expJsonRes.headers.get('cache-control')).toBe('no-store');
    const expJsonText = await expJsonRes.text();
    for (const forbidden of [
      'phoneHash',
      'phone_hash',
      'phoneEncrypted',
      'phone_encrypted',
      'appleSub',
      'apple_sub',
      'tokenHash',
      'token_hash',
      'codeHash',
      'code_hash',
      'requestIp',
      'request_ip',
    ]) {
      expect(expJsonText).not.toContain(forbidden);
    }

    // Export CSV — formula-injection neutralization
    const expCsvRes = await app.request('/v1/export/archive?format=csv', { headers: hA });
    expect(expCsvRes.status).toBe(200);
    expect(expCsvRes.headers.get('content-type')).toContain('text/csv');
    const csvText = await expCsvRes.text();
    expect(csvText).toContain("'=CMD|");
    expect(csvText).toContain("'\t+SUM(1,2)");
    expect(csvText).toContain("'-1+1");
    expect(csvText).toContain("'@SUM(A1:A2)");
    // CardioSessionInputSchema trims title, so '\t=1+1' becomes '=1+1', still neutralized
    expect(csvText).toContain("'=1+1");
    expect(csvText).toContain("' =HYPERLINK(");
    // Direct check for all leading formula characters including |, \r, \n, \t, and Unicode invisibles
    expect(neutralizeCsvCell('=1')).toBe("'=1");
    expect(neutralizeCsvCell('+1')).toBe("'+1");
    expect(neutralizeCsvCell('-1')).toBe("'-1");
    expect(neutralizeCsvCell('@1')).toBe("'@1");
    expect(neutralizeCsvCell('|cmd')).toBe("'|cmd");
    expect(neutralizeCsvCell('\t=1')).toBe("'\t=1");
    expect(neutralizeCsvCell('\r=1')).toBe("\"'\\r=1\"".replace('\\r', '\r'));
    expect(neutralizeCsvCell('\n=1')).toBe("\"'\\n=1\"".replace('\\n', '\n'));
    expect(neutralizeCsvCell('  =1')).toBe("'  =1");
    expect(neutralizeCsvCell('\u00A0=1')).toBe("'\u00A0=1");
    expect(neutralizeCsvCell('\u200B=1')).toBe("'\u200B=1");
    expect(neutralizeCsvCell('\u202E=1')).toBe("'\u202E=1");
    expect(neutralizeCsvCell('\u2060|cmd')).toBe("'\u2060|cmd");
    expect(neutralizeCsvCell('\uFEFF=1')).toBe("'\uFEFF=1");
    expect(neutralizeCsvCell('\x01=1')).toBe("'\x01=1");

    // Analytics events: all 11 events + fit_file/gpx_file normalization + PII/unknown rejection
    const nowIso = '2026-12-20T12:00:00Z';
    const analyticsBatchRes = await app.request('/v1/analytics/events', {
      method: 'POST',
      headers: hA,
      body: JSON.stringify({
        events: [
          { eventName: 'onboarding_completed', occurredAt: nowIso, properties: { skipped_healthkit: false, has_physiology_profile: true } },
          { eventName: 'healthkit_permission_result', occurredAt: nowIso, properties: { status: 'granted', write_enabled: true } },
          { eventName: 'workout_started', occurredAt: nowIso, properties: { type: 'strength', from_template: true } },
          { eventName: 'workout_completed', occurredAt: nowIso, properties: { type: 'strength', duration_min: 60, is_offline_created: false, pr_count: 2 } },
          { eventName: 'cardio_imported', occurredAt: nowIso, properties: { source: 'fit_file', has_hr: true, has_gps: true, sport_subtype: 'run' } },
          { eventName: 'cardio_imported', occurredAt: nowIso, properties: { source: 'gpx_file', has_hr: false, has_gps: true } },
          { eventName: 'muscle_detail_opened', occurredAt: nowIso, properties: { muscle_id: 'quads', view: 'combined' } },
          { eventName: 'interference_warning_viewed', occurredAt: nowIso, properties: { rule_id: 'INT_01_LEG_HI_RUN', severity: 'danger', screen: 'today' } },
          { eventName: 'traceability_drawer_opened', occurredAt: nowIso, properties: { metric_type: 'acwr', screen: 'load' } },
          { eventName: 'hexagon_card_viewed', occurredAt: nowIso, properties: { is_provisional: false, unlocked_axes_count: 6, tier: 'gold' } },
          { eventName: 'poster_exported', occurredAt: nowIso, properties: { poster_type: 'hybrid_recap', skin: 'transparent_overlay', ratio: '3:4', watermark_enabled: true } },
          { eventName: 'body_nutrition_logged', occurredAt: nowIso, properties: { has_weight: true, protein_status: 'target', source: 'manual' } },
        ],
      }),
    });
    expect(analyticsBatchRes.status).toBe(200);
    const analyticsBatch = AnalyticsEventsResponseSchema.parse(await analyticsBatchRes.json());
    expect(analyticsBatch.accepted).toBe(12);

    // Single-event request works
    const singleAnalytics = await app.request('/v1/analytics/events', {
      method: 'POST',
      headers: hA,
      body: JSON.stringify({ eventName: 'hexagon_card_viewed', occurredAt: nowIso }),
    });
    expect(singleAnalytics.status).toBe(200);

    // Verify fit_file->fit and gpx_file->gpx normalized in PG16
    const cardioEvents = await prisma.analyticsEvent.findMany({
      where: { userId: userA.user.id, eventName: 'cardio_imported' },
    });
    const normalizedSources = cardioEvents
      .map((e) => (e.propertiesJson as { source?: string }).source)
      .sort();
    expect(normalizedSources).toEqual(['fit', 'gpx']);

    // Unknown event & PII leakage rejected with 400
    expect(
      (
        await app.request('/v1/analytics/events', {
          method: 'POST',
          headers: hA,
          body: JSON.stringify({ eventName: 'unknown_event', occurredAt: nowIso }),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await app.request('/v1/analytics/events', {
          method: 'POST',
          headers: hA,
          body: JSON.stringify({
            eventName: 'onboarding_completed',
            occurredAt: nowIso,
            properties: { phone: '+8613800138000' },
          }),
        })
      ).status,
    ).toBe(400);

    // Cross-user isolation: User B gets 404 on User A's sessions & template-from-session
    expect((await app.request('/v1/sessions/pr-str-1', { headers: hB })).status).toBe(404);
    expect(
      (
        await app.request('/v1/sessions/pr-str-1/healthkit-exported', {
          method: 'POST',
          headers: hB,
          body: '{}',
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await app.request('/v1/sessions/pr-str-1/undo-merge', {
          method: 'POST',
          headers: hB,
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await app.request('/v1/templates/from-session/pr-str-1', {
          method: 'POST',
          headers: hB,
          body: '{}',
        })
      ).status,
    ).toBe(404);

    // Unauthenticated & deleted-user 401 across ALL new M4 routes
    expect((await app.request('/v1/users/me', { method: 'DELETE', headers: authHeader(userA.accessToken) })).status).toBe(200);
    const m4Routes: Array<[string, string, string?]> = [
      ['POST', '/v1/sync/mutations', JSON.stringify({ mutations: [{ kind: 'delete_session', mutationId: 'x', clientUpdatedAt: nowIso, payload: { clientId: 'a' } }] })],
      ['GET', '/v1/sessions'],
      ['GET', '/v1/sessions/pr-str-1'],
      ['POST', '/v1/sessions/pr-str-1/healthkit-exported', '{}'],
      ['POST', '/v1/sessions/pr-str-1/undo-merge', '{}'],
      ['POST', '/v1/templates/from-session/pr-str-1', '{}'],
      ['POST', '/v1/cardio/check-duplicate', JSON.stringify({ source: 'manual', sportSubtype: 'run', startedAt: nowIso, durationSec: 1800 })],
      ['GET', '/v1/insights/today'],
      ['GET', '/v1/insights/load-series'],
      ['GET', '/v1/insights/muscle-volume'],
      ['GET', '/v1/insights/hexagon'],
      ['GET', '/v1/insights/exercises/barbell_bench_press/trend'],
      ['GET', '/v1/insights/prs'],
      ['GET', '/v1/body-logs'],
      ['PUT', '/v1/body-logs/2026-12-20', JSON.stringify({ weightKg: 70, source: 'manual' })],
      ['GET', '/v1/export/archive?format=json'],
      ['POST', '/v1/analytics/events', JSON.stringify({ eventName: 'hexagon_card_viewed', occurredAt: nowIso })],
    ];
    for (const [method, path, body] of m4Routes) {
      expect((await app.request(path, { method, body, headers: { 'content-type': 'application/json' } })).status, `unauth ${method} ${path}`).toBe(401);
      expect((await app.request(path, { method, body, headers: hA })).status, `deleted ${method} ${path}`).toBe(401);
    }

    // Confirm all 18 muscle IDs constant sanity
    expect(MUSCLE_IDS).toHaveLength(18);
  });
});
