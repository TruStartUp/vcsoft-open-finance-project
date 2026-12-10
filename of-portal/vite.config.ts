import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

function portalPort(env: Record<string, string>): number {
  const raw = env.PORTAL_PORT;
  const port = Number(raw);
  if (!raw || !/^\d+$/.test(raw) || port < 1 || port > 65535) {
    throw new Error("PORTAL_PORT must be set to an integer between 1 and 65535 (see .env.example)");
  }
  return port;
}

export default defineConfig(({ command, mode }) => {
  const env = { ...loadEnv(mode, process.cwd(), ""), ...process.env } as Record<string, string>;
  const server = command === "serve" ? { port: portalPort(env), strictPort: true } : {};
  return {
    plugins: [react()],
    server,
    preview: server,
    build: { sourcemap: false, assetsInlineLimit: 0 },
  };
});
