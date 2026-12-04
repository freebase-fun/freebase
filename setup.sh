#!/usr/bin/env bash
set -euo pipefail

# Freebase 60-Second Interactive Setup Wizard
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/freebase-fun/freebase/main/setup.sh | bash
#   or locally: ./setup.sh

REPO_RAW_BASE="${FREEBASE_RAW_BASE:-https://raw.githubusercontent.com/freebase-fun/freebase/main}"
FREEBASE_IMAGE="${FREEBASE_IMAGE:-ghcr.io/freebase-fun/freebase:beta}"

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

has_cmd() {
  command -v "$1" >/dev/null 2>&1
}

prompt() {
  local message="$1"
  local default_val="${2:-}"
  local reply=""

  if [[ -n "$default_val" ]]; then
    printf "%s [%s]: " "$message" "$default_val" >/dev/tty
  else
    printf "%s: " "$message" >/dev/tty
  fi

  IFS= read -r reply </dev/tty || true
  if [[ -z "$reply" ]]; then
    printf '%s' "$default_val"
  else
    printf '%s' "$reply"
  fi
}

prompt_secret() {
  local message="$1"
  local reply=""
  printf "%s: " "$message" >/dev/tty
  IFS= read -rs reply </dev/tty || true
  printf "\n" >/dev/tty
  printf '%s' "$reply"
}

generate_secret() {
  local bytes="${1:-36}"
  if has_cmd openssl; then
    openssl rand -base64 "$bytes" | tr '+/' '-_' | tr -d '=\n'
  else
    LC_ALL=C tr -dc 'A-Za-z0-9_-' </dev/urandom | head -c $((bytes * 4 / 3))
  fi
}

download_file() {
  local rel_path="$1"
  local dest="$2"
  local url="${REPO_RAW_BASE}/${rel_path}"

  mkdir -p "$(dirname "$dest")"
  if has_cmd curl; then
    curl -fsSL "$url" -o "$dest"
  elif has_cmd wget; then
    wget -qO "$dest" "$url"
  else
    echo "Error: curl or wget is required to download ${rel_path}." >&2
    exit 1
  fi
}

# ---------------------------------------------------------------------------
# Preflight
# ---------------------------------------------------------------------------

echo ""
echo "========================================"
echo "  Freebase — 60-Second Docker Setup"
echo "========================================"
echo ""

if ! has_cmd docker; then
  echo "Error: Docker is not installed. Install Docker Desktop or Docker Engine first:" >&2
  echo "  https://docs.docker.com/get-docker/" >&2
  exit 1
fi

if ! docker compose version >/dev/null 2>&1; then
  echo "Error: 'docker compose' (Compose v2) is not available." >&2
  echo "Update Docker or install the Docker Compose plugin." >&2
  exit 1
fi

if [[ ! -r /dev/tty ]]; then
  echo "Error: Interactive terminal (/dev/tty) is required to run this wizard." >&2
  exit 1
fi

# ---------------------------------------------------------------------------
# Step 1: Pick mode
# ---------------------------------------------------------------------------

echo "How do you want to run Freebase?"
echo "  1) Bundled Postgres  — fresh database + persistent volumes (default)"
echo "  2) Existing Postgres — point Freebase at your own DATABASE_URL"
echo "  3) Northwind Demo    — bundled Postgres pre-loaded with sample store data"
echo ""

MODE_CHOICE="$(prompt "Choose a mode (1-3)" "1")"
case "$MODE_CHOICE" in
  1|bundled)
    COMPOSE_PROFILES="bundled"
    MODE_LABEL="Bundled Postgres"
    ;;
  2|external)
    COMPOSE_PROFILES="external"
    MODE_LABEL="Existing Postgres"
    ;;
  3|demo)
    COMPOSE_PROFILES="demo"
    MODE_LABEL="Northwind Demo"
    ;;
  *)
    echo "Invalid choice '${MODE_CHOICE}'. Please choose 1, 2, or 3." >&2
    exit 1
    ;;
esac

echo "-> Mode: ${MODE_LABEL}"
echo ""

# ---------------------------------------------------------------------------
# Step 2: Port & Database config
# ---------------------------------------------------------------------------

PORT="$(prompt "HTTP port" "3000")"
if ! [[ "$PORT" =~ ^[0-9]+$ ]] || (( PORT < 1 || PORT > 65535 )); then
  echo "Error: Port must be a number between 1 and 65535." >&2
  exit 1
fi

DATABASE_URL=""
DATABASE_SSL="false"
POSTGRES_USER="freebase"
POSTGRES_DB="freebase"
POSTGRES_PASSWORD=""

if [[ "$COMPOSE_PROFILES" == "external" ]]; then
  while [[ -z "$DATABASE_URL" ]]; do
    DATABASE_URL="$(prompt "Postgres DATABASE_URL (postgres://user:pass@host:5432/db)")"
    if [[ -z "$DATABASE_URL" ]]; then
      echo "DATABASE_URL is required for Existing Postgres mode." >/dev/tty
    fi
  done

  DEFAULT_SSL="n"
  if [[ "$DATABASE_URL" == *"sslmode=require"* ]] || [[ "$DATABASE_URL" == *"amazonaws.com"* ]] || [[ "$DATABASE_URL" == *"supabase"* ]] || [[ "$DATABASE_URL" == *"neon.tech"* ]]; then
    DEFAULT_SSL="y"
  fi
  SSL_ANSWER="$(prompt "Enable Postgres TLS (DATABASE_SSL)? (y/n)" "$DEFAULT_SSL")"
  if [[ "$SSL_ANSWER" =~ ^[Yy]$ ]]; then
    DATABASE_SSL="true"
  fi
else
  POSTGRES_PASSWORD="$(generate_secret 24)"
  if [[ "$COMPOSE_PROFILES" == "demo" ]]; then
    POSTGRES_DB="northwind"
  fi
fi

# ---------------------------------------------------------------------------
# Step 3: Initial Admin account
# ---------------------------------------------------------------------------

echo ""
ADMIN_EMAIL="$(prompt "Initial admin email" "admin@example.com")"
ADMIN_PASSWORD_GENERATED="false"
ADMIN_PASSWORD="$(prompt_secret "Initial admin password (leave blank to auto-generate)")"

if [[ -z "$ADMIN_PASSWORD" ]]; then
  ADMIN_PASSWORD="$(generate_secret 18)"
  ADMIN_PASSWORD_GENERATED="true"
elif [[ "$ADMIN_PASSWORD" == "change-me-admin-password" ]]; then
  echo "Error: Please choose a real password (not the placeholder)." >&2
  exit 1
fi

# ---------------------------------------------------------------------------
# Step 4: Generate strong secrets & fetch compose / seed files if needed
# ---------------------------------------------------------------------------

JWT_SECRET="$(generate_secret 36)"
CURSOR_SECRET="$(generate_secret 36)"

if [[ ! -f "docker-compose.yml" ]]; then
  echo ""
  echo "Downloading docker-compose.yml..."
  download_file "docker-compose.yml" "docker-compose.yml"
fi

if [[ "$COMPOSE_PROFILES" == "demo" && ! -f "seeds/northwind.sql" ]]; then
  echo "Downloading seeds/northwind.sql..."
  download_file "seeds/northwind.sql" "seeds/northwind.sql"
fi

# ---------------------------------------------------------------------------
# Step 5: Write .env
# ---------------------------------------------------------------------------

if [[ -f ".env" ]]; then
  echo ""
  OVERWRITE="$(prompt ".env already exists. Back up and overwrite? (y/n)" "y")"
  if [[ ! "$OVERWRITE" =~ ^[Yy]$ ]]; then
    echo "Aborted without changing .env."
    exit 0
  fi
  BACKUP_NAME=".env.backup.$(date +%Y%m%d%H%M%S)"
  cp ".env" "$BACKUP_NAME"
  echo "Backed up existing .env to ${BACKUP_NAME}"
fi

umask 077
{
  echo "# Generated by Freebase setup wizard ($(date -u +%Y-%m-%dT%H:%M:%SZ))"
  echo "COMPOSE_PROFILES=${COMPOSE_PROFILES}"
  echo "FREEBASE_IMAGE=${FREEBASE_IMAGE}"
  echo ""
  echo "# HTTP Server"
  echo "PORT=${PORT}"
  echo "FREEBASE_PUBLIC_URL=http://localhost:${PORT}"
  echo "CORS_ORIGINS=*"
  echo ""
  echo "# Strong Secrets (auto-generated)"
  echo "JWT_SECRET=${JWT_SECRET}"
  echo "CURSOR_SECRET=${CURSOR_SECRET}"
  echo ""
  echo "# Initial Admin Account"
  echo "ADMIN_EMAIL=${ADMIN_EMAIL}"
  echo "ADMIN_PASSWORD=${ADMIN_PASSWORD}"
  echo ""
  if [[ "$COMPOSE_PROFILES" == "external" ]]; then
    echo "# External Postgres"
    echo "DATABASE_URL=${DATABASE_URL}"
    echo "DATABASE_SSL=${DATABASE_SSL}"
  else
    echo "# Bundled Postgres"
    echo "POSTGRES_USER=${POSTGRES_USER}"
    echo "POSTGRES_PASSWORD=${POSTGRES_PASSWORD}"
    echo "POSTGRES_DB=${POSTGRES_DB}"
  fi
} > ".env"

echo ""
echo "Wrote .env (mode: ${MODE_LABEL}, permissions: 600)."

# ---------------------------------------------------------------------------
# Step 6: Boot Freebase
# ---------------------------------------------------------------------------

echo ""
START_NOW="$(prompt "Start Freebase now with 'docker compose up -d'? (y/n)" "y")"
if [[ "$START_NOW" =~ ^[Yy]$ ]]; then
  echo ""
  echo "Starting Freebase..."
  docker compose up -d

  echo -n "Waiting for Freebase to become healthy"
  HEALTH_URL="http://localhost:${PORT}/system/health"
  READY="false"
  for _ in $(seq 1 30); do
    if has_cmd curl && curl -fsS "$HEALTH_URL" >/dev/null 2>&1; then
      READY="true"
      break
    elif has_cmd wget && wget -qO- "$HEALTH_URL" >/dev/null 2>&1; then
      READY="true"
      break
    fi
    echo -n "."
    sleep 1
  done
  echo ""

  if [[ "$READY" == "true" ]]; then
    echo ""
    echo "Freebase is up and running!"
  else
    echo ""
    echo "Containers started, still warming up. Check status with: docker compose logs -f"
  fi
else
  echo ""
  echo "Start anytime with: docker compose up -d"
fi

echo ""
echo "----------------------------------------"
echo "  Health:       http://localhost:${PORT}/system/health"
echo "  API Docs:     http://localhost:${PORT}/system/docs"
echo "  Admin Email:  ${ADMIN_EMAIL}"
if [[ "$ADMIN_PASSWORD_GENERATED" == "true" ]]; then
  echo "  Admin Pass:   ${ADMIN_PASSWORD}"
  echo "  (Saved in .env — keep it safe)"
fi
echo "----------------------------------------"
echo "  Logs:         docker compose logs -f"
echo "  Stop:         docker compose down"
echo "----------------------------------------"
echo ""
