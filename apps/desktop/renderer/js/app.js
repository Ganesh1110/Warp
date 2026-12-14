/**
 * Code Agent — Main Desktop IDE Controller
 */
(function (global) {
  const CA = global.CodeAgent;
  const { $, escapeHtml, Icons, state, rpc, storage, toast, copyText, renderMarkdown, highlightCode } = CA;

  // ── Icon Hydration ────────────────────────────────────────────────────────
  function mountStaticIcons() {
    $("toggleSidebarBtn").innerHTML = Icons.sidebarLeft(16);
    $("brandMark").innerHTML = Icons.sparkles(12);
    $("cmdPaletteBtn").innerHTML = Icons.search(15);
    $("toggleRightBtn").innerHTML = Icons.sidebarRight(16);
    $("settingsBtn").innerHTML = Icons.settings(15);
    $("sidebarNewChatBtn").innerHTML = Icons.plus(15);
    $("terminalCloseBtn").innerHTML = Icons.close(13);
    $("closeRightBtn").innerHTML = Icons.close(14);
    $("closeSettingsBtn").innerHTML = Icons.close(14);

    const railMap = {
      chat: Icons.chat(17),
      sessions: Icons.sessions(17),
      explorer: Icons.folder(17),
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
    $("leftSidebar").classList.toggle("collapsed", state.sidebarCollapsed);
    $("leftResizeHandle").classList.toggle("hidden", state.sidebarCollapsed);
    $("toggleSidebarBtn").classList.toggle("active", !state.sidebarCollapsed);

    $("rightPanel").classList.toggle("collapsed", state.rightCollapsed);
    $("rightResizeHandle").classList.toggle("hidden", state.rightCollapsed);
    $("toggleRightBtn").classList.toggle("active", !state.rightCollapsed);

    $("terminalPanel").classList.toggle("collapsed", state.terminalCollapsed);
    $("terminalResizeHandle").classList.toggle("hidden", state.terminalCollapsed);
    $("railTerminalBtn").classList.toggle("active", !state.terminalCollapsed);

    const agentPane = $("agentPane");
    const editorPane = $("editorPane");
    agentPane.classList.toggle("hidden", state.viewMode === "editor");
    editorPane.classList.toggle("hidden", state.viewMode === "agent");

    document.querySelectorAll("[data-view-mode]").forEach((btn) => {
      const active = btn.dataset.viewMode === state.viewMode;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-selected", String(active));
    });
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

    window.addEventListener("mouseup", () => {
      if (!termDragging) return;
      termDragging = false;
      termHandle.classList.remove("dragging");
      document.body.style.cursor = "";
    });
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

    // Session & Task Status
    $("sessionTitleLabel").textContent = session ? session.title || "Session" : "New Session";
    $("sessionModeBadge").textContent = state.agentMode.toUpperCase();
    $("composerModeSelect").value = state.agentMode;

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
    const options = [];
    for (const p of state.providers) {
      const models = state.modelsByProvider[p.id] || [];
      if (models.length > 0) {
        for (const m of models) {
          options.push({
            value: `${p.id}::${m.id}`,
            label: `${m.label || m.id} (${p.label || p.id})`,
          });
        }
      } else if (p.model) {
        options.push({
          value: `${p.id}::${p.model}`,
          label: `${p.model} (${p.label || p.id})`,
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
        <button type="button" class="btn-primary-sm" id="sbNewChatBtn" style="width:100%; margin-bottom:10px;">
          ${Icons.plus(14)} New Agent Chat
        </button>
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
                </div>
              `,
                  )
                  .join("")
          }
        </div>
      `;
      $("sbNewChatBtn").addEventListener("click", startNewChat);
      body.querySelectorAll("[data-open-ws]").forEach((el) => {
        el.addEventListener("click", () => openWorkspaceByPath(el.dataset.openWs));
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
              </div>
            `,
                )
                .join("");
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
      body.querySelectorAll("[data-attach-file]").forEach((el) => {
        el.addEventListener("click", () => attachFileToComposer(el.dataset.attachFile));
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

  // ── Center Chat & Tool Timeline Rendering ─────────────────────────────────
  function renderChatStream() {
    const stream = $("chatStream");
    state.codeBlocks.clear();

    if (state.timeline.length === 0) {
      stream.innerHTML = `
        <div class="empty-hero">
          <div class="empty-hero-icon">${Icons.sparkles(20)}</div>
          <h2>Code Agent Workspace</h2>
          <p>Open a workspace and ask the agent to inspect, edit, test, or explain your codebase.</p>
          <div class="starter-grid">
            <button type="button" class="starter-chip" data-starter="Inspect the project structure and summarize the architecture.">Inspect project structure &amp; architecture</button>
            <button type="button" class="starter-chip" data-starter="Check git status and recent changes in this workspace.">Check git status &amp; recent changes</button>
            <button type="button" class="starter-chip" data-starter="Run the test suite and report any failures.">Run test suite &amp; verify build</button>
            <button type="button" class="starter-chip" data-starter="Search for TODO or FIXME comments across the codebase.">Find TODOs across codebase</button>
          </div>
        </div>
      `;
      stream.querySelectorAll("[data-starter]").forEach((btn) => {
        btn.addEventListener("click", () => {
          $("composerInput").value = btn.dataset.starter;
          $("composerInput").focus();
        });
      });
      return;
    }

    stream.innerHTML = state.timeline
      .map((item) => {
        if (item.kind === "tool") {
          return renderToolCardHtml(item);
        }
        const roleLabel =
          item.kind === "user"
            ? "You"
            : item.kind === "assistant"
              ? "Code Agent"
              : item.kind === "thought"
                ? "Agent Thought"
                : "Error";
        const rendered =
          item.kind === "assistant"
            ? renderMarkdown(item.text || "", item.id)
            : { html: `<div class="md-content"><p>${escapeHtml(item.text || "")}</p></div>`, blocks: [] };

        for (const b of rendered.blocks) {
          state.codeBlocks.set(b.id, b);
        }

        return `
          <article class="msg ${escapeHtml(item.kind)}" data-timeline-id="${escapeHtml(item.id)}">
            <div class="msg-header">
              <span class="msg-role ${escapeHtml(item.kind)}">${escapeHtml(roleLabel)} · ${CA.formatTime(item.ts)}</span>
              <div class="msg-actions">
                <button type="button" class="msg-action-btn" data-copy-msg="${escapeHtml(item.id)}">Copy</button>
                ${
                  item.kind === "user"
                    ? `<button type="button" class="msg-action-btn" data-retry-msg="${escapeHtml(item.id)}">Retry</button>`
                    : ""
                }
              </div>
            </div>
            <div class="msg-body">${rendered.html}</div>
          </article>
        `;
      })
      .join("");

    // Bind message & code block actions
    stream.querySelectorAll("[data-copy-msg]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const item = state.timeline.find((t) => t.id === btn.dataset.copyMsg);
        if (item) copyText(item.text || "");
      });
    });

    stream.querySelectorAll("[data-retry-msg]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const item = state.timeline.find((t) => t.id === btn.dataset.retryMsg);
        if (item && item.text) {
          $("composerInput").value = item.text;
          $("composerInput").focus();
        }
      });
    });

    stream.querySelectorAll('[data-action="copy-code"]').forEach((btn) => {
      btn.addEventListener("click", () => {
        const b = state.codeBlocks.get(btn.dataset.codeId);
        if (b) copyText(b.code);
      });
    });

    stream.querySelectorAll('[data-action="open-code"]').forEach((btn) => {
      btn.addEventListener("click", () => {
        const b = state.codeBlocks.get(btn.dataset.codeId);
        if (b) openInEditor(`snippet.${b.lang || "txt"}`, b.code, b.lang);
      });
    });

    stream.querySelectorAll("[data-toggle-tool]").forEach((hdr) => {
      hdr.addEventListener("click", () => {
        const card = hdr.closest(".tool-card");
        if (card) card.classList.toggle("collapsed");
      });
    });

    const scrollEl = $("chatScroll");
    scrollEl.scrollTop = scrollEl.scrollHeight;
  }

  function renderToolCardHtml(tool) {
    const status = tool.status || "running";
    const summaryArg =
      tool.arguments?.path || tool.arguments?.command || tool.arguments?.pattern || "";
    const duration = tool.durationMs !== undefined ? CA.formatDuration(tool.durationMs) : "";
    const resultStr =
      tool.result !== undefined
        ? typeof tool.result === "string"
          ? tool.result
          : JSON.stringify(tool.result, null, 2)
        : "";

    return `
      <div class="tool-card ${escapeHtml(status)} ${status === "completed" ? "collapsed" : ""}" data-timeline-id="${escapeHtml(tool.id)}">
        <div class="tool-card-header" data-toggle-tool="${escapeHtml(tool.callId)}">
          <div class="tool-card-left">
            ${Icons.cpu(14)}
            <span class="tool-card-name">${escapeHtml(tool.tool)}</span>
            <span class="tool-card-summary mono">${escapeHtml(String(summaryArg))}</span>
          </div>
          <div class="tool-card-right">
            ${duration ? `<span class="tool-duration">${escapeHtml(duration)}</span>` : ""}
            <span class="status-badge ${escapeHtml(status)}">${escapeHtml(status.replace("_", " "))}</span>
          </div>
        </div>
        <div class="tool-card-body">
          <div>
            <div class="tool-section-title">Arguments</div>
            <pre class="tool-pre">${escapeHtml(JSON.stringify(tool.arguments || {}, null, 2))}</pre>
          </div>
          ${
            resultStr
              ? `<div>
                  <div class="tool-section-title">Result</div>
                  <pre class="tool-pre">${escapeHtml(resultStr.slice(0, 6000))}</pre>
                </div>`
              : ""
          }
        </div>
      </div>
    `;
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
          <div class="info-row">
            <span class="k">Tool Calls</span>
            <span class="v mono">${completed}/${tools.length} done${failed ? ` (${failed} failed)` : ""}</span>
          </div>
          <div class="progress-track">
            <div class="progress-fill" style="width:${pct}%"></div>
          </div>
        </div>
      </section>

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

    pathEl.textContent = active.path;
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

  // ── Terminal Panel ────────────────────────────────────────────────────────
  function renderTerminal() {
    const tabsEl = $("terminalTabs");
    const outEl = $("terminalOutput");
    const streams = [...state.terminalStreams.values()];

    if (streams.length === 0) {
      tabsEl.innerHTML = `<span class="terminal-tab active">Agent Terminal</span>`;
      outEl.textContent = "Waiting for agent terminal output...";
      return;
    }

    if (!state.activeTerminalId || !state.terminalStreams.has(state.activeTerminalId)) {
      state.activeTerminalId = streams[streams.length - 1].processId;
    }

    tabsEl.innerHTML = streams
      .map(
        (s) => `
      <button type="button" class="terminal-tab ${s.processId === state.activeTerminalId ? "active" : ""}" data-term-id="${escapeHtml(s.processId)}">
        <span class="status-dot ${s.status === "running" ? "running" : "connected"}"></span>
        <span class="mono">${escapeHtml(s.processId.slice(0, 10))}</span>
      </button>
    `,
      )
      .join("");

    tabsEl.querySelectorAll("[data-term-id]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.activeTerminalId = btn.dataset.termId;
        renderTerminal();
      });
    });

    const active = state.terminalStreams.get(state.activeTerminalId);
    outEl.textContent = active ? active.output : "";
    if (state.terminalAutoScroll) {
      outEl.scrollTop = outEl.scrollHeight;
    }
  }

  // ── Composer Context Chips ────────────────────────────────────────────────
  function attachFileToComposer(path) {
    if (!path || state.attachedFiles.includes(path)) return;
    state.attachedFiles.push(path);
    renderComposerContext();
    $("composerInput").focus();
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
    row.innerHTML = chips.join("");
    row.querySelectorAll("[data-remove-attach]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.attachedFiles = state.attachedFiles.filter((p) => p !== btn.dataset.removeAttach);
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
        state.streamingAssistantId = null;
        renderChrome();
        renderRightPanel();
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
        break;
      }

      case "agent.tool.finished": {
        const toolItem = state.toolCalls.get(ev.callId);
        if (toolItem) {
          toolItem.status = ev.status === "completed" ? "completed" : ev.status === "cancelled" ? "cancelled" : "failed";
          toolItem.durationMs = ev.durationMs;
          toolItem.result = ev.result;
        }
        // If read_file succeeded and returned content, make it available in Editor
        if (ev.tool === "read_file" && ev.status === "completed" && ev.result && typeof ev.result.content === "string") {
          const p = toolItem?.arguments?.path || ev.result.path;
          if (p) {
            const existing = state.openFiles.find((f) => f.path === p);
            if (!existing) {
              state.openFiles.push({
                path: p,
                name: p.split("/").pop() || p,
                content: ev.result.content,
                lang: p.split(".").pop() || "txt",
              });
              if (!state.activeFilePath) state.activeFilePath = p;
              renderEditor();
            }
          }
        }
        renderChatStream();
        renderRightPanel();
        if (state.sidebarSection === "explorer") renderSidebar();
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
        showNextApprovalModal();
        renderChrome();
        renderChatStream();
        renderRightPanel();
        if (state.sidebarSection === "approvals") renderSidebar();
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
        break;
      }
    }
  }

  // ── Daemon Actions ────────────────────────────────────────────────────────
  async function syncInitialDaemonData() {
    try {
      const [status, providers, sessions] = await Promise.all([
        rpc.call("status"),
        rpc.call("provider.list"),
        rpc.call("session.list"),
      ]);

      state.workspaces = status.workspaces || [];
      if (!state.activeWorkspaceId && state.workspaces.length > 0) {
        state.activeWorkspaceId = state.workspaces[0].id;
      }
      state.providers = providers || [];
      state.sessions = sessions || [];

      if (state.providers.length > 0 && !state.providers.some((p) => p.id === state.activeProviderId)) {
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

      renderModelSelect();
      renderChrome();
      renderSidebar();
      renderRightPanel();
      renderComposerContext();
      renderSettingsProviders();
    } catch (err) {
      toast(`Sync failed: ${err.message}`, "error");
    }
  }

  async function refreshSessions() {
    try {
      state.sessions = await rpc.call("session.list");
      if (state.sidebarSection === "chat" || state.sidebarSection === "sessions") {
        renderSidebar();
      }
    } catch {
      // Ignore if disconnected
    }
  }

  async function openWorkspaceByPath(path) {
    if (!path) return;
    try {
      const ws = await rpc.call("workspace.open", { path });
      if (!state.workspaces.some((w) => w.id === ws.id)) {
        state.workspaces.push(ws);
      }
      state.activeWorkspaceId = ws.id;
      storage.set("activeWorkspaceId", ws.id);

      const recent = [ws, ...state.recentWorkspaces.filter((r) => r.path !== ws.path)].slice(0, 8);
      state.recentWorkspaces = recent;
      storage.set("recentWorkspaces", recent);

      toast(`Opened workspace: ${ws.name}`, "ok");
      renderChrome();
      renderSidebar();
      renderRightPanel();
      renderComposerContext();
    } catch (err) {
      toast(`Failed to open workspace: ${err.message}`, "error");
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
      state.timeline = (res.messages || [])
        .filter((m) => m.role !== "system" && m.role !== "tool")
        .map((m) => ({
          id: m.id,
          kind: m.role === "user" ? "user" : "assistant",
          text: m.content,
          ts: m.created_at,
        }));
      renderChrome();
      renderSidebar();
      renderChatStream();
      renderRightPanel();
    } catch (err) {
      toast(`Failed to load session: ${err.message}`, "error");
    }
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
    const rawText = input.value.trim();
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
      toast("Select a provider and model first", "warn");
      openSettingsModal();
      return;
    }

    const contextPrefix =
      state.attachedFiles.length > 0
        ? `Referenced files: ${state.attachedFiles.join(", ")}\n\n`
        : "";
    const message = `${contextPrefix}${rawText}`;

    input.value = "";
    input.style.height = "auto";
    state.attachedFiles = [];
    renderComposerContext();

    state.timeline.push({
      id: `user-${Date.now()}`,
      kind: "user",
      text: rawText,
      ts: Date.now(),
    });
    renderChatStream();

    try {
      const res = await rpc.call("agent.start", {
        sessionId: state.activeSessionId || undefined,
        workspaceId: state.activeWorkspaceId,
        providerId: state.activeProviderId,
        model: state.activeModelId,
        message,
        mode: state.agentMode,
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
      renderChrome();
      renderRightPanel();
      toast("Task cancelled", "warn");
    } catch (err) {
      toast(`Cancel failed: ${err.message}`, "error");
    }
  }

  // ── Settings & Connection Modal ───────────────────────────────────────────
  function renderSettingsProviders() {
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
        return `
          <div class="info-card" style="padding:8px 10px;">
            <div class="info-row">
              <span class="v">${escapeHtml(p.label || p.id)} <span class="k mono">(${escapeHtml(p.kind)})</span></span>
              <span class="status-badge ${ok ? "completed" : "failed"}">${ok ? "Online" : "Offline"}</span>
            </div>
            <div class="list-item-sub mono">${escapeHtml(p.baseUrl)} · default: ${escapeHtml(p.model || "—")}</div>
          </div>
        `;
      })
      .join("");
  }

  function openSettingsModal() {
    $("cfgDaemonUrl").value = state.daemonUrl;
    $("cfgDaemonToken").value = state.daemonToken;
    $("cfgWorkspacePath").value = CA.getActiveWorkspace()?.path || "";
    renderSettingsProviders();
    $("settingsModal").classList.remove("hidden");
  }

  function closeSettingsModal() {
    $("settingsModal").classList.add("hidden");
  }

  // ── Command Palette ───────────────────────────────────────────────────────
  const COMMANDS = [
    { id: "new-chat", label: "New Agent Chat", kbd: "Cmd/Ctrl+N", run: startNewChat },
    { id: "open-ws", label: "Open Workspace Folder", kbd: "", run: pickAndOpenWorkspace },
    { id: "toggle-sidebar", label: "Toggle Left Sidebar", kbd: "Cmd/Ctrl+B", run: () => toggleSidebar() },
    { id: "toggle-right", label: "Toggle Activity & Context Panel", kbd: "", run: () => toggleRightPanel() },
    { id: "toggle-terminal", label: "Toggle Integrated Terminal", kbd: "Cmd/Ctrl+`", run: () => toggleTerminal() },
    { id: "view-agent", label: "Switch to Agent View", kbd: "", run: () => setViewMode("agent") },
    { id: "view-split", label: "Switch to Split View (Agent + Editor)", kbd: "", run: () => setViewMode("split") },
    { id: "view-editor", label: "Switch to Editor View", kbd: "", run: () => setViewMode("editor") },
    { id: "toggle-theme", label: "Toggle Dark / Light Theme", kbd: "", run: () => applyTheme(state.theme === "dark" ? "light" : "dark") },
    { id: "open-settings", label: "Daemon & Provider Settings", kbd: "Cmd/Ctrl+,", run: openSettingsModal },
    { id: "clear-term", label: "Clear Active Terminal", kbd: "", run: () => clearActiveTerminal() },
  ];

  function openPalette() {
    $("paletteModal").classList.remove("hidden");
    $("paletteInput").value = "";
    renderPaletteItems("");
    $("paletteInput").focus();
  }

  function closePalette() {
    $("paletteModal").classList.add("hidden");
  }

  function renderPaletteItems(query) {
    const q = query.trim().toLowerCase();
    const list = COMMANDS.filter((c) => !q || c.label.toLowerCase().includes(q));
    const el = $("paletteList");
    el.innerHTML = list
      .map(
        (c, idx) => `
      <div class="palette-item ${idx === 0 ? "selected" : ""}" data-cmd-id="${escapeHtml(c.id)}">
        <span>${escapeHtml(c.label)}</span>
        ${c.kbd ? `<span class="kbd">${escapeHtml(c.kbd)}</span>` : ""}
      </div>
    `,
      )
      .join("");
    el.querySelectorAll("[data-cmd-id]").forEach((row) => {
      row.addEventListener("click", () => {
        const cmd = COMMANDS.find((c) => c.id === row.dataset.cmdId);
        closePalette();
        if (cmd) cmd.run();
      });
    });
  }

  // ── Helper Toggles ────────────────────────────────────────────────────────
  function toggleSidebar() {
    state.sidebarCollapsed = !state.sidebarCollapsed;
    storage.set("sidebarCollapsed", state.sidebarCollapsed);
    applyLayoutState();
  }

  function toggleRightPanel() {
    state.rightCollapsed = !state.rightCollapsed;
    storage.set("rightCollapsed", state.rightCollapsed);
    applyLayoutState();
  }

  function toggleTerminal() {
    state.terminalCollapsed = !state.terminalCollapsed;
    storage.set("terminalCollapsed", state.terminalCollapsed);
    applyLayoutState();
  }

  function setViewMode(mode) {
    state.viewMode = mode;
    applyLayoutState();
    if (mode !== "agent") renderEditor();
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
    $("terminalCloseBtn").addEventListener("click", toggleTerminal);
    $("statusTerminalItem").addEventListener("click", toggleTerminal);

    $("themeToggleBtn").addEventListener("click", () =>
      applyTheme(state.theme === "dark" ? "light" : "dark"),
    );

    $("workspaceSelectorBtn").addEventListener("click", pickAndOpenWorkspace);
    $("openWorkspaceBtn").addEventListener("click", pickAndOpenWorkspace);
    $("statusWorkspaceItem").addEventListener("click", pickAndOpenWorkspace);

    $("topbarModelBtn").addEventListener("click", openSettingsModal);
    $("statusModelItem").addEventListener("click", openSettingsModal);
    $("topbarConnBtn").addEventListener("click", openSettingsModal);
    $("statusConnItem").addEventListener("click", openSettingsModal);
    $("settingsBtn").addEventListener("click", openSettingsModal);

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
        if (state.sidebarCollapsed) {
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

    $("composerInput").addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        sendTask();
      }
    });

    $("composerInput").addEventListener("input", () => {
      const el = $("composerInput");
      el.style.height = "auto";
      el.style.height = `${Math.min(180, el.scrollHeight)}px`;
    });

    $("composerModeSelect").addEventListener("change", (e) => {
      state.agentMode = e.target.value;
      storage.set("agentMode", state.agentMode);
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

    // Approval buttons
    $("topbarApprovalBtn").addEventListener("click", showNextApprovalModal);
    $("approvalApproveBtn").addEventListener("click", () => resolveApproval(0, true));
    $("approvalRejectBtn").addEventListener("click", () => resolveApproval(0, false));

    // Command palette
    $("cmdPaletteBtn").addEventListener("click", openPalette);
    $("paletteModal").addEventListener("click", (e) => {
      if (e.target === $("paletteModal")) closePalette();
    });
    $("paletteInput").addEventListener("input", (e) => renderPaletteItems(e.target.value));
    $("paletteInput").addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        const first = $("paletteList").querySelector("[data-cmd-id]");
        if (first) first.click();
      }
    });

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
      if (status === "connected") {
        syncInitialDaemonData();
      }
    });

    rpc.onEvent(handleDaemonEvent);
  }

  // ── Bootstrap ─────────────────────────────────────────────────────────────
  async function init() {
    mountStaticIcons();
    applyTheme(state.theme);
    applyLayoutState();
    setupResizers();
    bindEvents();

    renderChrome();
    renderSidebar();
    renderChatStream();
    renderEditor();
    renderTerminal();
    renderRightPanel();
    renderComposerContext();

    // Load Electron preload config if available
    if (global.codeAgent && typeof global.codeAgent.getConfig === "function") {
      try {
        const cfg = await global.codeAgent.getConfig();
        if (cfg?.url && !storage.get("daemonUrl")) state.daemonUrl = cfg.url;
        if (cfg?.token && !storage.get("daemonToken")) state.daemonToken = cfg.token;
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
