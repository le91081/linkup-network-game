// GNU grep 3.11（Ubuntu 24.04）的顏色、--help 與 --version：照 grep.c 的 GREP_COLORS / parse_grep_colors、pr_sgr_start / pr_sgr_end、
// print_line_head / print_line_middle / print_line_tail / prline，與 gnulib 的 colorize-posix.c（should_colorize）。管線裡的 grep 本身在 ui/term-pipe.js
import { DATE_VERSION } from './term-date.js';

/** usage (EXIT_SUCCESS)：getprogname() 是 grep；最後是 gnulib 的 emit_bug_reporting_address（configure.ac 的 AC_INIT 沒有給網址，首頁用 PACKAGE 組出來） */
export const GREP_HELP = [
  'Usage: grep [OPTION]... PATTERNS [FILE]...',
  'Search for PATTERNS in each FILE.',
  "Example: grep -i 'hello world' menu.h main.c",
  'PATTERNS can contain multiple patterns separated by newlines.',
  '',
  'Pattern selection and interpretation:',
  '  -E, --extended-regexp     PATTERNS are extended regular expressions',
  '  -F, --fixed-strings       PATTERNS are strings',
  '  -G, --basic-regexp        PATTERNS are basic regular expressions',
  '  -P, --perl-regexp         PATTERNS are Perl regular expressions',
  '  -e, --regexp=PATTERNS     use PATTERNS for matching',
  '  -f, --file=FILE           take PATTERNS from FILE',
  '  -i, --ignore-case         ignore case distinctions in patterns and data',
  '      --no-ignore-case      do not ignore case distinctions (default)',
  '  -w, --word-regexp         match only whole words',
  '  -x, --line-regexp         match only whole lines',
  '  -z, --null-data           a data line ends in 0 byte, not newline',
  '',
  'Miscellaneous:',
  '  -s, --no-messages         suppress error messages',
  '  -v, --invert-match        select non-matching lines',
  '  -V, --version             display version information and exit',
  '      --help                display this help text and exit',
  '',
  'Output control:',
  '  -m, --max-count=NUM       stop after NUM selected lines',
  '  -b, --byte-offset         print the byte offset with output lines',
  '  -n, --line-number         print line number with output lines',
  '      --line-buffered       flush output on every line',
  '  -H, --with-filename       print file name with output lines',
  '  -h, --no-filename         suppress the file name prefix on output',
  '      --label=LABEL         use LABEL as the standard input file name prefix',
  '  -o, --only-matching       show only nonempty parts of lines that match',
  '  -q, --quiet, --silent     suppress all normal output',
  '      --binary-files=TYPE   assume that binary files are TYPE;',
  "                            TYPE is 'binary', 'text', or 'without-match'",
  '  -a, --text                equivalent to --binary-files=text',
  '  -I                        equivalent to --binary-files=without-match',
  '  -d, --directories=ACTION  how to handle directories;',
  "                            ACTION is 'read', 'recurse', or 'skip'",
  '  -D, --devices=ACTION      how to handle devices, FIFOs and sockets;',
  "                            ACTION is 'read' or 'skip'",
  '  -r, --recursive           like --directories=recurse',
  '  -R, --dereference-recursive  likewise, but follow all symlinks',
  '      --include=GLOB        search only files that match GLOB (a file pattern)',
  '      --exclude=GLOB        skip files that match GLOB',
  '      --exclude-from=FILE   skip files that match any file pattern from FILE',
  '      --exclude-dir=GLOB    skip directories that match GLOB',
  '  -L, --files-without-match  print only names of FILEs with no selected lines',
  '  -l, --files-with-matches  print only names of FILEs with selected lines',
  '  -c, --count               print only a count of selected lines per FILE',
  '  -T, --initial-tab         make tabs line up (if needed)',
  '  -Z, --null                print 0 byte after FILE name',
  '',
  'Context control:',
  '  -B, --before-context=NUM  print NUM lines of leading context',
  '  -A, --after-context=NUM   print NUM lines of trailing context',
  '  -C, --context=NUM         print NUM lines of output context',
  '  -NUM                      same as --context=NUM',
  '      --group-separator=SEP  print SEP on line between matches with context',
  '      --no-group-separator  do not print separator for matches with context',
  '      --color[=WHEN],',
  '      --colour[=WHEN]       use markers to highlight the matching strings;',
  "                            WHEN is 'always', 'never', or 'auto'",
  '  -U, --binary              do not strip CR characters at EOL (MSDOS/Windows)',
  '',
  "When FILE is '-', read standard input.  With no FILE, read '.' if",
  "recursive, '-' otherwise.  With fewer than two FILEs, assume -h.",
  'Exit status is 0 if any line is selected, 1 otherwise;',
  'if any error occurs and -q is not given, the exit status is 2.',
  '',
  'Report bugs to: bug-grep@gnu.org',
  'GNU grep home page: <https://www.gnu.org/software/grep/>',
  'General help using GNU software: <https://www.gnu.org/gethelp/>',
];

/** grep -V：version_etc 沒有給作者（作者那兩行 grep 自己印），Debian 用 PCRE2 編譯（Pprint_version；noble 的 libpcre2 是 10.42） */
export const GREP_VERSION = ['grep (GNU grep) 3.11', ...DATE_VERSION.slice(1, 6), 'Written by Mike Haertel and others; see', '<https://git.savannah.gnu.org/cgit/grep.git/tree/AUTHORS>.', '', 'grep -P uses PCRE2 10.42 2022-12-11'];

/** --color 的值（c_strcasecmp：不分大小寫）：1 always、0 never、2 auto；認不得的是 null（grep 會印 --help） */
export function colorWhen(v) {
  const s = String(v).toLowerCase();
  if (s === 'always' || s === 'yes' || s === 'force') return 1;
  if (s === 'never' || s === 'no' || s === 'none') return 0;
  if (s === 'auto' || s === 'tty' || s === 'if-tty') return 2;
  return null;
}

// GREP_COLORS 認得的名稱（color_dict）：mt 同時設 ms 與 mc、rv 讓 -v 的時候 sl / cx 對調、ne 不要在 SGR 後面加 \e[K
const CAPS = {
  mt: { v: 'ms', f: (c, src) => { c.mc = c.ms; src.mc = src.ms; } }, ms: { v: 'ms' }, mc: { v: 'mc' }, fn: { v: 'fn' }, ln: { v: 'ln' }, bn: { v: 'bn' }, se: { v: 'se' },
  sl: { v: 'sl' }, cx: { v: 'cx' }, rv: { f: (c) => { c.rv = true; } }, ne: { f: (c) => { c.ne = true; } },
};

/**
 * 要不要上色、用什麼顏色（grep 的 main）：when 是 colorWhen 的值（沒給 --color 是 0）。auto 要輸出是終端機（不是 /dev/null、也不是管線或檔案）
 * 而且 TERM 有設定、不是 dumb（should_colorize）。上色的話先看舊的 GREP_COLOR（整串只有數字與 ; 才算），再看 GREP_COLORS（parse_grep_colors：
 * 認不得的名稱略過；遇到不合格式的字就停，前面讀到的算數）；GREP_COLOR 還有作用的話警告。回傳 null（不上色）或顏色的設定（warn：要印的警告）
 */
export function grepColors(when, env = {}, tty = false) {
  let on = when || 0;
  if (on === 2) on = tty && env.TERM != null && env.TERM !== 'dumb' ? 1 : 0;
  if (!on) return null;
  const c = { ms: '01;31', mc: '01;31', fn: '35', ln: '32', bn: '32', se: '36', sl: '', cx: '', rv: false, ne: false, warn: [] };
  const user = env.GREP_COLOR, src = { ms: false, mc: false };
  if (user != null && /^[;0-9]+$/.test(user)) { c.ms = c.mc = user; src.ms = src.mc = true; }
  const p = env.GREP_COLORS;
  if (p != null && p !== '') {
    let i = 0, name = '', val = null;
    for (;;) {
      const ch = p[i];
      if (ch === ':' || ch === undefined) {
        const cap = Object.hasOwn(CAPS, name) ? CAPS[name] : null;
        if (cap && cap.v && val != null) { c[cap.v] = val; if (cap.v in src) src[cap.v] = false; }
        if (cap && cap.f) cap.f(c, src);
        if (ch === undefined) break;
        i++; name = ''; val = null;
      } else if (ch === '=') {
        if (name === '' || val != null) break;
        i++; val = '';
      } else if (val == null) { name += ch; i++; }
      else if (ch === ';' || (ch >= '0' && ch <= '9')) { val += ch; i++; }
      else break;
    }
  }
  if (src.ms || src.mc) c.warn.push(`grep: warning: GREP_COLOR='${user}' is deprecated; use GREP_COLORS='mt=${user}'`);
  return c;
}

/** pr_sgr_start / pr_sgr_end：顏色是空的就什麼都不印；c 是 null（不上色）也是 */
export const sgrStart = (c, s) => (c && s ? `\x1b[${s}m${c.ne ? '' : '\x1b[K'}` : '');
export const sgrEnd = (c, s) => (c && s ? (c.ne ? '\x1b[m' : '\x1b[m\x1b[K') : '');
export const sgrWrap = (c, s, t) => sgrStart(c, s) + t + sgrEnd(c, s);

/**
 * prline 去掉行首（檔名、行號：print_line_head）的部分。t：那一行（不含換行）；sep：':' 選到的、'-' 前後文的那幾行。
 * o：{ c: grepColors 的結果, re: 有 g 旗標的 RegExp, invert, only（-o）, head(sep)：-o 每一段前面的檔名與行號 }。
 * 回傳 { text }，-o 的話是 { parts: [每一段] }（-o -v 選到的行沒有比對到的字，什麼都不印）
 */
export function grepLine(t, sep, o) {
  const { c, re, invert, only } = o;
  const matching = (sep === ':') !== !!invert;
  let lineC = '', matchC = '';
  if (c) { lineC = (sep === ':') !== (!!invert && c.rv) ? c.sl : c.cx; matchC = sep === ':' ? c.ms : c.mc; }
  let out = '', beg = 0;
  const parts = [];
  if ((only && matching) || (c && (lineC || matchC))) {
    if (matching && (only || matchC)) {
      // print_line_middle：一段一段找；空的比對（grep --color 'x*'）往前一個字，那些字等後面有真的比對到的才一起印
      let cur = 0, mid = -1;
      while (cur < t.length) {
        re.lastIndex = cur;
        const m = re.exec(t);
        if (!m) break;
        const b = m.index;
        let size = m[0].length;
        if (size === 0) { size = 1; if (mid < 0) mid = cur; }
        else if (only) parts.push(o.head(invert ? '-' : ':') + sgrWrap(c, matchC, m[0]));
        else {
          out += sgrStart(c, lineC);
          if (mid >= 0) { cur = mid; mid = -1; }
          out += t.slice(cur, b) + sgrWrap(c, matchC, m[0]);
        }
        cur = b + size;
      }
      beg = only ? t.length : mid >= 0 ? mid : cur;
    }
    if (!only && lineC) {
      // print_line_tail：行尾的 \r 不上色
      const tail = t.length - (t.length > beg && t.endsWith('\r') ? 1 : 0) - beg;
      if (tail > 0) { out += sgrWrap(c, lineC, t.slice(beg, beg + tail)); beg += tail; }
    }
  }
  if (only) return { parts };
  return { text: out + t.slice(beg) };
}
