import { BrevoTransport, parseSender } from './email.service';

describe('Brevo email transport', () => {
  it('splits a sender into name and address', () => {
    expect(parseSender('CivicEye <no-reply@civiceye.app>')).toEqual({
      name: 'CivicEye',
      email: 'no-reply@civiceye.app',
    });
    expect(parseSender('"Civic Eye" <a@b.test>')).toEqual({ name: 'Civic Eye', email: 'a@b.test' });
    expect(parseSender('plain@b.test')).toEqual({ email: 'plain@b.test' });
  });

  it('sends one message through the API with the key', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fakeFetch = ((url: string, init: RequestInit) => {
      calls.push({ url, init });
      return Promise.resolve(new Response('{}', { status: 201 }));
    }) as unknown as typeof fetch;
    await new BrevoTransport('key-123', fakeFetch).send('CivicEye <a@b.test>', {
      to: 'rahima@example.test',
      subject: 'Hello',
      text: 'Plain',
      html: '<p>Html</p>',
    });
    expect(calls[0]?.url).toBe('https://api.brevo.com/v3/smtp/email');
    expect((calls[0]?.init.headers as Record<string, string>)['api-key']).toBe('key-123');
    expect(JSON.parse(calls[0]?.init.body as string)).toEqual({
      sender: { name: 'CivicEye', email: 'a@b.test' },
      to: [{ email: 'rahima@example.test' }],
      subject: 'Hello',
      textContent: 'Plain',
      htmlContent: '<p>Html</p>',
    });
  });

  it('fails when Brevo refuses, so the email is retried', async () => {
    const refuse = (() =>
      Promise.resolve(new Response('{}', { status: 401 }))) as unknown as typeof fetch;
    await expect(
      new BrevoTransport('bad', refuse).send('a@b.test', {
        to: 'x@y.test',
        subject: 's',
        text: 't',
        html: 'h',
      }),
    ).rejects.toThrow('HTTP 401');
  });
});
