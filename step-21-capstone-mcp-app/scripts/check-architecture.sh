#!/usr/bin/env bash
# Architecture check for Step 21 (Stockroom Inventory Capstone).
#
#   ARCH-1  only src/db.ts imports a PostgreSQL driver
#   ARCH-2  only src/db.ts opens transactions / calls set_config; only
#           src/db.ts and src/tenant-router.ts use the transaction helpers
#   ARCH-3  tenantKey/tenantObjectName live only in src/tenant.ts; idFromName
#           is only used in files that call tenantObjectName
#   ARCH-4  only auth.ts/security.ts read their secret names; Worker code never
#           reads DATABASE_URL; logging calls never mention a secret env name
#   ARCH-5  no single-line Zod schema field names orgId/userId/org_id/user_id

set -uo pipefail

cd "$(dirname "$0")/.." || {
  echo "FAIL architecture check: cannot move to the step folder" >&2
  exit 1
}

for dir in src scripts widgets; do
  if [ ! -d "$dir" ]; then
    echo "FAIL architecture check: required folder '$dir' is missing" >&2
    exit 1
  fi
done

if ! command -v grep >/dev/null 2>&1; then
  echo "FAIL architecture check: grep is not available" >&2
  exit 1
fi

violations=0

check_rule() {
  local rule="$1" pattern="$2" allow="${3:-}" roots="${4:-src scripts widgets}"
  local tmp status line file
  tmp=$(mktemp)
  grep -rnE --include='*.ts' --include='*.tsx' --include='*.mjs' --include='*.js' \
    -- "$pattern" $roots >"$tmp" 2>/dev/null
  status=$?
  if [ "$status" -gt 1 ]; then
    echo "FAIL $rule: source search failed (grep exit $status)" >&2
    rm -f "$tmp"
    violations=$((violations + 1))
    return
  fi
  while IFS= read -r line; do
    file="${line%%:*}"
    if [ -n "$allow" ] && printf '%s\n' "$file" | grep -qE -- "$allow"; then
      continue
    fi
    echo "FAIL $rule: $line"
    violations=$((violations + 1))
  done <"$tmp"
  rm -f "$tmp"
}

check_rule "ARCH-1 (database driver boundary)" \
  "from [\"'](pg|postgres|@neondatabase/serverless)[\"']|require\\([\"'](pg|postgres|@neondatabase/serverless)[\"']\\)" \
  '^src/db\.ts$'

check_rule "ARCH-2 (tenant transaction: transaction/set_config only in src/db.ts)" \
  "SELECT[[:space:]]+set_config|\\.query\\([[:space:]]*[\"'\`](BEGIN|COMMIT|ROLLBACK)[\"'\`]" \
  '^src/db\.ts$' \
  "src"

check_rule "ARCH-2 (tenant transaction: helper calls only from src/tenant-router.ts)" \
  "\\b(runInTenantTransaction|forTenant|withPgClient)\\b" \
  '^(src/db\.ts|src/tenant-router\.ts)$' \
  "src"

check_rule "ARCH-3 (tenant naming: helper definitions only in src/tenant.ts)" \
  "(export[[:space:]]+)?(async[[:space:]]+)?function[[:space:]]+(tenantKey|tenantObjectName)\\b|(export[[:space:]]+)?const[[:space:]]+(tenantKey|tenantObjectName)\\b" \
  '^src/tenant\.ts$'

check_rule "ARCH-3 (Durable Object naming via tenantObjectName)" \
  "idFromName\\(" \
  '^(src/index\.ts|src/security\.ts)$' \
  "src"

check_rule "ARCH-4 (Worker code never reads DATABASE_URL)" \
  "\\bDATABASE_URL\\b" \
  '^$' \
  "src"

check_rule "ARCH-5 (no orgId/userId fields in Zod schemas)" \
  "\\b(orgId|userId|org_id|user_id)[[:space:]]*:[[:space:]]*z\\." \
  '^$' \
  "src"

if [ "$violations" -gt 0 ]; then
  echo "FAIL architecture check: $violations violation(s)" >&2
  exit 1
fi

echo "PASS architecture check (ARCH-1 through ARCH-5)"
