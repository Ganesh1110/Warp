/**
 * Warp — Home Dashboard & Main Workspace Views
 */
(function (global) {
  "use strict";

  const CA = (global.CodeAgent = global.CodeAgent || {});

  function getGreeting() {
    const h = new Date().getHours();
    if (h < 12) return "Good morning";
    if (h < 18) return "Good afternoon";
    return "Good evening";
  }

  function renderHomeDashboard(deps = {}) {
    const { $, state, escapeHtml, Icons } = CA;
    const {
      setViewMode,
      pickAndOpenWorkspace,
      startNewChat,
      toggleTerminal,
      openSettingsModal,
      loadSession,
      submitPrompt,
    } = deps;
    const body = $("homeBody");
    if (!body) return;

    const ws = CA.getActiveWorkspace();
    const prov = CA.getActiveProvider();
    const health = prov ? state.providerHealth[prov.id] : null;
    const runningTerms = [...state.terminalStreams.values()].filter((t) => t.status === "running").length;
    const activeSessions = (state.sessions || []).filter((s) => s.status === "running" || s.status === "awaiting_approval").length;
    const recentSessions = (state.sessions || []).slice(0, 6);
    const gitBranch = state.gitStatus?.isRepo ? state.gitStatus.branch : null;
    const gitDirty = state.gitStatus?.entries?.length ?? 0;

    const wsSubtitle = state.activeProject
      ? `${state.activeProject.name}${gitBranch ? ` · ${gitBranch}` : ""} (${state.activeProject.rootPath})`
      : ws
        ? `${ws.name} (${ws.path})`
        : "No workspace open — open a local project folder to begin.";

    body.innerHTML = `
      <div class="home-container">
        <section class="home-hero">
          <div class="home-hero-top">
            <div class="home-hero-badge">${Icons.warp(14)} <span>WARP WORKSPACE</span></div>
            <span class="badge tabular-nums">${state.connectionStatus === "connected" ? "Daemon Online" : "Disconnected"}</span>
          </div>
          <h1 class="home-title">${getGreeting()}, ready to build.</h1>
          <p class="home-subtitle mono truncate" title="${escapeHtml(wsSubtitle)}">${escapeHtml(wsSubtitle)}</p>

          <form class="home-prompt-box" id="homeTaskForm">
            <textarea
              class="home-prompt-input"
              id="homeTaskInput"
              rows="2"
              placeholder="Describe a coding task, refactor, bug fix, or codebase question..."
            ></textarea>
            <div class="home-prompt-footer">
              <div class="home-prompt-examples">
                <button type="button" class="starter-chip-sm" data-home-example="Inspect the architecture and summarize key modules.">Inspect architecture</button>
                <button type="button" class="starter-chip-sm" data-home-example="Run the test suite and fix any failing tests.">Run &amp; fix tests</button>
                <button type="button" class="starter-chip-sm" data-home-example="Review uncommitted git changes for bugs or edge cases.">Review git changes</button>
              </div>
              <button type="submit" class="btn-primary-sm">Run in AI Workspace</button>
            </div>
          </form>

          <div class="home-quick-actions">
            <button type="button" class="quick-action-btn" data-qa="agent">${Icons.sparkles(14)}<span>Start Coding Task</span></button>
            <button type="button" class="quick-action-btn" data-qa="open">${Icons.folder(14)}<span>Open Project</span></button>
            <button type="button" class="quick-action-btn" data-qa="new-agent">${Icons.plus(14)}<span>New Agent</span></button>
            <button type="button" class="quick-action-btn" data-qa="terminal">${Icons.terminal(14)}<span>Open Terminal</span></button>
            <button type="button" class="quick-action-btn" data-qa="model">${Icons.cpu(14)}<span>Configure Model</span></button>
          </div>
        </section>

        <section class="home-overview-grid" aria-label="Workspace Overview">
          <div class="metric-tile">
            <span class="metric-label">Active Workspace</span>
            <span class="metric-value truncate">${escapeHtml(state.activeProject?.name || ws?.name || "None")}</span>
            <span class="metric-sub mono">${gitBranch ? `${escapeHtml(gitBranch)} · ${gitDirty} changed` : "Open a git repo"}</span>
          </div>
          <div class="metric-tile">
            <span class="metric-label">Model Provider</span>
            <span class="metric-value truncate">${escapeHtml(state.activeModelId || "No model")}</span>
            <span class="metric-sub">${prov ? `${escapeHtml(prov.label || prov.id)} · ${health?.ok ? "Online" : "Offline"}` : "Configure in Models"}</span>
          </div>
          <div class="metric-tile">
            <span class="metric-label">Agent Tasks</span>
            <span class="metric-value tabular-nums">${activeSessions} active</span>
            <span class="metric-sub tabular-nums">${(state.sessions || []).length} total sessions</span>
          </div>
          <div class="metric-tile">
            <span class="metric-label">Running Processes</span>
            <span class="metric-value tabular-nums">${runningTerms}</span>
            <span class="metric-sub tabular-nums">${state.pendingApprovals.length} pending approvals</span>
          </div>
        </section>

        <section class="home-activity-section">
          <div class="section-header-row">
            <h2 class="section-heading">Recent Activity</h2>
            <button type="button" class="btn-ghost" id="homeViewHistoryBtn">View All History</button>
          </div>
          ${
            recentSessions.length === 0
              ? `<div class="surface-card empty-inline">
                   <span>No agent executions yet. Start a task above or open a workspace to see live activity.</span>
                 </div>`
              : `<div class="activity-feed">
                   ${recentSessions
                     .map((s) => {
                       const st = s.status || "idle";
                       return `
                         <div class="activity-row" data-home-session="${escapeHtml(s.id)}" role="button" tabindex="0">
                           <div class="activity-row-left">
                             <span class="status-dot ${st === "running" ? "running" : st === "completed" ? "connected" : st === "failed" ? "" : "connecting"}"></span>
                             <span class="activity-title truncate">${escapeHtml(s.title || s.id.slice(0, 12))}</span>
                           </div>
                           <div class="activity-row-right">
                             <span class="status-badge ${escapeHtml(st)}">${escapeHtml(st.replace("_", " "))}</span>
                             <span class="pill-meta tabular-nums">${CA.formatRelativeTime(s.updated_at || s.created_at)}</span>
                           </div>
                         </div>
                       `;
                     })
                     .join("")}
                 </div>`
          }
        </section>
      </div>
    `;

    $("homeTaskForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const text = $("homeTaskInput")?.value?.trim();
      if (!text) return;
      setViewMode?.("agent");
      if (submitPrompt) {
        await submitPrompt(text);
      } else if ($("composerInput")) {
        $("composerInput").value = text;
        $("composerInput").focus();
      }
    });

    body.querySelectorAll("[data-home-example]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if ($("homeTaskInput")) {
          $("homeTaskInput").value = btn.dataset.homeExample;
          $("homeTaskInput").focus();
        }
      });
    });

    body.querySelectorAll("[data-qa]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const qa = btn.dataset.qa;
        if (qa === "agent") setViewMode?.("agent");
        else if (qa === "open") pickAndOpenWorkspace?.();
        else if (qa === "new-agent") {
          startNewChat?.();
          setViewMode?.("agent");
        } else if (qa === "terminal") toggleTerminal?.();
        else if (qa === "model") openSettingsModal ? setViewMode?.("models") : null;
      });
    });

    $("homeViewHistoryBtn")?.addEventListener("click", () => setViewMode?.("history"));

    body.querySelectorAll("[data-home-session]").forEach((row) => {
      const openRow = () => {
        loadSession?.(row.dataset.homeSession);
        setViewMode?.("agent");
      };
      row.addEventListener("click", openRow);
      row.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          openRow();
        }
      });
    });
  }

  CA.renderHomeDashboard = renderHomeDashboard;
})(window);
