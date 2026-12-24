import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig(({ mode }) => ({
  plugins: [react()],
  base:
    process.env.VITE_BASE_PATH ||
    (mode === "production" ? "/blackjack/" : "/"),
  server: {
    host: "127.0.0.1",
    port: 3005,
    strictPort: true,
    proxy: {
      "/api/account": {
        target: process.env.ACCOUNT_PROXY_TARGET || "http://127.0.0.1:5100",
        changeOrigin: true,
        rewrite: (path: string) => path.replace(/^\/api/, ""),
      },
      "/api/blackjack": {
        target: process.env.BLACKJACK_API_TARGET || "http://127.0.0.1:5105",
      },
      "/blackjack/socket.io": {
        target: process.env.BLACKJACK_API_TARGET || "http://127.0.0.1:5105",
        ws: true,
      },
    },
  },
}));
