# Deploying CivicEye (free plans)

| Part                                           | Service            | Plan            | Region             |
| ---------------------------------------------- | ------------------ | --------------- | ------------------ |
| Website (`civiceye_client_side`)               | Vercel             | Hobby           | Singapore (`sin1`) |
| API + background jobs (`civiceye_server_side`) | Render web service | Free            | Singapore          |
| Job queue (Redis)                              | Render Key Value   | Free            | Singapore          |
| Database (PostgreSQL + PostGIS)                | Neon               | Free            | AWS Singapore      |
| Photos                                         | Cloudflare R2      | Free            | Asia-Pacific       |
| Email                                          | Brevo (HTTPS API)  | Free, 300 a day | —                  |
| AI service                                     | not deployed       | —               | —                  |

Known limits of the free plans:

- **Sleep.** Render's free service stops after 15 minutes without requests; the next visitor waits
  about a minute while it starts. Neon also pauses when idle and wakes in a second or two.
- **Queue memory.** Render's free Key Value keeps data in memory only. A restart loses jobs that
  were waiting (a photo still processing, an email not yet sent). Reports, notifications and
  the outbox are in PostgreSQL and are not lost; notification emails are retried from there.
- **Email.** Render's free plan blocks SMTP ports, so email goes through Brevo's HTTPS API.
- **AI.** The AI service needs about 530 MB of memory; free instances have 512 MB. `AI_ENABLED`
  stays `false`; everything else works without it (see `ml/ACCEPTANCE_CRITERIA.md`).

Secrets are typed into each service's dashboard by the owner. They are never committed or
pasted into chat.

## 1. Neon: the database connection string

1. Neon console → your project → **Connect**.
2. Turn **Connection pooling off** (migrations need a direct connection; the host name must
   not contain `-pooler`).
3. Copy the connection string. It ends with `?sslmode=require`. Keep it for step 4.

PostGIS, citext and pg_trgm are enabled by the first migration when the API starts.

## 2. Cloudflare R2: photo storage

1. Cloudflare dashboard → **R2 Object Storage** → enable R2 (Cloudflare may ask for a payment
   card; usage within the free allowance is not charged).
2. **Create bucket** → name `civiceye-media`, location hint **Asia-Pacific**.
3. Bucket → **Settings → CORS policy** → add (replace the address with your Vercel address from
   step 5; you can update it later):

   ```json
   [
     {
       "AllowedOrigins": ["https://civiceye.vercel.app"],
       "AllowedMethods": ["PUT", "GET"],
       "AllowedHeaders": ["content-type"],
       "MaxAgeSeconds": 3600
     }
   ]
   ```

4. R2 → **Manage API tokens → Create API token** → permission **Object Read & Write**, limited
   to the `civiceye-media` bucket. Keep the **Access Key ID**, **Secret Access Key** and the
   **endpoint** (`https://<account-id>.r2.cloudflarestorage.com`) for step 4.

## 3. Brevo: email

1. Sign up at https://www.brevo.com (free plan).
2. **Senders, domains & dedicated IPs → Senders → Add a sender**: your name and an email address
   you own; confirm it from the email Brevo sends.
3. **SMTP & API → API keys → Generate a new API key**. Keep it for step 4.

Without your own domain, messages are sent from your confirmed address; some inboxes may put
them in spam. A domain verified in Brevo (or Resend) fixes that later.

## 4. Render: API, background jobs and queue

1. Render dashboard → **New → Blueprint** → connect GitHub → choose `CivicEye_server_side`.
   Render reads `render.yaml` and proposes `civiceye-api` and `civiceye-queue`.
2. Fill in the values it asks for:

   | Variable                                              | Value                                                                             |
   | ----------------------------------------------------- | --------------------------------------------------------------------------------- |
   | `WEB_URL`                                             | Your Vercel address, e.g. `https://civiceye.vercel.app` (fix later if it differs) |
   | `DATABASE_URL`                                        | Neon connection string (step 1)                                                   |
   | `EMAIL_FROM`                                          | `CivicEye <the address you confirmed in Brevo>`                                   |
   | `BREVO_API_KEY`                                       | Brevo API key (step 3)                                                            |
   | `STORAGE_ENDPOINT`                                    | R2 endpoint (step 2)                                                              |
   | `STORAGE_ACCESS_KEY_ID` / `STORAGE_SECRET_ACCESS_KEY` | R2 keys (step 2)                                                                  |

3. **Apply**. The first build takes several minutes. When it is live, open
   `https://<your-service>.onrender.com/api/v1/health/live`; it should answer `"status":"ok"`.
   The address is shown at the top of the service page; keep it for step 5.

## 5. Vercel: the website

1. Vercel → **Add New → Project** → import `CivicEye_client_side`. Framework: Next.js (detected).
2. **Environment Variables** (Production):

   | Variable                   | Value                                                         |
   | -------------------------- | ------------------------------------------------------------- |
   | `NEXT_PUBLIC_API_URL`      | The website's own address, e.g. `https://civiceye.vercel.app` |
   | `API_PROXY_TARGET`         | The Render address, e.g. `https://civiceye-api.onrender.com`  |
   | `NEXT_PUBLIC_REALTIME_URL` | The Render address again                                      |

3. **Deploy**. If Vercel gives the project a different address than you expected, update
   `NEXT_PUBLIC_API_URL` here (then **Redeploy**), `WEB_URL` on Render, and the R2 CORS origin.

The website calls its own `/api/*`, which Vercel forwards to Render (see `next.config.ts`), so
sign-in cookies belong to the website's address. Live updates connect to Render directly with
one-time tickets.

## 6. The first Super Admin

After the API has started once (so the database has its tables), on your Mac in
`civiceye_server_side` run, with the Neon string between the quotes:

```bash
DATABASE_URL="<Neon connection string>" npm run admin:create
```

It asks for an email, a name and a password (typed hidden) and creates a verified Super Admin
directly in the online database. Two-factor setup is required at the first sign-in. To make an
account you already registered a Super Admin instead, add `-- --promote-existing`. Afterwards,
clear the command from your shell history (`history -c`), since it contains the database password.

## 7. Check

- Home page, map and public reports load (the first request may take a minute while Render wakes).
- Register, confirm the email, sign in, submit a report with a photo.
- As Super Admin: Platform dashboard, Moderation, Audit log, create and verify an organization.

## Updating

Pushing to `main` redeploys both automatically (Render `autoDeploy`, Vercel Git integration).
Database migrations run when the API starts.
