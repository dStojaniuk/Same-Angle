import { defineConfig } from "@playwright/test";

function testPort(name: string, fallback: number): number {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new Error(`${name} must be a port from 1 to 65535.`);
  }
  return value;
}

const studioPort = testPort("E2E_STUDIO_PORT", 4182);
const rendererPort = testPort("E2E_RENDERER_PORT", 8765);
if (studioPort === rendererPort) throw new Error("Choose different test server ports.");
const url = `http://127.0.0.1:${studioPort}`;

export default defineConfig({
  testDir: "./tests/e2e",
  use: { baseURL: url },
  webServer: [
    {
      command: `uv run --locked python -m uvicorn same_angle.api:app --host 127.0.0.1 --port ${rendererPort}`,
      cwd: "../backend",
      env: { ENABLE_CODEX_IMAGEGEN: "0", OPENAI_API_KEY: "" },
      url: `http://127.0.0.1:${rendererPort}/api/health`,
    },
    {
      command: `bun run dev --host 127.0.0.1 --port ${studioPort} --strictPort`,
      env: { RENDERER_PORT: String(rendererPort) },
      url,
    },
  ],
});
