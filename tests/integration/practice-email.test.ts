import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { cloudflare } from '@cloudflare/vite-plugin';
import { createServer as createViteServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { unstable_getVarsForDev } from 'wrangler';
import { preparePreviewEmailDevVars } from '../../vite.config';
import { client, expectJson } from './client';
import { createIsolatedWranglerConfig } from './global-setup';

interface ReceivedMail {
  to: string;
  subject: string;
  code: string;
  text: string;
  method: string | undefined;
  contentType: string | undefined;
}

describe('practice email endpoints (unconfigured default Worker)', () => {
  it('reports configured false and rejects valid email sends with 503 while still validating @ first', async () => {
    const api = client();
    await expectJson(await api('GET', '/api/practice/email/config'), 200, { configured: false });

    for (const invalid of ['', '   ', 'alice.example.com']) {
      await expectJson(await api('POST', '/api/practice/email/send', { email: invalid }), 400, {
        error: 'Email must contain @',
      });
    }

    await expectJson(await api('POST', '/api/practice/email/send', { email: 'alice@example.com' }), 503, {
      error: 'Email service is not configured',
    });

    await expectJson(await api('POST', '/api/practice/email/verify', { email: 'alice@example.com', code: '123456' }), 400, {
      error: 'Invalid verification code',
    });
  });

  it('rejects unsupported HTTP methods with 405 and Allow header', async () => {
    const api = client();
    const postConfig = await api('POST', '/api/practice/email/config', {});
    expect(postConfig.status).toBe(405);
    expect(postConfig.headers.get('Allow')).toBe('GET');

    const getSend = await api('GET', '/api/practice/email/send');
    expect(getSend.status).toBe(405);
    expect(getSend.headers.get('Allow')).toBe('POST');

    const getVerify = await api('GET', '/api/practice/email/verify');
    expect(getVerify.status).toBe(405);
    expect(getVerify.headers.get('Allow')).toBe('POST');
  });

  it('isolates integration and preview Worker bindings from local .dev.vars overrides and process.env', () => {
    const isolated = createIsolatedWranglerConfig();
    const previousInclude = process.env.CLOUDFLARE_INCLUDE_PROCESS_ENV;
    const previousEmailUrl = process.env.EMAIL_API_URL;
    try {
      process.env.CLOUDFLARE_INCLUDE_PROCESS_ENV = 'true';
      process.env.EMAIL_API_URL = 'http://127.0.0.1:1/poison';

      expect(unstable_getVarsForDev(isolated.userConfigPath, undefined, {}, undefined, true)).toEqual({});
      expect(
        unstable_getVarsForDev(
          isolated.userConfigPath,
          undefined,
          { EMAIL_API_URL: 'http://127.0.0.1:4321/send' },
          undefined,
          true,
        ),
      ).toEqual({
        EMAIL_API_URL: { type: 'plain_text', value: 'http://127.0.0.1:4321/send' },
      });
    } finally {
      if (previousInclude === undefined) delete process.env.CLOUDFLARE_INCLUDE_PROCESS_ENV;
      else process.env.CLOUDFLARE_INCLUDE_PROCESS_ENV = previousInclude;
      if (previousEmailUrl === undefined) delete process.env.EMAIL_API_URL;
      else process.env.EMAIL_API_URL = previousEmailUrl;
      isolated.cleanup();
    }

    const previewDir = mkdtempSync(join(tmpdir(), 'testing-sandbox-preview-'));
    try {
      const devVarsFile = join(previewDir, '.dev.vars');
      const originalContent = "EMAIL_API_URL='http://127.0.0.1:1/stale'\nLOCAL_ONLY='keep'\n";
      writeFileSync(devVarsFile, originalContent, 'utf8');

      expect(preparePreviewEmailDevVars(previewDir, { UNRELATED_ENV: 'ignored' })).toBeUndefined();
      expect(readFileSync(devVarsFile, 'utf8')).toBe(originalContent);

      const restoreOverride = preparePreviewEmailDevVars(previewDir, {
        EMAIL_API_URL: 'http://127.0.0.1:9999/send',
        UNRELATED_ENV: 'must-not-leak',
      });
      expect(restoreOverride).toBeTypeOf('function');
      expect(
        unstable_getVarsForDev(join(previewDir, 'wrangler.json'), undefined, {}, undefined, true),
      ).toEqual({
        EMAIL_API_URL: { type: 'secret_text', value: 'http://127.0.0.1:9999/send' },
      });
      restoreOverride!();
      expect(readFileSync(devVarsFile, 'utf8')).toBe(originalContent);

      rmSync(devVarsFile);
      const restoreFresh = preparePreviewEmailDevVars(previewDir, {
        EMAIL_API_URL: "http://127.0.0.1:9999/send?tag=a'b",
      });
      expect(
        unstable_getVarsForDev(join(previewDir, 'wrangler.json'), undefined, {}, undefined, true),
      ).toEqual({
        EMAIL_API_URL: { type: 'secret_text', value: "http://127.0.0.1:9999/send?tag=a'b" },
      });
      restoreFresh!();
      expect(existsSync(devVarsFile)).toBe(false);
    } finally {
      rmSync(previewDir, { recursive: true, force: true });
    }
  });
});

describe('practice email endpoints (configured EMAIL_API_URL Worker)', () => {
  let mailServer: HttpServer;
  let workerServer: ViteDevServer;
  let isolated: ReturnType<typeof createIsolatedWranglerConfig>;
  let configuredBaseUrl = '';
  let mailPort = 0;
  let nextMailStatus = 202;
  let destroyNextSocket = false;
  let loginHits = 0;
  let holdNextDelivery: ((release: () => void, mail: ReceivedMail) => void) | null = null;
  const inbox: ReceivedMail[] = [];

  function configuredClient(sid: string = crypto.randomUUID()) {
    return (method: string, path: string, body?: unknown) =>
      fetch(new URL(path, configuredBaseUrl), {
        method,
        headers:
          body === undefined
            ? { 'X-Session-Id': sid }
            : { 'X-Session-Id': sid, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
  }

  beforeAll(async () => {
    mailServer = createHttpServer((req, res) => {
      void (async () => {
        if (req.url === '/login') {
          loginHits += 1;
          res.writeHead(200, { 'Content-Type': 'text/html' }).end('<html>Login</html>');
          return;
        }
        if (destroyNextSocket) {
          destroyNextSocket = false;
          req.socket.destroy();
          return;
        }
        const status = nextMailStatus;
        nextMailStatus = 202;
        const raw = await text(req);
        if (status >= 300 && status < 400) {
          res.writeHead(status, { Location: `http://127.0.0.1:${mailPort}/login` }).end();
          return;
        }
        if (status >= 200 && status < 300) {
          const parsed = JSON.parse(raw) as Omit<ReceivedMail, 'method' | 'contentType'>;
          const received: ReceivedMail = {
            ...parsed,
            method: req.method,
            contentType: req.headers['content-type'],
          };
          if (holdNextDelivery) {
            const handler = holdNextDelivery;
            holdNextDelivery = null;
            await new Promise<void>((resolve) => {
              handler(resolve, received);
            });
          }
          inbox.push(received);
        }
        res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify({ status }));
      })();
    });
    mailServer.listen(0, '127.0.0.1');
    await once(mailServer, 'listening');
    const addr = mailServer.address();
    if (!addr || typeof addr === 'string') throw new Error('Mail server failed to bind');
    mailPort = addr.port;

    isolated = createIsolatedWranglerConfig();
    workerServer = await createViteServer({
      configFile: false,
      cacheDir: 'node_modules/.vite/integration-email',
      plugins: [
        cloudflare({
          viteEnvironment: { name: 'worker' },
          persistState: false,
          inspectorPort: false,
          config: {
            userConfigPath: isolated.userConfigPath,
            vars: { EMAIL_API_URL: `http://127.0.0.1:${mailPort}/send` },
          },
        }),
      ],
      server: { port: 0 },
    });
    await workerServer.listen();
    const localUrl = workerServer.resolvedUrls?.local[0];
    if (!localUrl) throw new Error('Configured integration server has no local URL');
    configuredBaseUrl = localUrl;
  });

  afterAll(async () => {
    await workerServer?.close();
    isolated?.cleanup();
    if (mailServer?.listening) {
      mailServer.close();
      await once(mailServer, 'close');
    }
  });

  it('sends a JSON POST with a 6-digit code, overwrites on 2xx resend, and preserves the saved code on 3xx redirect, 502 HTTP, or network failure', async () => {
    const api = configuredClient();
    await expectJson(await api('GET', '/api/practice/email/config'), 200, { configured: true });

    await expectJson(await api('POST', '/api/practice/email/send', { email: '  first@example.test  ' }), 200, {
      sent: true,
      email: 'first@example.test',
    });

    await expectJson(await api('POST', '/api/practice/email/send', { email: 'first@example.test' }), 200, {
      sent: true,
      email: 'first@example.test',
    });

    const delivered = inbox.filter((item) => item.to === 'first@example.test');
    expect(delivered).toHaveLength(2);
    const firstMail = delivered[0]!;
    const secondMail = delivered[1]!;
    expect(secondMail.method).toBe('POST');
    expect(secondMail.contentType).toBe('application/json');
    expect(secondMail.subject).toBe('Your verification code');
    expect(secondMail.code).toMatch(/^\d{6}$/);
    expect(secondMail.text).toBe(`Code: ${secondMail.code}`);

    if (firstMail.code !== secondMail.code) {
      await expectJson(
        await api('POST', '/api/practice/email/verify', { email: 'first@example.test', code: firstMail.code }),
        400,
        { error: 'Invalid verification code' },
      );
    }

    nextMailStatus = 302;
    await expectJson(await api('POST', '/api/practice/email/send', { email: 'first@example.test' }), 502, {
      error: 'Could not send verification code',
    });
    expect(loginHits).toBe(0);

    nextMailStatus = 500;
    await expectJson(await api('POST', '/api/practice/email/send', { email: 'first@example.test' }), 502, {
      error: 'Could not send verification code',
    });

    destroyNextSocket = true;
    await expectJson(await api('POST', '/api/practice/email/send', { email: 'first@example.test' }), 502, {
      error: 'Could not send verification code',
    });

    await expectJson(
      await api('POST', '/api/practice/email/verify', {
        email: '  first@example.test  ',
        code: `  ${secondMail.code}  `,
      }),
      200,
      { verified: true, email: 'first@example.test' },
    );

    await expectJson(
      await api('POST', '/api/practice/email/verify', { email: 'first@example.test', code: secondMail.code }),
      400,
      { error: 'Invalid verification code' },
    );
  });

  it('does not consume the saved code on empty inputs, recipient mismatch, wrong code, or cross-session attempt', async () => {
    const owner = configuredClient();
    const stranger = configuredClient();

    await expectJson(await owner('POST', '/api/practice/email/send', { email: 'owner@example.test' }), 200, {
      sent: true,
      email: 'owner@example.test',
    });
    const code = inbox.filter((item) => item.to === 'owner@example.test').at(-1)!.code;
    const wrongCode = code === '000000' ? '999999' : '000000';

    await expectJson(await owner('POST', '/api/practice/email/verify', { email: '   ', code }), 400, {
      error: 'Invalid verification code',
    });
    await expectJson(
      await owner('POST', '/api/practice/email/verify', { email: 'owner@example.test', code: '   ' }),
      400,
      { error: 'Invalid verification code' },
    );
    await expectJson(
      await owner('POST', '/api/practice/email/verify', { email: 'different@example.test', code }),
      400,
      { error: 'Invalid verification code' },
    );
    await expectJson(
      await owner('POST', '/api/practice/email/verify', { email: 'owner@example.test', code: wrongCode }),
      400,
      { error: 'Invalid verification code' },
    );
    await expectJson(
      await stranger('POST', '/api/practice/email/verify', { email: 'owner@example.test', code }),
      400,
      { error: 'Invalid verification code' },
    );

    await expectJson(
      await owner('POST', '/api/practice/email/verify', { email: 'owner@example.test', code }),
      200,
      { verified: true, email: 'owner@example.test' },
    );
  });

  it('clears saved code on POST /api/reset and discards in-flight pre-reset sends without overwriting post-reset codes', async () => {
    const api = configuredClient();
    await expectJson(await api('POST', '/api/practice/email/send', { email: 'reset-me@example.test' }), 200, {
      sent: true,
      email: 'reset-me@example.test',
    });
    const code = inbox.filter((item) => item.to === 'reset-me@example.test').at(-1)!.code;

    expect((await api('POST', '/api/reset')).status).toBe(204);

    await expectJson(
      await api('POST', '/api/practice/email/verify', { email: 'reset-me@example.test', code }),
      400,
      { error: 'Invalid verification code' },
    );

    let releaseFirstInFlight!: () => void;
    const firstInFlightCaptured = new Promise<ReceivedMail>((resolve) => {
      holdNextDelivery = (release, mail) => {
        releaseFirstInFlight = release;
        resolve(mail);
      };
    });

    const firstSendPromise = api('POST', '/api/practice/email/send', { email: 'inflight@example.test' });
    const firstHeldMail = await firstInFlightCaptured;

    expect((await api('POST', '/api/reset')).status).toBe(204);

    releaseFirstInFlight();
    await expectJson(await firstSendPromise, 200, { sent: true, email: 'inflight@example.test' });

    await expectJson(
      await api('POST', '/api/practice/email/verify', { email: 'inflight@example.test', code: firstHeldMail.code }),
      400,
      { error: 'Invalid verification code' },
    );

    let releaseStaleSend!: () => void;
    const staleCaptured = new Promise<ReceivedMail>((resolve) => {
      holdNextDelivery = (release, mail) => {
        releaseStaleSend = release;
        resolve(mail);
      };
    });

    const staleSendPromise = api('POST', '/api/practice/email/send', { email: 'fresh-after-reset@example.test' });
    const staleMail = await staleCaptured;

    expect((await api('POST', '/api/reset')).status).toBe(204);

    await expectJson(await api('POST', '/api/practice/email/send', { email: 'fresh-after-reset@example.test' }), 200, {
      sent: true,
      email: 'fresh-after-reset@example.test',
    });
    const freshCode = inbox.filter((item) => item.to === 'fresh-after-reset@example.test').at(-1)!.code;

    releaseStaleSend();
    await expectJson(await staleSendPromise, 200, { sent: true, email: 'fresh-after-reset@example.test' });

    if (staleMail.code !== freshCode) {
      await expectJson(
        await api('POST', '/api/practice/email/verify', {
          email: 'fresh-after-reset@example.test',
          code: staleMail.code,
        }),
        400,
        { error: 'Invalid verification code' },
      );
    }

    await expectJson(
      await api('POST', '/api/practice/email/verify', { email: 'fresh-after-reset@example.test', code: freshCode }),
      200,
      { verified: true, email: 'fresh-after-reset@example.test' },
    );
  });
});
