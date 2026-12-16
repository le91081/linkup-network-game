// NSE 的腳本選擇與 --script-args（nmap 7.94 的 nse_main.lua：check_rules、get_chosen_scripts、nmap.registry.args 的剖析）
//   chooseScripts(規則, 選項)：--script 的每一段照 script.db 的順序比對（分類、名稱與萬用字元、and / or / not、括號、true / false、+ 強迫執行），
//     名稱也對不上的再當成檔案或目錄找；回傳 { scripts, debug, error }
//   parseArgs(字串)：--script-args 與 --script-args-file 的內容（lpeg 的那套文法，連「只比對開頭」都一樣）
import { NSE_DB, NSE_DEPS } from './nse-db.js';

export const NSE_DIR = '/usr/bin/../share/nmap/';
export const NSE_SCRIPTS_DIR = NSE_DIR + 'scripts/';
/** Ubuntu 的 nmap-common 把腳本放在這裡（/usr/bin/../share/nmap 是同一個地方） */
const SCRIPT_DIRS = ['/usr/share/nmap/scripts', '/usr/bin/../share/nmap/scripts', '/usr/local/share/nmap/scripts'];
const SPACE = /[ \t\n\v\f\r]/;
const isSpace = (c) => c != null && SPACE.test(c);
/** 路徑的字元：可以印的、不是空白也不是括號（R("\033\039", "\042\126")） */
const isPathChar = (c) => c != null && ((c >= '!' && c <= "'") || (c >= '*' && c <= '~'));

/** globs：去掉 .nse，Lua 的特殊字元跳脫，* 變成任意字串，頭尾錨定 */
function globRe(path) {
  const g = path.replace(/\.nse$/, '');
  return new RegExp('^' + g.split('*').map((x) => x.replace(/[\\^$()%.[\]+\-?{}|]/g, '\\$&')).join('.*') + '$');
}

/**
 * 一條規則對一個腳本的值：{ ok（整條都剖析得了）, val, named（有沒有哪個路徑比對到名稱） }
 * 文法（pre_T）：expression = disjunct / conjunct / value；value = not value / ( expression ) / true / false / 分類 / 路徑
 * 關鍵字不分大小寫，後面要接空白、括號、逗號或結尾（K）；分類只認這個腳本自己有的（加上 all），其他的字當成路徑去比對名稱
 */
function evalRule(rule, entry) {
  let named = false;
  const cats = new Set(['all', ...entry.cats]);
  const kwAt = (i, w) => {
    if (rule.slice(i, i + w.length).toLowerCase() !== w) return -1;
    const n = rule[i + w.length];
    return n == null || isSpace(n) || n === '(' || n === ')' || n === ',' ? i + w.length : -1;
  };
  const sp = (i) => { while (isSpace(rule[i])) i++; return i; };
  // 每個產生式回傳 { i（下一個位置）, v（值）} 或 null；名稱的比對（match_script）是捕捉，lpeg 在整個比對成功的路徑上才算，這裡先記下來
  function value(i) {
    let j = kwAt(i, 'not');
    if (j >= 0) { const r = value(sp(j)); if (r) return { i: r.i, v: !r.v, m: r.m }; }
    if (rule[i] === '(') { const r = expression(sp(i + 1)); if (r) { const k = sp(r.i); if (rule[k] === ')') return { i: k + 1, v: r.v, m: r.m }; } }
    if ((j = kwAt(i, 'true')) >= 0) return { i: j, v: true, m: [] };
    if ((j = kwAt(i, 'false')) >= 0) return { i: j, v: false, m: [] };
    for (const c of cats) if ((j = kwAt(i, c)) >= 0) return { i: j, v: true, m: [] };
    let k = i;
    while (isPathChar(rule[k])) k++;
    if (k === i) return null;
    const found = globRe(rule.slice(i, k)).test(entry.name);
    return { i: k, v: found, m: [found] };
  }
  function conjunct(i) {
    const a = value(i);
    if (!a) return null;
    const j = kwAt(sp(a.i), 'and');
    if (j < 0) return null;
    const b = expression(sp(j));
    return b ? { i: b.i, v: a.v && b.v, m: [...a.m, ...b.m] } : null;
  }
  function disjunct(i) {
    const a = conjunct(i) || value(i);
    if (!a) return null;
    const j = kwAt(sp(a.i), 'or');
    if (j < 0) return null;
    const b = expression(sp(j));
    return b ? { i: b.i, v: a.v || b.v, m: [...a.m, ...b.m] } : null;
  }
  function expression(i) { return disjunct(i) || conjunct(i) || value(i); }
  const r = expression(sp(0));
  if (!r || sp(r.i) !== rule.length) return { ok: false, val: false, named: false };
  named = r.m.some(Boolean);
  return { ok: true, val: !!r.v, named };
}

/** cnse.fetchscript：先當成路徑，再到 nmap 的 scripts 目錄找；'file'、'directory'、'bare_directory' 或 null */
function fetchScript(rule, cwd) {
  const abs = rule.startsWith('/') ? rule : (cwd || '/') .replace(/\/?$/, '/') + rule;
  const norm = abs.replace(/\/+/g, '/');
  for (const d of SCRIPT_DIRS) {
    const dir = d.replace(/\/+/g, '/');
    if (norm === dir + '/' ) return { t: 'directory', path: rule.replace(/\/$/, '') };
    if (norm === dir) return { t: 'bare_directory', path: rule };
    if (norm.startsWith(dir + '/')) {
      const base = norm.slice(dir.length + 1);
      if (!base.includes('/') && base.endsWith('.nse') && NSE_DB.some((e) => e.name === base.slice(0, -4))) return { t: 'file', path: rule, id: base.slice(0, -4) };
    }
  }
  // nmap_fetchfile 的 scripts/<名稱>
  const m = /^scripts\/([^/]+\.nse)$/.exec(rule);
  if (m && NSE_DB.some((e) => e.name === m[1].slice(0, -4))) return { t: 'file', path: NSE_SCRIPTS_DIR + m[1], id: m[1].slice(0, -4) };
  if (rule === 'scripts/') return { t: 'directory', path: NSE_SCRIPTS_DIR.replace(/\/$/, '') };
  if (rule === 'scripts') return { t: 'bare_directory', path: NSE_SCRIPTS_DIR.replace(/\/$/, '') };
  return null;
}

/**
 * get_chosen_scripts。rules = --script 的每一段（逗號切開、照給的順序；可以給好幾次 --script），
 * o = { dflt（-sC 或 --script：沒有規則就是 default）, version（-sV：多一條 version）, cwd }
 * 回傳 { scripts: [{ id, filename, selection, forced, named }], debug: [-d2 的 Script … was selected by …], error: Lua 的錯誤訊息（nse_main.lua 的行號）}
 */
export function chooseScripts(rules0, o = {}) {
  const rules = [...rules0];
  if (o.dflt && !rules.length) rules.push('default');
  if (o.version) rules.push('version');
  const used = new Map(), forced = new Map();
  rules.forEach((r, i) => {
    const m = /^[ \t\n\v\f\r]*(\+?)[ \t\n\v\f\r]*([\s\S]*?)[ \t\n\v\f\r]*$/.exec(r);
    if (m && m[2] !== '') { used.set(m[2], false); forced.set(m[2], m[1] === '+'); rules[i] = m[2]; }
  });
  const scripts = [], loaded = new Set(), debug = [];
  const load = (id, filename, selection, isForced, named) => {
    debug.push(`Script ${id}.nse was selected by ${selection}${isForced ? ' and forced to run' : ''}.`);
    scripts.push({ id, filename, selection, forced: isForced, named });
    loaded.add(filename);
  };
  for (const e of NSE_DB) {
    for (const rule of rules) {
      const r = evalRule(rule, e);
      if (!r.val) continue;
      used.set(rule, true);
      const fn = NSE_SCRIPTS_DIR + e.name + '.nse';
      if (!loaded.has(fn)) load(e.name, fn, r.named ? 'name' : 'category', !!forced.get(rule), r.named);
    }
  }
  for (const [rule, ok] of used) {
    if (ok) continue;
    let f = fetchScript(rule, o.cwd);
    if (!f) f = fetchScript(rule + '.nse', o.cwd);
    if (!f) {
      if (o.version && rule === 'version') continue;
      return { scripts, debug, error: { line: 829, msg: `'${rule}' did not match a category, filename, or directory` } };
    }
    if (f.t === 'bare_directory') return { scripts, debug, error: { line: 832, msg: `directory '${f.path}' found, but will not match without '/'` } };
    if (f.t === 'file' && !loaded.has(f.path) && !loaded.has(NSE_SCRIPTS_DIR + f.id + '.nse')) load(f.id, f.path, 'file path', !!forced.get(rule), true);
    else if (f.t === 'directory') {
      // lfs.dir 的順序是目錄裡的順序（ext4 照雜湊）：這裡照 script.db 的順序
      for (const e of NSE_DB) { const fn = `${f.path}/${e.name}.nse`; if (!loaded.has(fn) && !loaded.has(NSE_SCRIPTS_DIR + e.name + '.nse')) load(e.name, fn, 'directory', !!forced.get(rule), false); }
    }
  }
  return { scripts, debug, error: null };
}

/** calculate_runlevel：選到的腳本裡有它相依的，runlevel 就是那些的最大值加 1 */
export function runlevelsOf(ids) {
  const rl = {}, set = new Set(ids);
  const of = (id) => rl[id] || (rl[id] = 1 + Math.max(0, ...(NSE_DEPS[id] || []).filter((d) => set.has(d)).map(of)));
  ids.forEach(of);
  return rl;
}

/** escaped_quote(q)：q 開頭到下一個沒跳脫的 q；\\ 與 \q 變成一個字，其他的 \x 原樣留著 */
function escQuote(s, i, q) {
  if (s[i] !== q) return null;
  let out = '';
  for (let j = i + 1; j < s.length; j++) {
    const c = s[j];
    if (c === q) return { v: out, i: j + 1 };
    if (c === '\\') {
      const n = s[j + 1];
      if (n === '\\' || n === q) { out += n; j++; continue; }
      if (n == null) return null;
      out += c + n; j++; continue;
    }
    out += c;
  }
  return null;
}

/** --script-args 剖析出來的 table：陣列的部分與字串鍵（照出現的順序；同一個鍵後面的蓋掉前面的） */
export class ArgTable {
  constructor() { this.list = []; this.keys = new Map(); }
  get(k) { return typeof k === 'number' ? this.list[k - 1] : this.keys.get(k); }
}

/**
 * nmap.registry.args = parser:match("{" .. args .. "}")：剖析不了回傳 null（nse_main 印 args = … 再丟 arguments did not parse!）
 * table = { fieldlst? }；field = 字串 = 值 | 值；值 = table | 字串；欄位之間是換行或逗號；沒加引號的字串到空白、換行、逗號、{}= 為止（可以是空的）
 * 只比對開頭（後面多出來的字元不管）
 */
export function parseArgs(args) {
  const s = '{' + args + '}';
  const hws = (i) => { while (s[i] != null && s[i] !== '\n' && isSpace(s[i])) i++; return i; };
  const sp = (i) => { while (isSpace(s[i])) i++; return i; };
  function str(i) {
    const q = escQuote(s, i, '"') || escQuote(s, i, "'");
    if (q) return q;
    // uqstring = hws^0 * C((P(1) - hws^0 * S"\n,{}=")^0) * hws^0
    let j = hws(i), k = j;
    for (;;) {
      if (k >= s.length) break;
      const t = hws(k);
      if (t >= s.length || '\n,{}='.includes(s[t])) break;
      k++;
    }
    return { v: s.slice(j, k), i: hws(k) };
  }
  function value(i) { return table(i) || str(i); }
  function field(i) {
    const k = str(i);
    if (k) { const a = hws(k.i); if (s[a] === '=') { const v = value(hws(a + 1)); if (v) return { k: k.v, v: v.v, i: v.i }; } }
    const v = value(i);
    return v ? { v: v.v, i: v.i } : null;
  }
  function table(i) {
    if (s[i] !== '{') return null;
    const t = new ArgTable();
    const put = (f) => { if (f.k === undefined) t.list.push(f.v); else t.keys.set(f.k, f.v); };
    let j = sp(i + 1);
    const f0 = field(j);
    if (f0) {
      put(f0); j = f0.i;
      for (;;) {
        const a = hws(j);
        if (s[a] !== '\n' && s[a] !== ',') break;
        const f = field(sp(a + 1));
        if (!f) break;
        put(f); j = f.i;
      }
    }
    j = sp(j);
    if (s[j] !== '}') return null;
    return { v: t, i: j + 1 };
  }
  const r = table(sp(0));
  return r ? r.v : null;
}

/** stdnse.pretty_printer：陣列的部分照順序，字串鍵照 pairs 的順序（order 是 Lua table 的雜湊順序）；字串用 %q */
export function prettyArgs(t, order = (ks) => ks) {
  const q = (s) => '"' + [...s].map((c) => {
    const x = c.charCodeAt(0);
    if (c === '"' || c === '\\') return '\\' + c;
    if (c === '\n') return '\\\n';
    if (c === '\r') return '\\r';
    if (c === '\0') return '\\0';
    if (x < 32 || x === 127) return '\\' + x;
    return c;
  }).join('') + '"';
  const aux = (v, spacing) => {
    if (!(v instanceof ArgTable)) return q(v);
    let s = '{\n';
    const ind = spacing + '\t';
    v.list.forEach((x, i) => { s += `${ind}[${i + 1}] = ${aux(x, ind)},\n`; });
    for (const k of order([...v.keys.keys()])) s += `${ind}[${q(k)}] = ${aux(v.keys.get(k), ind)},\n`;
    return s + spacing + '}';
  };
  return aux(t, '');
}

/**
 * stdnse.get_script_args 的 arg_value(名稱)：「腳本.參數」這個鍵、或單獨寫的旗標（回傳 1）；都沒有再用最後一個點後面的短名稱找一次。
 * { 腳本 = { 參數 = … } } 這種巢狀的寫法查不到（真的 nmap 也一樣）；空字串也算有給
 */
export function argValue(args, argname) {
  if (!args) return undefined;
  const look = (n) => { const v = args.keys.get(n); if (v !== undefined) return v; return args.list.includes(n) ? 1 : undefined; };
  const v = look(argname);
  if (v !== undefined) return v;
  const m = /\.([^.]*)$/.exec(argname);
  return m ? look(m[1]) : undefined;
}
