import { z } from "zod";

const ConfigSchema = z.object({
  DATABASE_URL: z.string().url(),
  HOST: z.string().default("0.0.0.0"),
  PORT: z.coerce.number().int().positive().default(3000),
  WORKER_PORT: z.coerce.number().int().positive().default(9091),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(600),
  TRUST_PROXY: z.stringbool().default(false),
  /** Per API key, on writes: imports, segments, campaigns and sends. */
  WRITE_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(60),
  /** Per API key, on drafting copy: each call may be a paid model call. */
  COPY_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(20),
  /** Per address on the WhatsApp webhook, above the general limit: Meta delivers from a small set of addresses. */
  WEBHOOK_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(3000),
  MAX_IMPORT_BYTES: z.coerce
    .number()
    .int()
    .min(1_000)
    .default(10 * 1024 * 1024),
  MAX_IMPORT_ROWS: z.coerce.number().int().min(1).max(200_000).default(50_000),
  /** Meta app secret: every webhook POST must be signed with it. Unset, the webhook answers 503. */
  WHATSAPP_APP_SECRET: z.string().min(8).optional(),
  /** The token Meta echoes in the subscription handshake. */
  WHATSAPP_VERIFY_TOKEN: z.string().min(8).optional(),
  /** Cloud API access token. Unset, campaign messages are recorded as skipped instead of sent. */
  WHATSAPP_TOKEN: z.string().optional(),
  WHATSAPP_API_VERSION: z
    .string()
    .regex(/^v\d+\.\d+$/)
    .default("v27.0"),
  WHATSAPP_TIMEOUT_MS: z.coerce.number().int().min(500).default(10_000),
  /** Sends go here instead of Meta. Dev, CI and the demo only, for a local stand-in. */
  WHATSAPP_BASE_URL: z.url().optional(),
  /** Messages per second across the worker, under the number's Cloud API throughput (80 a second by default). */
  SENDS_PER_SECOND: z.coerce.number().int().min(1).max(1000).default(40),
  /** Claude drafts campaign copy only if an Anthropic API key is set; without it the rule copy is used. */
  ANTHROPIC_API_KEY: z.string().optional(),
  MODEL: z.string().default("claude-sonnet-5-6"),
  LLM_TIMEOUT_MS: z.coerce.number().int().min(1000).default(30_000),
  /** Sends in flight at once. */
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(64).default(8),
  JOB_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(3),
  POLL_INTERVAL_MS: z.coerce.number().int().min(50).default(1000),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  /** Server-side cap per SQL statement; a runaway query fails instead of holding a connection. */
  DB_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(100).default(10_000),
  /** Hard deadline for graceful shutdown before the process exits non-zero. */
  SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().min(1000).default(15_000),
  /** Comma-separated browser origins allowed by CORS; unset means no cross-origin access. */
  CORS_ORIGINS: z
    .string()
    .default("")
    .transform((s) =>
      s
        .split(",")
        .map((o) => o.trim())
        .filter(Boolean),
    )
    .pipe(z.array(z.url())),
  /** Error tracking is off unless a Sentry DSN is set. */
  SENTRY_DSN: z.url().optional(),
  APP_ENV: z.enum(["development", "staging", "production"]).default("development"),
  /** Release identifier for error tracking; CI sets it to the git SHA. */
  GIT_SHA: z.string().max(64).optional(),
});

export type Config = z.infer<typeof ConfigSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // Compose passes unset optional variables as "", which must mean "not configured".
  const parsed = ConfigSchema.safeParse(Object.fromEntries(Object.entries(env).filter(([, v]) => v !== "")));
  if (!parsed.success) throw new Error(`Invalid configuration: ${z.prettifyError(parsed.error)}`);
  return parsed.data;
}
