// bash 5.2 的算術（expr.c）：$(( ))、(( ))、let、for (( ; ; )) 共用。照原始碼逐行移植 —— 遞迴下降的剖析、readtok 的記號、
// 錯誤訊息與「error token is」（從最後讀到的那個記號開始的剩下部分）；數字是 intmax_t（BigInt 照 64 位元溢位繞回）

const I64 = (x) => BigInt.asIntN(64, x);
const MIN = -(2n ** 63n);
/** expr.c 的 MAX_EXPR_RECURSION_LEVEL */
const MAX_DEPTH = 1024;
const WS = (c) => c === ' ' || c === '\t' || c === '\n';
const STARTER = (c) => !!c && /[A-Za-z_]/.test(c);
const LEGAL = (c) => !!c && /[A-Za-z0-9_]/.test(c);
const ALNUM = (c) => !!c && /[A-Za-z0-9]/.test(c);
const DIGIT = (c) => !!c && c >= '0' && c <= '9';
const VALID_NUMCHAR = (c) => ALNUM(c) || c === '_' || c === '@';
// 一個字元的記號就是那個字元；兩個字元以上的用名稱
const ARITHOP = new Set(['=', '>', '<', '+', '-', '*', '/', '%', '!', '(', ')', '&', '|', '^', '~', '?', ':', ',']);
const MULTIOP = new Set(['EQEQ', 'NEQ', 'LEQ', 'GEQ', 'LAND', 'LOR', 'LSH', 'RSH', 'OP_ASSIGN', 'COND', 'POWER', 'PREINC', 'PREDEC', 'POSTINC', 'POSTDEC']);

export class ArithError extends Error {}

/**
 * 算一個式子。env = { get(名稱) → 字串或 undefined, set(名稱, 字串), name（this_command_name：'((', 'let'，$(( )) 是空的） }。
 * 回傳 { ok: true, value（BigInt） } 或 { ok: false, err（bash: 開頭的那一行） }
 */
export function arithEval(expr, env) {
  const shared = { noeval: 0, depth: 0, env };
  try {
    return { ok: true, value: subexpr(String(expr ?? ''), shared, null) };
  } catch (e) {
    if (e instanceof ArithError) return { ok: false, err: e.message };
    throw e;
  }
}

/** subexpr：空的（只有空白）是 0；遞迴超過 1024 層的錯誤是外面那一層的式子 */
function subexpr(expr, sh, outer) {
  if (!expr.replace(/^[ \t\n]+/, '')) return 0n;
  if (sh.depth >= MAX_DEPTH) (outer || new Parser(expr, sh)).fail('expression recursion level exceeded');
  sh.depth++;
  try {
    const p = new Parser(expr, sh);
    p.readtok();
    const v = p.comma();
    if (p.cur !== 0) p.fail('syntax error in expression');
    return v;
  } finally { sh.depth--; }
}

class Parser {
  constructor(expr, sh) {
    this.s = expr; this.sh = sh;
    this.tp = 0; this.lasttp = -1;
    this.cur = 0; this.last = 0;
    this.tokstr = null; this.tokval = 0n; this.assigntok = '';
    this.lval = { tokstr: null, tokval: 0n, ind: -1 };
  }
  /** evalerror：「名稱: 式子（去掉開頭的空白）: 訊息 (error token is "從 lasttp 開始的剩下部分")」 */
  fail(msg) {
    const name = this.sh.env.name, t = this.s.replace(/^[ \t\n]+/, ''), rest = this.lasttp >= 0 ? this.s.slice(this.lasttp) : '';
    throw new ArithError(`bash: ${name ? name + ': ' : ''}${t}: ${msg} (error token is "${rest}")`);
  }
  save() { return { cur: this.cur, last: this.last, tp: this.tp, lasttp: this.lasttp, tokval: this.tokval, tokstr: this.tokstr, noeval: this.sh.noeval, lval: { ...this.lval } }; }
  restore(x) { this.cur = x.cur; this.last = x.last; this.tp = x.tp; this.lasttp = x.lasttp; this.tokval = x.tokval; this.tokstr = x.tokstr; this.sh.noeval = x.noeval; this.lval = x.lval; }

  /** expr_streval：變數的值本身也是一個式子（x="1+2"）；沒有設定或空的是 0 */
  streval(tok, e, lv) {
    if (this.sh.noeval) return 0n;
    let name = tok, ind = -1;
    if (e === ']') {
      // 這個模擬的 bash 沒有陣列：x[0] 就是 x，其他的元素沒有值（下標照樣算）
      const k = tok.indexOf('[');
      name = tok.slice(0, k);
      ind = Number(subexpr(tok.slice(k + 1, -1), this.sh, this));
      if (this.sh.noeval) return 0n;
    }
    const value = ind > 0 ? undefined : this.sh.env.get(name);
    const v = value ? subexpr(String(value), this.sh, this) : 0n;
    if (lv) { lv.tokstr = tok; lv.tokval = v; lv.ind = ind; }
    return v;
  }
  bind(lhs, ind, value) {
    if (this.sh.noeval) return;
    const name = ind >= 0 ? lhs.slice(0, lhs.indexOf('[')) : lhs;
    if (ind > 0) { if (this.sh.env.noArray) this.sh.env.noArray(lhs); return; }
    this.sh.env.set(name, value.toString());
  }

  /** strlong：0nnn 八進位、0x 十六進位、底數#數字（2 到 64） */
  strlong(num) {
    let k = 0, base = 10, found = false, val = 0n;
    if (num[0] === '0') {
      k = 1;
      if (k >= num.length) return 0n;
      if (num[k] === 'x' || num[k] === 'X') { base = 16; k++; } else base = 8;
      found = true;
    }
    for (; k < num.length; k++) {
      let c = num[k];
      if (c === '#') {
        if (found) this.fail('invalid number');
        if (val < 2n || val > 64n) this.fail('invalid arithmetic base');
        base = Number(val); val = 0n; found = true;
        if (!VALID_NUMCHAR(num[k + 1])) this.fail('invalid integer constant');
      } else if (VALID_NUMCHAR(c)) {
        let d;
        if (DIGIT(c)) d = c.charCodeAt(0) - 48;
        else if (c >= 'a' && c <= 'z') d = c.charCodeAt(0) - 97 + 10;
        else if (c >= 'A' && c <= 'Z') d = c.charCodeAt(0) - 65 + (base <= 36 ? 10 : 36);
        else if (c === '@') d = 62;
        else d = 63;
        if (d >= base) this.fail('value too great for base');
        val = I64(val * BigInt(base) + BigInt(d));
      } else break;
    }
    return val;
  }

  readtok() {
    const s = this.s, len = s.length;
    let cp = this.tp, e = '';
    while (cp < len && WS(s[cp])) cp++;
    if (cp >= len) { this.last = this.cur; this.cur = 0; this.tp = cp; return; }
    let c = s[cp++];
    this.lasttp = this.tp = cp - 1;
    if (STARTER(c)) {
      while (cp < len && LEGAL(s[cp])) cp++;
      if (s[cp] === '[') {
        // expr_skipsubscript：對到的 ]（裡面可以再有 [ ]）
        let d = 0, k = cp;
        for (; k < len; k++) { if (s[k] === '[') d++; else if (s[k] === ']' && --d === 0) break; }
        if (k >= len) this.fail('bad substitution');
        cp = k + 1; e = ']';
      }
      this.tokstr = s.slice(this.tp, cp);
      // 先偷看下一個記號：是 = 的話（x=…）不用算 x 現在的值
      const ec = this.save();
      this.tokstr = null;
      this.tp = cp;
      this.sh.noeval = 1;
      this.cur = 'STR';
      this.readtok();
      const peek = this.cur;
      this.restore(ec);
      if (this.last === 'PREINC' || this.last === 'PREDEC' || peek !== '=') this.tokval = this.streval(this.tokstr, e, this.lval);
      else this.tokval = 0n;
      this.last = this.cur; this.cur = 'STR';
    } else if (DIGIT(c)) {
      while (cp < len && (ALNUM(s[cp]) || s[cp] === '#' || s[cp] === '@' || s[cp] === '_')) cp++;
      this.tokval = this.strlong(s.slice(this.tp, cp));
      this.last = this.cur; this.cur = 'NUM';
    } else {
      const c1 = s[cp++] ?? '';
      let t = c;
      if (c === '=' && c1 === '=') t = 'EQEQ';
      else if (c === '!' && c1 === '=') t = 'NEQ';
      else if (c === '>' && c1 === '=') t = 'GEQ';
      else if (c === '<' && c1 === '=') t = 'LEQ';
      else if (c === '<' && c1 === '<') { if (s[cp] === '=') { this.assigntok = 'LSH'; t = 'OP_ASSIGN'; cp++; } else t = 'LSH'; }
      else if (c === '>' && c1 === '>') { if (s[cp] === '=') { this.assigntok = 'RSH'; t = 'OP_ASSIGN'; cp++; } else t = 'RSH'; }
      else if (c === '&' && c1 === '&') t = 'LAND';
      else if (c === '|' && c1 === '|') t = 'LOR';
      else if (c === '*' && c1 === '*') t = 'POWER';
      else if ((c === '-' || c === '+') && c1 === c && this.cur === 'STR') t = c === '-' ? 'POSTDEC' : 'POSTINC';
      else if ((c === '-' || c === '+') && c1 === c && this.cur === 'NUM' && (this.last === 'PREINC' || this.last === 'PREDEC')) this.fail(`${c}${c}: assignment requires lvalue`);
      else if ((c === '-' || c === '+') && c1 === c) {
        let xp = cp;
        while (xp < len && WS(s[xp])) xp++;
        if (STARTER(s[xp])) t = c === '-' ? 'PREDEC' : 'PREINC';
        else cp--; // 不是 ++ / --：退回一個字元
      } else if (c1 === '=' && '*/%+-&^|'.includes(c)) { this.assigntok = c; t = 'OP_ASSIGN'; }
      else if (!ARITHOP.has(c)) {
        cp--;
        if (this.cur === 0 || ARITHOP.has(this.cur) || MULTIOP.has(this.cur)) this.fail('syntax error: operand expected');
        else this.fail('syntax error: invalid arithmetic operator');
      } else cp--;
      this.last = this.cur; this.cur = t;
    }
    this.tp = cp;
  }

  comma() {
    let v = this.assign();
    while (this.cur === ',') { this.readtok(); v = this.assign(); }
    return v;
  }
  assign() {
    let value = this.cond();
    if (this.cur === '=' || this.cur === 'OP_ASSIGN') {
      const special = this.cur === 'OP_ASSIGN';
      let op = '', lvalue = 0n;
      if (this.last !== 'STR') this.fail('attempted assignment to non-variable');
      if (special) { op = this.assigntok; lvalue = value; }
      if (this.tokstr == null) this.fail('syntax error in variable assignment');
      const lhs = this.tokstr, lind = this.lval.ind;
      this.readtok();
      value = this.assign();
      if (special) {
        if ((op === '/' || op === '%') && value === 0n) { if (!this.sh.noeval) this.fail('division by 0'); else value = 1n; }
        if (op === '*') lvalue = I64(lvalue * value);
        else if (op === '/' || op === '%') {
          if (lvalue === MIN && value === -1n) lvalue = op === '/' ? MIN : 0n;
          else lvalue = op === '/' ? lvalue / value : lvalue % value;
        } else if (op === '+') lvalue = I64(lvalue + value);
        else if (op === '-') lvalue = I64(lvalue - value);
        else if (op === 'LSH') lvalue = I64(lvalue << (value & 63n));
        else if (op === 'RSH') lvalue = lvalue >> (value & 63n);
        else if (op === '&') lvalue &= value;
        else if (op === '|') lvalue |= value;
        else if (op === '^') lvalue ^= value;
        else this.fail('bug: bad expassign token');
        value = lvalue;
      }
      this.bind(lhs, lind, value);
      if (this.lval.tokstr && this.lval.tokstr === this.tokstr) this.lval = { tokstr: null, tokval: 0n, ind: -1 };
      this.tokstr = null;
    }
    return value;
  }
  cond() {
    let setNo = false;
    const cval = this.lor();
    let rval = cval;
    if (this.cur === '?') {
      if (cval === 0n) { setNo = true; this.sh.noeval++; }
      this.readtok();
      if (this.cur === 0 || this.cur === ':') this.fail('expression expected');
      const v1 = this.comma();
      if (setNo) this.sh.noeval--;
      if (this.cur !== ':') this.fail("`:' expected for conditional expression");
      setNo = false;
      if (cval) { setNo = true; this.sh.noeval++; }
      this.readtok();
      if (this.cur === 0) this.fail('expression expected');
      const v2 = this.cond();
      if (setNo) this.sh.noeval--;
      rval = cval ? v1 : v2;
      this.last = 'COND';
    }
    return rval;
  }
  lor() {
    let v1 = this.land();
    while (this.cur === 'LOR') {
      let setNo = false;
      if (v1 !== 0n) { this.sh.noeval++; setNo = true; }
      this.readtok();
      const v2 = this.land();
      if (setNo) this.sh.noeval--;
      v1 = v1 !== 0n || v2 !== 0n ? 1n : 0n;
      this.last = 'LOR';
    }
    return v1;
  }
  land() {
    let v1 = this.bor();
    while (this.cur === 'LAND') {
      let setNo = false;
      if (v1 === 0n) { setNo = true; this.sh.noeval++; }
      this.readtok();
      const v2 = this.bor();
      if (setNo) this.sh.noeval--;
      v1 = v1 !== 0n && v2 !== 0n ? 1n : 0n;
      this.last = 'LAND';
    }
    return v1;
  }
  /** 左結合的二元運算：ops 是 { 記號: (a, b) => 結果 } */
  binary(next, ops) {
    let v1 = next();
    while (Object.hasOwn(ops, this.cur)) {
      const op = this.cur;
      this.readtok();
      v1 = ops[op](v1, next());
      this.last = 'NUM';
    }
    return v1;
  }
  bor() { return this.binary(() => this.bxor(), { '|': (a, b) => a | b }); }
  bxor() { return this.binary(() => this.band(), { '^': (a, b) => a ^ b }); }
  band() { return this.binary(() => this.eq(), { '&': (a, b) => a & b }); }
  eq() { return this.binary(() => this.rel(), { EQEQ: (a, b) => (a === b ? 1n : 0n), NEQ: (a, b) => (a !== b ? 1n : 0n) }); }
  rel() { return this.binary(() => this.shift(), { LEQ: (a, b) => (a <= b ? 1n : 0n), GEQ: (a, b) => (a >= b ? 1n : 0n), '<': (a, b) => (a < b ? 1n : 0n), '>': (a, b) => (a > b ? 1n : 0n) }); }
  // x86-64 的位移只看次數的低 6 位元（1 << 64 是 1）
  shift() { return this.binary(() => this.add(), { LSH: (a, b) => I64(a << (b & 63n)), RSH: (a, b) => a >> (b & 63n) }); }
  add() { return this.binary(() => this.muldiv(), { '+': (a, b) => I64(a + b), '-': (a, b) => I64(a - b) }); }
  muldiv() {
    let v1 = this.power();
    while (this.cur === '*' || this.cur === '/' || this.cur === '%') {
      const op = this.cur, stp = this.tp;
      this.readtok();
      let v2 = this.power();
      if ((op === '/' || op === '%') && v2 === 0n) {
        if (!this.sh.noeval) {
          // 錯誤的記號從除數開始
          let k = stp;
          while (k < this.s.length && WS(this.s[k])) k++;
          this.lasttp = k;
          this.fail('division by 0');
        } else v2 = 1n;
      } else if (op === '%' && v1 === MIN && v2 === -1n) { v1 = 0n; continue; }
      else if (op === '/' && v1 === MIN && v2 === -1n) v2 = 1n;
      v1 = op === '*' ? I64(v1 * v2) : op === '/' ? v1 / v2 : v1 % v2;
      this.last = 'NUM';
    }
    return v1;
  }
  power() {
    let v1 = this.unary();
    while (this.cur === 'POWER') {
      this.readtok();
      const v2 = this.power(); // 右結合
      this.last = 'NUM';
      if (v2 === 0n) return 1n;
      if (v2 < 0n) this.fail('exponent less than 0');
      let r = 1n, b = v1, x = v2;
      while (x) { if (x & 1n) r = I64(r * b); x >>= 1n; b = I64(b * b); }
      v1 = r;
    }
    return v1;
  }
  unary() {
    if (this.cur === '!') { this.readtok(); const v = this.unary() === 0n ? 1n : 0n; this.last = 'NUM'; return v; }
    if (this.cur === '~') { this.readtok(); const v = ~this.unary(); this.last = 'NUM'; return v; }
    if (this.cur === '-') { this.readtok(); const v = I64(-this.unary()); this.last = 'NUM'; return v; }
    if (this.cur === '+') { this.readtok(); const v = this.unary(); this.last = 'NUM'; return v; }
    return this.primary();
  }
  primary() {
    let val = 0n;
    if (this.cur === 'PREINC' || this.cur === 'PREDEC') {
      const stok = (this.last = this.cur);
      this.readtok();
      if (this.cur !== 'STR') this.fail('identifier expected after pre-increment or pre-decrement');
      const v2 = I64(this.tokval + (stok === 'PREINC' ? 1n : -1n));
      if (this.tokstr) this.bind(this.lval.ind >= 0 ? this.lval.tokstr : this.tokstr, this.lval.ind, v2);
      val = v2;
      this.cur = 'NUM'; // --x=7 是錯的
      this.readtok();
    } else if (this.cur === '(') {
      this.readtok();
      val = this.comma();
      if (this.cur !== ')') this.fail("missing `)'");
      this.readtok();
    } else if (this.cur === 'NUM' || this.cur === 'STR') {
      val = this.tokval;
      if (this.cur === 'STR') {
        const ec = this.save();
        this.tokstr = null;
        this.sh.noeval = 1;
        this.readtok();
        const stok = this.cur;
        if (stok === 'POSTINC' || stok === 'POSTDEC') {
          this.tokstr = ec.tokstr; this.sh.noeval = ec.noeval; this.lval = ec.lval;
          this.last = 'STR';
          const v2 = I64(val + (stok === 'POSTINC' ? 1n : -1n));
          this.bind(this.lval.ind >= 0 ? this.lval.tokstr : this.tokstr, this.lval.ind, v2);
          this.cur = 'NUM'; // x++=7 是錯的
        } else this.restore(ec);
      }
      this.readtok();
    } else this.fail('syntax error: operand expected');
    return val;
  }
}

/**
 * let 內建指令：每個參數是一個式子；最後一個不是 0 就是成功（0），是 0 就是 1。沒有參數：bash: let: expression expected
 * 回傳 { code, err（錯誤訊息，或 null） }
 */
export function letCmd(args, env) {
  if (!args.length) return { code: 1, err: 'bash: let: expression expected' };
  let v = 0n;
  for (const a of args) {
    const r = arithEval(a, { ...env, name: 'let' });
    if (!r.ok) return { code: 1, err: r.err };
    v = r.value;
  }
  return { code: v === 0n ? 1 : 0, err: null };
}

/**
 * expand_arith_string(…, Q_DOUBLE_QUOTES|Q_ARITH)：式子先照雙引號裡的規則展開 —— $名稱、${名稱}、$? 換成值，雙引號拿掉，
 * \ 只跳脫 $ ` " \ 與換行，單引號照原樣留著（$(( '1' + 2 )) 是語法錯誤）。指令替換已經換成 ${__csN}
 */
export function arithExpand(s, vars) {
  const str = String(s ?? '');
  let out = '';
  for (let k = 0; k < str.length; k++) {
    const ch = str[k];
    if (ch === '\\' && k + 1 < str.length && '$`"\\\n'.includes(str[k + 1])) { if (str[k + 1] !== '\n') out += str[k + 1]; k++; continue; }
    if (ch === '"') continue;
    if (ch === '$') {
      const m = str.slice(k + 1).match(/^(?:\{(\w+|\?)\}|(\w+|\?))/);
      if (m) {
        const name = m[1] || m[2];
        out += vars && Object.hasOwn(vars, name) && vars[name] != null ? String(vars[name]) : '';
        k += m[0].length;
        continue;
      }
    }
    out += ch;
  }
  return out;
}

/** 括號有沒有成對（引號裡的不算）：( 比 ) 少的時候不是 */
function parensOk(s) {
  let d = 0, q = '';
  for (let k = 0; k < s.length; k++) {
    const ch = s[k];
    if (q) { if (ch === q) q = ''; else if (ch === '\\' && q === '"') k++; continue; }
    if (ch === '\\') { k++; continue; }
    if (ch === "'" || ch === '"') q = ch;
    else if (ch === '(') d++;
    else if (ch === ')' && --d < 0) return false;
  }
  return d === 0;
}

/**
 * $( … ) 裡面的 inner 是不是算術展開：subst.c 的 param_expand —— 開頭是 (、最後是 )、中間的括號成對（chk_arithsub）；
 * 不是的話是一般的指令替換（$( (echo a); (echo b) )）
 */
export const isArithSub = (inner) => {
  const s = String(inner ?? '');
  return s.length >= 2 && s[0] === '(' && s[s.length - 1] === ')' && parensOk(s.slice(1, -1));
};

/**
 * for (( 初始; 條件; 每一圈 )) 的三段（make_cmd.c 的 make_arith_for_command）：每一段開頭的空白跳過、照 ; 切開（引號、$( ) 裡的不算）；
 * 空的一段當成 1（條件空的就是一直轉）。不是剛好三段：回傳 { perr: [兩行 parser_error] }（結束狀態 2）
 */
export function arithFor(inner) {
  const s = String(inner ?? ''), parts = [];
  let k = 0;
  for (;;) {
    while (k < s.length && WS(s[k])) k++;
    const start = k;
    let q = '', d = 0;
    for (; k < s.length; k++) {
      const ch = s[k];
      if (q) { if (ch === q) q = ''; else if (ch === '\\' && q === '"') k++; continue; }
      if (ch === '\\') { k++; continue; }
      if (ch === "'" || ch === '"') q = ch;
      else if (ch === '(') d++;
      else if (ch === ')') d--;
      else if (ch === ';' && d <= 0) break;
    }
    parts.push(s.slice(start, Math.min(k, s.length)));
    if (k >= s.length) break;
    k++; // 跳過 ;
  }
  if (parts.length !== 3) {
    return { perr: [parts.length < 3 ? 'syntax error: arithmetic expression required' : "syntax error: `;' unexpected", `syntax error: \`((${s}))'`] };
  }
  const [init, test, step] = parts.map((p) => (p ? p : '1'));
  return { init, test, step };
}
