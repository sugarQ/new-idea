-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "phone_hash" VARCHAR(64),
    "phone_encrypted" TEXT,
    "phone_masked" VARCHAR(20),
    "apple_sub" VARCHAR(128),
    "nickname" VARCHAR(64) NOT NULL,
    "avatar_url" TEXT,
    "sex" VARCHAR(16) NOT NULL DEFAULT 'unspecified',
    "birth_year" SMALLINT,
    "height_cm" DECIMAL(5,1),
    "current_weight_kg" DECIMAL(5,2),
    "hr_rest" SMALLINT NOT NULL DEFAULT 60,
    "hr_max" SMALLINT NOT NULL DEFAULT 190,
    "threshold_pace_sec_per_km" SMALLINT,
    "protein_target_g_per_kg" DECIMAL(3,2) NOT NULL DEFAULT 1.80,
    "timezone" VARCHAR(64) NOT NULL DEFAULT 'Asia/Shanghai',
    "healthkit_write_enabled" BOOLEAN NOT NULL DEFAULT false,
    "theme_mode" VARCHAR(16) NOT NULL DEFAULT 'dark',
    "watermark_default" BOOLEAN NOT NULL DEFAULT true,
    "membership_tier" VARCHAR(32) NOT NULL DEFAULT 'founding_free',
    "membership_expires_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "exercises" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "slug" VARCHAR(80),
    "owner_user_id" UUID,
    "name_zh" VARCHAR(100) NOT NULL,
    "name_en" VARCHAR(100) NOT NULL,
    "aliases" JSONB NOT NULL DEFAULT '[]',
    "category" VARCHAR(24) NOT NULL,
    "equipment" VARCHAR(24) NOT NULL,
    "mechanics" VARCHAR(16) NOT NULL,
    "is_unilateral" BOOLEAN NOT NULL DEFAULT false,
    "weight_mode" VARCHAR(24) NOT NULL,
    "bodyweight_factor" DECIMAL(4,3) NOT NULL DEFAULT 0,
    "primary_muscles" JSONB NOT NULL,
    "secondary_muscles" JSONB NOT NULL DEFAULT '[]',
    "radar_axis" VARCHAR(32),
    "radar_benchmark_ratio" DECIMAL(5,3),
    "default_rest_sec" SMALLINT NOT NULL DEFAULT 90,
    "is_archived" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "exercises_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workout_templates" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "description" TEXT,
    "target_type" VARCHAR(16) NOT NULL DEFAULT 'strength',
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "workout_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workout_template_exercises" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "template_id" UUID NOT NULL,
    "exercise_id" UUID NOT NULL,
    "order_index" SMALLINT NOT NULL,
    "superset_group_id" UUID,
    "target_sets" SMALLINT,
    "target_rep_min" SMALLINT,
    "target_rep_max" SMALLINT,
    "rest_sec" SMALLINT,
    "notes" TEXT,

    CONSTRAINT "workout_template_exercises_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workout_sessions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "client_id" VARCHAR(128) NOT NULL,
    "session_type" VARCHAR(16) NOT NULL,
    "sport_subtype" VARCHAR(32),
    "title" VARCHAR(120) NOT NULL,
    "source" VARCHAR(24) NOT NULL DEFAULT 'manual',
    "external_id" VARCHAR(160),
    "template_id" UUID,
    "is_offline_created" BOOLEAN NOT NULL DEFAULT false,
    "merged_into_session_id" UUID,
    "started_at" TIMESTAMPTZ(3) NOT NULL,
    "ended_at" TIMESTAMPTZ(3) NOT NULL,
    "duration_sec" INTEGER NOT NULL,
    "session_rpe" DECIMAL(3,1),
    "bodyweight_snapshot_kg" DECIMAL(5,2),
    "load_au" DECIMAL(6,2) NOT NULL DEFAULT 0,
    "load_confidence" VARCHAR(12) NOT NULL DEFAULT 'high',
    "muscle_fatigue_json" JSONB NOT NULL DEFAULT '{}',
    "healthkit_exported_at" TIMESTAMPTZ(3),
    "notes" TEXT,
    "client_updated_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "workout_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "strength_sets" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "session_id" UUID NOT NULL,
    "client_id" VARCHAR(128) NOT NULL,
    "exercise_id" UUID NOT NULL,
    "order_index" SMALLINT NOT NULL,
    "set_index" SMALLINT NOT NULL,
    "superset_group_id" UUID,
    "set_type" VARCHAR(16) NOT NULL DEFAULT 'working',
    "weight_input_kg" DECIMAL(8,2) NOT NULL DEFAULT 0,
    "weight_effective_kg" DECIMAL(8,2) NOT NULL DEFAULT 0,
    "reps" SMALLINT NOT NULL,
    "rpe" DECIMAL(3,1),
    "e1rm_kg" DECIMAL(8,2),
    "is_completed" BOOLEAN NOT NULL DEFAULT true,
    "completed_at" TIMESTAMPTZ(3),

    CONSTRAINT "strength_sets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cardio_metrics" (
    "session_id" UUID NOT NULL,
    "distance_m" INTEGER,
    "elevation_gain_m" DECIMAL(6,1),
    "avg_hr" SMALLINT,
    "max_hr" SMALLINT,
    "avg_pace_sec_per_km" DECIMAL(8,2),
    "avg_cadence" SMALLINT,
    "calories_kcal" INTEGER,
    "trimp_score" DECIMAL(8,2),
    "efficiency_factor" DECIMAL(7,4),
    "estimated_vdot" DECIMAL(5,2),
    "hr_zones_sec" JSONB,
    "splits_json" JSONB,
    "route_polyline" TEXT,

    CONSTRAINT "cardio_metrics_pkey" PRIMARY KEY ("session_id")
);

-- CreateTable
CREATE TABLE "daily_load_snapshots" (
    "user_id" UUID NOT NULL,
    "local_date" DATE NOT NULL,
    "strength_load_au" DECIMAL(7,2) NOT NULL DEFAULT 0,
    "cardio_load_au" DECIMAL(7,2) NOT NULL DEFAULT 0,
    "total_load_au" DECIMAL(7,2) NOT NULL DEFAULT 0,
    "atl_7d" DECIMAL(7,2) NOT NULL,
    "ctl_28d" DECIMAL(7,2) NOT NULL,
    "acwr" DECIMAL(6,3),
    "acwr_status" VARCHAR(16) NOT NULL,
    "resting_hr" SMALLINT,
    "hrv_sdnn_ms" DECIMAL(5,1),
    "active_warnings_json" JSONB NOT NULL DEFAULT '[]',
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "daily_load_snapshots_pkey" PRIMARY KEY ("user_id","local_date")
);

-- CreateTable
CREATE TABLE "personal_records" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "exercise_id" UUID,
    "exercise_key" VARCHAR(64) NOT NULL,
    "record_type" VARCHAR(24) NOT NULL,
    "value" DECIMAL(12,4) NOT NULL,
    "previous_value" DECIMAL(12,4),
    "achieved_at" TIMESTAMPTZ(3) NOT NULL,
    "is_current" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "personal_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "body_nutrition_logs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "local_date" DATE NOT NULL,
    "weight_kg" DECIMAL(5,2),
    "body_fat_pct" DECIMAL(4,1),
    "protein_grams" SMALLINT,
    "protein_status" VARCHAR(12),
    "source" VARCHAR(16) NOT NULL DEFAULT 'manual',
    "client_updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "body_nutrition_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "entitlements_ledger" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "provider" VARCHAR(24) NOT NULL,
    "product_id" VARCHAR(64) NOT NULL,
    "status" VARCHAR(16) NOT NULL,
    "external_tx_id" VARCHAR(128) NOT NULL,
    "starts_at" TIMESTAMPTZ(3) NOT NULL,
    "expires_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "entitlements_ledger_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "auth_refresh_tokens" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "token_hash" VARCHAR(64) NOT NULL,
    "family_id" UUID NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "revoked_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "auth_refresh_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sms_otp_codes" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "phone_hash" VARCHAR(64) NOT NULL,
    "code_hash" VARCHAR(128) NOT NULL,
    "attempts" SMALLINT NOT NULL DEFAULT 0,
    "request_ip" VARCHAR(64) NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "consumed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sms_otp_codes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "analytics_events" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID,
    "event_name" VARCHAR(64) NOT NULL,
    "properties_json" JSONB NOT NULL DEFAULT '{}',
    "occurred_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "analytics_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_phone_hash_key" ON "users"("phone_hash");

-- CreateIndex
CREATE UNIQUE INDEX "users_apple_sub_key" ON "users"("apple_sub");

-- CreateIndex
CREATE UNIQUE INDEX "exercises_slug_key" ON "exercises"("slug");

-- CreateIndex
CREATE INDEX "idx_exercises_cat_equip" ON "exercises"("category", "equipment");

-- CreateIndex
CREATE INDEX "idx_templates_user_sort" ON "workout_templates"("user_id", "sort_order");

-- CreateIndex
CREATE INDEX "idx_tpl_ex_exercise" ON "workout_template_exercises"("exercise_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_tpl_ex_template_order" ON "workout_template_exercises"("template_id", "order_index");

-- CreateIndex
CREATE UNIQUE INDEX "uq_sessions_user_client" ON "workout_sessions"("user_id", "client_id");

-- CreateIndex
CREATE INDEX "idx_sets_exercise_session" ON "strength_sets"("exercise_id", "session_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_sets_session_client" ON "strength_sets"("session_id", "client_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_pr_user_session_type_key" ON "personal_records"("user_id", "session_id", "record_type", "exercise_key");

-- CreateIndex
CREATE UNIQUE INDEX "uq_body_logs_user_date" ON "body_nutrition_logs"("user_id", "local_date");

-- CreateIndex
CREATE UNIQUE INDEX "entitlements_ledger_external_tx_id_key" ON "entitlements_ledger"("external_tx_id");

-- CreateIndex
CREATE INDEX "idx_entitlements_user_status" ON "entitlements_ledger"("user_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "auth_refresh_tokens_token_hash_key" ON "auth_refresh_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "idx_refresh_tokens_family" ON "auth_refresh_tokens"("family_id");

-- CreateIndex
CREATE INDEX "idx_sms_otp_phone_created" ON "sms_otp_codes"("phone_hash", "created_at" DESC);

-- CreateIndex
CREATE INDEX "idx_sms_otp_ip_created" ON "sms_otp_codes"("request_ip", "created_at" DESC);

-- CreateIndex
CREATE INDEX "idx_analytics_event_time" ON "analytics_events"("event_name", "occurred_at" DESC);

-- CreateIndex
CREATE INDEX "idx_analytics_user_time" ON "analytics_events"("user_id", "occurred_at" DESC);

-- AddForeignKey
ALTER TABLE "exercises" ADD CONSTRAINT "exercises_owner_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workout_templates" ADD CONSTRAINT "workout_templates_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workout_template_exercises" ADD CONSTRAINT "workout_template_exercises_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "workout_templates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workout_template_exercises" ADD CONSTRAINT "workout_template_exercises_exercise_id_fkey" FOREIGN KEY ("exercise_id") REFERENCES "exercises"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workout_sessions" ADD CONSTRAINT "workout_sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workout_sessions" ADD CONSTRAINT "workout_sessions_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "workout_templates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workout_sessions" ADD CONSTRAINT "workout_sessions_merged_into_session_id_fkey" FOREIGN KEY ("merged_into_session_id") REFERENCES "workout_sessions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "strength_sets" ADD CONSTRAINT "strength_sets_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "workout_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "strength_sets" ADD CONSTRAINT "strength_sets_exercise_id_fkey" FOREIGN KEY ("exercise_id") REFERENCES "exercises"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cardio_metrics" ADD CONSTRAINT "cardio_metrics_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "workout_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "daily_load_snapshots" ADD CONSTRAINT "daily_load_snapshots_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "personal_records" ADD CONSTRAINT "personal_records_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "personal_records" ADD CONSTRAINT "personal_records_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "workout_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "personal_records" ADD CONSTRAINT "personal_records_exercise_id_fkey" FOREIGN KEY ("exercise_id") REFERENCES "exercises"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "body_nutrition_logs" ADD CONSTRAINT "body_nutrition_logs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "entitlements_ledger" ADD CONSTRAINT "entitlements_ledger_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auth_refresh_tokens" ADD CONSTRAINT "auth_refresh_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "analytics_events" ADD CONSTRAINT "analytics_events_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ===========================================================================
-- 1. Required PostgreSQL Partial Unique & Lookup Indexes (Prisma 6 cannot express)
-- ===========================================================================

-- Exact cardio dedup key; soft-deleted rows excluded so re-import after delete succeeds
CREATE UNIQUE INDEX "uq_sessions_user_source_ext"
  ON "workout_sessions" ("user_id", "source", "external_id")
  WHERE "external_id" IS NOT NULL AND "deleted_at" IS NULL;

-- Fast tenant exercise listing (built-in NULL + user's non-archived custom)
CREATE INDEX "idx_exercises_owner"
  ON "exercises" ("owner_user_id")
  WHERE "is_archived" = false;

-- Keyset cursor pagination on active sessions (id DESC breaks equal started_at ties)
CREATE INDEX "idx_sessions_user_time"
  ON "workout_sessions" ("user_id", "started_at" DESC, "id" DESC)
  WHERE "deleted_at" IS NULL;

-- Fast lookup of current PRs per user / type / exercise
CREATE INDEX "idx_pr_user_current"
  ON "personal_records" ("user_id", "record_type", "exercise_id")
  WHERE "is_current" = true;

-- ===========================================================================
-- 2. Companion Partial Indexes
-- ===========================================================================

-- At most one is_current=true PR per (user, record_type, exercise_key)
-- NOTE (M4 recompute): flip old is_current=false BEFORE inserting/setting new is_current=true in tx!
CREATE UNIQUE INDEX "uq_pr_user_current_best"
  ON "personal_records" ("user_id", "record_type", "exercise_key")
  WHERE "is_current" = true;

-- Fast fuzzy cardio dedup window scan
CREATE INDEX "idx_sessions_user_cardio_dedup"
  ON "workout_sessions" ("user_id", "sport_subtype", "started_at")
  WHERE "session_type" = 'cardio' AND "deleted_at" IS NULL AND "merged_into_session_id" IS NULL;

-- Fast undo-merge / merged-children lookup
CREATE INDEX "idx_sessions_merged_into"
  ON "workout_sessions" ("merged_into_session_id")
  WHERE "merged_into_session_id" IS NOT NULL;

-- Active templates list & free-tier count check
CREATE INDEX "idx_templates_user_active"
  ON "workout_templates" ("user_id", "sort_order" ASC)
  WHERE "deleted_at" IS NULL;

-- Fast revoke-all active refresh tokens on logout(allDevices) / DELETE /v1/users/me
CREATE INDEX "idx_refresh_tokens_user_active"
  ON "auth_refresh_tokens" ("user_id")
  WHERE "revoked_at" IS NULL;

-- ===========================================================================
-- 3. Defense-in-Depth CHECK Constraints (Mirroring @forgestride/shared-types)
-- ===========================================================================

-- users
ALTER TABLE "users"
  ADD CONSTRAINT "chk_users_sex"
    CHECK ("sex" IN ('male', 'female', 'unspecified')),
  ADD CONSTRAINT "chk_users_tier"
    CHECK ("membership_tier" IN ('founding_free', 'free', 'pro')),
  ADD CONSTRAINT "chk_users_theme"
    CHECK ("theme_mode" IN ('dark', 'light')),
  ADD CONSTRAINT "chk_users_hr_range"
    CHECK ("hr_rest" BETWEEN 30 AND 120 AND "hr_max" BETWEEN 120 AND 230 AND "hr_max" > "hr_rest"),
  ADD CONSTRAINT "chk_users_birth_year"
    CHECK ("birth_year" IS NULL OR "birth_year" BETWEEN 1900 AND 2100),
  ADD CONSTRAINT "chk_users_height_cm"
    CHECK ("height_cm" IS NULL OR "height_cm" BETWEEN 50 AND 260),
  ADD CONSTRAINT "chk_users_weight_kg"
    CHECK ("current_weight_kg" IS NULL OR ("current_weight_kg" > 0 AND "current_weight_kg" <= 300)),
  ADD CONSTRAINT "chk_users_threshold_pace"
    CHECK ("threshold_pace_sec_per_km" IS NULL OR "threshold_pace_sec_per_km" BETWEEN 120 AND 900),
  ADD CONSTRAINT "chk_users_protein_target"
    CHECK ("protein_target_g_per_kg" BETWEEN 0.80 AND 3.50);

-- exercises
ALTER TABLE "exercises"
  ADD CONSTRAINT "chk_exercises_category"
    CHECK ("category" IN ('push', 'pull', 'lower', 'core', 'functional')),
  ADD CONSTRAINT "chk_exercises_equipment"
    CHECK ("equipment" IN ('barbell', 'dumbbell', 'cable', 'machine', 'kettlebell', 'bodyweight', 'smith', 'erg')),
  ADD CONSTRAINT "chk_exercises_mechanics"
    CHECK ("mechanics" IN ('compound', 'isolation')),
  ADD CONSTRAINT "chk_exercises_weight_mode"
    CHECK ("weight_mode" IN ('total', 'per_hand', 'bodyweight', 'bodyweight_added', 'assisted')),
  ADD CONSTRAINT "chk_exercises_bw_factor"
    CHECK (
      "bodyweight_factor" BETWEEN 0 AND 1
      AND (
        ("weight_mode" IN ('total', 'per_hand') AND "bodyweight_factor" = 0)
        OR ("weight_mode" IN ('bodyweight', 'bodyweight_added', 'assisted') AND "bodyweight_factor" > 0)
      )
    ),
  ADD CONSTRAINT "chk_exercises_per_hand_equip"
    CHECK (
      "weight_mode" <> 'per_hand'
      OR "equipment" IN ('dumbbell', 'kettlebell')
      OR ("equipment" = 'cable' AND "is_unilateral" = true)
    ),
  ADD CONSTRAINT "chk_exercises_rest_sec"
    CHECK ("default_rest_sec" BETWEEN 15 AND 600),
  ADD CONSTRAINT "chk_exercises_radar_axis"
    CHECK ("radar_axis" IS NULL OR "radar_axis" IN ('upper_push', 'upper_pull', 'lower_strength', 'core_functional', 'aerobic_speed', 'aerobic_endurance')),
  ADD CONSTRAINT "chk_exercises_radar_ratio"
    CHECK (
      ("radar_axis" IS NULL AND "radar_benchmark_ratio" IS NULL)
      OR ("radar_axis" IS NOT NULL AND ("radar_benchmark_ratio" IS NULL OR ("radar_benchmark_ratio" > 0 AND "radar_benchmark_ratio" <= 10)))
    ),
  ADD CONSTRAINT "chk_exercises_owner_slug"
    CHECK (
      ("owner_user_id" IS NULL AND "slug" IS NOT NULL)
      OR ("owner_user_id" IS NOT NULL AND "slug" IS NULL)
    );

-- workout_templates
ALTER TABLE "workout_templates"
  ADD CONSTRAINT "chk_templates_target_type"
    CHECK ("target_type" IN ('strength', 'hybrid')),
  ADD CONSTRAINT "chk_templates_sort_order"
    CHECK ("sort_order" >= 0);

-- workout_template_exercises
ALTER TABLE "workout_template_exercises"
  ADD CONSTRAINT "chk_tpl_ex_order"
    CHECK ("order_index" >= 0),
  ADD CONSTRAINT "chk_tpl_ex_sets"
    CHECK ("target_sets" IS NULL OR "target_sets" BETWEEN 1 AND 30),
  ADD CONSTRAINT "chk_tpl_ex_reps"
    CHECK (
      ("target_rep_min" IS NULL OR "target_rep_min" BETWEEN 1 AND 200)
      AND ("target_rep_max" IS NULL OR "target_rep_max" BETWEEN 1 AND 200)
      AND ("target_rep_min" IS NULL OR "target_rep_max" IS NULL OR "target_rep_max" >= "target_rep_min")
    ),
  ADD CONSTRAINT "chk_tpl_ex_rest"
    CHECK ("rest_sec" IS NULL OR "rest_sec" BETWEEN 15 AND 600);

-- workout_sessions
ALTER TABLE "workout_sessions"
  ADD CONSTRAINT "chk_sessions_type"
    CHECK ("session_type" IN ('strength', 'cardio')),
  ADD CONSTRAINT "chk_sessions_sport"
    CHECK ("sport_subtype" IS NULL OR "sport_subtype" IN ('run', 'trail_run', 'cycle', 'row', 'hike', 'incline_walk', 'hyrox', 'swim', 'elliptical', 'other')),
  ADD CONSTRAINT "chk_sessions_type_sport"
    CHECK (
      ("session_type" = 'cardio' AND "sport_subtype" IS NOT NULL)
      OR ("session_type" = 'strength' AND "sport_subtype" IS NULL)
    ),
  ADD CONSTRAINT "chk_sessions_source"
    CHECK ("source" IN ('manual', 'healthkit', 'fit_file', 'gpx_file')),
  ADD CONSTRAINT "chk_sessions_confidence"
    CHECK ("load_confidence" IN ('high', 'medium', 'low')),
  ADD CONSTRAINT "chk_sessions_times"
    CHECK ("ended_at" >= "started_at" AND "duration_sec" >= 0),
  ADD CONSTRAINT "chk_sessions_rpe"
    CHECK ("session_rpe" IS NULL OR ("session_rpe" >= 1 AND "session_rpe" <= 10)),
  ADD CONSTRAINT "chk_sessions_load"
    CHECK ("load_au" >= 0),
  ADD CONSTRAINT "chk_sessions_no_self_merge"
    CHECK ("merged_into_session_id" IS NULL OR "merged_into_session_id" <> "id");

-- strength_sets
ALTER TABLE "strength_sets"
  ADD CONSTRAINT "chk_sets_type"
    CHECK ("set_type" IN ('warmup', 'working', 'dropset', 'failure')),
  ADD CONSTRAINT "chk_sets_indices"
    CHECK ("order_index" >= 0 AND "set_index" >= 1),
  ADD CONSTRAINT "chk_sets_values"
    CHECK ("weight_input_kg" >= 0 AND "weight_effective_kg" >= 0 AND "reps" >= 1),
  ADD CONSTRAINT "chk_sets_rpe"
    CHECK ("rpe" IS NULL OR ("rpe" >= 1 AND "rpe" <= 10)),
  ADD CONSTRAINT "chk_sets_e1rm"
    CHECK ("e1rm_kg" IS NULL OR "e1rm_kg" >= 0);

-- cardio_metrics
ALTER TABLE "cardio_metrics"
  ADD CONSTRAINT "chk_cardio_hr"
    CHECK (
      ("avg_hr" IS NULL OR "avg_hr" BETWEEN 30 AND 235)
      AND ("max_hr" IS NULL OR "max_hr" BETWEEN 30 AND 235)
      AND ("avg_hr" IS NULL OR "max_hr" IS NULL OR "max_hr" >= "avg_hr")
    ),
  ADD CONSTRAINT "chk_cardio_nonneg"
    CHECK (
      ("distance_m" IS NULL OR "distance_m" >= 0)
      AND ("elevation_gain_m" IS NULL OR "elevation_gain_m" >= 0)
      AND ("avg_pace_sec_per_km" IS NULL OR "avg_pace_sec_per_km" > 0)
      AND ("avg_cadence" IS NULL OR "avg_cadence" BETWEEN 0 AND 300)
      AND ("calories_kcal" IS NULL OR "calories_kcal" >= 0)
      AND ("trimp_score" IS NULL OR "trimp_score" >= 0)
      AND ("efficiency_factor" IS NULL OR "efficiency_factor" > 0)
      AND ("estimated_vdot" IS NULL OR "estimated_vdot" > 0)
    ),
  ADD CONSTRAINT "chk_cardio_polyline_bytes"
    CHECK ("route_polyline" IS NULL OR octet_length("route_polyline") <= 16384);

-- daily_load_snapshots
ALTER TABLE "daily_load_snapshots"
  ADD CONSTRAINT "chk_daily_load_status"
    CHECK ("acwr_status" IN ('calibrating', 'undertraining', 'optimal', 'caution', 'danger')),
  ADD CONSTRAINT "chk_daily_load_nonneg"
    CHECK (
      "strength_load_au" >= 0 AND "cardio_load_au" >= 0 AND "total_load_au" >= 0
      AND "atl_7d" >= 0 AND "ctl_28d" >= 0 AND ("acwr" IS NULL OR "acwr" >= 0)
    ),
  ADD CONSTRAINT "chk_daily_load_hr"
    CHECK (
      ("resting_hr" IS NULL OR "resting_hr" BETWEEN 30 AND 120)
      AND ("hrv_sdnn_ms" IS NULL OR "hrv_sdnn_ms" >= 0)
    );

-- personal_records (non-null exercise_key invariant!)
ALTER TABLE "personal_records"
  ADD CONSTRAINT "chk_pr_type"
    CHECK ("record_type" IN ('e1rm', 'max_weight', 'session_volume', 'cardio_5k', 'cardio_10k', 'cardio_half', 'cardio_ef')),
  ADD CONSTRAINT "chk_pr_values"
    CHECK ("value" > 0 AND ("previous_value" IS NULL OR "previous_value" >= 0)),
  ADD CONSTRAINT "chk_pr_exercise_key_consistency"
    CHECK (
      (
        "record_type" IN ('e1rm', 'max_weight', 'session_volume')
        AND "exercise_id" IS NOT NULL
        AND "exercise_key" = "exercise_id"::text
      )
      OR
      (
        "record_type" IN ('cardio_5k', 'cardio_10k', 'cardio_half', 'cardio_ef')
        AND "exercise_id" IS NULL
        AND "exercise_key" = 'cardio'
      )
    );

-- body_nutrition_logs
ALTER TABLE "body_nutrition_logs"
  ADD CONSTRAINT "chk_body_weight"
    CHECK ("weight_kg" IS NULL OR ("weight_kg" > 0 AND "weight_kg" <= 300)),
  ADD CONSTRAINT "chk_body_fat"
    CHECK ("body_fat_pct" IS NULL OR "body_fat_pct" BETWEEN 2 AND 70),
  ADD CONSTRAINT "chk_body_protein"
    CHECK (
      ("protein_grams" IS NULL OR "protein_grams" BETWEEN 0 AND 600)
      AND ("protein_status" IS NULL OR "protein_status" IN ('low', 'target', 'high'))
    ),
  ADD CONSTRAINT "chk_body_source"
    CHECK ("source" IN ('manual', 'healthkit'));

-- entitlements_ledger
ALTER TABLE "entitlements_ledger"
  ADD CONSTRAINT "chk_ent_provider"
    CHECK ("provider" IN ('founding_grant', 'apple_iap', 'wechat_pay', 'promo')),
  ADD CONSTRAINT "chk_ent_status"
    CHECK ("status" IN ('active', 'expired', 'revoked', 'refunded')),
  ADD CONSTRAINT "chk_ent_window"
    CHECK ("expires_at" IS NULL OR "expires_at" >= "starts_at");

-- sms_otp_codes
ALTER TABLE "sms_otp_codes"
  ADD CONSTRAINT "chk_otp_attempts"
    CHECK ("attempts" >= 0 AND "attempts" <= 5);

-- analytics_events
ALTER TABLE "analytics_events"
  ADD CONSTRAINT "chk_analytics_event_name"
    CHECK ("event_name" IN (
      'onboarding_completed', 'healthkit_permission_result', 'workout_started',
      'workout_completed', 'cardio_imported', 'muscle_detail_opened',
      'interference_warning_viewed', 'traceability_drawer_opened',
      'hexagon_card_viewed', 'poster_exported', 'body_nutrition_logged'
    ));
