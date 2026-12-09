import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cloudflare } from '@cloudflare/vite-plugin';
import { createServer } from 'vite';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    baseUrl: string;
  }
}

/** 空の .dev.vars を持つ一時ディレクトリを userConfigPath に指定し、プロジェクト直下の .dev.vars や .env を読ませない。 */
export function createIsolatedWranglerConfig(): { userConfigPath: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'testing-sandbox-wrangler-'));
  writeFileSync(join(dir, '.dev.vars'), '', 'utf8');
  return {
    userConfigPath: join(dir, 'wrangler.jsonc'),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

export async function startIsolatedWorkerServer(options: {
  cacheDir: string;
  vars?: Record<string, string>;
}): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const isolated = createIsolatedWranglerConfig();
  try {
    const server = await createServer({
      configFile: false,
      // 依存の事前バンドルのキャッシュを開発サーバーと分け、起動中の `npm run dev` のキャッシュを書き換えない。
      cacheDir: options.cacheDir,
      // inspector は既定で 9229 番から空きを探して開くため、同時に起動した別のサーバーと取り合って落ちる。テストでは使わない。
      plugins: [
        cloudflare({
          viteEnvironment: { name: 'worker' },
          persistState: false,
          inspectorPort: false,
          config: {
            userConfigPath: isolated.userConfigPath,
            ...(options.vars ? { vars: options.vars } : {}),
          },
        }),
      ],
      server: { port: 0 },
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
          isolated.cleanup();
        }
      },
    };
  } catch (error) {
    isolated.cleanup();
    throw error;
  }
}

/** `npm run dev` と同じ経路（workerd 上の Worker + Durable Objects SQLite）を空きポートで起動する。 */
export default async function setup(project: TestProject) {
  const started = await startIsolatedWorkerServer({ cacheDir: 'node_modules/.vite/integration' });
  project.provide('baseUrl', started.baseUrl);
  return started.close;
}
