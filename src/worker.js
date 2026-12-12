// Runs the analysis off the main thread and posts progress + the final graph.
const { parentPort, workerData } = require('worker_threads');
const { analyze } = require('./analyze');
const { summarizeAll } = require('./summarize');

analyze(workerData.root, { cacheFile: workerData.cacheFile || null, onProgress: (phase, detail) => parentPort.postMessage({ phase, detail: detail || null }) }).then((graph) => {
  summarizeAll(graph);
  parentPort.postMessage({ graph });
}, (e) => {
  // A readable message in the UI instead of an unhandled rejection crashing the thread.
  parentPort.postMessage({ error: String(e?.stack || e) });
});
