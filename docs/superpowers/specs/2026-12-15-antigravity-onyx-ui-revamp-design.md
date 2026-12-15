# Antigravity (Onyx) UI Revamp — Design Spec

Date: 2026-12-15
Status: Approved (pending spec review)
Scope: `apps/desktop/renderer` (desktop Electron UI)

## 1. Summary

Rebuild the desktop app's visual language to faithfully match Google Antigravity's
**Onyx** design system: near-black flat surfaces, hairline borders, a single
brand-blue accent, Google-Sans-like typography, and a rounded "hero" composer.
The revamp is primarily a CSS/design-token overhaul; DOM structure, element IDs,
and `app.js` behavior remain intact so no functional regressions are introduced.

## 2. Goals

- Replace the current "Antigravity Dark Slate" tokens (indigo/teal, rounded-glow
  aesthetic) with real Onyx values (obsidian black, `#2f71e3` blue, green status).
- Ship both **Onyx Dark** (default) and **Onyx Light** themes.
- Adopt a flat, border-driven visual system: depth from surface steps + 1px
  hairlines, shadows reserved only for floating overlays.
- Make the composer the focal point: single rounded bordered field, compact
  controls, filled blue Send.
- Keep the recently added responsive drawer system (≤1100px compact, ≤980px
  drawers) working and restyled to Onyx.

## 3. Non-goals

- No new features, data flow, RPC, or state changes.
- No layout restructuring beyond styling (grid/positions stay).
- No external font downloads; the app is offline and CSP is `default-src 'self'`.
- No changes to editor/terminal *behavior*, only their skin.

## 4. Design principles

1. **Flat by default.** No decorative gradients, glows, or colored shadows on
   in-flow surfaces. Elevation is communicated by surface lightness + borders.
2. **One accent.** Brand blue is used only for primary actions, active state,
   focus, and selection. Everything else is neutral.
3. **Hairline structure.** 1px borders at low contrast define panels and rows.
4. **Quiet density.** Compact spacing, 12–14px type, uppercase micro-labels.
5. **Motion is subtle and functional.** Color/opacity transitions 120–200ms only.

## 5. Color tokens

### 5.1 Onyx Dark (default `:root`)

| Token | Value |
|---|---|
| `--bg-base` (canvas/editor) | `#070709` |
| `--bg-surface` (panels) | `#0d0d10` |
| `--bg-elevated` (cards/menus/popups) | `#131317` |
| `--bg-overlay` (modal/card) | `#16161a` |
| `--bg-input` | `#0b0b0e` |
| `--bg-code` | `#050507` |
| `--bg-hover` | `rgba(255,255,255,0.045)` |
| `--bg-active` | `rgba(255,255,255,0.08)` |
| `--border-subtle` | `#1c1c21` |
| `--border-default` | `#26262c` |
| `--border-strong` | `#33333a` |
| `--border-focus` | `#2f71e3` |
| `--text-primary` | `#ffffff` |
| `--text-secondary` | `#bcbdc6` |
| `--text-muted` | `#87888f` |
| `--text-inverse` | `#070709` |
| `--accent-primary` | `#2f71e3` |
| `--accent-primary-hover` | `#4a86ea` |
| `--accent-primary-muted` | `rgba(47,113,227,0.15)` |
| `--accent-secondary` | `#6a9fcb` (link/info blue, replaces teal) |
| `--accent-secondary-muted` | `rgba(106,159,203,0.14)` |
| `--status-ok` | `#7aae66` |
| `--status-warn` | `#f3c949` |
| `--status-error` | `#de5555` |
| `--status-info` | `#6a9fcb` |
| selection background | `rgba(47,113,227,0.20)` |

Shell chrome (topbar/rail/statusbar) uses `#111114`; introduce
`--bg-shell: #111114` so chrome differs subtly from panels.

### 5.2 Onyx Light (`[data-theme="light"]`, `.light-mode`)

| Token | Value |
|---|---|
| `--bg-base` | `#ffffff` |
| `--bg-surface` | `#ffffff` |
| `--bg-shell` | `#fafafa` |
| `--bg-elevated` | `#ffffff` |
| `--bg-overlay` | `#ffffff` |
| `--bg-input` | `#ffffff` |
| `--bg-code` | `#f6f6f8` |
| `--bg-hover` | `rgba(0,0,0,0.04)` |
| `--bg-active` | `rgba(0,0,0,0.07)` |
| `--border-subtle` | `#f0f0f2` |
| `--border-default` | `#e8e8ec` |
| `--border-strong` | `#d4d4da` |
| `--text-primary` | `#0a0a0c` |
| `--text-secondary` | `#3f3f46` |
| `--text-muted` | `#71717a` |
| `--text-inverse` | `#ffffff` |
| `--accent-primary` | `#2f75c3` |
| `--accent-primary-hover` | `#2665b0` |
| `--accent-primary-muted` | `rgba(47,117,195,0.10)` |
| `--accent-secondary` | `#3e8ed1` |
| `--accent-secondary-muted` | `rgba(62,142,209,0.12)` |
| `--status-ok` | `#58983f` |
| `--status-warn` | `#ac830b` |
| `--status-error` | `#f05151` |
| `--status-info` | `#3e8ed1` |
| selection background | `rgba(47,117,195,0.15)` |

### 5.3 Syntax highlighting

Coherent with the Onyx palette (not rainbow). Dark:
keyword `#6a9fcb`, string `#7aae66`, number `#f3c949`, comment `#6b6d76`,
function `#2f71e3`, type `#6ab7a8`, operator `#bcbdc6`.
Light: keyword `#2f75c3`, string `#58983f`, number `#ac830b`, comment `#8a8a92`,
function `#2665b0`, type `#2f8f7f`, operator `#3f3f46`.

## 6. Typography

- `--font-sans`: `-apple-system, BlinkMacSystemFont, "Segoe UI", Inter, ui-sans-serif, system-ui, sans-serif`.
- `--font-mono`: `ui-monospace, "SF Mono", "JetBrains Mono", "Cascadia Code", monospace`.
- Scale retained (`--fs-10..18`). Conventions:
  - Section/detail labels: 11–12px, `--text-muted`, `600`, uppercase, `letter-spacing: 0.04em`.
  - Body/chat: 13–14px, `--text-primary`.
  - Headings: 600 weight, tight line-height.
- Numerals in metrics/status use `font-variant-numeric: tabular-nums`.

## 7. Shape, border, elevation

| Token | Value |
|---|---|
| `--radius-xs` | `3px` |
| `--radius-sm` | `6px` |
| `--radius-md` | `8px` |
| `--radius-lg` | `12px` |
| `--radius-full` | `9999px` |

- Controls: `--radius-sm`. Buttons/pills that read as chips: `--radius-md`.
- Composer, cards, modals: `--radius-lg`.
- Shadows: `--shadow-sm` `0 1px 2px rgba(0,0,0,.4)` (menus/inline), `--shadow-md`
  `0 8px 24px rgba(0,0,0,.5)` (dropdowns/palette), `--shadow-lg`
  `0 24px 64px rgba(0,0,0,.65)` (modals/drawers). **No colored/glow shadows.**
- `--accent-gradient` is redefined to a solid accent (or aliased) so any legacy
  usage renders flat blue, not a gradient.
- `--shadow-focus`: `0 0 0 3px var(--accent-primary-muted)` (soft ring).

## 8. Layout & chrome

- **Topbar**: `--bg-shell`, 1px bottom border `--border-subtle`, height 40px.
  Brand mark blue; workspace pill borderless with hover surface; icon buttons
  square 28px, hover `--bg-hover`, active `--bg-active`.
- **Segmented view switcher**: pill container on `--bg-surface` with
  `--border-subtle`; active tab = solid `--accent-primary` fill, white text,
  `--radius-md`; inactive = `--text-secondary`, hover text brightens. Keep the
  compact scroll + active-tab centering behavior.
- **Activity rail**: `--bg-shell`, 1px right border; 44px wide; icons muted,
  hover brightens; **active = 2px left blue bar + elevated icon**, not a filled
  block.
- **Sidebars/right panel**: `--bg-surface`, 1px inner border; headers use
  uppercase micro-label + icon actions; footer separated by hairline.
- **Resize handles**: 1px line `--border-subtle` → `--accent-primary` on
  hover/drag (no 3px track fill).
- **Status bar**: `--bg-shell`, 1px top border, 24px, muted 11px text, tabular
  numerals; connection dot uses semantic colors.

## 9. Component specs

### Composer (focal point)
- Container: `--bg-elevated`, 1px `--border-default`, `--radius-lg`, padding
  12px; focus-within → `--border-focus` + `--shadow-focus` ring (no big glow).
- Textarea: transparent, 14px, placeholder `--text-muted`, min 2 rows.
- Footer controls: quiet chip selects (`--bg-surface`, 1px subtle border,
  11px) for `@ File`, mode, policy, model; wrap on narrow.
- **Send**: filled `--accent-primary`, white, `--radius-md`, compact, hover
  `--accent-primary-hover`; include a trailing arrow glyph. Stop: ghost with
  `--status-error` text/border tint.

### Buttons / pills / inputs
- Primary: filled accent, white text. Secondary/ghost: transparent, 1px
  `--border-default`, text `--text-secondary`, hover surface + brighten.
- Pills (conn/approval/status): bordered, colored dot only, muted text.
- Inputs/selects: `--bg-input`, 1px `--border-default`, `--radius-sm`, focus →
  accent border + soft ring; mono where the value is a path/URL/key.

### Chat
- User message: `--bg-elevated`, 1px `--border-subtle`, `--radius-lg`.
- Assistant: transparent on canvas, clear markdown hierarchy, comfortable
  line-height.
- Code blocks: `--bg-code`, 1px `--border-subtle`, `--radius-md`, mono 12px,
  language label + copy action in a muted header row.
- Tool/thought disclosure cards: bordered flat cards with hairline header;
  live "thinking" uses a small blue pulse (respects reduced-motion).

### Cards (projects / models / knowledge / control)
- `--bg-elevated`, 1px `--border-subtle`, `--radius-lg`, padding 12–14px.
- Hover: border → `--border-default`, background step; **no translate lift**.
- Metrics use tabular numerals; status badges use semantic tinted pills.

### Code changes review
- Diff added/removed lines use soft Onyx tints: added
  `rgba(122,174,102,0.14)`, removed `rgba(222,85,85,0.14)`; gutters muted mono.

### Terminal
- `--bg-code` body, `--bg-shell` header with 1px borders; mono 12px; tabs as
  compact chips; action buttons ghost; `$` prompt in accent.

### Modals / Settings / Command palette / Toasts
- Overlay: `rgba(0,0,0,0.55)` dark / `rgba(10,10,12,0.35)` light.
- Card: `--bg-overlay`, 1px `--border-default`, `--radius-lg`, `--shadow-lg`.
- Settings: left nav on `--bg-shell` with **bright blue left bar on the current
  item**; rows ruled by hairlines; controls 28px.
- Palette: floating `--radius-lg` field with `--shadow-md`, accent caret.
- Toast: elevated surface, 1px border, left semantic accent stripe, subtle
  fade/slide-in only.

### Drawers + scrim (narrow)
- Drawers: `--bg-surface`, 1px border, `--shadow-lg`, slide transition.
- Scrim: `rgba(0,0,0,0.5)`; click-to-close behavior unchanged.

## 10. Motion & accessibility

- Transitions: background/border/color/opacity/transform on drawers only;
  120–200ms with existing `--ease-*` curves.
- Honor `prefers-reduced-motion: reduce` (disable pulses, slides, fades).
- All text ≥ WCAG AA on its surface; muted `#87888f` on `#070709` verified ≥ 4.5:1
  for body sizes (used only for labels/secondary at 11–12px → keep to non-essential
  text). Focus-visible ring on every interactive control.
- Do not convey state by color alone: pair dots/badges with label text.

## 11. Implementation approach

1. **Rewrite `tokens.css`** with Onyx dark root + Onyx light overrides, new
   `--bg-shell`, flat radii/shadows, solid accent, syntax palette. This alone
   re-skins ~70% of the app.
2. **Overhaul `styles.css` component blocks** in order: shell/topbar, segmented,
   rail, sidebar, composer, chat/markdown, cards, terminal, statusbar, modals/
   settings/palette/toasts, changes diff, drawers/scrim.
3. **Neutralize the appended "polish" layer** (≈lines 2167–2520): remove
   `--accent-gradient` fills, radial-gradient empty-state glow, inset-highlight
   "raised" cards, and colored send shadow; replace with flat Onyx treatments so
   it does not fight the new base.
4. **`index.html`**: update theme `<option>` labels to "Onyx Dark" / "Onyx Light";
   add the Send arrow glyph class; keep every ID and structure. Remove/relax
   conflicting inline `style` sizing where it blocks the new scale.
5. **`app.js`**: no logic changes required. Optionally update the theme option
   label strings and send-icon rendering if done via `Icons`.
6. Leave `markdown.js`, `rpc.js`, `state.js`, `utils.js` untouched.

## 12. Risks & mitigations

- **Cascade conflicts**: the polish/responsive layers are appended after base
  rules and will override tokens. Mitigation: edit/replace those layers, not just
  the base blocks; verify computed styles in-browser.
- **Inline styles in HTML** (sizes/padding on many buttons) fight the new scale.
  Mitigation: normalize during implementation; keep only intentional overrides.
- **Light-mode contrast** with white surfaces + hairlines can look washed out.
  Mitigation: strengthen `--border-default` to `#e8e8ec` and use `--bg-shell`
  `#fafafa` for chrome separation; verify.
- **Offline fonts**: Google Sans unavailable under CSP. Mitigation: system stack
  (documented), Inter if present.
- **Syntax legibility** in both themes. Mitigation: verify on real code blocks.

## 13. Verification checklist

Render with the local daemon connected, and confirm for **both themes** at
1440 / 1024 / 640:
- [ ] Topbar, segmented switcher (all 8 modes), rail, statusbar.
- [ ] Sidebar + right panel open/close; narrow drawers + scrim (≤980px).
- [ ] Composer: idle, focus ring, populated, disabled/stop state; controls wrap.
- [ ] Chat: empty hero, streaming, tool/thought cards, approval question card,
      @-mention popover.
- [ ] Markdown, code blocks, syntax colors, copy button.
- [ ] Changes review diff (added/removed), terminal output + input.
- [ ] Settings (all tabs), palette, toasts, approval modal, add-provider modal.
- [ ] `node --check` on all renderer JS; no console errors.
- [ ] AA contrast spot-check on muted/primary text and badges.

## 14. Out of scope

- Font licensing/bundling of Google Sans.
- New keyboard shortcuts or features.
- Reworking the daemon/protocol or non-renderer packages.
