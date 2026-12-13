// Runs the analysis off the main thread and posts progress + the final graph.
// The jobs that follow it and would block the server's event loop (serializing the graph to disk, hashing the
// files for "what changed since your last visit") are done here too, so requests keep being answered while a
// repository is read.
const { parentPort, workerData } = require('worker_threads');
const fs = require('fs');
const { analyze } = require('./analyze');
const { summarizeAll } = require('./summarize');

analyze(workerData.root, { cacheFile: workerData.cacheFile || null, onProgress: (phase, detail) => parentPort.postMessage({ phase, detail: detail || null }) }).then((graph) => {
  summarizeAll(graph);
  try { require('./applied').stamp(graph, workerData.root); } catch {}
  let saved = false;
  if (workerData.graphFile) { try { fs.writeFileSync(workerData.graphFile, JSON.stringify({ fp: workerData.fp, graph })); saved = true; } catch {} } // analysis only: written before anything is added to it
  if (workerData.cacheDir) { try { graph.changes = require('./visits').track(workerData.cacheDir, graph, workerData.root); } catch { graph.changes = null; } }
  parentPort.postMessage({ graph, saved });
}, (e) => {
  // A readable message in the UI instead of an unhandled rejection crashing the thread.
  parentPort.postMessage({ error: String(e?.stack || e) });
});
