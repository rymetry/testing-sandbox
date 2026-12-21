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

// preview は Build Output に記録された設定だけを使い、plugin の config では差し替えられない。
// 起動時に指定された EMAIL_API_URL は、成果物を書き換えずに、起動ごとの写しへ足して渡す。
function previewEmailApiUrlPlugin(cloudflareOptions: PluginConfig): Plugin {
  let cleanupPreviewRoot: (() => void) | undefined;
  return {
    name: 'preview-email-api-url',
    config(userConfig, env) {
      if (!env.isPreview || !Object.hasOwn(process.env, 'EMAIL_API_URL')) return undefined;
      const projectRoot = userConfig.root ? resolve(userConfig.root) : process.cwd();
      const buildOutputDir = resolve(projectRoot, BUILD_OUTPUT_DIR);
      if (!existsSync(resolve(buildOutputDir, BUILT_WORKER_CONFIG_PATH))) return undefined;

      const emailApiUrl = process.env.EMAIL_API_URL?.trim() || undefined;
      const previewRoot = mkdtempSync(join(tmpdir(), 'testing-sandbox-preview-'));
      const cleanup = registerTempCleanup(previewRoot);
      try {
        const previewOutputDir = join(previewRoot, BUILD_OUTPUT_DIR);
        cpSync(buildOutputDir, previewOutputDir, { recursive: true });
        const workerConfigPath = join(previewOutputDir, BUILT_WORKER_CONFIG_PATH);
        const workerConfig = JSON.parse(readFileSync(workerConfigPath, 'utf8')) as Record<
          string,
          unknown
        > & { env?: Record<string, unknown> };
        const nextEnv: Record<string, unknown> = { ...workerConfig.env };
        if (emailApiUrl) nextEnv.EMAIL_API_URL = bindings.text(emailApiUrl);
        else delete nextEnv.EMAIL_API_URL;
        writeFileSync(workerConfigPath, JSON.stringify({ ...workerConfig, env: nextEnv }), 'utf8');
        cloudflareOptions.persistState = { path: resolve(projectRoot, STATE_DIR) };
        cleanupPreviewRoot = cleanup;
        return { root: previewRoot, publicDir: false };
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
  const isDev = command === 'serve' && !isPreview;
  const hasExplicitEmailApiUrl = Object.hasOwn(process.env, 'EMAIL_API_URL');
  const emailApiUrl = process.env.EMAIL_API_URL?.trim() || undefined;

  const cloudflareOptions: PluginConfig = {
    viteEnvironment: { name: 'worker' },
    // inspector は既定で 9229 番から空きを探して開くため、同時に起動した別のサーバーと取り合って落ちる。E2E（e2e.config.ts）では開かない。
    inspectorPort: process.env.DISABLE_WORKER_INSPECTOR === '1' ? false : undefined,
    // Worker の型は worker/env.d.ts と @cloudflare/workers-types で持つ。
    types: { generate: false },
    // EMAIL_API_URL はローカルでだけ渡す変数で、デプロイする設定（cloudflare.config.ts）と Build Output には入れない。
    // 起動時の指定は .dev.vars より優先する。指定がなければ secret として宣言し、.dev.vars の値を受け取る。
    config: isDev
      ? (loadedConfig) => {
          const env = { ...loadedConfig.worker.env };
          if (!hasExplicitEmailApiUrl) env.EMAIL_API_URL = bindings.secret();
          else if (emailApiUrl) env.EMAIL_API_URL = bindings.text(emailApiUrl);
          else delete env.EMAIL_API_URL;
          return { ...loadedConfig, worker: { ...loadedConfig.worker, env } };
        }
      : undefined,
  };

  return {
    plugins: [react(), previewEmailApiUrlPlugin(cloudflareOptions), cloudflare(cloudflareOptions)],
    server: { port: 3000, strictPort: true },
    preview: { port: 3000, strictPort: true },
  };
});
