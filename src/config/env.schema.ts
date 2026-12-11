import { z } from 'zod';

/** The development-only key published in .env.example; rejected in staging and production. */
export const PUBLIC_PLACEHOLDER_MFA_KEY = 'ZGV2LW9ubHktcGxhY2Vob2xkZXIta2V5LTMyYnl0ZXM=';

const booleanString = z.enum(['true', 'false']).transform((value) => value === 'true');

const commaSeparatedOrigins = z
  .string()
  .transform((value) =>
    value
      .split(',')
      .map((origin) => origin.trim())
      .filter((origin) => origin.length > 0),
  )
  .pipe(z.array(z.url({ protocol: /^https?$/ })));

/**
 * Backend environment contract. Every variable is documented in .env.example.
 * Parsing fails fast at startup; secrets are never echoed in error messages.
 */
export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'staging', 'production']),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    WEB_URL: z.url({ protocol: /^https?$/ }),
    CORS_EXTRA_ORIGINS: commaSeparatedOrigins.default([]),
    TRUST_PROXY: booleanString.default(false),
    // A header the host sets and visitors cannot forge, e.g. "cf-connecting-ip" on Render.
    CLIENT_IP_HEADER: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z0-9-]{1,64}$/)
      .optional(),
    // Shared with the website's proxy (Vercel, API_PROXY_SECRET) so it can name the visitor.
    PROXY_SHARED_SECRET: z.string().trim().min(32).max(200).optional(),

    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    REDIS_URL: z.url({ protocol: /^rediss?$/ }),

    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    OPENAPI_ENABLED: booleanString.optional(),

    RATE_LIMIT_WINDOW_SECONDS: z.coerce.number().int().min(1).max(3600).default(60),
    RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().min(1).max(100000).default(300),

    HEALTH_CHECK_TIMEOUT_MS: z.coerce.number().int().min(100).max(10000).default(2000),
    // Opening a database connection. Neon's free plan sleeps and takes a few seconds to wake.
    DATABASE_CONNECT_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60000).default(15000),

    // Secure (HTTPS-only) session cookies. Defaults to true in staging and production.
    SESSION_COOKIE_SECURE: booleanString.optional(),
    // 32 random bytes, base64-encoded. Encrypts two-factor secrets at rest.
    MFA_ENCRYPTION_KEY: z.string().refine((value) => Buffer.from(value, 'base64').length === 32, {
      message: 'must be 32 bytes encoded as base64',
    }),

    EMAIL_PROVIDER: z.enum(['smtp', 'resend', 'brevo']).default('smtp'),
    EMAIL_FROM: z.string().min(3).max(200),
    SMTP_URL: z.url({ protocol: /^smtps?$/ }).optional(),
    RESEND_API_KEY: z.string().min(10).optional(),
    BREVO_API_KEY: z.string().min(10).optional(),

    // Demo only: extra organization domains besides *.gov.bd, comma-separated (e.g. "diu.edu.bd").
    // Leave empty in real use. Read by organizations.schemas.ts.
    ORG_DEMO_DOMAINS: z
      .string()
      .trim()
      .regex(/^$|^@?[a-z0-9.-]+(\s*,\s*@?[a-z0-9.-]+)*$/i, 'comma-separated domains')
      .optional(),

    // "Continue with Google" (OpenID Connect). Off unless all three are set. The redirect URI
    // must be listed in the Google Cloud OAuth client and must reach this API on the same site
    // as the website (in production: the website's /api/* proxy), so the session cookie works.
    GOOGLE_CLIENT_ID: z.string().trim().min(10).max(300).optional(),
    GOOGLE_CLIENT_SECRET: z.string().trim().min(10).max(300).optional(),
    GOOGLE_REDIRECT_URI: z.url({ protocol: /^https?$/ }).optional(),

    // S3-compatible object storage: SeaweedFS locally, Cloudflare R2 in staging/production.
    STORAGE_ENDPOINT: z.url({ protocol: /^https?$/ }),
    STORAGE_REGION: z.string().min(1).max(50).default('auto'),
    STORAGE_BUCKET: z
      .string()
      .regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/, 'must be a valid bucket name'),
    STORAGE_ACCESS_KEY_ID: z.string().min(3),
    STORAGE_SECRET_ACCESS_KEY: z.string().min(8),
    STORAGE_FORCE_PATH_STYLE: booleanString.default(false),
    // Create the bucket on startup. For local development and tests only.
    STORAGE_CREATE_BUCKET: booleanString.default(false),

    // Run background job processors in this process (the worker entry point sets this).
    RUN_WORKERS: booleanString.default(false),

    // Advisory AI (PRD §16-17). Off by default: switching it off stops new analyses at once
    // and hides nothing already recorded. The service runs on a private network only.
    AI_ENABLED: booleanString.default(false),
    AI_SERVICE_URL: z.url({ protocol: /^https?$/ }).optional(),
    AI_SERVICE_TOKEN: z.string().min(32).optional(),
    AI_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(20000),
  })
  .superRefine((env, ctx) => {
    if (
      (env.NODE_ENV === 'staging' || env.NODE_ENV === 'production') &&
      env.MFA_ENCRYPTION_KEY === PUBLIC_PLACEHOLDER_MFA_KEY
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['MFA_ENCRYPTION_KEY'],
        message: 'the public placeholder from .env.example cannot be used here',
      });
    }
    if (
      (env.NODE_ENV === 'staging' || env.NODE_ENV === 'production') &&
      env.STORAGE_CREATE_BUCKET
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['STORAGE_CREATE_BUCKET'],
        message: 'must not be enabled in staging or production',
      });
    }
    if (env.AI_ENABLED && !env.AI_SERVICE_URL) {
      ctx.addIssue({
        code: 'custom',
        path: ['AI_SERVICE_URL'],
        message: 'required when AI_ENABLED=true',
      });
    }
    if (env.AI_ENABLED && !env.AI_SERVICE_TOKEN) {
      ctx.addIssue({
        code: 'custom',
        path: ['AI_SERVICE_TOKEN'],
        message: 'required when AI_ENABLED=true',
      });
    }
    const google = [env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET, env.GOOGLE_REDIRECT_URI];
    if (google.some(Boolean) && !google.every(Boolean)) {
      for (const [name, value] of [
        ['GOOGLE_CLIENT_ID', env.GOOGLE_CLIENT_ID],
        ['GOOGLE_CLIENT_SECRET', env.GOOGLE_CLIENT_SECRET],
        ['GOOGLE_REDIRECT_URI', env.GOOGLE_REDIRECT_URI],
      ] as const) {
        if (!value) {
          ctx.addIssue({
            code: 'custom',
            path: [name],
            message: 'set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and GOOGLE_REDIRECT_URI together',
          });
        }
      }
    }
    if (env.EMAIL_PROVIDER === 'smtp' && !env.SMTP_URL) {
      ctx.addIssue({
        code: 'custom',
        path: ['SMTP_URL'],
        message: 'required when EMAIL_PROVIDER=smtp',
      });
    }
    if (env.EMAIL_PROVIDER === 'brevo' && !env.BREVO_API_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['BREVO_API_KEY'],
        message: 'required when EMAIL_PROVIDER=brevo',
      });
    }
    if (env.EMAIL_PROVIDER === 'resend' && !env.RESEND_API_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['RESEND_API_KEY'],
        message: 'required when EMAIL_PROVIDER=resend',
      });
    }
  })
  .transform((env) => ({
    ...env,
    // API docs are on by default outside production and must be enabled explicitly in production.
    OPENAPI_ENABLED: env.OPENAPI_ENABLED ?? env.NODE_ENV !== 'production',
    SESSION_COOKIE_SECURE:
      env.SESSION_COOKIE_SECURE ?? (env.NODE_ENV === 'staging' || env.NODE_ENV === 'production'),
  }));

export type Env = z.infer<typeof envSchema>;
