import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

// In development, /api calls go to the Selverity API on port 3000. In production both are served from one domain.
export default defineConfig({
  plugins: [react()],
  // Shared domain logic (questions, methodologies) comes straight from the core package, so web and API never disagree.
  resolve: { alias: { "@verity/core": fileURLToPath(new URL("../../packages/core/src/index.ts", import.meta.url)) } },
  server: { port: 5173, proxy: { "/api": { target: "http://localhost:3000", rewrite: (p) => p.replace(/^\/api/, "") } } },
});
