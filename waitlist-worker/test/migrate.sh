#!/usr/bin/env bash
# Applying the new schema to a database made by the previous one keeps existing signups.
# Usage: cd waitlist-worker && bash test/migrate.sh
set -u
cd "$(dirname "$0")/.."
OLD=$(mktemp); git show origin/main:waitlist-worker/schema.sql > "$OLD"
d1(){ npx wrangler d1 execute healthsteward-waitlist --local "$@" 2>/dev/null; }
row(){ d1 --json --command "SELECT email, consent_version, consented_at FROM waitlist" | python3 -c "import sys,json; print(json.load(sys.stdin)[0]['results'])"; }
rm -rf .wrangler; trap 'rm -rf .wrangler "$OLD"' EXIT
d1 --file="$OLD" >/dev/null
d1 --command "INSERT INTO waitlist (email,first_name,consent_version,consented_at) VALUES ('first@example.com','First','2026-10-29-v1','2026-10-30T08:00:00.000Z')" >/dev/null
before=$(row); d1 --file=schema.sql >/dev/null; d1 --file=schema.sql >/dev/null; after=$(row)
[ -n "$before" ] && [ "$before" = "$after" ] && echo "PASS  existing signup unchanged after applying the new schema twice" || { echo "FAIL  $before -> $after"; exit 1; }
# the old first_name column is dropped after the new service is deployed; the signup must survive that too
d1 --command "ALTER TABLE waitlist DROP COLUMN first_name" >/dev/null
dropped=$(row)
[ "$before" = "$dropped" ] && echo "PASS  existing signup unchanged after dropping first_name" || { echo "FAIL  $before -> $dropped"; exit 1; }
