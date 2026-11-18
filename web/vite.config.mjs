import { defineConfig } from 'vite';

export default defineConfig({
  root: 'web',
  base: '/fuel-private/',
  build: { outDir: '../dist/private-web', emptyOutDir: true },
});
