import { defineConfig, searchForWorkspaceRoot } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import wails from "@wailsio/runtime/plugins/vite";

// https://vitejs.dev/config/
export default defineConfig({
  server: {
    host: "127.0.0.1",
    port: Number(process.env.WAILS_VITE_PORT) || 9245,
    strictPort: true,
    // The About tab shows the app icon from build/.
    fs: { allow: [searchForWorkspaceRoot(process.cwd()), "../build"] },
  },
  plugins: [react(), tailwindcss(), wails("./bindings")],
  worker: { format: "es" },
  build: { chunkSizeWarningLimit: 8000 },
});
