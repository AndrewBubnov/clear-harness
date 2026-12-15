import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  server: {
    port: 5173,
    // All AI traffic goes through the gateway (server/gateway.mjs, node :3001).
    // One same-origin endpoint for every provider — no per-provider workarounds.
    proxy: {
      "/api": "http://localhost:3001",
      // Local agent server (server/agent, npm run agent) — same-origin for cookies/SSE.
      // changeOrigin must stay false: the agent API verifies Origin against Host,
      // and rewriting Host to :3002 would make legitimate dev requests look cross-origin.
      "/agent-api": { target: "http://localhost:3002", changeOrigin: false },
    },
  },
});
