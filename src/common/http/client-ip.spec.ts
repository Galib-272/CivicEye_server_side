import type { Request, Response } from 'express';
import {
  clientIpMiddleware,
  FORWARDED_CLIENT_IP_HEADER,
  PROXY_AUTH_HEADER,
  resolveClientIp,
} from './client-ip';

const SECRET = 's'.repeat(40);

function request(headers: Record<string, string>, ip = '10.0.0.9'): Request {
  return { headers: { ...headers }, ip } as unknown as Request;
}

describe('resolveClientIp', () => {
  const edge = { header: 'cf-connecting-ip', proxySecret: SECRET };

  it('ignores X-Forwarded-For written by the caller and uses the edge header', () => {
    const req = request({ 'x-forwarded-for': '203.0.113.7', 'cf-connecting-ip': '198.51.100.4' });
    expect(resolveClientIp(req, edge)).toBe('198.51.100.4');
  });

  it('trusts the website proxy only with the right secret', () => {
    const proxied = {
      'cf-connecting-ip': '76.76.21.1',
      [FORWARDED_CLIENT_IP_HEADER]: '198.51.100.20',
    };
    expect(resolveClientIp(request({ ...proxied, [PROXY_AUTH_HEADER]: SECRET }), edge)).toBe(
      '198.51.100.20',
    );
    expect(resolveClientIp(request({ ...proxied, [PROXY_AUTH_HEADER]: 'guess' }), edge)).toBe(
      '76.76.21.1',
    );
    expect(resolveClientIp(request(proxied), edge)).toBe('76.76.21.1');
  });

  it('never trusts a forwarded address when no secret is configured', () => {
    const req = request({
      [PROXY_AUTH_HEADER]: '',
      [FORWARDED_CLIENT_IP_HEADER]: '198.51.100.20',
      'cf-connecting-ip': '198.51.100.4',
    });
    expect(resolveClientIp(req, { header: 'cf-connecting-ip', proxySecret: null })).toBe(
      '198.51.100.4',
    );
  });

  it('ignores values that are not IP addresses', () => {
    const req = request({
      [PROXY_AUTH_HEADER]: SECRET,
      [FORWARDED_CLIENT_IP_HEADER]: 'not-an-ip',
      'cf-connecting-ip': '<script>',
    });
    expect(resolveClientIp(req, edge)).toBe('10.0.0.9');
  });

  it('falls back to Express when no edge header is configured', () => {
    const req = request({ 'cf-connecting-ip': '198.51.100.4' });
    expect(resolveClientIp(req, { header: null, proxySecret: null })).toBe('10.0.0.9');
  });

  it('accepts IPv6 addresses', () => {
    expect(resolveClientIp(request({ 'cf-connecting-ip': '2001:db8::1' }), edge)).toBe(
      '2001:db8::1',
    );
  });

  it('removes the proxy headers so the secret is never logged or reused', () => {
    const req = request({
      [PROXY_AUTH_HEADER]: SECRET,
      [FORWARDED_CLIENT_IP_HEADER]: '198.51.100.20',
    });
    resolveClientIp(req, edge);
    expect(req.headers[PROXY_AUTH_HEADER]).toBeUndefined();
    expect(req.headers[FORWARDED_CLIENT_IP_HEADER]).toBeUndefined();
  });
});

describe('clientIpMiddleware', () => {
  it('replaces req.ip for everything that runs after it', () => {
    const req = request({ 'x-forwarded-for': '203.0.113.7', 'cf-connecting-ip': '198.51.100.4' });
    const next = jest.fn();
    clientIpMiddleware({ header: 'cf-connecting-ip', proxySecret: null })(
      req,
      {} as Response,
      next,
    );
    expect(req.ip).toBe('198.51.100.4');
    expect(next).toHaveBeenCalledTimes(1);
  });
});
