import { bindings, defineConfig, exports } from 'cf/config';

const WORKER_NAME = 'testing-sandbox';

export default defineConfig(({ isPreview }) => {
  if (isPreview) {
    throw new Error(
      'Preview builds are disabled: the SESSIONS binding would point at the deployed SessionDO namespace.',
    );
  }
  return {
    worker: {
      name: WORKER_NAME,
      compatibilityDate: '2026-10-29',
      entrypoint: './worker/index.ts',
      observability: { enabled: true },
      assets: {
        // 実在するファイル以外へのリクエストには index.html を返す（クライアント側ルーティング）。
        notFoundHandling: 'single-page-application',
        // Worker に届くのはこれらのパスだけ。ほかのパスはすべてアセットから直接配信する。
        runWorkerFirst: ['/api/*', '/health'],
      },
      env: {
        SESSIONS: bindings.durableObject({ worker: WORKER_NAME, exportName: 'SessionDO' }),
        ASSETS: bindings.assets(),
      },
      exports: {
        SessionDO: exports.durableObject({ storage: 'sqlite' }),
      },
    },
  };
});
