import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', '');
  // GitHub Pages publica em /<repositório>/: VITE_BASE=/mostruario/
  const base = env.VITE_BASE || '/';
  return {
    base,
    // PGlite (Postgres em WASM, só na demo) traz o próprio .wasm e não deve ser pré-empacotado.
    optimizeDeps: { exclude: ['@electric-sql/pglite'] },
    worker: { format: 'es' },
    plugins: [
      react(),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: ['favicon.svg', 'apple-touch-icon.png', 'push-sw.js'],
        workbox: {
          navigateFallback: `${base}index.html`,
          // Notificação diária (Web Push): eventos push e notificationclick.
          importScripts: ['push-sw.js'],
          // A demo precisa do Postgres em WASM (~10 MB) guardado para abrir offline.
          globPatterns: ['**/*.{js,css,html,svg,png,wasm,data,woff2}'],
          maximumFileSizeToCacheInBytes: 30 * 1024 * 1024,
          // Miniaturas das peças: guardadas no aparelho para a busca da venda funcionar offline.
          runtimeCaching: [
            {
              urlPattern: ({ url }) => url.pathname.startsWith('/storage/v1/object/public/fotos-pecas/'),
              handler: 'CacheFirst',
              options: {
                cacheName: 'fotos-pecas',
                expiration: { maxEntries: 5000, maxAgeSeconds: 60 * 60 * 24 * 365 },
                cacheableResponse: { statuses: [0, 200] },
              },
            },
          ],
        },
        manifest: {
          name: 'Mostruário',
          short_name: 'Mostruário',
          description: 'Vendas, crediário, estoque e catálogo para pequenas lojas de acessórios',
          lang: 'pt-BR',
          theme_color: '#0f766e',
          background_color: '#f1f5f9',
          display: 'standalone',
          start_url: base,
          scope: base,
          icons: [
            { src: 'icone-192.png', sizes: '192x192', type: 'image/png' },
            { src: 'icone-512.png', sizes: '512x512', type: 'image/png' },
            { src: 'icone-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          ],
        },
      }),
    ],
  };
});
