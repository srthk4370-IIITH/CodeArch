# CodeArch Handbook

Running log of decisions, reasoning and steps. Newest at the bottom.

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
