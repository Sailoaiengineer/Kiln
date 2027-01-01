# Kiln extension shortlist (Open VSX)

Checked 2026-12-31 against the Open VSX JSON API, for Kiln's VS Code 1.121.0 extension host (VSCodium 1.121.03429). Metadata only: nothing was downloaded or installed. Some API answers were cached copies (dated 2026-10 to 2026-12-30); where a copy looked stale, the specific version was re-read. "Latest" means the newest **stable** version unless noted. This is a reference list only: Kiln's store searches Open VSX live and has no built-in featured list, and the versions below will go out of date.

Fits = engines.vscode accepts 1.121.0 (for `^1.x.0`, needs 1.x <= 1.121).

## AI

| Extension (ID) | Latest | engines.vscode | Fits 1.121? | Pin if not | Licence / notes |
|---|---|---|---|---|---|
| anthropic.claude-code | 2.1.358 | ^1.94.0 | Yes | - | Proprietary. win32-x64 build. Needs Claude sign-in. |
| openai.chatgpt (Codex) | 26.51218.102019 | ^1.96.2 | Yes | - | Proprietary. win32-x64 build. All recent versions flagged pre-release, so Kiln must allow pre-release. Needs ChatGPT sign-in. Handoff says proposed APIs; not visible in metadata, test it. |
| continue.continue | 2.0.0 | ^1.70.0 | Yes | - | Apache-2.0. 2.1.0 is pre-release. win32-x64 build. |
| saoudrizwan.claude-dev (Cline) | 4.1.30 | ^1.101.0 | Yes | - | Apache-2.0. Universal. |
| RooVeterinaryInc.roo-cline (Roo Code) | 3.54.0 | ^1.84.0 | Yes | - | LICENSE.txt (no SPDX field). No release since May 2026. |
| kilocode.kilo-code | 7.11.3 | ^1.105.1 | Yes | - | MIT. win32-x64 build. |
| Google.geminicodeassist | 2.113.0 | ^1.97.0 | Yes | - | Proprietary. Needs Google sign-in. |
| Google.gemini-cli-vscode-ide-companion | 0.20.0 | ^1.99.0 | Yes | - | Companion to Gemini CLI. Last release Dec 2025. |
| amazonwebservices.amazon-q-vscode | 2.13.0 | ^1.83.0 | Yes | - | Apache-2.0. Needs AWS sign-in. |
| sourcegraph.cody-ai | 1.156.0 | ^1.79.0 | Yes | - | Apache-2.0. Cached copy (Oct 2026). Not featured. |
| Codeium.codeium (Windsurf) | 1.48.2 | - | - | - | Marked deprecated. Don't list. |

## Python

| Extension (ID) | Latest | engines.vscode | Fits 1.121? | Pin if not | Licence / notes |
|---|---|---|---|---|---|
| ms-python.python | 2026.14.0 | ^1.95.0 | Yes | - | MIT. win32-x64 build. |
| detachhead.basedpyright | 1.40.3 | ^1.101.0 | Yes | - | MIT. Pylance replacement. |
| ms-python.debugpy | 2026.6.0 | ^1.92.0 | Yes | - | MIT. win32-x64 build. |
| charliermarsh.ruff | 2026.102.0 | ^1.91.0 | Yes | - | MIT. win32-x64 build. |

## Web / JS / TS

| Extension (ID) | Latest | engines.vscode | Fits 1.121? | Pin if not | Licence / notes |
|---|---|---|---|---|---|
| dbaeumer.vscode-eslint | 3.0.34 | ^1.90.0 | Yes | - | MIT |
| esbenp.prettier-vscode | 12.4.0 | ^1.101.0 | Yes | - | MIT |
| vue.volar | 3.4.5 | ^1.88.0 | Yes | - | LICENSE.txt (no SPDX field) |
| svelte.svelte-vscode | 110.3.4 | ^1.82.0 | Yes | - | MIT. Cached copy (Dec 3). |
| bradlc.vscode-tailwindcss | 0.16.0 | ^1.67.0 | Yes | - | MIT |
| denoland.vscode-deno | 3.53.1 | ^1.91.0 | Yes | - | MIT. Needs Deno CLI. |

## Systems

| Extension (ID) | Latest | engines.vscode | Fits 1.121? | Pin if not | Licence / notes |
|---|---|---|---|---|---|
| golang.go | 0.60.0 | ^1.125.0 | **No** | **0.58.0** (^1.110.0) | MIT. Universal. |
| rust-lang.rust-analyzer | 0.4.3166 | ^1.144.0 | **No** | **0.4.3114** (^1.93.0) | MIT OR Apache-2.0. 0.4.3115+ need ^1.144.0. Every Open VSX version is flagged pre-release. win32-x64 build confirmed for 0.4.3114. |
| llvm-vs-code-extensions.vscode-clangd | 0.6.0 | ^1.75.0 | Yes | - | MIT. Needs a clangd binary. |
| vadimcn.vscode-lldb (CodeLLDB) | 1.12.3 | ^1.61.0 | Yes | - | MIT. C/C++/Rust debugger. |
| ziglang.vscode-zig | 0.7.1 | ^1.101.0 | Yes | - | MIT |

## JVM / .NET

| Extension (ID) | Latest | engines.vscode | Fits 1.121? | Pin if not | Licence / notes |
|---|---|---|---|---|---|
| redhat.java | 1.59.0 | ^1.106.0 | Yes | - | EPL-2.0. Daily 1.60.x builds are pre-release (also ^1.106.0). win32-x64 build. |
| vscjava.vscode-java-debug | 0.60.1 | ^1.95.0 | Yes | - | LICENSE.txt. Needs redhat.java. |
| muhammad-sammy.csharp | 11.10.5-ga83ff0cc93 | ^1.106.0 | Yes | - | Open C# fork. win32-x64 build, ~82 MB. |
| JetBrains.kotlin-server | 0.0.272 | ^1.105.1 | Yes | - | LICENSE.txt. Early 0.0.x. win32-x64 build. |
| fwcd.kotlin | 0.2.36 | ^1.52.0 | Yes | - | MIT. Unmaintained since Dec 2024. |

## Other

| Extension (ID) | Latest | engines.vscode | Fits 1.121? | Pin if not | Licence / notes |
|---|---|---|---|---|---|
| redhat.vscode-yaml | 2.0.0 | ^1.91.0 | Yes | - | MIT. 2.1.x dated builds are pre-release. |
| tamasfe.even-better-toml | 0.21.2 | ^1.90.0 | Yes | - | LICENSE.md. Last release Dec 2024. |
| sumneko.lua | 3.19.2 | ^1.86.0 | Yes | - | MIT. win32-x64 build. |
| bmewburn.vscode-intelephense-client | 1.18.5 | ^1.91.0 | Yes | - | Freemium (licence key for premium). |
| Shopify.ruby-lsp | 0.10.9 | ^1.138.0 | **No** | **0.10.6** (^1.91.0) | MIT. 0.10.7+ need ^1.138.0. |
| Dart-Code.dart-code | 3.150.0 | ^1.101.0 | Yes | - | 3.151.x is pre-release. |
| Dart-Code.flutter | 3.150.0 | ^1.101.0 | Yes | - | Depends on dart-code. |

## Suggested featured list

1. anthropic.claude-code
2. openai.chatgpt (Codex), once proposed-API behaviour is tested in Kiln
3. saoudrizwan.claude-dev (Cline)
4. kilocode.kilo-code
5. continue.continue
6. ms-python.python + detachhead.basedpyright + ms-python.debugpy
7. charliermarsh.ruff
8. dbaeumer.vscode-eslint
9. esbenp.prettier-vscode
10. golang.go (pinned 0.58.0)
11. rust-lang.rust-analyzer (pinned 0.4.3114)
12. llvm-vs-code-extensions.vscode-clangd
13. redhat.java
14. redhat.vscode-yaml

## Not on Open VSX (API returned not found)

| Missing | Use instead |
|---|---|
| GitHub.copilot / GitHub.copilot-chat | Claude Code, Codex, Cline, Kilo Code, Continue |
| ms-python.vscode-pylance | detachhead.basedpyright |
| ms-vscode.cpptools | llvm-vs-code-extensions.vscode-clangd + vadimcn.vscode-lldb |
| ms-dotnettools.csharp | muhammad-sammy.csharp |
