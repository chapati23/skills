// A small evaluator for the GitHub Actions expressions that the rendered ci.yml uses, so a test
// can compute a job name, a job or step `if:` and the concurrency keys for a sample event.
// It follows the expression syntax reference
// (https://docs.github.com/en/actions/reference/workflows-and-actions/expressions):
// literals, property access, `!`, `==`, `!=`, `&&`, `||`, grouping and format(). Strings
// compare without case. Operands of different types compare as numbers (null 0, booleans 1
// and 0, strings parsed as numbers, otherwise NaN). `&&` and `||` return an operand, as the
// documented `cond && 'a' || 'b'` pattern needs. A missing property is null. Status
// functions and the other operators are not supported: they throw.

const TOKEN = /\s*(?:('(?:[^']|'')*')|(\d+(?:\.\d+)?)|(==|!=|&&|\|\||[!().,])|([A-Za-z_][A-Za-z0-9_-]*))/y;

function tokenize(src) {
  const out = [];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < src.length) {
    if (/^\s*$/.test(src.slice(TOKEN.lastIndex))) break;
    const at = TOKEN.lastIndex;
    const m = TOKEN.exec(src);
    if (!m) throw new Error(`cannot read the expression at "${src.slice(at)}"`);
    if (m[1]) out.push({ t: 'lit', v: m[1].slice(1, -1).replace(/''/g, "'") });
    else if (m[2]) out.push({ t: 'lit', v: Number(m[2]) });
    else if (m[3]) out.push({ t: m[3] });
    else out.push({ t: 'id', v: m[4] });
  }
  return out;
}

const falsy = (v) => v === false || v === 0 || v === '' || v === null || Number.isNaN(v);

function toNumber(v) {
  if (v === null) return 0;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'number') return v;
  if (typeof v === 'string') {
    if (v.trim() === '') return 0;
    try { const n = JSON.parse(v); return typeof n === 'number' ? n : NaN; } catch { return NaN; }
  }
  return NaN;
}

function equal(a, b) {
  if (typeof a === 'string' && typeof b === 'string') return a.toLowerCase() === b.toLowerCase();
  if (a === null && b === null) return true;
  if (typeof a === typeof b && typeof a !== 'object') return a === b;
  return toNumber(a) === toNumber(b);
}

function format(pattern, ...args) {
  return String(pattern).replace(/\{\{|\}\}|\{(\d+)\}/g, (m, n) => (m === '{{' ? '{' : m === '}}' ? '}' : String(args[Number(n)] ?? '')));
}

export function evaluate(src, context) {
  const toks = tokenize(src);
  let i = 0;
  const peek = () => toks[i]?.t;
  const take = (t) => {
    if (peek() !== t) throw new Error(`expected ${t} in "${src}"`);
    return toks[i++];
  };
  function primary() {
    const tok = toks[i++];
    if (!tok) throw new Error(`unexpected end of "${src}"`);
    if (tok.t === 'lit') return tok.v;
    if (tok.t === '(') { const v = or(); take(')'); return v; }
    if (tok.t === '!') return falsy(primary());
    if (tok.t !== 'id') throw new Error(`unexpected ${tok.t} in "${src}"`);
    if (tok.v === 'null') return null;
    if (tok.v === 'true' || tok.v === 'false') return tok.v === 'true';
    if (peek() === '(') {
      if (tok.v !== 'format') throw new Error(`function ${tok.v}() is not supported`);
      take('(');
      const args = [or()];
      while (peek() === ',') { take(','); args.push(or()); }
      take(')');
      return format(...args);
    }
    let v = Object.hasOwn(context, tok.v) ? context[tok.v] : null;
    while (peek() === '.') {
      take('.');
      const key = take('id').v;
      v = v !== null && typeof v === 'object' && Object.hasOwn(v, key) ? v[key] : null;
    }
    return v;
  }
  function cmp() {
    let v = primary();
    while (peek() === '==' || peek() === '!=') {
      const op = toks[i++].t;
      const r = primary();
      v = op === '==' ? equal(v, r) : !equal(v, r);
    }
    return v;
  }
  function and() {
    let v = cmp();
    while (peek() === '&&') { i++; const r = cmp(); v = falsy(v) ? v : r; }
    return v;
  }
  function or() {
    let v = and();
    while (peek() === '||') { i++; const r = and(); v = falsy(v) ? r : v; }
    return v;
  }
  const v = or();
  if (i !== toks.length) throw new Error(`unexpected ${toks[i].t} in "${src}"`);
  return v;
}

// A workflow value: a string that is exactly one ${{ }} gives the expression's value; any other
// string joins its literal parts with the string form of each expression.
export function evaluateValue(value, context) {
  if (typeof value !== 'string') return value;
  const whole = value.match(/^\s*\$\{\{([\s\S]*)\}\}\s*$/);
  if (whole && !whole[1].includes('}}')) return evaluate(whole[1], context);
  return value.replace(/\$\{\{([\s\S]*?)\}\}/g, (_, e) => {
    const v = evaluate(e, context);
    return v === null ? '' : String(v);
  });
}

// An `if:` value: GitHub reads a bare string as an expression.
export function evaluateIf(value, context) {
  if (value === undefined) return true;
  const src = String(value).match(/^\s*\$\{\{([\s\S]*)\}\}\s*$/)?.[1] ?? String(value);
  return !falsy(evaluate(src, context));
}
