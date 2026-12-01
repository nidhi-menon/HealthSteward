// HealthSteward waitlist.
//   POST /join    {email, consent_version, adult, in_us, referrer?, source?, form?, website?}
//                 -> {ok, token, already}
//   POST /answers {token, consent, consent_version, role?, doctors?, systems?, plan?, early?}
// No confirmation email. Optional answers are stored only with consent and are deleted later.

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_EMAIL = 254;
const MAX_BODY = 2048;          // bytes; a valid signup is well under 1 KB
const RATE_LIMIT = 5;           // requests ...
const RATE_WINDOW_SEC = 600;    // ... per 10 minutes per client
const KNOWN_CONSENT_VERSIONS = new Set(["2026-10-29-v1", "2026-11-28-v2"]);
const ELIGIBILITY_VERSIONS = new Set(["2026-11-28-v2"]);   // these require adult and in_us
const ANSWER_CONSENT_VERSIONS = new Set(["answers-2026-11-28-v1"]);
const TOKEN_TTL_SEC = 2 * 3600;
const ANSWERS_PURGE_FROM = Date.UTC(2027, 11, 25);
const DIGEST_CRON = "0 5,6 * * sat";                 // must match wrangler.toml; other runs only purge
const RATE_KEEP_SEC = 23 * 3600;                     // with hourly purges, nothing is kept past a day
const REFERRER_RE = /^[a-z0-9.-]{1,100}$/;           // a site's host name, never a full address
const SOURCE_RE = /^[A-Za-z0-9_.-]{1,60}$/;          // a link tag
const FORMS = ["hero", "final", "waitlist-page"];
const CHOICES = {
  role: ["me", "care", "both"],
  doctors: ["1", "2-3", "4-6", "7+"],
  systems: ["1", "2", "3", "4+", "ns"],
  plan: ["solo", "plus", "family", "none"],
  early: ["yes", "no"],
};

export default {
  async scheduled(controller, env, ctx) {
    ctx.waitUntil((async () => {
      await purge(controller, env);
      if (controller.cron === DIGEST_CRON) await sendWeeklyDigest(controller, env);
    })());
  },

  async fetch(request, env) {
    const url = new URL(request.url);
    const cors = corsHeaders(request, env);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }
    if (!["/join", "/answers"].includes(url.pathname) || request.method !== "POST") {
      return json({ ok: false, error: "not_found" }, 404, cors);
    }
    if (!cors["Access-Control-Allow-Origin"]) {
      return json({ ok: false, error: "forbidden_origin" }, 403, cors);
    }

    if (Number(request.headers.get("Content-Length") || 0) > MAX_BODY) {
      return json({ ok: false, error: "too_large" }, 413, cors);
    }
    let body;
    try {
      const text = await request.text();
      if (text.length > MAX_BODY) return json({ ok: false, error: "too_large" }, 413, cors);
      body = JSON.parse(text);
    } catch {
      return json({ ok: false, error: "invalid_json" }, 400, cors);
    }

    if (!body || typeof body !== "object") return json({ ok: false, error: "invalid_json" }, 400, cors);
    if (url.pathname === "/answers") return saveAnswers(request, env, body, cors);

    // Honeypot: real people never fill this hidden field. Pretend success so bots learn nothing.
    if (typeof body.website === "string" && body.website.trim() !== "") {
      return json({ ok: true, token: randomToken(), already: false }, 200, cors);
    }

    const email = String(body.email ?? "").trim().toLowerCase();
    if (email.length > MAX_EMAIL || !EMAIL_RE.test(email)) {
      return json({ ok: false, error: "invalid_email" }, 400, cors);
    }
    const consentVersion = String(body.consent_version ?? "");
    if (!KNOWN_CONSENT_VERSIONS.has(consentVersion)) {
      return json({ ok: false, error: "invalid_consent" }, 400, cors);
    }
    if (ELIGIBILITY_VERSIONS.has(consentVersion) && (body.adult !== true || body.in_us !== true)) {
      return json({ ok: false, error: "confirmation_required" }, 400, cors);
    }

    if (!env.HASH_SECRET) {
      console.error("HASH_SECRET is not set");
      return json({ ok: false, error: "server_error" }, 500, cors);
    }

    try {
      const ip = request.headers.get("CF-Connecting-IP") || "unknown";
      if (await isRateLimited(env, ip)) {
        return json({ ok: false, error: "rate_limited" }, 429, { ...cors, "Retry-After": "60" });
      }

      const emailHash = await keyedHash(env.HASH_SECRET, `email:${email}`);
      let suppressed = await env.DB
        .prepare("SELECT 1 FROM suppression WHERE email_hash = ?")
        .bind(emailHash)
        .first();
      // With the current wording the form says whether an address is already listed, and
      // someone removed earlier who signs up again is added like anyone new. The previous
      // wording gets one response for all and does not add removed addresses back.
      const current = ELIGIBILITY_VERSIONS.has(consentVersion);
      if (suppressed && current) {
        await env.DB.prepare("DELETE FROM suppression WHERE email_hash = ?").bind(emailHash).run();
        suppressed = null;
      }
      let already = false;
      if (!suppressed) {
        const inserted = await env.DB
          .prepare(
            "INSERT INTO waitlist (email, consent_version, consented_at) " +
              "VALUES (?, ?, ?) ON CONFLICT(email) DO NOTHING"
          )
          .bind(email, consentVersion, new Date().toISOString())
          .run();
        already = inserted.meta.changes === 0;
        if (!already) await storeSource(env, email, body);
      }
      const token = randomToken();
      await storeToken(env, token, suppressed ? null : email);
      return json(current ? { ok: true, token, already } : { ok: true, token }, 200, cors);
    } catch (err) {
      console.error("join failed", err && err.message);
      return json({ ok: false, error: "server_error" }, 500, cors);
    }
  },
};

// Optional answers. The token comes from /join and works once, so nothing here takes an email
// address and nothing can be read back.
async function saveAnswers(request, env, body, cors) {
  if (body.consent !== true || !ANSWER_CONSENT_VERSIONS.has(String(body.consent_version ?? ""))) {
    return json({ ok: false, error: "invalid_consent" }, 400, cors);
  }
  const answers = {};
  for (const [field, allowed] of Object.entries(CHOICES)) {
    const value = body[field] ?? null;
    if (value !== null && !allowed.includes(value)) {
      return json({ ok: false, error: "invalid_answer" }, 400, cors);
    }
    answers[field] = value;
  }
  if (Date.now() >= ANSWERS_PURGE_FROM) return json({ ok: false, error: "closed" }, 410, cors);
  if (!env.HASH_SECRET) {
    console.error("HASH_SECRET is not set");
    return json({ ok: false, error: "server_error" }, 500, cors);
  }

  try {
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    if (await isRateLimited(env, `answers:${ip}`)) {
      return json({ ok: false, error: "rate_limited" }, 429, { ...cors, "Retry-After": "60" });
    }
    // Deleting and returning in one statement makes the token single-use.
    const row = await env.DB
      .prepare("DELETE FROM answer_token WHERE token_hash = ? AND expires_at > ? RETURNING email")
      .bind(await keyedHash(env.HASH_SECRET, `token:${String(body.token ?? "")}`), nowSec())
      .first();
    if (!row) return json({ ok: false, error: "expired" }, 410, cors);

    if (row.email && Object.values(answers).some((v) => v !== null)) {
      // First answers win, and only for an address that is still on the list.
      await env.DB
        .prepare(
          "INSERT INTO answers (email, role, doctors, systems, plan, early, consent_version, consented_at) " +
            "SELECT email, ?, ?, ?, ?, ?, ?, ? FROM waitlist WHERE email = ? " +
            "ON CONFLICT(email) DO NOTHING"
        )
        .bind(answers.role, answers.doctors, answers.systems, answers.plan, answers.early,
          body.consent_version, new Date().toISOString(), row.email)
        .run();
    }
    return json({ ok: true }, 200, cors);
  } catch (err) {
    console.error("answers failed", err && err.message);
    return json({ ok: false, error: "server_error" }, 500, cors);
  }
}

// How a new signup arrived. Only for newer wording, which the privacy notice covers.
async function storeSource(env, email, body) {
  if (!ELIGIBILITY_VERSIONS.has(String(body.consent_version))) return;
  const pick = (value, ok) => (typeof value === "string" && ok(value) ? value : null);
  const referrer = pick(body.referrer, (v) => REFERRER_RE.test(v));
  const source = pick(body.source, (v) => SOURCE_RE.test(v));
  const form = pick(body.form, (v) => FORMS.includes(v));
  if (!referrer && !source && !form) return;
  try {
    await env.DB
      .prepare("INSERT OR IGNORE INTO signup_source (email, referrer, source, form) VALUES (?, ?, ?, ?)")
      .bind(email, referrer, source, form)
      .run();
  } catch (err) {
    console.error("source failed", err && err.message);   // the signup itself already succeeded
  }
}

// A token is stored for every signup, with no email when answers must be dropped, so the
// response to /answers is the same either way.
async function storeToken(env, token, email) {
  try {
    await env.DB
      .prepare("INSERT INTO answer_token (token_hash, email, expires_at) VALUES (?, ?, ?)")
      .bind(await keyedHash(env.HASH_SECRET, `token:${token}`), email, nowSec() + TOKEN_TTL_SEC)
      .run();
    if (Math.random() < 0.05) {
      await env.DB.prepare("DELETE FROM answer_token WHERE expires_at <= ?").bind(nowSec()).run();
    }
  } catch (err) {
    console.error("token failed", err && err.message);   // the signup itself already succeeded
  }
}

async function purge(controller, env) {
  try {
    await env.DB.prepare("DELETE FROM answer_token WHERE expires_at <= ?").bind(nowSec()).run();
    await env.DB.prepare("DELETE FROM rate_limit WHERE window < ?")
      .bind(Math.floor((controller.scheduledTime / 1000 - RATE_KEEP_SEC) / RATE_WINDOW_SEC)).run();
    if (controller.scheduledTime >= ANSWERS_PURGE_FROM) await env.DB.prepare("DELETE FROM answers").run();
  } catch (err) {
    console.error("purge failed", err && err.message);
  }
}

function nowSec() {
  return Math.floor(Date.now() / 1000);
}

function randomToken() {
  return [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function corsHeaders(request, env) {
  const origin = request.headers.get("Origin") || "";
  const allowed = (env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
  const headers = {
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
  if (allowed.includes(origin) || allowed.includes("*")) {
    headers["Access-Control-Allow-Origin"] = allowed.includes("*") ? "*" : origin;
  }
  return headers;
}

async function isRateLimited(env, ip) {
  const now = Math.floor(Date.now() / 1000);
  const window = Math.floor(now / RATE_WINDOW_SEC);
  const key = await keyedHash(env.HASH_SECRET, `ip:${ip}`);
  // Opportunistic cleanup, so no IP-derived value outlives roughly a day.
  if (Math.random() < 0.05) {
    await env.DB.prepare("DELETE FROM rate_limit WHERE window < ?")
      .bind(window - Math.ceil(86400 / RATE_WINDOW_SEC)).run();
  }
  await env.DB
    .prepare(
      "INSERT INTO rate_limit (key, window, count) VALUES (?, ?, 1) " +
        "ON CONFLICT(key, window) DO UPDATE SET count = count + 1"
    )
    .bind(key, window)
    .run();
  const row = await env.DB
    .prepare("SELECT count FROM rate_limit WHERE key = ? AND window = ?")
    .bind(key, window)
    .first();
  return (row?.count ?? 0) > RATE_LIMIT;
}

// Keyed hash (HMAC-SHA-256). A plain hash of an IP address or email can be reversed by
// guessing, so both are keyed with a secret (HASH_SECRET) that never leaves Cloudflare.
async function keyedHash(secret, text) {
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function json(obj, status, headers = {}) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers },
  });
}

// ---- Weekly digest -------------------------------------------------------------------------
// Cron triggers run in UTC only, and Friday 10pm Pacific is Sat 05:00 UTC in daylight time and
// Sat 06:00 UTC in standard time. wrangler.toml fires at both hours; this check lets only the
// one that is 10pm Pacific through, so the digest lands at 10pm Pacific all year.
const DIGEST_DAYS = 7;
const DIGEST_MAX_ROWS = 100;
const PT = "America/Los_Angeles";

function pacificParts(date) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: PT, weekday: "short", hour: "numeric", hourCycle: "h23",
  }).formatToParts(date);
  const get = (t) => parts.find((p) => p.type === t)?.value;
  return { weekday: get("weekday"), hour: Number(get("hour")) };
}

function fmtPacific(iso) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: PT, month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  }).format(new Date(iso));
}

async function sendWeeklyDigest(controller, env) {
  const scheduled = new Date(controller.scheduledTime);
  const { weekday, hour } = pacificParts(scheduled);
  if (!(weekday === "Fri" && hour === 22)) return;          // the other cron hour: skip

  if (!env.EMAIL || !env.DIGEST_TO || !env.DIGEST_FROM) {
    console.error("digest not configured (EMAIL binding, DIGEST_TO, DIGEST_FROM)");
    return;
  }
  try {
    const since = new Date(scheduled.getTime() - DIGEST_DAYS * 86400 * 1000).toISOString();
    const total = (await env.DB.prepare("SELECT count(*) AS n FROM waitlist").first()).n;
    const { results } = await env.DB
      .prepare("SELECT email, consented_at, referrer, source FROM waitlist " +
        "LEFT JOIN signup_source USING (email) WHERE consented_at >= ? ORDER BY consented_at")
      .bind(since)
      .all();
    // A count only: answers are never emailed.
    const answered = (await env.DB.prepare("SELECT count(*) AS n FROM answers").first()).n;
    const shown = results.slice(0, DIGEST_MAX_ROWS);
    const lines = shown.map((r) =>
      `${fmtPacific(r.consented_at)} PT  ${r.email}` +
      `${r.source || r.referrer ? `  via ${r.source || r.referrer}` : ""}`);
    if (results.length > shown.length) lines.push(`...and ${results.length - shown.length} more`);

    const text =
      `HealthSteward waitlist, week ending ${fmtPacific(scheduled.toISOString())} PT\n\n` +
      `New this week: ${results.length}\nTotal on the list: ${total}\n` +
      `Answered the optional questions: ${answered}\n\n` +
      (lines.length ? `New signups:\n${lines.join("\n")}\n` : "No new signups this week.\n") +
      `\nTo remove someone, see waitlist-worker/README.md.`;

    await env.EMAIL.send({
      to: env.DIGEST_TO,
      from: env.DIGEST_FROM,
      subject: `HealthSteward waitlist: ${results.length} new this week (${total} total)`,
      text,
    });
  } catch (err) {
    console.error("digest failed", err && (err.code || err.message));
  }
}
