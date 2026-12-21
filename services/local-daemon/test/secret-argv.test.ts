import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("V-04 & V-05: No sensitive secrets or tokens in process argv", () => {
  it("uses interactive stdin (`security -i`) for macOS Keychain writes instead of -w argv", () => {
    const src = readFileSync(resolve("services/local-daemon/src/secret-store.ts"), "utf8");
    expect(src).toContain('execFileSync("/usr/bin/security", ["-i"]');
    expect(src).not.toContain('["add-generic-password", "-U", "-s", KEYCHAIN_SERVICE, "-a", key, "-w", value]');
  });

  it("passes daemon token via env cleared on startup and masks logs instead of --token argv", () => {
    const mainSrc = readFileSync(resolve("apps/desktop/main/index.cjs"), "utf8");
    const indexSrc = readFileSync(resolve("services/local-daemon/src/index.ts"), "utf8");
    const serverSrc = readFileSync(resolve("services/local-daemon/src/server.ts"), "utf8");

    expect(mainSrc).not.toContain('"--token", token');
    expect(mainSrc).toContain("CODE_AGENT_TOKEN: token");
    expect(mainSrc).toContain('CODE_AGENT_MASK_TOKEN_LOG: "1"');
    expect(indexSrc).toContain("delete process.env.CODE_AGENT_TOKEN;");
    expect(serverSrc).toContain("auth token: [configured]");
  });
});
