# HealthSteward waitlist Worker

A tiny Cloudflare Worker + D1 database behind the consumer-app waitlist form on
`healthstewardai.com`. Single-step signup (no confirmation email). Stores only the email
and proof of consent (wording version + timestamp). Answers to the optional
questions are stored separately, only with their own consent. For new signups it also keeps how
they arrived (another site's host name or a link tag, and which form). The Worker has no analytics.

## Deploy (one time)

```bash
cd waitlist-worker
npm install
npx wrangler login
npx wrangler d1 create healthsteward-waitlist --jurisdiction=us   # set at creation, cannot be changed later; copy the database_id it prints
# paste that id into wrangler.toml (database_id)
npx wrangler d1 execute healthsteward-waitlist --remote --file=schema.sql
npx wrangler deploy                                # creates waitlist.healthstewardai.com
```

Then set the secret that keys the hashes (required; the Worker refuses signups without it):

```bash
openssl rand -hex 32          # generate a random value and store it in your password manager
npx wrangler secret put HASH_SECRET   # paste that value
```

Keep a copy: the suppression list is only useful while you still have the same secret.

## Update an existing deployment

Order matters: database, then Worker, then the site.

```bash
# 1. back up first (the file holds email addresses: keep it out of the repo and delete it afterwards)
npx wrangler d1 export healthsteward-waitlist --remote --output ~/waitlist-backup.sql
npx wrangler d1 execute healthsteward-waitlist --remote --command "SELECT count(*) FROM waitlist"
# 2. add the missing tables; existing tables and rows are not touched
npx wrangler d1 execute healthsteward-waitlist --remote --file=schema.sql
npx wrangler deploy
# 3. the count must be unchanged
npx wrangler d1 execute healthsteward-waitlist --remote --command "SELECT count(*) FROM waitlist"
```

The Worker still accepts the previous signup wording, so the old form keeps working until the
site is updated. Remove `2026-10-29-v1` from `KNOWN_CONSENT_VERSIONS` afterwards.

## Day-to-day

```bash
# how many people
npx wrangler d1 execute healthsteward-waitlist --remote --command "SELECT count(*) FROM waitlist"
# export (CSV-ish JSON)
npx wrangler d1 execute healthsteward-waitlist --remote --json --command "SELECT email, consent_version, consented_at FROM waitlist"
```

## Answers to the optional questions

```bash
# totals for one question (role, doctors, systems, plan, early)
npx wrangler d1 execute healthsteward-waitlist --remote --command "SELECT plan, count(*) FROM answers GROUP BY plan"
# where signups came from
npx wrangler d1 execute healthsteward-waitlist --remote --command "SELECT coalesce(source, referrer, 'direct') AS via, count(*) FROM signup_source GROUP BY via"
# people who want early access
npx wrangler d1 execute healthsteward-waitlist --remote --command "SELECT email, role FROM answers WHERE early='yes'"
# someone withdraws consent for their answers but stays on the list (lowercase email)
npx wrangler d1 execute healthsteward-waitlist --remote --command "DELETE FROM answers WHERE email='person@example.com'"
```

All answers are deleted from 25 December 2027, and new answers are refused from then.

## Health data requests

The optional answers are covered by the site's health data privacy policy. Requests arrive at
contact@healthstewardai.com. Confirm they come from the signed-up address.

- Answer within 45 days of receiving the request. One further 45 days is allowed if needed: say so,
  with the reason, within the first 45.
- Copy of their data (lowercase email):
  `npx wrangler d1 execute healthsteward-waitlist --remote --command "SELECT * FROM waitlist LEFT JOIN signup_source USING(email) LEFT JOIN answers USING(email) WHERE email='person@example.com'"`
  Say who it is shared with: no third parties or affiliates; Cloudflare hosts it as our processor.
- Withdraw consent or delete answers: the `DELETE FROM answers` command above. Also delete any
  export or backup file you made that contains them (backups at the latest within 6 months).
  Cloudflare's database history expires by itself within 30 days.
- Refusing a request: say why and how to appeal. Answer an appeal in writing within 45 days, with
  reasons; if you deny it, include https://www.atg.wa.gov/file-complaint
- Only you should have access to the database. Keep two-factor sign-in on the Cloudflare account.

## Remove someone (deletion or unsubscribe request)

```bash
EMAIL=person@example.com                       # lowercase
HASH=$(printf 'email:%s' "$EMAIL" | openssl dgst -sha256 -hmac "$HASH_SECRET" | awk '{print $NF}')
npx wrangler d1 execute healthsteward-waitlist --remote --command "DELETE FROM answers WHERE email='$EMAIL'; DELETE FROM answer_token WHERE email='$EMAIL'; DELETE FROM signup_source WHERE email='$EMAIL'; DELETE FROM waitlist WHERE email='$EMAIL'; INSERT OR IGNORE INTO suppression VALUES ('$HASH', date('now'))"
```

Then delete the weekly digest emails that list the address from the inbox that receives them (the
privacy notice promises this). If the address signs up again through the current form, it is added
as new.

Deletion and suppression are separate steps. Deleting the rows erases the person's details.
The suppression row keeps only a keyed hash (HMAC, not practically reversible without the secret) so the
person is not re-added by re-importing an old export. Keep suppression
rows only as long as the waitlist exists; delete them when you shut it down. When you later
load the list into an email tool, exclude anyone in `suppression` and anyone who has
unsubscribed there.

## Weekly digest

Every Friday at 10pm Pacific the Worker emails the owner a summary: new signups this week
(email, time), the total, how many answered the optional questions (a count, never
the answers), and 0-new weeks too. Cron triggers run in UTC only (and
weekdays count from Sunday=1), so `wrangler.toml` fires Saturday 05:00 and 06:00 UTC and the Worker
sends only on the run that is 10pm Pacific, which keeps it at 10pm through daylight-saving changes.

- Sent with the Cloudflare Email Service `send_email` binding (`EMAIL`) from `DIGEST_FROM`
  (`waitlist@healthstewardai.com`) to the secret `DIGEST_TO` (keeps the address out of this public
  repo): `npx wrangler secret put DIGEST_TO`.
- Failures are only visible with `npx wrangler tail` (request logging is off). Test locally with
  `bash test/digest.sh`.
- The email contains signup addresses, so it goes to the owner only.

## Behavior

- `POST /join` with JSON `{email, consent_version, adult, website?}`; `website` is a
  hidden honeypot field that must stay empty. Returns a one-time `token`, valid for 2 hours.
- `POST /answers` with that token and `consent: true`. There is no way to read answers over HTTP.
- With the current signup wording, `/join` returns `already: true` for a listed address, and the
  form says so. This lets anyone who knows an address check whether it is listed; the rate limit
  slows bulk checking. The previous wording gets the same success response either way.
- With the current wording, a removed address that signs up again is added as new and its
  suppression row is deleted. There is no email verification, so someone else could do this.
- There is no email verification, so someone who knows an address that has not answered yet could
  answer for it. The first answers are kept and cannot be overwritten over HTTP.
- 5 requests per client per 10 minutes (counters keyed with an HMAC of the IP, purged within a day; the raw IP is never stored).
- CORS limited to `ALLOWED_ORIGINS` in `wrangler.toml`.
- Changing the consent wording on the site: add a new version string in `src/index.js` and in
  the signup script, then redeploy.

## Local test

Create a `.dev.vars` file containing `HASH_SECRET=any-local-value` (it is git-ignored), then:

```bash
bash test/smoke.sh    # duplicate, suppression, export, deletion, rate limit
bash test/answers.sh  # eligibility, consent, one-time token, source, deletion
bash test/migrate.sh  # existing signups survive a schema update
```

The exact consent wording for each `consent_version` lives in `consent-versions.md`.

## Data location and retention (verified against Cloudflare's docs, Oct 2026)

- `--jurisdiction=us` makes D1 run and store the database in the United States. It does not
  restrict where Workers run or where requests are answered, and it can't be changed after
  the database is created. (If a location hint is also given, the jurisdiction wins.)
- D1 Time Travel is always on: the database can be restored to any point in the last 7 days
  on the free plan (30 on paid). It restores the whole database, not single rows, so a row you
  deleted can exist in that history until it ages out.
