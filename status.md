# Status

**State:** working. Analyze a repo in 16 languages (JS/TS, Python, Go, Java, Kotlin, Scala, C#, Rust, C, C++, Ruby, PHP, Swift, Zig, Lua, Dart) from a GitHub URL, `owner/repo` or local path, and explore it in a local read only web UI.

## Run
```
npm install
node bin/codearch.js                               # home screen: recent repos, open by URL or path
node bin/codearch.js <github-url | owner/repo | path> [--port 4317] [--no-open]
node bin/codearch.js <path> --json graph.json      # headless export
npm test                                          # 50 checks
```
Put `ANTHROPIC_API_KEY` and `GITHUB_TOKEN` in `.env` (git ignored). AI needs `ANTHROPIC_API_KEY` (model `claude-opus-5-5`, `CODEARCH_MODEL` to override, `CODEARCH_BUDGET` token cap, default 600k).

## Done
- File filtering per language (tests, configs, generated, examples, vendored)
- File graph, call graph, cycles merged into layers, impact, tests per file
- Modules (Louvain clustering) with names, cohesion, module graph, misplaced files
- Feature search: BM25 + call graph propagation, core vs supporting
- Metrics: complexity, git churn, hotspots
- Findings: broken imports, cycles, unused exports (JS/TS only), possibly dead functions, untested hubs, placement only couplings, orphans, good first files, complex functions, hotspots, misplaced files
- UI (rebuilt): Overview, Map (Modules / Files / Layers / Functions), Code and rendered docs, inspector with Details and Ask AI, sidebar with Files, Modules, Insights, Changes, Issues; mind map, slides, listen, deep links, light and dark themes
- Project docs sent to the AI; GitHub metadata and issues mapped to files
- AI: per module knowledge with cache and budget, overview stitch, Ask panel

## Verified
- Repos: ky, express, vite (TS/JS), Flask (Python), Cobra (Go), ripgrep (Rust), this project
- Rebuilt UI in Chrome on Flask and vite: all views, dark and light, no console errors

## Not verified
- Real AI calls (tokens not added yet); logic checked with a fake client
- Authenticated GitHub and real issues (Issues UI tested with sample data)
- Mind map and slides in the rebuilt UI

- Kotlin, Scala, Swift, Zig, Lua, Dart, C++ on real repos (fixtures only)

## Next
User runs the end-to-end test with both tokens in `.env`.
