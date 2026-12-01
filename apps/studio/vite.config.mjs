import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
// The studio is served by the Loranze core service (packages/core/src/server.mjs) from dist/.
export default defineConfig({ plugins: [react()], base: "/", build: { outDir: "dist", emptyOutDir: true } });
