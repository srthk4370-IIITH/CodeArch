// Ideas: groups of functions that implement one thing, found without a model.
const assert = require('assert');
const path = require('path');

module.exports = async function ideasTests(check) {
  const { analyze } = require('../src/analyze');
  const { summarizeAll } = require('../src/summarize');
  const { findIdeas, wordsOf } = require('../src/ideas');
  const { parseIdea, ideaPrompt } = require('../src/local');
  const g = await analyze(path.join(__dirname, '..', 'src'));
  summarizeAll(g);

  check('ideas: found on a real codebase, each with functions, files and a name', () => {
    assert(g.ideas.length >= 4 && g.ideas.length <= 15, `got ${g.ideas.length}`);
    for (const i of g.ideas) {
      assert(i.functions.length >= 3 && i.files.length && i.name && i.start && i.flow.length && i.study.length === i.functions.length, i.name);
      for (const id of i.functions) assert(g.files[id.slice(0, id.indexOf('#'))], id);
      assert(i.flow.every((id) => i.functions.includes(id)));
    }
  });
  check('ideas: names come from words the functions share', () => {
    for (const i of g.ideas) assert(i.name.split(' ').every((w) => i.words.includes(w) || i.name.includes('(')), `${i.name} / ${i.words}`);
  });
  check('ideas: unique names, sorted by score', () => {
    assert.strictEqual(new Set(g.ideas.map((i) => i.name)).size, g.ideas.length);
    for (let k = 1; k < g.ideas.length; k++) assert(g.ideas[k - 1].score >= g.ideas[k].score);
  });
  check('ideas: tiny graph gives none, not an error', () => assert.deepStrictEqual(findIdeas({ files: {}, fnEdges: [] }), []));
  check('ideas: identifiers split into words without filler', () => assert.deepStrictEqual(wordsOf('getWorkerPool_size'), ['worker', 'pool', 'size']));
  check('ideas: local model reply is two lines, name then sentence', () => {
    assert.deepStrictEqual(parseIdea('Worker pool\nStarts threads that take jobs from a queue.'), { name: 'worker pool', what: 'Starts threads that take jobs from a queue.' });
    assert.strictEqual(parseIdea('only one line'), null);
    assert(ideaPrompt(g, g.ideas[0]).user.includes('Functions:'));
  });
};
