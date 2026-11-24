// The web app is plain static files served by apps/server. `npm run dev -w @railtally/web`
// runs Vite on :5173 and forwards API calls to a server on :8080.
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const server = process.env.RAILTALLY_DEV_SERVER ?? 'http://localhost:8080';

export default defineConfig({
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true, sourcemap: true, chunkSizeWarningLimit: 900 },
  server: {
    proxy: {
      '/api': server,
      '/auth': server,
      '/setup': server,
      '/healthz': server,
    },
  },
});
