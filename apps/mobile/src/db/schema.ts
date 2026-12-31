export const SQLITE_SCHEMA_VERSION = 1;

export const DRAFT_SESSIONS_DDL = `
CREATE TABLE IF NOT EXISTS draft_sessions (
  client_id TEXT PRIMARY KEY,
  session_type TEXT NOT NULL,
  title TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`;

export const OUTBOX_MUTATIONS_DDL = `
CREATE TABLE IF NOT EXISTS outbox_mutations (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  mutation_id TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('upsert_strength_session','upsert_cardio_session','delete_session','upsert_body_log')),
  entity_client_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  client_updated_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('idle','editing_local','enqueued','pending','flushing','retry_wait','conflict_resolved','dead_letter','synced')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  next_retry_at INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TEXT NOT NULL
);
`;

export const CACHED_EXERCISES_DDL = `
CREATE TABLE IF NOT EXISTS cached_exercises (
  id TEXT PRIMARY KEY,
  slug TEXT,
  payload_json TEXT NOT NULL,
  etag TEXT,
  updated_at TEXT NOT NULL
);
`;

export const SYNC_KV_DDL = `
CREATE TABLE IF NOT EXISTS sync_kv (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

export const SCHEMA_INDEXES_DDL = [
  `CREATE INDEX IF NOT EXISTS idx_outbox_status_retry_seq ON outbox_mutations (status, next_retry_at, seq);`,
  `CREATE INDEX IF NOT EXISTS idx_outbox_entity_client_id ON outbox_mutations (entity_client_id);`,
  `CREATE INDEX IF NOT EXISTS idx_cached_exercises_slug ON cached_exercises (slug);`,
] as const;

export const ALL_SCHEMA_STATEMENTS: ReadonlyArray<string> = [
  DRAFT_SESSIONS_DDL,
  OUTBOX_MUTATIONS_DDL,
  CACHED_EXERCISES_DDL,
  SYNC_KV_DDL,
  ...SCHEMA_INDEXES_DDL,
];

export const SYNC_KV_KEYS = {
  healthKitAnchors: 'healthkit_anchors_v1',
  healthKitLastForegroundSyncMs: 'healthkit_last_fg_sync_ms',
  healthKitExportedPrefix: 'healthkit_exported:',
  exercisesDefaultEtag: 'exercises_etag_default',
  exercisesEtagPrefix: 'exercises_etag:',
  lastSyncCompletedAt: 'last_sync_completed_at',
  onboardingCompletedPrefix: 'onboarding_completed:',
  pendingNewCardioCount: 'pending_new_cardio_count',
  conflictResolvedCount: 'conflict_resolved_count',
  authUserId: 'auth_last_user_id',
  authUserProfile: 'auth_last_user_profile',
} as const;
