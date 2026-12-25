#!/usr/bin/env node
// verify.mjs の up が起動するサーバー本体。単体では使わない。
// `npm run dev` と同じ vite.config.ts を空きポートで動かし、Worker の状態とメールの送信先だけをこの実行専用にする。
import { appendFileSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';

const [root, runDir] = process.argv.slice(2);

// .cloudflare/state を開発サーバーや別の検証と共有すると、起動時に SQLITE_BUSY で workerd が落ちる。
// vite.config.ts は保存先を外から受け取らないので、読み込まれる plugin の側で保存先だけを差し替える。
const PLUGIN = import.meta.resolve('@cloudflare/vite-plugin');
const WRAPPER = 'verify:cloudflare-plugin';
registerHooks({
  resolve(specifier, context, next) {
    const resolved = next(specifier, context);
    if (resolved.url !== PLUGIN || context.parentURL === WRAPPER) return resolved;
    return { url: WRAPPER, format: 'module', shortCircuit: true };
  },
  load(url, context, next) {
    if (url !== WRAPPER) return next(url, context);
    const source = `
      import { cloudflare as original } from ${JSON.stringify(PLUGIN)};
      export * from ${JSON.stringify(PLUGIN)};
      export const cloudflare = (options) =>
        original({ ...options, persistState: { path: ${JSON.stringify(join(runDir, 'state'))} } });`;
    return { format: 'module', source, shortCircuit: true };
  },
});

const mail = createHttpServer(async (request, response) => {
  appendFileSync(join(runDir, 'mail.jsonl'), `${JSON.stringify(JSON.parse(await text(request)))}\n`);
  response.writeHead(202).end();
});
await new Promise((resolve) => mail.listen(0, '127.0.0.1', resolve));

// EMAIL_API_URL を明示すると、vite.config.ts は .dev.vars や .env 系の値を Worker に渡さない。手元の設定にある実在の宛先へ送らないためにも必ず渡す。
process.env.EMAIL_API_URL = `http://127.0.0.1:${mail.address().port}/send`;
process.env.DISABLE_WORKER_INSPECTOR = '1';

const { createServer } = await import('vite');
const server = await createServer({
  root,
  configFile: join(root, 'vite.config.ts'),
  // 事前バンドルのキャッシュも、開発サーバーや同時に動く別の run と取り合わない場所に置く。
  cacheDir: join(runDir, 'state/vite-cache'),
  clearScreen: false,
  server: {
    host: '127.0.0.1',
    port: 0,
    forwardConsole: { unhandledErrors: true, logLevels: ['error', 'warn'] },
  },
  plugins: [
    {
      name: 'verify-identity-and-request-log',
      enforce: 'pre',
      configureServer({ middlewares }) {
        middlewares.use((request, response, next) => {
          if (request.url === '/__verify') {
            response.setHeader('Content-Type', 'application/json');
            response.end(JSON.stringify({ root, runDir, pid: process.pid }));
            return;
          }
          if (/^\/(api\/|health)/.test(request.url ?? '')) {
            response.on('finish', () => {
              const line = `${new Date().toISOString()} ${request.method} ${request.url} ${response.statusCode}\n`;
              appendFileSync(join(runDir, 'requests.log'), line);
            });
          }
          next();
        });
      },
    },
  ],
});
await server.listen();
const { port } = server.httpServer.address();
writeFileSync(join(runDir, 'run.json'), JSON.stringify({ url: `http://127.0.0.1:${port}`, pid: process.pid }));
