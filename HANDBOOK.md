# CodeArch Handbook

Running log of the plan, what was done and next steps. Newest at the bottom.

## 2026-10-31 Session 1

### Reading of the idea (critical pass)
- **Filter real logic files**: agreed. Done by path rules plus content checks (test framework imports, top level `describe/it`, minified line length, `@generated` headers, `.d.ts`, configs). Non logic files are kept visible in the tree but greyed out with their kind.
- **File and function graphs, both**: agreed. Function edges are resolved through imports, namespace imports, re-export chains, class methods, `this.x()` and CommonJS (`module.exports`, `app.x = function`).
- **"A function that uses no file state can be moved" idea**: correct and useful. Implemented as `detachable` (function touches no module level variables). An import edge A to B is flagged *placement only* when every function in A that calls B is detachable and A does have state. This is the "design choice vs logical choice" signal.
- **SCC to DAG**: correct. Tarjan (iterative, no stack overflow), then condensation, then layer = longest path to a sink.
  - **Correction**: cycles and layers must be computed on *runtime* edges only. Type only imports are erased at compile time. On `ky`, counting them produced a fake 16 file cycle; runtime only gives 0 cycles and 6 honest layers.
- **BFS from sources for AI**: changed to *foundations first* (reverse topological). A file is easier to explain after the things it depends on are explained. Entry points come last and get explained in terms of what is below them.
- **Local summarizer**: done without an LLM: signatures, docs (JSDoc / leading comments), exports, module state, call targets, role (entry, hub, foundation, orchestrator). This is the skeleton the AI receives.
- **Tree-sitter**: deferred. For JS/TS the TypeScript compiler parser is more accurate (JSX, TS syntax, decorators) and has no native build step on Windows. Tree-sitter becomes worth it when adding Python/Go/etc. Note: TypeScript 7 (Go port) has no JS API, so the project pins `typescript@5`.

### Architecture
```
bin/codearch.js     CLI: clone or open repo, start server, open browser, or --json export
src/scan.js         walk + classify files
src/parse.js        per file: imports, exports, functions, calls, state, strings
src/resolve.js      specifier -> file (relative, index, .js->.ts, tsconfig paths, workspaces)
src/analyze.js      graphs, SCC, layers, impact, findings, reading order
src/summarize.js    local summaries and AI skeleton text
src/ai.js           Claude agent with tools (read_file, read_function, search, file_links)
src/server.js       HTTP + SSE API, analysis in a worker thread
web/                read only VS Code style UI (vanilla JS + Cytoscape + dagre)
```
Cache: `~/.codearch/repos/<owner-repo>` for clones, `~/.codearch/projects/<name-hash>/` for graph.json and knowledge.md. Nothing is written into the analyzed repo.

### Features added and why (user lens)
| Feature | Who it helps | Why |
|---|---|---|
| Feature search + trace | everyone | The differentiator: type "login" / "retry", it matches file names, function names and *string literals* (routes, UI labels, error messages) and lights up those files plus the code they call. |
| Impact count ("affected by change") | contributors | Reverse transitive dependents. Tells you how risky a change is before you make it. |
| Tests per file | contributors | Which test files import this file. Shows where to add a test. |
| Insights: broken imports, cycles, unused exports, possibly dead functions, untested hubs, placement only couplings, orphans | maintainers, bug hunters | Concrete things worth a PR. |
| Good first files | new contributors, students | Small, low impact files with real functions. |
| Reading path | students | Files grouped by layer, foundations first. |
| Overview without AI | everyone | Structural explanation generated locally, so the app is useful with no API key. AI version replaces it when generated. |
| Mind map, Slides, Listen | students, presenters | Built from knowledge.md headings (or structure). Listen uses browser speech synthesis: free, offline. |
| Ask panel | everyone | Agentic Q&A focused on the selected file or function. |

### Bugs found and fixed
1. `typescript@7` has no JS API: pinned to 5.
2. `require()` bindings were counted as module state, so every CJS function looked stateful: removed import locals from state.
3. `exports = module.exports = fn` chained assignment not detected: handled chains.
4. Express style `app.handle = function () {}` methods were invisible (function edges 1 to 59 on express after fix).
5. `fn.call(...)`, `fn.apply(...)` not counted as calls.
6. Dead function false positives (callbacks passed by reference): now require identifier count of 1 in the whole file.
7. `test-d/` type test dirs treated as logic.
8. Vendor path for cytoscape-dagre wrong, and stream errors crashed the server.
9. Entry point missed when package.json points at build output (`distribution/index.js`): mapped back to source dirs, plus fallback to `src/index` etc.
10. Folder compound boxes made the graph unreadable: removed, layered left to right flow instead. Type only edges hidden by default (toggle).
11. Feature trace lit up almost the whole repo (full transitive closure): now hits plus direct runtime callees only.
12. `import * as ns` marked every export of the target as used, hiding unused exports: now only accessed members count, unless the namespace object escapes (passed around).
13. Overlay (mind map, slides) was translucent and looked cheap: opaque now.
14. Mind map leaves collided on large branches: leaves stack in an outward column.
15. Overview copy said "1 files, layers 5 to 5": pluralization and single layer wording.
16. Windows: cloning repos with deep paths failed (`Filename too long`): clone with `core.longpaths=true`.
17. Vite scale test (1622 files): 234 false "broken imports" were assets (`.svg`, `.png`, `package.json`) and build output (`./dist/...`). Now: exists on disk = asset, build dirs = skipped. Result 0 false positives.
18. `playground/`, `template-*`, `starters`, `sandbox` demo apps were counted as logic (262 entry points on vite). Now classified as example: vite drops to 150 core logic files and 12 entries.

### Tests
`npm test` runs `test/run.js` against `test/fixture` (17 checks): filtering, entry mapping, runtime vs type cycles, CJS cycles, broken imports, named and namespace call edges, detachability, docs, dead code, unused exports, tests per file, CJS exports, impact, layers.

### Performance
vite: ~4 s warm (scan 2 s, parse 1 s). Analysis runs in a worker thread so the UI opens immediately and shows the phase.

### Loop: ideas considered and rejected
- Folder compound boxes in the file graph: tried, unreadable, removed.
- Full transitive closure for feature trace: tried, lit everything, replaced with direct callees.
19. package.json `imports` aliases (`#types/*`, `#dep-types/*` in vite) were listed as external packages. Now resolved through the nearest package.json `imports` map (conditional targets handled); unresolvable ones are treated as internal, never external or broken. Fixture + 2 tests added (19 checks).

## 2026-10-31 Decisions from user
- Multi-language via Tree-sitter, same pipeline. Plan: a language adapter interface (`parseFile -> {imports, exports, functions, calls, state, strings}`) so analyze.js stays language agnostic. JS/TS keeps the TS parser.
- AI: per-component knowledge runs with a token budget, then a short stitching run for the top level.
- Algorithms to design: (1) feature trace ranking: BM25 over identifiers, strings and paths, then score propagation along call edges (personalized PageRank style); (2) component clustering: Louvain/Leiden style modularity on the weighted file graph (imports + call counts), folders as a prior.

## 2026-10-31 Session 2: multi-language

### Design
- `src/lang/treesitter.js`: one generic extractor + small per-language rule objects (node types for functions, containers, calls, state; an `imports()` function; visibility rule). Output has the same shape as the JS parser, so `analyze.js` (graph, SCC, layers, impact, findings) and the UI did not change.
- `src/lang/link.js`: per-language import resolution + call resolution. Calls resolve most precise first: same file, imported names/modules, same package/namespace, and (C, C++, Ruby, Swift only, where includes/requires do not name symbols) a function defined in exactly one file of the repo.
- Languages (15 + JS/TS): Python, Go, Java, Kotlin, Scala, C#, Rust, C, C++, Ruby, PHP, Swift, Zig, Lua, Dart. Elixir skipped (macros everywhere, low payoff).
- Resolution sources: Python dotted module index + relative dots; Go `go.mod` module path to package dir; JVM/C#/PHP fully qualified names from `package`/`namespace` declarations; PHP `composer.json` PSR-4; Rust `mod`/`crate::`/`super::`/`self::` with Cargo roots; C/C++ include paths by directory then suffix; Ruby `require_relative`/`require`; Dart `pubspec.yaml` name; Zig `@import`; Lua dotted require.
- Package-scoped languages (Go, Java, Kotlin, Scala, C#, PHP, Swift) also get edges from type references to same-package / wildcard / namespace files.

### Findings while testing (Flask, Cobra, ripgrep + fixtures)
20. Tree-sitter grammars are wasm; V8's optimizing wasm tier aborted with "Fatal process out of memory: Zone" on this low memory machine. `--liftoff-only` fixes it but only works at process start, so the CLI re-execs itself with it and `npm test` passes it.
21. `config.py` / `config.rs` were filtered as tool configs (rule meant for `vite.config.ts`): now only `x.config.ext` counts.
22. `docs/`/`examples/` rule hit real source (`crates/core/flags/doc/`): now only outside `src|lib|crates|internal|pkg|app`.
23. Go: all files of a package showed as a "cycle". Same-package groups are now marked `package`, not reported as cycles, drawn in layer color with the package name.
24. Rust inline `#[cfg(test)] mod tests` functions showed as dead code: skipped.
25. Python imports inside `if TYPE_CHECKING:` are type only; imports inside functions are dynamic; both were ignored before.
26. Imports that resolve to an existing but filtered file are not "broken".
27. Python `TypeVar`/alias assignments were listed as module state; summaries now list mutable state only.
28. Tarjan re-copied neighbor lists on every step (quadratic on hubs): cached.
29. `benches/`, `fuzz/` classified as example.
30. Code viewer: comment syntax per language (`#`, `--`, `//`) and keywords for all languages.

### Results
- Flask (Python): 24 files, 0 broken, real circular imports reported. Cobra (Go): 14 files, 0 fake cycles. ripgrep (Rust): 86 files, 0 broken. All under 1 s.
- Tests: 44 checks (19 JS/TS + 25 across 9 other languages in `test/langs/`).

## 2026-10-31 Session 3: algorithms, AI budget, contributor tools

### Feature search ranking (`src/rank.js`)
- BM25 over per-file fields with weights: path 3, function names 2.5, exports 2, user facing strings 1.2, docs 1. Tokens split camelCase/snake_case and lightly stemmed (retrying -> retry).
- Multi word queries reward files matching every word.
- Propagation (personalized PageRank style): scores flow 2 hops to callees (x0.45 per hop) and 1 hop to callers (x0.2), discounted by 1/log2(2 + in-degree) so shared utilities (loggers, helpers) do not look like "the feature".
- Output roles: core (strong direct match) and supporting (strongest 8 reached through calls, total >= 0.3).
- Result: "session cookie" on Flask went from 1 file (old substring match needed the exact phrase) to the 3 files that handle sessions plus supporting code. Also used by the AI `search` tool.
- Tuning log: first version labelled almost everything core; then supporting list was 15 long on Flask (big import cycle spreads scores everywhere): fixed with thresholds + cap.

### Modules (`src/cluster.js`)
- Louvain community detection on the undirected file graph. Weights: runtime import 1, type only 0.3, calls +0.5 each (cap 2.5), same folder 0.25 (folders are a prior, not a rule).
- Names: dominant folder; when two modules share it, add the module's most internally connected file (first version used the most imported file and produced names like "is", "constants").
- Misplaced files insight: a file whose own folder mostly went to other modules while >= 60% of its connection weight goes to this module's files in another folder.
- Results: ripgrep crates come out as clean modules (cohesion ~1), vite splits into module-runner, plugins, server, optimizer, node.
- UI: Modules graph view (default for repos > 40 files), module chip on files, module details, mind map and overview use modules. Tiny unlinked modules are counted, not drawn.

### AI per module with a token budget (`src/ai.js`)
- Modules explained foundations first; each run sees short notes of the modules it depends on; result cached per module under `~/.codearch/projects/<repo>/modules/<hash>.md` (hash of file list + sizes), so reruns only pay for changed modules.
- `CODEARCH_BUDGET` (default 600k tokens, cache reads counted at 10%) caps the whole run; checked before each call (soft cap: can exceed by one call). Modules past the budget get a structural summary that says so.
- A final stitch pass writes What it is / Architecture / Key flows / Where to start / Risks.
- Q&A on big repos (skeleton > 120k chars) gets the module list plus a `module_skeleton` tool instead of the whole skeleton: keeps every question cheap.
- Verified offline with a fake client (budget cutoff, caching, assembly). Not verified against the real API (no key).

### Contributor and metrics features
- Complexity per function (approximate cyclomatic: branches, loops, boolean operators; strings/comments stripped), file total and max. Insight: complex functions (>= 15).
- Git churn: commits per file in the last year. Clones now use `--filter=blob:none` (full history, no old file contents: Flask 4.9 MB vs 0.9 MB shallow), so churn works on cloned repos.
- Hotspots: complexity x log(impact) x log(commits). Flask: app.py, cli.py on top.
- My changes pane: uncommitted files + commits since the branch split from origin/HEAD (or main/master); shows affected files (transitive dependents) and tests to run; "Show on graph" highlights them.
- Deep links: `#f=path&fn=name`, `#m=module`, `#q=feature` (replaceState, no history spam).
- Overview download as Markdown.

### Bugs found in this session
31. `$$` in a `String.replace` replacement turns into `$`: broke the UI boot after a patch. Fixed; lesson: use Edit tool or function replacements.
32. `vitest.config.e2e.ts` not classified as config; `__tests_dts__` dirs not test.
33. JS import of a `.d.ts` file reported as broken (`../types/anymatch` in vite).
34. Tree-sitter repos with no commits made the changes endpoint lose its file list.

### Ideas considered, not built yet
- Per module "health" score combining cohesion, cycles, hotspots, test coverage: wait for user feedback on which metrics matter.
- GitHub issues -> code mapping for "good first issue" (needs GitHub API token).
- Ownership from git blame (who to ask): slow on big repos, needs care.

## 2026-10-31 Session 4: UI rebuild, docs for AI, GitHub, .env

### User asks
UI was "very bad": rebuild neat, elegant, colourful with colours that mean something. README and explanatory docs must reach the AI. GitHub token. `.env` for both tokens. User runs the end-to-end test.

### Design decisions
- Opens on an Overview page (what is it, health, modules, start here, issues, docs), not a dense graph. Top level views: Overview, Map, Code.
- Fixed colour meaning: layer ramp teal to indigo = foundation to entry; red = problem; amber = attention; green = healthy/tested; blue = selection; violet = AI. Categorical colours only identify modules.
- One inspector with Details and Ask AI tabs, so chat gets full height. Sidebar tabs: Files, Modules, Insights, Changes, Issues.
- Loading screen with real phases, light and dark themes, keys `/`, `1 2 3`, Esc. Reading path moved into Insights, linked from Start here.

### Backend
- `src/docs.js`: picks README, architecture/design, contributing, agent docs, folder READMEs, docs/. Skips changelogs, licences, conduct, translations; example READMEs rank last. Sent to module runs (near docs + root README), overview (50k chars), Q&A (30k chars). Rule given to the model: docs for intent, code for facts, flag contradictions.
- `src/github.js`: token from env or `gh auth token`, sent as a header, never in the remote URL, on disk or to the browser. Repo metadata plus open issues mapped to likely files with the feature search. Failures cached 5 minutes.
- `src/env.js` + `.env` (git ignored) + `.env.example`. `src/repo.js` handles clones with auth.
- Server rejects non-local Host headers and foreign Origins on POST.

### Bugs found in browser testing
35. Grid row grew with tall panels: status bar overlapped the tree and the graph was laid out off screen (blank Map). Fixed with `grid-template-rows: minmax(0, 1fr)` and `min-height: 0`.
36. README showed raw HTML and `[name]: url` definitions. Markdown now strips layout tags outside code fences and resolves reference links.
37. Issues tab clipped; duplicate good first issue label; suggestion pills dead when AI off; cytoscape deprecation warnings; 0% languages listed.

### Not done
- Opening or switching repos from the browser (home screen). `src/repo.js` has `recent` support ready; the CLI is still the way in.
- Real AI calls and authenticated GitHub: waiting on tokens. Issues UI tested with sample data only.

### Fixes from a second session's UI review (Session 4)
38. Path check used `startsWith(root)`, so a sibling such as `../flask-full` passed when `flask` was open: now compares with root + separator in `/api/file` and the AI `read_file` tool. Verified: sibling 403, inside 200.
39. Killing the launcher left the `--liftoff-only` server running on the port: launcher now uses spawn with IPC, the child exits on disconnect. Verified.
40. `/api/status` ran git on every poll: remote is read once. "Files with tests" card opened the wrong insight. `@overload` names repeated in the Functions list. Selected and highlighted labels stay visible at low zoom. Clear messages for GitHub 401 and 404 (not exercised against GitHub).

## 2026-10-31 Session 5: open from the browser
- `codearch` with no argument starts on a home screen: input for a GitHub URL, owner/repo or folder path, plus Recent (from `~/.codearch/recent.json`, only repos still on disk). The logo returns to it from any repo. `codearch .` opens the current folder.
- Server holds one repo at a time and can swap it (`POST /api/open`), cloning in the background with progress in the loading screen. Errors return to home with the message.
- `/api/open` requires JSON and a same-origin Origin header, since it can read local folders. The Origin check is now exact host and port.
- Verified in Chrome: bad path shows the error, file path rejected, local folder opens, spf13/pflag cloned and opened, Recent row opens a repo, foreign origin 403, non-JSON 415.

## 2026-10-31 Session 6: OpenAI + Anthropic, guided setup
- User choice of provider. `src/providers.js` holds the active provider, clients, model and key checks. `runAgent` picks an Anthropic or OpenAI loop; prompts, tools, budget and module cache are shared. Module cache key now includes provider and model, and Regenerate forces a fresh run.
- No hardcoded OpenAI model: verifying a key lists its chat models, newest first, and suggests the newest full size one. If `.env` has only a key, the same choice is made automatically.
- First start with no key opens a 3 step wizard: provider, key and model, optional GitHub token. "Continue without AI" is allowed. Settings (gear, also on home) reopens it. Keys are verified before saving, written only to `.env` (`src/env.js` `saveEnv`, keeps comments, rejects control characters, mode 600) and never returned to the browser.
- Bug found in browser test: an OpenAI key failure said "Anthropic rejected"; errors now name the provider being checked.
- Verified: 17 new checks in `test/ai.js` use the real OpenAI SDK against a local fake server. Wizard, Ask, Explain, Settings and restart persistence tested in Chrome with that fake server and a temporary env file. Bogus keys get real rejections from Anthropic and GitHub.
- Not verified: a real completion from either provider, a real OpenAI key, a valid GitHub token. Real shell environment variables override `.env` at startup, so a key saved in Settings loses to a different shell variable after restart.

## 2026-10-31 Session 7: repo review and classifier stop
- Read CLAUDE.md, status.md, HANDBOOK.md, README.md, question.md. Test suite: `npm test` passes, 67 checks.
- Scanned for risky code (eval, dynamic exec, spawn, credentials). Only expected uses: `git` and `gh` via `execFileSync`/`spawn` with argument arrays, password inputs in the setup wizard, the regex loop in the UI. No unexpected code found.
- `.env` holds an Anthropic key and a GitHub token. It is git ignored and not tracked (`git check-ignore` confirms). Values were not printed.
- A previous response was stopped by a safety classifier. The content of that response is not in this session, so the trigger could not be identified. Asked the user which output it was.
- User said the stop was about reasoning extraction. Searched src, web, bin, test for thinking, reasoning, chain-of-thought, scratchpad, and think tags. Only hits: a "Thinking" loading label in `web/app.js:1050` (UI text, not model output) and a prompt asking for step by step execution flows in `src/ai.js` (documentation, not reasoning). No code asks a model for or saves its reasoning. The trigger is in the conversation output, not the repo.

## 2026-10-31 UI pass
- Side panel hides on Overview; top bar toggle and labelled Ask AI button open it anywhere (`syncPanel` in `web/app.js`).
- Monochrome logo; health cards without colour stripes; larger hero and spacing; neutral primary button; even sidebar tabs; reduced motion respected.
- Fixed: narrow width layout squeezed by `.no-insp`; multi line `//` headers cut to their last line; Ask AI button style overridden by `.btn`.

## 2026-10-31 Split dependencies, map, flow
- `src/detach.js`: detachable functions (a function plus helpers and values only it uses, touching nothing else in its file, file keeps another function). File edges split to function nodes; SCC on the refined graph; placement cycles reported apart from real cycles (`findings.placementCycles`).
- Measured: this repo 5 of 30 edges placement only; vite 129 of 767, one placement cycle.
- Hover summaries for every file and function mention (tree, lists, code, map).
- Tree: click opens the file (selects on the map); chevron lists functions.
- Map: files in module boxes coloured by module; dashed edges for links through movable functions; "Split helpers" view; functions view centred on one file with neighbours in file boxes.
- "How it works" flow replaces the mind map: modules in flow order, numbered steps, edges labelled with crossing functions, listen, image download.
- Geist and Geist Mono, 14px base.
- Hotspots limited to the top tenth near the worst score; untested no longer marks the tree.

## 2026-10-31 Summaries from code; local model
- `src/behavior.js`: effects, loops, built collections, changed arguments and own object, return shape, thrown messages, early returns, try/catch, awaits, read from function bodies. Name based phrasing removed; comments shown separately.
- `src/local.js`: Ollama native API or any OpenAI compatible server; callee-first order; prompt carries code, static facts and callee summaries; cache by model, code and callee summaries.
- Server: `/api/local?since=n` streams updates; `POST /api/local/start` reruns. UI shows progress and swaps summaries in live.
- Tests: `test/behavior.js`, `test/local.js` (fake server).

## 2026-10-31 Local model choice
- Ladder: qwen2.5-coder:0.5b (0.4 GB), qwen2.5-coder:1.5b (1 GB), qwen3.5:2b (2.7 GB), qwen2.5-coder:3b (1.9 GB).
- Ollama: `think: false`, `num_ctx: 4096`, `keep_alive`. Other servers: `reasoning_effort: none`, `enable_thinking: false`.
- GPU or CPU read from `/api/ps` after a warm up call. GPU: two at a time, 90 line excerpts. CPU: one at a time, 45 lines.
- Comments and blank lines stripped from excerpts.
- `npm run bench:local [repo] [models]`.
- Sources consulted: ICSE 2025 code summarization study, Ericsson ICSME 2024, ASAP ICSE 2024, Code-Craft 2025, Hallu-Eval 2025, ETF 2024, FrugalGPT.

## 2026-10-31 Routing and teaching labels
- `src/triage.js`: rules mark trivial (never reaches a model) and a hard floor (12+ branches, 60+ lines, 3+ kinds of effects, shared state plus effects, recursion, 8+ callees); the middle band goes to the local model, or a rule score without one.
- Local model: one call returns JSON {purpose (20 words), difficulty}, schema constrained, temperature 0. Guard: names not in the code or callees escalate the function to hard and drop the text.
- `src/cloud.js`: hard functions only, callee-first, batches of up to 10 functions or 24k characters, fast model (`CODEARCH_FAST_MODEL`), JSON [{id, purpose, how}], cached, 35% of the run's budget.
- Upfront: only the most important hard functions (6% of functions, at least 25; `CODEARCH_UPFRONT`). Others on demand through "Explain this function" (it plus unexplained hard callees, one request). Measured upfront: this repo 27% of the code in 4 requests, vite 13% in 9.
- Cloud and module prompts receive exact facts and local text labelled "local guess".
- Labels Simple, Straightforward, Worth studying with reasons; Overview "What to study"; Insights group; tree marks; "How it works" note.
- Tests: `test/triage.js`.

## 2026-11-01 Read on demand
- Local pass is a priority queue (`startJob`): focus first (opened file, selected or hovered function, up to three unread callees before it), then a background sweep. Files and modules summarized as their parts finish.
- Background sweep on GPU only; on CPU the model reads what is opened (`CODEARCH_LOCAL_BACKGROUND=on|off`).
- On CPU, switches to qwen2.5-coder:0.5b when installed (unless `CODEARCH_LOCAL_MODEL` pins one).
- Ask AI: cached module map in the system prompt; each question carries its slice (focused file, its imports, search hits) capped at 20k characters; tiny repos keep the whole skeleton. Measured: this repo ~0.5k cached + ~3k per question; vite ~1.6k cached + ~5k.
- Bench runs the production prompt on middle band functions: unusable answers, invented names, hard rate, agreement between models.
- Default: 0.5b on CPU, 1.5b on GPU. Switch CPU machines to 1.5b if 0.5b invents names in more than 1 of 7 answers.

## 2026-11-01 Onboarder
- `python onboarding/onboard.py`: standard library Python serving `onboarding/ui.html` on 127.0.0.1, opened as an Edge or Chrome app window; per-run token on every call; exits when the window closes.
- Steps: Machine (GPU, memory, disk, Node, dependencies, Ollama; install or start Ollama, npm install), Local model (ladder, recommended by hardware, reading mode, download with progress), Cloud AI (provider, key verify, main and fast model, budget, upfront), GitHub (token verify), Verify.
- Verify: writes `.env`, Node and dependencies, `npm test`, a local model answer with placement, `--json` analysis with tier counts, the app end to end on a free port, cloud pings, GitHub, optional benchmark. Report in `onboarding/report-*.txt`, benchmark in `onboarding/bench-*.txt` (git ignored). Then Open CodeArch.
- Checked: pages screenshotted dark and light; verify pipeline run against a throwaway `.env`, all pass; request without token gets 403; real `.env` untouched.

## 2026-11-01 Status before user testing
- 161 checks pass.
- Not run for real yet: local model, cloud calls.
- Test plan and decision table: `PLAN.md`. Current state: `status.md`.
- Next: user runs the onboarder and `PLAN.md` steps 1 to 11; tune from the report and benchmark.

## 2026-11-01 Learning layer for beginner and intermediate contributors
Done:
- Call usage (`src/parse.js` `useOf`): for every call, what the caller does with the result (keeps, returns, passes on, checks, loops over, reads from, puts into text, collects, runs it). Stored per function as `outUse` and per file edge as `uses`. Map edges, link details and function details describe links in plain words from this plus the callee summary.
- Concepts (`src/concepts.js`): catalog of 30 concepts (language features, data structures, algorithms, runtime, web) with a one line explanation and stable links (MDN, javascript.info, Node.js, Python docs, cp-algorithms, Wikipedia, regex101) plus a video search link; all 59 catalog links checked live. Detection from behaviour features (closures, callbacks, destructuring, spread, optional chaining, regex, promises, async, generators, Map/Set lookups, worklists, visited sets, comparator sorts, timers, JSON, abort) and effects. Traversal requires a visited set plus a queue, stack or recursion; memoization requires a shared lookup map. Libraries per file link to npm, PyPI, pkg.go.dev, crates.io or Node.js docs.
- Concepts outside the catalog: "Find the concepts it uses" asks the fast cloud model once per function; answers kept in `~/.codearch/concepts.json` across repositories; links built locally (video and web search).
- File details: reading order (entry functions first, then what each calls in the same file), Skim list (simple functions), concepts, libraries, who knows it (git authors), uses and used by in plain words, tests with the test command, Ask AI how to test it or what the tests check.
- Function details: concepts to know (cards with explanation, links and simpler places in the repo that use the same idea), look-up terms (standard library and package calls with doc links), it calls and called by with usage, Follow the flow, Read it (focused in long files).
- Focus mode in code: the selected function and only what it needs from the same file (its local callees, shared values, imports); the rest folds into clickable bars (gaps under three lines stay visible).
- Reading hints in code: gutter markers for notable syntax (JavaScript and Python) with a one line explanation on hover and a concept or doc on click.
- Learn tab (replaces the Modules tab): all concepts in the repo grouped by area, plus ones learned with AI; a concept shows every place it appears, simplest first.
- Map: Flow mode (what runs, in order, from an entry point, as an unfoldable tree with usage and summaries; simple helpers counted, not shown); module drill-down (double click a module: its files, other modules folded, breadcrumb back); click an edge for link details.
- How it works: each step lists functions to start with and the ideas it relies on; edge labels only for the focused step.
- Issues: offline reading plan (files in order with summaries, matching functions, related files, concepts, tests and the test command), then "Explain it with this plan" sends issue, body and plan to the AI. Issue body now kept from GitHub.
- Changes: "Review my change" sends the diff (branch plus uncommitted, capped) with affected files and tests to the AI.
- Overview: doorways (How it works, Start reading, Open the map), Run it locally (install, run, test, build, check from package.json and lockfile, Python, Go, Rust, Makefile; contributing guide link; copy buttons), Concepts you will meet; Health moved lower for maintainers.
- Owners: `owners()` in `src/metrics.js` from git history (2 years); Insights "Known by one person" for widely used files.
- Triage: short functions using regex, generators or promises are no longer labelled Simple.
- Tests: 174 pass (usage, setup detection, concept detection, concept memory, link usage, triage density).

## 2026-11-01 Study path
- "What to study" is now a path: each worth-studying function comes after the hard functions it calls (ties by file reading order). Progress bar on the Overview, "Mark as understood" and "Next" in function details, ticks in the tree, numbered Study path in Insights. Progress kept per repository in the browser.

## 2026-11-01 Performance, cost, accuracy, latency
Latency:
- Reopen from saved analysis: `src/fingerprint.js` hashes file paths, sizes, modification times, the checked-out commit (read from .git, no git call) and the analyzer's own source. Same fingerprint: the saved graph is served without parsing. Measured reopen: vite 7.7 s to 10 ms, this repo 2.3 s to 19 ms.
- Per-file cache (`src/filecache.js`, `files.json` in the repo's cache dir): classification, parse result and test imports per file, keyed by size and modification time; dropped when the analyzer changes. Only changed files are read and parsed. Same result as a full run (tested on TS and Go). vite: 1.8 s to 0.39 s warm.
- Parallel file reads (`scanAsync`, 8 at a time): vite scan 2.0 s to 0.24 s.
- gzip for API answers over 2 KB and for UI files; vendored libraries cacheable for a day. vite graph 2.4 MB to 270 KB on the wire.
- Graph sent to the browser leaves out fields it never reads (strings, full behaviour facts except API names, memberUses, idCount).
- Cloud function batches run three at a time; a batch waits only for batches holding functions it calls. Module explanations run three at a time; a module waits only for earlier modules it depends on (no waiting on cycles).
Cost:
- Saved answers: a first-turn question asked again about the same place returns the stored answer (no tokens), with "Ask again". Kept in `answers.json` per repo (last 300).
- Question routing: short lookups about the function in view go to the fast model; how/why/explain/review questions stay on the main model (`CODEARCH_ROUTE=off` disables). The answer shows which model wrote it.
- Token meter: every cloud call counted per day in `~/.codearch/usage.json`; status bar shows today's total, tooltip shows in, cached, out and requests.
- Callee summaries listed once per batch instead of once per caller (this repo upfront pass 25.1k to 22.9k tokens).
- Long string literals and very long lines shortened in local and cloud prompts.
- Module explanations: root docs moved into the system prompt (cached across module calls); module docs capped at 8k characters; turn cap 3 to 8 by module size; overview stitch capped at 4 turns.
- Chat history: earlier turns clipped to 2,000 characters each.
- Skeleton: simple functions listed by name; facts of non-hard functions clipped at 160 characters.
Accuracy:
- Cloud answers pass the same hallucination check as the local model: a purpose naming things not in the code is not shown; an invented "how" is dropped (`rejected` count returned).
- Method calls on instances resolve to the class (`const s = new Store(); s.save()` and module level instances): more call edges.
- Tree-sitter languages get body facts: loops and what they iterate, returns with shapes and dict keys, raised and thrown messages, try blocks, awaits, yields, built collections, regex and JSON use.
- Search also ranks by what functions do (local and cloud purposes, how notes); the index rebuilds when new summaries arrive.
- Fixed: `memberUses` held Sets that did not survive caching.
- Tests: 185 pass (cache equality and invalidation, fingerprint, gzip, slim graph, cached reopen, routing, instance calls, cloud guard).

## 2026-11-01 More cost, accuracy and latency
- Questions answered from the code map without AI (`src/lookup.js`): where something is defined, who calls it, what it calls, what imports a file, what a file imports, and "what does X do" from known summaries and facts. Labelled "Answered from the code map, no AI used" with "Ask the AI instead".
- Local model: generic answers ("Handles the data.") and answers under four words are rejected; a small function with no effects (8 lines or fewer, complexity 3 or less) cannot be voted hard, so it never goes to the paid model.
- Call usage for Tree-sitter languages (Python, Go and others): keeps, returns, checks, passes on, loops over, reads from, collects, runs, read from the parent node; Go `expression_list` treated as pass-through. Resolved in `src/lang/link.js` into `outUse`.
- Front end: Google Fonts load without blocking the first paint; vendored map libraries and app.js are deferred. Same for the onboarder page.
- Tests: 190 pass (lookups, generic filter, hard vote ceiling, Python call usage and body facts).
- File headers: the first comment block at the top of a file is the header (after a shebang), not the block nearest the first function; paragraph breaks keep their space (the old pattern swallowed the newline after an empty `//` line); cap raised to 1,000 characters. Python module docstrings become the header.
- Search: the file header is its own field with weight 2 (above function docs). "placement cycle" now finds `src/detach.js` first.
- Tests: 193 pass.
- Summaries kept across sessions (`src/applied.js`, `applied.json` per repo): every local and cloud summary, "how" note and model verdict is stored with a hash of the function's code and put back when the repo opens again, for unchanged functions only, without calling any model. The rule floor still wins over a saved verdict.
- Tests: 195 pass.

## 2026-11-01 Algorithms and concepts taught, AI testing
Plan: teach the algorithms and patterns a repo uses, without AI where the code shape gives them away, with AI where it does not; then test every AI path end to end.
Done:
- Algorithm detection (`src/algorithms.js`): from the shape of the code, never names, any language. Binary search, divide and conquer, dynamic programming, binary heap, union find, shortest paths (relaxation), strongly connected components (Tarjan low link), topological sort (in-degree), repeat until stable, debounce, retry with backoff, LRU cache, string hashing, search ranking (TF-IDF, BM25), state machine, tokenizer, Fisher-Yates shuffle, two pointers, bit manipulation, observer, backtracking, graph traversal. Each hit keeps the line and a short cue ("picks the middle of the range"). Backtracking and divide and conquer count only when the function is recursive. Comments and Python docstrings are ignored; TypeScript and Python union types are not bit operations. Results go into the parse cache.
- Lessons without AI (`src/algocatalog.js`): for each algorithm, what it is, the steps in plain words, what it costs, documentation (cp-algorithms, Wikipedia, MDN, Crafting Interpreters, Refactoring Guru), an animation on VisuAlgo where one exists, and one video checked to exist (Abdul Bari, WilliamFiset, Computerphile, Reducible and others). Recursion, traversal and memoization got steps too. All 95 documentation links checked live.
- UI: concept cards show the steps, the cost, the video, and "line N: cue" for the function in view (click jumps to the line). A green marker in the code gutter shows where an algorithm is; hover names it, click opens the lesson in that function. The concept page lists each place with its line and cue. Learn tab and Overview list algorithms, data structures and patterns first.
- With AI: "Show how this function does it" maps the general steps to the function's own lines (fast model, at most 90 words, "line N" links jump to code, checked for invented names, remembered in `~/.codearch/concepts.json`). Concepts the AI finds are matched to the catalog by name and aliases ("Tarjan's algorithm", "BFS", "event emitter") and then get the full offline lesson.
- Measured: no false hits on Flask; on vite only debounce, observer and traversal where they really are; on this repo Tarjan, Louvain's repeat-until-stable loop, BM25 and the debounced polling; on javascript-algorithms binary search, DP, heap, Fisher-Yates, two pointers, string hashing, bit manipulation, k-means loop.
- AI test script `scripts/test-ai.js` (`npm run test:ai`): drives the running app's API through every AI feature and prints pass or fail, the answers and tokens per step. `--fake` uses a local stand-in for the Anthropic API and an empty home folder (no key, no cost); `--full` adds "Explain with AI".
- Fixed: explaining a function the cloud had already explained sent a new request (1.9k tokens) because its callees' new summaries changed the cache key; it now answers from what is known.
- Cost: short questions routed to the fast model now get a small prompt (instructions plus the slice around the function in view, no docs or repo map): 13.1k to 1.6k tokens per question.
- Tests: 221 pass. Fake AI run 10/10. UI checks in headless Chrome 13/13.
Next:
- User runs `npm run test:ai` with a real key (no key is set in `.env` on this machine yet), reads the printed answers, and sends the output.

## 2026-11-01 Advanced practical concepts
Plan: teach the advanced ideas a contributor meets in real repositories, including the ones CodeArch itself is built on, with lessons deep enough to learn from.
Done:
- 33 advanced concepts (`src/advanced.js`): TF-IDF, BM25, inverted index, tokenizing text, PageRank, cosine similarity, community detection (Louvain), k-means, longest path layering, trie, Bloom filter, content hashing, cache invalidation, limited concurrency, streams and backpressure, server-sent events, compression, rate limiting, abstract syntax trees, tree walking, module resolution, HTTP routing, middleware, schema validation, ORMs, SQL, WebSockets, GraphQL, JWT, password hashing, background job queues, command line interfaces, unit testing, mocking, React hooks. Catalog now 86 concepts.
- Lessons are deeper: a worked example with numbers, the steps, the cost, "when you change code that uses it", and "watch out" pitfalls. Existing algorithm lessons got the same notes (BM25, Tarjan, debounce, memoization, traversal, topological sort and others).
- Detection: code shape and library APIs (27 new detectors, comment free code, any language), plus imported packages (Express, Flask, FastAPI, Zod, Pydantic, Prisma, SQLAlchemy, ws, jsonwebtoken, bcrypt, BullMQ, Celery, click, GraphQL, TypeScript compiler, tree-sitter, React and others). Files with tests get "Unit testing". BM25 also teaches TF-IDF.
- "Behind this map" in Learn: community detection, strongly connected components, layering, BM25, TF-IDF and cache invalidation, shown for every repo since CodeArch uses them to build the map; marked when the repo itself does not use them.
- Concept page lists the files that use a concept when no single function shows it. Learn groups: Behind this map, Algorithms, Data structures, Patterns, Systems, Web, Data, Security, Tooling, Testing, then language and runtime.
- 33 more videos, each checked to exist (StatQuest, Reducible, Fireship, Hussein Nasser, ByteByteGo, Web Dev Simplified, Computerphile and others). 167 documentation links checked; four broken ones replaced.
- False hits fixed before shipping: a time-to-live cache read as rate limiting, a map grouped by any key read as an inverted index, plain async iteration read as streams.
- Tests: 242 pass. UI checks in headless Chrome 11/11.

## 2026-11-02 End to end test path
- Onboarder Verify has a new row, "AI features end to end" (on by default when a cloud provider is chosen): runs `scripts/test-ai.js` on this project with the saved key (explain a function, concepts with AI, "show how this function does it", exact lookup, question, saved answer, fast route) and writes the answers to `onboarding/ai-*.txt` (git ignored).
- Test plan for the user: onboarder first, then the app on this repo, then on unfamiliar repos; steps in `PLAN.md`.

## 2026-11-02 OpenAI, one command setup, folder picker
- `npm run setup` opens the setup window (python onboarding/onboard.py).
- Ollama installs from the window on every platform: winget or the official installer on Windows, Homebrew on macOS, the official script on Linux; then it starts.
- OpenAI defaults: gpt-5.4-mini main, gpt-5.4-nano fast. Model dropdowns show Suggested models first, then all models, for both providers.
- OpenAI reasoning models (gpt-5, o-series) get reasoning_effort low and 2000 extra output tokens so short answers are not cut off.
- Launch opens the app home (no repo). If the app is already running, it reloads .env (POST /api/setup/reload) and opens it.
- App home: "Choose a folder on this computer" opens the system folder dialog (PowerShell on Windows, osascript on macOS, zenity on Linux). Recent repos can be removed from the list.
- Setup takes keys for both Anthropic and OpenAI. Each provider keeps its own key, models and verify message while switching; both keys are saved; the selected provider is the one used. App Settings switches later without a new key.
- One command, `npm start` (or `codearch` after `npm link`): the first run opens the setup window; when it finishes, the same command opens the app home in the browser. Later runs open the app directly. `--setup` asks again. The marker is CODEARCH_PREFS=1, written only by the setup window. Scripted runs (`--no-open`, `--json`) never stop for setup.
- If CodeArch is already running on the port, the command reuses it: reloads .env, opens the given repo or the home page.
- `npm run setup` removed.
- Ollama on Windows: direct download of the official installer (about 1.6 GB) with MB and percent progress, resumable from a .part file; winget dropped (it stalled with a 0 byte download and no output). Installer runs silently per user, then Ollama starts.
- Setup stays open while a download, install or check is running (it closed when a minimized window's heartbeat was slowed, cutting the model pull at 84%). The app window also starts with background throttling off.

## 2026-11-02 Busy GPU guardrail, cloud check models
- src/gpu.js: nvidia-smi load, not counting memory Ollama holds. Busy when other programs leave under 1.6 GB or keep it over 80% loaded while holding over 1.5 GB.
- App: before the local model starts, and every minute while it runs on the GPU, a busy GPU follows CODEARCH_GPU_BUSY (ask, cpu, skip, gpu). Ask shows a card: Run on CPU, Skip for now, Use GPU anyway, Remember my choice (saved to .env). CPU runs use Ollama num_gpu 0 per request (no restart) and read only what is opened. POST /api/local/device.
- Setup: Graphics tile shows the current load; Local model step has "When the GPU is busy" (Ask me, Use the CPU, Skip the local model, Use the GPU anyway); the local check runs on the CPU when busy; the app check answers the app's prompt with Run on CPU.
- Cloud check: when Verify was not pressed, picks the default models from the key and saves them instead of failing.
- Tested live on a busy RTX 4050 (4.6 of 6 GB held by other programs): prompt shown, Run on CPU gave 23 tokens/s, 0 GPU memory, summaries arrive for opened functions.

## 2026-11-02 Local model: better function answers, links and areas
- Function prompt (`fnPrompt` in src/local.js): function name, file, callers ("Called by"), static facts, callee summaries (first sentence), code (30 lines on CPU, 90 on GPU; lines capped at 150 chars). The file's header note is added only when the file has at most two non-trivial functions (otherwise the model copied it). System prompt has one worked example; asks for one 8 to 20 word sentence on the job in the program, no "Takes"/"Returns" openings, no name restating.
- Answer checks (`parseAnswer(raw, name)`): truncated JSON keeps its first whole sentence, long answers keep the first sentence, syntax tours ("Takes a string and returns...") and answers that only restate the name are rejected (static facts stay).
- File and module prompts: one example each, header note on files, lists capped; answers tidied to one or two sentences.
- Measured on 14 functions of this repo with qwen2.5-coder:1.5b on CPU: before 4 accurate, 6 partly right or long syntax tours, 4 failed (3 cut off mid answer); after 9 accurate, 1 vague, 2 wrong, 2 rejected (static facts shown). Median answer time 5.3s to 3.3s.
- New local job kinds: `link` (id `a>b`, why file A uses file B, on demand through focus id `link:a>b`), `mlink` (id `3>5`, module dependency, background after modules), `area` (id = area id, background after module links). focus also takes `mlink:` and `area:` ids so CPU runs can explain them when opened. Focus after the pass ended is still served.
- Stored on the graph: `graph.linkNotes`, `graph.moduleLinkNotes`, `area.llm`; kept in applied.json with a structure signature, restored on reopen, dropped when the link or parts change. Prompts are cached in local-summaries.json.
- Tests: test/local-links.js (16 checks).

## 2026-11-02 Overhaul: guide, sections, better explanations
- OpenAI: reasoning_effort per model (gpt-5.1+ "none", always "none" with tools; gpt-5 "minimal"; o-series "low"), automatic retry without it on a 400. Fixes "Function tools with reasoning_effort are not supported".
- Guide replaces the Overview: numbered steps (What it is, How it is organized, How it works, Run it, Read the code in order, Ideas you will meet, Contribute) with a step rail. Explain with AI runs from the guide, shows progress and errors there, and fills the steps from the AI write-up.
- Areas (outer) group sections (inner); sections over 14 files split into parts (src/cluster.js). Map "Sections" view draws areas as outer boxes. Area details panel.
- Local model: rewritten function, file and module prompts with one worked example and caller context (accurate summaries 4 to 9 of 14 on CPU); explains file links, section links and areas (kinds link, mlink, area; focus ids link:, mlink:, area:), saved in applied.json.
- Cloud: newcomer prompts, exact guide sections, areas fed to the overview, overview tool calls capped, labeled fallbacks with the real error, last turn always answers. Explain this function: What it does, numbered steps with clickable line references, Why it matters here.
- UI: Overview renamed Guide, Modules renamed Sections, Layers view removed from the bar, slides, listen and walkthrough moved into a More menu; link hover and link details show the local model's sentence.
- Real run on this repo: Explain with AI completed with gpt-5.4-mini and nano, no fallbacks, about 216k input (62k cached) and 5k output tokens. 288 checks pass.

## 2026-11-02 UI rebuilt as a study app; cut summaries fixed
Plan: guide the learner through the repository one step at a time, keep every feature visible in one place, and make reading code feel like an editor they already know.
Design rules applied: one clear next action per screen (progress bar and Continue), chapters with done marks (progress pulls people forward), only what is needed now with details on demand, familiar layouts (VS Code for code), colour with one meaning each (blue = selection and next step, violet = AI only, section colours = structure, red/amber/green = health only), a fixed heading scale (page 30, chapter 23, section 17, body 15).
- Layout: left navigation with seven pages, always visible: Guide, Map, Code, Lessons, Present, plus Health and Contribute for contributors. Counts beside each, and a progress ring with Continue at the bottom. Keys 1 to 7 switch pages. The details panel opens beside Map and Code, and on any page when something is picked; it has a close button.
- Guide: chapters as cards (What it is, How it is organized, How it works, Run it, Read the code in order, Ideas you will meet, Make your first change). Each has Mark as done and Next. The rail shows done chapters with a check. The hero shows the current chapter and Continue. AI text is marked "Written by AI from the code". How it works has Watch the walkthrough, Present as slides and Listen buttons. Areas have Open on map.
- Map: breadcrumbs (Whole repo › area › section). Double click an area to open it, with other areas folded; double click a section for its files. With 16 sections or fewer, each box carries a one line summary. The key card says what each colour, line and shape means for the current view and can be folded. Save as image. Mode names: Big picture, Files, Calls, Flow.
- Code: VS Code layout and colours (Dark Modern and Light Modern tokens, scoped to the Code page). Explorer with chevrons, language badges and indent guides; Outline of the open file's functions; tabs; breadcrumbs (folder › file › function); a CodeLens line above each function (difficulty, callers, summary); an "About this file" strip; a status bar (language, lines, functions, section, users, tests). Syntax colours split flow keywords, declarations, types and calls. With nothing open, it suggests where to start reading.
- Lessons page: only the ideas this repository uses, with filters by kind and "Mentioned by AI". A full lesson reader with Mark as learned, See the simplest example and Ask AI. The ideas CodeArch itself uses to draw the map now sit folded at the bottom ("How CodeArch drew this map") instead of first. That made Learn look like CodeArch's own concepts in every repo.
- Present page: Walkthrough, Slides and Listen as cards (no longer hidden in a menu), plus full write-up, Markdown download and map image.
- Health page: findings as cards with a one line meaning each, problems first.
- Contribute page: good first files, before you change code, your change (affected files, tests, Review my change), issues.
- Ask AI: an answer that names files gets "Show N files on the map" and "Open file". Ideas named in the AI explanation or answers are badged on the Lessons page.
- Cut summaries fixed: the local model had 70 to 110 tokens and the cleanup cut answers at 30 or 45 words with "...". Budgets raised (functions 160, files 180, sections 140, links 120, areas 160). Answers keep whole sentences only, and an unfinished last sentence is dropped. Cache keys were bumped and saved cut answers are dropped on load, so they are written again. Line clamps were removed from the UI summaries.
- Tests: 290 pass (new: whole sentence handling, dropping cut saved answers). All pages checked in headless Chrome: no script errors, drill-down, outline, lenses, lessons, health, contribute, present, theme, search.
Next: nicer area names when everything sits under one folder, area names from the AI write-up, a real run with the local model on another repository.

## 2026-11-02 Concept catalog and concept detection
Plan: Lessons shows the ideas and libraries the open repository really uses, found from a large stored catalog. Static matching runs always, the local model checks files automatically, and the cloud model scans only when asked.
- Catalog (src/kb/*.json): 942 ideas after merging (algorithms, data structures, math, design patterns, architecture, concurrency, systems, networking, compilers, distributed systems, web, frontend, databases, data, machine learning, security, testing, tooling, DevOps, graphics, language and runtime) and 1,645 libraries (npm and Node built-ins, PyPI and the Python standard library, Go, crates, Maven, NuGet, gems, Composer, Swift, pub, C and C++, Hex, Lua). Each entry has a plain one sentence explanation, aliases, code words, optional API patterns and imports, and links. Built by five parallel agents and loaded by src/kb.js.
- Links: scripts/check-kb.js (`npm run check:kb`) fetched all 2,756 links; 10 were dead and are listed in src/kb/dead-links.json, which the loader skips. Every lesson also gets a video search link.
- Duplicates: entries for one idea point at one lesson (dfs and bfs to traversal, dijkstra to shortest-path, async-await to async), by name match and a short manual list.
- Static detection (at parse, cached): distinctive API calls with their line (checked by a literal before the regex), imports matched to libraries (exact name, scoped name, first segment, longest package prefix for Go, Java, C#, Rust, C++), and candidate ideas from code words. Detectors that fire on ordinary code (new RegExp, child_process, innerHTML) are disabled; standard library imports point to docs but do not add ideas.
- Local model (kind `conc`, id `conc:<file>`): for the two to four most important functions of a file, Qwen names the techniques in its own words; names are matched to the catalog and kept only when the function's code contains that idea's own words. Tried first: asking it to pick from a list (answered none for everything, then yes for everything); naming plus the code check works. Runs in the background on a GPU after areas; on a CPU for the 25 most used files when Lessons opens and for each opened file. Saved in applied.json with a hash of the file.
- Cloud scan (POST /api/concepts/scan, "Find more with AI" on Lessons): one fast model request with sections, file summaries, libraries, what was found and catalog candidates; returns catalog ids with files and a sentence on how this repo uses each, plus new ideas explained once and remembered. Saved per code state, restored free on reopen. Live run on this repo with gpt-5.4-nano: 24 ideas (BM25 ranking, Louvain community detection, inverted index, AST, memoization, pipes and filters...).
- Lessons page: sources shown per idea (found in code, checked locally, named by AI), filters (Libraries, Checked locally, From AI, by kind), a library reader (what it is, docs, ideas it brings, files that import it), "In this repository" note from the AI scan, a progress line while the local model checks.
- Tests: test/kb.js (7 checks). 297 pass.

## 2026-11-03 Breakdown page, ask about a selection, Qwen activity, contributor tools
- Fixed: Guide chapters from the AI write-up showed only the first line of each section (the section pattern stopped at the first line end), so "How it is organized", "How it works" and "Where to start" talked about one file. Now the whole section shows.
- Guide chapter 2: each section card lists its files with a one line summary; a click opens the file's details.
- Breakdown page (second in the navigation): the project, then goals (areas), use cases (sections), files and functions, each with its explanation and who wrote it (AI, Qwen, or facts read from the code). Expand and collapse, expand all, filter by name or by what it does, Read, Open, Ask AI and Note on every line, Ask Qwen on files without a model explanation, a live "Qwen is reading" marker, and the share of functions explained.
- Ask about a selection: selecting text anywhere (code with its line numbers, guide, breakdown, lessons, details, AI answers) shows Explain this, Ask AI about it, and Add a note.
- Ask AI context: a chip shows what the question is about (a function, a file, a use case, a goal, or the selected text); × removes it and asks about the whole project. Questions about a selection quote it in the chat.
- Local model activity: the status bar button opens a panel with the model, device, speed, what it is reading now, progress, what was asked for, the last answers it wrote (clickable), and "Read this file next". /api/local now returns `now` and `queued`.
- Notes and bookmarks: on any file or function (details, breakdown) and on selected text, kept per repository in the browser, listed on Contribute.
- Contribute: a first contribution checklist built from the repository (fork, install, run, test commands, branch, change and check what it affects, commit, pull request, contributing guide), ticked per repository.
- Checked in headless Chrome on Question-1 and this repository; 297 tests pass.

## 2026-11-03 Function map and contributor tools
- Map "Functions" view (new): every function inside its file inside its section, calls as arrows (calls between files stronger than calls inside a file). Amber border: worth studying; green border: where a run starts; dotted: simple. Small functions that call nothing and are called by nothing stay hidden ("Simple functions" shows them); one section alone from the menu or by double clicking it; capped at 650 functions, the important ones first. Picking a function lights up who calls it (violet) and what it calls (blue), four steps each way. Shift click a second function, or "Trace a call path" in its details, to light up the shortest chain of calls between them (green) with each step listed; Ask AI can walk through it. The former Calls view is "Around a file".
- Find on the map: a search box on every map view; matches glow and come into view, Enter moves to the next.
- Function details: "If you change it" (direct callers, every function that reaches it, files affected, tests to run with the test command, a risk label), "Show on the function map", and the call path finder.
- File details: TODO and FIXME notes in the file, how it is written (indent, quotes, semicolons), and its recent git commits (GET /api/history).
- Contribute: "Got an error?" (paste an error or stack trace; Python, Node and file:line frames are matched to repository files and functions; Ask AI explains it), "Match the house style" (indent, quotes, semicolons, function naming, lint and format tools found, lint commands), "Small tasks left in the code" (every TODO and FIXME), and "Draft my pull request" from the diff in Your change.
- src/style.js reads TODO notes and file style at parse time (cached with the parse).
- Checked in headless Chrome on this repository; 297 tests pass.

## 2026-11-03 Stack page, every library without AI, concepts from static plus AI
Plan: show a newcomer what the project is built with and how it is set up (libraries, settings, ways in, project files, its own words), all found from its files; find concepts by joining static evidence with the local model and the cloud model.
- Libraries (src/deps.js, no AI): manifests read (package.json, requirements*.txt, pyproject.toml incl. Poetry and dependency groups, Pipfile, setup.py, setup.cfg, environment.yml, go.mod, Cargo.toml, Gemfile, composer.json, pom.xml, Gradle, .csproj, pubspec.yaml) and joined with every import. Each library: version, dev or runtime, manifest, files and lines that import it, names the code takes from it, docs and package page, ideas it brings. Language built-ins told apart (Node, Python, Go, Rust, Java, .NET, Ruby, C and C++ headers); local modules, workspace names and path aliases skipped. Import names mapped to install names (sklearn to scikit-learn, yaml to PyYAML, cv2, PIL, bs4 and more). Flags: "Not in any manifest" (imported, a fresh install fails), "Not imported" (listed, nothing imports it), "Used outside imports" (named in a package.json script, a page, a config file or a served path). Descriptions from the catalog, else from the installed package (node_modules package.json, virtual environment METADATA), whose keywords also map to catalog ideas.
- Library descriptions with AI: the local model writes one sentence for libraries nothing describes (job kind `lib`, background and when Stack opens); "Explain with AI" (POST /api/deps/describe) writes what each library is, what this repository uses it for, and the ideas it brings (joined to Lessons, source AI); cached per repository and remembered across repositories (~/.codearch/libraries.json).
- Concepts, static plus AI: the catalog's words give "possibly used" ideas (graph.possible) with the lines behind them (GET /api/concepts/evidence). The local model checks each (job kind `check`): it is not told the idea, it names the techniques in the functions holding those words, and the idea counts only when a name maps back to it and the function carries its words. A yes or no question was tried first and said yes to all 12 candidates; the naming check said yes to none of the wrong ones. Cloud scan now also gets these lines. Results saved in applied.json.
- Settings it reads: environment variables from 17 patterns across languages, where each is read, whether .env.example or a doc mentions it, an example value (never for secrets, never from the real .env), kind (secret, address, port, path, limit, mode, logging, system), and the copy command for the example file.
- Ways in: web routes (Express style, Flask and FastAPI decorators, Django paths, Spring mappings, Go net/http and Gin, Rails, Laravel, plain `path === '/x'` servers), commands and options (commander, yargs, argparse, click, typer, cobra), package binaries; each with its handler function. Lines that are comments or strings do not count.
- Project files: 45 kinds of config and tooling files, each with what it controls.
- Words: the repository's own vocabulary from names it declares (not API names), with the files, the names using each word and what defines it.
- Files that change together (git history, two years): per file in its details, and a Health group for pairs with no import between them.
- Stack page (new, after Lessons): Libraries (filters: runtime, development, needs a look, built in; grouped by ecosystem), Settings, Ways in, Project files, Words. File details link each library into Stack and list settings, ways in and files that change with it. Guide "Run it" links to the settings and the stack. Health adds "Libraries no manifest lists". Lessons adds "Possibly used" with the evidence lines, Check with Qwen and Ask AI.
- Tests: test/deps.js (11 checks). 308 pass. Checked in headless Chrome on this repository and on a three ecosystem fixture.

## 2026-11-03 Richer AI write-ups at the same cost, AI over Qwen, Qwen reads everything on its own
Plan: make "Explain this function" and the library "Explain with AI" say more without more tokens; let the cloud answer take the place of Qwen's line; have Qwen read every file and function by itself and show how much is left.
- Explain this function: the model is asked only for what reading the code tells (what, 2 to 6 steps each tied to lines as {l, t}, the trap to watch for, one worked example). Why it matters is built from the graph (callers, files a change reaches, shared state, tests) at no token cost. Input trimmed: no repository path, callee notes cut to their first sentence, callers capped at 6 with base names, shorter instructions. Each step shows the code it covers under it (filled from the file in the browser). Cache key one2.
- Explain with AI on Stack: libraries the catalog or installed package already describe are not described again; the words saved buy a short gloss for up to 5 names the code imports from each library, shown beside the names. Input lines shortened. Cache key libs2.
- AI over Qwen: a cloud answer (batch or full write-up, and callees explained on the way) replaces Qwen's line; Qwen's line is kept (llmLocal) and wins only when the cloud line just restates the function name. Qwen never overwrites a cloud line, in memory or in applied.json. A function explained only by the batch pass can still get the full write-up ("Explain in full"); "Explain this function" is offered on every non trivial function.
- Qwen reads everything: the background sweep runs on a CPU too (one request at a time); CODEARCH_LOCAL_BACKGROUND=off reads only what is opened. A busy GPU now moves Qwen to the CPU without asking (CODEARCH_GPU_BUSY=ask brings the question back). One line functions are read last, after notes and concepts. Every function gets a read mark (local or cloud), saved in applied.json.
- Read coverage: a ring beside each file in the explorer fills as its functions are read (quiet when full); file details show "N of M functions read, K by AI" with a bar; the function's line carries its source (Qwen or AI) or "Not read yet"; unread functions are dimmed in the outline.
- Tests: write-up shape and trimmed context, one liners read last, every function marked read, CPU sweep by default, a local line never replacing a saved cloud line. 312 pass. Checked in headless Chrome with a stand-in local model on this repository: 44 of 44 files and every function read, all pages render.

## 2026-11-03 Qwen second read, cost on AI buttons, command palette, since your last visit, search by meaning, big repositories
Plan (agreed in the brainstorm): second local read of hard functions, token estimates on AI buttons, a command palette, what changed since the last visit, offline search by meaning, and polish (visual, big repositories, first run speed). Local models benchmarked in parallel to pick two small ones (space counts).
- Qwen second read: after every function, note and one liner is read, each hard function is read again with its file's line, its callers' lines and a longer code window; it gets a better purpose (same checks) and "how it works" (2 or 3 sentences, saved as howLocal, shown in a green block when the cloud has not explained it). Never replaces a cloud line.
- Cost on AI buttons: GET /api/estimate (kind fn: built from the real request; kind libs); "Explain this function", "Explain with AI" on Stack and Ask AI show about how many tokens they will use, or "saved" when the answer is kept. Hidden without an AI key.
- Command palette: the top search (Ctrl K or /) lists actions for what is open (explain, ask, read its code, next to study, theme) and every page before anything is typed; typing finds functions (all of them, letters in order allowed), files, ideas, libraries, settings, ways in, modules, pages and actions, plus the feature trace and matches by meaning.
- Since your last visit (src/visits.js): a snapshot per repository (file and function code hashes, libraries, git HEAD; unchanged files reused by size and time). When the code changed, the Guide shows a card (when, commits with authors, new and changed functions with their lines, files, libraries added or removed, Ask AI what changed) until "Mark as seen" (POST /api/changes/seen); the explorer marks files A or M; Qwen reads the changed functions first.
- Search by meaning (src/meaning.js): function names and their lines embedded by a local embedding model (Ollama /api/embed or /v1/embeddings, model prefixes for nomic, embeddinggemma, mxbai, arctic), saved per repository by text so only changed lines are embedded again; built after the Qwen pass; GET /api/meaning; shown in the palette as "By meaning". Embedding models are kept out of the chat model choice.
- Big repositories: first parse spread over worker threads (src/parseone.js, src/parseworker.js; same records as one thread, checked on this repository and a 1,880 source file repository: about twice as fast under load); the loading screen shows how many files are parsed.
- Polish: layout checked at 1440, 1000 and 390 wide on every page; the map toolbar wraps on phones; cost estimates fill even when the panel is redrawn meanwhile.
- Tests: second read, estimate before and after, visits, meaning (best match, vectors reused, only a changed line embedded). 319 pass.
- Second read with reasoning: models that can reason (Ollama capability "thinking") reason before answering on the second read of hard functions only (chat option think: token room +1024, context 8192, reasoning never shown); an answer lost to the reasoning is asked again without it. CODEARCH_LOCAL_THINK=off turns it off; on non Ollama servers CODEARCH_LOCAL_THINK=on turns it on. The first pass stays without reasoning for speed. 320 tests pass.

## Local model choice (2026-11-03)
- Benchmarked 14 chat and 4 embedding models on this repo (scripts/bench-models.js, scripts/bench-results.md): purpose, difficulty, concepts, checks, tool choice, reasoning, libraries, notes, second read with thinking, speed, size.
- Offered: qwen3:1.7b (best, GPU default, quality 87.9 with thinking on the second read), qwen3.5:0.8b (middle, 76.7), qwen3:0.6b (small, CPU default). Meaning search: nomic-embed-text.
- LADDER in src/local.js now these three; on a CPU the job switches to qwen3:0.6b when installed and no model is set. EMBED_LADDER prefers nomic-embed-text.
- All other benchmarked models removed from Ollama. README, .env.example and tests updated.
- Onboarding (onboarding/onboard.py, ui.html) offers the three models, recommends qwen3:1.7b with a GPU of 2 GB or more, else qwen3:0.6b, and always pulls nomic-embed-text.
- qwen3:0.6b difficulty answers ignored (it calls nearly everything hard); the static tier stays, so hard-function counts and cloud escalation do not inflate.
- Second read fallback keeps the 8192 context so Ollama does not reload the model between the two tries.
- Narrowed to one model: qwen3:1.7b only. qwen3.5:0.8b, qwen3:0.6b and nomic-embed-text removed from Ollama. LADDER, CPU switch and the 0.6b difficulty guard removed from src/local.js; onboarding offers only qwen3:1.7b and pulls no embedding model. Meaning search stays off until an embedding model is installed.
- Onboarding and the app ladder offer all three again (qwen3:1.7b, qwen3.5:0.8b, qwen3:0.6b, plus nomic-embed-text); this machine keeps only qwen3:1.7b installed, which the app picks.

## 2026-12-13 Calmer shell, a map that steps in, models you can see, calls explained where they happen
Plan (agreed with the user through questions): restructure the UI so it never overwhelms (four spaces in a floating top bar like the reference site, tabs under it), a new home page, settings for models and keys inside the app, a map that stays readable on big repositories, a visible record of what each model has read, and a hover card that explains a call in the code with a model cascade (static, then the local model, then the cloud on request). No new features this round; existing ones related to each other better. Next round: new features.
- Shell (web/index.html, web/shell.js, style.css): the left navigation and the status bar are gone. A floating pill in the top bar holds Understand, Map, Code and Contribute (keys 1 to 4). Understand has tabs Guide, Breakdown, Stack, Lessons, Present; Contribute has Start here, Issues (with GitHub), Your change, Health. Map, Code, Lessons and the details panel sit in framed panels. Mono eyebrow chips, larger headings, a quiet glow behind pages.
- Home: one headline, one field for a GitHub link, owner/repo or folder path (folder picker inside the field), recent repositories as cards with where they live, when they were opened and how far the guide got.
- Settings sheet (replaces the first-run wizard; Python onboarder stays optional): cloud provider with key verify and model choice; local model status found live, model picked from what is installed (a missing one is marked), read everything or only what is opened, GPU or CPU, what to do when the GPU is busy, server address; GitHub token. Saving local settings restarts the reading pass without a reload. API: POST /api/setup/local (detect), /api/setup/save accepts local.
- Models pill and panel: the pill says Reading N%, Reading links, All read, Local off or Stopped; the panel shows functions read, file links explained, calls explained, what is being read now, cloud model and tokens today, what was just written, Try again and Settings.
- Local model resilience: a configured model that is not installed falls back to an installed one and says so (this machine had qwen2.5-coder:1.5b configured and only qwen3:1.7b installed, so the local model never ran); a slow first load is tried twice and fails with a readable message.
- Map: modes are Parts, Calls, Flow, All files, All functions. Parts steps in on a click (area, then section, then its files); areas show only when they group several sections; two sections that use each other share one line with two heads; densely linked parts lay out on a circle; inside a section, helpers most of it imports are drawn apart (double border) with their lines left out, and links to other sections keep only the strongest two each. Calls is new: one function in the middle, callers left, calls right, two steps each way, only tree lines so the columns stay clean; the details panel follows the centre; click recentres, double click reads it. Every box carries a ring that fills as a model reads it (green local, violet cloud); a link or call not yet explained is dashed while a local model runs. The canvas never zooms past 1.2 on small graphs and fits again when shown after being drawn hidden.
- Local model reads more: every file link is now explained in the background sweep (most used targets first), not only on hover; new note kind call:caller>callee (src/local.js callPrompt, CALL_SYSTEM) says why a function calls another at that place, from both summaries and the lines of the call; saved per repository with a signature (src/applied.js) and restored on reopen. Picking a function queues its calls; the Calls view queues its lines.
- Code: a file brief above the code (what it does with its source, the 2 or 3 functions to read first, the next file in reading order, how much is read; folds to one line), Calls and Ask AI beside it. Each function's lens line adds Calls map and Explain. Calls to functions in the repository are underlined; hovering one opens a card: what it does, why it is called here (local note, or the local model reading it now, or the static use), how it works when known, and Go to it, Calls map, Explain fully with its token cost.
- Search: a centred palette (Ctrl K, / or the Search pill) over the page.
- Fixes: contribute page crashed on a removed element; legend used a value before it was set; first-run setup no longer blocks the app.
- Tests: background link sweep, call prompt content, call note on focus and its persistence. 323 pass. Checked in Chrome on m26-cp-iot-broke-us with qwen3:1.7b on the GPU (95 tokens/s): every space, home, settings, models panel, Parts, a section, Calls, the call card, light and dark.
- Next: user review of the map and shell; then the feature round (from the same questions: goal first flows, more cascade on links, map labels from the local model by default).

## 2026-12-13 Overnight: map rethink, ideas, Ollama lifecycle, .codearch, website groundwork, UI upgrade
Plan (agreed with the user, work alone overnight on branch overnight-map-ideas, commit per milestone, no push):
1. Map: All files and All functions redrawn as a ring (sections around a circle, lines bundled through the middle, quiet until hover, direction shown, entry, foundations, risk and read state kept). New Links view: one file in the middle, what uses it left, what it uses right, names on lines, model reason on hover, panel list grouped by section with every function use; opened from map, code and search.
2. Ideas: new tab in Understand. Ideas found from call clusters, shared name words, docs and co-change; named from code words, rewritten by the local model; each with what it does, where it starts, flow, concepts, files and functions on the map, study path (10 shown, full list kept). Present moves into a Share menu.
3. Ollama: started when installed and not running; on exit the model is unloaded and Ollama stopped only when CodeArch started it.
4. .codearch/ folder in the opened repository holding everything worth keeping, in plain documented JSON.
5. Website groundwork (ongoing): analysis, storage and a local model in the browser; small and bigger model compared.
6. UI upgrade inspired by tryfarsight.space: boot sequence with real progress, animated landing, glass panels over a living canvas, dynamic map, detail pass.
7. Feature list for the next round.
Work split: Opus orchestrates and reviews; Sonnet agents build the ring map, Links view, Ideas, Ollama and .codearch; Haiku researches browser feasibility.
- Done (map): All files and All functions draw as a ring (web/ring.js): sections are coloured bands with their names written along them, files (or functions inside thin file arcs) sit on the circle in section order, entry sections at the top and foundations at the bottom; lines are bundled curves through the middle (faint layer on canvas, gradient from source to target); dot size is how widely used, green ring where it starts, amber or red for complex or broken, inner fill for what a model has read, red lines for cycles. Hover lights what it uses (blue) and what uses it (violet) with dashes flowing toward the target; click pins, double click opens, a band click opens the section. File names show when they fit and hide when too dense; the ring fills the panel either way. Zoom, fit, image export and find on the map work on the ring.
- Done (map): Links view (web/links.js): the picked file in the middle, users left, what it uses right, imported names near the far file, dashed until the local model explains the link, its reason on hover; more than 18 on a side fold into one node per section. The details panel lists Used by and Uses grouped by section, each row opening into every function call between the two files. Opened from the map toolbar, See all links in the details, Links in the Code file brief, and the search palette.
- Done (ideas): src/ideas.js finds ideas by Louvain on the call graph (calls into widely used helpers weigh less, rare shared words add weak links), splits giant groups, lets a function join a second idea, names each from its most distinctive code words (README headings count more), picks where it starts, a flow (the start's own calls in order, helpers everyone calls left out), a reading order, files, related files from git co-change and concepts. The local model renames each idea and writes one line (note kind idea, saved with a signature); ideas are read before file links and first when the Ideas tab opens. web/ideas.js: Ideas tab after Guide with cards and a detail page (where it starts, how it flows, study path of 10 with Show all, files, Show on map). Present moved into a Share menu.
- Done (Ollama): src/ollama.js starts `ollama serve` when Ollama is installed and not answering, records that CodeArch started it, unloads the model on exit and stops Ollama only when CodeArch started it; settings show "started by CodeArch" or "not installed". CODEARCH_OLLAMA_MANAGE=off turns it off.
- Done (.codearch): src/store.js keeps per repository memory in <repo>/.codearch (manifest.json, README.md, progress.json, applied.json, model summaries, answers, visits), plain JSON, migrated once from ~/.codearch/projects; falls back there when the repository is not writable. Guide, lessons, study marks, notes and checks sync to progress.json through /api/progress; rebuildable caches stay in ~/.codearch/projects.
- Done (laptop load): background reading waits while free memory is under 8 percent (resumes above 12) or, on a GPU, while the processor is over 90 percent busy; the models pill says Paused, memory full or Paused, laptop busy. What a person asks for is never held. CODEARCH_EASE=off turns it off.
- Done (distribution groundwork): package.json lists the published files and a clear description; settings move to ~/.codearch/.env when CodeArch runs from an install rather than a checkout. scripts/pack.js builds dist/codearch-<os>-<arch> (the official signed Node binary, the app, its dependencies, a codearch launcher) as a zip or tar.gz; scripts/install.ps1 (Windows, no admin: unpack to %LOCALAPPDATA%\Programs\CodeArch, PATH, Start menu entry, Open with CodeArch on folders) and scripts/install.sh (macOS, Linux, under ~/.local). Nothing published: npm and GitHub Releases need the user's accounts.

## Browser lab (groundwork for a browser-only CodeArch)
- Done: /lab/ (web/lab/index.html, lab.js, lab.css, tasks.js, llm-worker.js, ts-worker.js) proves three things with numbers: a model in the browser (WebLLM 0.2.89 in a Web Worker, Qwen2.5-0.5B and Qwen3-1.7B, side by side with Ollama on six real CodeArch prompts), folder access with writing .codearch/browser-test.json (File System Access API, handle kept in IndexedDB), and web-tree-sitter parsing in a Worker (functions per language, files per second).
- Vendored: web/vendor/web-llm/web-llm.min.js (minified from @mlc-ai/web-llm 0.2.89, not in package.json), web/vendor/tree-sitter/ (web-tree-sitter 0.25.10 and 8 grammar wasm files from tree-sitter-wasms 0.1.13).
- Done: src/server.js serves a folder's index.html when the path ends in a slash (needed for /lab/).
- Next: decide the browser-only plan from the lab numbers; port src/lang queries and the graph pipeline to run in a Worker; add the remaining grammars on demand.
- Done (UI upgrade, after tryfarsight.space): landing with a dot horizon built from a repository's sections rising like a planet and a metallic CODEARCH wordmark (web/horizon.js); boot screen with reticle, percent, tick bar, stage and timer, file counts (web/boot.js); glass panels, hairlines, Apple segmented controls, dot grid, glass sheet, palette, cards and tooltips in both themes; map nodes glide and fade in, hover glow, ring bands breathe. Temp folders no longer appear in recents.
- Done (browser lab, /lab/): WebGPU through vendored web-llm 0.2.89 in a worker, folder access with a .codearch write, tree-sitter parsing in a worker. Measured on this laptop (RTX 4050): Qwen3 1.7B in the browser 24 tokens/s, 15 of 15 checks, first load 213 s (924 MB, once); Qwen2.5 0.5B 36 tokens/s, 12 of 15 (fails call notes); Ollama qwen3:1.7b 78 tokens/s, 15 of 15. Parsing 74 files, 2,197 functions in 0.65 s. Chrome picks the Intel GPU on dual GPU laptops unless Windows graphics settings say otherwise. Verdict: browser-only works on Chrome and Edge with Qwen3 1.7B; Ollama stays the fast path.
- Fixes: idea names now come back as JSON from the local model (the small model put both lines on one); ideas are read before file links and first when the tab opens; idea flows leave out helpers everyone calls; study paths put those helpers last; repository line no longer ends with an empty "set aside"; ring and Links view fit under the toolbar; groups of one file show the file.
- Next (feature list for the user's review): published page and scratchpad features.md; top picks: Ask the map, guided tour, idea flow diagrams, data shapes, browser model in the app, publish to npm and GitHub Releases, slim package.

## 2026-12-13 Round 2: Aurora colours, living home, ring that answers hover, Story space, Ask the map, Tour, Data shapes
Plan (user review of the overnight work): take Farsight as inspiration only, change the home to something pointer-reactive, remove purple, fix ring hover and keep its features, new Links look, add Ask the map, Guided tour, Data shapes, Idea flowcharts, a plain-English repo flowchart with files on hover, What happens when, ring zoom into a section, without overwhelming the user.
Decisions (asked): Aurora palette, living code field, two-column river for Links, a Story space plus an ask bar on the map.
Done:
- Colours: `--ai` mint-teal, sky accent, amber and coral layers, new module palette; no purple left.
- Home and loading: `web/field.js` + `web/field.css`, glyphs on a flow field, bend and glow at the pointer, ripple on click, converge into a ring while loading; one sprite sheet and frame-time adaptation (an atlas of separate canvases froze Chrome). `web/horizon.js` removed.
- Ring: nearest-dot hover by angle, band hover, tooltip on the outer side, solid highlight lines with a few moving dots (a drop-shadow on animated paths froze the renderer, removed), click a band to glide into the section, chip with Only this section and Whole ring, Esc to go back, `rgGlideTo` for any set of dots.
- Map extras (`web/mapx.js`, `web/mapx.css`): Ask the map (search, ring lights the places, answer card on the left, Explain with AI) and a Tour (where it starts, ideas in call order, what everything stands on; autoplay, pause on hover, arrow keys).
- Links: two-column river, callers left, callees right, stream thickness by use, hover lists functions and notes, click to recentre with a trail.
- Story space (`web/story.js`, `web/story.css`): How it works, Idea flows, What happens when; long arrows arc outside the boxes and only the heaviest five stay; five moments shown, more on request.
- Data shapes (`src/shapes.js`, `test/shapes.js`, `web/shapes.js`, `web/shapes.css`): graph.shapes, card per type in the details panel, top shapes in the palette.
Next: user review in Chrome; browser model wiring; publish decisions.

- Story space revamp: How it works is a scroll narrative (hero, chapters, sticky glowing diagram, hover file popover), Idea flows and What happens when restyled (segmented pickers, rows of 3, glowing timeline), pill tabs persisted. Files: web/story.js, web/story.css.

## 2026-12-13 Round 3: neutral AI colour, map views in the ring's language, Story as a scroll narrative
Plan (user review): teal looked wrong inside the app, map views other than the ring looked tacky with arrows over boxes, ring hover reached too far, highlighted links needed hover info, Story needed a big visual revamp.
Done:
- AI colour: neutral text with a small sky-to-coral sparkle on AI tags; "what uses it" lines are rose (`--in`) on the ring, river, calls and legends.
- Ring: hover only near the dots or over the names; highlighted links are hoverable and explain the link (model note, names used, call count), click opens the far end.
- Map views (`web/mapviews.css`, `web/callriver.js`, app.js): glass cards, faint curved edges drawn under nodes, hover lights sky out and rose in; Calls is a river like Links; section drilldown fits on first render; Parts cards larger with three summary lines; Flow as a quiet timeline.
- Story: hero with the repo summary and stats, one chapter per idea in diagram order, sticky diagram that lights the chapter in view, Idea flows and What happens when restyled.
Next: user review, then polish.

## 2026-12-13 Round 4: code city, cinematic repo overview, river hover, Idea flows spine
Plan (user review): home still same and loading plain, first page after opening a repo too plain, Links hover broken, Idea flows UI bad; take the feeling of Apple and tryfarsight.space without copying.
Decisions (asked): a code-native centrepiece; galaxy rejected as unrelated to code; code city chosen.
Done:
- `web/field.js`: WebGL code city (files as towers by size, districts by section, light trails along real links), synthetic city on home, towers rise while loading, swoop in at 100%; `fdCity(canvas, opts)` for reuse; city sits lower on home.
- `web/overview.js` + `web/overview.css`: Guide page hero with the repo's own city, large name, summary, two actions, section legend that lights districts; numbers band; chapter tiles; open chapters with refined type and a progress bar.
- Links and Calls rivers: wide invisible hover lines along each stream; the page-wide tip hider now skips map views, so stream hover shows what the link does.
- Story Idea flows: vertical spine with step cards, side calls indented, call notes between steps, files list; sticky Story tabs on glass.
- Model cascade reviewed (report held for the next round).

## 2026-12-13 Round 5: dot city in Farsight's spirit
Plan (user): the solid city looked cheap; take the thinking behind tryfarsight.space, not its look.
Done:
- `web/field.js`: city made only of dots (lattice towers, curving dot ground, stars) under one horizon rim light; amber marks where the program starts, coral marks cycles or broken files, everything else monochrome; unlit ghost city on home; loading follows the real analysis stages with real counts, reticle, tick bar, timer, Skip once the graph is ready; camera descends into the city at 100%; `fdCity` reused in the overview hero.
- Home: chrome headline, recent cards in one row, tiny corner text.
Not checked live: loading motion and the descent (reopens are instant from the saved analysis).

## Round 6 plan (2026-12-13, done below)
- Backend: cascade fixes 1 to 4 (second local vote on borderline hard, skip deepen for cloud-covered, content-hash cache keys, one thinking-mode retry before cloud); hybrid code search in `.codearch/` (code-aware BM25 + nomic-embed-text per function, fused, expanded along calls), local model reranks and answers where/which questions with cites, cloud only with the small retrieved context; answer cache for all questions keyed on the code used, reused for near-identical questions.
- Loading: city as a blueprint on a plain dark floor, camera tilts as towers rise while scanning, windows light up per file as the model reads; one seamless longer move, no horizon. Fix the mid-load break.
- Home: city or something better; chosen direction "code becoming structure" (code lines fold into a small live graph), text left, visual right, no overlap.
- Understand (Guide) page: still not premium; show the information artistically.

## 2026-12-13 Round 6: smarter model cascade, code search, answer cache, new home, loading, Understand page
Done:
- `src/triage.js`, `src/local.js`: second local vote for borderline hard functions (hard needs both); one retry with thinking and a wider excerpt before marking `needsCloud`; cache keys on code plus callee names (`fn5`, cloud `c2`), old keys migrated; deeper local pass skips functions the cloud covers (`cloudIds` wired in `src/server.js`). Tests: `test/local-cascade.js`.
- `src/rag.js`: hybrid search in `.codearch/` (code-aware BM25 plus nomic-embed-text vectors, fused, expanded along calls, grouped by file); powers `/api/search`. Local model answers where/which/what-does questions with checked file:line cites; cloud only when unsure, with the same small context.
- `src/qcache.js`: answer cache for all questions, exact or near-identical (cosine 0.92), invalid once the cited code changes. Tests: `test/rag.js`.
- Home (`web/homeviz.js`, `web/homeviz.css`): text left; right, code lines scroll past a lens and become a live function graph; recent repos as a compact list.
- Loading (`web/field.js`, `web/boot.js`): horizon removed; blueprint floor, camera tilts as towers rise, windows light per file read, links last, descent; breaks fixed (dead render loop, camera snap, graph swap jump, resize blank frame, app fade gap).
- Understand page (`web/overview.js`, `web/overview.css`): chrome name hero, file strip (one hairline per file), numbers as a sentence, section bars with plain descriptions, numbered chapter list, editorial chapter body.
Next: UI for "Saved answer" meta; check loading live on a fresh repo; light theme pass.

## 2026-12-13 Round 7: home first, Settings sheet, wider Guide
- Root always opens at home. `codearch <repo>` starts the server with `suggest`, opens `/?repo=...`; home shows that repo first, highlighted, input pre-filled; opening is the user's choice. A per-tab flag keeps reloads inside a repo. `/api/status` gains `suggest`. Re-opening the already loaded repo is a no-op.
- Settings: `src/settings.js` stores choices in `~/.codearch/settings.json` (0600) and applies them to the environment live; the user's `.env` is never written. Endpoints: GET `/api/settings` (keys masked to last 4), POST `/api/settings/save|test|ollama|clear`. "Use local only" (`CODEARCH_LOCAL_ONLY`) turns cloud off everywhere (`providers.hasKey`).
- New sheet `web/settings.js` + `settings.css` (privacy, cloud key/models/budget, local model and embedding status, GitHub, theme, reduce motion, data clearing, about). `web/motion.js` applies reduce motion.
- Guide: content widened to 1320px, hero shows an "At a glance" card, chapter rows show tags, reading time and state.
- Tests: `test/settings.js`.

## 2026-12-13 Round 7: usability, settings, distribution, quieter local model
Done:
- Ring: hover only on names, dots, bands, or link hit paths; one-time hint.
- Links and Calls: searchable multi-select dropdown (files or functions by section), saved per repo.
- Start at home: the root shows home; a CLI repo is suggested first, opening is the user's choice.
- Settings sheet (`src/settings.js`, `web/settings.js`): cloud key (masked, test, remove), models, budget, local model and embeddings, local-only mode, theme, reduce motion, data clearing; saved in ~/.codearch/settings.json, never .env.
- Guide: 1320px layout, at-a-glance card, chapter rows with tags, reading time, state.
- Local model pace (`CODEARCH_LOCAL_PACE`, quiet by default): half the cores, one call at a time, 5m keep-alive, background read pauses when the app is not open.
- Tests: own temp home per run, per-suite and whole-run watchdog, safe when runs overlap.
- Distribution: package.json files/engines/repo links, install/install.ps1 and install.sh, README, CHANGELOG, site/ landing page.
Not done: deep leak and frame-cost audit of each page was stopped before finishing; LICENSE file pending the user's choice.

## Storage layout 3 and measurement (round 8)
Done: user level ~/.codearch (CODEARCH_HOME) with cache/<project>/ for everything rebuildable (graph, parse results, knowledge, search index, int8 vectors, visits, personal progress). <repo>/.codearch holds only summaries.json[.gz], answers.json[.gz], notes.json[.gz], manifest.json, README.md (src/pack.js packed store: string table, gzip over 16 KB, debounced atomic writes). applied.json removed (outcomes live in the summaries store by code hash). First open converts older layouts with validation and a backup in the cache folder (kept 7 days). GC: stale answers (60 days), removed functions (14 days grace), answers capped at 500, unused project caches (30 days). Settings gets sizes and clear actions. src/telemetry.js, /api/diag, web/diag.html, bench/eval.js (npm run eval, --fake for CI).
Next: show clear results in the Settings UI more richly; run eval on a real local model and keep results over time.

## 2026-12-14 Round 9: speed and cost (embeddings first, batching, on demand, caching, precomputed, streaming, lean map, worker)
Plan: measure with telemetry and eval, then change; nothing may slow another path.
Done:
- Embeddings first (`src/rag.js`, server `startRag`): BM25 is built right after parsing (in 6 ms slices, `refreshAsync`); code vectors start as soon as Ollama is detected, independent of the summary job, batches of 48 by fan-in so a partial index is already useful; low priority (waits up to 15 s while an opened function is being read, `pause()/resume()`); a function's chunk is embedded again when its summary arrives (debounced 4 s, only changed chunks). `/api/meaning` is served from these vectors (functions only) and falls back to the old index.
- Batched local reads (`src/local.js`): small or trivial functions are read 3 to 7 per prompt (`{"items":[{id,purpose,difficulty}]}`); each item passes the same checks as a single answer (generic or invented names, missing id) and is parked in the cache under the function's own key, so a missed one is simply asked alone and votes/second reads work as before. Opened functions and middle/hard ones stay single. `CODEARCH_LOCAL_BATCH=off` turns it off.
- Hardware ladder (`ladder()` in `src/local.js`): CPU: 0.6b reads the easy band, 1.7b the middle band and the second vote; GPU: a 4b model for everything when installed and it fits fully on the GPU; otherwise whatever is installed. A model chosen in Settings is used everywhere. On demand first: the background read covers the key functions (callers, files that lean on them, rule-floored hard ones; 35 percent, 40 to 250 functions); the rest when opened. Setting `local.sweep = all` (Settings: "Read every function") or `CODEARCH_LOCAL_SWEEP=all`.
- Cloud prompt caching: ask system prompt kept byte identical for 10 minutes and marked `cache_control` (Anthropic), same text for OpenAI automatic prefix caching; function write-ups send instructions plus repository knowledge as the stable prefix (`stablePrefix` in `src/cloud.js`), the function after it. Cached input tokens go into telemetry (`cachedTok`, `cloud.cachedShare` in `/api/diag`).
- Precomputed answers (`src/precomputed.js`): how to run it, where it starts, where configuration lives, where the tests are, main sections, written from the map into the answer cache at analysis time and again when the local read ends; `canon()` maps many phrasings; they need no model and no key.
- Streaming local answers: `/api/ask` streams the local answer as it is written (`chatStream`, `answerLocalStream`), checks cites and names afterwards (unchecked answers are marked and not saved). SSE `meta.tier` is rules, cache, local or cloud; the ask UI shows "Go deeper" under a local answer when a cloud key is set and local-only is off; it reruns with the cloud (same retrieved code).
- Lighter map: `/api/graph?lean=1` leaves out behavior, doc and tierWhy of functions; serialized once per graph version, brotli or gzip kept in memory, ETag and 304; the page fetches a file's left out fields with `/api/file?detail=1&path=` when it is opened or selected.
- Worker: saving graph.json, hashing every function's code (`stamp`), and the changes since last visit now run in the analysis worker; origin and HEAD are read from .git without starting git; the first search index is built in slices.
Measured (this machine, RTX 4050 6 GB, qwen3:1.7b, m26 = 223 functions): local read 62.6 to 76.6 fn/min with batching (104 of 104 batched answers valid); local answers show their first words after 1.3 to 2.2 s (before: 4.4 to 5.1 s, whole JSON answer; 2 of 4 were rejected, now 4 of 4 checked); the five first questions answer in 7 to 55 ms from the map (before: a model call of seconds, or an error without a key); event loop worst stall while analysing CodeArch 973 ms to about 205 ms, m26 237 to about 175 ms; CodeArch graph 274 KB gzip each request (148 ms server work) to 184 KB brotli once, then 304 with 0 bytes; first meaning result 0.75 s (m26) and 1.2 s (CodeArch) after the map is ready with a simulated embedder (nomic-embed-text is not installed here), where it used to wait for the whole summary job.
Not done: real cloud cache hit rates (no key on this machine); the 0.6b/4b ladder rungs and a real embedding model were not installed here, tested with fakes; the full per function summary field is still in the first payload; page paint time was not measured in a browser.
Next: pull nomic-embed-text on a test machine and re-run `npm run eval`; measure cachedShare with a real key; move more of restore (notes, concepts) into the worker.

## 2026-12-14 Storage safety and per-repository identity (audit round)
Plan: no repository data can be lost, mixed or written unasked; search stays responsive while summaries arrive.
Done:
- `src/pack.js`: a corrupt or unknown file is moved aside to `<name>.bad-<time>` (a notice is kept, `store.notices()`); a file from a newer version, or one that could not be read at all, makes the store read only and it is never rewritten; the dirty flag clears only after a successful write, failed writes retry with growing delay, rename retries on EPERM/EBUSY (antivirus); `<name>.lock` (pid, time, stale after 15 s or a dead pid) around each write, and on flush the file on disk is merged into memory (union by key, newer last-used day wins, our deletes stay deleted).
- `src/repo.js`: cache folder name and comparisons use the real path, NFC and lower case on Windows and macOS (`normRoot`, `sameRoot`, `repoId`); an old cache folder is adopted; recent entries carry an `id`.
- `src/store.js`: `<repo>/.codearch` is created on the first durable save only (manifest and README then); personal notes live in `~/.codearch/personal/<name>-<hash>/notes.json` (older notes in the repo move there once); `gc` and "clear all caches" spare `durable/`; progress answers carry the repo `id` and a page of another repository is refused.
- `src/rag.js`: first index built at once, later summaries patch only their own chunks (postings per chunk), a changed graph shape rebuilds later in slices; Unicode tokenizer (CJK as pairs); vectors file has a header (count, dim, model, checksums of values and meta), mismatch rebuilds; `close()` stops a replaced index. `src/meaning.js`: model re-picked on each build, changed model drops saved vectors, atomic save.
- `web/app.js`: browser keys use the repo id (old name keys move once, only when the server confirms the name and what it saved overlaps; first repo of a name claims them); boot starts on DOMContentLoaded after every script; `x-repo-id` mismatch drops the answer and shows a reload notice; slide keys and pan listeners no longer pile up. `web/explore.js`, `web/links.js` use `repoKey()`.
Not done: server.js changes (see report): graph `repoId` and `x-repo-id` header, `ragFor`/`meaningFor` bound to the state's own root and cache folder, `close()` on repo switch, `sameRoot` in the clear/open comparisons, showing `store.notices()`.
Next: surface notices in Settings; per repository id in telemetry.

## 2026-12-14 Memory governor, lean private Ollama, audit fixes
Plan: stop the frequent memory full pauses at the cause, then fix every critical, high, medium and low item from the repository audit.
Done:
- Cause found: the Ollama runner keeps its prompt cache in RAM (up to about 8 GB), not the model weights.
- `src/ollama.js` / `src/memory.js`: CodeArch starts its own Ollama on port 11435 and up with a 256 MB prompt cache, flash attention and q8_0 KV cache; `CODEARCH_OLLAMA_PRIVATE=off` uses the person's own Ollama. Context chosen per job (max 4096); GPU fit judged by free VRAM.
- Governor: pause below 800 MB free for 10 s, resume above 1.8 GB for 30 s, unload the model after 20 s paused, only urgent work below 400 MB. The status pill offers Run anyway, Use a smaller model, Install qwen3:0.6b.
- Local start waits `CODEARCH_LOCAL_DELAY_MS` (default 6000) so the loading scene is not competing with the model load.
- Security: `.env` read only from the user folder; editor opened without a shell; git run through `src/git.js` (execFile, fsmonitor off, hooks off, ext protocol off, -z parsing); request bodies capped at 1 MB; ask and knowledge requests abort with the client; secrets masked in prompts and exports (`src/redact.js`); clones go to `.part-*` first.
- Onboarding folder removed; `codearch --setup` opens the web first-run card (`?setup=1`).
Measured (m26, qwen3:1.7b): 10.2 to 28 functions per minute, 6 pauses to 0, runner memory 4.4 GB to 1.0 GB.

## Recent list, test isolation, setup health (overnight)
- `src/repo.js`: the recent list keeps folders that are gone (flagged `missing`) until removed; `recentAll()`, `removeId()`, `clearMissing()`, `prune()` (on server start, drops missing entries inside the temp folder only). Home hides missing ones behind "N moved or deleted, show"; each card has a remove action (POST `/api/recent/remove`); Settings > Data has "Clear N moved or deleted".
- `src/home.js`: one place resolves the user folder. With `CODEARCH_TEST` set it throws if that is the real `~/.codearch`; the strings "undefined" and "null" are ignored. Cause of the stray `./undefined` folder: `test/hardening.js` restored a saved `CODEARCH_HOME` that `test/settings.js` had deleted (assigning undefined makes the string). Both fixed. Scripts (test-ai, bench-*) use a temp home.
- `src/hardware.js` (RAM, GPU, recommendation), `src/doctor.js` (health rows), `src/ollamainstall.js` (Windows installer download, signature check, consent only), `codearch doctor`, `/api/doctor`, `/api/firstrun/ollama-install`, `web/doctor.js` (shared rows), first-run step 3 "Health check", model pickers after a key works, Settings > Diagnostics.
- Next: a real Ollama install has not been run on this machine (unit-tested with fakes only); macOS/Linux show command and link and poll.

## 2026-12-14 Final pre-release pass (UI walk, fresh install)
Plan: walk every flow in dark and light at 1536x860 and 1920x1080, check console and network, idle CPU, heap, loading scene, and a fresh install from the packed tarball.
Done:
- `src/server.js`: the map libraries (cytoscape, dagre, cytoscape-dagre) are found by walking up `node_modules` (`nmFile`). Before, an installed copy looked only in `<package>/node_modules`, npm hoists dependencies one level up, so the page got an empty `/vendor/cytoscape.js` and the map was blank after `npm install`. Checked against the packed tarball.
- `web/index.html`: inline favicon (the only 404 on every page load).
- `src/doctor.js`: the row "Cloud key valid" is now "Cloud key" (it also said "No key set").
- `web/app.js`: Cytoscape's one-time wheel sensitivity warning is kept out of the console (`cytoscapeQuiet`); file icon colours for H, KT and C# are no longer purple.
- `web/style.css`: long paths in the Settings Data text wrap (no sideways scroll in the sheet); the "Hover a name" hint on the rings sits above the Ask the map bar; keyword colour in the code view and the outline tick are no longer purple; the study path row in the details panel no longer breaks its labels into two lines.
- `web/settings.css`, `web/tools.css`, `web/mapviews.css`: clear actions in Settings are underlined so they read as buttons; Explorer header (Changes, All files) stays on one line; Flow rows fade out under the floating toolbar and the key instead of overlapping them.
- `web/export.js`, `src/export.js`: export file names use the local date (they used the UTC date).
Checked clean: first run card (4 steps, health check, fake key rejected, skip), recent list (missing toggle, remove), Settings sheet, `codearch doctor`, every map mode, Ask the map, tour, Changes panel, Open in editor (intercepted), export menu (no absolute paths), search palette, 409 banner for a second tab, reload, `?repo=`, `?setup=1`, idle CPU about zero on every view after the home animation stops at 60 s, heap flat over 40 view switches.
Not done: the All functions ring at 1536x860 cuts a few outer labels at the top and bottom edges; the first long task while the loading scene starts is 60 to 150 ms (WebGL set up); a cold first analysis can take minutes when the computer is busy.

## 2026-12-14 Screenshots, Cloudflare Pages, reading pill
- Screenshots of CodeArch reading itself (temp home, no cloud key, local model) in `site/img/`: home, setup, understand, ideas, story, map (All files ring), calls, code, contribute. README uses them by absolute raw URL so npm shows them.
- Site: placeholder file names hidden once an image loads, 16:9 frames; privacy chip now "Caches kept outside your repo".
- Cloudflare Pages: `wrangler.toml` (output `site`), `site/_redirects` (`/install.ps1`, `/install.sh` to the scripts on main), `site/_headers`, `npm run site:deploy`.
- `web/shell.js`: the pill shows the background job's own progress while it runs; it used coverage of every function, which sat near 34 percent because the background read covers the key functions only.

## 2026-12-14 Built-in local engine (no Ollama needed)
Plan: the local model works without Ollama; Ollama stays first whenever it is there.
Done:
- `src/engine.js`: llama.cpp's llama-server, build b13171 pinned per platform (Vulkan for Windows and Linux x64/arm64, Metal on macOS, CPU builds as fallback) with sha256 from the release; models pinned on Hugging Face with sha256 (Qwen3 1.7B, 0.6B, 4B Q4_K_M from unsloth, nomic-embed-text v1.5 Q8_0). Downloads resume (Range), are verified, then renamed; archives unpacked with Windows' own tar (System32) or tar. Files: `~/.codearch/engine/<build>/`, `~/.codearch/models/`.
- One llama-server per model, started on first request, stopped after 5 idle minutes (15 at the fast pace): 127.0.0.1 only, random API key per start, `--cors-origins localhost`, no web UI, 4096 context, q8_0 KV cache, 256 MB prompt cache, one slot, half the cores at the quiet pace. Device: the discrete GPU with room (integrated Intel/AMD graphics skipped: 14 tok/s there against 57 on the RTX 4050), else CPU; never split across GPUs. Ports reserved in process (two servers loading at once could bind the same port on Windows). Process ids kept in `engine/running.json`; leftovers from a crash are ended on the next start if they are still llama-server.
- A front on 127.0.0.1:11460+ speaks OpenAI (`/v1/models`, `/v1/chat/completions`, `/v1/embeddings`), routes by model name, refuses any request with an Origin header or another Host, cuts long embedding inputs with the model's own tokenizer.
- `src/local.js` detect: Ollama first; when it is missing, down or without a usable model, the engine (`target.engine`, kind openai). Prompt fitting, placement, ladder and the memory governor (`src/memory.js`, per-model RSS, unload stops that server) work on it. Speed from llama.cpp timings. `CODEARCH_ENGINE=off|on`.
- Setup: `/api/firstrun/engine-install` (consent, SSE progress, starts the local read when a repository is open); `codearch doctor` rows for the engine; first-run card and Diagnostics offer "Set up the built-in engine" with sources, sizes and checksums before the click, Ollama as the alternative.
Measured (RTX 4050, Ollama's own qwen3:1.7b file): first start 45 s (one time Vulkan shader compile), later starts about 10 s; 52 to 68 tok/s generating; reading CodeArch's key functions finished on the engine alone; search by meaning works (nomic downloaded and verified in 31 s).
Not done: the full one-click download of the 1.1 GB model through the UI was not run here (each part was: server download and unpack, model download and verify, running); macOS and Linux builds untested on real machines.

## 2026-12-14 Public website (Website/)
Plan: one static site for Cloudflare Pages that shows CodeArch with its own data and documents it accurately; replaces `site/`.
Done:
- `Website/index.html`: WebGL hero (1,334 functions and 2,307 calls of this repository, clustered by file and section, Bayer dither pass, turns toward the pointer, names a function and lights its calls on hover, loading percentage from the data download, Canvas 2D fallback, paused off screen and in hidden tabs, still under reduced motion); install tabs with copy (npx, npm, PowerShell, shell); scroll tour of the nine screenshots on a tilted sticky stage with clip-path wipes (inline images on mobile); live ring map of the repository's 101 files by section with bundled links, hover or arrow keys to trace uses and used by, find box, file card with role, lines, functions, links, tests and summary; pipeline (parse, graph, local model, optional cloud) with the repository's numbers; privacy; built-in engine with model sizes; footer.
- `Website/docs.html`: sidebar with search filter (highlights matches, arrow keys and Enter, `/` to focus), heading anchors, scroll spy, copy buttons (comments left out), mobile contents panel. Sections: quick start, install (npx, global, scripts, standalone archive, source), first run, local models (Ollama, built-in engine, models and sizes, GPU, CPU and memory), cloud keys and cost, views, CLI and doctor, configuration (user-facing CODEARCH_* variables from src/), storage, privacy and security, troubleshooting, FAQ, contributing.
- `Website/404.html`, `_redirects` (install links), `_headers` (CSP self only, nosniff, referrer policy, frame deny, permissions policy), `robots.txt`, `assets/favicon.svg`.
- `Website/data/codearch-map.json` (75 KB): files, sections, links, functions and calls from CodeArch's own graph, made with a temporary CodeArch home.
- Screenshots moved to `Website/assets/img/` (PNG kept for README, WebP for the site). `site/` removed. `wrangler.toml` output `Website`; `npm run site:deploy` deploys `Website`. README image URLs point to `Website/assets/img/`; README licence line says MIT.
- Checked in headless Chrome at 1440x900 and 390x844 (also reduced motion): no console errors, no horizontal overflow, all internal links and anchors resolve, external links answer (npmjs.com blocks scripted requests; the package is not published yet). `npm pack --dry-run` has no Website files.
Next: deploy with `npm run site:deploy` (needs wrangler and a login); regenerate `data/codearch-map.json` after big code changes; publish the npm package so the npx line works.

## 2026-12-14 Website redesign: Liquid chrome
Plan: replace the stacked-section landing with one continuous scroll story carried by a single liquid chrome object made of CodeArch's own 101 files; restyle docs and 404 in the same language. Not deployed, not committed.
Done:
- `Website/assets/js/chrome.js`: raw WebGL2 engine. Metaball field of capsules (uniform arrays, 104 max, bounding box skip), height field normals, procedural dark studio env (horizon line, soft boxes, warm and cool strips), fresnel, amber and sky edge dispersion, real function names from the map under the surface, liquid threads pass, city windows, glass floor reflection, adaptive render scale, DPR cap 1.75, pause in hidden tabs, lite shader on touch and small screens.
- `Website/assets/js/home.js`: eight states scrubbed by scroll with a spring: molten drop (pointer pulls and ripples it), drops on a ring by section, 166 file links pour in as threads (hover a drop for path, role, summary, links, lines), river around src/analyze.js (8 callers left, 17 callees right, the rest as a stream), halo around the views panel (six real screenshots with wipes and tilt; Ask is the map's question bar), city of towers by lines with lights and a glass floor (how it works, four steps), lit city under the privacy cards, calm drop for install. Intro with a real loading count. Counters from the data. Reduced motion renders still frames; no WebGL shows a CSS chrome drop.
- `Website/assets/js/site.js`: smooth wheel scrolling on home, magnetic custom cursor (fine pointers), copy, tabs, data fetch. `hero.js` removed.
- `index.html`, `site.css`, `home.css` rewritten; `docs.html` keeps all content with a glass nav, glass contents rail, chrome headline, refined code blocks; `404.html` has a small WebGL drop (`nf.js`) with a CSS fallback.
- Checked in headless Chrome (Intel UHD, ANGLE D3D11) at 1440x900 and 390x844, CSP from `_headers` served: no console errors. Frame times at full render scale: desktop scroll avg 11.4 ms, p95 20.9 ms, hero idle 7.7 / 13.8 ms; mobile scroll 7.5 / 13.8 ms.
Next: look at it on a real phone and a high DPR laptop; deploy with `npm run site:deploy` when approved.

## 2026-12-14 Website polish: scroll, hero drop, footer city; responsive app
Plan: make scrolling smooth, clean up the hero drop, move the city out from under the text into the footer with file names on hover, and make both the site and the app work on phones and tablets.
Done:
- Scroll: native wheel (no hijack; rail and anchor jumps use the browser's smooth scroll). Pin text moves with direct opacity and transform writes, only when changed (no inherited custom properties); scroll position read once per frame; reveals on an IntersectionObserver; views panel rect cached in `measure()`.
- Paint cost: live backdrop blur on glass and the full screen SVG grain layer removed (tinted glass instead); the cursor no longer uses `mix-blend-mode` and writes its size only on change; view screenshots swap with a fade and scale instead of a clip-path wipe; the field shader runs inside a scissor box around the drops; adaptive render scale floors at 70 percent and resizes at most every 2 s; spread chapters render at 62 to 80 percent scale.
- Measured in headless Chrome with real wheel events, 1440x900: median frame 7 to 21 ms per chapter (was 14 to 69), p95 14 to 42 ms (was 55 to 146).
- Hero drop: softer studio light (broad soft boxes, no hard horizon line or bright strips), finer and fainter code inside, slightly smaller and higher.
- How it works and Privacy: a small calm drop beside the text (top right on wide screens, lower area on portrait) instead of the city under the cards.
- Footer city (`Website/assets/js/city.js`): 2D canvas skyline, one chrome tower per CodeArch file, height from lines, grouped by section, lit windows, glass floor reflection. Hover, tap or arrow keys show the file path, section, lines, role and summary. Draws only while visible. The main WebGL drop fades out as the footer comes in.
- App (`web/`): the base `#app` grid came after the narrow screen media queries, so phones got a 6 px main column and empty Map and Code views. New narrow rules at the end of `style.css`: one column under 760 px, header wraps with the views as a scrolling strip, details panel becomes a bottom sheet (closed until something is picked, toggled with the panel button), header height tracked in `--top-h`; 330 px panel under 1100 px; map toolbar wraps and the ask bar sits above the key (`mapx.css`).
- Checked at 1440x900, 820x1180 and 390x844: no page level horizontal overflow, no console errors.
Next: try it on a real phone; regenerate `Website/data/codearch-map.json` after big code changes.

## 2026-12-14 Footer city in WebGL; several CodeArch processes share one model server
Plan: put the liquid chrome city in the footer (not in How it works), with hover; make two CodeArch processes on one machine share model servers instead of doubling memory, and stop one from killing the other's servers.
Done:
- Website: the install drop pours into a chrome city standing on a new footer stage ("08 The city"): one tower per file, lit windows, glass floor; hover shows the file tip (path, role, summary, lines). The 2D `city.js` is gone. The scroll spring's chapter index is snapped so the last chapter is reached. Deployed to getcodearch.pages.dev.
- `src/share.js`: records in `~/.codearch/shared/` naming the owning process; read only while the owner lives and never by the owner itself.
- `src/engine.js`: `start()` reuses another live CodeArch's engine front (checked with `/health`), else starts its own and records it. Model server PIDs are kept per process (`running-<pid>.json`); the stale sweep kills only servers whose owner process is gone (before, a second CodeArch killed the first one's model servers).
- `src/ollama.js`: a private lean `ollama serve` is recorded and reused by other CodeArch processes; an Ollama started by another CodeArch counts as already running (no second private one). If the owner quits, the next check starts a new one.
- Tests: `test/share.js`; the engine idle test uses an 8 s idle time so a busy machine does not trip it. 627 passed.
Next: publish to npm.

## 2026-12-14 New user pass before npm publish
Plan: walk a brand new user (empty CodeArch home, no keys) through home, first-run card, settings, opening a repo, cleaning and quitting; fix real bugs only.
Done:
- `/api/editor` looked for 14 editor commands with synchronous file checks over every PATH folder: 7.7 s with the whole server frozen, so the home screen hung on load. Now `editor.detectAsync()` (non-blocking, cached ten minutes, warmed when the server starts).
- Home: `app.js` started `boot()` before `firstrun.js` had loaded, so a quick server answer reached the home screen with no first-run card for a new user. Boot now waits for DOMContentLoaded.
- Static web files: gzipped once per version and answered 304 by ETag (were re-compressed for all ~40 files on every load). Google Fonts load without blocking the page (offline or slow networks).
- Progress sync sent empty notes and created `.codearch/` in the repository; notes are now written only when they change, so a repository stays untouched until a note or explanation is saved.
- Checked fine: fresh setup state, settings save and validation, key removal, settings file 0600, cache/recent/repo clearing (unknown folders refused), Ollama start and stop (this machine's Ollama GPU discovery times out after the reboot: Ollama's problem; CodeArch reports it down and stops what it started). 627 tests pass.
