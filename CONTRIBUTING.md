# Contributing to Kiln

Thanks for helping. Small, focused pull requests are easiest to review. If you plan something bigger, open an issue first so we can agree on the shape.

## Set up

You need Node.js 22 or newer.

Each line is one command, the same in Windows PowerShell and a Linux terminal:

```
git clone https://github.com/Sailoaiengineer/Kiln
cd Kiln
npm install
npm --prefix server install
npm run server       # terminal 1: API and live sync on http://localhost:8787
npm run dev          # terminal 2: the app with hot reload on http://localhost:5173
```

## Tests

| Command | What it checks |
| --- | --- |
| `npm test` | The web app (fast) |
| `npm --prefix server test` | The server. Slow: it compiles and runs real programs, and skips languages you don't have installed |
| `npm run test:desktop` | The desktop app and what its installer leaves out |
| `cargo test --release --manifest-path reelc/Cargo.toml` | The Rust Reel compiler |

Run the tests for the part you changed before you open a pull request.

## Rules of thumb

- **It should feel like VS Code.** Menus, labels, shortcuts and dialogs follow VS Code (Dark Modern). Shortcuts live in `src/shell/vscode-keymap.js`; `node --test src/shell/vscode-keymap.test.js` checks them and prints the VS Code shortcuts Kiln doesn't have yet. `node --test src/shell/menus-audit.test.js` checks the menu bar.
- **Use the colours in `src/style.css`** (the variables at the top), not new hex values.
- **Every button and row works by keyboard** and has hover, focus and disabled states. New icons: add the Lucide name to the list in `src/icons.js`.
- **Code from users is untrusted.** Anything that runs a user's program, opens a terminal or loads an extension must stay inside its sandbox. If you touch `server/modules/run/` or `src/extensions/`, say so in the pull request.
- **Reel has two compilers.** `compiler/compile.js` in the [reel repo](https://github.com/Sailoaiengineer/reel) is the reference, and `reelc/` here is the fast Rust copy. A change to one needs the same change in the other; `HANDOFF.md` lists the steps.
- **No new dependencies** without asking in an issue first.
- Add a test for every bug fix.

## Security problems

Please don't open a public issue for a security problem. Use **Report a vulnerability** on the repository's Security tab, so it can be fixed before it's public. Past findings and fixes are in [docs/SECURITY-REVIEW.md](docs/SECURITY-REVIEW.md).

## Licence

By contributing you agree that your work is released under the [MIT licence](LICENSE).
