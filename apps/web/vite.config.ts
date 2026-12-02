import react from '@vitejs/plugin-react';
import { defaultClientConditions } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    // Use workspace packages' TS source directly (no stale dist in dev).
    conditions: ['@bagcheck/source', ...defaultClientConditions],
  },
  plugins: [
    react(),
    VitePWA({
      registerType: 'prompt',
      injectRegister: false,
      manifest: {
        name: 'BagCheck บันทึกรูปการบรรจุ',
        short_name: 'BagCheck',
        description: 'บันทึกรูปหลักฐานการบรรจุตาม Lot No.',
        lang: 'th',
        display: 'standalone',
        orientation: 'portrait',
        start_url: '/',
        theme_color: '#0f4c81',
        background_color: '#ffffff',
        icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
      },
      workbox: {
        // Spec section 6: precache the app shell only. No API responses and no photos are
        // ever cached on the device (PDPA, SEC-14), so there are no runtimeCaching rules.
        globPatterns: ['**/*.{js,css,html,svg,woff2}'],
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/api\//],
        runtimeCaching: [],
        cleanupOutdatedCaches: true,
      },
    }),
  ],
  server: {
    port: 5173,
    strictPort: true,
    // Local dev: same-origin proxy to the API, so no CORS relaxation is needed.
    proxy: { '/api': { target: 'http://localhost:3000', changeOrigin: false } },
  },
  build: {
    target: 'es2022',
    // Maps are generated for error symbolication but not referenced from the shipped JS.
    sourcemap: 'hidden',
    // Minified-size warning only; the real gate is the gzip budget in scripts/check-bundle.mjs.
    chunkSizeWarningLimit: 600,
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./vitest.setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/**/*.test.{ts,tsx}', 'src/test/**', 'src/main.tsx', 'src/vite-env.d.ts'],
      // Spec section 11: web >= 60% lines.
      thresholds: { lines: 60 },
    },
  },
});
