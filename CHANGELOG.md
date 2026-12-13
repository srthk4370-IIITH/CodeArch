# Changelog

## 0.1.0 (first public release, unpublished draft)

Understand a codebase without reading every file.

- Map: parts, calls, flow, and a ring of every file or function with bundled links, hover info, zoom into a section. Links and Calls rivers show who uses what, with the reason for each link.
- Understand space: Guide, Ideas (found from call clusters, with where each starts, its flow and a study path), Stack, Lessons, Story (how it works, idea flows, what happens when), Data shapes, Present.
- Code view: file brief, per function lens, hover cards on calls, Ask AI beside the code.
- Ask the map and a guided Tour. Search by name or meaning (Ctrl K).
- Contribute space: start here, issues from GitHub, your change, health.
- Models: local Ollama (default qwen3:1.7b) reads every function, link and call in the background; cloud (Anthropic, OpenAI) on request with a visible token budget. Models panel shows what has been read. Cascade: static analysis, then local model, then cloud.
- Ollama is started when installed and stopped on exit if CodeArch started it. Background reading pauses when the laptop is busy.
- Many languages through tree-sitter. Opens a folder, a GitHub URL or owner/repo.
- Per repository memory in a plain JSON `.codearch/` folder inside the repository.
- Settings in the app for keys, local model and GitHub token (stored in `.env`, or `~/.codearch/.env` when installed).
- Install helpers for Windows (PowerShell) and macOS or Linux (shell).
