# Acceptance log

One log for every delivery gate in [Helm-Canvas-Specification-v2.md](Helm-Canvas-Specification-v2.md). A gate stays open until it has been observed.

## Stage 0: Prove the canvas host

**Status: passed (2026-11-03).** Automated checks pass and all eight steps of the VS Code desktop exit test passed.

| Checklist item | Status |
| --- | --- |
| Read repository instructions and conventions | Done. New repository; no existing extension or test conventions. Host conventions taken from the SDK bundled with VS Code (`docs/extensions.md`, `canvas.d.ts`). |
| Register a project-local canvas and record versions | Code done (`.github/extensions/helm-architecture/`). Host registration pending the exit test. |
| Instance-scoped loopback server, bundled fixture image, action updates revision | Passed in automated tests and a headless Edge check of the real panel. Pending in the host. |
| Offline WASM render with Helm, Python and system Graphviz absent | Passed |
| Exit test in VS Code desktop | Passed (2026-11-03), all 8 steps |
| Register a project-local canvas (host) | Passed. Copilot discovered the canvas from `.github/extensions/` |

### Versions

| Component | Version | Source |
| --- | --- | --- |
| VS Code desktop | 1.144.1 (commit 261c84cb1e), x64 | `code --version` |
| Copilot SDK | Bundled with VS Code: `copilot-sdk-win32-x64`, SDK protocol version 3 | `sdkProtocolVersion.d.ts`. The bundle reports `COPILOT_CLI_VERSION = "0.0.0-dev"`, so it carries no release number. |
| Node.js in the extension host | v24.22.1, win32-x64 | Panel Environment section, 2026-11-03 |
| Copilot SDK path in the host | `...\Microsoft VS Code\261c84cb1e\resources\app\node_modules.asar.unpacked\@github\copilot-sdk-win32-x64\copilot-sdk` | Panel Environment section |
| Node.js for development and tests | v24.13.0 | `node --version` |
| `@viz-js/viz` | 3.31.0 (exact pin, lockfile committed) | `package-lock.json` |
| Graphviz in Viz.js | 16.1.0 | Reported by the renderer |
| Helm | Not installed on this machine | `where.exe helm`. Needed only for the agent-side workflow from stage 1. |

Package size: 35,739 bytes without `node_modules`, 5,030,768 bytes with them.

### Automated results (2026-11-03)

| Gate | Command | Expected | Actual |
| --- | --- | --- | --- |
| Unit and contract | `npm test` | All pass | 17 of 17 passed |
| SDK entry points | Imported the VS Code-bundled `copilot-sdk/extension.js` and passed the canvas options to its `createCanvas` | Exports `joinSession` and `createCanvas`; declaration accepted | Passed. The declaration carries one canvas and the `proof_render` action with its schema. `joinSession` needs the live host and is covered by the exit test. |
| Offline render | `npm run proof:offline` | SVG written with empty PATH and a network guard | Passed. Helm, Python, Python 3 and `dot` were all unreachable; 0 network attempts; 1,347-byte SVG with no safety problems |
| Standalone SVG | Opened `test-results/stage0/offline-icon.svg` in headless Edge with DNS and proxy disabled | Icon, kind and label display | Passed, checked by eye |
| Panel in a browser | Headless Edge against a real instance, before and after `proof_render` | Fixture shows; revision 0 → 1 without reload; diagram appears | Passed in light and dark themes. Found and fixed an empty image showing in the idle state. |
| Missing renderer assets | `npm test` | Canvas opens with `RENDERER_ASSETS_MISSING` and an `npm ci` hint | Passed |
| Close and reopen | `npm test` | Server refuses connections, render worker stopped, reopen gets a new port at revision 0 | Passed |

### Exit test: VS Code desktop

1. In VS Code settings, turn on `chat.canvases.enabled`.
2. **File → Open Folder** and choose `D:\MS\proj\sys-drawer\helm-architecture`. Don't open `D:\MS\proj\canvas-sys` in the same window, because it declares a canvas with the same ID.
3. Start a new local Copilot chat session and send one message (for example `hi`) so the session starts.
4. Ask: `Open the Helm Architecture canvas.`
   Expected: the panel shows "Waiting for a render", revision 0. Write down the **Server port**.
5. Ask: `Run the proof_render action on the Helm Architecture canvas with the label host-check.`
   Expected: revision 1 and a Deployment icon labelled `host-check`, with no reload.
6. Expand **Environment** in the panel and record the Node.js version and SDK path below.
7. Close the canvas tab. In a terminal, run (with your port):
   `curl.exe -sS -m 3 http://127.0.0.1:<PORT>/`
   Expected: `Failed to connect`.
8. Reopen the canvas (repeat step 4).
   Expected: revision 0 with a different port.

| Date | VS Code | Extension-host Node.js | Steps passed | Notes |
| --- | --- | --- | --- | --- |
| 2026-11-03 | 1.144.1 (261c84cb1e) | v24.22.1 | 1–8 | Panel showed revision 1, Deployment icon labelled `host-check`, server port 62100, Viz.js 3.31.0 / Graphviz 16.1.0, working directory `D:\MS\proj\sys-drawer\helm-architecture`. After closing the tab, `curl` to port 62100 failed to connect; reopening showed revision 0 on a new port, so the first server and its jobs stopped. |

If step 7 still connects and step 8 shows the same port, the host hid the tab without closing the instance. Record that as a finding, because the "first server stopped" check would need a different trigger.

### Findings for later stages

- **Graphviz label escapes.** `\N`, `\G` and `\E` expand to the node, graph and edge names even inside HTML-like labels, and XML entities don't prevent it. Doubling every backslash does. All chart text must go through `escapeHtmlLabel`. Covered by a test.
- **Graphviz output encoding.** Characters such as `-` come out as `&#45;`, so tests decode text before comparing it.
- **Raw Graphviz SVG.** It contains an XML prolog, a DOCTYPE with an external DTD URL, and comments that echo source names. `assembleSvg` strips all three.
- **Image placeholders.** Viz.js emits `<image xlink:href="icon:Kind">` sized from the `images` option (48 px becomes 36 pt). `assembleSvg` swaps each one for a `<use>` of a bundled `<symbol>`, so published files have no external references.
- **Closing the server.** `server.close()` waits on the panel's keep-alive polling connections; `closeAllConnections()` is required.
- **stdout belongs to the SDK.** Extensions talk to Copilot over stdio JSON-RPC, so the extension must never write to stdout.
- **Placeholder icons.** The stage 0 Deployment and generic icons are original placeholder art. Stage 2 curates the real Kubernetes icon set and records each icon's origin and license.
