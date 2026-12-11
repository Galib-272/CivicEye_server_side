# Configuration

Every variable is checked when the API starts. If one is missing or invalid, the API stops and
lists the variable names (never their values). Local values that match `docker-compose.yml`
are in [`.env.example`](../.env.example). Production values are typed into the Render dashboard
by the owner ([deploy.md](deploy.md)) and are never committed.

## Server and security

| Variable                      | Required | Default                  | Purpose                                                                                                                               |
| ----------------------------- | -------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`                    | yes      | —                        | `development`, `test`, `staging` or `production`                                                                                      |
| `PORT`                        | no       | `4000`                   | HTTP port                                                                                                                             |
| `WEB_URL`                     | yes      | —                        | Website address; its origin is the allowed CORS origin                                                                                |
| `CORS_EXTRA_ORIGINS`          | no       | empty                    | Extra allowed origins, comma-separated                                                                                                |
| `TRUST_PROXY`                 | no       | `false`                  | `true` only behind a trusted reverse proxy                                                                                            |
| `CLIENT_IP_HEADER`            | no       | empty                    | Header the host sets and visitors cannot forge, used to identify callers (Render: `cf-connecting-ip`)                                 |
| `PROXY_SHARED_SECRET`         | no       | empty                    | 32+ random characters, equal to the website's `API_PROXY_SECRET`; lets the website name each visitor                                  |
| `LOG_LEVEL`                   | no       | `info`                   | `fatal` … `trace`, or `silent`                                                                                                        |
| `OPENAPI_ENABLED`             | no       | on except in production  | Serve Swagger UI at `/api/docs`                                                                                                       |
| `RATE_LIMIT_WINDOW_SECONDS`   | no       | `60`                     | Global rate-limit window                                                                                                              |
| `RATE_LIMIT_MAX_REQUESTS`     | no       | `300`                    | Requests allowed per client per window                                                                                                |
| `HEALTH_CHECK_TIMEOUT_MS`     | no       | `2000`                   | Timeout per dependency in the readiness check                                                                                         |
| `DATABASE_CONNECT_TIMEOUT_MS` | no       | `15000`                  | Time allowed to open a database connection (Neon's free plan sleeps)                                                                  |
| `SESSION_COOKIE_SECURE`       | no       | on in staging/production | HTTPS-only session cookie                                                                                                             |
| `MFA_ENCRYPTION_KEY`          | yes      | —                        | 32 random bytes, base64 (`openssl rand -base64 32`). Encrypts two-factor secrets; the example value is rejected in staging/production |
| `ORG_DEMO_DOMAINS`            | no       | empty                    | Extra email domains allowed for organizations, comma-separated, for demonstrations only                                               |

## Data

| Variable       | Required | Default | Purpose                                                                    |
| -------------- | -------- | ------- | -------------------------------------------------------------------------- |
| `DATABASE_URL` | yes      | —       | PostgreSQL with PostGIS                                                    |
| `REDIS_URL`    | yes      | —       | Redis for sessions, rate limits and job queues (`redis://` or `rediss://`) |
| `RUN_WORKERS`  | no       | `false` | Run background jobs (photos, emails, AI) inside the API process            |

## Email

| Variable         | Required      | Default | Purpose                                                           |
| ---------------- | ------------- | ------- | ----------------------------------------------------------------- |
| `EMAIL_PROVIDER` | no            | `smtp`  | `smtp` (Mailpit locally), `brevo` or `resend`                     |
| `EMAIL_FROM`     | yes           | —       | Sender, e.g. `"CivicEye <no-reply@your-domain>"` (quote it)       |
| `SMTP_URL`       | when `smtp`   | —       | e.g. `smtp://127.0.0.1:1025` for Mailpit                          |
| `BREVO_API_KEY`  | when `brevo`  | —       | From the Brevo dashboard                                          |
| `RESEND_API_KEY` | when `resend` | —       | From the Resend dashboard; real recipients need a verified domain |

## Continue with Google

Off unless all three are set. Setup steps: [deploy.md, step 8](deploy.md#8-continue-with-google-optional).

| Variable               | Required   | Default | Purpose                                                                                                                                                 |
| ---------------------- | ---------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GOOGLE_CLIENT_ID`     | for Google | —       | OAuth client ID from Google Cloud Console                                                                                                               |
| `GOOGLE_CLIENT_SECRET` | for Google | —       | OAuth client secret. Secret: type it into the host's dashboard only                                                                                     |
| `GOOGLE_REDIRECT_URI`  | for Google | —       | Must be listed in the OAuth client. Live: `https://<website>/api/v1/auth/google/callback`; locally: `http://localhost:4000/api/v1/auth/google/callback` |

## Photo storage (S3-compatible)

| Variable                                              | Required | Default | Purpose                                                                            |
| ----------------------------------------------------- | -------- | ------- | ---------------------------------------------------------------------------------- |
| `STORAGE_ENDPOINT`                                    | yes      | —       | `http://127.0.0.1:8333` locally (SeaweedFS); the provider's endpoint in production |
| `STORAGE_REGION`                                      | no       | `auto`  | Region                                                                             |
| `STORAGE_BUCKET`                                      | yes      | —       | Bucket for report photos                                                           |
| `STORAGE_ACCESS_KEY_ID` / `STORAGE_SECRET_ACCESS_KEY` | yes      | —       | Credentials (local values are in `docker/seaweedfs/s3.json`)                       |
| `STORAGE_FORCE_PATH_STYLE`                            | no       | `false` | `true` for local SeaweedFS                                                         |
| `STORAGE_CREATE_BUCKET`                               | no       | `false` | Create the bucket and its CORS rule at startup; development/test only              |

## Advisory AI

| Variable                | Required      | Default | Purpose                                                                  |
| ----------------------- | ------------- | ------- | ------------------------------------------------------------------------ |
| `AI_ENABLED`            | no            | `false` | Send report photos to the AI service; `false` stops new analyses at once |
| `AI_SERVICE_URL`        | when AI is on | —       | Private address of the AI service (`http://127.0.0.1:8090` locally)      |
| `AI_SERVICE_TOKEN`      | when AI is on | —       | Shared secret with the AI service, 32+ characters                        |
| `AI_REQUEST_TIMEOUT_MS` | no            | `20000` | Time allowed for one photo analysis                                      |
