import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, unlinkSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

export type SecretStoreBackendKind = "macos-keychain" | "linux-secret-service" | "windows-dpapi" | "memory";

export interface SecretBackend {
  readonly kind: SecretStoreBackendKind;
  readonly persistent: boolean;
  get(key: string): string | undefined;
  set(key: string, value: string): void;
  delete(key: string): void;
}

const KEYCHAIN_SERVICE = "dev.warp.code-agent";

function createMacOsKeychainBackend(): SecretBackend | null {
  if (process.platform !== "darwin") return null;
  try {
    execFileSync("/usr/bin/security", ["help"], { stdio: "ignore" });
  } catch {
    return null;
  }
  return {
    kind: "macos-keychain",
    persistent: true,
    get(key: string): string | undefined {
      try {
        const out = execFileSync(
          "/usr/bin/security",
          ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", key, "-w"],
          { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
        );
        const val = out.replace(/\r?\n$/, "");
        return val || undefined;
      } catch {
        return undefined;
      }
    },
    set(key: string, value: string): void {
      // Pass command via `security -i` stdin so the secret never appears in process argv (`ps`).
      const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/[\r\n]/g, "");
      const cmd = `add-generic-password -U -s "${esc(KEYCHAIN_SERVICE)}" -a "${esc(key)}" -w "${esc(value)}"\n`;
      execFileSync("/usr/bin/security", ["-i"], {
        input: cmd,
        encoding: "utf8",
        stdio: ["pipe", "ignore", "pipe"],
      });
    },
    delete(key: string): void {
      try {
        execFileSync(
          "/usr/bin/security",
          ["delete-generic-password", "-s", KEYCHAIN_SERVICE, "-a", key],
          { stdio: "ignore" },
        );
      } catch {
        // Ignore if missing
      }
    },
  };
}

function createLinuxSecretServiceBackend(): SecretBackend | null {
  if (process.platform !== "linux") return null;
  try {
    execFileSync("secret-tool", ["--version"], { stdio: "ignore" });
  } catch {
    return null;
  }
  return {
    kind: "linux-secret-service",
    persistent: true,
    get(key: string): string | undefined {
      try {
        const out = execFileSync(
          "secret-tool",
          ["lookup", "service", KEYCHAIN_SERVICE, "account", key],
          { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
        );
        const val = out.replace(/\r?\n$/, "");
        return val || undefined;
      } catch {
        return undefined;
      }
    },
    set(key: string, value: string): void {
      execFileSync(
        "secret-tool",
        ["store", "--label", `Warp (${key})`, "service", KEYCHAIN_SERVICE, "account", key],
        { input: value, encoding: "utf8", stdio: ["pipe", "ignore", "pipe"] },
      );
    },
    delete(key: string): void {
      try {
        execFileSync(
          "secret-tool",
          ["clear", "service", KEYCHAIN_SERVICE, "account", key],
          { stdio: "ignore" },
        );
      } catch {
        // Ignore if missing
      }
    },
  };
}

function createWindowsDpapiBackend(dataDir: string): SecretBackend | null {
  if (process.platform !== "win32") return null;
  const encPath = join(dataDir, "secrets.dpapi.json");
  const readMap = (): Record<string, string> => {
    if (!existsSync(encPath)) return {};
    try {
      const parsed = JSON.parse(readFileSync(encPath, "utf8")) as Record<string, string>;
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  };
  const writeMap = (map: Record<string, string>): void => {
    mkdirSync(dirname(encPath), { recursive: true });
    writeFileSync(encPath, JSON.stringify(map, null, 2), "utf8");
  };
  try {
    execFileSync("powershell.exe", ["-NoProfile", "-Command", "1"], { stdio: "ignore" });
  } catch {
    return null;
  }
  return {
    kind: "windows-dpapi",
    persistent: true,
    get(key: string): string | undefined {
      const blob = readMap()[key];
      if (!blob) return undefined;
      try {
        const out = execFileSync(
          "powershell.exe",
          [
            "-NoProfile",
            "-Command",
            `$s = ConvertTo-SecureString -String ([Console]::In.ReadToEnd().Trim()); $b = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($s); try { [System.Runtime.InteropServices.Marshal]::PtrToStringAuto($b) } finally { [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) }`,
          ],
          { input: blob, encoding: "utf8", stdio: ["pipe", "pipe", "ignore"] },
        );
        return out.replace(/\r?\n$/, "") || undefined;
      } catch {
        return undefined;
      }
    },
    set(key: string, value: string): void {
      const encrypted = execFileSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-Command",
          `$plain = [Console]::In.ReadToEnd(); $s = ConvertTo-SecureString -String $plain -AsPlainText -Force; ConvertFrom-SecureString -SecureString $s`,
        ],
        { input: value, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] },
      ).trim();
      const map = readMap();
      map[key] = encrypted;
      writeMap(map);
    },
    delete(key: string): void {
      const map = readMap();
      if (key in map) {
        delete map[key];
        writeMap(map);
      }
    },
  };
}

export function createMemorySecretBackend(): SecretBackend {
  const store = new Map<string, string>();
  return {
    kind: "memory",
    persistent: false,
    get: (k) => store.get(k),
    set: (k, v) => {
      store.set(k, v);
    },
    delete: (k) => {
      store.delete(k);
    },
  };
}

export function createOsSecretBackend(dataDir?: string): SecretBackend {
  return (
    createMacOsKeychainBackend() ??
    createLinuxSecretServiceBackend() ??
    (dataDir ? createWindowsDpapiBackend(dataDir) : null) ??
    createMemorySecretBackend()
  );
}

export interface SecretStoreOptions {
  dataDir?: string | null;
  backend?: SecretBackend;
  log?: (message: string) => void;
}

/**
 * Isolated credential store backed by OS-native secure storage.
 * Never mutates `process.env` and never writes plaintext secrets to disk.
 * Automatically migrates legacy plaintext `secrets.json` when a persistent
 * OS backend is available.
 */
export class SecretStore {
  private readonly backend: SecretBackend;
  private readonly memoryCache = new Map<string, string>();
  private readonly legacySecretsPath: string | null;
  private readonly log: (message: string) => void;
  readonly backendKind: SecretStoreBackendKind;
  readonly persistent: boolean;

  constructor(options: SecretStoreOptions = {}) {
    this.log = options.log ?? ((m) => console.log(`[secrets] ${m}`));
    this.legacySecretsPath = options.dataDir ? join(options.dataDir, "secrets.json") : null;
    this.backend = options.backend ?? (options.dataDir ? createOsSecretBackend(options.dataDir) : createMemorySecretBackend());
    this.backendKind = this.backend.kind;
    this.persistent = this.backend.persistent;
    this.migrateLegacyPlaintextFile();
  }

  private migrateLegacyPlaintextFile(): void {
    if (!this.legacySecretsPath || !existsSync(this.legacySecretsPath)) return;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(readFileSync(this.legacySecretsPath, "utf8")) as Record<string, unknown>;
    } catch {
      this.log("legacy secrets.json could not be parsed; leaving untouched");
      return;
    }

    const entries = Object.entries(parsed).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].length > 0,
    );
    if (entries.length === 0) return;

    if (!this.backend.persistent) {
      for (const [k, v] of entries) {
        this.memoryCache.set(k, v);
      }
      this.log(
        `warning: no persistent OS keychain available (backend=${this.backend.kind}); loaded ${entries.length} legacy secret(s) into memory only without rewriting plaintext secrets.json`,
      );
      return;
    }

    const migratedKeys: string[] = [];
    try {
      for (const [k, v] of entries) {
        this.backend.set(k, v);
        migratedKeys.push(k);
        this.memoryCache.set(k, v);
      }
      // Best-effort overwrite before unlink so plaintext isn't left intact
      try {
        writeFileSync(this.legacySecretsPath, "{}", { mode: 0o600 });
      } catch {
        // Proceed to unlink
      }
      unlinkSync(this.legacySecretsPath);
      this.log(`migrated ${entries.length} secret(s) from plaintext secrets.json to ${this.backend.kind} and removed legacy file`);
    } catch (err) {
      // Roll back partially migrated entries so migration remains recoverable/atomic.
      for (const k of migratedKeys) {
        try {
          this.backend.delete(k);
        } catch {
          // Best-effort rollback
        }
        this.memoryCache.delete(k);
      }
      this.log(
        `warning: failed migrating legacy secrets.json to ${this.backend.kind} (rolled back ${migratedKeys.length} key(s)): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  set(keyName: string, value: string): void {
    this.memoryCache.set(keyName, value);
    if (this.backend.persistent) {
      this.backend.set(keyName, value);
    } else if (this.backend.kind === "memory") {
      this.backend.set(keyName, value);
    }
  }

  get(keyName: string): string | undefined {
    const cached = this.memoryCache.get(keyName);
    if (cached !== undefined) return cached;
    const fromBackend = this.backend.get(keyName);
    if (fromBackend !== undefined) this.memoryCache.set(keyName, fromBackend);
    return fromBackend;
  }

  delete(keyName: string): void {
    this.memoryCache.delete(keyName);
    this.backend.delete(keyName);
  }

  resolve(ref: string): string | undefined {
    if (ref.startsWith("env:")) {
      return process.env[ref.slice(4)];
    }
    if (ref.startsWith("secure-store:")) {
      const name = ref.slice("secure-store:".length).replace(/[^a-zA-Z0-9]/g, "_").toUpperCase();
      const key = `CODE_AGENT_SECRET_${name}`;
      return this.get(key) ?? process.env[key];
    }
    return this.get(ref) ?? process.env[ref];
  }
}
