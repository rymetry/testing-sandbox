import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { cloudflare, type PluginConfig } from '@cloudflare/vite-plugin';
import react from '@vitejs/plugin-react';
import { bindings } from 'cf/config';
import { defineConfig, type Plugin } from 'vite';

const BUILD_OUTPUT_DIR = '.cloudflare/output';
const BUILT_WORKER_CONFIG_PATH = 'v1/workers/default/worker.config.json';
const STATE_DIR = '.cloudflare/state';

type CloudflareConfig = Parameters<NonNullable<PluginConfig['config']>>[0];
type WorkerEnv = NonNullable<CloudflareConfig['worker']['env']>;

function registerTempCleanup(dir: string): () => void {
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    process.off('exit', cleanup);
    rmSync(dir, { recursive: true, force: true });
  };
  process.once('exit', cleanup);
  return cleanup;
}

// EMAIL_API_URL はローカルでだけ渡す変数で、デプロイする設定と Build Output には入れない。
// plugin は .dev.vars や .env の値を、secret として宣言した変数にだけ渡す。
function withEmailApiUrl(env: WorkerEnv): WorkerEnv {
  const { EMAIL_API_URL: _, ...rest } = env;
  if (!Object.hasOwn(process.env, 'EMAIL_API_URL')) {
    return { ...rest, EMAIL_API_URL: bindings.secret() };
  }
  const emailApiUrl = process.env.EMAIL_API_URL?.trim();
  return emailApiUrl ? { ...rest, EMAIL_API_URL: bindings.text(emailApiUrl) } : rest;
}

// preview は Build Output に記録された設定だけを使い、plugin の config では差し替えられない。
function previewEmailApiUrlPlugin(cloudflareOptions: PluginConfig): Plugin {
  let cleanupPreviewRoot: (() => void) | undefined;
  return {
    name: 'preview-email-api-url',
    config(userConfig, env) {
      if (!env.isPreview) return undefined;
      const projectRoot = userConfig.root ? resolve(userConfig.root) : process.cwd();
      const buildOutputDir = resolve(projectRoot, BUILD_OUTPUT_DIR);
      if (!existsSync(resolve(buildOutputDir, BUILT_WORKER_CONFIG_PATH))) return undefined;

      const previewRoot = mkdtempSync(join(tmpdir(), 'testing-sandbox-preview-'));
      const cleanup = registerTempCleanup(previewRoot);
      try {
        const previewOutputDir = join(previewRoot, BUILD_OUTPUT_DIR);
        cpSync(buildOutputDir, previewOutputDir, { recursive: true });
        const workerConfigPath = join(previewOutputDir, BUILT_WORKER_CONFIG_PATH);
        const workerConfig = JSON.parse(readFileSync(workerConfigPath, 'utf8')) as { env?: WorkerEnv };
        writeFileSync(
          workerConfigPath,
          JSON.stringify({ ...workerConfig, env: withEmailApiUrl(workerConfig.env ?? {}) }),
          'utf8',
        );
        cloudflareOptions.persistState = { path: resolve(projectRoot, STATE_DIR) };
        cleanupPreviewRoot = cleanup;
        return { root: previewRoot, envDir: projectRoot, publicDir: false };
      } catch (error) {
        cleanup();
        throw error;
      }
    },
    configurePreviewServer(server) {
      const cleanup = cleanupPreviewRoot;
      if (!cleanup) return;
      return () => {
        const close = server.close.bind(server);
        server.close = async () => {
          try {
            await close();
          } finally {
            cleanup();
          }
        };
      };
    },
  };
}

export default defineConfig(({ command, isPreview }) => {
  const cloudflareOptions: PluginConfig = {
    viteEnvironment: { name: 'worker' },
    // inspector は既定で 9229 番から空きを探して開くため、同時に起動した別のサーバーと取り合って落ちる。E2E（e2e.config.ts）では開かない。
    inspectorPort: process.env.DISABLE_WORKER_INSPECTOR === '1' ? false : undefined,
    types: { generate: false },
    config:
      command === 'serve' && !isPreview
        ? ({ worker, ...rest }) => ({
            ...rest,
            worker: { ...worker, env: withEmailApiUrl(worker.env ?? {}) },
          })
        : undefined,
  };

  return {
    plugins: [react(), previewEmailApiUrlPlugin(cloudflareOptions), cloudflare(cloudflareOptions)],
    server: { port: 3000, strictPort: true },
    preview: { port: 3000, strictPort: true },
  };
});
