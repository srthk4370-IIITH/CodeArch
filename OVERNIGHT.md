# Overnight report (2026-12-14)

Everything is committed and pushed to `main` (latest: `998c723`). 593 automated checks pass.

## What changed overnight

**Memory full pauses (root cause fixed)**
- Cause: the Ollama runner keeps its prompt cache in RAM, up to about 8 GB. The model itself was not the problem.
- CodeArch now starts its own lean Ollama on port 11435 and up:
  - 256 MB prompt cache
  - flash attention
  - q8_0 KV cache
- `CODEARCH_OLLAMA_PRIVATE=off` goes back to your own Ollama.
- The memory governor pauses, resumes and unloads with hysteresis.
- The status pill offers three actions: Run anyway, Use a smaller model, Install qwen3:0.6b.
- Measured on m26 with qwen3:1.7b:

  | | Before | After |
  |---|---|---|
  | Functions read per minute | 10.2 | 28 |
  | Pauses | 6 | 0 |
  | Runner memory | 4.4 GB | 1.0 GB |

- The local model now starts 6 s after a repo opens, so the loading scene and the model load don't fight over the GPU.

**Audit fixes (critical to low, about 33 items)**
- `.env` is read only from your own settings, never from the analysed repo.
- Open in editor runs with no shell.
- Every git call goes through `src/git.js` with hardened flags.
- Request bodies are capped at 1 MB.
- Ask requests abort when the tab closes.
- Secrets are masked in prompts and exports.
- Clones download into `.part-*` and are renamed only when complete.
- Storage:
  - Corrupt files are moved aside, not overwritten.
  - Writes from two running copies are locked and merged.
  - Writes retry if they fail.
  - Repo `.codearch` is created only when the first model answer is saved; it holds nothing rebuildable.
- A second tab on a different repo now gets a reload notice instead of mixed data.

**Your two problems**
- **Recent list missing folders:** moved or deleted folders stay listed, flagged, until you remove them.
  - Home has "N moved or deleted, show".
  - Each card has a remove action.
  - Settings has "Clear N moved or deleted".
  - Temp-folder test entries are pruned on start.
  - Your `recent.json` was not edited by hand.
- **Tests and agents writing to the real ~/.codearch:** `src/home.js` now refuses the real folder whenever `CODEARCH_TEST` is set. Every test run and script uses a temp home. The stray `undefined/` folder came from a test bug, which is fixed, and the folder is deleted.

**Onboarding moved to the web**
- The `onboarding/` folder (Python) is deleted.
- The first-run card on home has 4 steps:
  - a hardware recommendation
  - a model picker
  - a health check
  - a key check
- `codearch --setup` opens that card (`?setup=1`).
- `codearch doctor` runs the same health checks in the terminal. Its rows also appear under Settings > Diagnostics.
- On Windows, Ollama can be installed after you click to consent. The installer's signature is checked.

**Final pre-release check (full UI walk, fresh `npm install` of the packed tarball)**
- **Release blocker fixed:** the map was blank after `npm install`. The server looked for cytoscape and dagre in the wrong `node_modules`.
- Smaller fixes:
  - favicon added (it was the only 404)
  - remaining purple removed
  - Settings sheet no longer scrolls sideways
  - Flow rows no longer overlap the toolbar
  - Explorer header stays on one line
  - export file names use your local date instead of UTC
- Checked clean, in dark and light, at 1536x860 and 1920x1080:
  - first run, recent list, Settings and doctor
  - loading scene
  - every view and every map mode
  - Ask the map, tour, Changes panel and exports (no absolute paths)
  - palette and the two-tab notice
- Zero console errors, apart from the expected 409 in a stale second tab.
- Idle CPU is about 0 on every view, and the heap stays flat over 40 view switches.

## Not verified / remaining
- The All functions ring at 1536x860 clips a few outer labels at the top and bottom.
- When the loading scene starts there are 60 to 150 ms long tasks (WebGL setup). It doesn't freeze.
- The home animation uses about 16% CPU in software-rendered Chrome until it stops at 60 s. That is fine on a real GPU.
- A cold first analysis on a heavily loaded machine took minutes. I couldn't measure it cleanly.
- The `hardening` test failed once with a network error and passed on rerun. It may be flaky.
- Tested only with fakes:
  - the real Ollama install flow
  - the 0.6b and 4b model ladder
  - nomic-embed-text
  - cloud prompt cache hit rates (there is no key on this machine)
- **Delete `C:\cafinal` yourself.** It holds the check agent's temp repo copies, and a safety check blocked the agent from removing them.

## What you need to do to publish

1. **npm** (the name `codearch` is free; checked today):
   ```
   npm login
   npm publish
   ```
   `prepublishOnly` runs the full test suite first. The package has 114 files and is 730 KB packed. It includes `.env.example` and no secrets.
   Users then run `npx getcodearch` or `npm i -g getcodearch`.

2. **Screenshots:** done (2026-12-14). Taken from CodeArch reading itself, dark, 1920x1080, local model only, and saved in `site/img/`. README links them with absolute URLs, so they also show on npm.

3. **Website on Cloudflare Pages** (`wrangler.toml` and `site/_redirects` are in the repo):
   ```
   npx wrangler login
   npm run site:deploy
   ```
   - The first deploy creates the Pages project `getcodearch` at `https://getcodearch.pages.dev` (or a suffixed name if that is taken).
   - `/install.ps1` and `/install.sh` on the site redirect to the scripts on main. So `irm https://getcodearch.pages.dev/install.ps1 | iex` works too.
   - Optional: add a custom domain in the Cloudflare dashboard, or connect the GitHub repo in the dashboard so every push to main redeploys (build command empty, output folder `site`).
   - Fix the GitHub repo description: on the repo page, the About gear. It says "A app"; the app shows it on the Understand and Story pages.

4. **Tag the release:**
   ```
   git tag v0.1.0
   git push origin v0.1.0
   ```
   Then create a GitHub Release from the tag.

5. **Optional, a standalone build without Node:** `npm run pack:win` builds `dist/codearch-win-x64.zip`. Attach it to the release. `scripts/install.ps1` and `scripts/install.sh` install from such an archive.

6. **One-line installers** (they point at `main`, so they work as soon as the npm package exists):
   - Windows: `irm https://raw.githubusercontent.com/srthk4370-IIITH/CodeArch/main/install/install.ps1 | iex`
   - macOS/Linux: `curl -fsSL https://raw.githubusercontent.com/srthk4370-IIITH/CodeArch/main/install/install.sh | sh`

Working branch is `overnight-map-ideas`; `main` on GitHub is identical to it.
