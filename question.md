# Questions for the morning

1. **Tree-sitter vs TypeScript parser.** I used the TypeScript parser for JS/TS (more accurate, no native build). Plan is Tree-sitter only when adding other languages. OK, or do you want Tree-sitter now for consistency?
2. **Which languages next?** Python is the obvious second. Any other priority?
3. **AI cost control.** knowledge.md is one agentic run over the whole skeleton (capped at ~400 KB of skeleton text). For huge repos, do you want a per-folder run instead, or a hard budget?
4. **Where should knowledge.md live?** Now in `~/.codearch/projects/...` so the analyzed repo stays untouched. Want an "export to repo" button?
5. **Your algorithm offer.** Two places where a better algorithm would help most:
   - Feature tracing ranking (today: path / function name / string literal match counts).
   - Clustering files into "components" beyond folders (today: folder based). Something like community detection on the call graph would find real modules.
6. **Audio.** Listen uses the browser's built in voice (free, offline). Want a higher quality TTS service instead (costs money, needs a key)?

## Answers (2026-10-31)
- Parser: TypeScript parser for JS/TS now, Tree-sitter for other languages.
- Languages: add as many as possible; core algorithm stays the same (files -> graph -> SCC -> DAG -> AI).
- AI cost: per-folder (per component) runs plus a token budget.
- Algorithms: design both myself (feature trace ranking, component clustering).

## Open questions (session 3)
1. **Metrics.** Now: complexity, churn (1 year), impact, cohesion, hotspots. Which other metric do you want first: ownership (git blame: who to ask), test coverage import (lcov), or a per module health score?
2. **AI budget default.** 600k tokens per full explanation run (cached per module afterwards). Lower or higher?
3. **GitHub integration.** Mapping open issues ("good first issue") to the files they likely touch needs a GitHub token. Worth adding?
