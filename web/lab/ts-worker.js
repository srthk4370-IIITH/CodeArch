// Parses source files with web-tree-sitter in a worker and counts function nodes per language.
// Same wasm grammars as the Node side (tree-sitter-wasms 0.1.13, web-tree-sitter 0.25.10).
import { Parser, Language } from '../vendor/tree-sitter/web-tree-sitter.js';

const BASE = new URL('../vendor/tree-sitter/', import.meta.url);
const JS_FN = ['function_declaration', 'generator_function_declaration', 'method_definition', 'arrow_function', 'function_expression', 'function', 'generator_function'];
// Function-like node types, the same ones src/lang/treesitter.js lists as `fn` (JS and TS come from the TypeScript compiler on the Node side).
const FN = {
  javascript: JS_FN, typescript: JS_FN, tsx: JS_FN,
  python: ['function_definition'], go: ['function_declaration', 'method_declaration'],
  java: ['method_declaration', 'constructor_declaration'], rust: ['function_item'], c: ['function_definition'],
};
const parsers = {};
let ready = null;

async function bytes(name) {
  const r = await fetch(new URL(name, BASE));
  if (!r.ok) throw new Error(`${name}: ${r.status}`);
  return new Uint8Array(await r.arrayBuffer());
}
async function init() {
  if (!ready) ready = (async () => { const t = performance.now(); const wasm = await bytes('tree-sitter.wasm'); await Parser.init({ wasmBinary: wasm }); return { ms: performance.now() - t, bytes: wasm.length }; })();
  return ready;
}
async function parserFor(grammar) {
  if (parsers[grammar]) return parsers[grammar];
  const t = performance.now();
  const wasm = await bytes(`tree-sitter-${grammar}.wasm`);
  const lang = await Language.load(wasm);
  const p = new Parser();
  p.setLanguage(lang);
  const types = FN[grammar].filter((x) => { try { return lang.idForNodeType(x, true) != null; } catch { return true; } });
  parsers[grammar] = { p, types, ms: performance.now() - t, bytes: wasm.length };
  return parsers[grammar];
}

self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'init') {
      const r = await init();
      self.postMessage({ type: 'ready', ms: r.ms, bytes: r.bytes });
    } else if (data.type === 'parse') {
      await init();
      const out = {}; const loaded = []; let errors = 0;
      const t0 = performance.now();
      for (const f of data.files) {
        const had = !!parsers[f.grammar];
        let P;
        try { P = await parserFor(f.grammar); } catch (e) { errors++; continue; }
        if (!had) loaded.push({ grammar: f.grammar, ms: P.ms, bytes: P.bytes });
        const o = (out[f.grammar] ||= { files: 0, fns: 0, bytes: 0, broken: 0 });
        try {
          const tree = P.p.parse(f.text);
          if (!tree) { errors++; continue; }
          o.files++; o.bytes += f.text.length;
          o.fns += P.types.length ? tree.rootNode.descendantsOfType(P.types).length : 0;
          if (tree.rootNode.hasError) o.broken++;
          tree.delete();
        } catch { errors++; }
      }
      self.postMessage({ type: 'parsed', id: data.id, out, loaded, errors, ms: performance.now() - t0 });
    }
  } catch (e) {
    self.postMessage({ type: 'error', id: data.id, message: String(e && e.message || e) });
  }
};
