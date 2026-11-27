import { defineConfig } from "vite";
import { resolve } from "node:path";

// PET_THEME=<folder> picks a theme from /themes (default: "default").
const theme = process.env.PET_THEME || "default";

export default defineConfig({
  clearScreen: false,
  build: { target: "esnext" },
  resolve: {
    alias: {
      "@theme": resolve(__dirname, "themes", theme),
      "@data": resolve(__dirname, "data"),
    },
  },
  server: { port: 1420, strictPort: true, watch: { ignored: ["**/src-tauri/**"] } },
});
