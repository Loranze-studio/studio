import tailwind from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
// The studio is served by the Loranze core service (packages/core/src/server.ts) from dist/.
export default defineConfig({ plugins: [react(), tailwind()], base: "/", build: { outDir: "dist", emptyOutDir: true } });
