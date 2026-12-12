// Runs the WebLLM engine off the page thread. The page talks to it through CreateWebWorkerMLCEngine.
import { WebWorkerMLCEngineHandler } from '../vendor/web-llm/web-llm.min.js';

const handler = new WebWorkerMLCEngineHandler();
self.onmessage = (msg) => handler.onmessage(msg);
