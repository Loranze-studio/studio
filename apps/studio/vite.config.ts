import tailwind from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
// The studio is served by Loranze's core (blender/loranze_core/server.py) from dist/.
export default defineConfig({ plugins: [react(), tailwind()], base: "/", build: { outDir: "dist", emptyOutDir: true } });
