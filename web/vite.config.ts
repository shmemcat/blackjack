/// <reference types="vitest/config" />
import { defineConfig, type Plugin, type ViteDevServer, type PreviewServer } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

/** Never expose a private service API through a public development proxy. */
export function privateBoundary(): Plugin {
  const install = (server: ViteDevServer | PreviewServer) => {
    server.middlewares.use((request, response, next) => {
      try {
        let path = new URL(request.url || "/", "http://localhost").pathname;
        for (let pass = 0; pass < 4; pass += 1) {
          if (/(^|\/)_internal(\/|$)/i.test(path)) {
            response.statusCode = 404;
            response.end("Not Found");
            return;
          }
          const decoded = decodeURIComponent(path);
          if (decoded === path) break;
          path = decoded;
        }
      } catch {
        response.statusCode = 404;
        response.end("Not Found");
        return;
      }
      next();
    });
  };
  return {
    name: "cards-private-boundary",
    configureServer: install,
    configurePreviewServer: install,
  };
}

/** The Cards local hub uses localhost; cookie sharing requires the same host. */
export function localAccountHost(): Plugin {
  return {
    name: "shared-account-local-host",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (
          request.method === "GET" &&
          request.headers.accept?.includes("text/html") &&
          request.headers.host?.startsWith("127.0.0.1:")
        ) {
          response.statusCode = 302;
          response.setHeader(
            "Location",
            `http://localhost:${server.config.server.port}${request.url || "/"}`,
          );
          response.end();
          return;
        }
        next();
      });
    },
  };
}

export default defineConfig(({ mode }) => ({
  plugins: [react(), privateBoundary(), localAccountHost()],
  base:
    process.env.VITE_BASE_PATH ||
    (mode === "production" ? "/blackjack/" : "/"),
  test: {
    environment: "jsdom",
    setupFiles: "./src/test/setup.ts",
    include: ["src/**/*.test.{ts,tsx}"],
  },
  server: {
    host: "127.0.0.1",
    port: 3005,
    strictPort: true,
    fs: {
      strict: true,
      allow: [
        fileURLToPath(new URL(".", import.meta.url)),
        fileURLToPath(new URL("../node_modules", import.meta.url)),
      ],
      deny: [
        "**/.env",
        "**/.env.*",
        "**/*.{crt,pem,key}",
        "**/.git/**",
        "**/.local/**",
        "**/api/**",
      ],
    },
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
