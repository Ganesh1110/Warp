#!/usr/bin/env node
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const entry = join(here, "..", "src", "index.ts");
const tsxBin = join(here, "..", "node_modules", ".bin", process.platform === "win32" ? "tsx.cmd" : "tsx");

const child = spawn(tsxBin, [entry, ...process.argv.slice(2)], { stdio: "inherit" });
child.on("error", (error) => {
  console.error(`code-agent: failed to launch tsx (${error.message}). Run "npm install" in apps/cli.`);
  process.exit(1);
});
child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 0);
});
