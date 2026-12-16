/**
 * Warp — Global Command Center (Palette, Quick Switchers, Context Actions)
 */
(function (global) {
  "use strict";

  const CA = (global.CodeAgent = global.CodeAgent || {});

  function initCommandPalette(deps = {}) {
    const { $, state, escapeHtml, storage, toast } = CA;
    const {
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
    } = deps;

    let selectedIdx = 0;
    let currentItems = [];

    function buildCommands() {
      const cmds = [];

      // ── Context-Aware Actions ──
      if (state.taskStatus === "running" && stopTask) {
        cmds.push({
          id: "ctx-stop",
          category: "Context",
          label: "Stop Active Task",
          meta: "Cancel running agent loop",
          kbd: "",
          run: () => stopTask(),
        });
      }
      if (state.pendingApprovals?.length > 0 && resolveApproval) {
        cmds.push({
          id: "ctx-approve",
          category: "Context",
          label: "Approve Pending Tool Call",
          meta: `${state.pendingApprovals.length} awaiting`,
          kbd: "",
          run: () => resolveApproval(0, true),
        });
        cmds.push({
          id: "ctx-reject",
          category: "Context",
          label: "Reject Pending Tool Call",
          meta: `${state.pendingApprovals.length} awaiting`,
          kbd: "",
          run: () => resolveApproval(0, false),
        });
      }
      if (state.codeChanges?.length > 0) {
        cmds.push({
          id: "ctx-changes",
          category: "Context",
          label: `Review Code Changes (${state.codeChanges.length})`,
          meta: "Open diff review",
          kbd: "",
          run: () => setViewMode("changes"),
        });
      }
      if (state.activeFilePath && attachFileToComposer) {
        const name = state.activeFilePath.split("/").pop() || state.activeFilePath;
        cmds.push({
          id: "ctx-attach-file",
          category: "Context",
          label: `Attach Active File: ${name}`,
          meta: state.activeFilePath,
          kbd: "",
          run: () => attachFileToComposer(state.activeFilePath),
        });
      }
      if (state.activeProject) {
        if (reindexActiveProject) {
          cmds.push({
            id: "ctx-reindex",
            category: "Context",
            label: `Re-index Project: ${state.activeProject.name}`,
            meta: "Refresh symbols & knowledge",
            kbd: "",
            run: () => reindexActiveProject(),
          });
        }
        if (createCheckpoint) {
          cmds.push({
            id: "ctx-checkpoint",
            category: "Context",
            label: "Create Git Checkpoint",
            meta: state.activeProject.name,
            kbd: "",
            run: () => createCheckpoint(),
          });
        }
      }

      // ── Core Navigation & Workspace Commands ──
      cmds.push(
        { id: "new-chat", category: "Workspace", label: "New Agent Chat", kbd: "Cmd/Ctrl+N", run: startNewChat },
        { id: "open-ws", category: "Workspace", label: "Open Workspace Folder", kbd: "", run: pickAndOpenWorkspace },
        { id: "toggle-sidebar", category: "Navigation", label: "Toggle Left Sidebar", kbd: "Cmd/Ctrl+B", run: toggleSidebar },
        { id: "toggle-right", category: "Navigation", label: "Toggle Activity & Context Panel", kbd: "", run: toggleRightPanel },
        { id: "toggle-terminal", category: "Navigation", label: "Toggle Integrated Terminal", kbd: "Cmd/Ctrl+`", run: toggleTerminal },
        { id: "view-projects", category: "View", label: "Open Projects Home", kbd: "", run: () => setViewMode("projects") },
        { id: "view-agent", category: "View", label: "Switch to Agent View", kbd: "", run: () => setViewMode("agent") },
        { id: "view-split", category: "View", label: "Switch to Split View (Agent + Editor)", kbd: "", run: () => setViewMode("split") },
        { id: "view-editor", category: "View", label: "Switch to Editor View", kbd: "", run: () => setViewMode("editor") },
        { id: "view-control", category: "View", label: "Open Agent Control Center", kbd: "", run: () => setViewMode("control") },
        { id: "view-changes", category: "View", label: "Open Code Changes Review", kbd: "", run: () => setViewMode("changes") },
        { id: "view-knowledge", category: "View", label: "Open Project Knowledge & Memory", kbd: "", run: () => setViewMode("knowledge") },
        { id: "view-models", category: "View", label: "Open Model Intelligence Panel", kbd: "", run: () => setViewMode("models") },
        { id: "toggle-theme", category: "Preferences", label: "Toggle Dark / Light Theme", kbd: "", run: () => applyTheme(state.theme === "dark" ? "light" : "dark") },
        { id: "open-settings", category: "Preferences", label: "Daemon & Provider Settings", kbd: "Cmd/Ctrl+,", run: () => openSettingsModal("connection") },
        { id: "open-shortcuts", category: "Preferences", label: "Keyboard Shortcuts Reference", kbd: "", run: () => openSettingsModal("shortcuts") },
        { id: "clear-term", category: "Terminal", label: "Clear Active Terminal", kbd: "", run: clearActiveTerminal },
      );

      // ── Quick Project Switching ──
      for (const p of state.projects || []) {
        const isActive = state.activeProject?.id === p.id;
        cmds.push({
          id: `proj-${p.id}`,
          category: "Projects",
          label: `Switch Project: ${p.name}`,
          meta: isActive ? "Active" : p.rootPath,
          kbd: "",
          run: async () => {
            if (openWorkspaceByPath) {
              await openWorkspaceByPath(p.rootPath);
              setViewMode("agent");
            }
          },
        });
      }

      // ── Quick Model Switching ──
      for (const p of state.providers || []) {
        const models = Array.isArray(p.models) && p.models.length > 0 ? p.models : [p.model].filter(Boolean);
        for (const m of models) {
          const isCurrent = state.activeProviderId === p.id && state.activeModelId === m;
          cmds.push({
            id: `model-${p.id}-${m}`,
            category: "Models",
            label: `Use Model: ${m}`,
            meta: `${p.label || p.id}${isCurrent ? " · Active" : ""}`,
            kbd: "",
            run: () => {
              state.activeProviderId = p.id;
              state.activeModelId = m;
              storage.set("activeProviderId", p.id);
              storage.set("activeModelId", m);
              renderChrome?.();
              renderRightPanel?.();
              toast(`Switched to ${m}`, "info", 1800);
            },
          });
        }
      }

      // ── Recent Sessions ──
      for (const s of (state.sessions || []).slice(0, 6)) {
        cmds.push({
          id: `sess-${s.id}`,
          category: "Sessions",
          label: `Open Session: ${s.title || s.id.slice(0, 8)}`,
          meta: s.status || "idle",
          kbd: "",
          run: () => {
            loadSession?.(s.id);
            setViewMode("agent");
          },
        });
      }

      return cmds;
    }

    function render(query) {
      const q = (query || "").trim().toLowerCase();
      const all = buildCommands();
      currentItems = all.filter((c) => {
        if (!q) return true;
        return (
          c.label.toLowerCase().includes(q) ||
          c.category.toLowerCase().includes(q) ||
          (c.meta && c.meta.toLowerCase().includes(q))
        );
      });

      if (selectedIdx >= currentItems.length) selectedIdx = Math.max(0, currentItems.length - 1);

      const el = $("paletteList");
      if (!el) return;

      if (currentItems.length === 0) {
        el.innerHTML = `<div class="palette-empty">No matching commands for "${escapeHtml(query)}"</div>`;
        return;
      }

      let lastCat = null;
      el.innerHTML = currentItems
        .map((c, idx) => {
          const catHeader =
            c.category !== lastCat
              ? `<div class="palette-section">${escapeHtml(c.category)}</div>`
              : "";
          lastCat = c.category;
          return `
            ${catHeader}
            <div class="palette-item ${idx === selectedIdx ? "selected" : ""}" data-cmd-idx="${idx}" role="option" aria-selected="${idx === selectedIdx ? "true" : "false"}">
              <div class="palette-item-left">
                <span class="palette-item-label">${escapeHtml(c.label)}</span>
                ${c.meta ? `<span class="palette-item-meta truncate">${escapeHtml(c.meta)}</span>` : ""}
              </div>
              ${c.kbd ? `<span class="kbd">${escapeHtml(c.kbd)}</span>` : ""}
            </div>
          `;
        })
        .join("");

      el.querySelectorAll("[data-cmd-idx]").forEach((row) => {
        row.addEventListener("click", () => {
          const idx = Number(row.dataset.cmdIdx);
          const cmd = currentItems[idx];
          close();
          if (cmd) cmd.run();
        });
      });

      const activeRow = el.querySelector(".palette-item.selected");
      if (activeRow) activeRow.scrollIntoView({ block: "nearest" });
    }

    function open() {
      const modal = $("paletteModal");
      const input = $("paletteInput");
      if (!modal || !input) return;
      selectedIdx = 0;
      modal.classList.remove("hidden");
      input.value = "";
      render("");
      input.focus();
    }

    function close() {
      $("paletteModal")?.classList.add("hidden");
    }

    function handleKeydown(e) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        if (currentItems.length > 0) {
          selectedIdx = (selectedIdx + 1) % currentItems.length;
          render($("paletteInput")?.value || "");
        }
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        if (currentItems.length > 0) {
          selectedIdx = (selectedIdx - 1 + currentItems.length) % currentItems.length;
          render($("paletteInput")?.value || "");
        }
      } else if (e.key === "Enter") {
        e.preventDefault();
        const cmd = currentItems[selectedIdx];
        close();
        if (cmd) cmd.run();
      } else if (e.key === "Escape") {
        e.preventDefault();
        close();
      }
    }

    return { open, close, render, handleKeydown };
  }

  CA.initCommandPalette = initCommandPalette;
})(window);
