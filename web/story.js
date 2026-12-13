/* Story: plain-English flowcharts. How it works (ideas), Idea flows (functions), What happens when (timeline). */
const stFnId = (id) => (typeof fnById === 'function' ? fnById(id) : null);
const stPath = (id) => id.slice(0, id.indexOf('#'));
const stName = (id) => id.slice(id.indexOf('#') + 1);
const stBase = (p) => String(p).split('/').pop();
const stTrim = (t, n) => { t = String(t || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1).replace(/[\s,;:.]+\S*$/, '') + '...' : t; };
const stSum = (id, n = 90) => { const f = stFnId(id); return f ? stTrim(firstSent(f.llm || f.summary || ''), n) : ''; };
const stIdeaName = (i) => ((S.G.ideaNotes || {})[i.id]?.name || i.name || '').replace(/\s+/g, ' ');
const stIdeaWhat = (i) => (S.G.ideaNotes || {})[i.id]?.what || '';
const stColor = (path) => { const m = S.G.files[path]?.module; return typeof modColor === 'function' && m != null ? modColor(+m || 0) : 'var(--accent)'; };
S.stTab = S.stTab || 'how'; S.stIdea = S.stIdea || null; S.stEntry = S.stEntry || null; S.stOpen = S.stOpen || {};

/* ---- layered layout shared by every chart ---- */
function stLayout(nodes, edges, start, W, H, GX, GY, maxPer) {
  const ids = nodes.map((n) => n.id), out = new Map(ids.map((i) => [i, []]));
  for (const e of edges) if (out.has(e.from) && out.has(e.to) && e.from !== e.to) out.get(e.from).push(e);
  // Depth-first from the start drops back edges, so cycles never loop the layering.
  const state = new Map(), fwd = [], order = [];
  const visit = (n) => { state.set(n, 1); for (const e of out.get(n)) { const s = state.get(e.to); if (s === 1) continue; fwd.push(e); if (!s) visit(e.to); } state.set(n, 2); order.push(n); };
  if (out.has(start)) visit(start);
  for (const i of ids) if (!state.has(i)) visit(i);
  const layer = new Map(ids.map((i) => [i, 0]));
  for (const n of order.reverse()) for (const e of fwd) if (e.from === n) layer.set(e.to, Math.max(layer.get(e.to), layer.get(n) + 1));
  const rows = []; for (const i of ids) (rows[layer.get(i)] ||= []).push(i);
  const x = new Map(), vy = new Map(), vrows = [], per = maxPer || 3;
  rows.forEach((row, r) => {
    if (r > 0) { const bc = (i) => { const p = fwd.filter((e) => e.to === i && x.has(e.from)).map((e) => x.get(e.from)); return p.length ? p.reduce((a, b) => a + b, 0) / p.length : 0; }; row.sort((a, b) => bc(a) - bc(b)); }
    // Wide layers wrap into rows of at most three so the picture stays tall and narrow.
    for (let k0 = 0; k0 < row.length; k0 += per) { const ch = row.slice(k0, k0 + per); ch.forEach((i, k) => { x.set(i, (k - (ch.length - 1) / 2) * (W + GX)); vy.set(i, vrows.length); }); vrows.push(ch); }
  });
  const maxRow = Math.max(1, ...vrows.map((r) => r.length)), width = maxRow * (W + GX) - GX, pad = 80;
  const pos = new Map(ids.map((i) => [i, { x: x.get(i) + width / 2 + pad, y: vy.get(i) * (H + GY) + pad }]));
  return { pos, fwd, width: width + pad * 2, height: vrows.length * (H + GY) - GY + pad * 2 };
}

/* nodes: {id,title,sub,badge,color,tip,pop}, edges: {from,to,w,label}. Returns markup (HTML nodes over an SVG of arrows). */
function stChart(nodes, edges, start, o = {}) {
  const W = o.w || 230, H = o.h || 96, GX = o.gx || 36, GY = o.gy || 64;
  const L = stLayout(nodes, edges, start, W, H, GX, GY);
  const maxW = Math.max(1, ...L.fwd.map((e) => e.w || 1));
  // Arrows that jump rows are the busy part of a chart: only the heaviest few stay, so it reads at a glance.
  const longOnes = L.fwd.filter((e) => L.pos.get(e.to).y - L.pos.get(e.from).y > H + GY + 1).sort((a, b) => (b.w || 1) - (a.w || 1));
  const drop = new Set(longOnes.slice(o.maxSkip ?? 5));
  L.fwd = L.fwd.filter((e) => !drop.has(e));
  const xs = [...L.pos.values()].map((p) => p.x); L.left = Math.min(...xs); L.right = Math.max(...xs) + W;
  let d = 0, sk = 0;
  const paths = L.fwd.map((e) => {
    const a = L.pos.get(e.from), b = L.pos.get(e.to);
    // Arrows that skip a row leave from the side and arc around the boxes between, never through them.
    const skip = b.y - a.y > H + GY + 1;
    const side = skip ? (sk++ % 2 ? -1 : 1) : 0;
    const x1 = skip ? (side > 0 ? a.x + W : a.x) : a.x + W / 2, y1 = skip ? a.y + H / 2 : a.y + H;
    const x2 = skip ? (side > 0 ? b.x + W + 2 : b.x - 2) : b.x + W / 2, y2 = skip ? b.y + H / 2 : b.y - 2;
    // Side arcs clear every box: they swing out past the widest row.
    const edgeX = side > 0 ? L.right + 26 + 12 * (sk % 3) : L.left - 26 - 12 * (sk % 3), k = Math.max(24, (y2 - y1) / 2);
    const sw = (1.3 + 2.4 * ((e.w || 1) / maxW)).toFixed(1);
    const lab = e.label ? `<span class="st-lab" style="left:${((x1 + x2) / 2).toFixed(0)}px;top:${((y1 + y2) / 2).toFixed(0)}px" title="${esc(e.label)}" data-f="${esc(e.from)}" data-t="${esc(e.to)}">${esc(stTrim(e.label, 34))}</span>` : '';
    return { svg: `<path class="st-arrow" pathLength="1" style="animation-delay:${(d++ * 40 + 120)}ms" data-f="${esc(e.from)}" data-t="${esc(e.to)}" stroke-width="${sw}" d="${skip ? `M${x1} ${y1} C${edgeX} ${y1} ${edgeX} ${y2} ${x2} ${y2}` : `M${x1} ${y1} C${x1} ${y1 + k} ${x2} ${y2 - k} ${x2} ${y2}`}" marker-end="url(#st-ah)"/>`, lab };
  });
  const html = nodes.map((n, k) => { const p = L.pos.get(n.id); return `<div class="st-node ${n.id === start ? 'st-start' : ''}" tabindex="0" data-n="${esc(n.id)}" ${n.tip ? `title="${esc(n.tip)}"` : ''} style="left:${p.x}px;top:${p.y}px;width:${W}px;min-height:${H}px;--c:${n.color || 'var(--accent)'};animation-delay:${k * 45}ms">
    ${o.nums ? `<span class="st-sn">${k + 1}</span>` : ''}<div class="st-nt">${esc(n.title)}</div>${n.sub ? `<div class="st-ns">${esc(n.sub)}</div>` : ''}${n.badge ? `<span class="st-badge">${esc(n.badge)}</span>` : ''}${n.pop || ''}</div>`; }).join('');
  return `<div class="st-chart ${o.cls || ''}" style="width:${L.width}px;height:${L.height + (o.extra || 0)}px"><svg width="${L.width}" height="${L.height}" aria-hidden="true"><defs><marker id="st-ah" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M1 1L9 5L1 9z" class="st-head"/></marker></defs>${paths.map((p) => p.svg).join('')}</svg>${paths.map((p) => p.lab).join('')}${html}</div>`;
}

/* ---- idea-level overview ---- */
function stOverview() {
  const ideas = S.G.ideas || [], owner = new Map();
  for (const i of ideas) for (const f of i.functions) if (!owner.has(f)) owner.set(f, i.id);
  const w = new Map();
  for (const e of S.G.fnEdges || []) { const a = owner.get(e.from), b = owner.get(e.to); if (a && b && a !== b) { const k = a + '\n' + b; w.set(k, (w.get(k) || 0) + 1); } }
  const tot = (id) => { let t = 0; for (const [k, v] of w) if (k.split('\n').includes(id)) t += v; return t; };
  const keep = ideas.map((i) => ({ i, s: tot(i.id) * 2 + i.functions.length })).sort((a, b) => b.s - a.s).slice(0, 8).map((x) => x.i);
  const ids = new Set(keep.map((i) => i.id));
  const edges = [...w].map(([k, v]) => { const [a, b] = k.split('\n'); return { from: a, to: b, w: v }; }).filter((e) => ids.has(e.from) && ids.has(e.to));
  // The two directions of a pair of ideas collapse into the heavier one so the chart reads top to bottom.
  const net = new Map();
  for (const e of edges) { const r = edges.find((x) => x.from === e.to && x.to === e.from); if (!r || e.w > r.w || (e.w === r.w && e.from < e.to)) net.set(e.from + '>' + e.to, e); }
  const outW = (id) => edges.filter((e) => e.from === id).reduce((a, e) => a + e.w, 0);
  const entryCount = (i) => i.functions.filter((f) => S.G.files[stPath(f)]?.entry).length;
  const start = [...keep].sort((a, b) => entryCount(b) - entryCount(a) || outW(b.id) - outW(a.id))[0]?.id;
  return { keep, edges: [...net.values()], start };
}

const stSpark = '<svg class="st-spark" viewBox="0 0 24 24" aria-hidden="true"><defs><linearGradient id="st-sg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#4fb3ff"/><stop offset="1" stop-color="#ff8f7a"/></linearGradient></defs><path fill="url(#st-sg)" d="M12 2l1.9 6.1L20 10l-6.1 1.9L12 18l-1.9-6.1L4 10l6.1-1.9z"/></svg>';
const stCap = (t) => t.replace(/(^|\s)(\S)/g, (m, a, b) => a + b.toUpperCase());
const stNum = (k) => String(k + 1).padStart(2, '0');
const stReduced = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/* Chapters in story order: the start first, then whatever it hands work to, breadth first. */
function stStory() {
  const { keep, edges, start } = stOverview(), by = new Map(keep.map((i) => [i.id, i])), order = [], seen = new Set(), q = start ? [start] : [];
  while (q.length) { const id = q.shift(); if (seen.has(id) || !by.has(id)) continue; seen.add(id); order.push(by.get(id)); edges.filter((e) => e.from === id).sort((a, b) => b.w - a.w).forEach((e) => q.push(e.to)); }
  for (const i of keep) if (!seen.has(i.id)) order.push(i);
  // Chapters follow the picture: top row first, left to right, so reading and the diagram agree.
  const s0 = order[0]?.id, L = stLayout(order.map((i) => ({ id: i.id })), edges, s0, 156, 46, 30, 44, 2);
  order.sort((a, b) => L.pos.get(a.id).y - L.pos.get(b.id).y || L.pos.get(a.id).x - L.pos.get(b.id).x);
  return { order, edges, start: s0 };
}
const stIdeaColor = (i) => stColor(stPath(i.start));
const stKeyFns = (i) => [...new Set([i.start, ...(i.flow || [])])].filter((f) => stFnId(f)).slice(0, 4);

/* The sticky picture: every idea as a soft glowing node, arrows that arc around boxes, never through them. */
function stDiagram(order, edges, start) {
  const W = 156, H = 46, GX = 30, GY = 44, nodes = order.map((i) => ({ id: i.id }));
  const L = stLayout(nodes, edges, start, W, H, GX, GY, 2);
  // Only the heaviest two arrows that skip a row stay, so the picture never turns into a tangle.
  const sk0 = L.fwd.filter((e) => L.pos.get(e.to).y - L.pos.get(e.from).y > H + GY + 1).sort((a, b) => (b.w || 1) - (a.w || 1)), dropped = new Set(sk0.slice(2)); L.fwd = L.fwd.filter((e) => !dropped.has(e));
  const xs = [...L.pos.values()].map((p) => p.x), left = Math.min(...xs), right = Math.max(...xs) + W;
  const maxW = Math.max(1, ...L.fwd.map((e) => e.w || 1)); let sk = 0;
  const idx = new Map(order.map((i, k) => [i.id, k]));
  const paths = L.fwd.map((e) => {
    const a = L.pos.get(e.from), b = L.pos.get(e.to), skip = b.y - a.y > H + GY + 1, side = skip ? (sk++ % 2 ? -1 : 1) : 0;
    const x1 = skip ? (side > 0 ? a.x + W : a.x) : a.x + W / 2, y1 = skip ? a.y + H / 2 : a.y + H;
    const x2 = skip ? (side > 0 ? b.x + W + 3 : b.x - 3) : b.x + W / 2, y2 = skip ? b.y + H / 2 : b.y - 3;
    const ex = side > 0 ? right + 22 + 8 * (sk % 2) : left - 22 - 8 * (sk % 2), k = Math.max(20, (y2 - y1) / 2);
    const same = !skip && Math.abs(y2 - y1) < 6; // two boxes on one row: a gentle arc over the gap
    const d = skip ? `M${x1} ${y1} C${ex} ${y1} ${ex} ${y2} ${x2} ${y2}` : same ? `M${a.x + W} ${a.y + H / 2} L${b.x - 3} ${b.y + H / 2}` : `M${x1} ${y1} C${x1} ${y1 + k} ${x2} ${y2 - k} ${x2} ${y2}`;
    return `<path class="st-da" data-f="${esc(e.from)}" data-t="${esc(e.to)}" stroke-width="${(1.2 + 1.6 * ((e.w || 1) / maxW)).toFixed(1)}" d="${d}" marker-end="url(#st-dh)"/>`;
  });
  const g = order.map((i) => { const p = L.pos.get(i.id), nm = stTrim(stIdeaName(i), 17); return `<g class="st-dn" tabindex="0" role="button" data-ch="${esc(i.id)}" data-k="${idx.get(i.id)}" style="--c:${stIdeaColor(i)}" transform="translate(${p.x} ${p.y})"><title>${esc(stIdeaName(i))}</title><rect width="${W}" height="${H}" rx="15"/><circle cx="19" cy="${H / 2}" r="4.5"/><text x="34" y="${H / 2 + 4.5}">${esc(nm)}</text></g>`; }).join('');
  const vx = left - 52, vw = right - left + 104, vy = 40, vh = L.height - 80;
  return `<svg class="st-dsvg" viewBox="${vx} ${vy} ${vw} ${vh}" role="img" aria-label="How the ideas hand work to each other"><defs><marker id="st-dh" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M1 1L9 5L1 9z" class="st-dhead"/></marker><filter id="st-glow" x="-30%" y="-60%" width="160%" height="220%"><feGaussianBlur stdDeviation="7"/></filter></defs>${paths.join('')}${g}</svg>`;
}

function stHow() {
  const { order, edges, start } = stStory();
  if (!order.length) return `<p class="st-empty">No clear ideas were found, so there is no overview yet.</p>`;
  const next = (i) => edges.filter((e) => e.from === i.id).sort((a, b) => b.w - a.w).map((e) => order.find((x) => x.id === e.to)).filter(Boolean);
  const chapters = order.map((i, k) => {
    const nx = next(i), what = stIdeaWhat(i), fns = stKeyFns(i), files = i.files.slice(0, 5), ai = !!what;
    return `<section class="st-ch" data-ch="${esc(i.id)}" data-k="${k}" style="--c:${stIdeaColor(i)}">
      <div class="st-num st-rv" style="--i:0">${stNum(k)}</div>
      <h2 class="st-h st-rv" style="--i:1">${esc(stIdeaName(i))}</h2>
      <p class="st-p st-rv" style="--i:2">${ai ? stSpark : ''}${esc(stTrim(what || `It begins at ${stName(i.start)}, in ${stBase(stPath(i.start))}.`, 260))}</p>
      <p class="st-hand st-rv" style="--i:3">${nx.length ? `Hands work to ${nx.map((n) => `<button data-st-jump="${esc(n.id)}">${esc(stIdeaName(n))}</button>`).join(', ')}` : 'The end of the line. Nothing further is handed on.'}</p>
      <div class="st-cl st-rv" style="--i:4">${files.length ? `<span class="st-cl-l">Files</span>${files.map((p) => `<button class="st-fchip" data-st-file="${esc(p)}">${esc(stBase(p))}</button>`).join('')}${i.files.length > 5 ? `<span class="st-more-n">and ${i.files.length - 5} more</span>` : ''}` : ''}</div>
      ${fns.length ? `<div class="st-cl st-rv" style="--i:5"><span class="st-cl-l">Key functions</span>${fns.map((f) => `<button class="st-fchip mono" data-st-go="${esc(f)}">${esc(stName(f))}</button>`).join('')}</div>` : ''}
      <button class="st-more-l st-rv" style="--i:6" data-st-idea="${esc(i.id)}" data-st-open="flows">See how it flows</button>
    </section>`;
  }).join('');
  return `<div class="st-how"><div class="st-chs">${chapters}</div><aside class="st-dia" aria-label="Overview diagram"><div class="st-dia-in">${stDiagram(order, edges, start)}<div class="st-dpop" hidden></div></div></aside></div>`;
}

/* ---- function flow of one idea ---- */
function stFlowData(i, cap = 14) {
  const inSet = new Set(i.functions), set = [], seen = new Set();
  const add = (id) => { if (!seen.has(id) && set.length < cap && inSet.has(id)) { seen.add(id); set.push(id); } };
  add(i.start); (i.flow || []).forEach(add);
  for (const e of S.G.fnEdges || []) if (seen.has(e.from)) add(e.to);
  const edges = [], dup = new Set();
  for (const e of S.G.fnEdges || []) {
    if (e.from === e.to || !seen.has(e.from) || !seen.has(e.to) || dup.has(e.from + e.to)) continue;
    dup.add(e.from + e.to); edges.push({ from: e.from, to: e.to, label: (S.G.callNotes || {})[e.from + '>' + e.to] || '' });
  }
  // Keep the picture legible: at most a few arrows per box.
  const per = new Map(), kept = edges.filter((e) => { const n = (per.get(e.from) || 0) + 1; per.set(e.from, n); return n <= 4; });
  return { set, edges: kept };
}
function stFnNode(id, full) {
  const f = stFnId(id), p = stPath(id);
  return { id, title: stName(id), sub: stSum(id, full ? 100 : 70), badge: stBase(p), color: stColor(p), tip: `${p}${f?.line ? ':' + f.line : ''}` };
}
/* The spine: one idea as a vertical story. Main path in order, side calls indented under their step. */
function stSpine(i, o = {}) {
  const mini = !!o.mini, inSet = new Set(i.functions || []), main = [], seen = new Set();
  [i.start, ...(i.flow || [])].forEach((id) => { if (id && !seen.has(id) && stFnId(id) && main.length < (mini ? 8 : 12)) { seen.add(id); main.push(id); } });
  if (!main.length) return '';
  const notes = S.G.callNotes || {}, edges = S.G.fnEdges || [];
  const used = new Set(main);
  const items = main.map((id, k) => {
    const f = stFnId(id), p = stPath(id), sum = stSum(id, 150), col = stColor(p);
    const br = []; if (!mini) for (const e of edges) if (e.from === id && inSet.has(e.to) && !used.has(e.to) && stFnId(e.to) && !br.includes(e.to)) br.push(e.to);
    const brHtml = br.length ? `<ul class="st-br">${br.map((b, n) => { const bp = stPath(b), bs = stSum(b, 90); return `<li class="${n >= 3 ? 'st-brx' : ''}" ${n >= 3 ? 'hidden' : ''}><button class="st-bs" data-st-go="${esc(b)}" title="${esc(bp)}${stFnId(b)?.line ? ':' + stFnId(b).line : ''}"><b>${esc(stName(b))}</b><span class="st-chip">${esc(stBase(bp))}</span>${bs ? `<span class="st-bsum">${esc(bs)}</span>` : ''}</button></li>`; }).join('')}${br.length > 3 ? `<li class="st-brm"><button data-st-brmore="1">+${br.length - 3} more</button></li>` : ''}</ul>` : '';
    const nx = main[k + 1], cap = nx ? notes[id + '>' + nx] : '';
    return `<li class="st-s st-rv" style="--i:${Math.min(k, 6)};--c:${col}"><span class="st-dot"></span>
      <button class="st-sc" data-st-go="${esc(id)}"><span class="st-sn">${String(k + 1).padStart(2, '0')}</span><span class="st-sb"><span class="st-sh"><b class="st-sf">${esc(stName(id))}</b><span class="st-chip">${esc(stBase(p))}</span></span>${sum ? `<span class="st-ss">${esc(sum)}</span>` : ''}<span class="st-sl">${esc(p)}${f?.line ? ':' + f.line : ''}</span></span></button>${brHtml}
      ${cap ? `<p class="st-scap">${esc(stTrim(cap, 120))}</p>` : ''}</li>`;
  }).join('');
  return `<ol class="st-sp${mini ? ' st-sp-mini' : ''}">${items}</ol>`;
}
function stIdeaFlowSvg(idea) {
  const i = typeof idea === 'string' ? (S.G.ideas || []).find((x) => x.id === idea) : idea; if (!i) return '';
  const h = stSpine(i, { mini: true }); return h ? `<div class="st-mini-wrap">${h.replace(/ st-rv"/g, ' st-rv in"')}</div>` : '';
}
const stSeg = (items, attr, cur) => `<div class="st-segw"><div class="st-seg" role="tablist">${items.map(([id, label, title]) => `<button role="tab" aria-selected="${id === cur}" class="${id === cur ? 'on' : ''}" ${attr}="${esc(id)}" ${title ? `title="${esc(title)}"` : ''}>${esc(label)}</button>`).join('')}</div></div>`;
function stFlows() {
  const ideas = S.G.ideas || [];
  if (!ideas.length) return `<p class="st-empty">No ideas were found, so there is nothing to chart.</p>`;
  const i = ideas.find((x) => x.id === S.stIdea) || ideas[0], what = stIdeaWhat(i);
  const pick = `<div class="st-pk" role="tablist" aria-label="Ideas">${ideas.map((x) => { const m = S.G.files[x.files?.[0]]?.module; return `<button role="tab" aria-selected="${x.id === i.id}" class="${x.id === i.id ? 'on' : ''}" data-st-idea="${esc(x.id)}" style="--c:${typeof modColor === 'function' && m != null ? modColor(+m || 0) : 'var(--accent)'}"><i></i>${esc(stCap(stIdeaName(x)))}</button>`; }).join('')}</div>`;
  const cnt = new Map(); for (const id of i.functions || []) { const p = stPath(id); cnt.set(p, (cnt.get(p) || 0) + 1); }
  const files = [...cnt].sort((a, b) => b[1] - a[1]).slice(0, 12);
  const side = files.length ? `<aside class="st-lv"><div class="st-lv-in"><h3>Where this idea lives</h3>${files.map(([p, n]) => `<button data-st-file="${esc(p)}" title="${esc(p)}"><span>${esc(stBase(p))}</span><em>${n}</em></button>`).join('')}</div></aside>` : '';
  return `${pick}<div class="st-fh"><h2 class="st-fn-h">${esc(stCap(stIdeaName(i)))}</h2><p class="st-fwhat">${what ? stSpark : ''}${esc(what || `It starts at ${stName(i.start)}.`)}</p><p class="st-fstat"><span>${plural((i.functions || []).length, 'function')}</span><span>${plural((i.files || []).length, 'file')}</span></p></div>
    <div class="st-fl"><div class="st-fl-main">${stSpine(i) || '<p class="st-empty">No steps to show for this idea.</p>'}</div>${side}</div>`;
}

/* ---- what happens when ---- */
function stEntries() {
  const nm = /^(main|run|start|serve|listen|init|handle|app|cli|boot)/i, list = [];
  for (const [p, f] of Object.entries(S.G.files)) for (const fn of f.functions || []) {
    if (!(fn.out || []).length) continue;
    const main = /^(main|run|start|cli|boot)$/i.test(fn.name), top = fn.in === 0 && (fn.exported || f.entry);
    if (!(main && f.entry) && !top && !(f.entry && nm.test(fn.name))) continue;
    list.push({ id: p + '#' + fn.name, s: (main ? 50 : 0) + (f.entry ? 20 : 0) + (nm.test(fn.name) ? 10 : 0) + Math.min(15, fn.out.length), main });
  }
  return list.sort((a, b) => b.s - a.s).slice(0, 12);
}
const stAsk = (e) => e.main ? `When you run ${stBase(stPath(e.id))}` : `When ${stName(e.id)} is called`;
function stChain(root) {
  const total = Object.values(S.G.files).reduce((a, f) => a + (f.functions || []).length, 0);
  const callers = new Map();
  for (const e of S.G.fnEdges || []) { if (!callers.has(e.to)) callers.set(e.to, new Set()); callers.get(e.to).add(e.from); }
  const trivial = (id) => total >= 10 && (callers.get(id)?.size || 0) > total * 0.3;
  const seen = new Set([root]); let n = 0, cut = false;
  const walk = (id, depth) => {
    n++; const node = { id, depth, kids: [] }, f = stFnId(id);
    if (depth >= 4) return node;
    for (const t of [...new Set(f?.out || [])]) {
      if (seen.has(t) || !stFnId(t) || trivial(t)) continue;
      if (n >= 25) { cut = true; break; }
      seen.add(t); node.kids.push(walk(t, depth + 1));
    }
    return node;
  };
  const tree = walk(root, 0); return { tree, cut };
}
function stRows(node) {
  const f = stFnId(node.id), p = stPath(node.id), key = node.id;
  const closed = S.stOpen[key] === false;
  const sum = stSum(node.id, 130);
  const row = `<div class="st-step st-rv" style="--d:${node.depth};--c:${stColor(p)};--i:${Math.min(node.depth,3)}" data-d="${node.depth}">
    ${node.kids.length ? `<button class="st-tog ${closed ? 'shut' : ''}" data-st-tog="${esc(key)}" aria-expanded="${!closed}" aria-label="${closed ? 'Expand' : 'Collapse'} ${esc(stName(node.id))}"></button>` : '<span class="st-tog none"></span>'}
    <button class="st-fn" data-st-go="${esc(node.id)}" title="${esc(p)}${f?.line ? ':' + f.line : ''}"><b>${esc(stName(node.id))}</b><span class="st-badge">${esc(stBase(p))}</span>${sum ? `<span class="st-sum">${esc(sum)}</span>` : ''}</button></div>`;
  return row + (closed ? (node.kids.length ? `<div class="st-more">${plural(countKids(node), 'step')} hidden</div>` : '') : node.kids.map((k) => stRows(k)).join(''));
}
function countKids(n) { return n.kids.reduce((a, k) => a + 1 + countKids(k), 0); }
function stWhen() {
  const es = stEntries();
  if (!es.length) return `<p class="st-empty">No clear starting points were found in this code.</p>`;
  const cur = es.find((e) => e.id === S.stEntry) || es[0];
  const { tree, cut } = stChain(cur.id);
  const shown = S.stMore ? es : es.slice(0, 6).concat(es.indexOf(cur) >= 6 ? [cur] : []);
  const name = cur.main ? stBase(stPath(cur.id)).replace(/\.[^.]+$/, '') : stName(cur.id);
  return `${stSeg(shown.map((e) => [e.id, stAsk(e).replace(/^When /, '').replace(/.[a-z]+$/i, ''), e.id]), 'data-st-entry', cur.id)}${es.length > shown.length ? `<div class="st-segmore"><button class="st-more-l" data-st-more="1">${es.length - shown.length} more moments</button></div>` : ''}
    <div class="st-focus"><h2 class="st-h">${cur.main ? `When you run ${esc(name)}` : `When ${esc(name)} is called`}, this is what happens.</h2><p class="st-note">Indented steps are called by the step above. Click a name to open it.</p></div>
    <div class="st-line">${stRows(tree)}${cut ? '<div class="st-more">There is more below this, shown only to a limited depth.</div>' : ''}</div>`;
}

/* ---- page ---- */
function stHero() {
  const G = S.G, ideas = G.ideas || [], nFn = Object.values(G.files).reduce((a, f) => a + (f.functions || []).length, 0);
  const first = ideas.map(stIdeaWhat).find(Boolean), what = S.knowledge && typeof knowledgeSection === 'function' ? firstParagraph(knowledgeSection('What it is') || '') : '', sentence = what || S.gh?.meta?.description || G.summary || first || (ideas[0] ? `It starts at ${stName(ideas[0].start)} and grows out from there.` : 'A walk through how this code fits together.');
  const stat = (n, l) => `<span><b>${n}</b>${l}</span>`;
  return `<header class="st-hero"><div class="eyebrow st-rv" style="--i:0"><i></i>Story</div><h1 class="st-title st-rv" style="--i:1">${esc(stBase(G.root || 'This code'))}</h1><p class="st-big-p st-rv" style="--i:2">${first && !G.summary ? stSpark : ''}${esc(stTrim(sentence, 200))}</p>
    <div class="st-stats st-rv" style="--i:3">${stat(G.stats?.logic ?? Object.keys(G.files).length, 'files')}${stat(ideas.length, 'ideas')}${stat(nFn, 'functions')}</div></header>`;
}
let stIO = null, stRVO = null;
function stWire(el) {
  stIO?.disconnect(); stRVO?.disconnect(); stIO = stRVO = null;
  const rv = [...el.querySelectorAll('.st-rv')];
  if (typeof IntersectionObserver === 'undefined' || stReduced()) rv.forEach((n) => n.classList.add('in'));
  else { stRVO = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('in'); stRVO.unobserve(e.target); } }), { root: el, rootMargin: '0px 0px -8% 0px', threshold: 0.05 }); rv.forEach((n) => stRVO.observe(n)); }
  const chs = [...el.querySelectorAll('.st-ch')]; if (!chs.length) return;
  stSetActive(el, Math.min(S.stAct || 0, chs.length - 1));
  if (typeof IntersectionObserver === 'undefined') return;
  stIO = new IntersectionObserver((es) => { for (const e of es) if (e.isIntersecting) stSetActive(el, +e.target.dataset.k); }, { root: el, rootMargin: '-42% 0px -48% 0px', threshold: 0 });
  chs.forEach((c) => stIO.observe(c));
}
function stSetActive(el, k) {
  S.stAct = k; const svg = el.querySelector('.st-dsvg'); if (!svg) return;
  const ids = [...el.querySelectorAll('.st-ch')].map((c) => c.dataset.ch), cur = ids[k];
  svg.querySelectorAll('.st-dn').forEach((n) => { const j = +n.dataset.k; n.classList.toggle('cur', j === k); n.classList.toggle('done', j < k); n.classList.toggle('next', j > k); });
  svg.querySelectorAll('.st-da').forEach((a) => { const f = ids.indexOf(a.dataset.f), t = ids.indexOf(a.dataset.t); a.classList.toggle('cur', a.dataset.f === cur); a.classList.toggle('done', f < k && t <= k && a.dataset.f !== cur); a.classList.toggle('next', f > k); });
}
function renderStory() {
  const el = document.getElementById('story'); if (!el || !S.G) return;
  if (!S._stTabLoaded) { S._stTabLoaded = true; try { const t = localStorage.getItem('ca-st-tab'); if (['how', 'flows', 'when'].includes(t)) S.stTab = t; } catch {} }
  const tabs = [['how', 'How it works'], ['flows', 'Idea flows'], ['when', 'What happens when']];
  const body = S.stTab === 'flows' ? stFlows() : S.stTab === 'when' ? stWhen() : stHow();
  const keep = el.scrollTop;
  el.innerHTML = `<div class="st-page">${stHero()}<nav class="st-pills" aria-label="Story views">${tabs.map(([k, l]) => `<button data-st-tab="${k}" class="${S.stTab === k ? 'on' : ''}" aria-pressed="${S.stTab === k}">${l}</button>`).join('')}</nav>
    <div class="st-body" data-tab="${S.stTab}">${body}</div></div>`;
  el.scrollTop = S.stKeep ? keep : 0; S.stKeep = false;
  stWire(el);
}

(() => {
  const el = document.getElementById('story'); if (!el) return;
  const jump = (id) => { const c = el.querySelector(`.st-ch[data-ch="${CSS.escape(id)}"]`); c?.scrollIntoView({ behavior: stReduced() ? 'auto' : 'smooth', block: 'center' }); };
  el.addEventListener('click', (e) => {
    const t = e.target;
    const tab = t.closest('[data-st-tab]'); if (tab) { S.stTab = tab.dataset.stTab; try { localStorage.setItem('ca-st-tab', S.stTab); } catch {} renderStory(); return; }
    const jp = t.closest('[data-st-jump]'); if (jp) { jump(jp.dataset.stJump); return; }
    const ch = t.closest('[data-st-idea]'); if (ch) { S.stIdea = ch.dataset.stIdea; if (ch.dataset.stOpen) { S.stTab = ch.dataset.stOpen; try { localStorage.setItem('ca-st-tab', S.stTab); } catch {} } renderStory(); return; }
    if (t.closest('[data-st-more]')) { S.stMore = true; renderStory(); return; }
    const en = t.closest('[data-st-entry]'); if (en) { S.stEntry = en.dataset.stEntry; renderStory(); return; }
    const tg = t.closest('[data-st-tog]'); if (tg) { const k = tg.dataset.stTog; S.stOpen[k] = S.stOpen[k] === false ? true : false; S.stKeep = true; renderStory(); return; }
    const bm = t.closest('[data-st-brmore]'); if (bm) { const ul = bm.closest('.st-br'); ul.querySelectorAll('.st-brx').forEach((x) => { x.hidden = false; }); bm.parentElement.remove(); return; }
    const go1 = t.closest('[data-st-go]'); if (go1) { const id = go1.dataset.stGo; gotoFn(stPath(id), stName(id)); return; }
    const fl = t.closest('[data-st-file]'); if (fl) { const p = fl.dataset.stFile; select(p); go('map'); return; }
    const dn = t.closest('.st-dn'); if (dn) { jump(dn.dataset.ch); return; }
    const nd = t.closest('.st-node');
    if (nd && S.stTab === 'flows') { const id = nd.dataset.n; gotoFn(stPath(id), stName(id)); }
  });
  el.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && (e.target.classList?.contains('st-node') || e.target.classList?.contains('st-dn'))) { e.preventDefault(); e.target.dispatchEvent(new MouseEvent('click', { bubbles: true })); } });
  // Hover a diagram node: its files in a small popover that stays while the pointer is on it.
  let hideT = 0;
  const pop = () => el.querySelector('.st-dpop');
  const showPop = (n) => {
    const p = pop(), host = n.closest('.st-dia-in'); if (!p || !host) return; clearTimeout(hideT);
    const i = (S.G.ideas || []).find((x) => x.id === n.dataset.ch); if (!i) return;
    p.innerHTML = `<div class="st-pop-h">${esc(stIdeaName(i))} · ${plural(i.files.length, 'file')}</div>${i.files.slice(0, 6).map((f) => `<button data-st-file="${esc(f)}">${esc(f)}</button>`).join('')}${i.files.length > 6 ? `<span>and ${i.files.length - 6} more</span>` : ''}`;
    p.hidden = false; const hr = host.getBoundingClientRect(), nr = n.getBoundingClientRect();
    p.style.left = Math.max(0, Math.min(hr.width - p.offsetWidth, nr.left - hr.left)) + 'px';
    p.style.top = Math.min(hr.height - p.offsetHeight, nr.bottom - hr.top + 6) + 'px';
  };
  const hidePop = () => { clearTimeout(hideT); hideT = setTimeout(() => { const p = pop(); if (p) p.hidden = true; }, 220); };
  el.addEventListener('mouseover', (e) => {
    const n = e.target.closest('.st-dn'); if (n) { showPop(n); return; }
    if (e.target.closest('.st-dpop')) { clearTimeout(hideT); return; }
    const nd = e.target.closest('.st-node'); if (nd) mark(nd);
  });
  el.addEventListener('mouseout', (e) => {
    if (e.target.closest('.st-dn, .st-dpop')) hidePop();
    if (!e.relatedTarget?.closest?.('.st-node')) mark(null);
  });
  el.addEventListener('focusin', (e) => { const n = e.target.closest('.st-dn'); if (n) showPop(n); const m = e.target.closest('.st-node'); if (m) mark(m); });
  el.addEventListener('focusout', () => { hidePop(); mark(null); });
  // Hover or focus a flow box: its arrows light up, the rest soften.
  function mark(nd) {
    const ch = nd?.closest('.st-chart'); el.querySelectorAll('.st-chart.hl').forEach((c) => { c.classList.remove('hl'); c.querySelectorAll('.on').forEach((x) => x.classList.remove('on')); });
    if (!ch || !nd) return; const id = nd.dataset.n; ch.classList.add('hl'); nd.classList.add('on');
    const ids = new Set([id]);
    ch.querySelectorAll('[data-f]').forEach((a) => { if (a.dataset.f === id || a.dataset.t === id) { a.classList.add('on'); ids.add(a.dataset.f); ids.add(a.dataset.t); } });
    ch.querySelectorAll('.st-node').forEach((n) => { if (ids.has(n.dataset.n)) n.classList.add('on'); });
  }
})();
