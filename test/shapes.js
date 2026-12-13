// Data shapes: structs, interfaces, classes, dataclasses and who makes, changes and reads them.
const assert = require('assert');

module.exports = async function shapesTests(check) {
  const { shapesIn, addShapes } = require('../src/shapes');
  const cSrc = [
    '/* One job in the queue. */',
    'typedef struct job {',
    '  int id;',
    '  char owner[32];',
    '  struct job *next;',
    '} job_t;',
    '',
    'job_t *job_new(int id) {',
    '  job_t *j = malloc(sizeof(job_t));',
    '  j->id = id;',
    '  return j;',
    '}',
    'void job_bump(job_t *j) {',
    '  j->id += 1;',
    '}',
    'int job_id(job_t *j) {',
    '  return j->id;',
    '}',
    ''].join('\n');
  const tsSrc = [
    '/** A user account. */',
    'export interface Account { id: string; email?: string; tags: string[]; }',
    'export class Wallet {',
    '  balance: number = 0;',
    '  constructor(public owner: string) { this.limit = 5; }',
    '  deposit(n: number) { this.balance += n; }',
    '  show() { return this.balance; }',
    '}',
    'export function open(a: Account) { const w = new Wallet(a.id); return w; }',
    'export function rename(a: Account, e: string) { a.email = e; }',
    'export function who(a: Account) { return a.id; }',
    ''].join('\n');
  const pySrc = [
    'from dataclasses import dataclass',
    '@dataclass',
    'class Point:',
    '    """A point on the grid."""',
    '    x: int',
    '    y: int = 0',
    '',
    'class Box:',
    '    def __init__(self, w):',
    '        self.w = w',
    ''].join('\n');

  check('shapes: C typedef struct with fields and doc', () => {
    const [s] = shapesIn('a.h', cSrc);
    assert(s.name === 'job_t' && s.kind === 'struct' && s.line === 2, JSON.stringify(s));
    assert.deepStrictEqual(s.fields.map((f) => f.name), ['id', 'owner', 'next']);
    assert.strictEqual(s.fields[1].type, 'char[32]');
    assert.strictEqual(s.doc, 'One job in the queue.');
  });
  check('shapes: TS interface, class fields and constructor assignments', () => {
    const s = shapesIn('a.ts', tsSrc), a = s.find((x) => x.name === 'Account'), w = s.find((x) => x.name === 'Wallet');
    assert(a.kind === 'interface' && a.fields.map((f) => f.name).join() === 'id,email,tags' && a.doc === 'A user account.');
    assert(w.kind === 'class' && ['balance', 'owner', 'limit'].every((n) => w.fields.some((f) => f.name === n)), JSON.stringify(w.fields));
  });
  check('shapes: Python dataclass fields and __init__ attributes', () => {
    const s = shapesIn('a.py', pySrc), p = s.find((x) => x.name === 'Point'), b = s.find((x) => x.name === 'Box');
    assert(p.kind === 'dataclass' && p.fields.map((f) => `${f.name}:${f.type}`).join() === 'x:int,y:int' && p.doc === 'A point on the grid.');
    assert.deepStrictEqual(b.fields.map((f) => f.name), ['w']);
  });
  check('shapes: Go, Rust and Java are read', () => {
    assert.deepStrictEqual(shapesIn('a.go', 'type Server struct {\n\tAddr string\n\tPort, Max int `json:"p"`\n}\n')[0].fields.map((f) => f.name), ['Addr', 'Port', 'Max']);
    assert.deepStrictEqual(shapesIn('a.rs', 'pub struct Conn {\n    pub fd: i32,\n    buf: Vec<u8>,\n}\n')[0].fields.map((f) => f.name), ['fd', 'buf']);
    assert.deepStrictEqual(shapesIn('A.java', 'public class Item {\n  private final String name;\n  int qty = 1;\n  void go() {}\n}\n')[0].fields.map((f) => f.name), ['name', 'qty']);
  });
  check('shapes: functions sort into made, changed and read', () => {
    const fnsOf = (src, names) => {
      const lines = src.split('\n');
      return names.map((n) => { const i = lines.findIndex((l) => l.includes(n + '(')); let e = i; while (e < lines.length && !/^}/.test(lines[e])) e++; return { name: n, line: i + 1, end: e + 1 }; });
    };
    const res = addShapes({
      'a.c': { functions: fnsOf(cSrc, ['job_new', 'job_bump', 'job_id']) },
      'a.ts': { functions: fnsOf(tsSrc, ['open', 'rename', 'who']) },
    }, [{ path: 'a.c', src: cSrc }, { path: 'a.ts', src: tsSrc }]);
    const job = res.find((s) => s.name === 'job_t'), acc = res.find((s) => s.name === 'Account');
    assert(job.createdBy.includes('a.c#job_new') && job.changedBy.includes('a.c#job_bump') && job.readBy.includes('a.c#job_id'), JSON.stringify(job));
    assert(!job.readBy.includes('a.c#job_bump'));
    assert(acc.changedBy.includes('a.ts#rename') && acc.readBy.includes('a.ts#who'), JSON.stringify(acc));
    assert(res.every((s, i) => !i || res[i - 1].score >= s.score));
  });
  check('shapes: never throws on junk', () => {
    assert.deepStrictEqual(shapesIn('x.ts', null), []);
    assert.doesNotThrow(() => { shapesIn('x.c', 'struct {{{{ typedef enum'); shapesIn('x.py', 'class :'); addShapes({}, [{ path: 'x.c', src: 'struct A { int a;' }, { path: 'y.c', get src() { throw new Error('x'); } }]); });
  });
  const { analyze } = require('../src/analyze');
  const g = await analyze(require('path').join(__dirname, '..', 'src'));
  check('shapes: graph carries shapes on a real repo', () => {
    assert(Array.isArray(g.shapes) && g.shapes.length <= 40);
    for (const s of g.shapes) assert(s.name && s.file && s.line && Array.isArray(s.fields) && Array.isArray(s.readBy) && s.fields.length <= 30);
  });
};
