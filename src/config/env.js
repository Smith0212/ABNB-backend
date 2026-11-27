const fs = require("fs");
const path = require("path");
const dotenv = require("dotenv");

dotenv.config();

const required = (name) => {
  const value = process.env[name];
  if (value === undefined || value === "") {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
};

/**
 * TLS settings for the PostgreSQL pool, in the shape node-postgres wants.
 *
 * Managed providers (Aiven, Neon, Supabase, RDS) refuse unencrypted
 * connections outright, and they sign server certs with a private CA that is
 * not in the system trust store — so plain `ssl: true` fails verification.
 * Point DB_SSL_CA at the provider's ca.pem to get a verified connection.
 *
 * Set DB_SSL=disable for a local cluster that speaks no TLS.
 */
const buildDbSsl = () => {
  if ((process.env.DB_SSL || "").toLowerCase() === "disable") return false;

  const caPath = process.env.DB_SSL_CA;
  if (!caPath) {
    // Encrypted, but the server's identity is unverified — a machine on the
    // path can present its own cert and read the traffic. Fine for a laptop
    // against a dev database; not fine for production.
    return { rejectUnauthorized: false };
  }

  const resolved = path.resolve(caPath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`DB_SSL_CA points at a missing file: ${resolved}`);
  }
  return { ca: fs.readFileSync(resolved, "utf8"), rejectUnauthorized: true };
};

const env = {
  nodeEnv: process.env.NODE_ENV || "development",
  port: Number(process.env.PORT || 4000),
  // Browser origins allowed to call the API directly. Comma-separated, or the
  // single value `*` to allow any origin.
  //
  // A browser's `Origin` header is scheme + host + port with no path, so it
  // never carries a trailing slash. Strip one if it was configured, otherwise
  // "http://localhost:3000/" silently fails to match and every response comes
  // back without the CORS headers.
  corsOrigins: (process.env.CORS_ORIGINS || "http://localhost:3000")
    .split(",")
    .map((origin) => origin.trim().replace(/\/+$/, ""))
    .filter(Boolean),
  db: {
    host: required("DB_HOST"),
    port: Number(required("DB_PORT")),
    name: required("DB_NAME"),
    user: required("DB_USER"),
    password: required("DB_PASSWORD"),
    ssl: buildDbSsl(),
  },
  /**
   * Access and refresh tokens are signed with *separate* secrets.
   *
   * With one shared secret a refresh token is a structurally valid access
   * token: same signature, same issuer, and only a claim inside the payload
   * marking it as the long-lived one. Anything that forgets to check that
   * claim accepts a 30-day credential where it meant to accept a 1-hour one.
   * Two secrets make that mistake impossible to make — the wrong token type
   * fails at the signature.
   *
   * REFRESH_TOKEN_SECRET falls back to a derived value rather than being
   * required(), so an existing .env keeps booting; set it explicitly in
   * production.
   */
  jwt: {
    secret: required("JWT_SECRET"),
    expiresIn: process.env.JWT_EXPIRES_IN || "1h",
    refreshSecret:
      process.env.REFRESH_TOKEN_SECRET || `${required("JWT_SECRET")}:refresh`,
    refreshExpiresIn: process.env.REFRESH_TOKEN_EXPIRES_IN || "30d",
  },

  /**
   * Outbound mail for one-time codes.
   *
   * Nothing here is required(). With no SMTP host the mailer logs the message
   * to the console instead (development only), so the whole signup and
   * password-reset journey is walkable without configuring a mail server —
   * and a mail outage in production degrades to a logged warning rather than
   * a failed signup.
   */
  mail: {
    host: process.env.SMTP_HOST || "",
    port: Number(process.env.SMTP_PORT || 587),
    secure: String(process.env.SMTP_SECURE || "").toLowerCase() === "true",
    user: process.env.SMTP_USER || "",
    password: process.env.SMTP_PASSWORD || "",
    from: process.env.MAIL_FROM || "ABNB <no-reply@abnb.local>",
    enabled: Boolean(process.env.SMTP_HOST),
  },

  /** Public URL of the frontend, used for links inside emails. */
  appUrl: (process.env.APP_URL || "http://localhost:3000").replace(/\/+$/, ""),
  /**
   * Review-summary provider. Defaults target Groq's free tier, which speaks
   * the OpenAI chat-completions shape — swapping to any other provider that
   * does the same is a matter of changing these two values.
   *
   * `apiKey` is deliberately NOT required(): the API must still boot and serve
   * every other route without it. A missing key surfaces as a 503 on the one
   * endpoint that needs it (see services/llm.service.js).
   */
  llm: {
    apiKey: process.env.LLM_API_KEY || "",
    baseUrl:
      process.env.LLM_BASE_URL || "https://api.groq.com/openai/v1/chat/completions",
    model: process.env.LLM_MODEL || "qwen/qwen3.8-27b",
    timeoutMs: Number(process.env.LLM_TIMEOUT_MS || 20000),
    /**
     * Every model on the current Groq roster reasons before it answers, and
     * reasoning tokens are spent from the same budget as the reply. At the 200
     * tokens this prompt asks for, an unconstrained model burns the lot
     * thinking and returns an empty message — a 503 on a request that had a
     * perfectly good answer available.
     *
     * Summarising six sentences of prose is extraction, not deduction, so the
     * default turns reasoning off outright. Raise it only alongside
     * REVIEW_SUMMARY's token budget in llm.service.js, never on its own.
     *
     * Providers that don't recognise the parameter want it absent rather than
     * empty; the service omits it when this is "".
     */
    reasoningEffort:
      process.env.LLM_REASONING_EFFORT === undefined
        ? "none"
        : process.env.LLM_REASONING_EFFORT,
  },
  /**
   * Review-summary cache. Same reasoning as `llm.apiKey`: nothing here is
   * required(). REDIS_URL absent means the cache layer is simply switched off
   * and every read falls through to PostgreSQL — the API behaves exactly as it
   * did before Redis existed, only slower. Managed providers (Upstash, Aiven,
   * Render) hand out a `rediss://` URL; the second `s` is TLS.
   */
  redis: {
    url: process.env.REDIS_URL || "",
    enabled: Boolean(process.env.REDIS_URL),
    // Namespaces every key, so one Redis instance can host dev and production
    // without a stray FLUSHDB or a shared listing id crossing between them.
    keyPrefix: process.env.REDIS_KEY_PREFIX || "abnb",
  },
};

module.exports = env;
