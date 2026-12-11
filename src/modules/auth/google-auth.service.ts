import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Request } from 'express';
import type { Redis } from 'ioredis';
import { AppException } from '../../common/errors/app-exception';
import { ErrorCode } from '../../common/errors/error-codes';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';
import { PrismaService } from '../../database/prisma.service';
import { Prisma } from '../../generated/prisma/client';
import { REDIS_CLIENT } from '../../redis/redis.module';
import { AuditService } from '../audit/audit.service';
import { AUTH_USER_SELECT, SIGN_IN_ALLOWED_STATUSES, type AuthenticatedUser } from './auth-context';
import { AuthLimits, AuthRateLimiter } from './auth-rate-limiter.service';
import { generateToken, sha256Hex } from './crypto';
import {
  buildAuthorizeUrl,
  displayNameFor,
  GOOGLE_TOKEN_URL,
  GoogleTokenError,
  safeLocale,
  safeNextPath,
  verifyIdTokenClaims,
  type GoogleProfile,
} from './google-oidc';
import { SessionService, type MfaState, type SessionRecord } from './session.service';

/** A sign-in attempt must come back from Google within this time. */
export const GOOGLE_FLOW_TTL_SECONDS = 10 * 60;
const TOKEN_REQUEST_TIMEOUT_MS = 10_000;

interface PendingFlow {
  codeVerifier: string;
  nonce: string;
  locale: 'en' | 'bn';
  next: string;
}

/** Why a Google sign-in ended without a session. The website shows a message for each. */
export type GoogleFailure =
  'cancelled' | 'expired' | 'failed' | 'inactive' | 'rate_limited' | 'other_google_account';

export class GoogleSignInError extends Error {
  constructor(
    readonly failure: GoogleFailure,
    readonly detail: string,
  ) {
    super(`Google sign-in failed: ${detail}`);
    this.name = 'GoogleSignInError';
  }
}

export interface GoogleSignInResult {
  token: string;
  record: SessionRecord;
  user: AuthenticatedUser;
  locale: 'en' | 'bn';
  next: string;
}

function clientInfo(request: Request) {
  return { ipAddress: request.ip, userAgent: request.headers['user-agent'] };
}

/**
 * "Continue with Google" for every kind of account. Accounts are matched by Google's permanent
 * subject ID; an email match links Google to an existing account only because Google has
 * verified that address. Two-factor rules are unchanged: a session starts as "pending" or
 * "setup_required" exactly as after a password sign-in.
 */
@Injectable()
export class GoogleAuthService {
  private readonly logger = new Logger(GoogleAuthService.name);

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly prisma: PrismaService,
    private readonly sessions: SessionService,
    private readonly limiter: AuthRateLimiter,
    private readonly audit: AuditService,
  ) {}

  get enabled(): boolean {
    return this.config.google !== null;
  }

  /** Starts a sign-in: remembers the one-time values and returns Google's address. */
  async start(
    input: { locale: unknown; next: unknown },
    request: Request,
  ): Promise<{ url: string; state: string }> {
    const google = this.config.google;
    if (!google) throw new AppException(ErrorCode.NOT_FOUND);
    await this.limiter.consume(AuthLimits.googleStartPerIp, request.ip ?? 'unknown');

    const state = generateToken();
    const flow: PendingFlow = {
      codeVerifier: generateToken(48),
      nonce: generateToken(),
      locale: safeLocale(input.locale),
      next: safeNextPath(input.next),
    };
    await this.redisCall(() =>
      this.redis.set(this.flowKey(state), JSON.stringify(flow), 'EX', GOOGLE_FLOW_TTL_SECONDS),
    );
    const url = buildAuthorizeUrl({
      clientId: google.clientId,
      redirectUri: google.redirectUri,
      state,
      nonce: flow.nonce,
      codeVerifier: flow.codeVerifier,
    });
    return { url, state };
  }

  /**
   * Reads (and forgets) the flow for a returned `state`, so a link can be used only once. Used
   * before the code exchange so failures can still send the visitor to the right language.
   */
  async takeFlow(state: string): Promise<PendingFlow | null> {
    const raw = await this.redisCall(() => this.redis.getdel(this.flowKey(state)));
    if (!raw) return null;
    return JSON.parse(raw) as PendingFlow;
  }

  async finish(
    input: { code: string; flow: PendingFlow; existingToken: string | undefined },
    request: Request,
  ): Promise<GoogleSignInResult> {
    const google = this.config.google;
    if (!google) throw new GoogleSignInError('failed', 'not_configured');
    try {
      await this.limiter.consume(AuthLimits.googleCallbackPerIp, request.ip ?? 'unknown');
    } catch {
      throw new GoogleSignInError('rate_limited', 'rate_limited');
    }

    const profile = await this.exchangeCode(input.code, input.flow);
    const { user, claimed } = await this.findOrCreateUser(profile, input.flow.locale, request);
    // An unverified account was just claimed: end every session its earlier registrant had.
    if (claimed) await this.sessions.revokeAllForUser(user.id, 'account_claimed');

    if (!SIGN_IN_ALLOWED_STATUSES.has(user.status)) {
      await this.audit.recordBestEffort(
        {
          action: 'auth.login',
          result: 'FAILURE',
          actorUserId: user.id,
          reason: `status_${user.status.toLowerCase()}`,
          metadata: { method: 'google' },
        },
        request,
      );
      throw new GoogleSignInError('inactive', `status_${user.status.toLowerCase()}`);
    }

    const mfa = await this.prisma.userMfa.findUnique({
      where: { userId: user.id },
      select: { enabledAt: true },
    });
    const mfaState: MfaState = mfa?.enabledAt
      ? 'pending'
      : user.platformRole === 'SUPER_ADMIN'
        ? 'setup_required'
        : 'none';

    // Never reuse a session that existed before sign-in (session fixation).
    if (input.existingToken) {
      const previous = await this.sessions.resolve(input.existingToken);
      if (previous) await this.sessions.revoke(previous.sessionId, 'superseded');
    }
    const { token, record } = await this.sessions.create(user, mfaState, clientInfo(request));
    await this.audit.recordBestEffort(
      {
        action: 'auth.login',
        result: 'SUCCESS',
        actorUserId: user.id,
        metadata: { method: 'google', mfa: mfaState },
      },
      request,
    );
    return { token, record, user, locale: input.flow.locale, next: input.flow.next };
  }

  /** Records a sign-in that failed before any account was known (cancelled, expired, …). */
  async recordFailure(failure: GoogleFailure, detail: string, request: Request): Promise<void> {
    await this.audit.recordBestEffort(
      {
        action: 'auth.login',
        result: 'FAILURE',
        reason: `google_${detail}`.slice(0, 100),
        metadata: { method: 'google', failure },
      },
      request,
    );
  }

  /** Sign-in methods of an account, for the account page. */
  async methods(userId: string) {
    const [user, identity] = await Promise.all([
      this.prisma.user.findUniqueOrThrow({
        where: { id: userId },
        select: { passwordHash: true },
      }),
      this.prisma.userIdentity.findUnique({
        where: { userId_provider: { userId, provider: 'GOOGLE' } },
        select: { email: true, createdAt: true },
      }),
    ]);
    return {
      password: user.passwordHash !== null,
      google: identity
        ? { email: identity.email, linkedAt: identity.createdAt.toISOString() }
        : null,
      googleAvailable: this.enabled,
    };
  }

  /** Disconnects Google. Allowed only with a password, so nobody locks themselves out. */
  async unlink(userId: string, request: Request): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const user = await tx.user.findUniqueOrThrow({
        where: { id: userId },
        select: { passwordHash: true },
      });
      if (!user.passwordHash) throw new AppException(ErrorCode.PASSWORD_NOT_SET);
      const removed = await tx.userIdentity.deleteMany({ where: { userId, provider: 'GOOGLE' } });
      if (removed.count === 0) throw new AppException(ErrorCode.NOT_FOUND);
      await this.audit.record(
        {
          action: 'auth.google_unlinked',
          result: 'SUCCESS',
          actorUserId: userId,
          targetType: 'user',
          targetId: userId,
        },
        request,
        tx,
      );
    });
  }

  private async exchangeCode(code: string, flow: PendingFlow): Promise<GoogleProfile> {
    const google = this.config.google;
    if (!google) throw new GoogleSignInError('failed', 'not_configured');
    let body: unknown;
    try {
      const response = await fetch(GOOGLE_TOKEN_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id: google.clientId,
          client_secret: google.clientSecret,
          redirect_uri: google.redirectUri,
          grant_type: 'authorization_code',
          code_verifier: flow.codeVerifier,
        }).toString(),
        signal: AbortSignal.timeout(TOKEN_REQUEST_TIMEOUT_MS),
      });
      body = await response.json().catch(() => null);
      if (!response.ok) {
        // Google's error code only (e.g. "invalid_grant"); never the request or the response body.
        const errorCode =
          body && typeof body === 'object' && 'error' in body ? String(body.error) : 'unknown';
        this.logger.warn(
          { status: response.status, error: errorCode },
          'Google token exchange failed',
        );
        throw new GoogleSignInError('failed', 'token_exchange');
      }
    } catch (error) {
      if (error instanceof GoogleSignInError) throw error;
      this.logger.warn({ err: error }, 'Google token endpoint unreachable');
      throw new GoogleSignInError('failed', 'token_unreachable');
    }

    const idToken =
      body && typeof body === 'object' && 'id_token' in body ? body.id_token : undefined;
    try {
      return verifyIdTokenClaims(idToken, {
        clientId: google.clientId,
        nonce: flow.nonce,
        nowSeconds: Math.floor(Date.now() / 1000),
      });
    } catch (error) {
      if (error instanceof GoogleTokenError) {
        throw new GoogleSignInError('failed', `id_token_${error.reason}`);
      }
      throw error;
    }
  }

  private async findOrCreateUser(
    profile: GoogleProfile,
    locale: 'en' | 'bn',
    request: Request,
  ): Promise<{ user: AuthenticatedUser; claimed: boolean }> {
    // One retry covers two first sign-ins for the same address racing each other.
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.prisma.$transaction((tx) =>
          this.resolveUser(tx, profile, locale, request),
        );
      } catch (error) {
        if (
          attempt === 0 &&
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002'
        ) {
          continue;
        }
        throw error;
      }
    }
  }

  private async resolveUser(
    tx: Prisma.TransactionClient,
    profile: GoogleProfile,
    locale: 'en' | 'bn',
    request: Request,
  ): Promise<{ user: AuthenticatedUser; claimed: boolean }> {
    const now = new Date();

    // 1. Google account already linked.
    const linked = await tx.userIdentity.findUnique({
      where: { provider_subject: { provider: 'GOOGLE', subject: profile.subject } },
      select: { id: true, user: { select: AUTH_USER_SELECT } },
    });
    if (linked) {
      await tx.userIdentity.update({
        where: { id: linked.id },
        data: { lastUsedAt: now, email: profile.email },
      });
      return { user: linked.user, claimed: false };
    }

    // 2. An account with the same (Google-verified) email: link it.
    const existing = await tx.user.findUnique({
      where: { email: profile.email },
      select: {
        ...AUTH_USER_SELECT,
        identities: { where: { provider: 'GOOGLE' }, select: { id: true } },
      },
    });
    if (existing) {
      if (existing.identities.length > 0) {
        // The account is already linked to a different Google account.
        throw new GoogleSignInError('other_google_account', 'other_google_account');
      }
      const { identities: _identities, ...user } = existing;
      const unverified = user.emailVerifiedAt === null;
      if (unverified) {
        // Someone registered this address without proving they own it. Google has just proved
        // that this visitor does, so anything the earlier registrant set up is removed: their
        // password, two-factor and sessions (pre-account-takeover protection).
        await tx.mfaBackupCode.deleteMany({ where: { userId: user.id } });
        await tx.userMfa.deleteMany({ where: { userId: user.id } });
      }
      const updated = unverified
        ? await tx.user.update({
            where: { id: user.id },
            data: {
              emailVerifiedAt: now,
              passwordHash: null,
              passwordChangedAt: now,
              ...(user.status === 'PENDING_VERIFICATION' ? { status: 'ACTIVE' } : {}),
            },
            select: AUTH_USER_SELECT,
          })
        : user;
      await tx.userIdentity.create({
        data: {
          userId: user.id,
          provider: 'GOOGLE',
          subject: profile.subject,
          email: profile.email,
        },
      });
      await this.audit.record(
        {
          action: 'auth.google_linked',
          result: 'SUCCESS',
          actorUserId: user.id,
          targetType: 'user',
          targetId: user.id,
          metadata: { claimedUnverifiedAccount: unverified },
        },
        request,
        tx,
      );
      return { user: updated, claimed: unverified };
    }

    // 3. Nobody yet: a new citizen account, already verified by Google.
    const created = await tx.user.create({
      data: {
        email: profile.email,
        name: displayNameFor(profile),
        passwordHash: null,
        status: 'ACTIVE',
        emailVerifiedAt: now,
        preferredLocale: locale,
        identities: {
          create: { provider: 'GOOGLE', subject: profile.subject, email: profile.email },
        },
      },
      select: AUTH_USER_SELECT,
    });
    await this.audit.record(
      {
        action: 'auth.register',
        result: 'SUCCESS',
        actorUserId: created.id,
        targetType: 'user',
        targetId: created.id,
        metadata: { method: 'google' },
      },
      request,
      tx,
    );
    return { user: created, claimed: false };
  }

  private flowKey(state: string): string {
    return `civiceye:oauth:google:${sha256Hex(state)}`;
  }

  private async redisCall<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error) {
      this.logger.error({ err: error }, 'Redis unavailable for Google sign-in');
      throw new AppException(ErrorCode.SERVICE_UNAVAILABLE);
    }
  }
}
