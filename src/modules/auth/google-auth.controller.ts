import { Controller, Delete, Get, HttpCode, Inject, Logger, Query, Req, Res } from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { AppException } from '../../common/errors/app-exception';
import { ErrorCode } from '../../common/errors/error-codes';
import { ApiErrorResponses } from '../../common/http/openapi';
import { ApiZodResponse } from '../../common/http/zod-openapi';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';
import { Permission } from '../access/permissions';
import type { AuthContext } from './auth-context';
import { CurrentAuth, Public, RequirePermissions } from './auth.decorators';
import { acceptedSchema } from './auth.schemas';
import { setSessionCookie } from './auth-state';
import { constantTimeEquals } from './crypto';
import {
  GOOGLE_FLOW_TTL_SECONDS,
  GoogleAuthService,
  GoogleSignInError,
  type GoogleFailure,
} from './google-auth.service';
import { DEFAULT_NEXT_PATH, safeLocale, safeNextPath } from './google-oidc';
import type { MfaState } from './session.service';
import { SessionService } from './session.service';

/** The state cookie is only ever sent back to the Google routes. */
const STATE_COOKIE_PATH = '/api/v1/auth/google';

export const signInOptionsSchema = z.object({
  google: z.boolean().describe('"Continue with Google" is available.'),
});

export const signInMethodsSchema = z.object({
  password: z.boolean().describe('The account has a password.'),
  google: z
    .object({ email: z.string(), linkedAt: z.iso.datetime() })
    .nullable()
    .describe('The linked Google account, if any.'),
  googleAvailable: z.boolean().describe('"Continue with Google" is switched on.'),
});

/** Where to go once signed in: unfinished two-factor steps first. Mirrors the website. */
export function successPath(mfa: MfaState, next: string): string {
  const step =
    mfa === 'pending' ? '/two-factor' : mfa === 'setup_required' ? '/two-factor/setup' : null;
  if (!step) return next;
  return next === DEFAULT_NEXT_PATH ? step : `${step}?next=${encodeURIComponent(next)}`;
}

export function failurePath(failure: GoogleFailure, next: string): string {
  const params = new URLSearchParams({ google: failure });
  if (next !== DEFAULT_NEXT_PATH) params.set('next', next);
  return `/sign-in?${params.toString()}`;
}

@ApiTags('auth')
@Controller({ path: 'auth', version: '1' })
export class GoogleAuthController {
  private readonly logger = new Logger(GoogleAuthController.name);

  constructor(
    private readonly google: GoogleAuthService,
    private readonly sessions: SessionService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Get('options')
  @Public()
  @ApiOperation({ summary: 'Which extra sign-in options are switched on.' })
  @ApiZodResponse(signInOptionsSchema)
  options() {
    return { google: this.google.enabled };
  }

  @Get('google/start')
  @Public()
  @ApiOperation({
    summary:
      'Start "Continue with Google". Redirects to Google; open it as a normal page, not with fetch.',
  })
  @ApiQuery({ name: 'locale', required: false, enum: ['en', 'bn'] })
  @ApiQuery({
    name: 'next',
    required: false,
    description: 'Website path to open afterwards, without the language, e.g. /reports/new',
  })
  @ApiResponse({ status: 302, description: 'Redirect to Google.' })
  @ApiErrorResponses(404)
  async start(
    @Query('locale') locale: unknown,
    @Query('next') next: unknown,
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    try {
      const { url, state } = await this.google.start({ locale, next }, request);
      response.cookie(this.stateCookieName(), state, {
        httpOnly: true,
        secure: this.config.session.cookieSecure,
        // Lax: the cookie must come back on the top-level redirect from Google.
        sameSite: 'lax',
        path: STATE_COOKIE_PATH,
        maxAge: GOOGLE_FLOW_TTL_SECONDS * 1000,
      });
      response.redirect(302, url);
    } catch (error) {
      if (error instanceof AppException && error.code === ErrorCode.NOT_FOUND) throw error;
      const failure: GoogleFailure =
        error instanceof AppException && error.code === ErrorCode.RATE_LIMITED
          ? 'rate_limited'
          : 'failed';
      this.redirectToWebsite(
        response,
        safeLocale(locale),
        failurePath(failure, safeNextPath(next)),
      );
    }
  }

  @Get('google/callback')
  @Public()
  @ApiOperation({ summary: 'Google returns here. Signs in, then redirects to the website.' })
  @ApiResponse({ status: 302, description: 'Redirect to the website.' })
  async callback(
    @Query() query: Record<string, unknown>,
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    const cookies = request.cookies as Record<string, string | undefined>;
    const cookieState = cookies[this.stateCookieName()];
    response.clearCookie(this.stateCookieName(), {
      httpOnly: true,
      secure: this.config.session.cookieSecure,
      sameSite: 'lax',
      path: STATE_COOKIE_PATH,
    });

    const state = typeof query.state === 'string' ? query.state : '';
    // The state must match the cookie of the browser that started, so nobody can finish a
    // sign-in in someone else's browser (login cross-site request forgery).
    const flow =
      state && cookieState && constantTimeEquals(state, cookieState)
        ? await this.google.takeFlow(state).catch(() => null)
        : null;
    if (!flow) {
      await this.google.recordFailure('expired', 'state', request);
      this.redirectToWebsite(response, 'en', failurePath('expired', DEFAULT_NEXT_PATH));
      return;
    }

    if (typeof query.error === 'string') {
      const failure: GoogleFailure = query.error === 'access_denied' ? 'cancelled' : 'failed';
      await this.google.recordFailure(failure, query.error.slice(0, 40), request);
      this.redirectToWebsite(response, flow.locale, failurePath(failure, flow.next));
      return;
    }
    const code = query.code;
    if (typeof code !== 'string' || code.length === 0 || code.length > 2048) {
      await this.google.recordFailure('failed', 'missing_code', request);
      this.redirectToWebsite(response, flow.locale, failurePath('failed', flow.next));
      return;
    }

    try {
      const result = await this.google.finish(
        { code, flow, existingToken: cookies[this.sessions.cookieName()] },
        request,
      );
      setSessionCookie(
        response,
        this.sessions,
        result.token,
        result.record,
        this.config.session.cookieSecure,
      );
      this.redirectToWebsite(response, result.locale, successPath(result.record.mfa, result.next));
    } catch (error) {
      const failure: GoogleFailure = error instanceof GoogleSignInError ? error.failure : 'failed';
      if (!(error instanceof GoogleSignInError)) {
        // Unexpected (database or Redis down): the visitor still gets a page, never a JSON error.
        this.logger.error({ err: error }, 'Google sign-in failed unexpectedly');
      }
      if (failure !== 'inactive') {
        const detail = error instanceof GoogleSignInError ? error.detail : 'unexpected';
        await this.google.recordFailure(failure, detail, request);
      }
      this.redirectToWebsite(response, flow.locale, failurePath(failure, flow.next));
    }
  }

  private stateCookieName(): string {
    return this.config.session.cookieSecure ? '__Secure-civiceye_google' : 'civiceye_google';
  }

  private redirectToWebsite(response: Response, locale: 'en' | 'bn', path: string): void {
    const origin = new URL(this.config.webUrl).origin;
    response.redirect(302, `${origin}/${locale}${path}`);
  }
}

@ApiTags('users')
@Controller({ path: 'users/me/sign-in-methods', version: '1' })
export class SignInMethodsController {
  constructor(private readonly google: GoogleAuthService) {}

  @Get()
  @RequirePermissions(Permission.AccountSelf)
  @ApiOperation({ summary: 'How the signed-in user can sign in: password and/or Google.' })
  @ApiZodResponse(signInMethodsSchema)
  @ApiErrorResponses(401)
  methods(@CurrentAuth() auth: AuthContext) {
    return this.google.methods(auth.user.id);
  }

  @Delete('google')
  @RequirePermissions(Permission.AccountSelf)
  @HttpCode(200)
  @ApiOperation({ summary: 'Disconnect Google. Only allowed when the account has a password.' })
  @ApiZodResponse(acceptedSchema)
  @ApiErrorResponses(401, 404, 409)
  async unlink(@CurrentAuth() auth: AuthContext, @Req() request: Request) {
    await this.google.unlink(auth.user.id, request);
    return { accepted: true } as const;
  }
}
