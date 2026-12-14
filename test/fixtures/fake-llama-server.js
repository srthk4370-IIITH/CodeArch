// A stand-in for llama.cpp's llama-server in tests: same flags that matter, same endpoints, a few
// fixed answers. --list-devices prints a device list like the real one (FAKE_DEVICES overrides it).
const http = require('http');
const argv = process.argv.slice(2);
const arg = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
if (argv.includes('--list-devices')) {
  process.stdout.write('Available devices:\n' + (process.env.FAKE_DEVICES || '  Vulkan0: Intel(R) UHD Graphics (8006 MiB, 7350 MiB free)\n  Vulkan1: NVIDIA GeForce RTX 4050 Laptop GPU (5920 MiB, 5152 MiB free)\n'));
  process.exit(0);
}
const port = +arg('--port'), key = arg('--api-key'), alias = arg('--alias'), embed = argv.includes('--embeddings');
let loaded = false; setTimeout(() => { loaded = true; }, 150);
const send = (res, code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
http.createServer((req, res) => {
  let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => {
    if (req.url === '/health') return loaded ? send(res, 200, { status: 'ok' }) : send(res, 503, { status: 'loading' });
    if (req.headers.authorization !== `Bearer ${key}`) return send(res, 401, { error: 'no key' });
    const j = b ? JSON.parse(b) : {};
    if (req.url === '/tokenize') return send(res, 200, { tokens: [...String(j.content)].map((c, i) => i) });
    if (req.url === '/detokenize') return send(res, 200, { content: 'x'.repeat(j.tokens.length) });
    if (req.url === '/v1/embeddings') {
      if (!embed) return send(res, 400, { error: 'not an embedding server' });
      const inp = [].concat(j.input);
      if (inp.some((t) => String(t).length > 2048)) return send(res, 500, { error: 'input is too large' });
      return send(res, 200, { data: inp.map((t, i) => ({ index: i, embedding: [String(t).length, 1, 0] })) });
    }
    if (req.url === '/v1/chat/completions') {
      if (j.stream) { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write('data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n'); res.end('data: [DONE]\n\n'); return; }
      return send(res, 200, { model: alias, choices: [{ message: { role: 'assistant', content: JSON.stringify({ purpose: 'Adds two numbers', difficulty: 'easy', args: argv.join(' ') }) } }] });
    }
    send(res, 404, { error: 'not found' });
  });
}).listen(port, '127.0.0.1');
