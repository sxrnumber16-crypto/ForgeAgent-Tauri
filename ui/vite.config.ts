import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import solid from "vite-plugin-solid";
import tailwindcss from "@tailwindcss/vite";

// The UI is a SolidJS SPA. In dev it proxies /api to the ForgeAgent
// server (default port 4096); in production the server itself serves
// ui/dist, so the same build runs in a browser and in the Tauri shell.
// Root is pinned to this folder so the config works from any cwd.
const uiRoot = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  root: uiRoot,
  plugins: [solid(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: process.env.FORGEAGENT_SERVER ?? "http://127.0.0.1:4096",
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: fileURLToPath(new URL("./dist", import.meta.url)),
    emptyOutDir: true,
  },
});
