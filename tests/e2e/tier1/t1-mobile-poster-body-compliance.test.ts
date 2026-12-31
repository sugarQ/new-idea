import { describe, expect, it } from 'vitest';
import {
  AnalyticsEventsResponseSchema,
  BodyLogRecordSchema,
  BodyNutritionLogInputSchema,
  POSTER_TEXT_COLORS,
  POSTER_TYPES,
  SyncMutationsResponseSchema,
  type BodyLogRecord,
} from '@forgestride/shared-types';
import {
  apiRequest,
  assertRequestId,
  assertSchema,
  isJsonMediaType,
} from '../helpers/api-client';
import { loginWithSmsMock, makeUniqueCnPhone } from '../helpers/auth';
import {
  extractPlistAccessedApiTypes,
  extractTopLevelPlistDictEntries,
  getExpoPublicConfig,
  listFilesRecursive,
  readRepoFileByAbsPath,
  readRepoText,
  repoFileExists,
  repoPath,
  stripCodeComments,
} from '../helpers/repo-paths';
import {
  EXPECTED_ANALYTICS_EVENTS,
  formatDateInTimeZone,
  uniqueClientId,
} from '../helpers/test-data';
import { parseTokenObjectFromSource } from '../helpers/wcag';

function parseBodyLogListResponse(data: unknown, context: string): BodyLogRecord[] {
  const rawItems = Array.isArray(data)
    ? data
    : data && typeof data === 'object' && Array.isArray((data as { items?: unknown }).items)
      ? (data as { items: unknown[] }).items
      : null;
  if (rawItems === null) {
    throw new Error(`${context}: expected BodyLogRecord[] or { items: BodyLogRecord[] }`);
  }
  return rawItems.map((item, idx) =>
    assertSchema(BodyLogRecordSchema, item, `${context}[${idx}]`)
  );
}

describe('Tier 1 — Mobile Shell, Tokens, Poster Studio, Body/Nutrition, Export & Compliance (F-07..F-10, F-55..F-60, F-63, F-65, F-66)', () => {
  it('[F-07] 4-Tab bottom nav shell exists with exact Chinese labels (今日/训练/洞察/我的) and index redirect', () => {
    for (const tab of ['today.tsx', 'train.tsx', 'insights.tsx', 'profile.tsx']) {
      expect(repoFileExists('apps', 'mobile', 'app', '(tabs)', tab)).toBe(true);
    }
    const tabsLayout = stripCodeComments(
      readRepoText('apps', 'mobile', 'app', '(tabs)', '_layout.tsx'),
      '_layout.tsx'
    );
    for (const label of ['今日', '训练', '洞察', '我的']) {
      expect(tabsLayout).toContain(`title: '${label}'`);
    }
    const indexSrc = stripCodeComments(readRepoText('apps', 'mobile', 'app', 'index.tsx'), 'index.tsx');
    expect(indexSrc).toContain('/(tabs)/today');

    const tabFiles = listFilesRecursive(repoPath('apps', 'mobile', 'app', '(tabs)')).filter(
      (f) => f.endsWith('.tsx') && !f.endsWith('_layout.tsx')
    );
    expect(tabFiles).toHaveLength(4);
  });

  it('[F-08] Dark Tactical and Swiss Light design tokens match PRD §4.1 verbatim', () => {
    const tokensSrc = readRepoText('apps', 'mobile', 'src', 'theme', 'tokens.ts');
    const dark = parseTokenObjectFromSource(tokensSrc, 'DARK_TOKENS');
    const light = parseTokenObjectFromSource(tokensSrc, 'LIGHT_TOKENS');

    expect(dark.bgCanvas).toBe('#0A0B0E');
    expect(dark.bgSurface).toBe('#13161C');
    expect(dark.bgElevated).toBe('#1C2029');
    expect(dark.textPrimary).toBe('#F4F6FA');
    expect(dark.brandAccent).toBe('#C6FF00');
    expect(dark.semanticCardio).toBe('#38BDF8');

    expect(light.bgCanvas).toBe('#F6F6F3');
    expect(light.bgSurface).toBe('#FFFFFF');
    expect(light.bgElevated).toBe('#EFEFE9');
    expect(light.textPrimary).toBe('#111318');
    expect(light.semanticCardio).toBe('#03629A');
  });

  it('[F-09] tabularNumsStyle is defined and HapticsAdapter exposes 4 tactile methods (M5)', () => {
    const tokensSrc = stripCodeComments(
      readRepoText('apps', 'mobile', 'src', 'theme', 'tokens.ts'),
      'tokens.ts'
    );
    expect(tokensSrc).toContain('tabular-nums');

    const serviceFiles = listFilesRecursive(repoPath('apps', 'mobile', 'src', 'services'));
    const hapticsFile = serviceFiles.find((f) => f.toLowerCase().includes('haptic'));
    expect(hapticsFile, 'Missing apps/mobile/src/services/*haptics* adapter (pending M5)').toBeTruthy();
    const src = stripCodeComments(readRepoFileByAbsPath(hapticsFile!), hapticsFile!);
    for (const method of ['impactLight', 'timerComplete', 'prSuccess', 'selection']) {
      expect(src).toContain(method);
    }
  });

  it('[F-10] Two-layer TraceabilityDrawer component exists with formula breakdown and scientific references (M6)', () => {
    const compFiles = listFilesRecursive(repoPath('apps', 'mobile', 'src', 'components'));
    const drawerFile = compFiles.find((f) => f.toLowerCase().includes('traceability'));
    expect(drawerFile, 'Missing TraceabilityDrawer component (pending M6)').toBeTruthy();
    const src = stripCodeComments(readRepoFileByAbsPath(drawerFile!), drawerFile!);
    expect(src).toMatch(/Epley|Banister|Edwards|Williams|Daniels|Israetel/);
    expect(src).toMatch(/formulaId|formulaText/);
  });

  it('[F-55][F-56][F-57][F-58] Poster Studio screen & renderer define 4 content types, 3 skins, 3 colors, 3 locked ratios, font gate, watermark & cleanup (M6)', () => {
    expect([...POSTER_TYPES]).toEqual([
      'strength_session',
      'cardio_session',
      'hybrid_recap',
      'hexagon_card',
    ]);
    expect([...POSTER_TEXT_COLORS]).toEqual(['white', 'black', 'lime']);

    expect(repoFileExists('apps', 'mobile', 'app', 'poster', 'studio.tsx')).toBe(true);
    const serviceFiles = listFilesRecursive(repoPath('apps', 'mobile', 'src', 'services'));
    const posterFile = serviceFiles.find((f) => f.toLowerCase().includes('poster'));
    expect(
      posterFile,
      'Missing poster-renderer service under apps/mobile/src/services/ (pending M6)'
    ).toBeTruthy();

    const combined =
      stripCodeComments(readRepoText('apps', 'mobile', 'app', 'poster', 'studio.tsx'), 'studio.tsx') +
      '\n' +
      stripCodeComments(readRepoFileByAbsPath(posterFile!), posterFile!);

    for (const marker of [
      'strength_session',
      'cardio_session',
      'hybrid_recap',
      'hexagon_card',
      'cyber_dark',
      'swiss_editorial',
      'transparent_overlay',
      'lime',
      '1242',
      '1656',
      '1080',
      '1920',
      'cleanupTempFiles',
      'saveToPhotos',
      'shareFile',
    ]) {
      expect(combined, `Poster Studio missing "${marker}"`).toContain(marker);
    }
    expect(combined).toMatch(/fontsLoaded|fontLoaded|useFonts/);
  });

  it('[F-59] Body & nutrition log schema and PUT/GET /v1/body-logs compute lean mass, 7d MA, and protein target', async () => {
    const targetDate = formatDateInTimeZone(Date.now() - 86_400_000, 'Asia/Shanghai');
    const valid = BodyNutritionLogInputSchema.safeParse({
      localDate: targetDate,
      weightKg: 75,
      bodyFatPct: 14,
      proteinGrams: 140,
      proteinStatus: 'target',
      source: 'manual',
    });
    expect(valid.success).toBe(true);

    const { session } = await loginWithSmsMock(makeUniqueCnPhone(59001));
    const profilePatch = await apiRequest('PATCH', '/v1/users/me', {
      token: session.accessToken,
      body: { currentWeightKg: 75, proteinTargetGPerKg: 1.8 },
    });
    expect(profilePatch.status).toBe(200);

    const putRes = await apiRequest('PUT', `/v1/body-logs/${targetDate}`, {
      token: session.accessToken,
      body: {
        weightKg: 75,
        bodyFatPct: 14,
        proteinGrams: 140,
        proteinStatus: 'target',
        source: 'manual',
      },
    });
    expect(putRes.status).toBe(200);
    assertRequestId(putRes, `PUT /v1/body-logs/${targetDate}`);
    assertSchema(BodyLogRecordSchema, putRes.data, `PUT /v1/body-logs/${targetDate}`);

    const getRes = await apiRequest('GET', '/v1/body-logs', {
      token: session.accessToken,
      query: { range: '90d' },
    });
    expect(getRes.status).toBe(200);
    assertRequestId(getRes, 'GET /v1/body-logs');
    const items = parseBodyLogListResponse(getRes.data, 'GET /v1/body-logs');
    expect(items.length).toBeGreaterThanOrEqual(1);
    const row = items.find((r) => r.localDate === targetDate);
    expect(row).toBeDefined();
    // Unconditional assertions — no silent if-guard hiding missing fields!
    expect(row!.weightKg).toBe(75);
    expect(row!.leanMassKg).toBeCloseTo(75 * 0.86, 2);
    expect(row!.weight7dMaKg).toBeCloseTo(75, 2);
    expect(row!.proteinGrams).toBe(140);
    expect(row!.proteinStatus).toBe('target');
  });

  it('[F-60] Dual-axis body/nutrition vs weekly load AU insights screen exists (M6)', () => {
    expect(repoFileExists('apps', 'mobile', 'app', 'insights', 'body.tsx')).toBe(true);
    const bodyScreen = stripCodeComments(
      readRepoText('apps', 'mobile', 'app', 'insights', 'body.tsx'),
      'body.tsx'
    );
    expect(bodyScreen).toMatch(/body-logs|bodyLogs|protein|瘦体重|蛋白/);
    expect(bodyScreen).toMatch(/load|AU|负荷/);
  });

  it('[F-63] GET /v1/export/archive supports valid JSON and non-empty CSV with attachment header', async () => {
    const { phone, session } = await loginWithSmsMock(makeUniqueCnPhone(63001));
    const syncRes = await apiRequest('POST', '/v1/sync/mutations', {
      token: session.accessToken,
      body: {
        mutations: [
          {
            kind: 'upsert_strength_session',
            mutationId: uniqueClientId('f63-m'),
            clientUpdatedAt: '2026-11-05T10:00:00Z',
            payload: {
              clientId: uniqueClientId('f63-s'),
              title: '档案导出校验课',
              startedAt: '2026-11-05T09:00:00Z',
              endedAt: '2026-11-05T09:45:00Z',
              durationMin: 45,
              sets: [
                {
                  clientId: uniqueClientId('f63-set'),
                  exerciseId: 'barbell_back_squat',
                  setIndex: 1,
                  setType: 'working',
                  weightInputKg: 100,
                  reps: 5,
                  isCompleted: true,
                },
              ],
            },
          },
        ],
      },
    });
    expect(syncRes.status).toBe(200);
    assertSchema(SyncMutationsResponseSchema, syncRes.data, 'POST /v1/sync/mutations ([F-63])');

    const jsonRes = await apiRequest('GET', '/v1/export/archive', {
      token: session.accessToken,
      query: { format: 'json' },
    });
    expect(jsonRes.status).toBe(200);
    assertRequestId(jsonRes, 'GET /v1/export/archive?format=json');
    expect(isJsonMediaType(jsonRes.headers.get('content-type') ?? '')).toBe(true);
    expect(jsonRes.data).not.toBeNull();
    expect(typeof jsonRes.data).toBe('object');
    expect(Array.isArray(jsonRes.data)).toBe(false);
    const jsonObj = jsonRes.data as Record<string, unknown>;
    const exportUser = jsonObj.user;
    expect(
      exportUser !== null &&
        typeof exportUser === 'object' &&
        !Array.isArray(exportUser) &&
        typeof (exportUser as Record<string, unknown>).id === 'string' &&
        ((exportUser as Record<string, unknown>).id as string).trim().length > 0,
      'JSON export user must be an object with non-empty string id'
    ).toBe(true);
    expect(Array.isArray(jsonObj.sessions)).toBe(true);
    const jsonSessions = jsonObj.sessions as unknown[];
    expect(jsonSessions.length).toBeGreaterThanOrEqual(1);
    expect(
      jsonSessions.every((row) => row !== null && typeof row === 'object' && !Array.isArray(row)),
      'JSON export sessions must contain plain object rows'
    ).toBe(true);
    expect(
      jsonSessions.some((row) => {
        const s = row as Record<string, unknown>;
        return (
          typeof s.id === 'string' &&
          s.id.trim().length > 0 &&
          typeof s.title === 'string' &&
          s.title.includes('档案导出校验课') &&
          typeof (s.sessionType ?? s.session_type) === 'string'
        );
      }),
      'JSON export sessions missing expected object row for "档案导出校验课"'
    ).toBe(true);
    const jsonBodyLogs = jsonObj.bodyNutritionLogs;
    expect(Array.isArray(jsonBodyLogs), 'JSON export missing bodyNutritionLogs array').toBe(true);
    expect(
      (jsonBodyLogs as unknown[]).every(
        (row) => row !== null && typeof row === 'object' && !Array.isArray(row)
      ),
      'JSON export bodyNutritionLogs must contain plain object rows'
    ).toBe(true);
    expect(jsonRes.rawText).toContain('档案导出校验课');
    expect(jsonRes.rawText).not.toContain(phone);
    expect(jsonRes.rawText).not.toContain('phoneHash');
    expect(jsonRes.rawText).not.toContain('phoneEncrypted');

    const csvRes = await apiRequest<string>('GET', '/v1/export/archive', {
      token: session.accessToken,
      query: { format: 'csv' },
    });
    expect(csvRes.status).toBe(200);
    assertRequestId(csvRes, 'GET /v1/export/archive?format=csv');
    expect(csvRes.headers.get('content-type') ?? '').toContain('text/csv');
    expect(csvRes.headers.get('content-disposition') ?? '').toContain('attachment');
    const csvLines = csvRes.rawText.trim().split(/\r?\n/).filter((l) => l.length > 0);
    expect(csvLines.length).toBeGreaterThanOrEqual(2);
    const csvHeader = csvLines[0]!.toLowerCase();
    expect(csvHeader.split(',').length).toBeGreaterThanOrEqual(3);
    expect(csvHeader).toMatch(/title|session|type|date|started/);
    expect(csvRes.rawText).toContain('档案导出校验课');
    expect(csvRes.rawText).not.toContain(phone);
  });

  it('[F-65] Compliance artifacts exist: PrivacyInfo.xcprivacy, Expo entitlements/Photos plist, deploy/, and runbooks/', () => {
    const config = getExpoPublicConfig();
    const ios = (config.ios ?? {}) as Record<string, unknown>;
    const infoPlist = (ios.infoPlist ?? {}) as Record<string, unknown>;
    const entitlements = (ios.entitlements ?? {}) as Record<string, unknown>;

    expect(ios.bundleIdentifier).toBe('com.forgestride.app');
    expect(typeof infoPlist.NSHealthShareUsageDescription).toBe('string');
    expect(String(infoPlist.NSHealthShareUsageDescription)).toMatch(/广告/);
    expect(typeof infoPlist.NSHealthUpdateUsageDescription).toBe('string');

    // M7 compliance additions
    expect(entitlements['com.apple.developer.healthkit']).toBe(true);
    expect(Array.isArray(entitlements['com.apple.developer.applesignin'])).toBe(true);
    expect(typeof infoPlist.NSPhotoLibraryAddUsageDescription).toBe('string');

    expect(repoFileExists('apps', 'mobile', 'PrivacyInfo.xcprivacy')).toBe(true);
    const rawPrivacyXml = readRepoText('apps', 'mobile', 'PrivacyInfo.xcprivacy');
    const topEntries = extractTopLevelPlistDictEntries(rawPrivacyXml);
    const trackingEntries = topEntries.filter((e) => e.key === 'NSPrivacyTracking');
    expect(trackingEntries, 'Expected exactly one top-level NSPrivacyTracking key').toHaveLength(1);
    expect(trackingEntries[0]!.valueTag, 'Top-level NSPrivacyTracking must be <false/>').toBe('false');
    expect(
      /^<false\s*\/>$|^<false>\s*<\/false>$/.test(trackingEntries[0]!.rawValue),
      `Top-level NSPrivacyTracking must be empty <false/> or <false></false>, got ${trackingEntries[0]!.rawValue}`
    ).toBe(true);
    const accessedApis = extractPlistAccessedApiTypes(rawPrivacyXml);
    const userDefaultsApi = accessedApis.find(
      (e) => e.apiType === 'NSPrivacyAccessedAPICategoryUserDefaults'
    );
    const fileTimestampApi = accessedApis.find(
      (e) => e.apiType === 'NSPrivacyAccessedAPICategoryFileTimestamp'
    );
    expect(
      userDefaultsApi,
      'PrivacyInfo.xcprivacy missing NSPrivacyAccessedAPICategoryUserDefaults entry inside NSPrivacyAccessedAPITypes'
    ).toBeDefined();
    expect(userDefaultsApi!.reasons.length).toBeGreaterThanOrEqual(1);
    expect(
      fileTimestampApi,
      'PrivacyInfo.xcprivacy missing NSPrivacyAccessedAPICategoryFileTimestamp entry inside NSPrivacyAccessedAPITypes'
    ).toBeDefined();
    expect(fileTimestampApi!.reasons.length).toBeGreaterThanOrEqual(1);

    const deployFiles = listFilesRecursive(repoPath('apps', 'api', 'deploy'));
    expect(
      deployFiles.length,
      'Missing apps/api/deploy/ prod Docker/Caddy/backup files (pending M7)'
    ).toBeGreaterThan(0);
    const deployLower = deployFiles.map((f) => f.toLowerCase());
    expect(deployLower.some((f) => f.includes('compose')), 'Missing prod docker-compose in deploy/').toBe(true);
    expect(deployLower.some((f) => f.includes('caddy')), 'Missing Caddyfile in deploy/').toBe(true);
    expect(deployLower.some((f) => f.includes('backup')), 'Missing PG backup script in deploy/').toBe(true);
    for (const f of deployFiles) {
      expect(readRepoFileByAbsPath(f).trim().length, `Empty deploy file: ${f}`).toBeGreaterThan(50);
    }

    const runbookFiles = listFilesRecursive(repoPath('docs', 'runbooks'));
    expect(
      runbookFiles.length,
      'Missing docs/runbooks/ iOS TestFlight & legal docs (pending M7)'
    ).toBeGreaterThan(0);
    const runbookLower = runbookFiles.map((f) => f.toLowerCase());
    expect(runbookLower.some((f) => f.includes('privacy')), 'Missing privacy policy doc in docs/runbooks/').toBe(true);
    expect(runbookLower.some((f) => f.includes('terms') || f.includes('legal')), 'Missing terms doc in docs/runbooks/').toBe(true);
    expect(runbookLower.some((f) => f.includes('ios') || f.includes('testflight') || f.includes('xcode')), 'Missing iOS/TestFlight runbook in docs/runbooks/').toBe(true);
    for (const f of runbookFiles) {
      expect(readRepoFileByAbsPath(f).trim().length, `Empty runbook file: ${f}`).toBeGreaterThan(50);
    }
  });

  it('[F-66] POST /v1/analytics/events accepts all 11 whitelisted PRD §5.3 event names and returns accepted=11', async () => {
    const { session } = await loginWithSmsMock(makeUniqueCnPhone(66001));
    const events = EXPECTED_ANALYTICS_EVENTS.map((eventName) => ({
      eventName,
      occurredAt: new Date().toISOString(),
      properties:
        eventName === 'workout_completed'
          ? { type: 'strength', duration_min: 60, is_offline_created: false, pr_count: 1 }
          : eventName === 'cardio_imported'
            ? { source: 'fit_file', has_hr: true, has_gps: true }
            : eventName === 'poster_exported'
              ? { poster_type: 'strength_session', skin: 'transparent_overlay', ratio: '3:4', watermark_enabled: true }
              : {},
    }));

    const res = await apiRequest('POST', '/v1/analytics/events', {
      token: session.accessToken,
      body: { events },
    });
    expect([200, 201, 202]).toContain(res.status);
    assertRequestId(res, 'POST /v1/analytics/events');
    const body = assertSchema(
      AnalyticsEventsResponseSchema,
      res.data,
      'POST /v1/analytics/events'
    );
    expect(body.accepted).toBe(11);
  });
});
