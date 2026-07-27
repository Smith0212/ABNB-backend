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
  jwt: {
    secret: required("JWT_SECRET"),
    expiresIn: process.env.JWT_EXPIRES_IN || "1d",
  },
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
    model: process.env.LLM_MODEL || "llama-3.3-70b-versatile",
    timeoutMs: Number(process.env.LLM_TIMEOUT_MS || 20000),
  },
};

module.exports = env;
