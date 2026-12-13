/**
 * 顏色（coreutils 9.4）：dircolors.c（產生 LS_COLORS）與 ls.c 讀 LS_COLORS 的部分（parse_ls_color、get_funky_string、get_color_indicator、
 * known_term_type）。純函式：環境變數、檔案內容由呼叫的地方給。
 */
import { fnmatch, quote, quotearg } from './term-ls.js';
import { ANCILLARY } from './term-text.js';

/** 內建的資料庫：dircolors.hin 經過 dcgen（空行拿掉、連續的空白與 tab 換成一個空白，註解留著；dircolors -p 照這樣印） */
export const DIRCOLORS_DB = [
  '# Configuration file for dircolors, a utility to help you set the', '# LS_COLORS environment variable used by GNU ls with the --color option.',
  '# Copyright (C) 1996-2023 Free Software Foundation, Inc.', '# Copying and distribution of this file, with or without modification,',
  '# are permitted provided the copyright notice and this notice are preserved.', '#', '# The keywords COLOR, OPTIONS, and EIGHTBIT (honored by the',
  '# slackware version of dircolors) are recognized but ignored.', '# Global config options can be specified before TERM or COLORTERM entries',
  '# ===================================================================', '# Terminal filters',
  '# ===================================================================', '# Below are TERM or COLORTERM entries, which can be glob patterns, which',
  '# restrict following config to systems with matching environment variables.', 'COLORTERM ?*', 'TERM Eterm', 'TERM ansi', 'TERM *color*',
  'TERM con[0-9]*x[0-9]*', 'TERM cons25', 'TERM console', 'TERM cygwin', 'TERM *direct*', 'TERM dtterm', 'TERM gnome', 'TERM hurd', 'TERM jfbterm',
  'TERM konsole', 'TERM kterm', 'TERM linux', 'TERM linux-c', 'TERM mlterm', 'TERM putty', 'TERM rxvt*', 'TERM screen*', 'TERM st', 'TERM terminator',
  'TERM tmux*', 'TERM vt100', 'TERM xterm*', '# ===================================================================', '# Basic file attributes',
  '# ===================================================================', '# Below are the color init strings for the basic file types.',
  '# One can use codes for 256 or more colors supported by modern terminals.', '# The default color codes use the capabilities of an 8 color terminal',
  '# with some additional attributes as per the following codes:', '# Attribute codes:', '# 00=none 01=bold 04=underscore 05=blink 07=reverse 08=concealed',
  '# Text color codes:', '# 30=black 31=red 32=green 33=yellow 34=blue 35=magenta 36=cyan 37=white', '# Background color codes:',
  '# 40=black 41=red 42=green 43=yellow 44=blue 45=magenta 46=cyan 47=white', '#NORMAL 00 # no color code at all',
  '#FILE 00 # regular file: use no color at all', 'RESET 0 # reset to "normal" color', 'DIR 01;34 # directory',
  'LINK 01;36 # symbolic link. (If you set this to \'target\' instead of a', ' # numerical value, the color is as for the file pointed to.)',
  'MULTIHARDLINK 00 # regular file with more than one link', 'FIFO 40;33 # pipe', 'SOCK 01;35 # socket', 'DOOR 01;35 # door',
  'BLK 40;33;01 # block device driver', 'CHR 40;33;01 # character device driver', 'ORPHAN 40;31;01 # symlink to nonexistent file, or non-stat\'able file ...',
  'MISSING 00 # ... and the files they point to', 'SETUID 37;41 # file that is setuid (u+s)', 'SETGID 30;43 # file that is setgid (g+s)',
  'CAPABILITY 00 # file with capability (very expensive to lookup)', 'STICKY_OTHER_WRITABLE 30;42 # dir that is sticky and other-writable (+t,o+w)',
  'OTHER_WRITABLE 34;42 # dir that is other-writable (o+w) and not sticky', 'STICKY 37;44 # dir with the sticky bit set (+t) and not other-writable',
  '# This is for files with execute permission:', 'EXEC 01;32', '# ===================================================================',
  '# File extension attributes', '# ===================================================================',
  '# List any file extensions like \'.gz\' or \'.tar\' that you would like ls', '# to color below. Put the suffix, a space, and the color init string.',
  '# (and any comments you want to add after a \'#\').', '# Suffixes are matched case insensitively, but if you define different',
  '# init strings for separate cases, those will be honored.', '#', '# If you use DOS-style suffixes, you may want to uncomment the following:',
  '#.cmd 01;32 # executables (bright green)', '#.exe 01;32', '#.com 01;32', '#.btm 01;32', '#.bat 01;32',
  '# Or if you want to color scripts even if they do not have the', '# executable bit actually set.', '#.sh 01;32', '#.csh 01;32',
  '# archives or compressed (bright red)', '.tar 01;31', '.tgz 01;31', '.arc 01;31', '.arj 01;31', '.taz 01;31', '.lha 01;31', '.lz4 01;31', '.lzh 01;31',
  '.lzma 01;31', '.tlz 01;31', '.txz 01;31', '.tzo 01;31', '.t7z 01;31', '.zip 01;31', '.z 01;31', '.dz 01;31', '.gz 01;31', '.lrz 01;31', '.lz 01;31',
  '.lzo 01;31', '.xz 01;31', '.zst 01;31', '.tzst 01;31', '.bz2 01;31', '.bz 01;31', '.tbz 01;31', '.tbz2 01;31', '.tz 01;31', '.deb 01;31', '.rpm 01;31',
  '.jar 01;31', '.war 01;31', '.ear 01;31', '.sar 01;31', '.rar 01;31', '.alz 01;31', '.ace 01;31', '.zoo 01;31', '.cpio 01;31', '.7z 01;31', '.rz 01;31',
  '.cab 01;31', '.wim 01;31', '.swm 01;31', '.dwm 01;31', '.esd 01;31', '# image formats', '.avif 01;35', '.jpg 01;35', '.jpeg 01;35', '.mjpg 01;35',
  '.mjpeg 01;35', '.gif 01;35', '.bmp 01;35', '.pbm 01;35', '.pgm 01;35', '.ppm 01;35', '.tga 01;35', '.xbm 01;35', '.xpm 01;35', '.tif 01;35', '.tiff 01;35',
  '.png 01;35', '.svg 01;35', '.svgz 01;35', '.mng 01;35', '.pcx 01;35', '.mov 01;35', '.mpg 01;35', '.mpeg 01;35', '.m2v 01;35', '.mkv 01;35', '.webm 01;35',
  '.webp 01;35', '.ogm 01;35', '.mp4 01;35', '.m4v 01;35', '.mp4v 01;35', '.vob 01;35', '.qt 01;35', '.nuv 01;35', '.wmv 01;35', '.asf 01;35', '.rm 01;35',
  '.rmvb 01;35', '.flc 01;35', '.avi 01;35', '.fli 01;35', '.flv 01;35', '.gl 01;35', '.dl 01;35', '.xcf 01;35', '.xwd 01;35', '.yuv 01;35', '.cgm 01;35',
  '.emf 01;35', '# https://wiki.xiph.org/MIME_Types_and_File_Extensions', '.ogv 01;35', '.ogx 01;35', '# audio formats', '.aac 00;36', '.au 00;36',
  '.flac 00;36', '.m4a 00;36', '.mid 00;36', '.midi 00;36', '.mka 00;36', '.mp3 00;36', '.mpc 00;36', '.ogg 00;36', '.ra 00;36', '.wav 00;36',
  '# https://wiki.xiph.org/MIME_Types_and_File_Extensions', '.oga 00;36', '.opus 00;36', '.spx 00;36', '.xspf 00;36', '# backup files', '*~ 00;90', '*# 00;90',
  '.bak 00;90', '.crdownload 00;90', '.dpkg-dist 00;90', '.dpkg-new 00;90', '.dpkg-old 00;90', '.dpkg-tmp 00;90', '.old 00;90', '.orig 00;90', '.part 00;90',
  '.rej 00;90', '.rpmnew 00;90', '.rpmorig 00;90', '.rpmsave 00;90', '.swp 00;90', '.tmp 00;90', '.ucf-dist 00;90', '.ucf-new 00;90', '.ucf-old 00;90', '#',
  '# Subsequent TERM or COLORTERM entries, can be used to add / override', '# config specific to those matching environment variables.',
];

const SLACK = ['NORMAL', 'NORM', 'FILE', 'RESET', 'DIR', 'LNK', 'LINK', 'SYMLINK', 'ORPHAN', 'MISSING', 'FIFO', 'PIPE', 'SOCK', 'BLK', 'BLOCK',
  'CHR', 'CHAR', 'DOOR', 'EXEC', 'LEFT', 'LEFTCODE', 'RIGHT', 'RIGHTCODE', 'END', 'ENDCODE', 'SUID', 'SETUID', 'SGID', 'SETGID', 'STICKY',
  'OTHER_WRITABLE', 'OWR', 'STICKY_OTHER_WRITABLE', 'OWT', 'CAPABILITY', 'MULTIHARDLINK', 'CLRTOEOL'];
const LSC = ['no', 'no', 'fi', 'rs', 'di', 'ln', 'ln', 'ln', 'or', 'mi', 'pi', 'pi', 'so', 'bd', 'bd', 'cd', 'cd', 'do', 'ex', 'lc', 'lc', 'rc', 'rc', 'ec', 'ec',
  'su', 'su', 'sg', 'sg', 'st', 'ow', 'ow', 'tw', 'tw', 'ca', 'mh', 'cl'];

const isSpace = (ch) => ch === ' ' || (ch >= '\t' && ch <= '\r');
/** dircolors.c 的 parse_line：{ k: 關鍵字, a: 值 }（空行、# 開頭的是 { k: null }） */
function parseLine(line) {
  const s = String(line);
  let p = 0;
  while (p < s.length && isSpace(s[p])) p++;
  if (p >= s.length || s[p] === '#') return { k: null, a: null };
  const k0 = p;
  while (p < s.length && !isSpace(s[p])) p++;
  const k = s.slice(k0, p);
  if (p >= s.length) return { k, a: null };
  do p++; while (p < s.length && isSpace(s[p]));
  if (p >= s.length || s[p] === '#') return { k, a: null };
  const a0 = p;
  while (p < s.length && s[p] !== '#') p++;
  p--;
  while (isSpace(s[p])) p--;
  return { k, a: s.slice(a0, p + 1) };
}

/** append_quoted：輸出 shell 的寫法時 ' 換成 '\''、沒有跳脫的 : = 前面加 \ */
function appendQuoted(str, lsc) {
  let out = '', need = true;
  for (const ch of String(str)) {
    if (!lsc) {
      if (ch === "'") { out += "'\\'"; need = true; }
      else if (ch === '\\' || ch === '^') need = !need;
      else if (ch === ':' || ch === '=') { if (need) out += '\\'; need = true; }
      else need = true;
    }
    out += ch;
  }
  return out;
}

/**
 * dc_parse_stream：一行一行讀（lines 是 null 的話讀內建的資料庫），TERM / COLORTERM 那幾行用 fnmatch 比對環境變數，
 * 符合的區段裡的設定累積成 LS_COLORS。lsc 是 --print-ls-colors（每一項用自己的顏色印出來）。回傳 { s, err: [], ok }
 */
export function dcParse(lines, env = {}, filename = null, lsc = false) {
  const src = lines || DIRCOLORS_DB, err = [];
  const term = env.TERM ? env.TERM : 'none', colorterm = env.COLORTERM ?? '';
  let state = 'global', s = '', ok = true;
  const entry = (prefix, item, arg) => {
    if (lsc) s += appendQuoted('\x1b[', true) + appendQuoted(arg, true) + 'm';
    if (prefix) s += prefix;
    s += appendQuoted(item, lsc) + (lsc ? '\t' : '=') + appendQuoted(arg, lsc);
    if (lsc) s += '\x1b[0m';
    s += lsc ? '\n' : ':';
  };
  const fq = (n) => quotearg(n, 'shell-escape');
  src.forEach((line, i) => {
    const { k, a } = parseLine(line);
    if (k == null) return;
    if (a == null) { err.push(`dircolors: ${fq(filename)}:${i + 1}: invalid line;  missing second token`); ok = false; return; }
    let bad = false;
    const K = k.toUpperCase();
    if (K === 'TERM') { if (state !== 'sure') state = fnmatch(a, term) ? 'sure' : 'no'; }
    else if (K === 'COLORTERM') { if (state !== 'sure') state = fnmatch(a, colorterm) ? 'sure' : 'no'; }
    else {
      if (state === 'sure') state = 'yes';
      if (state !== 'no') {
        if (k[0] === '.') entry('*', k, a);
        else if (k[0] === '*') entry('', k, a);
        else if (K === 'OPTIONS' || K === 'COLOR' || K === 'EIGHTBIT') { /* 不理 */ }
        else { const j = SLACK.indexOf(K); if (j >= 0) entry('', LSC[j], a); else bad = true; }
      } else bad = true;
    }
    if (bad && (state === 'sure' || state === 'yes')) { err.push(`dircolors: ${filename != null ? fq(filename) : '<internal>'}:${i + 1}: unrecognized keyword ${k}`); ok = false; }
  });
  return { s, err, ok };
}

export const DIRCOLORS_HELP = [
  'Usage: dircolors [OPTION]... [FILE]',
  'Output commands to set the LS_COLORS environment variable.',
  '',
  'Determine format of output:',
  '  -b, --sh, --bourne-shell    output Bourne shell code to set LS_COLORS',
  '  -c, --csh, --c-shell        output C shell code to set LS_COLORS',
  '  -p, --print-database        output defaults',
  '      --print-ls-colors       output fully escaped colors for display',
  '      --help        display this help and exit',
  '      --version     output version information and exit',
  '',
  'If FILE is specified, read it to determine which colors to use for which',
  'file types and extensions.  Otherwise, a precompiled database is used.',
  "For details on the format of these files, run 'dircolors --print-database'.",
  ...ANCILLARY('dircolors'),
];
export const DIRCOLORS_VERSION = ['dircolors (GNU coreutils) 9.4', 'Copyright (C) 2023 Free Software Foundation, Inc.',
  'License GPLv3+: GNU GPL version 3 or later <https://gnu.org/licenses/gpl.html>.', 'This is free software: you are free to change and redistribute it.',
  'There is NO WARRANTY, to the extent permitted by law.', '', 'Written by H. Peter Anvin.'];

const DC_LONG = [['bourne-shell', 'b'], ['sh', 'b'], ['csh', 'c'], ['c-shell', 'c'], ['print-database', 'p'], ['print-ls-colors', 'L'], ['help', 'help'], ['version', 'version']];
const TRY = "Try 'dircolors --help' for more information.";

/**
 * dircolors 指令。ctx = { env, read(name) → { lines } | { err: 'No such file or directory' … }, stdin（-：管線進來的行） }。
 * 回傳 { out: [行], err: [行], code }
 */
export function dircolorsRun(args, ctx = {}) {
  const env = ctx.env || {}, out = [], err = [];
  const fail = (lines) => ({ out, err: [...err, ...lines, TRY], code: 1 });
  let syntax = null, printDb = false, lsc = false;
  const ops = [];
  // getopt_long（會重排：檔名後面的選項也算）
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (a === '--') { ops.push(...args.slice(k + 1)); break; }
    if (a.startsWith('--')) {
      const eq = a.indexOf('='), name = eq < 0 ? a.slice(2) : a.slice(2, eq);
      const exact = DC_LONG.find((x) => x[0] === name), cands = exact ? [exact] : DC_LONG.filter((x) => x[0].startsWith(name));
      if (!cands.length) return fail([`dircolors: unrecognized option '${a}'`]);
      const ids = [...new Set(cands.map((x) => x[1]))];
      if (ids.length > 1) return fail([`dircolors: option '${a.slice(0, eq < 0 ? a.length : eq)}' is ambiguous; possibilities:${cands.map((x) => ` '--${x[0]}'`).join('')}`]);
      if (eq >= 0) return fail([`dircolors: option '--${cands[0][0]}' doesn't allow an argument`]);
      const id = cands[0][1];
      if (id === 'help') return { out: [...DIRCOLORS_HELP], err, code: 0 };
      if (id === 'version') return { out: [...DIRCOLORS_VERSION], err, code: 0 };
      if (id === 'b') syntax = 'bourne'; else if (id === 'c') syntax = 'c'; else if (id === 'p') printDb = true; else lsc = true;
      continue;
    }
    if (a.length < 2 || a[0] !== '-') { ops.push(a); continue; }
    for (const ch of a.slice(1)) {
      if (ch === 'b') syntax = 'bourne'; else if (ch === 'c') syntax = 'c'; else if (ch === 'p') printDb = true;
      else return fail([`dircolors: invalid option -- '${ch}'`]);
    }
  }
  if ((printDb || lsc) && syntax) return fail(['dircolors: the options to output non shell syntax,', 'and to select a shell syntax are mutually exclusive']);
  if (printDb && lsc) return fail(['dircolors: options --print-database and --print-ls-colors are mutually exclusive']);
  if ((printDb ? 0 : 1) < ops.length) {
    const lines = [`dircolors: extra operand ${quote(ops[printDb ? 0 : 1])}`];
    if (printDb) lines.push('file operands cannot be combined with --print-database (-p)');
    return fail(lines);
  }
  if (printDb) return { out: [...DIRCOLORS_DB], err, code: 0 };
  if (!syntax && !lsc) {
    const sh = env.SHELL;
    if (!sh) return { out, err: ['dircolors: no SHELL environment variable, and no shell type option given'], code: 1 };
    const base = sh.replace(/\/+$/, '').split('/').pop();
    syntax = base === 'csh' || base === 'tcsh' ? 'c' : 'bourne';
  }
  let lines = null;
  const name = ops[0];
  if (name != null) {
    if (name === '-') lines = ctx.stdin || [];
    else {
      const r = ctx.read ? ctx.read(name) : { err: 'No such file or directory' };
      if (r.err) return { out, err: [`dircolors: ${quotearg(name, 'shell-escape')}: ${r.err}`], code: 1 };
      lines = r.lines || [];
    }
  }
  const r = dcParse(lines, env, name ?? null, lsc);
  err.push(...r.err);
  if (r.ok) {
    if (lsc) out.push(...r.s.split('\n').slice(0, -1));
    else if (syntax === 'bourne') out.push(`LS_COLORS='${r.s}';`, 'export LS_COLORS');
    else out.push(`setenv LS_COLORS '${r.s}'`);
  }
  return { out, err, code: r.ok ? 0 : 1 };
}

// ───────────────────────── ls 讀 LS_COLORS（ls.c） ─────────────────────────

export const INDICATORS = ['lc', 'rc', 'ec', 'rs', 'no', 'fi', 'di', 'ln', 'pi', 'so', 'bd', 'cd', 'mi', 'or', 'ex', 'do', 'su', 'sg', 'st', 'ow', 'tw', 'ca', 'mh', 'cl'];
/** color_indicator 的預設值（null 是沒有設定） */
const IND_DEFAULT = { lc: '\x1b[', rc: 'm', ec: null, rs: '0', no: null, fi: null, di: '01;34', ln: '01;36', pi: '33', so: '01;35', bd: '01;33', cd: '01;33',
  mi: null, or: null, ex: '01;32', do: '01;35', su: '37;41', sg: '30;43', st: '37;44', ow: '34;42', tw: '30;42', ca: null, mh: null, cl: '\x1b[K' };

/** known_term_type：TERM 符合資料庫裡的哪一行 TERM */
export function knownTermType(term) {
  if (!term) return false;
  return DIRCOLORS_DB.some((l) => l.startsWith('TERM ') && fnmatch(l.slice(5), term));
}

/**
 * get_funky_string：從 s[p] 開始讀一段（\ 跳脫、^ 控制字元）。eqEnd：沒有跳脫的 = 也是結尾。
 * 回傳 { v, p（停在哪裡）, ok }
 */
function funky(s, p, eqEnd) {
  let v = '', num = 0, state = 'gnd';
  while (state !== 'end' && state !== 'error') {
    const ch = s[p] ?? '\0';
    if (state === 'gnd') {
      if (ch === ':' || ch === '\0') state = 'end';
      else if (ch === '\\') { state = 'bs'; p++; }
      else if (ch === '^') { state = 'caret'; p++; }
      else if (ch === '=' && eqEnd) state = 'end';
      else { v += ch; p++; }
    } else if (state === 'bs') {
      if (ch >= '0' && ch <= '7') { state = 'oct'; num = ch.charCodeAt(0) - 48; }
      else if (ch === 'x' || ch === 'X') { state = 'hex'; num = 0; }
      else if (ch === '\0') state = 'error';
      else num = { a: 7, b: 8, e: 27, f: 12, n: 10, r: 13, t: 9, v: 11, '?': 127, _: 32 }[ch] ?? ch.charCodeAt(0);
      if (state === 'bs') { v += String.fromCharCode(num & 0xff); state = 'gnd'; }
      p++;
    } else if (state === 'oct') {
      if (ch < '0' || ch > '7') { v += String.fromCharCode(num & 0xff); state = 'gnd'; } else { num = ((num << 3) + ch.charCodeAt(0) - 48) & 0xff; p++; }
    } else if (state === 'hex') {
      const d = /[0-9a-fA-F]/.test(ch) ? parseInt(ch, 16) : -1;
      if (d < 0) { v += String.fromCharCode(num & 0xff); state = 'gnd'; } else { num = ((num << 4) + d) & 0xff; p++; }
    } else if (state === 'caret') {
      state = 'gnd';
      if (ch >= '@' && ch <= '~') { v += String.fromCharCode(ch.charCodeAt(0) & 0o37); p++; }
      else if (ch === '?') { v += '\x7f'; p++; }
      else state = 'error';
    }
  }
  return { v, p, ok: state !== 'error' };
}

/**
 * parse_ls_color：回傳 { on（還要不要上色）, ind（每一種的顏色）, ext（[{ e, seq, exact }]，後面設定的在前面）, err: [], target（ln=target） }。
 * 沒有 LS_COLORS 的話：COLORTERM 有值、或 TERM 是資料庫裡有的才用內建的顏色
 */
export function parseLsColors(env = {}) {
  const ind = { ...IND_DEFAULT }, err = [];
  let ext = [];
  const p0 = env.LS_COLORS;
  if (p0 == null || p0 === '') return { on: !!env.COLORTERM || knownTermType(env.TERM), ind, ext, err, target: false };
  const s = String(p0);
  let p = 0, state = 'start', label = '';
  for (;;) {
    if (state === 'start') {
      const ch = s[p];
      if (ch === ':') p++;
      else if (ch === '*') {
        p++;
        const r = funky(s, p, true);
        p = r.p;
        if (!r.ok) { state = 'fail'; break; }
        ext.unshift({ e: r.v, seq: null, exact: false });
        state = 'ext';
      } else if (ch == null) break;
      else { label = ch; p++; state = 'two'; }
    } else if (state === 'two') {
      if (p < s.length) { label += s[p++]; state = 'eq'; } else { state = 'fail'; break; }
    } else if (state === 'eq') {
      state = 'fail';
      if (s[p++] === '=') {
        if (INDICATORS.includes(label)) { const r = funky(s, p, false); p = r.p; ind[label] = r.v; state = r.ok ? 'start' : 'fail'; }
        else err.push(`ls: unrecognized prefix: ${quote(label)}`);
      }
      if (state === 'fail') break;
    } else if (state === 'ext') {
      if (s[p++] === '=') { const r = funky(s, p, false); p = r.p; ext[0].seq = r.v; state = r.ok ? 'start' : 'fail'; } else state = 'fail';
      if (state === 'fail') break;
    }
  }
  if (state === 'fail') { err.push('ls: unparsable value for LS_COLORS environment variable'); return { on: false, ind: { ...IND_DEFAULT }, ext: [], err, target: false }; }
  // 同一個副檔名大小寫不同、顏色也不同的：都要大小寫完全一樣才算；一樣的只留最後設定的
  for (let i = 0; i < ext.length; i++) {
    let ignored = false;
    for (let j = i + 1; j < ext.length; j++) {
      const a = ext[i], b = ext[j];
      if (b.dead || a.e.length !== b.e.length) continue;
      if (a.e === b.e) b.dead = true;
      else if (a.e.toLowerCase() === b.e.toLowerCase()) {
        if (ignored) b.dead = true;
        else if (a.seq === b.seq) { b.dead = true; ignored = true; } else { a.exact = true; b.exact = true; }
      }
    }
  }
  ext = ext.filter((x) => !x.dead);
  return { on: true, ind, ext, err, target: ind.ln === 'target' };
}

/** is_colored：沒有設定、0、00 都是沒有顏色 */
export const isColored = (pc, k) => { const v = pc.ind[k]; return !(v == null || v === '' || v === '0' || v === '00'); };

/**
 * get_color_indicator：檔案用哪個顏色（沒有符號連結、裝置檔：這裡只有目錄與一般檔案）。e = { name, type: 'd' | '-', mode: 'drwxrwxrwt', nlink }
 * 回傳顏色的字串，或 null（不上色）
 */
export function colorOf(pc, e, name) {
  const m = String(e.mode || '');
  let type;
  if (e.type === 'd') {
    type = 'di';
    const sticky = 'tT'.includes(m[9]), ow = m[8] === 'w';
    if (sticky && ow && isColored(pc, 'tw')) type = 'tw';
    else if (ow && isColored(pc, 'ow')) type = 'ow';
    else if (sticky && isColored(pc, 'st')) type = 'st';
  } else {
    type = 'fi';
    const exec = [3, 6, 9].some((k) => 'xst'.includes(m[k])) || !!e.exec;
    if ('sS'.includes(m[3]) && isColored(pc, 'su')) type = 'su';
    else if ('sS'.includes(m[6]) && isColored(pc, 'sg')) type = 'sg';
    else if (exec && isColored(pc, 'ex')) type = 'ex';
    else if (e.nlink > 1 && isColored(pc, 'mh')) type = 'mh';
  }
  let x = null;
  if (type === 'fi') {
    const n = String(name ?? e.name);
    x = pc.ext.find((t) => t.e.length <= n.length && (t.exact ? n.endsWith(t.e) : n.slice(n.length - t.e.length).toLowerCase() === t.e.toLowerCase())) || null;
  }
  const v = x ? x.seq : pc.ind[type];
  return v == null ? null : v;
}
