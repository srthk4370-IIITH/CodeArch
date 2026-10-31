import { greet } from './greet';
import * as math from './util/math';
import type { Shape } from './types';
export function main(s: Shape) { return greet('x') + math.add(1, 2); }
export function twice() { return math.add(1,1) + math.add(2,2); }
