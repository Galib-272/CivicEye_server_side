import { isIP } from 'node:net';
import type { Request, Response } from 'express';
import { constantTimeEquals } from '../../modules/auth/crypto';

/** Set by the website's proxy (Vercel) on forwarded requests: the visitor's address. */
export const FORWARDED_CLIENT_IP_HEADER = 'x-civiceye-client-ip';
/** Shared secret proving that the request really came through the website's proxy. */
export const PROXY_AUTH_HEADER = 'x-civiceye-proxy-auth';

interface ClientIpOptions {
  /**
   * A header that the hosting edge sets and visitors cannot forge, e.g. Cloudflare's
   * "cf-connecting-ip" in front of Render. Null: use Express's req.ip (TRUST_PROXY).
   */
  header: string | null;
  /** Shared with the website's proxy. Null: forwarded addresses are never trusted. */
  proxySecret: string | null;
}

function single(value: string | string[] | undefined): string | undefined {
  const first = Array.isArray(value) ? value[0] : value;
  const trimmed = first?.trim();
  return trimmed && isIP(trimmed) ? trimmed : undefined;
}

/**
 * Works out who is calling, for rate limits, sessions and audit entries.
 *
 * X-Forwarded-For alone cannot be trusted: anyone can write it, so trusting it lets a caller
 * pick a new address for every request and skip every per-address limit. In order:
 * 1. The website's proxy, proven by the shared secret, names the visitor.
 * 2. Otherwise the edge header (set by the host, not the caller) names the connecting address.
 * 3. Otherwise Express's own answer, which follows TRUST_PROXY.
 * The proxy headers are removed afterwards so nothing later can read or log the secret.
 */
export function resolveClientIp(req: Request, options: ClientIpOptions): string | undefined {
  const proof = req.headers[PROXY_AUTH_HEADER];
  const forwarded = single(req.headers[FORWARDED_CLIENT_IP_HEADER]);
  delete req.headers[PROXY_AUTH_HEADER];
  delete req.headers[FORWARDED_CLIENT_IP_HEADER];

  if (options.proxySecret && typeof proof === 'string' && forwarded) {
    if (constantTimeEquals(proof, options.proxySecret)) return forwarded;
  }
  if (options.header) {
    const edge = single(req.headers[options.header]);
    if (edge) return edge;
  }
  return req.ip;
}

/** Express middleware: fixes req.ip for everything after it (throttler, auth, audit). */
export function clientIpMiddleware(options: ClientIpOptions) {
  return (req: Request, _res: Response, next: () => void): void => {
    const ip = resolveClientIp(req, options);
    Object.defineProperty(req, 'ip', { value: ip, configurable: true, enumerable: true });
    next();
  };
}
