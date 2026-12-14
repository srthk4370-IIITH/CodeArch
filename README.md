# CodeArch

Understand any codebase. CodeArch reads a repository, draws how its parts fit together, finds the ideas it implements, and explains functions in plain words. It runs on your machine, in your browser.

![Home](https://raw.githubusercontent.com/srthk4370-IIITH/CodeArch/main/Website/assets/img/home.png)
![Map: every file on one ring, hover to trace what uses what](https://raw.githubusercontent.com/srthk4370-IIITH/CodeArch/main/Website/assets/img/map.png)
![Calls: who calls a function and what it calls](https://raw.githubusercontent.com/srthk4370-IIITH/CodeArch/main/Website/assets/img/calls.png)
![Code with a brief above each file and notes beside each function](https://raw.githubusercontent.com/srthk4370-IIITH/CodeArch/main/Website/assets/img/code.png)

## Install

You need Node.js 22 or newer.

Try it without installing:

```
npx getcodearch .
```

Install for good:

```
npm install -g getcodearch
```

Or use the install script, which also checks Node.js and your PATH. Both ask before installing anything. The URLs below are placeholders until the scripts are hosted.

```powershell
# Windows
irm https://raw.githubusercontent.com/srthk4370-IIITH/CodeArch/main/install/install.ps1 | iex
```

```sh
# macOS and Linux
curl -fsSL https://raw.githubusercontent.com/srthk4370-IIITH/CodeArch/main/install/install.sh | sh
```

## Quick start

```
codearch                      # home screen: recent repositories, open by link or path
codearch .                    # the current folder
codearch owner/repo           # a GitHub repository
codearch <path> --port 4317 --no-open
codearch <path> --json graph.json   # export the graph, no UI
```

Your browser opens the app. Start with Understand, then look at Map.

## Models

- Local (recommended): with [Ollama](https://ollama.com) installed, run
  `ollama pull qwen3:1.7b` and `ollama pull nomic-embed-text`. CodeArch starts Ollama when needed and stops it on exit if it started it.
- Local without Ollama: the first-time setup offers CodeArch's built-in engine. One click downloads llama.cpp's server (about 40 MB, Vulkan on Windows and Linux, Metal on a Mac) and the same Qwen model files (about 1.3 GB with the search model) into `~/.codearch`, each checked by sha256. No installer and no admin rights. It runs only on 127.0.0.1, behind a key made at start, and stops a model after a few idle minutes. Ollama is used first whenever it is there; `CODEARCH_ENGINE=off` never uses the engine.
- Cloud (optional): open Settings in the app, pick Anthropic or OpenAI and paste a key. A token budget keeps costs visible.
- Without either, the map, search, stack and lessons still work from static analysis.

## Health check

`codearch doctor` checks Ollama, the model and embedding model, your cloud key, GPU placement, free memory, disk space and the cache, then prints one line per check with a fix. It exits with code 1 when something is red. The same checks appear in the first-time setup and in Settings, Diagnostics, where a missing Ollama can be installed (Windows, after you click) and a model downloaded with one button.

## Privacy

Your code stays on your machine. Nothing is sent anywhere unless you turn on a cloud model, and then only the pieces you ask about are sent. Keys are saved in a `.env` file (`~/.codearch/.env` for installed copies), never in your repository. Notes and progress for a repository are saved in its `.codearch/` folder as plain JSON. You can delete it any time.

The interface asks Google Fonts for its typeface. Offline, it falls back to system fonts and everything else works (the graph libraries and parsers are bundled).

## Troubleshooting

- `codearch` not found: close and reopen the terminal. If it persists, add the folder printed by `npm config get prefix` to your PATH (on macOS and Linux add its `bin` subfolder).
- Node too old: check `node -v`, install Node.js 22 or newer.
- Port busy: `codearch <path> --port 4400`.
- Local model not answering: run `codearch doctor`. With Ollama, `ollama list` should show `qwen3:1.7b`; with the built-in engine, the health check shows what is missing and downloads it. The Models panel in the app shows what is happening.
- Laptop slow: background reading pauses by itself when memory or the processor is busy. Set `CODEARCH_OLLAMA_MANAGE=off` to stop CodeArch controlling Ollama.

## Uninstall

```
npm uninstall -g getcodearch
```

Optionally delete `~/.codearch/` (settings and caches) and any `.codearch/` folders in repositories you opened.

## License

MIT. See [LICENSE](LICENSE).
