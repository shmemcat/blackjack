import { spawn } from "node:child_process";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const isWin = process.platform === "win32";

function run(name, command, args, cwd, extraEnv = {}) {
  const child = spawn(command, args, {
    cwd,
    env: { ...process.env, ...extraEnv },
    stdio: "inherit",
    shell: isWin,
  });
  child.on("exit", (code) => {
    if (code && code !== 0) {
      console.error(`[${name}] exited with code ${code}`);
    }
    shutdown(code ?? 0);
  });
  return child;
}

const children = [
  run(
    "api",
    "uv",
    ["run", "--directory", "api", "python", "-m", "blackjack_server"],
    root,
    {
      HOST: "127.0.0.1",
      PORT: process.env.BLACKJACK_API_PORT || "5105",
      BLACKJACK_AUTO_CREATE_SCHEMA: "1",
    },
  ),
  run("web", "npm", ["--prefix", "web", "run", "dev"], root),
];

let stopping = false;
function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) {
    if (!child.killed) {
      child.kill("SIGTERM");
    }
  }
  process.exit(code);
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));
