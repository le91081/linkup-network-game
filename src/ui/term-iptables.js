// Ubuntu 24.04 的 iptables 1.8.10（nf_tables 後端：/usr/sbin/iptables → /etc/alternatives/iptables → iptables-nft → xtables-nft-multi）。
// 照原始碼做：xtables-nft-multi 的 subcmd_main、xshared.c 的 do_parse（getopt_long 的長選項表隨著 -m / -j 長大）、xtables.c 的 do_commandx、
// nft-cmd.c 排指令、nft.c 的 nft_prepare（快取上的檢查：ENOENT、E2BIG、EEXIST …）與 nft_action（核心回的錯：xt 擴充模組的檢查、跳躍迴圈 …）、
// xtables-save.c、xtables-restore.c。印東西的那一半在 ui/term-ipt-list.js；擴充模組在 ui/term-xt.js；規則本身在 engine/netfilter.js。
//
// xtablesRun(argv, ctx) → { lines: [{ t, e（stderr）, h（遊戲的說明） }], code, changed }
//   ctx = { dev, state, root（有沒有 sudo）, ctime()（ctime(3) 的樣子）, rname(位址, v6)（getnameinfo：名字或 null）, fwd(名字, v6)（getaddrinfo：[位址…]）,
//           readFile(路徑) → { lines } | { err }, writeFile(路徑, lines) → '' | 錯誤訊息, stdin（管線、< 檔案給的那幾行；沒有是 null） }
import { Getopt } from './term-getopt.js';
import { XT, findMatch, findTarget, otherMatch, otherTarget, STD_TARGETS, strtoui, numIp4 } from './term-xt.js';
import { BUILTIN, ETC_PROTO, nfWork, nfCommit, tableOf, tableMut, chainOf, nextHandle, cntOf, cntSet, protoNum, ruleSpec } from '../engine/netfilter.js';
import { jrAdd } from '../engine/jrlog.js';
import { fmtIp } from '../engine/ip.js';
import { parseIp6, fmtIp6 } from '../engine/ip6.js';
import { IPT_VER, Exit, Out, HOOKS, viewOf, findChain, refsOf, listRules, listSave, saveTable, assertCompat, helpText, ruleLine, targetX, protoToName, asIpt, FMT_PRINT_RULE, F } from './term-ipt-list.js';
import { NftParseFail } from './ipt-nft.js';

// ───────────── 程式的名字（xtables-nft-multi 的 multi_subcommands） ─────────────
const SUBCMDS = ['iptables-xml', 'xml', 'iptables', 'iptables-nft', 'main4', 'save4', 'restore4', 'iptables-save', 'iptables-restore', 'iptables-nft-save', 'iptables-nft-restore',
  'ip6tables', 'ip6tables-nft', 'main6', 'save6', 'restore6', 'ip6tables-save', 'ip6tables-restore', 'ip6tables-nft-save', 'ip6tables-nft-restore',
  'iptables-translate', 'ip6tables-translate', 'iptables-restore-translate', 'ip6tables-restore-translate',
  'arptables', 'arptables-nft', 'arptables-restore', 'arptables-nft-restore', 'arptables-save', 'arptables-nft-save',
  'ebtables-translate', 'ebtables', 'ebtables-restore', 'ebtables-save', 'ebtables-nft', 'ebtables-nft-restore', 'ebtables-nft-save', 'xtables-monitor'];
const KIND = { iptables: 'main4', 'iptables-nft': 'main4', main4: 'main4', ip6tables: 'main6', 'ip6tables-nft': 'main6', main6: 'main6',
  'iptables-save': 'save4', 'iptables-nft-save': 'save4', save4: 'save4', 'ip6tables-save': 'save6', 'ip6tables-nft-save': 'save6', save6: 'save6',
  'iptables-restore': 'restore4', 'iptables-nft-restore': 'restore4', restore4: 'restore4', 'ip6tables-restore': 'restore6', 'ip6tables-nft-restore': 'restore6', restore6: 'restore6' };
/** /usr/sbin 裡 iptables 套件（1.8.10-3ubuntu2）放的程式：nft 的、legacy 的、iptables-apply */
export const IPT_PROGS = new Set([...SUBCMDS.filter((n) => !['xml', 'main4', 'save4', 'restore4', 'main6', 'save6', 'restore6'].includes(n)), 'xtables-nft-multi', 'xtables-legacy-multi',
  'iptables-legacy', 'iptables-legacy-save', 'iptables-legacy-restore', 'ip6tables-legacy', 'ip6tables-legacy-save', 'ip6tables-legacy-restore', 'iptables-apply']);
/** 會從標準輸入讀東西的（管線的右邊） */
export const IPT_STDIN = new Set(['iptables-restore', 'ip6tables-restore', 'iptables-nft-restore', 'ip6tables-nft-restore', 'iptables-legacy-restore', 'ip6tables-legacy-restore', 'iptables-restore-translate', 'ip6tables-restore-translate']);
const basename = (s) => String(s).replace(/\/+$/, '').split('/').pop();

// ───────────── 常數 ─────────────
const CMD = { NONE: 0, INSERT: 1, DELETE: 2, DELETE_NUM: 4, REPLACE: 8, APPEND: 16, LIST: 32, FLUSH: 64, ZERO: 128, NEW_CHAIN: 256, DELETE_CHAIN: 512, SET_POLICY: 1024, RENAME_CHAIN: 2048, LIST_RULES: 4096, ZERO_NUM: 8192, CHECK: 16384 };
const cmd2char = (c) => { let i = 0; for (; c > 1; c >>>= 1) i++; return 'IDDRALFZNXPESZC'[i]; };
const OPT = { NUMERIC: 1, SOURCE: 2, DESTINATION: 4, PROTOCOL: 8, JUMP: 16, VERBOSE: 32, EXPANDED: 64, VIANAMEIN: 128, VIANAMEOUT: 256, LINENUMBERS: 512, COUNTERS: 1024, FRAGMENT: 2048 };
const OPTCH = 'nsdpjvxio0cf';
const opt2char = (o) => { let i = 0; while ((1 << i) !== o) i++; return OPTCH[i]; };
/** 哪些選項前面可以放 !（inverse_for_options）：-s -d -p -i -o -f */
const INV = { 2: 1, 4: 2, 8: 4, 128: 8, 256: 16, 2048: 32 };
const INVB = { SRC: 1, DST: 2, PROTO: 4, IN: 8, OUT: 16, FRAG: 32 };
/** commands_v_options：每個指令（位元的順序）與 n s d p j v x i o 0 c f 的關係（x 是不行） */
const LEGAL = ['x     x  x  ', 'x     x  xx ', 'xxxxx xxxxxx', 'x     x  x  ', 'x     x  x  ', ' xxxx  xx xx', 'xxxxx xxxxxx', 'xxxxx xxxxxx', 'xxxxx xxxxxx', 'xxxxx xxxxxx', 'xxxxx xxxx x', 'xxxxx xxxxxx', 'xxxxx xxxxxx', 'xxxxx xxxxxx', 'x     x  xx '];
const E = { EPERM: 1, ENOENT: 2, ENXIO: 6, E2BIG: 7, EBUSY: 16, EEXIST: 17, EINVAL: 22, EMLINK: 31, ELOOP: 40, EOPNOTSUPP: 95 };
const STRERR = { 0: 'Success', 1: 'Operation not permitted', 2: 'No such file or directory', 6: 'No such device or address', 7: 'Argument list too long', 12: 'Cannot allocate memory', 16: 'Device or resource busy', 17: 'File exists', 22: 'Invalid argument', 31: 'Too many links', 38: 'Function not implemented', 39: 'Directory not empty', 40: 'Too many levels of symbolic links', 92: 'Protocol not available', 95: 'Operation not supported' };
/** nft_strerror：先找「這個函式的這個 errno」，再找通用的，都沒有就是 strerror */
const NFT_ERR = [['chain_del', 39, 'Chain is not empty'], ['chain_del', 16, 'Directory not empty'], ['chain_del', 31, "Can't delete chain with references left"], ['chain_user_add', 17, 'Chain already exists'],
  ['chain_user_rename', 17, 'File exists'], ['rule_insert', 7, 'Index of insertion too big'], ['rule_check', 2, 'Bad rule (does a matching rule exist in that chain?)'],
  ['rule_replace', 7, 'Index of replacement too big'], ['rule_delete_num', 7, 'Index of deletion too big'], ['rule_delete', 2, 'Bad rule (does a matching rule exist in that chain?)'],
  ['chain_set', 2, 'Bad built-in chain name'], ['chain_set', 22, 'Bad policy name'], ['chain_set', 6, 'Bad table name'], [null, 40, 'Loop found in table'], [null, 1, 'Permission denied (you must be root)'],
  [null, 0, 'Incompatible with this kernel'], [null, 92, 'iptables who? (do you need to insmod?)'], [null, 38, 'Will be implemented real soon.  I promise ;)'], [null, 12, 'Memory allocation problem'],
  [null, 2, 'No chain/target/match by that name']];
const nftStrerror = (fn, e) => { const x = NFT_ERR.find(([f, n]) => (!f || f === fn) && n === e); return x ? x[2] : STRERR[e] || `Unknown error ${e}`; };
const ALL6 = (1n << 128n) - 1n;
const HOOKN = { PREROUTING: 0, INPUT: 1, FORWARD: 2, OUTPUT: 3, POSTROUTING: 4 };
const maskOfHooks = (list) => list.reduce((a, h) => a | (1 << HOOKN[h]), 0);
const hooksText = (mask) => HOOKS.filter((h, i) => mask & (1 << i)).join('/');
const clone = (x) => JSON.parse(JSON.stringify(x));

/** sscanf "%i"（-w）：開頭的空白、正負號、0x、0 開頭的八進位；後面多的字不管 */
function scanI(s) {
  const m = /^\s*([+-]?)(0[xX][0-9a-fA-F]+|0[0-7]*|[1-9][0-9]*)/.exec(String(s));
  if (!m) return null;
  const v = /^0[xX]/.test(m[2]) ? parseInt(m[2], 16) : m[2].length > 1 && m[2][0] === '0' ? parseInt(m[2], 8) : parseInt(m[2], 10);
  return m[1] === '-' ? -v : v;
}
/** sscanf "%u" / "%llu"：十進位，負號會繞回去 */
function scanU(s, bits) {
  const m = /^\s*([+-]?)(\d+)/.exec(String(s));
  if (!m) return null;
  const mod = 2 ** bits, v = Number(m[2]) % mod;
  return m[1] === '-' && v ? mod - v : v;
}
/** inet_pton(AF_INET6)：最後一段可以是 IPv4 的寫法（::ffff:1.2.3.4） */
function inet6(s) {
  const str = String(s), k = str.lastIndexOf(':');
  if (k >= 0 && str.slice(k + 1).includes('.')) {
    const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(str.slice(k + 1));
    if (!v4 || v4.slice(1).some((x) => +x > 255)) return null;
    const hi = ((+v4[1] << 8) | +v4[2]).toString(16), lo = ((+v4[3] << 8) | +v4[4]).toString(16);
    return parseIp6(str.slice(0, k + 1) + hi + ':' + lo);
  }
  return parseIp6(str);
}
function bits4(m) { for (let b = 0; b <= 32; b++) if ((b ? (0xffffffff << (32 - b)) >>> 0 : 0) === m) return b; return -1; }
function bits6(m) { for (let b = 0; b <= 128; b++) if ((b ? (ALL6 << BigInt(128 - b)) & ALL6 : 0n) === m) return b; return -1; }

// ───────────── 一次執行（程式的狀態） ─────────────
class Run {
  constructor(ctx, prog, fam) {
    this.ctx = ctx; this.io = new Out(); this.prog = prog; this.fam = fam; this.v6 = fam === 'ip6';
    this.line = -1; // libxtables 的 line：iptables-restore 讀到第幾行（錯誤訊息的 Error occurred at line）
    this.restore = false; this.noflush = false;
    this.nf = null; this.cmds = []; this.objs = []; this.klog = []; this.fn = null; this.errno = 0; this.lineno = 0; this.changed = false;
  }
  /** xtables_exit_error */
  die(status, msg) {
    const p = this.prog;
    this.io.err(`${p} v${IPT_VER}: ${msg}\n`);
    if (status === 2) {
      if (this.line !== -1) this.io.err(`Error occurred at line: ${this.line}\n`);
      this.io.err(`Try \`${p} -h' or '${p} --help' for more information.\n`);
    } else if (status === 3) this.io.err(`Perhaps ${p} or your kernel needs to be upgraded.\n`);
    throw new Exit(status);
  }
  tryhelp(status) {
    if (this.line !== -1) this.io.err(`Error occurred at line: ${this.line}\n`);
    this.io.err(`Try \`${this.prog} -h' or '${this.prog} --help' for more information.\n`);
    throw new Exit(status);
  }
  unsup(what) {
    this.io.hint(`這個模擬的 ${this.prog} 沒有做 ${what}（真的 iptables 1.8.10 有這個擴充模組）`);
    throw new Exit(2);
  }
}

// ───────────── do_parse ─────────────
const OPTSTRING = '-:A:C:D:E:F::I:L::M:N:P:VX::Z::c:d:i:j:o:p:s:t:R:S::W::46bfg:h::m:nvw::x';
const L = (name, has, val) => ({ name, has, val: typeof val === 'string' ? val.charCodeAt(0) : val });
const BASE_LONGS = [L('append', 1, 'A'), L('delete', 1, 'D'), L('check', 1, 'C'), L('insert', 1, 'I'), L('replace', 1, 'R'), L('list', 2, 'L'), L('list-rules', 2, 'S'), L('flush', 2, 'F'), L('zero', 2, 'Z'),
  L('new-chain', 1, 'N'), L('delete-chain', 2, 'X'), L('rename-chain', 1, 'E'), L('policy', 1, 'P'), L('source', 1, 's'), L('destination', 1, 'd'), L('src', 1, 's'), L('dst', 1, 'd'),
  L('protocol', 1, 'p'), L('in-interface', 1, 'i'), L('jump', 1, 'j'), L('table', 1, 't'), L('match', 1, 'm'), L('numeric', 0, 'n'), L('out-interface', 1, 'o'), L('verbose', 0, 'v'),
  L('wait', 2, 'w'), L('wait-interval', 2, 'W'), L('exact', 0, 'x'), L('fragments', 0, 'f'), L('version', 0, 'V'), L('help', 2, 'h'), L('line-numbers', 0, '0'), L('modprobe', 1, 'M'),
  L('set-counters', 1, 'c'), L('goto', 1, 'g'), L('ipv4', 0, '4'), L('ipv6', 0, '6')];

/** xtables_parse_protocol */
function parseProtocol(R, s) {
  const n = strtoui(s, 0, 255);
  if (n != null) return n;
  if (s === 'all') return 0;
  const e = R.etcProto(s);
  if (e != null) return e;
  const c = [['tcp', 6], ['sctp', 132], ['udp', 17], ['udplite', 136], ['icmp', 1], ['ipv6-icmp', 58], ['icmpv6', 58], ['esp', 50], ['ah', 51], ['mobility-header', 135], ['ipv6-mh', 135], ['mh', 135]].find(([k]) => k === s);
  if (c) return c[1];
  return R.die(2, `unknown protocol "${s}" specified`);
}
/** chain 名字（assert_valid_chain_name） */
function assertChainName(R, name) {
  if (name.length >= 29) R.die(2, `chain name \`${name}' too long (must be under 29 chars)`);
  if (name[0] === '-' || name[0] === '!') R.die(2, `chain name not allowed to start with \`${name[0]}'\n`);
  if (isTargetName(R.fam, name)) R.die(2, 'chain name may not clash with target name\n');
  if (/\s/.test(name)) R.die(2, `Invalid chain name \`${name}'`);
}
const isTargetName = (fam, n) => STD_TARGETS.has(n) || !!findTarget(n, fam) || otherTarget(n, fam);
function parseTargetName(R, s) {
  if (s.length < 1) R.die(2, 'Invalid target name (too short)');
  if (s.length >= 29) R.die(2, `Invalid target name \`${s}' (28 chars max)`);
  if (/\s/.test(s)) R.die(2, `Invalid target name \`${s}'`);
  return s;
}

/**
 * xshared.c 的 do_parse（加上 ipv4_post_parse / ipv6_post_parse）。回傳 { P（指令、鏈、表…）, cs（比對、目標、選項）, A（位址、介面、計數…） }
 */
function doParse(R, argv) {
  const fam = R.fam, v6 = R.v6;
  const P = { command: 0, chain: null, newname: null, policy: null, rulenum: 0, table: 'filter' };
  const A = { invflags: 0, proto: 0, protocol: null, s: null, d: null, i: null, o: null, pcnt: null, bcnt: null, pc: 0, bc: 0, wait: 0, gotoSet: false, frag: false, saddrs: [], daddrs: [] };
  const cs = { options: 0, jumpto: '', target: null, matches: [], protoUsed: false, verbose: 0 };
  let invert = false, tableSet = false, waitIntervalSet = false, longs = BASE_LONGS.slice(), nextOff = 256;
  const g = new Getopt(argv, OPTSTRING, { opterr: false });
  const hasArg = () => g.optind < argv.length && argv[g.optind][0] !== '-' && argv[g.optind][0] !== '!';
  const die = (s, m) => R.die(s, m);
  const merge = (opts) => {
    const off = nextOff;
    nextOff += 256;
    longs = [...BASE_LONGS, ...opts.map((o) => ({ name: o.name, has: o.has ? 1 : 0, val: off + o.id })), ...longs.slice(BASE_LONGS.length)];
    return off;
  };
  const addCommand = (cmd, others) => {
    if (invert) die(2, "unexpected '!' flag");
    if (P.command & ~others) die(2, `Cannot use -${cmd2char(cmd)} with -${cmd2char(P.command & ~others)}\n`);
    P.command |= cmd;
  };
  const setOption = (o) => {
    if (cs.options & o) die(2, `multiple -${opt2char(o)} flags not allowed`);
    cs.options |= o;
    if (invert) {
      if (!INV[o]) die(2, `cannot have ! before -${opt2char(o)}`);
      A.invflags |= INV[o];
    }
  };
  const parseRulenum = (s) => { const n = strtoui(s, 1, 2147483647); if (n == null) die(2, `Invalid rule number \`${s}'`); return n; };
  // 擴充模組：用到一次就把它的選項加進 getopt 的表（同一個模組再用一次是複製一份，共用同一段選項；前面的那一份不再收選項）
  const addMatch = (e, viaProto) => {
    const prev = cs.matches.filter((x) => x.e === e);
    for (const x of prev) x.completed = true;
    const inst = { e, m: e.init(fam), xflags: new Set(), mflags: 0, completed: false, off: 0 };
    inst.off = prev.length && !viaProto ? prev[0].off : merge(e.opts);
    cs.matches.push(inst);
    return inst;
  };
  const mkX = (inst, ext) => ({
    err: (m) => die(2, m), warn: (m) => R.io.err(m + '\n'), unsup: (w) => R.unsup(w),
    peek: () => argv[g.optind], take: () => { g.optind++; },
    proto: (s) => parseProtocol(R, s), fam, pnum: A.proto, pinv: !!(A.invflags & INVB.PROTO), ext,
    get flags() { return inst.mflags; }, set flags(v) { inst.mflags = v; },
  });
  /** xtables_option_parse 的共用檢查 */
  const optCheck = (name, entry, inv, xflags, arg) => {
    if (xflags.has(entry.id)) die(2, `${name}: option "--${entry.name}" can only be used once.\n`);
    if (inv && !entry.inv) die(2, `${name}: option "--${entry.name}" cannot be inverted.\n`);
    if (entry.has && arg == null) die(2, `${name}: option "--${entry.name}" requires an argument.\n`);
  };
  /** xtables_options_fcheck */
  const fcheck = (name, xflags, opts) => {
    for (const entry of opts) {
      if (entry.mand && !xflags.has(entry.id)) die(2, `${name}: option "--${entry.name}" must be specified\n`);
      if (!xflags.has(entry.id)) continue;
      for (let i = 0; i < 32; i++) {
        if (i === entry.id) continue;
        const other = opts.find((o) => o.id === i);
        if (!other) continue;
        if ((entry.also || []).includes(i) && !xflags.has(i)) die(2, `${name}: option "--${entry.name}" also requires "--${other.name}".\n`);
        if (!(entry.excl || []).includes(i) || !xflags.has(i)) continue;
        die(2, `${name}: option "--${entry.name}" cannot be used together with "--${other.name}".\n`);
      }
    }
  };
  const call = (inst, id, inv, arg, isTarget) => {
    const e = inst.e, entry = e.opts.find((o) => o.id === id);
    if (!e.old) optCheck(e.name, entry, inv, inst.xflags, arg);
    e.parse(isTarget ? inst.x : inst.m, entry, arg, inv, mkX(inst, e.name));
    inst.xflags.add(entry.id);
  };
  const findProtoExt = () => {
    const pn = A.protocol, n = strtoui(pn, 0, 255);
    const name = n != null ? protoToName(n, cs.options & OPT.NUMERIC) : pn;
    if (name == null) return null;
    const e = findMatch(name, fam);
    if (!e && otherMatch(name === 'icmpv6' || name === 'ipv6-icmp' ? 'icmp6' : name, fam)) R.unsup(`-p ${pn} 的擴充模組（${name}）`);
    return e;
  };
  /** command_default：交給目標、比對；都不是就試試載入 -p 的那個模組（-p tcp --dport 22），再不是就是錯 */
  const commandDefault = (c, inv) => {
    const t = cs.target;
    if (t && t.e && c >= t.off && c < t.off + 256) { call(t, c - t.off, inv, g.optarg, true); return 0; }
    for (const x of cs.matches) {
      if (x.completed || c < x.off || c >= x.off + 256) continue;
      call(x, c - x.off, inv, g.optarg, false);
      return 0;
    }
    if (A.protocol != null && !cs.protoUsed) {
      const e = findProtoExt();
      if (e) { cs.protoUsed = true; addMatch(e, true); g.optind--; return 1; }
    }
    if (c === 58) die(2, `option "${argv[g.optind - 1]}" requires an argument`);
    if (c === 63) die(2, `unknown option "${g.optopt ? '-' + String.fromCharCode(g.optopt & 255) : argv[g.optind - 1]}"`);
    return die(2, `Unknown arg "${g.optarg}"`);
  };
  const commandMatch = (name) => {
    if (invert) die(2, 'unexpected ! flag before --match');
    if (name.length >= 29) die(2, `Invalid match name "${name}" (28 chars max)`);
    const e = findMatch(name, fam);
    if (!e) {
      if (otherMatch(name === 'icmpv6' || name === 'ipv6-icmp' ? 'icmp6' : name, fam)) R.unsup(`-m ${name}`);
      die(2, `Couldn't load match \`${name}':No such file or directory\n`);
    }
    addMatch(e, false);
  };
  const commandJump = (name) => {
    cs.jumpto = parseTargetName(R, name);
    if (STD_TARGETS.has(cs.jumpto)) { cs.target = { std: true, name: cs.jumpto }; return; }
    const e = findTarget(cs.jumpto, fam);
    if (!e) { if (otherTarget(cs.jumpto, fam)) R.unsup(`-j ${cs.jumpto}`); return; }
    cs.target = { e, x: e.init(fam), xflags: new Set(), off: merge(e.opts) };
  };
  const optArgOrNext = () => (g.optarg != null ? g.optarg : hasArg() ? argv[g.optind++] : null);
  const parseIface = (arg) => {
    if (arg.length + 1 > 16) die(2, `interface name \`${arg}' must be shorter than IFNAMSIZ (15)`);
    if (/[/ ]/.test(arg)) R.io.err(`Warning: weird character in interface \`${arg}' ('/' and ' ' are not allowed by the kernel).\n`);
    return arg;
  };
  const doHelp = () => {
    const ms = cs.matches.slice();
    if (!ms.length && A.protocol != null) {
      const pn = A.protocol, n = strtoui(pn, 0, 255);
      const e = n == null ? findMatch(pn, fam) : null;
      if (e) ms.push({ e });
      else if (n == null && otherMatch(pn, fam)) R.io.hint(`真的 iptables 這裡會接著印 ${pn} 擴充模組的說明（這個模擬沒有做那個模組）`);
    }
    R.io.out(helpText(R.prog, fam, cs.target, ms));
    throw new Exit(0);
  };

  for (;;) {
    const c = g.next(longs);
    if (c === -1) break;
    const ch = c < 256 ? String.fromCharCode(c) : '';
    const optarg = g.optarg;
    let handled = true;
    switch (ch) {
      case 'A': addCommand(CMD.APPEND, 0); P.chain = optarg; break;
      case 'C': addCommand(CMD.CHECK, 0); P.chain = optarg; break;
      case 'D':
        addCommand(CMD.DELETE, 0); P.chain = optarg;
        if (hasArg()) { P.rulenum = parseRulenum(argv[g.optind++]); P.command = CMD.DELETE_NUM; }
        break;
      case 'R':
        addCommand(CMD.REPLACE, 0); P.chain = optarg;
        if (hasArg()) P.rulenum = parseRulenum(argv[g.optind++]);
        else die(2, `-${cmd2char(CMD.REPLACE)} requires a rule number`);
        break;
      case 'I':
        addCommand(CMD.INSERT, 0); P.chain = optarg;
        P.rulenum = hasArg() ? parseRulenum(argv[g.optind++]) : 1;
        break;
      case 'L':
        addCommand(CMD.LIST, CMD.ZERO | CMD.ZERO_NUM); P.chain = optArgOrNext();
        if (hasArg()) P.rulenum = parseRulenum(argv[g.optind++]);
        break;
      case 'S':
        addCommand(CMD.LIST_RULES, CMD.ZERO | CMD.ZERO_NUM); P.chain = optArgOrNext();
        if (hasArg()) P.rulenum = parseRulenum(argv[g.optind++]);
        break;
      case 'F': addCommand(CMD.FLUSH, 0); P.chain = optArgOrNext(); break;
      case 'Z':
        addCommand(CMD.ZERO, CMD.LIST | CMD.LIST_RULES); P.chain = optArgOrNext();
        if (hasArg()) { P.rulenum = parseRulenum(argv[g.optind++]); P.command = CMD.ZERO_NUM; }
        break;
      case 'N': assertChainName(R, optarg); addCommand(CMD.NEW_CHAIN, 0); P.chain = optarg; break;
      case 'X': addCommand(CMD.DELETE_CHAIN, 0); P.chain = optArgOrNext(); break;
      case 'E':
        addCommand(CMD.RENAME_CHAIN, 0); P.chain = optarg;
        if (hasArg()) P.newname = argv[g.optind++];
        else die(2, `-${cmd2char(CMD.RENAME_CHAIN)} requires old-chain-name and new-chain-name`);
        assertChainName(R, P.newname);
        break;
      case 'P':
        addCommand(CMD.SET_POLICY, 0); P.chain = optarg;
        if (hasArg()) P.policy = argv[g.optind++];
        else die(2, `-${cmd2char(CMD.SET_POLICY)} requires a chain and a policy`);
        break;
      case 'h': doHelp(); break;
      case 'p': {
        setOption(OPT.PROTOCOL);
        A.protocol = String(optarg).toLowerCase();
        A.proto = parseProtocol(R, A.protocol);
        if (A.proto === 0 && A.invflags & INVB.PROTO) die(2, 'rule would never match protocol');
        if (v6 && [43, 44, 51, 60].includes(A.proto) && !(A.invflags & INVB.PROTO)) R.io.err(`Warning: never matched protocol: ${A.protocol}. use extension match instead.\n`);
        break;
      }
      case 's': setOption(OPT.SOURCE); A.s = optarg; break;
      case 'd': setOption(OPT.DESTINATION); A.d = optarg; break;
      case 'g': setOption(OPT.JUMP); A.gotoSet = true; cs.jumpto = parseTargetName(R, optarg); break;
      case 'j': setOption(OPT.JUMP); commandJump(optarg); break;
      case 'i':
        if (optarg === '') die(2, 'Empty interface is likely to be undesired');
        setOption(OPT.VIANAMEIN); A.i = parseIface(optarg);
        break;
      case 'o':
        if (optarg === '') die(2, 'Empty interface is likely to be undesired');
        setOption(OPT.VIANAMEOUT); A.o = parseIface(optarg);
        break;
      case 'f':
        if (v6) die(2, "`-f' is not supported in IPv6, use -m frag instead");
        setOption(OPT.FRAGMENT); A.frag = true;
        break;
      case 'v': if (!cs.verbose) setOption(OPT.VERBOSE); cs.verbose++; break;
      case 'm': commandMatch(optarg); break;
      case 'n': setOption(OPT.NUMERIC); break;
      case 't':
        if (invert) die(2, 'unexpected ! flag before --table');
        if (R.restore && tableSet) die(2, `The -t option cannot be used in ${R.prog}.\n`);
        P.table = optarg; tableSet = true;
        break;
      case 'x': setOption(OPT.EXPANDED); break;
      case 'V':
        R.io.out(invert ? `Not ${IPT_VER} ;-)\n` : `${R.prog} v${IPT_VER}\n`);
        throw new Exit(0);
      case 'w': {
        if (R.restore) die(2, "You cannot use `-w' from iptables-restore");
        const a = optArgOrNext();
        A.wait = -1;
        if (a != null) { const v = scanI(a); if (v == null) die(2, 'wait seconds not numeric'); A.wait = v; }
        break;
      }
      case 'W': {
        if (R.restore) die(2, "You cannot use `-W' from iptables-restore");
        const a = optArgOrNext();
        if (a == null) die(2, 'wait interval value required');
        const v = scanU(a, 32);
        if (v == null) die(2, 'wait interval not numeric');
        if (v > 999999) die(2, `too long usec wait ${v} > 999999 usec`);
        R.io.err('Ignoring deprecated --wait-interval option.\n');
        waitIntervalSet = true;
        break;
      }
      case '0': setOption(OPT.LINENUMBERS); break;
      case 'M': break;
      case 'c': {
        setOption(OPT.COUNTERS);
        A.pcnt = optarg;
        const k = String(optarg).indexOf(',', 1);
        A.bcnt = k >= 0 ? optarg.slice(k + 1) : null;
        if (A.bcnt == null && hasArg()) A.bcnt = argv[g.optind++];
        if (A.bcnt == null) die(2, '-c requires packet and byte counter');
        A.pc = scanU(A.pcnt, 64); if (A.pc == null) die(2, '-c packet counter not numeric');
        A.bc = scanU(A.bcnt, 64); if (A.bc == null) die(2, '-c byte counter not numeric');
        break;
      }
      case '4':
        if (!v6) break;
        if (R.restore) return { P, cs, A, early: true };
        R.tryhelp(2);
        break;
      case '6':
        if (v6) break;
        if (R.restore) return { P, cs, A, early: true };
        R.tryhelp(2);
        break;
      default: handled = false;
    }
    if (!handled) {
      if (c === 1) {
        if (optarg === '!') {
          if (invert) die(2, 'multiple consecutive ! not allowed');
          invert = true;
          continue;
        }
        R.io.err(`Bad argument \`${optarg}'\n`);
        R.tryhelp(2);
      }
      if (commandDefault(c, invert)) continue;
    }
    invert = false;
  }

  if (P.table === 'nat' && (P.policy === 'DROP' || cs.jumpto === 'DROP')) die(2, '\nThe "nat" table is not intended for filtering, the use of DROP is therefore inhibited.\n\n');
  if (!A.wait && waitIntervalSet) die(2, '--wait-interval only makes sense with --wait\n');
  for (const x of cs.matches) {
    if (x.e.check) x.e.check(x.m, x.xflags, mkX(x, x.e.name));
    if (!x.e.old) fcheck(x.e.name, x.xflags, x.e.opts);
  }
  if (cs.target && cs.target.e) {
    const t = cs.target;
    if (t.e.check) t.e.check(t.x, t.xflags, mkX(t, t.e.name));
    fcheck(t.e.name, t.xflags, t.e.opts);
  }
  if (g.optind < argv.length) die(2, 'unknown arguments found on commandline');
  if (!P.command) die(2, 'no command specified');
  if (invert) die(2, 'nothing appropriate following !');
  // ipv4_post_parse / ipv6_post_parse
  if (P.command & (CMD.REPLACE | CMD.INSERT | CMD.DELETE | CMD.APPEND | CMD.CHECK)) {
    if (!(cs.options & OPT.DESTINATION)) A.d = v6 ? '::0/0' : '0.0.0.0/0';
    if (!(cs.options & OPT.SOURCE)) A.s = v6 ? '::0/0' : '0.0.0.0/0';
  }
  if (A.s != null) A.saddrs = v6 ? ip6Multiple(R, A.s) : ip4Multiple(R, A.s);
  if (A.d != null) A.daddrs = v6 ? ip6Multiple(R, A.d) : ip4Multiple(R, A.d);
  if ((A.saddrs.length > 1 || A.daddrs.length > 1) && A.invflags & (INVB.SRC | INVB.DST)) die(2, '! not allowed with multiple source or destination IP addresses');
  if (P.command === CMD.REPLACE && (A.saddrs.length !== 1 || A.daddrs.length !== 1)) die(2, 'Replacement rule does not specify a unique address');
  // generic_opt_check
  for (let i = 0; i < 12; i++) {
    let legal = 0;
    for (let j = 0; j < 15; j++) {
      if (!(P.command & (1 << j)) || !(cs.options & (1 << i))) continue;
      if (LEGAL[j][i] !== 'x') legal = 1;
      else if (legal === 0) legal = -1;
    }
    if (legal === -1) die(2, `Illegal option \`-${OPTCH[i]}' with this command\n`);
  }
  if (P.chain != null && P.chain.length >= 29) die(2, `chain name \`${P.chain}' too long (must be under 29 chars)`);
  if ([CMD.APPEND, CMD.DELETE, CMD.DELETE_NUM, CMD.CHECK, CMD.INSERT, CMD.REPLACE].includes(P.command)) {
    if ((P.chain === 'PREROUTING' || P.chain === 'INPUT') && cs.options & OPT.VIANAMEOUT) die(2, `Can't use -${opt2char(OPT.VIANAMEOUT)} with ${P.chain}\n`);
    if ((P.chain === 'POSTROUTING' || P.chain === 'OUTPUT') && cs.options & OPT.VIANAMEIN) die(2, `Can't use -${opt2char(OPT.VIANAMEIN)} with ${P.chain}\n`);
  }
  return { P, cs, A };
}

// ───────────── 位址（xtables_ipparse_multiple、xtables_ip6parse_multiple） ─────────────
function parts(R, name) {
  const out = [];
  let s = String(name);
  for (;;) {
    s = s.replace(/^\s+/, '');
    const k = s.indexOf(',');
    const one = k < 0 ? s : s.slice(0, k);
    if (one.length > 255) R.die(2, 'Hostname too long');
    out.push(one);
    if (k < 0) break;
    s = s.slice(k + 1);
  }
  return out;
}
function ip4Multiple(R, name) {
  const out = [];
  for (const p0 of parts(R, name)) {
    let buf = p0, mask = 0xffffffff;
    const k = buf.lastIndexOf('/');
    if (k >= 0) {
      const ms = buf.slice(k + 1);
      buf = buf.slice(0, k);
      const dm = numIp4(ms, true);
      if (dm != null) mask = dm;
      else { const b = strtoui(ms, 0, 32); if (b == null) R.die(2, `invalid mask \`${ms}' specified`); mask = b ? (0xffffffff << (32 - b)) >>> 0 : 0; }
    }
    if (mask === 0) buf = '0.0.0.0';
    let addrs;
    const n = numIp4(buf);
    if (n != null) addrs = [n];
    else if (buf === 'link-local') addrs = [0xa9fe0000]; // getnetbyname：Ubuntu 的 /etc/networks 只有這一行
    else {
      addrs = ((R.ctx.fwd && R.ctx.fwd(buf, false)) || []).map((a) => numIp4(a)).filter((a) => a != null);
      if (!addrs.length) R.die(2, `host/network \`${buf}' not found`);
    }
    for (const a of addrs) out.push({ ip: (a & mask) >>> 0, mask });
  }
  return out;
}
function ip6Multiple(R, name) {
  const out = [];
  for (const p0 of parts(R, name)) {
    let buf = p0, mask = ALL6;
    const k = buf.lastIndexOf('/');
    if (k >= 0) {
      const ms = buf.slice(k + 1);
      buf = buf.slice(0, k);
      const am = inet6(ms);
      if (am != null) mask = am;
      else { const b = strtoui(ms, 0, 128); if (b == null) R.die(2, `invalid mask \`${ms}' specified`); mask = b ? (ALL6 << BigInt(128 - b)) & ALL6 : 0n; }
    }
    if (mask === 0n) buf = '::';
    let addrs;
    const n = inet6(buf);
    if (n != null) addrs = [n];
    else {
      addrs = ((R.ctx.fwd && R.ctx.fwd(buf, true)) || []).map((a) => inet6(a)).filter((a) => a != null);
      if (!addrs.length) R.die(2, `host/network \`${buf}' not found`);
    }
    for (const a of addrs) out.push({ ip: a & mask, mask });
  }
  return out;
}
/** 規則上存的位址（-s / -d）：遮罩是 0 又沒有 ! 就是不比對 */
function addrStore(a, inv, v6) {
  if (!a || (!inv && (v6 ? a.mask === 0n : a.mask === 0))) return null;
  if (v6) { const b = bits6(a.mask); return `${fmtIp6(a.ip)}/${b >= 0 ? b : fmtIp6(a.mask)}`; }
  const b = bits4(a.mask);
  return `${fmtIp(a.ip)}/${b >= 0 ? b : fmtIp(a.mask)}`;
}

/** nft 寫的規則還原失敗（ui/ipt-nft.js）：xtables_error(VERSION_PROBLEM, "Parsing nftables rule failed") */
function nftOk(R, fn) {
  try { return fn(); } catch (e) { if (e instanceof NftParseFail) R.die(3, 'Parsing nftables rule failed'); throw e; }
}

// ───────────── 規則（nft_rule_new） ─────────────
function buildRule(R, cs, A, sa, da, kind) {
  const r = { h: 0 };
  if (A.proto) { r.p = protoToName(A.proto, false) || String(A.proto); if (A.invflags & INVB.PROTO) r.pn = true; }
  const s = addrStore(sa, A.invflags & INVB.SRC, R.v6), d = addrStore(da, A.invflags & INVB.DST, R.v6);
  if (s) { r.s = s; if (A.invflags & INVB.SRC) r.sn = true; }
  if (d) { r.d = d; if (A.invflags & INVB.DST) r.dn = true; }
  const iface = (name, inv, k, kn) => {
    if (name == null || name === '') return;
    if (name === '+') { if (inv) r[k] = 'INVAL/D'; return; } // add_iface：-i + 是任何介面（不比對）；! -i + 換成一個不會有的名字
    r[k] = name;
    if (inv) r[kn] = true;
  };
  iface(A.i, A.invflags & INVB.IN, 'i', 'in');
  iface(A.o, A.invflags & INVB.OUT, 'o', 'on');
  if (A.frag) r.f = !(A.invflags & INVB.FRAG);
  r.m = cs.matches.map((x) => clone(x.m));
  if (cs.jumpto) { r.j = cs.jumpto; if (A.gotoSet) r.g = true; }
  if (cs.target && cs.target.e) r.x = clone(cs.target.x);
  // -A / -I / -R：tcp、udp 的埠與旗標變成 nft 自己的比對（add_nft_tcp / add_nft_udp），一定要 -p tcp / -p udp（! -p tcp 也算有）
  if (kind === 'add') {
    const cp = A.proto;
    for (const x of cs.matches) {
      if (x.e.name === 'tcp' && XT.tcp.native(x.m) && cp !== 6) R.die(2, "TCP match requires '-p tcp'");
      if (x.e.name === 'udp' && XT.udp.native(x.m) && cp !== 17) R.die(2, "UDP match requires '-p udp'");
    }
  }
  return r;
}
/** 比對兩條規則是不是同一條（nft_rule_cmp → is_same、compare_matches、compare_targets）：存檔的樣子一樣就是 */
const ruleKey = (r, fam) => ruleSpec('X', { ...r, x: targetX(r, fam) }, fam);
/** 這條比對在核心裡是 xt 的（nft_compat），不是 nft 自己的運算式 */
const isXt = (m) => !((m.n === 'tcp' && XT.tcp.native(m)) || (m.n === 'udp' && XT.udp.native(m)) || m.n === 'limit' || m.n === 'mark');

// ───────────── do_commandx：把指令排進去（nft_cmd_new） ─────────────
function doCommand(R, argv) {
  const { P, cs, A, early } = doParse(R, argv);
  if (!BUILTIN[P.table]) R.die(3, `table '${P.table}' does not exist`);
  const verbose = !!(cs.options & OPT.VERBOSE), lineno = R.line > 0 ? R.line : 0, cmds = R.cmds;
  const push = (o) => cmds.push({ table: P.table, chain: P.chain, verbose, lineno, ...o });
  const counters = cs.options & OPT.COUNTERS ? { p: A.pc, b: A.bc } : null;
  const rule = (sa, da) => {
    const r = buildRule(R, cs, A, sa, da, 'add');
    return { rule: r, counters, jumpto: !cs.target && cs.jumpto ? cs.jumpto : null };
  };
  const each = (fn) => { for (const sa of A.saddrs) for (const da of A.daddrs) fn(sa, da); };
  if (early) return 1;
  switch (P.command) {
    case CMD.APPEND: each((sa, da) => push({ op: 'append', ...rule(sa, da) })); break;
    case CMD.DELETE: each((sa, da) => push({ op: 'delete', rule: buildRule(R, cs, A, sa, da, 'cmp'), jumpto: !cs.target && cs.jumpto ? cs.jumpto : null })); break;
    case CMD.DELETE_NUM: push({ op: 'delete_num', rulenum: P.rulenum - 1 }); break;
    case CMD.CHECK: each((sa, da) => push({ op: 'check', rule: buildRule(R, cs, A, sa, da, 'cmp'), jumpto: !cs.target && cs.jumpto ? cs.jumpto : null })); break;
    case CMD.REPLACE: push({ op: 'replace', rulenum: P.rulenum - 1, ...rule(A.saddrs[0], A.daddrs[0]) }); break;
    case CMD.INSERT: each((sa, da) => push({ op: 'insert', rulenum: P.rulenum - 1, ...rule(sa, da) })); break;
    case CMD.FLUSH: push({ op: 'flush' }); break;
    case CMD.ZERO: push({ op: 'zero' }); break;
    case CMD.ZERO_NUM: push({ op: 'zero_num', rulenum: P.rulenum - 1 }); break;
    case CMD.LIST: case CMD.LIST | CMD.ZERO: case CMD.LIST | CMD.ZERO_NUM: {
      let fmt = F.OPTIONS | (verbose ? F.VIA : F.NOCOUNTS);
      if (cs.options & OPT.NUMERIC) fmt |= F.NUMERIC;
      if (!(cs.options & OPT.EXPANDED)) fmt |= F.KMG;
      if (cs.options & OPT.LINENUMBERS) fmt |= F.LINENUMBERS;
      push({ op: 'list', rulenum: P.rulenum, fmt });
      if (P.command & CMD.ZERO) push({ op: 'zero' });
      if (P.command & CMD.ZERO_NUM) push({ op: 'zero_num', rulenum: P.rulenum - 1 });
      break;
    }
    case CMD.LIST_RULES: case CMD.LIST_RULES | CMD.ZERO: case CMD.LIST_RULES | CMD.ZERO_NUM:
      push({ op: 'list_save', rulenum: P.rulenum, counters: verbose });
      if (P.command & CMD.ZERO) push({ op: 'zero' });
      if (P.command & CMD.ZERO_NUM) push({ op: 'zero_num', rulenum: P.rulenum - 1 });
      break;
    case CMD.NEW_CHAIN: push({ op: 'chain_add' }); break;
    case CMD.DELETE_CHAIN: push({ op: 'chain_del' }); break;
    case CMD.RENAME_CHAIN: push({ op: 'chain_rename', newname: P.newname }); break;
    case CMD.SET_POLICY: push({ op: 'chain_set', policy: P.policy, counters: null }); break;
    case CMD.NONE: break;
    default: R.tryhelp(2);
  }
  return 1;
}

// ───────────── nft_prepare：在快取（核心規則的一份複本）上一個一個做 ─────────────
const view = (R, tname) => viewOf(tableOf(R.nf, R.fam, tname), tname);
const chainExists = (R, tname, name) => (BUILTIN[tname] || []).includes(name) || !!findChain(view(R, tname), name);
function obj(R, type, what, extra) { const o = { type, what, lineno: R.lineno, err: 0, ...extra }; R.objs.push(o); return o; }
/** nft_xt_builtin_init：表不在就建；chain 是 null 是全部的內建鏈，是內建鏈的名字就建那一條（格子空著才建） */
function builtinInit(R, tname, chain) {
  if (!tableOf(R.nf, R.fam, tname)) obj(R, 'TABLE_ADD', `table ${tname}`);
  const t = tableMut(R.nf, R.fam, tname);
  const v = viewOf(t, tname), want = chain === null ? BUILTIN[tname] : BUILTIN[tname].includes(chain) ? [chain] : [];
  for (const b of want) {
    if (v.base[b]) continue;
    t.chains.push({ name: b, h: nextHandle(t), hook: b, policy: 'ACCEPT', rules: [] });
    obj(R, 'CHAIN_ADD', `chain ${b}`);
  }
  return t;
}
const echo = (R, r) => R.io.out(ruleLine(r, R.fam, 0, FMT_PRINT_RULE) + '\n');

/** 核心收到一條新規則（nf_tables_newrule → nft_compat 的 xt_check_match / xt_check_target、跳躍的檢查、整張表的驗證）：回傳 errno（0 是可以） */
function kernelRule(R, tname, t, c, r) {
  const fam = R.fam, pfx = fam === 'ip6' ? 'ip6_tables' : 'ip_tables', hm = c.hook ? 1 << HOOKN[c.hook] : 0;
  const pnum = Math.max(0, protoNum(r.p));
  const bad = (m) => { if (m) R.klog.push(m); return E.EINVAL; };
  const KPROTO = { tcp: 6, udp: 17, icmp: 1, icmp6: 58 };
  for (const m of r.m || []) {
    const e = XT[m.n];
    if (!e || !isXt(m)) continue;
    const kn = m.n === 'state' ? 'conntrack' : m.n;
    if (e.hooks && hm & ~maskOfHooks(e.hooks)) return bad(`x_tables: ${pfx}: ${kn} match: used from hooks ${hooksText(hm)}, but only valid from ${hooksText(maskOfHooks(e.hooks))}`);
    const kp = KPROTO[m.n];
    if (kp && (kp !== pnum || r.pn)) return bad(`x_tables: ${pfx}: ${kn} match: only valid for protocol ${kp}`);
    if (m.n === 'addrtype') {
      const RTB = { UNSPEC: 1, UNICAST: 2, LOCAL: 4, BROADCAST: 8, ANYCAST: 16, MULTICAST: 32, BLACKHOLE: 64, UNREACHABLE: 128, PROHIBIT: 256, THROW: 512, NAT: 1024, XRESOLVE: 2048 };
      const types = [...(m.src || []), ...(m.dst || [])].reduce((a, n) => a | (RTB[n] || 0), 0);
      if (m.lin && m.lout) return bad('xt_addrtype: both incoming and outgoing interface limitation cannot be selected');
      if (hm & 3 && m.lout) return bad('xt_addrtype: output interface limitation not valid in PREROUTING and INPUT');
      if (hm & 24 && m.lin) return bad('xt_addrtype: input interface limitation not valid in POSTROUTING and OUTPUT');
      if (fam === 'ip6') {
        if (types & 64) return bad('xt_addrtype: ipv6 BLACKHOLE matching not supported');
        if (types >= 256) return bad('xt_addrtype: ipv6 PROHIBIT (THROW, NAT ..) matching not supported');
        if (types & 8) return bad('xt_addrtype: ipv6 does not support BROADCAST matching');
      }
    }
    if (m.n === 'recent') {
      if ((m.op === 'set' || m.op === 'remove') && (m.seconds || m.hitcount || m.rttl || m.reap)) return bad(null);
      if (m.reap && !m.seconds) return bad(null);
      if (m.hitcount >= 256) return bad(`xt_recent: hitcount (${m.hitcount}) is larger than allowed maximum (255)`);
      const nm = m.name ?? 'DEFAULT';
      if (nm === '' || nm === '.' || nm === '..' || nm.includes('/')) return bad(null);
    }
  }
  const te = r.j && XT[r.j] && XT[r.j].target ? XT[r.j] : null;
  if (te) {
    if (te.table && te.table !== tname) return bad(`x_tables: ${pfx}: ${r.j} target: only valid in ${te.table} table, not ${tname}`);
    if (te.hooks && hm & ~maskOfHooks(te.hooks)) return bad(`x_tables: ${pfx}: ${r.j} target: used from hooks ${hooksText(hm)}, but only usable from ${hooksText(maskOfHooks(te.hooks))}`);
    if (r.j === 'REJECT' && targetX(r, fam).with === 'tcp-reset' && (pnum !== 6 || r.pn)) return bad(fam === 'ip6' ? 'ip6t_REJECT: TCP_RESET illegal for non-tcp' : 'ipt_REJECT: TCP_RESET invalid for non-tcp');
  }
  if (r.j && !te && !STD_TARGETS.has(r.j)) {
    const to = chainOf(t, r.j);
    if (!to) return E.ENOENT;
    if (to.hook) return E.EOPNOTSUPP;
    if (to === c || reaches(t, to, c, 0)) return E.ELOOP;
  }
  return validate(t);
}
function reaches(t, from, target, depth) {
  if (depth > 64) return false;
  for (const r of from.rules) {
    if (!r.j || XT[r.j] || STD_TARGETS.has(r.j)) continue;
    const to = chainOf(t, r.j);
    if (!to) continue;
    if (to === target || reaches(t, to, target, depth + 1)) return true;
  }
  return false;
}
/** nft_table_validate：從每一條內建鏈走下去，跳到的鏈裡的 xt 模組要能用在這個 hook；跳 16 層就太深（EMLINK） */
function validate(t) {
  const walk = (c, hm, level) => {
    if (level === 16) return E.EMLINK;
    for (const r of c.rules) {
      for (const m of r.m || []) { const e = XT[m.n]; if (e && isXt(m) && e.hooks && !(hm & maskOfHooks(e.hooks))) return E.EINVAL; }
      const te = r.j && XT[r.j] && XT[r.j].target ? XT[r.j] : null;
      if (te && te.hooks && !(hm & maskOfHooks(te.hooks))) return E.EINVAL;
      if (r.j && !te && !STD_TARGETS.has(r.j)) {
        const to = chainOf(t, r.j);
        if (to && !to.hook) { const x = walk(to, hm, level + 1); if (x) return x; }
      }
    }
    return 0;
  };
  for (const c of t.chains) if (c.hook) { const x = walk(c, 1 << HOOKN[c.hook], 0); if (x) return x; }
  return 0;
}
/** 規則進到核心：新規則拿 handle、計數器（-c）；核心不收的話記在這個批次的物件上（之後一起報），規則拿掉 */
function kAdd(R, o, tname, t, c, r, idx, replaced, counters) {
  r.h = replaced ? replaced.h : nextHandle(t);
  if (replaced) c.rules[idx] = r; else c.rules.splice(idx, 0, r);
  if (counters) cntSet(r, counters.p, counters.b);
  const err = kernelRule(R, tname, t, c, r);
  if (err) {
    o.err = err;
    if (replaced) c.rules[idx] = replaced; else c.rules.splice(c.rules.indexOf(r), 1);
  }
}
function opAppend(R, cmd, r, ref) {
  const tname = cmd.table, t = builtinInit(R, tname, cmd.chain);
  R.fn = 'rule_append';
  const o = obj(R, ref ? 'RULE_REPLACE' : 'RULE_APPEND', `rule in chain ${cmd.chain}`);
  if (cmd.verbose) echo(R, r);
  if (ref) { kAdd(R, o, tname, t, ref.c, r, ref.i, ref.r, cmd.counters); return 1; }
  const c = findChain(viewOf(t, tname), cmd.chain);
  if (!c) { R.errno = E.ENOENT; return 0; }
  kAdd(R, o, tname, t, c, r, c.rules.length, null, cmd.counters);
  return 1;
}
function runCmd(R, cmd) {
  const tname = cmd.table, io = R.io;
  if (['append', 'insert', 'replace', 'delete', 'check'].includes(cmd.op) && cmd.jumpto && !chainExists(R, tname, cmd.jumpto)) R.die(2, `Chain '${cmd.jumpto}' does not exist`);
  const r = cmd.rule ? clone(cmd.rule) : null;
  switch (cmd.op) {
    case 'append': return opAppend(R, cmd, r, null);
    case 'insert': {
      const t = builtinInit(R, tname, cmd.chain);
      R.fn = 'rule_insert';
      const c = findChain(viewOf(t, tname), cmd.chain);
      if (!c) { R.errno = E.ENOENT; return 0; }
      let at = 0;
      if (cmd.rulenum > 0) {
        if (!c.rules[cmd.rulenum]) {
          if (c.rules[cmd.rulenum - 1]) return opAppend(R, cmd, r, null); // 可以插在最後一條的後面（第 N+1 條）
          R.errno = E.E2BIG; return 0;
        }
        at = cmd.rulenum;
      }
      const o = obj(R, 'RULE_INSERT', `rule in chain ${cmd.chain}`);
      if (cmd.verbose) echo(R, r);
      kAdd(R, o, tname, t, c, r, at, null, cmd.counters);
      return 1;
    }
    case 'replace': {
      R.fn = 'rule_replace';
      const t = tableOf(R.nf, R.fam, tname), c = findChain(view(R, tname), cmd.chain);
      if (!c) { R.errno = E.ENOENT; return 0; }
      const old = c.rules[cmd.rulenum];
      if (!old) { R.errno = E.E2BIG; return 0; }
      return opAppend(R, cmd, r, { c, i: cmd.rulenum, r: old, t });
    }
    case 'delete_num': {
      R.fn = 'rule_delete_num';
      const c = findChain(view(R, tname), cmd.chain);
      if (!c) { R.errno = E.ENOENT; return 0; }
      if (!c.rules[cmd.rulenum]) { R.errno = E.E2BIG; return 0; }
      obj(R, 'RULE_DELETE', `rule in chain ${cmd.chain}`);
      c.rules.splice(cmd.rulenum, 1);
      return 1;
    }
    case 'delete': case 'check': {
      R.fn = cmd.op === 'delete' ? 'rule_delete' : 'rule_check';
      const c = findChain(view(R, tname), cmd.chain);
      if (!c) { R.errno = E.ENOENT; return 0; }
      // nft_rule_find：核心裡的每一條都先還原成 iptables 的樣子再比（nft 寫的也是；還原失敗就是 Parsing nftables rule failed）
      const key = ruleKey(r, R.fam), i = c.rules.findIndex((x) => ruleKey(nftOk(R, () => asIpt(R.io, x, R.fam)), R.fam) === key);
      if (i < 0) { R.errno = E.ENOENT; return 0; }
      const found = c.rules[i];
      if (cmd.op === 'delete') { obj(R, 'RULE_DELETE', `rule in chain ${cmd.chain}`); c.rules.splice(i, 1); }
      if (cmd.verbose) echo(R, found);
      return 1;
    }
    case 'flush': {
      R.fn = 'rule_flush';
      if (cmd.chain || cmd.verbose) builtinInit(R, tname, cmd.chain || null);
      else if (!tableOf(R.nf, R.fam, tname)) return 1;
      const t = tableOf(R.nf, R.fam, tname), v = viewOf(t, tname);
      if (cmd.chain) {
        const c = findChain(v, cmd.chain);
        if (!c) { R.errno = E.ENOENT; return 0; }
        if (cmd.verbose) io.out(`Flushing chain \`${c.name}'\n`);
        obj(R, 'RULE_FLUSH', `rule in chain ${c.name}`);
        c.rules = [];
        return 1;
      }
      if (!cmd.verbose) { obj(R, 'RULE_FLUSH', 'rule in chain (null)'); for (const c of t.chains) c.rules = []; return 1; }
      for (const c of [...HOOKS.map((h) => v.base[h]).filter(Boolean), ...v.user]) { io.out(`Flushing chain \`${c.name}'\n`); obj(R, 'RULE_FLUSH', `rule in chain ${c.name}`); c.rules = []; }
      return 1;
    }
    case 'zero': {
      const t = tableOf(R.nf, R.fam, tname), v = viewOf(t, tname);
      const one = (c) => {
        if (cmd.verbose) io.out(`Zeroing chain \`${c.name}'\n`);
        if (c.hook) { obj(R, 'CHAIN_ZERO', `chain ${c.name}`); cntSet(c, 0, 0); }
        c.rules = c.rules.map((x) => { const k = cntOf(x); if (!k.p && !k.b) return x; obj(R, 'RULE_REPLACE', `rule in chain ${c.name}`); return clone(x); });
      };
      if (cmd.chain) {
        const c = findChain(v, cmd.chain);
        if (!c) { R.errno = E.ENOENT; return 0; }
        one(c);
        return 1;
      }
      for (const c of [...HOOKS.map((h) => v.base[h]).filter(Boolean), ...v.user]) one(c);
      return 1;
    }
    case 'zero_num': {
      R.fn = 'rule_delete';
      const c = findChain(view(R, tname), cmd.chain);
      if (!c) { R.errno = E.ENOENT; return 0; }
      const old = c.rules[cmd.rulenum];
      if (!old) { R.errno = E.ENOENT; return 1; }
      return opAppend(R, { ...cmd, verbose: false, counters: null }, clone(old), { c, i: cmd.rulenum, r: old });
    }
    case 'list': case 'list_save': {
      const t = tableOf(R.nf, R.fam, tname), v = viewOf(t, tname);
      const bad = assertCompat(io, t, v, tname, cmd.chain);
      if (bad) R.die(1, bad);
      const ok = nftOk(R, () => (cmd.op === 'list' ? listRules(io, R.nf, R.fam, tname, cmd.chain, cmd.rulenum, cmd.fmt, R.ctx) : listSave(io, R.nf, R.fam, tname, cmd.chain, cmd.rulenum, cmd.counters)));
      if (!ok) { R.errno = E.ENOENT; return 0; }
      return 1;
    }
    case 'chain_add': {
      R.fn = 'chain_user_add';
      if (!tableOf(R.nf, R.fam, tname)) obj(R, 'TABLE_ADD', `table ${tname}`);
      const t = tableMut(R.nf, R.fam, tname);
      if (chainExists(R, tname, cmd.chain)) { R.errno = E.EEXIST; return 0; }
      const o = obj(R, 'CHAIN_USER_ADD', `chain ${cmd.chain}`);
      if (chainOf(t, cmd.chain)) o.err = E.EEXIST; // 核心裡有同名的鏈（iptables 看不到的：被改過名字的內建鏈、nft 建的）
      else t.chains.push({ name: cmd.chain, h: nextHandle(t), rules: [] });
      return 1;
    }
    case 'chain_del': {
      R.fn = 'chain_del';
      const t = tableOf(R.nf, R.fam, tname), v = viewOf(t, tname);
      const del = (c, explicit) => {
        if (cmd.verbose && !c.hook) io.out(`Deleting chain \`${c.name}'\n`);
        // nft_may_delete_chain：內建鏈 policy 是 ACCEPT、而且（快取裡）沒有規則才刪；不刪的那一個不送出去（skip）。
        // 指名一條鏈（-X INPUT）的時候快取只抓到鏈（NFT_CL_CHAINS），看不到規則：有規則的內建鏈照樣送出去，核心才說 EBUSY
        if (c.hook && !((c.policy || 'ACCEPT') === 'ACCEPT' && (explicit || !c.rules.length))) {
          if (explicit) { R.errno = E.EBUSY; return false; }
          return true;
        }
        const o = obj(R, 'CHAIN_DEL', `chain ${c.name}`);
        if (c.rules.length || refsOf(t, c.name)) o.err = E.EBUSY; // DELCHAIN NLM_F_NONREC：鏈還有人用（裡面的規則、跳過來的規則）
        else t.chains.splice(t.chains.indexOf(c), 1);
        return true;
      };
      if (cmd.chain) {
        const c = findChain(v, cmd.chain);
        if (!c) { R.errno = E.ENOENT; return 0; }
        return del(c, true) ? 1 : 0;
      }
      for (const c of [...HOOKS.map((h) => v.base[h]).filter(Boolean), ...v.user]) if (!del(c, false)) return 0;
      return 1;
    }
    case 'chain_rename': {
      R.fn = 'chain_user_rename';
      if (chainExists(R, tname, cmd.newname)) { R.errno = E.EEXIST; return 0; }
      if (!tableOf(R.nf, R.fam, tname)) obj(R, 'TABLE_ADD', `table ${tname}`);
      const t = tableMut(R.nf, R.fam, tname), c = findChain(viewOf(t, tname), cmd.chain);
      if (!c) { R.errno = E.ENOENT; return 0; }
      const o = obj(R, 'CHAIN_RENAME', `chain ${cmd.newname}`);
      if (chainOf(t, cmd.newname)) { o.err = E.EEXIST; return 1; }
      const old = c.name;
      c.name = cmd.newname;
      for (const x of t.chains) for (const y of x.rules) if (y.j === old && !XT[old] && !STD_TARGETS.has(old)) y.j = cmd.newname; // 跳過去的規則指的是那條鏈本身：改名字之後印出來是新的名字
      return 1;
    }
    case 'chain_set': {
      R.fn = 'chain_set';
      const pol = cmd.policy;
      if (pol === '-' && !cmd.counters) return 1;
      if (pol !== 'DROP' && pol !== 'ACCEPT' && pol !== '-') { R.errno = E.EINVAL; return 0; }
      if (!BUILTIN[tname]) { R.errno = E.ENXIO; return 0; }
      const t = builtinInit(R, tname, cmd.chain);
      if (!BUILTIN[tname].includes(cmd.chain)) { R.errno = E.ENOENT; return 0; }
      const c = viewOf(t, tname).base[cmd.chain];
      obj(R, 'CHAIN_UPDATE', `chain ${cmd.chain}`);
      if (pol !== '-') c.policy = pol;
      if (cmd.counters) cntSet(c, cmd.counters.p, cmd.counters.b);
      return 1;
    }
    case 'chain_restore': {
      if (!tableOf(R.nf, R.fam, tname)) obj(R, 'TABLE_ADD', `table ${tname}`);
      const t = tableMut(R.nf, R.fam, tname), c = findChain(viewOf(t, tname), cmd.chain);
      if (c) { c.rules = []; return 1; }
      const o = obj(R, 'CHAIN_USER_ADD', `chain ${cmd.chain}`);
      if (chainOf(t, cmd.chain)) o.err = E.EEXIST;
      else t.chains.push({ name: cmd.chain, h: nextHandle(t), rules: [] });
      return 1;
    }
    case 'table_flush': {
      R.fn = 'table_flush';
      if (!tableOf(R.nf, R.fam, tname)) return 1;
      obj(R, 'TABLE_FLUSH', `table ${tname}`);
      delete R.nf[R.fam][tname]; // 送出去的是 DELTABLE：整張表（連鏈）都不見，接下來的 : 行、規則再建回來
      return 1;
    }
    default: return 1;
  }
}
/** nft_commit：先在快取上做（失敗就停在那個指令），再送給核心（核心不收的一起報錯） */
function commit(R) {
  if (!R.ctx.root) R.die(4, 'Could not fetch rule set generation id: Permission denied (you must be root)');
  if (!R.nf) R.nf = nfWork(R.ctx.dev);
  const cmds = R.cmds;
  R.cmds = [];
  for (const cmd of cmds) {
    R.lineno = cmd.lineno;
    if (!runCmd(R, cmd)) { R.objs = []; R.klog = []; R.nf = null; return 0; }
  }
  // 批次送出去了：核心在這時候檢查、印訊息（pr_info：dmesg / journalctl -k 看得到）
  for (const m of R.klog) jrAdd(R.ctx.state, R.ctx.dev.id, { k: 'kern', m, p: 6 });
  const told = R.klog.length;
  const errs = R.objs.filter((o) => o.err);
  R.klog = [];
  const changed = R.objs.length > 0;
  R.objs = [];
  if (errs.length) {
    let msg = '';
    for (const o of errs) {
      msg += o.lineno ? `\nline ${o.lineno}: ${o.type} failed (${STRERR[o.err]})` : ` ${o.type} failed (${STRERR[o.err]})`;
      msg += `: ${o.what}`;
      if (!o.lineno) break;
    }
    R.nf = null;
    R.kernelErr = { errno: errs[0].err, told };
    R.die(4, msg);
  }
  if (changed) { nfCommit(R.ctx.dev, R.nf); R.changed = true; }
  R.nf = null;
  return 1;
}

// ───────────── 主程式 ─────────────
function mainCmd(R, argv) {
  doCommand(R, argv);
  if (commit(R)) return 0;
  const e = R.errno;
  R.io.err(`${R.prog}: ${nftStrerror(R.fn, e)}.${e === E.EINVAL ? " Run `dmesg' for more information." : ''}\n`);
  return 1;
}
/** 把 Getopt 收集到的 glibc 訊息印出來 */
const flushGetopt = (R, g) => { for (const t of g.errs) R.io.err(t + '\n'); g.errs = []; };
function saveMain(R, argv) {
  const longs = [L('counters', 0, 'c'), L('version', 0, 'V'), L('dump', 0, 'd'), L('table', 1, 't'), L('modprobe', 1, 'M'), L('file', 1, 'f')];
  const g = new Getopt(argv, 'bcdt:M:f:V');
  let table = null, withCounters = false, dump = false, file = null;
  for (;;) {
    const c = g.next(longs);
    flushGetopt(R, g);
    if (c === -1) break;
    const ch = String.fromCharCode(c);
    if (ch === 'b') R.io.err('-b/--binary option is not implemented\n');
    else if (ch === 'c') withCounters = true;
    else if (ch === 't') table = g.optarg;
    else if (ch === 'M') { /* modprobe：用不到 */ }
    else if (ch === 'f') {
      const e = R.ctx.writeFile ? R.ctx.writeFile(g.optarg, []) : 'Permission denied';
      if (e) { R.io.err(`Failed to open file, error: ${e}\n`); throw new Exit(1); }
      file = g.optarg; R.io.end(); R.io.file = [];
    } else if (ch === 'd') dump = true;
    else if (ch === 'V') { R.io.out(`${R.prog} v${IPT_VER}\n`); throw new Exit(0); }
    else { R.io.err(`Look at manual page \`${R.prog}.8' for more information.\n`); throw new Exit(1); }
  }
  if (g.optind < argv.length) { R.io.err('Unknown arguments found on commandline\n'); throw new Exit(1); }
  if (!R.ctx.root) R.die(4, 'Could not fetch rule set generation id: Permission denied (you must be root)');
  const nf = nfWork(R.ctx.dev), ctime = () => (R.ctx.ctime ? R.ctx.ctime() : 'Thu Jan  1 00:00:00 1970');
  let code = 0;
  if (!table) { for (const tn of ['mangle', 'security', 'raw', 'filter', 'nat']) if (tableOf(nf, R.fam, tn)) nftOk(R, () => saveTable(R.io, nf, R.fam, tn, withCounters, R.prog, ctime)); }
  else if (!BUILTIN[table] && !tableOf(nf, R.fam, table)) { R.io.err(`Table \`${table}' does not exist\n`); code = 1; }
  else if (BUILTIN[table]) nftOk(R, () => saveTable(R.io, nf, R.fam, table, withCounters, R.prog, ctime));
  if (file != null) { R.io.end(); const lines = R.io.file; R.io.file = null; R.ctx.writeFile(file, lines); }
  return dump ? 0 : code;
}
/** add_param_to_argv：iptables-restore 自己切字（雙引號、引號裡的反斜線） */
function splitParams(R, s) {
  const out = [];
  let open = false, esc = false, buf = '', had = false;
  const push = () => { if (buf.length > 1023) R.die(2, 'Parameter too long!'); out.push(buf); buf = ''; had = false; };
  for (const ch of s) {
    if (open) {
      if (esc) { buf += ch; esc = false; continue; }
      if (ch === '\\') { esc = true; continue; }
      if (ch !== '"') { buf += ch; continue; }
      open = false; push(); continue;
    }
    if (ch === '"') { open = true; had = true; continue; }
    if (ch === ' ' || ch === '\t' || ch === '\n') { if (buf.length || had) push(); continue; }
    buf += ch;
  }
  if (buf.length) push();
  return out;
}
function restoreMain(R, argv) {
  const longs = [L('counters', 0, 'c'), L('verbose', 0, 'v'), L('version', 0, 'V'), L('test', 0, 't'), L('help', 0, 'h'), L('noflush', 0, 'n'), L('modprobe', 1, 'M'), L('table', 1, 'T'),
    L('ipv4', 0, '4'), L('ipv6', 0, '6'), L('wait', 2, 'w'), L('wait-interval', 2, 'W')];
  const g = new Getopt(argv, 'bcvVthnM:T:wW');
  let counters = false, verbose = 0, testing = false, tablename = null;
  for (;;) {
    const c = g.next(longs);
    flushGetopt(R, g);
    if (c === -1) break;
    const ch = String.fromCharCode(c);
    if (ch === 'b') R.io.err('-b/--binary option is not implemented\n');
    else if (ch === 'c') counters = true;
    else if (ch === 'v') verbose++;
    else if (ch === 'V') { R.io.out(`${R.prog} v${IPT_VER}\n`); throw new Exit(0); }
    else if (ch === 't') testing = true;
    else if (ch === 'h') {
      R.io.err(`Usage: ${R.prog} [-c] [-v] [-V] [-t] [-h] [-n] [-T table] [-M command] [-4] [-6] [file]\n\t   [ --counters ]\n\t   [ --verbose ]\n\t   [ --version]\n\t   [ --test ]\n\t   [ --help ]\n\t   [ --noflush ]\n\t   [ --table=<TABLE> ]\n\t   [ --modprobe=<command> ]\n\t   [ --ipv4 ]\n\t   [ --ipv6 ]\n`);
      throw new Exit(0);
    } else if (ch === 'n') R.noflush = true;
    else if (ch === 'M') { /* 用不到 */ }
    else if (ch === 'T') tablename = g.optarg;
    else if (ch === 'w' || ch === 'W') { if (g.optarg == null && g.optind < argv.length && argv[g.optind][0] !== '-' && argv[g.optind][0] !== '!') g.optind++; }
    else { R.io.err(`Try \`${R.prog} -h' for more information.\n`); throw new Exit(1); }
  }
  let input;
  if (g.optind === argv.length - 1) {
    const x = R.ctx.readFile ? R.ctx.readFile(argv[g.optind]) : { err: 'No such file or directory' };
    if (x.err) { R.io.err(`Can't open ${argv[g.optind]}: ${x.err}\n`); throw new Exit(1); }
    input = x.lines;
  } else if (g.optind < argv.length) { R.io.err('Unknown arguments found on commandline\n'); throw new Exit(1); }
  else if (R.ctx.stdin) input = R.ctx.stdin;
  else {
    R.io.hint(`${R.prog} 從標準輸入讀規則（iptables-save 的格式）：真的終端機會停在這裡等你打字，按 Ctrl-D 結束。這裡當成什麼都沒打 —— 用 ${R.prog} 檔案、${R.prog} < 檔案，或 iptables-save | ${R.prog}`);
    input = [];
  }
  R.restore = true;
  let inTable = false, cur = null, line = 0;
  R.line = 0;
  for (const raw of input) {
    const buf = raw + '\n';
    line++; R.line = line; R.lineno = line;
    let ret = 0;
    if (buf[0] === '\n') continue;
    if (buf[0] === '#') { if (verbose) R.io.out(buf); continue; }
    if (inTable && buf.startsWith('COMMIT') && (buf[6] === '\n' || buf[6] === undefined)) {
      ret = testing ? (R.cmds = [], 1) : commit(R);
      inTable = false;
    } else if (buf[0] === '*' && !inTable) {
      const name = buf.slice(1).split(/[ \t\n]+/).find((x) => x !== '');
      if (!name) R.die(2, `${R.prog}: line ${line} table name invalid`);
      if (!BUILTIN[name]) R.die(2, `${R.prog}: line ${line} table name '${name}' invalid`);
      cur = name;
      if (tablename && tablename !== name) continue;
      // nft_cmd_table_flush：-v 的時候不是整張表刪掉，而是一條一條鏈清空、刪掉（會印 Flushing chain / Deleting chain）
      if (!R.noflush && verbose) R.cmds.push({ op: 'flush', table: name, chain: null, verbose: true, lineno: line }, { op: 'chain_del', table: name, chain: null, verbose: true, lineno: line });
      else if (!R.noflush) R.cmds.push({ op: 'table_flush', table: name, lineno: line });
      inTable = true; ret = 1;
    } else if (buf[0] === ':' && inTable) {
      const toks = buf.slice(1).split(/[ \t\n]+/).filter((x) => x !== '');
      const chain = toks[0];
      if (!chain) R.die(2, `${R.prog}: line ${line} chain name invalid`);
      assertChainName(R, chain);
      const policy = toks[1];
      if (!policy) R.die(2, `${R.prog}: line ${line} policy invalid`);
      if (BUILTIN[cur].includes(chain)) {
        const ctrs = toks[2];
        const m = ctrs != null ? /^\[(\d+):(\d+)\]/.exec(ctrs) : null;
        if ((ctrs == null && counters) || (ctrs != null && !m)) R.die(2, `invalid policy counters for chain '${chain}'`);
        R.cmds.push({ op: 'chain_set', table: cur, chain, policy, counters: counters && m ? { p: +m[1], b: +m[2] } : null, lineno: line });
      } else R.cmds.push({ op: 'chain_restore', table: cur, chain, lineno: line });
      ret = 1;
    } else if (inTable) {
      const args = [R.prog, '-t', cur];
      for (let i = 0; !R.noflush && i < verbose; i++) args.push('-v');
      let rest = buf, pcnt = null, bcnt = null;
      if (rest[0] === '[') {
        const k = rest.indexOf(']');
        if (k < 0) R.die(2, `Bad line ${line}: need ]\n`);
        const inner = rest.slice(1).replace(/^:+/, '');
        const c1 = inner.indexOf(':');
        if (!inner || inner[0] === ']') R.die(2, `Bad line ${line}: need :\n`);
        pcnt = c1 >= 0 ? inner.slice(0, c1) : inner;
        const after = c1 >= 0 ? inner.slice(c1 + 1).replace(/^\]+/, '') : '';
        const k2 = after.indexOf(']');
        bcnt = after ? (k2 >= 0 ? after.slice(0, k2) : after) : null;
        if (!bcnt) R.die(2, `Bad line ${line}: need ]\n`);
        rest = rest.slice(k + 1);
      }
      if (counters && pcnt && bcnt) args.push('--set-counters', pcnt, bcnt);
      args.push(...splitParams(R, rest));
      doCommand(R, args);
      ret = 1;
    }
    if (tablename && cur && tablename !== cur) continue;
    if (!ret) {
      R.io.err(`${R.prog}: line ${R.lineno} failed${R.errno ? `: ${nftStrerror(R.fn, R.errno)}.` : ''}\n`);
      throw new Exit(1);
    }
  }
  if (inTable) { R.io.err(`${R.prog}: COMMIT expected at line ${line + 1}\n`); throw new Exit(1); }
  return 0;
}

/**
 * 跑一次 iptables 家族的程式。argv[0] 是打的那個名字（/usr/sbin/iptables 也可以）
 */
export function xtablesRun(argv0, ctx) {
  let argv = argv0.slice();
  let name = basename(argv[0]);
  // iptables-legacy：Ubuntu 也裝了（xtables-legacy-multi），可是預設用的是 nft 的；legacy 的表和 nft 的是兩套
  if (/^(ip6?tables-legacy(-save|-restore)?|xtables-legacy-multi)$/.test(name)) {
    const io = new Out(), v6 = name.startsWith('ip6');
    if (argv.slice(1).some((a) => a === '-V' || a === '--version')) io.out(`${name.replace(/-legacy.*$/, '').replace('xtables', 'iptables')}${name.includes('save') ? '-save' : name.includes('restore') ? '-restore' : ''} v1.8.10 (legacy)\n`);
    else io.hint(`${name} 是舊的 x_tables 介面（核心的 ip${v6 ? '6' : ''}_tables 模組），和 iptables（nf_tables）是兩套規則：Ubuntu 24.04 預設用 nf_tables，這個模擬只做了 nf_tables 那一套。用 ${v6 ? 'ip6tables' : 'iptables'}`);
    io.end();
    return { lines: io.lines, code: io.lines.some((l) => l.h) ? 2 : 0 };
  }
  if (name === 'iptables-apply') {
    const io = new Out();
    io.hint('iptables-apply 先套用新的規則，等你在時間內按 y 確認，沒確認就自動改回舊的（遠端改防火牆的保險）。這個模擬沒有做它：先用 iptables-save > 檔案 備份，再 iptables-restore');
    io.end();
    return { lines: io.lines, code: 2 };
  }
  if (name === 'xtables-nft-multi' || !KIND[name] && !SUBCMDS.includes(name)) {
    if (argv.length > 1 && (KIND[argv[1]] || SUBCMDS.includes(argv[1]))) { argv = argv.slice(1); name = argv[0]; }
    else if (name === 'xtables-nft-multi') {
      const io = new Out();
      io.err('ERROR: No valid subcommand given.\nValid subcommands:\n' + SUBCMDS.map((s) => ` * ${s}\n`).join(''));
      io.end();
      return { lines: io.lines, code: 1 };
    }
  }
  const kind = KIND[name];
  if (!kind) {
    const io = new Out();
    io.hint(`這個模擬沒有做 ${name}：${/translate/.test(name) ? '它把 iptables 的規則翻成 nft 的寫法（iptables-translate -A INPUT -p tcp --dport 22 -j ACCEPT）' : /arptables|ebtables/.test(name) ? '它管的是 ARP / 橋接器（bridge）的過濾，不是 IP 封包' : /monitor/.test(name) ? '它即時印出規則的變化（nft monitor 的 iptables 版本）' : '請改用 iptables、ip6tables、iptables-save、iptables-restore'}`);
    io.end();
    return { lines: io.lines, code: 2 };
  }
  const fam = kind.endsWith('6') ? 'ip6' : 'ip';
  const prog = kind.startsWith('main') ? (fam === 'ip6' ? 'ip6tables' : 'iptables') : basename(argv[0]);
  const R = new Run(ctx, prog, fam);
  R.etcProto = (s) => { const e = ETC_PROTO.find((x) => x[0] === s || x.slice(2).includes(s)); return e ? e[1] : null; };
  let code;
  try {
    if (kind.startsWith('main')) code = mainCmd(R, argv);
    else if (kind.startsWith('save')) code = saveMain(R, argv);
    else code = restoreMain(R, argv);
  } catch (x) {
    if (!(x instanceof Exit)) throw x;
    code = x.code;
  }
  R.io.end();
  if (R.kernelErr && R.kernelErr.told) R.io.hint(`核心拒絕了這一批改動（整批都沒有生效）：x_tables 的檢查把原因寫在核心的紀錄裡 —— sudo dmesg | tail 看得到`);
  else if (R.kernelErr && R.kernelErr.errno === E.EINVAL) R.io.hint('核心拒絕了這一批改動（整批都沒有生效）。這一種核心沒有說原因：常見的是 xt 模組不能用在跳過來的那個 hook（例如 -m mac 用在 OUTPUT），或 -m recent 的 --set 加了 --seconds');
  return { lines: R.io.lines, code, changed: R.changed };
}
