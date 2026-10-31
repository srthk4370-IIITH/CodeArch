# CodeArch

Understand an unfamiliar repository without reading every file.

CodeArch parses a codebase, builds file and function dependency graphs, collapses cycles into a layered architecture, and opens a read only explorer in your browser. Search for a feature ("login", "retry") and see the code that implements it.

## Use

```
npm install
node bin/codearch.js                    # home screen: recent repos, open by URL or path
node bin/codearch.js <github-url | owner/repo | path>
```

Options: `--port 4317`, `--no-open`, `--json graph.json` (export without UI).

Put `ANTHROPIC_API_KEY` (AI explanations and Q&A) and `GITHUB_TOKEN` (private repos, higher rate limits) in `.env`. `CODEARCH_BUDGET` caps tokens per explanation run (default 600000).

## Languages

JavaScript, TypeScript, Python, Go, Java, Kotlin, Scala, C#, Rust, C, C++, Ruby, PHP, Swift, Zig, Lua, Dart.

## What you get

- Logic files separated from tests, configs, generated code and examples
- File graph, call graph, and a layered view with cycles merged
- Impact of changing a file, tests that cover it
- Broken imports, cycles, unused exports, likely dead code, untested hubs
- Feature search across names and user facing strings
- Modules found from imports and calls, misplaced files
- Hotspots: complex code many files depend on that keeps changing
- My changes: what your edits affect and which tests to run
- Reading path, overview, mind map, slides, audio, shareable links

## Test

```
npm test
```
