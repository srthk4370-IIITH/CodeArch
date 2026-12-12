// What a function does, read from its body: effects on the outside world, the data it walks,
// what it builds, changes, returns and throws. Function names and comments are not used, so a
// badly named or undocumented function is described by its code.

// Calls that reveal an effect, by the called name (last two segments are enough across languages).
const EFFECTS = [
  ['reads files', /^(fs\.)?(readFileSync|readFile|readdirSync|readdir|statSync|lstatSync|existsSync|createReadStream|opendirSync|realpathSync)$|^os\.(listdir|scandir|walk)$|^Path\.(read_text|read_bytes|glob|rglob)$|^ioutil\.ReadFile$|^os\.ReadFile$|^File\.(read|open|exists)/],
  ['writes files', /^(fs\.)?(writeFileSync|writeFile|appendFileSync|appendFile|mkdirSync|mkdir|createWriteStream|copyFileSync|renameSync|rename)$|^Path\.(write_text|write_bytes)$|^os\.(makedirs|WriteFile)$|^ioutil\.WriteFile$|^File\.write/],
  ['deletes files', /^(fs\.)?(rmSync|rm|unlinkSync|unlink|rmdirSync)$|^os\.(remove|unlink|RemoveAll)$|^shutil\.rmtree$/],
  ['talks to the network', /^(fetch|axios(\.\w+)?)$|^(https?|net)\.(request|get|connect)$|^requests\.(get|post|put|delete|patch|request)$|^http\.(Get|Post|NewRequest)$|^urllib\.\w+$|^WebSocket$|^XMLHttpRequest$|^EventSource$/],
  ['runs other programs', /^(child_process\.)?(spawn|spawnSync|exec|execSync|execFile|execFileSync|fork)$|^subprocess\.\w+$|^os\.system$|^exec\.Command$/],
  ['starts a server', /^(http|https|net)\.createServer$|\.listen$|^express$|^ListenAndServe$/],
  ['starts a worker', /^Worker$|^threading\.Thread$|^Thread$/],
  ['reads settings from the environment', /^(os\.)?getenv$|^os\.environ/],
  ['prints output', /^console\.(log|error|warn|info)$|^fmt\.Print\w*$|^System\.out\.\w+$/],
  ['reads the page', /^(document\.)?(querySelector|querySelectorAll|getElementById|getElementsByClassName)$|^\$\$?$/],
  ['changes the page', /\.(appendChild|insertBefore|replaceChildren|insertAdjacentHTML|scrollIntoView)$|^document\.createElement$|\.classList\.(add|remove|toggle)$/],
  ['listens for events', /\.(addEventListener|on|once)$/],
  ['schedules work for later', /^(setTimeout|setInterval|requestAnimationFrame|queueMicrotask)$/],
  ['uses browser storage', /^(localStorage|sessionStorage)\.\w+$/],
  ['stops the process', /^process\.exit$|^sys\.exit$|^os\.Exit$/],
  ['parses JSON', /^JSON\.parse$|^json\.loads?$|^json\.Unmarshal$/],
  ['writes JSON', /^JSON\.stringify$|^json\.dumps?$|^json\.Marshal$/],
  ['hashes or encrypts data', /^crypto\.\w+$|^hashlib\.\w+$/],
  ['speaks aloud', /^speechSynthesis\.speak$/],
];

// Bare builtins that only mean an effect in their own language (a JS function may be called open).
const PY_EXTRA = [['reads files', /^open$/], ['prints output', /^print$/]];
const RB_EXTRA = [['prints output', /^puts$/]];

// node: a TypeScript function node; sf: its SourceFile; ts: the compiler module.
// params: parameter names; stateNames: module level names of the file.
function analyzeBody(ts, node, sf, params, stateColl = {}) {
  const fx = new Set(), loops = [], builds = new Set(), mutParams = new Set(), throwsMsgs = [], keysReturned = new Set();
  const returns = new Set();
  let guards = 0, awaits = 0, catches = false;
  const text = (n) => n.getText(sf).replace(/\s+/g, ' ');
  const callName = (e) => {
    if (ts.isIdentifier(e)) return e.text;
    if (ts.isPropertyAccessExpression(e)) { const l = callName(e.expression); return l ? `${l}.${e.name.text}` : `.${e.name.text}`; }
    if (ts.isCallExpression(e)) return callName(e.expression);
    if (e.kind === ts.SyntaxKind.ThisKeyword) return 'this';
    return null;
  };
  const effectOf = (name) => {
    if (!name) return;
    const short = name.split('.').slice(-2).join('.');
    for (const [label, re] of EFFECTS) if (re.test(name) || re.test(short)) { fx.add(label); return; }
  };
  // A loop target worth naming is a plain variable or property path; anything else is computed.
  const loopTarget = (e) => {
    while (ts.isSpreadElement?.(e) || ts.isParenthesizedExpression(e)) e = e.expression;
    if (ts.isArrayLiteralExpression(e) && e.elements.length === 1 && ts.isSpreadElement(e.elements[0])) e = e.elements[0].expression;
    if (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) && /^(values|keys|entries)$/.test(e.expression.name.text) && e.arguments.length <= 1) {
      const inner = e.arguments[0] || e.expression.expression;
      if (/^[\w$.]+$/.test(text(inner)) && text(inner).length <= 32) return text(inner);
    }
    const t = text(e);
    return /^[\w$]+(\.[\w$]+)*$/.test(t) && t.length <= 32 ? t : 'a list it computes';
  };
  const rootOf = (e) => { while (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e) || ts.isCallExpression(e)) e = e.expression; return ts.isIdentifier(e) ? e.text : e.kind === ts.SyntaxKind.ThisKeyword ? 'this' : null; };
  const shape = (e) => {
    if (!e) return 'nothing';
    while (ts.isParenthesizedExpression(e) || ts.isAsExpression?.(e) || ts.isAwaitExpression(e)) e = e.expression;
    if (ts.isObjectLiteralExpression(e)) { e.properties.forEach((p) => p.name && keysReturned.add(p.name.getText(sf))); return 'an object'; }
    if (ts.isArrayLiteralExpression(e)) return 'a list';
    if (ts.isStringLiteralLike(e) || ts.isTemplateExpression(e)) return 'text';
    if (ts.isNumericLiteral(e)) return 'a number';
    if (e.kind === ts.SyntaxKind.TrueKeyword || e.kind === ts.SyntaxKind.FalseKeyword || (ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.ExclamationToken)) return 'yes or no';
    if (ts.isBinaryExpression(e) && /^(===|!==|==|!=|<|>|<=|>=|&&|\|\|)$/.test(e.operatorToken.getText(sf)) && !/^(&&|\|\|)$/.test(e.operatorToken.getText(sf))) return 'yes or no';
    if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const hasText = (x) => ts.isStringLiteralLike(x) || ts.isTemplateExpression(x) || (ts.isBinaryExpression(x) && x.operatorToken.kind === ts.SyntaxKind.PlusToken && (hasText(x.left) || hasText(x.right)));
      return hasText(e) ? 'text' : 'a number';
    }
    if (ts.isBinaryExpression(e) && /^[-*/%]$|^\*\*$/.test(e.operatorToken.getText(sf))) return 'a number';
    if (ts.isNewExpression(e)) return `a new ${text(e.expression)}`;
    if (ts.isCallExpression(e)) {
      const n = callName(e.expression) || '';
      if (/\.(map|filter|slice|concat|flatMap|sort|split)$/.test(n)) return 'a list';
      if (/\.(join|toString|replace|trim|toLowerCase|toUpperCase)$/.test(n) || n === 'String') return 'text';
      if (/^(Number|parseInt|parseFloat|Math\.\w+)$/.test(n) || /\.(length|reduce)$/.test(n)) return n.endsWith('reduce') ? 'a combined value' : 'a number';
      if (/^(new )?Promise$/.test(n)) return 'a promise';
      return 'the result of ' + n.split('.').slice(-2).join('.') + '()';
    }
    if (ts.isConditionalExpression(e)) return shape(e.whenTrue);
    if (ts.isIdentifier(e)) return params.includes(e.text) ? `its ${e.text} argument` : 'a value it built';
    if (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e)) return 'a looked up value';
    return 'a value';
  };
  // Language features and patterns used, for the concept guide (src/concepts.js).
  const feat = new Set();
  const apis = new Set();
  const growing = new Set();
  const collections = new Map(Object.entries(stateColl)); // name -> 'Map' | 'Set' | 'Array', module level ones included
  const visit = (n, inner) => {
    // Nested functions are part of the work (callbacks), but their returns are not this function's.
    const isFn = n !== node && (ts.isFunctionLike(n) && !ts.isMethodSignature?.(n));
    if (isFn) {
      if (ts.isCallExpression(n.parent) && n.parent.arguments.includes(n)) feat.add('callback');
      else feat.add('closure');
    }
    if (node.asteriskToken || (ts.isYieldExpression(n))) feat.add('generator');
    if (ts.isSpreadElement(n) || ts.isSpreadAssignment(n)) feat.add('spread');
    if (ts.isObjectBindingPattern(n) || ts.isArrayBindingPattern(n)) feat.add('destructuring');
    if (n.questionDotToken) feat.add('optional-chaining');
    if (ts.isRegularExpressionLiteral(n)) feat.add('regex');
    if (ts.isTemplateExpression(n)) feat.add('template');
    if (ts.isClassDeclaration(n) || ts.isClassExpression(n)) feat.add('class');
    if (ts.isAwaitExpression(n) || node.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)) feat.add('async');
    if (ts.isTryStatement(n)) feat.add('try-catch');
    // A loop that runs while a list it also grows (q.length with q.push inside) is a worklist.
    if ((ts.isForStatement(n) || ts.isWhileStatement(n)) && n.condition) for (const m of text(n.condition).matchAll(/([\w$]+)\.length/g)) growing.add(m[1]);
    if (ts.isVariableDeclaration(n) && n.initializer && ts.isNewExpression(n.initializer) && ts.isIdentifier(n.name)) {
      const k = text(n.initializer.expression);
      if (/^(Map|Set|WeakMap|WeakSet)$/.test(k)) collections.set(n.name.text, k);
    }
    if (ts.isVariableDeclaration(n) && n.initializer && ts.isArrayLiteralExpression(n.initializer) && ts.isIdentifier(n.name)) collections.set(n.name.text, 'Array');
    if (ts.isCallExpression(n) || ts.isNewExpression(n)) {
      const name = callName(n.expression);
      effectOf(name);
      if (name) {
        apis.add(name.replace(/^this\./, ''));
        if (/^(new )?Promise$/.test(name) || /\.then$/.test(name) || /^Promise\.(all|race|allSettled|any)$/.test(name)) feat.add('promise');
        if (/\.(map|filter|reduce|flatMap|some|every|find)$/.test(name) && n.arguments?.some((a) => ts.isArrowFunction(a) || ts.isFunctionExpression(a))) feat.add('array-methods');
        if (/\.sort$/.test(name) && n.arguments?.length) feat.add('comparator-sort');
        if (/^(setTimeout|setInterval)$/.test(name)) feat.add('timers');
        if (/^JSON\./.test(name)) feat.add('json');
        if (/^AbortController$|AbortSignal/.test(name)) feat.add('abort');
        const recv = ts.isPropertyAccessExpression(n.expression) && ts.isIdentifier(n.expression.expression) ? n.expression.expression.text : null;
        const kind = recv && collections.get(recv);
        if (kind === 'Array' && /\.shift$/.test(name)) feat.add('queue');
        if (recv && growing.has(recv) && /\.push$/.test(name)) feat.add('queue');
        if (kind === 'Array' && /\.pop$/.test(name)) feat.add('stack');
        if (kind === 'Set' && /\.has$/.test(name)) feat.add('visited-set');
        if ((kind === 'Map' || kind === 'WeakMap') && /\.(has|get)$/.test(name)) feat.add('lookup-map');
      }
      const m = name && name.match(/\.(forEach|map|filter|reduce|some|every|find|flatMap|sort)$/);
      if (m && ts.isPropertyAccessExpression(n.expression)) loops.push(loopTarget(n.expression.expression));
      if (ts.isNewExpression(n) && /^(Map|Set|WeakMap|Array|Object)$/.test(name || '')) builds.add(name === 'Array' || name === 'Object' ? 'a collection' : `a ${name}`);
      if (name && /\.(push|unshift|add|set)$/.test(name)) { const r = rootOf(n.expression); if (r && params.includes(r)) mutParams.add(r); }
    }
    if (ts.isForOfStatement(n) || ts.isForInStatement(n)) loops.push(loopTarget(n.expression));
    if (ts.isForStatement(n) || ts.isWhileStatement(n) || ts.isDoStatement(n)) loops.push('a counter or condition');
    if (ts.isAwaitExpression(n)) awaits++;
    if (ts.isTryStatement(n)) catches = true;
    if (ts.isThrowStatement(n) && !inner) {
      const a = n.expression && (ts.isNewExpression(n.expression) || ts.isCallExpression(n.expression)) ? n.expression.arguments?.[0] : null;
      throwsMsgs.push(a && ts.isStringLiteralLike(a) ? a.text.slice(0, 60) : a && ts.isTemplateExpression(a) ? a.head.text.slice(0, 60) + '...' : 'an error');
    }
    if (ts.isReturnStatement(n) && !inner) {
      returns.add(shape(n.expression));
      if (ts.isIfStatement(n.parent) || (ts.isBlock(n.parent) && ts.isIfStatement(n.parent.parent))) guards++;
    }
    if (ts.isBinaryExpression(n) && /^(=|\+=|-=|\|\|=|&&=|\?\?=)$/.test(n.operatorToken.getText(sf))) {
      const l = n.left;
      if (ts.isPropertyAccessExpression(l) && /^(innerHTML|textContent|className|value|hidden|disabled|src|href)$/.test(l.name.text)) fx.add('changes the page');
      else if (ts.isPropertyAccessExpression(l) && l.name.text === 'style') fx.add('changes the page');
      const r = rootOf(l);
      if (r && (params.includes(r) || r === 'this') && !ts.isIdentifier(l)) mutParams.add(r);
      if (ts.isPropertyAccessExpression(l) && rootOf(l) === 'process' && /env/.test(text(l))) fx.add('reads settings from the environment');
    }
    if (ts.isPropertyAccessExpression(n) && text(n).startsWith('process.env')) fx.add('reads settings from the environment');
    ts.forEachChild(n, (c) => visit(c, inner || isFn));
  };
  if (node.body) {
    if (ts.isBlock(node.body)) visit(node.body, false);
    else { returns.add(shape(node.body)); visit(node.body, false); }
  }
  return {
    effects: [...fx], loops: [...new Set(loops)].slice(0, 4), builds: [...builds].slice(0, 3), changesArgs: [...mutParams],
    returns: [...returns].filter((r) => r !== 'nothing').slice(0, 3), returnKeys: [...keysReturned].slice(0, 6),
    throws: [...new Set(throwsMsgs)].slice(0, 2), guards, awaits, catches,
    features: [...feat], apis: [...apis].slice(0, 40),
  };
}

// Languages parsed with Tree-sitter: only call names are known, so effects come from those.
function effectsOfCalls(calls, lang) {
  const fx = new Set();
  const table = [...EFFECTS, ...(lang === 'python' ? PY_EXTRA : lang === 'ruby' ? RB_EXTRA : [])];
  for (const c of calls || []) for (const [label, re] of table) if (re.test(c) || re.test(c.split('.').slice(-2).join('.'))) { fx.add(label); break; }
  return [...fx];
}

// One plain description from the facts above.
function describe(b, fn) {
  const parts = [];
  const list = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
  if (b.effects?.length) parts.push(list(b.effects));
  const loops = [...new Set(b.loops || [])];
  if (loops.length) parts.push(`goes through ${list(loops.map((l) => (/^a /.test(l) ? l : `\`${l}\``)))}`);
  if (b.builds?.length) parts.push(`builds ${list(b.builds)}`);
  if (fn.usesMutable?.length) parts.push(`updates the shared ${list(fn.usesMutable.slice(0, 3).map((x) => `\`${x}\``))}`);
  const args = (b.changesArgs || []).filter((x) => x !== 'this');
  if ((b.changesArgs || []).includes('this')) parts.push('updates its own object');
  if (args.length) parts.push(`changes the ${list(args.map((x) => `\`${x}\``))} it is given`);
  if (b.returns?.length) {
    const r = b.returns.map((x) => (x === 'an object' && b.returnKeys.length ? `an object with ${list(b.returnKeys.map((k) => `\`${k}\``))}` : x));
    parts.push(`returns ${list(r)}`);
  }
  let s = parts.length ? parts.join('; ') : '';
  const extra = [];
  if (b.guards >= 2) extra.push(`stops early in ${b.guards} cases`);
  if (b.throws?.length) extra.push(`fails with ${b.throws.map((t) => (t === 'an error' ? t : `"${t}"`)).join(' or ')}`);
  if (b.catches) extra.push('handles its own errors');
  if (b.awaits) extra.push('waits on async work');
  if (extra.length) s += (s ? '. It ' : '') + list(extra);
  return s ? s.charAt(0).toUpperCase() + s.slice(1) + '.' : '';
}

module.exports = { analyzeBody, effectsOfCalls, describe, EFFECTS };
