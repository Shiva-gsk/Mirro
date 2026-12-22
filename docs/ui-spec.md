# Mirro — Web App Spec (screens, canvas behavior, test hooks)

## 1. Routes
| Route | Purpose |
|---|---|
| `/login`, `/register` | Auth |
| `/` | Workspace and board list; create workspace/board |
| `/w/:workspaceId` | Boards in a workspace, members |
| `/b/:boardId` | Board canvas. Accepts `?token=<bearer>` (eval/session): stored in `sessionStorage`, removed from the URL with `history.replaceState`; `#token=` also accepted |
| `/s/:token` | Share-link accept (guest name prompt if unauthenticated), then redirect to `/b/:boardId` |

## 2. Board screen layout
- Top bar: board name, role badge, presence avatars, save status (Saved / Saving / Offline), share, version history, export, notifications bell.
- Left toolbar: select, hand, sticky, rect, ellipse, text, connector, frame, template picker.
- Right panels (toggle): comments (thread list + per-object), AI facilitator, version history.
- Read-only roles: editing tools disabled with tooltip; commenters can add comments only.

Save status follows ADR-0001 §5. After a rejection or demotion, a banner shows the number of unsaved changes with **Download** (and later **Reapply**), per ADR-0001 §6.

## 3. Canvas behavior (M2)
- Infinite pan (space+drag, middle mouse, hand tool, two-finger scroll) and zoom (wheel/pinch, 5%–400%, zoom to cursor). Fit-to-content shortcut.
- Create: click tool then click/drag. Double-click sticky/shape/text to edit inline text.
- Select: click, shift-click, marquee. Move (drag, arrow keys), resize (handles with min size), delete (Del/Backspace).
- Connectors: drag from an anchor handle to another object (snaps to anchors `top|right|bottom|left|center`), or draw free. Endpoints follow moved objects. Dangling allowed.
- Frames: drag objects into a frame to parent them; moving a frame moves children; deleting a frame unparents children.
- Z-order: bring to front / send to back.
- Undo/redo: Ctrl/Cmd+Z, Shift+Ctrl/Cmd+Z, per user, drag = one step.
- Copy/paste/duplicate (new IDs).
- Cursors and names of others rendered with stable colors; selection outlines of others shown.
- Keyboard shortcuts documented in the help dialog.

## 4. Evaluation test hooks (locked behind the environment flag)
The canvas is a `<canvas>`, which a browser test cannot inspect, so evaluation builds provide the hooks below. **Lock rules:**
1. **Build-time gate.** The hooks live in `src/evalHooks/**` and are loaded only via `if (import.meta.env.VITE_EVAL_MODE === 'true') { await import('./evalHooks') }`. Vite replaces the constant at build time, so in a normal build the branch and the module are removed from the bundle.
2. **Runtime gate.** Even in an evaluation build, hooks activate only if `GET /api/config` returns `eval_mode: true`. A mismatch (build flag on, backend off) disables them and logs a console warning.
3. **Visible marker.** When active, a small "Evaluation mode" badge is shown so a misconfigured production deployment is noticed.
4. **No extra privilege.** `__mirro` write helpers go through the normal local-transaction path and are subject to the same server enforcement as any UI action. Read helpers expose only data the user already has.
5. **CI proof.** CI builds the web app twice (flag off, flag on) and asserts the off build contains none of the hook markers and the on build contains them (`testing-strategy.md` §14).
6. Stable `data-testid` attributes on ordinary toolbar and panel controls are allowed in all builds (they expose nothing).

Provide (when active):
1. A visually hidden DOM mirror `<ul data-testid="board-objects">` with one `<li data-object-id data-type data-x data-y data-w data-h>` per non-deleted object, text as content. Updated from the Yjs observer (debounced to one frame).
2. `window.__mirro`:
   - `getObjects()` -> array like the REST shape
   - `connection()` -> `"connecting"|"connected"|"offline"`
   - `unsyncedCount()` -> number of unsaved local changes
   - `createSticky({x,y,text})`, `patch(id, fields)` -> use the normal local-transaction path (not a shortcut around validation)
   - `peers()` -> remote presence list
3. Stable `data-testid` on toolbar buttons (`tool-sticky`, `tool-rect`, …), save status (`save-status`), presence avatars (`presence-peer`), AI panel buttons and progress (`ai-cluster`, `ai-diagram`, `ai-summary`, `ai-progress`).
The DOM mirror renders only when active and updates at most once per animation frame, so it cannot affect the performance benchmark of a normal build.

## 5. Performance requirements
- 2,000 objects: cold load < 2 s (measured per `testing-strategy.md` §10); pan/zoom stays smooth.
- Techniques: per-object store subscriptions (no whole-board re-render), viewport culling, cached/batched Konva layers, deferred text rendering when zoomed far out, throttled cursor and drag updates, brotli on the static bundle, `permessage-deflate` on the WebSocket.
- Spike S2 decides whether React-Konva stays or the renderer adapter switches to imperative Konva/Canvas2D.

## 6. Comments and notifications UI
- Comment pin/badge on objects with threads; thread panel with reply, resolve/reopen; `@` autocomplete from board members.
- Notification bell with unread count; polling every 5 s (SSE optional); clicking navigates to board and object.

## 7. AI panel
- Cluster: enabled when >= 2 stickies selected. Diagram: prompt input. Summary: one button.
- Shows job list with stage text and progress bar; on `pending` apply state, auto-claim and apply; on failure show safe error message and retry.
- "Undo AI result" button when the server applied the result (fallback).
- Disclosure line: "Board text is sent to the configured AI model provider."

## 8. Version history panel
List versions (auto, manual, pre-restore), preview (read-only canvas overlay), restore with confirmation dialog, "Save version" button with label.

## 9. Export and templates (good to have)
- Export menu: PNG, SVG, PDF (client-side). SVG comes from `board-schema.objectsToSvg`; PNG rasterizes it (or uses canvas); PDF via `jsPDF` + `svg2pdf.js`.
- Templates: Retro (went well / to improve / actions), User journey (stages × lanes). Defined as JSON in `board-schema`; applied client-side in one undoable transaction.
