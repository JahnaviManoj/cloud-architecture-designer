# Helm Architecture canvas

A render-only GitHub Copilot canvas that turns agent-rendered Kubernetes manifests into an inspectable architecture diagram. The design and staged plan are in [Helm-Canvas-Specification-v2.md](Helm-Canvas-Specification-v2.md); progress is in [ACCEPTANCE.md](ACCEPTANCE.md).

**Current build: stage 0** (host proof). The canvas opens a panel, shows a bundled fixture image and has one temporary action, `proof_render`.

## Setup

```sh
npm run setup   # installs the extension's pinned renderer into .github/extensions/helm-architecture
```

Then open this folder in VS Code with `chat.canvases.enabled` turned on. Copilot discovers the extension from `.github/extensions/`.

## Commands

| Command | What it does |
| --- | --- |
| `npm test` | Unit and contract tests. Needs no Copilot host, Helm or network. |
| `npm run proof:offline` | Renders an icon with Helm, Python and Graphviz unreachable and the network blocked. Writes `test-results/stage0/`. |

## Layout

```
.github/extensions/helm-architecture/   the installed extension
  extension.mjs        SDK entry point (the only file that imports the SDK)
  lib/                 canvas, instance, loopback server, renderer, icons, SVG safety
  panel/               panel HTML, CSS, JS and the bundled fixture image
  assets/icons/        trusted icon artwork and registry.json (origin and license per icon)
test/                  node:test suites
scripts/               development tools such as the offline proof
```
