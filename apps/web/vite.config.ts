import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

const appRoutes = new Set(["/watchlist", "/training", "/business", "/replay", "/calculators", "/stats", "/notes", "/settings"]);
const target = loadEnv("development", ".", "STOCK_SIM_API").STOCK_SIM_API || "http://127.0.0.1:8000";

export default defineConfig({
  plugins: [
    react(),
    {
      name: "stock-sim-spa-routes",
      configurePreviewServer(server) {
        server.middlewares.use((request, _response, next) => {
          if (request.url && appRoutes.has(request.url.split("?")[0])) {
            request.url = "/";
          }
          next();
        });
      },
      configureServer(server) {
        server.middlewares.use((request, _response, next) => {
          if (request.url && appRoutes.has(request.url.split("?")[0])) {
            request.url = "/";
          }
          next();
        });
      },
    },
  ],
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target,
        changeOrigin: true,
      },
    },
  },
  preview: {
    port: 4173,
    proxy: {
      "/api": {
        target,
        changeOrigin: true,
      },
    },
  },
});
