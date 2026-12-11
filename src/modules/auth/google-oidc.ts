import { createHash } from 'node:crypto';

/**
 * Pure helpers for "Continue with Google" (OpenID Connect authorization code flow with PKCE).
 * Kept free of NestJS so every rule can be unit tested.
 */

export const GOOGLE_AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);

/** Allowed clock difference between Google and this server when checking token times. */
const CLOCK_SKEW_SECONDS = 120;
const NEXT_PATH_MAX_LENGTH = 500;
export const DEFAULT_NEXT_PATH = '/account';

/** PKCE S256 challenge for a code verifier (RFC 7636). */
export function pkceChallenge(verifier: string): string {
  return createHash('sha256').update(verifier, 'ascii').digest('base64url');
}

export function buildAuthorizeUrl(input: {
  clientId: string;
  redirectUri: string;
  state: string;
  nonce: string;
  codeVerifier: string;
}): string {
  const url = new URL(GOOGLE_AUTHORIZE_URL);
  url.search = new URLSearchParams({
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    state: input.state,
    nonce: input.nonce,
    code_challenge: pkceChallenge(input.codeVerifier),
    code_challenge_method: 'S256',
    prompt: 'select_account',
  }).toString();
  return url.toString();
}

/**
 * Only same-site relative paths without a language prefix ("/reports/new"), so the callback
 * can never redirect somewhere else (open redirect). Mirrors safeNextPath in the website.
 */
export function safeNextPath(next: unknown): string {
  if (
    typeof next !== 'string' ||
    next.length > NEXT_PATH_MAX_LENGTH ||
    !next.startsWith('/') ||
    next.startsWith('//') ||
    next.includes('\\') ||
    [...next].some((char) => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f)
  ) {
    return DEFAULT_NEXT_PATH;
  }
  return next;
}

export function safeLocale(locale: unknown): 'en' | 'bn' {
  return locale === 'bn' ? 'bn' : 'en';
}

export interface GoogleProfile {
  subject: string;
  email: string;
  name: string | null;
}

export class GoogleTokenError extends Error {
  constructor(readonly reason: string) {
    super(`Google ID token rejected: ${reason}`);
    this.name = 'GoogleTokenError';
  }
}

/**
 * Checks the ID token returned by Google's token endpoint. The token arrives over a direct
 * TLS connection to Google, so the TLS check stands in for the signature check (OpenID Connect
 * Core 1.0 §3.1.3.7, item 6); every claim is still checked here.
 */
export function verifyIdTokenClaims(
  idToken: unknown,
  expected: { clientId: string; nonce: string; nowSeconds: number },
): GoogleProfile {
  if (typeof idToken !== 'string') throw new GoogleTokenError('missing');
  const parts = idToken.split('.');
  if (parts.length !== 3) throw new GoogleTokenError('malformed');
  let claims: Record<string, unknown>;
  try {
    claims = JSON.parse(Buffer.from(parts[1] ?? '', 'base64url').toString('utf8')) as Record<
      string,
      unknown
    >;
  } catch {
    throw new GoogleTokenError('malformed');
  }
  if (!claims || typeof claims !== 'object') throw new GoogleTokenError('malformed');

  if (typeof claims.iss !== 'string' || !GOOGLE_ISSUERS.has(claims.iss)) {
    throw new GoogleTokenError('issuer');
  }
  const audience = claims.aud;
  const audiences = Array.isArray(audience) ? audience : [audience];
  if (!audiences.includes(expected.clientId)) throw new GoogleTokenError('audience');
  if (audiences.length > 1 && claims.azp !== expected.clientId) {
    throw new GoogleTokenError('audience');
  }
  if (typeof claims.exp !== 'number' || claims.exp + CLOCK_SKEW_SECONDS < expected.nowSeconds) {
    throw new GoogleTokenError('expired');
  }
  if (typeof claims.iat === 'number' && claims.iat - CLOCK_SKEW_SECONDS > expected.nowSeconds) {
    throw new GoogleTokenError('issued_in_future');
  }
  if (typeof claims.nonce !== 'string' || claims.nonce !== expected.nonce) {
    throw new GoogleTokenError('nonce');
  }
  if (typeof claims.sub !== 'string' || claims.sub.length === 0 || claims.sub.length > 255) {
    throw new GoogleTokenError('subject');
  }
  if (typeof claims.email !== 'string' || !claims.email.includes('@')) {
    throw new GoogleTokenError('email');
  }
  // Only addresses Google has confirmed may sign in to, or create, a CivicEye account.
  if (claims.email_verified !== true && claims.email_verified !== 'true') {
    throw new GoogleTokenError('email_not_verified');
  }

  const name = typeof claims.name === 'string' ? claims.name.trim().slice(0, 100) : '';
  return {
    subject: claims.sub,
    email: claims.email.trim().toLowerCase(),
    name: name.length > 0 ? name : null,
  };
}

/** A display name for a new account: Google's name, else the part of the email before "@". */
export function displayNameFor(profile: GoogleProfile): string {
  return (profile.name ?? profile.email.split('@')[0] ?? 'CivicEye user').slice(0, 100);
}
