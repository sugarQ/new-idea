#!/usr/bin/env bash
# Daily PostgreSQL 16 backup script for ForgeStride（铁步）production deployment.
#
# Suggested cron (03:00 daily, as deploy user with docker group access):
#   0 3 * * * /opt/forgestride/apps/api/deploy/backup-pg.sh >> /var/log/forgestride-backup.log 2>&1
#
# Off-site encrypted copy (configure OSS/COS bucket lifecycle separately):
#   ossutil cp "${FINAL_GZ}" "oss://forgestride-backups-cn/pg/"
#   ossutil cp "${FINAL_SHA}" "oss://forgestride-backups-cn/pg/"
#
# Quarterly restore drill:
#   1. Verify checksum: sha256sum -c forgestride-pg-<timestamp>.sql.gz.sha256
#   2. Load into isolated PG16: gzip -dc forgestride-pg-<timestamp>.sql.gz | psql "$RESTORE_DB_URL"
#   3. Run row-count checks across users/workout_sessions/exercises & GET /health against API.
#
# Optional managed RDS override:
#   Prefer libpq env vars (PGHOST, PGPORT, PGUSER, PGDATABASE, PGPASSWORD or ~/.pgpass)
#   so credentials never appear in process listings (`ps` argv).
#   PG_DUMP_URL is also supported for compatibility, but passing a URL with a password
#   on the pg_dump CLI exposes it in local argv (`ps`).

set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COMPOSE_FILE="${COMPOSE_FILE:-${SCRIPT_DIR}/docker-compose.prod.yml}"
ENV_FILE="${ENV_FILE:-${SCRIPT_DIR}/.env.prod}"

env_file_has_key() {
  local file="$1"
  local key="$2"
  [[ -f "$file" ]] || return 1
  grep -qE "^[[:space:]]*(export[[:space:]]+)?${key}=" "$file"
}

read_env_value() {
  local file="$1"
  local key="$2"
  [[ -f "$file" ]] || return 0
  local line
  line="$(grep -E "^[[:space:]]*(export[[:space:]]+)?${key}=" "$file" | tail -n 1 || true)"
  [[ -n "$line" ]] || return 0
  local val="${line#*=}"
  val="${val%$'\r'}"
  if [[ "$val" =~ ^\".*\"$ ]]; then
    val="${val:1:${#val}-2}"
  elif [[ "$val" =~ ^\'.*\'$ ]]; then
    val="${val:1:${#val}-2}"
  fi
  printf '%s' "$val"
}

BACKUP_DIR="${BACKUP_DIR:-$(read_env_value "$ENV_FILE" "BACKUP_DIR")}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/forgestride-pg}"

if [[ -n "${RETENTION_DAYS+x}" ]]; then
  : # Honor explicit environment value (including empty string, which fails validation below).
elif [[ -n "${BACKUP_RETENTION_DAYS+x}" ]]; then
  RETENTION_DAYS="$BACKUP_RETENTION_DAYS"
elif env_file_has_key "$ENV_FILE" "BACKUP_RETENTION_DAYS"; then
  RETENTION_DAYS="$(read_env_value "$ENV_FILE" "BACKUP_RETENTION_DAYS")"
else
  RETENTION_DAYS="14"
fi

if [[ ! "$RETENTION_DAYS" =~ ^[0-9]+$ ]]; then
  echo "ERROR: RETENTION_DAYS must be an integer between 1 and 3650, got: '${RETENTION_DAYS}'" >&2
  exit 1
fi

# Strip leading zeros before length/range checks so 16+ digit inputs cannot overflow 64-bit arithmetic.
RETENTION_DAYS_NORM="${RETENTION_DAYS#"${RETENTION_DAYS%%[!0]*}"}"
if [[ -z "$RETENTION_DAYS_NORM" || "${#RETENTION_DAYS_NORM}" -gt 4 ]]; then
  echo "ERROR: RETENTION_DAYS must be an integer between 1 and 3650, got: '${RETENTION_DAYS}'" >&2
  exit 1
fi

RETENTION_DAYS_INT="$((10#$RETENTION_DAYS_NORM))"
if (( RETENTION_DAYS_INT < 1 || RETENTION_DAYS_INT > 3650 )); then
  echo "ERROR: RETENTION_DAYS must be an integer between 1 and 3650, got: '${RETENTION_DAYS}'" >&2
  exit 1
fi

RETENTION_MINUTES="$((RETENTION_DAYS_INT * 1440))"

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BASENAME="forgestride-pg-${TIMESTAMP}.sql.gz"
FINAL_GZ="${BACKUP_DIR}/${BASENAME}"
FINAL_SHA="${FINAL_GZ}.sha256"

TMP_GZ=""
TMP_SHA=""

cleanup() {
  if [[ -n "$TMP_GZ" ]]; then rm -f -- "$TMP_GZ"; fi
  if [[ -n "$TMP_SHA" ]]; then rm -f -- "$TMP_SHA"; fi
}
trap cleanup EXIT INT TERM

TMP_GZ="$(mktemp "${BACKUP_DIR}/.forgestride-pg.XXXXXX.sql.gz.tmp")"
TMP_SHA="$(mktemp "${BACKUP_DIR}/.forgestride-pg.XXXXXX.sha256.tmp")"

if [[ -n "${PG_DUMP_URL:-}" ]]; then
  # Note: passing PG_DUMP_URL as a CLI argument exposes any embedded password in `ps`.
  # For production RDS overrides, prefer PGHOST/PGPORT/PGUSER/PGDATABASE/PGPASSWORD or .pgpass.
  echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] Starting pg_dump via PG_DUMP_URL..."
  pg_dump "$PG_DUMP_URL" --no-owner --no-acl | gzip -9 > "$TMP_GZ"
elif [[ -n "${PGHOST:-}" ]]; then
  echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] Starting pg_dump via libpq environment (PGHOST)..."
  pg_dump --no-owner --no-acl | gzip -9 > "$TMP_GZ"
else
  if [[ ! -f "$ENV_FILE" ]]; then
    echo "ERROR: ENV_FILE not found: ${ENV_FILE} (or set PG_DUMP_URL)" >&2
    exit 1
  fi
  POSTGRES_USER="${POSTGRES_USER:-$(read_env_value "$ENV_FILE" "POSTGRES_USER")}"
  POSTGRES_DB="${POSTGRES_DB:-$(read_env_value "$ENV_FILE" "POSTGRES_DB")}"
  if [[ -z "$POSTGRES_USER" || -z "$POSTGRES_DB" ]]; then
    echo "ERROR: POSTGRES_USER and POSTGRES_DB must be set in ${ENV_FILE} or environment" >&2
    exit 1
  fi
  echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] Starting pg_dump from Docker Compose service 'postgres'..."
  docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" \
    exec -T postgres \
    pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner --no-acl \
    | gzip -9 > "$TMP_GZ"
fi

if [[ ! -s "$TMP_GZ" ]]; then
  echo "ERROR: Backup output is empty: ${TMP_GZ}" >&2
  exit 1
fi

gzip -t "$TMP_GZ"

# Reject silent 0-byte pg_dump output (which compresses to a valid 20-byte gzip stream).
# Stream through `wc -c` instead of `head -c 1` to avoid SIGPIPE under `set -o pipefail`.
DECOMPRESSED_BYTES="$(gzip -dc "$TMP_GZ" | wc -c)"
if [[ "$DECOMPRESSED_BYTES" -lt 1 ]]; then
  echo "ERROR: Decompressed backup is empty: ${TMP_GZ}" >&2
  exit 1
fi

# Compute checksum against TMP_GZ before moving either file so sha256sum failures leave no orphan .sql.gz.
SHA256_HASH="$(sha256sum "$TMP_GZ" | awk '{print $1}')"
if [[ ! "$SHA256_HASH" =~ ^[0-9a-fA-F]{64}$ ]]; then
  echo "ERROR: Failed to compute valid SHA-256 checksum for ${TMP_GZ}" >&2
  exit 1
fi
printf '%s  %s\n' "$SHA256_HASH" "$BASENAME" > "$TMP_SHA"

mv -f -- "$TMP_GZ" "$FINAL_GZ"
mv -f -- "$TMP_SHA" "$FINAL_SHA"

echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] Backup verified: ${FINAL_GZ} (bytes=${DECOMPRESSED_BYTES}, sha256=${SHA256_HASH})"

find "$BACKUP_DIR" -maxdepth 1 -type f \
  \( -name 'forgestride-pg-*.sql.gz' -o -name 'forgestride-pg-*.sql.gz.sha256' \) \
  ! -name "$BASENAME" ! -name "${BASENAME}.sha256" \
  -mmin +"$RETENTION_MINUTES" -delete

echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] Retention pruning complete (>${RETENTION_DAYS_INT} days / ${RETENTION_MINUTES} min)."
