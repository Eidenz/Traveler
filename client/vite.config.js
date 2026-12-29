// client/vite.config.js
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import fs from 'fs';

// Stamp the service worker's CACHE_NAME with a unique id per build so every
// deploy invalidates the previous caches without a manual version bump.
const injectSwBuildId = () => {
  // The directory this build writes to (not necessarily ./dist)
  let outDir = path.resolve(__dirname, 'dist');
  return {
  name: 'inject-sw-build-id',
  apply: 'build',
  configResolved(config) {
    outDir = path.resolve(config.root, config.build.outDir);
  },
  closeBundle() {
    const swPath = path.join(outDir, 'serviceWorker.js');
    if (!fs.existsSync(swPath)) return;
    const buildId = Date.now().toString(36);

    // Every file the build produced under dist/assets — the service worker
    // precaches these (plus index.html) so the app starts offline.
    const assetsDir = path.join(outDir, 'assets');
    const precache = fs.existsSync(assetsDir)
      ? fs.readdirSync(assetsDir)
        .filter((file) => !file.endsWith('.map'))
        .map((file) => `/assets/${file}`)
      : [];

    fs.writeFileSync(
      swPath,
      fs.readFileSync(swPath, 'utf8')
        .replaceAll('__BUILD_ID__', buildId)
        .replaceAll('self.__PRECACHE_MANIFEST__', JSON.stringify(precache))
    );
  },
  };
};

// Ship a script policy inside the built index.html itself.
//
// On the web the server already sends a full CSP header (helmet, see
// server/index.js). The Android app has no server in front of it: Capacitor
// loads index.html from the app bundle, so no header ever applies there and
// any markup injection would be free to run script and read the session
// token. This meta tag is the same script rule as the header (bundle scripts
// only, Mapbox workers from blob:), so on the web it changes nothing.
//
// Build only — the dev server relies on an inline preamble script.
const injectScriptPolicy = () => ({
  name: 'inject-script-policy',
  apply: 'build',
  transformIndexHtml() {
    return [{
      tag: 'meta',
      attrs: {
        'http-equiv': 'Content-Security-Policy',
        content: "script-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'self'",
      },
      injectTo: 'head-prepend',
    }];
  },
});

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react(), injectSwBuildId(), injectScriptPolicy()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  server: {
    port: 3000,
    proxy: {
      '/api': {
        target: 'http://localhost:5000',
        changeOrigin: true,
      },
      '/uploads': {
        target: 'http://localhost:5000',
        changeOrigin: true,
      },
      '/socket.io': {
        target: 'http://localhost:5000',
        changeOrigin: true,
        ws: true, // Enable WebSocket proxying
      },
    },
  },
});