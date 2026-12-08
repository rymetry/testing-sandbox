import { cloudflare } from '@cloudflare/vite-plugin';
import { createServer } from 'vite';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    baseUrl: string;
  }
}

/** `npm run dev` と同じ経路（workerd 上の Worker + Durable Objects SQLite）を空きポートで起動する。 */
export default async function setup(project: TestProject) {
  const emailApiUrl = process.env.EMAIL_API_URL?.trim() || undefined;
  const server = await createServer({
    // vite.config.ts は 3000 番固定で、その cloudflare plugin は開発用のデータ（.wrangler/state）を読み書きするので使わない。
    configFile: false,
    // 依存の事前バンドルのキャッシュを開発サーバーと分け、起動中の `npm run dev` のキャッシュを書き換えない。
    cacheDir: 'node_modules/.vite/integration',
    // inspector は既定で 9229 番から空きを探して開くため、同時に起動した別のサーバーと取り合って落ちる。テストでは使わない。
    plugins: [
      cloudflare({
        viteEnvironment: { name: 'worker' },
        persistState: false,
        inspectorPort: false,
        config: emailApiUrl ? { vars: { EMAIL_API_URL: emailApiUrl } } : undefined,
      }),
    ],
    server: { port: 0 },
  });
  await server.listen();
  const baseUrl = server.resolvedUrls?.local[0];
  if (!baseUrl) throw new Error('The integration server has no local URL');
  project.provide('baseUrl', baseUrl);
  return () => server.close();
}
