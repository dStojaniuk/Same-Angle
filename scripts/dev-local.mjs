import { spawn } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const localAddress = "127.0.0.1";

function localSetting(name) {
  return process.env[name] ?? process.env[`SAME_ANGLE_${name}`];
}

function readPort(name, fallback) {
  const value = localSetting(name) ?? String(fallback);
  const port = Number(value);
  if (!/^\d{1,5}$/.test(value) || port < 1 || port > 65535) {
    throw new Error(`${name} must be a port from 1 to 65535.`);
  }
  return String(port);
}

function requireFile(path, mode, label) {
  try {
    if (statSync(path).isFile()) {
      accessSync(path, mode);
      return;
    }
  } catch {
    // Report the same path when it is missing or inaccessible.
  }
  throw new Error(`${label} is unavailable at ${path}.`);
}

function startServer(label, command, args, options) {
  const child = spawn(command, args, { ...options, stdio: "inherit" });
  const exit = new Promise((resolve) => {
    child.once("error", (error) => {
      console.error(`${label}: ${error.message}`);
      resolve(1);
    });
    child.once("exit", (code) => resolve(code ?? 1));
  });
  return { child, exit, label };
}

async function startStudio() {
  const studioPort = readPort("STUDIO_PORT", 5174);
  const rendererPort = readPort("RENDERER_PORT", 8767);
  if (studioPort === rendererPort) throw new Error("Choose different studio and renderer ports.");

  const modelHome = join(homedir(), "Library", "Application Support", "Same Angle");
  const python = resolve(
    root,
    localSetting("MODEL_PYTHON") ?? join(modelHome, "runtime", "bin", "python"),
  );
  const checkpoint = resolve(
    root,
    localSetting("DEPTH_MODEL_FILE") ?? join(modelHome, "models", "moge-vits-normal.pt"),
  );
  const frontend = join(root, "frontend");
  const vite = join(frontend, "node_modules", "vite", "bin", "vite.js");

  requireFile(python, constants.X_OK, "MoGe Python runtime");
  requireFile(checkpoint, constants.R_OK, "MoGe checkpoint");
  requireFile(vite, constants.R_OK, "Vite (install frontend dependencies first)");

  const children = [
    startServer(
      "Room renderer",
      python,
      [
        "-m",
        "uvicorn",
        "same_angle.api:app",
        "--app-dir",
        "src",
        "--host",
        localAddress,
        "--port",
        rendererPort,
      ],
      {
        cwd: join(root, "backend"),
        env: {
          ...process.env,
          DEPTH_MODEL_FILE: checkpoint,
          HF_HUB_OFFLINE: "1",
          ENABLE_CODEX_IMAGEGEN: process.env.ENABLE_CODEX_IMAGEGEN === "1" ? "1" : "0",
          OPENAI_API_KEY: "",
        },
      },
    ),
    startServer(
      "Studio",
      process.execPath,
      [vite, "--host", localAddress, "--port", studioPort, "--strictPort"],
      {
        cwd: frontend,
        env: { ...process.env, RENDERER_PORT: rendererPort },
      },
    ),
  ];
  let stopping = false;
  function stop() {
    stopping = true;
    for (const { child } of children) child.kill("SIGTERM");
  }
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    const { label, code } = await Promise.race(
      children.map(({ label, exit }) => exit.then((code) => ({ label, code }))),
    );
    if (!stopping) {
      console.error(`${label} exited. Stopping the local studio.`);
      process.exitCode = code || 1;
    }
  } finally {
    stop();
    await Promise.all(children.map(({ exit }) => exit));
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}

try {
  await startStudio();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
