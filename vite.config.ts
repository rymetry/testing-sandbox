import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cloudflare } from '@cloudflare/vite-plugin';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

function quoteDotDevVar(value: string): string {
  if (/[\r\n]/.test(value)) {
    throw new Error('EMAIL_API_URL must not contain line breaks');
  }
  if (!value.includes("'")) return `'${value}'`;
  if (!value.includes('`')) return `\`${value}\``;
  if (!value.includes('"') && !value.includes('\\')) return `"${value}"`;
  throw new Error('EMAIL_API_URL contains unsupported quote characters');
}

/**
 * vite preview はビルド済み wrangler.json と同階層の .dev.vars を読むため、
 * Miniflare 初期化中だけ EMAIL_API_URL 単項目に差し替えて直後に復元する。
 */
export function preparePreviewEmailDevVars(
  workerOutDir: string,
  env: Record<string, string | undefined>,
): (() => void) | undefined {
  if (!Object.hasOwn(env, 'EMAIL_API_URL')) return undefined;
  const emailApiUrl = env.EMAIL_API_URL?.trim() || undefined;
  const content = emailApiUrl ? `EMAIL_API_URL=${quoteDotDevVar(emailApiUrl)}\n` : '';
  mkdirSync(workerOutDir, { recursive: true });
  const devVarsPath = resolve(workerOutDir, '.dev.vars');
  const backupPath = resolve(workerOutDir, `.dev.vars.preview-${process.pid}-${crypto.randomUUID()}`);
  const hadExisting = existsSync(devVarsPath);
  if (hadExisting) {
    renameSync(devVarsPath, backupPath);
  }
  writeFileSync(devVarsPath, content, 'utf8');

  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    process.off('exit', restore);
    rmSync(devVarsPath, { force: true });
    if (hadExisting && existsSync(backupPath)) {
      renameSync(backupPath, devVarsPath);
    }
  };
  process.once('exit', restore);
  return restore;
}

function previewEmailApiUrlPlugin(): Plugin {
  return {
    name: 'preview-email-api-url',
    configurePreviewServer(server) {
      const outDir = server.config.environments.worker?.build.outDir ?? 'dist/worker';
      return preparePreviewEmailDevVars(resolve(server.config.root, outDir), process.env);
    },
  };
}

export default defineConfig(({ command, isPreview }) => {
  const emailApiUrl = process.env.EMAIL_API_URL?.trim() || undefined;
  return {
    plugins: [
      react(),
      previewEmailApiUrlPlugin(),
      cloudflare({
        viteEnvironment: { name: 'worker' },
        // inspector は既定で 9229 番から空きを探して開くため、同時に起動した別のサーバーと取り合って落ちる。E2E（e2e.config.ts）では開かない。
        inspectorPort: process.env.DISABLE_WORKER_INSPECTOR === '1' ? false : undefined,
        config:
          command === 'serve' && !isPreview && emailApiUrl
            ? { vars: { EMAIL_API_URL: emailApiUrl } }
            : undefined,
      }),
    ],
    server: { port: 3000, strictPort: true },
    preview: { port: 3000, strictPort: true },
  };
});
