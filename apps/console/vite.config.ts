import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

// The Selverity Console: a separate app for Selverity staff, served at /console. In development, /api goes to the API on port 3000.
export default defineConfig({
  base: "/console/",
  plugins: [react()],
  resolve: { alias: { "@verity/core": fileURLToPath(new URL("../../packages/core/src/index.ts", import.meta.url)) } },
  server: { port: 5174, proxy: { "/api": { target: "http://localhost:3000", rewrite: (p) => p.replace(/^\/api/, "") } } },
});
