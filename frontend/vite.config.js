import { defineConfig } from 'vite';

// base './' lets the built site work from any path, including GitHub Pages project URLs.
export default defineConfig({
  base: './',
  build: { target: 'es2022', chunkSizeWarningLimit: 4000 },
  worker: { format: 'es' },
});
