/**
 * Code Agent — Main Desktop IDE Controller
 */
(function (global) {
  const CA = global.CodeAgent;
  const { $, escapeHtml, Icons, state, rpc, storage, toast, copyText, renderMarkdown, highlightCode } = CA;

  // ── Responsive / drawer state (ephemeral, not persisted) ──────────────────
  const NARROW_MAX_WIDTH = 980;
  const COMPACT_MAX_WIDTH = 1100;
  let drawerSidebarOpen = false;
  let drawerRightOpen = false;
  let wasNarrow = null;
  let lastCenteredView = null;

  const isNarrowLayout = () => window.innerWidth <= NARROW_MAX_WIDTH;

  // ── Icon Hydration ────────────────────────────────────────────────────────
  function mountStaticIcons() {
    $("toggleSidebarBtn").innerHTML = Icons.sidebarLeft(16);
    $("brandMark").innerHTML = Icons.warp(13);
    $("cmdPaletteBtn").innerHTML = Icons.search(15);
    $("toggleRightBtn").innerHTML = Icons.sidebarRight(16);
    $("settingsBtn").innerHTML = Icons.settings(15);
    $("sidebarNewChatBtn").innerHTML = Icons.plus(15);
    $("terminalCloseBtn").innerHTML = Icons.close(13);
    $("closeRightBtn").innerHTML = Icons.close(14);
    $("closeSettingsBtn").innerHTML = Icons.close(14);
    $("closeAddProviderBtn").innerHTML = Icons.close(14);

    const railMap = {
      chat: Icons.chat(17),
      sessions: Icons.sessions(17),
      explorer: Icons.folder(17),
      git: Icons.code(17),
      search: Icons.search(17),
      approvals: Icons.shield(17),
    };
    document.querySelectorAll(".rail-btn[data-rail]").forEach((btn) => {
      const badge = btn.querySelector(".rail-badge");
      btn.innerHTML = railMap[btn.dataset.rail] || "";
      if (badge) btn.appendChild(badge);
    });
    $("railTerminalBtn").innerHTML = Icons.terminal(17);
    updateThemeIcon();
  }

  // ── Theme ─────────────────────────────────────────────────────────────────
  function applyTheme(theme) {
    state.theme = theme === "light" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", state.theme);
    document.documentElement.classList.toggle("light-mode", state.theme === "light");
    storage.set("theme", state.theme);
    updateThemeIcon();
  }

  function updateThemeIcon() {
    const btn = $("themeToggleBtn");
    if (btn) btn.innerHTML = state.theme === "dark" ? Icons.sun(15) : Icons.moon(15);
  }

  // ── Layout Toggles & Resizing ─────────────────────────────────────────────
  function applyLayoutState() {
    const narrow = isNarrowLayout();
    document.body.classList.toggle("is-narrow", narrow);
    document.body.classList.toggle("is-compact", window.innerWidth <= COMPACT_MAX_WIDTH);

    // Reset transient drawers whenever we cross the responsive breakpoint.
    if (narrow !== wasNarrow) {
      drawerSidebarOpen = false;
      drawerRightOpen = false;
      wasNarrow = narrow;
    }

    const leftSidebar = $("leftSidebar");
    const rightPanel = $("rightPanel");

    if (narrow) {
      // Side panels become slide-over drawers, closed by default.
      leftSidebar.classList.remove("collapsed");
      leftSidebar.classList.toggle("drawer-open", drawerSidebarOpen);
      rightPanel.classList.remove("collapsed");
      rightPanel.classList.toggle("drawer-open", drawerRightOpen);
      $("toggleSidebarBtn").classList.toggle("active", drawerSidebarOpen);
      $("toggleRightBtn").classList.toggle("active", drawerRightOpen);
      $("leftResizeHandle").classList.add("hidden");
      $("rightResizeHandle").classList.add("hidden");
    } else {
      leftSidebar.classList.remove("drawer-open");
      rightPanel.classList.remove("drawer-open");
      leftSidebar.classList.toggle("collapsed", state.sidebarCollapsed);
      rightPanel.classList.toggle("collapsed", state.rightCollapsed);
      $("toggleSidebarBtn").classList.toggle("active", !state.sidebarCollapsed);
      $("toggleRightBtn").classList.toggle("active", !state.rightCollapsed);
      $("leftResizeHandle").classList.toggle("hidden", state.sidebarCollapsed);
      $("rightResizeHandle").classList.toggle("hidden", state.rightCollapsed);
    }

    const scrim = $("drawerScrim");
    if (scrim) scrim.classList.toggle("visible", narrow && (drawerSidebarOpen || drawerRightOpen));

    $("terminalPanel").classList.toggle("collapsed", state.terminalCollapsed);
    $("terminalResizeHandle").classList.toggle("hidden", state.terminalCollapsed);
    $("railTerminalBtn").classList.toggle("active", !state.terminalCollapsed);
    $("navTerminalBtn")?.classList.toggle("active", !state.terminalCollapsed);

    const homePane = $("homePane");
    const projectsPane = $("projectsPane");
    const agentPane = $("agentPane");
    const editorPane = $("editorPane");
    const controlPane = $("controlPane");
    const changesPane = $("changesPane");
    const knowledgePane = $("knowledgePane");
    const modelsPane = $("modelsPane");
    const mcpPane = $("mcpPane");
    const skillsPane = $("skillsPane");
    const historyPane = $("historyPane");

    homePane?.classList.toggle("hidden", state.viewMode !== "home");
    projectsPane.classList.toggle("hidden", state.viewMode !== "projects");
    agentPane.classList.toggle("hidden", state.viewMode !== "agent" && state.viewMode !== "split");
    editorPane.classList.toggle("hidden", state.viewMode !== "editor" && state.viewMode !== "split");
    controlPane.classList.toggle("hidden", state.viewMode !== "control");
    changesPane.classList.toggle("hidden", state.viewMode !== "changes");
    knowledgePane.classList.toggle("hidden", state.viewMode !== "knowledge");
    modelsPane.classList.toggle("hidden", state.viewMode !== "models");
    mcpPane?.classList.toggle("hidden", state.viewMode !== "mcp");
    skillsPane?.classList.toggle("hidden", state.viewMode !== "skills");
    historyPane?.classList.toggle("hidden", state.viewMode !== "history");

    document.querySelectorAll("[data-view-mode]").forEach((btn) => {
      const active = btn.dataset.viewMode === state.viewMode;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-selected", String(active));
    });

    // On narrow screens the view strip scrolls — keep the active tab in view.
    if (narrow) {
      const strip = document.querySelector(".topbar-center");
      const activeTab = strip && strip.querySelector(".segmented-btn.active");
      if (strip && activeTab && lastCenteredView !== state.viewMode) {
        const c = strip.getBoundingClientRect();
        const b = activeTab.getBoundingClientRect();
        strip.scrollLeft += b.left - c.left - (c.width - b.width) / 2;
        lastCenteredView = state.viewMode;
      }
    } else {
      lastCenteredView = null;
    }
  }

  function setupResizers() {
    const makeHorizontalResizer = (handleEl, targetEl, invert, minW, maxW) => {
      let dragging = false;
      let startX = 0;
      let startW = 0;

      handleEl.addEventListener("mousedown", (e) => {
        dragging = true;
        startX = e.clientX;
        startW = targetEl.getBoundingClientRect().width;
        handleEl.classList.add("dragging");
        document.body.style.cursor = "col-resize";
        e.preventDefault();
      });

      window.addEventListener("mousemove", (e) => {
        if (!dragging) return;
        const delta = invert ? startX - e.clientX : e.clientX - startX;
        const next = Math.max(minW, Math.min(maxW, startW + delta));
        targetEl.style.width = `${next}px`;
      });

      window.addEventListener("mouseup", () => {
        if (!dragging) return;
        dragging = false;
        handleEl.classList.remove("dragging");
        document.body.style.cursor = "";
      });
    };

    makeHorizontalResizer($("leftResizeHandle"), $("leftSidebar"), false, 200, 420);
    makeHorizontalResizer($("rightResizeHandle"), $("rightPanel"), true, 220, 440);

    // Terminal vertical resize
    const termHandle = $("terminalResizeHandle");
    const termPanel = $("terminalPanel");
    let termDragging = false;
    let termStartY = 0;
    let termStartH = 0;

    termHandle.addEventListener("mousedown", (e) => {
      termDragging = true;
      termStartY = e.clientY;
      termStartH = termPanel.getBoundingClientRect().height;
      termHandle.classList.add("dragging");
      document.body.style.cursor = "row-resize";
      e.preventDefault();
    });

    window.addEventListener("mousemove", (e) => {
      if (!termDragging) return;
      const next = Math.max(100, Math.min(440, termStartH + (termStartY - e.clientY)));
      termPanel.style.height = `${next}px`;
    });

    const savedTermH = Number(storage.get("terminalHeight"));
    if (savedTermH >= 100 && savedTermH <= 440) {
      termPanel.style.height = `${savedTermH}px`;
    }

    window.addEventListener("mouseup", () => {
      if (!termDragging) return;
      termDragging = false;
      termHandle.classList.remove("dragging");
      document.body.style.cursor = "";
      const h = Math.round(termPanel.getBoundingClientRect().height);
      if (h >= 100 && h <= 440) storage.set("terminalHeight", h);
    });
  }

  // ── Uninstall ───────────────────────────────────────────────────────────────
  async function handleUninstall() {
    if (!window.codeAgent?.confirmUninstall || !window.codeAgent?.performUninstall) {
      toast("Uninstall is only available in the desktop app.", "warn");
      return;
    }
    const choice = await window.codeAgent.confirmUninstall();
    if (!choice || choice.action === "cancel") return;
    await window.codeAgent.performUninstall(Boolean(choice.keepData));
  }

// ── Topbar & Status Bar Sync ──────────────────────────────────────────────
  function renderChrome() {
    const ws = CA.getActiveWorkspace();
    const prov = CA.getActiveProvider();
    const session = CA.getActiveSession();

    $("topbarWorkspaceName").textContent = ws ? ws.name : "No workspace";
    $("topbarWorkspaceId").textContent = ws ? ws.id.slice(0, 6) : "Open";
    $("sidebarWorkspacePath").textContent = ws ? ws.path : "Not open";
    $("statusBarWorkspaceText").textContent = ws ? `Workspace: ${ws.name}` : "Workspace: —";

    const modelText = state.activeModelId || (prov && prov.model) || "No model";
    const provText = prov ? prov.label || prov.id : state.activeProviderId || "—";
    $("topbarModelName").textContent = modelText;
    $("topbarProviderName").textContent = provText;
    $("statusBarModelText").textContent = `Model: ${modelText} (${provText})`;

    // Connection
    const st = state.connectionStatus;
    const dotClass = st === "connected" ? "connected" : st === "connecting" ? "connecting" : "";
    $("topbarConnDot").className = `status-dot ${dotClass}`;
    $("statusBarConnDot").className = `status-dot ${dotClass}`;
    const connText = st === "connected" ? "Connected" : st === "connecting" ? "Connecting…" : "Disconnected";
    $("topbarConnLabel").textContent = connText;
    $("statusBarConnText").textContent = connText;

    const execBadge = $("topbarExecBadge");
    if (execBadge) {
      const ts = state.taskStatus || "idle";
      execBadge.textContent = ts.replace("_", " ");
      execBadge.className = `status-badge ${ts}`;
    }

    // Session & Task Status
    $("sessionTitleLabel").textContent = session ? session.title || "Session" : "New Session";
    $("sessionModeBadge").textContent = `${state.agentMode.toUpperCase()} · ${state.policyMode.toUpperCase()}`;
    $("composerModeSelect").value = state.agentMode;
    $("composerPolicySelect").value = state.policyMode;

    const isRunning = state.taskStatus === "running" || state.taskStatus === "awaiting_approval";
    $("sessionStatusDot").className = `status-dot ${isRunning ? "running" : st === "connected" ? "connected" : ""}`;
    $("statusBarTaskText").textContent =
      state.taskStatus === "running"
        ? "Agent Running"
        : state.taskStatus === "awaiting_approval"
          ? "Awaiting Approval"
          : state.taskStatus === "completed"
            ? "Completed"
            : state.taskStatus === "failed"
              ? "Failed"
              : "Idle";

    $("sendTaskBtn").classList.toggle("hidden", isRunning);
    $("stopTaskBtn").classList.toggle("hidden", !isRunning);

    // Approvals badge
    const pendingCount = state.pendingApprovals.length;
    $("topbarApprovalBtn").classList.toggle("hidden", pendingCount === 0);
    $("topbarApprovalCount").textContent = String(pendingCount);
    $("railApprovalBadge").classList.toggle("hidden", pendingCount === 0);
    $("railApprovalBadge").textContent = String(pendingCount);

    // Terminal count
    $("statusBarTerminalText").textContent = `Terminal: ${state.terminalStreams.size}`;
  }

  // ── Model Selector Population ─────────────────────────────────────────────
  function renderModelSelect() {
    const select = $("composerModelSelect");
    const formatOptLabel = (pid, mid, baseLabel) => {
      const rep = state.compatReports?.[`${pid}::${mid}`];
      if (!rep) return baseLabel;
      const tag =
        rep.level === "agent_compatible"
          ? "Lab: Ready"
          : rep.level === "incompatible"
            ? "Lab: Incompatible"
            : `Lab: ${rep.score}%`;
      return `${baseLabel} [${tag}]`;
    };

    const options = [];
    for (const p of state.providers) {
      const models = state.modelsByProvider[p.id] || [];
      if (models.length > 0) {
        for (const m of models) {
          options.push({
            value: `${p.id}::${m.id}`,
            label: formatOptLabel(p.id, m.id, `${m.label || m.id} (${p.label || p.id})`),
          });
        }
      } else if (p.model) {
        options.push({
          value: `${p.id}::${p.model}`,
          label: formatOptLabel(p.id, p.model, `${p.model} (${p.label || p.id})`),
        });
      }
    }

    if (options.length === 0) {
      select.innerHTML = `<option value="">No models available</option>`;
      return;
    }

    const currentVal = `${state.activeProviderId}::${state.activeModelId}`;
    select.innerHTML = options
      .map(
        (o) =>
          `<option value="${escapeHtml(o.value)}" ${o.value === currentVal ? "selected" : ""}>${escapeHtml(o.label)}</option>`,
      )
      .join("");

    if (!options.some((o) => o.value === currentVal)) {
      const [pid, mid] = options[0].value.split("::");
      state.activeProviderId = pid;
      state.activeModelId = mid;
      storage.set("activeProviderId", pid);
      storage.set("activeModelId", mid);
    }
  }

  // ── Left Sidebar Rendering ────────────────────────────────────────────────
  function renderSidebar() {
    const body = $("sidebarBody");
    const titleEl = $("sidebarTitle");
    const sec = state.sidebarSection;

    document.querySelectorAll(".rail-btn[data-rail]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.rail === sec);
    });

    if (sec === "chat") {
      titleEl.textContent = "Agent Chat";
      const recent = state.sessions.slice(0, 10);
      body.innerHTML = `
        <div class="section-label">Recent Workspaces</div>
        <div id="sbRecentWs">
          ${
            state.recentWorkspaces.length === 0
              ? `<div class="list-item-sub" style="padding:4px 8px;">No recent workspaces</div>`
              : state.recentWorkspaces
                  .map(
                    (w) => `
                <div class="list-item ${w.path === (CA.getActiveWorkspace()?.path || "") ? "active" : ""}" data-open-ws="${escapeHtml(w.path)}">
                  ${Icons.folder(14)}
                  <div class="list-item-main">
                    <div class="list-item-title">${escapeHtml(w.name)}</div>
                    <div class="list-item-sub mono">${escapeHtml(w.path)}</div>
                  </div>
                  <button type="button" class="list-item-del" data-del-ws="${escapeHtml(w.path)}" title="Remove project">${Icons.trash(12)}</button>
                </div>
              `,
                  )
                  .join("")
          }
        </div>
        <div class="section-label" style="margin-top:8px;">Recent Sessions</div>
        <div>
          ${
            recent.length === 0
              ? `<div class="list-item-sub" style="padding:4px 8px;">No sessions yet</div>`
              : recent
                  .map(
                    (s) => `
                <div class="list-item ${s.id === state.activeSessionId ? "active" : ""}" data-session-id="${escapeHtml(s.id)}">
                  ${Icons.chat(14)}
                  <div class="list-item-main">
                    <div class="list-item-title">${escapeHtml(s.title || s.id.slice(0, 12))}</div>
                    <div class="list-item-sub">${escapeHtml(s.status)} · ${CA.formatRelative(s.updated_at)}</div>
                  </div>
                  <button type="button" class="list-item-del" data-del-session="${escapeHtml(s.id)}" title="Delete chat">${Icons.trash(12)}</button>
                </div>
              `,
                  )
                  .join("")
          }
        </div>
      `;
      body.querySelectorAll("[data-del-ws]").forEach((btn) => {
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          removeWorkspaceOrProject(btn.dataset.delWs);
        });
      });
      body.querySelectorAll("[data-open-ws]").forEach((el) => {
        el.addEventListener("click", () => openWorkspaceByPath(el.dataset.openWs));
      });
      body.querySelectorAll("[data-del-session]").forEach((btn) => {
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          deleteSessionById(btn.dataset.delSession);
        });
      });
      body.querySelectorAll("[data-session-id]").forEach((el) => {
        el.addEventListener("click", () => loadSession(el.dataset.sessionId));
      });
      return;
    }

    if (sec === "sessions") {
      titleEl.textContent = "Agent Sessions";
      body.innerHTML = `
        <input type="text" class="input-sm" id="sessionSearchInput" placeholder="Filter sessions..." style="margin-bottom:8px;" />
        <div id="sessionFilterList"></div>
      `;
      const renderFiltered = (q = "") => {
        const list = state.sessions.filter(
          (s) =>
            !q ||
            (s.title || "").toLowerCase().includes(q) ||
            (s.model || "").toLowerCase().includes(q) ||
            s.id.toLowerCase().includes(q),
        );
        $("sessionFilterList").innerHTML =
          list.length === 0
            ? `<div class="list-item-sub" style="padding:8px;">No matching sessions</div>`
            : list
                .map(
                  (s) => `
              <div class="list-item ${s.id === state.activeSessionId ? "active" : ""}" data-session-id="${escapeHtml(s.id)}">
                ${Icons.sessions(14)}
                <div class="list-item-main">
                  <div class="list-item-title">${escapeHtml(s.title || "Untitled")}</div>
                  <div class="list-item-sub">${escapeHtml(s.model || "—")} · ${escapeHtml(s.status)}</div>
                </div>
                <button type="button" class="list-item-del" data-del-session="${escapeHtml(s.id)}" title="Delete chat">${Icons.trash(12)}</button>
              </div>
            `,
                )
                .join("");
        $("sessionFilterList")
          .querySelectorAll("[data-del-session]")
          .forEach((btn) =>
            btn.addEventListener("click", (e) => {
              e.stopPropagation();
              deleteSessionById(btn.dataset.delSession);
            }),
          );
        $("sessionFilterList")
          .querySelectorAll("[data-session-id]")
          .forEach((el) => el.addEventListener("click", () => loadSession(el.dataset.sessionId)));
      };
      renderFiltered();
      $("sessionSearchInput").addEventListener("input", (e) =>
        renderFiltered(e.target.value.trim().toLowerCase()),
      );
      return;
    }

    if (sec === "explorer") {
      titleEl.textContent = "Workspace Explorer";
      const open = state.openFiles;
      const refs = [...state.referencedFiles];
      const mods = [...state.modifiedFiles];
      body.innerHTML = `
        <div class="section-label">Open in Editor (${open.length})</div>
        ${
          open.length === 0
            ? `<div class="list-item-sub" style="padding:4px 8px;">No open files</div>`
            : open
                .map(
                  (f) => `
              <div class="list-item ${f.path === state.activeFilePath ? "active" : ""}" data-open-file="${escapeHtml(f.path)}">
                ${Icons.file(14)}
                <div class="list-item-main">
                  <div class="list-item-title">${escapeHtml(f.name)}</div>
                  <div class="list-item-sub mono">${escapeHtml(f.path)}</div>
                </div>
              </div>
            `,
                )
                .join("")
        }
        <div class="section-label" style="margin-top:8px;">Modified Files (${mods.length})</div>
        ${
          mods.length === 0
            ? `<div class="list-item-sub" style="padding:4px 8px;">None in current session</div>`
            : mods
                .map(
                  (p) => `
              <div class="list-item" data-attach-file="${escapeHtml(p)}">
                ${Icons.file(14)}
                <div class="list-item-main">
                  <div class="list-item-title mono">${escapeHtml(p)}</div>
                </div>
              </div>
            `,
                )
                .join("")
        }
        <div class="section-label" style="margin-top:8px;">Project Files (${state.projectTree.length})</div>
        ${
          state.projectTree.length === 0
            ? `<div class="list-item-sub" style="padding:4px 8px;">Open a project to browse files</div>`
            : state.projectTree
                .filter((e) => e.type === "file")
                .slice(0, 80)
                .map(
                  (e) => `
              <div class="list-item" data-project-file="${escapeHtml(e.path)}">
                ${Icons.file(14)}
                <div class="list-item-main">
                  <div class="list-item-title mono">${escapeHtml(e.path)}</div>
                </div>
              </div>
            `,
                )
                .join("")
        }
        <div class="section-label" style="margin-top:8px;">Referenced Files (${refs.length})</div>
        ${
          refs.length === 0
            ? `<div class="list-item-sub" style="padding:4px 8px;">Files read by agent appear here</div>`
            : refs
                .map(
                  (p) => `
              <div class="list-item" data-attach-file="${escapeHtml(p)}">
                ${Icons.file(14)}
                <div class="list-item-main">
                  <div class="list-item-title mono">${escapeHtml(p)}</div>
                </div>
              </div>
            `,
                )
                .join("")
        }
      `;
      body.querySelectorAll("[data-open-file]").forEach((el) => {
        el.addEventListener("click", () => {
          state.activeFilePath = el.dataset.openFile;
          if (state.viewMode === "agent") state.viewMode = "split";
          applyLayoutState();
          renderEditor();
        });
      });
      body.querySelectorAll("[data-project-file]").forEach((el) => {
        el.addEventListener("click", () => openProjectFileInEditor(el.dataset.projectFile));
      });
      body.querySelectorAll("[data-attach-file]").forEach((el) => {
        el.addEventListener("click", () => attachFileToComposer(el.dataset.attachFile));
      });
      return;
    }

    if (sec === "git") {
      titleEl.textContent = "Git Source Control";
      const gs = state.gitStatus;
      if (!state.activeProject) {
        body.innerHTML = `<div class="list-item-sub" style="padding:8px;">Open a project to inspect Git status.</div>`;
        return;
      }
      if (!gs || !gs.isRepo) {
        body.innerHTML = `
          <div class="list-item-sub" style="padding:8px;">Not a Git repository (or status not loaded).</div>
          <button type="button" class="btn-secondary-sm" id="sbGitRefreshBtn" style="width:100%;">Refresh Git Status</button>
        `;
        $("sbGitRefreshBtn")?.addEventListener("click", refreshProjectContext);
        return;
      }
      body.innerHTML = `
        <div class="info-card" style="margin-bottom:8px;">
          <div class="info-row">
            <span class="k">Branch</span>
            <span class="v mono">${escapeHtml(gs.branch || "HEAD")}</span>
          </div>
          <div class="info-row">
            <span class="k">Status</span>
            <span class="status-badge ${gs.clean ? "completed" : "awaiting_approval"}">${gs.clean ? "Clean" : `${gs.entries.length} changed`}</span>
          </div>
        </div>
        <button type="button" class="btn-secondary-sm" id="sbGitRefreshBtn" style="width:100%; margin-bottom:8px;">Refresh Git Status</button>
        <div class="section-label">Changed Files (${gs.entries.length})</div>
        ${
          gs.entries.length === 0
            ? `<div class="list-item-sub" style="padding:4px 8px;">Working tree clean</div>`
            : gs.entries
                .map(
                  (e) => `
              <div class="list-item" data-git-diff-path="${escapeHtml(e.path)}">
                <span class="status-badge pending">${escapeHtml(e.status)}</span>
                <div class="list-item-main">
                  <div class="list-item-title mono">${escapeHtml(e.path)}</div>
                </div>
                <button type="button" class="btn-secondary-sm" data-git-revert-path="${escapeHtml(e.path)}" title="Revert file changes" style="padding:2px 6px; font-size:11px; flex-shrink:0;">Revert</button>
              </div>
            `,
                )
                .join("")
        }
      `;
      $("sbGitRefreshBtn")?.addEventListener("click", refreshProjectContext);
      body.querySelectorAll("[data-git-revert-path]").forEach((btn) => {
        btn.addEventListener("click", async (event) => {
          event.stopPropagation();
          const relPath = btn.dataset.gitRevertPath;
          if (!relPath || !state.activeProject) return;
          if (!window.confirm(`Revert all uncommitted changes to ${relPath}?`)) return;
          try {
            await rpc.call("project.revertFile", { projectId: state.activeProject.id, path: relPath });
            toast(`Reverted ${relPath}`, "ok");
            await refreshProjectContext();
          } catch (err) {
            toast(`Failed to revert ${relPath}: ${err.message}`, "error");
          }
        });
      });
      body.querySelectorAll("[data-git-diff-path]").forEach((el) => {
        el.addEventListener("click", async () => {
          try {
            const res = await rpc.call("project.gitDiff", { projectId: state.activeProject.id, path: el.dataset.gitDiffPath });
            if (res && res.diff) {
              const lines = res.diff.split("\n");
              const chg = {
                id: `git-${Date.now()}`,
                path: el.dataset.gitDiffPath,
                tool: "git_diff",
                kind: "diff",
                diffText: res.diff,
                added: lines.filter((l) => l.startsWith("+") && !l.startsWith("+++")).length,
                removed: lines.filter((l) => l.startsWith("-") && !l.startsWith("---")).length,
                ts: Date.now(),
                reviewed: false,
              };
              state.codeChanges.push(chg);
              state.activeChangeId = chg.id;
              setViewMode("changes");
            } else {
              toast("No unstaged diff for this file", "info");
            }
          } catch (err) {
            toast(`Git diff failed: ${err.message}`, "error");
          }
        });
      });
      return;
    }

    if (sec === "search") {
      titleEl.textContent = "Search Conversation";
      body.innerHTML = `
        <input type="text" class="input-sm" id="msgSearchInput" placeholder="Search current session..." style="margin-bottom:8px;" />
        <div id="msgSearchResults"></div>
      `;
      $("msgSearchInput").addEventListener("input", (e) => {
        const q = e.target.value.trim().toLowerCase();
        const container = $("msgSearchResults");
        if (!q) {
          container.innerHTML = `<div class="list-item-sub" style="padding:8px;">Type to search messages and tool calls</div>`;
          return;
        }
        const matches = state.timeline.filter((item) => {
          const hay = `${item.text || ""} ${item.tool || ""} ${JSON.stringify(item.arguments || "")}`.toLowerCase();
          return hay.includes(q);
        });
        container.innerHTML =
          matches.length === 0
            ? `<div class="list-item-sub" style="padding:8px;">No matches</div>`
            : matches
                .slice(0, 30)
                .map(
                  (m) => `
              <div class="list-item" data-jump-item="${escapeHtml(m.id)}">
                <div class="list-item-main">
                  <div class="list-item-title">${escapeHtml(m.kind === "tool" ? m.tool : m.kind)}</div>
                  <div class="list-item-sub">${escapeHtml((m.text || JSON.stringify(m.arguments || "")).slice(0, 80))}</div>
                </div>
              </div>
            `,
                )
                .join("");
        container.querySelectorAll("[data-jump-item]").forEach((el) => {
          el.addEventListener("click", () => {
            const target = document.querySelector(`[data-timeline-id="${el.dataset.jumpItem}"]`);
            if (target) target.scrollIntoView({ behavior: "smooth", block: "center" });
          });
        });
      });
      return;
    }

    if (sec === "approvals") {
      titleEl.textContent = "Security & Approvals";
      body.innerHTML = `
        <div class="section-label">Pending Approvals (${state.pendingApprovals.length})</div>
        ${
          state.pendingApprovals.length === 0
            ? `<div class="list-item-sub" style="padding:4px 8px;">No pending approval requests</div>`
            : state.pendingApprovals
                .map(
                  (a, idx) => `
              <div class="info-card" style="margin-bottom:8px;">
                <div class="info-row">
                  <span class="status-badge awaiting_approval">Pending</span>
                  <span class="k mono">${escapeHtml(a.callId.slice(0, 8))}</span>
                </div>
                <div style="font-size:12px;">${escapeHtml(a.reason)}</div>
                <div style="display:flex; gap:6px;">
                  <button type="button" class="btn-primary-sm" data-sb-approve="${idx}" style="flex:1; height:24px;">Approve</button>
                  <button type="button" class="btn-secondary-sm" data-sb-reject="${idx}" style="flex:1; height:24px;">Reject</button>
                </div>
              </div>
            `,
                )
                .join("")
        }
        <div class="section-label" style="margin-top:8px;">Approval History (${state.approvalHistory.length})</div>
        ${
          state.approvalHistory.length === 0
            ? `<div class="list-item-sub" style="padding:4px 8px;">No decisions recorded yet</div>`
            : state.approvalHistory
                .slice(0, 15)
                .map(
                  (h) => `
              <div class="list-item">
                <span class="status-badge ${h.approved ? "completed" : "failed"}">${h.approved ? "Approved" : "Rejected"}</span>
                <div class="list-item-main">
                  <div class="list-item-title">${escapeHtml(h.reason)}</div>
                  <div class="list-item-sub">${CA.formatTime(h.decidedAt)}</div>
                </div>
              </div>
            `,
                )
                .join("")
        }
      `;
      body.querySelectorAll("[data-sb-approve]").forEach((btn) => {
        btn.addEventListener("click", () => resolveApproval(Number(btn.dataset.sbApprove), true));
      });
      body.querySelectorAll("[data-sb-reject]").forEach((btn) => {
        btn.addEventListener("click", () => resolveApproval(Number(btn.dataset.sbReject), false));
      });
    }
  }

  // ── Center Chat & Tool Timeline Rendering (delegated to js/chat.js) ───────
  function renderChatStream() {
    CA.renderChatStream({
      resolveApproval,
      openProjectFileInEditor,
      openInEditor,
      stopTask,
      setViewMode,
    });
  }

  // ── Right Panel — Agent Activity & Context ────────────────────────────────
  function renderRightPanel() {
    const body = $("rightPanelBody");
    const ws = CA.getActiveWorkspace();
    const prov = CA.getActiveProvider();
    const health = prov ? state.providerHealth[prov.id] : null;

    const tools = [...state.toolCalls.values()];
    const completed = tools.filter((t) => t.status === "completed").length;
    const failed = tools.filter((t) => t.status === "failed" || t.status === "denied").length;
    const pct = tools.length > 0 ? Math.round(((completed + failed) / tools.length) * 100) : 0;

    body.innerHTML = `
      <section>
        <div class="section-label">Agent Activity</div>
        <div class="info-card">
          <div class="info-row">
            <span class="k">Status</span>
            <span class="status-badge ${escapeHtml(state.taskStatus)}">${escapeHtml(state.taskStatus.replace("_", " "))}</span>
          </div>
          ${
            state.agentFocus
              ? `<div class="info-row"><span class="k">Focus</span><span class="v">${escapeHtml(state.agentFocus)}</span></div>`
              : ""
          }
          <div class="info-row">
            <span class="k">Tool Calls</span>
            <span class="v mono">${completed}/${tools.length} done${failed ? ` (${failed} failed)` : ""}</span>
          </div>
          <div class="progress-track">
            <div class="progress-fill" style="width:${pct}%"></div>
          </div>
        </div>
      </section>

      ${
        state.agentSteps.length > 0
          ? `<section>
        <div class="section-label">Task Steps (${state.agentSteps.filter((s) => s.status === "done").length}/${state.agentSteps.length})</div>
        ${state.agentSteps
          .map(
            (s) => `
          <div class="list-item">
            <span class="status-badge ${escapeHtml(s.status === "done" ? "completed" : s.status === "in_progress" ? "running" : s.status)}">${escapeHtml(s.status.replace("_", " "))}</span>
            <div class="list-item-main">
              <div class="list-item-title">${escapeHtml(s.title)}</div>
            </div>
          </div>
        `,
          )
          .join("")}
      </section>`
          : ""
      }

      <section>
        <div class="section-label">Tool Timeline (${tools.length})</div>
        ${
          tools.length === 0
            ? `<div class="list-item-sub" style="padding:4px 8px;">No tool invocations yet</div>`
            : tools
                .slice(-12)
                .reverse()
                .map(
                  (t) => `
              <div class="list-item" data-jump-tool="${escapeHtml(t.id)}">
                <span class="status-badge ${escapeHtml(t.status)}">${escapeHtml(t.status)}</span>
                <div class="list-item-main">
                  <div class="list-item-title mono">${escapeHtml(t.tool)}</div>
                  <div class="list-item-sub">${t.durationMs !== undefined ? CA.formatDuration(t.durationMs) : "in progress"}</div>
                </div>
              </div>
            `,
                )
                .join("")
        }
      </section>

      <section>
        <div class="section-label">Context &amp; Provider</div>
        <div class="info-card">
          <div class="info-row">
            <span class="k">Workspace</span>
            <span class="v mono">${escapeHtml(ws ? ws.name : "None")}</span>
          </div>
          <div class="info-row">
            <span class="k">Provider</span>
            <span class="v">${escapeHtml(prov ? prov.label || prov.id : "None")}</span>
          </div>
          <div class="info-row">
            <span class="k">Model</span>
            <span class="v mono">${escapeHtml(state.activeModelId || "—")}</span>
          </div>
          <div class="info-row">
            <span class="k">Health</span>
            <span class="v">${health ? (health.ok ? "Healthy" : health.detail || "Unhealthy") : "Unknown"}</span>
          </div>
          <div class="info-row">
            <span class="k">Referenced</span>
            <span class="v mono">${state.referencedFiles.size} files</span>
          </div>
          <div class="info-row">
            <span class="k">Modified</span>
            <span class="v mono">${state.modifiedFiles.size} files</span>
          </div>
        </div>
      </section>
    `;

    body.querySelectorAll("[data-jump-tool]").forEach((el) => {
      el.addEventListener("click", () => {
        const card = document.querySelector(`[data-timeline-id="${el.dataset.jumpTool}"]`);
        if (card) card.scrollIntoView({ behavior: "smooth", block: "center" });
      });
    });
  }

  // ── Editor Mode ───────────────────────────────────────────────────────────
  function openInEditor(path, content, lang = "text") {
    const existing = state.openFiles.find((f) => f.path === path);
    if (existing) {
      existing.content = content;
    } else {
      state.openFiles.push({
        path,
        name: path.split("/").pop() || path,
        content,
        lang,
      });
    }
    state.activeFilePath = path;
    if (state.viewMode === "agent") {
      state.viewMode = "split";
      applyLayoutState();
    }
    renderEditor();
    if (state.sidebarSection === "explorer") renderSidebar();
  }

  function renderEditor() {
    const tabsEl = $("editorTabs");
    const pathEl = $("editorFilePath");
    const contentEl = $("editorContent");

    if (state.openFiles.length === 0) {
      tabsEl.innerHTML = "";
      pathEl.textContent = "No file open";
      contentEl.innerHTML = `
        <div class="empty-hero">
          <div class="empty-hero-icon">${Icons.code(20)}</div>
          <h2>Editor View</h2>
          <p>Files read by the agent or code snippets opened from chat appear here with line numbers and syntax highlighting.</p>
        </div>
      `;
      return;
    }

    const active =
      state.openFiles.find((f) => f.path === state.activeFilePath) || state.openFiles[0];
    state.activeFilePath = active.path;

    tabsEl.innerHTML = state.openFiles
      .map(
        (f) => `
      <button type="button" class="editor-tab ${f.path === active.path ? "active" : ""}" data-tab-path="${escapeHtml(f.path)}">
        <span>${escapeHtml(f.name)}</span>
        <span data-close-tab="${escapeHtml(f.path)}" style="opacity:0.6; padding-left:4px;">×</span>
      </button>
    `,
      )
      .join("");

    tabsEl.querySelectorAll("[data-tab-path]").forEach((tab) => {
      tab.addEventListener("click", (e) => {
        if (e.target.dataset && e.target.dataset.closeTab) {
          const p = e.target.dataset.closeTab;
          state.openFiles = state.openFiles.filter((f) => f.path !== p);
          if (state.activeFilePath === p) {
            state.activeFilePath = state.openFiles[0]?.path || null;
          }
          renderEditor();
          return;
        }
        state.activeFilePath = tab.dataset.tabPath;
        renderEditor();
      });
    });

    pathEl.textContent = active.path + (active.dirty ? " ●" : "");
    $("editorToggleEditBtn").textContent = state.editorEditMode ? "Preview" : "Edit";
    $("editorSaveBtn").classList.toggle("hidden", !state.editorEditMode);

    if (state.editorEditMode) {
      contentEl.innerHTML = `<textarea class="editor-textarea" id="editorTextarea" spellcheck="false"></textarea>`;
      const ta = $("editorTextarea");
      ta.value = active.content ?? "";
      ta.addEventListener("input", () => {
        active.content = ta.value;
        active.dirty = true;
        pathEl.textContent = `${active.path} ●`;
      });
      ta.addEventListener("keydown", (e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
          e.preventDefault();
          saveActiveEditorFile();
        }
      });
      return;
    }

    const lines = String(active.content ?? "").split("\n");
    contentEl.innerHTML = `
      <div class="editor-lines">
        ${lines
          .map(
            (line, i) => `
          <div class="editor-line">
            <span class="editor-ln">${i + 1}</span>
            <span class="editor-code">${highlightCode(line)}</span>
          </div>
        `,
          )
          .join("")}
      </div>
    `;
  }

  async function saveActiveEditorFile() {
    const active = state.openFiles.find((f) => f.path === state.activeFilePath);
    if (!active) return;
    if (!state.activeProject) {
      toast("Open a project before saving files", "warn");
      return;
    }
    try {
      await rpc.call("project.writeFile", {
        projectId: state.activeProject.id,
        path: active.path,
        content: active.content ?? "",
      });
      active.dirty = false;
      state.modifiedFiles.add(active.path);
      renderEditor();
      toast(`Saved ${active.name}`, "ok");
    } catch (err) {
      toast(`Save failed: ${err.message}`, "error");
    }
  }

  // ── Terminal Panel (delegated to js/terminal.js) ────────────────────────
  function renderTerminal() {
    CA.renderTerminal({
      retryCommand: async (cmd) => {
        if (!cmd || !state.activeProject) return;
        const mayHaveSideEffects = /\b(rm|mv|del|drop|reset|clean|push|deploy|install|npm\s+i|git\s+push|git\s+reset)\b/i.test(cmd);
        if (mayHaveSideEffects && !global.confirm(`Re-run "${cmd}" in ${state.activeProject.name}? This will start a new process.`)) {
          return;
        }
        try {
          const proc = await rpc.call("terminal.exec", { projectId: state.activeProject.id, command: cmd });
          if (proc?.processId) {
            state.terminalStreams.set(proc.processId, {
              processId: proc.processId,
              command: cmd,
              output: `$ ${cmd}\n`,
              status: "running",
              startedAt: Date.now(),
            });
            state.activeTerminalId = proc.processId;
            renderTerminal();
            renderChrome();
          }
        } catch (err) {
          toast(`Retry failed: ${err.message}`, "error");
        }
      },
    });
  }

  // ── Composer Prompt History (ArrowUp / ArrowDown) ─────────────────────────
  let promptHistoryIdx = -1;
  let promptDraft = "";

  // ── Composer @ File Mention Autocomplete ──────────────────────────────────
  let mentionState = { open: false, query: "", startIdx: -1, selectedIdx: 0, matches: [] };

  function getCandidateFiles() {
    const set = new Set();
    for (const f of state.openFiles) if (f.path) set.add(f.path);
    for (const p of state.modifiedFiles) set.add(p);
    for (const p of state.referencedFiles) set.add(p);
    for (const e of state.projectTree) {
      if (e.type === "file" && e.path) set.add(e.path);
    }
    if (state.projectKnowledge?.files) {
      for (const f of state.projectKnowledge.files) {
        if (f.path) set.add(f.path);
      }
    }
    return [...set];
  }

  function closeMentionPopover() {
    mentionState.open = false;
    $("mentionPopover")?.classList.add("hidden");
  }

  function selectMentionItem(filePath) {
    if (!filePath) return;
    attachFileToComposer(filePath);
    const input = $("composerInput");
    const val = input.value;
    const cursor = input.selectionStart ?? val.length;
    if (mentionState.startIdx >= 0) {
      const before = val.slice(0, mentionState.startIdx);
      const after = val.slice(cursor);
      const insert = `@${filePath} `;
      input.value = before + insert + after;
      const nextPos = before.length + insert.length;
      input.setSelectionRange(nextPos, nextPos);
    }
    closeMentionPopover();
    input.focus();
  }

  function renderMentionPopover() {
    const pop = $("mentionPopover");
    if (!pop) return;
    const q = mentionState.query.toLowerCase();
    const candidates = getCandidateFiles();
    const matches = candidates
      .filter((p) => !q || p.toLowerCase().includes(q))
      .slice(0, 12);

    mentionState.matches = matches;
    if (mentionState.selectedIdx >= matches.length) mentionState.selectedIdx = 0;

    if (matches.length === 0) {
      pop.innerHTML = `<div class="mention-header">Mention File</div><div class="list-item-sub" style="padding:6px 8px;">No matching project files${state.activeProject ? "" : " (open a project first)"}</div>`;
      pop.classList.remove("hidden");
      return;
    }

    pop.innerHTML = `
      <div class="mention-header">Mention File (Enter / Tab to select)</div>
      ${matches
        .map(
          (p, i) => `
        <div class="mention-item ${i === mentionState.selectedIdx ? "selected" : ""}" data-mention-path="${escapeHtml(p)}" role="option" aria-selected="${i === mentionState.selectedIdx}">
          <span class="truncate mono">${escapeHtml(p)}</span>
          ${Icons.file(13)}
        </div>
      `,
        )
        .join("")}
    `;
    pop.classList.remove("hidden");
    pop.querySelectorAll("[data-mention-path]").forEach((el) => {
      el.addEventListener("mousedown", (e) => {
        e.preventDefault();
        selectMentionItem(el.dataset.mentionPath);
      });
    });
  }

  function updateMentionFromInput() {
    const input = $("composerInput");
    const cursor = input.selectionStart ?? input.value.length;
    const textBefore = input.value.slice(0, cursor);
    const match = textBefore.match(/(^|\s)@([^\s@]*)$/);
    if (!match) {
      closeMentionPopover();
      return;
    }
    mentionState.open = true;
    mentionState.query = match[2] || "";
    mentionState.startIdx = textBefore.length - match[2].length - 1;
    mentionState.selectedIdx = 0;
    renderMentionPopover();
  }

  // ── Composer Context Chips ────────────────────────────────────────────────
  function attachFileToComposer(path) {
    if (!path || state.attachedFiles.includes(path)) return;
    state.attachedFiles.push(path);
    renderComposerContext();
    $("composerInput").focus();
  }

  function attachImageFile(file) {
    if (!file || !file.type || !file.type.startsWith("image/")) {
      toast("Only image/screenshot files can be attached.", "warn");
      return;
    }
    if (state.attachedImages.length >= 5) {
      toast("Maximum 5 screenshots can be attached per message.", "warn");
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      toast("Image is too large (max 10 MB).", "warn");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === "string" ? reader.result : "";
      if (!dataUrl) return;
      state.attachedImages.push({
        id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: file.name || `screenshot-${state.attachedImages.length + 1}.png`,
        mimeType: file.type,
        dataUrl,
      });
      renderComposerContext();
      $("composerInput").focus();
    };
    reader.readAsDataURL(file);
  }

  function isDocumentFile(file) {
    const name = (file?.name || "").toLowerCase();
    return /\.(pdf|docx|xlsx|xlsm|xls|csv)$/.test(name);
  }

  function attachDocumentFile(file) {
    if (!file || !isDocumentFile(file)) {
      toast("Unsupported document format.", "warn");
      return;
    }
    if (state.attachedDocuments.length >= 5) {
      toast("Maximum 5 documents can be attached per message.", "warn");
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      toast("Document is too large (max 15 MB).", "warn");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === "string" ? reader.result : "";
      if (!dataUrl) return;
      state.attachedDocuments.push({
        id: `doc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: file.name,
        mimeType: file.type || "application/octet-stream",
        dataBase64: dataUrl,
      });
      renderComposerContext();
      $("composerInput").focus();
    };
    reader.readAsDataURL(file);
  }

  function renderComposerContext() {
    const row = $("composerContextRow");
    const ws = CA.getActiveWorkspace();
    const chips = [];
    if (ws) {
      chips.push(`<span class="context-chip">${Icons.folder(12)} <span>${escapeHtml(ws.name)}</span></span>`);
    }
    for (const f of state.attachedFiles) {
      chips.push(`
        <span class="context-chip">
          ${Icons.file(12)}
          <span class="mono">${escapeHtml(f)}</span>
          <button type="button" data-remove-attach="${escapeHtml(f)}" aria-label="Remove attachment">×</button>
        </span>
      `);
    }
    for (const img of state.attachedImages) {
      chips.push(`
        <div class="composer-image-card" title="${escapeHtml(img.name)}">
          <img class="composer-image-thumb" src="${escapeHtml(img.dataUrl)}" alt="${escapeHtml(img.name)}" />
          <button type="button" class="composer-image-remove" data-remove-image="${escapeHtml(img.id)}" aria-label="Remove screenshot">×</button>
        </div>
      `);
    }
    for (const doc of state.attachedDocuments) {
      chips.push(`
        <span class="context-chip">
          ${Icons.file(12)}
          <span class="mono">${escapeHtml(doc.name)}</span>
          <button type="button" data-remove-doc="${escapeHtml(doc.id)}" aria-label="Remove document">×</button>
        </span>
      `);
    }
    const activeCompat = state.activeProviderId && state.activeModelId ? state.compatReports?.[`${state.activeProviderId}::${state.activeModelId}`] : null;
    if (activeCompat && (activeCompat.level === "incompatible" || (state.agentMode === "build" && activeCompat.level !== "agent_compatible"))) {
      chips.push(`
        <button type="button" class="context-chip" data-open-lab-warn="1" style="border-color:rgba(245,158,11,0.45); color:var(--status-warning); cursor:pointer;" title="Click to inspect Compatibility Lab report">
          <span>⚠ ${escapeHtml(activeCompat.verdict || activeCompat.level)} (${activeCompat.score}%)</span>
        </button>
      `);
    }
    row.innerHTML = chips.join("");
    row.querySelector("[data-open-lab-warn]")?.addEventListener("click", () => {
      state.selectedCompatKey = `${state.activeProviderId}::${state.activeModelId}`;
      setViewMode("models");
    });
    row.querySelectorAll("[data-remove-attach]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.attachedFiles = state.attachedFiles.filter((p) => p !== btn.dataset.removeAttach);
        renderComposerContext();
      });
    });
    row.querySelectorAll("[data-remove-image]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.attachedImages = state.attachedImages.filter((i) => i.id !== btn.dataset.removeImage);
        renderComposerContext();
      });
    });
    row.querySelectorAll("[data-remove-doc]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.attachedDocuments = state.attachedDocuments.filter((d) => d.id !== btn.dataset.removeDoc);
        renderComposerContext();
      });
    });
  }

  // ── Approvals ─────────────────────────────────────────────────────────────
  function showNextApprovalModal() {
    const modal = $("approvalModal");
    const current = state.pendingApprovals[0];
    if (!current) {
      modal.classList.add("hidden");
      return;
    }
    $("approvalReasonBox").textContent = current.reason || "An operation requires your approval.";
    $("approvalSessionId").textContent = current.sessionId;
    $("approvalCallId").textContent = current.callId;

    const tool = state.toolCalls.get(current.callId);
    if (tool) {
      $("approvalToolGroup").classList.remove("hidden");
      $("approvalToolBox").textContent = `${tool.tool}\n${JSON.stringify(tool.arguments || {}, null, 2)}`;
    } else {
      $("approvalToolGroup").classList.add("hidden");
    }
    modal.classList.remove("hidden");
  }

  async function resolveApproval(index, approved) {
    const item = state.pendingApprovals[index];
    if (!item) return;
    try {
      await rpc.call("agent.approve", {
        sessionId: item.sessionId,
        callId: item.callId,
        approved,
      });
      state.pendingApprovals.splice(index, 1);
      state.approvalHistory.unshift({ ...item, approved, decidedAt: Date.now() });
      const tool = state.toolCalls.get(item.callId);
      if (tool) tool.status = approved ? "running" : "cancelled";
      if (approved) state.taskStatus = "running";
      toast(approved ? "Operation approved" : "Operation rejected", approved ? "ok" : "warn");
    } catch (err) {
      toast(`Approval failed: ${err.message}`, "error");
    }
    showNextApprovalModal();
    renderChrome();
    renderChatStream();
    renderRightPanel();
    if (state.sidebarSection === "approvals") renderSidebar();
  }

  // ── Daemon Events ─────────────────────────────────────────────────────────
  function handleDaemonEvent(ev) {
    if (!ev || !ev.event) return;

    switch (ev.event) {
      case "agent.started": {
        state.activeSessionId = ev.sessionId;
        state.taskStatus = "running";
        state.agentFocus = "";
        state.agentSteps = [];
        state.streamingAssistantId = null;
        renderChrome();
        renderRightPanel();
        break;
      }

      case "agent.focus": {
        state.agentFocus = ev.focus || "";
        renderChatStream();
        renderRightPanel();
        break;
      }

      case "agent.steps": {
        state.agentSteps = Array.isArray(ev.steps) ? ev.steps : [];
        renderChatStream();
        renderRightPanel();
        break;
      }

      case "agent.subagent.updated": {
        state.timeline.push({
          id: `sub-${ev.subagentId}-${Date.now()}`,
          kind: "thought",
          text: `Subagent [${ev.role}] (${ev.workspaceMode}): ${ev.status}${ev.summary ? ` — ${ev.summary}` : ""}`,
          ts: Date.now(),
        });
        renderChatStream();
        if (state.viewMode === "control") void renderControlCenter();
        break;
      }

      case "agent.thought": {
        state.timeline.push({
          id: `thought-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          kind: "thought",
          text: ev.text,
          ts: Date.now(),
        });
        renderChatStream();
        break;
      }

      case "agent.output.delta": {
        if (!state.streamingAssistantId) {
          const id = `asst-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
          state.streamingAssistantId = id;
          state.timeline.push({
            id,
            kind: "assistant",
            text: ev.text || "",
            ts: Date.now(),
          });
        } else {
          const msg = state.timeline.find((m) => m.id === state.streamingAssistantId);
          if (msg) msg.text += ev.text || "";
        }
        renderChatStream();
        break;
      }

      case "agent.tool.started": {
        state.streamingAssistantId = null;
        const toolItem = {
          id: `tool-${ev.callId}`,
          kind: "tool",
          callId: ev.callId,
          tool: ev.tool,
          arguments: ev.arguments || {},
          status: "running",
          ts: Date.now(),
        };
        state.toolCalls.set(ev.callId, toolItem);
        state.timeline.push(toolItem);

        // Track referenced / modified files from real tool arguments
        const targetPath = ev.arguments?.path;
        if (typeof targetPath === "string" && targetPath) {
          if (ev.tool === "write_file" || ev.tool === "apply_patch") {
            state.modifiedFiles.add(targetPath);
          } else {
            state.referencedFiles.add(targetPath);
          }
        }
        renderChatStream();
        renderRightPanel();
        if (state.sidebarSection === "explorer") renderSidebar();
        if (state.viewMode === "control") renderControlCenter();
        break;
      }

      case "agent.tool.finished": {
        const toolItem = state.toolCalls.get(ev.callId);
        if (toolItem) {
          toolItem.status = ev.status === "completed" ? "completed" : ev.status === "cancelled" ? "cancelled" : "failed";
          toolItem.durationMs = ev.durationMs;
          toolItem.result = ev.result;
        }
        // Record real code changes from apply_patch, write_file, or git_diff
        if (ev.status === "completed") {
          recordCodeChangeFromTool(ev, toolItem);
        }
        // If read_file succeeded, open/refresh it in Editor View
        if (ev.tool === "read_file" && ev.status === "completed" && ev.result) {
          const readContent = ev.result.data?.content ?? ev.result.stdout ?? ev.result.content;
          const p = toolItem?.arguments?.path || ev.result.data?.path || ev.result.path;
          if (p && typeof readContent === "string") {
            const existing = state.openFiles.find((f) => f.path === p);
            if (existing) {
              existing.content = readContent;
            } else {
              state.openFiles.push({
                path: p,
                name: p.split("/").pop() || p,
                content: readContent,
                lang: p.split(".").pop() || "txt",
              });
            }
            if (!state.activeFilePath) state.activeFilePath = p;
            renderEditor();
          }
        }
        // If write_file or apply_patch succeeded, open/refresh the edited file in Editor View
        if ((ev.tool === "write_file" || ev.tool === "apply_patch") && ev.status === "completed") {
          const p = toolItem?.arguments?.path || ev.result?.data?.path || ev.result?.path;
          if (p) {
            if (state.activeProject?.id) {
              void openProjectFileInEditor(p);
            } else if (ev.tool === "write_file" && typeof toolItem?.arguments?.content === "string") {
              openInEditor(p, toolItem.arguments.content, p.split(".").pop() || "txt");
            }
          }
        }
        renderChatStream();
        renderRightPanel();
        if (state.sidebarSection === "explorer") renderSidebar();
        if (state.viewMode === "control") renderControlCenter();
        if (state.viewMode === "changes") renderChangesReview();
        break;
      }

      case "agent.awaiting_approval": {
        state.taskStatus = "awaiting_approval";
        const tool = state.toolCalls.get(ev.callId);
        if (tool) tool.status = "awaiting_approval";
        state.pendingApprovals.push({
          sessionId: ev.sessionId,
          callId: ev.callId,
          reason: ev.reason,
          receivedAt: Date.now(),
        });
        renderChrome();
        renderChatStream();
        renderRightPanel();
        if (state.sidebarSection === "approvals") renderSidebar();
        if (state.viewMode === "control") renderControlCenter();
        break;
      }

      case "terminal.output": {
        let stream = state.terminalStreams.get(ev.processId);
        if (!stream) {
          stream = { processId: ev.processId, output: "", status: "running", startedAt: Date.now() };
          state.terminalStreams.set(ev.processId, stream);
          state.activeTerminalId = ev.processId;
          if (state.terminalCollapsed) {
            state.terminalCollapsed = false;
            applyLayoutState();
          }
        }
        stream.output += ev.chunk || "";
        renderTerminal();
        renderChrome();
        if (state.viewMode === "home") renderHome();
        break;
      }

      case "agent.completed": {
        state.taskStatus = "completed";
        state.streamingAssistantId = null;
        if (ev.summary && !state.timeline.some((t) => t.kind === "assistant" && t.text === ev.summary)) {
          state.timeline.push({
            id: `done-${Date.now()}`,
            kind: "assistant",
            text: ev.summary,
            ts: Date.now(),
          });
        }
        refreshSessions();
        renderChrome();
        renderChatStream();
        renderRightPanel();
        if (state.viewMode === "home") renderHome();
        break;
      }

      case "agent.error": {
        state.taskStatus = "failed";
        state.streamingAssistantId = null;
        state.timeline.push({
          id: `err-${Date.now()}`,
          kind: "error",
          text: ev.message || "Agent execution failed",
          ts: Date.now(),
        });
        refreshSessions();
        renderChrome();
        renderChatStream();
        renderRightPanel();
        if (state.viewMode === "home") renderHome();
        break;
      }
    }
  }

  // ── Daemon Actions ────────────────────────────────────────────────────────
  async function syncInitialDaemonData() {
    if (state.connectionStatus !== "connected") {
      return false;
    }
    try {
      const [status, providers, sessions, projects] = await Promise.all([
        rpc.call("status"),
        rpc.call("provider.list"),
        rpc.call("session.list"),
        rpc.call("project.list").catch(() => []),
      ]);

      state.workspaces = status.workspaces || [];
      state.projects = Array.isArray(projects) ? projects : [];
      if (!state.activeWorkspaceId && state.workspaces.length > 0) {
        state.activeWorkspaceId = state.workspaces[0].id;
      }
      if (!state.activeProject && state.projects.length > 0) {
        const match = state.projects.find((p) => p.id === state.activeWorkspaceId) || state.projects[0];
        if (match) {
          await openWorkspaceByPath(match.rootPath, true);
        }
      }
      state.providers = providers || [];
      state.sessions = sessions || [];

      if (state.providers.length === 0) {
        state.activeProviderId = "";
        state.activeModelId = "";
      } else if (!state.providers.some((p) => p.id === state.activeProviderId)) {
        state.activeProviderId = state.providers[0].id;
        state.activeModelId = state.providers[0].model || "";
      }

      // Discover models & health from daemon
      const health = await rpc.call("provider.health").catch(() => ({}));
      state.providerHealth = health || {};

      await Promise.all(
        state.providers.map(async (p) => {
          try {
            const models = await rpc.call("model.list", { providerId: p.id });
            state.modelsByProvider[p.id] = Array.isArray(models) ? models : [];
          } catch {
            state.modelsByProvider[p.id] = [];
          }
        }),
      );

      const compatRuns = await rpc.call("compat.list").catch(() => []);
      if (Array.isArray(compatRuns)) {
        for (const r of compatRuns) {
          if (r && r.providerId && r.model) {
            state.compatReports[`${r.providerId}::${r.model}`] = r;
          }
        }
      }

      renderModelSelect();
      renderChrome();
      renderSidebar();
      renderRightPanel();
      renderComposerContext();
      renderSettingsProviders();
      if (state.viewMode === "home") renderHome();
      if (state.viewMode === "projects") renderProjectsHome();
      if (state.viewMode === "knowledge") renderKnowledgeExplorer();
      if (state.viewMode === "models") renderModelIntelligence();
      if (state.viewMode === "mcp") void CA.renderMcpScreen();
      if (state.viewMode === "skills") CA.renderSkillsScreen({ openProjectFileInEditor });
      if (state.viewMode === "history") CA.renderHistoryScreen({ loadSession, setViewMode });
      return true;
    } catch (err) {
      if (state.connectionStatus === "connected") {
        toast(`Sync failed: ${err.message}`, "error");
      }
      return false;
    }
  }

  async function refreshSessions() {
    try {
      state.sessions = await rpc.call("session.list");
      if (state.sidebarSection === "chat" || state.sidebarSection === "sessions") {
        renderSidebar();
      }
      if (state.viewMode === "home") renderHome();
      if (state.viewMode === "history") CA.renderHistoryScreen({ loadSession, setViewMode });
    } catch {
      // Ignore if disconnected
    }
  }

  CA.isKnownWorkspaceFile = (filePath) => {
    if (!filePath) return false;
    if (state.openFiles.some((f) => f.path === filePath || f.path.endsWith(`/${filePath}`))) return true;
    if (state.referencedFiles.has(filePath) || state.modifiedFiles.has(filePath)) return true;
    if (Array.isArray(state.projectTree) && state.projectTree.length > 0) {
      return state.projectTree.some(
        (e) =>
          e.type === "file" &&
          (e.path === filePath || e.path.endsWith(`/${filePath}`) || e.path.split("/").pop() === filePath),
      );
    }
    return false;
  };

  async function openProjectFileInEditor(filePath) {
    if (!state.activeProject) return;
    let targetPath = filePath;
    if (Array.isArray(state.projectTree) && state.projectTree.length > 0) {
      const exact = state.projectTree.find((e) => e.type === "file" && e.path === targetPath);
      if (!exact) {
        const suffixMatch = state.projectTree.find(
          (e) => e.type === "file" && (e.path.endsWith(`/${targetPath}`) || e.path.split("/").pop() === targetPath),
        );
        if (suffixMatch) targetPath = suffixMatch.path;
      }
    }
    try {
      const res = await rpc.call("project.readFile", { projectId: state.activeProject.id, path: targetPath });
      if (res && typeof res.content === "string") {
        openInEditor(targetPath, res.content, targetPath.split(".").pop() || "txt");
      }
    } catch (err) {
      toast(`Failed to read file: ${err.message}`, "error");
    }
  }

  async function refreshProjectContext() {
    if (!state.activeProject) return;
    const pid = state.activeProject.id;
    const [knowledge, treeRes, gitRes, cpRes] = await Promise.all([
      rpc.call("project.knowledge", { projectId: pid }).catch(() => null),
      rpc.call("project.tree", { projectId: pid, maxDepth: 6 }).catch(() => null),
      rpc.call("project.gitStatus", { projectId: pid }).catch(() => null),
      rpc.call("project.checkpoints", { projectId: pid }).catch(() => []),
    ]);
    if (knowledge) state.projectKnowledge = knowledge;
    const treeEntries = Array.isArray(treeRes) ? treeRes : Array.isArray(treeRes?.entries) ? treeRes.entries : null;
    if (treeEntries) state.projectTree = treeEntries;
    if (gitRes) state.gitStatus = gitRes;
    state.checkpoints = Array.isArray(cpRes) ? cpRes : [];
    renderCheckpointsSelect();
    renderSidebar();
    if (state.viewMode === "knowledge") renderKnowledgeExplorer();
  }

  function renderCheckpointsSelect() {
    const sel = $("changesCheckpointSelect");
    if (!sel) return;
    if (!state.checkpoints || state.checkpoints.length === 0) {
      sel.innerHTML = `<option value="">No checkpoints</option>`;
      return;
    }
    sel.innerHTML = state.checkpoints
      .map(
        (c) =>
          `<option value="${escapeHtml(c.id)}">${escapeHtml(c.label || c.git_ref)} (${CA.formatRelative(c.created_at)})</option>`,
      )
      .join("");
  }

  async function openWorkspaceByPath(path, silent = false) {
    if (!path) return;
    try {
      const res = await rpc.call("project.open", { path });
      const ws = res.workspace || res;
      if (res.project) state.activeProject = res.project;
      if (!state.workspaces.some((w) => w.id === ws.id)) {
        state.workspaces.push(ws);
      }
      state.activeWorkspaceId = ws.id;
      storage.set("activeWorkspaceId", ws.id);

      const recent = [ws, ...state.recentWorkspaces.filter((r) => r.path !== ws.path)].slice(0, 8);
      state.recentWorkspaces = recent;
      storage.set("recentWorkspaces", recent);

      state.projects = await rpc.call("project.list").catch(() => state.projects);
      await refreshProjectContext();

      if (!silent) toast(`Opened project: ${ws.name}`, "ok");
      renderChrome();
      renderSidebar();
      renderRightPanel();
      renderComposerContext();
      if (state.viewMode === "projects") renderProjectsHome();
    } catch (err) {
      if (!silent) toast(`Failed to open project: ${err.message}`, "error");
    }
  }

  async function pickAndOpenWorkspace() {
    if (global.codeAgent && typeof global.codeAgent.selectDirectory === "function") {
      const dir = await global.codeAgent.selectDirectory();
      if (dir) {
        await openWorkspaceByPath(dir);
      }
    } else {
      openSettingsModal();
    }
  }

  async function loadSession(sessionId) {
    try {
      const res = await rpc.call("session.get", { sessionId });
      if (!res || !res.session) return;
      state.activeSessionId = res.session.id;
      state.taskStatus = res.session.status || "idle";
      state.streamingAssistantId = null;
      state.toolCalls.clear();
      state.agentSteps = Array.isArray(res.plan?.todos)
        ? res.plan.todos.map((t) => ({ title: t.description, status: t.status }))
        : [];

      const msgItems = (res.messages || [])
        .filter((m) => m.role !== "system" && m.role !== "tool")
        .map((m) => ({
          id: m.id,
          kind: m.role === "user" ? "user" : "assistant",
          text: m.content,
          ts: m.created_at,
        }));

      const toolItems = (res.toolCalls || []).map((tc) => {
        let parsedArgs = {};
        try {
          parsedArgs = JSON.parse(tc.arguments || "{}");
        } catch {}
        let parsedRes = tc.result;
        try {
          if (tc.result) parsedRes = JSON.parse(tc.result);
        } catch {}
        const item = {
          id: `tool-${tc.id}`,
          kind: "tool",
          callId: tc.id,
          tool: tc.tool,
          arguments: parsedArgs,
          status: tc.status || "completed",
          durationMs: tc.duration_ms ?? undefined,
          result: parsedRes,
          ts: tc.created_at,
        };
        state.toolCalls.set(tc.id, item);
        return item;
      });

      state.timeline = [...msgItems, ...toolItems].sort((a, b) => (a.ts || 0) - (b.ts || 0));
      renderChrome();
      renderSidebar();
      renderChatStream();
      renderRightPanel();
      if (state.viewMode === "control") renderControlCenter();
    } catch (err) {
      toast(`Failed to load session: ${err.message}`, "error");
    }
  }

  async function deleteSessionById(sessionId) {
    if (!sessionId) return;
    try {
      await rpc.call("session.delete", { sessionId });
      state.sessions = state.sessions.filter((s) => s.id !== sessionId);
      if (state.activeSessionId === sessionId) {
        startNewChat();
      } else {
        renderSidebar();
      }
      toast("Chat deleted", "warn");
    } catch (err) {
      toast(`Failed to delete chat: ${err.message}`, "error");
    }
  }

  async function removeWorkspaceOrProject(rootPath, projectId) {
    const proj = projectId
      ? state.projects.find((p) => p.id === projectId)
      : state.projects.find((p) => p.rootPath === rootPath);
    if (proj) {
      try {
        await rpc.call("project.delete", { projectId: proj.id });
      } catch (err) {
        toast(`Failed to delete project: ${err.message}`, "error");
        return;
      }
      state.projects = state.projects.filter((p) => p.id !== proj.id);
      if (state.activeProject?.id === proj.id) {
        state.activeProject = null;
        state.projectKnowledge = null;
        state.projectTree = [];
        state.gitStatus = null;
      }
    }
    const targetPath = rootPath || proj?.rootPath;
    if (targetPath) {
      state.recentWorkspaces = state.recentWorkspaces.filter((r) => r.path !== targetPath);
      storage.set("recentWorkspaces", state.recentWorkspaces);
      if (CA.getActiveWorkspace()?.path === targetPath) {
        state.activeWorkspaceId = null;
        storage.set("activeWorkspaceId", null);
      }
    }
    renderChrome();
    renderSidebar();
    renderRightPanel();
    renderComposerContext();
    if (state.viewMode === "projects") renderProjectsHome();
    if (state.viewMode === "knowledge") renderKnowledgeExplorer();
    toast("Project removed", "warn");
  }

  function startNewChat() {
    state.activeSessionId = null;
    state.taskStatus = "idle";
    state.streamingAssistantId = null;
    state.timeline = [];
    state.toolCalls.clear();
    state.referencedFiles.clear();
    state.modifiedFiles.clear();
    renderChrome();
    renderChatStream();
    renderRightPanel();
    $("composerInput").focus();
  }

  async function sendTask(e) {
    if (e) e.preventDefault();
    const input = $("composerInput");
    const rawText =
      input.value.trim() ||
      (state.attachedImages.length > 0
        ? "Inspect the attached screenshot(s)."
        : state.attachedDocuments.length > 0
          ? "Analyze the attached document(s)."
          : "");
    if (!rawText) return;

    if (state.connectionStatus !== "connected") {
      toast("Connect to daemon first", "warn");
      openSettingsModal();
      return;
    }

    if (!state.activeWorkspaceId) {
      toast("Open a workspace first", "warn");
      await pickAndOpenWorkspace();
      if (!state.activeWorkspaceId) return;
    }

    if (!state.activeProviderId || !state.activeModelId) {
      toast("Select or register a provider and model first", "warn");
      openSettingsModal("providers");
      return;
    }

    const contextPrefix =
      state.attachedFiles.length > 0
        ? `Referenced files: ${state.attachedFiles.join(", ")}\n\n`
        : "";
    const message = `${contextPrefix}${rawText}`;

    const history = storage.get("promptHistory", []);
    if (history[0] !== rawText) {
      storage.set("promptHistory", [rawText, ...history].slice(0, 50));
    }
    promptHistoryIdx = -1;
    promptDraft = "";

    const imagesPayload = state.attachedImages.map(({ name, mimeType, dataUrl }) => ({ name, mimeType, dataUrl }));
    const docsPayload = state.attachedDocuments.map(({ name, mimeType, dataBase64 }) => ({ name, mimeType, dataBase64 }));
    input.value = "";
    input.style.height = "auto";
    state.attachedFiles = [];
    state.attachedImages = [];
    state.attachedDocuments = [];
    renderComposerContext();

    state.timeline.push({
      id: `user-${Date.now()}`,
      kind: "user",
      text: rawText,
      images: imagesPayload,
      documents: docsPayload.map(({ name }) => ({ name })),
      ts: Date.now(),
    });
    renderChatStream();

    const fallbacks = Object.values(state.compatReports || {})
      .filter(
        (r) =>
          r &&
          r.level === "agent_compatible" &&
          state.providerHealth?.[r.providerId]?.ok &&
          !(r.providerId === state.activeProviderId && r.model === state.activeModelId),
      )
      .sort((a, b) => (b.score || 0) - (a.score || 0))
      .slice(0, 2)
      .map((r) => ({ providerId: r.providerId, model: r.model }));

    try {
      const res = await rpc.call("agent.start", {
        sessionId: state.activeSessionId || undefined,
        workspaceId: state.activeWorkspaceId,
        providerId: state.activeProviderId,
        model: state.activeModelId,
        fallbacks: fallbacks.length > 0 ? fallbacks : undefined,
        message,
        images: imagesPayload.length > 0 ? imagesPayload : undefined,
        documents: docsPayload.length > 0 ? docsPayload : undefined,
        mode: state.agentMode,
        policyMode: state.policyMode,
      });
      state.activeSessionId = res.sessionId;
      state.taskStatus = "running";
      renderChrome();
    } catch (err) {
      state.timeline.push({
        id: `err-${Date.now()}`,
        kind: "error",
        text: `Failed to start task: ${err.message}`,
        ts: Date.now(),
      });
      renderChatStream();
    }
  }

  async function stopTask() {
    if (!state.activeSessionId) return;
    try {
      await rpc.call("agent.cancel", { sessionId: state.activeSessionId });
      state.taskStatus = "cancelled";
      state.streamingAssistantId = null;
      renderChrome();
      renderChatStream();
      renderRightPanel();
      toast("Task cancelled", "warn");
    } catch (err) {
      toast(`Cancel failed: ${err.message}`, "error");
    }
  }

  // ── Settings & Connection Modal (delegated to js/settings.js) ──────────
  function renderSettingsProviders() {
    CA.renderSettingsProviders({ renderChrome, renderRightPanel });
  }

  function switchSettingsTab(tab) {
    document.querySelectorAll("[data-settings-tab]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.settingsTab === tab);
    });
    document.querySelectorAll("[data-settings-panel]").forEach((panel) => {
      panel.classList.toggle("hidden", panel.dataset.settingsPanel !== tab);
    });
    if (tab === "integrations") void CA.renderSettingsIntegrations();
    if (tab === "connection") void CA.runConnectionDiagnostics();
  }

  function openSettingsModal(tab = "connection") {
    $("cfgDaemonUrl").value = state.daemonUrl;
    $("cfgDaemonToken").value = state.daemonToken;
    $("cfgWorkspacePath").value = CA.getActiveWorkspace()?.path || "";
    $("cfgThemeSelect").value = state.theme;
    $("cfgDefaultModeSelect").value = state.agentMode;
    $("cfgPolicyModeSelect").value = state.policyMode;
    const meta = state.projectKnowledge?.meta;
    $("cfgIndexStatusText").textContent = state.activeProject
      ? meta
        ? `${state.activeProject.name}: ${meta.fileCount} files · ${meta.symbolCount} symbols`
        : `${state.activeProject.name}: Not indexed`
      : "No active project";
    renderSettingsProviders();
    switchSettingsTab(tab);
    $("settingsModal").classList.remove("hidden");
  }

  function closeSettingsModal() {
    $("settingsModal").classList.add("hidden");
  }

  // ── Command Palette (delegated to js/command-palette.js) ────────────────
  let paletteCtrl = null;

  function ensurePalette() {
    if (!paletteCtrl) {
      paletteCtrl = CA.initCommandPalette({
        startNewChat,
        pickAndOpenWorkspace,
        openWorkspaceByPath,
        toggleSidebar,
        toggleRightPanel,
        toggleTerminal,
        setViewMode,
        applyTheme,
        openSettingsModal,
        clearActiveTerminal,
        stopTask,
        resolveApproval,
        attachFileToComposer,
        reindexActiveProject,
        createCheckpoint,
        loadSession,
        renderChrome,
        renderRightPanel,
      });
    }
    return paletteCtrl;
  }

  function openPalette() {
    ensurePalette().open();
  }

  function closePalette() {
    ensurePalette().close();
  }

  function renderPaletteItems(query) {
    ensurePalette().render(query);
  }

  // ── Helper Toggles ────────────────────────────────────────────────────────
  function toggleSidebar() {
    if (isNarrowLayout()) {
      drawerSidebarOpen = !drawerSidebarOpen;
      if (drawerSidebarOpen) drawerRightOpen = false;
      applyLayoutState();
      return;
    }
    state.sidebarCollapsed = !state.sidebarCollapsed;
    storage.set("sidebarCollapsed", state.sidebarCollapsed);
    applyLayoutState();
  }

  function toggleRightPanel() {
    if (isNarrowLayout()) {
      drawerRightOpen = !drawerRightOpen;
      if (drawerRightOpen) drawerSidebarOpen = false;
      applyLayoutState();
      return;
    }
    state.rightCollapsed = !state.rightCollapsed;
    storage.set("rightCollapsed", state.rightCollapsed);
    applyLayoutState();
  }

  function closeDrawers() {
    if (!isNarrowLayout()) return;
    if (!drawerSidebarOpen && !drawerRightOpen) return;
    drawerSidebarOpen = false;
    drawerRightOpen = false;
    applyLayoutState();
  }

  function toggleTerminal() {
    state.terminalCollapsed = !state.terminalCollapsed;
    storage.set("terminalCollapsed", state.terminalCollapsed);
    applyLayoutState();
  }

  function renderHome() {
    CA.renderHomeDashboard({
      setViewMode,
      pickAndOpenWorkspace,
      startNewChat,
      toggleTerminal,
      openSettingsModal,
      loadSession,
      submitPrompt: async (text) => {
        if ($("composerInput")) {
          $("composerInput").value = text;
          await sendTask();
        }
      },
    });
  }

  function setViewMode(mode) {
    state.viewMode = mode;
    drawerSidebarOpen = false;
    drawerRightOpen = false;
    applyLayoutState();
    if (mode === "home") renderHome();
    if (mode === "projects") renderProjectsHome();
    if (mode === "editor" || mode === "split") renderEditor();
    if (mode === "control") renderControlCenter();
    if (mode === "changes") renderChangesReview();
    if (mode === "knowledge") renderKnowledgeExplorer();
    if (mode === "models") renderModelIntelligence();
    if (mode === "mcp") void CA.renderMcpScreen();
    if (mode === "skills") CA.renderSkillsScreen({ openProjectFileInEditor });
    if (mode === "history") CA.renderHistoryScreen({ loadSession, setViewMode });
  }

  // ── 0. Projects Home ──────────────────────────────────────────────────────
  function renderProjectsHome() {
    const body = $("projectsBody");
    if (!body) return;
    $("projectsCountMeta").textContent = `${state.projects.length} project${state.projects.length === 1 ? "" : "s"}`;

    if (state.projects.length === 0) {
      body.innerHTML = `
        <div class="empty-hero">
          <div class="empty-hero-icon">${Icons.folder(20)}</div>
          <h2>Projects Home</h2>
          <p>Open a local software project or Git repository to build persistent codebase knowledge, project memory, and autonomous agent sessions.</p>
          <button type="button" class="btn-primary-sm" id="projectsEmptyOpenBtn">Open Local Project</button>
        </div>
      `;
      $("projectsEmptyOpenBtn")?.addEventListener("click", pickAndOpenWorkspace);
      return;
    }

    body.innerHTML = `
      <div class="kpi-grid">
        ${state.projects
          .map((p) => {
            const isActive = state.activeProject && state.activeProject.id === p.id;
            const langs = p.meta?.languages?.slice(0, 3).join(", ") || "Not indexed";
            const files = p.meta?.fileCount ?? 0;
            const syms = p.meta?.symbolCount ?? 0;
            return `
              <div class="panel-card" style="${isActive ? "border-color: var(--accent-primary);" : ""}">
                <div class="panel-card-header">
                  <span class="truncate">${escapeHtml(p.name)}</span>
                  <span class="status-badge ${isActive ? "running" : "pending"}">${isActive ? "Active" : "Project"}</span>
                </div>
                <div class="panel-card-body">
                  <div class="list-item-sub mono truncate" title="${escapeHtml(p.rootPath)}">${escapeHtml(p.rootPath)}</div>
                  <div class="info-row"><span class="k">Stack</span><span class="v">${escapeHtml(langs)}</span></div>
                  <div class="info-row"><span class="k">Index</span><span class="v mono">${files} files · ${syms} symbols</span></div>
                  <div style="display:flex; gap:6px; margin-top:4px;">
                    <button type="button" class="${isActive ? "btn-secondary-sm" : "btn-primary-sm"}" data-open-proj="${escapeHtml(p.rootPath)}" style="flex:1; height:26px;">
                      ${isActive ? "Active" : "Open"}
                    </button>
                    <button type="button" class="btn-secondary-sm" data-del-proj="${escapeHtml(p.id)}" style="height:26px; padding:0 8px;">Remove</button>
                  </div>
                </div>
              </div>
            `;
          })
          .join("")}
      </div>
    `;

    body.querySelectorAll("[data-open-proj]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        await openWorkspaceByPath(btn.dataset.openProj);
        setViewMode("agent");
      });
    });

    body.querySelectorAll("[data-del-proj]").forEach((btn) => {
      btn.addEventListener("click", () => removeWorkspaceOrProject(null, btn.dataset.delProj));
    });
  }

  // ── 0b. Project Knowledge & Memory Explorer ───────────────────────────────
  function renderKnowledgeExplorer() {
    const body = $("knowledgeBody");
    if (!body) return;
    if (!state.activeProject) {
      $("knowledgeMeta").textContent = "No active project";
      body.innerHTML = `
        <div class="empty-hero">
          <div class="empty-hero-icon">${Icons.folder(20)}</div>
          <h2>No Active Project</h2>
          <p>Open a project first to inspect its architecture summary, indexed symbols, and persistent layered memory.</p>
        </div>
      `;
      return;
    }

    const k = state.projectKnowledge || { meta: null, files: [], symbols: [], memories: [] };
    const meta = k.meta;
    $("knowledgeMeta").textContent = meta
      ? `${meta.fileCount} files · ${meta.symbolCount} symbols`
      : "Not indexed";

    body.innerHTML = `
      <div class="panel-card">
        <div class="panel-card-header">
          <span>Architecture &amp; Stack Summary</span>
          <span class="pill-meta">${meta ? `Indexed ${CA.formatRelative(meta.indexedAt)}` : "Pending"}</span>
        </div>
        <div class="panel-card-body">
          <div style="font-size:12px;">${escapeHtml(meta?.summary || "Run Incremental Re-index to analyze this project.")}</div>
          <div class="info-row"><span class="k">Languages</span><span class="v">${escapeHtml((meta?.languages || []).join(", ") || "—")}</span></div>
          <div class="info-row"><span class="k">Frameworks</span><span class="v">${escapeHtml((meta?.frameworks || []).join(", ") || "—")}</span></div>
          <div class="info-row"><span class="k">Entry Points</span><span class="v mono">${escapeHtml((meta?.entryPoints || []).join(", ") || "—")}</span></div>
        </div>
      </div>

      <div class="panel-card">
        <div class="panel-card-header">
          <span>Hybrid Knowledge Search (BM25)</span>
        </div>
        <div class="panel-card-body">
          <div style="display:flex; gap:8px;">
            <input type="text" class="input-sm" id="knowledgeSearchInput" placeholder="Search codebase symbols, chunks, and project memory..." />
            <button type="button" class="btn-primary-sm" id="knowledgeSearchBtn">Search</button>
          </div>
          <div id="knowledgeSearchResults"></div>
        </div>
      </div>

      <div class="control-grid">
        <div class="panel-card">
          <div class="panel-card-header">
            <span>Persistent Project Memory (${(k.memories || []).length})</span>
          </div>
          <div class="panel-card-body">
            <div style="display:flex; flex-direction:column; gap:6px; margin-bottom:8px;">
              <div style="display:flex; gap:6px;">
                <select class="select-compact" id="memCategorySelect" style="height:28px;">
                  <option value="architecture">Architecture</option>
                  <option value="convention">Convention</option>
                  <option value="decision">Decision</option>
                  <option value="limitation">Limitation</option>
                  <option value="lesson">Lesson</option>
                  <option value="session">Session</option>
                </select>
                <input type="text" class="input-sm" id="memTitleInput" placeholder="Memory title..." />
              </div>
              <textarea class="input-sm" id="memContentInput" rows="2" placeholder="Store a convention, architectural decision, or lesson..." style="height:auto; padding:6px 8px;"></textarea>
              <button type="button" class="btn-primary-sm" id="memSaveBtn">Save Memory</button>
            </div>
            ${
              (k.memories || []).length === 0
                ? `<div class="list-item-sub">No memories stored for this project yet.</div>`
                : k.memories
                    .map(
                      (m) => `
                  <div class="info-card" style="padding:8px 10px;">
                    <div class="info-row">
                      <span class="status-badge running">${escapeHtml(m.category)}</span>
                      <button type="button" class="msg-action-btn" data-del-mem="${escapeHtml(m.id)}">Delete</button>
                    </div>
                    <div style="font-weight:var(--fw-semibold); font-size:12px;">${escapeHtml(m.title)}</div>
                    <div style="font-size:12px; color:var(--text-secondary); white-space:pre-wrap;">${escapeHtml(m.content)}</div>
                  </div>
                `,
                    )
                    .join("")
            }
          </div>
        </div>

        <div class="panel-card">
          <div class="panel-card-header">
            <span>Project Custom Instructions</span>
          </div>
          <div class="panel-card-body">
            <textarea class="input-sm" id="projInstructionsInput" rows="5" placeholder="Custom instructions for this project (applied alongside AGENTS.md / CLAUDE.md)..." style="height:auto; padding:6px 8px;">${escapeHtml(state.activeProject.instructions || "")}</textarea>
            <button type="button" class="btn-secondary-sm" id="projSaveInstrBtn">Save Project Instructions</button>
            <div class="section-label" style="margin-top:8px;">Top Indexed Symbols (${(k.symbols || []).length})</div>
            <div style="max-height:220px; overflow-y:auto;">
              ${(k.symbols || [])
                .slice(0, 60)
                .map(
                  (s) => `
                <div class="list-item" data-sym-file="${escapeHtml(s.filePath)}">
                  <span class="status-badge pending">${escapeHtml(s.kind)}</span>
                  <div class="list-item-main">
                    <div class="list-item-title mono">${escapeHtml(s.name)}</div>
                    <div class="list-item-sub mono">${escapeHtml(s.filePath)}:${s.line}</div>
                  </div>
                </div>
              `,
                )
                .join("")}
            </div>
          </div>
        </div>
      </div>
    `;

    const runSearch = async () => {
      const q = $("knowledgeSearchInput").value.trim();
      if (!q) return;
      try {
        const hits = await rpc.call("project.search", { projectId: state.activeProject.id, query: q, limit: 10 });
        $("knowledgeSearchResults").innerHTML =
          !hits || hits.length === 0
            ? `<div class="list-item-sub" style="padding:6px 0;">No matching code or memory found.</div>`
            : hits
                .map(
                  (h) => `
              <div class="info-card" style="padding:8px 10px; margin-top:6px;">
                <div class="info-row">
                  <span class="status-badge ${h.source === "memory" ? "running" : "completed"}">${escapeHtml(h.source)}${h.category ? `/${escapeHtml(h.category)}` : ""}</span>
                  <span class="k mono">score ${h.score.toFixed(2)}</span>
                </div>
                <div class="mono" style="font-size:12px; font-weight:var(--fw-semibold);">${escapeHtml(h.title)}</div>
                <pre class="tool-pre" style="max-height:100px;">${escapeHtml(h.snippet)}</pre>
              </div>
            `,
                )
                .join("");
      } catch (err) {
        toast(`Search failed: ${err.message}`, "error");
      }
    };

    $("knowledgeSearchBtn").addEventListener("click", runSearch);
    $("knowledgeSearchInput").addEventListener("keydown", (e) => {
      if (e.key === "Enter") runSearch();
    });

    $("memSaveBtn").addEventListener("click", async () => {
      const title = $("memTitleInput").value.trim();
      const content = $("memContentInput").value.trim();
      const category = $("memCategorySelect").value;
      if (!title || !content) return;
      try {
        await rpc.call("memory.upsert", { projectId: state.activeProject.id, category, title, content });
        await refreshProjectContext();
        toast("Project memory saved", "ok");
      } catch (err) {
        toast(`Save memory failed: ${err.message}`, "error");
      }
    });

    body.querySelectorAll("[data-del-mem]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          await rpc.call("memory.delete", { id: btn.dataset.delMem });
          await refreshProjectContext();
          toast("Memory deleted", "warn");
        } catch (err) {
          toast(`Delete failed: ${err.message}`, "error");
        }
      });
    });

    $("projSaveInstrBtn").addEventListener("click", async () => {
      const instructions = $("projInstructionsInput").value;
      try {
        const updated = await rpc.call("project.update", { projectId: state.activeProject.id, instructions });
        state.activeProject = updated;
        toast("Project instructions saved", "ok");
      } catch (err) {
        toast(`Save failed: ${err.message}`, "error");
      }
    });

    body.querySelectorAll("[data-sym-file]").forEach((el) => {
      el.addEventListener("click", () => openProjectFileInEditor(el.dataset.symFile));
    });
  }

  // ── 1. Agent Control Center ───────────────────────────────────────────────
  function renderControlCenter() {
    const body = $("controlBody");
    if (!body) return;
    const tools = [...state.toolCalls.values()];
    const running = tools.filter((t) => t.status === "running").length;
    const completed = tools.filter((t) => t.status === "completed").length;
    const failed = tools.filter((t) => t.status === "failed" || t.status === "denied").length;
    const thoughts = state.timeline.filter((t) => t.kind === "thought");
    const errors = state.timeline.filter((t) => t.kind === "error");

    $("controlSessionMeta").textContent = state.activeSessionId
      ? `Session ${state.activeSessionId.slice(0, 8)} · ${state.agentMode.toUpperCase()}`
      : "No active session";

    body.innerHTML = `
      <div class="kpi-grid">
        <div class="kpi-card">
          <span class="kpi-label">Execution State</span>
          <span class="kpi-value">${escapeHtml(state.taskStatus.replace("_", " ").replace(/^\w/, (c) => c.toUpperCase()))}</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">Tool Calls</span>
          <span class="kpi-value">${tools.length} <span style="font-size:12px;color:var(--text-muted);">(${running} running)</span></span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">Completed / Failed</span>
          <span class="kpi-value">${completed} / <span style="color:var(--status-error);">${failed}</span></span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">Pending Approvals</span>
          <span class="kpi-value" style="color:${state.pendingApprovals.length ? "var(--status-warn)" : "inherit"};">${state.pendingApprovals.length}</span>
        </div>
      </div>

      <div class="control-grid">
        <div class="panel-card">
          <div class="panel-card-header">
            <span>Tool Execution Ledger (${tools.length})</span>
            <span class="pill-meta">${state.agentMode.toUpperCase()} mode</span>
          </div>
          <div class="panel-card-body">
            ${
              tools.length === 0
                ? `<div class="list-item-sub">No tool calls recorded in this session yet.</div>`
                : tools
                    .slice()
                    .reverse()
                    .map(
                      (t) => `
                  <div class="info-card" style="padding:8px 10px;">
                    <div class="info-row">
                      <span class="v mono">${escapeHtml(t.tool)}</span>
                      <span class="status-badge ${escapeHtml(t.status)}">${escapeHtml(t.status)}</span>
                    </div>
                    <div class="list-item-sub mono truncate">${escapeHtml(JSON.stringify(t.arguments || {}))}</div>
                    ${t.durationMs !== undefined ? `<div class="list-item-sub">${CA.formatDuration(t.durationMs)}</div>` : ""}
                  </div>
                `,
                    )
                    .join("")
            }
          </div>
        </div>

        <div style="display:flex; flex-direction:column; gap:var(--sp-4);">
          <div class="panel-card">
            <div class="panel-card-header">
              <span>Approval Queue (${state.pendingApprovals.length})</span>
            </div>
            <div class="panel-card-body">
              ${
                state.pendingApprovals.length === 0
                  ? `<div class="list-item-sub">No pending approvals.</div>`
                  : state.pendingApprovals
                      .map(
                        (a, idx) => `
                    <div class="info-card" style="padding:8px 10px;">
                      <div style="font-size:12px;">${escapeHtml(a.reason)}</div>
                      <div style="display:flex; gap:6px; margin-top:4px;">
                        <button type="button" class="btn-primary-sm" data-cc-approve="${idx}" style="flex:1; height:24px;">Approve</button>
                        <button type="button" class="btn-secondary-sm" data-cc-reject="${idx}" style="flex:1; height:24px;">Reject</button>
                      </div>
                    </div>
                  `,
                      )
                      .join("")
              }
            </div>
          </div>

          <div class="panel-card">
            <div class="panel-card-header">
              <span>Subagents &amp; Isolated Worktrees</span>
            </div>
            <div class="panel-card-body" id="controlSubagentsBody">
              <div class="list-item-sub">${state.connectionStatus === "connected" ? "Loading subagents…" : "Connect to daemon to inspect subagents."}</div>
            </div>
          </div>

          <div class="panel-card">
            <div class="panel-card-header">
              <span>Plans, Thoughts &amp; Errors</span>
            </div>
            <div class="panel-card-body">
              ${
                thoughts.length === 0 && errors.length === 0
                  ? `<div class="list-item-sub">No plans or errors emitted yet.</div>`
                  : [...thoughts, ...errors]
                      .slice(-8)
                      .map(
                        (m) => `
                    <div class="info-card" style="padding:8px 10px;">
                      <div class="info-row">
                        <span class="status-badge ${m.kind === "error" ? "failed" : "running"}">${escapeHtml(m.kind)}</span>
                        <span class="k">${CA.formatTime(m.ts)}</span>
                      </div>
                      <div style="font-size:12px; white-space:pre-wrap;">${escapeHtml(m.text)}</div>
                    </div>
                  `,
                      )
                      .join("")
              }
            </div>
          </div>
        </div>
      </div>
    `;

    body.querySelectorAll("[data-cc-approve]").forEach((b) =>
      b.addEventListener("click", () => resolveApproval(Number(b.dataset.ccApprove), true)),
    );
    body.querySelectorAll("[data-cc-reject]").forEach((b) =>
      b.addEventListener("click", () => resolveApproval(Number(b.dataset.ccReject), false)),
    );

    const subBody = $("controlSubagentsBody");
    if (subBody && state.connectionStatus === "connected") {
      rpc
        .call("subagents.list", state.activeSessionId ? { sessionId: state.activeSessionId } : {})
        .then((subs) => {
          const list = Array.isArray(subs) ? subs : [];
          if (list.length === 0) {
            subBody.innerHTML = `<div class="list-item-sub">No subagents spawned for this session.</div>`;
            return;
          }
          subBody.innerHTML = list
            .map(
              (s) => `
            <div class="info-card" style="padding:8px 10px;">
              <div class="info-row">
                <span class="v">${escapeHtml(s.role)} <span class="badge">${escapeHtml(s.workspaceMode)}</span></span>
                <span class="status-badge ${escapeHtml(s.status)}">${escapeHtml(s.status)}</span>
              </div>
              <div class="list-item-sub mono truncate" title="${escapeHtml(s.workspacePath || "")}">${escapeHtml(s.branchName ? `${s.branchName} · ` : "")}${escapeHtml(s.workspacePath || "")}</div>
              ${s.summary ? `<div style="font-size:11px; color:var(--text-secondary); margin-top:4px;">${escapeHtml(s.summary)}</div>` : ""}
              ${
                s.status === "running"
                  ? `<div style="margin-top:6px;"><button type="button" class="btn-secondary-sm" data-kill-subagent="${escapeHtml(s.id)}" style="height:24px; padding:0 8px; font-size:11px;">Kill Subagent</button></div>`
                  : ""
              }
            </div>
          `,
            )
            .join("");

          subBody.querySelectorAll("[data-kill-subagent]").forEach((btn) => {
            btn.addEventListener("click", async () => {
              const id = btn.dataset.killSubagent;
              btn.disabled = true;
              btn.textContent = "Stopping…";
              try {
                await rpc.call("subagents.kill", { subagentId: id });
                toast("Subagent stopped and worktree cleaned up", "warn");
                renderControlCenter();
              } catch (err) {
                toast(`Kill failed: ${err.message}`, "error");
              }
            });
          });
        })
        .catch(() => {
          subBody.innerHTML = `<div class="list-item-sub">Failed to load subagents.</div>`;
        });
    }
  }

  // ── 2. Code Changes Review ────────────────────────────────────────────────
  function recordCodeChangeFromTool(ev, toolItem) {
    const args = toolItem?.arguments || {};
    if (ev.tool === "apply_patch" && args.path) {
      const before = String(args.oldString || "");
      const after = String(args.newString || "");
      const delLines = before ? before.split("\n").map((l) => `- ${l}`) : [];
      const addLines = after ? after.split("\n").map((l) => `+ ${l}`) : [];
      const diffText = [`--- a/${args.path}`, `+++ b/${args.path}`, "@@ patch @@", ...delLines, ...addLines].join("\n");
      const change = {
        id: `chg-${ev.callId}`,
        path: args.path,
        tool: ev.tool,
        kind: "patch",
        diffText,
        added: addLines.length,
        removed: delLines.length,
        ts: Date.now(),
        reviewed: false,
      };
      state.codeChanges.push(change);
      state.activeChangeId = change.id;
    } else if (ev.tool === "write_file" && args.path) {
      const content = String(args.content || "");
      const addLines = content ? content.split("\n").map((l) => `+ ${l}`) : [];
      const diffText = [`--- /dev/null`, `+++ b/${args.path}`, "@@ write_file @@", ...addLines].join("\n");
      const change = {
        id: `chg-${ev.callId}`,
        path: args.path,
        tool: ev.tool,
        kind: "write",
        diffText,
        added: addLines.length,
        removed: 0,
        ts: Date.now(),
        reviewed: false,
      };
      state.codeChanges.push(change);
      state.activeChangeId = change.id;
    } else if (ev.tool === "git_diff" && ev.result) {
      const diffStr = ev.result.data?.diff ?? ev.result.stdout ?? ev.result.diff;
      if (typeof diffStr === "string" && diffStr.trim()) {
        const lines = diffStr.split("\n");
        const added = lines.filter((l) => l.startsWith("+") && !l.startsWith("+++")).length;
        const removed = lines.filter((l) => l.startsWith("-") && !l.startsWith("---")).length;
        const change = {
          id: `chg-${ev.callId}`,
          path: args.path || "workspace (git diff)",
          tool: ev.tool,
          kind: "diff",
          diffText: diffStr,
          added,
          removed,
          ts: Date.now(),
          reviewed: false,
        };
        state.codeChanges.push(change);
        state.activeChangeId = change.id;
      }
    }
  }

  // ── Changes Review (delegated to js/changes.js) ──────────────────────────
  function renderChangesReview() {
    CA.renderChangesReview({ openProjectFileInEditor });
  }

  // ── 3. Model Intelligence Panel & Provider Registration ───────────────────
  const PROVIDER_PRESETS = {
    gemini: {
      id: "gemini",
      label: "Google Gemini",
      kind: "openai-compatible",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
      model: "gemini-2.5-flash",
    },
    nvidia: {
      id: "nvidia",
      label: "NVIDIA NIM",
      kind: "openai-compatible",
      baseUrl: "https://integrate.api.nvidia.com/v1",
      model: "meta/llama-3.1-70b-instruct",
    },
    openai: {
      id: "openai",
      label: "OpenAI",
      kind: "openai-compatible",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4o-mini",
    },
    groq: {
      id: "groq",
      label: "Groq",
      kind: "openai-compatible",
      baseUrl: "https://api.groq.com/openai/v1",
      model: "llama-3.3-70b-versatile",
    },
    infospica: {
      id: "infospica",
      label: "InfoSpica",
      kind: "infospica",
      baseUrl: "https://chatbot.infospica.in/v1",
      model: "gemma-4-12b-it",
    },
    ollama: {
      id: "ollama",
      label: "Ollama (Local)",
      kind: "ollama",
      baseUrl: "http://127.0.0.1:11434",
      model: "qwen2.5-coder",
    },
    custom: {
      id: "custom-provider",
      label: "Custom Provider",
      kind: "openai-compatible",
      baseUrl: "https://api.example.com/v1",
      model: "",
    },
  };

  function openAddProviderModal() {
    $("provPresetSelect").value = "gemini";
    applyProviderPreset("gemini");
    $("provApiKeyInput").value = "";
    $("addProviderModal").classList.remove("hidden");
    $("provApiKeyInput").focus();
  }

  function closeAddProviderModal() {
    $("addProviderModal").classList.add("hidden");
  }

  function applyProviderPreset(key) {
    const p = PROVIDER_PRESETS[key];
    if (!p) return;
    $("provIdInput").value = p.id;
    $("provLabelInput").value = p.label;
    $("provKindSelect").value = p.kind;
    $("provBaseUrlInput").value = p.baseUrl;
    $("provModelInput").value = p.model;
  }

  function isLocalProviderKind(kind) {
    return ["ollama", "lmstudio", "llamacpp", "vllm"].includes(String(kind || "").toLowerCase());
  }

  const LAB_CAPABILITY_DEFS = [
    { key: "streaming", short: "Stream", label: "Streaming", testIds: ["02", "14"] },
    { key: "toolCalling", short: "Tools", label: "Tool Calling", testIds: ["03", "04", "06"] },
    { key: "sequentialTools", short: "Seq", label: "Sequential Tools", testIds: ["05", "07", "11"] },
    { key: "structuredJson", short: "JSON", label: "Structured JSON", testIds: ["12"] },
    { key: "longContext", short: "Context", label: "Long Context", testIds: ["08"] },
    { key: "cancellationTimeout", short: "Cancel/TO", label: "Cancel & Timeout", testIds: ["10", "13"] },
    { key: "errorRecoveryFallback", short: "Recovery", label: "Error Recovery", testIds: ["09"] },
  ];

  function getCompatCapabilities(compat) {
    if (!compat) return null;
    if (compat.capabilities) return compat.capabilities;
    const byId = new Map((compat.outcomes || []).map((o) => [o.id, o]));
    const derived = {};
    for (const def of LAB_CAPABILITY_DEFS) {
      const present = def.testIds.map((id) => byId.get(id)).filter(Boolean);
      const passedCount = present.filter((o) => o.passed).length;
      derived[def.key] = {
        key: def.key,
        label: def.label,
        passed: present.length > 0 && passedCount === present.length,
        passedCount,
        totalCount: present.length,
        testIds: def.testIds,
      };
    }
    return derived;
  }

  function getCompatVerdict(compat) {
    if (!compat) return { label: "Untested", badgeClass: "" };
    if (compat.level === "agent_compatible") return { label: compat.verdict || "Autonomous Coding Ready", badgeClass: "completed" };
    if (compat.level === "tool_compatible") return { label: compat.verdict || "Tool-Assisted Only", badgeClass: "running" };
    if (compat.level === "coding_compatible" || compat.level === "chat_compatible") {
      return { label: compat.verdict || "Chat / Basic Only", badgeClass: "" };
    }
    return { label: compat.verdict || "Not Suitable", badgeClass: "failed" };
  }

  function renderModelIntelligence() {
    const body = $("modelsBody");
    if (!body) return;

    const runAllBtn = $("modelsRunAllBtn");
    if (runAllBtn) {
      runAllBtn.disabled = Boolean(state.compatBatchRunning || state.compatRunningKey);
      runAllBtn.textContent = state.compatBatchRunning ? "Running Lab…" : "Run Lab (Online)";
    }

    const rows = [];
    for (const p of state.providers) {
      const health = state.providerHealth[p.id];
      const models = state.modelsByProvider[p.id] || [];
      if (models.length > 0) {
        for (const m of models) {
          rows.push({ provider: p, model: m, health });
        }
      } else {
        rows.push({
          provider: p,
          model: { id: p.model || "—", label: p.model || "Default", contextLength: p.contextLength, supportsTools: undefined },
          health,
        });
      }
    }

    if (rows.length === 0) {
      body.innerHTML = `
        <div class="empty-hero">
          <div class="empty-hero-icon">${Icons.cpu(20)}</div>
          <h2>No Providers Registered</h2>
          <p>Connect to the local daemon and register Ollama, InfoSpica, or OpenAI-compatible providers to compare models here.</p>
        </div>
      `;
      return;
    }

    let testedCount = 0;
    let autonomousCount = 0;
    for (const { provider: p, model: m } of rows) {
      const rep = state.compatReports[`${p.id}::${m.id}`];
      if (rep) {
        testedCount += 1;
        if (rep.level === "agent_compatible") autonomousCount += 1;
      }
    }

    const selectedReport = state.selectedCompatKey ? state.compatReports[state.selectedCompatKey] : null;
    const selectedCaps = selectedReport ? getCompatCapabilities(selectedReport) : null;

    body.innerHTML = `
      <div class="lab-summary-bar">
        <div class="lab-summary-stats">
          <div class="lab-stat">
            <span class="lab-stat-val">${rows.length}</span>
            <span class="lab-stat-lbl">Models</span>
          </div>
          <div class="lab-stat">
            <span class="lab-stat-val" style="color:var(--status-success);">${autonomousCount}</span>
            <span class="lab-stat-lbl">Autonomous Ready</span>
          </div>
          <div class="lab-stat">
            <span class="lab-stat-val">${testedCount}</span>
            <span class="lab-stat-lbl">Lab Tested</span>
          </div>
          <div class="lab-stat">
            <span class="lab-stat-val">${rows.length - testedCount}</span>
            <span class="lab-stat-lbl">Untested</span>
          </div>
        </div>
        <div class="lab-summary-note">
          Suitability is determined by live Compatibility Lab probes (streaming, tool calling, sequential tools, structured JSON, long context, cancellation/timeout, and error recovery), not model names.
        </div>
      </div>

      <div class="model-table-wrap">
        <table class="model-table">
          <thead>
            <tr>
              <th>Provider</th>
              <th>Type</th>
              <th>Model</th>
              <th>Health</th>
              <th>Context</th>
              <th>Autonomous Suitability</th>
              <th>Lab Capabilities (7)</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            ${rows
              .map(({ provider: p, model: m, health }) => {
                const key = `${p.id}::${m.id}`;
                const isActive = state.activeProviderId === p.id && state.activeModelId === m.id;
                const local = isLocalProviderKind(p.kind);
                const ok = health ? health.ok : false;
                const ctx = m.contextLength || p.contextLength;
                const compat = state.compatReports[key];
                const compatRunning = state.compatRunningKey === key;
                const verdict = getCompatVerdict(compat);
                const caps = getCompatCapabilities(compat);
                const capPills = LAB_CAPABILITY_DEFS.map((def) => {
                  const st = caps?.[def.key];
                  if (!st || st.totalCount === 0) {
                    return `<span class="lab-cap-pill" title="${escapeHtml(def.label)}: Untested">${escapeHtml(def.short)} —</span>`;
                  }
                  const cls = st.passed ? "pass" : "fail";
                  const mark = st.passed ? "✓" : "✕";
                  return `<span class="lab-cap-pill ${cls}" title="${escapeHtml(def.label)}: ${st.passedCount}/${st.totalCount} passed">${escapeHtml(def.short)} ${mark}</span>`;
                }).join("");

                return `
                  <tr class="${isActive ? "active-row" : ""}">
                    <td><strong>${escapeHtml(p.label || p.id)}</strong><div class="list-item-sub mono">${escapeHtml(p.kind)}</div></td>
                    <td><span class="status-badge ${local ? "completed" : "running"}">${local ? "Local" : "Hosted"}</span></td>
                    <td class="mono">${escapeHtml(m.id)}</td>
                    <td><span class="status-badge ${ok ? "completed" : "failed"}">${ok ? "Online" : "Offline"}</span></td>
                    <td class="mono">${ctx ? `${ctx.toLocaleString()}` : "—"}</td>
                    <td>
                      ${
                        compat
                          ? `<span class="status-badge ${verdict.badgeClass}">${escapeHtml(verdict.label)}</span> <span class="mono" style="font-size:11px; color:var(--text-muted);">${compat.score}%</span>`
                          : `<span class="status-badge">Untested</span>`
                      }
                    </td>
                    <td><div class="lab-cap-strip">${capPills}</div></td>
                    <td>
                      <div style="display:flex; gap:6px;">
                        <button type="button" class="${isActive ? "btn-secondary-sm" : "btn-primary-sm"}" data-use-model="${escapeHtml(key)}" style="height:24px; padding:0 8px; font-size:11px;">
                          ${isActive ? "Active" : "Use"}
                        </button>
                        <button type="button" class="btn-secondary-sm" data-run-compat="${escapeHtml(key)}" ${compatRunning || state.compatBatchRunning ? "disabled" : ""} style="height:24px; padding:0 8px; font-size:11px;">
                          ${compatRunning ? "Testing…" : "Run Lab"}
                        </button>
                        ${
                          compat
                            ? `<button type="button" class="btn-secondary-sm" data-inspect-compat="${escapeHtml(key)}" style="height:24px; padding:0 8px; font-size:11px;">${state.selectedCompatKey === key ? "Hide" : "Details"}</button>`
                            : ""
                        }
                      </div>
                    </td>
                  </tr>
                `;
              })
              .join("")}
          </tbody>
        </table>
      </div>

      ${
        selectedReport
          ? `
        <div class="lab-detail-card">
          <div class="lab-detail-head">
            <div>
              <strong>Compatibility Lab Report:</strong> <span class="mono">${escapeHtml(selectedReport.model)}</span>
              <span class="pill-meta" style="margin-left:8px;">${escapeHtml(getCompatVerdict(selectedReport).label)} · ${selectedReport.score}%</span>
            </div>
            <div style="display:flex; align-items:center; gap:8px;">
              <span class="mono" style="font-size:11px; color:var(--text-muted);">Evaluated ${selectedReport.evaluatedAt ? new Date(selectedReport.evaluatedAt).toLocaleString() : ""}</span>
              <button type="button" class="btn-secondary-sm" id="closeLabDetailBtn" style="height:24px; padding:0 8px; font-size:11px;">Close</button>
            </div>
          </div>
          <div class="lab-detail-grid">
            ${LAB_CAPABILITY_DEFS.map((def) => {
              const st = selectedCaps?.[def.key];
              const ok = st?.passed;
              const txt = !st || st.totalCount === 0 ? "Untested" : `${st.passedCount}/${st.totalCount} passed`;
              return `
                <div class="lab-detail-cap">
                  <div class="lab-detail-cap-title">${escapeHtml(def.label)}</div>
                  <div class="lab-detail-cap-status" style="color:${!st || st.totalCount === 0 ? "var(--text-muted)" : ok ? "var(--status-success)" : "var(--status-error)"};">
                    ${ok ? "✓ " : st?.totalCount ? "✕ " : ""}${escapeHtml(txt)}
                  </div>
                </div>
              `;
            }).join("")}
          </div>
          <div class="model-table-wrap" style="border:none; border-radius:0;">
            <table class="model-table">
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Test</th>
                  <th>Category</th>
                  <th>Status</th>
                  <th>Duration</th>
                  <th>Diagnostic Detail</th>
                </tr>
              </thead>
              <tbody>
                ${(selectedReport.outcomes || [])
                  .map(
                    (o) => `
                  <tr>
                    <td class="mono">${escapeHtml(o.id)}</td>
                    <td>${escapeHtml(o.name)}</td>
                    <td class="mono" style="font-size:11px; color:var(--text-muted);">${escapeHtml(o.category)}</td>
                    <td><span class="status-badge ${o.passed ? "completed" : "failed"}">${o.passed ? "Pass" : "Fail"}</span></td>
                    <td class="mono">${typeof o.durationMs === "number" ? `${o.durationMs}ms` : "—"}</td>
                    <td class="mono" style="font-size:11px; max-width:340px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${escapeHtml(o.detail || "")}">${escapeHtml(o.detail || "—")}</td>
                  </tr>
                `,
                  )
                  .join("")}
              </tbody>
            </table>
          </div>
        </div>
      `
          : ""
      }
    `;

    body.querySelectorAll("[data-use-model]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const [pid, mid] = btn.dataset.useModel.split("::");
        state.activeProviderId = pid;
        state.activeModelId = mid;
        storage.set("activeProviderId", pid);
        storage.set("activeModelId", mid);
        renderModelSelect();
        renderChrome();
        renderRightPanel();
        renderModelIntelligence();
        toast(`Switched model to ${mid}`, "ok");
      });
    });

    body.querySelectorAll("[data-run-compat]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const key = btn.dataset.runCompat;
        const [providerId, model] = key.split("::");
        state.compatRunningKey = key;
        renderModelIntelligence();
        try {
          const report = await rpc.call("compat.run", { providerId, model });
          state.compatReports[key] = report;
          state.selectedCompatKey = key;
          renderModelSelect();
          renderComposerContext();
          toast(`Lab: ${model} scored ${report.score}% (${getCompatVerdict(report).label})`, "ok");
        } catch (err) {
          toast(`Lab failed: ${err.message}`, "error");
        } finally {
          state.compatRunningKey = null;
          renderModelIntelligence();
        }
      });
    });

    body.querySelectorAll("[data-inspect-compat]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.dataset.inspectCompat;
        state.selectedCompatKey = state.selectedCompatKey === key ? null : key;
        renderModelIntelligence();
      });
    });

    $("closeLabDetailBtn")?.addEventListener("click", () => {
      state.selectedCompatKey = null;
      renderModelIntelligence();
    });
  }

  function clearActiveTerminal() {
    const active = state.terminalStreams.get(state.activeTerminalId);
    if (active) active.output = "";
    renderTerminal();
  }

  // ── Event Wiring ──────────────────────────────────────────────────────────
  function bindEvents() {
    $("toggleSidebarBtn").addEventListener("click", toggleSidebar);
    $("toggleRightBtn").addEventListener("click", toggleRightPanel);
    $("closeRightBtn").addEventListener("click", toggleRightPanel);
    $("railTerminalBtn").addEventListener("click", toggleTerminal);
    $("navTerminalBtn")?.addEventListener("click", toggleTerminal);
    $("sidebarNewAgentCta")?.addEventListener("click", () => {
      startNewChat();
      setViewMode("agent");
      $("composerInput")?.focus();
    });
    $("sidebarSettingsBtn")?.addEventListener("click", () => openSettingsModal("connection"));
    $("mcpRefreshBtn")?.addEventListener("click", () => void CA.renderMcpScreen());
    $("skillsOpenKnowledgeBtn")?.addEventListener("click", () => setViewMode("knowledge"));
    $("historyRefreshBtn")?.addEventListener("click", async () => {
      await refreshSessions();
      CA.renderHistoryScreen({ loadSession, setViewMode });
    });
    $("terminalCloseBtn").addEventListener("click", toggleTerminal);
    $("statusTerminalItem").addEventListener("click", toggleTerminal);

    // Responsive: drawer scrim closes side panels; recompute on resize.
    const scrim = $("drawerScrim");
    if (scrim) scrim.addEventListener("click", closeDrawers);

    let resizeRaf = 0;
    window.addEventListener("resize", () => {
      if (resizeRaf) cancelAnimationFrame(resizeRaf);
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = 0;
        applyLayoutState();
      });
    });

    $("themeToggleBtn").addEventListener("click", () =>
      applyTheme(state.theme === "dark" ? "light" : "dark"),
    );

    $("workspaceSelectorBtn").addEventListener("click", pickAndOpenWorkspace);
    $("openWorkspaceBtn").addEventListener("click", pickAndOpenWorkspace);
    $("statusWorkspaceItem").addEventListener("click", pickAndOpenWorkspace);

    $("topbarModelBtn").addEventListener("click", () => setViewMode("models"));
    $("statusModelItem").addEventListener("click", () => setViewMode("models"));
    $("projectsOpenFolderBtn").addEventListener("click", pickAndOpenWorkspace);
    $("knowledgeReindexBtn").addEventListener("click", async () => {
      if (!state.activeProject) return;
      try {
        const report = await rpc.call("project.index", { projectId: state.activeProject.id, force: false });
        await refreshProjectContext();
        toast(`Indexed ${report.meta.fileCount} files (+${report.added} added, ${report.updated} updated)`, "ok");
      } catch (err) {
        toast(`Index failed: ${err.message}`, "error");
      }
    });
    $("controlCancelBtn").addEventListener("click", stopTask);
    $("changesCreateCheckpointBtn").addEventListener("click", async () => {
      if (!state.activeProject) return toast("Open a project first", "warn");
      try {
        await rpc.call("project.createCheckpoint", { projectId: state.activeProject.id, label: "Manual checkpoint" });
        await refreshProjectContext();
        toast("Git checkpoint created", "ok");
      } catch (err) {
        toast(`Checkpoint failed: ${err.message}`, "error");
      }
    });
    $("changesRollbackBtn").addEventListener("click", async () => {
      const sel = $("changesCheckpointSelect");
      const cpId = sel?.value;
      const cpLabel = sel?.options?.[sel.selectedIndex]?.text || cpId;
      if (!state.activeProject || !cpId) return toast("Select a checkpoint first", "warn");
      if (!global.confirm(`Roll back workspace "${state.activeProject.name}" to checkpoint "${cpLabel}"?`)) return;
      try {
        await rpc.call("project.rollback", { projectId: state.activeProject.id, checkpointId: cpId });
        await refreshProjectContext();
        toast("Rolled back workspace to checkpoint", "ok");
      } catch (err) {
        toast(`Rollback failed: ${err.message}`, "error");
      }
    });
    $("changesCopyDiffBtn").addEventListener("click", () => {
      const chg = state.codeChanges.find((c) => c.id === state.activeChangeId);
      if (chg) copyText(chg.diffText);
    });
    $("changesMarkReviewedBtn").addEventListener("click", () => {
      const chg = state.codeChanges.find((c) => c.id === state.activeChangeId);
      if (chg) {
        chg.reviewed = !chg.reviewed;
        renderChangesReview();
      }
    });
    $("modelsAddProviderBtn").addEventListener("click", openAddProviderModal);
    $("closeAddProviderBtn").addEventListener("click", closeAddProviderModal);
    $("cancelAddProviderBtn").addEventListener("click", closeAddProviderModal);
    $("addProviderModal").addEventListener("click", (e) => {
      if (e.target === $("addProviderModal")) closeAddProviderModal();
    });
    $("provPresetSelect").addEventListener("change", (e) => applyProviderPreset(e.target.value));
    $("saveAddProviderBtn").addEventListener("click", async () => {
      const id = $("provIdInput").value.trim();
      const label = $("provLabelInput").value.trim() || id;
      const kind = $("provKindSelect").value;
      const baseUrl = $("provBaseUrlInput").value.trim();
      const model = $("provModelInput").value.trim();
      const apiKey = $("provApiKeyInput").value.trim();
      if (!id || !baseUrl || !kind) {
        toast("Provider ID, Kind, and Base URL are required", "warn");
        return;
      }
      const isLocalBase = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?/i.test(baseUrl);
      const existingProv = state.providers.find((p) => p.id === id);
      if (!isLocalBase && !apiKey && !existingProv?.apiKeyRef) {
        toast("API Key is required for hosted providers (Gemini, OpenAI, Groq, InfoSpica)", "warn");
        $("provApiKeyInput").focus();
        return;
      }
      const config = {
        id,
        kind,
        label,
        baseUrl,
        ...(model ? { model } : {}),
        ...(apiKey ? { apiKeyRef: `secure-store:${id}` } : {}),
      };
      try {
        await rpc.call("provider.register", { config, apiKey: apiKey || undefined });
        state.activeProviderId = id;
        if (model) state.activeModelId = model;
        storage.set("activeProviderId", id);
        if (model) storage.set("activeModelId", model);
        closeAddProviderModal();
        await syncInitialDaemonData();
        renderModelIntelligence();
        toast(`Saved provider: ${label}`, "ok");
      } catch (err) {
        toast(`Failed to save provider: ${err.message}`, "error");
      }
    });
    $("modelsRunAllBtn")?.addEventListener("click", async () => {
      if (state.compatBatchRunning || state.compatRunningKey) return;
      const targets = [];
      for (const p of state.providers) {
        if (!state.providerHealth[p.id]?.ok) continue;
        const models = state.modelsByProvider[p.id] || [];
        if (models.length > 0) {
          for (const m of models) targets.push({ providerId: p.id, model: m.id });
        } else if (p.model) {
          targets.push({ providerId: p.id, model: p.model });
        }
      }
      if (targets.length === 0) {
        toast("No online models available to test", "warn");
        return;
      }
      state.compatBatchRunning = true;
      renderModelIntelligence();
      let passed = 0;
      try {
        for (const t of targets) {
          const key = `${t.providerId}::${t.model}`;
          state.compatRunningKey = key;
          renderModelIntelligence();
          try {
            const report = await rpc.call("compat.run", { providerId: t.providerId, model: t.model });
            state.compatReports[key] = report;
            state.selectedCompatKey = key;
            if (report.level === "agent_compatible") passed += 1;
          } catch (err) {
            toast(`Lab failed for ${t.model}: ${err.message}`, "error");
          }
        }
        toast(`Lab completed ${targets.length} model(s): ${passed} autonomous ready`, "ok");
      } finally {
        state.compatRunningKey = null;
        state.compatBatchRunning = false;
        renderModelSelect();
        renderComposerContext();
        renderModelIntelligence();
      }
    });
    $("modelsRefreshBtn").addEventListener("click", async () => {
      if (state.connectionStatus !== "connected") {
        try {
          await rpc.connect(state.daemonUrl, state.daemonToken);
        } catch (err) {
          toast(`Not connected to daemon: ${err.message}`, "error");
          openSettingsModal();
          return;
        }
      }
      const ok = await syncInitialDaemonData();
      renderModelIntelligence();
      if (ok) toast("Refreshed provider health & models", "ok");
    });
    $("topbarConnBtn").addEventListener("click", () => openSettingsModal("connection"));
    $("statusConnItem").addEventListener("click", () => openSettingsModal("connection"));
    $("settingsBtn").addEventListener("click", () => openSettingsModal("connection"));

    document.querySelectorAll("[data-settings-tab]").forEach((btn) => {
      btn.addEventListener("click", () => switchSettingsTab(btn.dataset.settingsTab));
    });
    $("cfgThemeSelect").addEventListener("change", (e) => applyTheme(e.target.value));
    $("cfgDefaultModeSelect").addEventListener("change", (e) => {
      state.agentMode = e.target.value;
      storage.set("agentMode", state.agentMode);
      renderChrome();
    });
    $("cfgPolicyModeSelect").addEventListener("change", (e) => {
      state.policyMode = e.target.value;
      storage.set("policyMode", state.policyMode);
      renderChrome();
    });
    $("cfgToggleSidebarBtn").addEventListener("click", toggleSidebar);
    $("cfgToggleRightBtn").addEventListener("click", toggleRightPanel);
    $("cfgToggleTermBtn").addEventListener("click", toggleTerminal);
    $("settingsAddProviderBtn").addEventListener("click", () => {
      closeSettingsModal();
      openAddProviderModal();
    });
    $("cfgForceReindexBtn").addEventListener("click", async () => {
      if (!state.activeProject) return toast("Open a project first", "warn");
      try {
        const report = await rpc.call("project.index", { projectId: state.activeProject.id, force: true });
        await refreshProjectContext();
        $("cfgIndexStatusText").textContent = `${state.activeProject.name}: ${report.meta.fileCount} files · ${report.meta.symbolCount} symbols`;
        toast(`Re-indexed ${report.meta.fileCount} files`, "ok");
      } catch (err) {
        toast(`Re-index failed: ${err.message}`, "error");
      }
    });

    $("cfgRunDiagBtn")?.addEventListener("click", () => void CA.runConnectionDiagnostics());
    $("cfgRefreshMcpBtn")?.addEventListener("click", () => void CA.renderSettingsIntegrations());

    $("closeSettingsBtn").addEventListener("click", closeSettingsModal);
    $("closeSettingsFooterBtn").addEventListener("click", closeSettingsModal);
    $("settingsModal").addEventListener("click", (e) => {
      if (e.target === $("settingsModal")) closeSettingsModal();
    });

    $("cfgConnectBtn").addEventListener("click", async () => {
      const url = $("cfgDaemonUrl").value.trim() || "ws://127.0.0.1:4319";
      const token = $("cfgDaemonToken").value.trim();
      state.daemonUrl = url;
      state.daemonToken = token;
      storage.set("daemonUrl", url);
      storage.set("daemonToken", token);
      try {
        await rpc.connect(url, token);
        toast("Connected to daemon", "ok");
        closeSettingsModal();
      } catch (err) {
        toast(err.message, "error");
      }
    });

    $("cfgDisconnectBtn").addEventListener("click", () => {
      rpc.disconnect(true);
      toast("Disconnected from daemon", "warn");
    });

    $("cfgUninstallBtn").addEventListener("click", handleUninstall);

    $("cfgBrowseWorkspaceBtn").addEventListener("click", async () => {
      if (global.codeAgent?.selectDirectory) {
        const dir = await global.codeAgent.selectDirectory();
        if (dir) $("cfgWorkspacePath").value = dir;
      }
    });

    $("cfgOpenWorkspaceBtn").addEventListener("click", async () => {
      const p = $("cfgWorkspacePath").value.trim();
      if (p) {
        await openWorkspaceByPath(p);
        closeSettingsModal();
      }
    });

    // Rail navigation
    document.querySelectorAll(".rail-btn[data-rail]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = btn.dataset.rail;
        if (isNarrowLayout()) {
          drawerSidebarOpen = true;
          drawerRightOpen = false;
          applyLayoutState();
        } else if (state.sidebarCollapsed) {
          state.sidebarCollapsed = false;
          storage.set("sidebarCollapsed", false);
          applyLayoutState();
        }
        state.sidebarSection = target;
        renderSidebar();
      });
    });

    // View mode switcher
    document.querySelectorAll("[data-view-mode]").forEach((btn) => {
      btn.addEventListener("click", () => setViewMode(btn.dataset.viewMode));
    });

    // Composer
    $("composerForm").addEventListener("submit", sendTask);
    $("stopTaskBtn").addEventListener("click", stopTask);
    $("newChatHeaderBtn").addEventListener("click", startNewChat);
    $("sidebarNewChatBtn").addEventListener("click", startNewChat);

    const addCtxPopover = $("addContextPopover");
    const addCtxBtn = $("composerAddContextBtn");

    addCtxBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      addCtxPopover.classList.toggle("hidden");
    });

    document.addEventListener("click", (e) => {
      if (!addCtxPopover.classList.contains("hidden") && !addCtxPopover.contains(e.target) && e.target !== addCtxBtn) {
        addCtxPopover.classList.add("hidden");
      }
    });

    addCtxPopover.querySelectorAll("[data-ctx-action]").forEach((item) => {
      item.addEventListener("click", async () => {
        const action = item.dataset.ctxAction;
        addCtxPopover.classList.add("hidden");
        const input = $("composerInput");

        if (action === "files") {
          $("screenshotFileInput").click();
          return;
        }
        if (action === "folder") {
          await pickAndOpenWorkspace();
          return;
        }
        if (action === "mentions") {
          const cursor = input.selectionStart ?? input.value.length;
          const before = input.value.slice(0, cursor);
          const after = input.value.slice(cursor);
          const prefix = before && !/\s$/.test(before) ? " @" : "@";
          input.value = before + prefix + after;
          const pos = before.length + prefix.length;
          input.setSelectionRange(pos, pos);
          input.focus();
          updateMentionFromInput();
          return;
        }
        if (action === "actions") {
          const actions = [
            { label: "/plan — Switch to Plan mode (read-only)", apply: () => { state.agentMode = "plan"; $("composerModeSelect").value = "plan"; storage.set("agentMode", "plan"); toast("Switched to Plan mode", "ok"); } },
            { label: "/build — Switch to Build mode", apply: () => { state.agentMode = "build"; $("composerModeSelect").value = "build"; storage.set("agentMode", "build"); toast("Switched to Build mode", "ok"); } },
            { label: "/undo — Undo last agent edit", apply: async () => { if (!state.activeProject) return toast("Open a project first", "warn"); try { await rpc.call("project.undo", { projectId: state.activeProject.id }); toast("Undid last snapshot", "ok"); await refreshProjectContext(); } catch (err) { toast(err.message, "error"); } } },
            { label: "/redo — Redo snapshot", apply: async () => { if (!state.activeProject) return toast("Open a project first", "warn"); try { await rpc.call("project.redo", { projectId: state.activeProject.id }); toast("Redid snapshot", "ok"); await refreshProjectContext(); } catch (err) { toast(err.message, "error"); } } },
            { label: "/new — Start new chat", apply: () => startNewChat() },
          ];
          const pop = $("mentionPopover");
          pop.innerHTML = `<div class="mention-header">Actions</div>` + actions.map((a, i) => `<div class="mention-item" data-action-idx="${i}"><span class="mono">${escapeHtml(a.label)}</span></div>`).join("");
          pop.classList.remove("hidden");
          pop.querySelectorAll("[data-action-idx]").forEach((el) => {
            el.addEventListener("click", () => {
              pop.classList.add("hidden");
              actions[Number(el.dataset.actionIdx)]?.apply();
            });
          });
          return;
        }
        if (action === "browser") {
          const snippet = "Verify http://127.0.0.1:3000 using browser_verify";
          input.value = input.value ? `${input.value.trim()} ${snippet}` : snippet;
          input.focus();
        }
      });
    });

    $("screenshotFileInput").addEventListener("change", (e) => {
      const files = Array.from(e.target.files || []);
      for (const file of files) {
        if (file.type && file.type.startsWith("image/")) {
          attachImageFile(file);
        } else if (isDocumentFile(file)) {
          attachDocumentFile(file);
        } else {
          attachFileToComposer(file.name);
        }
      }
      e.target.value = "";
    });

    const composerBox = $("composerForm");
    composerBox.addEventListener("dragenter", (e) => {
      if (e.dataTransfer?.types?.includes("Files")) {
        e.preventDefault();
        composerBox.classList.add("drag-over");
      }
    });
    composerBox.addEventListener("dragover", (e) => {
      if (e.dataTransfer?.types?.includes("Files")) {
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        composerBox.classList.add("drag-over");
      }
    });
    composerBox.addEventListener("dragleave", (e) => {
      if (!composerBox.contains(e.relatedTarget)) {
        composerBox.classList.remove("drag-over");
      }
    });
    composerBox.addEventListener("drop", (e) => {
      const files = Array.from(e.dataTransfer?.files || []);
      if (files.length === 0) return;
      e.preventDefault();
      composerBox.classList.remove("drag-over");
      for (const file of files) {
        if (file.type.startsWith("image/")) {
          attachImageFile(file);
        } else if (isDocumentFile(file)) {
          attachDocumentFile(file);
        }
      }
    });

    $("composerInput").addEventListener("paste", (e) => {
      const items = Array.from(e.clipboardData?.items || []);
      const imageItems = items.filter((item) => item.type && item.type.startsWith("image/"));
      if (imageItems.length === 0) return;
      e.preventDefault();
      for (const item of imageItems) {
        const file = item.getAsFile();
        if (file) attachImageFile(file);
      }
    });

    $("composerInput").addEventListener("keydown", (e) => {
      if (mentionState.open && mentionState.matches.length > 0) {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          mentionState.selectedIdx = (mentionState.selectedIdx + 1) % mentionState.matches.length;
          renderMentionPopover();
          return;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          mentionState.selectedIdx =
            (mentionState.selectedIdx - 1 + mentionState.matches.length) % mentionState.matches.length;
          renderMentionPopover();
          return;
        }
        if (e.key === "Enter" || e.key === "Tab") {
          e.preventDefault();
          selectMentionItem(mentionState.matches[mentionState.selectedIdx]);
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          closeMentionPopover();
          return;
        }
      }
      if (e.key === "ArrowUp" && !e.shiftKey) {
        const input = $("composerInput");
        const cursor = input.selectionStart ?? 0;
        const onFirstLine = !input.value.slice(0, cursor).includes("\n");
        if (onFirstLine) {
          const hist = storage.get("promptHistory", []);
          if (hist.length > 0 && promptHistoryIdx < hist.length - 1) {
            e.preventDefault();
            if (promptHistoryIdx === -1) promptDraft = input.value;
            promptHistoryIdx += 1;
            input.value = hist[promptHistoryIdx];
            input.style.height = "auto";
            input.style.height = `${Math.min(180, input.scrollHeight)}px`;
            input.setSelectionRange(input.value.length, input.value.length);
            return;
          }
        }
      }
      if (e.key === "ArrowDown" && !e.shiftKey && promptHistoryIdx >= 0) {
        const input = $("composerInput");
        const cursor = input.selectionStart ?? input.value.length;
        const onLastLine = !input.value.slice(cursor).includes("\n");
        if (onLastLine) {
          e.preventDefault();
          const hist = storage.get("promptHistory", []);
          promptHistoryIdx -= 1;
          input.value = promptHistoryIdx >= 0 ? hist[promptHistoryIdx] : promptDraft;
          input.style.height = "auto";
          input.style.height = `${Math.min(180, input.scrollHeight)}px`;
          input.setSelectionRange(input.value.length, input.value.length);
          return;
        }
      }
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        sendTask();
      }
    });

    $("composerInput").addEventListener("input", () => {
      const el = $("composerInput");
      el.style.height = "auto";
      el.style.height = `${Math.min(180, el.scrollHeight)}px`;
      updateMentionFromInput();
    });

    $("composerInput").addEventListener("blur", () => {
      setTimeout(closeMentionPopover, 150);
    });

    $("composerModeSelect").addEventListener("change", (e) => {
      state.agentMode = e.target.value;
      storage.set("agentMode", state.agentMode);
      renderChrome();
    });

    $("composerPolicySelect").addEventListener("change", (e) => {
      state.policyMode = e.target.value;
      storage.set("policyMode", state.policyMode);
      renderChrome();
    });

    $("composerModelSelect").addEventListener("change", (e) => {
      const [pid, mid] = e.target.value.split("::");
      if (pid && mid) {
        state.activeProviderId = pid;
        state.activeModelId = mid;
        storage.set("activeProviderId", pid);
        storage.set("activeModelId", mid);
        renderChrome();
        renderRightPanel();
      }
    });

    // Editor actions
    $("editorToggleEditBtn").addEventListener("click", () => {
      state.editorEditMode = !state.editorEditMode;
      renderEditor();
    });
    $("editorSaveBtn").addEventListener("click", saveActiveEditorFile);
    $("editorCopyBtn").addEventListener("click", () => {
      const f = state.openFiles.find((x) => x.path === state.activeFilePath);
      if (f) copyText(f.content);
    });

    $("editorAttachBtn").addEventListener("click", () => {
      if (state.activeFilePath) attachFileToComposer(state.activeFilePath);
    });

    // Terminal actions
    $("terminalClearBtn").addEventListener("click", clearActiveTerminal);
    $("terminalCopyBtn").addEventListener("click", () => {
      const active = state.terminalStreams.get(state.activeTerminalId);
      if (active) copyText(active.output);
    });
    $("terminalAutoScrollBtn").addEventListener("click", () => {
      state.terminalAutoScroll = !state.terminalAutoScroll;
      $("terminalAutoScrollBtn").textContent = `Auto-scroll: ${state.terminalAutoScroll ? "On" : "Off"}`;
    });
    const termHistory = [];
    let termHistIdx = -1;
    $("terminalCmdInput").addEventListener("keydown", (e) => {
      if (e.key === "ArrowUp" && termHistory.length > 0) {
        e.preventDefault();
        termHistIdx = termHistIdx < 0 ? termHistory.length - 1 : Math.max(0, termHistIdx - 1);
        $("terminalCmdInput").value = termHistory[termHistIdx] || "";
      } else if (e.key === "ArrowDown" && termHistIdx >= 0) {
        e.preventDefault();
        termHistIdx++;
        if (termHistIdx >= termHistory.length) {
          termHistIdx = -1;
          $("terminalCmdInput").value = "";
        } else {
          $("terminalCmdInput").value = termHistory[termHistIdx] || "";
        }
      }
    });
    $("terminalInputForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const cmd = $("terminalCmdInput").value.trim();
      if (!cmd) return;
      if (!state.activeProject) return toast("Open a project first", "warn");
      termHistory.push(cmd);
      termHistIdx = -1;
      $("terminalCmdInput").value = "";
      try {
        const proc = await rpc.call("terminal.exec", { projectId: state.activeProject.id, command: cmd });
        if (proc?.processId) {
          state.terminalStreams.set(proc.processId, {
            processId: proc.processId,
            command: cmd,
            output: `$ ${cmd}\n`,
            status: "running",
            startedAt: Date.now(),
          });
          state.activeTerminalId = proc.processId;
          renderTerminal();
          renderChrome();
        }
      } catch (err) {
        toast(`Terminal failed: ${err.message}`, "error");
      }
    });
    $("terminalStopBtn").addEventListener("click", async () => {
      if (!state.activeTerminalId) return;
      try {
        await rpc.call("terminal.stop", { processId: state.activeTerminalId });
        const s = state.terminalStreams.get(state.activeTerminalId);
        if (s) s.status = "stopped";
        renderTerminal();
      } catch (err) {
        toast(`Stop failed: ${err.message}`, "error");
      }
    });

    // Approval buttons
    $("topbarApprovalBtn").addEventListener("click", () => {
      if (state.viewMode !== "agent" && state.viewMode !== "split") {
        setViewMode("agent");
      }
      const card = document.querySelector(".inline-approval-card");
      if (card) {
        card.scrollIntoView({ behavior: "smooth", block: "center" });
      } else {
        showNextApprovalModal();
      }
    });
    $("approvalApproveBtn").addEventListener("click", () => resolveApproval(0, true));
    $("approvalRejectBtn").addEventListener("click", () => resolveApproval(0, false));

    // Command palette
    $("cmdPaletteBtn").addEventListener("click", openPalette);
    $("paletteModal").addEventListener("click", (e) => {
      if (e.target === $("paletteModal")) closePalette();
    });
    $("paletteInput").addEventListener("input", (e) => renderPaletteItems(e.target.value));
    $("paletteInput").addEventListener("keydown", (e) => ensurePalette().handleKeydown(e));

    // Global keyboard shortcuts
    document.addEventListener("keydown", (e) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if ($("paletteModal").classList.contains("hidden")) openPalette();
        else closePalette();
      } else if (mod && e.key.toLowerCase() === "b") {
        e.preventDefault();
        toggleSidebar();
      } else if (mod && e.key === "`") {
        e.preventDefault();
        toggleTerminal();
      } else if (mod && e.key === ",") {
        e.preventDefault();
        openSettingsModal();
      } else if (e.key === "Escape") {
        closePalette();
        closeSettingsModal();
      }
    });

    // RPC subscriptions
    rpc.onStatus((status) => {
      state.connectionStatus = status;
      renderChrome();
      if (state.viewMode === "home") renderHome();
      if (status === "connected") {
        syncInitialDaemonData();
      }
    });

    rpc.onAuthError(() => {
      toast("Daemon rejected connection: enter your auth token in Settings", "warn", 4500);
      openSettingsModal();
    });

    rpc.onEvent(handleDaemonEvent);
  }

  // ── Bootstrap ─────────────────────────────────────────────────────────────
  async function init() {
    mountStaticIcons();
    applyTheme(state.theme);
    applyLayoutState();
    setupResizers();
    document.querySelectorAll("[data-nav-ico]").forEach((el) => {
      const key = el.dataset.navIco;
      if (key && typeof Icons[key] === "function") {
        el.innerHTML = Icons[key](14);
      }
    });

    bindEvents();

    renderChrome();
    renderSidebar();
    renderHome();
    renderChatStream();
    renderEditor();
    renderTerminal();
    renderRightPanel();
    renderComposerContext();

    // Load Electron preload config & updater state if available
    function applyUpdateUi(u) {
      if (!u) return;
      if ($("cfgAppVersion") && u.currentVersion) {
        $("cfgAppVersion").textContent = `v${u.currentVersion}`;
      }
      if ($("cfgUpdateStatus")) {
        $("cfgUpdateStatus").textContent = u.message || u.status || "Idle";
      }
      const isDownloaded = u.status === "downloaded";
      const isManual = u.status === "manual-update";
      const ready = isDownloaded || isManual;
      const actionLabel = isManual
        ? (u.version ? `Download Update (v${u.version})` : "Download Update")
        : (u.version ? `Restart & Update (v${u.version})` : "Restart & Update");
      if ($("cfgRestartUpdateBtn")) {
        $("cfgRestartUpdateBtn").classList.toggle("hidden", !ready);
        if (ready) $("cfgRestartUpdateBtn").textContent = isManual ? "Download Update" : "Restart & Update";
      }
      if ($("topbarUpdateBtn")) {
        $("topbarUpdateBtn").classList.toggle("hidden", !ready);
        if (ready && $("topbarUpdateLabel")) {
          $("topbarUpdateLabel").textContent = actionLabel;
        }
      }
    }

    if (global.codeAgent) {
      if (typeof global.codeAgent.getUpdateState === "function") {
        global.codeAgent.getUpdateState().then(applyUpdateUi).catch(() => {});
      }
      if (typeof global.codeAgent.onUpdateState === "function") {
        global.codeAgent.onUpdateState(applyUpdateUi);
      }
      if ($("cfgCheckUpdateBtn") && typeof global.codeAgent.checkForUpdates === "function") {
        $("cfgCheckUpdateBtn").addEventListener("click", async () => {
          const u = await global.codeAgent.checkForUpdates();
          applyUpdateUi(u);
        });
      }
      const triggerRestartUpdate = () => {
        if (typeof global.codeAgent.restartAndUpdate === "function") {
          void global.codeAgent.restartAndUpdate();
        }
      };
      if ($("cfgRestartUpdateBtn")) $("cfgRestartUpdateBtn").addEventListener("click", triggerRestartUpdate);
      if ($("topbarUpdateBtn")) $("topbarUpdateBtn").addEventListener("click", triggerRestartUpdate);
    }

    if (global.codeAgent && typeof global.codeAgent.getConfig === "function") {
      try {
        const cfg = await global.codeAgent.getConfig();
        if (cfg?.managed) {
          if (cfg.url) state.daemonUrl = cfg.url;
          if (cfg.token) state.daemonToken = cfg.token;
          if (cfg.error) toast(`Bundled daemon error: ${cfg.error}`, "error", 6000);
        } else {
          if (cfg?.url && !storage.get("daemonUrl")) state.daemonUrl = cfg.url;
          if (cfg?.token && !storage.get("daemonToken")) state.daemonToken = cfg.token;
        }
      } catch {
        // Ignore
      }
    }

    // Attempt auto-connect to local daemon
    rpc.connect(state.daemonUrl, state.daemonToken).catch(() => {
      // Non-fatal: user can connect from toolbar/settings
    });
  }

  document.addEventListener("DOMContentLoaded", init);
})(window);
