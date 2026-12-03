import { readFileSync } from 'node:fs';
import { Agent } from 'node:https';
import react from '@vitejs/plugin-react';
import { defaultClientConditions, type ProxyOptions } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { defineConfig } from 'vitest/config';

/**
 * Local photo uploads (ADR-011 q5): AWS Emulator answers no CORS preflight, so in dev the
 * browser sends presigned S3 requests to /__s3 here and this proxy forwards them unchanged.
 * Only when the emulator env is sourced (AWS_ENDPOINT_URL on localhost). TLS is verified
 * against the emulator's own CA (AWS_CA_BUNDLE); verification is never turned off.
 */
const devS3Proxy = (): { origin: string; proxy: Record<string, ProxyOptions> } => {
  const endpoint = process.env.AWS_ENDPOINT_URL ?? '';
  if (!/^https:\/\/(127\.0\.0\.1|localhost):\d+\/?$/.test(endpoint))
    return { origin: '', proxy: {} };
  const caFile = process.env.AWS_CA_BUNDLE;
  const origin = new URL(endpoint).origin;
  return {
    origin,
    proxy: {
      '/__s3': {
        target: origin,
        // Restores the Host the URL was signed for (part of the SigV4 signature).
        changeOrigin: true,
        secure: true,
        ...(caFile ? { agent: new Agent({ ca: readFileSync(caFile) }) } : {}),
        rewrite: (path) => path.replace(/^\/__s3/, ''),
      },
    },
  };
};

export default defineConfig(({ command }) => {
  const s3 = command === 'serve' ? devS3Proxy() : { origin: '', proxy: {} };
  return {
    define: {
      __DEV_S3_ORIGIN__: JSON.stringify(s3.origin),
    },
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
      proxy: {
        '/api': { target: 'http://localhost:3000', changeOrigin: false },
        ...s3.proxy,
      },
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
  };
});
