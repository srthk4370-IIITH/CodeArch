// Tree-sitter adapter: one generic extractor + small per-language rules.
// Output matches parse.js so the graph pipeline stays language agnostic:
// { imports, exports, state, functions, strings, loc, header, idCount, pkg, types }
const path = require('path');
const fs = require('fs');

function pkgDir(name) {
  try { return path.dirname(require.resolve(name + '/package.json')); } catch {}
  for (let d = __dirname; d !== path.dirname(d); d = path.dirname(d)) {
    const p = path.join(d, 'node_modules', name);
    if (fs.existsSync(p)) return p;
  }
  throw new Error(`Missing dependency ${name}`);
}

let TS = null;
const loaded = {};
async function language(grammar) {
  if (!TS) {
    // Note: run node with --liftoff-only (bin/codearch.js re-execs itself with it). V8's optimizing
    // wasm tier crashed with "Fatal process out of memory: Zone" once several grammars were loaded.
    TS = require('web-tree-sitter');
    await TS.Parser.init();
  }
  if (!loaded[grammar]) {
    const lang = await TS.Language.load(path.join(pkgDir('tree-sitter-wasms'), 'out', `tree-sitter-${grammar}.wasm`));
    const parser = new TS.Parser();
    parser.setLanguage(lang);
    loaded[grammar] = parser;
  }
  return loaded[grammar];
}

/* ---------- generic helpers ---------- */
const ID = /^(identifier|simple_identifier|field_identifier|type_identifier|name|constant|property_identifier|namespace_identifier|package_identifier|variable_name|bound_identifier)$/;
const field = (n, ...names) => { for (const k of names) { const c = n.childForFieldName(k); if (c) return c; } return null; };
const kids = (n) => { const out = []; for (let i = 0; i < n.namedChildCount; i++) out.push(n.namedChild(i)); return out; };
const idText = (n) => n.text.replace(/^\$/, '');
function firstId(n, skipTypes = false) {
  for (const c of kids(n)) if (ID.test(c.type) && !(skipTypes && c.type === 'type_identifier')) return idText(c);
  return null;
}
function nameOf(n) {
  if (!n) return null;
  if (ID.test(n.type)) return idText(n);
  const f = field(n, 'name');
  if (f && f.id !== n.id) return nameOf(f);
  return firstId(n);
}
function declName(n) {
  if (!n) return null;
  if (ID.test(n.type) && n.type !== 'type_identifier') return idText(n);
  const f = field(n, 'name', 'left', 'pattern', 'declarator', 'bound_identifier');
  if (f) return declName(f);
  for (const c of kids(n)) if (/declarator|var_spec|variable_declaration|property_element|initialized_identifier|variable_list|^variable$|const_spec/.test(c.type)) return declName(c);
  return firstId(n, true);
}
function* walk(root, skip) {
  const stack = [root];
  while (stack.length) {
    const n = stack.pop();
    yield n;
    if (skip && n !== root && skip(n)) continue;
    for (let i = n.namedChildCount - 1; i >= 0; i--) stack.push(n.namedChild(i));
  }
}
const lastSeg = (t) => (/^[\w$:.\\]+$/.test(t) ? t.split(/::|\.|\\/).filter(Boolean).pop() : null);
function joinCallee(o, p) {
  const prop = p && (ID.test(p.type) ? idText(p) : nameOf(p));
  if (!prop) return null;
  if (!o) return prop;
  const ot = o.text;
  const obj = /^(self|this|\$this|@)$/.test(ot) || /^(self|this)$/.test(o.type) ? 'this' : ID.test(o.type) ? idText(o) : lastSeg(ot);
  return obj ? `${obj}.${prop}` : prop;
}
const OBJ = ['object', 'operand', 'expression', 'value', 'scope', 'path', 'target', 'table', 'argument', 'receiver'];
const PROP = ['attribute', 'field', 'name', 'member', 'suffix', 'method'];
function calleeName(c) {
  if (!c) return null;
  if (ID.test(c.type)) return idText(c);
  if (c.type === 'navigation_expression') {
    const t = c.namedChild(0), s = c.namedChild(1);
    return joinCallee(t, s && (field(s, 'suffix') || s.namedChild(0)));
  }
  const p = field(c, ...PROP);
  return p ? joinCallee(field(c, ...OBJ), p) : null;
}
const defaultCallee = (n) => {
  const f = field(n, 'function');
  if (f) return calleeName(f);
  const viaFields = calleeName(n);
  return viaFields || (n.namedChild(0) ? calleeName(n.namedChild(0)) : null);
};
function cleanComment(t) {
  return t.replace(/^\s*(\/\*\*?|\/\/\/?|#+|--+|\*)\s?/gm, '').replace(/\*\/\s*$/, '').replace(/<\/?\w+>/g, '')
    .split('\n').map((s) => s.trim()).filter((s) => s && !s.startsWith('@')).join(' ').slice(0, 240);
}
function docOf(n, root) {
  const lines = [];
  let p = n.previousNamedSibling, row = n.startPosition.row;
  // Leading comments (C-style docs, #, //, ///), directly adjacent.
  while (p && /comment/.test(p.type) && p.endPosition.row >= row - 1) { lines.unshift(p.text); row = p.startPosition.row; p = p.previousNamedSibling; }
  if (lines.length) return cleanComment(lines.join('\n'));
  // Python style docstring.
  const body = field(n, 'body');
  const first = body?.namedChild(0);
  if (first?.type === 'expression_statement' && first.namedChild(0)?.type === 'string') return cleanComment(first.namedChild(0).text.replace(/^[rbuf]*("""|'''|"|')|("""|'''|"|')$/gi, ''));
  return '';
}
// What the caller does with a call's result, from the node the call sits in. Node type names
// differ by grammar but share words (assignment, return, if, for, argument, statement).
function tsUseOf(call) {
  let n = call, p = call.parent;
  while (p && /^(parenthesized_expression|await|await_expression|try_expression|reference_expression|unary_expression|expression_list)$/.test(p.type) && !/^(not|!)/.test(p.text)) { n = p; p = p.parent; }
  if (!p) return 'uses';
  const t = p.type;
  if (/^(expression_statement|call_statement|go_statement|defer_statement)$/.test(t)) return 'runs';
  if (/assignment|declaration|declarator|let_|short_var|variable|binding|var_spec|const_spec/.test(t)) return 'keeps';
  if (/^return/.test(t)) return 'returns';
  if (/^(argument_list|arguments|value_argument|keyword_argument)$/.test(t)) return 'passes on';
  if (/^(if_statement|if_expression|while_statement|conditional_expression|elif_clause|boolean_operator|not_operator|comparison_operator|binary_expression)$/.test(t) && p.childForFieldName?.('condition') !== null) {
    if (/^(binary_expression)$/.test(t) && !/[=<>!&|]/.test(p.text.slice(n.endIndex - p.startIndex, n.endIndex - p.startIndex + 4))) return 'uses';
    return 'checks';
  }
  if (/^(for_statement|for_in_statement|for_expression|range_clause|for_range_loop|foreach_statement)$/.test(t)) return 'loops over';
  if (/^(attribute|field_expression|selector_expression|member_access_expression|subscript|index_expression|subscript_expression)$/.test(t)) return 'reads from';
  if (/^(interpolation|string|formatted_string|template_substitution)$/.test(t)) return 'builds text with';
  if (/^(list|tuple|dictionary|pair|array|composite_literal|literal_value)$/.test(t)) return 'collects';
  return 'uses';
}

// What a function body does, for languages parsed with Tree-sitter: the same facts the TypeScript
// path gives (src/behavior.js), read from node types that mean the same thing across grammars.
const LOOP = /^(for|while|loop|do|repeat|foreach|enhanced_for)_?(statement|expression|in_statement|range_statement)?$|^for_in_statement$|^for_range_loop$|^foreach_statement$/;
const THROW = /^(raise_statement|throw_statement|throw_expression)$/;
const TRY = /^(try_statement|try_expression|begin_block|rescue|catch_clause|try_block)$/;
const RETURN = /^(return_statement|return_expression)$/;
function bodyFacts(body, calls, lang, params) {
  const { effectsOfCalls } = require('../behavior');
  const loops = [], throwsMsgs = [], returns = new Set(), keys = new Set(), builds = new Set(), feat = new Set();
  let guards = 0, awaits = 0, catches = false;
  const plain = (t) => (t && /^[\w$.]+$/.test(t) && t.length <= 32 ? t : 'a list it computes');
  const shape = (n) => {
    if (!n) return null;
    const t = n.type;
    if (/^(dictionary|object|map_literal|hash|composite_literal|struct_expression)$/.test(t)) {
      for (const c of n.namedChildren || []) { const k = c.childForFieldName?.('key') || c.namedChild?.(0); if (k && /pair|keyed_element|field_initializer|key_value/.test(c.type)) keys.add(String(k.text).replace(/^["']|["']$/g, '').slice(0, 24)); }
      return 'an object';
    }
    if (/^(list|array|array_expression|list_comprehension|tuple|slice_literal|array_literal|vec_macro)$/.test(t)) return 'a list';
    if (/string|template/.test(t)) return 'text';
    if (/^(true|false|boolean|comparison_operator|not_operator|boolean_operator)$/.test(t)) return 'yes or no';
    if (/^(integer|float|number|int_literal|float_literal|integer_literal)$/.test(t) || /^binary_(operator|expression)$/.test(t) && /[-*/%]/.test(n.text)) return 'a number';
    if (/^(none|nil|null|unit_expression)$/.test(t)) return null;
    if (/call/.test(t)) { const fnNode = n.childForFieldName?.('function') || n.namedChild?.(0); return `the result of ${String(fnNode?.text || 'a call').split('(')[0].slice(-30)}()`; }
    if (t === 'identifier' && params?.has(n.text)) return `its ${n.text} argument`;
    return 'a value';
  };
  const stack = [body];
  while (stack.length) {
    const n = stack.pop();
    if (!n) continue;
    const t = n.type;
    if (LOOP.test(t)) {
      const target = n.childForFieldName?.('right') || n.childForFieldName?.('value') || n.childForFieldName?.('iterable') || n.childForFieldName?.('collection');
      loops.push(target ? plain(target.text) : 'a counter or condition');
    }
    if (THROW.test(t)) { const str = [...(n.namedChildren || [])].flatMap((c) => [c, ...(c.namedChildren || []), ...((c.namedChildren || []).flatMap((d) => d.namedChildren || []))]).find((c) => /string/.test(c.type)); throwsMsgs.push(str ? str.text.replace(/^[a-z]*["'`]+|["'`]+$/g, '').slice(0, 60) : 'an error'); }
    if (TRY.test(t)) { catches = true; feat.add('try-catch'); }
    if (/await/.test(t)) { awaits++; feat.add('async'); }
    if (/^yield/.test(t)) feat.add('generator');
    if (/^(lambda|closure_expression|func_literal|anonymous_function|arrow_function)$/.test(t)) feat.add('callback');
    if (/comprehension$/.test(t)) builds.add(/dictionary/.test(t) ? 'a dict' : /set/.test(t) ? 'a set' : 'a list');
    if (RETURN.test(t)) {
      const v = n.namedChild?.(0);
      const sh = shape(v);
      if (sh) returns.add(sh);
      if (/^(if_statement|if_expression)$/.test(n.parent?.type) || /^(if_statement|if_expression)$/.test(n.parent?.parent?.type)) guards++;
    }
    for (let i = (n.namedChildCount || 0) - 1; i >= 0; i--) stack.push(n.namedChild(i));
  }
  for (const c of calls) {
    if (/^(set|frozenset)$/.test(c)) builds.add('a set');
    if (/^(dict|defaultdict|OrderedDict|Counter)$/.test(c) || /^(make|HashMap::new|BTreeMap::new)$/.test(c)) builds.add('a map');
    if (/^re\./.test(c) || /^regexp\./.test(c) || /^Regex::new$/.test(c)) feat.add('regex');
    if (/^json\./.test(c)) feat.add('json');
  }
  return {
    effects: effectsOfCalls(calls, lang), loops: [...new Set(loops)].slice(0, 4), builds: [...builds].slice(0, 3), changesArgs: [],
    returns: [...returns].slice(0, 3), returnKeys: [...keys].slice(0, 6), throws: [...new Set(throwsMsgs)].slice(0, 2), guards, awaits, catches,
    features: [...feat], apis: calls.slice(0, 40),
  };
}

const stripQuotes = (t) => t.replace(/^[@$]?[rbfuRBFU]{0,2}("""|'''|["'`])/, '').replace(/("""|'''|["'`])$/, '');
const strOf = (n) => (n ? stripQuotes(n.text) : '');

/* ---------- per-language rules ---------- */
// fn: function-like node types; cls: container types (methods become Container.name);
// call: call node types; state: module/class level declaration types;
// imports(root, src): [{ spec, names:[{local, imported}], line, kind }]
// pkg(root): declared package/namespace; exported(node, name): visibility rule.
const notPrivate = (n, name) => !/\bprivate\b/.test(n.text.slice(0, Math.max(0, n.text.indexOf(name))));
const line = (n) => n.startPosition.row + 1;
const LANGS = {
  python: {
    grammar: 'python', exts: ['.py', '.pyi'],
    fn: ['function_definition'], cls: ['class_definition'], call: ['call'], state: ['expression_statement'],
    // Assignments only; type variables and aliases (T = TypeVar(...), Alias = Union[...]) are not state.
    stateFilter: (n) => n.namedChild(0)?.type === 'assignment' && !/^\s*[\w.]*(TypeVar|NewType|ParamSpec|TypeAlias|Union|Optional|Callable|Literal)\b/.test(field(n.namedChild(0), 'right')?.text || ''),
    immutable: (n, name) => /^[A-Z][A-Z0-9_]*$/.test(name),
    exported: (n, name) => !name.split('.').pop().startsWith('_'),
    imports(root) {
      const out = [];
      // Imports anywhere: under `if TYPE_CHECKING:` they are type only; inside functions they are lazy (dynamic).
      const ctx = (n) => {
        let typeOnly = false, dynamic = false;
        for (let p = n.parent; p; p = p.parent) {
          if (p.type === 'if_statement' && /TYPE_CHECKING/.test(field(p, 'condition')?.text || '')) typeOnly = true;
          if (p.type === 'function_definition') dynamic = true;
        }
        return { typeOnly, dynamic };
      };
      for (const n of walk(root, (x) => /import/.test(x.type))) {
        const before = out.length;
        if (n.type === 'import_statement') {
          for (const c of kids(n)) {
            const dotted = c.type === 'aliased_import' ? field(c, 'name') : c;
            const alias = c.type === 'aliased_import' ? field(c, 'alias')?.text : null;
            if (dotted) out.push({ spec: dotted.text, names: [{ local: alias || dotted.text.split('.')[0], imported: alias ? '*' : '*', module: true }], line: line(n) });
          }
        } else if (n.type === 'import_from_statement') {
          const mod = field(n, 'module_name');
          const names = [];
          for (const c of n.childrenForFieldName ? n.childrenForFieldName('name') : []) {
            const nm = c.type === 'aliased_import' ? field(c, 'name').text : c.text;
            names.push({ local: c.type === 'aliased_import' ? field(c, 'alias').text : nm.split('.').pop(), imported: nm });
          }
          if (kids(n).some((c) => c.type === 'wildcard_import')) names.push({ local: '*', imported: '*' });
          if (mod) out.push({ spec: mod.text, names, line: line(n), from: true });
        }
        if (out.length > before) { const c = ctx(n); for (let i = before; i < out.length; i++) Object.assign(out[i], c); }
      }
      return out;
    },
  },
  go: {
    grammar: 'go', exts: ['.go'],
    fn: ['function_declaration', 'method_declaration'], cls: [], call: ['call_expression'], state: ['var_declaration', 'const_declaration'],
    immutable: (n) => n.type === 'const_declaration',
    container: (n) => {
      if (n.type !== 'method_declaration') return null;
      for (const x of walk(field(n, 'receiver'))) if (x.type === 'type_identifier') return x.text;
      return null;
    },
    exported: (n, name) => /^[A-Z]/.test(name.split('.').pop()),
    samePackage: true,
    imports(root) {
      const out = [];
      for (const n of walk(root)) if (n.type === 'import_spec') {
        const spec = strOf(field(n, 'path'));
        const alias = field(n, 'name')?.text;
        out.push({ spec, names: [{ local: alias || spec.split('/').pop(), imported: '*', module: true }], line: line(n) });
      }
      return out;
    },
  },
  java: {
    grammar: 'java', exts: ['.java'],
    fn: ['method_declaration', 'constructor_declaration'], cls: ['class_declaration', 'interface_declaration', 'enum_declaration', 'record_declaration'],
    call: ['method_invocation', 'object_creation_expression'], state: ['field_declaration'],
    immutable: (n) => /\bfinal\b/.test(n.text.split('=')[0]),
    exported: notPrivate, samePackage: true,
    pkg: (root) => kids(root).find((c) => c.type === 'package_declaration')?.namedChild(0)?.text,
    callee: (n) => (n.type === 'object_creation_expression' ? nameOf(field(n, 'type')) : defaultCallee(n)),
    imports(root) {
      return kids(root).filter((c) => c.type === 'import_declaration').map((n) => {
        const id = n.namedChild(0)?.text || '';
        const wild = kids(n).some((c) => c.type === 'asterisk');
        return { spec: wild ? id + '.*' : id, names: wild ? [] : [{ local: id.split('.').pop(), imported: id.split('.').pop() }], line: line(n), fqn: true };
      });
    },
  },
  kotlin: {
    grammar: 'kotlin', exts: ['.kt', '.kts'],
    fn: ['function_declaration'], cls: ['class_declaration', 'object_declaration'], call: ['call_expression'], state: ['property_declaration'],
    immutable: (n) => /^\s*(\w+\s+)*val\b/.test(n.text),
    fnName: (n) => firstId(n), clsName: (n) => firstId(n),
    exported: notPrivate, samePackage: true,
    pkg: (root) => kids(root).find((c) => c.type === 'package_header')?.namedChild(0)?.text,
    imports(root) {
      const out = [];
      for (const n of walk(root)) if (n.type === 'import_header') {
        const id = n.namedChild(0)?.text || '';
        const wild = /\.\*$/.test(n.text) || kids(n).some((c) => c.type === 'wildcard_import');
        out.push({ spec: wild ? id + '.*' : id, names: wild ? [] : [{ local: id.split('.').pop(), imported: id.split('.').pop() }], line: line(n), fqn: true });
      }
      return out;
    },
  },
  scala: {
    grammar: 'scala', exts: ['.scala', '.sc'],
    fn: ['function_definition'], cls: ['class_definition', 'object_definition', 'trait_definition'], call: ['call_expression'], state: ['var_definition', 'val_definition'],
    immutable: (n) => n.type === 'val_definition',
    exported: notPrivate, samePackage: true,
    pkg: (root) => kids(root).find((c) => c.type === 'package_clause') && field(kids(root).find((c) => c.type === 'package_clause'), 'name')?.text,
    imports(root) {
      return [...walk(root)].filter((n) => n.type === 'import_declaration').map((n) => {
        const id = field(n, 'path')?.text || n.namedChild(0)?.text || '';
        return { spec: id, names: [{ local: id.split('.').pop(), imported: id.split('.').pop() }], line: line(n), fqn: true };
      });
    },
  },
  csharp: {
    grammar: 'c_sharp', exts: ['.cs'],
    fn: ['method_declaration', 'constructor_declaration', 'local_function_statement'], cls: ['class_declaration', 'struct_declaration', 'interface_declaration', 'record_declaration'],
    call: ['invocation_expression', 'object_creation_expression'], state: ['field_declaration'],
    immutable: (n) => /\b(readonly|const)\b/.test(n.text.split('=')[0]),
    exported: notPrivate, samePackage: true,
    callee: (n) => (n.type === 'object_creation_expression' ? nameOf(field(n, 'type')) : defaultCallee(n)),
    pkg: (root) => { for (const n of walk(root)) if (/namespace_declaration$/.test(n.type)) return field(n, 'name')?.text; return null; },
    imports(root) {
      return [...walk(root)].filter((n) => n.type === 'using_directive').map((n) => ({ spec: (field(n, 'name') || n.namedChild(n.namedChildCount - 1))?.text || '', names: [], line: line(n), namespace: true }));
    },
  },
  rust: {
    grammar: 'rust', exts: ['.rs'],
    fn: ['function_item'], cls: ['impl_item', 'trait_item'], call: ['call_expression', 'macro_invocation'], state: ['static_item', 'const_item'],
    immutable: (n) => n.type === 'const_item' || !kids(n).some((c) => c.type === 'mutable_specifier'),
    clsName: (n) => (n.type === 'impl_item' ? nameOf(field(n, 'type')) : nameOf(field(n, 'name'))),
    // Unit tests live inline in `#[cfg(test)] mod tests { ... }`: not part of the architecture.
    skip: (n) => n.type === 'mod_item' && (field(n, 'name')?.text === 'tests' || /cfg\(test\)/.test(n.previousNamedSibling?.type === 'attribute_item' ? n.previousNamedSibling.text : '')),
    exported: (n) => kids(n).some((c) => c.type === 'visibility_modifier'),
    callee: (n) => (n.type === 'macro_invocation' ? null : defaultCallee(n)),
    imports(root) {
      const out = [];
      const flatten = (n, prefix) => {
        if (!n) return;
        if (n.type === 'scoped_use_list') { const p = field(n, 'path')?.text || ''; for (const c of kids(field(n, 'list'))) flatten(c, prefix ? `${prefix}::${p}` : p); }
        else if (n.type === 'use_list') kids(n).forEach((c) => flatten(c, prefix));
        else if (n.type === 'use_as_clause') { const p = field(n, 'path').text; out.push({ spec: prefix ? `${prefix}::${p}` : p, alias: field(n, 'alias')?.text }); }
        else if (n.type === 'use_wildcard') out.push({ spec: (prefix ? `${prefix}::` : '') + (n.namedChild(0)?.text || ''), wild: true });
        else out.push({ spec: prefix ? `${prefix}::${n.text}` : n.text });
      };
      for (const n of kids(root)) {
        if (n.type === 'use_declaration') {
          const before = out.length;
          flatten(field(n, 'argument'), '');
          for (let i = before; i < out.length; i++) {
            const o = out[i];
            const last = o.spec.split('::').pop();
            o.names = o.wild ? [{ local: '*', imported: '*' }] : [{ local: o.alias || last, imported: last }];
            o.line = line(n);
          }
        } else if (n.type === 'mod_item' && !field(n, 'body')) {
          const name = field(n, 'name').text;
          out.push({ spec: `mod:${name}`, names: [{ local: name, imported: '*', module: true }], line: line(n) });
        }
      }
      return out;
    },
  },
  c: {
    grammar: 'c', exts: ['.c', '.h'],
    fn: ['function_definition'], cls: [], call: ['call_expression'], state: ['declaration'],
    stateFilter: (n) => !kids(n).some((c) => c.type === 'function_declarator') && ![...walk(n)].some((x) => x.type === 'function_declarator'),
    immutable: (n) => /\bconst\b/.test(n.text.split('=')[0]),
    fnName: cDeclName, container: cContainer,
    exported: (n) => !/^\s*static\b/.test(n.text),
    globalCalls: true,
    imports: cIncludes,
  },
  cpp: {
    grammar: 'cpp', exts: ['.cpp', '.cc', '.cxx', '.hpp', '.hh', '.hxx', '.ipp'],
    fn: ['function_definition'], cls: ['class_specifier', 'struct_specifier'], call: ['call_expression'], state: ['declaration'],
    stateFilter: (n) => ![...walk(n)].some((x) => x.type === 'function_declarator'),
    immutable: (n) => /\b(const|constexpr)\b/.test(n.text.split('=')[0]),
    fnName: cDeclName, container: cContainer,
    exported: (n) => !/^\s*static\b/.test(n.text),
    globalCalls: true,
    imports: cIncludes,
  },
  ruby: {
    grammar: 'ruby', exts: ['.rb', '.rake'],
    fn: ['method', 'singleton_method'], cls: ['class', 'module'], call: ['call'], state: ['assignment'],
    stateFilter: (n) => n.parent?.type === 'program',
    immutable: (n) => field(n, 'left')?.type === 'constant',
    exported: () => true, globalCalls: true,
    imports(root) {
      const out = [];
      for (const n of walk(root)) if (n.type === 'call' && !field(n, 'receiver')) {
        const m = field(n, 'method')?.text;
        if (!/^(require|require_relative|load|autoload)$/.test(m || '')) continue;
        const arg = [...walk(field(n, 'arguments') || n)].find((x) => x.type === 'string');
        if (arg) out.push({ spec: strOf(arg), names: [], line: line(n), relative: m === 'require_relative' });
      }
      return out;
    },
  },
  php: {
    grammar: 'php', exts: ['.php'],
    fn: ['function_definition', 'method_declaration'], cls: ['class_declaration', 'trait_declaration', 'interface_declaration'],
    call: ['function_call_expression', 'member_call_expression', 'scoped_call_expression', 'object_creation_expression'], state: ['property_declaration', 'const_declaration'],
    immutable: (n) => n.type === 'const_declaration' || /\breadonly\b/.test(n.text),
    exported: notPrivate, samePackage: true,
    callee: (n) => (n.type === 'object_creation_expression' ? firstId(n) : defaultCallee(n)),
    pkg: (root) => { for (const n of walk(root)) if (n.type === 'namespace_definition') return field(n, 'name')?.text; return null; },
    imports(root) {
      const out = [];
      for (const n of walk(root)) {
        if (n.type === 'namespace_use_clause') {
          const id = n.namedChild(0)?.text || '';
          out.push({ spec: id, names: [{ local: id.split('\\').pop(), imported: id.split('\\').pop() }], line: line(n), fqn: true });
        } else if (/^(require|include)(_once)?_expression$/.test(n.type)) {
          const s = [...walk(n)].find((x) => /string/.test(x.type));
          if (s) out.push({ spec: strOf(s), names: [], line: line(n), relative: true });
        }
      }
      return out;
    },
  },
  swift: {
    grammar: 'swift', exts: ['.swift'],
    fn: ['function_declaration', 'init_declaration'], cls: ['class_declaration', 'protocol_declaration'], call: ['call_expression'], state: ['property_declaration'],
    immutable: (n) => /^\s*(\w+\s+)*let\b/.test(n.text),
    exported: notPrivate, samePackage: true, globalCalls: true,
    imports(root) {
      return kids(root).filter((c) => c.type === 'import_declaration').map((n) => ({ spec: n.namedChild(0)?.text || '', names: [], line: line(n), moduleImport: true }));
    },
  },
  zig: {
    grammar: 'zig', exts: ['.zig'],
    fn: ['function_declaration'], cls: [], call: ['call_expression'], state: ['variable_declaration'],
    stateFilter: (n) => n.parent?.type === 'source_file' && !/@import/.test(n.text),
    immutable: (n) => /^\s*(pub\s+)?const\b/.test(n.text),
    exported: (n) => /^\s*pub\b/.test(n.text),
    imports(root) {
      const out = [];
      for (const n of kids(root)) if (n.type === 'variable_declaration' && /@import\(/.test(n.text)) {
        const m = n.text.match(/@import\(\s*"([^"]+)"/);
        if (m) out.push({ spec: m[1], names: [{ local: firstId(n), imported: '*', module: true }], line: line(n), relative: true });
      }
      return out;
    },
  },
  lua: {
    grammar: 'lua', exts: ['.lua'],
    fn: ['function_definition_statement', 'local_function_definition_statement', 'function_declaration'], cls: [], call: ['call', 'function_call'], state: ['variable_assignment'],
    stateFilter: (n) => n.parent?.type === 'chunk',
    immutable: () => false,
    fnName: (n) => { const f = field(n, 'name'); if (!f) return firstId(n); const t = field(f, 'table'), k = field(f, 'field', 'method'); return t && k ? `${t.text}.${k.text}` : f.text; },
    exported: (n) => n.type !== 'local_function_definition_statement',
    // The bundled Lua grammar trips on require("x"), so imports come from a regex.
    imports(root, src) {
      const out = [];
      const re = /(?:local\s+(\w+)\s*=\s*)?require\s*\(?\s*["']([^"']+)["']/g;
      let m;
      while ((m = re.exec(src))) out.push({ spec: m[2], names: m[1] ? [{ local: m[1], imported: '*', module: true }] : [], line: src.slice(0, m.index).split('\n').length });
      return out;
    },
  },
  dart: {
    grammar: 'dart', exts: ['.dart'],
    fn: ['function_signature'], cls: ['class_definition', 'mixin_declaration', 'extension_declaration'], call: [], state: ['initialized_identifier_list'],
    immutable: (n) => /\b(final|const)\b/.test(n.parent?.text.split('=')[0] || ''),
    body: (n) => {
      const host = n.parent?.type === 'method_signature' ? n.parent : n;
      return host.nextNamedSibling?.type === 'function_body' ? host.nextNamedSibling : null;
    },
    docHost: (n) => (n.parent?.type === 'method_signature' ? n.parent : n),
    exported: (n, name) => !name.split('.').pop().startsWith('_'),
    // Dart has no call node: an identifier followed by selector(argument_part) is a call.
    calls(body) {
      const out = [];
      for (const n of walk(body)) {
        const cs = kids(n);
        for (let i = 0; i < cs.length - 1; i++) {
          if (cs[i + 1].type !== 'selector' || cs[i + 1].namedChild(0)?.type !== 'argument_part') continue;
          if (cs[i].type === 'identifier') {
            const prev = cs[i - 1];
            out.push(prev && prev.type === 'identifier' ? cs[i].text : cs[i].text);
          } else if (cs[i].type === 'selector' && cs[i].namedChild(0)?.type === 'unconditional_assignable_selector') {
            const obj = cs[i - 1]?.type === 'identifier' ? cs[i - 1].text : null;
            const nm = cs[i].namedChild(0).namedChild(0)?.text;
            if (nm) out.push(obj ? `${obj}.${nm}` : nm);
          }
        }
      }
      return out;
    },
    imports(root) {
      const out = [];
      for (const n of walk(root)) if (n.type === 'import_specification') {
        const uri = [...walk(n)].find((x) => x.type === 'string_literal');
        const alias = kids(n).find((c) => c.type === 'identifier')?.text;
        if (uri) out.push({ spec: strOf(uri), names: alias ? [{ local: alias, imported: '*', module: true }] : [], line: line(n) });
      }
      return out;
    },
  },
};

function cDeclName(n) {
  let d = field(n, 'declarator');
  while (d && d.type !== 'function_declarator' && field(d, 'declarator')) d = field(d, 'declarator');
  const id = d && field(d, 'declarator');
  if (!id) return null;
  if (id.type === 'qualified_identifier') return nameOf(field(id, 'name'));
  return id.text.replace(/^[*&\s]+/, '');
}
function cContainer(n) {
  let d = field(n, 'declarator');
  while (d && d.type !== 'function_declarator' && field(d, 'declarator')) d = field(d, 'declarator');
  const id = d && field(d, 'declarator');
  return id?.type === 'qualified_identifier' ? lastSeg(field(id, 'scope')?.text || '') : null;
}
function cIncludes(root) {
  const out = [];
  for (const n of walk(root)) if (n.type === 'preproc_include') {
    const p = field(n, 'path');
    if (!p) continue;
    out.push({ spec: p.type === 'system_lib_string' ? p.text.slice(1, -1) : strOf(p), names: [], line: line(n), system: p.type === 'system_lib_string', include: true });
  }
  return out;
}

const EXT = {};
for (const [id, l] of Object.entries(LANGS)) { l.id = id; for (const e of l.exts) EXT[e] = l; }
const langOf = (file) => EXT[path.extname(file).toLowerCase()] || null;

/* ---------- extraction ---------- */
async function parseFileTS(filePath, src, lang = langOf(filePath)) {
  const parser = await language(lang.grammar);
  const tree = parser.parse(src);
  try { return extract(tree.rootNode, src, lang); } finally { tree.delete(); }
}

function extract(root, src, L) {
  const fnTypes = new Set(L.fn), clsTypes = new Set(L.cls), callTypes = new Set(L.call), stateTypes = new Set(L.state);
  const functions = [], state = {}, types = [], exportsMap = {};
  const imports = L.imports(root, src).filter((i) => i.spec);
  const importLocals = new Set(imports.flatMap((i) => (i.names || []).map((n) => n.local)));

  // Definitions: walk with a container stack (classes, impls) so methods get "Type.method" names.
  const visit = (n, container, depth) => {
    if (L.skip && L.skip(n)) return;
    if (clsTypes.has(n.type)) {
      const cname = (L.clsName ? L.clsName(n) : nameOf(field(n, 'name')) || firstId(n)) || 'anonymous';
      if (depth <= 4) { types.push(cname); exportsMap[cname] = cname; }
      for (const c of kids(n)) visit(c, cname, depth + 1);
      return;
    }
    if (fnTypes.has(n.type)) {
      let name = L.fnName ? L.fnName(n) : nameOf(field(n, 'name')) || firstId(n);
      if (!name) return;
      const owner = (L.container && L.container(n)) || container;
      if (owner && !name.includes('.')) name = `${owner}.${name}`;
      const body = L.body ? L.body(n) : (field(n, 'body') || n);
      const host = L.docHost ? L.docHost(n) : n;
      const params = (field(n, 'parameters') || kids(n).find((c) => /param/.test(c.type)) || (field(n, 'declarator') && [...walk(field(n, 'declarator'))].find((x) => x.type === 'parameter_list')));
      functions.push({
        name, line: line(host), end: (body || n).endPosition.row + 1,
        params: params ? params.text.replace(/^\(|\)$/g, '').replace(/\s+/g, ' ').trim().slice(0, 100) : '',
        doc: docOf(host, root), async: /^\s*(pub\s+)?(export\s+)?async\b/.test(n.text) || /\basync\b/.test(n.text.split('{')[0].split('\n')[0]),
        kind: owner ? 'method' : 'function', exported: L.exported ? L.exported(n, name) : true, _body: body, _node: n,
      });
      if (!owner && functions[functions.length - 1].exported) exportsMap[name] = name;
      return; // nested functions are folded into their parent
    }
    if (stateTypes.has(n.type) && (!L.stateFilter || L.stateFilter(n))) {
      const nm = declName(L.state.includes('expression_statement') ? n.namedChild(0) : n);
      if (nm && !importLocals.has(nm)) state[nm] = { mutable: !(L.immutable && L.immutable(n, nm)), line: line(n) };
      return;
    }
    for (const c of kids(n)) visit(c, container, depth + 1);
  };
  visit(root, null, 0);

  // Calls and state use per function.
  const stateNames = new Set(Object.keys(state));
  const topNames = new Set([...stateNames, ...functions.map((f) => f.name)]);
  for (const f of functions) {
    const params = new Set();
    const pnode = field(f._node, 'parameters');
    if (pnode) for (const x of walk(pnode)) if (ID.test(x.type) && x.type !== 'type_identifier') params.add(idText(x));
    const calls = new Set(), uses = new Set(), callUse = {};
    const cls = f.kind === 'method' ? f.name.slice(0, f.name.lastIndexOf('.')) : null;
    if (L.calls) for (const c of L.calls(f._body)) calls.add(c);
    for (const x of walk(f._body)) {
      if (callTypes.has(x.type)) {
        let c = L.callee ? L.callee(x) : defaultCallee(x);
        if (c && c.startsWith('this.') && cls) c = `${cls}.${c.slice(5)}`;
        if (c) { calls.add(c); (callUse[c] ||= new Set()).add(tsUseOf(x)); }
      } else if (ID.test(x.type) && stateNames.has(idText(x)) && !params.has(idText(x))) uses.add(idText(x));
    }
    f.calls = [...calls];
    f.callUse = Object.fromEntries(Object.entries(callUse).map(([k, v]) => [k, [...v]]));
    f.usesState = [...uses];
    f.usesMutable = f.usesState.filter((u) => state[u].mutable);
    f.usesLocalFns = f.calls.filter((c) => topNames.has(c) && c !== f.name);
    f.behavior = bodyFacts(f._body, f.calls, L.id, params);
    delete f._body; delete f._node;
  }

  // Strings (outermost string nodes) for feature search.
  const strings = new Set();
  for (const n of walk(root, (x) => /string/.test(x.type))) {
    if (!/string/.test(n.type) || /import|include|use/.test(n.parent?.type || '')) continue;
    const t = stripQuotes(n.text).trim();
    if (t.length >= 3 && t.length <= 80 && /[a-z]/i.test(t) && !/\n/.test(t)) strings.add(t);
    if (strings.size >= 400) break;
  }

  const idCount = {};
  for (const m of src.matchAll(/[A-Za-z_$][\w$]*/g)) idCount[m[0]] = (idCount[m[0]] || 0) + 1;
  const firstComment = kids(root).find((c) => /comment/.test(c.type));
  let header = firstComment && firstComment.startPosition.row < 3 ? cleanComment(firstComment.text) : '';
  // Python describes a module in a docstring: a string as the first statement, not a comment.
  const first = root.namedChild?.(0);
  if (!header && first?.type === 'expression_statement' && /string/.test(first.namedChild?.(0)?.type || '')) {
    header = stripQuotes(first.namedChild(0).text).replace(/\s+/g, ' ').trim().slice(0, 1000);
  }
  return {
    lang: L.id, imports, reexports: [], exports: exportsMap, state, functions, strings: [...strings],
    loc: src.split('\n').length, header, idCount, memberUses: {}, memberCount: {}, pkg: L.pkg ? L.pkg(root) || null : null, types,
  };
}

module.exports = { LANGS, langOf, parseFileTS };
