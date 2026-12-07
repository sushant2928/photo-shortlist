import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const project = fileURLToPath(new URL('..', import.meta.url));
export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  server: {
    fs: { allow: [project] },
    proxy: { '/api': { target: process.env.API_PROXY || 'http://127.0.0.1:8787', changeOrigin: false } },
  },
  build: { outDir: 'dist' },
  esbuild: { jsx: 'automatic' },
});
