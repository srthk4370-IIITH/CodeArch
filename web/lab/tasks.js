// Frozen snapshot of six real CodeArch local-model tasks (prompts and code from src/local.js).
// Generated once; edit by hand if the prompts in src/local.js change.
export const FN_SCHEMA = {"type":"object","properties":{"purpose":{"type":"string"},"difficulty":{"type":"string","enum":["easy","hard"]}},"required":["purpose","difficulty"]};
export const TASKS = [
 {
  "id": "fn-invented",
  "kind": "fn",
  "title": "Summarize invented",
  "system": "You explain one function to a developer new to this codebase. Reply in JSON.\n\"purpose\": one sentence, 8 to 20 words: the job this function does for the program. Say what it is for, not how the syntax works. Do not start with \"Takes\" or \"Returns\", do not repeat the function name. Plain words, no backticks.\n\"difficulty\": \"hard\" if it needs more than one careful read (subtle logic, many cases, order that matters), else \"easy\".\n\nExample input:\nFunction: retryFetch\nFile: src/net.js\nCalled by: loadUser, loadFeed\nFacts: talks to the network. It waits on async work.\nCode:\nasync function retryFetch(url, n) {\n  for (let i = 0; i < n; i++) { try { return await fetch(url); } catch { await sleep(2 ** i * 100); } }\n  throw new Error('offline');\n}\nExample answer: {\"purpose\":\"Keeps user and feed data loading through brief network drops by retrying with growing waits.\",\"difficulty\":\"easy\"}",
  "callees": [],
  "code": "function invented(text, code, callees = []) {\n  const known = new Set([...(String(code).match(/[A-Za-z_$][\\w$]*/g) || []), ...callees.map((c) => c.split('#').pop().split('.').pop())]);\n  const names = [...String(text).matchAll(/`([^`]+)`|\\b([a-z]+[A-Z][\\w$]*|[a-z]+_[a-z_]+)\\b|\\b([A-Za-z_$][\\w$]*)\\(\\)/g)]\n    .map((m) => (m[1] || m[2] || m[3] || '').replace(/\\(\\)$/, '').split('.').pop());\n  return names.filter((n) => n && !known.has(n));\n}",
  "user": "Function: invented\nFile: src/local.js\nCalled by: summarizeFn, deepen\nFacts: It loops over a list.\nCode:\nfunction invented(text, code, callees = []) {\n  const known = new Set([...(String(code).match(/[A-Za-z_$][\\w$]*/g) || []), ...callees.map((c) => c.split('#').pop().split('.').pop())]);\n  const names = [...String(text).matchAll(/`([^`]+)`|\\b([a-z]+[A-Z][\\w$]*|[a-z]+_[a-z_]+)\\b|\\b([A-Za-z_$][\\w$]*)\\(\\)/g)]\n    .map((m) => (m[1] || m[2] || m[3] || '').replace(/\\(\\)$/, '').split('.').pop());\n  return names.filter((n) => n && !known.has(n));\n}"
 },
 {
  "id": "fn-whole",
  "kind": "fn",
  "title": "Summarize whole",
  "system": "You explain one function to a developer new to this codebase. Reply in JSON.\n\"purpose\": one sentence, 8 to 20 words: the job this function does for the program. Say what it is for, not how the syntax works. Do not start with \"Takes\" or \"Returns\", do not repeat the function name. Plain words, no backticks.\n\"difficulty\": \"hard\" if it needs more than one careful read (subtle logic, many cases, order that matters), else \"easy\".\n\nExample input:\nFunction: retryFetch\nFile: src/net.js\nCalled by: loadUser, loadFeed\nFacts: talks to the network. It waits on async work.\nCode:\nasync function retryFetch(url, n) {\n  for (let i = 0; i < n; i++) { try { return await fetch(url); } catch { await sleep(2 ** i * 100); } }\n  throw new Error('offline');\n}\nExample answer: {\"purpose\":\"Keeps user and feed data loading through brief network drops by retrying with growing waits.\",\"difficulty\":\"easy\"}",
  "callees": [],
  "code": "function whole(t, maxWords) {\n  t = String(t || '').trim();\n  if (!/[.!?)\"']$/.test(t)) {\n    const m = t.match(/^[\\s\\S]*[a-z0-9)'\"][.!?](?=\\s|$)/i);\n    if (m) t = m[0];\n    else { const c = t.match(/^[\\s\\S]*[,;:](?=\\s)/); t = (c ? c[0].slice(0, -1) : t).trim() + '.'; }\n  }\n  if (t.split(/\\s+/).length > maxWords) {\n    let out = '';\n    for (const x of t.split(/(?<=[a-z0-9)'\"][.!?])\\s+/)) { if ((out + ' ' + x).trim().split(/\\s+/).length > maxWords) break; out = (out + ' ' + x).trim(); }\n    if (out) t = out;\n  }\n  return t;\n}",
  "user": "Function: whole\nFile: src/local.js\nCalled by: parseAnswer, tidy\nFacts: It loops over a list. It returns text.\nCode:\nfunction whole(t, maxWords) {\n  t = String(t || '').trim();\n  if (!/[.!?)\"']$/.test(t)) {\n    const m = t.match(/^[\\s\\S]*[a-z0-9)'\"][.!?](?=\\s|$)/i);\n    if (m) t = m[0];\n    else { const c = t.match(/^[\\s\\S]*[,;:](?=\\s)/); t = (c ? c[0].slice(0, -1) : t).trim() + '.'; }\n  }\n  if (t.split(/\\s+/).length > maxWords) {\n    let out = '';\n    for (const x of t.split(/(?<=[a-z0-9)'\"][.!?])\\s+/)) { if ((out + ' ' + x).trim().split(/\\s+/).length > maxWords) break; out = (out + ' ' + x).trim(); }\n    if (out) t = out;\n  }\n  return t;\n}"
 },
 {
  "id": "fn-excerpt",
  "kind": "fn",
  "title": "Summarize excerpt",
  "system": "You explain one function to a developer new to this codebase. Reply in JSON.\n\"purpose\": one sentence, 8 to 20 words: the job this function does for the program. Say what it is for, not how the syntax works. Do not start with \"Takes\" or \"Returns\", do not repeat the function name. Plain words, no backticks.\n\"difficulty\": \"hard\" if it needs more than one careful read (subtle logic, many cases, order that matters), else \"easy\".\n\nExample input:\nFunction: retryFetch\nFile: src/net.js\nCalled by: loadUser, loadFeed\nFacts: talks to the network. It waits on async work.\nCode:\nasync function retryFetch(url, n) {\n  for (let i = 0; i < n; i++) { try { return await fetch(url); } catch { await sleep(2 ** i * 100); } }\n  throw new Error('offline');\n}\nExample answer: {\"purpose\":\"Keeps user and feed data loading through brief network drops by retrying with growing waits.\",\"difficulty\":\"easy\"}",
  "callees": [
   "compact",
   "stripComments"
  ],
  "code": "function excerpt(lines, start, end, lang, maxLines) {\n  const body = compact(stripComments(lines.slice(start - 1, end), lang));\n  if (body.length <= maxLines) return body.join('\\n');\n  const head = Math.round(maxLines * 0.7), tail = maxLines - head;\n  return [...body.slice(0, head), `  ... ${body.length - maxLines} lines omitted ...`, ...body.slice(-tail)].join('\\n');\n}",
  "user": "Function: excerpt\nFile: src/local.js\nCalled by: fnPrompt, concPrompt\nCode:\nfunction excerpt(lines, start, end, lang, maxLines) {\n  const body = compact(stripComments(lines.slice(start - 1, end), lang));\n  if (body.length <= maxLines) return body.join('\\n');\n  const head = Math.round(maxLines * 0.7), tail = maxLines - head;\n  return [...body.slice(0, head), `  ... ${body.length - maxLines} lines omitted ...`, ...body.slice(-tail)].join('\\n');\n}"
 },
 {
  "id": "call-tidy-whole",
  "kind": "call",
  "title": "Why tidy calls whole",
  "system": "You explain why one function calls another at a specific place, for a developer new to the codebase.\nYou get the caller, the callee and the lines where the call happens.\nWrite one plain sentence, at most 22 words, starting with \"Calls it to\": what the caller needs from this call at that point. No markdown.\nExample: Calls it to turn the raw request body into settings before the job is queued.",
  "code": "const parts = t.split(/(?<=[a-z0-9)'\"][.!?])s+/);\nt = whole(parts.slice(0, maxSentences).join(' '), 70);\nconst w = t.split(/s+/);",
  "user": "Caller: tidy, Cleans a model answer into one or two plain sentences and drops empty or generic ones.\nCallee: whole(text, maxWords), Cuts an answer to whole sentences so nothing ends mid word.\nThe caller keeps the result.\nWhere:\nconst parts = t.split(/(?<=[a-z0-9)'\"][.!?])s+/);\nt = whole(parts.slice(0, maxSentences).join(' '), 70);\nconst w = t.split(/s+/);\n"
 },
 {
  "id": "call-excerpt-strip",
  "kind": "call",
  "title": "Why excerpt calls stripComments",
  "system": "You explain why one function calls another at a specific place, for a developer new to the codebase.\nYou get the caller, the callee and the lines where the call happens.\nWrite one plain sentence, at most 22 words, starting with \"Calls it to\": what the caller needs from this call at that point. No markdown.\nExample: Calls it to turn the raw request body into settings before the job is queued.",
  "code": "const body = compact(stripComments(lines.slice(start - 1, end), lang));\nif (body.length <= maxLines) return body.join('\n');",
  "user": "Caller: excerpt, Shortens a function's code to a fixed number of lines for the prompt, keeping the start and the end.\nCallee: stripComments(lines, lang), Removes comments and blank lines so the model reads only code.\nThe caller passes on the result.\nWhere:\nconst body = compact(stripComments(lines.slice(start - 1, end), lang));\nif (body.length <= maxLines) return body.join('\n');\n"
 },
 {
  "id": "call-tidy-clean",
  "kind": "call",
  "title": "Why tidy calls clean",
  "system": "You explain why one function calls another at a specific place, for a developer new to the codebase.\nYou get the caller, the callee and the lines where the call happens.\nWrite one plain sentence, at most 22 words, starting with \"Calls it to\": what the caller needs from this call at that point. No markdown.\nExample: Calls it to turn the raw request body into settings before the job is queued.",
  "code": "let t = clean(text).replace(/**|`/g, '').replace(/^#+s*/, '')\n  .replace(/^(?:the )?(?:first (?:file|part)|A|[w./-]+.w+)/i, 'x');",
  "user": "Caller: tidy, Cleans a model answer into one or two plain sentences and drops empty or generic ones.\nCallee: clean(text), Strips thinking tags, quotes and extra spaces from a model answer.\nThe caller keeps the result.\nWhere:\nlet t = clean(text).replace(/**|`/g, '').replace(/^#+s*/, '')\n  .replace(/^(?:the )?(?:first (?:file|part)|A|[w./-]+.w+)/i, 'x');\n"
 }
];
