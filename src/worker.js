// Runs the analysis off the main thread and posts progress + the final graph.
const { parentPort, workerData } = require('worker_threads');
const { analyze } = require('./analyze');
const { summarizeAll } = require('./summarize');

analyze(workerData.root, { onProgress: (phase) => parentPort.postMessage({ phase }) }).then((graph) => {
  summarizeAll(graph);
  parentPort.postMessage({ graph });
});
