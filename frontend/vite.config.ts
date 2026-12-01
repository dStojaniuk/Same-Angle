import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, false, "RENDERER_PORT");
  const rendererPort = env.RENDERER_PORT ?? "8765";

  return {
    plugins: [react()],
    server: {
      proxy: { "/api": { target: `http://127.0.0.1:${rendererPort}`, changeOrigin: false } },
    },
  };
});
