/**
 * Warp — Code Changes Review, Unified/Split Diff & Git Checkpoints
 */
(function (global) {
  "use strict";

  const CA = (global.CodeAgent = global.CodeAgent || {});

  function inferChangeBadge(change) {
    if (change.tool === "write_file" && change.removed === 0) return { code: "A", cls: "add", label: "Added" };
    if (change.added === 0 && change.removed > 0) return { code: "D", cls: "del", label: "Deleted" };
    return { code: "M", cls: "mod", label: "Modified" };
  }

  function parseDiffRows(diffText) {
    const lines = String(diffText || "").split("\n");
    const rows = [];
    let oldLine = 1;
    let newLine = 1;

    for (const raw of lines) {
      const hunkMatch = raw.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      if (hunkMatch) {
        oldLine = Number(hunkMatch[1]);
        newLine = Number(hunkMatch[2]);
        rows.push({ type: "hunk", oldNum: "", newNum: "", text: raw });
        continue;
      }
      if (raw.startsWith("+++") || raw.startsWith("---") || raw.startsWith("diff ") || raw.startsWith("index ")) {
        rows.push({ type: "meta", oldNum: "", newNum: "", text: raw });
        continue;
      }
      if (raw.startsWith("+")) {
        rows.push({ type: "add", oldNum: "", newNum: newLine++, text: raw.slice(1) });
      } else if (raw.startsWith("-")) {
        rows.push({ type: "del", oldNum: oldLine++, newNum: "", text: raw.slice(1) });
      } else {
        rows.push({ type: "ctx", oldNum: oldLine++, newNum: newLine++, text: raw.startsWith(" ") ? raw.slice(1) : raw });
      }
    }
    return rows;
  }

  function renderUnifiedDiff(rows, escapeHtml) {
    return rows
      .map((r) => {
        if (r.type === "hunk" || r.type === "meta") {
          return `<div class="diff-row ${r.type}"><span class="diff-ln"></span><span class="diff-ln"></span><span class="diff-code">${escapeHtml(r.text)}</span></div>`;
        }
        const prefix = r.type === "add" ? "+" : r.type === "del" ? "-" : " ";
        return `<div class="diff-row ${r.type}"><span class="diff-ln tabular-nums">${r.oldNum}</span><span class="diff-ln tabular-nums">${r.newNum}</span><span class="diff-code">${prefix}${escapeHtml(r.text)}</span></div>`;
      })
      .join("");
  }

  function renderSplitDiff(rows, escapeHtml) {
    const paired = [];
    let i = 0;
    while (i < rows.length) {
      const r = rows[i];
      if (r.type === "hunk" || r.type === "meta") {
        paired.push({ left: r, right: r, full: true });
        i++;
      } else if (r.type === "del") {
        const dels = [];
        const adds = [];
        while (i < rows.length && rows[i].type === "del") dels.push(rows[i++]);
        while (i < rows.length && rows[i].type === "add") adds.push(rows[i++]);
        const maxLen = Math.max(dels.length, adds.length);
        for (let k = 0; k < maxLen; k++) {
          paired.push({ left: dels[k] || null, right: adds[k] || null });
        }
      } else if (r.type === "add") {
        paired.push({ left: null, right: r });
        i++;
      } else {
        paired.push({ left: r, right: r });
        i++;
      }
    }

    return paired
      .map((p) => {
        if (p.full) {
          return `<div class="diff-split-full ${p.left.type}">${escapeHtml(p.left.text)}</div>`;
        }
        const lCls = p.left ? p.left.type : "empty";
        const rCls = p.right ? p.right.type : "empty";
        return `
          <div class="diff-split-row">
            <div class="diff-split-cell ${lCls}">
              <span class="diff-ln tabular-nums">${p.left ? p.left.oldNum : ""}</span>
              <span class="diff-code">${p.left ? escapeHtml(p.left.text) : ""}</span>
            </div>
            <div class="diff-split-cell ${rCls}">
              <span class="diff-ln tabular-nums">${p.right ? p.right.newNum : ""}</span>
              <span class="diff-code">${p.right ? escapeHtml(p.right.text) : ""}</span>
            </div>
          </div>
        `;
      })
      .join("");
  }

  function renderChangesReview(deps = {}) {
    const { $, state, escapeHtml, Icons } = CA;
    const { openProjectFileInEditor } = deps;
    const body = $("changesBody");
    if (!body) return;

    const totalReviewed = state.codeChanges.filter((c) => c.reviewed).length;
    $("changesCountMeta").textContent = `${state.codeChanges.length} modification${state.codeChanges.length === 1 ? "" : "s"}${state.codeChanges.length > 0 ? ` (${totalReviewed} reviewed)` : ""}`;

    if (state.codeChanges.length === 0) {
      const dirtyFiles = state.gitStatus?.files || [];
      body.innerHTML = `
        <div class="empty-hero">
          <div class="empty-hero-icon">${Icons.code(20)}</div>
          <h2>No Code Changes Yet</h2>
          <p>File writes, patches (<code>apply_patch</code>), and <code>git_diff</code> outputs from the agent will appear here for line-by-line review.</p>
          ${
            dirtyFiles.length > 0
              ? `<div class="surface-card" style="padding:10px 14px; margin-top:8px; text-align:left; max-width:460px; width:100%;">
                  <div class="section-label" style="margin-bottom:6px;">Working Tree (${dirtyFiles.length} uncommitted)</div>
                  ${dirtyFiles.slice(0, 6).map((f) => `<div class="list-item-sub mono truncate">${escapeHtml(f.status || "M")}  ${escapeHtml(f.path || f)}</div>`).join("")}
                </div>`
              : ""
          }
        </div>
      `;
      return;
    }

    const filterText = (state.changesFilter || "").trim().toLowerCase();
    const filtered = state.codeChanges
      .slice()
      .reverse()
      .filter((c) => !filterText || c.path.toLowerCase().includes(filterText));

    const active =
      state.codeChanges.find((c) => c.id === state.activeChangeId) ||
      filtered[0] ||
      state.codeChanges[state.codeChanges.length - 1];
    state.activeChangeId = active.id;

    const mode = state.diffViewMode === "split" ? "split" : "unified";
    const rows = parseDiffRows(active.diffText);
    const diffHtml = mode === "split" ? renderSplitDiff(rows, escapeHtml) : renderUnifiedDiff(rows, escapeHtml);

    body.innerHTML = `
      <div class="changes-list">
        <div class="changes-filter-wrap">
          <input type="text" class="input-sm" id="changesFilterInput" placeholder="Filter changed files..." value="${escapeHtml(state.changesFilter || "")}" />
        </div>
        ${filtered
          .map((c) => {
            const b = inferChangeBadge(c);
            return `
              <div class="list-item ${c.id === active.id ? "active" : ""}" data-change-id="${escapeHtml(c.id)}">
                <span class="change-kind-badge ${b.cls}" title="${b.label}">${b.code}</span>
                <div class="list-item-main">
                  <div class="list-item-title mono">${escapeHtml(c.path)}</div>
                  <div class="list-item-sub tabular-nums">
                    <span class="diff-stat-add">+${c.added}</span>
                    <span class="diff-stat-del">-${c.removed}</span>
                    · ${c.reviewed ? "Reviewed" : c.tool}
                  </div>
                </div>
              </div>
            `;
          })
          .join("")}
      </div>
      <div class="changes-diff-view">
        <div class="editor-breadcrumbs">
          <div style="display:flex; align-items:center; gap:8px; min-width:0;">
            <span class="mono truncate">${escapeHtml(active.path)}</span>
            <span class="badge">${escapeHtml(active.tool)}</span>
          </div>
          <div style="display:flex; align-items:center; gap:6px; flex-shrink:0;">
            <div class="segmented" role="tablist" aria-label="Diff View Mode">
              <button type="button" class="segmented-btn ${mode === "unified" ? "active" : ""}" data-diff-mode="unified">Unified</button>
              <button type="button" class="segmented-btn ${mode === "split" ? "active" : ""}" data-diff-mode="split">Split</button>
            </div>
            <button type="button" class="msg-action-btn" data-open-change-file="${escapeHtml(active.path)}">Open File</button>
            <button type="button" class="msg-action-btn" data-accept-change="${escapeHtml(active.id)}" title="Mark change as reviewed (keeps file on disk)">${active.reviewed ? "Reviewed ✓" : "Mark Reviewed"}</button>
            <button type="button" class="msg-action-btn" data-dismiss-change="${escapeHtml(active.id)}" title="Hide from review list (does not revert file on disk)">Hide</button>
            <span class="status-badge ${active.reviewed ? "completed" : "pending"}">${active.reviewed ? "Reviewed" : "Unreviewed"}</span>
          </div>
        </div>
        <div class="diff-scroll ${mode}">${diffHtml}</div>
      </div>
    `;

    const filterInput = $("changesFilterInput");
    if (filterInput) {
      filterInput.addEventListener("input", (e) => {
        state.changesFilter = e.target.value;
        renderChangesReview(deps);
      });
    }

    body.querySelectorAll("[data-change-id]").forEach((el) => {
      el.addEventListener("click", () => {
        state.activeChangeId = el.dataset.changeId;
        renderChangesReview(deps);
      });
    });

    body.querySelectorAll("[data-diff-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.diffViewMode = btn.dataset.diffMode;
        renderChangesReview(deps);
      });
    });

    body.querySelectorAll("[data-open-change-file]").forEach((btn) => {
      btn.addEventListener("click", () => {
        openProjectFileInEditor?.(btn.dataset.openChangeFile);
      });
    });

    body.querySelectorAll("[data-accept-change]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const chg = state.codeChanges.find((c) => c.id === btn.dataset.acceptChange);
        if (chg) {
          chg.reviewed = true;
          renderChangesReview(deps);
        }
      });
    });

    body.querySelectorAll("[data-dismiss-change]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.codeChanges = state.codeChanges.filter((c) => c.id !== btn.dataset.dismissChange);
        if (state.activeChangeId === btn.dataset.dismissChange) state.activeChangeId = null;
        renderChangesReview(deps);
      });
    });
  }

  CA.renderChangesReview = renderChangesReview;
})(window);
