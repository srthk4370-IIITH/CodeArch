const { pad } = require('./core');
const SEP = ':';
function fmt(n) { return pad(String(n)); }
function label(k, v) { return k + SEP + v; }
function banner() { return label('v', 1); }
module.exports = { fmt, banner };
