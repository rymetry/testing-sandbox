import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { text } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { client, expectJson } from './client';
import { startIsolatedWorkerServer } from './global-setup';

const PROJECT_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const VITE_CONFIG_PATH = resolve(PROJECT_ROOT, 'vite.config.ts');

async function startPreviewProcess(
  root: string,
  envOverrides: Record<string, string | undefined>,
): Promise<{ url: string; close: () => Promise<void> }> {
  const childEnv: NodeJS.ProcessEnv = { ...process.env, DISABLE_WORKER_INSPECTOR: '1' };
  for (const [key, value] of Object.entries(envOverrides)) {
    if (value === undefined) delete childEnv[key];
    else childEnv[key] = value;
  }
  const script = [
    'import { preview } from "vite";',
    `const server = await preview({ configFile: ${JSON.stringify(VITE_CONFIG_PATH)}, root: ${JSON.stringify(root)}, preview: { host: "127.0.0.1", port: 0, strictPort: false } });`,
    'process.stdout.write(`PREVIEW_URL=${server.resolvedUrls?.local[0] ?? ""}\\n`);',
    'process.stdin.resume();',
    'process.stdin.once("end", async () => { await server.close(); process.exit(0); });',
  ].join('\n');

  const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
    cwd: PROJECT_ROOT,
    env: childEnv,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => {
    stderr += chunk;
  });

  const rl = createInterface({ input: child.stdout });
  const url = await new Promise<string>((resolveUrl, rejectUrl) => {
    const onExit = (code: number | null) => {
      rejectUrl(new Error(`Preview process exited early (${code}): ${stderr}`));
    };
    child.once('exit', onExit);
    rl.on('line', (line) => {
      if (line.startsWith('PREVIEW_URL=')) {
        child.off('exit', onExit);
        rl.close();
        resolveUrl(line.slice('PREVIEW_URL='.length));
      }
    });
  });

  return {
    url,
    close: async () => {
      if (child.exitCode !== null) return;
      child.stdin.end();
      await once(child, 'exit');
    },
  };
}

async function startMailStub(): Promise<{
  port: number;
  received: string[];
  close: () => Promise<void>;
}> {
  const received: string[] = [];
  const server = createHttpServer((req, res) => {
    void (async () => {
      received.push(await text(req));
      res.writeHead(202, { 'Content-Type': 'application/json' }).end('{"accepted":true}');
    })();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('Mail stub failed to bind');
  }
  return {
    port: address.port,
    received,
    close: async () => {
      if (server.listening) {
        server.close();
        await once(server, 'close');
      }
    },
  };
}

function restoreEnvVar(key: string, previous: string | undefined): void {
  if (previous === undefined) delete process.env[key];
  else process.env[key] = previous;
}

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

  it(
    'isolates unconfigured integration Workers from .env.local Wrangler overrides, .dev.vars, and process.env',
    { timeout: 20_000 },
    async () => {
      const originalCwd = process.cwd();
      const prevWranglerPath = process.env.CLOUDFLARE_VITE_WRANGLER_CONFIG_PATH;
      const prevIncludeEnv = process.env.CLOUDFLARE_INCLUDE_PROCESS_ENV;
      const prevEmailUrl = process.env.EMAIL_API_URL;

      const fakeCwd = mkdtempSync(join(tmpdir(), 'testing-sandbox-cwd-'));
      const workerEntryPath = resolve(PROJECT_ROOT, 'worker/index.ts').replaceAll('\\', '/');
      const rogueWranglerJson = JSON.stringify({
        name: 'testing-sandbox',
        main: workerEntryPath,
        compatibility_date: '2026-10-29',
        durable_objects: { bindings: [{ name: 'SESSIONS', class_name: 'SessionDO' }] },
        migrations: [{ tag: 'v3', new_sqlite_classes: ['SessionDO'] }],
        vars: { EMAIL_API_URL: 'http://127.0.0.1:1/rogue' },
      });

      try {
        writeFileSync(join(fakeCwd, 'rogue-wrangler.json'), rogueWranglerJson, 'utf8');
        writeFileSync(
          join(fakeCwd, '.env.local'),
          'CLOUDFLARE_VITE_WRANGLER_CONFIG_PATH=./rogue-wrangler.json\nCLOUDFLARE_INCLUDE_PROCESS_ENV=true\n',
          'utf8',
        );
        writeFileSync(
          join(fakeCwd, '.dev.vars'),
          "EMAIL_API_URL='http://127.0.0.1:1/from-dev-vars'\n",
          'utf8',
        );

        delete process.env.CLOUDFLARE_VITE_WRANGLER_CONFIG_PATH;
        delete process.env.CLOUDFLARE_INCLUDE_PROCESS_ENV;
        process.env.EMAIL_API_URL = 'http://127.0.0.1:1/from-process-env';
        process.chdir(fakeCwd);

        const isolatedFromDotEnvLocal = await startIsolatedWorkerServer({
          cacheDir: join(fakeCwd, 'vite-cache-1'),
        });
        try {
          expect(process.env.CLOUDFLARE_VITE_WRANGLER_CONFIG_PATH).toBeUndefined();
          await expectJson(
            await fetch(new URL('/api/practice/email/config', isolatedFromDotEnvLocal.baseUrl)),
            200,
            { configured: false },
          );
        } finally {
          await isolatedFromDotEnvLocal.close();
        }

        process.env.CLOUDFLARE_VITE_WRANGLER_CONFIG_PATH = join(fakeCwd, 'rogue-wrangler.json');
        process.env.CLOUDFLARE_INCLUDE_PROCESS_ENV = 'true';
        const isolatedFromProcessEnv = await startIsolatedWorkerServer({
          cacheDir: join(fakeCwd, 'vite-cache-2'),
        });
        try {
          await expectJson(
            await fetch(new URL('/api/practice/email/config', isolatedFromProcessEnv.baseUrl)),
            200,
            { configured: false },
          );
        } finally {
          await isolatedFromProcessEnv.close();
        }

        const configuredStub = await startMailStub();
        const isolatedConfigured = await startIsolatedWorkerServer({
          cacheDir: join(fakeCwd, 'vite-cache-3'),
          vars: { EMAIL_API_URL: `http://127.0.0.1:${configuredStub.port}/configured` },
        });
        try {
          await expectJson(
            await fetch(new URL('/api/practice/email/config', isolatedConfigured.baseUrl)),
            200,
            { configured: true },
          );
          await expectJson(
            await fetch(new URL('/api/practice/email/send', isolatedConfigured.baseUrl), {
              method: 'POST',
              headers: {
                'X-Session-Id': crypto.randomUUID(),
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({ email: 'isolated-configured@example.test' }),
            }),
            200,
            { sent: true, email: 'isolated-configured@example.test' },
          );
          expect(configuredStub.received).toHaveLength(1);
        } finally {
          await isolatedConfigured.close();
          await configuredStub.close();
        }
      } finally {
        process.chdir(originalCwd);
        restoreEnvVar('CLOUDFLARE_VITE_WRANGLER_CONFIG_PATH', prevWranglerPath);
        restoreEnvVar('CLOUDFLARE_INCLUDE_PROCESS_ENV', prevIncludeEnv);
        restoreEnvVar('EMAIL_API_URL', prevEmailUrl);
        rmSync(fakeCwd, { recursive: true, force: true });
      }
    },
  );

  it(
    'honors CLOUDFLARE_VITE_WRANGLER_CONFIG_PATH during vite build without baking EMAIL_API_URL into built wrangler.json',
    { timeout: 20_000 },
    async () => {
      const buildRoot = mkdtempSync(join(tmpdir(), 'testing-sandbox-build-fixture-'));
      try {
        symlinkSync(resolve(PROJECT_ROOT, 'node_modules'), join(buildRoot, 'node_modules'), 'junction');
        mkdirSync(join(buildRoot, 'worker'), { recursive: true });
        writeFileSync(join(buildRoot, 'index.html'), '<!doctype html><title>alt</title>', 'utf8');
        writeFileSync(
          join(buildRoot, 'worker/index.ts'),
          'export default { fetch() { return new Response("ok"); } };\n',
          'utf8',
        );
        writeFileSync(
          join(buildRoot, 'wrangler.jsonc'),
          JSON.stringify({
            name: 'testing-sandbox',
            main: './worker/index.ts',
            compatibility_date: '2026-10-29',
            assets: { not_found_handling: 'single-page-application', binding: 'ASSETS' },
          }),
          'utf8',
        );
        writeFileSync(
          join(buildRoot, 'alternate-wrangler.json'),
          JSON.stringify({
            name: 'review-alternate',
            main: './worker/index.ts',
            compatibility_date: '2026-10-29',
            assets: { not_found_handling: 'single-page-application', binding: 'ASSETS' },
            vars: { STAGE: 'review' },
          }),
          'utf8',
        );

        const script = [
          'import { createBuilder } from "vite";',
          `const builder = await createBuilder({ configFile: ${JSON.stringify(VITE_CONFIG_PATH)}, root: ${JSON.stringify(buildRoot)}, logLevel: "silent" });`,
          'await builder.buildApp();',
        ].join('\n');
        const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
          cwd: PROJECT_ROOT,
          env: {
            ...process.env,
            CLOUDFLARE_VITE_WRANGLER_CONFIG_PATH: './alternate-wrangler.json',
            EMAIL_API_URL: 'http://127.0.0.1:9999/do-not-bake',
          },
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        let stderr = '';
        child.stderr.setEncoding('utf8');
        child.stderr.on('data', (chunk: string) => {
          stderr += chunk;
        });
        const [exitCode] = (await once(child, 'exit')) as [number | null];
        expect(exitCode, stderr).toBe(0);

        const builtWrangler = JSON.parse(
          readFileSync(join(buildRoot, 'dist/worker/wrangler.json'), 'utf8'),
        ) as { name: string; vars: Record<string, unknown> };
        expect(builtWrangler.name).toBe('review-alternate');
        expect(builtWrangler.vars).toEqual({ STAGE: 'review' });
      } finally {
        rmSync(buildRoot, { recursive: true, force: true });
      }
    },
  );

  it(
    'prioritizes explicit startup EMAIL_API_URL over local .dev.vars in vite dev while preserving local .dev.vars when omitted',
    { timeout: 30_000 },
    async () => {
      const prevWranglerPath = process.env.CLOUDFLARE_VITE_WRANGLER_CONFIG_PATH;
      const prevEmailUrl = process.env.EMAIL_API_URL;
      const prevDisableInspector = process.env.DISABLE_WORKER_INSPECTOR;
      const prevTmpDir = process.env.TMPDIR;
      const prevTmp = process.env.TMP;
      const prevTemp = process.env.TEMP;

      const systemTmpDir = tmpdir();
      const devRoot = mkdtempSync(join(systemTmpDir, 'testing-sandbox-dev-fixture-'));
      const devTmpDir = mkdtempSync(join(systemTmpDir, 'tsb-d-'));
      const mailStub = await startMailStub();
      const workerEntryPath = resolve(PROJECT_ROOT, 'worker/index.ts').replaceAll('\\', '/');

      try {
        const canonicalWrangler = readFileSync(resolve(PROJECT_ROOT, 'wrangler.jsonc'), 'utf8').replace(
          './worker/index.ts',
          workerEntryPath,
        );
        symlinkSync(resolve(PROJECT_ROOT, 'node_modules'), join(devRoot, 'node_modules'), 'junction');
        writeFileSync(join(devRoot, 'wrangler.jsonc'), canonicalWrangler, 'utf8');

        delete process.env.CLOUDFLARE_VITE_WRANGLER_CONFIG_PATH;
        process.env.DISABLE_WORKER_INSPECTOR = '1';
        process.env.TMPDIR = devTmpDir;
        process.env.TMP = devTmpDir;
        process.env.TEMP = devTmpDir;
        process.env.EMAIL_API_URL = `http://127.0.0.1:${mailStub.port}/dev-explicit`;

        const listDevTempDirs = () =>
          readdirSync(devTmpDir).filter((name) => name.startsWith('testing-sandbox-dev-'));

        for (const [index, localDevVars] of [
          'EMAIL_API_URL=""\n',
          "EMAIL_API_URL='http://127.0.0.1:1/stale'\n",
        ].entries()) {
          writeFileSync(join(devRoot, '.dev.vars'), localDevVars, 'utf8');
          const countBefore = mailStub.received.length;
          const devServer = await createServer({
            configFile: VITE_CONFIG_PATH,
            root: devRoot,
            publicDir: false,
            cacheDir: join(devRoot, `.vite-dev-${index}`),
            server: {
              host: '127.0.0.1',
              port: 0,
              strictPort: false,
              watch: null,
              fs: { allow: [PROJECT_ROOT, devRoot] },
            },
          });
          try {
            await devServer.listen();
            expect(listDevTempDirs()).toHaveLength(1);
            const devUrl = devServer.resolvedUrls?.local[0];
            expect(devUrl).toBeTruthy();
            await expectJson(await fetch(new URL('/api/practice/email/config', devUrl)), 200, {
              configured: true,
            });
            await expectJson(
              await fetch(new URL('/api/practice/email/send', devUrl), {
                method: 'POST',
                headers: {
                  'X-Session-Id': crypto.randomUUID(),
                  'Content-Type': 'application/json',
                },
                body: JSON.stringify({ email: `dev-${index}@example.test` }),
              }),
              200,
              { sent: true, email: `dev-${index}@example.test` },
            );
            expect(mailStub.received).toHaveLength(countBefore + 1);
            expect(JSON.parse(mailStub.received.at(-1)!)).toMatchObject({
              to: `dev-${index}@example.test`,
            });
          } finally {
            await devServer.close();
          }
          expect(listDevTempDirs()).toEqual([]);
        }

        writeFileSync(
          join(devRoot, '.dev.vars'),
          `EMAIL_API_URL='http://127.0.0.1:${mailStub.port}/from-local-dev-vars'\n`,
          'utf8',
        );
        process.env.EMAIL_API_URL = '';
        const explicitlyEmptyDevServer = await createServer({
          configFile: VITE_CONFIG_PATH,
          root: devRoot,
          publicDir: false,
          cacheDir: join(devRoot, '.vite-dev-empty'),
          server: {
            host: '127.0.0.1',
            port: 0,
            strictPort: false,
            watch: null,
            fs: { allow: [PROJECT_ROOT, devRoot] },
          },
        });
        try {
          await explicitlyEmptyDevServer.listen();
          expect(listDevTempDirs()).toHaveLength(1);
          const emptyUrl = explicitlyEmptyDevServer.resolvedUrls?.local[0];
          await expectJson(await fetch(new URL('/api/practice/email/config', emptyUrl)), 200, {
            configured: false,
          });
        } finally {
          await explicitlyEmptyDevServer.close();
        }
        expect(listDevTempDirs()).toEqual([]);

        delete process.env.EMAIL_API_URL;
        const countBeforeLocal = mailStub.received.length;
        const defaultDevServer = await createServer({
          configFile: VITE_CONFIG_PATH,
          root: devRoot,
          publicDir: false,
          cacheDir: join(devRoot, '.vite-dev-default'),
          server: {
            host: '127.0.0.1',
            port: 0,
            strictPort: false,
            watch: null,
            fs: { allow: [PROJECT_ROOT, devRoot] },
          },
        });
        try {
          await defaultDevServer.listen();
          expect(listDevTempDirs()).toEqual([]);
          const defaultUrl = defaultDevServer.resolvedUrls?.local[0];
          await expectJson(await fetch(new URL('/api/practice/email/config', defaultUrl)), 200, {
            configured: true,
          });
          await expectJson(
            await fetch(new URL('/api/practice/email/send', defaultUrl), {
              method: 'POST',
              headers: {
                'X-Session-Id': crypto.randomUUID(),
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({ email: 'dev-local@example.test' }),
            }),
            200,
            { sent: true, email: 'dev-local@example.test' },
          );
          expect(mailStub.received).toHaveLength(countBeforeLocal + 1);
          expect(JSON.parse(mailStub.received.at(-1)!)).toMatchObject({
            to: 'dev-local@example.test',
          });
        } finally {
          await defaultDevServer.close();
        }
      } finally {
        restoreEnvVar('CLOUDFLARE_VITE_WRANGLER_CONFIG_PATH', prevWranglerPath);
        restoreEnvVar('EMAIL_API_URL', prevEmailUrl);
        restoreEnvVar('DISABLE_WORKER_INSPECTOR', prevDisableInspector);
        restoreEnvVar('TMPDIR', prevTmpDir);
        restoreEnvVar('TMP', prevTmp);
        restoreEnvVar('TEMP', prevTemp);
        await mailStub.close();
        rmSync(devTmpDir, { recursive: true, force: true });
        rmSync(devRoot, { recursive: true, force: true });
      }
    },
  );

  it(
    'keeps concurrent vite preview runs independent and preserves Durable Object state in .wrangler/state across restarts',
    { timeout: 30_000 },
    async () => {
      const systemTmpDir = tmpdir();
      const previewRoot = mkdtempSync(join(systemTmpDir, 'testing-sandbox-preview-fixture-'));
      const previewTmpDir = mkdtempSync(join(systemTmpDir, 'tsb-p-'));
      const mailA = await startMailStub();
      const mailB = await startMailStub();

      const listPreviewTempDirs = () =>
        readdirSync(previewTmpDir).filter((name) => name.startsWith('testing-sandbox-preview-'));

      try {
        const previewClientDir = join(previewRoot, 'dist/client');
        const previewWorkerDir = join(previewRoot, 'dist/worker');
        const previewDeployDir = join(previewRoot, '.wrangler/deploy');
        mkdirSync(previewClientDir, { recursive: true });
        mkdirSync(previewWorkerDir, { recursive: true });
        mkdirSync(previewDeployDir, { recursive: true });

        writeFileSync(join(previewClientDir, 'index.html'), '<!doctype html><title>ok</title>', 'utf8');
        writeFileSync(
          join(previewWorkerDir, 'index.js'),
          [
            'import { DurableObject } from "cloudflare:workers";',
            'export class SessionDO extends DurableObject {',
            '  constructor(ctx, env) {',
            '    super(ctx, env);',
            '    this.ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS todos (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL)");',
            '  }',
            '  async fetch(request) {',
            '    if (request.method === "POST") {',
            '      const { title } = await request.json();',
            '      this.ctx.storage.sql.exec("INSERT INTO todos (title) VALUES (?)", title);',
            '    }',
            '    return Response.json(this.ctx.storage.sql.exec("SELECT id, title FROM todos ORDER BY id").toArray());',
            '  }',
            '}',
            'export default {',
            '  async fetch(request, env) {',
            '    const url = new URL(request.url);',
            '    if (url.pathname === "/api/env-keys") return Response.json(Object.keys(env).sort());',
            '    if (url.pathname === "/api/todos") {',
            '      const sid = request.headers.get("X-Session-Id") ?? "default";',
            '      return env.SESSIONS.get(env.SESSIONS.idFromName(sid)).fetch(request);',
            '    }',
            '    if (url.pathname === "/api/practice/email/send") {',
            '      try {',
            '        const res = await fetch(env.EMAIL_API_URL, { method: "POST", body: await request.text() });',
            '        return Response.json({ sent: res.ok }, { status: res.ok ? 200 : 502 });',
            '      } catch {',
            '        return Response.json({ sent: false }, { status: 502 });',
            '      }',
            '    }',
            '    return new Response("not found", { status: 404 });',
            '  },',
            '};',
          ].join('\n'),
          'utf8',
        );
        writeFileSync(
          join(previewWorkerDir, 'wrangler.json'),
          JSON.stringify({
            name: 'testing-sandbox',
            compatibility_date: '2026-10-29',
            main: 'index.js',
            no_bundle: true,
            rules: [{ type: 'ESModule', globs: ['**/*.js', '**/*.mjs'] }],
            assets: {
              not_found_handling: 'single-page-application',
              binding: 'ASSETS',
              run_worker_first: ['/api/*'],
              directory: '../client',
            },
            durable_objects: { bindings: [{ name: 'SESSIONS', class_name: 'SessionDO' }] },
            migrations: [{ tag: 'v3', new_sqlite_classes: ['SessionDO'] }],
            vars: { STAGE: 'preview' },
          }),
          'utf8',
        );
        const sharedDevVarsPath = join(previewWorkerDir, '.dev.vars');
        const originalSharedDevVars = "EMAIL_API_URL='http://127.0.0.1:1/original'\nLOCAL_ONLY='keep'\n";
        writeFileSync(sharedDevVarsPath, originalSharedDevVars, 'utf8');
        writeFileSync(
          join(previewDeployDir, 'config.json'),
          JSON.stringify({ configPath: '../../dist/worker/wrangler.json', auxiliaryWorkers: [] }),
          'utf8',
        );

        const previewA = await startPreviewProcess(previewRoot, {
          TMPDIR: previewTmpDir,
          TMP: previewTmpDir,
          TEMP: previewTmpDir,
          CLOUDFLARE_INCLUDE_PROCESS_ENV: 'true',
          UNRELATED_SECRET_FOR_TEST: 'must-not-leak',
          EMAIL_API_URL: `http://127.0.0.1:${mailA.port}/preview-a`,
        });
        const previewB = await startPreviewProcess(previewRoot, {
          TMPDIR: previewTmpDir,
          TMP: previewTmpDir,
          TEMP: previewTmpDir,
          CLOUDFLARE_INCLUDE_PROCESS_ENV: 'true',
          UNRELATED_SECRET_FOR_TEST: 'must-not-leak',
          EMAIL_API_URL: `http://127.0.0.1:${mailB.port}/preview-b`,
        });

        try {
          expect(listPreviewTempDirs()).toHaveLength(2);
          expect(readFileSync(sharedDevVarsPath, 'utf8')).toBe(originalSharedDevVars);
          expect(previewA.url).toBeTruthy();
          expect(previewB.url).toBeTruthy();

          await expectJson(await fetch(new URL('/api/env-keys', previewA.url)), 200, [
            'ASSETS',
            'EMAIL_API_URL',
            'SESSIONS',
            'STAGE',
          ]);
          await expectJson(await fetch(new URL('/api/env-keys', previewB.url)), 200, [
            'ASSETS',
            'EMAIL_API_URL',
            'SESSIONS',
            'STAGE',
          ]);

          await expectJson(
            await fetch(new URL('/api/todos', previewA.url), {
              method: 'POST',
              headers: {
                'X-Session-Id': 'persist-session',
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({ title: 'Keep across preview restart' }),
            }),
            200,
            [{ id: 1, title: 'Keep across preview restart' }],
          );

          await expectJson(
            await fetch(new URL('/api/practice/email/send', previewA.url), {
              method: 'POST',
              body: 'for-a',
            }),
            200,
            { sent: true },
          );
          expect(mailA.received).toEqual(['for-a']);
          expect(mailB.received).toEqual([]);

          await expectJson(
            await fetch(new URL('/api/practice/email/send', previewB.url), {
              method: 'POST',
              body: 'for-b',
            }),
            200,
            { sent: true },
          );
          expect(mailA.received).toEqual(['for-a']);
          expect(mailB.received).toEqual(['for-b']);

          await previewA.close();
          expect(listPreviewTempDirs()).toHaveLength(1);
          await expectJson(
            await fetch(new URL('/api/practice/email/send', previewB.url), {
              method: 'POST',
              body: 'for-b-after-a-closed',
            }),
            200,
            { sent: true },
          );
          expect(mailA.received).toEqual(['for-a']);
          expect(mailB.received).toEqual(['for-b', 'for-b-after-a-closed']);
        } finally {
          await previewA.close();
          await previewB.close();
        }

        expect(listPreviewTempDirs()).toEqual([]);
        expect(readFileSync(sharedDevVarsPath, 'utf8')).toBe(originalSharedDevVars);

        const previewRestartedWithEmail = await startPreviewProcess(previewRoot, {
          TMPDIR: previewTmpDir,
          TMP: previewTmpDir,
          TEMP: previewTmpDir,
          EMAIL_API_URL: `http://127.0.0.1:${mailB.port}/preview-restarted`,
        });
        try {
          await expectJson(
            await fetch(new URL('/api/todos', previewRestartedWithEmail.url), {
              headers: { 'X-Session-Id': 'persist-session' },
            }),
            200,
            [{ id: 1, title: 'Keep across preview restart' }],
          );
        } finally {
          await previewRestartedWithEmail.close();
        }
        expect(listPreviewTempDirs()).toEqual([]);

        const previewDefault = await startPreviewProcess(previewRoot, {
          TMPDIR: previewTmpDir,
          TMP: previewTmpDir,
          TEMP: previewTmpDir,
          EMAIL_API_URL: undefined,
          CLOUDFLARE_INCLUDE_PROCESS_ENV: undefined,
        });
        try {
          expect(listPreviewTempDirs()).toEqual([]);
          await expectJson(
            await fetch(new URL('/api/todos', previewDefault.url), {
              headers: { 'X-Session-Id': 'persist-session' },
            }),
            200,
            [{ id: 1, title: 'Keep across preview restart' }],
          );
          await expectJson(
            await fetch(new URL('/api/practice/email/send', previewDefault.url), {
              method: 'POST',
              body: 'for-original',
            }),
            502,
            { sent: false },
          );
          expect(mailA.received).toEqual(['for-a']);
          expect(mailB.received).toEqual(['for-b', 'for-b-after-a-closed']);
        } finally {
          await previewDefault.close();
        }
      } finally {
        await mailA.close();
        await mailB.close();
        rmSync(previewTmpDir, { recursive: true, force: true });
        rmSync(previewRoot, { recursive: true, force: true });
      }
    },
  );
});

describe('practice email endpoints (configured EMAIL_API_URL Worker)', () => {
  let mailServer: HttpServer;
  let closeWorkerServer: (() => Promise<void>) | undefined;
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

    const started = await startIsolatedWorkerServer({
      cacheDir: 'node_modules/.vite/integration-email',
      vars: { EMAIL_API_URL: `http://127.0.0.1:${mailPort}/send` },
    });
    configuredBaseUrl = started.baseUrl;
    closeWorkerServer = started.close;
  });

  afterAll(async () => {
    await closeWorkerServer?.();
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
