<div align="center">

<img src="docs/banner.svg" alt="CivicEye API — reports, review, field work, maps and audit" width="100%" />

<br />

[![Live API](https://img.shields.io/badge/Live_API-health_check-2a9d8f?style=for-the-badge&logo=render&logoColor=white)](https://civiceye-api-ra28.onrender.com/api/v1/health/live)
[![Live website](https://img.shields.io/badge/Live_website-open_CivicEye-e76f51?style=for-the-badge&logo=vercel&logoColor=white)](https://civic-eye-client-side.vercel.app)
[![Website repo](https://img.shields.io/badge/Website_repo-GitHub-264653?style=for-the-badge&logo=github&logoColor=white)](https://github.com/Galib-272/CivicEye_client_side)

![Node.js 24](https://img.shields.io/badge/Node.js_24-5FA04E?style=flat-square&logo=nodedotjs&logoColor=white)
![NestJS](https://img.shields.io/badge/NestJS_12-E0234E?style=flat-square&logo=nestjs&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white)
![PostgreSQL + PostGIS](https://img.shields.io/badge/PostgreSQL_+_PostGIS-4169E1?style=flat-square&logo=postgresql&logoColor=white)
![Prisma](https://img.shields.io/badge/Prisma_7-2D3748?style=flat-square&logo=prisma&logoColor=white)
![Redis + BullMQ](https://img.shields.io/badge/Redis_+_BullMQ-DC382D?style=flat-square&logo=redis&logoColor=white)
![Socket.IO](https://img.shields.io/badge/Socket.IO-010101?style=flat-square&logo=socketdotio&logoColor=white)
![Python AI service](https://img.shields.io/badge/FastAPI_+_PyTorch-009688?style=flat-square&logo=fastapi&logoColor=white)

**The backend of CivicEye, a civic issue platform for Bangladesh.**<br />
Citizens report potholes, broken streetlights and blocked drains. A verified city organization reviews each report, sends a worker, and checks the repair before the report is closed.

</div>

---

## 📊 At a glance

<div align="center">

|   🔌 API operations   |  🗄️ Database tables  | 🧪 Unit tests |  🐳 Integration tests   |   🤖 AI tests    | 🧩 Feature modules |
| :-------------------: | :------------------: | :-----------: | :---------------------: | :--------------: | :----------------: |
|        **154**        |        **43**        |   **1,460**   |         **164**         |      **14**      |       **16**       |
| documented in OpenAPI | PostgreSQL + PostGIS |  all passing  | real Postgres and Redis | with real models |   one NestJS app   |

</div>

## 🧭 What happens to a report

Every status change goes through one transition table. It checks who is acting, the current status, the reason and the version, and writes the history in the same database transaction.

```mermaid
flowchart TD
  A([📸 Citizen reports]) --> B[Submitted]
  B --> C{Reviewer}
  C -- needs details --> D[Needs information] --> C
  C -- not valid --> R[Rejected]
  C -- other city --> T[Transferred] --> B
  C -- valid --> E[Accepted] --> F[Assigned to a worker]
  F --> G[In progress] --> H[Work submitted<br/>with after photos]
  H --> V{Someone else verifies}
  V -- not good enough --> G
  V -- approved --> I([✅ Resolved])
  I -- citizen says not fixed --> RO[Reopened] --> C
  I -- after 14 days --> Z([Closed])
```

> The person who verifies the work can never be the person who did it. The server checks the assignment and the submission, not only the role.

## ✨ What the API does

|     | Area                     | Highlights                                                                                                                                                                                                      |
| :-: | ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 🔐  | **Accounts**             | "Continue with Google" for every account, server-side sessions in `HttpOnly` cookies, CSRF tokens, Argon2id passwords, two-factor codes with backup codes (required for Super Admins), "sign out other devices" |
| 🏛️  | **Organizations**        | Created by a Super Admin and verified through an official government email domain. Members are Org Admins, Reviewers or Workers. Invitations are single-use and expire after 7 days                             |
| 🗺️  | **Service areas**        | GeoJSON city boundaries stored in PostGIS. A report is routed to the verified organization that covers its location; reports no one covers go to Super Admin triage                                             |
| 📸  | **Photos**               | Uploaded straight from the browser to storage with a 5-minute signed link. A background worker checks the file by its content, removes all metadata (including GPS) and makes a thumbnail                       |
| 🧑‍⚖️  | **Review**               | Queue by status, information requests, transfer to another city, internal notes and public updates. Organizations never see who reported an issue                                                               |
| 🦺  | **Field work**           | Assign, accept or decline, progress notes with photos, completion evidence, verification, reopen                                                                                                                |
| 📍  | **Map and duplicates**   | Map search inside a box, organization outlines, nearby reports before submitting, and duplicate suggestions by category and distance                                                                            |
| 🔔  | **Notifications**        | Outbox pattern: every change saves an event in the same transaction, workers turn it into in-app notifications, emails (Brevo) and live Socket.IO pings                                                         |
| 📈  | **Dashboards**           | Personal, worker, organization and platform dashboards. Times show the median, 90th percentile and average, and say when there are too few cases to judge                                                       |
| 🛡️  | **Moderation and audit** | Flags, escalations and Super Admin decisions with a reason. Security events go to an append-only audit log, enforced by a database trigger                                                                      |
| 🤖  | **Advisory AI**          | An optional Python service suggests the type of road damage in each photo. Reviewers see it, decide themselves, and can mark whether it was right                                                               |

## 🔒 Privacy and safety by design

- 🙈 **Reporters stay anonymous.** Public responses never include the reporter, and public locations are rounded to about 100 m.
- 🟢 **Safe Google sign-in.** Authorization code flow with PKCE, a one-time state tied to the browser, and full ID token checks. Accounts are matched by Google's permanent ID, and two-factor codes are still asked for.
- 🚦 **Rate limits that can't be dodged.** Sign-in, sign-up and other limits count the real visitor. The website proves itself to the API with a shared secret, so a faked IP address header is ignored.
- 📍 **No exact locations by the back door.** Map searches and the "nearby reports" check work on the rounded location, so they can't be used to pin down where a reporter stood.
- 🚪 **No guessing accounts.** Register and forgot-password answer the same way for known and unknown emails.
- 🧱 **Every route declares its access.** A route must be marked public or list its permissions, or the API refuses to start.
- 🏢 **Organization access comes only from membership.** Other organizations, and even Super Admins without a membership, get "not found".
- 🔁 **Safe retries.** Submitting needs an `Idempotency-Key`, so double clicks never create two reports. Edits need `If-Match`, so two people can't overwrite each other.
- 🧾 **History can't be rewritten.** Status history, review decisions, notes and audit entries are append-only in the database.
- ⚙️ **Settings are checked at startup.** A bad setting stops the API with the variable's name, never its value.

## 🤖 The road damage model

The AI part lives in this repository: [`ml/`](ml) has the data pipeline and training, and [`ai-services/`](ai-services) is the FastAPI service that runs the model.

|                  |                                                                                                                                                                          |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Answers**      | pothole · crack · asphalt damage · no damage, plus boxes around the damage and warnings for dark or blurry photos                                                        |
| **How**          | Two steps (damage or not, then which kind). Each step averages a fine-tuned MobileNetV3 and a hybrid model (CNN plus handcrafted features, PCA and SVM)                  |
| **Data**         | 2,204 photos of Bangladeshi roads from two public CC BY 4.0 datasets, duplicates removed, split by location                                                              |
| **Test results** | **96.5% accuracy**, 94.9% macro F1, 99.5% top-2 accuracy on 201 unseen photos                                                                                            |
| **Speed**        | About 0.2 s per photo on a laptop CPU                                                                                                                                    |
| **In the app**   | Checked end to end: a citizen's pothole photo came back as "pothole, 89%" with a box around the damage for the reviewer. A photo that isn't a road is marked "uncertain" |

It is **decision support only**: it never accepts, rejects or moves a report. Full details and limits are in the [model card](ml/MODEL_CARD.md). It is switched off in the live demo, because the free server has 512 MB of memory and the model needs about 530 MB.

## 🏗️ How it fits together

```mermaid
flowchart LR
  W[🖥️ Next.js website<br/>Vercel] -- "/api/*" --> API[⚙️ NestJS API<br/>Render]
  W -. live pings .-> API
  API --> DB[(🐘 PostgreSQL + PostGIS<br/>Neon)]
  API --> Q[(🧰 Redis<br/>sessions · queues)]
  Q --> WK[🔧 Workers<br/>photos · email · AI]
  WK --> S3[(🖼️ Photo storage<br/>S3-compatible)]
  WK --> M[✉️ Brevo email]
  WK -. optional .-> AI[🤖 FastAPI AI service]
  W -- signed upload --> S3
```

| Layer        | Technology                                                                                      |
| ------------ | ----------------------------------------------------------------------------------------------- |
| API          | NestJS 12, TypeScript, Zod validation, OpenAPI (Swagger UI)                                     |
| Data         | PostgreSQL 17 with PostGIS 3, Prisma 7, 11 migrations                                           |
| Jobs         | Redis with BullMQ for photos, emails, AI analysis and scheduled tasks                           |
| Live updates | Socket.IO with one-time connection tickets                                                      |
| Photos       | Any S3-compatible storage (SeaweedFS locally, Neon Object Storage live), `sharp` for processing |
| Email        | Mailpit locally, Brevo HTTPS API live                                                           |
| Logs         | Pino, with a request ID on every response and log line                                          |
| AI           | Python 3.12, FastAPI, PyTorch, scikit-learn                                                     |

## 🚀 Run it locally

You need **Node.js 24** and **Docker** (Docker Desktop, or Colima on a Mac).

```bash
git clone https://github.com/Galib-272/CivicEye_server_side.git
cd CivicEye_server_side
docker compose up -d --build   # PostgreSQL + PostGIS, Redis, Mailpit, photo storage
cp .env.example .env
npm install
npm run db:migrate
npm run admin:create           # your first Super Admin
npm run dev                    # API
npm run worker:dev             # second terminal: photos, emails, notifications
```

| Open                 | Address                                   |
| -------------------- | ----------------------------------------- |
| API docs (Swagger)   | http://localhost:4000/api/docs            |
| Health               | http://localhost:4000/api/v1/health/ready |
| Test inbox (Mailpit) | http://localhost:8025                     |

Then start the [website](https://github.com/Galib-272/CivicEye_client_side) and open http://localhost:3000.

<details>
<summary><b>Using Colima instead of Docker Desktop</b></summary>

```bash
colima start --vm-type vz --cpu 2 --memory 4 --disk 20
export DOCKER_HOST=unix://$HOME/.colima/default/docker.sock
export TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE=/var/run/docker.sock
```

With Colima, Docker Compose may be installed as the separate `docker-compose` command: use `docker-compose up -d --build` in that case. The integration tests need the two `export` lines above in the same terminal.

PostGIS runs from a small image built from [`docker/postgis/Dockerfile`](docker/postgis/Dockerfile), because the official PostGIS images don't run natively on Apple silicon.

</details>

<details>
<summary><b>All commands</b></summary>

| Task                             | Command                                                          |
| -------------------------------- | ---------------------------------------------------------------- |
| Develop / background worker      | `npm run dev` / `npm run worker:dev`                             |
| Lint / format check / type check | `npm run lint` / `npm run format:check` / `npm run typecheck`    |
| Unit tests                       | `npm test`                                                       |
| Integration tests (needs Docker) | `npm run test:integration`                                       |
| Build / start                    | `npm run build` / `npm start`                                    |
| Apply / create a migration       | `npm run db:migrate` / `npm run db:migrate:dev -- --name <name>` |
| Export the OpenAPI file          | `npm run openapi:export`                                         |
| Create a Super Admin             | `npm run admin:create`                                           |

After changing an endpoint, run `npm run openapi:export` and commit `openapi/openapi.json`. The website builds its typed API client from this file, and CI fails if it is out of date.

</details>

## ☁️ Live deployment (all free plans)

| Part                       | Service                        |
| -------------------------- | ------------------------------ |
| Website                    | Vercel                         |
| API and background workers | Render web service (Singapore) |
| Queue                      | Render Key Value (Redis)       |
| Database                   | Neon PostgreSQL + PostGIS      |
| Photos                     | Neon Object Storage            |
| Email                      | Brevo                          |

> 🚀 Pushing to `main` deploys the API through a Render Deploy Hook, called by CI after every test passes.
>
> ⏳ The free API sleeps after 15 minutes without visitors, so the first request afterwards can take about a minute. A [scheduled GitHub Action](.github/workflows/keep-awake.yml) pings it every 10 minutes from 8 am to midnight Bangladesh time, which uses about 496 of the 750 free hours a month. Overnight it still sleeps.

Step-by-step guide: [`docs/deploy.md`](docs/deploy.md).

## ✅ Quality checks

Every push runs [GitHub Actions](.github/workflows/ci.yml): formatting, lint, type checks, unit tests, the build, an OpenAPI freshness check, a production dependency audit, integration tests against real PostGIS and Redis (including migrations and a schema drift check), and the AI service's tests with the real model files. Only when all of these pass does CI tell Render to deploy, so a failing push never reaches the live API.

Every role (citizen, Super Admin, Org Admin, reviewer and worker) has also been tested by hand on a full local copy, taking one report from "submitted" to "fixed and confirmed".

## 📚 More documentation

| Document                                                                                         | What's inside                                                                                |
| ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| [How to use CivicEye](https://github.com/Galib-272/CivicEye_client_side/blob/main/HOW_TO_USE.md) | Step-by-step guide for every role: where to click, from account creation to a closed report  |
| [How it works inside](docs/architecture.md)                                                      | Sessions, permissions, review, work, notifications, maps, AI, moderation and API conventions |
| [Configuration](docs/configuration.md)                                                           | Every environment variable                                                                   |
| [Deployment](docs/deploy.md)                                                                     | Free-plan hosting, click by click                                                            |
| [Metrics](docs/metrics.md)                                                                       | How every dashboard number is calculated                                                     |
| [Decision register](docs/decision-register.md)                                                   | What is decided and what is still open                                                       |
| [Model card](ml/MODEL_CARD.md)                                                                   | The road damage model, its data, scores and limits                                           |

## 📄 License

© 2026 Syed Ahmad Galib. All rights reserved.

<div align="center">

<br />

**Report it. Track it. See it fixed.** 🛠️

⭐ _If you like how this backend is built, give it a star!_

</div>
