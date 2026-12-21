/**
 * Warp — Settings, Providers, MCP Integrations & Connection Diagnostics
 */
(function (global) {
  "use strict";

  const CA = (global.CodeAgent = global.CodeAgent || {});

  function renderSettingsProviders(deps = {}) {
    const { $, state, escapeHtml, rpc, toast } = CA;
    const { renderChrome, renderRightPanel } = deps;
    const el = $("settingsProviderList");
    if (!el) return;

    if (state.providers.length === 0) {
      el.innerHTML = `<div class="list-item-sub">No providers registered in daemon.</div>`;
      return;
    }

    el.innerHTML = state.providers
      .map((p) => {
        const h = state.providerHealth[p.id];
        const ok = h ? h.ok : false;
        const model = p.model || (Array.isArray(p.models) ? p.models[0] : "") || "";
        const compatKey = `${p.id}::${model}`;
        const compat = state.compatReports?.[compatKey];
        const keyStatus = p.apiKeyRef ? `Key: ${p.apiKeyRef}` : "No key required";
        return `
          <div class="info-card" style="padding:8px 10px;">
            <div class="info-row">
              <span class="v">${escapeHtml(p.label || p.id)} <span class="k mono">(${escapeHtml(p.kind)})</span></span>
              <div style="display:flex; align-items:center; gap:6px;">
                ${compat ? `<span class="badge tabular-nums">${compat.score}% ${escapeHtml(compat.level)}</span>` : ""}
                <span class="status-badge ${ok ? "completed" : "failed"}">${ok ? "Online" : "Offline"}</span>
              </div>
            </div>
            <div class="list-item-sub mono truncate">${escapeHtml(p.baseUrl)} · default: ${escapeHtml(model || "—")}</div>
            <div class="info-row" style="margin-top:6px;">
              <span class="list-item-sub mono">${escapeHtml(keyStatus)}</span>
              <div style="display:flex; gap:6px; flex-wrap:wrap;">
                <button type="button" class="msg-action-btn" data-cfg-health="${escapeHtml(p.id)}">Test Health</button>
                ${model ? `<button type="button" class="msg-action-btn" data-cfg-compat="${escapeHtml(compatKey)}">Run Compat</button>` : ""}
                <button type="button" class="msg-action-btn" data-cfg-edit-key="${escapeHtml(p.id)}">${p.apiKeyRef ? "Edit Key" : "Set Key"}</button>
                ${p.apiKeyRef ? `<button type="button" class="msg-action-btn" data-cfg-del-key="${escapeHtml(p.id)}">Delete Key</button>` : ""}
                <button type="button" class="msg-action-btn" data-cfg-del-provider="${escapeHtml(p.id)}">Delete</button>
              </div>
            </div>
            <div class="info-row" data-cfg-key-editor="${escapeHtml(p.id)}" style="display:none; margin-top:6px; gap:6px;">
              <input type="password" class="input" placeholder="Enter new API key…" data-cfg-key-input="${escapeHtml(p.id)}" style="flex:1; min-width:140px; padding:4px 8px; font-size:12px;" />
              <button type="button" class="msg-action-btn" data-cfg-key-save="${escapeHtml(p.id)}">Save</button>
              <button type="button" class="msg-action-btn" data-cfg-key-cancel="${escapeHtml(p.id)}">Cancel</button>
            </div>
          </div>
        `;
      })
      .join("");

    const refreshProviders = async () => {
      try {
        const list = await rpc.call("provider.list");
        if (Array.isArray(list)) state.providers = list;
      } catch {}
      renderChrome?.();
      renderRightPanel?.();
      renderSettingsProviders(deps);
    };

    el.querySelectorAll("[data-cfg-health]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const providerId = btn.dataset.cfgHealth;
        btn.disabled = true;
        btn.textContent = "Checking…";
        try {
          const res = await rpc.call("provider.health", { providerId });
          const health = res && typeof res === "object" && providerId in res ? res[providerId] : res;
          state.providerHealth[providerId] = health;
          toast(`${providerId}: ${health?.ok ? "Online" : health?.error || "Offline"}`, health?.ok ? "ok" : "warn");
          renderChrome?.();
          renderRightPanel?.();
        } catch (err) {
          toast(`Health check failed: ${err.message}`, "error");
        } finally {
          renderSettingsProviders(deps);
        }
      });
    });

    el.querySelectorAll("[data-cfg-compat]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const key = btn.dataset.cfgCompat;
        const [providerId, model] = key.split("::");
        btn.disabled = true;
        btn.textContent = "Testing…";
        try {
          const report = await rpc.call("compat.run", { providerId, model });
          state.compatReports[key] = report;
          toast(`Compat: ${model} scored ${report.score}% (${report.level})`, "ok");
        } catch (err) {
          toast(`Compat failed: ${err.message}`, "error");
        } finally {
          renderSettingsProviders(deps);
        }
      });
    });

    el.querySelectorAll("[data-cfg-edit-key]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.cfgEditKey;
        const editor = el.querySelector(`[data-cfg-key-editor="${id}"]`);
        const input = el.querySelector(`[data-cfg-key-input="${id}"]`);
        if (editor) editor.style.display = "flex";
        input?.focus();
      });
    });

    el.querySelectorAll("[data-cfg-key-cancel]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.cfgKeyCancel;
        const editor = el.querySelector(`[data-cfg-key-editor="${id}"]`);
        const input = el.querySelector(`[data-cfg-key-input="${id}"]`);
        if (input) input.value = "";
        if (editor) editor.style.display = "none";
      });
    });

    el.querySelectorAll("[data-cfg-key-save]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.cfgKeySave;
        const input = el.querySelector(`[data-cfg-key-input="${id}"]`);
        const apiKey = String(input?.value || "").trim();
        if (!apiKey) {
          toast("Enter an API key before saving.", "warn");
          return;
        }
        btn.disabled = true;
        try {
          await rpc.call("provider.setApiKey", { providerId: id, apiKey });
          if (input) input.value = "";
          toast(`Updated API key for ${id}`, "ok");
          await refreshProviders();
        } catch (err) {
          toast(`Failed to update API key: ${err.message}`, "error");
          btn.disabled = false;
        }
      });
    });

    el.querySelectorAll("[data-cfg-del-key]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.cfgDelKey;
        if (!window.confirm(`Delete the stored API key for "${id}"?`)) return;
        btn.disabled = true;
        try {
          await rpc.call("provider.deleteApiKey", { providerId: id });
          delete state.providerHealth[id];
          toast(`Deleted API key for ${id}`, "ok");
          await refreshProviders();
        } catch (err) {
          toast(`Failed to delete API key: ${err.message}`, "error");
          btn.disabled = false;
        }
      });
    });

    el.querySelectorAll("[data-cfg-del-provider]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.cfgDelProvider;
        if (!window.confirm(`Remove provider "${id}" and its stored API key?`)) return;
        btn.disabled = true;
        try {
          await rpc.call("provider.delete", { providerId: id });
          delete state.providerHealth[id];
          toast(`Removed provider ${id}`, "ok");
          await refreshProviders();
        } catch (err) {
          toast(`Failed to remove provider: ${err.message}`, "error");
          btn.disabled = false;
        }
      });
    });
  }

  async function renderSettingsIntegrations() {
    const { $, state, escapeHtml, rpc } = CA;
    const mcpEl = $("settingsMcpList");
    const rulesEl = $("settingsRulesList");
    const policyEl = $("settingsPolicySummary");

    if (policyEl) {
      const mode = state.policyMode || "review";
      const desc =
        mode === "turbo"
          ? "Auto-approves workspace edits and shell commands. Privileged/secret rules still apply."
          : mode === "auto"
            ? "Auto-approves file edits within workspace; asks before destructive or network commands."
            : "Asks for interactive approval before writes, installs, network, or destructive commands.";
      policyEl.innerHTML = `
        <div class="info-row"><span class="k">Policy Mode</span><span class="v mono">${escapeHtml(mode)}</span></div>
        <div class="list-item-sub" style="margin-top:4px;">${escapeHtml(desc)}</div>
      `;
    }

    if (rulesEl) {
      const tree = Array.isArray(state.projectTree) ? state.projectTree : [];
      const customFiles = tree.filter((e) => {
        const p = String(e.path || "").toLowerCase();
        return (
          p === "agents.md" ||
          p.includes(".agents/") ||
          p.includes(".gemini/") ||
          p.endsWith("skill.md") ||
          p.endsWith("mcp_config.json")
        );
      });

      if (!state.activeProject) {
        rulesEl.innerHTML = `<div class="list-item-sub">Open a workspace to inspect discovered rules, skills, and MCP configs.</div>`;
      } else if (customFiles.length === 0) {
        rulesEl.innerHTML = `<div class="list-item-sub">No AGENTS.md, .agents/skills, or mcp_config.json files detected in ${escapeHtml(state.activeProject.name)}.</div>`;
      } else {
        rulesEl.innerHTML = customFiles
          .slice(0, 12)
          .map(
            (f) => `
          <div class="info-card" style="padding:6px 10px;">
            <div class="info-row">
              <span class="v mono truncate">${escapeHtml(f.path)}</span>
              <span class="badge">${escapeHtml(f.type || "file")}</span>
            </div>
          </div>
        `,
          )
          .join("");
      }
    }

    if (mcpEl) {
      if (state.connectionStatus !== "connected") {
        mcpEl.innerHTML = `<div class="list-item-sub">Connect to the daemon to inspect MCP servers.</div>`;
        return;
      }
      mcpEl.innerHTML = `<div class="list-item-sub">Loading MCP servers…</div>`;
      try {
        const servers = await rpc.call("mcp.list", { projectId: state.activeProject?.id });
        const list = Array.isArray(servers) ? servers : [];
        if (list.length === 0) {
          mcpEl.innerHTML = `<div class="list-item-sub">No MCP servers configured. Add servers to <code>mcp_config.json</code>.</div>`;
          return;
        }
        mcpEl.innerHTML = list
          .map((s) => {
            const cmdLine = s.command ? [s.command, ...(s.args || [])].join(" ") : s.url || "stdio";
            const envLabel = Array.isArray(s.envKeys) && s.envKeys.length > 0 ? ` · env: ${s.envKeys.join(", ")}` : "";
            return `
              <div class="info-card" style="padding:8px 10px;">
                <div class="info-row">
                  <span class="v mono">${escapeHtml(s.name || s.id || "server")}</span>
                  <div style="display:flex; align-items:center; gap:6px;">
                    <span class="badge">${s.approved ? "Approved" : "Untrusted"}</span>
                    <span class="status-badge ${s.connected ? "completed" : "pending"}">${s.connected ? "Running" : s.eager ? "Eager (Stopped)" : "Lazy"}</span>
                  </div>
                </div>
                <div class="list-item-sub mono truncate" title="${escapeHtml(cmdLine)}">${escapeHtml(cmdLine)}${escapeHtml(envLabel)}</div>
                <div class="info-row" style="margin-top:6px;">
                  <span class="list-item-sub mono truncate">${escapeHtml(s.cwd || "Workspace root")}</span>
                  <div style="display:flex; gap:6px;">
                    ${
                      s.approved
                        ? `<button type="button" class="msg-action-btn" data-mcp-revoke="${escapeHtml(s.name)}">Revoke &amp; Stop</button>`
                        : `<button type="button" class="msg-action-btn" data-mcp-approve="${escapeHtml(s.name)}">Approve</button>`
                    }
                  </div>
                </div>
              </div>
            `;
          })
          .join("");

        mcpEl.querySelectorAll("[data-mcp-approve]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const name = btn.dataset.mcpApprove;
            try {
              await rpc.call("mcp.approve", { projectId: state.activeProject?.id, serverName: name });
              CA.toast(`Approved MCP server "${name}"`, "ok");
              void renderSettingsIntegrations();
            } catch (err) {
              CA.toast(`Approve failed: ${err.message}`, "error");
            }
          });
        });

        mcpEl.querySelectorAll("[data-mcp-revoke]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const name = btn.dataset.mcpRevoke;
            try {
              await rpc.call("mcp.revoke", { projectId: state.activeProject?.id, serverName: name });
              CA.toast(`Revoked & stopped MCP server "${name}"`, "warn");
              void renderSettingsIntegrations();
            } catch (err) {
              CA.toast(`Revoke failed: ${err.message}`, "error");
            }
          });
        });
      } catch (err) {
        mcpEl.innerHTML = `<div class="list-item-sub">Failed to load MCP servers: ${escapeHtml(err.message)}</div>`;
      }
    }
  }

  async function runConnectionDiagnostics() {
    const { $, state, rpc, toast } = CA;
    const stateEl = $("cfgDiagState");
    const rttEl = $("cfgDiagRtt");
    const svcEl = $("cfgDiagService");
    if (stateEl) stateEl.textContent = state.connectionStatus || "disconnected";
    if (state.connectionStatus !== "connected") {
      if (rttEl) rttEl.textContent = "—";
      if (svcEl) svcEl.textContent = "Not connected";
      return;
    }
    const t0 = performance.now();
    try {
      const res = await rpc.call("status");
      const rtt = Math.round(performance.now() - t0);
      if (rttEl) rttEl.textContent = `${rtt} ms`;
      if (svcEl) svcEl.textContent = `${res?.service || "daemon"} · ${res?.workspaces?.length ?? 0} ws · ${res?.providers?.length ?? 0} prov`;
    } catch (err) {
      if (rttEl) rttEl.textContent = "Error";
      if (svcEl) svcEl.textContent = err.message;
      toast(`Diagnostics failed: ${err.message}`, "error");
    }
  }

  CA.renderSettingsProviders = renderSettingsProviders;
  CA.renderSettingsIntegrations = renderSettingsIntegrations;
  CA.runConnectionDiagnostics = runConnectionDiagnostics;
})(window);
