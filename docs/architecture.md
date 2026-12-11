# How CivicEye works inside

The rules the API enforces, area by area. For the quick tour, see the [README](../README.md).
Settings are in [configuration.md](configuration.md), every dashboard number is defined in
[metrics.md](metrics.md), and open questions are in the [decision register](decision-register.md).

## Accounts and access control

- **Sessions** are server-managed: the browser holds an opaque random token in an `HttpOnly`,
  `SameSite=Lax` cookie; Redis stores the session under a SHA-256 hash of that token, and
  PostgreSQL keeps metadata so users can see and sign out their devices. Lifetimes: citizens
  7 days (24 h idle), Super Admins 12 hours (30 min idle). If Redis is unavailable, sign-in and
  session checks fail closed.
- **Continue with Google** (OpenID Connect, authorization code flow with PKCE). Available to
  every account, including Super Admins; two-factor still applies afterwards. The website opens
  `GET /auth/google/start`, which stores a one-time state, nonce and PKCE verifier in Redis (10
  minutes, keyed by a hash of the state) and binds the state to the browser with an `HttpOnly`
  cookie. `GET /auth/google/callback` accepts only a matching, unused state, exchanges the code
  with Google over TLS and checks the ID token's issuer, audience, expiry, nonce and verified
  email. Accounts are matched by Google's permanent subject ID (`user_identities`). A first
  sign-in links Google to an account with the same email, or creates a verified citizen account
  with no password. If that account's email was never verified, its password, two-factor and
  sessions are removed first, so whoever registered the address earlier loses access. Users
  without a password set one through the reset email; Google can be disconnected only once a
  password exists. Failures return to the sign-in page with `?google=<reason>`, never a JSON page.
- **CSRF**: state-changing requests must send the `x-csrf-token` header (returned by
  `POST /auth/login` and `GET /auth/me`) and come from an allowed origin. The web app and API must
  be served from the same site (e.g. `example.org` and `api.example.org`) for cookies to work.
- **Permissions**: every route must declare `@Public()` or `@RequirePermissions(...)`; the API
  refuses to start otherwise. Role→permission maps are in
  [`src/modules/access/permissions.ts`](../src/modules/access/permissions.ts). Organization
  permissions come only from an active membership in that organization, never from a platform role.
- **Passwords**: Argon2id; 12–128 characters, not common or containing the user's name/email.
- **Two-factor**: TOTP authenticator apps plus 10 one-time backup codes; required for Super Admins.
- **Account enumeration**: register and forgot-password respond identically for known and
  unknown emails; login gives the same error for a wrong password and an unknown email.
- **Emails** (verification, reset, notices) are sent in the background; links carry tokens in the
  URL fragment, which browsers never send to servers. Failed sends are retried from the
  notification outbox.
- **Audit log**: security events are written to `audit_logs`, which a database trigger makes
  append-only.
- **First admin**: there is no public way to become an administrator. Run `npm run admin:create`
  on a machine with database access; two-factor setup is enforced at first sign-in.

## Organizations

- **Creation and verification** (Super Admin only): an organization is created with its official
  government email domain (`*.gov.bd`). A named contact on that domain confirms through a
  single-use email link; only then can a Super Admin approve. For demonstrations,
  `ORG_DEMO_DOMAINS` can allow extra domains (for example a university domain). Decisions are kept in an
  append-only history and the audit log. Suspending an organization removes members' access.
- **Roles**: Org Admin (profile, members, categories), Reviewer (reviews reports and verifies
  work) and Worker. Access comes only from an active membership; other organizations — and Super
  Admins without a membership — get `NOT_FOUND`. The last Org Admin cannot be removed or demoted.
- **Invitations** are single-use, expire after 7 days, and can only be accepted by the invited,
  verified email address.
- **Service areas** are uploaded by Super Admins as GeoJSON (Polygon/MultiPolygon, WGS84, at most
  5 MB, 50,000 points, 10,000 km²). Invalid shapes are rejected, never repaired. Overlaps between
  organizations are reported, not resolved (policy still open). `POST /locations/organization-match`
  returns verified organizations covering a point. All geometry is EPSG:4326; areas are computed on
  the ellipsoid.
- **Categories** from PRD §5.3 are seeded (Bangla names need native-speaker review) and managed by
  Super Admins; at most two levels deep.

## Reports and photos

- Photos go straight from the browser to storage through a short-lived (5 minute) signed URL.
  The **worker** (`npm run worker`, or `RUN_WORKERS=true` in the API process) checks each photo
  by its content, re-encodes it without metadata (GPS included), makes a thumbnail and deletes
  the original. Run the worker alongside the API, or photos stay "checking".
- Submitting needs a verified email and an `Idempotency-Key` header; repeating a key returns the
  same report. Edits need `If-Match: <version>`; a stale version gets `409`, none gets `428`.
- Status changes go through one transition table (`report-transitions.ts`); status history and
  edits are append-only in the database.
- Public responses never include the reporter and round locations to 3 decimals (about 100 m).
- In staging/production (Cloudflare R2), add a bucket CORS rule allowing `PUT` and `GET` from the
  web origin with the `Content-Type` header.

## Organization review

Reviewers (Org Admin and Reviewer roles) work under `/organizations/:organizationId/reports`:
the review queue, a workspace per report, decisions (start review, request information,
accept, reject, transfer), internal notes and public updates. Citizens answer information
requests at `POST /reports/:publicId/additional-information`.

- Organizations never see who reported an issue.
- Every status change goes through the transition table (`report-transitions.ts`) and
  `applyTransition` (`report-workflow.ts`), which checks the role, the current status, the
  required reason and the `If-Match` version, then writes the history entry in the same
  transaction.
- Review decisions, information requests and answers, transfers and internal notes are
  append-only in the database; public updates may only be hidden, once, by a Super Admin.
- A transfer moves the report to another organization covering the location (or back to
  Super Admin triage) and restarts it at SUBMITTED; the previous organization loses access.
- Super Admins get an audited read-only view at `/admin/reports/:publicId`.

## Assignments and work

- Org Admins and Reviewers assign an accepted report to one available Worker
  (`POST /organizations/:id/reports/:publicId/assign`), reassign or cancel it, verify the
  completion evidence (`.../verify`: APPROVED, REJECTED or NEEDS_MORE_EVIDENCE), and reopen or
  close resolved reports. Every action sends `If-Match` with the report version.
- Workers use `/work`: their tasks, accept or decline, start, progress notes with photos,
  return the task, and submit completion evidence (description and 1–5 after photos, uploaded
  with `purpose: WORK_PHOTO`).
- A verifier can never approve work they did themselves; the server checks the assignment and
  the submission, not just the current role.
- Citizens answer "Is it fixed?" on resolved reports (`POST /reports/:publicId/feedback`); the
  answer is feedback only.

## Notifications and live updates

- Changes record events in the `outbox_events` table in the same transaction. Worker processes
  turn them into notifications (`GET /notifications`), queue emails and announce live updates.
  Run the worker (`npm run worker:dev`) or nothing is delivered.
- Emails contain only the kind of change, the report ID and a link. In production they go
  through Brevo's HTTPS API (`EMAIL_PROVIDER=brevo`), because free hosts block SMTP ports.
- Live updates use Socket.IO at `/socket.io`. Browsers get a one-time ticket from
  `POST /notifications/realtime-ticket` and connect with it; messages contain no data.
- Resolved reports close automatically after 14 days; reviewers are reminded about tasks not
  accepted within 48 hours. Super Admins see failures at `GET /admin/delivery-health`.

## Map and duplicates

- `GET /map/reports` (public reports inside a box, at most 2,000), `GET /map/organizations`
  (simplified service-area outlines) and `GET /map/nearby` (public reports of the same kind
  near a point, used before submitting). All coordinates are WGS84; distances are metres.
- Duplicate candidates are found when a report is submitted or moved: same category family,
  within the category's radius (`report_categories.duplicate_radius_m`, else the parent's,
  else 50 m), open or resolved in the last 30 days.
- Reviewers see candidates (`GET .../duplicates`), search nearby (`GET .../nearby?radius=`),
  dismiss a pair, or link a report to its original (`POST .../mark-duplicate`, final). The
  database guarantees that every DUPLICATE report points to its original.

## Advisory AI

- When `AI_ENABLED=true`, each photo of a submitted report gets a pending row in
  `ai_predictions` (in the submission transaction), and the worker sends the processed photo to
  the AI service ([`ai-services/`](../ai-services)). Retries with backoff; after 4 attempts the
  analysis is `FAILED`. A sweep re-queues analyses that were never picked up. Reports never wait
  for, depend on or change because of the AI.
- Reviewers see the latest analysis per photo (`GET .../reports/:publicId/ai`, also under
  `/admin/reports`), with boxes, quality warnings, matching categories and the model version, and
  record once whether it was right (`POST .../ai/:predictionId/review`; audited).
- `GET /admin/ai/status`: switch state, the service's model version, and 7-day counts,
  correction rate and median time. Model details and limits: [`ml/MODEL_CARD.md`](../ml/MODEL_CARD.md).

## Dashboards, moderation and audit

- Dashboards: `GET /users/me/dashboard` (own reports), `GET /users/me/work-dashboard` (own tasks),
  `GET /organizations/:id/analytics` (Org Admins and Reviewers), `GET /admin/analytics` (Super
  Admins); optional `from`/`to` (Bangladesh dates, at most 366 days). Every number is defined in
  [`docs/metrics.md`](metrics.md); durations show median, 90th percentile and mean, and say
  when there are too few cases (under 5) to judge.
- Moderation (PRD §28): signed-in users flag public reports and public updates
  (`POST /reports/:publicId/flags`, 20 per hour); organizations escalate their reports
  (`POST .../escalate`). Flags join one open case per item. Super Admins decide at
  `/admin/moderation/cases`: hide or restore a report, hide an update, ask for a correction, warn,
  suspend, resolve or dismiss; each needs a reason, is audited, and the citizen is notified of
  hiding, correction requests and warnings. Nothing is decided automatically. Hidden reports leave
  every public list, page, map and nearby search; the citizen and the organization still see them.
- Audit views: `GET /admin/audit` (Super Admins, with filters) and
  `GET /organizations/:id/audit` (Org Admins: the organization's own history, no IP addresses).

## API conventions

- Base path `/api/v1`. Every response uses the standard envelope:
  `{ success: true, data, meta: { requestId } }` or
  `{ success: false, error: { code, message, details, requestId } }`.
- Error `code` values are stable and listed in
  [`src/common/errors/error-codes.ts`](../src/common/errors/error-codes.ts). Only deliberate
  `AppException` messages reach clients; unexpected errors return `INTERNAL_ERROR` with no internals.
- Every response carries an `x-request-id` header, also written to every log line.
- Request bodies, queries and path parameters are validated with Zod via `ZodValidationPipe`.
