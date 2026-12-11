import { Secret, TOTP } from 'otpauth';
import { GOOGLE_TOKEN_URL } from '../../src/modules/auth/google-oidc';
import {
  STRONG_PASSWORD,
  WEB_ORIGIN,
  startAuthHarness,
  tokenFromEmail,
  type AuthHarness,
  type Client,
} from './auth-harness';

const GOOGLE = {
  clientId: 'civiceye-test.apps.googleusercontent.com',
  clientSecret: 'test-google-client-secret',
  redirectUri: 'http://localhost:4000/api/v1/auth/google/callback',
};

interface FakeGoogleAccount {
  sub: string;
  email: string;
  name?: string;
  email_verified?: boolean;
}

type Body = { data?: Record<string, unknown>; error?: { code: string } };

function idToken(claims: Record<string, unknown>): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'RS256', kid: 'test' })}.${encode(claims)}.not-checked`;
}

describe('Continue with Google (real PostgreSQL and Redis, fake Google)', () => {
  let h: AuthHarness;
  const realFetch = globalThis.fetch;
  /** What the fake Google token endpoint answers with next. */
  let googleAnswer: { account: FakeGoogleAccount; nonce: string } | { status: number } | null =
    null;
  const tokenRequests: URLSearchParams[] = [];

  beforeAll(async () => {
    h = await startAuthHarness([], { config: { google: GOOGLE } });
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url !== GOOGLE_TOKEN_URL) return realFetch(input, init);
      tokenRequests.push(new URLSearchParams(init?.body as string));
      if (!googleAnswer) throw new Error('no fake Google answer prepared');
      if ('status' in googleAnswer) {
        return new Response(JSON.stringify({ error: 'invalid_grant' }), {
          status: googleAnswer.status,
        });
      }
      const { account, nonce } = googleAnswer;
      const now = Math.floor(Date.now() / 1000);
      return Response.json({
        access_token: 'unused',
        id_token: idToken({
          iss: 'https://accounts.google.com',
          aud: GOOGLE.clientId,
          iat: now,
          exp: now + 3600,
          nonce,
          email_verified: true,
          ...account,
        }),
      });
    });
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    await h?.close();
  });

  beforeEach(async () => {
    await h.resetRateLimits();
    h.mail.clear();
    tokenRequests.length = 0;
    googleAnswer = null;
  });

  /** Runs the whole redirect dance in one browser and returns where the website is sent. */
  async function googleSignIn(
    client: Client,
    account: FakeGoogleAccount | { status: number },
    options: { locale?: string; next?: string; callbackQuery?: (state: string) => string } = {},
  ): Promise<URL> {
    const params = new URLSearchParams();
    if (options.locale) params.set('locale', options.locale);
    if (options.next) params.set('next', options.next);
    const start = await client.get(`/auth/google/start?${params.toString()}`).expect(302);
    const google = new URL(String(start.headers.location));
    expect(google.origin).toBe('https://accounts.google.com');
    const state = google.searchParams.get('state') ?? '';
    const nonce = google.searchParams.get('nonce') ?? '';
    googleAnswer = 'status' in account ? account : { account, nonce };
    const query = options.callbackQuery?.(state) ?? `state=${state}&code=fake-code`;
    const callback = await client.get(`/auth/google/callback?${query}`).expect(302);
    return new URL(String(callback.headers.location));
  }

  async function csrfFor(client: Client): Promise<Body['data']> {
    const me = await client.get('/auth/me').expect(200);
    const data = (me.body as Body).data;
    client.csrfToken = String(data?.csrfToken);
    return data;
  }

  it('says that Google is switched on', async () => {
    const response = await h.client().get('/auth/options').expect(200);
    expect((response.body as Body).data).toEqual({ google: true });
  });

  it('starts with state and PKCE kept in a short-lived cookie bound to this browser', async () => {
    const start = await h
      .client()
      .get('/auth/google/start?locale=bn&next=/reports/new')
      .expect(302);
    const url = new URL(String(start.headers.location));
    expect(url.searchParams.get('client_id')).toBe(GOOGLE.clientId);
    expect(url.searchParams.get('redirect_uri')).toBe(GOOGLE.redirectUri);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    const cookie = String(start.headers['set-cookie']);
    expect(cookie).toMatch(/civiceye_google=/);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/Path=\/api\/v1\/auth\/google/);
    expect(cookie).toMatch(/SameSite=Lax/);
    // The raw state is never stored in Redis, only its hash.
    const keys = await h.redis.keys('civiceye:oauth:google:*');
    expect(keys.some((key) => key.includes(url.searchParams.get('state') ?? '-'))).toBe(false);
  });

  it('creates a verified citizen account with no password and signs them in', async () => {
    const client = h.client();
    const landing = await googleSignIn(
      client,
      { sub: 'google-new-1', email: 'Nusrat@Example.test', name: 'Nusrat Jahan' },
      { locale: 'bn', next: '/reports/new' },
    );
    expect(landing.toString()).toBe(`${WEB_ORIGIN}/bn/reports/new`);

    const me = await csrfFor(client);
    expect(me).toMatchObject({
      mfa: 'none',
      user: {
        email: 'nusrat@example.test',
        name: 'Nusrat Jahan',
        status: 'ACTIVE',
        emailVerified: true,
        platformRole: 'CITIZEN',
        preferredLocale: 'bn',
      },
    });
    const user = await h.prisma.user.findUniqueOrThrow({
      where: { email: 'nusrat@example.test' },
      include: { identities: true },
    });
    expect(user.passwordHash).toBeNull();
    expect(user.identities).toMatchObject([{ provider: 'GOOGLE', subject: 'google-new-1' }]);
    expect(tokenRequests[0]?.get('code')).toBe('fake-code');
    expect(tokenRequests[0]?.get('code_verifier')).toMatch(/^[A-Za-z0-9_-]{64}$/);

    const audit = await h.prisma.auditLog.findMany({
      where: { actorUserId: user.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(audit.map((entry) => entry.action)).toEqual(['auth.register', 'auth.login']);
    expect(audit[1]?.metadata).toMatchObject({ method: 'google', mfa: 'none' });

    // A password sign-in fails the same way as a wrong password.
    const login = await h
      .client()
      .post('/auth/login', { email: 'nusrat@example.test', password: STRONG_PASSWORD })
      .expect(401);
    expect((login.body as Body).error?.code).toBe('INVALID_CREDENTIALS');
  });

  it('signs the same Google account back into the same CivicEye account', async () => {
    const account = { sub: 'google-repeat', email: 'repeat@example.test', name: 'Repeat' };
    await googleSignIn(h.client(), account);
    const landing = await googleSignIn(h.client(), {
      ...account,
      email: 'repeat.new@example.test',
    });
    expect(landing.pathname).toBe('/en/dashboard');
    expect(await h.prisma.userIdentity.count({ where: { subject: 'google-repeat' } })).toBe(1);
    const identity = await h.prisma.userIdentity.findFirstOrThrow({
      where: { subject: 'google-repeat' },
      include: { user: true },
    });
    // Matched by Google's ID: the CivicEye email stays as it was.
    expect(identity.user.email).toBe('repeat@example.test');
    expect(identity.email).toBe('repeat.new@example.test');
  });

  it('links Google to an existing verified account and keeps its password', async () => {
    const userId = await h.createUser({ email: 'karim@example.test', name: 'Karim' });
    const client = h.client();
    const landing = await googleSignIn(client, {
      sub: 'google-karim',
      email: 'karim@example.test',
    });
    expect(landing.pathname).toBe('/en/dashboard');
    expect((await csrfFor(client))?.user).toMatchObject({ name: 'Karim' });
    expect(await h.prisma.userIdentity.count({ where: { userId } })).toBe(1);
    await h.client().login('karim@example.test');
    const linked = await h.prisma.auditLog.findFirst({
      where: { actorUserId: userId, action: 'auth.google_linked' },
    });
    expect(linked?.metadata).toMatchObject({ claimedUnverifiedAccount: false });
  });

  it('asks Super Admins for their two-factor code after Google', async () => {
    const admin = await h.superAdmin('admin.google@example.test');
    const mfaSetup = await h.prisma.userMfa.findFirstOrThrow({
      where: { user: { email: 'admin.google@example.test' } },
    });
    expect(mfaSetup.enabledAt).not.toBeNull();
    await admin.post('/auth/logout').expect(200);

    const client = h.client();
    const landing = await googleSignIn(
      client,
      { sub: 'google-admin', email: 'admin.google@example.test' },
      { locale: 'bn', next: '/admin/organizations' },
    );
    expect(landing.toString()).toBe(`${WEB_ORIGIN}/bn/two-factor?next=%2Fadmin%2Forganizations`);
    const me = await csrfFor(client);
    expect(me?.mfa).toBe('pending');
    // Nothing else works until the code is entered.
    const blocked = await client.get('/users/me/sign-in-methods').expect(403);
    expect((blocked.body as Body).error?.code).toBe('MFA_REQUIRED');
  });

  it('a Super Admin without two-factor must set it up first', async () => {
    await h.createUser({
      email: 'admin.new@example.test',
      name: 'New Admin',
      platformRole: 'SUPER_ADMIN',
    });
    const client = h.client();
    const landing = await googleSignIn(client, {
      sub: 'google-admin-new',
      email: 'admin.new@example.test',
    });
    expect(landing.pathname).toBe('/en/two-factor/setup');
    expect((await csrfFor(client))?.mfa).toBe('setup_required');
  });

  it('takes an unverified account away from whoever registered it first', async () => {
    const userId = await h.createUser({
      email: 'victim@example.test',
      name: 'Squatter',
      verified: false,
    });
    const squatter = h.client();
    await squatter.login('victim@example.test');
    // The squatter even turned on two-factor.
    const setup = await squatter.post('/auth/mfa/setup').expect(200);
    const { secret } = (setup.body as { data: { secret: string } }).data;
    const code = new TOTP({ secret: Secret.fromBase32(secret), digits: 6, period: 30 }).generate();
    await squatter.post('/auth/mfa/enable', { code }).expect(200);

    const owner = h.client();
    const landing = await googleSignIn(owner, {
      sub: 'google-victim',
      email: 'victim@example.test',
    });
    expect(landing.pathname).toBe('/en/dashboard');
    expect((await csrfFor(owner))?.mfa).toBe('none');

    await squatter.get('/auth/me').expect(401);
    await h
      .client()
      .post('/auth/login', { email: 'victim@example.test', password: STRONG_PASSWORD })
      .expect(401);
    const user = await h.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(user).toMatchObject({ passwordHash: null, status: 'ACTIVE' });
    expect(user.emailVerifiedAt).not.toBeNull();
    expect(await h.prisma.userMfa.count({ where: { userId } })).toBe(0);
    expect(await h.prisma.mfaBackupCode.count({ where: { userId } })).toBe(0);
  });

  it('refuses a second Google account for the same email', async () => {
    await googleSignIn(h.client(), { sub: 'google-first', email: 'twice@example.test' });
    const landing = await googleSignIn(h.client(), {
      sub: 'google-second',
      email: 'twice@example.test',
    });
    expect(landing.pathname).toBe('/en/sign-in');
    expect(landing.searchParams.get('google')).toBe('other_google_account');
  });

  it('refuses suspended accounts', async () => {
    const userId = await h.createUser({ email: 'suspended@example.test' });
    await h.prisma.user.update({ where: { id: userId }, data: { status: 'SUSPENDED' } });
    const landing = await googleSignIn(h.client(), {
      sub: 'google-suspended',
      email: 'suspended@example.test',
    });
    expect(landing.searchParams.get('google')).toBe('inactive');
  });

  it('refuses a Google address that Google has not verified', async () => {
    const landing = await googleSignIn(
      h.client(),
      { sub: 'google-unverified', email: 'unverified@example.test', email_verified: false },
      { next: '/reports/new' },
    );
    expect(landing.toString()).toBe(`${WEB_ORIGIN}/en/sign-in?google=failed&next=%2Freports%2Fnew`);
    expect(await h.prisma.user.count({ where: { email: 'unverified@example.test' } })).toBe(0);
  });

  it('reports a failed code exchange and a cancelled sign-in', async () => {
    const failed = await googleSignIn(h.client(), { status: 400 });
    expect(failed.searchParams.get('google')).toBe('failed');

    const cancelled = await googleSignIn(
      h.client(),
      { sub: 'x', email: 'x@example.test' },
      { callbackQuery: (state) => `state=${state}&error=access_denied` },
    );
    expect(cancelled.searchParams.get('google')).toBe('cancelled');
  });

  it('cannot be finished in another browser or used twice', async () => {
    const starter = h.client();
    const start = await starter.get('/auth/google/start').expect(302);
    const state = new URL(String(start.headers.location)).searchParams.get('state') ?? '';

    // Another browser (no state cookie), e.g. a link sent to a victim.
    const other = await h.client().get(`/auth/google/callback?state=${state}&code=c`).expect(302);
    expect(new URL(String(other.headers.location)).searchParams.get('google')).toBe('expired');

    // A forged state in the right browser.
    const forged = await starter.get('/auth/google/callback?state=forged&code=c').expect(302);
    expect(new URL(String(forged.headers.location)).searchParams.get('google')).toBe('expired');
    expect(tokenRequests).toHaveLength(0);
  });

  it('never redirects away from the website', async () => {
    const landing = await googleSignIn(
      h.client(),
      { sub: 'google-redirect', email: 'redirect@example.test' },
      { next: '//evil.example/path' },
    );
    expect(landing.toString()).toBe(`${WEB_ORIGIN}/en/dashboard`);
  });

  it('shows sign-in methods and lets Google be disconnected only with a password', async () => {
    const client = h.client();
    await googleSignIn(client, { sub: 'google-methods', email: 'methods@example.test' });
    await csrfFor(client);

    const methods = await client.get('/users/me/sign-in-methods').expect(200);
    expect((methods.body as Body).data).toMatchObject({
      password: false,
      googleAvailable: true,
      google: { email: 'methods@example.test' },
    });

    const refused = await client.delete('/users/me/sign-in-methods/google').expect(409);
    expect((refused.body as Body).error?.code).toBe('PASSWORD_NOT_SET');
    const change = await client
      .patch('/users/me/password', {
        currentPassword: 'anything at all here',
        newPassword: 'a brand new passphrase',
      })
      .expect(409);
    expect((change.body as Body).error?.code).toBe('PASSWORD_NOT_SET');

    // The first password is set through the reset email, which proves the mailbox.
    await h.client().post('/auth/forgot-password', { email: 'methods@example.test' }).expect(202);
    const reset = await h.mail.waitFor('methods@example.test', /password/i);
    await h
      .client()
      .post('/auth/reset-password', {
        token: tokenFromEmail(reset),
        newPassword: STRONG_PASSWORD,
      })
      .expect(200);

    const signedIn = h.client();
    await signedIn.login('methods@example.test');
    await signedIn.delete('/users/me/sign-in-methods/google').expect(200);
    const after = await signedIn.get('/users/me/sign-in-methods').expect(200);
    expect((after.body as Body).data).toMatchObject({ password: true, google: null });
    await signedIn.delete('/users/me/sign-in-methods/google').expect(404);
  });
});
