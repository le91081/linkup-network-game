// Python 的子集：自動化工作站上跑的腳本（ENCOR 6.1「看懂基本的 Python 元件與腳本」）。
//
// 語法：變數、int / float / str / bool / None、list、tuple、dict、f-string 與 str.format、% 格式化、
//       if / elif / else、for（可以拆開 tuple）/ while / break / continue、def（預設值、關鍵字參數）、return、
//       try / except / else / finally、raise、with … as、import / from … import、串列與字典的推導式、條件運算式、
//       呼叫時的 *list 與 **dict。
// 模組：json、requests（真的走網路：對 IOS XE 的 RESTCONF，見 restconf.js）、urllib3、urllib.parse、
//       netmiko（ConnectHandler：真的開 SSH 登入設備下指令，見 automation.js 的 Conn）、re、sys、time。
// 沒有的：class、lambda、generator / yield、set、global / nonlocal、多重指定的星號、open() 之外的檔案操作。
//
// 錯誤照 Python 的格式印 Traceback；網路相關的錯誤另外附一行中文的說明（hint），像 Ansible 那樣。
import { restconf } from './restconf.js';
import { Conn, showLines } from './automation.js';
import { hostName } from './ios.js';
import { logEvent } from './ops.js';
import { isNexus } from './mtu.js';
import { cliBatch, nxPyStore, setNxPython } from './nxshell.js';
import { nxJson } from './nxjson.js';

// ───────────────────────── 錯誤與控制流程 ─────────────────────────

/** Python 的例外類別：name 是印出來的名稱（模組的例外帶模組路徑），parents 是父類別 */
class PyClass {
  constructor(name, parents = [], short) { this.name = name; this.parents = parents; this.short = short || name.split('.').pop(); }
  isSub(o) { return this === o || this.parents.some((p) => p.isSub(o)); }
}
const C = {};
const cls = (name, parents, short) => (C[short || name.split('.').pop()] = C[name] = new PyClass(name, parents.map((p) => C[p]), short));
cls('BaseException', []);
cls('Exception', ['BaseException']);
cls('SystemExit', ['BaseException']);
cls('KeyboardInterrupt', ['BaseException']);
for (const [n, p] of [['ArithmeticError', 'Exception'], ['ZeroDivisionError', 'ArithmeticError'], ['LookupError', 'Exception'], ['KeyError', 'LookupError'], ['IndexError', 'LookupError'],
  ['TypeError', 'Exception'], ['ValueError', 'Exception'], ['NameError', 'Exception'], ['UnboundLocalError', 'NameError'], ['AttributeError', 'Exception'], ['ImportError', 'Exception'],
  ['ModuleNotFoundError', 'ImportError'], ['OSError', 'Exception'], ['FileNotFoundError', 'OSError'], ['RuntimeError', 'Exception'], ['AssertionError', 'Exception'], ['StopIteration', 'Exception'],
  ['SyntaxError', 'Exception'], ['IndentationError', 'SyntaxError'], ['NotImplementedError', 'RuntimeError'], ['Warning', 'Exception'], ['UserWarning', 'Warning']]) cls(n, [p]);
C.IOError = C.OSError;
C.EnvironmentError = C.OSError;
cls('json.decoder.JSONDecodeError', ['ValueError'], 'json.JSONDecodeError');
cls('requests.exceptions.RequestException', ['OSError']);
cls('requests.exceptions.ConnectionError', ['requests.exceptions.RequestException']);
cls('requests.exceptions.SSLError', ['requests.exceptions.ConnectionError']);
cls('requests.exceptions.HTTPError', ['requests.exceptions.RequestException']);
cls('requests.exceptions.Timeout', ['requests.exceptions.RequestException']);
cls('requests.exceptions.JSONDecodeError', ['requests.exceptions.RequestException', 'json.decoder.JSONDecodeError']);
cls('urllib3.exceptions.InsecureRequestWarning', ['Warning']);
cls('netmiko.exceptions.NetmikoTimeoutException', ['Exception']);
cls('netmiko.exceptions.NetmikoAuthenticationException', ['Exception']);
cls('netmiko.exceptions.ReadTimeout', ['Exception']);
// NX-OS 的 cli 模組（設備上的 Python）
cls('errors.cmd_exec_error', ['Exception']);
cls('errors.cli_syntax_error', ['Exception']);
cls('errors.structured_output_not_supported_error', ['Exception']);

/** 例外的值（except … as e 拿到的那一個） */
class PyExc {
  constructor(c, msg, o = {}) { this.cls = c; this.msg = msg; this.args = o.args || (msg === '' ? [] : [msg]); this.hint = o.hint || ''; this.attrs = o.attrs || {}; }
}
/** 往上丟的 Python 例外：frames 是發生時的呼叫堆疊 */
class Raise extends Error { constructor(exc, frames) { super(exc.cls.name + ': ' + exc.msg); this.exc = exc; this.frames = frames; } }
class Break {}
class Continue {}
class Return { constructor(v) { this.v = v; } }
class TooLong extends Error {}

const err = (c, msg, hint) => new PyExc(C[c] || c, msg, { hint });

// ───────────────────────── 值 ─────────────────────────

/** float（int 用 JS 的 number）：Python 會區分 2 與 2.0 */
class Float { constructor(v) { this.v = v; } }
class Tuple { constructor(items) { this.items = items; } }
/** dict：保留插入順序；鍵只能是 str / int / float / bool / None */
class Dict {
  constructor(entries = []) { this.m = new Map(); for (const [k, v] of entries) this.set(k, v); }
  static key(k) { if (k instanceof Float) return Number.isInteger(k.v) ? k.v : 'f:' + k.v; if (k === true) return 1; if (k === false) return 0; if (k instanceof Tuple || Array.isArray(k) || k instanceof Dict) throw new Raise(err('TypeError', `unhashable type: '${typeName(k)}'`), null); return k; }
  set(k, v) { const kk = Dict.key(k); const e = this.m.get(kk); if (e) e[1] = v; else this.m.set(kk, [k, v]); }
  get(k) { const e = this.m.get(Dict.key(k)); return e ? e[1] : undefined; }
  has(k) { return this.m.has(Dict.key(k)); }
  del(k) { return this.m.delete(Dict.key(k)); }
  keys() { return [...this.m.values()].map((e) => e[0]); }
  values() { return [...this.m.values()].map((e) => e[1]); }
  items() { return [...this.m.values()].map((e) => new Tuple([e[0], e[1]])); }
  get size() { return this.m.size; }
}
/** 使用者用 def 定義的函式 */
class Func { constructor(name, params, body, glob) { Object.assign(this, { name, params, body, glob }); } }
/** 內建的函式：fn(args, kw) */
class Builtin { constructor(name, fn) { this.name = name; this.fn = fn; } }
class Module { constructor(name, attrs) { this.name = name; this.attrs = attrs; } }
/** 一般的物件（requests 的 Response、netmiko 的連線、re 的 Match）：attrs 是屬性，methods 是方法 */
class Obj { constructor(type, attrs = {}, methods = {}, repr) { Object.assign(this, { type, attrs, methods, reprText: repr }); } }
/** int、str 這類型別本身（isinstance、type() 用） */
class Type { constructor(name, conv) { this.name = name; this.conv = conv; } }

const isNum = (v) => typeof v === 'number' || v instanceof Float || typeof v === 'boolean';
const num = (v) => (v instanceof Float ? v.v : v === true ? 1 : v === false ? 0 : v);
const isFloat = (v) => v instanceof Float;
const mk = (x, f) => (f ? new Float(x) : x);

function typeName(v) {
  if (v === null || v === undefined) return 'NoneType';
  if (typeof v === 'boolean') return 'bool';
  if (typeof v === 'number') return 'int';
  if (v instanceof Float) return 'float';
  if (typeof v === 'string') return 'str';
  if (Array.isArray(v)) return 'list';
  if (v instanceof Tuple) return 'tuple';
  if (v instanceof Dict) return 'dict';
  if (v instanceof Func) return 'function';
  if (v instanceof Builtin) return 'builtin_function_or_method';
  if (v instanceof Module) return 'module';
  if (v instanceof PyExc) return v.cls.short;
  if (v instanceof PyClass || v instanceof Type) return 'type';
  if (v instanceof Obj) return v.type;
  return 'object';
}

function floatRepr(x) {
  if (Number.isNaN(x)) return 'nan';
  if (!Number.isFinite(x)) return x > 0 ? 'inf' : '-inf';
  if (Number.isInteger(x) && Math.abs(x) < 1e16) return x.toFixed(1);
  const s = String(x);
  return s.includes('e') ? s.replace(/e([+-])(\d)$/, 'e$10$2') : s;
}
function strRepr(s) {
  const q = s.includes("'") && !s.includes('"') ? '"' : "'";
  return q + s.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t').replace(new RegExp(q, 'g'), '\\' + q) + q;
}
function repr(v) {
  if (typeof v === 'string') return strRepr(v);
  if (Array.isArray(v)) return '[' + v.map(repr).join(', ') + ']';
  if (v instanceof Tuple) return '(' + v.items.map(repr).join(', ') + (v.items.length === 1 ? ',' : '') + ')';
  if (v instanceof Dict) return '{' + [...v.m.values()].map(([k, x]) => repr(k) + ': ' + repr(x)).join(', ') + '}';
  if (v instanceof PyExc) return `${v.cls.short}(${v.args.map(repr).join(', ')})`;
  return str(v);
}
function str(v) {
  if (v === null || v === undefined) return 'None';
  if (v === true) return 'True';
  if (v === false) return 'False';
  if (typeof v === 'number') return String(v);
  if (v instanceof Float) return floatRepr(v.v);
  if (typeof v === 'string') return v;
  if (v instanceof PyExc) return v.cls === C.KeyError && v.args.length === 1 ? repr(v.args[0]) : v.args.length === 1 ? str(v.args[0]) : v.args.length ? repr(new Tuple(v.args)) : '';
  if (v instanceof Func) return `<function ${v.name} at 0x7f3a2c1b${(v.name.length * 4096 + 0x1e0).toString(16).padStart(4, '0')}>`;
  if (v instanceof Builtin) return `<built-in function ${v.name}>`;
  if (v instanceof Module) return `<module '${v.name}'>`;
  if (v instanceof PyClass) return `<class '${v.name}'>`;
  if (v instanceof Type) return `<class '${v.name}'>`;
  if (v instanceof Obj) return v.reprText ? v.reprText() : `<${v.type} object at 0x7f3a2c1b5e50>`;
  return repr(v);
}
function truthy(v) {
  if (v === null || v === undefined || v === false || v === 0 || v === '') return false;
  if (v instanceof Float) return v.v !== 0;
  if (Array.isArray(v)) return v.length > 0;
  if (v instanceof Tuple) return v.items.length > 0;
  if (v instanceof Dict) return v.size > 0;
  if (v instanceof Obj && v.attrs.__bool__ != null) return !!v.attrs.__bool__;
  return true;
}
function eq(a, b) {
  if (isNum(a) && isNum(b)) return num(a) === num(b);
  if (a === null || a === undefined || b === null || b === undefined) return (a ?? null) === (b ?? null);
  if (typeof a === 'string' || typeof b === 'string') return a === b;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => eq(x, b[i]));
  if (a instanceof Tuple && b instanceof Tuple) return a.items.length === b.items.length && a.items.every((x, i) => eq(x, b.items[i]));
  if (a instanceof Dict && b instanceof Dict) return a.size === b.size && a.keys().every((k) => b.has(k) && eq(a.get(k), b.get(k)));
  return a === b;
}
/** 可以拿來跑 for 的東西 → JS 陣列 */
function iter(v) {
  if (Array.isArray(v)) return v.slice();
  if (v instanceof Tuple) return v.items.slice();
  if (typeof v === 'string') return [...v];
  if (v instanceof Dict) return v.keys();
  if (v instanceof Obj && v.attrs.__iter__) return v.attrs.__iter__.slice();
  throw new Raise(err('TypeError', `'${typeName(v)}' object is not iterable`), null);
}
/** JSON（JS 的值）→ Python 的值 */
export function fromJs(x) {
  if (x === null || x === undefined) return null;
  if (Array.isArray(x)) return x.map(fromJs);
  if (typeof x === 'object') return new Dict(Object.entries(x).map(([k, v]) => [k, fromJs(v)]));
  if (typeof x === 'number' && !Number.isInteger(x)) return new Float(x);
  return x;
}
/** Python 的值 → JSON 可以表示的 JS 值（json.dumps、requests 的 json=） */
function toJs(v) {
  if (v === null || v === undefined) return null;
  if (v instanceof Float) return v.v;
  if (Array.isArray(v)) return v.map(toJs);
  if (v instanceof Tuple) return v.items.map(toJs);
  if (v instanceof Dict) { const o = {}; for (const [k, x] of v.m.values()) o[typeof k === 'string' ? k : str(k)] = toJs(x); return o; }
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return v;
  throw new Raise(err('TypeError', `Object of type ${typeName(v)} is not JSON serializable`), null);
}

// ───────────────────────── 斷詞 ─────────────────────────

const KW = new Set(['False', 'None', 'True', 'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue', 'def', 'del', 'elif', 'else', 'except', 'finally', 'for', 'from', 'global', 'if', 'import', 'in', 'is', 'lambda', 'nonlocal', 'not', 'or', 'pass', 'raise', 'return', 'try', 'while', 'with', 'yield']);
const OPS = ['**=', '//=', '>>=', '<<=', '...', '**', '//', '==', '!=', '<=', '>=', '+=', '-=', '*=', '/=', '%=', '->', ':=', '<<', '>>', '+', '-', '*', '/', '%', '<', '>', '=', '(', ')', '[', ']', '{', '}', ',', ':', '.', ';', '@', '&', '|', '^', '~'];
const ESC = { n: '\n', t: '\t', r: '\r', '\\': '\\', "'": "'", '"': '"', 0: '\0', a: '\x07', b: '\b', f: '\f', v: '\v', '\n': '' };

/** 語法錯誤（還沒開始執行就發現的） */
export class PySyntax extends Error {
  constructor(kind, msg, line, col, text) { super(msg); Object.assign(this, { kind, line, col: col || 0, text: text ?? '' }); }
}

function unescape(s, line) {
  return s.replace(/\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|N\{[^}]*\}|[\s\S])/g, (m, c) => {
    if (c[0] === 'x' && c.length === 3) return String.fromCharCode(parseInt(c.slice(1), 16));
    if (c[0] === 'u' && c.length === 5) return String.fromCharCode(parseInt(c.slice(1), 16));
    if (c in ESC) return ESC[c];
    void line;
    return m; // 不認得的跳脫照原樣留著（Python 也是，只會有警告）
  });
}

function tokenize(src) {
  const s = String(src).replace(/\r\n?/g, '\n').replace(/\t/g, '    ') + '\n';
  const lines = s.split('\n');
  const toks = [], indents = [0];
  let i = 0, line = 1, depth = 0, bol = true;
  const syn = (msg, ln = line, col = 0, kind = 'SyntaxError') => new PySyntax(kind, msg, ln, col, lines[ln - 1]);
  const brackets = [];
  while (i < s.length) {
    if (bol && depth === 0) {
      let j = i, col = 0;
      while (s[j] === ' ') { j++; col++; }
      if (s[j] === '\n' || s[j] === '#') { while (s[j] !== '\n') j++; i = j + 1; line++; continue; }
      if (s[j] === '\\' && s[j + 1] === '\n') { i = j + 2; line++; continue; }
      if (col > indents[indents.length - 1]) { indents.push(col); toks.push({ t: 'INDENT', line }); }
      else {
        while (col < indents[indents.length - 1]) { indents.pop(); toks.push({ t: 'DEDENT', line }); }
        if (col !== indents[indents.length - 1]) throw syn('unindent does not match any outer indentation level', line, col, 'IndentationError');
      }
      i = j; bol = false;
    }
    const c = s[i];
    if (c === '\n') { if (depth === 0) { toks.push({ t: 'NEWLINE', line }); bol = true; } i++; line++; continue; }
    if (c === ' ') { i++; continue; }
    if (c === '#') { while (s[i] !== '\n') i++; continue; }
    if (c === '\\' && s[i + 1] === '\n') { i += 2; line++; continue; }
    const col = i - s.lastIndexOf('\n', i - 1) - 1;
    // 字串（可以有 r、f、b、u 前綴）
    const pm = /^([rRfFbBuU]{0,2})(['"])/.exec(s.slice(i, i + 4));
    if (pm && (pm[1] === '' || /^(r|f|b|u|rf|fr|rb|br)$/i.test(pm[1]))) {
      const pre = pm[1].toLowerCase(), q = pm[2], start = line;
      let j = i + pm[1].length;
      const triple = s.slice(j, j + 3) === q.repeat(3);
      const close = triple ? q.repeat(3) : q;
      j += close.length;
      let body = '', inExpr = 0;
      const isF = pre.includes('f');
      for (;;) {
        if (j >= s.length) throw syn('unterminated triple-quoted string literal (detected at line ' + (line) + ')', start, col);
        if (!triple && s[j] === '\n') throw syn(`unterminated string literal (detected at line ${start})`, start, col);
        // f-string 的 {運算式} 裡可以再放字串，引號和外面一樣也可以（Python 3.12，PEP 701）
        if (isF && inExpr > 0 && (s[j] === '"' || s[j] === "'")) {
          const q2 = s[j];
          let k = j + 1;
          while (k < s.length && s[k] !== q2 && s[k] !== '\n') k += s[k] === '\\' ? 2 : 1;
          if (s[k] !== q2) throw syn(`unterminated string literal (detected at line ${line})`, line, col);
          body += s.slice(j, k + 1);
          j = k + 1;
          continue;
        }
        if (isF && s[j] === '{') { if (inExpr === 0 && s[j + 1] === '{') { body += '{{'; j += 2; continue; } inExpr++; }
        else if (isF && s[j] === '}' && inExpr > 0) inExpr--;
        if (s[j] === '\\') { body += s[j] + (s[j + 1] || ''); if (s[j + 1] === '\n') line++; j += 2; continue; }
        if (inExpr === 0 && s.startsWith(close, j)) { j += close.length; break; }
        if (s[j] === '\n') line++;
        body += s[j++];
      }
      const raw = pre.includes('r');
      toks.push({ t: pre.includes('f') ? 'FSTR' : 'STR', v: pre.includes('f') ? body : raw ? body : unescape(body, start), raw, line: start, col });
      i = j;
      continue;
    }
    const nm = /^[A-Za-z_\u0080-\uffff][\w\u0080-\uffff]*/.exec(s.slice(i, i + 200));
    if (nm) { toks.push({ t: KW.has(nm[0]) ? 'KW' : 'NAME', v: nm[0], line, col }); i += nm[0].length; continue; }
    const nu = /^(0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(\d[\d_]*\.?[\d_]*|\.\d[\d_]*)([eE][+-]?\d+)?)/.exec(s.slice(i, i + 60));
    if (nu && nu[0] !== '.') {
      const t = nu[0].replace(/_/g, '');
      const isF = !/^0[xbo]/i.test(t) && /[.eE]/.test(t);
      if (/^0\d/.test(t) && !isF && !/^0+$/.test(t)) throw syn('leading zeros in decimal integer literals are not permitted; use an 0o prefix for octal integers', line, col);
      toks.push({ t: 'NUM', v: isF ? new Float(parseFloat(t)) : /^0[xbo]/i.test(t) ? parseInt(t.slice(2), { x: 16, b: 2, o: 8 }[t[1].toLowerCase()]) : parseInt(t, 10), line, col });
      i += nu[0].length;
      continue;
    }
    const op = OPS.find((o) => s.startsWith(o, i));
    if (!op) throw syn(`invalid character '${c}' (U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')})`, line, col);
    if ('([{'.includes(op)) { depth++; brackets.push({ op, line, col }); }
    if (')]}'.includes(op)) {
      const open = brackets.pop();
      if (!open) throw syn(`unmatched '${op}'`, line, col);
      if ({ ')': '(', ']': '[', '}': '{' }[op] !== open.op) throw syn(`closing parenthesis '${op}' does not match opening parenthesis '${open.op}'${open.line !== line ? ' on line ' + open.line : ''}`, line, col);
      depth--;
    }
    toks.push({ t: 'OP', v: op, line, col });
    i += op.length;
  }
  if (brackets.length) { const b = brackets[brackets.length - 1]; throw syn(`'${b.op}' was never closed`, b.line, b.col); }
  if (toks.length && toks[toks.length - 1].t !== 'NEWLINE') toks.push({ t: 'NEWLINE', line });
  while (indents.length > 1) { indents.pop(); toks.push({ t: 'DEDENT', line }); }
  toks.push({ t: 'END', line });
  return { toks, lines };
}

// ───────────────────────── 語法分析 ─────────────────────────

const COMPOUND = { if: "'if' statement", for: "'for' statement", while: "'while' statement", def: 'function definition', try: "'try' statement", with: "'with' statement", else: "'else' statement", elif: "'elif' statement", except: "'except' statement", finally: "'finally' statement" };

class Parser {
  constructor(src) { const r = tokenize(src); this.toks = r.toks; this.lines = r.lines; this.p = 0; }
  get tok() { return this.toks[this.p]; }
  peek(n = 1) { return this.toks[this.p + n]; }
  syn(msg, tk = this.tok, kind = 'SyntaxError') { return new PySyntax(kind, msg, tk.line, tk.col, this.lines[tk.line - 1]); }
  is(t, v) { const k = this.tok; return k.t === t && (v === undefined || k.v === v); }
  isOp(v) { return this.is('OP', v); }
  isKw(v) { return this.is('KW', v); }
  eat(t, v) { if (this.is(t, v)) return this.toks[this.p++]; return null; }
  need(t, v, what) {
    const k = this.eat(t, v);
    if (k) return k;
    if (v === ':' && t === 'OP') throw this.syn(this.isOp('=') ? "invalid syntax. Maybe you meant '==' or ':=' instead of '='?" : "expected ':'");
    if (this.tok.t === 'INDENT') throw this.syn('unexpected indent', this.tok, 'IndentationError');
    throw this.syn(what || 'invalid syntax');
  }

  file() {
    const body = [];
    while (!this.is('END')) {
      if (this.eat('NEWLINE')) continue;
      if (this.is('INDENT')) throw this.syn('unexpected indent', this.tok, 'IndentationError');
      body.push(...this.stmt());
    }
    return body;
  }
  block(kw, line) {
    this.need('OP', ':');
    if (!this.eat('NEWLINE')) return this.simple();
    if (!this.eat('INDENT')) throw new PySyntax('IndentationError', `expected an indented block after ${COMPOUND[kw] || 'statement'} on line ${line}`, this.tok.line, this.tok.col, this.lines[this.tok.line - 1]);
    const body = [];
    while (!this.eat('DEDENT')) { if (this.eat('NEWLINE')) continue; body.push(...this.stmt()); }
    return body;
  }
  stmt() {
    const k = this.tok;
    if (k.t === 'KW') {
      switch (k.v) {
        case 'if': return [this.ifStmt()];
        case 'for': { this.p++; const target = this.targetList(); this.need('KW', 'in', "invalid syntax (expected 'in')"); const it = this.testList(); const body = this.block('for', k.line); const orelse = this.isKw('else') ? (this.p++, this.block('else', this.toks[this.p - 1].line)) : []; return [{ t: 'for', target, iter: it, body, orelse, line: k.line }]; }
        case 'while': { this.p++; const test = this.test(); const body = this.block('while', k.line); const orelse = this.isKw('else') ? (this.p++, this.block('else', this.toks[this.p - 1].line)) : []; return [{ t: 'while', test, body, orelse, line: k.line }]; }
        case 'def': return [this.defStmt()];
        case 'try': return [this.tryStmt()];
        case 'with': {
          this.p++;
          const items = [];
          do { const e = this.test(); let as = null; if (this.eat('KW', 'as')) as = this.target(); items.push({ e, as }); } while (this.eat('OP', ','));
          return [{ t: 'with', items, body: this.block('with', k.line), line: k.line }];
        }
        case 'class': throw this.syn('這個模擬的 Python 沒有 class（請用 dict 與函式）');
        case 'elif': case 'else': case 'except': case 'finally': throw this.syn('invalid syntax');
        default:
      }
    }
    return this.simple();
  }
  ifStmt() {
    const k = this.tok;
    this.p++;
    const tests = [[this.test(), this.block('if', k.line)]];
    let orelse = [];
    for (;;) {
      if (this.isKw('elif')) { const e = this.tok; this.p++; tests.push([this.test(), this.block('elif', e.line)]); continue; }
      if (this.isKw('else')) { const e = this.tok; this.p++; orelse = this.block('else', e.line); }
      break;
    }
    return { t: 'if', tests, orelse, line: k.line };
  }
  defStmt() {
    const k = this.tok;
    this.p++;
    const name = this.need('NAME', undefined, 'invalid syntax').v;
    this.need('OP', '(');
    const params = [];
    while (!this.isOp(')')) {
      if (this.isOp('*') || this.isOp('**')) throw this.syn('這個模擬的 Python 不支援 *args / **kwargs 的參數');
      const pn = this.need('NAME', undefined, 'invalid syntax').v;
      if (this.eat('OP', ':')) this.test(); // 型別註記：略過
      let def = null;
      if (this.eat('OP', '=')) def = this.test();
      else if (params.some((x) => x.def)) throw this.syn('non-default argument follows default argument', this.toks[this.p - 1]);
      params.push({ name: pn, def });
      if (!this.eat('OP', ',')) break;
    }
    this.need('OP', ')');
    if (this.eat('OP', '->')) this.test();
    return { t: 'def', name, params, body: this.block('def', k.line), line: k.line };
  }
  tryStmt() {
    const k = this.tok;
    this.p++;
    const body = this.block('try', k.line), handlers = [];
    let orelse = [], fin = [];
    while (this.isKw('except')) {
      const e = this.tok;
      this.p++;
      let types = null, name = null;
      if (!this.isOp(':')) { types = this.test(); if (this.eat('KW', 'as')) name = this.need('NAME').v; }
      handlers.push({ types, name, body: this.block('except', e.line), line: e.line });
    }
    if (this.isKw('else')) { const e = this.tok; this.p++; orelse = this.block('else', e.line); }
    if (this.isKw('finally')) { const e = this.tok; this.p++; fin = this.block('finally', e.line); }
    if (!handlers.length && !fin.length) throw this.syn("expected 'except' or 'finally' block");
    return { t: 'try', body, handlers, orelse, fin, line: k.line };
  }
  simple() {
    const out = [this.small()];
    while (this.eat('OP', ';')) { if (this.is('NEWLINE')) break; out.push(this.small()); }
    if (!this.eat('NEWLINE')) {
      if (this.is('END')) return out;
      const k = this.tok;
      if (k.t === 'NAME' || k.t === 'NUM' || k.t === 'STR' || k.t === 'FSTR') throw this.syn('invalid syntax. Perhaps you forgot a comma?', k);
      throw this.syn('invalid syntax', k);
    }
    return out;
  }
  small() {
    const k = this.tok, line = k.line;
    if (k.t === 'KW') {
      switch (k.v) {
        case 'pass': this.p++; return { t: 'pass', line };
        case 'break': this.p++; return { t: 'break', line };
        case 'continue': this.p++; return { t: 'continue', line };
        case 'return': this.p++; return { t: 'return', e: this.is('NEWLINE') || this.isOp(';') ? null : this.testList(), line };
        case 'raise': { this.p++; const e = this.is('NEWLINE') ? null : this.test(); if (this.eat('KW', 'from')) this.test(); return { t: 'raise', e, line }; }
        case 'assert': { this.p++; const e = this.test(); const m = this.eat('OP', ',') ? this.test() : null; return { t: 'assert', e, m, line }; }
        case 'del': { this.p++; const ts = [this.target()]; while (this.eat('OP', ',')) ts.push(this.target()); return { t: 'del', ts, line }; }
        case 'global': case 'nonlocal': { this.p++; do this.need('NAME'); while (this.eat('OP', ',')); return { t: 'pass', line }; }
        case 'import': {
          this.p++;
          const names = [];
          do { const mod = this.dotted(); const as = this.eat('KW', 'as') ? this.need('NAME').v : null; names.push([mod, as]); } while (this.eat('OP', ','));
          return { t: 'import', names, line };
        }
        case 'from': {
          this.p++;
          const mod = this.dotted();
          this.need('KW', 'import');
          const paren = this.eat('OP', '(');
          const names = [];
          if (this.eat('OP', '*')) names.push(['*', null]);
          else do { if (paren && this.isOp(')')) break; const n = this.need('NAME').v; const as = this.eat('KW', 'as') ? this.need('NAME').v : null; names.push([n, as]); } while (this.eat('OP', ','));
          if (paren) this.need('OP', ')');
          return { t: 'from', mod, names, line };
        }
        default:
      }
    }
    const first = this.testList(true);
    const aug = ['+=', '-=', '*=', '/=', '//=', '%=', '**='].find((o) => this.isOp(o));
    if (aug) { this.p++; this.checkTarget(first, k); return { t: 'aug', target: first, op: aug.slice(0, -1), e: this.testList(), line }; }
    if (this.isOp('=')) {
      const targets = [first];
      let value;
      while (this.eat('OP', '=')) { value = this.testList(true); targets.push(value); }
      targets.pop();
      for (const tg of targets) this.checkTarget(tg, k);
      return { t: 'assign', targets, e: value, line };
    }
    if (this.isOp(':') && first.t === 'name') { this.p++; this.test(); if (this.eat('OP', '=')) return { t: 'assign', targets: [first], e: this.test(), line }; return { t: 'pass', line }; }
    return { t: 'expr', e: first, line };
  }
  checkTarget(e, k) {
    if (e.t === 'name' || e.t === 'attr' || e.t === 'sub') return;
    if (e.t === 'tuple' || e.t === 'list') { e.items.forEach((x) => this.checkTarget(x, k)); return; }
    const what = e.t === 'call' ? 'function call' : e.t === 'str' || e.t === 'num' || e.t === 'const' ? 'literal' : e.t === 'cmp' ? 'comparison' : 'expression';
    throw this.syn(`cannot assign to ${what} here. Maybe you meant '==' instead of '='?`, k);
  }
  dotted() { let n = this.need('NAME').v; while (this.eat('OP', '.')) n += '.' + this.need('NAME').v; return n; }
  target() { const e = this.orExpr(); this.checkTarget(e, this.tok); return e; }
  /** for 的目標：a 或 a, b（不吃 in） */
  targetList() {
    const k = this.tok, items = [this.orExpr()];
    while (this.eat('OP', ',')) { if (this.isKw('in')) break; items.push(this.orExpr()); }
    const e = items.length === 1 ? items[0] : { t: 'tuple', items };
    this.checkTarget(e, k);
    return e;
  }
  testList(star) {
    const k = this.tok;
    const items = [this.test(star)];
    let comma = false;
    while (this.isOp(',')) {
      comma = true;
      this.p++;
      if (this.is('NEWLINE') || this.isOp('=') || this.isOp(')') || this.is('END') || this.isOp(';')) break;
      items.push(this.test(star));
    }
    void k;
    return comma ? { t: 'tuple', items } : items[0];
  }
  test() {
    if (this.isKw('lambda')) throw this.syn('這個模擬的 Python 沒有 lambda（請用 def 定義函式）');
    const a = this.orTest();
    if (this.isKw('if')) {
      const save = this.p;
      this.p++;
      const c = this.orTest();
      if (!this.eat('KW', 'else')) { this.p = save; throw this.syn("expected 'else' after 'if' expression", this.toks[save]); }
      return { t: 'ifexp', c, a, b: this.test() };
    }
    return a;
  }
  orTest() { let a = this.andTest(); while (this.isKw('or')) { this.p++; a = { t: 'or', a, b: this.andTest() }; } return a; }
  andTest() { let a = this.notTest(); while (this.isKw('and')) { this.p++; a = { t: 'and', a, b: this.notTest() }; } return a; }
  notTest() { if (this.eat('KW', 'not')) return { t: 'not', a: this.notTest() }; return this.comparison(); }
  comparison() {
    const first = this.orExpr(), ops = [], vals = [first];
    for (;;) {
      let op = null;
      if (this.tok.t === 'OP' && ['<', '>', '==', '>=', '<=', '!='].includes(this.tok.v)) { op = this.tok.v; this.p++; }
      else if (this.isKw('in')) { op = 'in'; this.p++; }
      else if (this.isKw('not') && this.peek().t === 'KW' && this.peek().v === 'in') { op = 'not in'; this.p += 2; }
      else if (this.isKw('is')) { this.p++; op = this.eat('KW', 'not') ? 'is not' : 'is'; }
      if (!op) break;
      ops.push(op);
      vals.push(this.orExpr());
    }
    return ops.length ? { t: 'cmp', ops, vals } : first;
  }
  orExpr() { let a = this.xorExpr(); while (this.isOp('|')) { this.p++; a = { t: 'bin', op: '|', a, b: this.xorExpr() }; } return a; }
  xorExpr() { let a = this.andExpr(); while (this.isOp('^')) { this.p++; a = { t: 'bin', op: '^', a, b: this.andExpr() }; } return a; }
  andExpr() { let a = this.shift(); while (this.isOp('&')) { this.p++; a = { t: 'bin', op: '&', a, b: this.shift() }; } return a; }
  shift() { let a = this.arith(); while (this.isOp('<<') || this.isOp('>>')) { const op = this.tok.v; this.p++; a = { t: 'bin', op, a, b: this.arith() }; } return a; }
  arith() { let a = this.term(); while (this.isOp('+') || this.isOp('-')) { const op = this.tok.v; this.p++; a = { t: 'bin', op, a, b: this.term() }; } return a; }
  term() { let a = this.factor(); while (['*', '/', '//', '%', '@'].some((o) => this.isOp(o))) { const op = this.tok.v; this.p++; a = { t: 'bin', op, a, b: this.factor() }; } return a; }
  factor() { if (this.isOp('-') || this.isOp('+') || this.isOp('~')) { const op = this.tok.v; this.p++; return { t: 'un', op, a: this.factor() }; } return this.power(); }
  power() { const a = this.trailers(this.atom()); if (this.eat('OP', '**')) return { t: 'bin', op: '**', a, b: this.factor() }; return a; }
  trailers(e) {
    for (;;) {
      const k = this.tok;
      if (this.eat('OP', '(')) { e = { t: 'call', f: e, ...this.args(), line: k.line }; continue; }
      if (this.eat('OP', '[')) { e = { t: 'sub', o: e, idx: this.subscript(), line: k.line }; this.need('OP', ']'); continue; }
      if (this.eat('OP', '.')) { e = { t: 'attr', o: e, name: this.need('NAME', undefined, 'invalid syntax').v, line: k.line }; continue; }
      return e;
    }
  }
  subscript() {
    const part = () => (this.isOp(':') || this.isOp(']') || this.isOp(',') ? null : this.test());
    const lo = part();
    if (!this.isOp(':')) {
      if (this.isOp(',')) { const items = [lo]; while (this.eat('OP', ',')) { if (this.isOp(']')) break; items.push(this.test()); } return { t: 'tuple', items }; }
      return lo;
    }
    this.p++;
    const hi = part();
    let step = null;
    if (this.eat('OP', ':')) step = part();
    return { t: 'slice', lo, hi, step };
  }
  args() {
    const args = [], kw = [];
    while (!this.isOp(')')) {
      if (this.eat('OP', '**')) { kw.push({ star2: this.test() }); }
      else if (this.eat('OP', '*')) { args.push({ star: this.test() }); }
      else if (this.tok.t === 'NAME' && this.peek().t === 'OP' && this.peek().v === '=') { const n = this.tok.v; this.p += 2; kw.push({ name: n, e: this.test() }); }
      else {
        if (kw.length) throw this.syn('positional argument follows keyword argument');
        const e = this.test();
        if (this.isKw('for')) { args.push(this.compTail('gen', e)); }
        else args.push(e);
      }
      if (!this.eat('OP', ',')) break;
    }
    this.need('OP', ')', "'(' was never closed");
    return { args, kw };
  }
  compTail(kind, elt, key) {
    const gens = [];
    while (this.eat('KW', 'for')) {
      const target = this.targetList();
      this.need('KW', 'in');
      const it = this.orTest();
      const ifs = [];
      while (this.isKw('if')) { this.p++; ifs.push(this.orTest()); }
      gens.push({ target, iter: it, ifs });
    }
    return { t: 'comp', kind, elt, key, gens };
  }
  atom() {
    const k = this.tok;
    switch (k.t) {
      case 'NAME': this.p++; return { t: 'name', v: k.v, line: k.line };
      case 'NUM': this.p++; return { t: 'num', v: k.v };
      case 'STR': case 'FSTR': {
        const parts = [];
        while (this.is('STR') || this.is('FSTR')) { const s = this.toks[this.p++]; parts.push(s.t === 'FSTR' ? this.fstr(s) : { t: 'str', v: s.v }); }
        return parts.length === 1 ? parts[0] : { t: 'join', parts };
      }
      case 'KW':
        if (k.v === 'None' || k.v === 'True' || k.v === 'False') { this.p++; return { t: 'const', v: k.v === 'None' ? null : k.v === 'True' }; }
        throw this.syn('invalid syntax');
      case 'OP':
        if (k.v === '(') {
          this.p++;
          if (this.eat('OP', ')')) return { t: 'tuple', items: [] };
          const e = this.test();
          if (this.isKw('for')) { const g = this.compTail('gen', e); this.need('OP', ')'); return g; }
          if (this.eat('OP', ')')) return e;
          const items = [e];
          while (this.eat('OP', ',')) { if (this.isOp(')')) break; items.push(this.test()); }
          this.need('OP', ')');
          return { t: 'tuple', items };
        }
        if (k.v === '[') {
          this.p++;
          const items = [];
          if (this.eat('OP', ']')) return { t: 'list', items };
          const first = this.test();
          if (this.isKw('for')) { const c = this.compTail('list', first); this.need('OP', ']'); return c; }
          items.push(first);
          while (this.eat('OP', ',')) { if (this.isOp(']')) break; items.push(this.test()); }
          this.need('OP', ']', "'[' was never closed");
          return { t: 'list', items };
        }
        if (k.v === '{') {
          this.p++;
          const items = [];
          if (this.eat('OP', '}')) return { t: 'dict', items };
          if (this.eat('OP', '**')) { items.push({ star2: this.orExpr() }); }
          else {
            const key = this.test();
            if (!this.eat('OP', ':')) throw this.syn('這個模擬的 Python 沒有 set（{1, 2} 這種寫法）：字典要寫成 {"鍵": 值}');
            const val = this.test();
            if (this.isKw('for')) { const c = this.compTail('dict', val, key); this.need('OP', '}'); return c; }
            items.push([key, val]);
          }
          while (this.eat('OP', ',')) {
            if (this.isOp('}')) break;
            if (this.eat('OP', '**')) { items.push({ star2: this.orExpr() }); continue; }
            const key = this.test();
            if (!this.eat('OP', ':')) throw this.syn("':' expected after dictionary key");
            items.push([key, this.test()]);
          }
          this.need('OP', '}', "'{' was never closed");
          return { t: 'dict', items };
        }
        if (k.v === '...') { this.p++; return { t: 'const', v: null }; }
        throw this.syn('invalid syntax');
      case 'INDENT': throw this.syn('unexpected indent', k, 'IndentationError');
      case 'NEWLINE': case 'END': throw this.syn('invalid syntax');
      default: throw this.syn('invalid syntax');
    }
  }
  /** f-string：拆成文字與 {運算式!轉換:格式} */
  fstr(tk) {
    const s = tk.v, parts = [];
    let i = 0, lit = '';
    const flush = () => { if (lit) parts.push({ t: 'str', v: tk.raw ? lit : unescape(lit) }); lit = ''; };
    while (i < s.length) {
      const c = s[i];
      if (c === '{' && s[i + 1] === '{') { lit += '{'; i += 2; continue; }
      if (c === '}' && s[i + 1] === '}') { lit += '}'; i += 2; continue; }
      if (c === '}') throw new PySyntax('SyntaxError', "f-string: single '}' is not allowed", tk.line, tk.col, this.lines[tk.line - 1]);
      if (c !== '{') { lit += c; i++; continue; }
      flush();
      let j = i + 1, depth = 0, q = null;
      for (; j < s.length; j++) {
        const d = s[j];
        if (q) { if (d === q) q = null; continue; }
        if (d === '"' || d === "'") { q = d; continue; }
        if ('([{'.includes(d)) depth++;
        else if (')]}'.includes(d)) { if (d === '}' && depth === 0) break; depth--; }
        else if ((d === '!' && s[j + 1] !== '=') || d === ':') { if (depth === 0) break; }
      }
      const exprSrc = s.slice(i + 1, j);
      if (!exprSrc.trim()) throw new PySyntax('SyntaxError', "f-string: valid expression required before '}'", tk.line, tk.col, this.lines[tk.line - 1]);
      let conv = null, spec = null;
      if (s[j] === '!') { conv = s[j + 1]; j += 2; }
      if (s[j] === ':') { let k2 = j + 1, dd = 0; for (; k2 < s.length; k2++) { if (s[k2] === '{') dd++; else if (s[k2] === '}') { if (!dd) break; dd--; } } spec = s.slice(j + 1, k2); j = k2; }
      if (s[j] !== '}') throw new PySyntax('SyntaxError', "f-string: expecting '}'", tk.line, tk.col, this.lines[tk.line - 1]);
      const sub = new Parser(exprSrc.trim().replace(/=$/, ''));
      let e;
      try { e = sub.test(); } catch (x) { throw new PySyntax('SyntaxError', 'f-string: ' + x.message, tk.line, tk.col, this.lines[tk.line - 1]); }
      const selfDoc = /=\s*$/.test(exprSrc) && !/[=!<>]=\s*$/.test(exprSrc);
      if (selfDoc) parts.push({ t: 'str', v: exprSrc });
      const specE = spec != null && /[{}]/.test(spec) ? this.fstr({ ...tk, v: spec }) : spec;
      parts.push({ t: 'fmt', e, conv: conv || (selfDoc && spec == null ? 'r' : null), spec: specE });
      i = j + 1;
    }
    flush();
    return { t: 'join', parts };
  }
}

/** 只檢查語法（編輯器的提示用）：沒問題回傳 null，有問題回傳 { kind, line, col, msg } */
export function pyCheck(src) {
  try { new Parser(src).file(); return null; } catch (e) { if (e instanceof PySyntax) return { kind: e.kind, line: e.line, col: e.col, msg: e.message }; throw e; }
}

// ───────────────────────── 格式化 ─────────────────────────

function groupDigits(s, sep) { const [a, b] = s.split('.'); const neg = a.startsWith('-'); const d = neg ? a.slice(1) : a; const g = d.replace(/\B(?=(\d{3})+(?!\d))/g, sep); return (neg ? '-' : '') + g + (b != null ? '.' + b : ''); }

/** format(值, 格式)：[[填充]對齊][正負號][0][寬度][,][.精確度][型態] */
function formatSpec(v, spec) {
  if (!spec) return str(v);
  const m = /^(?:(.)?([<>^=]))?([+\- ])?(#)?(0)?(\d+)?([,_])?(?:\.(\d+))?([sdfFeEgGxXob%n])?$/s.exec(spec);
  if (!m) throw new Raise(err('ValueError', `Invalid format specifier '${spec}' for object of type '${typeName(v)}'`), null);
  let [, fill, align] = m;
  const [, , , sign, , zero, width, group, prec, type] = m;
  let s;
  const n = isNum(v);
  if (type && 'fFeE%gGdxXob'.includes(type) && !n) throw new Raise(err('ValueError', `Unknown format code '${type}' for object of type '${typeName(v)}'`), null);
  if (type === 'f' || type === 'F') s = num(v).toFixed(prec != null ? +prec : 6);
  else if (type === 'e' || type === 'E') { s = num(v).toExponential(prec != null ? +prec : 6).replace(/e([+-])(\d)$/, 'e$10$2'); if (type === 'E') s = s.toUpperCase(); }
  else if (type === '%') s = (num(v) * 100).toFixed(prec != null ? +prec : 6) + '%';
  else if (type === 'd' || type === 'n') { if (isFloat(v)) throw new Raise(err('ValueError', "Unknown format code 'd' for object of type 'float'"), null); s = String(num(v)); }
  else if (type === 'x' || type === 'X' || type === 'o' || type === 'b') { if (isFloat(v)) throw new Raise(err('ValueError', `Unknown format code '${type}' for object of type 'float'`), null); s = Math.trunc(num(v)).toString({ x: 16, X: 16, o: 8, b: 2 }[type]); if (type === 'X') s = s.toUpperCase(); }
  else if ((type === 'g' || type === 'G' || !type) && n && prec != null) s = String(+num(v).toPrecision(+prec || 1));
  else if (prec != null && !n) s = str(v).slice(0, +prec);
  else s = str(v);
  if (group && n) s = groupDigits(s, group);
  if (n && sign && num(v) >= 0) s = (sign === ' ' ? ' ' : sign === '+' ? '+' : '') + s;
  const w = +(width || 0);
  if (zero && !align) { fill = '0'; align = '='; }
  if (!align) align = n ? '>' : '<';
  fill = fill || ' ';
  if (s.length < w) {
    const pad = w - s.length;
    if (align === '<') s = s + fill.repeat(pad);
    else if (align === '>') s = fill.repeat(pad) + s;
    else if (align === '^') s = fill.repeat(Math.floor(pad / 2)) + s + fill.repeat(Math.ceil(pad / 2));
    else { const sg = /^[+\- ]/.test(s) ? s[0] : ''; s = sg + fill.repeat(pad) + s.slice(sg.length); }
  }
  return s;
}

/** "…%s…" % 值 */
function percentFormat(fmt, v) {
  const args = v instanceof Tuple ? v.items.slice() : [v];
  let k = 0;
  const out = fmt.replace(/%(\((\w+)\))?([-+ 0#]*)(\d+|\*)?(?:\.(\d+))?([sdirfFxXeEgGc%])/g, (m, _p, name, flags, width, prec, type) => {
    if (type === '%') return '%';
    let x;
    if (name) { if (!(v instanceof Dict)) throw new Raise(err('TypeError', 'format requires a mapping'), null); x = v.get(name); if (x === undefined) throw new Raise(new PyExc(C.KeyError, repr(name), { args: [name] }), null); }
    else { if (k >= args.length) throw new Raise(err('TypeError', 'not enough arguments for format string'), null); x = args[k++]; }
    let s;
    if (type === 's') s = str(x);
    else if (type === 'r') s = repr(x);
    else if (type === 'c') s = typeof x === 'string' ? x : String.fromCharCode(num(x));
    else {
      if (!isNum(x)) throw new Raise(err('TypeError', `%${type} format: a real number is required, not ${typeName(x)}`), null);
      if (type === 'd' || type === 'i') s = String(Math.trunc(num(x)));
      else if (type === 'x' || type === 'X') { s = Math.trunc(num(x)).toString(16); if (type === 'X') s = s.toUpperCase(); }
      else if (type === 'e' || type === 'E') s = num(x).toExponential(prec != null ? +prec : 6).replace(/e([+-])(\d)$/, 'e$10$2');
      else s = num(x).toFixed(prec != null ? +prec : 6);
      if (flags.includes('+') && num(x) >= 0) s = '+' + s;
    }
    if (prec != null && type === 's') s = s.slice(0, +prec);
    const w = +(width || 0);
    if (s.length < w) s = flags.includes('-') ? s.padEnd(w) : flags.includes('0') && type !== 's' ? s.padStart(w, '0') : s.padStart(w);
    return s;
  });
  if (k < args.length && !(v instanceof Dict)) throw new Raise(err('TypeError', 'not all arguments converted during string formatting'), null);
  return out;
}

/** str.format */
function strFormat(fmt, args, kw) {
  let auto = 0;
  return fmt.replace(/\{\{|\}\}|\{([^{}!:]*)(?:!([rsa]))?(?::([^{}]*))?\}/g, (m, field, conv, spec) => {
    if (m === '{{') return '{';
    if (m === '}}') return '}';
    let v;
    const path = field.match(/^([^.[]*)(.*)$/);
    const head = path[1];
    if (head === '') { if (auto >= args.length) throw new Raise(err('IndexError', `Replacement index ${auto} out of range for positional args tuple`), null); v = args[auto++]; }
    else if (/^\d+$/.test(head)) { if (+head >= args.length) throw new Raise(err('IndexError', `Replacement index ${head} out of range for positional args tuple`), null); v = args[+head]; }
    else { v = kw.get(head); if (v === undefined) throw new Raise(new PyExc(C.KeyError, repr(head), { args: [head] }), null); }
    for (const pm of path[2].matchAll(/\.(\w+)|\[([^\]]+)\]/g)) {
      if (pm[1]) v = getAttr(v, pm[1]);
      else v = subscr(v, /^\d+$/.test(pm[2]) && !(v instanceof Dict) ? +pm[2] : pm[2]);
    }
    if (conv === 'r') v = repr(v);
    else if (conv === 's') v = str(v);
    return formatSpec(v, spec || '');
  });
}

// ───────────────────────── 取值、索引、屬性 ─────────────────────────

function normIdx(i, n, what) {
  if (!isNum(i) || isFloat(i)) throw new Raise(err('TypeError', `${what} indices must be integers or slices, not ${typeName(i)}`), null);
  let k = num(i);
  if (k < 0) k += n;
  if (k < 0 || k >= n) throw new Raise(err('IndexError', `${what} index out of range`), null);
  return k;
}
function sliceOf(arr, sl) {
  const n = arr.length, step = sl.step == null ? 1 : num(sl.step);
  if (step === 0) throw new Raise(err('ValueError', 'slice step cannot be zero'), null);
  const clamp = (x, d) => { if (x == null) return d; let k = num(x); if (k < 0) k += n; return step > 0 ? Math.max(0, Math.min(n, k)) : Math.max(-1, Math.min(n - 1, k)); };
  const lo = clamp(sl.lo, step > 0 ? 0 : n - 1), hi = clamp(sl.hi, step > 0 ? n : -1);
  const out = [];
  if (step > 0) for (let k = lo; k < hi; k += step) out.push(arr[k]);
  else for (let k = lo; k > hi; k += step) out.push(arr[k]);
  return out;
}
class Slice { constructor(lo, hi, step) { Object.assign(this, { lo, hi, step }); } }
function subscr(o, i) {
  if (i instanceof Slice) {
    if (typeof o === 'string') return sliceOf([...o], i).join('');
    if (Array.isArray(o)) return sliceOf(o, i);
    if (o instanceof Tuple) return new Tuple(sliceOf(o.items, i));
  }
  if (Array.isArray(o)) return o[normIdx(i, o.length, 'list')];
  if (o instanceof Tuple) return o.items[normIdx(i, o.items.length, 'tuple')];
  if (typeof o === 'string') return [...o][normIdx(i, [...o].length, 'string')];
  if (o instanceof Dict) { const v = o.get(i); if (v === undefined) throw new Raise(new PyExc(C.KeyError, repr(i), { args: [i] }), null); return v; }
  if (o instanceof Obj && o.methods.__getitem__) return o.methods.__getitem__([i], new Dict());
  if (o === null) throw new Raise(err('TypeError', "'NoneType' object is not subscriptable"), null);
  throw new Raise(err('TypeError', `'${typeName(o)}' object is not subscriptable`), null);
}

const B = (name, fn) => new Builtin(name, fn);
const kwOf = (kw, name, d) => { const v = kw.get(name); return v === undefined ? d : v; };

function strMethods(s) {
  const chk = (n, a) => { if (typeof a !== 'string') throw new Raise(err('TypeError', `${n} arg must be None or str`), null); };
  return {
    upper: () => s.toUpperCase(), lower: () => s.toLowerCase(), title: () => s.replace(/\w\S*/g, (w) => w[0].toUpperCase() + w.slice(1).toLowerCase()), capitalize: () => (s ? s[0].toUpperCase() + s.slice(1).toLowerCase() : s),
    strip: (a) => (a[0] == null ? s.trim() : (chk('strip', a[0]), s.replace(new RegExp(`^[${a[0].replace(/[\]\\^-]/g, '\\$&')}]+|[${a[0].replace(/[\]\\^-]/g, '\\$&')}]+$`, 'g'), ''))),
    lstrip: (a) => (a[0] == null ? s.replace(/^\s+/, '') : s.replace(new RegExp(`^[${a[0].replace(/[\]\\^-]/g, '\\$&')}]+`), '')),
    rstrip: (a) => (a[0] == null ? s.replace(/\s+$/, '') : s.replace(new RegExp(`[${a[0].replace(/[\]\\^-]/g, '\\$&')}]+$`), '')),
    split: (a, kw) => {
      const sep = a[0] ?? kwOf(kw, 'sep', null), max = num(a[1] ?? kwOf(kw, 'maxsplit', -1));
      if (sep === '') throw new Raise(err('ValueError', 'empty separator'), null);
      if (sep == null) { const parts = s.trim().split(/\s+/).filter((x) => x !== ''); if (max >= 0 && parts.length > max + 1) { const re = s.trim().match(new RegExp(`^((?:\\S+\\s+){${max}})([\\s\\S]*)$`)); return [...re[1].trim().split(/\s+/), re[2]]; } return parts; }
      const parts = s.split(sep);
      return max >= 0 && parts.length > max + 1 ? [...parts.slice(0, max), parts.slice(max).join(sep)] : parts;
    },
    rsplit: (a) => { const sep = a[0] ?? null, max = num(a[1] ?? -1); if (sep == null) return s.trim().split(/\s+/).filter(Boolean); const parts = s.split(sep); return max >= 0 && parts.length > max + 1 ? [parts.slice(0, parts.length - max).join(sep), ...parts.slice(parts.length - max)] : parts; },
    splitlines: () => s.split(/\r?\n/).filter((x, i, arr) => !(i === arr.length - 1 && x === '')),
    join: (a) => { const items = iter(a[0]); const bad = items.findIndex((x) => typeof x !== 'string'); if (bad >= 0) throw new Raise(err('TypeError', `sequence item ${bad}: expected str instance, ${typeName(items[bad])} found`), null); return items.join(s); },
    replace: (a) => { chk('replace', a[0]); const n = a[2] == null ? -1 : num(a[2]); if (n < 0) return s.split(a[0]).join(str(a[1])); let out = s; for (let k = 0, at = 0; k < n; k++) { const j = out.indexOf(a[0], at); if (j < 0) break; out = out.slice(0, j) + a[1] + out.slice(j + a[0].length); at = j + a[1].length; } return out; },
    startswith: (a) => (a[0] instanceof Tuple ? a[0].items.some((x) => s.startsWith(x)) : s.startsWith(a[0])),
    endswith: (a) => (a[0] instanceof Tuple ? a[0].items.some((x) => s.endsWith(x)) : s.endsWith(a[0])),
    find: (a) => s.indexOf(a[0]), rfind: (a) => s.lastIndexOf(a[0]),
    index: (a) => { const k = s.indexOf(a[0]); if (k < 0) throw new Raise(err('ValueError', 'substring not found'), null); return k; },
    count: (a) => (a[0] === '' ? s.length + 1 : s.split(a[0]).length - 1),
    isdigit: () => /^\d+$/.test(s), isnumeric: () => /^\d+$/.test(s), isalpha: () => /^[^\W\d_]+$/.test(s), isalnum: () => /^[^\W_]+$/.test(s), isspace: () => /^\s+$/.test(s), isupper: () => /[A-Z]/.test(s) && s === s.toUpperCase(), islower: () => /[a-z]/.test(s) && s === s.toLowerCase(),
    zfill: (a) => s.padStart(num(a[0]), '0'), ljust: (a) => s.padEnd(num(a[0]), a[1] ?? ' '), rjust: (a) => s.padStart(num(a[0]), a[1] ?? ' '),
    center: (a) => { const w = num(a[0]), pad = Math.max(0, w - s.length), f = a[1] ?? ' '; return f.repeat(Math.floor(pad / 2)) + s + f.repeat(Math.ceil(pad / 2)); },
    partition: (a) => { const k = s.indexOf(a[0]); return k < 0 ? new Tuple([s, '', '']) : new Tuple([s.slice(0, k), a[0], s.slice(k + a[0].length)]); },
    format: (a, kw) => strFormat(s, a, kw),
    encode: () => s, decode: () => s,
  };
}
function listMethods(l) {
  return {
    append: (a) => { l.push(a[0]); return null; }, extend: (a) => { l.push(...iter(a[0])); return null; }, insert: (a) => { l.splice(num(a[0]) < 0 ? Math.max(0, l.length + num(a[0])) : num(a[0]), 0, a[1]); return null; },
    pop: (a) => { if (!l.length) throw new Raise(err('IndexError', 'pop from empty list'), null); const k = a[0] == null ? l.length - 1 : normIdx(a[0], l.length, 'pop'); return l.splice(k, 1)[0]; },
    remove: (a) => { const k = l.findIndex((x) => eq(x, a[0])); if (k < 0) throw new Raise(err('ValueError', 'list.remove(x): x not in list'), null); l.splice(k, 1); return null; },
    index: (a) => { const k = l.findIndex((x) => eq(x, a[0])); if (k < 0) throw new Raise(err('ValueError', `${repr(a[0])} is not in list`), null); return k; },
    count: (a) => l.filter((x) => eq(x, a[0])).length, reverse: () => { l.reverse(); return null; }, copy: () => l.slice(), clear: () => { l.length = 0; return null; },
    sort: (a, kw, I) => { const sorted = I.sortList(l, kwOf(kw, 'key', null), truthy(kwOf(kw, 'reverse', false))); l.splice(0, l.length, ...sorted); return null; },
  };
}
function dictMethods(d) {
  return {
    get: (a) => { const v = d.get(a[0]); return v === undefined ? (a[1] ?? null) : v; },
    keys: () => d.keys(), values: () => d.values(), items: () => d.items(),
    update: (a, kw) => { if (a[0] instanceof Dict) for (const [k, v] of a[0].m.values()) d.set(k, v); else if (a[0] != null) for (const p of iter(a[0])) { const t = iter(p); d.set(t[0], t[1]); } for (const [k, v] of kw.m.values()) d.set(k, v); return null; },
    pop: (a) => { const v = d.get(a[0]); if (v === undefined) { if (a.length > 1) return a[1]; throw new Raise(new PyExc(C.KeyError, repr(a[0]), { args: [a[0]] }), null); } d.del(a[0]); return v; },
    setdefault: (a) => { const v = d.get(a[0]); if (v !== undefined) return v; d.set(a[0], a[1] ?? null); return a[1] ?? null; },
    copy: () => new Dict(d.items().map((t) => t.items)), clear: () => { d.m.clear(); return null; },
  };
}
function getAttr(o, name) {
  const bind = (table) => (name in table ? B(name, (a, kw, I) => table[name](a, kw, I)) : undefined);
  let v;
  if (typeof o === 'string') v = bind(strMethods(o));
  else if (Array.isArray(o)) v = bind(listMethods(o));
  else if (o instanceof Dict) v = bind(dictMethods(o));
  else if (o instanceof Module) v = o.attrs[name];
  else if (o instanceof Obj) { v = name in o.attrs ? o.attrs[name] : o.methods[name] ? B(name, o.methods[name]) : undefined; }
  else if (o instanceof PyExc) { v = name === 'args' ? new Tuple(o.args) : o.attrs[name]; }
  else if ((o instanceof Type || o instanceof PyClass) && name === '__name__') v = o instanceof Type ? o.name : o.short;
  else if (o instanceof Tuple) v = bind({ count: (a) => o.items.filter((x) => eq(x, a[0])).length, index: (a) => { const k = o.items.findIndex((x) => eq(x, a[0])); if (k < 0) throw new Raise(err('ValueError', 'tuple.index(x): x not in tuple'), null); return k; } });
  if (v !== undefined) return v;
  if (o instanceof Module) throw new Raise(err('AttributeError', `module '${o.name}' has no attribute '${name}'`), null);
  if (o === null || o === undefined) throw new Raise(err('AttributeError', `'NoneType' object has no attribute '${name}'`), null);
  throw new Raise(err('AttributeError', `'${typeName(o)}' object has no attribute '${name}'`), null);
}

// ───────────────────────── 執行 ─────────────────────────

const MAX_STEPS = 200000;

class Interp {
  constructor(host) {
    this.host = host; // { state, devId, file, lines, out(text, cls), files }
    this.frames = [{ name: '<module>', line: 0 }];
    this.steps = 0;
    this.modules = {};
    this.builtins = makeBuiltins(this);
    this.glob = new Map([['__name__', '__main__'], ['__file__', host.file]]);
  }
  snapshot() { return this.frames.map((f) => ({ name: f.name, line: f.line })); }
  raise(exc) { return new Raise(exc, this.snapshot()); }
  /** 從內建函式丟出來、還沒有堆疊的例外：補上目前的堆疊 */
  fix(e) { if (e instanceof Raise && !e.frames) e.frames = this.snapshot(); return e; }

  lookup(name, scope) {
    if (scope.local && scope.local.has(name)) return scope.local.get(name);
    if (this.glob.has(name)) return this.glob.get(name);
    if (name in this.builtins) return this.builtins[name];
    throw this.raise(err('NameError', `name '${name}' is not defined${['true', 'false', 'none', 'null'].includes(name) ? `. Did you mean: '${name === 'null' ? 'None' : name[0].toUpperCase() + name.slice(1)}'?` : ''}`));
  }
  setVar(name, v, scope) { (scope.local || this.glob).set(name, v); }

  run(body) { this.execBlock(body, { local: null }); }
  execBlock(body, scope) { for (const s of body) this.exec(s, scope); }
  exec(s, scope) {
    if (++this.steps > MAX_STEPS) throw new TooLong();
    this.frames[this.frames.length - 1].line = s.line;
    try { this.exec0(s, scope); } catch (x) { throw this.fix(x); }
  }
  exec0(s, scope) {
    switch (s.t) {
      case 'expr': this.ev(s.e, scope); return;
      case 'assign': { const v = this.ev(s.e, scope); for (const t of s.targets) this.assign(t, v, scope); return; }
      case 'aug': { const cur = this.ev(s.target, scope); this.assign(s.target, this.binop(s.op, cur, this.ev(s.e, scope), true), scope); return; }
      case 'pass': return;
      case 'break': throw new Break();
      case 'continue': throw new Continue();
      case 'return': throw new Return(s.e ? this.ev(s.e, scope) : null);
      case 'if': {
        for (const [c, body] of s.tests) if (truthy(this.ev(c, scope))) { this.execBlock(body, scope); return; }
        this.execBlock(s.orelse, scope);
        return;
      }
      case 'for': {
        const items = this.iterOf(this.ev(s.iter, scope));
        let broke = false;
        for (const x of items) {
          this.assign(s.target, x, scope);
          try { this.execBlock(s.body, scope); } catch (e) { if (e instanceof Break) { broke = true; break; } if (e instanceof Continue) continue; throw e; }
          this.frames[this.frames.length - 1].line = s.line;
          if (++this.steps > MAX_STEPS) throw new TooLong();
        }
        if (!broke) this.execBlock(s.orelse, scope);
        return;
      }
      case 'while': {
        let broke = false;
        while (truthy(this.ev(s.test, scope))) {
          try { this.execBlock(s.body, scope); } catch (e) { if (e instanceof Break) { broke = true; break; } if (e instanceof Continue) continue; throw e; }
          this.frames[this.frames.length - 1].line = s.line;
          if (++this.steps > MAX_STEPS) throw new TooLong();
        }
        if (!broke) this.execBlock(s.orelse, scope);
        return;
      }
      case 'def': {
        const params = s.params.map((p) => ({ name: p.name, def: p.def ? this.ev(p.def, scope) : undefined }));
        this.setVar(s.name, new Func(s.name, params, s.body), scope);
        return;
      }
      case 'try': return this.tryStmt(s, scope);
      case 'raise': {
        if (!s.e) { if (scope.handling) throw scope.handling; throw this.raise(err('RuntimeError', 'No active exception to reraise')); }
        let v = this.ev(s.e, scope);
        if (v instanceof PyClass) v = new PyExc(v, '', { args: [] });
        if (!(v instanceof PyExc)) throw this.raise(err('TypeError', 'exceptions must derive from BaseException'));
        throw this.raise(v);
      }
      case 'assert': if (!truthy(this.ev(s.e, scope))) throw this.raise(new PyExc(C.AssertionError, s.m ? str(this.ev(s.m, scope)) : '', { args: s.m ? [this.ev(s.m, scope)] : [] })); return;
      case 'del': for (const t of s.ts) this.del(t, scope); return;
      case 'with': return this.withStmt(s, scope, 0);
      case 'import': {
        for (const [mod, as] of s.names) {
          const m = this.importMod(mod);
          if (as) this.setVar(as, m, scope);
          else { const top = mod.split('.')[0]; this.setVar(top, this.importMod(top), scope); }
        }
        return;
      }
      case 'from': {
        const m = this.importMod(s.mod);
        for (const [n, as] of s.names) {
          if (n === '*') { for (const [k, v] of Object.entries(m.attrs)) this.setVar(k, v, scope); continue; }
          let v = m.attrs[n];
          if (v === undefined) { try { v = this.importMod(s.mod + '.' + n); } catch { v = undefined; } }
          if (v === undefined) throw this.raise(err('ImportError', `cannot import name '${n}' from '${s.mod}'`));
          this.setVar(as || n, v, scope);
        }
        return;
      }
      default: throw new Error('unknown stmt ' + s.t);
    }
  }
  tryStmt(s, scope) {
    let pending = null;
    try {
      let handled = false;
      try { this.execBlock(s.body, scope); } catch (e) {
        if (!(e instanceof Raise)) throw e;
        this.fix(e);
        const h = s.handlers.find((x) => {
          if (!x.types) return true;
          const t = this.ev(x.types, scope);
          const list = t instanceof Tuple ? t.items : [t];
          return list.some((c) => c instanceof PyClass && e.exc.cls.isSub(c));
        });
        if (!h) throw e;
        if (h.name) this.setVar(h.name, e.exc, scope);
        const inner = { ...scope, handling: e };
        this.frames[this.frames.length - 1].line = h.line;
        this.execBlock(h.body, inner);
        handled = true;
      }
      if (!handled) this.execBlock(s.orelse, scope);
    } catch (e) { pending = e; }
    if (s.fin.length) this.execBlock(s.fin, scope);
    if (pending) throw pending;
  }
  withStmt(s, scope, k) {
    if (k >= s.items.length) { this.execBlock(s.body, scope); return; }
    const it = s.items[k];
    const cm = this.ev(it.e, scope);
    const enter = cm instanceof Obj && cm.methods.__enter__;
    const v = enter ? cm.methods.__enter__([], new Dict(), this) : cm;
    if (it.as) this.assign(it.as, v, scope);
    try { this.withStmt(s, scope, k + 1); } finally { if (cm instanceof Obj && cm.methods.__exit__) cm.methods.__exit__([], new Dict(), this); }
  }
  assign(t, v, scope) {
    switch (t.t) {
      case 'name': this.setVar(t.v, v, scope); return;
      case 'tuple': case 'list': {
        const items = this.iterOf(v);
        if (items.length !== t.items.length) throw this.raise(err('ValueError', items.length > t.items.length ? `too many values to unpack (expected ${t.items.length})` : `not enough values to unpack (expected ${t.items.length}, got ${items.length})`));
        t.items.forEach((x, i) => this.assign(x, items[i], scope));
        return;
      }
      case 'sub': {
        const o = this.ev(t.o, scope), i = this.evIdx(t.idx, scope);
        if (Array.isArray(o)) { o[normIdx(i, o.length, 'list assignment')] = v; return; }
        if (o instanceof Dict) { o.set(i, v); return; }
        throw this.raise(err('TypeError', `'${typeName(o)}' object does not support item assignment`));
      }
      case 'attr': {
        const o = this.ev(t.o, scope);
        if (o instanceof Obj) { o.attrs[t.name] = v; return; }
        throw this.raise(err('AttributeError', `'${typeName(o)}' object attribute '${t.name}' is read-only`));
      }
      default: throw this.raise(err('SyntaxError', 'cannot assign'));
    }
  }
  del(t, scope) {
    if (t.t === 'name') { const m = scope.local && scope.local.has(t.v) ? scope.local : this.glob; if (!m.delete(t.v)) throw this.raise(err('NameError', `name '${t.v}' is not defined`)); return; }
    if (t.t === 'sub') {
      const o = this.ev(t.o, scope), i = this.evIdx(t.idx, scope);
      if (o instanceof Dict) { if (!o.del(i)) throw this.raise(new PyExc(C.KeyError, repr(i), { args: [i] })); return; }
      if (Array.isArray(o)) { o.splice(normIdx(i, o.length, 'list assignment'), 1); return; }
    }
    throw this.raise(err('TypeError', 'cannot delete'));
  }
  iterOf(v) { try { return iter(v); } catch (e) { throw this.fix(e); } }
  evIdx(e, scope) { return e && e.t === 'slice' ? new Slice(e.lo && this.ev(e.lo, scope), e.hi && this.ev(e.hi, scope), e.step && this.ev(e.step, scope)) : this.ev(e, scope); }

  ev(e, scope) {
    try { return this.ev0(e, scope); } catch (x) { throw this.fix(x); }
  }
  ev0(e, scope) {
    switch (e.t) {
      case 'name': return this.lookup(e.v, scope);
      case 'num': return e.v;
      case 'str': return e.v;
      case 'const': return e.v;
      case 'join': return e.parts.map((p) => (p.t === 'fmt' ? this.fmtPart(p, scope) : p.t === 'join' ? this.ev(p, scope) : p.v)).join('');
      case 'list': return e.items.map((x) => this.ev(x, scope));
      case 'tuple': return new Tuple(e.items.map((x) => this.ev(x, scope)));
      case 'dict': {
        const d = new Dict();
        for (const it of e.items) {
          if (it.star2) { const o = this.ev(it.star2, scope); if (!(o instanceof Dict)) throw this.raise(err('TypeError', `'${typeName(o)}' object is not a mapping`)); for (const [k, v] of o.m.values()) d.set(k, v); }
          else d.set(this.ev(it[0], scope), this.ev(it[1], scope));
        }
        return d;
      }
      case 'comp': return this.comp(e, scope);
      case 'ifexp': return truthy(this.ev(e.c, scope)) ? this.ev(e.a, scope) : this.ev(e.b, scope);
      case 'and': { const a = this.ev(e.a, scope); return truthy(a) ? this.ev(e.b, scope) : a; }
      case 'or': { const a = this.ev(e.a, scope); return truthy(a) ? a : this.ev(e.b, scope); }
      case 'not': return !truthy(this.ev(e.a, scope));
      case 'un': {
        const a = this.ev(e.a, scope);
        if (!isNum(a)) throw this.raise(err('TypeError', `bad operand type for unary ${e.op}: '${typeName(a)}'`));
        if (e.op === '-') return mk(-num(a), isFloat(a));
        if (e.op === '~') return ~num(a);
        return mk(num(a), isFloat(a));
      }
      case 'bin': return this.binop(e.op, this.ev(e.a, scope), this.ev(e.b, scope));
      case 'cmp': {
        let a = this.ev(e.vals[0], scope);
        for (let k = 0; k < e.ops.length; k++) {
          const b = this.ev(e.vals[k + 1], scope);
          if (!this.compare(e.ops[k], a, b)) return false;
          a = b;
        }
        return true;
      }
      case 'attr': return getAttr(this.ev(e.o, scope), e.name);
      case 'sub': return subscr(this.ev(e.o, scope), this.evIdx(e.idx, scope));
      case 'call': {
        const f = this.ev(e.f, scope);
        const args = [], kw = new Dict();
        for (const a of e.args) {
          if (a.star) args.push(...this.iterOf(this.ev(a.star, scope)));
          else if (a.t === 'comp') args.push(this.comp(a, scope));
          else args.push(this.ev(a, scope));
        }
        for (const k of e.kw) {
          if (k.star2) {
            const o = this.ev(k.star2, scope);
            if (!(o instanceof Dict)) throw this.raise(err('TypeError', `${this.fname(f)} argument after ** must be a mapping, not ${typeName(o)}`));
            for (const [kk, v] of o.m.values()) { if (kw.has(kk)) throw this.raise(err('TypeError', `${this.fname(f)} got multiple values for keyword argument '${kk}'`)); kw.set(kk, v); }
          } else kw.set(k.name, this.ev(k.e, scope));
        }
        return this.call(f, args, kw);
      }
      case 'slice': return new Slice(e.lo && this.ev(e.lo, scope), e.hi && this.ev(e.hi, scope), e.step && this.ev(e.step, scope));
      default: throw new Error('unknown expr ' + e.t);
    }
  }
  fname(f) { return f instanceof Func || f instanceof Builtin ? f.name + '()' : typeName(f) + '()'; }
  fmtPart(p, scope) {
    let v = this.ev(p.e, scope);
    if (p.conv === 'r') v = repr(v);
    else if (p.conv === 's') v = str(v);
    const spec = p.spec && typeof p.spec === 'object' ? this.ev(p.spec, scope) : p.spec;
    return formatSpec(v, spec || '');
  }
  comp(e, scope) {
    const local = new Map(scope.local || []);
    const inner = { local, compParent: scope };
    // 推導式裡用到的外層變數：函式裡的區域變數複製一份；全域的照常查
    const out = e.kind === 'dict' ? new Dict() : [];
    const loop = (k) => {
      if (k === e.gens.length) {
        if (e.kind === 'dict') out.set(this.ev(e.key, inner), this.ev(e.elt, inner));
        else out.push(this.ev(e.elt, inner));
        return;
      }
      const g = e.gens[k];
      for (const x of this.iterOf(this.ev(g.iter, inner))) {
        if (++this.steps > MAX_STEPS) throw new TooLong();
        this.assign(g.target, x, inner);
        if (g.ifs.every((c) => truthy(this.ev(c, inner)))) loop(k + 1);
      }
    };
    loop(0);
    return out;
  }
  compare(op, a, b) {
    switch (op) {
      case '==': return eq(a, b);
      case '!=': return !eq(a, b);
      case 'is': return (a ?? null) === (b ?? null) || (typeof a === 'boolean' && a === b);
      case 'is not': return !((a ?? null) === (b ?? null));
      case 'in': case 'not in': {
        let r;
        if (typeof b === 'string') { if (typeof a !== 'string') throw this.raise(err('TypeError', `'in <string>' requires string as left operand, not ${typeName(a)}`)); r = b.includes(a); }
        else if (b instanceof Dict) r = b.has(a);
        else if (Array.isArray(b) || b instanceof Tuple) r = iter(b).some((x) => eq(x, a));
        else throw this.raise(err('TypeError', `argument of type '${typeName(b)}' is not iterable`));
        return op === 'in' ? r : !r;
      }
      default: {
        let x, y;
        if (isNum(a) && isNum(b)) { x = num(a); y = num(b); }
        else if (typeof a === 'string' && typeof b === 'string') { x = a; y = b; }
        else if ((Array.isArray(a) && Array.isArray(b)) || (a instanceof Tuple && b instanceof Tuple)) { const A = iter(a), Bv = iter(b); let k = 0; while (k < A.length && k < Bv.length && eq(A[k], Bv[k])) k++; if (k < A.length && k < Bv.length) return this.compare(op, A[k], Bv[k]); x = A.length; y = Bv.length; }
        else throw this.raise(err('TypeError', `'${op}' not supported between instances of '${typeName(a)}' and '${typeName(b)}'`));
        return op === '<' ? x < y : op === '>' ? x > y : op === '<=' ? x <= y : x >= y;
      }
    }
  }
  binop(op, a, b) {
    const bad = () => this.raise(err('TypeError', `unsupported operand type(s) for ${op}: '${typeName(a)}' and '${typeName(b)}'`));
    if (isNum(a) && isNum(b)) {
      const x = num(a), y = num(b), f = isFloat(a) || isFloat(b);
      switch (op) {
        case '+': return mk(x + y, f);
        case '-': return mk(x - y, f);
        case '*': return mk(x * y, f);
        case '/': if (y === 0) throw this.raise(err('ZeroDivisionError', 'division by zero')); return new Float(x / y);
        case '//': if (y === 0) throw this.raise(err('ZeroDivisionError', 'integer division or modulo by zero')); return mk(Math.floor(x / y), f);
        case '%': if (y === 0) throw this.raise(err('ZeroDivisionError', 'integer modulo by zero')); return mk(((x % y) + y) % y, f);
        case '**': return mk(x ** y, f || y < 0);
        case '&': return x & y;
        case '|': return x | y;
        case '^': return x ^ y;
        case '<<': return x << y;
        case '>>': return x >> y;
        default: throw bad();
      }
    }
    if (op === '+') {
      if (typeof a === 'string') { if (typeof b !== 'string') throw this.raise(err('TypeError', `can only concatenate str (not "${typeName(b)}") to str`)); return a + b; }
      if (Array.isArray(a)) { if (!Array.isArray(b)) throw this.raise(err('TypeError', `can only concatenate list (not "${typeName(b)}") to list`)); return [...a, ...b]; }
      if (a instanceof Tuple && b instanceof Tuple) return new Tuple([...a.items, ...b.items]);
      if (isNum(a) && typeof b === 'string') throw this.raise(err('TypeError', `unsupported operand type(s) for +: '${typeName(a)}' and 'str'`));
      throw bad();
    }
    if (op === '*') {
      const rep = (s, n) => (typeof s === 'string' ? s.repeat(Math.max(0, n)) : Array.isArray(s) ? Array.from({ length: Math.max(0, n) }, () => s).flat() : null);
      if ((typeof a === 'string' || Array.isArray(a)) && isNum(b) && !isFloat(b)) return rep(a, num(b));
      if ((typeof b === 'string' || Array.isArray(b)) && isNum(a) && !isFloat(a)) return rep(b, num(a));
      throw this.raise(err('TypeError', `can't multiply sequence by non-int of type '${typeName(isNum(a) ? a : b)}'`));
    }
    if (op === '%' && typeof a === 'string') return percentFormat(a, b);
    if (op === '|' && a instanceof Dict && b instanceof Dict) { const d = new Dict(a.items().map((t) => t.items)); for (const [k, v] of b.m.values()) d.set(k, v); return d; }
    throw bad();
  }
  call(f, args, kw) {
    if (f instanceof Builtin) { try { return f.fn(args, kw, this); } catch (e) { throw this.fix(e); } }
    if (f instanceof PyClass) { const msg = args.length === 1 ? str(args[0]) : args.length ? repr(new Tuple(args)) : ''; return new PyExc(f, f === C.KeyError && args.length === 1 ? repr(args[0]) : msg, { args }); }
    if (f instanceof Type) return f.conv(args, kw, this);
    if (f instanceof Func) {
      const local = new Map();
      const ps = f.params;
      if (args.length > ps.length) throw this.raise(err('TypeError', `${f.name}() takes ${ps.length} positional argument${ps.length === 1 ? '' : 's'} but ${args.length} ${args.length === 1 ? 'was' : 'were'} given`));
      ps.forEach((p, i) => { if (i < args.length) local.set(p.name, args[i]); });
      for (const k of kw.keys()) {
        if (!ps.some((p) => p.name === k)) throw this.raise(err('TypeError', `${f.name}() got an unexpected keyword argument '${k}'`));
        if (local.has(k)) throw this.raise(err('TypeError', `${f.name}() got multiple values for argument '${k}'`));
        local.set(k, kw.get(k));
      }
      const missing = ps.filter((p) => !local.has(p.name) && p.def === undefined).map((p) => `'${p.name}'`);
      if (missing.length) throw this.raise(err('TypeError', `${f.name}() missing ${missing.length} required positional argument${missing.length > 1 ? 's' : ''}: ${missing.length > 1 ? missing.slice(0, -1).join(', ') + ' and ' + missing[missing.length - 1] : missing[0]}`));
      for (const p of ps) if (!local.has(p.name)) local.set(p.name, p.def);
      if (this.frames.length > 200) throw this.raise(err('RecursionError' in C ? 'RecursionError' : 'RuntimeError', 'maximum recursion depth exceeded'));
      this.frames.push({ name: f.name, line: f.body[0] ? f.body[0].line : 0 });
      try { this.execBlock(f.body, { local }); } catch (e) { if (e instanceof Return) return e.v; throw e; } finally { this.frames.pop(); }
      return null;
    }
    if (f instanceof Obj && f.methods.__call__) return f.methods.__call__(args, kw, this);
    throw this.raise(err('TypeError', `'${typeName(f)}' object is not callable`));
  }
  sortList(l, key, rev) {
    const keyed = l.map((x) => ({ x, k: key == null ? x : this.call(key, [x], new Dict()) }));
    keyed.sort((p, q) => (this.compare('<', p.k, q.k) ? -1 : this.compare('<', q.k, p.k) ? 1 : 0));
    if (rev) keyed.reverse();
    return keyed.map((p) => p.x);
  }
  importMod(name) {
    if (this.modules[name]) return this.modules[name];
    const m = makeModule(name, this);
    if (!m) {
      const top = name.split('.')[0];
      const known = { paramiko: 'paramiko', ncclient: 'ncclient', yaml: 'PyYAML', pandas: 'pandas', napalm: 'napalm', jinja2: 'Jinja2', textfsm: 'textfsm' };
      if (onNexus(this.host)) throw this.raise(new PyExc(C.ModuleNotFoundError, `No module named '${name}'`, { hint: '交換器自己的 Python 只有標準的模組，加上 cli、cisco.vrf：要裝別的套件用 guest shell' }));
      if (['cli', 'cisco', 'syslog'].includes(top)) throw this.raise(new PyExc(C.ModuleNotFoundError, `No module named '${name}'`, { hint: top === 'syslog' ? '' : `${top} 這個模組在 Nexus 交換器上才有（設備自己的 Python）` }));
      throw this.raise(new PyExc(C.ModuleNotFoundError, `No module named '${name}'`, { hint: known[top] ? `這台工作站沒有裝 ${known[top]}（pip list 看得到裝了哪些）` : '' }));
    }
    this.modules[name] = m;
    return m;
  }
}

// ───────────────────────── 內建函式 ─────────────────────────

function toInt(v) {
  if (isFloat(v)) return Math.trunc(v.v);
  if (typeof v === 'number' || typeof v === 'boolean') return num(v);
  if (typeof v === 'string') { const t = v.trim().replace(/_/g, ''); if (/^[+-]?\d+$/.test(t)) return parseInt(t, 10); throw new Raise(err('ValueError', `invalid literal for int() with base 10: ${repr(v)}`), null); }
  throw new Raise(err('TypeError', `int() argument must be a string, a bytes-like object or a real number, not '${typeName(v)}'`), null);
}
function toFloat(v) {
  if (isNum(v)) return new Float(num(v));
  if (typeof v === 'string') { const t = v.trim(); if (/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(t)) return new Float(parseFloat(t)); if (/^[+-]?(inf|infinity|nan)$/i.test(t)) return new Float(/nan/i.test(t) ? NaN : t.startsWith('-') ? -Infinity : Infinity); throw new Raise(err('ValueError', `could not convert string to float: ${repr(v)}`), null); }
  throw new Raise(err('TypeError', `float() argument must be a string or a real number, not '${typeName(v)}'`), null);
}
const TYPES = {
  int: new Type('int', (a) => (a.length ? toInt(a[0]) : 0)),
  float: new Type('float', (a) => (a.length ? toFloat(a[0]) : new Float(0))),
  str: new Type('str', (a) => (a.length ? str(a[0]) : '')),
  bool: new Type('bool', (a) => (a.length ? truthy(a[0]) : false)),
  list: new Type('list', (a) => (a.length ? iter(a[0]) : [])),
  tuple: new Type('tuple', (a) => new Tuple(a.length ? iter(a[0]) : [])),
  dict: new Type('dict', (a, kw) => { const d = new Dict(); if (a[0] instanceof Dict) for (const [k, v] of a[0].m.values()) d.set(k, v); else if (a[0] != null) for (const p of iter(a[0])) { const t = iter(p); d.set(t[0], t[1]); } for (const [k, v] of kw.m.values()) d.set(k, v); return d; }),
};
const typeOfVal = (v) => (typeof v === 'boolean' ? TYPES.bool : typeof v === 'number' ? TYPES.int : v instanceof Float ? TYPES.float : typeof v === 'string' ? TYPES.str : Array.isArray(v) ? TYPES.list : v instanceof Tuple ? TYPES.tuple : v instanceof Dict ? TYPES.dict : v instanceof PyExc ? v.cls : new Type(typeName(v)));

function makeBuiltins(I) {
  const out = (t, c) => I.host.out(t, c);
  const bi = {
    print: B('print', (a, kw) => { const sep = kwOf(kw, 'sep', ' '), end = kwOf(kw, 'end', '\n'); I.host.write(a.map(str).join(sep == null ? ' ' : sep) + (end == null ? '\n' : end)); return null; }),
    len: B('len', (a) => { const v = a[0]; if (typeof v === 'string') return [...v].length; if (Array.isArray(v)) return v.length; if (v instanceof Tuple) return v.items.length; if (v instanceof Dict) return v.size; throw new Raise(err('TypeError', `object of type '${typeName(v)}' has no len()`), null); }),
    range: B('range', (a) => { const [s, e, st] = a.length === 1 ? [0, num(a[0]), 1] : [num(a[0]), num(a[1]), a[2] == null ? 1 : num(a[2])]; if (st === 0) throw new Raise(err('ValueError', 'range() arg 3 must not be zero'), null); const r = []; for (let k = s; st > 0 ? k < e : k > e; k += st) { r.push(k); if (r.length > MAX_STEPS) throw new TooLong(); } return r; }),
    enumerate: B('enumerate', (a, kw) => { const st = num(a[1] ?? kwOf(kw, 'start', 0)); return iter(a[0]).map((x, k) => new Tuple([k + st, x])); }),
    zip: B('zip', (a) => { const ls = a.map(iter), n = Math.min(...ls.map((l) => l.length)); return Array.from({ length: ls.length ? n : 0 }, (_, k) => new Tuple(ls.map((l) => l[k]))); }),
    sorted: B('sorted', (a, kw) => I.sortList(iter(a[0]), kwOf(kw, 'key', null), truthy(kwOf(kw, 'reverse', false)))),
    reversed: B('reversed', (a) => iter(a[0]).reverse()),
    min: B('min', (a, kw) => { const l = a.length === 1 ? iter(a[0]) : a; if (!l.length) throw new Raise(err('ValueError', 'min() arg is an empty sequence'), null); return I.sortList(l, kwOf(kw, 'key', null), false)[0]; }),
    max: B('max', (a, kw) => { const l = a.length === 1 ? iter(a[0]) : a; if (!l.length) throw new Raise(err('ValueError', 'max() arg is an empty sequence'), null); const s = I.sortList(l, kwOf(kw, 'key', null), false); return s[s.length - 1]; }),
    sum: B('sum', (a) => iter(a[0]).reduce((x, y) => I.binop('+', x, y), a[1] ?? 0)),
    abs: B('abs', (a) => mk(Math.abs(num(a[0])), isFloat(a[0]))),
    round: B('round', (a) => { const x = num(a[0]); if (a[1] == null) { const r = Math.round(x); return Math.abs(x % 1) === 0.5 && r % 2 ? r - 1 : r; } const n = num(a[1]); return new Float(n >= 0 ? parseFloat(x.toFixed(Math.min(100, n))) : Math.round(x / 10 ** -n) * 10 ** -n); }),
    any: B('any', (a) => iter(a[0]).some(truthy)), all: B('all', (a) => iter(a[0]).every(truthy)),
    isinstance: B('isinstance', (a) => { const ts = a[1] instanceof Tuple ? a[1].items : [a[1]]; return ts.some((t) => (t instanceof PyClass ? a[0] instanceof PyExc && a[0].cls.isSub(t) : t === typeOfVal(a[0]) || (t === TYPES.int && typeof a[0] === 'boolean'))); }),
    type: B('type', (a) => typeOfVal(a[0])),
    repr: B('repr', (a) => repr(a[0])),
    format: B('format', (a) => formatSpec(a[0], a[1] ?? '')),
    hex: B('hex', (a) => (num(a[0]) < 0 ? '-0x' + (-num(a[0])).toString(16) : '0x' + num(a[0]).toString(16))),
    bin: B('bin', (a) => '0b' + num(a[0]).toString(2)),
    chr: B('chr', (a) => String.fromCharCode(num(a[0]))), ord: B('ord', (a) => String(a[0]).charCodeAt(0)),
    input: B('input', (a) => { if (a[0] != null) I.host.write(str(a[0])); throw new Raise(err('EOFError' in C ? 'EOFError' : 'RuntimeError', 'EOF when reading a line', '這裡執行腳本時沒有鍵盤輸入：把要輸入的值直接寫在腳本裡'), null); }),
    open: B('open', (a) => { void a; throw new Raise(err('OSError', '[Errno 30] Read-only file system', '這個模擬的腳本不能讀寫檔案：結果請用 print 印出來'), null); }),
    exit: B('exit', (a) => { throw new Raise(new PyExc(C.SystemExit, a[0] == null ? '' : str(a[0]), { args: a.length ? [a[0]] : [] }), null); }),
    ...TYPES,
  };
  bi.quit = bi.exit;
  for (const [k, v] of Object.entries(C)) if (!k.includes('.') && k === v.short) bi[k] = v;
  void out;
  return bi;
}
cls('EOFError', ['Exception']);
cls('RecursionError', ['RuntimeError']);

// ───────────────────────── 模組 ─────────────────────────

const pyJsonDumps = (v, kw) => {
  const indent = kwOf(kw, 'indent', null), sortKeys = truthy(kwOf(kw, 'sort_keys', false)), ascii = truthy(kwOf(kw, 'ensure_ascii', true));
  const enc = (s) => JSON.stringify(s).replace(/[\u007f-\uffff]/g, (c) => (ascii ? '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0') : c));
  const ind = indent == null ? null : typeof indent === 'string' ? indent : ' '.repeat(num(indent));
  const walk = (x, depth) => {
    if (x === null || x === undefined) return 'null';
    if (x === true) return 'true';
    if (x === false) return 'false';
    if (typeof x === 'number') return String(x);
    if (x instanceof Float) return floatRepr(x.v).replace('inf', 'Infinity').replace('nan', 'NaN');
    if (typeof x === 'string') return enc(x);
    const nl = ind == null ? '' : '\n' + ind.repeat(depth + 1), close = ind == null ? '' : '\n' + ind.repeat(depth), sep = ind == null ? ', ' : ',';
    if (Array.isArray(x) || x instanceof Tuple) { const items = iter(x); return items.length ? '[' + items.map((y) => nl + walk(y, depth + 1)).join(sep) + close + ']' : '[]'; }
    if (x instanceof Dict) {
      let ent = [...x.m.values()];
      if (sortKeys) ent = ent.sort((p, q) => (str(p[0]) < str(q[0]) ? -1 : 1));
      return ent.length ? '{' + ent.map(([k, y]) => nl + enc(typeof k === 'string' ? k : str(k)) + ': ' + walk(y, depth + 1)).join(sep) + close + '}' : '{}';
    }
    throw new Raise(err('TypeError', `Object of type ${typeName(x)} is not JSON serializable`), null);
  };
  return walk(v, 0);
};
function jsonLoads(s, c = C['json.decoder.JSONDecodeError'], hint) {
  if (typeof s !== 'string') throw new Raise(err('TypeError', `the JSON object must be str, bytes or bytearray, not ${typeName(s)}`), null);
  try { return fromJs(JSON.parse(s)); } catch (e) {
    const m = /position (\d+)/.exec(e.message), pos = m ? +m[1] : 0;
    const before = s.slice(0, pos), line = before.split('\n').length, col = pos - before.lastIndexOf('\n');
    const what = s.trim() === '' || /^\s*</.test(s) ? 'Expecting value' : /Unexpected token '?'?/.test(e.message) && /'/.test(s.slice(pos, pos + 1)) ? 'Expecting property name enclosed in double quotes' : 'Expecting value';
    throw new Raise(new PyExc(c, `${what}: line ${line} column ${col} (char ${pos})`, { hint }), null);
  }
}

/** NX-OS 的 cli 模組：cli() 回傳文字、clid() 回傳 JSON 字串、clip() 直接印出來。每一次呼叫都是新的工作階段：要連續下的指令用「 ; 」接在同一個字串裡 */
function nxCliModule(I) {
  const H = I.host, d = H.state.devices[H.devId];
  const run = (cmd) => {
    const cmds = str(cmd).split(';').map((x) => x.trim()).filter(Boolean);
    const r = cliBatch(H.state, d, cmds, { user: H.user || 'admin', priv: H.priv ?? 15, line: 'python', stop: true });
    H.secs += r.secs + 0.1;
    if (r.changed) H.changed = true;
    const lines = r.out.filter((l) => !/^\s*（/.test(l)), text = lines.join('\n') + (lines.length ? '\n' : '');
    if (!r.ok) {
      const bad = lines.filter((l) => /^%/.test(l)).pop() || lines[lines.length - 1] || '', why = r.out.find((l) => /^\s*（/.test(l)) || '';
      throw new Raise(err(/Invalid|Incomplete/i.test(bad) ? 'errors.cli_syntax_error' : 'errors.cmd_exec_error', bad + '\n\nCmd exec error.\n', `交換器不接受「${r.failed[0]}」${why}`), null);
    }
    return text;
  };
  return new Module('cli', {
    cli: B('cli', (a) => run(a[0])),
    clip: B('clip', (a) => { H.write(run(a[0])); return null; }),
    clid: B('clid', (a) => {
      const cmd = str(a[0]).trim(), j = nxJson(H.state, d, cmd);
      H.secs += 0.1;
      if (!j) { run(cmd); throw new Raise(err('errors.structured_output_not_supported_error', `${cmd}: structured output unsupported`, '這個指令沒有結構化輸出（這個模擬的 clid 有：show ip bgp summary、show interface status、show version、show clock、show hostname）。改用 cli() 拿文字，再用 re 找'), null); }
      return JSON.stringify(j);
    }),
    cmd_exec_error: C['errors.cmd_exec_error'], cli_syntax_error: C['errors.cli_syntax_error'], structured_output_not_supported_error: C['errors.structured_output_not_supported_error'],
  });
}

/** 腳本跑在交換器自己的 Python 上（不是工作站） */
const onNexus = (H) => { const d = H.state.devices[H.devId]; return !!d && isNexus(d); };
function makeModule(name, I) {
  const H = I.host;
  if (onNexus(H)) {
    if (name === 'cli') return nxCliModule(I);
    if (name === 'cisco') return new Module('cisco', { vrf: I.importMod('cisco.vrf') });
    if (name === 'cisco.vrf') return new Module('cisco.vrf', { set_global_vrf: B('set_global_vrf', (a) => { H.vrf = str(a[0]) === 'default' ? '' : str(a[0]); return null; }), get_global_vrf: B('get_global_vrf', () => H.vrf || 'default') });
    if (name === 'syslog') return new Module('syslog', {
      ...Object.fromEntries(['LOG_EMERG', 'LOG_ALERT', 'LOG_CRIT', 'LOG_ERR', 'LOG_WARNING', 'LOG_NOTICE', 'LOG_INFO', 'LOG_DEBUG'].map((k, n) => [k, n])),
      syslog: B('syslog', (a) => {
        const sev = a.length > 1 ? num(a[0]) & 7 : 6;
        logEvent(H.state, H.state.devices[H.devId], sev, `USER-${sev}-SYSTEM_MSG`, `${str(a[a.length > 1 ? 1 : 0])} - python3`);
        H.changed = true;
        return null;
      }),
    });
    if (/^(requests|netmiko)\b/.test(name)) return null;
  }
  switch (name) {
    case 'json': return new Module('json', {
      dumps: B('dumps', (a, kw) => pyJsonDumps(a[0], kw)),
      loads: B('loads', (a) => jsonLoads(a[0])),
      JSONDecodeError: C['json.decoder.JSONDecodeError'],
    });
    case 'sys': return new Module('sys', { argv: [H.file, ...(H.args || [])], exit: B('exit', (a) => { throw new Raise(new PyExc(C.SystemExit, a[0] == null ? '' : str(a[0]), { args: a.length ? [a[0]] : [] }), null); }), version: '3.12.3 (main, Nov  6 2024, 18:32:19) [GCC 13.2.0]', platform: 'linux' });
    case 'time': return new Module('time', { sleep: B('sleep', (a) => { H.secs += num(a[0]); return null; }), time: B('time', () => new Float(1764633600 + (H.state.clock || 0) + H.secs)) });
    case 're': return reModule();
    case 'urllib3': return new Module('urllib3', { disable_warnings: B('disable_warnings', () => { H.noWarn = true; return null; }), exceptions: I.importMod('urllib3.exceptions') });
    case 'urllib3.exceptions': return new Module('urllib3.exceptions', { InsecureRequestWarning: C['urllib3.exceptions.InsecureRequestWarning'] });
    case 'urllib': return new Module('urllib', { parse: I.importMod('urllib.parse') });
    case 'urllib.parse': return new Module('urllib.parse', {
      quote: B('quote', (a, kw) => { const safe = a[1] ?? kwOf(kw, 'safe', '/'); return [...str(a[0])].map((ch) => (/[A-Za-z0-9_.\-~]/.test(ch) || safe.includes(ch) ? ch : encodeURIComponent(ch).replace(/[!'()*]/g, (x) => '%' + x.charCodeAt(0).toString(16).toUpperCase()))).join(''); }),
      unquote: B('unquote', (a) => decodeURIComponent(str(a[0]))),
      urlencode: B('urlencode', (a) => (a[0] instanceof Dict ? a[0].items() : iter(a[0])).map((t) => encodeURIComponent(str(iter(t)[0])) + '=' + encodeURIComponent(str(iter(t)[1])).replace(/%20/g, '+')).join('&')),
    });
    case 'requests': return requestsModule(I);
    case 'requests.exceptions': return new Module('requests.exceptions', Object.fromEntries(Object.entries(C).filter(([k]) => k.startsWith('requests.exceptions.')).map(([k, v]) => [k.split('.').pop(), v])));
    case 'requests.auth': return new Module('requests.auth', { HTTPBasicAuth: B('HTTPBasicAuth', (a, kw) => new Tuple([a[0] ?? kwOf(kw, 'username', ''), a[1] ?? kwOf(kw, 'password', '')])) });
    case 'netmiko': return netmikoModule(I);
    case 'netmiko.exceptions': return new Module('netmiko.exceptions', Object.fromEntries(Object.entries(C).filter(([k]) => k.startsWith('netmiko.exceptions.')).map(([k, v]) => [k.split('.').pop(), v])));
    case 'pprint': return new Module('pprint', { pprint: B('pprint', (a) => { H.write(pyJsonDumps(a[0], new Dict([['indent', 1]])).replace(/"/g, "'").replace(/\btrue\b/g, 'True').replace(/\bfalse\b/g, 'False').replace(/\bnull\b/g, 'None') + '\n'); return null; }) });
    default: return null;
  }
}

function reModule() {
  const flags = { IGNORECASE: 'i', I: 'i', MULTILINE: 'm', M: 'm', DOTALL: 's', S: 's' };
  const conv = (p) => String(p).replace(/\(\?P<(\w+)>/g, '(?<$1>').replace(/\(\?P=(\w+)\)/g, '\\k<$1>').replace(/\\A/g, '^').replace(/\\Z/g, '$');
  const mkRe = (p, f, g) => { try { return new RegExp(conv(p), (f || '') + (g ? 'g' : '')); } catch (e) { throw new Raise(new PyExc(C.ValueError, 're.error: ' + e.message), null); } };
  const fl = (v) => (v == null ? '' : typeof v === 'string' ? v : '');
  const match = (m, s) => (m ? new Obj('re.Match', { string: s }, {
    group: (a) => { const ks = a.length ? a : [0]; const vals = ks.map((k) => { const v = typeof k === 'string' ? (m.groups || {})[k] : m[num(k)]; if (typeof k !== 'string' && num(k) >= m.length) throw new Raise(err('IndexError', 'no such group'), null); return v ?? null; }); return vals.length === 1 ? vals[0] : new Tuple(vals); },
    groups: () => new Tuple(m.slice(1).map((x) => x ?? null)), groupdict: () => new Dict(Object.entries(m.groups || {}).map(([k, v]) => [k, v ?? null])),
    start: () => m.index, end: () => m.index + m[0].length, span: () => new Tuple([m.index, m.index + m[0].length]),
  }, () => `<re.Match object; span=(${m.index}, ${m.index + m[0].length}), match=${strRepr(m[0])}>`) : null);
  const M = {
    search: B('search', (a, kw) => match(mkRe(a[0], fl(a[2] ?? kwOf(kw, 'flags', null))).exec(str(a[1])), a[1])),
    match: B('match', (a, kw) => { const m = mkRe('^(?:' + conv(a[0]) + ')', fl(a[2] ?? kwOf(kw, 'flags', null))).exec(str(a[1])); return match(m, a[1]); }),
    fullmatch: B('fullmatch', (a, kw) => match(mkRe('^(?:' + conv(a[0]) + ')$', fl(a[2] ?? kwOf(kw, 'flags', null))).exec(str(a[1])), a[1])),
    findall: B('findall', (a, kw) => [...str(a[1]).matchAll(mkRe(a[0], fl(a[2] ?? kwOf(kw, 'flags', null)), true))].map((m) => (m.length === 1 ? m[0] : m.length === 2 ? m[1] ?? '' : new Tuple(m.slice(1).map((x) => x ?? ''))))),
    sub: B('sub', (a, kw) => str(a[2]).replace(mkRe(a[0], fl(kwOf(kw, 'flags', null)), true), str(a[1]).replace(/\\(\d)/g, '$$$1').replace(/\\g<(\w+)>/g, '$$<$1>'))),
    split: B('split', (a) => str(a[1]).split(mkRe(a[0]))),
  };
  return new Module('re', { ...M, ...flags });
}

/** requests：每個請求真的走一趟網路，到 IOS XE 的 RESTCONF（restconf.js） */
function requestsModule(I) {
  const H = I.host;
  const reqFn = (method) => B(method.toLowerCase(), (a, kw) => {
    const url = str(a[0] ?? kwOf(kw, 'url', ''));
    const headers = kwOf(kw, 'headers', null);
    const hdr = (n) => { if (!(headers instanceof Dict)) return null; const k = headers.keys().find((x) => String(x).toLowerCase() === n.toLowerCase()); return k == null ? null : str(headers.get(k)); };
    const auth = kwOf(kw, 'auth', null), verify = kwOf(kw, 'verify', true), jsonBody = kw.has('json') ? kw.get('json') : undefined, data = kwOf(kw, 'data', null);
    let user = '', pass = '';
    if (auth instanceof Tuple || Array.isArray(auth)) [user, pass] = iter(auth).map(str);
    else if (auth != null) throw new Raise(err('TypeError', `'${typeName(auth)}' object is not callable`), null);
    const params = kwOf(kw, 'params', null);
    const fullUrl = params instanceof Dict && params.size ? url + (url.includes('?') ? '&' : '?') + params.items().map((t) => encodeURIComponent(str(t.items[0])) + '=' + encodeURIComponent(str(t.items[1]))).join('&') : url;
    const um = /^(https?):\/\/([^/:]+)(?::(\d+))?(\/.*)?$/i.exec(fullUrl);
    if (!um) {
      if (!/^[a-z]+:\/\//i.test(fullUrl)) throw new Raise(new PyExc(C['requests.exceptions.RequestException'], `Invalid URL '${fullUrl}': No scheme supplied. Perhaps you meant https://${fullUrl}?`, { hint: '網址要從 https:// 開始' }), null);
      throw new Raise(new PyExc(C['requests.exceptions.RequestException'], `Invalid URL '${fullUrl}'`), null);
    }
    const host = um[2], port = um[3] || (um[1].toLowerCase() === 'https' ? 443 : 80), path = um[4] || '/';
    const ctype = hdr('Content-Type') || (jsonBody !== undefined ? 'application/json' : data != null ? 'application/x-www-form-urlencoded' : '');
    const body = jsonBody !== undefined ? JSON.stringify(toJs(jsonBody)) : data == null ? '' : data instanceof Dict ? data.items().map((t) => encodeURIComponent(str(t.items[0])) + '=' + encodeURIComponent(str(t.items[1]))).join('&') : str(data);
    H.secs += 0.3;
    const pool = `HTTPSConnectionPool(host='${host}', port=${port})`;
    if (um[1].toLowerCase() === 'http') {
      H.calls.push({ method, url: fullUrl, status: 0 });
      throw new Raise(new PyExc(C['requests.exceptions.ConnectionError'], `HTTPConnectionPool(host='${host}', port=${port}): Max retries exceeded with url: ${path} (Caused by NewConnectionError('<urllib3.connection.HTTPConnection object at 0x7f3a2c0e1d90>: Failed to establish a new connection: [Errno 111] Connection refused'))`, { hint: 'RESTCONF 只走 HTTPS：網址要用 https://' }), null);
    }
    const r = restconf(H.state, H.devId, { method, url: fullUrl.replace(/^https:\/\/([^/:]+)/i, 'https://$1'), user, pass, accept: hdr('Accept') || '*/*', contentType: ctype, body, verify: truthy(verify), quiet: !!H.quiet });
    if (r.res) H.lastRes = r.res;
    if (r.error) {
      H.calls.push({ method, url: fullUrl, status: 0, error: r.error });
      if (r.certErr) throw new Raise(new PyExc(C['requests.exceptions.SSLError'], `${pool}: Max retries exceeded with url: ${path} (Caused by SSLError(SSLCertVerificationError(1, '[SSL: CERTIFICATE_VERIFY_FAILED] certificate verify failed: self-signed certificate (_ssl.c:1000)')))`, { hint: '設備的 HTTPS 用的是自己簽的憑證：實驗環境可以加 verify=False（正式環境應該匯入設備的憑證，verify 指向它）' }), null);
      if (/格式/.test(r.error)) throw new Raise(new PyExc(C['requests.exceptions.RequestException'], `Invalid URL '${fullUrl}'`, { hint: r.error }), null);
      throw new Raise(new PyExc(C['requests.exceptions.ConnectionError'], `${pool}: Max retries exceeded with url: ${path} (Caused by NewConnectionError('<urllib3.connection.HTTPSConnection object at 0x7f3a2c0e1d90>: Failed to establish a new connection: [Errno 110] Connection timed out'))`, { hint: r.error }), null);
    }
    if (!truthy(verify) && !H.noWarn && !H.warned.has(host)) {
      H.warned.add(host);
      H.out(`/usr/lib/python3/dist-packages/urllib3/connectionpool.py:1103: InsecureRequestWarning: Unverified HTTPS request is being made to host '${host}'. Adding certificate verification is strongly advised. See: https://urllib3.readthedocs.io/en/latest/advanced-usage.html#tls-warnings`, 'warn');
      H.out('  warnings.warn(', 'warn');
    }
    H.calls.push({ method, url: fullUrl, status: r.status, dev: r.dev, note: r.note });
    return response(r, fullUrl, method);
  });
  const response = (r, url, method) => {
    const ok = r.status < 400;
    const reason = r.statusText || '';
    const text = r.text || '';
    const resp = new Obj('Response', {
      status_code: r.status, ok, reason, text, url, content: text,
      headers: new Dict(r.ctype ? [['Content-Type', r.ctype]] : []),
      __bool__: ok,
    }, {
      json: () => jsonLoads(text, C['requests.exceptions.JSONDecodeError'], text === '' ? `這個回應沒有內容（${r.status} ${reason}）：${method === 'GET' ? '' : '寫入成功的 RESTCONF 回應是 204 No Content，不用 .json()'}` : /^\s*</.test(text) ? '回應是 XML 不是 JSON：IOS XE 的 RESTCONF 預設回 XML，標頭要加 "Accept": "application/yang-data+json"' : ''),
      raise_for_status: () => {
        if (r.status >= 400) throw new Raise(new PyExc(C['requests.exceptions.HTTPError'], `${r.status} ${r.status < 500 ? 'Client' : 'Server'} Error: ${reason} for url: ${url}`, { hint: r.note || '', attrs: { response: resp } }), null);
        return null;
      },
    }, () => `<Response [${r.status}]>`);
    return resp;
  };
  return new Module('requests', {
    get: reqFn('GET'), post: reqFn('POST'), put: reqFn('PUT'), patch: reqFn('PATCH'), delete: reqFn('DELETE'),
    exceptions: I.importMod('requests.exceptions'), auth: I.importMod('requests.auth'),
    RequestException: C['requests.exceptions.RequestException'], ConnectionError: C['requests.exceptions.ConnectionError'], HTTPError: C['requests.exceptions.HTTPError'], Timeout: C['requests.exceptions.Timeout'],
    codes: new Obj('codes', { ok: 200, created: 201, no_content: 204, not_found: 404, unauthorized: 401 }),
  });
}

/** netmiko：開 SSH 登入設備（和 Ansible 的 network_cli 同一套），下指令拿回文字 */
function netmikoModule(I) {
  const H = I.host;
  const TYPES_OK = ['cisco_ios', 'cisco_xe', 'cisco_ios_ssh'];
  const connect = B('ConnectHandler', (a, kw) => {
    if (a.length) throw new Raise(err('TypeError', 'ConnectHandler() takes 0 positional arguments but ' + a.length + ' were given'), null);
    const dt = kwOf(kw, 'device_type', null);
    if (dt == null) throw new Raise(err('ValueError', "Unsupported 'device_type' currently supported platforms are: ... (device_type 是必要的參數)"), null);
    if (!TYPES_OK.includes(str(dt))) throw new Raise(err('ValueError', `Unsupported 'device_type' currently supported platforms are: \na10\naccedian\n...\ncisco_ios\ncisco_xe\ncisco_nxos\n...`, `這個模擬的 netmiko 只接 Cisco IOS / IOS XE（device_type="cisco_ios" 或 "cisco_xe"）${/nxos/.test(str(dt)) ? '' : `；"${str(dt)}" 不是 netmiko 認得的 device_type`}`), null);
    const host = str(kwOf(kw, 'host', kwOf(kw, 'ip', '')));
    const user = kwOf(kw, 'username', null), pass = kwOf(kw, 'password', null), port = num(kwOf(kw, 'port', 22));
    const settings = `Device settings: ${str(dt)} ${host}:${port}`;
    if (port !== 22) throw new Raise(new PyExc(C['netmiko.exceptions.NetmikoTimeoutException'], `TCP connection to device failed.\n\nCommon causes of this problem are:\n1. Incorrect hostname or IP address.\n2. Wrong TCP port.\n3. Intermediate firewall blocking access.\n\n${settings}\n`, { hint: 'SSH 是 TCP 22' }), null);
    const c = new Conn(H.state, H.devId, host, { ansible_host: host, ansible_user: user == null ? undefined : str(user), ansible_password: pass == null ? undefined : str(pass) });
    H.secs += 1.5;
    const e = c.open();
    if (c.res) H.lastRes = c.res;
    if (e) {
      H.calls.push({ method: 'SSH', url: host, status: 0, error: e.hint || e.unreachable || e.failed });
      const auth = /authenticate|Access denied/i.test(e.unreachable || '');
      if (auth) throw new Raise(new PyExc(C['netmiko.exceptions.NetmikoAuthenticationException'], `Authentication to device failed.\n\nCommon causes of this problem are:\n1. Invalid username and password\n2. Incorrect SSH-key file\n3. Connecting to the wrong device\n\n${settings}\n\nAuthentication failed.`, { hint: e.hint }), null);
      throw new Raise(new PyExc(C['netmiko.exceptions.NetmikoTimeoutException'], `TCP connection to device failed.\n\nCommon causes of this problem are:\n1. Incorrect hostname or IP address.\n2. Wrong TCP port.\n3. Intermediate firewall blocking access.\n\n${settings}\n`, { hint: e.hint || e.failed }), null);
    }
    H.calls.push({ method: 'SSH', url: host, status: 'ok', dev: c.dev().id });
    const prompt = () => hostName(c.dev()) + '#';
    const lost = (r) => { throw new Raise(new PyExc(C['netmiko.exceptions.ReadTimeout'], `\nPattern not detected: '${prompt().replace('#', '\\#')}' in output.\n\nThings you might try to fix this:\n1. Adjust the regex pattern to better identify the terminating string. Note, in\nmany situations the pattern is automatically based on the network device's prompt.\n2. Increase the read_timeout to a larger value.\n`, { hint: r.hint }), null); };
    const send = (line) => { H.secs += 0.3; const r = c.send(line); if (r.lost) lost(r); return r; };
    const open = { v: true };
    const need = () => { if (!open.v) throw new Raise(new PyExc(C.OSError, 'Socket is closed'), null); };
    const conn = new Obj('CiscoIosSSH', { host, device_type: str(dt) }, {
      send_command: (a2, kw2) => {
        need();
        const cmd = str(a2[0] ?? kwOf(kw2, 'command_string', ''));
        const r = send(cmd);
        const show = r.pass ? showLines(H.state, c.dev().id, c.sess, cmd) : null;
        const lines = show || r.out || [];
        return lines.join('\n');
      },
      send_config_set: (a2, kw2) => {
        need();
        const cmds = a2[0] == null ? iter(kwOf(kw2, 'config_commands', [])) : typeof a2[0] === 'string' ? [a2[0]] : iter(a2[0]);
        const out = [];
        const hn = () => hostName(c.dev());
        let r = send('configure terminal');
        out.push(`${hn()}#configure terminal`, ...(r.out || []));
        for (const l of cmds.map(str)) { const p = c.sess.prompt ? c.sess.prompt() : hn() + '(config)#'; r = send(l); out.push(p + l, ...(r.out || [])); }
        const p = c.sess.prompt ? c.sess.prompt() : hn() + '(config)#';
        send('end');
        out.push(p + 'end', hn() + '#');
        return out.join('\n');
      },
      save_config: () => { need(); const r = send('write memory'); return ['write memory', ...(r.out || []), prompt()].join('\n'); },
      find_prompt: () => { need(); return prompt(); },
      enable: () => { need(); return ''; },
      disconnect: () => { if (open.v) { c.close(); open.v = false; } return null; },
      __enter__: () => conn,
      __exit__: () => { if (open.v) { c.close(); open.v = false; } return null; },
    }, () => '<netmiko.cisco.cisco_ios.CiscoIosSSH object at 0x7f3a2c0e2f10>');
    H.opened.push(() => { if (open.v) { c.close(); open.v = false; } });
    return conn;
  });
  return new Module('netmiko', {
    ConnectHandler: connect,
    NetmikoTimeoutException: C['netmiko.exceptions.NetmikoTimeoutException'], NetmikoAuthenticationException: C['netmiko.exceptions.NetmikoAuthenticationException'], ReadTimeout: C['netmiko.exceptions.ReadTimeout'],
    exceptions: I.importMod('netmiko.exceptions'),
  });
}

// ───────────────────────── 對外 ─────────────────────────

/** 工作站上裝了哪些套件（pip list） */
export const PIP = [['certifi', '2024.2.2'], ['charset-normalizer', '3.3.2'], ['idna', '3.6'], ['netmiko', '4.3.0'], ['paramiko', '3.4.0'], ['pip', '24.0'], ['requests', '2.31.0'], ['urllib3', '2.0.7']];

/**
 * 在 devId 這台工作站上執行 Python 腳本。
 * 回傳 { lines: [{ t, c }], rc, calls: [{ method, url, status, dev?, error?, note? }], secs, res（最後一個請求的封包旅程，畫面播放用）, exc（沒有被接住的例外名稱） }
 */
export function runPython(state, devId, file, src, o = {}) {
  const lines = [];
  let partial = '';
  const host = {
    state, devId, file, args: o.args || [], user: o.user, priv: o.priv, changed: false, quiet: !!o.quiet, secs: 0, calls: [], warned: new Set(), noWarn: false, lastRes: null, opened: [],
    out: (t, c = '') => { if (partial) { lines.push({ t: partial, c: '' }); partial = ''; } lines.push({ t, c }); },
    write: (s) => { const parts = (partial + s).split('\n'); partial = parts.pop(); for (const p of parts) lines.push({ t: p, c: '' }); },
  };
  const flush = () => { if (partial) { lines.push({ t: partial, c: '' }); partial = ''; } };
  let tree;
  try { tree = new Parser(src).file(); } catch (e) {
    if (!(e instanceof PySyntax)) throw e;
    const text = String(e.text ?? '').replace(/^\s+/, ''), lead = String(e.text ?? '').length - text.length;
    host.out(`  File "${file}", line ${e.line}`, 'bad');
    if (text) { host.out('    ' + text, 'bad'); host.out('    ' + ' '.repeat(Math.max(0, e.col - lead)) + '^', 'bad'); }
    host.out(`${e.kind}: ${e.message}`, 'bad');
    host.out(e.kind === 'IndentationError' ? 'Python 用縮排表示區塊：冒號後面那一行要多縮排一層，同一個區塊的每一行縮排要一樣' : '語法錯誤：腳本一行都還沒有執行', 'hint');
    return { lines, rc: 1, calls: [], secs: 0, res: null, exc: e.kind };
  }
  const I = new Interp(host);
  host.lines = String(src).replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n');
  let rc = 0, exc = null;
  try { I.run(tree); } catch (e) {
    flush();
    if (e instanceof TooLong) { host.out('^CTraceback (most recent call last):', 'bad'); host.out('KeyboardInterrupt', 'bad'); host.out('腳本跑太久（無窮迴圈？）：已經停下來了', 'hint'); rc = 130; exc = 'KeyboardInterrupt'; }
    else if (e instanceof Raise && e.exc.cls === C.SystemExit) { const v = e.exc.args[0]; rc = v == null ? 0 : typeof v === 'number' ? v : 1; if (v != null && typeof v !== 'number') host.out(str(v), 'bad'); }
    else if (e instanceof Raise) {
      rc = 1; exc = e.exc.cls.name;
      host.out('Traceback (most recent call last):', 'bad');
      for (const f of e.frames || I.snapshot()) {
        host.out(`  File "${file}", line ${f.line}, in ${f.name}`, 'bad');
        const t = (host.lines[f.line - 1] || '').trim();
        if (t) host.out('    ' + t, 'bad');
      }
      const msg = str(e.exc);
      host.out(e.exc.cls.name + (msg ? ': ' + msg : ''), 'bad');
      if (e.exc.hint) host.out(e.exc.hint, 'hint');
    } else if (e instanceof Break || e instanceof Continue) { host.out(`SyntaxError: '${e instanceof Break ? 'break' : 'continue'}' outside loop`, 'bad'); rc = 1; }
    else if (e instanceof Return) { host.out("SyntaxError: 'return' outside function", 'bad'); rc = 1; }
    else throw e;
  }
  flush();
  for (const close of host.opened) close();
  return { lines, rc, calls: host.calls, secs: host.secs, res: host.lastRes, exc, changed: host.changed };
}

/**
 * 執行工作站上的一個檔案（d.py.files[file]），結果記在 d.py.last 給關卡檢查：
 * { file, rc, at, out: [每一行], calls: [{ method, url, status, dev }], exc }
 */
export function runPyFile(state, devId, file, o = {}) {
  const d = state.devices[devId], p = d.py || nxPyStore(d);
  const r = runPython(state, devId, d.py ? file : '/bootflash/' + file, p.files[file] ?? '', o);
  p.last = { file, rc: r.rc, at: state.clock || 0, out: r.lines.map((l) => l.t), calls: r.calls.map((c) => ({ method: c.method, url: c.url, status: c.status, dev: c.dev || null })), exc: r.exc };
  return r;
}

// NX-OS 的 python bootflash:<檔名>（CLI、Bash、guest shell、排程的工作）：和「Python」分頁的「執行」是同一件事
setNxPython((state, devId, file, src, o) => { void src; return runPyFile(state, devId, file, o); });
