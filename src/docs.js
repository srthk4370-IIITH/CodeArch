// Finds the repo's own explanatory docs (README, ARCHITECTURE, CONTRIBUTING, docs/...).
// They carry the "why" that code alone does not, so the AI reads them alongside the skeleton.
const fs = require('fs');
const path = require('path');

const DOC_EXT = /\.(md|mdx|markdown|rst|adoc|txt)$/i;
const SKIP = /(^|\/)(CHANGELOG|CHANGES|HISTORY|LICENSE|LICENCE|COPYING|CODE_OF_CONDUCT|CONDUCT|CODEOWNERS|AUTHORS|CONTRIBUTORS|NOTICE|PATENTS|SECURITY|SUPPORT|FUNDING|RELEASE|RELEASES)[^/]*$|(^|\/)(node_modules|vendor|test|tests|__tests__|fixtures?|\.github\/ISSUE_TEMPLATE)\//i;
// Translated copies (docs/zh/, docs/ja-JP/...) repeat the English text.
const I18N = /(^|\/)(zh|zh-cn|zh-tw|ja|ja-jp|ko|ko-kr|es|fr|de|pt|pt-br|ru|it|tr|vi|id|uk|pl|fa|ar|he)(\/|$)/i;

function priority(p) {
  const base = path.posix.basename(p).toLowerCase();
  const depth = p.split('/').length - 1;
  if (/(^|\/)(examples?|demos?|samples?|playgrounds?|fuzz|benches)\//i.test(p)) return 20 - depth; // example apps: last
  if (depth === 0 && /^readme/.test(base)) return 100;
  if (/^(architecture|design|overview|internals|concepts|how[-_ ]?it[-_ ]?works)/.test(base)) return 90 - depth;
  if (/^(contributing|development|developing|hacking|building|setup)/.test(base)) return 80 - depth;
  if (/^(agents|claude|gemini|copilot-instructions)\.md$/.test(base)) return 75 - depth;
  if (/^readme/.test(base)) return 60 - depth * 2; // package / folder READMEs
  if (/(^|\/)docs?\//i.test(p)) return 45 - depth * 3;
  if (depth === 0) return 40;
  return 0;
}

function collectDocs(root, allPaths, { maxDocs = 40 } = {}) {
  const out = [];
  for (const p of allPaths) {
    if (!DOC_EXT.test(p) || SKIP.test(p) || I18N.test(p)) continue;
    if (/\.txt$/i.test(p) && !/^(readme|architecture|design|contributing)/i.test(path.posix.basename(p))) continue;
    const pr = priority(p);
    if (pr <= 0) continue;
    let text;
    try { text = fs.readFileSync(path.join(root, p), 'utf8'); } catch { continue; }
    if (text.length < 80) continue;
    const title = (text.match(/^#{1,2}\s+(.+)$/m) || text.match(/^(.+)\n[=]{3,}/m) || [, path.posix.basename(p)])[1].replace(/[`*_]/g, '').trim().slice(0, 80);
    out.push({ path: p, title, dir: path.posix.dirname(p), priority: pr, size: text.length, text });
  }
  return out.sort((a, b) => b.priority - a.priority || a.path.length - b.path.length).slice(0, maxDocs);
}

// Text block for a prompt, within a character budget. Badges, HTML and image lines are dropped.
function docsBlock(docs, maxChars, filter = () => true) {
  let used = 0;
  const parts = [];
  for (const d of docs.filter(filter)) {
    const clean = d.text.replace(/<!--[\s\S]*?-->/g, '').replace(/^\s*(\[!\[|!\[|<img|<p align|<\/?(div|p|a|picture|source)\b).*$/gim, '').replace(/\n{3,}/g, '\n\n').trim();
    const room = maxChars - used;
    if (room < 500) break;
    const chunk = clean.slice(0, Math.min(room, 20000));
    parts.push(`<doc path="${d.path}">\n${chunk}${chunk.length < clean.length ? '\n...(truncated)' : ''}\n</doc>`);
    used += chunk.length;
  }
  return parts.join('\n\n');
}

module.exports = { collectDocs, docsBlock };
