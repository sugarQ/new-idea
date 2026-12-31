import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { ExerciseRecordSchema, TemplateRecordSchema } from '@forgestride/shared-types';
import { authHeader, createTestHarness, jsonHeaders, loginViaSms } from './helpers';

describe('Matrix F — Templates CRUD, Slug/UUID Resolution & Concurrent Free-Tier Limit', () => {
  const harness = createTestHarness();
  const { app, prisma } = harness;

  afterEach(async () => {
    await harness.resetTrackers();
  });

  afterAll(async () => {
    await harness.dispose();
  });

  async function createCustomExercise(token: string, nameZh = '自定义动作') {
    const res = await app.request('/v1/exercises', {
      method: 'POST',
      headers: jsonHeaders(token),
      body: JSON.stringify({
        nameZh,
        nameEn: 'Custom Move',
        category: 'push',
        equipment: 'dumbbell',
        mechanics: 'isolation',
        weightMode: 'per_hand',
        primaryMuscles: [{ muscleId: 'chest', weight: 1.0 }],
      }),
    });
    expect(res.status).toBe(201);
    return ExerciseRecordSchema.parse(await res.json());
  }

  it('TP-01, TP-02 & TP-03: mixed slug+UUID refs, invalid/archived/foreign refs rejected, ordering & archive resilience', async () => {
    const { auth: userA } = await loginViaSms(harness);
    const { auth: userB } = await loginViaSms(harness);

    const customA = await createCustomExercise(userA.accessToken, 'A专属飞鸟');
    const customB = await createCustomExercise(userB.accessToken, 'B专属弯举');
    const supersetId = randomUUID();

    const createRes = await app.request('/v1/templates', {
      method: 'POST',
      headers: jsonHeaders(userA.accessToken),
      body: JSON.stringify({
        name: 'Upper Hybrid A',
        sortOrder: 1,
        targetType: 'hybrid',
        exercises: [
          {
            exerciseId: 'barbell_back_squat',
            orderIndex: 0,
            supersetGroupId: supersetId,
            targetSets: 4,
            targetRepMin: 5,
            targetRepMax: 8,
            restSec: 150,
          },
          {
            exerciseId: customA.id,
            orderIndex: 1,
            supersetGroupId: supersetId,
            targetSets: 3,
            targetRepMin: 10,
            targetRepMax: 12,
          },
        ],
      }),
    });
    expect(createRes.status).toBe(201);
    const tpl = TemplateRecordSchema.parse(await createRes.json());
    expect(tpl.exercises).toHaveLength(2);
    expect(tpl.exercises[0]?.exerciseSlug).toBe('barbell_back_squat');
    expect(tpl.exercises[1]?.exerciseId).toBe(customA.id);

    // Invalid slug / foreign UUID rejected 400
    expect(
      (
        await app.request('/v1/templates', {
          method: 'POST',
          headers: jsonHeaders(userA.accessToken),
          body: JSON.stringify({
            name: 'Bad Ref',
            exercises: [{ exerciseId: 'nonexistent_slug', orderIndex: 0 }],
          }),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await app.request('/v1/templates', {
          method: 'POST',
          headers: jsonHeaders(userA.accessToken),
          body: JSON.stringify({
            name: 'Foreign Ref',
            exercises: [{ exerciseId: customB.id, orderIndex: 0 }],
          }),
        })
      ).status,
    ).toBe(400);

    // Duplicate orderIndex & targetRepMax < targetRepMin rejected 400
    expect(
      (
        await app.request('/v1/templates', {
          method: 'POST',
          headers: jsonHeaders(userA.accessToken),
          body: JSON.stringify({
            name: 'Dup Order',
            exercises: [
              { exerciseId: 'barbell_back_squat', orderIndex: 0 },
              { exerciseId: 'barbell_bench_press', orderIndex: 0 },
            ],
          }),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await app.request('/v1/templates', {
          method: 'POST',
          headers: jsonHeaders(userA.accessToken),
          body: JSON.stringify({
            name: 'Bad Reps',
            exercises: [{ exerciseId: 'barbell_back_squat', orderIndex: 0, targetRepMin: 12, targetRepMax: 6 }],
          }),
        })
      ).status,
    ).toBe(400);

    // Archive customA -> new template referencing it fails 400, existing template still reads cleanly!
    await app.request(`/v1/exercises/${customA.id}`, {
      method: 'PATCH',
      headers: jsonHeaders(userA.accessToken),
      body: JSON.stringify({ isArchived: true }),
    });
    expect(
      (
        await app.request('/v1/templates', {
          method: 'POST',
          headers: jsonHeaders(userA.accessToken),
          body: JSON.stringify({
            name: 'Archived Ref',
            exercises: [{ exerciseId: customA.id, orderIndex: 0 }],
          }),
        })
      ).status,
    ).toBe(400);

    const listA = (await (await app.request('/v1/templates', { headers: authHeader(userA.accessToken) })).json()) as {
      items: Array<{ id: string; exercises: Array<{ exerciseId: string }> }>;
    };
    expect(listA.items).toHaveLength(1);
    expect(listA.items[0]?.exercises[1]?.exerciseId).toBe(customA.id);

    const listB = (await (await app.request('/v1/templates', { headers: authHeader(userB.accessToken) })).json()) as {
      items: unknown[];
    };
    expect(listB.items).toHaveLength(0);
  });

  it('TP-04 & TP-05: PATCH atomic reorder/replace, cross-tenant 404, invalid UUID 400, and soft DELETE 204', async () => {
    const { auth: userA } = await loginViaSms(harness);
    const { auth: userB } = await loginViaSms(harness);

    const createRes = await app.request('/v1/templates', {
      method: 'POST',
      headers: jsonHeaders(userA.accessToken),
      body: JSON.stringify({
        name: 'Original',
        exercises: [
          { exerciseId: 'barbell_back_squat', orderIndex: 0 },
          { exerciseId: 'barbell_bench_press', orderIndex: 1 },
        ],
      }),
    });
    const tpl = TemplateRecordSchema.parse(await createRes.json());

    // Atomic reorder swapping 0 <-> 1
    const patchRes = await app.request(`/v1/templates/${tpl.id}`, {
      method: 'PATCH',
      headers: jsonHeaders(userA.accessToken),
      body: JSON.stringify({
        name: 'Swapped',
        exercises: [
          { exerciseId: 'barbell_bench_press', orderIndex: 0 },
          { exerciseId: 'barbell_back_squat', orderIndex: 1 },
        ],
      }),
    });
    expect(patchRes.status).toBe(200);
    const patched = TemplateRecordSchema.parse(await patchRes.json());
    expect(patched.name).toBe('Swapped');
    expect(patched.exercises[0]?.exerciseSlug).toBe('barbell_bench_press');
    expect(patched.exercises[1]?.exerciseSlug).toBe('barbell_back_squat');

    // Cross-tenant PATCH/DELETE -> 404; non-UUID -> 400
    expect(
      (
        await app.request(`/v1/templates/${tpl.id}`, {
          method: 'PATCH',
          headers: jsonHeaders(userB.accessToken),
          body: JSON.stringify({ name: 'Steal' }),
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await app.request('/v1/templates/not-a-uuid', {
          method: 'PATCH',
          headers: jsonHeaders(userA.accessToken),
          body: JSON.stringify({ name: 'Bad' }),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await app.request(`/v1/templates/${tpl.id}`, {
          method: 'DELETE',
          headers: authHeader(userB.accessToken),
        })
      ).status,
    ).toBe(404);

    // Soft delete returns 204, hides from GET, second delete returns 404
    expect(
      (
        await app.request(`/v1/templates/${tpl.id}`, {
          method: 'DELETE',
          headers: authHeader(userA.accessToken),
        })
      ).status,
    ).toBe(204);
    const row = await prisma.workoutTemplate.findUniqueOrThrow({ where: { id: tpl.id } });
    expect(row.deletedAt).not.toBeNull();
    expect(
      (
        await app.request(`/v1/templates/${tpl.id}`, {
          method: 'DELETE',
          headers: authHeader(userA.accessToken),
        })
      ).status,
    ).toBe(404);
  });

  it('TP-06 & TP-07: founding_free creates 4+, free tier caps at 3 (frees slot on delete) & blocks concurrent 4th race', async () => {
    const { auth: founding } = await loginViaSms(harness);
    for (let i = 0; i < 4; i += 1) {
      const res = await app.request('/v1/templates', {
        method: 'POST',
        headers: jsonHeaders(founding.accessToken),
        body: JSON.stringify({
          name: `Founding ${i}`,
          exercises: [{ exerciseId: 'barbell_back_squat', orderIndex: 0 }],
        }),
      });
      expect(res.status).toBe(201);
    }

    const { auth: freeUser } = await loginViaSms(harness);
    await prisma.user.update({
      where: { id: freeUser.user.id },
      data: { membershipTier: 'free' },
    });

    const createdIds: string[] = [];
    for (let i = 0; i < 2; i += 1) {
      const res = await app.request('/v1/templates', {
        method: 'POST',
        headers: jsonHeaders(freeUser.accessToken),
        body: JSON.stringify({
          name: `Free ${i}`,
          exercises: [{ exerciseId: 'barbell_bench_press', orderIndex: 0 }],
        }),
      });
      expect(res.status).toBe(201);
      createdIds.push(((await res.json()) as { id: string }).id);
    }

    // Concurrent race from 2 -> fire 5 parallel creates; EXACTLY 1 succeeds (201) and 4 fail (403)
    const race = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        app.request('/v1/templates', {
          method: 'POST',
          headers: jsonHeaders(freeUser.accessToken),
          body: JSON.stringify({
            name: `Race ${i}`,
            exercises: [{ exerciseId: 'barbell_back_squat', orderIndex: 0 }],
          }),
        }),
      ),
    );
    const raceStatuses = race.map((r) => r.status).sort();
    expect(raceStatuses).toEqual([201, 403, 403, 403, 403]);
    expect(
      await prisma.workoutTemplate.count({ where: { userId: freeUser.user.id, deletedAt: null } }),
    ).toBe(3);

    // Delete 1 -> frees slot -> next create returns 201
    expect(
      (
        await app.request(`/v1/templates/${createdIds[0]}`, {
          method: 'DELETE',
          headers: authHeader(freeUser.accessToken),
        })
      ).status,
    ).toBe(204);
    expect(
      (
        await app.request('/v1/templates', {
          method: 'POST',
          headers: jsonHeaders(freeUser.accessToken),
          body: JSON.stringify({
            name: 'Free Replacement',
            exercises: [{ exerciseId: 'barbell_back_squat', orderIndex: 0 }],
          }),
        })
      ).status,
    ).toBe(201);
  });
});
