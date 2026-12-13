// Masks anything shaped like an API key or token, so a provider's error text (which may echo the key back)
// never reaches the browser, a log or an export. Also masks the exact secret values held in the environment.
const SHAPES = /\b(?:sk-ant-[\w-]{8,}|sk-(?:proj-)?[\w-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[\w]{20,}|AIza[\w-]{30,}|xox[abprs]-[\w-]{10,}|Bearer\s+[A-Za-z0-9._~+\/=-]{20,})/g;
const ENV_KEYS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'GITHUB_TOKEN', 'GH_TOKEN'];
function redact(text) {
  let s = String(text ?? '');
  for (const k of ENV_KEYS) { const v = process.env[k]; if (v && v.length >= 8 && s.includes(v)) s = s.split(v).join('****'); }
  return s.replace(SHAPES, (m) => (/^Bearer/i.test(m) ? 'Bearer ****' : m.slice(0, m.indexOf('-') > 0 && m.indexOf('-') < 8 ? m.indexOf('-') + 1 : 0) + '****'));
}
module.exports = { redact };
