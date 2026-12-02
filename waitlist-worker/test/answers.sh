#!/usr/bin/env bash
# Local check of the optional answers: age check, consent, one-time token, expiry, deletion.
# Usage: cd waitlist-worker && bash test/answers.sh   (needs a .dev.vars with HASH_SECRET=...)
set -u
cd "$(dirname "$0")/.."
PORT=8789; BASE=http://localhost:$PORT; ORIGIN="Origin: https://healthstewardai.com"
fail=0
ok(){ echo "PASS  $1"; }; bad(){ echo "FAIL  $1"; fail=1; }
check(){ [ "$2" = "$3" ] && ok "$1" || bad "$1 (expected $3, got $2)"; }
q(){ npx wrangler d1 execute healthsteward-waitlist --local --json --command "$1" 2>/dev/null; }
one(){ q "$1" | python3 -c "import sys,json; r=json.load(sys.stdin)[0]['results']; print(list(r[0].values())[0] if r else '')"; }
BODY=$(mktemp); n=0
# each request uses its own client address so the rate limit does not interfere
call(){ n=$((n+1)); curl -s -o "$BODY" -w '%{http_code}' -X POST "$BASE$1" -H "$ORIGIN" -H "CF-Connecting-IP: 10.0.0.$n" -H 'Content-Type: application/json' -d "$2"; }
token(){ python3 -c "import sys,json; print(json.load(open('$BODY')).get('token',''))"; }
join(){ printf '{"email":"%s","consent_version":"2026-11-28-v2","adult":true,"in_us":true%s}' "$1" "${2:-}"; }
ans(){ printf '{"token":"%s","consent":true,"consent_version":"answers-2026-11-28-v1","role":"%s","plan":"plus","early":"yes"}' "$1" "$2"; }

rm -rf .wrangler
npx wrangler d1 execute healthsteward-waitlist --local --file=schema.sql >/dev/null 2>&1
(npx wrangler dev --port $PORT >/dev/null 2>&1 &)
trap 'pkill -f "wrangler dev --port $PORT" 2>/dev/null; pkill -f "port $PORT" 2>/dev/null; rm -rf .wrangler "$BODY"' EXIT
for i in $(seq 1 40); do curl -s -o /dev/null -X OPTIONS "$BASE/join" -H "$ORIGIN" && break; sleep 1; done

check "new wording needs age confirmation" "$(call /join '{"email":"kid@example.com","consent_version":"2026-11-28-v2","in_us":true}')" 400
check "new wording needs US confirmation" "$(call /join '{"email":"abroad@example.com","consent_version":"2026-11-28-v2","adult":true}')" 400
check "previous wording still accepted" "$(call /join '{"email":"old@example.com","consent_version":"2026-10-29-v1"}')" 200

already(){ python3 -c "import json; print(json.load(open('$BODY')).get('already'))"; }
check "signup returns 200" "$(call /join "$(join a@example.com)")" 200; T=$(token)
check "a new address is reported as new" "$(already)" False
call /join "$(join A@Example.com)" >/dev/null
check "a listed address is reported as listed" "$(already)" True
check "listed once" "$(one "SELECT count(*) FROM waitlist WHERE email='a@example.com'")" 1
q "INSERT INTO suppression VALUES ('$(printf 'email:removed@example.com' | openssl dgst -sha256 -hmac "$(grep HASH_SECRET .dev.vars | cut -d= -f2-)" | awk '{print $NF}')','test')" >/dev/null
removed(){ one "SELECT count(*) FROM waitlist WHERE email='removed@example.com'"; }
check "previous wording gets the same reply for a removed address" "$(call /join '{"email":"removed@example.com","consent_version":"2026-10-29-v1"}')" 200
check "and does not add it back" "$(removed)" 0
check "a removed address can sign up again" "$(call /join "$(join removed@example.com)")" 200
check "it is reported as new" "$(already)" False
check "and is stored" "$(removed)" 1
check "its block is lifted" "$(one "SELECT count(*) FROM suppression")" 0
[ ${#T} = 48 ] && ok "signup returns a token" || bad "token"
check "answers without consent rejected" "$(call /answers "{\"token\":\"$T\",\"plan\":\"solo\"}")" 400
check "unknown choice rejected" "$(call /answers "$(ans "$T" admin)")" 400
check "unknown plan rejected" "$(call /answers "{\"token\":\"$T\",\"consent\":true,\"consent_version\":\"answers-2026-11-28-v1\",\"plan\":\"gold\"}")" 400
check "removed role choice rejected" "$(call /answers "$(ans "$T" other)")" 400
check "answers accepted" "$(call /answers "$(ans "$T" both)")" 200
check "answers stored against the signup" "$(one "SELECT role FROM answers WHERE email='a@example.com'")" both
check "chosen plan stored" "$(one "SELECT plan FROM answers WHERE email='a@example.com'")" plus
check "token works once" "$(call /answers "$(ans "$T" me)")" 410

call /join "$(join a@example.com)" >/dev/null; T2=$(token)
check "second signup of same address looks the same" "$(call /answers "$(ans "$T2" care)")" 200
check "first answers are not overwritten" "$(one "SELECT role FROM answers WHERE email='a@example.com'")" both

check "made-up token rejected" "$(call /answers "$(ans deadbeef me)")" 410
call /join "$(join late@example.com)" >/dev/null; T3=$(token)
q "UPDATE answer_token SET expires_at = 0 WHERE email='late@example.com'" >/dev/null
check "expired token rejected" "$(call /answers "$(ans "$T3" me)")" 410

call /join "$(join bot@example.com ',"website":"x"')" >/dev/null
[ -n "$(token)" ] && ok "honeypot response looks the same" || bad "honeypot token"
check "honeypot stores nothing" "$(one "SELECT count(*) FROM waitlist WHERE email='bot@example.com'")" 0

call /join "$(join gone@example.com)" >/dev/null; T4=$(token)
q "DELETE FROM waitlist WHERE email='gone@example.com'" >/dev/null
call /answers "$(ans "$T4" me)" >/dev/null
check "no answers kept for a removed address" "$(one "SELECT count(*) FROM answers WHERE email='gone@example.com'")" 0
check "no read endpoint" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/answers" -H "$ORIGIN")" 404

src(){ one "SELECT coalesce($2,'-') FROM signup_source WHERE email='$1'"; }
call /join "$(join s@example.com ',"referrer":"linkedin.com","source":"producthunt","form":"hero"')" >/dev/null
check "referring site stored" "$(src s@example.com referrer)" linkedin.com
check "link tag stored" "$(src s@example.com source)" producthunt
call /join "$(join s@example.com ',"referrer":"example.org"')" >/dev/null
check "how someone arrived is not overwritten" "$(src s@example.com referrer)" linkedin.com
call /join "$(join t@example.com ',"referrer":"https://x.com/?e=a@b.com","source":"a@b.com","form":"hero"')" >/dev/null
check "full addresses are not stored" "$(src t@example.com referrer)$(src t@example.com source)" "--"
call /join '{"email":"v1@example.com","consent_version":"2026-10-29-v1","referrer":"linkedin.com"}' >/dev/null
check "nothing extra stored for the previous wording" "$(one "SELECT count(*) FROM signup_source WHERE email='v1@example.com'")" 0

now=$(date +%s); q "INSERT INTO rate_limit VALUES ('stale', $(( (now - 90000) / 600 )), 1), ('fresh', $(( now / 600 )), 1)" >/dev/null
curl -s -o /dev/null "$BASE/cdn-cgi/local/scheduled?cron=30+*+*+*+*&time=${now}000"; sleep 1.5
check "hourly run deletes day-old limit counters" "$(one "SELECT count(*) FROM rate_limit WHERE key='stale'")" 0
check "hourly run keeps current counters" "$(one "SELECT count(*) FROM rate_limit WHERE key='fresh'")" 1

run(){ curl -s -o /dev/null "$BASE/cdn-cgi/local/scheduled?cron=30+*+*+*+*&time=$(python3 -c "import datetime;print(int(datetime.datetime.fromisoformat('$1').replace(tzinfo=datetime.timezone.utc).timestamp()*1000))")"; sleep 1.5; }
run 2027-12-18T06:00:00; check "answers kept before the cutoff" "$(one "SELECT count(*) FROM answers")" 1
run 2027-12-25T05:00:00; check "answers deleted from 25 Dec 2027" "$(one "SELECT count(*) FROM answers")" 0
check "signups are not deleted" "$(one "SELECT count(*) FROM waitlist WHERE email='a@example.com'")" 1

[ $fail = 0 ] && echo "ALL PASSED" || { echo "SOME FAILED"; exit 1; }
