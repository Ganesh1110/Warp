/**
 * Warp — Dedicated Management Screens (MCP Servers, Skills & Rules, Execution History)
 */
(function (global) {
  "use strict";

  const CA = (global.CodeAgent = global.CodeAgent || {});

  async function renderMcpScreen() {
    const { $, state, escapeHtml, Icons, rpc, toast } = CA;
    const body = $("mcpBody");
    const meta = $("mcpCountMeta");
    if (!body) return;

    if (state.connectionStatus !== "connected") {
      if (meta) meta.textContent = "Disconnected";
      body.innerHTML = `
        <div class="empty-hero">
          <div class="empty-hero-icon">${Icons.server ? Icons.server(20) : Icons.cpu(20)}</div>
          <h2>Daemon Not Connected</h2>
          <p>Connect to the local Warp daemon to inspect and approve workspace MCP servers.</p>
        </div>
      `;
      return;
    }

    if (!state.activeProject) {
      if (meta) meta.textContent = "No workspace";
      body.innerHTML = `
        <div class="empty-hero">
          <div class="empty-hero-icon">${Icons.server ? Icons.server(20) : Icons.cpu(20)}</div>
          <h2>No Active Workspace</h2>
          <p>Open a project folder to inspect <code>.agents/mcp_config.json</code> servers and manage startup approvals.</p>
        </div>
      `;
      return;
    }

    body.innerHTML = `<div class="list-item-sub">Loading MCP servers for ${escapeHtml(state.activeProject.name)}…</div>`;
    try {
      const servers = await rpc.call("mcp.list", { projectId: state.activeProject.id });
      const list = Array.isArray(servers) ? servers : [];
      if (meta) meta.textContent = `${list.length} server${list.length === 1 ? "" : "s"}`;

      if (list.length === 0) {
        body.innerHTML = `
          <div class="empty-hero">
            <div class="empty-hero-icon">${Icons.server ? Icons.server(20) : Icons.cpu(20)}</div>
            <h2>No MCP Servers Configured</h2>
            <p>Add stdio MCP servers in <code>.agents/mcp_config.json</code> inside your workspace. Workspace servers remain untrusted until explicitly approved.</p>
          </div>
        `;
        return;
      }

      body.innerHTML = `
        <div class="mgmt-stack">
          ${list
            .map((s) => {
              const cmdLine = [s.command, ...(s.args || [])].join(" ");
              const tools = Array.isArray(s.tools) ? s.tools : [];
              return `
                <div class="surface-card mgmt-card ${s.approved ? "is-approved" : "is-untrusted"}">
                  <div class="mgmt-card-header">
                    <div style="display:flex; align-items:center; gap:8px; min-width:0;">
                      <span class="status-dot ${s.connected ? "connected" : "connecting"}"></span>
                      <span class="mono" style="font-weight:var(--fw-semibold);">${escapeHtml(s.name)}</span>
                      <span class="status-badge ${s.approved ? "completed" : "awaiting_approval"}">${s.approved ? "Approved" : "Untrusted"}</span>
                      <span class="badge">${s.connected ? "Running" : s.eager ? "Eager (Stopped)" : "Lazy"}</span>
                    </div>
                    <div style="display:flex; gap:6px; flex-shrink:0;">
                      ${
                        s.approved
                          ? `<button type="button" class="btn-secondary-sm" data-mcp-screen-revoke="${escapeHtml(s.name)}">Revoke &amp; Stop</button>`
                          : `<button type="button" class="btn-primary-sm" data-mcp-screen-approve="${escapeHtml(s.name)}">Approve Server</button>`
                      }
                    </div>
                  </div>
                  <div class="mgmt-card-meta">
                    <div class="info-row"><span class="k">Executable</span><span class="v mono truncate">${escapeHtml(cmdLine || "—")}</span></div>
                    <div class="info-row"><span class="k">Working Dir</span><span class="v mono truncate">${escapeHtml(s.cwd || state.activeProject.rootPath)}</span></div>
                    <div class="info-row"><span class="k">Env Overrides</span><span class="v mono">${s.envKeys?.length ? escapeHtml(s.envKeys.join(", ")) : "None"}</span></div>
                    <div class="info-row"><span class="k">Tools (${tools.length})</span><span class="v mono truncate">${tools.length ? escapeHtml(tools.map((t) => t.name).join(", ")) : "Discovered after startup"}</span></div>
                  </div>
                </div>
              `;
            })
            .join("")}
        </div>
      `;

      body.querySelectorAll("[data-mcp-screen-approve]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const name = btn.dataset.mcpScreenApprove;
          btn.disabled = true;
          btn.textContent = "Approving…";
          try {
            await rpc.call("mcp.approve", { projectId: state.activeProject.id, serverName: name });
            toast(`Approved MCP server "${name}"`, "ok");
          } catch (err) {
            toast(`Approve failed: ${err.message}`, "error");
          } finally {
            void renderMcpScreen();
          }
        });
      });

      body.querySelectorAll("[data-mcp-screen-revoke]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const name = btn.dataset.mcpScreenRevoke;
          btn.disabled = true;
          btn.textContent = "Revoking…";
          try {
            await rpc.call("mcp.revoke", { projectId: state.activeProject.id, serverName: name });
            toast(`Revoked & stopped MCP server "${name}"`, "warn");
          } catch (err) {
            toast(`Revoke failed: ${err.message}`, "error");
          } finally {
            void renderMcpScreen();
          }
        });
      });
    } catch (err) {
      body.innerHTML = `<div class="list-item-sub">Failed to load MCP servers: ${escapeHtml(err.message)}</div>`;
    }
  }

  function renderSkillsScreen(deps = {}) {
    const { $, state, escapeHtml, Icons } = CA;
    const { openProjectFileInEditor } = deps;
    const body = $("skillsBody");
    const meta = $("skillsCountMeta");
    if (!body) return;

    if (!state.activeProject) {
      if (meta) meta.textContent = "No workspace";
      body.innerHTML = `
        <div class="empty-hero">
          <div class="empty-hero-icon">${Icons.book ? Icons.book(20) : Icons.file(20)}</div>
          <h2>No Active Workspace</h2>
          <p>Open a project folder to inspect workspace rules (<code>AGENTS.md</code>, <code>.agents/rules/</code>) and skills (<code>SKILL.md</code>).</p>
        </div>
      `;
      return;
    }

    const tree = Array.isArray(state.projectTree) ? state.projectTree : [];
    const items = tree
      .filter((e) => {
        if (e.type !== "file") return false;
        const p = String(e.path || "").toLowerCase();
        return p === "agents.md" || p.includes(".agents/") || p.includes(".gemini/") || p.endsWith("skill.md");
      })
      .map((e) => {
        const p = String(e.path || "").toLowerCase();
        const kind = p.includes("skill") ? "skill" : p.includes("mcp") ? "config" : "rule";
        return { path: e.path, kind, scope: "Workspace" };
      });

    if (meta) meta.textContent = `${items.length} customization${items.length === 1 ? "" : "s"}`;

    const query = (state.skillsSearch || "").trim().toLowerCase();
    const filter = state.skillsFilter || "all";
    const filtered = items.filter((it) => {
      if (filter !== "all" && it.kind !== filter) return false;
      if (query && !it.path.toLowerCase().includes(query)) return false;
      return true;
    });

    body.innerHTML = `
      <div class="mgmt-toolbar">
        <input type="text" class="input-sm" id="skillsSearchInput" placeholder="Search skills &amp; rules..." value="${escapeHtml(state.skillsSearch || "")}" style="max-width:300px;" />
        <div class="segmented" role="tablist" aria-label="Filter Skills and Rules">
          <button type="button" class="segmented-btn ${filter === "all" ? "active" : ""}" data-skill-filter="all">All (${items.length})</button>
          <button type="button" class="segmented-btn ${filter === "rule" ? "active" : ""}" data-skill-filter="rule">Rules</button>
          <button type="button" class="segmented-btn ${filter === "skill" ? "active" : ""}" data-skill-filter="skill">Skills</button>
        </div>
      </div>
      ${
        filtered.length === 0
          ? `<div class="surface-card empty-inline">No matching skills or rules found in ${escapeHtml(state.activeProject.name)}.</div>`
          : `<div class="mgmt-stack">
               ${filtered
                 .map(
                   (it) => `
                 <div class="surface-card mgmt-row-card">
                   <div style="display:flex; align-items:center; gap:8px; min-width:0;">
                     <span class="badge">${escapeHtml(it.kind.toUpperCase())}</span>
                     <span class="mono truncate">${escapeHtml(it.path)}</span>
                     <span class="pill-meta">${escapeHtml(it.scope)}</span>
                   </div>
                   <button type="button" class="btn-secondary-sm" data-skill-open="${escapeHtml(it.path)}">Open in Editor</button>
                 </div>
               `,
                 )
                 .join("")}
             </div>`
      }
    `;

    $("skillsSearchInput")?.addEventListener("input", (e) => {
      state.skillsSearch = e.target.value;
      renderSkillsScreen(deps);
    });
    body.querySelectorAll("[data-skill-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.skillsFilter = btn.dataset.skillFilter;
        renderSkillsScreen(deps);
      });
    });
    body.querySelectorAll("[data-skill-open]").forEach((btn) => {
      btn.addEventListener("click", () => openProjectFileInEditor?.(btn.dataset.skillOpen));
    });
  }

  function renderHistoryScreen(deps = {}) {
    const { $, state, escapeHtml, Icons } = CA;
    const { loadSession, setViewMode } = deps;
    const body = $("historyBody");
    const meta = $("historyCountMeta");
    if (!body) return;

    const all = state.sessions || [];
    if (meta) meta.textContent = `${all.length} run${all.length === 1 ? "" : "s"}`;

    const query = (state.historySearch || "").trim().toLowerCase();
    const filter = state.historyFilter || "all";
    const filtered = all.filter((s) => {
      if (filter !== "all" && s.status !== filter) return false;
      if (query && !String(s.title || s.id).toLowerCase().includes(query)) return false;
      return true;
    });

    body.innerHTML = `
      <div class="mgmt-toolbar">
        <input type="text" class="input-sm" id="historySearchInput" placeholder="Search execution history..." value="${escapeHtml(state.historySearch || "")}" style="max-width:300px;" />
        <div class="segmented" role="tablist" aria-label="Filter Execution Status">
          <button type="button" class="segmented-btn ${filter === "all" ? "active" : ""}" data-hist-filter="all">All (${all.length})</button>
          <button type="button" class="segmented-btn ${filter === "completed" ? "active" : ""}" data-hist-filter="completed">Completed</button>
          <button type="button" class="segmented-btn ${filter === "failed" ? "active" : ""}" data-hist-filter="failed">Failed</button>
          <button type="button" class="segmented-btn ${filter === "running" ? "active" : ""}" data-hist-filter="running">Running</button>
        </div>
      </div>
      ${
        filtered.length === 0
          ? `<div class="empty-hero">
               <div class="empty-hero-icon">${Icons.history ? Icons.history(20) : Icons.sessions(20)}</div>
               <h2>No Matching Executions</h2>
               <p>Run an agent task in the AI Workspace to populate execution history.</p>
             </div>`
          : `<div class="mgmt-stack">
               ${filtered
                 .map((s) => {
                   const st = s.status || "idle";
                   return `
                     <div class="surface-card mgmt-row-card">
                       <div style="display:flex; align-items:center; gap:8px; min-width:0; flex:1;">
                         <span class="status-badge ${escapeHtml(st)}">${escapeHtml(st.replace("_", " "))}</span>
                         <span class="truncate" style="font-weight:var(--fw-medium);">${escapeHtml(s.title || s.id)}</span>
                         <span class="pill-meta mono tabular-nums">${CA.formatRelativeTime(s.updated_at || s.created_at)}</span>
                       </div>
                       <button type="button" class="btn-secondary-sm" data-hist-open="${escapeHtml(s.id)}">Open Session</button>
                     </div>
                   `;
                 })
                 .join("")}
             </div>`
      }
    `;

    $("historySearchInput")?.addEventListener("input", (e) => {
      state.historySearch = e.target.value;
      renderHistoryScreen(deps);
    });
    body.querySelectorAll("[data-hist-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.historyFilter = btn.dataset.histFilter;
        renderHistoryScreen(deps);
      });
    });
    body.querySelectorAll("[data-hist-open]").forEach((btn) => {
      btn.addEventListener("click", () => {
        loadSession?.(btn.dataset.histOpen);
        setViewMode?.("agent");
      });
    });
  }

  CA.renderMcpScreen = renderMcpScreen;
  CA.renderSkillsScreen = renderSkillsScreen;
  CA.renderHistoryScreen = renderHistoryScreen;
})(window);
