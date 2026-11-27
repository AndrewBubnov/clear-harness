import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // All AI traffic goes through the gateway (server/gateway.mjs, node :3001).
    // One same-origin endpoint for every provider — no per-provider workarounds.
    proxy: {
      '/api': 'http://localhost:3001',
    },
  },
});
