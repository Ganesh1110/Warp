# Antigravity (Onyx) UI Revamp — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Re-skin the Electron desktop UI to faithfully match Google Antigravity's Onyx design system in both dark and light themes, without changing DOM structure, element IDs, or app behavior.

**Architecture:** A token-first rewrite of `tokens.css` (Onyx dark root + Onyx light overrides) followed by targeted `styles.css` overhauls per component group, and removal of the appended "polish" layer's gradients/glows/colored shadows that conflict with the flat Onyx aesthetic. Only `index.html` changes are two theme-option labels.

**Tech Stack:** Vanilla HTML/CSS/JS renderer inside Electron 35 (Chromium 134, supports `color-mix()`), no framework, no build step, CSP `default-src 'self'`.

## Global Constraints

- Onyx dark: canvas `#070709`, shell `#111114`, surface `#0d0d10`, elevated `#131317`, border subtle/default/strong `#1c1c21`/`#26262c`/`#33333a`, accent `#2f71e3`, text `#ffffff`/`#bcbdc6`/`#87888f`.
- Onyx light: canvas `#ffffff`, shell `#fafafa`, border `#e8e8ec`, accent `#2f75c3`, text `#0a0a0c`/`#3f3f46`/`#71717a`.
- Flat by default: NO `linear-gradient`/`radial-gradient` on in-flow surfaces; NO colored/glow `box-shadow`; shadows only for floating overlays (modals, menus, drawers).
- Radii: `--radius-xs:3px`, `--radius-sm:6px`, `--radius-md:8px`, `--radius-lg:12px`, `--radius-full:9999px`.
- Do NOT change element IDs, DOM structure, or `app.js` behavior. Keep responsive model: `body.is-compact` ≤1100px, `body.is-narrow` ≤980px, drawer classes + `#drawerScrim`.
- No external font downloads; system sans stack only.
- No new features, no data/RPC/state changes.

## File Structure

- `apps/desktop/renderer/tokens.css` — full rewrite: Onyx dark + light token sets (single source of color/shape/type truth).
- `apps/desktop/renderer/styles.css` — component restyles + deletion of conflicting polish rules (largest change; edit per component group).
- `apps/desktop/renderer/index.html` — change two theme `<option>` labels only.
- `apps/desktop/renderer/js/app.js` — **no changes**.

## Verification Harness (used by every task)

Run the real app so CSS is validated in Chromium:

```bash
# Terminal A (repo root): start the daemon the UI connects to
npm run daemon

# Terminal B: launch the desktop app
npm --workspace @code-agent/desktop run start
```

Then:
- Toggle theme with the topbar sun/moon icon (or `Cmd/Ctrl+K` → "Toggle Dark / Light Theme").
- Resize the window to ≥1100px (wide), ~1024px (compact), and ~900px (narrow drawers).
- Syntax guard for JS (should be unchanged/still valid): `for f in apps/desktop/renderer/js/*.js; do node --check "$f"; done`

If the daemon is unavailable, the layout still renders disconnected; visual checks still apply.

---

### Task 1: Onyx token system

**Files:**
- Modify (replace wholesale): `apps/desktop/renderer/tokens.css`

**Interfaces:**
- Produces (consumed by every later task): custom properties `--bg-base`, `--bg-shell`, `--bg-surface`, `--bg-elevated`, `--bg-overlay`, `--bg-input`, `--bg-code`, `--bg-hover`, `--bg-active`, `--border-subtle`, `--border-default`, `--border-strong`, `--border-focus`, `--text-primary`, `--text-secondary`, `--text-muted`, `--text-inverse`, `--text-on-accent`, `--accent-primary`, `--accent-primary-hover`, `--accent-primary-muted`, `--accent-secondary`, `--accent-secondary-muted`, `--status-ok/-muted`, `--status-warn/-muted`, `--status-error/-muted`, `--status-info/-muted`, `--syn-*`, `--radius-*`, `--shadow-*`, `--accent-gradient`, `--font-sans`, `--font-mono`.

- [ ] **Step 1: Replace `tokens.css` with the Onyx system**

```css
/**
 * Code Agent — Onyx (Google Antigravity) design tokens.
 * Dark is default; [data-theme="light"] / .light-mode switches to light.
 */

:root {
  /* ── Surfaces ── */
  --bg-base: #070709;
  --bg-shell: #111114;
  --bg-surface: #0d0d10;
  --bg-elevated: #131317;
  --bg-overlay: #16161a;
  --bg-input: #0b0b0e;
  --bg-code: #050507;
  --bg-hover: rgba(255, 255, 255, 0.045);
  --bg-active: rgba(255, 255, 255, 0.08);

  /* ── Borders ── */
  --border-subtle: #1c1c21;
  --border-default: #26262c;
  --border-strong: #33333a;
  --border-focus: #2f71e3;

  /* ── Text ── */
  --text-primary: #ffffff;
  --text-secondary: #bcbdc6;
  --text-muted: #87888f;
  --text-inverse: #070709;
  --text-on-accent: #ffffff;

  /* ── Accent ── */
  --accent-primary: #2f71e3;
  --accent-primary-hover: #4a86ea;
  --accent-primary-muted: rgba(47, 113, 227, 0.15);
  --accent-secondary: #6a9fcb;
  --accent-secondary-muted: rgba(106, 159, 203, 0.14);

  /* ── Status ── */
  --status-ok: #7aae66;
  --status-ok-muted: rgba(122, 174, 102, 0.14);
  --status-warn: #f3c949;
  --status-warn-muted: rgba(243, 201, 73, 0.14);
  --status-error: #de5555;
  --status-error-muted: rgba(222, 85, 85, 0.14);
  --status-info: #6a9fcb;
  --status-info-muted: rgba(106, 159, 203, 0.14);

  /* ── Syntax ── */
  --syn-keyword: #6a9fcb;
  --syn-string: #7aae66;
  --syn-number: #f3c949;
  --syn-comment: #6b6d76;
  --syn-function: #2f71e3;
  --syn-type: #6ab7a8;
  --syn-operator: #bcbdc6;

  /* ── Typography ── */
  --font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, ui-sans-serif, system-ui, sans-serif;
  --font-mono: ui-monospace, "SF Mono", "JetBrains Mono", "Cascadia Code", "Fira Code", monospace;

  --fs-10: 10px;
  --fs-11: 11px;
  --fs-12: 12px;
  --fs-13: 13px;
  --fs-14: 14px;
  --fs-16: 16px;
  --fs-18: 18px;

  --fw-normal: 400;
  --fw-medium: 500;
  --fw-semibold: 600;

  /* ── Spacing ── */
  --sp-1: 4px;
  --sp-2: 8px;
  --sp-3: 12px;
  --sp-4: 16px;
  --sp-5: 20px;
  --sp-6: 24px;
  --sp-8: 32px;

  /* ── Radii ── */
  --radius-xs: 3px;
  --radius-sm: 6px;
  --radius-md: 8px;
  --radius-lg: 12px;
  --radius-full: 9999px;

  /* ── Shadows (overlays only) ── */
  --shadow-sm: 0 1px 2px rgba(0, 0, 0, 0.4);
  --shadow-md: 0 8px 24px rgba(0, 0, 0, 0.5);
  --shadow-lg: 0 24px 64px rgba(0, 0, 0, 0.65);
  --shadow-focus: 0 0 0 3px var(--accent-primary-muted);
  --accent-gradient: var(--accent-primary);

  /* ── Layout ── */
  --topbar-h: 40px;
  --statusbar-h: 24px;
  --activity-rail-w: 44px;

  /* ── Motion ── */
  --ease-fast: 120ms cubic-bezier(0.2, 0, 0, 1);
  --ease-normal: 200ms cubic-bezier(0.2, 0, 0, 1);

  /* ── Z-index ── */
  --z-base: 1;
  --z-sticky: 20;
  --z-dropdown: 50;
  --z-modal: 100;
  --z-toast: 150;
}

/* ── Onyx Light ── */
:root[data-theme="light"],
:root.light-mode {
  --bg-base: #ffffff;
  --bg-shell: #fafafa;
  --bg-surface: #ffffff;
  --bg-elevated: #ffffff;
  --bg-overlay: #ffffff;
  --bg-input: #ffffff;
  --bg-code: #f6f6f8;
  --bg-hover: rgba(0, 0, 0, 0.04);
  --bg-active: rgba(0, 0, 0, 0.07);

  --border-subtle: #f0f0f2;
  --border-default: #e8e8ec;
  --border-strong: #d4d4da;
  --border-focus: #2f75c3;

  --text-primary: #0a0a0c;
  --text-secondary: #3f3f46;
  --text-muted: #71717a;
  --text-inverse: #ffffff;
  --text-on-accent: #ffffff;

  --accent-primary: #2f75c3;
  --accent-primary-hover: #2665b0;
  --accent-primary-muted: rgba(47, 117, 195, 0.10);
  --accent-secondary: #3e8ed1;
  --accent-secondary-muted: rgba(62, 142, 209, 0.12);

  --status-ok: #58983f;
  --status-ok-muted: rgba(88, 152, 63, 0.12);
  --status-warn: #ac830b;
  --status-warn-muted: rgba(172, 131, 11, 0.12);
  --status-error: #f05151;
  --status-error-muted: rgba(240, 81, 81, 0.12);
  --status-info: #3e8ed1;
  --status-info-muted: rgba(62, 142, 209, 0.12);

  --syn-keyword: #2f75c3;
  --syn-string: #58983f;
  --syn-number: #ac830b;
  --syn-comment: #8a8a92;
  --syn-function: #2665b0;
  --syn-type: #2f8f7f;
  --syn-operator: #3f3f46;

  --shadow-sm: 0 1px 2px rgba(0, 0, 0, 0.06);
  --shadow-md: 0 8px 24px rgba(0, 0, 0, 0.12);
  --shadow-lg: 0 24px 64px rgba(0, 0, 0, 0.18);
}
```

- [ ] **Step 2: Verify tokens load in both themes**

Launch per the harness. Open DevTools console and confirm in dark:
`getComputedStyle(document.documentElement).getPropertyValue('--accent-primary').trim()` → `#2f71e3`.
Toggle theme; confirm → `#2f75c3` and `--bg-base` → `#ffffff`.

- [ ] **Step 3: Commit**

```bash
git add apps/desktop/renderer/tokens.css
git commit -m "feat(ui): replace tokens with Onyx dark/light design system"
```

---

### Task 2: Shell chrome + remove conflicting polish

**Files:**
- Modify: `apps/desktop/renderer/styles.css` (`.topbar`, `.segmented*`, `.activity-rail`, `.rail-btn.active`, `.statusbar`, `.sidebar-footer`; delete polish rules)

**Interfaces:**
- Consumes: all Task 1 tokens.
- Produces: flat shell chrome; a clean base for later component tasks.

- [ ] **Step 1: Point shell surfaces at `--bg-shell`**

Replace `background: var(--bg-surface);` with `background: var(--bg-shell);` in exactly these three blocks: `.topbar`, `.activity-rail`, `.statusbar`.

- [ ] **Step 2: Restyle the segmented switcher (flat, blue active)**

Replace the current `.segmented` and `.segmented-btn.active` blocks with:

```css
.segmented {
  display: inline-flex;
  align-items: center;
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  padding: 2px;
  gap: 2px;
}

.segmented-btn.active {
  background: var(--accent-primary);
  color: var(--text-on-accent);
}
```

- [ ] **Step 3: Make the rail active state a left bar, not a filled block**

Replace `.rail-btn.active` with:

```css
.rail-btn.active {
  background: transparent;
  color: var(--text-primary);
}
```

(Keep the existing `.rail-btn.active::before` 2px accent bar.)

- [ ] **Step 4: Delete the conflicting polish rules in the appended layer**

Delete these exact rules (they introduce gradients/glows/inset highlights that fight Onyx). Keep everything around them (selection, focus-visible, reduced-motion, keyframes, tabular-nums).

```css
/* DELETE — topbar gradient */
.topbar { background: linear-gradient(180deg, var(--bg-surface), var(--bg-base)); }
/* DELETE — side-surface inset shadows */
.sidebar, .right-panel, .activity-rail { box-shadow: inset 0 1px 0 rgba(255,255,255,0.025); }
[data-theme="light"] .sidebar, [data-theme="light"] .right-panel, [data-theme="light"] .activity-rail { box-shadow: inset 0 1px 0 rgba(0,0,0,0.02); }
/* DELETE — segmented polish override */
.segmented { background: var(--bg-elevated); border-color: var(--border-default); }
.segmented-btn.active { background: var(--bg-overlay); box-shadow: inset 0 0 0 1px var(--border-default), var(--shadow-sm); }
/* DELETE — empty-icon glow */
.empty-hero-icon {
  width: 48px; height: 48px; border-radius: var(--radius-lg);
  background: radial-gradient(125% 125% at 32% 22%, var(--accent-primary-muted), transparent 68%), var(--bg-elevated);
  border: 1px solid var(--border-default); color: var(--accent-primary);
  box-shadow: 0 10px 26px -14px var(--accent-primary), inset 0 1px 0 rgba(255,255,255,0.06);
}
/* DELETE — starter chip lift */
.starter-chip:hover { transform: translateY(-1px); border-color: var(--accent-primary); background: var(--bg-elevated); color: var(--text-primary); box-shadow: 0 8px 20px -12px rgba(0,0,0,0.85); }
.starter-chip:active { transform: translateY(0); }
/* DELETE — composer gradient/glow (base rules in Task 3 take over) */
.composer-box { border-radius: 14px; background: linear-gradient(180deg, var(--bg-elevated), var(--bg-surface)); border: 1px solid var(--border-default); box-shadow: 0 12px 30px -20px rgba(0,0,0,0.9), inset 0 1px 0 rgba(255,255,255,0.04); }
.composer-box:focus-within { border-color: var(--accent-primary); box-shadow: var(--shadow-focus), 0 14px 34px -20px rgba(0,0,0,0.9); }
/* DELETE — send gradient/glow/lift */
.send-btn { background: var(--accent-gradient); box-shadow: 0 3px 12px -5px var(--accent-primary); transition: background var(--ease-fast), transform var(--ease-fast), box-shadow var(--ease-fast); }
.send-btn:hover:not(:disabled) { background: var(--accent-primary-hover); transform: translateY(-1px); box-shadow: 0 7px 18px -6px var(--accent-primary); }
.send-btn:active:not(:disabled) { transform: translateY(0); }
/* DELETE — card inset highlights */
.info-card, .panel-card, .tool-card { box-shadow: inset 0 1px 0 rgba(255,255,255,0.03); }
[data-theme="light"] .info-card, [data-theme="light"] .panel-card, [data-theme="light"] .tool-card { box-shadow: inset 0 1px 0 rgba(0,0,0,0.015), var(--shadow-sm); }
```

After deleting, the `.starter-chip`, `.empty-hero-icon`, `.composer-box`, `.send-btn`, `.info-card/.panel-card/.tool-card` base rules from earlier in the file remain in effect. Do NOT delete focus-visible, `::selection`, `prefers-reduced-motion`, `ca-toast-in`/`ca-fade-in`, or tabular-nums rules.

- [ ] **Step 5: Verify**

Run harness. Confirm topbar/rail/statusbar read as `#111114` shell, the active view tab is solid blue with white text, the active rail icon shows only a left blue bar (no filled block), and no surface shows a gradient or colored glow.

- [ ] **Step 6: Commit**

```bash
git add apps/desktop/renderer/styles.css
git commit -m "feat(ui): flat Onyx shell chrome and remove gradient/glow overrides"
```

---

### Task 3: Composer hero

**Files:**
- Modify: `apps/desktop/renderer/styles.css` (`.composer-wrap`, `.composer-box`, `.select-compact`, `.send-btn`, `.stop-btn`)

**Interfaces:**
- Consumes: tokens; responds to `.composer-box:focus-within`.

- [ ] **Step 1: Flatten the composer container**

Replace `.composer-box` with:

```css
.composer-box {
  max-width: 820px;
  margin: 0 auto;
  background: var(--bg-elevated);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-lg);
  padding: var(--sp-2) var(--sp-3);
  display: flex;
  flex-direction: column;
  gap: var(--sp-2);
  box-shadow: none;
  transition: border-color var(--ease-fast), box-shadow var(--ease-fast);
}

.composer-box:focus-within {
  border-color: var(--accent-primary);
  box-shadow: var(--shadow-focus);
}
```

- [ ] **Step 2: Quiet chip selects**

Replace `.select-compact` background with `var(--bg-surface)` (keep 1px `--border-subtle`, `--radius-sm`, hover to `--border-default`).

- [ ] **Step 3: Flat blue Send with arrow; tokenized Stop**

Replace `.send-btn` and `.stop-btn` with:

```css
.send-btn {
  height: 28px;
  padding: 0 10px 0 var(--sp-3);
  border-radius: var(--radius-md);
  background: var(--accent-primary);
  color: var(--text-on-accent);
  font-size: var(--fs-12);
  font-weight: var(--fw-medium);
  display: inline-flex;
  align-items: center;
  gap: 6px;
  transition: background var(--ease-fast);
}

.send-btn::after {
  content: "↑";
  font-size: 13px;
  line-height: 1;
}

.send-btn:hover:not(:disabled) {
  background: var(--accent-primary-hover);
}

.stop-btn {
  height: 28px;
  padding: 0 var(--sp-3);
  border-radius: var(--radius-md);
  background: var(--status-error-muted);
  border: 1px solid color-mix(in srgb, var(--status-error) 40%, transparent);
  color: var(--status-error);
  font-size: var(--fs-12);
  font-weight: var(--fw-medium);
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
```

- [ ] **Step 4: Verify**

Run harness. Focus the composer: expect a 1px blue border + soft 3px ring, no big glow and no vertical gradient. Send button is flat blue with a trailing `↑`; Stop has a red-tinted border. Re-check at ~1024px: footer controls wrap (Task 9 rules) and nothing overflows.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/renderer/styles.css
git commit -m "feat(ui): flat Onyx composer with blue send action"
```

---

### Task 4: Sidebars, panels, headers, buttons, inputs

**Files:**
- Modify: `apps/desktop/renderer/styles.css` (`.sidebar-header`, `.sidebar-title`, `.pane-subheader*`, `.btn-primary-sm`, `.btn-secondary-sm`, `.input-sm`, `.right-panel`)

**Interfaces:**
- Consumes: tokens.

- [ ] **Step 1: Tighten headers with Onyx micro-labels**

Ensure `.sidebar-header` has `height: 34px; min-height: 34px; padding: 0 var(--sp-3); border-bottom: 1px solid var(--border-subtle);` and `.sidebar-title` has `font-size: var(--fs-11); font-weight: var(--fw-semibold); text-transform: uppercase; letter-spacing: 0.06em; color: var(--text-muted);`.

- [ ] **Step 2: Flatten pane subheaders**

Add (or replace) a rule so the agent/feature subheaders read as a flat bar:

```css
.pane-subheader {
  background: var(--bg-surface);
  border-bottom: 1px solid var(--border-subtle);
}
```

- [ ] **Step 3: Onyx buttons**

Replace `.btn-secondary-sm` and `.btn-primary-sm` bodies so secondary is ghost and primary is accent:

```css
.btn-primary-sm {
  border-radius: var(--radius-md);
  background: var(--accent-primary);
  color: var(--text-on-accent);
}

.btn-secondary-sm {
  border-radius: var(--radius-md);
  background: transparent;
  border: 1px solid var(--border-default);
  color: var(--text-secondary);
}

.btn-secondary-sm:hover {
  background: var(--bg-hover);
  border-color: var(--border-strong);
  color: var(--text-primary);
}
```

- [ ] **Step 4: Inputs**

Set `.input-sm:focus` to `border-color: var(--border-focus); box-shadow: var(--shadow-focus);`.

- [ ] **Step 5: Verify**

Harness: open Settings → all tabs; confirm ghost secondary buttons, blue primary buttons, inputs get a blue border+ring on focus; sidebar/right-panel headers are flat with uppercase muted labels; no gradients.

- [ ] **Step 6: Commit**

```bash
git add apps/desktop/renderer/styles.css
git commit -m "feat(ui): Onyx sidebars, panels, buttons and inputs"
```

---

### Task 5: Chat, markdown, code, tool/thought cards

**Files:**
- Modify: `apps/desktop/renderer/styles.css` (`.msg.error .msg-body`, `.code-block*`, `.tool-card.*`, `.tool-card-header`, `.starter-chip:hover`)

**Interfaces:**
- Consumes: tokens + `color-mix()`.

- [ ] **Step 1: Tokenize error + tool-card state borders**

Replace the hardcoded rgba borders:

```css
.msg.error .msg-body {
  border-color: color-mix(in srgb, var(--status-error) 40%, transparent);
}

.tool-card.running {
  border-color: color-mix(in srgb, var(--accent-primary) 45%, transparent);
}

.tool-card.awaiting_approval {
  border-color: color-mix(in srgb, var(--status-warn) 50%, transparent);
}

.tool-card.failed {
  border-color: color-mix(in srgb, var(--status-error) 40%, transparent);
}
```

- [ ] **Step 2: Flat starter-chip hover (post-deletion)**

```css
.starter-chip:hover {
  border-color: var(--accent-primary);
  background: var(--bg-elevated);
  color: var(--text-primary);
}
```

(No `transform`, no `box-shadow`.)

- [ ] **Step 3: Verify**

Harness: send/observe a chat with a tool card (running/awaiting/failed), an assistant markdown reply with a fenced code block, and an error message. Confirm flat bordered cards, tokenized status tint borders, code block on `--bg-code` with a hairline header, readable syntax colors in BOTH themes. Hover a starter chip: no lift/shadow.

- [ ] **Step 4: Commit**

```bash
git add apps/desktop/renderer/styles.css
git commit -m "feat(ui): Onyx chat, code and tool-card states"
```

---

### Task 6: Cards, changes diff, model table

**Files:**
- Modify: `apps/desktop/renderer/styles.css` (`.diff-line.add`, `.diff-line.del`, `.diff-line.hunk`, `.kpi-card`, `.panel-card`, `.model-table`)

**Interfaces:**
- Consumes: tokens + `color-mix()`.

- [ ] **Step 1: Onyx diff tints**

Replace the diff line rules:

```css
.diff-line.add {
  background: color-mix(in srgb, var(--status-ok) 14%, transparent);
  color: var(--status-ok);
}

.diff-line.del {
  background: color-mix(in srgb, var(--status-error) 14%, transparent);
  color: var(--status-error);
}

.diff-line.hunk {
  background: var(--accent-primary-muted);
  color: var(--accent-primary);
}
```

- [ ] **Step 2: Flat cards**

Set `.kpi-card` and `.panel-card` to `background: var(--bg-elevated); border: 1px solid var(--border-subtle);` and ensure no `box-shadow`.

- [ ] **Step 3: Verify**

Harness: open **Changes** with a diff (added/removed/hunk lines) and **Models** table; open **Control** KPIs. Confirm soft green/red tints (not neon), flat cards with hairlines, readable in both themes.

- [ ] **Step 4: Commit**

```bash
git add apps/desktop/renderer/styles.css
git commit -m "feat(ui): Onyx cards and diff/model views"
```

---

### Task 7: Terminal

**Files:**
- Modify: `apps/desktop/renderer/styles.css` (`.terminal-panel`, `.terminal-header`, `.terminal-tab.active`, `.terminal-output`)

**Interfaces:**
- Consumes: tokens.

- [ ] **Step 1: Shell header, code body**

```css
.terminal-header {
  background: var(--bg-shell);
  border-bottom: 1px solid var(--border-subtle);
}

.terminal-tab.active {
  background: var(--bg-active);
  color: var(--text-primary);
}

.terminal-output {
  background: var(--bg-code);
}
```

- [ ] **Step 2: Verify**

Harness: toggle terminal (`Cmd/Ctrl+\``), run a command if connected. Confirm dark code body, shell header, active tab chip, mono text legible; header wraps at narrow widths (Task 9 rule).

- [ ] **Step 3: Commit**

```bash
git add apps/desktop/renderer/styles.css
git commit -m "feat(ui): Onyx terminal skin"
```

---

### Task 8: Modals, settings, palette, toasts, scrim

**Files:**
- Modify: `apps/desktop/renderer/styles.css` (`.modal-overlay`, `.modal-card`, `.modal-header/.modal-footer`, `.settings-*`, `.palette-card`, `.palette-input`, `.toast`, `.drawer-scrim` light)

**Interfaces:**
- Consumes: tokens; `--shadow-lg`/`--shadow-md` for overlays only.

- [ ] **Step 1: Overlay + card**

```css
.modal-overlay {
  background: rgba(0, 0, 0, 0.55);
}

[data-theme="light"] .modal-overlay {
  background: rgba(10, 10, 12, 0.35);
}

.modal-card {
  background: var(--bg-overlay);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-lg);
}
```

- [ ] **Step 2: Settings nav active bar**

Add:

```css
.settings-nav-btn.active {
  background: var(--bg-elevated);
  color: var(--text-primary);
  box-shadow: inset 2px 0 0 var(--accent-primary);
}
```

- [ ] **Step 3: Palette + toast + light scrim**

```css
.palette-card {
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-md);
}

.toast {
  background: var(--bg-elevated);
  border: 1px solid var(--border-default);
  box-shadow: var(--shadow-md);
}

[data-theme="light"] .drawer-scrim {
  background: rgba(10, 10, 12, 0.35);
}
```

- [ ] **Step 4: Verify**

Harness both themes: open Settings (tabs), Command Palette (`Cmd/Ctrl+K`), an approval modal, the Add-Provider modal, trigger a toast. Confirm overlay dim, elevated bordered cards, blue left bar on active settings tab, readable toast stripes, no gradient surfaces.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/renderer/styles.css
git commit -m "feat(ui): Onyx modals, settings, palette and toasts"
```

---

### Task 9: Responsive drawers + compact alignment

**Files:**
- Modify: `apps/desktop/renderer/styles.css` (narrow-drawer block, `.drawer-scrim`, compact toolbar/composer rules)

**Interfaces:**
- Consumes: tokens; `body.is-narrow` / `body.is-compact`.

- [ ] **Step 1: Confirm drawer surfaces use tokens**

The existing narrow rules already use `var(--shadow-lg)` and border tokens — keep. Ensure `.drawer-scrim` (dark) is `background: rgba(0, 0, 0, 0.5)` (already) and light override is set in Task 8.

- [ ] **Step 2: Verify preserved behavior**

Harness: at ~900px, open the left sidebar via the rail and the right panel via the toolbar toggle; confirm drawers slide over content with a dim scrim, clicking the scrim closes them, resize handles are hidden, and at ~1024px the composer controls wrap and the active view tab auto-centers in the scrollable switcher. No content is clipped.

- [ ] **Step 3: Commit (only if any rule changed)**

```bash
git add apps/desktop/renderer/styles.css
git commit -m "feat(ui): align responsive drawers with Onyx tokens"
```

---

### Task 10: Theme labels + full cross-theme verification

**Files:**
- Modify: `apps/desktop/renderer/index.html` (theme `<option>` labels)

- [ ] **Step 1: Rename theme options**

Replace:

```html
<option value="dark">Dark (Antigravity Slate)</option>
<option value="light">Light</option>
```

with:

```html
<option value="dark">Onyx Dark</option>
<option value="light">Onyx Light</option>
```

- [ ] **Step 2: Full verification matrix (both themes)**

Run harness and check at 1440 / 1024 / 640, in **Onyx Dark** and **Onyx Light**:
- [ ] Topbar, all 8 view tabs, rail, status bar.
- [ ] Sidebar + right panel; narrow drawers + scrim.
- [ ] Composer idle/focus/populated; controls wrap.
- [ ] Chat empty hero, streaming, tool/thought cards, approval card, @-mention popover.
- [ ] Markdown + fenced code + syntax colors; copy button.
- [ ] Changes diff (add/del/hunk), terminal, models table, control KPIs.
- [ ] Settings (all tabs), palette, toasts, approval modal, add-provider modal.
- [ ] No gradients or colored glows on in-flow surfaces; overlays may shadow.
- [ ] Muted/secondary text readable on canvas (AA spot-check).

- [ ] **Step 3: JS syntax guard**

```bash
for f in apps/desktop/renderer/js/*.js; do node --check "$f"; done
```

Expected: no output (all pass).

- [ ] **Step 4: Commit**

```bash
git add apps/desktop/renderer/index.html
git commit -m "feat(ui): label Onyx themes and finish revamp verification"
```

---

## Plan Self-Review

- **Spec coverage:** tokens (§5.1/5.2/5.3 → Task 1); typography (§6 → Task 1 + headers Task 4); shape/borders/elevation (§7 → Tasks 1-3 + deletions Task 2); layout/chrome (§8 → Tasks 2,4); composer (§9 → Task 3); chat/code/tool (§9 → Task 5); cards/diff (§9 → Task 6); terminal (§9 → Task 7); modals/settings/palette/toasts (§9 → Task 8); drawers (§9 → Tasks 8–9); motion/a11y (§10 → retained existing focus/reduced-motion; Task 2 Step 4 keeps them); responsive (§7 → Task 9); verification (§13 → Task 10).
- **Placeholder scan:** no TBD/TODO; every code step shows concrete CSS or an exact before/after.
- **Consistency:** all selectors and token names match the existing file; new tokens (`--bg-shell`, `--text-on-accent`) defined in Task 1 before use in Tasks 2–8.
- **Gaps found & fixed:** added `--bg-shell` and `--text-on-accent` to guard against dark fallbacks in light shells; explicitly scoped deletion of the polish layer so focus/reduced-motion/keyframes survive.
