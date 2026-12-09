import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { cloudflare } from '@cloudflare/vite-plugin';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

type CloudflarePluginOptions = NonNullable<Parameters<typeof cloudflare>[0]>;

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

function createEmptyDevVarsDir(prefix: string): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  writeFileSync(join(dir, '.dev.vars'), '', 'utf8');
  return { dir, cleanup: registerTempCleanup(dir) };
}

function previewEmailApiUrlPlugin(cloudflareOptions: CloudflarePluginOptions): Plugin {
  let cleanupPreviewRoot: (() => void) | undefined;
  return {
    name: 'preview-email-api-url',
    config(userConfig, env) {
      if (!env.isPreview || !Object.hasOwn(process.env, 'EMAIL_API_URL')) return undefined;
      const projectRoot = userConfig.root ? resolve(userConfig.root) : process.cwd();
      const deployConfigPath = resolve(projectRoot, '.wrangler/deploy/config.json');
      if (!existsSync(deployConfigPath)) return undefined;
      const deployConfig = JSON.parse(readFileSync(deployConfigPath, 'utf8')) as {
        configPath: string;
        auxiliaryWorkers?: unknown[];
        prerenderWorkerConfigPath?: string;
      };
      const builtWranglerPath = resolve(dirname(deployConfigPath), deployConfig.configPath);
      if (!existsSync(builtWranglerPath)) return undefined;

      const builtWorkerDir = dirname(builtWranglerPath);
      const builtWrangler = JSON.parse(readFileSync(builtWranglerPath, 'utf8')) as Record<
        string,
        unknown
      > & {
        main?: string;
        assets?: Record<string, unknown> & { directory?: string };
        vars?: Record<string, unknown>;
      };
      const emailApiUrl = process.env.EMAIL_API_URL?.trim() || undefined;
      const nextVars: Record<string, unknown> = { ...builtWrangler.vars };
      if (emailApiUrl) nextVars.EMAIL_API_URL = emailApiUrl;
      else delete nextVars.EMAIL_API_URL;

      const previewRoot = mkdtempSync(join(tmpdir(), 'testing-sandbox-preview-'));
      const cleanup = registerTempCleanup(previewRoot);
      try {
        const workerDir = join(previewRoot, 'worker');
        mkdirSync(workerDir, { recursive: true });
        const { configPath: _cp, userConfigPath: _ucp, ...restWrangler } = builtWrangler;
        writeFileSync(
          join(workerDir, 'wrangler.json'),
          JSON.stringify({
            ...restWrangler,
            main: builtWrangler.main ? resolve(builtWorkerDir, builtWrangler.main) : builtWrangler.main,
            assets: builtWrangler.assets?.directory
              ? {
                  ...builtWrangler.assets,
                  directory: resolve(builtWorkerDir, builtWrangler.assets.directory),
                }
              : builtWrangler.assets,
            vars: nextVars,
          }),
          'utf8',
        );
        writeFileSync(join(workerDir, '.dev.vars'), '', 'utf8');
        const isolatedDeployDir = join(previewRoot, '.wrangler/deploy');
        mkdirSync(isolatedDeployDir, { recursive: true });
        writeFileSync(
          join(isolatedDeployDir, 'config.json'),
          JSON.stringify({ ...deployConfig, configPath: '../../worker/wrangler.json' }),
          'utf8',
        );
        cloudflareOptions.persistState = { path: resolve(projectRoot, '.wrangler/state') };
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
  const hasExplicitDevEmailApiUrl =
    command === 'serve' && !isPreview && Object.hasOwn(process.env, 'EMAIL_API_URL');
  const emailApiUrl = process.env.EMAIL_API_URL?.trim() || undefined;
  let cleanupDevDir: (() => void) | undefined;

  const cloudflareOptions: CloudflarePluginOptions = {
    viteEnvironment: { name: 'worker' },
    // inspector は既定で 9229 番から空きを探して開くため、同時に起動した別のサーバーと取り合って落ちる。E2E（e2e.config.ts）では開かない。
    inspectorPort: process.env.DISABLE_WORKER_INSPECTOR === '1' ? false : undefined,
    config: hasExplicitDevEmailApiUrl
      ? (workerConfig) => {
          cleanupDevDir?.();
          const isolated = createEmptyDevVarsDir('testing-sandbox-dev-');
          cleanupDevDir = isolated.cleanup;
          workerConfig.userConfigPath = join(isolated.dir, 'wrangler.jsonc');
          const nextVars = { ...workerConfig.vars };
          if (emailApiUrl) nextVars.EMAIL_API_URL = emailApiUrl;
          else delete nextVars.EMAIL_API_URL;
          workerConfig.vars = nextVars;
        }
      : undefined,
  };

  return {
    plugins: [
      react(),
      previewEmailApiUrlPlugin(cloudflareOptions),
      {
        name: 'dev-email-api-url-cleanup',
        configureServer(server) {
          const cleanup = cleanupDevDir;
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
      },
      cloudflare(cloudflareOptions),
    ],
    server: { port: 3000, strictPort: true },
    preview: { port: 3000, strictPort: true },
  };
});
