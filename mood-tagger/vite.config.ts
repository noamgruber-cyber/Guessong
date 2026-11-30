import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // Relative asset paths: the build works from any host or sub-path (GitHub Pages, Netlify, …).
  base: './',
  server: { host: '127.0.0.1', port: 5174 },
  preview: { host: '127.0.0.1', port: 4174 },
  // The song list and preview map are bundled in (≈160 kB gzipped with the app), which is fine.
  build: { outDir: 'dist', sourcemap: true, chunkSizeWarningLimit: 1000 },
});
