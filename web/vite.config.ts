import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
  version: string;
};

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8671',
        changeOrigin: false,
      },
      '/ws': {
        target: 'ws://127.0.0.1:8671',
        ws: true,
        changeOrigin: false,
      },
    },
  },
  preview: {
    host: '127.0.0.1',
    port: 8670,
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8671',
        changeOrigin: false,
      },
      '/ws': {
        target: 'ws://127.0.0.1:8671',
        ws: true,
        changeOrigin: false,
      },
    },
  },
  build: {
    sourcemap: false,
    target: 'es2022',
  },
});
