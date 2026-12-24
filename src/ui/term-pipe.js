// 主機終端機的管線與重新導向（bash）：a | grep x | wc -l、a > 檔名、a >> 檔名、2>/dev/null、2>&1、< 檔名。
// 管線後面的程式照 Ubuntu 24.04：GNU grep 3.11、coreutils 9.4（head、tail、wc、sort、uniq、cut、tee、cat）、mawk 1.3.4（只有 {print …}）。
// 一行輸出是 { t（文字）, c（顏色的 class） }：過濾只看文字，留下來的那幾行顏色照舊。
//
// 管線是怎麼接起來的（ui/terminal.js 的 runPipe）：
//   - bash 先把 > / >> 的檔案打開，再同時執行每一段。左邊那個程式印的東西（print）進 app.termPipe[電腦] 的緩衝區，不上畫面；
//   - 寫到 stderr 的（錯誤訊息、traceroute 的標頭、nc -v、wget 的進度）照樣直接上畫面（2>/dev/null 丟掉、2>&1 也進管線）；
//   - 遊戲自己的說明（↳ 開頭、hint）不是程式的輸出：不經過管線，等輸出印完才接在後面；
//   - ping 這種一直在跑的：每收到一行就送進管線。grep、cut、awk、head、tee、cat 一行一行處理，馬上印；sort、tail、wc、uniq 要讀到結尾才印；
//     head 收夠了就結束，ping 下一次寫的時候收到 SIGPIPE 也跟著結束（不印統計）；Ctrl+C 中斷的是整條管線。

import { subEnd } from './term-loop.js';
import { trLines, trParse } from './term-text.js';
import { GREP_HELP, GREP_VERSION, colorWhen, grepColors, grepLine, sgrWrap } from './term-grep.js';
import { pcreRegex } from './term-pcre.js';

/** bash 的變數（echo $HOME）：$名稱、${名稱}、$?、$$（這個 shell 的 pid） */
const expandVar = (s, k, vars) => {
  const m = s.slice(k + 1).match(/^(?:\{(\w+|[?$])\}|(\w+|[?$]))/);
  if (!m) return null;
  const name = m[1] || m[2];
  return { v: vars && vars[name] != null ? String(vars[name]) : '', len: m[0].length };
};

/**
 * 照 bash 切字：空白分開；單引號、雙引號裡的是同一個字（引號拿掉）；反斜線跳脫下一個字元；有 vars 的話展開 $變數（單引號裡不展開）。
 * 引號外面的 $變數展開以後照空白再切開，空的就不算一個字（echo a $沒有設定的 b 是 a b）；o.noSplit：不切（X=$Y、export X=$Y）。
 * o.globs（陣列）：每個字有沒有引號外面的 * ? [（bash 只展開這些；'*.txt' 照字面）。
 * o.home：字的開頭沒有加引號的 ~、~/ 換成家目錄（"~" 和 a~ 照字面）
 */
export function shellWords(s, vars, o = {}) {
  const out = [];
  let cur = '', q = '', has = false, gl = false;
  const push = () => { out.push(cur); if (o.globs) o.globs.push(gl); gl = false; };
  const str = String(s ?? '');
  for (let k = 0; k < str.length; k++) {
    const ch = str[k];
    if (q === "'") { if (ch === "'") q = ''; else cur += ch; continue; }
    if (vars && ch === '$') {
      const x = expandVar(str, k, vars);
      if (x) {
        k += x.len;
        if (q || o.noSplit) { cur += x.v; if (o.noSplit) has = true; continue; }
        const parts = x.v.split(/[ \t\n]+/);
        for (let i = 0; i < parts.length; i++) {
          if (i > 0) { if (cur || has) push(); cur = ''; has = false; }
          cur += parts[i];
          if (/[*?[]/.test(parts[i])) gl = true;
        }
        continue;
      }
    }
    if (q === '"') { if (ch === '"') q = ''; else if (ch === '\\' && /["\\$`]/.test(str[k + 1] || '')) cur += str[++k]; else cur += ch; continue; }
    if (ch === '"' || ch === "'") { q = ch; has = true; continue; }
    if (ch === '\\' && k + 1 < str.length) { cur += str[++k]; has = true; continue; }
    if (/\s/.test(ch)) { if (cur || has) push(); cur = ''; has = false; continue; }
    if (ch === '*' || ch === '?' || ch === '[') gl = true;
    if (ch === '~' && o.home && cur === '' && !has && (k + 1 >= str.length || /[\s/]/.test(str[k + 1]))) { cur = o.home; continue; }
    cur += ch;
  }
  if (cur || has) push();
  return out;
}

/**
 * 一段裡面的重新導向（引號外面的 >、>>、<、2>、2>&1、&>、>&2）拿出來：回傳 { text（剩下的指令）, out, err, in, bad }。
 * out / err：{ file, append } 或 'err' / 'out'（接到另一個的去處）；檔名照 bash 去掉引號；後面沒有檔名的話 bad 是 bash 抱怨的那個符號
 */
function redirsOf(seg) {
  let text = '', q = '', bad = '';
  const r = { out: null, err: null, in: null };
  for (let k = 0; k < seg.length; k++) {
    const ch = seg[k];
    // $( … )、`…`：裡面的 > < 是那個指令自己的
    if (q !== "'") { const e = subEnd(seg, k); if (e >= 0) { text += seg.slice(k, e + 1); k = e; continue; } }
    if (q) { if (ch === q) q = ''; else if (ch === '\\' && q === '"') { text += ch + (seg[k + 1] ?? ''); k++; continue; } text += ch; continue; }
    if (ch === '"' || ch === "'") { q = ch; text += ch; continue; }
    if (ch === '\\') { text += ch + (seg[k + 1] ?? ''); k++; continue; }
    const amp = ch === '&' && seg[k + 1] === '>';
    if (ch !== '>' && ch !== '<' && !amp) { text += ch; continue; }
    // 前面緊貼著一個數字、而且那個數字是一個字的開頭：那是檔案描述元（2>），不是指令的一部分
    let fd = ch === '<' ? 0 : 1;
    const m = text.match(/(^|\s)([012])$/);
    if (m && !amp) { fd = +m[2]; text = text.slice(0, -1); }
    let op = amp ? '&>' : ch;
    k += amp ? 2 : 1;
    if (op === '>' && seg[k] === '>') { op = '>>'; k++; }
    if (op !== '<' && seg[k] === '&' && /[12]/.test(seg[k + 1] || '')) {
      // 2>&1、>&2：接到另一個的去處
      const to = seg[k + 1] === '1' ? 'out' : 'err';
      if (fd === 2) r.err = to; else r.out = to;
      k += 1;
      continue;
    }
    while (k < seg.length && /\s/.test(seg[k])) k++;
    // 檔名：到下一個引號外面的空白或 < > | & 為止
    let w = '', wq = '';
    for (; k < seg.length; k++) {
      const c = seg[k];
      if (wq) { if (c === wq) wq = ''; else w += c; continue; }
      if (c === '"' || c === "'") { wq = c; continue; }
      if (/[\s<>|&]/.test(c)) break;
      w += c;
    }
    k--;
    if (!w) { const next = seg.slice(k + 1).trim().match(/^[<>]+/); bad ||= next ? next[0] : 'newline'; continue; }
    const to = { file: w, append: op === '>>' };
    if (op === '<') r.in = w;
    else if (op === '&>') { r.out = to; r.err = 'out'; }
    else if (fd === 2) r.err = to;
    else r.out = to;
  }
  return { text: text.trim(), ...r, bad, red: !!(r.out || r.err || r.in || bad) };
}

/**
 * 把一行切成管線：引號外面的 |（不是 ||）分開每一段，每一段的重新導向另外拿出來。
 * 回傳 null（沒有管線也沒有重新導向），或 { segs: [{ text, out, err, in }], bad（語法錯誤的那個符號） }
 */
export function splitPipeline(line) {
  const s = String(line ?? ''), raw = [];
  let q = '', cur = '';
  for (let k = 0; k < s.length; k++) {
    const ch = s[k];
    // $( … | … )：裡面的 | 是那個指令自己的管線
    if (q !== "'") { const e = subEnd(s, k); if (e >= 0) { cur += s.slice(k, e + 1); k = e; continue; } }
    if (q) { if (ch === q) q = ''; else if (ch === '\\' && q === '"') { cur += ch + (s[k + 1] ?? ''); k++; continue; } cur += ch; continue; }
    if (ch === '"' || ch === "'") { q = ch; cur += ch; continue; }
    if (ch === '\\') { cur += ch + (s[k + 1] ?? ''); k++; continue; }
    if (ch === '|' && s[k + 1] !== '|' && s[k - 1] !== '|') { raw.push(cur); cur = ''; continue; }
    cur += ch;
  }
  raw.push(cur);
  const segs = raw.map(redirsOf);
  if (raw.length < 2 && !segs[0].red) return null;
  let bad = segs.map((x) => x.bad).find(Boolean) || '';
  // 空的一段：| 在最前面（或連著兩個）是 `|'；最後一段是空的，bash 會等你接著打 —— 這裡當成語法錯誤
  if (!bad && segs.some((x) => !x.text && !x.in)) bad = segs[segs.length - 1].text || segs.length < 2 ? '|' : 'newline';
  // 最後是 |：互動的 bash 會出現 > 等你把下一段打完（不是語法錯誤）
  const open = raw.length > 1 && !segs[segs.length - 1].text && !segs[segs.length - 1].red && segs.slice(0, -1).every((x) => x.text);
  return { segs, bad: open ? '' : bad, open };
}

/** grep 的 BRE / ERE 轉成 JavaScript 的 RegExp：BRE 裡 + ? | ( ) { } 是一般字元，前面加 \ 才是特殊的；ERE 剛好反過來。回傳 { re } 或 { err } */
export function grepRegex(pat, o = {}) {
  let src = '';
  if (o.fixed) src = pat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  else if (o.ext) src = pat;
  else {
    for (let k = 0; k < pat.length; k++) {
      const ch = pat[k];
      if (ch === '\\' && k + 1 < pat.length) { const n = pat[++k]; src += /[+?|(){}]/.test(n) ? n : '\\' + n; }
      else if (/[+?|(){}]/.test(ch)) src += '\\' + ch;
      else if (ch === '[') {
        // 中括號裡照抄（] 緊接在 [ 或 [^ 後面也是一般字元）
        let end = k + 1;
        if (pat[end] === '^') end++;
        if (pat[end] === ']') end++;
        end = pat.indexOf(']', end);
        if (end < 0) return { err: 'grep: Unmatched [, [^, [:, [., or [=' };
        src += pat.slice(k, end + 1);
        k = end;
      } else src += ch;
    }
  }
  // POSIX 的字元類別
  src = src.replace(/\[:(alpha|digit|alnum|space|upper|lower|punct|xdigit):\]/g, (_, n) => ({ alpha: 'A-Za-z', digit: '0-9', alnum: 'A-Za-z0-9', space: '\\s', upper: 'A-Z', lower: 'a-z', punct: '!-\\/:-@\\[-`{-~', xdigit: '0-9A-Fa-f' })[n]);
  if (o.word) src = `(?<![\\w])(?:${src})(?![\\w])`;
  if (o.line) src = `^(?:${src})$`;
  try { return { re: new RegExp(src, o.icase ? 'i' : '') }; }
  catch {
    const open = (src.match(/(?<!\\)\(/g) || []).length, close = (src.match(/(?<!\\)\)/g) || []).length;
    if (open > close) return { err: 'grep: Unmatched ( or \\(' };
    if (close > open) return { err: 'grep: Unmatched ) or \\)' };
    return { err: 'grep: Invalid regular expression' };
  }
}

/** cut 的清單（1,3 / 2- / -3）→ 第 n 個（從 1 算）要不要留 */
function fieldList(spec) {
  const parts = String(spec || '').split(',');
  if (!parts.length || parts.some((p) => !p)) return null;
  const rs = [];
  for (const p of parts) {
    const m = p.match(/^(\d*)-(\d*)$/);
    if (m) { if (!m[1] && !m[2]) return null; if (m[1] === '0') return null; rs.push([m[1] ? +m[1] : 1, m[2] ? +m[2] : Infinity]); }
    else if (/^\d+$/.test(p) && +p > 0) rs.push([+p, +p]);
    else return null;
  }
  return (n) => rs.some(([a, b]) => n >= a && n <= b);
}

/** 管線後面可以接的程式 */
export const PIPE_PROGS = new Set(['grep', 'egrep', 'fgrep', 'head', 'tail', 'wc', 'sort', 'uniq', 'cut', 'awk', 'mawk', 'tee', 'cat', 'less', 'more', 'tr']);
/** 這幾個自己就是過濾器：單獨用（grep x 檔名）也是這裡處理 */
export const FILTER_PROGS = new Set(['grep', 'egrep', 'fgrep', 'wc', 'sort', 'uniq', 'cut', 'awk', 'mawk', 'tee', 'tr']);

const bytesOf = (t) => new TextEncoder().encode(t).length;
const TRY = (p) => `Try '${p} --help' for more information.`;
/** less 沒有 -R / -r 的時候怎麼顯示控制字元：ESC 是反白的 ESC，其他的是反白的 ^A 這種（退格與 CR 照舊） */
// eslint-disable-next-line no-control-regex
const lessCtl = (t) => t.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, (ch) => (ch === '\x1b' ? '\x1b[7mESC\x1b[27m' : ch === '\b' || ch === '\r' ? ch : `\x1b[7m^${String.fromCharCode(ch.charCodeAt(0) ^ 0x40)}\x1b[27m`));
const optErr = (p, a) => (a.startsWith('--') ? `${p}: unrecognized option '${a}'` : `${p}: invalid option -- '${a.replace(/^-+/, '')[0]}'`);
/** 選項後面該有值卻沒有（cut -f、head -n 放在最後） */
const needArg = (p, a) => (a.startsWith('--') ? `${p}: option '${a}' requires an argument` : `${p}: option requires an argument -- '${a.slice(1)}'`);

/**
 * 管線裡的一段。words 是 shellWords 切好的（第一個是程式名稱）；env.readFile(name) → { lines } 或 { err }；env.writeFile(name, lines, append) → 錯誤訊息或 ''。
 * 回傳 { ok, name, err: [一開始就印的錯誤], run(lines, final) → { lines, err, status, closed }, stream（一行一行處理）, files（要讀的檔案） }。
 * ok 是 false 的（選項不對、沒有這個程式）：這一段沒有執行，後面拿到的是空的
 */
export function pipeFilter(words, env = {}) {
  const prog = words[0], args = words.slice(1);
  const fail = (status, ...err) => ({ ok: false, name: prog, err, stream: true, files: [], run: () => ({ lines: [], err: [], status, closed: false }) });
  const read = (f) => (env.readFile ? env.readFile(f) : { err: 'No such file or directory' });
  const make = (fn, stream, files) => ({ ok: true, name: prog, err: [], stream, files, run: (lines, final) => ({ err: [], status: 0, closed: false, ...fn(lines, final) }) });
  // 讀檔案（有給檔名的話就不讀管線）：檔案讀不到的錯誤訊息照各個程式的寫法
  const input = (files, lines, errOf) => {
    if (!files.length) return { lines, err: [] };
    const out = [], err = [];
    for (const [fi, f] of files.entries()) { const r = read(f); if (r.err) err.push(errOf(f, r.err)); else out.push(...r.lines.map((t) => ({ t, c: 'pre', f, fi }))); }
    return { lines: out, err };
  };
  if (prog === 'cat' || prog === 'less' || prog === 'more') {
    const num = args.includes('-n') || args.includes('--number'), files = args.filter((a) => !a.startsWith('-'));
    const badOpt = prog === 'cat' && args.find((a) => a.startsWith('-') && a !== '-' && !['-n', '--number'].includes(a));
    if (badOpt) return fail(1, optErr('cat', badOpt), TRY('cat'));
    const rawCtl = prog !== 'less' || args.some((a) => /^-[A-Za-z]*[rR]/.test(a) || a === '--RAW-CONTROL-CHARS' || a === '--raw-control-chars');
    return make((lines) => {
      const got = input(files, lines, (f, e) => `${prog}: ${f}: ${e}`);
      // less 沒有 -R：顏色碼不會變成顏色，ESC 印成反白的「ESC」（ls --color=always | less 看到 ESC[01;34m 這種）
      const shown = rawCtl ? got.lines : got.lines.map((l) => ({ ...l, t: lessCtl(l.t) }));
      // cat -n：每一行前面是補到 6 個字寬的行號和一個 tab
      return { lines: num ? shown.map((l, i) => ({ t: `${String(i + 1).padStart(6)}\t${l.t}`, c: l.c })) : shown, err: got.err, status: got.err.length ? 1 : 0 };
    }, true, files);
  }
  if (prog === 'grep' || prog === 'egrep' || prog === 'fgrep') {
    const o = { ext: prog === 'egrep', fixed: prog === 'fgrep', icase: false, invert: false, count: false, num: false, word: false, line: false, only: false, quiet: false, noName: false, withName: false, max: Infinity, after: 0, before: 0, color: 0, group: '--', label: null };
    // 樣式：-e / -f 給的（可以給好幾個）、或是第一個不是選項的字；一個樣式裡有換行的話是好幾個樣式
    const pats = [], warn = [];
    let pat = null, given = false;
    const files = [], USE = 'Usage: grep [OPTION]... PATTERNS [FILE]...', bad = (...m) => fail(2, ...m, USE, TRY('grep'));
    const FLAG = { i: 'icase', y: 'icase', v: 'invert', c: 'count', n: 'num', w: 'word', x: 'line', o: 'only', q: 'quiet', E: 'ext', F: 'fixed', G: 'basic', P: 'perl', s: 'silent', h: 'noName', H: 'withName', l: 'listHit', L: 'listMiss', Z: 'nul', a: 'text', I: 'text', U: 'text', V: 'version', u: 'obsU' };
    const LONG = { '--ignore-case': 'icase', '--invert-match': 'invert', '--count': 'count', '--line-number': 'num', '--word-regexp': 'word', '--line-regexp': 'line', '--only-matching': 'only', '--quiet': 'quiet', '--silent': 'quiet', '--extended-regexp': 'ext', '--fixed-strings': 'fixed', '--basic-regexp': 'basic', '--no-filename': 'noName', '--with-filename': 'withName', '--no-messages': 'silent', '--files-with-matches': 'listHit', '--files-without-match': 'listMiss', '--null': 'nul', '--text': 'text', '--help': 'help', '--version': 'version', '--no-ignore-case': 'noIcase', '--fixed-regexp': 'fixed', '--line-buffered': 'text', '--binary': 'text', '--no-group-separator': 'noGroup', '--unix-byte-offsets': 'obsU', '--perl-regexp': 'perl' };
    const LONG_ARG = { '--regexp': 'e', '--max-count': 'm', '--after-context': 'A', '--before-context': 'B', '--context': 'C', '--file': 'f', '--label': 'label', '--group-separator': 'group' };
    // -l 與 -L 後面的蓋過前面的；-a / -I / -U 只跟二進位檔有關，這裡的檔案都是文字
    // --no-ignore-case 蓋過前面的 -i；--no-group-separator 不印「--」；-u 已經沒有作用了（還是警告一下）
    // -E / -F / -G / -P 選的是哪一種樣式（setmatcher）：前後選了不一樣的就結束（egrep / fgrep 是 grep -E / grep -F 的 script）
    const MATCHER = { ext: 'egrep', fixed: 'fgrep', basic: 'grep', perl: 'perl' };
    let matcher = prog === 'egrep' ? 'egrep' : prog === 'fgrep' ? 'fgrep' : null;
    const flag = (key) => {
      if (MATCHER[key]) { if (matcher && matcher !== MATCHER[key]) return 'grep: conflicting matchers specified'; matcher = MATCHER[key]; }
      else if (key === 'listHit' || key === 'listMiss') o.list = key === 'listHit' ? 'l' : 'L';
      else if (key === 'noIcase') o.icase = false;
      else if (key === 'noGroup') o.group = null;
      else if (key === 'obsU') warn.push('grep: warning: --unix-byte-offsets (-u) is obsolete');
      else if (key !== 'text') o[key] = true;
      return '';
    };
    // 帶值的選項：-e 樣式、-m 次數、-A / -B / -C 行數（值可以緊接在後面：-A2、-m1）
    const setArg = (ch, v) => {
      if (ch === 'e') { pats.push(v); given = true; return ''; }
      // -f 檔案：每一行是一個樣式（空的檔案：什麼都比對不到）；打不開的話馬上結束
      if (ch === 'f') { const r = read(v); if (r.err) return `grep: ${v}: ${r.err}`; pats.push(...r.lines); given = true; return ''; }
      if (ch === 'label') { o.label = v; return ''; }
      if (ch === 'group') { o.group = v; return ''; }
      if (!/^\d+$/.test(v)) return ch === 'm' ? 'grep: invalid max count' : `grep: ${v}: invalid context length argument`;
      if (ch === 'm') o.max = +v;
      if (ch === 'A' || ch === 'C') o.after = +v;
      if (ch === 'B' || ch === 'C') o.before = +v;
      return '';
    };
    for (let k = 0; k < args.length; k++) {
      const a = args[k];
      if (a === '--') { if (!given && pat == null) pat = args[++k] ?? null; files.push(...args.slice(k + 1)); break; }
      // --color 沒有值是 auto；值不分大小寫，認不得的話 grep 印出 --help
      const cm = /^--colou?r(?:=([\s\S]*))?$/.exec(a);
      if (cm) { const w = cm[1] == null ? 2 : colorWhen(cm[1]); if (w == null) o.help = true; else o.color = w; continue; }
      if (a.startsWith('--')) {
        const [name, val] = a.includes('=') ? [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)] : [a, null];
        if (LONG[name] && val == null) { const e = flag(LONG[name]); if (e) return fail(2, ...warn, e); continue; }
        if (LONG_ARG[name]) {
          if (val == null && k + 1 >= args.length) return bad(needArg('grep', name));
          const e = setArg(LONG_ARG[name], val ?? args[++k]);
          if (e) return fail(2, e);
          continue;
        }
        return bad(`grep: unrecognized option '${a}'`);
      }
      if (a.startsWith('-') && a.length > 1) {
        // -NUM 是 --context=NUM
        if (/^-\d+$/.test(a)) { o.after = o.before = +a.slice(1); continue; }
        for (let i = 1; i < a.length; i++) {
          const ch = a[i];
          if ('efmABC'.includes(ch)) {
            const v = a.slice(i + 1) || (k + 1 < args.length ? args[++k] : null);
            if (v == null) return bad(needArg('grep', '-' + ch));
            const e = setArg(ch, v);
            if (e) return fail(2, e);
            break;
          }
          if (!FLAG[ch]) return bad(`grep: invalid option -- '${ch}'`);
          const e = flag(FLAG[ch]);
          if (e) return fail(2, ...warn, e);
        }
        continue;
      }
      if (!given && pat == null) pat = a; else files.push(a);
    }
    // --version、--help 比其他的都先（樣式也不用給），印完就結束、不讀輸入
    if (o.version || o.help) {
      const m = make(() => ({ lines: (o.version ? GREP_VERSION : GREP_HELP).map((t) => ({ t, c: 'pre' })), closed: true }), true, []);
      m.err = warn;
      m.noInput = true;
      return m;
    }
    if (!given && pat == null) return fail(2, ...warn, USE, TRY('grep'));
    o.ext = matcher === 'egrep';
    o.fixed = matcher === 'fgrep';
    o.perl = matcher === 'perl';
    // 第一個字當樣式的話，開頭的「\-」拿掉反斜線（grep '\-x'）；-F 不會
    if (!given && !o.fixed && pat.startsWith('\\-')) pat = pat.slice(1);
    let list = (given ? pats : [pat]).flatMap((p) => String(p).split('\n'));
    // 一個樣式都沒有（-f 空的檔案）：什麼都比對不到 —— grep 把 -v 反過來、用一個空的樣式
    if (!list.length) { o.invert = !o.invert; o.line = o.word = false; list = ['']; }
    // 一定什麼都選不到（-m 0、只有一個空的樣式又是 -v）：grep 不讀輸入、什麼都不印（-c 也不印），結束狀態 1（-L 除外）
    if ((o.max === 0 || (list.length === 1 && list[0] === '' && o.invert && !o.line && !o.word)) && o.list !== 'L') {
      const m = make(() => ({ lines: [], status: 1, closed: true }), true, []);
      m.err = warn;
      m.noInput = true;
      return m;
    }
    const C = grepColors(o.color, env.environ || {}, !!env.tty);
    if (C) warn.push(...C.warn);
    let rx;
    if (o.perl) {
      // -P（ui/term-pcre.js，PCRE2 10.42）：只能一個樣式
      if (list.length > 1) return fail(2, ...warn, 'grep: the -P option only supports a single pattern');
      rx = pcreRegex(list[0], o);
      if (rx.err) return fail(2, ...warn, rx.err);
    } else {
      // 好幾個樣式：任何一個比對到就算（每個各自照 -w / -x）
      const rxs = [];
      for (const p of list) { const r = grepRegex(p, o); if (r.err) return fail(2, ...warn, r.err); rxs.push(r.re); }
      rx = { re: rxs.length === 1 ? rxs[0] : new RegExp(rxs.map((r) => `(?:${r.source})`).join('|'), o.icase ? 'i' : '') };
    }
    const re = rx.re, reG = rx.reG || new RegExp(re.source, re.flags + 'g'), ctx = o.after || o.before;
    const res = make((input0, final0) => {
      const got = input(files, input0, (f, e) => `grep: ${f}: ${e}`), many = (files.length > 1 || o.withName) && !o.noName, out = [];
      const stdinName = o.label ?? '(standard input)';
      // print_line_head：檔名（-Z 的話後面是 NUL 不是分隔字元）、行號；上色的話各自包起來（檔名紫色、行號綠色、分隔字元青色）
      const W = (k, t) => sgrWrap(C, C ? C[k] : '', t);
      const head = (l, sep) => (many ? W('fn', files.length ? l.f : stdinName) + (o.nul ? '' : W('se', sep)) : '') + (o.num ? W('ln', String(l.n)) + W('se', sep) : '');
      // 每個檔案自己算行號、自己算 -m；-c 印每個檔案的數目
      const per = new Map();
      let hits = 0, closed = false, lastShown = -2, lastFile = null, afterLeft = 0;
      const shown = new Set();
      const emit = (l, i, sep) => {
        // -A / -B / -C：不相連的兩段中間印分隔線（「--」；--group-separator 換掉、--no-group-separator 不印；上色的話是青色）。
        // 比對到的那一行用「:」、前後的那幾行用「-」；上色的話比對到的字是粗體紅色（prline）
        if (ctx && lastShown >= 0 && (i !== lastShown + 1 || l.key !== lastFile) && o.group != null) out.push({ t: W('se', o.group), c: 'pre' });
        out.push({ t: head(l, sep) + grepLine(l.t, sep, { c: C, re: reG, invert: o.invert, only: false }).text, c: l.c });
        lastShown = i;
        lastFile = l.key;
        shown.add(i);
      };
      const lines = got.lines.map((l) => {
        const key = l.fi ?? ''; // 第幾個檔名（同一個檔案給兩次也分開算）；讀管線的是 ''
        if (!per.has(key)) per.set(key, { n: 0, hit: 0 });
        const st = per.get(key);
        st.n++;
        return { ...l, n: st.n, key };
      });
      const errs = o.silent ? [] : got.err; // -s：檔案打不開不印，結束狀態照樣是 2
      if (o.list) {
        // -l：有比對到的檔名（每個檔案找到一行就不再往下讀；讀管線的話找到就結束 —— 前面的程式下次寫的時候收到 SIGPIPE）
        // -L：一行都沒比對到的檔名（要讀完才知道）。結束狀態（grep 3.5 之後）：有比對到任何一行是 0
        const hitKeys = new Set(lines.filter((l) => re.test(l.t) !== o.invert).map((l) => l.key));
        const names = files.length ? [...files.entries()].filter(([, f]) => !got.err.some((e) => e.startsWith(`grep: ${f}:`))) : [['', stdinName]];
        const pick = o.list === 'L' && !final0 ? [] : names.filter(([k]) => hitKeys.has(k) === (o.list === 'l')).map(([, f]) => f);
        // -Z：檔名後面是 NUL 不是換行 —— 終端機上看起來全部黏在同一行
        const listed = o.quiet ? [] : o.nul ? (pick.length ? [{ t: pick.map((f) => W('fn', f)).join(''), c: 'pre' }] : []) : pick.map((f) => ({ t: W('fn', f), c: 'pre' }));
        return { lines: listed, err: errs, status: got.err.length && !o.quiet ? 2 : hitKeys.size ? 0 : 1, closed: o.list === 'l' && !files.length && hitKeys.size > 0 };
      }
      for (let i = 0; i < lines.length; i++) {
        const l = lines[i], st = per.get(l.key);
        const hit = re.test(l.t) !== o.invert && st.hit < o.max;
        if (!hit) {
          // 比對到的那一行後面的 -A 行（-m 用完之後也照樣印完）
          if (afterLeft > 0 && !o.count && !o.quiet && !o.only) { emit(l, i, '-'); afterLeft--; }
          if (st.hit >= o.max && afterLeft <= 0 && files.length <= 1) { closed = true; break; }
          continue;
        }
        hits++;
        st.hit++;
        if (o.quiet) { closed = true; break; }
        if (o.count) continue;
        if (o.before && !o.only) for (let j = Math.max(0, i - o.before); j < i; j++) if (!shown.has(j) && lines[j].key === l.key) emit(lines[j], j, '-');
        // -o：比對到的每一段各一行（前面照樣有檔名、行號）；-o -v 選到的是沒有比對到的行，什麼都不印
        if (o.only) for (const p of grepLine(l.t, ':', { c: C, re: reG, invert: o.invert, only: true, head: (sp) => head(l, sp) }).parts) out.push({ t: p, c: l.c });
        else emit(l, i, ':');
        afterLeft = o.after;
        // -m 用完、後面也不用再印：grep 馬上結束（不再讀下一行）
        if (st.hit >= o.max && !o.after && files.length <= 1) { closed = true; break; }
      }
      if (o.count) {
        // -c：兩個以上的檔案（或是 -H）每個一行；檔名與冒號上色、數目不上色
        if (files.length > 1 || o.withName) for (const [k, f] of (files.length ? files : [null]).entries()) { if (f == null || !got.err.some((e) => e.startsWith(`grep: ${f}:`))) out.push({ t: (many ? W('fn', f ?? stdinName) + (o.nul ? '' : W('se', ':')) : '') + (per.get(f == null ? '' : k) || { hit: 0 }).hit, c: 'pre' }); }
        else out.push({ t: String(hits), c: 'pre' });
      }
      return { lines: out, err: errs, status: got.err.length && !o.quiet ? 2 : hits ? 0 : 1, closed };
    }, !o.count && o.list !== 'L', files);
    res.err = warn;
    return res;
  }
  if (prog === 'head' || prog === 'tail') {
    let n = 10, from = false;
    const files = [];
    for (let k = 0; k < args.length; k++) {
      const a = args[k];
      let v = null;
      if ((a === '-n' || a === '--lines') && k + 1 >= args.length) return fail(1, needArg(prog, a), TRY(prog));
      if (a === '-n' || a === '--lines') v = args[++k];
      else if (/^-n.+/.test(a)) v = a.slice(2);
      else if (/^--lines=/.test(a)) v = a.slice(8);
      else if (/^-\d+$/.test(a)) v = a.slice(1);
      else if (prog === 'tail' && (a === '-f' || a === '-F' || a === '--follow')) return fail(1, 'tail: 模擬裡的檔案寫完就不會再變：-f（一直等新的內容）沒有作用');
      else if (a.startsWith('-') && a !== '-') return fail(1, optErr(prog, a), TRY(prog));
      else { files.push(a); continue; }
      if (prog === 'tail' && /^\+\d+$/.test(v)) { from = true; n = +v.slice(1); continue; }
      if (!/^-?\d+$/.test(v)) return fail(1, `${prog}: invalid number of lines: ‘${v}’`);
      n = Math.abs(+v);
    }
    const pick = (lines) => (prog === 'head' ? lines.slice(0, n) : from ? lines.slice(Math.max(0, n - 1)) : n ? lines.slice(-n) : []);
    return make((lines) => {
      if (!files.length) return { lines: pick(lines), closed: prog === 'head' && lines.length >= n };
      const out = [], err = [];
      for (const f of files) {
        const r = read(f);
        if (r.err) { err.push(`${prog}: cannot open '${f}' for reading: ${r.err}`); continue; }
        if (files.length > 1) { if (out.length) out.push({ t: '', c: 'pre' }); out.push({ t: `==> ${f} <==`, c: 'pre' }); }
        out.push(...pick(r.lines.map((t) => ({ t, c: 'pre' }))));
      }
      return { lines: out, err, status: err.length ? 1 : 0 };
    }, prog === 'head', files);
  }
  if (prog === 'wc') {
    const want = { l: false, w: false, m: false, c: false };
    const files = [];
    for (const a of args) {
      const long = { '--lines': 'l', '--words': 'w', '--bytes': 'c', '--chars': 'm' }[a];
      if (long) { want[long] = true; continue; }
      if (/^-[lwcm]+$/.test(a)) { for (const ch of a.slice(1)) want[ch] = true; continue; }
      if (a.startsWith('-') && a !== '-') return fail(1, optErr('wc', a), TRY('wc'));
      files.push(a);
    }
    if (!want.l && !want.w && !want.c && !want.m) { want.l = true; want.w = true; want.c = true; }
    // 印的順序固定是 行、字、字元、位元組（和選項的順序無關）
    // open：最後一行沒有換行（tr '\n' ' ' 的輸出）—— wc -l 數的是換行字元，那一行不算，位元組也少一個
    const count = (text, open = 0) => {
      const n = [];
      if (want.l) n.push(text.length - open);
      if (want.w) n.push(text.reduce((a, t) => a + (t.trim() ? t.trim().split(/\s+/).length : 0), 0));
      if (want.m) n.push(text.reduce((a, t) => a + [...t].length + 1, 0) - open);
      if (want.c) n.push(text.reduce((a, t) => a + bytesOf(t) + 1, 0) - open);
      return n;
    };
    const one = Object.values(want).filter(Boolean).length === 1;
    return make((lines) => {
      // 從管線讀（不是一般的檔案）：每個數字補到 7 個字寬；只要一個數字就不補（GNU wc 的 compute_number_width）
      if (!files.length) { const n = count(lines.map((l) => l.t), lines.filter((l) => l.nonl).length); return { lines: [{ t: one ? String(n[0]) : n.map((x) => String(x).padStart(7)).join(' '), c: 'pre' }] }; }
      const rows = [], err = [];
      let size = 0;
      for (const f of files) {
        const r = read(f);
        if (r.err) { err.push(`wc: ${f}: ${r.err}`); continue; }
        rows.push({ f, n: count(r.lines) });
        size += r.lines.reduce((a, t) => a + bytesOf(t) + 1, 0);
      }
      if (files.length > 1) rows.push({ f: 'total', n: (rows[0] || { n: count([]) }).n.map((_, k) => rows.reduce((a, x) => a + x.n[k], 0)) });
      // 一般的檔案：寬度是所有檔案加起來的大小有幾位數（只有一個檔案、只要一個數字就不補）
      const w = one && files.length === 1 ? 1 : String(size).length;
      return { lines: rows.map((x) => ({ t: x.n.map((v) => String(v).padStart(w)).join(' ') + ' ' + x.f, c: 'pre' })), err, status: err.length ? 1 : 0 };
    }, false, files);
  }
  if (prog === 'sort') {
    let rev = false, num = false, uniq = false, key = 0, sep = null, fold = false, human = false, ver = false;
    const files = [];
    for (let k = 0; k < args.length; k++) {
      const a = args[k];
      if ((a === '-k' || a === '--key' || a === '-t' || a === '--field-separator') && k + 1 >= args.length) return fail(2, needArg('sort', a), TRY('sort'));
      if (a === '-k' || a === '--key') { key = parseInt(args[++k], 10) || 0; continue; }
      if (/^-k\d/.test(a)) { key = parseInt(a.slice(2), 10) || 0; continue; }
      if (/^--key=/.test(a)) { key = parseInt(a.slice(6), 10) || 0; continue; }
      if (a === '-t' || a === '--field-separator') { sep = args[++k] ?? ''; if (sep.length !== 1) return fail(2, sep ? `sort: multi-character tab ‘${sep}’` : 'sort: empty tab'); continue; }
      if (/^-t./.test(a)) { sep = a.slice(2); if (sep.length !== 1) return fail(2, `sort: multi-character tab ‘${sep}’`); continue; }
      const long = { '--reverse': 'r', '--numeric-sort': 'n', '--unique': 'u', '--ignore-case': 'f', '--human-numeric-sort': 'h', '--version-sort': 'V' }[a];
      if (/^-[rnufhV]+$/.test(a) || long) {
        for (const ch of long || a.slice(1)) { if (ch === 'r') rev = true; else if (ch === 'n') num = true; else if (ch === 'h') human = true; else if (ch === 'V') ver = true; else if (ch === 'u') uniq = true; else fold = true; }
        continue;
      }
      if (a.startsWith('-') && a !== '-') return fail(2, optErr('sort', a), TRY('sort'));
      files.push(a);
    }
    const field = (t) => { if (!key) return t; const f = sep != null ? t.split(sep) : t.replace(/^\s+/, '').split(/\s+/); return f.slice(key - 1).join(sep ?? ' '); };
    const H = { K: 1e3, M: 1e6, G: 1e9, T: 1e12 };
    const lead = (t) => { const m = field(t).match(/^\s*(-?\d+(?:\.\d+)?)([KMGT])?/); return m ? +m[1] * (human && m[2] ? H[m[2]] : 1) : 0; };
    // -V：數字的部分照數值比（10.0.0.10 排在 10.0.0.9 後面）
    const vkey = (t) => field(t).split(/(\d+)/).map((x, i) => (i % 2 ? x.padStart(12, '0') : x)).join('');
    const part = (t) => (ver ? vkey(t) : fold ? field(t).toUpperCase() : field(t));
    return make((input0) => {
      const got = input(files, input0, (f, e) => `sort: cannot read: ${f}: ${e}`);
      const out = got.lines.map((l, i) => ({ l, i })).sort((x, y) => {
        let d = 0;
        if (num || human) d = lead(x.l.t) - lead(y.l.t);
        if (!d) { const a = part(x.l.t), b = part(y.l.t); d = a < b ? -1 : a > b ? 1 : 0; }
        // 比的那一部分一樣：GNU sort 再拿整行比一次（last-resort comparison）
        if (!d && !uniq && (key || num || human || fold || ver)) d = x.l.t < y.l.t ? -1 : x.l.t > y.l.t ? 1 : 0;
        return rev ? -d : d || x.i - y.i;
      }).map((x) => x.l);
      const same = (a, b) => (num || human ? lead(a) === lead(b) : part(a) === part(b));
      return { lines: (uniq ? out.filter((l, i) => !i || !same(l.t, out[i - 1].t)) : out).map((l) => ({ t: l.t, c: l.c })), err: got.err, status: got.err.length ? 2 : 0 };
    }, false, files);
  }
  if (prog === 'uniq') {
    let cnt = false, dup = false, only = false, icase = false;
    const files = [];
    for (const a of args) {
      const long = { '--count': 'c', '--repeated': 'd', '--unique': 'u', '--ignore-case': 'i' }[a];
      if (/^-[cdui]+$/.test(a) || long) { for (const ch of long || a.slice(1)) { if (ch === 'c') cnt = true; else if (ch === 'd') dup = true; else if (ch === 'u') only = true; else icase = true; } continue; }
      if (a.startsWith('-') && a !== '-') return fail(1, optErr('uniq', a), TRY('uniq'));
      files.push(a);
    }
    if (files.length > 1) return fail(1, 'uniq: 模擬的 uniq 只讀一個來源（第二個檔名在真的 uniq 是輸出的檔案，請改用 > 檔名）');
    return make((input0) => {
      const got = input(files, input0, (f, e) => `uniq: ${f}: ${e}`);
      // 只合併「相鄰」的重複行（所以通常先 sort）
      const groups = [];
      for (const l of got.lines) {
        const g = groups[groups.length - 1], same = g && (icase ? g.l.t.toLowerCase() === l.t.toLowerCase() : g.l.t === l.t);
        if (same) g.n++; else groups.push({ l, n: 1 });
      }
      const keep = groups.filter((g) => (dup ? g.n > 1 : only ? g.n === 1 : true));
      return { lines: keep.map((g) => ({ t: cnt ? `${String(g.n).padStart(7)} ${g.l.t}` : g.l.t, c: g.l.c })), err: got.err, status: got.err.length ? 1 : 0 };
    }, false, files);
  }
  if (prog === 'tr') {
    const t = trParse(args);
    if (!t.ok) return fail(t.status, ...t.err);
    // --help / --version：不讀標準輸入
    if (t.info) return { ...make(() => ({ lines: t.info.map((x) => ({ t: x, c: 'pre' })) }), true, []), noInput: true };
    return { ...make((lines, final) => ({ lines: trLines(t, lines, final) }), true, []), err: t.warn };
  }
  if (prog === 'cut') {
    let delim = null, list = null, by = '', only = false;
    const files = [];
    for (let k = 0; k < args.length; k++) {
      const a = args[k];
      if ((a === '-d' || a === '--delimiter' || a === '-f' || a === '-c' || a === '-b') && k + 1 >= args.length) return fail(1, needArg('cut', a), TRY('cut'));
      if (a === '-d' || a === '--delimiter') { delim = args[++k]; continue; }
      if (/^-d./.test(a)) { delim = a.slice(2); continue; }
      if (/^--delimiter=/.test(a)) { delim = a.slice(12); continue; }
      const m = a.match(/^-([fcb])(.*)$/);
      if (m) { if (by && by !== m[1]) return fail(1, 'cut: only one list may be specified', TRY('cut')); by = m[1]; list = m[2] || (args[++k] ?? ''); continue; }
      if (a === '-s' || a === '--only-delimited') { only = true; continue; }
      if (a.startsWith('-') && a !== '-') return fail(1, optErr('cut', a), TRY('cut'));
      files.push(a);
    }
    if (!by) return fail(1, 'cut: you must specify a list of bytes, characters, or fields', TRY('cut'));
    if (delim != null && by !== 'f') return fail(1, 'cut: an input delimiter may be specified only when operating on fields', TRY('cut'));
    if (delim != null && delim.length !== 1) return fail(1, 'cut: the delimiter must be a single character', TRY('cut'));
    const sel = fieldList(list);
    if (!sel) return fail(1, list && /(^|,)0/.test(list) ? `cut: ${by === 'f' ? 'fields' : 'byte/character positions'} are numbered from 1` : `cut: invalid ${by === 'f' ? 'field' : 'byte/character position'} value ‘${list}’`, TRY('cut'));
    const d = delim ?? '\t';
    return make((input0) => {
      const got = input(files, input0, (f, e) => `cut: ${f}: ${e}`);
      return {
        lines: got.lines.flatMap((l) => {
          if (by !== 'f') return [{ t: [...l.t].filter((_, i) => sel(i + 1)).join(''), c: l.c }];
          // 沒有分隔字元的行整行照印（-s 就不印）；GNU cut 的預設分隔字元是 tab，不是空白
          if (!l.t.includes(d)) return only ? [] : [{ t: l.t, c: l.c }];
          return [{ t: l.t.split(d).filter((_, i) => sel(i + 1)).join(d), c: l.c }];
        }),
        err: got.err, status: got.err.length ? 1 : 0,
      };
    }, true, files);
  }
  if (prog === 'awk' || prog === 'mawk') {
    let fs = null, text = null;
    const files = [];
    for (let k = 0; k < args.length; k++) {
      const a = args[k];
      if (a === '-F') { fs = args[++k] ?? ''; continue; }
      if (/^-F./.test(a)) { fs = a.slice(2); continue; }
      if (text == null) text = a; else files.push(a);
    }
    if (text == null) return fail(2, "usage: mawk [-F value] [-v var=value] [--] 'program text' [file ...]");
    // 只做最常見的兩種：[/樣式/] { print 欄位, … }、/樣式/（$0、$1…、$NF、NF、NR、"字串"）
    const m = text.match(/^\s*(?:\/((?:\\.|[^/])*)\/\s*)?\{\s*print\s*(.*?)\s*;?\s*\}\s*$/) || text.match(/^\s*\/((?:\\.|[^/])*)\/\s*$/);
    if (!m) return fail(2, `awk: 模擬的 awk 只認得 '{print $1, $3}' 與 '/樣式/ {print $2}' 這兩種寫法（${text}）`);
    let re = null;
    if (m[1] != null) { try { re = new RegExp(m[1]); } catch { return fail(2, 'mawk: line 1: regular expression compile failed (missing operand)', m[1]); } }
    const items = m[2] == null || m[2] === '' ? ['$0'] : m[2].split(/\s*,\s*/);
    const bad = items.find((it) => !/^\$(\d+|NF)$|^"[^"]*"$|^NF$|^NR$/.test(it));
    if (bad) return fail(2, `awk: 模擬的 awk 的 print 只認得 $0、$1…、$NF、NF、NR 與 "字串"（${bad}）`);
    return make((input0) => {
      const got = input(files, input0, (f, e) => `mawk: cannot open ${f} (${e})`);
      const out = [];
      got.lines.forEach((l, i) => {
        if (re && !re.test(l.t)) return;
        // 預設的分隔是連續的空白（前後的空白不算）；-F 一個字元就照那個字元切，比較長就是正規表示式
        const f = fs == null || fs === ' ' ? l.t.trim().split(/[ \t]+/).filter(Boolean) : l.t.split(fs.length === 1 ? fs : new RegExp(fs));
        const val = (it) => (it === 'NF' ? String(f.length) : it === 'NR' ? String(i + 1) : it.startsWith('"') ? it.slice(1, -1) : it === '$NF' ? f[f.length - 1] ?? '' : it === '$0' ? l.t : f[+it.slice(1) - 1] ?? '');
        out.push({ t: items.map(val).join(' '), c: l.c });
      });
      return { lines: out, err: got.err, status: got.err.length ? 2 : 0 };
    }, true, files);
  }
  if (prog === 'tee') {
    const append = args.includes('-a') || args.includes('--append'), files = args.filter((a) => !a.startsWith('-'));
    const badOpt = args.find((a) => a.startsWith('-') && !['-a', '--append'].includes(a));
    if (badOpt) return fail(1, optErr('tee', badOpt), TRY('tee'));
    return make((lines, final) => {
      // 檔案在管線結束時才寫（一行一行寫的結果一樣）
      const err = [];
      if (final) for (const f of files) { const e = env.writeFile ? env.writeFile(f, lines.map((l) => l.t), append) : 'Permission denied'; if (e) err.push(`tee: ${f}: ${e}`); }
      return { lines, err, status: err.length ? 1 : 0 };
    }, true, []);
  }
  return { ...fail(127, `${prog}: command not found`), missing: true };
}

/** 一串過濾器依序執行。upto：只做到第幾個（Ctrl+C 的時候，第一個要讀到結尾的程式和它後面的都還沒輸出） */
export function runChain(chain, lines, final, upto = chain.length) {
  let cur = lines, status = 0, closed = false;
  const err = [];
  for (const f of chain.slice(0, upto)) {
    const r = f.run(cur, final);
    err.push(...r.err);
    cur = r.lines;
    if (r.status != null) status = r.status; // $( ) 收集輸出的那一段沒有自己的結束狀態
    if (r.closed) closed = true;
  }
  return { lines: cur, err, status, closed };
}

// ───────────────────────── 執行中的管線 ─────────────────────────

/** 遊戲的說明（不是程式的輸出）：hint、↳ 開頭、整行包在全形括號裡的 */
export const isNote = (t, c) => c === 'hint' || /^\s*↳/.test(t) || /^（.*）$/.test(String(t).trim());

/**
 * 這一行是不是寫到 stderr 的。prog 是左邊那個程式：
 * 錯誤訊息（「程式: …」、bash: / sudo:、用法、Error:、RTNETLINK answers:）、ssh -v 的 debug1:、traceroute 的標頭、
 * nc（OpenBSD netcat 的 -v 訊息全部在 stderr）、wget（進度與訊息全部在 stderr，只有 -O - 的內容在 stdout）、curl -v 的 * > < 那幾行
 */
export function isErrLine(prog, t, c) {
  const s = String(t ?? '');
  if (/\bstderr\b/.test(c || '')) return true; // 程式自己標了寫到 stderr（ping 的 usage）
  if (/\bstdout\b/.test(c || '') && prog !== 'wget') return false; // 標了寫到 stdout（date --help 的 Usage: 那一行）
  if (prog === 'wget') return !/\bstdout\b/.test(c || ''); // -O - 的內容印的時候標了 stdout
  if (prog === 'nc' || prog === 'netcat' || prog === 'ncat') return true;
  if (prog === 'curl' && /^[*<>{}] |^[*<>]$/.test(s)) return true;
  // curl 的進度表（兩行標頭、數字那一行、-# 的進度條）
  if (prog === 'curl' && (/^ {2}% Total {4}% Received|^ {33}Dload {2}Upload|^#{10,} +\d+\.\d%$/.test(s) || /^ *\d{1,3} +\S+ +\d{1,3} +\S+ +\d{1,3} +\S+ +\S+ +\S+ +(--:--:--|\d+:\d\d:\d\d) /.test(s))) return true;
  if (/^traceroute/.test(prog) && /^traceroute6? to /.test(s)) return true;
  if (/^debug\d: /.test(s)) return true;
  if (c !== 'bad' && c !== 'warn') return false;
  const esc = String(prog || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return (!!esc && new RegExp(`^(?:${esc}6?)(?:\\[\\d+\\])?: `).test(s)) || /^(?:bash|sudo): |^(?:Error:|RTNETLINK answers:|Usage:|usage:|用法：|Try '|Command ")/.test(s);
}

/**
 * bash 的指令串：引號外面的 ;、&&、|| 把一行切成好幾個指令（| 是管線，留在指令裡；2>&1、&> 的 & 不是）。
 * 回傳 null（只有一個指令）或 { parts: [{ text, op（前面的運算子；第一個是 ''）}], bad（bash 抱怨的那個記號）, open（最後是 && / ||：互動的 bash 會出現 > 等你打完） }
 * 最後的 ; 可以有（a; 和 a 一樣）；開頭、連著兩個、;; 是語法錯誤 —— bash 整行一個都不做
 */
export function splitList(line) {
  const s = String(line ?? ''), parts = [];
  let q = '', cur = '', op = '', n = 0;
  for (let k = 0; k < s.length; k++) {
    const ch = s[k];
    if (q) { if (ch === q) q = ''; else if (ch === '\\' && q === '"') { cur += ch + (s[k + 1] ?? ''); k++; continue; } cur += ch; continue; }
    if (ch === '"' || ch === "'") { q = ch; cur += ch; continue; }
    if (ch === '\\') { cur += ch + (s[k + 1] ?? ''); k++; continue; }
    const two = s.slice(k, k + 2), tok = two === '&&' || two === '||' || two === ';;' ? two : ch === ';' ? ';' : '';
    if (!tok) { cur += ch; continue; }
    parts.push({ text: cur.trim(), op });
    cur = ''; op = tok; n++; k += tok.length - 1;
  }
  parts.push({ text: cur.trim(), op });
  if (!n) return null;
  let bad = '';
  for (let k = 0; k < parts.length && !bad; k++) {
    if (parts[k].op === ';;') bad = ';;';
    else if (!parts[k].text && k < parts.length - 1) bad = parts[k + 1].op;
  }
  const last = parts[parts.length - 1], open = !bad && !last.text && last.op !== ';';
  if (!last.text) parts.pop();
  return { parts, bad, open };
}

const SLEEP_TRY = "Try 'sleep --help' for more information.";
const SLEEP_HELP = ['Usage: sleep NUMBER[SUFFIX]...', '  or:  sleep OPTION', "Pause for NUMBER seconds.  SUFFIX may be 's' for seconds (the default),",
  "'m' for minutes, 'h' for hours or 'd' for days.  NUMBER need not be an", 'integer.  Given two or more arguments, pause for the amount of time',
  'specified by the sum of their values.', '', '      --help        display this help and exit', '      --version     output version information and exit', '',
  'GNU coreutils online help: <https://www.gnu.org/software/coreutils/>', 'Report any translation bugs to <https://translationproject.org/team/>', 'Full documentation <https://www.gnu.org/software/coreutils/sleep>',
  "or available locally via: info '(coreutils) sleep invocation'"];
const SLEEP_VERSION = ['sleep (GNU coreutils) 9.4', 'Copyright (C) 2023 Free Software Foundation, Inc.', 'License GPLv3+: GNU GPL version 3 or later <https://gnu.org/licenses/gpl.html>.',
  'This is free software: you are free to change and redistribute it.', 'There is NO WARRANTY, to the extent permitted by law.', '', 'Written by Jim Meyering and Paul Eggert.'];
/**
 * coreutils 9.4 的 sleep（bash 之後的參數）：每個參數是秒數（可以有小數、1e3、inf），後面可以接 s / m / h / d，好幾個加起來。
 * 回傳 { secs }、{ err: [每個錯的參數一行…, Try …]（結束狀態 1） } 或 { text }（--help / --version）。選項在哪裡都會被 getopt 認出來（-1 是不認得的選項）
 */
export function parseSleep(args) {
  const ops = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') { ops.push(...args.slice(i + 1)); break; }
    if (a === '--help') return { text: SLEEP_HELP };
    if (a === '--version') return { text: SLEEP_VERSION };
    if (/^--./.test(a)) return { err: [`sleep: unrecognized option '${a}'`, SLEEP_TRY] };
    if (/^-./.test(a)) return { err: [`sleep: invalid option -- '${a[1]}'`, SLEEP_TRY] };
    ops.push(a);
  }
  if (!ops.length) return { err: ['sleep: missing operand', SLEEP_TRY] };
  const mult = { '': 1, s: 1, m: 60, h: 3600, d: 86400 }, bad = [];
  let secs = 0;
  for (const a of ops) {
    const m = /^(.*?)([smhd]?)$/.exec(a), num = m[1];
    const v = /^\+?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(num) ? parseFloat(num) : /^\+?inf(inity)?$/i.test(num) ? Infinity : NaN;
    if (Number.isNaN(v)) bad.push(`sleep: invalid time interval ‘${a}’`);
    else secs += v * mult[m[2]];
  }
  return bad.length ? { err: [...bad, SLEEP_TRY] } : { secs };
}

/**
 * 從程式失敗時印的那一行看出結束狀態（`$?`）：照每個程式的慣例 —— curl: (7) 是 7、command not found 是 127、bash 的語法錯誤 2、
 * ssh 連不上 / 驗證失敗 255、ping 的錯誤 2、wget 連不上 4、HTTP 錯誤 8、dig 問不到 9、選項打錯 1；其他「程式名稱: …」的錯誤是 1。看不出來是 null
 */
export function exitOf(prog, t, c) {
  const s = String(t ?? '');
  let m;
  if ((m = /^curl: \((\d+)\)/.exec(s))) return +m[1];
  if (/: command not found/.test(s) && (c === 'warn' || c === 'bad')) return 127;
  if (/^bash: syntax error/.test(s)) return 2;
  if (prog === 'ssh' && /^(?:ssh: |Host key verification failed\.|kex_exchange_identification: |Connection (?:closed|reset) by |\S+: Permission denied \()/.test(s)) return 255;
  if ((prog === 'ping' || prog === 'ping6') && /^ping6?: /.test(s)) return 2;
  if (prog === 'wget' && /ERROR \d{3}/.test(s)) return 8;
  if (prog === 'wget' && /^wget: unable to resolve|failed: |^Giving up/.test(s)) return 4;
  if (prog === 'dig' && /no servers could be reached/.test(s)) return 9;
  if (prog === 'dig' && /^Invalid option: /.test(s)) return 1;
  if ((prog === 'nslookup' || prog === 'host') && /^\*\* server can't find|no servers could be reached|not found: \d/.test(s)) return 1;
  if ((prog === 'nc' || prog === 'netcat' || prog === 'ncat') && /^nc: |failed: /.test(s)) return 1;
  if (c !== 'bad' && c !== 'warn') return null;
  if (/^RTNETLINK answers: /.test(s)) return 2;
  const esc = String(prog || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return (esc && new RegExp(`^(?:${esc}6?)(?:\\[\\d+\\])?: `).test(s)) || /^(?:bash|sudo): |^(?:Error:|Usage:|usage:|用法：)/.test(s) ? 1 : null;
}

/** 一個指令結束了：記下結束狀態（`$?`）；intr：被 Ctrl+C 殺掉的（指令串後面的不做） */
export function setExit(app, id, code, intr, sig) {
  (app.jobExit ||= {})[id] = { code, intr: !!intr, sig: !!sig };
  (app.lastStatus ||= {})[id] = code;
}

/** 這台電腦現在接著的管線（還沒結束的） */
export const pipeOf = (app, id) => { const p = (app.termPipe || {})[id]; return p && !p.done ? p : null; };

/**
 * 開一條新的管線（上一條還沒結束的話先中斷）。o：{ prog, chain, err: 'tty' | 'null' | 'out' | { write(lines) }, out: { write(lines, kind) } | null（上畫面）, outNull（> /dev/null） }
 */
export function pipeNew(app, id, o) {
  pipeAbort(app, id, true);
  const p = { id, prog: o.prog, chain: o.chain, err: o.err || 'tty', out: o.out || null, outNull: !!o.outNull, buf: [], errBuf: [], hints: [], hintShown: 0, shown: 0, errSeen: new Set(), done: false, capturing: false, closed: false, status: null };
  (app.termPipe ||= {})[id] = p;
  return p;
}

/** 管線左邊的程式印了一行：說明另外放、stderr 照它的去處、其他的進緩衝區 */
export function pipeTake(p, t, c, direct) {
  const s = String(t ?? '');
  if (isNote(s, c)) { p.hints.push({ t: s, c: c || 'hint' }); return; }
  if (p.err !== 'out' && isErrLine(p.prog, s, c)) {
    if (p.err === 'null') return;
    if (p.err === 'tty') { direct(s, c); return; }
    p.errBuf.push(s);
    return;
  }
  // 行尾的「（R2）」是遊戲標的設備名稱，不是程式的輸出：進管線、存成檔案的時候拿掉；最後沒有換行（echo -n）的記成 nonl
  const open = /\bnonl\b/.test(c || ''), c1 = open ? String(c).replace(/\s*\bnonl\b/, '').trim() : c, xs = s.split('\n');
  xs.forEach((x, k) => p.buf.push({ t: x.replace(/\s*（[^（）]*）\s*$/, ''), c: c1, ...(open && k === xs.length - 1 ? { nonl: true } : {}) }));
}

/** 終端機的紀錄留這麼多行，更舊的捨棄（真的終端機的捲動緩衝區也有上限） */
export const LOG_MAX = 3000;
/**
 * 終端機的紀錄加一行。上一行的輸出沒有換行（class 有 nonl：tr '\n' ' '、echo -n、curl -w '%{http_code}'）：接在它後面 ——
 * 真的終端機上，下一個輸出（或下一個提示字元）就從那一行的尾巴開始
 */
export function logPush(logs, t, c) {
  const last = logs[logs.length - 1];
  if (last && /\bnonl\b/.test(last.c || '')) { last.t = String(last.t ?? '') + String(t ?? ''); last.c = c; }
  else logs.push({ t, c });
  if (logs.length > LOG_MAX) logs.splice(0, logs.length - LOG_MAX + 500);
}
/** 管線裡的一行（nonl 是屬性）印到畫面上（nonl 變成 class） */
const shownClass = (l) => (l.nonl ? `${l.c || ''} nonl`.trim() : l.c);
const termOf = (app, id) => (t, c) => { const l = app.termLog && app.termLog[id]; if (l) logPush(l, t, c); };

/** 新的說明印出來（同一句只印一次） */
const showHints = (p, direct) => {
  const seen = new Set(p.hints.slice(0, p.hintShown).map((h) => h.t));
  for (const h of p.hints.slice(p.hintShown)) if (!seen.has(h.t)) { seen.add(h.t); direct(h.t, h.c); }
  p.hintShown = p.hints.length;
};

/**
 * 把緩衝區送過整條管線。final：左邊的程式結束了（讀到結尾）。一行一行處理的管線不用等結尾，新的輸出馬上印；
 * kind 是 > 檔名時存進去的檔案種類（ssh 抓回來的 running-config 是 'config'）。回傳 runChain 的結果
 */
export function pipeFlush(app, id, final, kind = 'other') {
  const p = pipeOf(app, id);
  if (!p) return null;
  const direct = termOf(app, id), stream = p.chain.every((f) => f.stream);
  let res = null;
  if (final || stream) {
    res = runChain(p.chain, p.buf, final);
    for (const e of res.err) if (!p.errSeen.has(e)) { p.errSeen.add(e); direct(e, 'bad'); }
    if (!p.out && !p.outNull) { for (const l of res.lines.slice(p.shown)) direct(l.t, shownClass(l)); p.shown = res.lines.length; }
    p.closed = res.closed;
  }
  if (final) {
    if (p.out) p.out.write(res.lines.map((l) => l.t), kind);
    if (p.err && typeof p.err === 'object') p.err.write(p.errBuf);
    p.done = true;
    p.status = res.status;
    if (app.termPipe[id] === p) delete app.termPipe[id];
    // 管線的結束狀態是最後一個程式的（只有 > 檔名、沒有管線的話是那個指令自己的，由終端機判斷）
    if (p.chain.some((f) => !f.collect)) setExit(app, id, p.status);
  }
  showHints(p, direct);
  return res;
}

/**
 * 中斷整條管線（Ctrl+C、開始下一個指令）：一行一行處理的那幾段已經印出來的就留著；第一個要讀到結尾的程式（sort、tail、wc…）和它後面的
 * 什麼都還沒印就被中斷了。quiet：不印說明。回傳那個沒機會輸出的程式名稱（沒有的話是空字串）
 */
export function pipeAbort(app, id, quiet) {
  const p = pipeOf(app, id);
  if (!p) return '';
  const direct = termOf(app, id), k = p.chain.findIndex((f) => !f.stream), upto = k < 0 ? p.chain.length : k;
  const res = runChain(p.chain, p.buf, true, upto);
  if (k < 0 && p.out) p.out.write(res.lines.map((l) => l.t), 'other');
  if (k < 0 && !p.out && !p.outNull) for (const l of res.lines.slice(p.shown)) direct(l.t, l.c);
  p.done = true;
  p.status = 130;
  if (app.termPipe[id] === p) delete app.termPipe[id];
  if (!quiet) showHints(p, direct);
  return k < 0 ? '' : p.chain[k].name;
}
