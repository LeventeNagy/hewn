// Source text -> syntax tree. Every node carries `at`, its offset in the source,
// so that later stages can point at the exact place a problem came from.

export class HewnError extends Error {
  constructor(code, at, message, fix) {
    super(message);
    this.code = code;
    this.at = at;
    this.fix = fix;
  }
}

const TOKEN =
  /\s+|\/\/[^\n]*|("[^"\n]*")|(#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b)|(\d+(?:\.\d+)?|\.\d+)|([A-Za-z_]\w*)|(\.\.|[-+*/(){}=,:.])/y;

function lex(src) {
  const out = [];
  TOKEN.lastIndex = 0;
  let i = 0;
  while (i < src.length) {
    TOKEN.lastIndex = i;
    const m = TOKEN.exec(src);
    if (!m) throw new HewnError('E001', i, `Unexpected character ${JSON.stringify(src[i])}`);
    if (m[1] !== undefined) out.push({ t: 'str', v: m[1].slice(1, -1), at: i });
    else if (m[2] !== undefined) out.push({ t: 'color', v: m[2], at: i });
    else if (m[3] !== undefined) out.push({ t: 'num', v: Number(m[3]), at: i });
    else if (m[4] !== undefined) out.push({ t: 'id', v: m[4], at: i });
    else if (m[5] !== undefined) out.push({ t: m[5], v: m[5], at: i });
    i = TOKEN.lastIndex;
  }
  out.push({ t: 'end', v: 'end of file', at: src.length });
  return out;
}

const BLOCKS = ['budget', 'camera', 'sun', 'sky', 'fog', 'water', 'light'];
const TOP = ['scene', ...BLOCKS, 'material', 'shape', 'place', 'scatter'];

export function parse(src) {
  const toks = lex(src);
  let p = 0;
  const peek = () => toks[p];
  const is = (t, v) => peek().t === t && (v === undefined || peek().v === v);
  const take = (t, v) => {
    if (!is(t, v)) {
      throw new HewnError('E002', peek().at, `Expected ${v ?? describe(t)} but found ${JSON.stringify(String(peek().v))}`);
    }
    return toks[p++];
  };
  const maybe = (t, v) => (is(t, v) ? toks[p++] : null);
  const describe = (t) => ({ id: 'a name', num: 'a number', str: 'a "string"' })[t] ?? `"${t}"`;

  function expr() {
    let a = term();
    while (is('+') || is('-')) {
      const op = toks[p++];
      a = { k: 'bin', op: op.t, a, b: term(), at: op.at };
    }
    return a;
  }
  function term() {
    let a = unary();
    while (is('*') || is('/')) {
      const op = toks[p++];
      a = { k: 'bin', op: op.t, a, b: unary(), at: op.at };
    }
    return a;
  }
  function unary() {
    if (is('-')) {
      const op = toks[p++];
      return { k: 'neg', a: unary(), at: op.at };
    }
    let a = primary();
    while (maybe('.')) {
      const name = take('id');
      a = { k: 'method', obj: a, name: name.v, at: name.at, ...callArgs() };
    }
    return a;
  }
  function callArgs() {
    take('(');
    const args = [];
    const named = [];
    while (!is(')')) {
      if (is('id', 'for')) {
        const at = toks[p++].at;
        const v = take('id').v;
        take('id', 'in');
        const from = expr();
        take('..');
        const to = expr();
        take(':');
        args.push({ k: 'for', v, from, to, body: expr(), at });
      } else if (is('id') && toks[p + 1].t === '=') {
        const n = toks[p];
        p += 2;
        named.push({ name: n.v, value: expr(), at: n.at });
      } else args.push(expr());
      if (!maybe(',')) break;
    }
    take(')');
    return { args, named };
  }
  function primary() {
    const t = peek();
    if (t.t === 'num' || t.t === 'color' || t.t === 'str') {
      p++;
      return { k: t.t, v: t.v, at: t.at };
    }
    if (t.t === 'id') {
      p++;
      return is('(') ? { k: 'call', fn: t.v, at: t.at, ...callArgs() } : { k: 'name', v: t.v, at: t.at };
    }
    if (maybe('(')) {
      const items = [expr()];
      while (maybe(',')) items.push(expr());
      take(')');
      return items.length === 1 ? items[0] : { k: 'vec', items, at: t.at };
    }
    throw new HewnError('E002', t.at, `Expected a value but found ${JSON.stringify(String(t.v))}`);
  }
  // `key value` pairs. A value may be a range `a..b`.
  function props() {
    take('{');
    const out = [];
    while (!maybe('}')) {
      const key = take('id');
      let value = expr();
      if (maybe('..')) value = { k: 'range', a: value, b: expr(), at: value.at };
      out.push({ key: key.v, value, at: key.at });
    }
    return out;
  }
  // A shape used by place/scatter: `pine` or `pine(h = 4)`.
  function shapeRef() {
    const n = take('id');
    const args = is('(') ? callArgs() : { args: [], named: [] };
    return { k: 'call', fn: n.v, at: n.at, ...args };
  }

  const items = [];
  while (!is('end')) {
    const t = take('id');
    if (t.v === 'scene') items.push({ k: 'scene', title: take('str').v, at: t.at });
    else if (BLOCKS.includes(t.v)) items.push({ k: 'block', name: t.v, props: props(), at: t.at });
    else if (t.v === 'material') items.push({ k: 'material', name: take('id').v, props: props(), at: t.at });
    else if (t.v === 'shape') {
      const name = take('id').v;
      const params = [];
      take('(');
      while (!is(')')) {
        const n = take('id');
        take(':');
        const lo = expr();
        take('..');
        const hi = expr();
        take('=');
        params.push({ name: n.v, lo, hi, def: expr(), at: n.at });
        if (!maybe(',')) break;
      }
      take(')');
      take('{');
      let detail = null;
      const lets = [];
      let ret = null;
      while (!maybe('}')) {
        const s = take('id');
        if (s.v === 'detail') detail = expr();
        else if (s.v === 'let') {
          const n = take('id');
          take('=');
          lets.push({ name: n.v, value: expr(), at: n.at });
        } else if (s.v === 'return') ret = expr();
        else throw new HewnError('E003', s.at, `Unknown statement "${s.v}" in a shape`, 'Use detail, let or return.');
      }
      if (!ret) throw new HewnError('E004', t.at, `Shape "${name}" returns nothing`, 'End the shape with: return <solid>');
      items.push({ k: 'shape', name, params, detail, lets, ret, at: t.at });
    } else if (t.v === 'place') {
      const it = { k: 'place', shape: shapeRef(), at: t.at };
      for (;;) {
        if (maybe('id', 'on')) it.on = take('id');
        else if (maybe('id', 'at')) it.pos = expr();
        else if (maybe('id', 'turn')) it.turn = expr();
        else if (maybe('id', 'scale')) it.scale = expr();
        else if (maybe('id', 'sink')) it.sink = expr();
        else if (maybe('id', 'floating')) it.floating = true;
        else if (maybe('id', 'afloat')) it.afloat = true;
        else if (maybe('id', 'density')) it.density = expr();
        else break;
      }
      items.push(it);
    } else if (t.v === 'scatter') {
      const shape = shapeRef();
      take('id', 'on');
      items.push({ k: 'scatter', shape, on: take('id'), props: props(), at: t.at });
    } else throw new HewnError('E003', t.at, `Unknown item "${t.v}"`, suggest(t.v, TOP));
  }
  return items;
}

/** "Did you mean ..." for a misspelt name, or the full list when nothing is close. */
export function suggest(word, options) {
  const dist = (a, b) => {
    let row = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const next = [i];
      for (let j = 1; j <= b.length; j++) {
        next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
      row = next;
    }
    return row[b.length];
  };
  const best = [...options].map((o) => [dist(word, o), o]).sort((a, b) => a[0] - b[0])[0];
  if (best && best[0] <= Math.max(1, word.length / 3)) return `Did you mean "${best[1]}"?`;
  return `Available: ${[...options].join(', ')}`;
}
