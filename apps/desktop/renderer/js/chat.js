/**
 * Warp — Chat Stream, Tool Execution Cards & Inline Approvals
 */
(function (global) {
  "use strict";

  const CA = (global.CodeAgent = global.CodeAgent || {});

  function copyText(text) {
    if (!text) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => CA.toast("Copied to clipboard", "info", 1500));
    }
  }

  function renderToolCardHtml(tool) {
    const { escapeHtml, Icons } = CA;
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

    const hasFilePath = typeof tool.arguments?.path === "string" && tool.arguments.path.length > 0;
    const summaryHtml = hasFilePath
      ? `<button type="button" class="tool-card-summary mono chat-file-link" data-open-file="${escapeHtml(tool.arguments.path)}" title="Open in Editor / Split View">${escapeHtml(String(summaryArg))}</button>`
      : `<span class="tool-card-summary mono">${escapeHtml(String(summaryArg))}</span>`;

    return `
      <div class="tool-card ${escapeHtml(status)} ${status === "completed" ? "collapsed" : ""}" data-timeline-id="${escapeHtml(tool.id)}">
        <div class="tool-card-header" data-toggle-tool="${escapeHtml(tool.callId)}" role="button" tabindex="0" aria-expanded="${status === "completed" ? "false" : "true"}">
          <div class="tool-card-left">
            <span class="tool-chevron" aria-hidden="true">${Icons.chevronRight ? Icons.chevronRight(12) : "›"}</span>
            ${Icons.cpu(14)}
            <span class="tool-card-name">${escapeHtml(tool.tool)}</span>
            ${summaryHtml}
          </div>
          <div class="tool-card-right">
            ${duration ? `<span class="tool-duration tabular-nums">${escapeHtml(duration)}</span>` : ""}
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

  function deriveExecutionStage(state) {
    if (state.taskStatus === "completed") return "Completed";
    if (state.taskStatus === "awaiting_approval") return "Awaiting approval";
    if (state.taskStatus !== "running") return "";
    const tools = [...state.toolCalls.values()];
    const active = tools.find((t) => t.status === "running") || tools[tools.length - 1];
    if (!active) return state.agentMode === "plan" ? "Planning" : "Analyzing code";
    const name = active.tool || "";
    if (name === "read_file" || name === "list_files") return "Reading files";
    if (name === "search_code" || name === "update_focus" || name === "update_steps") return "Analyzing code";
    if (name === "write_file" || name === "apply_patch") return "Editing files";
    if (name === "run_tests") return "Running tests";
    if (name === "terminal_start" || name === "run_build" || name === "call_mcp_tool") return "Executing commands";
    if (name === "git_status" || name === "git_diff") return "Reviewing results";
    return "Executing";
  }

  function renderStageStepperHtml(state, escapeHtml) {
    if (state.taskStatus !== "running" && state.taskStatus !== "awaiting_approval") return "";
    const tools = [...state.toolCalls.values()];
    const activeStage = deriveExecutionStage(state);
    const stages = [
      { key: "Planning", match: (n) => state.agentMode === "plan" && tools.length === 0 },
      { key: "Reading", match: (n) => ["read_file", "list_files", "search_code"].includes(n) },
      { key: "Editing", match: (n) => ["write_file", "apply_patch"].includes(n) },
      { key: "Executing", match: (n) => ["terminal_start", "run_build", "call_mcp_tool", "invoke_subagent"].includes(n) },
      { key: "Verifying", match: (n) => ["run_tests", "git_status", "git_diff"].includes(n) },
    ];
    const seen = new Set(tools.map((t) => t.tool));
    const runningTool = tools.find((t) => t.status === "running");
    return `
      <div class="stage-stepper" aria-label="Execution Stages">
        ${stages
          .map((st) => {
            const isCurrent = runningTool
              ? st.match(runningTool.tool)
              : tools.length === 0 && st.key === "Planning";
            const isDone = !isCurrent && [...seen].some((t) => st.match(t));
            return `<span class="stage-chip ${isCurrent ? "current" : isDone ? "done" : ""}">${escapeHtml(st.key)}</span>`;
          })
          .join("")}
        <span class="stage-current-label">${escapeHtml(activeStage)}</span>
      </div>
    `;
  }

  function renderExecutionPlanHtml() {
    const { state, escapeHtml, Icons } = CA;
    const steps = Array.isArray(state.agentSteps) ? state.agentSteps : [];
    const focus = state.agentFocus || "";
    if (steps.length === 0 && !focus) return "";

    const doneCount = steps.filter((s) => s.status === "done").length;
    const inProgress = steps.find((s) => s.status === "in_progress");
    const summaryText = focus || inProgress?.title || `${doneCount}/${steps.length} steps complete`;
    const collapsed = state.planBarCollapsed ? "collapsed" : "";

    return `
      <div class="execution-plan-bar ${collapsed}" id="executionPlanBar">
        <div class="execution-plan-header" data-toggle-plan="1" role="button" tabindex="0" aria-expanded="${collapsed ? "false" : "true"}">
          <div class="execution-plan-left">
            <span class="tool-chevron" aria-hidden="true">${Icons.chevronRight ? Icons.chevronRight(12) : "›"}</span>
            ${Icons.sparkles(13)}
            <span class="execution-plan-title">Execution Plan</span>
            <span class="execution-plan-summary truncate">${escapeHtml(summaryText)}</span>
          </div>
          <div class="execution-plan-right">
            ${steps.length > 0 ? `<span class="badge tabular-nums">${doneCount}/${steps.length}</span>` : ""}
          </div>
        </div>
        ${
          steps.length > 0
            ? `<div class="execution-plan-steps">
                ${steps
                  .map((s) => {
                    const st = s.status || "pending";
                    const mark = st === "done" ? "✓" : st === "in_progress" ? "●" : st === "failed" ? "✕" : "○";
                    return `
                      <div class="plan-step-row ${escapeHtml(st)}">
                        <span class="plan-step-mark">${mark}</span>
                        <span class="plan-step-text">${escapeHtml(s.title || "")}</span>
                        <span class="status-badge ${escapeHtml(st === "done" ? "completed" : st === "in_progress" ? "running" : st === "failed" ? "failed" : "pending")}">${escapeHtml(st.replace("_", " "))}</span>
                      </div>
                    `;
                  })
                  .join("")}
              </div>`
            : ""
        }
      </div>
    `;
  }

  function renderRunSummaryHtml() {
    const { state, escapeHtml, Icons } = CA;
    if (!["completed", "failed", "cancelled"].includes(state.taskStatus)) return "";
    if (state.timeline.length === 0) return "";

    const tools = [...state.toolCalls.values()];
    const okCount = tools.filter((t) => t.status === "completed").length;
    const failCount = tools.filter((t) => t.status === "failed" || t.status === "denied").length;
    const modCount = state.modifiedFiles ? state.modifiedFiles.size : 0;
    const statusLabel =
      state.taskStatus === "completed"
        ? "Run completed"
        : state.taskStatus === "cancelled"
          ? "Run cancelled"
          : "Run failed";

    return `
      <div class="run-summary-bar ${escapeHtml(state.taskStatus)}">
        <div class="run-summary-left">
          <span class="status-badge ${escapeHtml(state.taskStatus)}">${escapeHtml(statusLabel)}</span>
          <span class="run-summary-meta tabular-nums">${okCount} tool${okCount === 1 ? "" : "s"} ok${failCount > 0 ? ` · ${failCount} failed` : ""}${modCount > 0 ? ` · ${modCount} file${modCount === 1 ? "" : "s"} modified` : ""}</span>
        </div>
        <div class="run-summary-right">
          ${modCount > 0 ? `<button type="button" class="btn-ghost" data-summary-changes="1">${Icons.git ? Icons.git(13) : ""} View Changes</button>` : ""}
          ${state.taskStatus !== "completed" ? `<button type="button" class="btn-ghost" data-summary-retry="1">Retry Last Prompt</button>` : ""}
        </div>
      </div>
    `;
  }

  function renderChatStream(deps = {}) {
    const { $, state, escapeHtml, Icons, renderMarkdown } = CA;
    const { resolveApproval, openProjectFileInEditor, openInEditor, stopTask, setViewMode } = deps;
    const stream = $("chatStream");
    const scrollEl = $("chatScroll");
    if (!stream || !scrollEl) return;

    const wasNearBottom =
      scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight < 72;
    const prevScrollTop = scrollEl.scrollTop;
    state.codeBlocks.clear();

    if (state.timeline.length === 0) {
      stream.innerHTML = `
        <div class="empty-hero">
          <div class="empty-hero-icon">${Icons.warp ? Icons.warp(24) : Icons.sparkles(24)}</div>
          <span class="empty-hero-kicker">Local-first agent workspace</span>
          <h2>Warp Workspace</h2>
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

    const activeTool = [...state.toolCalls.values()].find((t) => t.status === "running");
    const stageLabel = deriveExecutionStage(state);
    const stepperHtml = renderStageStepperHtml(state, escapeHtml);
    const thinkingHtml =
      state.taskStatus === "running"
        ? `
          <div class="thinking-indicator-wrap">
            ${stepperHtml}
            <div class="thinking-indicator">
              <div class="thinking-indicator-left">
                <span class="pulse-dots"><span></span><span></span><span></span></span>
                <span class="badge">${escapeHtml(stageLabel)}</span>
                <span>${activeTool ? `Running <code class="inline-code">${escapeHtml(activeTool.tool)}</code>…` : "Processing…"}</span>
              </div>
              <button type="button" class="btn-ghost thinking-stop-btn" data-inline-stop="1">Stop</button>
            </div>
          </div>
        `
        : "";
    const planHtml = renderExecutionPlanHtml();
    const summaryHtml = renderRunSummaryHtml();

    const approvalsHtml = state.pendingApprovals
      .map((a, idx) => {
        const tool = state.toolCalls.get(a.callId);
        const targetPreview = tool?.arguments?.command || tool?.arguments?.path || "";
        return `
          <div class="inline-approval-card" data-inline-approval="${idx}">
            <div class="inline-approval-header">
              <div class="inline-approval-header-left">
                ${Icons.shield(14)}
                <span>Approval Required${tool ? ` · ${escapeHtml(tool.tool)}` : ""}</span>
              </div>
              <span class="status-badge awaiting_approval">Awaiting Approval</span>
            </div>
            <div class="inline-approval-body">
              <div class="inline-approval-reason">${escapeHtml(a.reason || "An operation requires your approval.")}</div>
              ${
                targetPreview
                  ? `<div class="inline-approval-target mono">${escapeHtml(String(targetPreview))}</div>`
                  : ""
              }
              ${
                tool
                  ? `<pre class="tool-pre">${escapeHtml(JSON.stringify(tool.arguments || {}, null, 2))}</pre>`
                  : ""
              }
            </div>
            <div class="inline-approval-footer">
              <button type="button" class="btn-secondary-sm" data-inline-reject="${idx}" style="height:26px;">Reject</button>
              <button type="button" class="btn-primary-sm" data-inline-approve="${idx}" style="height:26px;">Approve</button>
            </div>
          </div>
        `;
      })
      .join("");

    stream.innerHTML =
      state.timeline
        .map((item) => {
          if (item.kind === "tool") {
            return renderToolCardHtml(item);
          }
          if (item.kind === "thought") {
            const raw = String(item.text || "");
            const isCtx = raw.startsWith("Retrieved project context:");
            const sources = isCtx
              ? raw
                  .replace("Retrieved project context:", "")
                  .split(",")
                  .map((s) => s.trim())
                  .filter(Boolean)
              : [];
            const title = isCtx
              ? `Analyzed project context · ${sources.length} source${sources.length === 1 ? "" : "s"}`
              : raw.slice(0, 80);
            const bodyHtml = isCtx
              ? sources
                  .map((src) => {
                    const filePath = src.split(":")[0];
                    const clickable = filePath.includes("/") || filePath.includes(".");
                    return `<span class="context-chip mono" ${clickable ? `data-thought-file="${escapeHtml(filePath)}" style="cursor:pointer;"` : ""}>${escapeHtml(src)}</span>`;
                  })
                  .join("")
              : `<span>${escapeHtml(raw)}</span>`;
            return `
              <div class="thought-block collapsed" data-timeline-id="${escapeHtml(item.id)}">
                <div class="thought-header" data-toggle-thought="${escapeHtml(item.id)}">
                  <div class="thought-header-left">
                    ${Icons.sparkles(13)}
                    <span class="truncate">${escapeHtml(title)}</span>
                  </div>
                  <span class="pill-meta tabular-nums">${CA.formatTime(item.ts)}</span>
                </div>
                <div class="thought-body">${bodyHtml}</div>
              </div>
            `;
          }
          const roleLabel =
            item.kind === "user"
              ? "You"
              : item.kind === "assistant"
                ? "Warp"
                : "Error";
          const rendered =
            item.kind === "assistant"
              ? renderMarkdown(item.text || "", item.id)
              : { html: `<div class="md-content"><p>${escapeHtml(item.text || "")}</p></div>`, blocks: [] };

          for (const b of rendered.blocks) {
            state.codeBlocks.set(b.id, b);
          }

          const imagesHtml =
            Array.isArray(item.images) && item.images.length > 0
              ? `<div class="msg-images">${item.images
                  .map(
                    (img) =>
                      `<img class="msg-image-thumb" src="${escapeHtml(img.dataUrl)}" alt="${escapeHtml(img.name || "screenshot")}" title="${escapeHtml(img.name || "screenshot")}" />`,
                  )
                  .join("")}</div>`
              : "";
          const docsHtml =
            Array.isArray(item.documents) && item.documents.length > 0
              ? `<div class="msg-images">${item.documents
                  .map((doc) => `<span class="context-chip mono">${Icons.file(12)} ${escapeHtml(doc.name)}</span>`)
                  .join("")}</div>`
              : "";
          const isStreaming = item.kind === "assistant" && state.streamingAssistantId === item.id;
          return `
            <article class="msg ${escapeHtml(item.kind)} ${isStreaming ? "streaming" : ""}" data-timeline-id="${escapeHtml(item.id)}">
              <div class="msg-header">
                <span class="msg-role ${escapeHtml(item.kind)}">${escapeHtml(roleLabel)} · <span class="tabular-nums">${CA.formatTime(item.ts)}</span>${isStreaming ? ` <span class="streaming-pill">Streaming</span>` : ""}</span>
                <div class="msg-actions">
                  <button type="button" class="msg-action-btn" data-copy-msg="${escapeHtml(item.id)}">Copy</button>
                  ${
                    item.kind === "user"
                      ? `<button type="button" class="msg-action-btn" data-retry-msg="${escapeHtml(item.id)}">Retry</button>`
                      : item.kind === "error"
                        ? `<button type="button" class="msg-action-btn" data-retry-last="1">Retry Last</button>`
                        : ""
                  }
                </div>
              </div>
              ${imagesHtml}
              ${docsHtml}
              <div class="msg-body">${rendered.html}</div>
            </article>
          `;
        })
        .join("");

    stream.innerHTML = planHtml + stream.innerHTML + approvalsHtml + thinkingHtml + summaryHtml;

    stream.querySelectorAll("[data-inline-approve]").forEach((btn) => {
      btn.addEventListener("click", () => resolveApproval?.(Number(btn.dataset.inlineApprove), true));
    });

    stream.querySelectorAll("[data-inline-reject]").forEach((btn) => {
      btn.addEventListener("click", () => resolveApproval?.(Number(btn.dataset.inlineReject), false));
    });

    stream.querySelectorAll("[data-toggle-thought]").forEach((hdr) => {
      hdr.addEventListener("click", () => {
        const block = hdr.closest(".thought-block");
        if (block) block.classList.toggle("collapsed");
      });
    });

    stream.querySelectorAll("[data-thought-file]").forEach((chip) => {
      chip.addEventListener("click", (e) => {
        e.stopPropagation();
        openProjectFileInEditor?.(chip.dataset.thoughtFile);
      });
    });

    stream.querySelectorAll("[data-copy-msg]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const item = state.timeline.find((t) => t.id === btn.dataset.copyMsg);
        if (item) copyText(item.text || "");
      });
    });

    stream.querySelectorAll("[data-toggle-plan]").forEach((hdr) => {
      const togglePlan = () => {
        state.planBarCollapsed = !state.planBarCollapsed;
        const bar = $("executionPlanBar");
        if (bar) {
          bar.classList.toggle("collapsed", state.planBarCollapsed);
          hdr.setAttribute("aria-expanded", state.planBarCollapsed ? "false" : "true");
        }
      };
      hdr.addEventListener("click", togglePlan);
      hdr.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          togglePlan();
        }
      });
    });

    stream.querySelectorAll("[data-inline-stop]").forEach((btn) => {
      btn.addEventListener("click", () => stopTask?.());
    });

    stream.querySelectorAll("[data-summary-changes]").forEach((btn) => {
      btn.addEventListener("click", () => setViewMode?.("changes"));
    });

    const retryLastPrompt = () => {
      const lastUser = [...state.timeline].reverse().find((t) => t.kind === "user" && t.text);
      if (lastUser && $("composerInput")) {
        $("composerInput").value = lastUser.text;
        $("composerInput").focus();
      }
    };

    stream.querySelectorAll("[data-summary-retry], [data-retry-last]").forEach((btn) => {
      btn.addEventListener("click", retryLastPrompt);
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
        if (b) openInEditor?.(`snippet.${b.lang || "txt"}`, b.code, b.lang);
      });
    });

    stream.querySelectorAll("[data-open-file]").forEach((el) => {
      el.addEventListener("click", (e) => {
        e.stopPropagation();
        const filePath = el.dataset.openFile;
        if (filePath) openProjectFileInEditor?.(filePath);
      });
    });

    stream.querySelectorAll("[data-toggle-tool]").forEach((hdr) => {
      const toggle = () => {
        const card = hdr.closest(".tool-card");
        if (!card) return;
        card.classList.toggle("collapsed");
        hdr.setAttribute("aria-expanded", card.classList.contains("collapsed") ? "false" : "true");
      };
      hdr.addEventListener("click", toggle);
      hdr.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          toggle();
        }
      });
    });

    if (wasNearBottom) {
      scrollEl.scrollTop = scrollEl.scrollHeight;
    } else {
      scrollEl.scrollTop = prevScrollTop;
    }
  }

  CA.renderToolCardHtml = renderToolCardHtml;
  CA.renderChatStream = renderChatStream;
})(window);
