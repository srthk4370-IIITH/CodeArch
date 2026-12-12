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

The first start walks you through setup: choose Anthropic or OpenAI, add your key, and optionally a GitHub token for private repos. Change it any time in Settings. Keys stay in the git ignored `.env`. `CODEARCH_BUDGET` caps tokens per explanation run (default 600000).

## Setup

```
npm start              # first run asks your preferences, then opens the app
npm start -- --setup   # change preferences again
```
Opens a setup window: checks the machine (GPU, memory, disk, Node, Ollama), installs Ollama and the recommended local model, takes and verifies API keys and a GitHub token, then saves `.env` and checks every part (tests, local model, analysis, the app end to end, cloud) and writes a report to `onboarding/`. Standard library Python only.

## Local model

A small model on your machine reads every function, callees before callers, so each summary builds on the ones below it. No API cost; the cloud AI later starts from these summaries instead of source.

Picked by benchmark on this kind of work (`scripts/bench-results.md`). Onboarding offers three; whichever is installed is used:

| Model | Download | Use |
|---|---|---|
| `qwen3:1.7b` | ~1.4 GB | best, reasons on hard functions; default with a GPU |
| `qwen3.5:0.8b` | ~1.3 GB | close to best, lighter |
| `qwen3:0.6b` | ~0.5 GB | small; used on a CPU when installed |

Meaning search uses `nomic-embed-text` (~0.3 GB); without it the palette searches names and keywords.

```
ollama pull qwen3:1.7b
npm run bench:local          # compare installed models on this repo: speed and what they write
npm run test:ai              # every AI feature end to end with your key; --fake for no cost, --full for Explain with AI
```
Ollama is found on its default port (LM Studio and llama-server work through `CODEARCH_LOCAL_URL`). On a GPU two functions run at once; on a CPU one at a time with shorter excerpts. Without a local model, summaries come from static analysis of each function body.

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
