import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloudflare } from '@cloudflare/vite-plugin';
import { bindings } from 'cf/config';
import { createServer } from 'vite';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    baseUrl: string;
  }
}

const PROJECT_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const PROJECT_CONFIG_PATH = resolve(PROJECT_ROOT, 'cloudflare.config.ts');
const WORKER_ENTRY_PATH = resolve(PROJECT_ROOT, 'worker/index.ts');

export async function startIsolatedWorkerServer(options: {
  cacheDir: string;
  vars?: Record<string, string>;
}): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  // 一時 root で起動し、手元の .env・.dev.vars から切り離す。Worker の設定だけは実物の cloudflare.config.ts を読ませる。
  const root = mkdtempSync(join(tmpdir(), 'testing-sandbox-worker-'));
  const cleanup = () => rmSync(root, { recursive: true, force: true });
  try {
    writeFileSync(
      join(root, 'cloudflare.config.ts'),
      `export { default } from ${JSON.stringify(PROJECT_CONFIG_PATH)};\n`,
      'utf8',
    );
    const server = await createServer({
      configFile: false,
      root,
      publicDir: false,
      // 依存の事前バンドルのキャッシュを開発サーバーと分け、起動中の `npm run dev` のキャッシュを書き換えない。
      cacheDir: resolve(PROJECT_ROOT, options.cacheDir),
      // inspector は既定で 9229 番から空きを探して開くため、同時に起動した別のサーバーと取り合って落ちる。テストでは使わない。
      plugins: [
        cloudflare({
          viteEnvironment: { name: 'worker' },
          persistState: false,
          inspectorPort: false,
          types: { generate: false },
          config(loadedConfig) {
            const { worker } = loadedConfig;
            const vars = Object.fromEntries(
              Object.entries(options.vars ?? {}).map(([name, value]) => [name, bindings.text(value)]),
            );
            return {
              ...loadedConfig,
              worker: { ...worker, entrypoint: WORKER_ENTRY_PATH, env: { ...worker.env, ...vars } },
            };
          },
        }),
      ],
      server: {
        port: 0,
        watch: null,
        fs: { allow: [PROJECT_ROOT, root] },
      },
    });
    await server.listen();
    const baseUrl = server.resolvedUrls?.local[0];
    if (!baseUrl) {
      await server.close();
      throw new Error('The integration server has no local URL');
    }
    return {
      baseUrl,
      close: async () => {
        try {
          await server.close();
        } finally {
          cleanup();
        }
      },
    };
  } catch (error) {
    cleanup();
    throw error;
  }
}

/** `npm run dev` と同じ経路（workerd 上の Worker + Durable Objects SQLite）を空きポートで起動する。 */
export default async function setup(project: TestProject) {
  const started = await startIsolatedWorkerServer({ cacheDir: 'node_modules/.vite/integration' });
  project.provide('baseUrl', started.baseUrl);
  return started.close;
}
