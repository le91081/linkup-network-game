// lsof 4.95.0（Ubuntu 24.04 的 lsof 4.95.0-1build3）：照原始碼的 main.c（GetOpt、選項）、arg.c（-i、-d、-s、-p、-u、-c、名稱）、
// proc.c（選擇的規則）、print.c（欄寬、NAME）、dialects/linux（/proc 的讀法、socket 的對照）排版。
// 檔案是 engine/procfd.js 給的（程式表與 ps 同一份、socket 與 ss 同一份）。訊息的字、出現的順序、結束狀態都照原始碼。
import { readable, FSDEV } from '../engine/procfd.js';
import { getservbyname, SERVICES } from './etc-services.js';

const PN = 'lsof';
const VERSION = '4.95.0';
const RULES = '?abc:D:d:e:Ef:F:g:hi:K:lL:m:MnNo:Op:QPr:Rs:S:tT:u:UvVwx:XZ:';
const HEAD = [`lsof ${VERSION}`, ' latest revision: https://github.com/lsof-org/lsof', ' latest FAQ: https://github.com/lsof-org/lsof/blob/master/00FAQ',
  ' latest (non-formatted) man page: https://github.com/lsof-org/lsof/blob/master/Lsof.8',
  ' usage: [-?abhKlnNoOPRtUvVX] [+|-c c] [+|-d s] [+D D] [+|-E] [+|-e s] [+|-f[gG]]', ' [-F [f]] [-g [s]] [-i [i]] [+|-L [l]] [+m [m]] [+|-M] [-o [o]] [-p s]',
  ' [+|-r [t]] [-s [p:s]] [-S [t]] [-T [t]] [-u s] [+|-w] [-x [fl]] [--] [names]'];
const USE_H = "Use the ``-h'' option to get more help information.";
const HELP = ['Defaults in parentheses; comma-separated set (s) items; dash-separated ranges.',
  '  -?|-h list help          -a AND selections (OR)     -b avoid kernel blocks', '  -c c  cmd c ^c /c/[bix]  +c w  COMMAND width (9)    +d s  dir s files',
  '  -d s  select by FD set   +D D  dir D tree *SLOW?*   +|-e s  exempt s *RISKY*', '  -i select IPv[46] files  -K [i] list|(i)gn tasKs    -l list UID numbers',
  '  -n no host names         -N select NFS files        -o list file offset', '  -O no overhead *RISKY*   -P no port names           -Q allow failed search',
  '  -R list paRent PID       -s list file size          -t terse listing', '  -T disable TCP/TPI info  -U select Unix socket      -v list version info',
  '  -V verbose search        +|-w  Warnings (+)         -X skip TCP&UDP* files', '  -Z Z  context [Z]        -- end option scan       ',
  '  -E display endpoint info              +E display endpoint info and files', null, '  -F [f] select fields; -F? for help  ',
  '  +|-L [l] list (+) suppress (-) link counts < l (0 = all; default = 0)', '                                        +m [m] use|create mount supplement',
  '  +|-M   portMap registration (-)       -o o   o 0t offset digits (8)', '  -p s   exclude(^)|select PIDs         -S [t] t second stat timeout (15)',
  '  -T fqs TCP/TPI Fl,Q,St (s) info', '  -g [s] exclude(^)|select and print process group IDs',
  '  -i i   select by IPv[46] address: [46][proto][@host|addr][:svc_list|port_list]', '  +|-r [t[m<fmt>]] repeat every t seconds (15);  + until no files, - forever.',
  '       An optional suffix to t is m<fmt>; m must separate t from <fmt> and', '      <fmt> is an strftime(3) format for the marker line.',
  '  -s p:s  exclude(^)|select protocol (p = TCP|UDP) states by name(s).', '  -u s   exclude(^)|select login|UID set s',
  '  -x [fl] cross over +d|+D File systems or symbolic Links', '  names  select named files or files on named file systems',
  'Anyone can list all files; /dev warnings disabled; kernel ID check disabled.'];
const FIELDS_HELP = [['a', 'access: r = read; w = write; u = read/write'], ['c', 'command name'], ['d', 'device character code'], ['D', 'major/minor device number as 0x<hex>'],
  ['f', 'file descriptor'], ['G', 'file flaGs'], ['i', 'inode number'], ['k', 'link count'], ['K', 'task ID (TID)'], ['l', 'lock: r/R = read; w/W = write; u = read/write'],
  ['L', 'login name'], ['m', 'marker between repeated output'], ['M', 'task comMand name'], ['n', 'comment, name, Internet addresses'], ['o', 'file offset as 0t<dec> or 0x<hex>'],
  ['p', 'process ID (PID)'], ['g', 'process group ID (PGID)'], ['P', 'protocol name'], ['r', 'raw device number as 0x<hex>'], ['R', 'paRent PID'], ['s', 'file size'],
  ['S', 'stream module and device names'], ['t', 'file type'], ['T', 'TCP/TPI info'], ['u', 'user ID (UID)'], ['0', '(zero) use NUL field terminator instead of NL']];
const FIELD_IDS = 'acCdDfFGikKlLmMnNopgPrRsStTuzZ0';
// 從 Ubuntu 的 /usr/bin/lsof 讀出來的編譯資訊（lsof -v）
const CC_VER = '13.2.0 (Ubuntu 13.2.0-23ubuntu3) ';
const CC_FLAGS = '-g -O2 -fno-omit-frame-pointer -mno-omit-leaf-frame-pointer -ffile-prefix-map=/build/lsof-8bfuv2/lsof-4.95.0=. -flto=auto -ffat-lto-objects -fstack-protector-strong -fstack-clash-protection -Wformat -Werror=format-security -fcf-protection -fdebug-prefix-map=/build/lsof-8bfuv2/lsof-4.95.0=/usr/src/lsof-4.95.0-1build3 -Wdate-time -D_FORTIFY_SOURCE=3 -DLINUXV=68000 -DGLIBCV=239 -DHASIPv6 -DNEEDS_NETINET_TCPH -DHASSELINUX -DHASUXSOCKEPT -DHASPTYEPT -DHASSOSTATE -DHASSOOPT -D_FILE_OFFSET_BITS=64 -D_LARGEFILE64_SOURCE -DHAS_STRFTIME -DLSOF_VSTR="6.8.0" -I/usr/include/tirpc -O';
const LD_FLAGS = '-L./lib -llsof -Wl,-Bsymbolic-functions -flto=auto -ffat-lto-objects -Wl,-z,relro -Wl,-z,now -ltirpc -lselinux';
const VERSION_LINES = ['lsof version information:', `    revision: ${VERSION}`, '    latest revision: https://github.com/lsof-org/lsof', '    latest FAQ: https://github.com/lsof-org/lsof/blob/master/00FAQ',
  '    latest (non-formatted) man page: https://github.com/lsof-org/lsof/blob/master/Lsof.8', '    compiler: cc', `    compiler version: ${CC_VER}`, `    compiler flags: ${CC_FLAGS}`,
  `    loader flags: ${LD_FLAGS}`, '    Anyone can list all files.', '    /dev warnings are disabled.', '    Kernel ID check is disabled.'];
const TCP_ST = ['CLOSED', 'ESTABLISHED', 'SYN_SENT', 'SYN_RECV', 'FIN_WAIT1', 'FIN_WAIT2', 'TIME_WAIT', 'CLOSE', 'CLOSE_WAIT', 'LAST_ACK', 'LISTEN', 'CLOSING'];
const SS_NUM = { ESTAB: 1, 'SYN-SENT': 2, 'SYN-RECV': 3, 'FIN-WAIT-1': 4, 'FIN-WAIT-2': 5, 'TIME-WAIT': 6, UNCONN: 7, CLOSE: 7, 'CLOSE-WAIT': 8, 'LAST-ACK': 9, LISTEN: 10, CLOSING: 11 };
// O_* 的旗標（lsof +fg 照 Pff_tab 的順序印名稱）
const PFF = [['W', 0o1], ['RW', 0o2], ['CR', 0o100], ['EXCL', 0o200], ['NTTY', 0o400], ['TR', 0o1000], ['AP', 0o2000], ['ND', 0o4000], ['SYN', 0o4010000], ['ASYN', 0o20000],
  ['DIR', 0o40000], ['DTY', 0o200000], ['NFLK', 0o400000], ['NATM', 0o1000000], ['DSYN', 0o10000], ['RSYN', 0o4010000], ['LG', 0o100000], ['CX', 0o2000000], ['PATH', 0o10000000], ['TMPF', 0o20200000]];

// ───────────── 字串 ─────────────
/** safestrprt / safepup：不能印的字換成 \n、^X、\xHH；flag 2 連空白也換成 \x20 */
function safeCh(ch, flag) {
  const c = ch.codePointAt(0);
  if (ch === '\\') return '\\\\';
  if (ch === ' ' && flag === 2) return '\\x20';
  if (c >= 0x20 && c < 0x7f) return ch;
  if (c > 0x7f && c !== 0xff) return ch;
  const esc = { 8: '\\b', 12: '\\f', 10: '\\n', 13: '\\r', 9: '\\t' }[c];
  if (esc) return esc;
  if (c < 0x20) return '^' + String.fromCharCode(c + 0x40);
  if (c === 0xff) return '^?';
  return '\\x' + c.toString(16).padStart(2, '0');
}
const safe = (s, flag = 0) => [...String(s)].map((ch) => safeCh(ch, flag)).join('');
/** safestrprtn：最多 w 個字（放不下的跳脫字整個不印），不夠的補空白 */
function safeN(s, w) {
  let o = '';
  for (const ch of String(s)) { const r = safeCh(ch, 2); if (o.length + r.length > w) break; o += r; }
  return o.padEnd(w);
}
const pad = (s, w) => String(s).padStart(w);
/** glibc 的 makedev（-F D 印的 dev_t） */
const makedev = (ma, mi) => ((BigInt(ma & 0xfff) << 8n) | BigInt(mi & 0xff) | (BigInt(mi & ~0xff) << 12n) | (BigInt(ma & ~0xfff) << 32n));

/** getservbyport：/etc/services 第一個符合的 */
function servByPort(port, proto) {
  for (const s of SERVICES) if (s.port === port && s.proto === proto) return s.name;
  return null;
}

/**
 * 跑一次 lsof。argv[0] 是 lsof。ctx = {
 *   euid, user, gather({ child }) → engine/procfd.js 的 procFiles 的結果（child：要不要有 fork 出來的子程式）,
 *   pwName(uid) → 名稱或 null, uidOf(名稱) → UID 或 null, name({ v, n }) → 反查的名稱或 null, resolve(名稱) → [{ v, n }],
 *   stat(路徑) → { ok, err, dev, ino, dir, mount, chr, rdev }（名稱、+d、+D）, list(目錄) → [路徑]（+d、+D）, cwd,
 *   mounts（掛載表）, strftime(fmt) → 字串（-r m<fmt>）
 * }。回傳 { out, err, code, hints, rep（-r：{ t, count, plus, marker() }）, again() → { out, err, n }, finish() → { out, code } }
 */
export function lsofRun(argv, ctx) {
  const out = [], err = [], hints = [];
  const E = (m) => err.push(`${PN}: ${m}`);
  const o = {
    and: false, block: false, cmdLim: 9, cmds: [], cmdRx: [], fds: [], fdTy: null, dirs: [], efs: [], epte: 0, filesys: 0, fsvFG: false, fsvX: false, field: false, fsel: null, term: '\n',
    pgids: [], pgidCol: false, net: false, netTy: 0, nwad: [], task: false, ignTasks: false, utol: true, fnlink: false, nlink: 0, selNlink: false, mntsup: 0, portMap: false,
    host: true, nfs: false, offset: false, offDig: 8, ovhd: false, pids: [], searchErr: true, port: true, rpt: null, ppid: false, size: false, states: { tcp: { inc: new Set(), exc: new Set() } },
    terse: false, tcptpi: 1, uids: [], unix: false, help: false, fhelp: false, version: false, verbose: false, warn: true, xover: 0, xopt: false, selNm: false, errStat: false,
  };
  let bad = false, selCmd = false;

  // ── GetOpt（main.c:1864-1978） ──
  let x1 = 1, x2 = 0, gp = '-', gv = null, bk = [0, 0];
  const getopt = () => {
    if (x2 === 0) {
      if (x1 >= argv.length) return null;
      const w = argv[x1];
      if (w.length < 2 || (w[0] !== '-' && w[0] !== '+')) return null;
      if (w === '--' || w === '++') { x1 += 1; return null; }
      gp = w[0]; x2 = 1;
    }
    const w = argv[x1], c = w[x2];
    const adv = () => { x2 += 1; if (x2 >= w.length) { x1 += 1; x2 = 0; } };
    if (c === ':') { E('colon is an illegal option character.'); adv(); return { c, bad: true }; }
    const i = RULES.indexOf(c);
    if (i < 0) { E(`illegal option character: ${safe(c)}`); adv(); return { c, bad: true }; }
    if (RULES[i + 1] !== ':') { gv = null; adv(); return { c }; }
    if (x2 + 1 < w.length) { gv = w.slice(x2 + 1); bk = [x1, x2 + 1]; x1 += 1; x2 = 0; }
    else if (x1 + 1 >= argv.length) { gv = null; x1 += 1; x2 = 0; }
    else { bk = [x1 + 1, 0]; gv = argv[x1 + 1]; if (gv === '--') { gv = null; x1 += 1; x2 = 0; } else { x1 += 2; x2 = 0; } }
    return { c };
  };
  const backup = (n = 0) => { x1 = bk[0]; x2 = bk[1] + n; if (x2 > 0 && x2 >= argv[x1].length) { x1 += 1; x2 = 0; } };
  const isOpt = (v) => v != null && (v[0] === '-' || v[0] === '+');
  const digits = (v) => (String(v).match(/^\d*/) || [''])[0];

  for (let g = getopt(); g; g = getopt()) {
    if (g.bad) { bad = true; continue; }
    const c = g.c, v = gv;
    switch (c) {
      case '?': case 'h': o.help = true; break;
      case 'a': o.and = true; break;
      case 'b': o.block = true; break;
      case 'c':
        if (gp === '+') {
          if (v == null || !/^\d/.test(v)) { E('+c not followed by width number'); bad = true; if (v != null) backup(); break; }
          const w = parseInt(v, 10);
          if (w > 15) { E(`+c ${w} > what system provides (15)`); bad = true; break; }
          o.cmdLim = w;
          break;
        }
        if (v == null || isOpt(v)) { E('missing -c option value'); bad = true; break; }
        if (v[0] === '/') { if (!cmdRx(v)) bad = true; break; }
        {
          const ex = v[0] === '^', s = ex ? v.slice(1) : v;
          if (s.length > 15) { E(`"-c ${safe(v, 2)}" length (${s.length}) > what system provides (15)`); bad = true; break; }
          if (!o.cmds.some((x) => x.s === s && x.ex === ex)) o.cmds.unshift({ s, ex, found: false });
          if (!ex) selCmd = true;
        }
        break;
      case 'd':
        if (gp === '+') { if (!enterDir(v, false)) bad = true; break; }
        if (!enterFd(v)) bad = true;
        break;
      case 'D':
        if (gp === '+') { if (!enterDir(v, true)) bad = true; break; }
        E('unsupported option: -D'); bad = true; break;
      case 'e':
        if (v == null || v[0] !== '/') { if (o.warn) E(`-e not followed by a file system path: "${v == null ? '(null)' : v}"`); bad = true; break; }
        { const p = v.length > 1 ? v.replace(/\/+$/, '') : v; if (!o.efs.includes(p)) o.efs.push(p); }
        break;
      case 'E': o.epte = gp === '+' ? 2 : 1; break;
      case 'f':
        if (v == null || isOpt(v)) { o.filesys = gp === '+' ? 2 : 1; if (v != null) backup(); break; }
        for (const ch of v) {
          if (ch === 'g' || ch === 'G') { o.fsvFG = gp === '+'; if (ch === 'G' && gp === '+') o.fsvX = true; }
          else { E(`unknown file struct option: ${safe(ch)}`); bad = true; }
        }
        break;
      case 'F':
        if (v == null || isOpt(v) || v === '0') { o.fsel = 'all'; if (v === '0') o.term = '\0'; if (isOpt(v)) backup(); o.fsvFG = true; o.fsvX = true; o.fnlink = true; o.pgidCol = true; o.ppid = true; o.tcptpi |= 7; o.field = true; break; }
        if (v === '?') { o.fhelp = true; break; }
        o.fsel = o.fsel === 'all' ? 'all' : o.fsel || new Set(['p']);
        for (const ch of v) {
          if (!FIELD_IDS.includes(ch)) { E(`unknown field: ${safe(ch)}`); bad = true; continue; }
          if (o.fsel !== 'all') o.fsel.add(ch);
          if (ch === 'G') o.fsvX = true;
          if (ch === '0') o.term = '\0';
          if (ch === 'o') o.offset = true;
        }
        o.field = true;
        break;
      case 'g':
        o.pgidCol = true;
        if (v == null || isOpt(v)) { if (v != null) backup(); break; }
        if (!enterId('PGID', v, o.pgids)) bad = true;
        break;
      case 'i':
        if (v == null || isOpt(v)) { o.net = true; o.netTy = 0; if (v != null) backup(); break; }
        if (!enterNet(v)) bad = true;
        break;
      case 'K':
        if (v == null || isOpt(v)) { o.task = true; o.ignTasks = false; if (v != null) backup(); break; }
        if (v.toLowerCase() === 'i') { o.task = false; o.ignTasks = true; break; }
        E(`-K not followed by i (but by ${v})`); bad = true; break;
      case 'l': o.utol = false; break;
      case 'L':
        o.fnlink = gp === '+';
        if (v == null || isOpt(v)) { o.nlink = 0; if (v != null) backup(); break; }
        {
          const d = digits(v);
          if (!d) { o.nlink = 0; backup(); break; }
          if (gp === '-') { E('no number may follow -L'); bad = true; }
          else { o.nlink = +d; o.selNlink = true; }
          if (d.length < v.length) backup(d.length);
        }
        break;
      case 'm':
        if (gp === '-') { E('-m not supported'); bad = true; break; }
        o.mntsup = v == null || isOpt(v) ? 1 : 2;
        if (isOpt(v)) backup();
        break;
      case 'M': o.portMap = gp === '+'; break;
      case 'n': o.host = gp !== '-'; break;
      case 'N': o.nfs = true; break;
      case 'o':
        if (v == null || isOpt(v)) { o.offset = true; if (v != null) backup(); break; }
        {
          const d = digits(v);
          if (d) o.offDig = +d; else o.offset = true;
          if (d.length < v.length) backup(d.length);
        }
        break;
      case 'O': o.ovhd = gp === '-'; break;
      case 'p':
        if (v != null && isOpt(v)) { E('illegal process ID: -1'); bad = true; break; }
        if (!enterId('PID', v, o.pids)) bad = true;
        break;
      case 'Q': o.searchErr = false; break;
      case 'P': o.port = gp !== '-'; break;
      case 'r': {
        const r = { t: 15, count: 0, plus: gp === '+', fmt: null };
        o.rpt = r;
        if (v == null || isOpt(v)) { if (v != null) backup(); break; }
        const d = digits(v);
        if (d) r.t = +d;
        let rest = v.slice(d.length);
        if (!rest) break;
        rest = rest.replace(/^ +/, '');
        if (rest[0] === 'c') { const n = digits(rest.slice(1)); r.count = +n || 0; rest = rest.slice(1 + n.length); }
        if (rest[0] !== 'm') { backup(d.length); break; }
        r.fmt = rest.slice(1);
        if (!ctx.strftime || !ctx.strftime(r.fmt)) { E(`illegal <fmt>: "${r.fmt}"`); bad = true; }
        break;
      }
      case 'R': o.ppid = true; break;
      case 's':
        if (v == null || isOpt(v)) { o.size = true; if (v != null) backup(); break; }
        if (!enterState(v)) bad = true;
        break;
      case 'S': {
        if (v == null || isOpt(v)) { if (v != null) backup(); break; }
        const d = digits(v);
        if (d && +d < 2) err.push(`${PN}: WARNING: -S time (${+d}) changed to 2`);
        if (d.length < v.length) backup(d.length);
        break;
      }
      case 't': o.terse = true; o.warn = false; break;
      case 'T':
        if (v == null || isOpt(v)) { o.tcptpi = gp === '+' ? 1 : 0; if (v != null) backup(); break; }
        o.tcptpi = 0;
        for (const ch of v) {
          if (ch === 'f') o.tcptpi |= 4; else if (ch === 'q') o.tcptpi |= 2; else if (ch === 's') o.tcptpi |= 1;
          else { E(`unsupported TCP/TPI info selection: ${safe(ch)}`); bad = true; }
        }
        break;
      case 'u': if (!enterUid(v)) bad = true; break;
      case 'U': o.unix = true; break;
      case 'v': o.version = true; break;
      case 'V': o.verbose = true; break;
      case 'w': o.warn = gp === '+'; break;
      case 'x':
        if (v == null || isOpt(v)) { o.xover = 3; if (v != null) backup(); break; }
        for (const ch of v) { if (ch === 'f') o.xover |= 1; else if (ch === 'l') o.xover |= 2; else { E(`unknown cross-over option: ${safe(ch)}`); bad = true; } }
        break;
      case 'X': o.xopt = !o.xopt; break;
      case 'Z': E('-Z limited to SELinux'); bad = true; break;
      default: break;
    }
  }
  const names = argv.slice(x1);

  // ── 選項之間的衝突（main.c:1054-1171） ──
  for (const a of o.cmds.filter((x) => x.ex)) for (const b of o.cmds.filter((x) => !x.ex && x.s === a.s)) { E(`-c^${a.s} and -c${b.s} conflict.`); bad = true; }
  for (const s of o.states.tcp.inc) if (o.states.tcp.exc.has(s)) { E(`can't include and exclude TCP state: ${TCP_ST[s]}`); bad = true; }
  if (o.offset && o.size && !(o.fsel && o.fsel !== 'all' && o.fsel.has('o') && !o.size)) { if (o.offset && o.size) { E('-o and -s are mutually exclusive'); bad = true; } }
  if (o.field && o.terse) { E('-F and -t are mutually exclusive'); bad = true; }
  if (o.rpt && o.rpt.fmt && o.field && /%n/.test(o.rpt.fmt)) { E(`%n illegal in -r m<fmt> when -F has been specified: "${o.rpt.fmt}"`); bad = true; }
  if (o.xover && !o.dirs.length) { E('-x must accompany +d or +D'); bad = true; }
  for (const p of o.efs) if (!ctx.mounts.some((m) => m.dir === p)) { E(`"-e ${p}" is not a mounted file system.`); bad = true; }

  if (o.help || bad || o.fhelp || o.version) {
    if (o.help || bad) err.push(...HEAD);
    if (bad && !o.help) { err.push(USE_H); if (!o.fhelp) return { out, err, code: 1, hints }; }
    // +f|-f 那一行的最後是 +f 現在的狀態（+fg 之後 -h 是 (G)、+fG 是 (g)）
    if (o.help) err.push(...HELP.map((l) => (l == null ? `  +f|-f  +filesystem or -file names     +|-f[gG] flaGs ${o.fsvFG ? (o.fsvX ? '(g)' : '(G)') : ''}` : l)));
    if (o.fhelp) { err.push(`${PN}:\tID    field description`); for (const [k, t] of FIELDS_HELP) err.push(`\t ${k}    ${t}`); }
    if (o.version) err.push(...VERSION_LINES);
    return { out, err, code: bad ? 1 : 0, hints };
  }
  if (o.mntsup === 2 || o.epte || o.portMap) {
    hints.push(o.epte ? '這個模擬的 lsof 沒有做 +E / -E（管線、pty、unix socket 另一端是哪個程式）：要找另一端，看兩邊的 NODE（同一條管線的 inode 一樣）' : o.portMap ? '這個模擬的 lsof 沒有做 +M（向 rpcbind 查 RPC 程式的名稱）：rpcinfo -p 也還沒有做' : '這個模擬的 lsof 沒有做 +m 的 mount supplement 檔案');
    return { out, err, code: 1, hints };
  }

  // ── 選擇（main.c:1191-1235） ──
  const sel = { cmd: selCmd || o.cmdRx.length > 0, fd: o.fds.length > 0, net: o.net, na: o.nwad.length > 0, nfs: o.nfs, nlink: o.selNlink, nm: false, pgid: o.pgids.some((x) => !x.ex), pid: o.pids.some((x) => !x.ex), uid: o.uids.some((x) => !x.ex), unx: o.unix, task: o.task };
  const anySel = Object.values(sel).some(Boolean) || names.length > 0 || o.dirs.length > 0;
  if (!anySel && o.and) { E('no select options to AND via -a'); err.push(...HEAD, USE_H); return { out, err, code: 1, hints }; }
  // 名稱（ck_file_arg）
  const sfile = [];
  for (const nm of names) {
    let path = nm.length > 1 ? nm.replace(/\/+$/, '') || '/' : nm;
    const abs = path.startsWith('/') ? path : `${ctx.cwd.replace(/\/$/, '')}/${path}`.replace(/\/\.\//g, '/');
    const m = o.filesys !== 1 ? ctx.mounts.find((x) => x.dir === normPath(abs)) : null;
    if (m) { sfile.unshift({ name: path, aname: nm, fs: m, found: false }); continue; }
    if (o.filesys === 2) { if (o.searchErr) E(`not a file system: ${safe(nm)}`); o.errStat = true; continue; }
    const st = ctx.stat(normPath(abs));
    if (!st.ok) { if (o.searchErr) E(`status error on ${safe(path)}: ${st.err}`); o.errStat = true; continue; }
    sfile.unshift({ name: path, aname: nm, st, path: normPath(abs), found: false });
  }
  for (const d of o.dirs) for (const it of d.items) sfile.unshift(it);
  if ((names.length || o.dirs.length) && !sfile.length && o.searchErr) return { out, err, code: 1, hints };
  if (!o.searchErr) o.errStat = false;
  sel.nm = sfile.length > 0;
  const selall = !Object.values(sel).some(Boolean);
  const selinet = !selall && !sel.nm && Object.entries(sel).every(([k, x]) => !x || k === 'net' || k === 'na');
  if (o.xopt && (o.net || o.nwad.length)) { E('-i is useless when -X is specified.'); err.push(...HEAD, USE_H); return { out, err, code: 1, hints }; }
  const listTasks = !o.ignTasks && (selall || o.task);
  const viewRoot = ctx.euid === 0;

  // 掛載表的警告（readmnt）：只有 -i 的時候不讀
  const warnMounts = () => {
    if (selinet) return [];
    const w = [];
    for (const m of ctx.mounts) {
      if (m.type === 'autofs') continue;
      if (o.block) { if (o.warn) { w.push(`${PN}: avoiding readlink(${m.dir}): -b was specified.`, `${PN}: avoiding stat(${m.dir}): -b was specified.`); w.push(`${PN}: WARNING: can't stat() ${m.type} file system ${m.dir}`, '      Output information may be incomplete.'); } continue; }
      // 一般帳號進不去 /var/lib/docker（710）與 /run/docker（700）：容器的 overlay 與網路 namespace 都 stat 不到
      if (!viewRoot && (m.type === 'overlay' || m.type === 'nsfs') && o.warn) w.push(`${PN}: WARNING: can't stat() ${m.type} file system ${m.dir}`, '      Output information may be incomplete.');
    }
    return w;
  };

  // ── 找、選、印（可以重複：-r） ──
  const found = { net: false, states: new Set(), pids: new Set(), pgids: new Set(), uids: new Set(), task: false, nfs: false };
  function iteration() {
    const res = { out: [], err: warnMounts(), n: 0 };
    const child = !selinet && !o.ovhd && !o.block;
    const G = ctx.gather({ child });
    const lp = []; // lproc：{ p, tid, tcmd, files: [{ f, sel }] }
    const myUid = ctx.euid;
    for (const pr of G.procs) {
      const p = pr.p;
      // 程式層級的排除與選擇（is_proc_excl）
      if (o.uids.some((x) => x.ex && x.uid === p.uid)) continue;
      if (o.pgids.some((x) => x.ex && x.id === p.pgid)) continue;
      if (o.pids.some((x) => x.ex && x.id === p.pid)) continue;
      const comm = String(p.comm);
      if (o.cmds.some((x) => x.ex && comm.startsWith(x.s))) continue;
      const pf = { pgid: false, pid: false, uid: false, cmd: false };
      if (o.pgids.some((x) => !x.ex && x.id === p.pgid)) { pf.pgid = true; found.pgids.add(p.pgid); }
      if (o.pids.some((x) => !x.ex && x.id === p.pid)) { pf.pid = true; found.pids.add(p.pid); }
      if (o.uids.some((x) => !x.ex && x.uid === p.uid)) { pf.uid = true; found.uids.add(p.uid); }
      for (const x of o.cmds) if (!x.ex && comm.startsWith(x.s)) { pf.cmd = true; x.found = true; }
      for (const r of o.cmdRx) if (r.re.test(comm)) { pf.cmd = true; r.found = true; }
      if (o.and) {
        if ((sel.pgid && !pf.pgid) || (sel.pid && !pf.pid) || (sel.uid && !pf.uid)) continue;
        if (sel.cmd && !pf.cmd) continue;
      } else if (!selall) {
        const procOnly = !sel.fd && !sel.net && !sel.na && !sel.nfs && !sel.nlink && !sel.nm && !sel.unx && !sel.task;
        if (procOnly && !pf.pgid && !pf.pid && !pf.uid && !pf.cmd) continue;
      }
      const lines = [{ tid: 0, tcmd: null }, ...(listTasks ? pr.tasks.map((t) => ({ tid: t.tid, tcmd: t.comm })) : [])];
      const canRead = viewRoot || readable(p, myUid);
      for (const ln of lines) {
        const procSel = selall || pf.pgid || pf.pid || pf.uid || pf.cmd || (o.task && ln.tid !== 0);
        if (o.and && sel.task && ln.tid === 0 && !(selall)) { /* -a -K：主程式只有在有其他 task 的時候當成 task 列 */ if (!pr.tasks.length) continue; }
        const base = ln.tid ? `/proc/${p.pid}/task/${ln.tid}` : `/proc/${p.pid}`;
        let fl;
        if (!canRead) {
          // 讀不到：cwd、rtd、txt 是 readlink 的錯誤，fd 目錄打不開是 NOFD（-w 的時候都不列）
          fl = [];
          if (o.warn) {
            for (const [fd, f] of [['cwd', 'cwd'], ['rtd', 'root'], ['txt', 'exe']]) fl.push({ fd, mode: ' ', lock: ' ', type: 'unknown', dev: null, devch: null, size: null, off: null, ino: null, name: `${base}/${f} (readlink: Permission denied)`, pseudo: true });
            fl.push({ fd: 'NOFD', mode: ' ', lock: ' ', type: '', dev: null, devch: null, size: null, off: null, ino: null, name: `${base}/fd (opendir: Permission denied)`, pseudo: true, nofd: true });
          }
        } else if (p.kthread) {
          fl = pr.files.map((f) => (f.noexe ? { ...f, name: `${base}/exe`, pseudo: true } : f));
        } else fl = pr.files;
        const files = [];
        for (const f of fl) {
          const s = selFile(f, procSel, p, ln);
          if (s) files.push({ f, s });
        }
        if (!files.length) continue;
        lp.push({ p, tid: ln.tid, tcmd: ln.tcmd, files });
      }
    }
    lp.sort((a, b) => a.p.pid - b.p.pid || a.tid - b.tid);
    res.n = lp.length;
    if (o.terse) {
      let last = -1;
      for (const l of lp) { if (l.p.pid === last) continue; last = l.p.pid; res.out.push(String(l.p.pid)); }
      return res;
    }
    if (o.field) { fieldOut(lp, res); return res; }
    columns(lp, res);
    return res;
  }

  /** 一個檔案選不選（is_file_sel）：回傳 true / false */
  function selFile(f, procSel, p, ln) {
    if (f.kind === 'inet' && o.xopt) return false;
    // TCP 狀態的排除與選擇：每個 TCP/UDP socket 都照它的狀態號碼比（不管是 TCP 還是 UDP）
    let st = null;
    if (f.kind === 'inet') {
      st = stateNum(f.sock);
      if (o.states.tcp.exc.has(st)) return false;
      if (o.states.tcp.inc.size && !o.states.tcp.inc.has(st)) return false;
    }
    if (selall) { markNet(f, st); return true; }
    const bits = { fd: false, net: false, na: false, unx: false, nm: false, nlink: false, proc: procSel };
    // 只選網路的時候，dialect 只看 socket 的 fd（cwd、txt、mem 根本不檢查），讀不到的程式也不列
    if (sel.fd) bits.fd = fdMatch(f);
    if (f.kind === 'inet') {
      if (sel.net && (!o.netTy || (o.netTy === 4 ? f.type === 'IPv4' : f.type === 'IPv6'))) bits.net = true;
      if (sel.na) bits.na = naMatch(f);
    }
    if (sel.unx && f.kind === 'unix') bits.unx = true;
    if (sel.nm) bits.nm = nmMatch(f);
    if (sel.nlink && f.nlink != null && f.nlink < o.nlink && typeof f.fd === 'number') bits.nlink = true;
    if (f.pseudo && !procSel) return false;
    let ok;
    if (o.and) {
      const need = { fd: sel.fd, net: sel.net, na: sel.na, unx: sel.unx, nm: sel.nm, nlink: sel.nlink };
      ok = Object.entries(need).every(([k, x]) => !x || bits[k]);
      const procNeed = sel.pgid || sel.pid || sel.uid || sel.cmd || sel.task;
      if (procNeed && !procSel) ok = false;
      if (sel.task && !ln.tid && !(sel.pid || sel.pgid || sel.uid || sel.cmd)) ok = false;
    } else ok = Object.values(bits).some(Boolean);
    if (ok) markNet(f, st);
    return ok;
  }
  function markNet(f, st) {
    if (f.kind === 'inet') { if (!o.netTy || (o.netTy === 4 ? f.type === 'IPv4' : f.type === 'IPv6')) found.net = true; if (st != null) found.states.add(st); }
  }
  const stateNum = (s) => (s.db === 'udp' ? (s.st === 'ESTAB' ? 1 : 7) : SS_NUM[s.st] ?? 7);
  function fdMatch(f) {
    const lbl = typeof f.fd === 'number' ? null : f.fd;
    const hit = o.fds.some((x) => (x.name ? lbl === x.name : typeof f.fd === 'number' && f.fd >= x.lo && f.fd <= x.hi));
    return o.fdTy === 'ex' ? !hit : hit;
  }
  function naMatch(f) {
    const s = f.sock;
    let any = false;
    for (const w of o.nwad) {
      if (w.proto && w.proto !== s.db) continue;
      const ends = [s.local, s.remote].filter((e) => e && e.a);
      for (const e of ends) {
        const fam = famOf(e.a);
        if (w.ft && w.ft !== fam.v) continue;
        if (w.addr && !(fam.v === w.addr.v && fam.n === w.addr.n)) continue;
        if (w.addr == null && w.addrs && !w.addrs.some((a) => a.v === fam.v && a.n === fam.n)) continue;
        if (w.sp >= 0 && !(e.port >= w.sp && e.port <= w.ep)) continue;
        if (w.sp < 0 && !w.addr && !w.addrs && !w.proto && !w.ft) continue;
        w.found = true; any = true;
      }
    }
    return any;
  }
  /** v4-mapped 的 IPv6 位址當成 IPv4 */
  const famOf = (a) => (a.v === 6 && a.n >> 32n === 0xffffn ? { v: 4, n: Number(a.n & 0xffffffffn) } : a);
  function nmMatch(f) {
    let hit = false;
    for (const s of sfile) {
      if (s.fs) { if (f.dev && !f.rdev && f.dev[0] === s.fs.dev[0] && f.dev[1] === s.fs.dev[1]) { s.found = true; hit = true; } continue; }
      if (f.kind === 'unix' && f.path && f.path === s.path) { s.found = true; hit = true; f.shown = s.name; continue; }
      const st = s.st;
      if (!st || !f.dev || f.ino == null) continue;
      if (st.chr) { if (f.rdev && f.dev[0] === st.rdev[0] && f.dev[1] === st.rdev[1] && f.ino === st.ino) { s.found = true; hit = true; f.shown = s.name; } continue; }
      if (!f.rdev && f.dev[0] === st.dev[0] && f.dev[1] === st.dev[1] && f.ino === st.ino) { s.found = true; hit = true; f.shown = s.name; }
    }
    return hit;
  }

  // ── 欄位 ──
  const fdText = (f) => (typeof f.fd === 'number' ? (f.fd >= 10000 ? '*' + String(f.fd % 1000).padStart(3, '0') : pad(f.fd, 4)) : f.fd === 'cwd' || f.fd === 'rtd' ? ' ' + f.fd : f.fd);
  const userText = (uid) => {
    if (o.utol) { const n = ctx.pwName(uid); if (n != null) return n.slice(0, 32); }
    return pad(uid, 8);
  };
  /** 檔案的旗標（/proc/PID/fdinfo/N 的 flags:） */
  function flagsOf(f) {
    if (typeof f.fd !== 'number') return null;
    const acc = f.mode === 'w' ? 1 : f.mode === 'u' ? 2 : 0, cx = f.fd > 2 ? 0o2000000 : 0;
    if (f.sock) return 2 | (f.sock.db === 'tcp' || f.sock.db === 'udp' ? 0o4000 : 0) | cx;
    if (f.type === 'a_inode') return (/inotify/.test(f.name) ? 0 : 2) | (/eventpoll|pidfd/.test(f.name) ? 0 : 0o4000) | 0o2000000;
    if (f.type === 'FIFO') return acc | cx;
    if (f.type === 'DIR') return 0o200000 | 0o100000 | cx;
    if (f.type === 'REG') return acc | (f.mode === 'w' ? 0o2000 : 0) | 0o100000 | cx;
    return acc | 0o100000 | cx;
  }
  const flagSym = (v) => {
    if (!v) return '';
    const out2 = [];
    let left = v;
    for (const [n, b] of PFF) if ((left & b) === b && b) { out2.push(n); left &= ~b; }
    if (left) out2.push('0x' + left.toString(16));
    return out2.join(',');
  };
  /** SIZE/OFF：大小、0t 位移，或空白 */
  function sizeOff(f) {
    const pseudoFd = typeof f.fd !== 'number';
    const isNode = f.type === 'REG' || f.type === 'DIR' || f.type === 'a_inode';
    let size = null, off = null;
    if (f.fd === 'DEL' || f.type === 'unknown' || f.nofd) return {};
    if (pseudoFd) { if (!o.offset && f.size != null && !(f.fd === 'mem' && f.type === 'CHR')) size = f.size; }
    else if (o.offset) off = f.type === 'REG' && f.mode === 'w' ? f.size : 0;
    else if (isNode) size = f.size;
    else if (!o.size) off = f.off ?? 0;
    return { size, off };
  }
  const offStr = (v) => { const s = `0t${v}`; return o.offDig && s.length > o.offDig + 2 ? '0x' + v.toString(16) : s; };
  const devText = (f) => (f.devch != null ? (f.devch.startsWith('0x') && !viewRoot ? '0x0000000000000000' : f.devch) : f.dev ? `${f.dev[0]},${f.dev[1]}` : '');
  const nodeText = (f) => (f.proto ? f.proto : f.ino != null ? String(f.ino) : '');
  /** NAME（printname）：名稱、網路的位址、TCP 的狀態 */
  function nameText(f, field) {
    if (f.kind === 'inet') {
      const s = f.sock;
      let t = addrText(s);
      if (!field && o.tcptpi) {
        const tp = tcptpi(s, false);
        t += (t ? ' ' : '') + tp;
      }
      return t;
    }
    if (f.kind === 'unix') {
      if (!field && o.tcptpi) return o.tcptpi & 1 ? f.name : f.name.replace(/ \(\w+\)$/, '') + ' ';
      return f.name.replace(/ \(\w+\)$/, '');
    }
    return safe(f.shown || f.name);
  }
  function addrText(s) {
    const part = (e) => {
      const a = famOf(e.a);
      const any = a.v === 4 ? a.n === 0 : a.n === 0n;
      let host;
      if (any) host = '*';
      else {
        const nm = o.host ? ctx.name(a) : null;
        host = nm || (a.v === 4 ? [24, 16, 8, 0].map((k) => (a.n >>> k) & 255).join('.') : `[${v6text(a.n)}]`);
      }
      const port = !e.port ? '*' : (o.port && servByPort(e.port, s.db)) || String(e.port);
      return `${host}:${port}`;
    };
    const lz = s.local && s.local.a && !(isZero(s.local.a) && !s.local.port);
    const rz = s.remote && s.remote.a && !(isZero(s.remote.a) && !s.remote.port);
    let t = lz ? part(s.local) : '';
    if (rz) t += '->' + part(s.remote);
    return t;
  }
  const isZero = (a) => (a.v === 4 ? a.n === 0 : a.n === 0n);
  /** print_tcptpi：TCP 的狀態、-T q 的佇列 */
  function tcptpi(s, field) {
    const parts = [];
    if (o.tcptpi & 1 && s.db === 'tcp') parts.push(field ? `ST=${TCP_ST[stateNum(s)]}` : TCP_ST[stateNum(s)]);
    if (o.tcptpi & 2) { parts.push(`QR=${s.rq || 0}`); parts.push(`QS=${s.st === 'LISTEN' ? 0 : s.wq || 0}`); }
    if (field) return parts;
    return parts.length ? `(${parts.join(' ')})` : '';
  }

  function columns(lp, res) {
    const rows = [];
    let anyTid = false;
    for (const l of lp) for (const { f } of l.files) {
      const so = sizeOff(f), ff = o.fsvFG ? flagsOf(f) : null;
      rows.push({
        cmd: l.p.comm || '(unknown)', pid: l.p.pid, tid: l.tid, tcmd: l.tcmd, user: userText(l.p.uid), ppid: l.p.ppid, pgid: l.p.pgid,
        fd: fdText(f), mode: f.mode || ' ', lock: f.lock && f.lock !== ' ' ? f.lock : ' ', type: f.type || '', ff: ff ? (o.fsvX ? `0x${ff.toString(16)};0x0` : flagSym(ff)) : '',
        dev: devText(f), so: so.size != null ? String(so.size) : so.off != null ? offStr(so.off) : '', nl: o.fnlink && f.nlink != null ? ' ' + f.nlink : '', node: nodeText(f), name: nameText(f, false),
      });
      if (l.tid) anyTid = true;
    }
    if (!rows.length) return;
    for (const r of rows) if (r.mode === ' ' && r.lock !== ' ') r.mode = '-';
    const slen = (s) => safe(s, 2).length;
    const W = {
      cmd: Math.max(7, ...rows.map((r) => Math.min(slen(r.cmd), o.cmdLim || Infinity))), pid: Math.max(3, ...rows.map((r) => String(r.pid).length)),
      tid: anyTid ? Math.max(3, ...rows.map((r) => (r.tid ? String(r.tid).length : 0))) : 0, tcmd: anyTid ? Math.max(7, ...rows.map((r) => (r.tcmd ? Math.min(slen(r.tcmd), o.cmdLim || Infinity) : 0))) : 0,
      user: Math.max(4, ...rows.map((r) => r.user.length)), fd: Math.max(2, ...rows.map((r) => r.fd.length + 2)), type: Math.max(4, ...rows.map((r) => r.type.length)),
      ff: Math.max(9, ...rows.map((r) => r.ff.length)), dev: Math.max(6, ...rows.map((r) => r.dev.length)), so: Math.max(o.offset ? 6 : o.size ? 4 : 8, ...rows.map((r) => r.so.length)),
      nl: Math.max(5, ...rows.map((r) => r.nl.length)), node: Math.max(4, ...rows.map((r) => r.node.length)),
      ppid: Math.max(4, ...rows.map((r) => String(r.ppid).length)), pgid: Math.max(4, ...rows.map((r) => String(r.pgid).length)),
    };
    let h = 'COMMAND'.padEnd(W.cmd).slice(0, Math.max(W.cmd, 7)) + ' ' + pad('PID', W.pid);
    if (anyTid) h += ' ' + pad('TID', W.tid) + ' ' + 'TASKCMD'.padEnd(W.tcmd);
    if (o.ppid) h += ' ' + pad('PPID', W.ppid);
    if (o.pgidCol) h += ' ' + pad('PGID', W.pgid);
    h += ' ' + pad('USER', W.user) + ' ' + pad('FD', W.fd - 2) + '   ' + pad('TYPE', W.type);
    if (o.fsvFG) h += ' ' + pad('FILE-FLAG', W.ff);
    h += ' ' + pad('DEVICE', W.dev) + ' ' + pad(o.offset ? 'OFFSET' : o.size ? 'SIZE' : 'SIZE/OFF', W.so);
    if (o.fnlink) h += ' ' + pad('NLINK', W.nl);
    h += ' ' + pad('NODE', W.node) + ' NAME';
    // 沒有 passwd 的 UID：量欄寬的時候每一行警告一次（都在標題前面），印的時候每一行前面再一次（-w 不印）
    const noPw = (r) => o.utol && o.warn && /^ *\d+$/.test(r.user);
    for (const r of rows) if (noPw(r)) res.err.push(`${PN}: no pwd entry for UID ${r.user.trim()}`);
    res.out.push(h);
    for (const r of rows) {
      if (noPw(r)) res.out.push({ err: `${PN}: no pwd entry for UID ${r.user.trim()}` });
      let s = safeN(r.cmd, W.cmd) + ' ' + pad(r.pid, W.pid);
      if (anyTid) s += ' ' + pad(r.tid ? r.tid : '', W.tid) + ' ' + safeN(r.tcmd || '', W.tcmd);
      if (o.ppid) s += ' ' + pad(r.ppid, W.ppid);
      if (o.pgidCol) s += ' ' + pad(r.pgid, W.pgid);
      s += ' ' + pad(r.user, W.user) + ' ' + pad(r.fd, W.fd - 2) + r.mode + r.lock + ' ' + pad(r.type, W.type);
      if (o.fsvFG) s += ' ' + pad(r.ff, W.ff);
      s += ' ' + pad(r.dev, W.dev) + ' ' + pad(r.so, W.so);
      if (o.fnlink) s += ' ' + pad(r.nl, W.nl);
      s += ' ' + pad(r.node, W.node) + ' ' + r.name;
      res.out.push(s);
    }
  }

  function fieldOut(lp, res) {
    const all = o.fsel === 'all', on = (k) => all ? !'rzZ'.includes(k) : o.fsel.has(k) || k === 'p';
    const T = o.term;
    const lines = [];
    let cur = '';
    const put = (k, v) => { cur += k + v + T; if (T === '\n') { lines.push(cur.slice(0, -1)); cur = ''; } };
    const endSet = () => { if (T !== '\n') { lines.push(cur); cur = ''; } };
    for (const l of lp) {
      const p = l.p;
      put('p', p.pid);
      if (l.tid && on('K')) put('K', l.tid);
      if (l.tid && on('M')) put('M', l.tcmd);
      if (on('g') && (o.pgidCol || all)) put('g', p.pgid);
      if (on('R') && (o.ppid || all)) put('R', p.ppid);
      if (on('c')) put('c', safe(p.comm));
      if (on('u')) put('u', p.uid);
      if (on('L') && o.utol) { const n = ctx.pwName(p.uid); if (n != null) put('L', n); else if (o.warn) { if (cur) { lines.push(cur); cur = ''; } lines.push({ err: `${PN}: no pwd entry for UID ${p.uid}` }); } }
      endSet();
      for (const { f } of l.files) {
        const so = sizeOff(f);
        if (on('f')) put('f', fdText(f).trim());
        if (on('a')) put('a', f.mode || ' ');
        if (on('l')) put('l', f.lock || ' ');
        if (on('t') && f.type) put('t', f.type);
        if (on('G') && o.fsvFG) { const ff = flagsOf(f); if (ff) put('G', o.fsvX ? `0x${ff.toString(16)};0x0` : flagSym(ff)); }
        if (on('d') && f.devch != null) put('d', devText(f));
        if (on('D') && f.dev && f.devch == null) put('D', '0x' + makedev(...(f.rdev ? (f.path && f.path.startsWith('/dev/pts/') ? FSDEV.devpts : FSDEV.devtmpfs) : f.dev)).toString(16));
        if (on('s') && so.size != null) put('s', so.size);
        if (on('o') && so.off != null) put('o', offStr(so.off));
        if (on('i') && f.ino != null && !f.proto) put('i', f.ino);
        if (on('k') && o.fnlink && f.nlink != null && !f.sock) put('k', f.nlink);
        if (on('P') && f.proto) put('P', f.proto);
        if (on('n')) put('n', nameText(f, true));
        if (on('T') && f.sock && (f.kind === 'inet' || f.kind === 'unix')) {
          if (f.kind === 'unix') { if (o.tcptpi & 1) put('T', `ST=${f.ustate}`); }
          else for (const x of tcptpi(f.sock, true)) put('T', x);
        }
        endSet();
      }
    }
    res.out.push(...lines);
  }

  // ── 選項的值 ──
  function cmdRx(v) {
    const end = v.lastIndexOf('/');
    if (end <= 0) { E(`regexp doesn't end with '/': ${safe(v)}`); return false; }
    const re = v.slice(1, end), mods = v.slice(end + 1);
    let ok = true, b = false, i = false, x = false;
    for (const ch of mods) {
      if (ch === 'b') { if (b) { E(`b regexp modifier already used: ${safe(v)}`); ok = false; } else if (x) { E(`b and x regexp modifiers conflict: ${safe(v)}`); ok = false; } b = true; }
      else if (ch === 'i') { if (i) { E(`i regexp modifier already used: ${safe(v)}`); ok = false; } i = true; }
      else if (ch === 'x') { if (x) { E(`x regexp modifier already used: ${safe(v)}`); ok = false; } else if (b) { E(`b and x regexp modifiers conflict: ${safe(v)}`); ok = false; } x = true; }
      else { E(`invalid regexp modifier: ${safe(ch)}`); ok = false; }
    }
    if (!ok) return false;
    try { o.cmdRx.push({ re: new RegExp(b ? re.replace(/\\([(){}|+?])/g, '$1') : re, i ? 'i' : ''), text: re, found: false }); }
    catch { E(`regexp error: ${v}: Invalid regular expression`); return false; }
    return true;
  }
  function enterFd(v) {
    if (v == null || v === '') { E('no file descriptor specified'); return false; }
    let ok = true;
    for (const raw of v.split(',')) {
      if (!raw) continue;
      const ex = raw[0] === '^', item = ex ? raw.slice(1) : raw;
      let ent;
      if (item.includes('-')) {
        const m = item.match(/^(\d*)-(\d*)$/);
        if (item[0] === '-' || item.endsWith('-')) { E(`illegal FD range for -d: ${item}`); ok = false; continue; }
        if (!m) { E(`non-digit in -d FD range: ${item}`); ok = false; continue; }
        if (+m[1] >= +m[2]) { E(`-d FD range's low >= its high: ${item}`); ok = false; continue; }
        ent = { lo: +m[1], hi: +m[2] };
      } else if (/^\d+$/.test(item)) ent = { lo: +item, hi: +item };
      else if (item === 'fd') ent = { lo: 0, hi: 2147483647 };
      else ent = { name: item };
      const ty = ex ? 'ex' : 'in';
      if (o.fdTy && o.fdTy !== ty) { if (o.warn) E(`${ex ? 'exclude' : 'include'} in an ${o.fdTy === 'ex' ? 'exclude' : 'include'} -d list: ${raw}`); ok = false; continue; }
      o.fdTy = ty;
      if (!o.fds.some((x) => x.name === ent.name && x.lo === ent.lo && x.hi === ent.hi)) o.fds.push(ent);
    }
    return ok;
  }
  function enterId(kind, v, list) {
    const what = kind === 'PID' ? 'process ID' : 'process group ID';
    if (v == null) { E(`no ${what} specified`); return false; }
    const items = [];
    for (const raw of v.split(',')) {
      const ex = raw[0] === '^', s = ex ? raw.slice(1) : raw;
      if (!/^\d*$/.test(s)) { E(`illegal ${what}: ${v}`); return false; }
      items.push({ id: +s || 0, ex });
    }
    let ok = true;
    for (const it of items) {
      if (list.some((x) => x.id === it.id && x.ex !== it.ex)) { E(`${kind} ${it.id} has been included and excluded.`); ok = false; continue; }
      if (!list.some((x) => x.id === it.id && x.ex === it.ex)) list.push(it);
    }
    return ok;
  }
  function enterUid(v) {
    if (v == null) { E('no UIDs specified'); return false; }
    let ok = true;
    for (const raw of v.split(',')) {
      const ex = raw[0] === '^', s = ex ? raw.slice(1) : raw;
      let uid, name = null;
      if (/^\d*$/.test(s)) uid = +s || 0;
      else {
        if (s.length > 32) { E(`-u login name > 32 characters: ${raw.slice(0, 32)}`); ok = false; continue; }
        uid = ctx.uidOf(s);
        if (uid == null) { E(`can't get UID for ${s}`); ok = false; continue; }
        name = s;
      }
      if (o.uids.some((x) => x.uid === uid && x.ex !== ex)) { E(`UID ${uid} has been included and excluded.`); ok = false; continue; }
      if (!o.uids.some((x) => x.uid === uid && x.ex === ex)) o.uids.push({ uid, ex, name });
    }
    return ok;
  }
  function enterState(v) {
    const m = v.match(/^(tcp|udp):(.*)$/i);
    if (!m) { E(`unknown -s protocol: "${v}"`); return false; }
    const P = m[1].toUpperCase();
    if (!m[2]) { E(`no ${P} state names in: ${v}`); return false; }
    if (P === 'UDP') { E(`no UDP state names available: ${v}`); return false; }
    let ok = true;
    for (const raw of m[2].split(',')) {
      const ex = raw[0] === '^', s = ex ? raw.slice(1) : raw;
      if (!s) { E(`NULL ${P} state name in: ${v}`); ok = false; continue; }
      const n = TCP_ST.indexOf(s.toUpperCase());
      if (n < 0) { E(`unknown ${P} state name: ${s}`); ok = false; continue; }
      const set = ex ? o.states.tcp.exc : o.states.tcp.inc;
      if (set.has(n)) { E(`duplicate ${P} ${ex ? 'ex' : 'in'}clusion: ${s}`); ok = false; continue; }
      set.add(n);
    }
    return ok;
  }
  function enterNet(v) {
    const spec = safe(v);
    const bad2 = (m) => { E(`${m}: -i ${spec}`); return false; };
    let s = v, ft = 0;
    if (s[0] === '4' || s[0] === '6') {
      ft = +s[0]; s = s.slice(1);
      if (!s) {
        if (!o.net) { o.net = true; o.netTy = ft; } else if (o.netTy && o.netTy !== ft) o.netTy = 0; else if (!o.netTy) o.netTy = ft;
        return true;
      }
    } else if (o.net) ft = o.netTy;
    const pm = s.match(/^[^@:]*/)[0];
    let proto = null;
    if (pm) {
      if (!/^(tcp|udp|udplite)$/i.test(pm)) { E(`unknown protocol name (${safe(pm)}) in: -i ${spec}`); return false; }
      proto = pm.toLowerCase();
      s = s.slice(pm.length);
    }
    let addrs = null;
    if (s[0] === '@') {
      const hm = s.slice(1).match(/^(\[[^\]]*\]?|[^:]*)/)[0];
      if (!hm) return bad2('unacceptable Internet address in');
      s = s.slice(1 + hm.length);
      const q4 = hm.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
      if (q4 && q4.slice(1).every((x) => +x <= 255)) {
        if (ft === 6) return bad2('IPv4 addresses are prohibited');
        addrs = [{ v: 4, n: q4.slice(1).reduce((a, x) => ((a << 8) | +x) >>> 0, 0) }];
      } else if (hm[0] === '[') {
        if (ft === 4) return bad2('IPv6 addresses are prohibited');
        const n6 = hm.endsWith(']') ? parse6(hm.slice(1, -1)) : null;
        if (n6 == null || n6 === 0n) return bad2('unacceptable Internet address in');
        const f = famOf({ v: 6, n: n6 });
        if (f.v === 4 && ft === 6) return bad2('IPv4 addresses are prohibited');
        addrs = [f];
      } else {
        const r = (ctx.resolve(hm) || []).filter((a) => !ft || a.v === ft);
        if (!r.length) { E(`unknown host name (${safe(hm)}) in: -i ${spec}`); return false; }
        addrs = r.map(famOf);
      }
    }
    let sp = -1, ranges = [];
    if (s) {
      if (s[0] !== ':' || s.length === 1) return bad2('unacceptable port specification in');
      for (const item of s.slice(1).split(',')) {
        if (!item) return bad2('invalid service name');
        const m = item.match(/^(\d+)(?:-(.*))?$/);
        let lo, hi;
        if (m) {
          lo = +m[1];
          if (m[2] == null) hi = lo;
          else if (/^\d+$/.test(m[2])) hi = +m[2];
          else if (m[2] === '' || /-/.test(m[2])) return bad2('unacceptable port specification in');
          else { const p = svc(m[2], proto, spec); if (p == null) return false; hi = p; }
          if (hi < lo) return bad2('unacceptable port specification in');
        } else if (/^\d/.test(item)) return bad2('unacceptable port specification in');
        else { const p = svc(item, proto, spec); if (p == null) return false; lo = hi = p; }
        ranges.push([lo, hi]);
      }
      sp = 0;
    }
    if (!proto && !addrs && sp < 0) return bad2('incomplete Internet address specification');
    const ents = [];
    for (const a of addrs || [null]) for (const r of ranges.length ? ranges : [[-1, -1]]) ents.push({ proto, ft: a ? a.v : ft, addr: a, addrs: null, sp: r[0], ep: r[1], arg: v, found: false });
    if (o.nwad.length + ents.length > 100) { E(`network address limit (100) exceeded: -i ${spec}`); return false; }
    o.nwad.unshift(...ents);
    return true;
  }
  function svc(name, proto, spec) {
    if (proto) {
      const p = getservbyname(name, proto === 'udplite' ? 'udp' : proto);
      if (p == null) { E(`unknown service ${safe(name)} for ${proto} in: -i ${spec}`); return null; }
      return p;
    }
    const t = getservbyname(name, 'tcp'), u = getservbyname(name, 'udp');
    if (t == null && u == null) { E(`unknown service ${safe(name)} in: -i ${spec}`); return null; }
    if (t != null && u != null && t !== u) { E(`TCP=${t} and UDP=${u} ${name} ports conflict;`); err.push(`      specify "tcp:${name}" or "udp:${name}": -i ${spec}`); return null; }
    return t ?? u;
  }
  function enterDir(v, descend) {
    if (v == null || v === '' || isOpt(v)) { if (o.warn) E(`${descend ? '+D' : '+d'} not followed by a directory path`); return false; }
    const abs = normPath(v.startsWith('/') ? v : `${ctx.cwd.replace(/\/$/, '')}/${v}`);
    const st = ctx.stat(abs);
    if (!st.ok) { if (o.warn) err.push(`${PN}: WARNING: can't stat(${v}): ${st.err}`); return false; }
    if (!st.dir) { if (o.warn) err.push(`${PN}: WARNING: not a directory: ${v}`); return false; }
    const items = [{ name: v, st, path: abs, found: false }];
    for (const p of ctx.list(abs, descend)) {
      const s2 = ctx.stat(p);
      if (!s2.ok) continue;
      items.push({ name: v.replace(/\/+$/, '') + p.slice(abs.length), st: s2, path: p, found: false });
    }
    o.dirs.push({ items });
    return true;
  }

  // ── 結束：-V 的報告、結束狀態（main.c:1590-1848） ──
  function finish() {
    const rep = [];
    let rv = 0;
    const fail = () => { if (o.searchErr) rv = 1; };
    for (const x of o.cmds) if (!x.found) { fail(); if (o.verbose) rep.push(`${PN}: command not located: ${safe(x.s)}`); }
    for (const r of o.cmdRx) if (!r.found) { fail(); if (o.verbose) rep.push(`${PN}: no command found for regex: ${safe(r.text)}`); }
    for (const s of sfile) if (!s.found) { fail(); if (o.verbose) rep.push(`${PN}: no ${s.fs ? 'file system ' : 'file '}use located: ${safe(s.aname || s.name)}`); }
    const seenArg = new Set();
    for (const w of o.nwad) {
      if (seenArg.has(w.arg)) continue;
      if (o.nwad.filter((x) => x.arg === w.arg).some((x) => x.found)) { seenArg.add(w.arg); continue; }
      seenArg.add(w.arg); fail(); if (o.verbose) rep.push(`${PN}: Internet address not located: ${safe(w.arg)}`);
    }
    if (o.net && !found.net) { fail(); if (o.verbose) rep.push(`${PN}: no Internet files located`); }
    for (const st of [...o.states.tcp.inc].sort((a, b) => a - b)) if (!found.states.has(st)) { fail(); if (o.verbose) rep.push(`${PN}: TCP state not located: ${TCP_ST[st]}`); }
    if (o.nfs) { fail(); if (o.verbose) rep.push(`${PN}: no NFS files located`); }
    for (const x of o.pids) if (!x.ex && !found.pids.has(x.id)) { fail(); if (o.verbose) rep.push(`${PN}: process ID not located: ${x.id}`); }
    if (o.task && !found.task) { /* 有 task 才算找到：下面 again() 記 */ }
    for (const x of o.pgids) if (!x.ex && !found.pgids.has(x.id)) { fail(); if (o.verbose) rep.push(`${PN}: process group ID not located: ${x.id}`); }
    for (const x of o.uids) if (!x.ex && !found.uids.has(x.uid)) { fail(); if (o.verbose) rep.push(x.name ? `${PN}: login name (UID ${x.uid}) not located: ${x.name}` : `${PN}: user ID not located: ${x.uid}`); }
    if (!rv && o.rpt && o.rpt.plus && !everListed) rv = 1;
    if (!rv && o.errStat) rv = 1;
    return { out: rep, code: rv };
  }

  let everListed = false;
  const first = iteration();
  if (first.n) everListed = true;
  const res = { out: first.out, err: [...err, ...first.err], hints, n: first.n, rep: null, code: 0 };
  if (o.task) found.task = first.n > 0;
  if (o.rpt) {
    res.rep = { t: o.rpt.t, count: o.rpt.count, plus: o.rpt.plus, marker: () => (o.field ? 'm' + (o.rpt.fmt ? ctx.strftime(o.rpt.fmt) : '') : o.rpt.fmt ? ctx.strftime(o.rpt.fmt) : '=======') };
    res.again = () => { const r = iteration(); if (r.n) everListed = true; return r; };
    res.finish = finish;
    return res;
  }
  const f = finish();
  res.out.push(...f.out);
  res.code = f.code;
  return res;
}

const normPath = (p) => {
  const out = [];
  for (const seg of String(p).split('/')) { if (!seg || seg === '.') continue; if (seg === '..') out.pop(); else out.push(seg); }
  return '/' + out.join('/');
};
function parse6(s) {
  const t = String(s).toLowerCase();
  let head = t, tail = '';
  if (t.includes('::')) { [head, tail] = t.split('::'); if (tail.includes('::')) return null; }
  const conv = (x) => {
    if (!x) return [];
    const parts = x.split(':'), out = [];
    for (const p of parts) {
      if (/^\d+\.\d+\.\d+\.\d+$/.test(p)) { const b = p.split('.').map(Number); if (b.some((y) => y > 255)) return null; out.push((b[0] << 8) | b[1], (b[2] << 8) | b[3]); continue; }
      if (!/^[0-9a-f]{1,4}$/.test(p)) return null;
      out.push(parseInt(p, 16));
    }
    return out;
  };
  const h = conv(head), tl = conv(tail);
  if (!h || !tl) return null;
  const fill = t.includes('::') ? 8 - h.length - tl.length : 0;
  if (fill < 0 || (!t.includes('::') && h.length !== 8)) return null;
  const all = [...h, ...Array(fill).fill(0), ...tl];
  return all.reduce((a, x) => (a << 16n) | BigInt(x), 0n);
}
/** IPv6 位址的文字（inet_ntop：最長的一串 0 縮成 ::） */
function v6text(n) {
  const w = []; for (let i = 7; i >= 0; i--) w.push(Number((n >> BigInt(i * 16)) & 0xffffn));
  if (w.slice(0, 5).every((x) => x === 0) && w[5] === 0xffff) return `::ffff:${w[6] >> 8}.${w[6] & 255}.${w[7] >> 8}.${w[7] & 255}`;
  let bs = -1, bl = 0;
  for (let i = 0; i < 8;) { if (w[i] !== 0) { i++; continue; } let j = i; while (j < 8 && w[j] === 0) j++; if (j - i > bl && j - i > 1) { bs = i; bl = j - i; } i = j; }
  const hx = w.map((x) => x.toString(16));
  if (bs < 0) return hx.join(':');
  return `${hx.slice(0, bs).join(':')}::${hx.slice(bs + bl).join(':')}`;
}
