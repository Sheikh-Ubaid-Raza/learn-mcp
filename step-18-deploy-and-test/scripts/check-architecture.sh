#!/usr/bin/env bash
# Architecture check for Step 18.
#
# Searches the source for the boundaries written in ARCHITECTURE.md. Exits
# non-zero and names the rule, file and line for every violation. A missing
# source folder or a failed search also fails the check.
#
# What it checks:
#   ARCH-1  only src/db.ts imports a PostgreSQL driver
#   ARCH-2  only src/db.ts opens transactions / calls set_config; only
#           src/db.ts and src/tenant-router.ts use the transaction helpers
#   ARCH-3  tenantKey/tenantObjectName live only in src/tenant.ts; KV access is
#           only in src/company-settings.ts with tenantKey; idFromName is only
#           used in files that call tenantObjectName
#   ARCH-4  only auth.ts/security.ts read their secret names; Worker code never
#           reads DATABASE_URL; logging calls never mention a secret env name
#   ARCH-5  no single-line Zod schema field names orgId/userId/org_id/user_id
#           (except internal message envelopes in events.ts/order-imports.ts)
#
# What it cannot catch: dynamic imports or aliases, multi-line/computed schema
# fields, missing tenant filters inside the allowed transaction helper, KV or
# Object names hand-built in a file that also mentions the helper, missing
# OAuth scopes, unsafe confirmations, injection or runtime isolation failures.
# See ARCHITECTURE.md for the full list.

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

# check_rule RULE PATTERN [ALLOWED_FILE_REGEX] [ROOTS]
# Scans ROOTS (default "src scripts widgets") for PATTERN. Matching paths whose
# path matches ALLOWED_FILE_REGEX are skipped. A grep error (exit >1) fails.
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

# ARCH-1: only src/db.ts imports a PostgreSQL driver.
check_rule "ARCH-1 (database driver boundary)" \
  "from [\"'](pg|postgres|@neondatabase/serverless)[\"']|require\\([\"'](pg|postgres|@neondatabase/serverless)[\"']\\)" \
  '^src/db\.ts$'

# ARCH-2: transaction SQL and set_config only in src/db.ts (Worker source).
check_rule "ARCH-2 (tenant transaction: transaction/set_config only in src/db.ts)" \
  "SELECT[[:space:]]+set_config|\\.query\\([[:space:]]*[\"'\`](BEGIN|COMMIT|ROLLBACK)[\"'\`]" \
  '^src/db\.ts$' \
  "src"

# ARCH-2: transaction helpers only used by src/db.ts and src/tenant-router.ts.
check_rule "ARCH-2 (tenant transaction: helper calls only from src/tenant-router.ts)" \
  "\\b(runInTenantTransaction|forTenant|withPgClient)\\b" \
  '^(src/db\.ts|src/tenant-router\.ts)$' \
  "src"

# ARCH-3: tenant naming helpers are defined only in src/tenant.ts.
check_rule "ARCH-3 (tenant naming: helper definitions only in src/tenant.ts)" \
  "(export[[:space:]]+)?(async[[:space:]]+)?function[[:space:]]+(tenantKey|tenantObjectName)\\b|(export[[:space:]]+)?const[[:space:]]+(tenantKey|tenantObjectName)\\b" \
  '^src/tenant\.ts$'

# ARCH-3: direct KV access only in src/company-settings.ts.
check_rule "ARCH-3 (tenant naming: KV access only in src/company-settings.ts)" \
  "SETTINGS_KV[[:space:]]*\\.(get|put|delete|list)\\b|(^|[^A-Za-z0-9_])kv\\.(get|put|delete|list)\\(" \
  '^src/company-settings\.ts$'

if ! grep -qE "tenantKey\\(" src/company-settings.ts 2>/dev/null; then
  echo "FAIL ARCH-3 (tenant naming): src/company-settings.ts does not build its KV key with tenantKey()"
  violations=$((violations + 1))
fi

# ARCH-3: any file using .idFromName( must also call tenantObjectName(.
tmp_ids=$(mktemp)
grep -rnE --include='*.ts' -- "idFromName\\(" src >"$tmp_ids" 2>/dev/null
status=$?
if [ "$status" -gt 1 ]; then
  echo "FAIL ARCH-3 (tenant naming): idFromName search failed (grep exit $status)" >&2
  violations=$((violations + 1))
else
  while IFS= read -r line; do
    [ -z "$line" ] && continue
    file="${line%%:*}"
    if [ "$file" = "src/tenant.ts" ]; then
      continue
    fi
    if ! grep -qE "tenantObjectName\\(" "$file" 2>/dev/null; then
      echo "FAIL ARCH-3 (tenant naming: idFromName without tenantObjectName) $line"
      violations=$((violations + 1))
    fi
  done <"$tmp_ids"
fi
rm -f "$tmp_ids"

# ARCH-4: secret names only in their owning Worker modules.
check_rule "ARCH-4 (secrets: BETTER_AUTH_SECRET only in src/auth.ts)" \
  "BETTER_AUTH_SECRET" \
  '^src/auth\.ts$' \
  "src"
check_rule "ARCH-4 (secrets: CONFIRMATION_SECRET only in src/security.ts)" \
  "CONFIRMATION_SECRET" \
  '^src/security\.ts$' \
  "src"
check_rule "ARCH-4 (secrets: Worker code never reads a database connection variable)" \
  "(process\\.env|env)\\.(DATABASE_URL|ENTERPRISE_DATABASE_URL|TENANT_DATABASE_URLS)\\b" \
  '^$' \
  "src"
check_rule "ARCH-4 (secrets: logging never names a secret environment variable)" \
  "console\\.(log|error|warn)\\(.*(BETTER_AUTH_SECRET|CONFIRMATION_SECRET|ANTHROPIC_API_KEY|EVAL_MCP_TOKEN)" \
  '^$' \
  "src scripts widgets"

# ARCH-5: tenant identifiers never appear as single-line Zod input fields.
check_rule "ARCH-5 (tool inputs: no tenant identifier fields in Zod schemas)" \
  "^[[:space:]]*(orgId|userId|org_id|user_id|organizationId|companyId)[[:space:]]*:[[:space:]]*z\\." \
  '^(src/events\.ts|src/order-imports\.ts)$'

if [ "$violations" -gt 0 ]; then
  echo "Architecture check FAILED: $violations violation(s)." >&2
  exit 1
fi

echo "Architecture check passed (ARCH-1 to ARCH-5)."
