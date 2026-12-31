import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { seedExercises } from '../../prisma/seed';
import { createTestHarness } from './helpers';

describe('Matrix A — Schema, Partial Indexes, CHECK Constraints & Seed Idempotency', () => {
  const harness = createTestHarness();
  const { prisma } = harness;

  afterEach(async () => {
    await harness.resetTrackers();
  });

  afterAll(async () => {
    await harness.dispose();
  });

  async function createBareUser() {
    const user = await prisma.user.create({
      data: { nickname: 'DB Test User' },
    });
    harness.trackedUserIds.add(user.id);
    return user;
  }

  it('DB-01: all 14 tables and required partial indexes exist in PostgreSQL 16', async () => {
    const tables = await prisma.$queryRaw<Array<{ table_name: string }>>`
      SELECT table_name
      FROM information_schema.tables
      WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
    `;
    const names = new Set(tables.map((t) => t.table_name));
    const expected = [
      'users',
      'exercises',
      'workout_templates',
      'workout_template_exercises',
      'workout_sessions',
      'strength_sets',
      'cardio_metrics',
      'daily_load_snapshots',
      'personal_records',
      'body_nutrition_logs',
      'entitlements_ledger',
      'auth_refresh_tokens',
      'sms_otp_codes',
      'analytics_events',
    ];
    for (const tableName of expected) {
      expect(names.has(tableName), `Missing table ${tableName}`).toBe(true);
    }

    const indexes = await prisma.$queryRaw<Array<{ indexname: string; indexdef: string }>>`
      SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public'
    `;
    const idxMap = new Map(indexes.map((i) => [i.indexname, i.indexdef]));

    expect(idxMap.get('uq_sessions_user_source_ext')).toMatch(/UNIQUE INDEX/i);
    expect(idxMap.get('uq_sessions_user_source_ext')).toMatch(/external_id IS NOT NULL/i);
    expect(idxMap.get('uq_sessions_user_source_ext')).toMatch(/deleted_at IS NULL/i);
    expect(idxMap.get('idx_exercises_owner')).toMatch(/is_archived = false/i);
    expect(idxMap.get('idx_sessions_user_time')).toMatch(/deleted_at IS NULL/i);
    expect(idxMap.get('idx_pr_user_current')).toMatch(/is_current = true/i);
    expect(idxMap.get('uq_pr_user_current_best')).toMatch(/UNIQUE INDEX/i);
    expect(idxMap.get('idx_templates_user_active')).toMatch(/deleted_at IS NULL/i);
    expect(idxMap.get('idx_refresh_tokens_user_active')).toMatch(/revoked_at IS NULL/i);
  });

  it('DB-02 & DB-03: seedExercises populates 150 verified built-in rows and is UUID-idempotent on re-run', async () => {
    const first = await seedExercises(prisma);
    expect(first.totalCount).toBe(150);
    expect(first.builtInCount).toBe(150);

    const beforeRows = await prisma.exercise.findMany({
      where: { ownerUserId: null },
      select: { id: true, slug: true, aliases: true, radarAxis: true, radarBenchmarkRatio: true, isArchived: true },
    });
    expect(beforeRows).toHaveLength(150);
    const idBySlugBefore = new Map(beforeRows.map((r) => [r.slug, r.id]));

    const squat = beforeRows.find((r) => r.slug === 'barbell_back_squat');
    expect(squat).toBeDefined();
    expect(squat?.aliases).toContain('glsd');
    expect(squat?.aliases).not.toContain('gldd');

    const legPress = beforeRows.find((r) => r.slug === 'leg_press');
    expect(legPress?.radarAxis).toBe('lower_strength');
    expect(Number(legPress?.radarBenchmarkRatio)).toBe(0.55);

    const second = await seedExercises(prisma);
    expect(second.builtInCount).toBe(150);

    const afterRows = await prisma.exercise.findMany({
      where: { ownerUserId: null },
      select: { id: true, slug: true },
    });
    expect(afterRows).toHaveLength(150);
    for (const row of afterRows) {
      expect(row.id).toBe(idBySlugBefore.get(row.slug));
    }
  });

  it('DB-04: uq_sessions_user_source_ext enforces partial uniqueness excluding soft-deleted & NULL external_id', async () => {
    const user = await createBareUser();
    const now = new Date();
    const end = new Date(now.getTime() + 1800_000);

    const first = await prisma.workoutSession.create({
      data: {
        userId: user.id,
        clientId: `c1-${randomUUID()}`,
        sessionType: 'cardio',
        sportSubtype: 'run',
        title: 'Morning Run',
        source: 'fit_file',
        externalId: 'sha-abc',
        startedAt: now,
        endedAt: end,
        durationSec: 1800,
        clientUpdatedAt: now,
      },
    });

    await expect(
      prisma.workoutSession.create({
        data: {
          userId: user.id,
          clientId: `c2-${randomUUID()}`,
          sessionType: 'cardio',
          sportSubtype: 'run',
          title: 'Dup Run',
          source: 'fit_file',
          externalId: 'sha-abc',
          startedAt: now,
          endedAt: end,
          durationSec: 1800,
          clientUpdatedAt: now,
        },
      }),
    ).rejects.toSatisfy((e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002');

    // Soft-delete first -> re-inserting same externalId succeeds
    await prisma.workoutSession.update({
      where: { id: first.id },
      data: { deletedAt: now },
    });

    const reimported = await prisma.workoutSession.create({
      data: {
        userId: user.id,
        clientId: `c3-${randomUUID()}`,
        sessionType: 'cardio',
        sportSubtype: 'run',
        title: 'Reimported Run',
        source: 'fit_file',
        externalId: 'sha-abc',
        startedAt: now,
        endedAt: end,
        durationSec: 1800,
        clientUpdatedAt: now,
      },
    });
    expect(reimported.id).not.toBe(first.id);

    // Multiple manual rows with external_id = NULL succeed
    await prisma.workoutSession.create({
      data: {
        userId: user.id,
        clientId: 'manual-null-1',
        sessionType: 'strength',
        title: 'Manual 1',
        source: 'manual',
        externalId: null,
        startedAt: now,
        endedAt: end,
        durationSec: 1800,
        clientUpdatedAt: now,
      },
    });
    await prisma.workoutSession.create({
      data: {
        userId: user.id,
        clientId: 'manual-null-2',
        sessionType: 'strength',
        title: 'Manual 2',
        source: 'manual',
        externalId: null,
        startedAt: now,
        endedAt: end,
        durationSec: 1800,
        clientUpdatedAt: now,
      },
    });
  });

  it('DB-05: personal_records enforces non-null exercise_key consistency & single current best', async () => {
    const user = await createBareUser();
    const squat = await prisma.exercise.findUniqueOrThrow({ where: { slug: 'barbell_back_squat' } });
    const now = new Date();
    const end = new Date(now.getTime() + 1800_000);
    const s1 = await prisma.workoutSession.create({
      data: {
        userId: user.id,
        clientId: 'pr-sess-1',
        sessionType: 'cardio',
        sportSubtype: 'run',
        title: '5K Run 1',
        source: 'manual',
        startedAt: now,
        endedAt: end,
        durationSec: 1500,
        clientUpdatedAt: now,
      },
    });
    const s2 = await prisma.workoutSession.create({
      data: {
        userId: user.id,
        clientId: 'pr-sess-2',
        sessionType: 'cardio',
        sportSubtype: 'run',
        title: '5K Run 2',
        source: 'manual',
        startedAt: now,
        endedAt: end,
        durationSec: 1400,
        clientUpdatedAt: now,
      },
    });

    await prisma.personalRecord.create({
      data: {
        userId: user.id,
        sessionId: s1.id,
        exerciseId: null,
        exerciseKey: 'cardio',
        recordType: 'cardio_5k',
        value: 1500,
        achievedAt: now,
        isCurrent: true,
      },
    });

    // Duplicate same (user, session, recordType, exerciseKey) fails P2002
    await expect(
      prisma.personalRecord.create({
        data: {
          userId: user.id,
          sessionId: s1.id,
          exerciseId: null,
          exerciseKey: 'cardio',
          recordType: 'cardio_5k',
          value: 1490,
          achievedAt: now,
          isCurrent: false,
        },
      }),
    ).rejects.toSatisfy((e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002');

    // Second is_current = true fails uq_pr_user_current_best
    await expect(
      prisma.personalRecord.create({
        data: {
          userId: user.id,
          sessionId: s2.id,
          exerciseId: null,
          exerciseKey: 'cardio',
          recordType: 'cardio_5k',
          value: 1400,
          achievedAt: now,
          isCurrent: true,
        },
      }),
    ).rejects.toSatisfy((e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002');

    // Mismatched exercise_key fails CHECK
    await expect(
      prisma.personalRecord.create({
        data: {
          userId: user.id,
          sessionId: s2.id,
          exerciseId: null,
          exerciseKey: '',
          recordType: 'cardio_5k',
          value: 1400,
          achievedAt: now,
          isCurrent: false,
        },
      }),
    ).rejects.toThrow();

    await expect(
      prisma.personalRecord.create({
        data: {
          userId: user.id,
          sessionId: s2.id,
          exerciseId: null,
          exerciseKey: squat.id,
          recordType: 'e1rm',
          value: 120,
          achievedAt: now,
          isCurrent: true,
        },
      }),
    ).rejects.toThrow();
  });

  it('DB-06, DB-07, DB-08 & DB-09: session checks, numeric boundaries, FK actions, owner/slug & OTP attempt checks', async () => {
    const user = await createBareUser();
    const squat = await prisma.exercise.findUniqueOrThrow({ where: { slug: 'barbell_back_squat' } });
    const now = new Date();
    const end = new Date(now.getTime() + 1800_000);

    // Non-UUID clientId succeeds
    const s = await prisma.workoutSession.create({
      data: {
        userId: user.id,
        clientId: 'offline-sess-001',
        sessionType: 'strength',
        title: 'Push',
        source: 'manual',
        startedAt: now,
        endedAt: end,
        durationSec: 1800,
        clientUpdatedAt: now,
      },
    });

    // Self-merge fails CHECK
    await expect(
      prisma.workoutSession.update({
        where: { id: s.id },
        data: { mergedIntoSessionId: s.id },
      }),
    ).rejects.toThrow();

    // Cardio without sport_subtype fails CHECK
    await expect(
      prisma.workoutSession.create({
        data: {
          userId: user.id,
          clientId: 'bad-cardio-1',
          sessionType: 'cardio',
          sportSubtype: null,
          title: 'Bad',
          source: 'manual',
          startedAt: now,
          endedAt: end,
          durationSec: 600,
          clientUpdatedAt: now,
        },
      }),
    ).rejects.toThrow();

    // Duplicate (user_id, client_id) fails P2002
    await expect(
      prisma.workoutSession.create({
        data: {
          userId: user.id,
          clientId: 'offline-sess-001',
          sessionType: 'strength',
          title: 'Dup',
          source: 'manual',
          startedAt: now,
          endedAt: end,
          durationSec: 1800,
          clientUpdatedAt: now,
        },
      }),
    ).rejects.toSatisfy((e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002');

    // Numeric boundaries: radar_benchmark_ratio = 10 succeeds; 10.001 fails CHECK
    const maxRatio = await prisma.exercise.create({
      data: {
        ownerUserId: user.id,
        slug: null,
        nameZh: '极限比例测试',
        nameEn: 'Max Ratio Test',
        aliases: [],
        category: 'lower',
        equipment: 'barbell',
        mechanics: 'compound',
        weightMode: 'total',
        bodyweightFactor: 0,
        primaryMuscles: [{ muscleId: 'quads', weight: 1.0 }],
        secondaryMuscles: [],
        radarAxis: 'lower_strength',
        radarBenchmarkRatio: 10,
      },
    });
    expect(Number(maxRatio.radarBenchmarkRatio)).toBe(10);

    await expect(
      prisma.exercise.update({
        where: { id: maxRatio.id },
        data: { radarBenchmarkRatio: 10.001 },
      }),
    ).rejects.toThrow();

    // StrengthSet weight_input_kg = 1500.50 succeeds; Restrict prevents deleting referenced exercise
    await prisma.strengthSet.create({
      data: {
        sessionId: s.id,
        clientId: 'set-offline-1',
        exerciseId: maxRatio.id,
        orderIndex: 0,
        setIndex: 1,
        weightInputKg: 1500.5,
        weightEffectiveKg: 1500.5,
        reps: 5,
      },
    });
    await expect(prisma.exercise.delete({ where: { id: maxRatio.id } })).rejects.toThrow();

    // Polyline > 16384 UTF-8 bytes fails CHECK
    const cardioSess = await prisma.workoutSession.create({
      data: {
        userId: user.id,
        clientId: 'cardio-poly-1',
        sessionType: 'cardio',
        sportSubtype: 'run',
        title: 'Long Polyline',
        source: 'gpx_file',
        startedAt: now,
        endedAt: end,
        durationSec: 1800,
        clientUpdatedAt: now,
      },
    });
    await expect(
      prisma.cardioMetric.create({
        data: {
          sessionId: cardioSess.id,
          routePolyline: 'a'.repeat(16385),
        },
      }),
    ).rejects.toThrow();

    // Deleting winner sets loser's mergedIntoSessionId = NULL
    const loser = await prisma.workoutSession.create({
      data: {
        userId: user.id,
        clientId: 'cardio-loser-1',
        sessionType: 'cardio',
        sportSubtype: 'run',
        title: 'Loser',
        source: 'manual',
        mergedIntoSessionId: cardioSess.id,
        startedAt: now,
        endedAt: end,
        durationSec: 1800,
        clientUpdatedAt: now,
      },
    });
    await prisma.workoutSession.delete({ where: { id: cardioSess.id } });
    const loserReloaded = await prisma.workoutSession.findUniqueOrThrow({ where: { id: loser.id } });
    expect(loserReloaded.mergedIntoSessionId).toBeNull();

    // Deleting template sets workout_sessions.template_id = NULL without deleting session
    const tpl = await prisma.workoutTemplate.create({
      data: {
        userId: user.id,
        name: 'Temp Tpl',
        exercises: { create: [{ exerciseId: squat.id, orderIndex: 0 }] },
      },
    });
    await prisma.workoutSession.update({
      where: { id: s.id },
      data: { templateId: tpl.id },
    });
    await prisma.workoutTemplate.delete({ where: { id: tpl.id } });
    const sReloaded = await prisma.workoutSession.findUniqueOrThrow({ where: { id: s.id } });
    expect(sReloaded.templateId).toBeNull();

    // chk_exercises_owner_slug
    await expect(
      prisma.exercise.create({
        data: {
          ownerUserId: user.id,
          slug: 'illegal_custom_slug',
          nameZh: '非法',
          nameEn: 'Illegal',
          aliases: [],
          category: 'push',
          equipment: 'barbell',
          mechanics: 'compound',
          weightMode: 'total',
          bodyweightFactor: 0,
          primaryMuscles: [{ muscleId: 'chest', weight: 1.0 }],
        },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.exercise.create({
        data: {
          ownerUserId: null,
          slug: null,
          nameZh: '非法内置',
          nameEn: 'Illegal Builtin',
          aliases: [],
          category: 'push',
          equipment: 'barbell',
          mechanics: 'compound',
          weightMode: 'total',
          bodyweightFactor: 0,
          primaryMuscles: [{ muscleId: 'chest', weight: 1.0 }],
        },
      }),
    ).rejects.toThrow();

    // chk_otp_attempts <= 5
    await expect(
      prisma.smsOtpCode.create({
        data: {
          phoneHash: 'f'.repeat(64),
          codeHash: 'e'.repeat(64),
          attempts: 6,
          requestIp: '127.0.0.1',
          expiresAt: end,
        },
      }),
    ).rejects.toThrow();
  });
});
