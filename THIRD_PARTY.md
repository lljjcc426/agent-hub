# Third-party notices

Original Roppo code is distributed under Apache-2.0; this does not relicense
the following components. Package versions and integrity hashes are pinned in
`package-lock.json`. Preserve their notices when redistributing.

## DeepSeek domain core

The files in src/vendor/dsh-core are copied without changes from
deepseek-ai/dsh-superagent-prototype, public main archive retrieved 2026-11-04.
The original MIT notice is in src/vendor/LICENSE.
tests/upstream/core-engine.spec.ts is copied from the same repository with only
its import path adjusted. It is a regression contract, not evidence that DSH
integration tests have been run on this host.
Upstream https://github.com/deepseek-ai/dsh-superagent-prototype

The upstream domain baseline was rechecked against commit
8c32a9dc5d72c033816c6a8110b37f40cf94fba4 on 2026-11-04; all 15 files match.

## WeKnora adaptations

Selected search, text-splitting and memory primitives were adapted from
[Tencent/WeKnora](https://github.com/Tencent/WeKnora), commit
`e3fb2335bf3f8cadd32142380c60b2677a27bf99`. The original MIT notice is in
[`src/vendor/weknora/LICENSE`](src/vendor/weknora/LICENSE); the source paths and
hashes are recorded in [`upstream.json`](src/vendor/weknora/upstream.json).
The retained Go files are reference snapshots and are not a bundled service.

## Dependencies and UI components

The WeCom adapter imports @wecom/aibot-node-sdk 1.0.7 from the WecomTeam
package, which declares MIT licensing. Its source is not vendored here; exact
versions and integrity hashes are retained in package-lock.json.

- The free Affect UI Button and Segmented Control components were adapted to
  native DOM. Their MIT notice is in [src/vendor/affectui/LICENSE](src/vendor/affectui/LICENSE).
  No paid Affect UI component source is included.
- Chat uses React, Lucide, and Vite. Versions, attribution, and
  bundled notices are recorded in [docs/THIRD_PARTY_CHAT.md](docs/THIRD_PARTY_CHAT.md).
- Workspace terminals use xterm.js headless and its serialization addon for terminal state and replay, and node-pty for the native PTY. Both projects distribute their MIT notices with the installed packages. [xterm.js](https://github.com/xtermjs/xterm.js) · [node-pty](https://github.com/microsoft/node-pty)
- Browser execution uses agent-browser (Apache-2.0) and ws (MIT). See
  [docs/THIRD_PARTY_BROWSER.md](docs/THIRD_PARTY_BROWSER.md).
- Ordinary-mode sandboxing uses [Anthropic Sandbox Runtime](https://github.com/anthropics/sandbox-runtime)
  and the [VS Code ripgrep package](https://github.com/microsoft/vscode-ripgrep).
  Both retain the notices included in their installed npm packages.
- The MCP SDK and other installed dependencies retain the licenses shipped
  in their npm packages. This list is not a replacement for those notices.

The product screenshots in `docs/images/` were captured from Roppo using an
isolated local fixture. They are not screenshots copied from another product.

## Product demonstration

The [archived concept film](https://github.com/pythc/agent-hub/blob/399762573e388f42f9a2b9dbb4d0e9df8e597fa8/demos/roppo-concept-video/README.md) used Remotion 4.0.541. Its [license](docs/licenses/remotion-LICENSE.md) is preserved separately.

## Tectonic and TeX resources

Roppo installs Tectonic 0.17.0 from the official release for the host platform.
Archive SHA-256 digests are pinned in bin/latex/install.mjs. The resource index is pinned in bin/latex/bundle.mjs and the files needed by seed.tex and seed.bib are listed in bin/latex/seed.sha256. The upstream project
license is in docs/licenses/TECTONIC-LICENSE. Tectonic includes third-party
components under their respective licenses. The TeX Live macros and Fandol fonts
downloaded from the Tectonic bundle retain their respective licenses. Fandol is
available with source and license information at https://ctan.org/pkg/fandol.
Upstream https://github.com/tectonic-typesetting/tectonic/releases/tag/tectonic%400.17.0

## Workspace avatar engine

The original implementation notes identify the Grok Bot renderer as the reference for the avatar playback logic and motion data in `web/workspace-ui/src/engine/`. The Roppo filenames and API names are local to this project.

## Kaggle

The [Kaggle favicon](https://www.kaggle.com/static/images/favicon.ico) identifies the official Kaggle MCP connector. Kaggle retains its brand rights.
