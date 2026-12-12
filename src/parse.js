// Extracts imports, exports, functions, calls and module state from one JS/TS file.
// Uses the TypeScript parser (syntax only, no type check) so it is fast and handles JSX/TS.
const ts = require('typescript');
const { analyzeBody } = require('./behavior');

function scriptKind(p) {
  if (p.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (p.endsWith('.jsx')) return ts.ScriptKind.JSX;
  if (/\.[cm]?ts$/.test(p)) return ts.ScriptKind.TS;
  return ts.ScriptKind.JSX; // plain .js may contain JSX
}

const isFnNode = (n) => n && (ts.isArrowFunction(n) || ts.isFunctionExpression(n));
const hasMod = (n, k) => !!(ts.canHaveModifiers(n) && ts.getModifiers(n)?.some((m) => m.kind === k));

function jsdoc(node, sf) {
  const ranges = ts.getLeadingCommentRanges(sf.text, node.getFullStart()) || [];
  let first = ranges.length - 1;
  if (first < 0) return '';
  // A block of consecutive // lines is one comment, not just its last line.
  while (first > 0 && ranges[first].kind === ts.SyntaxKind.SingleLineCommentTrivia && ranges[first - 1].kind === ts.SyntaxKind.SingleLineCommentTrivia
    && /^[ \t]*\r?\n[ \t]*$/.test(sf.text.slice(ranges[first - 1].end, ranges[first].pos))) first--;
  const raw = sf.text.slice(ranges[first].pos, ranges[ranges.length - 1].end);
  return raw.replace(/^\/\*\*?|\*\/$/g, '').replace(/^[ \t]*\*[ \t]?/gm, '').replace(/^[ \t]*\/\/[ \t]?/gm, '')
    .split('\n').map((s) => s.trim()).filter((s) => s && !s.startsWith('@')).join(' ').slice(0, 240);
}

function paramList(fn, sf) {
  return (fn.parameters || []).map((p) => p.name.getText(sf)).join(', ');
}

// What the caller does with a call's result, read from where the call sits.
function useOf(call) {
  let n = call, p = call.parent;
  // Wrappers and the value side of ?:, &&, ||, ?? pass the result through unchanged.
  const through = (x) => ts.isAwaitExpression(x) || ts.isParenthesizedExpression(x) || ts.isAsExpression(x) || ts.isNonNullExpression(x)
    || (ts.isConditionalExpression(x) && x.condition !== n)
    || (ts.isBinaryExpression(x) && x.right === n && /^(&&|\|\||\?\?)$/.test(x.operatorToken.getText()));
  while (p && through(p)) { n = p; p = p.parent; }
  if (!p) return 'uses';
  if (ts.isExpressionStatement(p)) return 'runs';
  if (ts.isVariableDeclaration(p) || (ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.EqualsToken && p.right === n)) return 'keeps';
  if (ts.isReturnStatement(p) || (ts.isArrowFunction(p) && p.body === n)) return 'returns';
  if (ts.isCallExpression(p) || ts.isNewExpression(p)) return p.expression === n ? 'uses' : 'passes on';
  if (ts.isIfStatement(p) || ts.isConditionalExpression(p) || ts.isWhileStatement(p) || (ts.isPrefixUnaryExpression(p) && p.operator === ts.SyntaxKind.ExclamationToken)
    || (ts.isBinaryExpression(p) && /^(&&|\|\||===|!==|==|!=|<|>|<=|>=|\?\?)$/.test(p.operatorToken.getText()))) return 'checks';
  if (ts.isForOfStatement(p) || ts.isForInStatement(p)) return 'loops over';
  if (ts.isPropertyAccessExpression(p) || ts.isElementAccessExpression(p)) return 'reads from';
  if (ts.isTemplateSpan(p) || (ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.PlusToken)) return 'builds text with';
  if (ts.isSpreadElement(p) || ts.isArrayLiteralExpression(p) || ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) return 'collects';
  return 'uses';
}

function parseFile(filePath, src) {
  const sf = ts.createSourceFile(filePath, src, ts.ScriptTarget.Latest, true, scriptKind(filePath));
  const line = (pos) => sf.getLineAndCharacterOfPosition(pos).line + 1;

  const imports = [];        // { spec, names: [{local, imported}], line, kind }
  const reexports = [];      // { spec, names: [{exported, imported}] | '*' }
  const exportsMap = {};     // exportedName -> localName
  const state = {};          // module-level non-function bindings: name -> { mutable, line }
  const functions = [];      // { name, line, end, params, doc, exported, async, kind, node }
  const strings = new Set(); // user-facing literals (routes, labels) for feature search

  const addFn = (name, fnNode, declNode, kind = 'function') => {
    functions.push({
      name, line: line(declNode.getStart(sf)), end: line(declNode.end), params: paramList(fnNode, sf),
      doc: jsdoc(declNode, sf), async: hasMod(fnNode, ts.SyntaxKind.AsyncKeyword), kind, node: fnNode,
    });
  };
  const bindingNames = (b, out = []) => {
    if (ts.isIdentifier(b)) out.push(b.text);
    else if (ts.isObjectBindingPattern(b) || ts.isArrayBindingPattern(b)) b.elements.forEach((e) => e.name && bindingNames(e.name, out));
    return out;
  };

  for (const st of sf.statements) {
    const exported = hasMod(st, ts.SyntaxKind.ExportKeyword);
    const isDefault = hasMod(st, ts.SyntaxKind.DefaultKeyword);
    if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier)) {
      const names = [];
      const c = st.importClause;
      if (c?.name) names.push({ local: c.name.text, imported: 'default' });
      if (c?.namedBindings) {
        if (ts.isNamespaceImport(c.namedBindings)) names.push({ local: c.namedBindings.name.text, imported: '*' });
        else c.namedBindings.elements.forEach((e) => names.push({ local: e.name.text, imported: (e.propertyName || e.name).text, type: e.isTypeOnly }));
      }
      imports.push({ spec: st.moduleSpecifier.text, names, line: line(st.getStart(sf)), typeOnly: !!c?.isTypeOnly || (names.length > 0 && names.every((n) => n.type)) });
    } else if (ts.isExportDeclaration(st)) {
      if (st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier)) {
        const spec = st.moduleSpecifier.text;
        const names = st.exportClause && ts.isNamedExports(st.exportClause)
          ? st.exportClause.elements.map((e) => ({ exported: e.name.text, imported: (e.propertyName || e.name).text }))
          : '*';
        reexports.push({ spec, names });
        imports.push({ spec, names: [], line: line(st.getStart(sf)), typeOnly: !!st.isTypeOnly, reexport: true });
      } else if (st.exportClause && ts.isNamedExports(st.exportClause)) {
        st.exportClause.elements.forEach((e) => { exportsMap[e.name.text] = (e.propertyName || e.name).text; });
      }
    } else if (ts.isExportAssignment(st)) {
      exportsMap.default = ts.isIdentifier(st.expression) ? st.expression.text : 'default';
      if (isFnNode(st.expression)) addFn('default', st.expression, st);
    } else if (ts.isFunctionDeclaration(st) && st.body) {
      const name = st.name?.text || 'default';
      addFn(name, st, st);
      if (exported) exportsMap[isDefault ? 'default' : name] = name;
    } else if (ts.isClassDeclaration(st)) {
      const cname = st.name?.text || 'default';
      if (exported) exportsMap[isDefault ? 'default' : cname] = cname;
      state[cname] = { mutable: false, line: line(st.getStart(sf)), cls: true };
      for (const m of st.members) {
        if ((ts.isMethodDeclaration(m) || ts.isConstructorDeclaration(m) || ts.isGetAccessor(m) || ts.isSetAccessor(m)) && m.body) {
          const mname = ts.isConstructorDeclaration(m) ? 'constructor' : m.name.getText(sf);
          addFn(`${cname}.${mname}`, m, m, 'method');
        } else if (ts.isPropertyDeclaration(m) && isFnNode(m.initializer)) {
          addFn(`${cname}.${m.name.getText(sf)}`, m.initializer, m, 'method');
        }
      }
    } else if (ts.isVariableStatement(st)) {
      const mutable = !(st.declarationList.flags & ts.NodeFlags.Const);
      for (const d of st.declarationList.declarations) {
        if (ts.isIdentifier(d.name) && isFnNode(d.initializer)) {
          addFn(d.name.text, d.initializer, st);
        } else {
          const coll = d.initializer && ts.isNewExpression(d.initializer) && /^(Map|Set|WeakMap|WeakSet)$/.test(d.initializer.expression.getText(sf)) ? d.initializer.expression.getText(sf) : d.initializer && ts.isArrayLiteralExpression(d.initializer) ? 'Array' : null;
          const inst = !coll && d.initializer && ts.isNewExpression(d.initializer) && ts.isIdentifier(d.initializer.expression) ? d.initializer.expression.text : null;
          for (const n of bindingNames(d.name)) state[n] = { mutable, line: line(d.getStart(sf)), ...(coll ? { coll } : {}), ...(inst ? { inst } : {}) };
        }
        if (exported) bindingNames(d.name).forEach((n) => { exportsMap[n] = n; });
      }
    } else if (ts.isExpressionStatement(st)) {
      // CommonJS: module.exports = X / module.exports.foo = fn / exports.foo = fn
      // Also: chained `exports = module.exports = X` and prototype style `app.handle = function () {}`.
      const isAssign = (x) => ts.isBinaryExpression(x) && x.operatorToken.kind === ts.SyntaxKind.EqualsToken;
      const lhsList = [];
      let rhs = st.expression;
      while (isAssign(rhs)) { lhsList.push(rhs.left.getText(sf)); rhs = rhs.right; }
      for (const lhs of lhsList) {
        const e = { right: rhs };
        const m = lhs.match(/^(?:module\.)?exports(?:\.(\w+))?$/);
        if (!m && isFnNode(rhs) && /^[\w$]+(\.[\w$]+)+$/.test(lhs)) {
          const name = lhs.replace('.prototype.', '.');
          if (!functions.some((f) => f.name === name)) addFn(name, rhs, st, 'member');
          continue;
        }
        if (m) {
          if (m[1]) {
            exportsMap[m[1]] = ts.isIdentifier(e.right) ? e.right.text : m[1];
            if (isFnNode(e.right)) addFn(m[1], e.right, st);
          } else if (ts.isObjectLiteralExpression(e.right)) {
            for (const p of e.right.properties) {
              if (ts.isShorthandPropertyAssignment(p)) exportsMap[p.name.text] = p.name.text;
              else if (ts.isPropertyAssignment(p) && p.name) {
                const k = p.name.getText(sf);
                exportsMap[k] = ts.isIdentifier(p.initializer) ? p.initializer.text : k;
                if (isFnNode(p.initializer)) addFn(k, p.initializer, p);
              } else if (ts.isMethodDeclaration(p) && p.body) { const k = p.name.getText(sf); exportsMap[k] = k; addFn(k, p, p); }
            }
          } else {
            exportsMap.default = ts.isIdentifier(e.right) ? e.right.text : 'default';
            if (isFnNode(e.right) || ts.isClassExpression(e.right)) { if (isFnNode(e.right)) addFn('default', e.right, st); }
          }
        }
      }
    }
  }

  // Whole-file walk: require()/import() and string literals.
  const idCount = {};
  const memberCount = {};
  const memberUses = {}; // ident -> Set of accessed property names (for namespace imports)
  const visit = (n) => {
    if (ts.isIdentifier(n)) idCount[n.text] = (idCount[n.text] || 0) + 1;
    if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression)) { (memberUses[n.expression.text] ||= new Set()).add(n.name.text); memberCount[n.expression.text] = (memberCount[n.expression.text] || 0) + 1; }
    if (ts.isCallExpression(n)) {
      const arg = n.arguments[0];
      const isReq = ts.isIdentifier(n.expression) && n.expression.text === 'require';
      const isDyn = n.expression.kind === ts.SyntaxKind.ImportKeyword;
      if ((isReq || isDyn) && arg && ts.isStringLiteralLike(arg)) {
        const names = [];
        const p = n.parent;
        if (isReq && ts.isVariableDeclaration(p)) {
          if (ts.isIdentifier(p.name)) names.push({ local: p.name.text, imported: '*' });
          else if (ts.isObjectBindingPattern(p.name)) p.name.elements.forEach((el) => {
            if (ts.isIdentifier(el.name)) names.push({ local: el.name.text, imported: el.propertyName ? el.propertyName.getText(sf) : el.name.text });
          });
        } else if (isReq && ts.isPropertyAccessExpression(p) && ts.isVariableDeclaration(p.parent) && ts.isIdentifier(p.parent.name)) {
          names.push({ local: p.parent.name.text, imported: p.name.text });
        }
        imports.push({ spec: arg.text, names, line: line(n.getStart(sf)), dynamic: isDyn });
      }
    } else if ((ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isJsxText(n))
      && !ts.isImportDeclaration(n.parent) && !ts.isExportDeclaration(n.parent)) {
      const t = n.text.trim();
      if (t.length >= 3 && t.length <= 80 && /[a-z]/i.test(t) && strings.size < 400) strings.add(t);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);

  // Per function: which identifiers it calls / reads (resolved later against imports and locals).
  const importLocals = new Set(imports.flatMap((i) => i.names.map((n) => n.local)));
  for (const k of importLocals) delete state[k]; // require() bindings are imports, not module state
  const topNames = new Set([...Object.keys(state), ...functions.map((f) => f.name)]);
  for (const f of functions) {
    const locals = new Set();
    const calls = new Set();
    const uses = new Set();
    const strs = new Set();
    const callUse = {}; // call name -> what the caller does with the result
    const instOf = new Map(); // local variable -> class it was made from
    let returns = false, throws = false;
    const cls = f.kind === 'method' || f.kind === 'member' ? f.name.split('.')[0] : null;
    const walk = (n) => {
      if ((ts.isVariableDeclaration(n) || ts.isParameter(n) || ts.isBindingElement(n)) && n.name) bindingNames(n.name).forEach((x) => locals.add(x));
      // const x = new Foo(): calls on x are calls of Foo's methods.
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && ts.isNewExpression(n.initializer) && ts.isIdentifier(n.initializer.expression)) instOf.set(n.name.text, n.initializer.expression.text);
      if ((ts.isFunctionDeclaration(n) || ts.isClassDeclaration(n)) && n.name) locals.add(n.name.text);
      if (ts.isCallExpression(n) || ts.isNewExpression(n)) {
        let c = n.expression;
        // fn.call(...) / fn.apply(...) / fn.bind(...) are calls of fn
        if (ts.isPropertyAccessExpression(c) && /^(call|apply|bind)$/.test(c.name.text)) c = c.expression;
        let name = null;
        if (ts.isIdentifier(c)) name = c.text;
        else if (ts.isPropertyAccessExpression(c)) {
          if (c.expression.kind === ts.SyntaxKind.ThisKeyword && cls) name = `${cls}.${c.name.text}`;
          else if (ts.isIdentifier(c.expression)) {
            const recv = c.expression.text;
            const klass = instOf.get(recv) || (!locals.has(recv) && state[recv]?.inst);
            name = klass ? `${klass}.${c.name.text}` : `${recv}.${c.name.text}`;
          }
        }
        if (name) { calls.add(name); (callUse[name] ||= new Set()).add(useOf(n)); }
      }
      if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
        const tag = n.tagName.getText(sf);
        if (/^[A-Z]/.test(tag)) calls.add(tag);
      }
      if (ts.isIdentifier(n) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)) uses.add(n.text);
      if (ts.isReturnStatement(n) && n.expression) returns = true;
      if (ts.isThrowStatement(n)) throws = true;
      // Literals worth quoting in a summary: routes, messages, event names.
      if ((ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) && strs.size < 4 && !ts.isImportDeclaration(n.parent)) {
        const t = n.text.trim();
        if (t.length >= 3 && t.length <= 48 && (/^\/[\w/:.-]*$/.test(t) || /^[A-Za-z][\w.,!?' -]*[a-z][\w.,!?' -]*$/.test(t) && t.includes(' '))) strs.add(t);
      }
      ts.forEachChild(n, walk);
    };
    f.node.parameters?.forEach((p) => walk(p));
    if (f.node.body) walk(f.node.body);
    const free = (x) => !locals.has(x.split('.')[0]);
    f.calls = [...calls].filter(free);
    f.callUse = Object.fromEntries(f.calls.filter((c) => callUse[c]).map((c) => [c, [...callUse[c]]]));
    f.usesState = [...uses].filter((u) => free(u) && state[u] && !importLocals.has(u) && !state[u].cls);
    f.usesMutable = f.usesState.filter((u) => state[u].mutable);
    f.usesLocalFns = [...uses].filter((u) => free(u) && topNames.has(u) && !state[u] && u !== f.name);
    f.returns = returns; f.throws = throws; f.strs = [...strs];
    const paramNames = (f.node.parameters || []).flatMap((p) => bindingNames(p.name));
    f.behavior = analyzeBody(ts, f.node, sf, paramNames, Object.fromEntries(Object.entries(state).filter(([, v]) => v.coll).map(([k, v]) => [k, v.coll])));
    if (!f.node.body || !ts.isBlock(f.node.body)) f.returns = true; // arrow with expression body
    delete f.node;
  }

  const loc = src.split('\n').length;
  // The file's header is the first comment block at the top of the file (after a shebang). When the
  // file has several blocks before its first statement, the first one describes the file; the
  // last one, if it touches the first function, documents that function.
  const st0 = sf.statements[0];
  const shebang = ts.getShebang ? ts.getShebang(sf.text) : null;
  const all = ts.getLeadingCommentRanges(sf.text, shebang ? shebang.length : 0) || [];
  let header = '';
  if (all.length) {
    let end = 0;
    while (end + 1 < all.length && all[end].kind === ts.SyntaxKind.SingleLineCommentTrivia && all[end + 1].kind === ts.SyntaxKind.SingleLineCommentTrivia
      && /^[ \t]*\r?\n[ \t]*$/.test(sf.text.slice(all[end].end, all[end + 1].pos))) end++;
    const raw = sf.text.slice(all[0].pos, all[end].end);
    header = raw.replace(/^\/\*\*?|\*\/$/g, '').replace(/^[ \t]*\*[ \t]?/gm, '').replace(/^[ \t]*\/\/[ \t]?/gm, '')
      .split('\n').map((x) => x.trim()).filter((x) => x && !x.startsWith('@')).join(' ').slice(0, 1000);
    const onlyBlock = end === all.length - 1;
    const firstFn = st0 && functions.find((fn) => fn.line === line(st0.getStart(sf)));
    if (onlyBlock && firstFn && firstFn.doc && firstFn.doc === header.slice(0, firstFn.doc.length)) {
      // One block touching the first function: a JSDoc block attached directly is that function's doc.
      const isJsdoc = sf.text.startsWith('/**', all[0].pos);
      if (!isJsdoc || /\n[ \t]*\r?\n/.test(sf.text.slice(all[end].end, st0.getStart(sf)))) firstFn.doc = '';
      else header = '';
    }
  }
  // Plain arrays, not Sets: results are cached as JSON (src/filecache.js).
  return { imports, reexports, exports: exportsMap, state, functions, strings: [...strings], loc, header, idCount, memberUses: Object.fromEntries(Object.entries(memberUses).map(([k, v]) => [k, [...v]])), memberCount };
}

module.exports = { parseFile };
