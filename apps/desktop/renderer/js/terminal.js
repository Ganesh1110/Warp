/**
 * Warp — Integrated Agent Terminal Renderer
 */
(function (global) {
  "use strict";

  const CA = (global.CodeAgent = global.CodeAgent || {});

  function formatGroupedOutput(rawText, escapeHtml) {
    const lines = String(rawText || "").split("\n");
    const blocks = [];
    let current = null;

    for (const line of lines) {
      if (line.startsWith("$ ")) {
        if (current) blocks.push(current);
        current = { cmd: line.slice(2), lines: [] };
      } else {
        if (!current) current = { cmd: null, lines: [] };
        current.lines.push(line);
      }
    }
    if (current) blocks.push(current);

    if (blocks.length === 0 || (blocks.length === 1 && !blocks[0].cmd)) {
      return `<div class="term-raw">${escapeHtml(rawText || "")}</div>`;
    }

    return blocks
      .map(
        (b) => `
      <div class="term-cmd-block">
        ${b.cmd ? `<div class="term-cmd-header"><span class="term-prompt">$</span> <span class="mono">${escapeHtml(b.cmd)}</span></div>` : ""}
        ${b.lines.length > 0 ? `<div class="term-cmd-body">${escapeHtml(b.lines.join("\n"))}</div>` : ""}
      </div>
    `,
      )
      .join("");
  }

  function renderTerminal(deps = {}) {
    const { $, state, escapeHtml } = CA;
    const { retryCommand } = deps;
    const tabsEl = $("terminalTabs");
    const outEl = $("terminalOutput");
    if (!tabsEl || !outEl) return;

    const streams = [...state.terminalStreams.values()];

    if (streams.length === 0) {
      tabsEl.innerHTML = `<span class="terminal-tab active"><span class="status-dot"></span><span>Agent Terminal</span></span>`;
      outEl.innerHTML = `<div class="term-empty">Waiting for agent or manual terminal output...</div>`;
      return;
    }

    if (!state.activeTerminalId || !state.terminalStreams.has(state.activeTerminalId)) {
      state.activeTerminalId = streams[streams.length - 1].processId;
    }

    tabsEl.innerHTML = streams
      .map((s) => {
        const isActive = s.processId === state.activeTerminalId;
        const dotCls = s.status === "running" ? "running" : s.status === "stopped" ? "connecting" : "connected";
        const label = s.command ? s.command.slice(0, 18) : s.processId.slice(0, 10);
        return `
          <div class="terminal-tab ${isActive ? "active" : ""}" data-term-id="${escapeHtml(s.processId)}" role="tab" tabindex="0" aria-selected="${isActive ? "true" : "false"}" title="${escapeHtml(s.command || s.processId)}">
            <span class="status-dot ${dotCls}"></span>
            <span class="mono truncate" style="max-width:120px;">${escapeHtml(label)}</span>
            ${s.status !== "running" && s.command ? `<button type="button" class="term-tab-close" data-term-retry="${escapeHtml(s.processId)}" title="Retry command" aria-label="Retry command">↻</button>` : ""}
            ${s.status !== "running" ? `<button type="button" class="term-tab-close" data-term-close="${escapeHtml(s.processId)}" aria-label="Close terminal tab">×</button>` : ""}
          </div>
        `;
      })
      .join("");

    tabsEl.querySelectorAll("[data-term-id]").forEach((tab) => {
      tab.addEventListener("click", (e) => {
        if (e.target.closest("[data-term-close]")) return;
        state.activeTerminalId = tab.dataset.termId;
        renderTerminal();
      });
    });

    tabsEl.querySelectorAll("[data-term-retry]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const stream = state.terminalStreams.get(btn.dataset.termRetry);
        if (stream?.command) void retryCommand?.(stream.command);
      });
    });

    tabsEl.querySelectorAll("[data-term-close]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const id = btn.dataset.termClose;
        state.terminalStreams.delete(id);
        if (state.activeTerminalId === id) state.activeTerminalId = null;
        renderTerminal();
      });
    });

    const active = state.terminalStreams.get(state.activeTerminalId);
    outEl.innerHTML = active ? formatGroupedOutput(active.output, escapeHtml) : "";
    if (state.terminalAutoScroll) {
      outEl.scrollTop = outEl.scrollHeight;
    }
  }

  CA.renderTerminal = renderTerminal;
})(window);
