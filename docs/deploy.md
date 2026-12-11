# Deploying CivicEye (free plans)

| Part                                           | Service             | Plan                 | Region             |
| ---------------------------------------------- | ------------------- | -------------------- | ------------------ |
| Website (`civiceye_client_side`)               | Vercel              | Hobby                | Singapore (`sin1`) |
| API + background jobs (`civiceye_server_side`) | Render web service  | Free                 | Singapore          |
| Job queue (Redis)                              | Render Key Value    | Free                 | Singapore          |
| Database (PostgreSQL + PostGIS)                | Neon                | Free                 | AWS Singapore      |
| Photos                                         | Neon Object Storage | Free, 5 GB (no card) | AWS Singapore      |
| Email                                          | Brevo (HTTPS API)   | Free, 300 a day      | —                  |
| AI service                                     | not deployed        | —                    | —                  |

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

## 2. Neon Object Storage: photos

Free (5 GB storage; 5 GB of downloads a month, shared with the database) and no payment card.
Cloudflare R2 also works (set `STORAGE_REGION=auto`, `STORAGE_FORCE_PATH_STYLE=false`) but needs
a card on file.

1. Neon console → your project → the `main` branch → **Object storage** → **New bucket** →
   name `civiceye-media`, access **Private** → **Create**. Buckets created here allow browser
   uploads from any site (default CORS rule); photos stay private and are reached only through
   short-lived signed links.
2. **Connect** (top of the sidebar) → **Storage** tab: copy the **S3 endpoint**, then
   **Reveal credential** and keep the **access key ID** and **secret access key** for step 4.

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
   | `STORAGE_ENDPOINT`                                    | Neon storage S3 endpoint (step 2)                                                 |
   | `STORAGE_ACCESS_KEY_ID` / `STORAGE_SECRET_ACCESS_KEY` | Neon storage credential (step 2)                                                  |
   | `PROXY_SHARED_SECRET`                                 | Random text, 32+ characters: run `openssl rand -hex 32` on your Mac               |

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
   | `API_PROXY_SECRET`         | The same random text as `PROXY_SHARED_SECRET` on Render       |

3. **Deploy**. If Vercel gives the project a different address than you expected, update
   `NEXT_PUBLIC_API_URL` here (then **Redeploy**) and `WEB_URL` on Render.

The website calls its own `/api/*`, which Vercel forwards to Render (see `next.config.ts`), so
sign-in cookies belong to the website's address. The shared secret lets the website tell the
API each visitor's address, so rate limits count visitors one by one; visitors cannot fake it. Live updates connect to Render directly with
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
clear the command from your shell history, since it contains the database password. In bash run
`history -c`; in zsh (the macOS default) close the window, then run
`LC_ALL=C sed -i '' '/DATABASE_URL=/d' ~/.zsh_history`.

## 7. Demo organizations (optional)

Verifying an organization sends a link to an address on its official `*.gov.bd` domain. For a demo
without such a mailbox, set `ORG_DEMO_DOMAINS` on Render to a domain you can receive mail on (for
example `diu.edu.bd`, comma-separate several). Organizations may then use that domain, and the
verification link goes to your own address there. Remove the variable for real use.

## 8. Continue with Google (optional)

Free, no card. It works for every account: citizens, organization members and Super Admins.
Anyone with two-factor turned on still enters their code after Google.

1. Open <https://console.cloud.google.com> and sign in. At the top, open the project list →
   **New project** → name it `CivicEye` → **Create**, then select it.
2. Menu → **APIs & Services → OAuth consent screen** (also called **Google Auth Platform**) →
   **Get started**:
   - App name `CivicEye`, user support email: your address → **Next**.
   - Audience: **External** → **Next**. Contact email: your address → **Next** → agree → **Create**.
3. **Clients → Create client**:
   - Application type: **Web application**, name `CivicEye website`.
   - **Authorized redirect URIs → Add URI**, add both:
     - `https://<your Vercel address>/api/v1/auth/google/callback`
     - `http://localhost:4000/api/v1/auth/google/callback` (for your own computer)
   - **Create**. Copy the **Client ID** and **Client secret** from the window that opens.
4. **Audience → Publish app → Confirm**, so any Google account can sign in, not only test
   users. CivicEye asks only for name and email, so Google does not need to review the app.
5. Render → `civiceye-api` → **Environment** → add, typing the values yourself:

   | Variable               | Value                                                       |
   | ---------------------- | ----------------------------------------------------------- |
   | `GOOGLE_CLIENT_ID`     | Client ID from step 3                                       |
   | `GOOGLE_CLIENT_SECRET` | Client secret from step 3                                   |
   | `GOOGLE_REDIRECT_URI`  | `https://<your Vercel address>/api/v1/auth/google/callback` |

   **Save, rebuild, and deploy**. The redirect URI uses the website's address, not Render's: the
   website forwards `/api/*` to Render, so the sign-in cookie belongs to the website.

6. Open the Sign in page: **Continue with Google** appears once the API has restarted.

To turn it off, delete the three variables. People who signed up with Google can still sign in
after setting a password with **Forgot password**.

## 9. Check

- Home page, map and public reports load (the first request may take a minute while Render wakes).
- Register, confirm the email, sign in, submit a report with a photo.
- If Google is on: sign out, then **Continue with Google**.
- As Super Admin: Platform dashboard, Moderation, Audit log, create and verify an organization.

## Updating

Pushing to `main` redeploys both automatically:

- **Website:** Vercel's Git integration deploys every push.
- **API:** the CI workflow's last job calls Render's Deploy Hook, but only after lint, types,
  unit, integration and AI-service tests all pass, so a failing push never reaches the live API.
  One-time setup: copy the hook from Render → the service → **Settings** → **Deploy Hook**, then
  add it on GitHub → the repository → **Settings** → **Secrets and variables** → **Actions** →
  **New repository secret**, named `RENDER_DEPLOY_HOOK_URL`. Without it the job skips with a note.
  The hook is a secret: anyone with it can start deploys, so regenerate it on Render if it leaks.
  Database migrations run when the API starts.
