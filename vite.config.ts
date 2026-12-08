import { cloudflare } from '@cloudflare/vite-plugin';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig(({ command, isPreview }) => {
  const emailApiUrl = process.env.EMAIL_API_URL?.trim() || undefined;
  return {
    plugins: [
      react(),
      {
        name: 'preview-email-api-url',
        configurePreviewServer() {
          if (emailApiUrl) {
            // vite preview はビルド済み wrangler.json を読むため、EMAIL_API_URL 指定時のみ process.env 取り込みを有効化する。
            process.env.CLOUDFLARE_INCLUDE_PROCESS_ENV = 'true';
          }
        },
      },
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
