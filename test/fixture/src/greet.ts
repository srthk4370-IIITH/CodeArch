import { add } from './util/math';
let counter = 0;
/** Says hello and counts calls. */
export function greet(name: string) { counter++; return 'Hello ' + name + add(counter, 0); }
export function unusedHelper() { return 1; }
function neverCalled() { return 2; }
export function count() { return counter; }
