import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

// Relative base so the build works at username.github.io/ or username.github.io/<repo>/
export default defineConfig({
  base: './',
  plugins: [react()],
  worker: { format: 'es' },
  server: { open: false },
  // `vite preview` inherits server.open; keep it closed so test runs don't open browser tabs.
  preview: { open: false },
  build: {
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        daggl: resolve(__dirname, 'tools/daggl/index.html'),
        glossary: resolve(__dirname, 'glossary/index.html'),
      },
    },
  },
});
