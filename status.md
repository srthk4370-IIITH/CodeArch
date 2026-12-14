# Status

**State:** v0.1.0 ready to publish (npm package, install scripts, public website in Website/, MIT). Home opens first; first-run card on home (also `codearch --setup`); Settings sheet saves to ~/.codearch/settings.json and applies live. Four spaces: Understand, Map, Code, Contribute. ~/.codearch holds settings, recent list, rebuildable caches and personal notes; <repo>/.codearch holds only model answers (local or cloud) and saved answers, created on the first one. Local model: Ollama first (a private lean one with a memory governor), else the built-in llama.cpp engine (src/engine.js), set up with one click. 593 automated checks pass. Branch overnight-map-ideas, pushed to main.

## Run
```
node bin/codearch.js doctor                      # health checks, exit 1 on red
node bin/codearch.js                               # home screen: recent repos, open by URL or path
node bin/codearch.js <github-url | owner/repo | path> [--port 4317] [--no-open]
node bin/codearch.js <path> --json graph.json      # headless export
npm test                                           # 593 checks
node scripts/pack.js                               # dist/codearch-<os>-<arch>.zip|tar.gz
.\scripts\install.ps1 -Zip dist\codearch-win-x64.zip  # install a local build (Windows)
npm run test:ai [repo] [--fake] [--full]           # every AI feature end to end, tokens per step
npm run bench:local [repo] [models]                # compare local models on real functions
```
Settings live in ~/.codearch/settings.json and keys in ~/.codearch/.env when installed, the git ignored `.env` in a source checkout (written by the first-run card or the Settings sheet). `CODEARCH_HOME` moves that folder.

## Built
- **Responsive (2026-12-14)**: the app works on phones and tablets (one column, details as a bottom sheet, wrapping header and map toolbar); the website has a footer city of CodeArch files with hover names and smooth native scrolling.
- **Public website (2026-12-14)**: `Website/` is a liquid chrome scroll story: one WebGL2 chrome object made of CodeArch's own 101 files morphs from a molten drop to a ring, call threads, a callers and calls river, a halo around six real screenshots, a lit city (how it works, privacy) and a calm drop for install. Docs (all content, search, anchors, copy) and 404 restyled to match. Static HTML/CSS/JS, no build, no CDN, CSP self only in `_headers`. Not deployed: `npm run site:deploy`. Not in the npm package.
- **Final pre-release pass (2026-12-14)**: a fresh `npm install` of the package now serves the map libraries (they were looked up in the wrong node_modules); favicon, purple removed, Settings sheet no longer scrolls sideways, Flow rows no longer collide with the toolbar, local date in export names.
- **Storage safety (2026-12-14)**: unreadable store files are moved aside and newer ones kept read only; writes retry and merge with another running copy; .codearch is created on the first saved explanation; personal notes live in ~/.codearch/personal; case-insensitive folder identity; search patches changed chunks instead of rebuilding; vectors file is checksummed; browser progress keyed by repo id.
- **Round 9 (2026-12-14)**: embeddings start right after parsing (BM25 at once, vectors in the background, re-embedded when a summary lands); small functions read 3 to 7 per local prompt; hardware model ladder and key-functions-first sweep (setting: read every function); cloud prompt caching with cached tokens in telemetry; first questions answered from the map at analysis time (`src/precomputed.js`); local answers stream with a Go deeper button; lean cached map payload (brotli, ETag, per file detail); saving, hashing and change tracking moved into the analysis worker. Numbers in HANDBOOK.md.
- **Round 7 (2026-12-13)**: ring hover on names only, river pickers, home first, settings sheet, wider Guide, quiet local model pace, test watchdog, npm/installer/site ready. Pushed to GitHub.
- **Round 6 (2026-12-13)**: second-vote cascade with retry and content-keyed caches; hybrid code search and local answers with cites (`src/rag.js`); answer cache (`src/qcache.js`); home code-to-graph visual; blueprint loading without breaks; artistic Understand page. 393 tests pass.
- **Round 4 (2026-12-13)**: code city on home, loading and the repo overview hero (`web/field.js`, `web/overview.js`); river stream hover fixed; Idea flows as a vertical spine.
- **Round 3 (2026-12-13)**: neutral AI text with a sparkle mark, rose for incoming links; ring link hover info and tighter hover; Calls as a river; Parts, drilldown and Flow restyled with curved faint edges under nodes; Story as a scroll narrative with a sticky diagram.
- **Round 2 (2026-12-13)**: Aurora colours (AI is mint-teal, no purple); home and loading run a pointer-reactive code-glyph field (`web/field.js`, horizon removed); ring hover picks the nearest dot, tooltip opens outward, solid highlight lines with moving dots, click a band to zoom into a section with a chip (Only this section, Whole ring, Esc); Ask the map bar and guided Tour on the map (`web/mapx.js`); Links mode is a two-column river (`web/links.js`); Story space with How it works (idea flowchart, hover for files), Idea flows (function flowchart per idea, also in the Ideas detail) and What happens when (call timeline from an entry) (`web/story.js`); Data shapes: structs, classes and types with fields and where they are made, changed and read (`src/shapes.js`, details panel, palette). 353 tests pass.
- **Analysis** (16 languages): file and call graphs, SCC layers, modules (Louvain), impact, tests per file, complexity, churn, hotspots (top tenth near the worst), findings.
- **Split dependencies** (`src/detach.js`): functions that share nothing with their file are detachable; edges go to them; placement cycles told apart from real cycles.
- **Behaviour from code** (`src/behavior.js`): effects, loops, built collections, changes, return shape, errors; summaries never use names or comments.
- **Routing** (`src/triage.js`): Simple / Straightforward / Worth studying by rules, the local model deciding the middle band.
- **Local model** (`src/local.js`): Ollama native API or any OpenAI compatible server; thinking off on the first read and on for the second read of hard functions, context capped, JSON schema, hallucination guard; a queue (what you open first, then every function on GPU or CPU, one liners last; read marks per function and a read ring per file); models offered: qwen3:1.7b (GPU default), qwen3.5:0.8b, qwen3:0.6b (CPU); meaning search on nomic-embed-text when installed. This machine has only qwen3:1.7b. One-shot prompts with callers and callee summaries; explains file links on demand, module links and areas in background.
- **Cloud** (`src/cloud.js`, `src/ai.js`): hard functions in batches on a fast model, upfront only the important ones, the rest on demand; full write-up per function (steps tied to lines with the code shown, the trap, an example, why it matters from the graph); cloud lines replace Qwen's; module explanations and overview; Ask AI with a cached module map and a per-question slice.
- **UI**: four spaces in a floating top bar with tabs under Understand and Contribute; home with recent cards; settings sheet; models pill and panel; search palette; call hover cards; Guide chapters with done marks and Next; Map with Big picture, Files, Calls, Flow, breadcrumbs, area and section drill-down, a key card and image export; Code like VS Code (explorer, outline, tabs, breadcrumbs, CodeLens line, status bar, editor colours); Lessons library and reader; Present cards (walkthrough, slides, listen); Health cards; Contribute page; details panel beside the map and code; light and dark.
- **Learning layer**: links in plain words (how a caller uses each call), 30 concepts with checked links and simpler examples from the repo, AI fallback for other concepts remembered across repos, file reading order and skim list, focus mode, reading hints in code, Learn tab, program Flow view, module drill-down on the map, issue reading plans, change review, run commands, who knows each file.
- **Speed and cost**: instant reopen from saved analysis, per-file parse cache, parallel reads, gzip, slim graph for the browser; parallel cloud batches and module runs; saved answers, question routing to the fast model, token meter, deduplicated and trimmed prompts; hallucination check on cloud answers; instance method calls resolved; body facts and call usage for all languages; exact questions (where, who calls, what does X do) answered from the code map without AI; summaries from earlier sessions restored for unchanged functions without model calls.
- **Algorithms taught** (`src/algorithms.js`, `src/algocatalog.js`): 22 algorithms and patterns found from code shape in any language, with the line that shows each; lessons with steps, cost, checked docs and a checked video; gutter markers; "Show how this function does it" with AI, mapped to lines; AI-found concepts matched to the offline lessons.
- **Advanced concepts** (`src/advanced.js`): 33 practical ideas (search and ranking, clustering, caching, streams, concurrency, parsers, servers, data access, auth, testing) with worked examples, why it matters when you change the code, pitfalls, checked docs and videos; found from code shape, library APIs and imports; "Behind this map" teaches the ideas CodeArch uses itself.
- **Concept catalog** (src/kb, src/kb.js): 942 ideas and 1,645 libraries with checked links; found in each repo from API calls, imports and code words; confirmed per file by the local model (names checked against the code); cloud scan on request (Lessons, Find more with AI). `npm run check:kb` rechecks links.
- **Stack** (`src/deps.js`, `src/facts.js`): libraries from manifests and imports in 13 manifest formats with status (not in a manifest, not imported, used outside imports), versions, names used, docs; settings read from the environment; routes and commands; project files; glossary; files that change together. Library lines from the catalog, the installed package, Qwen, or AI when asked.
- **Contributor tools**: function map (every function, call chains, call path tracing, find on map), what a change to a function reaches, file history and TODOs, paste an error, house style, pull request draft, ask AI about any selected text, a context chip in Ask AI, live local model activity panel, notes and bookmarks, first contribution checklist.
- **Study path**: worth-studying functions in dependency order with progress and Next.
- **Onboarder** (`onboarding/`): local web window served by standard library Python; machine check, Ollama install and model download, key and token verification, full verify with report.

## Verified
- Repos analyzed: ky, express, vite, Flask, Cobra, ripgrep, pflag, this project.
- UI and onboarder screenshotted in headless Chrome, dark and light.
- Routing measured: upfront cloud pass sends 27% (this repo) and 13% (vite) of the code; a question costs about 0.5 to 1.6k cached plus 3 to 5k tokens.
- Onboarder verify pipeline run against a throwaway `.env`: all checks pass.
- Algorithm detection checked on Flask, vite, javascript-algorithms and this repo (no false hits seen after fixes).
- Every AI path run end to end against a stand-in API (`npm run test:ai -- --fake --full`): 10/10.
- Latency measured on vite: reopen 7.7 s to 10 ms, first open 7.7 s to 2.2 s, graph 2.4 MB to 270 KB gzip.

## Not verified
- A real local model (quality, speed, guard rate, easy/hard calls).
- Real cloud calls (fast model batches, explanations, questions) and their cost.
- Authenticated GitHub and real issues.
- Kotlin, Scala, Swift, Zig, Lua, Dart, C++ on real repos.

## Next
Add an API key, run `npm run test:ai` (then `--full`), and send the output; then `PLAN.md` steps 1 to 13 and sends the report, the benchmark output and impressions; then tune from the numbers.

## Setup and home (2026-11-02)
- One command: `npm start`. First run asks preferences in the setup window (Ollama install, local model, keys for OpenAI and/or Anthropic, checks), then opens the home page. Later runs open the app; `npm start -- --setup` asks again.
- OpenAI supported with gpt-5.4-mini / gpt-5.4-nano defaults; Anthropic with Opus / Haiku.
- Home: GitHub link or path, folder picker, recent repos with remove.
- Busy GPU: app asks (Run on CPU, Skip, Use GPU anyway, remember); setup has the same choice. CODEARCH_GPU_BUSY, CODEARCH_LOCAL_DEVICE=cpu.
- Guide page (7 steps), areas and sections, link notes from the local model, OpenAI reasoning fix, new cloud and local prompts. 288 checks.

Browser lab: /lab/ is a standalone page measuring in-browser models (WebGPU), folder access with .codearch writes, and in-browser parsing. Vendored libraries live in web/vendor/web-llm and web/vendor/tree-sitter.

Storage: format 3 (see HANDBOOK, round 8). Measurement: telemetry, /api/diag, diag.html, npm run eval. npm test: 448 pass.
