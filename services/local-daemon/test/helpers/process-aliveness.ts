import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

export function parseProcStatState(statContent: string): string {
  const rparen = statContent.lastIndexOf(")");
  return rparen !== -1 ? statContent.slice(rparen + 2, rparen + 3) : "";
}

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  if (process.platform === "linux") {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      if (parseProcStatState(stat) === "Z") return false;
    } catch {
      return false;
    }
  } else if (process.platform === "darwin") {
    try {
      const stat = execFileSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).trim();
      if (!stat || stat.startsWith("Z")) return false;
    } catch {
      return false;
    }
  }
  return true;
}

export async function waitForProcessExit(pid: number, maxWaitMs = 1500): Promise<boolean> {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    if (!isProcessAlive(pid)) return true;
    await new Promise((r) => setTimeout(r, 40));
  }
  return !isProcessAlive(pid);
}
