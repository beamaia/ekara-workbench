/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

// Dev: `npm run dev` proxies /rpc to a running `ekara serve` (default port 8765,
// override with EKARA_PORT=8766). Build output goes straight into the Python
// package so `ekara serve` can serve it.
const backendPort = process.env.EKARA_PORT ?? "8765";

export default defineConfig({
  plugins: [react()],
  base: "./",
  build: {
    outDir: fileURLToPath(new URL("../core/src/ekara_core/web", import.meta.url)),
    emptyOutDir: true,
    chunkSizeWarningLimit: 1200,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/vega") || id.includes("node_modules/d3-")) return "vega";
          if (id.includes("node_modules/@codemirror") || id.includes("node_modules/@lezer")) return "codemirror";
          if (id.includes("node_modules/katex")) return "katex";
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      "/rpc": { target: `ws://127.0.0.1:${backendPort}`, ws: true },
      "/media": { target: `http://127.0.0.1:${backendPort}` },
      "/raw": { target: `http://127.0.0.1:${backendPort}` },
    },
  },
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
  },
});
