import { failurePath, successPath } from './google-auth.controller';
import {
  buildAuthorizeUrl,
  displayNameFor,
  GoogleTokenError,
  pkceChallenge,
  safeLocale,
  safeNextPath,
  verifyIdTokenClaims,
} from './google-oidc';

const CLIENT_ID = 'client-123.apps.googleusercontent.com';
const NOW = 1_800_000_000;

function idToken(claims: Record<string, unknown>): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'RS256' })}.${encode(claims)}.signature`;
}

const valid = {
  iss: 'https://accounts.google.com',
  aud: CLIENT_ID,
  sub: '110169484474386276334',
  email: 'Rahima@Example.test',
  email_verified: true,
  name: 'Rahima Akter',
  nonce: 'nonce-1',
  iat: NOW - 10,
  exp: NOW + 3600,
};

const expected = { clientId: CLIENT_ID, nonce: 'nonce-1', nowSeconds: NOW };

function reason(claims: Record<string, unknown>): string {
  try {
    verifyIdTokenClaims(idToken(claims), expected);
  } catch (error) {
    if (error instanceof GoogleTokenError) return error.reason;
    throw error;
  }
  return 'accepted';
}

describe('Google sign-in helpers', () => {
  describe('verifyIdTokenClaims', () => {
    it('accepts a valid token and normalizes the email', () => {
      expect(verifyIdTokenClaims(idToken(valid), expected)).toEqual({
        subject: valid.sub,
        email: 'rahima@example.test',
        name: 'Rahima Akter',
      });
    });

    it('accepts the short issuer and a string email_verified', () => {
      expect(reason({ ...valid, iss: 'accounts.google.com', email_verified: 'true' })).toBe(
        'accepted',
      );
    });

    it.each([
      ['another issuer', { iss: 'https://evil.example' }, 'issuer'],
      ['another app', { aud: 'other-client' }, 'audience'],
      ['several audiences without azp', { aud: [CLIENT_ID, 'other'] }, 'audience'],
      ['an expired token', { exp: NOW - 600 }, 'expired'],
      ['a token from the future', { iat: NOW + 600 }, 'issued_in_future'],
      ['a different nonce (replay)', { nonce: 'other' }, 'nonce'],
      ['no nonce', { nonce: undefined }, 'nonce'],
      ['no subject', { sub: '' }, 'subject'],
      ['no email', { email: undefined }, 'email'],
      ['an unverified email', { email_verified: false }, 'email_not_verified'],
    ])('rejects %s', (_label, change, expectedReason) => {
      expect(reason({ ...valid, ...change })).toBe(expectedReason);
    });

    it('accepts several audiences when azp is this app', () => {
      expect(reason({ ...valid, aud: [CLIENT_ID, 'other'], azp: CLIENT_ID })).toBe('accepted');
    });

    it('rejects missing and malformed tokens', () => {
      expect(() => verifyIdTokenClaims(undefined, expected)).toThrow(GoogleTokenError);
      expect(() => verifyIdTokenClaims('not-a-token', expected)).toThrow(GoogleTokenError);
      expect(() => verifyIdTokenClaims('a.%%%.c', expected)).toThrow(GoogleTokenError);
    });

    it('allows two minutes of clock difference', () => {
      expect(reason({ ...valid, exp: NOW - 60 })).toBe('accepted');
    });
  });

  describe('safeNextPath', () => {
    it.each(['/reports/new', '/account', '/reports/CE-ABCD-1234?tab=1'])('keeps %s', (path) => {
      expect(safeNextPath(path)).toBe(path);
    });

    it.each([
      undefined,
      42,
      '',
      'https://evil.example',
      '//evil.example',
      '/\\evil.example',
      '/a\nb',
      '/a\u007fb',
      `/${'a'.repeat(600)}`,
    ])('replaces %p with /dashboard', (path) => {
      expect(safeNextPath(path)).toBe('/dashboard');
    });
  });

  it('accepts only the two languages', () => {
    expect(safeLocale('bn')).toBe('bn');
    expect(safeLocale('en')).toBe('en');
    expect(safeLocale('fr')).toBe('en');
    expect(safeLocale(undefined)).toBe('en');
  });

  it('builds the Google address with PKCE, state and nonce', () => {
    const url = new URL(
      buildAuthorizeUrl({
        clientId: CLIENT_ID,
        redirectUri: 'http://localhost:4000/api/v1/auth/google/callback',
        state: 'state-1',
        nonce: 'nonce-1',
        codeVerifier: 'verifier',
      }),
    );
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: CLIENT_ID,
      redirect_uri: 'http://localhost:4000/api/v1/auth/google/callback',
      response_type: 'code',
      scope: 'openid email profile',
      state: 'state-1',
      nonce: 'nonce-1',
      code_challenge: pkceChallenge('verifier'),
      code_challenge_method: 'S256',
      prompt: 'select_account',
    });
  });

  it('computes the RFC 7636 example challenge', () => {
    expect(pkceChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe(
      'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    );
  });

  it('names new accounts from Google, else from the email', () => {
    expect(displayNameFor({ subject: '1', email: 'a@b.test', name: 'Karim' })).toBe('Karim');
    expect(displayNameFor({ subject: '1', email: 'karim.uddin@b.test', name: null })).toBe(
      'karim.uddin',
    );
  });

  describe('where the visitor goes afterwards', () => {
    it('finishes two-factor first, keeping the page they wanted', () => {
      expect(successPath('none', '/reports/new')).toBe('/reports/new');
      expect(successPath('verified', '/dashboard')).toBe('/dashboard');
      expect(successPath('pending', '/dashboard')).toBe('/two-factor');
      expect(successPath('pending', '/reports/new')).toBe('/two-factor?next=%2Freports%2Fnew');
      expect(successPath('setup_required', '/admin')).toBe('/two-factor/setup?next=%2Fadmin');
    });

    it('returns to sign-in with the reason', () => {
      expect(failurePath('cancelled', '/dashboard')).toBe('/sign-in?google=cancelled');
      expect(failurePath('failed', '/reports/new')).toBe(
        '/sign-in?google=failed&next=%2Freports%2Fnew',
      );
    });
  });
});
