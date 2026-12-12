// Two level hierarchy: areas group modules, big modules split into parts.
const assert = require('assert');
const path = require('path');

module.exports = async function areasTests(check) {
  const { analyze } = require('../src/analyze');
  const { buildParts } = require('../src/cluster');

  const shape = (label, g, maxAreas) => {
    check(`${label}: every module has an area that lists it`, () => {
      for (const m of g.modules) {
        assert(Number.isInteger(m.area) && g.areas[m.area], `module ${m.name} has no area`);
        assert(g.areas[m.area].modules.includes(m.id));
      }
    });
    check(`${label}: areas reference real modules, ids in order, each module once`, () => {
      const seen = new Set();
      g.areas.forEach((a, i) => {
        assert.strictEqual(a.id, i);
        assert(a.name && !/^src$/.test(a.name), `bad area name ${a.name}`);
        for (const id of a.modules) { assert(g.modules[id], `missing module ${id}`); assert(!seen.has(id)); seen.add(id); }
        assert.strictEqual(a.files, a.modules.reduce((s, id) => s + g.modules[id].files.length, 0));
        for (const d of a.deps) assert(g.areas[d.to] && d.to !== a.id && d.weight > 0);
      });
      assert.strictEqual(seen.size, g.modules.length);
    });
    check(`${label}: area count is sensible`, () => {
      assert(g.areas.length >= 1 && g.areas.length <= maxAreas, `${g.areas.length} areas`);
      if (g.modules.length > 4) assert(g.areas.length < g.modules.length);
    });
    check(`${label}: parts only for modules over 14 files, covering them exactly`, () => {
      for (const m of g.modules) {
        if (m.files.length <= 14) { assert(!('parts' in m)); continue; }
        assert(m.parts.length >= 2 && m.parts.length <= 6);
        const all = m.parts.flatMap((p) => p.files);
        assert.strictEqual(all.length, m.files.length);
        assert.deepStrictEqual([...all].sort(), [...m.files].sort());
        for (const p of m.parts) assert(p.name && p.files.length);
      }
    });
  };

  const fx = await analyze(path.join(__dirname, 'fixture'));
  shape('fixture', fx, 3);
  const self = await analyze(path.join(__dirname, '..'));
  shape('self', self, 8);
  check('self: areas are named after folders or modules, never generic roots', () => {
    assert(self.areas.some((a) => a.name === 'web'));
    assert(self.areas.every((a) => !/^(src|lib|\.)$/.test(a.name)));
  });
  const again = await analyze(path.join(__dirname, 'fixture'));
  check('areas: same input gives the same hierarchy', () => {
    assert.deepStrictEqual(again.areas, fx.areas);
  });

  check('parts: a big module splits along its own structure', () => {
    const files = [...Array(10)].map((_, i) => `src/big/parse/p${i}.js`).concat([...Array(10)].map((_, i) => `src/big/render/r${i}.js`));
    const idx = new Map(files.map((p, i) => [p, i]));
    const adj = files.map(() => new Map());
    const link = (a, b, w) => { adj[a].set(b, w); adj[b].set(a, w); };
    for (let i = 0; i < 10; i++) for (let j = i + 1; j < 10; j++) { link(i, j, 1); link(10 + i, 10 + j, 1); }
    link(0, 10, 0.5);
    const graph = { files: Object.fromEntries(files.map((p) => [p, { impact: 1 }])) };
    const parts = buildParts({ files, mainDir: 'src/big', name: 'big' }, adj, idx, graph);
    assert.strictEqual(parts.length, 2);
    assert.deepStrictEqual(parts.map((p) => p.name).sort(), ['parse', 'render']);
    assert.deepStrictEqual(parts.flatMap((p) => p.files).sort(), [...files].sort());
  });
};
