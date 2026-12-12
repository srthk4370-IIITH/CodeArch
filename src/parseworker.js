// One parse worker: parses the files it is sent and posts their records back.
const { parentPort } = require('worker_threads');
const { parseOne } = require('./parseone');

parentPort.on('message', async ({ start, items }) => {
  const recs = [];
  for (const it of items) recs.push(await parseOne(it.path, it.src));
  parentPort.postMessage({ start, recs });
});
