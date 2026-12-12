// Multi-language checks: one tiny project per language under test/langs/<lang>.
const path = require('path');
const assert = require('assert');
const { analyze } = require('../src/analyze');

const edge = (g, a, b) => g.edges.some((e) => e.from === a && e.to === b);
const call = (g, from, to) => g.fnEdges.some((e) => e.from === from && e.to === to);

module.exports = async function langs(check) {
  const G = {};
  for (const l of ['python', 'go', 'java', 'rust', 'c', 'ruby', 'csharp', 'php', 'kotlin']) G[l] = await analyze(path.join(__dirname, 'langs', l));

  let g = G.python;
  check('py: test file filtered', () => assert(!g.files['tests/test_core.py']));
  check('py: absolute from-import edge', () => assert(edge(g, 'main.py', 'pkg/core.py')));
  check('py: relative import edge', () => assert(edge(g, 'pkg/core.py', 'pkg/util.py')));
  check('py: imported function call', () => assert(call(g, 'pkg/core.py#Engine.run', 'pkg/util.py#helper')));
  check('py: self method call', () => assert(call(g, 'pkg/core.py#Engine.run', 'pkg/core.py#Engine.step')));
  check('py: module alias call (import pkg.util as u)', () => assert(call(g, 'main.py#main', 'pkg/util.py#helper')));
  check('py: docstring', () => assert(/doubles/i.test(g.files['pkg/util.py'].functions[0].doc)));
  check('py: module state use', () => assert(g.files['pkg/core.py'].functions.find((f) => f.name === 'Engine.step').usesState.includes('_cache')));
  check('py: call usage read from the code', () => { const r = g.files['pkg/core.py'].functions.find((f) => f.name === 'Engine.run'); assert(r.outUse['pkg/util.py#helper'].includes('uses') || r.outUse['pkg/util.py#helper'].includes('returns')); });
  check('py: body facts (returns a number, state change)', () => { const st = g.files['pkg/core.py'].functions.find((f) => f.name === 'Engine.step'); assert(st.behavior.returns.includes('a number')); });
  const { parseFileTS, langOf } = require('../src/lang/treesitter');
  const doc = await parseFileTS('m.py', ['"""Reads configs.', '', 'More detail."""', 'import os', 'def f():', '    return 1', ''].join('\n'), langOf('m.py'));
  check('py: module docstring becomes the header', () => assert.strictEqual(doc.header, 'Reads configs. More detail.'));
  check('py: test mapped by name', () => assert(g.files['pkg/core.py'].tests.includes('tests/test_core.py')));

  g = G.go;
  check('go: package import resolves through go.mod', () => assert(edge(g, 'main.go', 'util/help.go')));
  check('go: same package call across files', () => assert(call(g, 'util/help.go#Help', 'util/other.go#helper2')));
  check('go: main is entry', () => assert(g.files['main.go'].entry));
  check('go: _test file filtered', () => assert(!g.files['util/help_test.go']));

  g = G.java;
  const J = 'src/main/java/com/x/';
  check('java: import resolves by package', () => assert(edge(g, J + 'App.java', J + 'util/Helper.java')));
  check('java: static call resolves', () => assert(call(g, J + 'App.java#App.main', J + 'util/Helper.java#Helper.help')));
  check('java: same package type reference', () => assert(edge(g, J + 'App.java', J + 'Model.java')));

  g = G.rust;
  check('rust: mod + use crate:: resolve', () => assert(edge(g, 'src/main.rs', 'src/util.rs')));
  check('rust: use-imported call', () => assert(call(g, 'src/main.rs#main', 'src/util.rs#help')));

  g = G.c;
  check('c: include edge', () => assert(edge(g, 'main.c', 'util.h')));
  check('c: call resolves to defining .c file', () => assert(call(g, 'main.c#main', 'util.c#add')));

  g = G.ruby;
  check('ruby: require_relative edge', () => assert(edge(g, 'lib/app.rb', 'lib/helper.rb')));
  check('ruby: module method call', () => assert(call(g, 'lib/app.rb#App.run', 'lib/helper.rb#Helper.go')));

  g = G.csharp;
  check('c#: using namespace + static call', () => assert(call(g, 'A.cs#A.Run', 'Helper.cs#Helper.Help') && edge(g, 'A.cs', 'Helper.cs')));

  g = G.php;
  check('php: use + static call', () => assert(call(g, 'src/Main.php#Main.run', 'src/Util/Helper.php#Helper.help')));

  g = G.kotlin;
  check('kotlin: import + object call', () => assert(call(g, 'src/com/x/Main.kt#main', 'src/com/x/util/Helper.kt#Helper.help')));
};
