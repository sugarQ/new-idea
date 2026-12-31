import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { ExerciseRecordSchema } from '@forgestride/shared-types';
import { authHeader, createTestHarness, jsonHeaders, loginViaSms } from './helpers';

describe('Matrix E — Exercises Search, Filters, ETag 304, Isolation & Merged Mutations', () => {
  const harness = createTestHarness();
  const { app, prisma } = harness;

  afterEach(async () => {
    await harness.resetTrackers();
  });

  afterAll(async () => {
    await harness.dispose();
  });

  const validCustomPayload = {
    nameZh: '自定义哑铃飞鸟',
    nameEn: 'Custom Dumbbell Fly',
    aliases: ['zdyfn', 'fly'],
    category: 'push',
    equipment: 'dumbbell',
    mechanics: 'isolation',
    isUnilateral: false,
    weightMode: 'per_hand',
    bodyweightFactor: 0,
    primaryMuscles: [{ muscleId: 'chest', weight: 1.0 }],
    secondaryMuscles: [{ muscleId: 'front_delts', weight: 0.3 }],
    defaultRestSec: 75,
    radarAxis: 'upper_push',
    radarBenchmarkRatio: 0.8,
  };

  it('EX-01, EX-02 & EX-03: lists 150 built-ins, supports ZH/EN/pinyin literal search & filters', async () => {
    const { auth } = await loginViaSms(harness);
    const listRes = await app.request('/v1/exercises', { headers: authHeader(auth.accessToken) });
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { items: unknown[] };
    expect(listBody.items).toHaveLength(150);
    const firstParsed = ExerciseRecordSchema.parse(listBody.items[0]);
    expect(firstParsed.ownerUserId).toBeNull();

    // Pinyin initials glsd -> barbell_back_squat
    for (const q of ['glsd', 'sd', '深蹲', 'squat']) {
      const res = await app.request(`/v1/exercises?q=${encodeURIComponent(q)}`, {
        headers: authHeader(auth.accessToken),
      });
      expect(res.status).toBe(200);
      const { items } = (await res.json()) as { items: Array<{ slug: string | null }> };
      expect(items.some((e) => e.slug === 'barbell_back_squat'), `Query ${q} missed squat`).toBe(true);
    }

    // Literal wildcard / ReDoS strings return empty safely
    for (const hostile of ['%', '.*', '(a+)+$']) {
      const res = await app.request(`/v1/exercises?q=${encodeURIComponent(hostile)}`, {
        headers: authHeader(auth.accessToken),
      });
      expect(res.status).toBe(200);
      const { items } = (await res.json()) as { items: unknown[] };
      expect(items).toHaveLength(0);
    }

    // Underscore matches only rows literally containing '_' (not SQL LIKE single-char wildcard matching all 150)
    const underscoreRes = await app.request('/v1/exercises?q=_', {
      headers: authHeader(auth.accessToken),
    });
    expect(underscoreRes.status).toBe(200);
    const underscoreItems = (
      (await underscoreRes.json()) as {
        items: Array<{ slug: string | null; nameZh: string; nameEn: string; aliases: string[] }>;
      }
    ).items;
    expect(underscoreItems.length).toBeLessThan(150);
    expect(
      underscoreItems.every(
        (e) =>
          (e.slug ?? '').includes('_') ||
          e.nameZh.includes('_') ||
          e.nameEn.includes('_') ||
          e.aliases.some((a) => a.includes('_')),
      ),
    ).toBe(true);

    // Filters
    const quadsRes = await app.request('/v1/exercises?muscle=quads&q=&category=', {
      headers: authHeader(auth.accessToken),
    });
    expect(quadsRes.status).toBe(200);
    const quads = ((await quadsRes.json()) as { items: Array<{ primaryMuscles: Array<{ muscleId: string }> }> }).items;
    expect(quads.length).toBeGreaterThan(0);
    expect(quads.every((e) => e.primaryMuscles.some((m) => m.muscleId === 'quads'))).toBe(true);

    const smithRes = await app.request('/v1/exercises?equipment=smith', {
      headers: authHeader(auth.accessToken),
    });
    expect(((await smithRes.json()) as { items: unknown[] }).items.length).toBeGreaterThanOrEqual(6);

    const ergRes = await app.request('/v1/exercises?category=functional&equipment=erg', {
      headers: authHeader(auth.accessToken),
    });
    expect(((await ergRes.json()) as { items: unknown[] }).items.length).toBeGreaterThanOrEqual(1);
  });

  it('EX-04: user-scoped weak ETag + RFC 9110 If-None-Match returns 304 and invalidates only for mutating user', async () => {
    const { auth: userA } = await loginViaSms(harness);
    const { auth: userB } = await loginViaSms(harness);

    const a1 = await app.request('/v1/exercises', { headers: authHeader(userA.accessToken) });
    const b1 = await app.request('/v1/exercises', { headers: authHeader(userB.accessToken) });
    const etagA = a1.headers.get('etag');
    const etagB = b1.headers.get('etag');
    expect(etagA).toMatch(/^W\/"[0-9a-f]{32}"$/);
    expect(a1.headers.get('vary')).toContain('Authorization');
    expect(a1.headers.get('cache-control')).toContain('private');
    expect(etagA).not.toBe(etagB);

    // Exact match -> 304
    const hit1 = await app.request('/v1/exercises', {
      headers: { ...authHeader(userA.accessToken), 'if-none-match': etagA as string },
    });
    expect(hit1.status).toBe(304);
    expect(await hit1.text()).toBe('');

    // Strong flip + multi-tag list + wildcard -> 304
    const strongA = (etagA as string).replace(/^W\//, '');
    expect(
      (
        await app.request('/v1/exercises', {
          headers: { ...authHeader(userA.accessToken), 'if-none-match': `"other", ${strongA}` },
        })
      ).status,
    ).toBe(304);
    expect(
      (
        await app.request('/v1/exercises', {
          headers: { ...authHeader(userA.accessToken), 'if-none-match': '*' },
        })
      ).status,
    ).toBe(304);

    // Malformed / non-matching header -> 200
    expect(
      (
        await app.request('/v1/exercises', {
          headers: { ...authHeader(userA.accessToken), 'if-none-match': 'W/"deadbeef"' },
        })
      ).status,
    ).toBe(200);

    // User A creates custom exercise -> User A ETag changes (200), User B stays 304
    const createRes = await app.request('/v1/exercises', {
      method: 'POST',
      headers: jsonHeaders(userA.accessToken),
      body: JSON.stringify(validCustomPayload),
    });
    expect(createRes.status).toBe(201);

    const a2 = await app.request('/v1/exercises', {
      headers: { ...authHeader(userA.accessToken), 'if-none-match': etagA as string },
    });
    expect(a2.status).toBe(200);
    const b2 = await app.request('/v1/exercises', {
      headers: { ...authHeader(userB.accessToken), 'if-none-match': etagB as string },
    });
    expect(b2.status).toBe(304);
  });

  it('EX-05, EX-06, EX-07, EX-08 & EX-09: create, built-in 403, IDOR 404, merged validation & archive', async () => {
    const { auth: userA } = await loginViaSms(harness);
    const { auth: userB } = await loginViaSms(harness);

    // strictObject rejects slug/ownerUserId
    expect(
      (
        await app.request('/v1/exercises', {
          method: 'POST',
          headers: jsonHeaders(userA.accessToken),
          body: JSON.stringify({ ...validCustomPayload, slug: 'hack_slug' }),
        })
      ).status,
    ).toBe(400);

    const createdRes = await app.request('/v1/exercises', {
      method: 'POST',
      headers: jsonHeaders(userA.accessToken),
      body: JSON.stringify(validCustomPayload),
    });
    expect(createdRes.status).toBe(201);
    const created = ExerciseRecordSchema.parse(await createdRes.json());
    expect(created.slug).toBeNull();
    expect(created.ownerUserId).toBe(userA.user.id);

    // Visible to User A (151), invisible to User B (150)
    expect(
      ((await (await app.request('/v1/exercises', { headers: authHeader(userA.accessToken) })).json()) as { items: unknown[] }).items,
    ).toHaveLength(151);
    expect(
      ((await (await app.request('/v1/exercises', { headers: authHeader(userB.accessToken) })).json()) as { items: unknown[] }).items,
    ).toHaveLength(150);

    // Built-in immutability: 403 by slug AND by UUID
    const squat = await prisma.exercise.findUniqueOrThrow({ where: { slug: 'barbell_back_squat' } });
    expect(
      (
        await app.request('/v1/exercises/barbell_back_squat', {
          method: 'PATCH',
          headers: jsonHeaders(userA.accessToken),
          body: JSON.stringify({ nameZh: '篡改深蹲' }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(`/v1/exercises/${squat.id}`, {
          method: 'PATCH',
          headers: jsonHeaders(userA.accessToken),
          body: JSON.stringify({ nameZh: '篡改深蹲' }),
        })
      ).status,
    ).toBe(403);

    // Cross-tenant IDOR -> 404 (not 403)
    expect(
      (
        await app.request(`/v1/exercises/${created.id}`, {
          method: 'PATCH',
          headers: jsonHeaders(userB.accessToken),
          body: JSON.stringify({ nameZh: '越权修改' }),
        })
      ).status,
    ).toBe(404);

    // Merged validation rejects overlap, bodyweightFactor mismatch, per_hand on barbell, radarAxis=null with ratio
    expect(
      (
        await app.request(`/v1/exercises/${created.id}`, {
          method: 'PATCH',
          headers: jsonHeaders(userA.accessToken),
          body: JSON.stringify({ secondaryMuscles: [{ muscleId: 'chest', weight: 0.4 }] }),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await app.request(`/v1/exercises/${created.id}`, {
          method: 'PATCH',
          headers: jsonHeaders(userA.accessToken),
          body: JSON.stringify({ weightMode: 'assisted' }),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await app.request(`/v1/exercises/${created.id}`, {
          method: 'PATCH',
          headers: jsonHeaders(userA.accessToken),
          body: JSON.stringify({ equipment: 'barbell' }),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await app.request(`/v1/exercises/${created.id}`, {
          method: 'PATCH',
          headers: jsonHeaders(userA.accessToken),
          body: JSON.stringify({ radarAxis: null }),
        })
      ).status,
    ).toBe(400);

    // Clearing both radarAxis and radarBenchmarkRatio succeeds
    expect(
      (
        await app.request(`/v1/exercises/${created.id}`, {
          method: 'PATCH',
          headers: jsonHeaders(userA.accessToken),
          body: JSON.stringify({ radarAxis: null, radarBenchmarkRatio: null }),
        })
      ).status,
    ).toBe(200);

    // Archive custom exercise
    expect(
      (
        await app.request(`/v1/exercises/${created.id}`, {
          method: 'PATCH',
          headers: jsonHeaders(userA.accessToken),
          body: JSON.stringify({ isArchived: true }),
        })
      ).status,
    ).toBe(200);
    expect(
      ((await (await app.request('/v1/exercises', { headers: authHeader(userA.accessToken) })).json()) as { items: unknown[] }).items,
    ).toHaveLength(150);
    expect(
      ((await (await app.request('/v1/exercises?includeArchived=true', { headers: authHeader(userA.accessToken) })).json()) as { items: unknown[] }).items,
    ).toHaveLength(151);
    expect(
      ((await (await app.request('/v1/exercises?includeArchived=true', { headers: authHeader(userB.accessToken) })).json()) as { items: unknown[] }).items,
    ).toHaveLength(150);
  });
});
