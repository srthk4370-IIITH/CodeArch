const { fmt } = require('./view');
let total = 0;
function record(x) { total += x; return fmt(total); }
function pad(s) { return ' ' + s; }
module.exports = { record, pad };
