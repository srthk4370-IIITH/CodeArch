# Plan

## Where we are

CodeArch teaches an unfamiliar repository. The pipeline, cheapest first:

1. **Static analysis** (free, instant): files, imports, call graph, SCC layers, modules, detachable functions and placement cycles, behaviour of every function body (effects, loops, returns, changes, errors).
2. **Rules** (free): every function is Simple (never reaches a model), Worth studying (a floor no model can lower) or undecided.
3. **Local model** (free, on this machine): the undecided middle band gets a 20 word purpose and an easy/hard vote, schema constrained, with a hallucination guard. A queue: what the learner opens first; the whole repo in the background only on a GPU.
4. **Cloud, fast model** (paid, small): hard functions in batches, callee summaries instead of callee code. Upfront only the most important ones; the rest when the learner clicks "Explain this function".
5. **Cloud, main model** (paid): module explanations and the overview, and questions with a cached module map plus a per-question slice.

## Test plan (now)

Run `python onboarding/onboard.py` and go through every step.

| # | What | Pass when | Send back |
|---|---|---|---|
| 1 | Machine step | GPU, memory, disk, Node, Ollama shown correctly | screenshot if wrong |
| 2 | Install Ollama, download the recommended model | progress bar fills, model shows Installed | any error text |
| 3 | Cloud key, Verify, pick models | models listed, defaults sensible | which models it picked |
| 4 | GitHub token (optional) | "Signed in as ..." | |
| 5 | Verify with benchmark and cloud check on | every row green or skipped for a reason | `onboarding/report-*.txt`, `onboarding/bench-*.txt` |
| 6 | Open CodeArch on this repo | status bar shows the local model reading; hovers fill in | screenshots of anything off |
| 7 | Select a "Worth studying" function, Explain this function | "How it works" appears, hover says written by the cloud model | was it right? |
| 8 | Overview, Explain with AI | stage "Reading the hard functions", then modules, then overview | token use from the provider dashboard |
| 9 | Ask AI two questions about a feature | cites the right files, few tool reads | did it answer well? |
| 10 | A repo you do not know (`node bin/codearch.js expressjs/express`) | "What to study" and "How it works" make it faster to learn | your honest impression |
| 11 | CPU only (quit Ollama, `$env:CUDA_VISIBLE_DEVICES="-1"; ollama serve`) | switches to 0.5b, "reads what you open", nothing runs on its own | status bar text |
| 12 | Learning layer on a repo you do not know | reading order, concepts, Flow and Focus help you read faster; hints are right | which parts helped, which were noise |
| 14 | `npm run test:ai` with a key, then `npm run test:ai -- --full` | every row PASS; answers read right | the whole output |
| 15 | Learn tab and gutter markers on a repo with algorithms (`node bin/codearch.js trekhleb/javascript-algorithms`) | lessons right, "Show how this function does it" points at the right lines | which lessons helped |
| 13 | An issue on a GitHub repo | the offline plan points at the right files before any AI | was the plan right? |

## Decisions the results will make

| Result | Decision |
|---|---|
| 0.5b invents names in more than 1 of 7 answers, or purposes are generic | use 1.5b on CPU machines too |
| 0.5b and 1.5b agree on easy/hard most of the time | keep 0.5b as the CPU default |
| the local model calls almost everything easy (or hard) | tune the prompt or move more weight to the rule score |
| guard escalations are frequent | tighten the purpose prompt (no names) or relax the guard for parameter names |
| "Explain this function" is wrong or vague | raise the fast model, or send more callee context |
| upfront cloud pass costs too much on big repos | lower `CODEARCH_UPFRONT`, or make upfront opt in |
| answers to questions miss files | widen the per-question slice or improve search over summaries |

## Next after testing
1. Measure which learning features get used and cut the ones that do not help (loop rule in CLAUDE.md).
2. Tune from the numbers above (prompt, ladder default, thresholds in `src/triage.js`).
3. Onboarding inside the app for people who do not run Python: the same checks from Settings.
4. Summaries as search input: rank search over local and cloud purposes, not only names and strings.
5. Study path: order "What to study" by dependency, with a tick per function read, kept per repo.
6. Real repos in the other languages (Kotlin, Scala, Swift, Zig, Lua, Dart, C++): behaviour analysis is call name based there; check quality.
7. Open questions still waiting (from `question.md`): which metric next (ownership, coverage import, module health), the budget default.
