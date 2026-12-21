import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";

const DESKTOP_ROOT = resolve("apps/desktop");

function createStubElement(id = "") {
  return {
    id,
    innerHTML: "",
    textContent: "",
    value: "",
    disabled: false,
    dataset: {} as Record<string, string>,
    classList: { add() {}, remove() {}, toggle() {} },
    addEventListener() {},
    querySelectorAll() {
      return [];
    },
    focus() {},
  };
}

function loadRendererHarness() {
  const elements = new Map<string, ReturnType<typeof createStubElement>>();
  const getEl = (id: string) => {
    let el = elements.get(id);
    if (!el) {
      el = createStubElement(id);
      elements.set(id, el);
    }
    return el;
  };

  const sandbox: Record<string, unknown> = {
    window: {} as Record<string, unknown>,
    document: {
      getElementById: (id: string) => getEl(id),
      createElement: () => createStubElement(),
    },
    localStorage: {
      getItem: () => null,
      setItem: () => {},
    },
    navigator: { clipboard: { writeText: async () => {} } },
    performance: { now: () => 10 },
    setTimeout,
    clearTimeout,
    console,
    Date,
    Math,
    JSON,
    Array,
    Object,
    String,
    Number,
    Boolean,
  };
  (sandbox.window as Record<string, unknown>).window = sandbox.window;
  sandbox.window = sandbox;
  vm.createContext(sandbox);

  for (const rel of [
    "renderer/js/utils.js",
    "renderer/js/views.js",
    "renderer/js/management.js",
    "renderer/js/settings.js",
  ]) {
    const code = readFileSync(resolve(DESKTOP_ROOT, rel), "utf8");
    vm.runInContext(code, sandbox, { filename: rel });
  }

  const CA = (sandbox.CodeAgent ?? {}) as Record<string, unknown>;
  return { CA, getEl };
}

describe("P0-6: Desktop renderer & IPC stability smoke tests", () => {
  it("renders Home Dashboard and Execution History cleanly with populated sessions", () => {
    const { CA, getEl } = loadRendererHarness();
    const now = Date.now();
    CA.state = {
      connectionStatus: "connected",
      activeProject: { id: "p1", name: "Warp", rootPath: "/repo" },
      activeModelId: "qwen2.5-coder",
      providers: [{ id: "ollama", kind: "ollama", label: "Ollama", baseUrl: "http://127.0.0.1:11434", model: "qwen2.5-coder" }],
      providerHealth: { ollama: { ok: true } },
      terminalStreams: new Map(),
      pendingApprovals: [],
      gitStatus: { isRepo: true, branch: "main", entries: [] },
      sessions: [
        { id: "s1", title: "Fix auth bug", status: "completed", created_at: now - 120_000, updated_at: now - 30_000 },
        { id: "s2", title: "Run tests", status: "running", created_at: now - 600_000, updated_at: now - 120_000 },
      ],
      compatReports: {},
      policyMode: "review",
      projectTree: [],
    };
    CA.getActiveWorkspace = () => ({ id: "p1", name: "Warp", path: "/repo" });
    CA.getActiveProvider = () => (CA.state as { providers: unknown[] }).providers[0];
    CA.rpc = { call: async () => [] };

    expect(typeof CA.formatRelative).toBe("function");
    expect(typeof CA.formatRelativeTime).toBe("function");

    expect(() => (CA.renderHomeDashboard as () => void)()).not.toThrow();
    expect(getEl("homeBody").innerHTML).toContain("Fix auth bug");
    expect(getEl("homeBody").innerHTML).toContain("just now");

    expect(() => (CA.renderHistoryScreen as () => void)()).not.toThrow();
    expect(getEl("historyBody").innerHTML).toContain("Run tests");
    expect(getEl("historyBody").innerHTML).toContain("2m ago");
  });

  it("renders Settings providers and integrations cleanly", async () => {
    const { CA, getEl } = loadRendererHarness();
    CA.state = {
      connectionStatus: "connected",
      activeProject: { id: "p1", name: "Warp", rootPath: "/repo" },
      providers: [{ id: "gemini", kind: "openai-compatible", label: "Gemini", baseUrl: "https://example.com", model: "gemini-2.5-flash", apiKeyRef: "secure-store:gemini" }],
      providerHealth: { gemini: { ok: true } },
      compatReports: { "gemini::gemini-2.5-flash": { score: 95, level: "agent_compatible" } },
      policyMode: "review",
      projectTree: [{ path: "AGENTS.md", type: "file" }],
    };
    CA.rpc = { call: async () => [] };

    expect(() => (CA.renderSettingsProviders as () => void)()).not.toThrow();
    expect(getEl("settingsProviderList").innerHTML).toContain("Gemini");
    expect(getEl("settingsProviderList").innerHTML).toContain("95%");

    await (CA.renderSettingsIntegrations as () => Promise<void>)();
    expect(getEl("settingsPolicySummary").innerHTML).toContain("review");
    expect(getEl("settingsRulesList").innerHTML).toContain("AGENTS.md");
  });

  it("exposes confirmUninstall and performUninstall with explicit keepData semantics", () => {
    const preloadSrc = readFileSync(resolve(DESKTOP_ROOT, "preload/index.cjs"), "utf8");
    const mainSrc = readFileSync(resolve(DESKTOP_ROOT, "main/index.cjs"), "utf8");
    const appSrc = readFileSync(resolve(DESKTOP_ROOT, "renderer/js/app.js"), "utf8");

    expect(preloadSrc).toContain('confirmUninstall: () => ipcRenderer.invoke("uninstall:confirm")');
    expect(preloadSrc).toContain('performUninstall: (keepData) => ipcRenderer.invoke("uninstall:perform", Boolean(keepData))');
    expect(appSrc).not.toContain("window.electron.ipcRenderer.sendSync");
    expect(appSrc).toContain("window.codeAgent.confirmUninstall()");
    expect(appSrc).toContain("window.codeAgent.performUninstall(Boolean(choice.keepData))");
    expect(mainSrc).toContain('if (result.response === 0) return { action: "keep", keepData: true };');
    expect(mainSrc).toContain('if (result.response === 1) return { action: "delete", keepData: false };');
    expect(mainSrc).toContain("if (!shouldKeepData)");
  });
});
