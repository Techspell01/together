import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    // In development the signaling Worker runs on :8787 (`wrangler dev`).
    // Proxying /ws through Vite keeps the app on one origin, so the client
    // code needs no special dev-only URL.
    proxy: {
      "/ws": { target: "http://127.0.0.1:8787", ws: true },
    },
  },
});
