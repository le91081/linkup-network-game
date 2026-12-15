// Ubuntu 24.04 的 nft（nftables 1.0.9 "Old Doc Yak #3"，編譯時 --with-xtables --with-json）。
// 照原始碼做：
//   src/main.c         選項（getopt_long "+hvVf:D:iI:coastSNunypTejd:"）、nft_options_check（選項要在指令前面）、-h / -v / -V 印的東西
//   src/libnftables.c  nft_run_cmd_from_buffer（命令列：參數用空白接起來、後面加 \n）/ nft_run_cmd_from_filename（-f 檔案、-f - 是 /dev/stdin）：
//                      解析 → nft_evaluate（先抓核心的資料、再檢查每一個指令）→ nft_netlink（一整批送給核心）→ 最後才把錯誤印出來
//   src/cache.c        每一種指令要先抓哪些核心的資料（list 要全部；add rule 沒有 position 的話不抓規則；flush 什麼都不抓 …）
//   src/evaluate.c     指令的檢查（表、鏈不在：did you mean …；hook、priority、policy；規則交給 ui/nft-eval.js）
//   src/cmd.c          核心回的錯誤（Could not process rule: …、ENOENT 的 did you mean …、鏈的 EOPNOTSUPP 的說明）
//   src/erec.c         錯誤的樣子（檔名:行:欄-欄: Error: …、原來那一行、^^^ ~~~）
//   src/rule.c         nft list 印的樣子（TAB 縮排、priority 的名字、-a 的 handle）；src/monitor.c：-e 印回來的樣子
// 核心那一邊照 Linux 6.8（net/netfilter/nf_tables_api.c）：一整批是一個交易，有一個錯就什麼都不算、但每一個錯都回報（不會停在第一個）；
//   表 / 鏈 / 規則不在是 ENOENT、create 已經有了是 EEXIST、鏈還被 jump 參照是 EBUSY、jump 到自己（繞回來）是 ELOOP、jump 到 base chain 是 EOPNOTSUPP；
//   鏈的 type 只能掛在某些 hook（nat 不能 forward、route 只能 output）、nat 的 priority 要大於 -200；
//   reject 只能在 input / forward / output / prerouting、snat 在 postrouting / input、dnat 和 redirect 在 prerouting / output、masquerade 在 postrouting，
//   而且 NAT 要在 type nat 的鏈（nft_reject.c、nft_nat.c、nft_masq.c、nft_redir.c 的 validate：要送出交易的時候才檢查，錯的是整個指令）。
//
// nftMain(argv, ctx) → { lines: [{ t, e（stderr）, h（遊戲的說明） }], code（0 / 1）, changed（核心裡的規則改了） }
// ctx：{ dev, root（CAP_NET_ADMIN：sudo）, fwd(名字, v6) → [位址…], readFile(路徑) → { lines } | { err }, stdin（-f - 讀的那幾行；沒有是 null）,
//        ifIndex(名字) → 號碼 | 0, ifName(號碼) → 名字 | null, serv(port, proto) → 名字 | null（-S） }
import { Getopt } from './term-getopt.js';
import { Parser, strDist } from './nft-parse.js';
import { evalRule, EvalErr, Unsup } from './nft-eval.js';
import { ruleText } from '../engine/nftrule.js';
import { nfOf, nfMut, nfWork, nfCommit, chainOf, cntOf, cntSet, cntZero, regNext, baseOf, builtinBase } from '../engine/netfilter.js';
import { iptRuleN, hasXt } from './nft-ipt.js';
import { tableJson, chainJson, ruleJson, listLine, echoLine } from './nft-json.js';
import { iptCompat } from './ipt-nft.js';

export const NFT_VERSION = 'nftables v1.0.9 (Old Doc Yak #3)';
/** nftables 1.0.9-1build1 裝的 /etc/nftables.conf（Debian 的 debian/nftables.conf；nftables.service 開機時 nft -f 它，Ubuntu 預設沒有啟用） */
export const NFTABLES_CONF = ['#!/usr/sbin/nft -f', '', 'flush ruleset', '', 'table inet filter {', '\tchain input {', '\t\ttype filter hook input priority filter;', '\t}', '\tchain forward {', '\t\ttype filter hook forward priority filter;', '\t}', '\tchain output {', '\t\ttype filter hook output priority filter;', '\t}', '}'];
/** nft_options[]（照 IDX_ 的順序：-h 的說明也照這個順序分四段） */
const OPTS = [
  ['h', 'help', null, 'Show this help'],
  ['v', 'version', null, 'Show version information'],
  ['V', null, null, 'Show extended version information'],
  ['f', 'file', '<filename>', 'Read input from <filename>'],
  ['D', 'define', '<name=value>', 'Define variable, e.g. --define foo=1.2.3.4'],
  ['i', 'interactive', null, 'Read input from interactive CLI'],
  ['I', 'includepath', '<directory>', 'Add <directory> to the paths searched for include files. Default is: /etc'],
  ['c', 'check', null, 'Check commands validity without actually applying the changes.'],
  ['o', 'optimize', null, 'Optimize ruleset'],
  ['a', 'handle', null, 'Output rule handle.'],
  ['s', 'stateless', null, 'Omit stateful information of ruleset.'],
  ['t', 'terse', null, 'Omit contents of sets.'],
  ['S', 'service', null, 'Translate ports to service names as described in /etc/services.'],
  ['N', 'reversedns', null, 'Translate IP addresses to names.'],
  ['u', 'guid', null, 'Print UID/GID as defined in /etc/passwd and /etc/group.'],
  ['n', 'numeric', null, 'Print fully numerical output.'],
  ['y', 'numeric-priority', null, 'Print chain priority numerically.'],
  ['p', 'numeric-protocol', null, 'Print layer 4 protocols numerically.'],
  ['T', 'numeric-time', null, 'Print time values numerically.'],
  ['e', 'echo', null, 'Echo what has been added, inserted or replaced.'],
  ['j', 'json', null, 'Format output in JSON'],
  ['d', 'debug', '<level [,level...]>', 'Specify debugging level (scanner, parser, eval, netlink, mnl, proto-ctx, segtree, all)'],
];
const OPTSTRING = '+' + OPTS.map(([c, , a]) => c + (a ? ':' : '')).join('');
const LONGS = OPTS.filter((o) => o[1]).map(([c, n, a]) => ({ name: n, has: a ? 1 : 0, val: c.charCodeAt(0) }));
const DEBUG = ['scanner', 'parser', 'eval', 'netlink', 'mnl', 'proto-ctx', 'segtree', 'all'];
/** show_help：printf("%-34s%s\n", "  -c, --long <arg>", 說明)（optbuf 只有 35 個字元） */
function helpLines(prog) {
  const opt = ([c, n, a, h]) => `  -${c}${n ? `, --${n}` : ''}${a ? ` ${a}` : ''}`.slice(0, 34).padEnd(34) + h;
  const sec = (a, b) => OPTS.slice(a, b).map(opt);
  return [`Usage: ${prog} [ options ] [ cmds... ]`, '', 'Options (general):', ...sec(0, 3), '', 'Options (ruleset input handling):', ...sec(3, 9),
    '', 'Options (ruleset list formatting):', ...sec(9, 19), '', 'Options (command output formatting):', ...sec(19, 22), ''];
}
const STRERR = { ENOENT: 'No such file or directory', EEXIST: 'File exists', EBUSY: 'Device or resource busy', EOPNOTSUPP: 'Operation not supported',
  ELOOP: 'Too many levels of symbolic links', EMLINK: 'Too many links', EPERM: 'Operation not permitted', EINVAL: 'Invalid argument', ERANGE: 'Numerical result out of range' };
const FAMS = ['ip', 'ip6', 'inet'];
const HOOKS = ['prerouting', 'input', 'forward', 'output', 'postrouting'];
/** std_prios（NF_IP_PRI_*） */
const STD_PRIOS = [['raw', -300], ['mangle', -150], ['dstnat', -100], ['filter', 0], ['security', 50], ['srcnat', 100]];
/** std_prio_family_hook_compat（ip、ip6、inet；arp / netdev 只有 filter） */
function prioCompat(name, fam, hook) {
  if (name === 'filter') return true;
  if (!FAMS.includes(fam)) return false;
  if (name === 'dstnat') return hook === 'prerouting' || hook === 'output';
  if (name === 'srcnat') return hook === 'input' || hook === 'postrouting';
  return true;
}
/** prio2str：差 10 以內的第一個標準名字（和這個 hook 不相容就印數字）、+ / - 差多少；-y / -n 一律數字 */
export function prioText(prio, fam, hook, numeric) {
  if (!numeric) for (const [n, v] of STD_PRIOS) {
    if (Math.abs(prio - v) <= 10) {
      if (!prioCompat(n, fam, hook)) break;
      const off = prio - v;
      return off > 0 ? `${n} + ${off}` : off < 0 ? `${n} - ${-off}` : n;
    }
  }
  return String(prio);
}
/** chain 的 type 能掛的 hook（Linux 6.8：nft_chain_filter.c、nft_chain_nat.c、nft_chain_route.c 的 hook_mask） */
const TYPE_HOOKS = { filter: HOOKS, nat: ['prerouting', 'input', 'output', 'postrouting'], route: ['output'] };

// ───────────── misspell.c：string_misspell_update ─────────────
function misThreshold(a, b) {
  const mx = Math.max(a.length, b.length), mn = Math.min(a.length, b.length);
  if (mx <= 1) return -1;
  return mx - mn <= 1 ? Math.max(Math.ceil(mx / 3), 1) : Math.ceil((mx + 2) / 3);
}
/** 距離在門檻內、最小的那一個（一樣的話先找到的） */
function misspell(word, items, nameOf) {
  let best = null, bd = Infinity;
  for (const it of items) {
    const c = nameOf(it), th = misThreshold(c, word);
    if (th < 0) continue;
    const d = strDist(c, word);
    if (d <= th && d < bd) { best = it; bd = d; }
  }
  return best;
}

// ───────────── 錯誤（erec.c） ─────────────
/**
 * 一筆錯誤：{ loc（{ line, c1, c2, src }）, locs（~~~ 的位置）, msg }；src = { kind: 'buffer' | 'stdin' | 'file' | 'internal' | 'netlink', name, text, from: { src, loc }（include 進來的） }
 * 回傳要印到 stderr 的那幾行
 */
export function erecLines(e) {
  const L = e.loc, src = L.src;
  const out = [];
  if (src.kind === 'netlink') return [`netlink: Error: ${e.msg}`];
  for (let f = src.from, pre = 'In file included from'; f && f.src.kind !== 'internal'; f = f.src.from, pre = '                 from')
    out.push(`${pre} ${f.src.name}:${f.loc.line}:${f.loc.c1}-${f.loc.c2}:`);
  const prefix = src.kind === 'buffer' ? '' : src.kind === 'internal' ? 'internal:0:0-0: ' : `${src.name}:${L.line}:${L.c1}-${L.c2}: `;
  const msg = `${prefix}Error: ${e.msg}`.split('\n');
  out.push(...msg);
  let line = null;
  if (src.kind === 'buffer') line = src.text.split('\n')[0];
  else if (src.kind === 'stdin' || src.kind === 'file') line = src.text.split('\n')[L.line - 1] ?? '';
  if (line == null) { out.push(''); return out; }
  out.push(line);
  const all = [L, ...(e.locs || [])];
  const end = Math.max(...all.map((l) => l.c2 || 0));
  const buf = new Array(end).fill(' ');
  for (let i = 0; i < end && i < line.length; i++) if (line[i] === '\t') buf[i] = '\t';
  for (let k = all.length - 1; k >= 0; k--) { const l = all[k]; for (let i = l.c1 ? l.c1 - 1 : 0; i < l.c2; i++) buf[i] = k ? '~' : '^'; }
  out.push(buf.join(''));
  return out;
}

/** 解析器給的東西（指令、錯誤）裡的每一個位置記上它是哪一份輸入（include 的檔案自己的位置已經記了） */
function stamp(x, src, seen = new Set()) {
  if (!x || typeof x !== 'object' || seen.has(x)) return;
  seen.add(x);
  if (typeof x.line === 'number' && typeof x.c1 === 'number' && typeof x.c2 === 'number' && !x.src) x.src = src;
  for (const k of Object.keys(x)) if (k !== 'src') stamp(x[k], src, seen);
}

// ───────────── 執行 ─────────────
const CACHE_T = 1, CACHE_C = 2, CACHE_R = 4, CACHE_UPDATE = 8;
class Run {
  constructor(ctx, o) {
    this.ctx = ctx;
    this.o = o;
    this.lines = [];
    this.msgs = [];
    this.changed = false;
    this.incPaths = ['/etc', ...o.incPaths];
  }
  out(t) { this.lines.push({ t }); }
  err(t) { this.lines.push({ t, e: true }); }
  hint(t) { this.lines.push({ t, h: true }); }
  printMsgs() { for (const m of this.msgs) for (const l of erecLines(m)) this.err(l); this.msgs = []; }
  q(loc, msg, locs) { this.msgs.push({ loc, msg, locs }); }

  // ───── 解析（含 include） ─────
  parse(src, scope, depth = 1) {
    const p = new Parser(src.text, { scope, include: (name, loc, parser) => this.include(name, loc, parser, src, scope, depth) });
    const r = p.parse();
    stamp(r, src);
    return { cmds: r.cmds, errs: r.errs, nerrs: p.nerrs };
  }
  /** scanner_include_file：/ 或 ./ ../ 開頭的照路徑，不然在 include 的目錄裡（/etc，再來是 -I 給的）找 */
  include(name, loc, parser, from, scope, depth) {
    loc.src = from;
    const fail = (msg) => parser.sem(loc, msg);
    if (/[*?[]/.test(name)) throw new Unsup('include 的萬用字元（* ? [ ]）', loc);
    const search = !(name.startsWith('./') || name.startsWith('../') || name.startsWith('/'));
    const cands = search ? this.incPaths.map((p) => `${p.replace(/\/+$/, '')}/${name}`) : [name];
    for (const path of cands) {
      const f = this.ctx.readFile(path);
      if (f.err && /Is a directory/.test(f.err)) return; // glob(GLOB_MARK) 把目錄標成 path/：跳過，但算是找到了
      if (f.err && /No such file/.test(f.err)) continue;
      if (depth >= 16) fail('Include nested too deeply, max 16 levels');
      if (f.err) fail(`Could not open file "${path}": ${f.err}\n`);
      const src = { kind: 'file', name: path, text: f.lines.join('\n') + (f.lines.length ? '\n' : ''), from: { src: from, loc } };
      const sub = this.parse(src, scope, depth + 1);
      parser.cmds.push(...sub.cmds);
      parser.errs.push(...sub.errs);
      parser.nerrs += sub.nerrs;
      return;
    }
    fail(`File not found: ${name}`);
  }

  /** 一份輸入（命令列、檔案、stdin）：解析 → 檢查 → 送給核心 → 印錯誤。回傳 0 / 1 */
  run(src, scope, viaBuffer) {
    let P;
    try { P = this.parse(src, scope); } catch (e) { if (e instanceof Unsup) return this.unsup(e); throw e; }
    this.msgs.push(...P.errs);
    let nerrs = P.nerrs;
    const cmds = expand(P.cmds);
    // nft_cache_evaluate：名字太長、要先抓哪些核心的資料
    let flags = 0;
    for (const c of cmds) {
      for (const [n, l] of [[c.table, c.tLoc], [c.chain, c.cLoc]]) if (n != null && n.length > 256 && c.obj !== 'unsup') { this.q(l, 'name too long, 256 characters maximum allowed'); this.printMsgs(); return 1; }
      flags |= cacheFlags(c, this.o);
    }
    if (flags && !this.ctx.root) {
      // 一般帳號：抓核心的資料（table 的 dump）就被拒絕了（nft_cache_update → cache initialization failed）
      if (viaBuffer) this.err('Operation not permitted (you must be root)');
      this.msgs.push({ loc: { src: { kind: 'netlink' } }, msg: 'cache initialization failed: Operation not permitted' });
      this.printMsgs();
      return 1;
    }
    const nf0 = nfOf(this.ctx.dev);
    this.cache = buildCache(nf0, flags);
    // nft_evaluate：一個一個檢查（錯了 10 個就停）
    let bad = nerrs > 0;
    for (const c of cmds) {
      try { this.evalCmd(c, flags); } catch (e) {
        if (e instanceof Unsup) { this.printMsgs(); return this.unsup(e); }
        if (!(e instanceof EvalErr)) throw e;
        this.q(e.loc, e.msg, e.locs);
        bad = true;
        if (++nerrs === 10) break;
      }
    }
    if (bad) { this.printMsgs(); return 1; }
    // nft_netlink：送給核心（list 在這裡就印出來了）
    const rc = this.netlink(cmds);
    this.printMsgs();
    return rc;
  }
  unsup(e) {
    this.printMsgs();
    this.hint(`這個模擬的 nft 沒有做 ${e.what}。`);
    this.hint('做了的：ip / ip6 / inet 的 table、chain、rule（add、create、insert、replace、delete、destroy、flush、rename、list、reset），比對 ip、ip6、tcp、udp、icmp、icmpv6、ether、ct、meta 的欄位，counter、log、limit、reject、NAT、jump / goto 與判決。');
    return 1;
  }

  // ───── 檢查（evaluate.c 的 cmd_evaluate） ─────
  famOk(c) {
    if (c.fam && !FAMS.includes(c.fam)) throw new Unsup(`${c.fam} 家族的表`, c.famLoc || c.loc);
  }
  ctab(fam, name) { return this.cache.tables.find((t) => t.fam === fam && t.name === name) || null; }
  tableNotFound(c) {
    const t = this.cache.has & CACHE_T ? misspell(c.table, this.cache.tables, (x) => x.name) : null;
    throw new EvalErr(c.tLoc, t ? `No such file or directory; did you mean table ‘${t.name}’ in family ${t.fam}?` : 'No such file or directory');
  }
  chainNotFound(c) {
    const hit = this.cache.has & CACHE_C ? misspellChain(c.chain, this.cache.tables) : null;
    throw new EvalErr(c.cLoc, hit ? `No such file or directory; did you mean chain ‘${hit.c.name}’ in table ${hit.t.fam} ‘${hit.t.name}’?` : 'No such file or directory');
  }
  evalCmd(c, flags) {
    if (c.obj === 'unsup') throw new Unsup(c.what, c.loc0);
    switch (c.op) {
      case 'add': case 'create': case 'insert': case 'replace': {
        this.famOk(c);
        if (c.obj === 'table') {
          if (!this.ctab(c.fam, c.table)) this.cache.tables.push({ fam: c.fam, name: c.table, chains: [] });
          if (c.block && c.block.other.length) throw new Unsup(`表裡的 ${c.block.other[0].what}`, c.block.other[0].loc);
          return;
        }
        if (c.obj === 'chain') {
          const t = this.ctab(c.fam, c.table);
          if (!t) this.tableNotFound(c);
          if (!t.chains.some((x) => x.name === c.chain)) t.chains.push({ name: c.chain, rules: [] });
          if (c.block) c.spec = this.chainSpec(c);
          return;
        }
        // 規則：ui/nft-eval.js（型別、協定相依、衝突 …）
        c.k = evalRule(c.rule, { fam: c.fam, fwd: this.ctx.fwd, ifIndex: this.ctx.ifIndex, ifName: this.ctx.ifName });
        if (flags & CACHE_UPDATE) this.ruleCacheUpdate(c);
        return;
      }
      case 'delete': case 'destroy': {
        if (c.obj === 'table') { const i = this.cache.tables.findIndex((t) => t.fam === c.fam && t.name === c.table); if (i >= 0) this.cache.tables.splice(i, 1); }
        if (c.obj === 'chain') { const t = this.ctab(c.fam, c.table); if (t) t.chains = t.chains.filter((x) => x.name !== c.chain); }
        return;
      }
      case 'list': {
        if (c.obj === 'table' || c.obj === 'chain') {
          const t = this.ctab(c.fam, c.table);
          if (!t) this.tableNotFound(c);
          if (c.obj === 'chain' && !t.chains.some((x) => x.name === c.chain)) this.chainNotFound(c);
        } else if (['set', 'map', 'meter', 'flowtable', 'counter', 'quota', 'limit', 'secmark', 'synproxy'].includes(c.obj)) {
          const t = this.ctab(c.fam, c.table);
          if (!t) this.tableNotFound(c);
          // 這個模擬的表裡沒有 set、map、具名的物件：一定找不到
          if (c.obj === 'set' || c.obj === 'map' || c.obj === 'meter') throw new EvalErr(c.objLoc, 'No such file or directory');
          if (c.obj === 'flowtable') throw new EvalErr(c.objLoc, 'No such file or directory');
        } else if (c.one && c.table != null && !this.ctab(c.fam, c.table)) this.tableNotFound(c);
        return;
      }
      case 'reset':
        if (c.table != null && !this.ctab(c.fam, c.table)) this.tableNotFound(c);
        return;
      case 'rename': {
        const t = this.ctab(c.fam, c.table);
        if (!t) this.tableNotFound(c);
        if (!t.chains.some((x) => x.name === c.chain)) this.chainNotFound(c);
        return;
      }
      default: return;
    }
  }
  /** chain_evaluate：hook 這個家族有沒有、priority 的名字和這個 hook 相不相容、policy、device */
  chainSpec(c) {
    const b = c.block, h = b.hook, s = { policy: null, comment: b.comment };
    if (b.offload) throw new Unsup('flags offload', b.offload);
    if (b.policy) {
      let v = b.policy.v;
      if (typeof v === 'object') {
        const sv = v.k === 'sym' ? v.s : null;
        if (sv !== 'accept' && sv !== 'drop') throw new EvalErr(v.loc, 'wrong policy');
        v = sv;
      }
      s.policy = { v, loc: b.policy.loc };
    }
    if (!h) { if (b.devices) throw new Unsup('devices', b.devices); return s; }
    if (!HOOKS.includes(h.hook) && !(c.fam === 'inet' && h.hook === 'ingress')) throw new EvalErr(h.hookLoc, `The ${c.fam} family does not support this hook`);
    if (h.hook === 'ingress') throw new Unsup('ingress hook', h.hookLoc);
    let prio;
    const p = h.prio;
    const v = p.v ? (p.v.k === 'num' ? { n: Number(p.v.v) } : { name: String(p.v.s ?? p.v.v), off: 0 }) : p;
    if (v.n != null) prio = v.n;
    else {
      const m = /^(\S+) ([+-]) (\d+)$/.exec(v.name) || null;
      const name = m ? m[1] : v.name, off = m ? (m[2] === '+' ? +m[3] : -m[3]) : v.off || 0;
      const std = STD_PRIOS.find(([n]) => n === name);
      if (!std || !prioCompat(name, c.fam, h.hook)) throw new EvalErr(p.loc, 'invalid priority expression value in this context.');
      prio = std[1] + off;
    }
    if (h.dev) throw new EvalErr(h.dev.loc, 'This chain type cannot be bound to device');
    return { ...s, type: h.type, typeLoc: h.typeLoc, hook: h.hook, prio, prioLoc: p.loc };
  }
  /** rule_cache_update（快取裡有規則的時候：add / insert 有 position、handle、index） */
  ruleCacheUpdate(c) {
    const t = this.ctab(c.fam, c.table);
    if (!t) this.tableNotFound(c);
    const ch = t.chains.find((x) => x.name === c.chain);
    if (!ch) this.chainNotFound(c);
    let at = null;
    if (c.pos) {
      const i = c.pos.k === 'index' ? (c.pos.n < ch.rules.length ? c.pos.n : -1) : ch.rules.indexOf(c.pos.n);
      if (i < 0) throw new EvalErr(c.pos.loc, 'Could not process rule: No such file or directory');
      at = i;
      // index 換成那一條規則的 handle（link_rules）；那一條是同一批新加的（還沒有 handle）就記住它
      c.ref = ch.rules[i];
    }
    if (c.op === 'insert') ch.rules.splice(at == null ? 0 : at, 0, c);
    else if (c.op === 'add') ch.rules.splice(at == null ? ch.rules.length : at + 1, 0, c);
  }

  // ───── 核心（nf_tables_api.c） ─────
  netlink(cmds) {
    if (!cmds.length) return 0;
    const ctx = this.ctx, o = this.o;
    if (!ctx.root) {
      // nfnetlink_rcv：沒有 CAP_NET_ADMIN，整批（batch begin 的 seq）回 EPERM：每一個指令都算到
      for (const c of cmds) this.q(c.loc, 'Could not process rule: Operation not permitted');
      return 1;
    }
    let K = new Kernel(this, nfWork(ctx.dev));
    for (const c of cmds) K.cmd(c);
    if (!K.errs.length) {
      // 送出交易前（nf_tables_validate）：有 reject、NAT、jump 的表要整張檢查；錯了就整批重來一次（-EAGAIN：NFNL_BATCH_REPLAY），這次每一條規則加進去就檢查
      const badT = K.validateAll();
      if (badT) {
        const base = nfWork(ctx.dev);
        carryHandles(K.nf, base);
        const K2 = new Kernel(this, base, new Set([...badT].map((t) => sameTable(K.nf, t, base))));
        for (const c of cmds) K2.cmd(c);
        K = K2;
      }
    }
    for (const e of K.errs) this.q(e.loc, e.msg, e.locs);
    if (K.errs.length || o.check) {
      // 交易取消了：表裡 handle 的計數器（還有表的 handle）不會倒回去
      if (handlesMoved(K.nf, nfOf(ctx.dev))) carryHandles(K.nf, nfMut(ctx.dev));
      return K.errs.length ? 1 : 0;
    }
    nfCommit(ctx.dev, K.nf);
    for (const [x, p, b] of K.counters) cntSet(x, p, b);
    // reset：核心在把規則傳回來的時候（NFT_MSG_GETRULE_RESET）順便歸零
    for (const r of K.zero) cntZero(r);
    this.changed = K.dirty || K.zero.length > 0;
    this.ruleChange = K.dirty;
    // -e：文字的一行一行印；-j 的整批做完以後印一行（json_print_echo）
    if (o.json) { if (K.echo.length) this.out(echoLine(K.echo.map((e) => e.j()))); } else for (const e of K.echo) this.out(typeof e.x === 'function' ? e.x() : e.x);
    return 0;
  }
}

/** nft_cmd_expand：add table { chain … { 規則 } } 拆成一個一個指令（先是所有的鏈，再來是每一條鏈的規則）；只有 add 會拆（create 的區塊裡的鏈不會建） */
function expand(cmds) {
  const out = [];
  for (const c of cmds) {
    out.push(c);
    if (c.op !== 'add') continue;
    if (c.obj === 'table' && c.block) {
      const base = { op: 'add', fam: c.fam, famLoc: c.famLoc, table: c.table, tLoc: c.tLoc };
      for (const ch of c.block.chains) out.push({ ...base, obj: 'chain', chain: ch.name, cLoc: ch.nLoc, block: ch.block, loc: ch.nLoc, chainLoc: ch.nLoc });
      for (const ch of c.block.chains) for (const r of ch.block.rules) out.push({ ...base, obj: 'rule', chain: ch.name, cLoc: ch.nLoc, rule: r, loc: r.loc });
    } else if (c.obj === 'chain' && c.block) {
      c.chainLoc = c.block.loc;
      for (const r of c.block.rules) out.push({ op: 'add', obj: 'rule', fam: c.fam, famLoc: c.famLoc, table: c.table, tLoc: c.tLoc, chain: c.chain, cLoc: c.cLoc, rule: r, loc: r.loc });
    }
  }
  return out;
}
/** nft_cache_evaluate：這個指令要先抓哪些核心的資料 */
function cacheFlags(c, o) {
  const FULL = CACHE_T | CACHE_C | CACHE_R;
  switch (c.op) {
    case 'add': case 'create': case 'insert': {
      // evaluate_cache_add，-e 再加上 NFT_CACHE_FULL
      const f = c.obj === 'table' ? (c.block ? CACHE_T | CACHE_C : 0) : c.obj === 'chain' ? CACHE_T : c.obj === 'rule' ? CACHE_T | CACHE_C | (c.pos ? CACHE_R | CACHE_UPDATE : 0) : CACHE_T;
      return o.echo ? f | FULL : f;
    }
    case 'replace': return FULL;
    case 'delete': case 'destroy': return CACHE_T | CACHE_C;
    case 'list': return c.obj === 'tables' ? CACHE_T : c.obj === 'chains' ? CACHE_T | CACHE_C : FULL;
    case 'reset': return c.obj === 'rules' || c.obj === 'rule' ? CACHE_T | CACHE_C : CACHE_T;
    case 'rename': return CACHE_T | CACHE_C;
    default: return 0;
  }
}
/** 現在核心裡的表（建立的順序：nft_net->tables）*/
export function tablesOf(nf) {
  const out = [];
  for (const fam of FAMS) for (const [name, t] of Object.entries(nf[fam] || {})) out.push({ fam, name, t });
  return out.map((x, i) => ({ ...x, i })).sort((a, b) => (a.t.h || 0) - (b.t.h || 0) || a.i - b.i);
}
function buildCache(nf, flags) {
  const tables = !(flags & CACHE_T) ? [] : tablesOf(nf).map(({ fam, name, t }) => ({ fam, name, chains: !(flags & CACHE_C) ? [] : t.chains.map((c) => ({ name: c.name, rules: c.rules.map((r) => r.h) })) }));
  return { has: flags, tables };
}
/** chain_lookup_fuzzy：所有表的所有鏈 */
function misspellChain(name, tables) {
  const all = [];
  for (const t of tables) for (const c of t.chains) all.push({ t, c });
  return misspell(name, all, (x) => x.c.name);
}

// ───────────── 核心那一邊 ─────────────
/** 一條規則（nft 的或 iptables 的）會 jump / goto 到哪些鏈 */
function jumpsOf(r) {
  if (r.n) return r.n.filter((s) => s.k === 'v' && s.c != null).map((s) => s.c);
  if (r.j && !['ACCEPT', 'DROP', 'RETURN', 'REJECT', 'LOG', 'DNAT', 'SNAT', 'MASQUERADE', 'REDIRECT', 'QUEUE', 'NFLOG'].includes(r.j)) return [r.j];
  return [];
}
/** 這條規則裡要在送出交易時檢查的東西（expr->ops->validate）：reject、NAT、jump */
const needsValidate = (r) => (r.n ? r.n.some((s) => s.k === 'reject' || s.k === 'nat' || (s.k === 'v' && s.c != null)) : !!r.j);
class Kernel {
  constructor(run, nf, doTables = null) {
    this.run = run;
    this.nf = nf;
    this.errs = [];
    this.echo = [];
    this.counters = [];
    this.dirty = false;
    this.need = new Set();   // 這一批動到、要檢查的表（NFT_VALIDATE_NEED）
    this.doT = doTables;     // 重來的那一次：這些表每加一條規則就檢查（NFT_VALIDATE_DO）
    this.newT = new Set();
  }
  get o() { return this.run.o; }
  e(loc, err, c) { this.errs.push({ loc: loc || c.loc, msg: `Could not process rule: ${STRERR[err]}` }); }
  tab(fam, name) { return (this.nf[fam] || {})[name] || null; }
  /** nft_cmd_enoent：表的名字（table_lookup_fuzzy） */
  enoentTable(c, loc) {
    const t = this.run.cache.has & CACHE_T ? misspell(c.table, this.run.cache.tables, (x) => x.name) : null;
    if (t) return this.errs.push({ loc, msg: `No such file or directory; did you mean table ‘${t.name}’ in family ${t.fam}?` });
    this.e(loc, 'ENOENT', c);
  }
  /** table_fuzzy_check：指令的表不在快取裡，而且最像的那條鏈在別的表 → 說那張表 */
  tableFuzzy(c, t) {
    if (this.run.ctab(c.fam, c.table)) return false;
    if (c.table !== t.name || c.fam !== t.fam) { this.errs.push({ loc: c.tLoc, msg: `No such file or directory; did you mean table ‘${t.name}’ in family ${t.fam}?` }); return true; }
    return false;
  }
  /** nft_cmd_enoent_chain */
  enoentChain(c, loc) {
    if (c.chain != null && this.run.cache.has & CACHE_C) {
      const hit = misspellChain(c.chain, this.run.cache.tables);
      if (hit) {
        if (this.tableFuzzy(c, hit.t)) return;
        return this.errs.push({ loc, msg: `No such file or directory; did you mean chain ‘${hit.c.name}’ in table ${hit.t.fam} ‘${hit.t.name}’?` });
      }
    }
    this.e(loc, 'ENOENT', c);
  }
  /** nft_cmd_enoent_rule：用指令的鏈名字找最像的鏈（快取一定有表和鏈） */
  enoentRule(c, loc) {
    const hit = misspellChain(c.chain, this.run.cache.tables);
    if (hit) {
      if (this.tableFuzzy(c, hit.t)) return;
      if (hit.c.name !== c.chain) return this.errs.push({ loc, msg: `No such file or directory; did you mean chain ‘${hit.c.name}’ in table ${hit.t.fam} ‘${hit.t.name}’?` });
    }
    this.e(loc, 'ENOENT', c);
  }
  cmd(c) {
    const n0 = this.errs.length;
    switch (c.op) {
      case 'add': case 'create': case 'insert': case 'replace':
        if (c.obj === 'table') this.newTable(c, c.op === 'create');
        else if (c.obj === 'chain') this.newChain(c, c.op === 'create');
        else this.newRule(c);
        break;
      case 'delete': case 'destroy':
        if (c.obj === 'table') this.delTable(c, c.op === 'destroy');
        else if (c.obj === 'chain') this.delChain(c, c.op === 'destroy');
        else this.delRule(c, c.op === 'destroy');
        break;
      case 'flush': this.flush(c); break;
      case 'rename': this.rename(c); break;
      case 'list': this.list(c); break;
      case 'reset': this.reset(c); break;
      default: break;
    }
    if (this.errs.length === n0 && c.op !== 'list' && c.op !== 'reset') this.dirty = true;
  }
  // ── 表 ──
  newTable(c, excl) {
    const f = (this.nf[c.fam] ||= {});
    const b = c.block, dormant = !!(b && b.flags.includes('dormant'));
    if (b && b.flags.includes('owner')) throw new Unsup('flags owner', c.tLoc);
    let t = f[c.table];
    if (t) {
      if (excl) return this.e(c.tLoc, 'EEXIST', c);
      if (b && !!t.dormant !== dormant) { if (dormant) t.dormant = true; else delete t.dormant; this.echoTable(c, t, 'add'); }
      return;
    }
    if (c.table.length >= 256) return this.e(c.tLoc, 'ERANGE', c);
    t = f[c.table] = { h: (this.nf.th = (this.nf.th || 0) + 1), hs: 1, chains: [] };
    if (dormant) t.dormant = true;
    if (b && b.comment != null) t.cm = b.comment;
    this.newT.add(t);
    this.echoTable(c, t, excl ? 'create' : 'add');
  }
  echoTable(c, t, what) {
    if (this.o.echo) this.echo.push({ x: `${what} table ${c.fam} ${c.table}${t.dormant ? ' { flags dormant; }' : ''}${this.o.handle ? ` # handle ${t.h}` : ''}`, j: () => ({ [what]: tableJson(c.fam, c.table, t) }) });
  }
  delTable(c, destroy) {
    const f = this.nf[c.fam] || {};
    const name = c.table != null ? c.table : Object.keys(f).find((n) => f[n].h === c.handle);
    const t = name != null ? f[name] : null;
    if (!t) { if (!destroy) { if (c.table != null) this.enoentTable(c, c.tLoc); else this.e(c.hLoc, 'ENOENT', c); } return; }
    this.flushTable(c.fam, name, t, true);
    delete f[name];
  }
  /** nft_flush_table：先刪每一條鏈的規則，再刪鏈，最後是表（-e 照這個順序印） */
  flushTable(fam, name, t, all) {
    for (const ch of t.chains) this.delRules(fam, name, ch);
    if (!all) return;
    for (const ch of t.chains) this.echoDelChain(fam, name, ch);
    t.chains = [];
    if (this.o.echo) this.echo.push({ x: `delete table ${fam} ${name}${t.dormant ? ' { flags dormant; }' : ''}${this.o.handle ? ` # handle ${t.h}` : ''}`, j: () => ({ delete: tableJson(fam, name, t) }) });
  }
  delRules(fam, tname, ch) {
    if (this.o.echo) for (const r of ch.rules) this.echo.push({ x: `delete rule ${fam} ${tname} ${ch.name} handle ${r.h}`, j: () => ({ delete: this.ruleJ(fam, tname, ch.name, r) }) });
    ch.rules = [];
  }
  echoDelChain(fam, tname, ch) { if (this.o.echo) this.echo.push({ x: `delete chain ${fam} ${tname} ${ch.name}`, j: () => ({ delete: chainJson(fam, tname, ch) }) }); }
  // ── 鏈 ──
  newChain(c, excl) {
    const t = this.tab(c.fam, c.table);
    if (!t) return this.enoentChain(c, c.tLoc);
    const s = c.spec || { policy: null };
    let ch = chainOf(t, c.chain);
    if (ch) {
      if (excl) return this.e(c.cLoc, 'EEXIST', c);
      const b = baseOf(c.table, ch);
      if (s.hook) {
        // nf_tables_updchain：不是 base chain、type 不一樣、hook 或 priority 不一樣：EEXIST（指著鏈的名字）
        if (!b) return this.e(c.cLoc, 'EEXIST', c);
        if (!TYPE_HOOKS[s.type].includes(s.hook)) return this.chainOpnotsupp(c, s);
        if (b.type !== s.type || b.hook !== s.hook.toUpperCase() || b.prio !== s.prio) return this.e(c.cLoc, 'EEXIST', c);
      }
      if (s.policy) {
        if (!b) return this.e(s.policy.loc, 'EOPNOTSUPP', c);
        const pol = s.policy.v === 'drop' ? 'DROP' : 'ACCEPT';
        if (ch.policy !== pol) { ch.policy = pol; this.echoChain(c.fam, c.table, ch, 'add'); }
      }
      return;
    }
    if (s.policy && !s.hook) return this.e(s.policy.loc, 'EOPNOTSUPP', c);
    if (c.chain.length >= 256) return this.e(c.cLoc, 'ERANGE', c);
    ch = { name: c.chain, h: t.hs++, rules: [] };
    if (s.hook) {
      if (!TYPE_HOOKS[s.type].includes(s.hook) || (s.type === 'nat' && s.prio <= -200)) return this.chainOpnotsupp(c, s);
      const H = s.hook.toUpperCase();
      Object.assign(ch, { hook: H, type: s.type, prio: s.prio, policy: s.policy && s.policy.v === 'drop' ? 'DROP' : 'ACCEPT', reg: regNext(this.nf) });
      // iptables-nft 只認得它自己會建的內建鏈（nft_is_chain_compatible：名字、type、hook、priority 都一樣）：其他的 base chain 它看不到（整張表 tainted）
      const bb = c.fam !== 'inet' ? builtinBase(c.table, H) : null;
      if (!bb || c.chain !== H || bb.type !== s.type || bb.prio !== s.prio) ch.alien = true;
    }
    if (s.comment != null) ch.cm = s.comment;
    t.chains.push(ch);
    // 核心的通知帶著要求的 NLM_F_EXCL：create chain 回顯的是 create
    this.echoChain(c.fam, c.table, ch, excl ? 'create' : 'add');
  }
  /** nft_cmd_chain_error：EOPNOTSUPP 的 base chain */
  chainOpnotsupp(c, s) {
    if (s.prio <= -200 && s.type === 'nat') return this.errs.push({ loc: s.prioLoc, msg: 'Chains of type "nat" must have a priority value above -200' });
    this.errs.push({ loc: c.chainLoc || c.loc, msg: `Chain of type "${s.type}" is not supported, perhaps kernel support is missing?` });
  }
  echoChain(fam, tname, ch, what) {
    if (!this.o.echo) return;
    const b = baseOf(tname, ch);
    let t = `${what} chain ${fam} ${tname} ${ch.name}`;
    if (b) t += ` { type ${b.type} hook ${b.hook.toLowerCase()} priority ${prioText(b.prio, fam, b.hook.toLowerCase(), this.o.numPrio)}; policy ${ch.policy === 'DROP' ? 'drop' : 'accept'}; }`;
    if (this.o.handle) t += ` # handle ${ch.h}`;
    this.echo.push({ x: t, j: () => ({ [what]: chainJson(fam, tname, ch) }) });
  }
  delChain(c, destroy) {
    const t = this.tab(c.fam, c.table);
    if (!t) { if (!destroy) this.enoentChain(c, c.tLoc); return; }
    const ch = c.chain != null ? chainOf(t, c.chain) : t.chains.find((x) => x.h === c.handle);
    if (!ch) { if (!destroy) { if (c.chain != null) this.enoentChain(c, c.cLoc); else this.e(c.hLoc, 'ENOENT', c); } return; }
    // 自己的規則一起刪掉；還有別的鏈 jump / goto 到它：EBUSY
    const used = t.chains.some((x) => x !== ch && x.rules.some((r) => jumpsOf(r).includes(ch.name)));
    if (used) return this.e(c.cLoc || c.hLoc, 'EBUSY', c);
    this.delRules(c.fam, c.table, ch);
    t.chains.splice(t.chains.indexOf(ch), 1);
    this.echoDelChain(c.fam, c.table, ch);
  }
  // ── 規則 ──
  newRule(c) {
    const t = this.tab(c.fam, c.table);
    if (!t) return this.enoentRule(c, c.tLoc);
    const ch = chainOf(t, c.chain);
    if (!ch) return this.enoentRule(c, c.cLoc);
    let at = ch.rules.length, h = null;
    if (c.op === 'replace') {
      at = ch.rules.findIndex((r) => r.h === c.handle);
      if (at < 0) return this.enoentRule(c, c.hLoc);
      h = c.handle;
    } else h = t.hs++; // nf_tables_alloc_handle 在找 position、檢查運算式之前：失敗了這個號碼也用掉了（交易取消不會還回去）
    if (c.op !== 'replace' && c.pos) {
      const ref = c.pos.k === 'index' ? (typeof c.ref === 'number' ? c.ref : c.ref && c.ref.kr && c.ref.kr.h) : c.pos.n;
      const i = ref == null ? -1 : ch.rules.findIndex((r) => r.h === ref);
      if (i < 0) return this.e(null, 'ENOENT', c);
      at = c.op === 'insert' ? i : i + 1;
    } else if (c.op === 'insert' && !c.pos) at = 0;
    // 判決：jump / goto 的鏈要在、不能是 base chain、不能繞回自己（nf_tables_check_loops）
    for (const s of c.k.n) {
      if (s.k !== 'v' || s.c == null) continue;
      const to = chainOf(t, s.c);
      if (!to) return this.enoentRule(c, s.loc);
      if (to.hook) return this.e(s.loc, 'EOPNOTSUPP', c);
      if (loops(t, ch, to)) return this.e(s.loc, 'ELOOP', c);
    }
    // nx：iptables 認不得這條（nft 寫的）規則裡的運算式（nft_is_rule_compatible：ct、reject、NAT…）：iptables -L 說 chain … is incompatible, use 'nft' tool
    const r = { h, n: c.k.n.map(clean) };
    if (!iptCompat(r.n)) r.nx = true;
    if (c.k.cm != null) r.cm = c.k.cm;
    c.k.n.forEach((s, i) => { if (s.k === 'counter' && s.init) this.counters.push([r.n[i], s.init.p, s.init.b]); });
    const old = c.op === 'replace' ? ch.rules[at] : null;
    if (c.op === 'replace') ch.rules.splice(at, 1, r); else ch.rules.splice(at, 0, r);
    c.kr = r;
    if (needsValidate(r)) this.need.add(t);
    if (this.doT && (this.doT.has(t) || this.newT.has(t)) && !this.validTable(c.fam, c.table, t)) return this.e(null, 'EOPNOTSUPP', c);
    if (this.o.echo) {
      const fam = c.fam, tn = c.table, cn = c.chain, ins = c.op === 'insert';
      if (c.op === 'replace') this.echo.push({ x: `delete rule ${fam} ${tn} ${cn} handle ${h}`, j: () => ({ delete: this.ruleJ(fam, tn, cn, old) }) });
      this.echo.push({ x: () => {
        const pos = ch.rules.indexOf(r), mid = pos > 0 && pos < ch.rules.length - 1;
        return `${ins ? 'insert' : 'add'} rule ${fam} ${tn} ${cn} ${mid ? `handle ${ch.rules[pos - 1].h} ` : ''}${this.ruleStr(fam, tn, r)}${this.o.handle ? ` # handle ${r.h}` : ''}`;
      }, j: () => ({ [ins ? 'insert' : 'add']: this.ruleJ(fam, tn, cn, r) }) });
    }
  }
  delRule(c, destroy) {
    const t = this.tab(c.fam, c.table);
    if (!t) { if (!destroy) this.enoentRule(c, c.tLoc); return; }
    const ch = chainOf(t, c.chain);
    if (!ch) { if (!destroy) this.enoentRule(c, c.cLoc); return; }
    const i = ch.rules.findIndex((r) => r.h === c.handle);
    if (i < 0) { if (!destroy) this.enoentRule(c, c.hLoc); return; }
    const [gone] = ch.rules.splice(i, 1);
    if (this.o.echo) this.echo.push({ x: `delete rule ${c.fam} ${c.table} ${c.chain} handle ${c.handle}`, j: () => ({ delete: this.ruleJ(c.fam, c.table, c.chain, gone) }) });
  }
  flush(c) {
    if (c.obj === 'ruleset') {
      for (const { fam, name, t } of tablesOf(this.nf)) {
        if (c.fam && c.fam !== fam) continue;
        this.flushTable(fam, name, t, true);
        delete this.nf[fam][name];
      }
      return;
    }
    this.famOk(c);
    const t = this.tab(c.fam, c.table);
    if (!t) return c.obj === 'table' ? this.enoentTable(c, c.tLoc) : this.enoentChain(c, c.tLoc);
    if (c.obj === 'table') return this.flushTable(c.fam, c.table, t, false);
    const ch = chainOf(t, c.chain);
    if (!ch) return this.enoentChain(c, c.cLoc);
    this.delRules(c.fam, c.table, ch);
  }
  famOk(c) { if (c.fam && !FAMS.includes(c.fam)) throw new Unsup(`${c.fam} 家族的表`, c.famLoc || c.loc); }
  rename(c) {
    const t = this.tab(c.fam, c.table), ch = t && chainOf(t, c.chain);
    if (!ch) return this.e(null, 'ENOENT', c);
    if (chainOf(t, c.newName)) return this.e(null, 'EEXIST', c);
    if (t.chains.some((x) => x.rules.some((r) => jumpsOf(r).includes(ch.name)))) return this.e(null, 'EBUSY', c);
    ch.name = c.newName;
    this.echoChain(c.fam, c.table, ch, 'add');
  }
  // ── 送出交易前的檢查（nft_table_validate：從每一條 base chain 走下去，jump 跟著走，最多 16 層） ──
  validTable(fam, tname, t) {
    for (const base of t.chains) {
      const b = baseOf(tname, base);
      if (!b) continue;
      const walk = (ch, level) => {
        if (level === 16) return false;
        for (const r of ch.rules) {
          for (const s of r.n || []) {
            if (s.k === 'reject' && !['INPUT', 'FORWARD', 'OUTPUT', 'PREROUTING'].includes(b.hook)) return false;
            if (s.k === 'nat') {
              if (b.type !== 'nat') return false;
              const ok = s.t === 'snat' ? ['POSTROUTING', 'INPUT'] : s.t === 'masquerade' ? ['POSTROUTING'] : ['PREROUTING', 'OUTPUT'];
              if (!ok.includes(b.hook)) return false;
            }
          }
          for (const j of jumpsOf(r)) { const to = chainOf(t, j); if (to && !walk(to, level + 1)) return false; }
        }
        return true;
      };
      if (!walk(base, 0)) return false;
    }
    return true;
  }
  /** nf_tables_validate：這一批動到的表照核心的順序檢查，第一張不行的（還有這一批新建的表）重來的時候每一條規則都檢查 */
  validateAll() {
    for (const { fam, name, t } of tablesOf(this.nf)) {
      if (!this.need.has(t)) continue;
      if (!this.validTable(fam, name, t)) return new Set([t]);
    }
    return null;
  }
  // ── 列出來（do_command_list） ──
  /** 印規則的選項：-n、-p、-s、-S 與計數器 */
  ruleOpt(fam) {
    const o = this.o;
    return { fam, numeric: o.numeric, numProto: o.numProto || o.numeric, stateless: o.stateless, serv: o.service ? this.run.ctx.serv : null, cntOf: (s) => (s.ipt ? cntOf(s.ipt) : cntOf({ n: [s] })) };
  }
  /** 核心形式的規則：iptables 加的換成它在核心裡的運算式（nft-ipt.js） */
  kform(fam, r) { return r.n ? r : { h: r.h, n: iptRuleN(r, fam), cm: null }; }
  ruleStr(fam, tname, r) { return ruleText(this.kform(fam, r), this.ruleOpt(fam)); }
  ruleJ(fam, tname, cname, r) { return ruleJson(fam, tname, cname, this.kform(fam, r), this.ruleOpt(fam)); }
  /** table_print_json_full：表，再來是每一條鏈，最後才是所有的規則（only：只有這條鏈） */
  tableJ(fam, name, t, only) {
    const chs = t.chains.filter((ch) => !only || ch.name === only);
    return [tableJson(fam, name, t), ...chs.map((ch) => chainJson(fam, name, ch)), ...chs.flatMap((ch) => ch.rules.map((r) => this.ruleJ(fam, name, ch.name, r)))];
  }
  /** do_command_list_json：一個指令印一行；沒有 iptables-nft 的警告 */
  listJ(c, all) {
    let items = [];
    switch (c.obj) {
      case 'ruleset': for (const x of all) items.push(...this.tableJ(x.fam, x.name, x.t)); break;
      case 'table': { const t = this.tab(c.fam, c.table); if (!t) return; items = this.tableJ(c.fam, c.table, t); break; }
      case 'chain': {
        const t = this.tab(c.fam, c.table), ch = t && chainOf(t, c.chain);
        if (!ch) return;
        items = [chainJson(c.fam, c.table, ch), ...ch.rules.map((r) => this.ruleJ(c.fam, c.table, ch.name, r))];
        break;
      }
      case 'tables': items = all.map((x) => tableJson(x.fam, x.name, x.t)); break;
      case 'chains': items = all.flatMap((x) => x.t.chains.map((ch) => chainJson(x.fam, x.name, ch))); break;
      default: break; // sets、maps、counters …：這個模擬的表裡沒有，是空的陣列
    }
    this.run.out(listLine(items));
  }
  /** table->has_xt_stmts：抓下來的規則裡有 xt 的（只看這一次抓的那幾條鏈） */
  xtWarn(fam, name, chains) { if (chains.some((ch) => ch.rules.some((r) => hasXt(r, fam)))) this.run.err(`# Warning: table ${fam} ${name} is managed by iptables-nft, do not touch!`); }
  chainLines(fam, tname, ch, withRules) {
    const o = this.o, L = [];
    L.push(`\tchain ${ch.name} {${o.handle ? ` # handle ${ch.h}` : ''}${ch.cm != null ? `\n\t\tcomment "${ch.cm}"` : ''}`);
    const b = baseOf(tname, ch);
    if (b) L.push(`\t\ttype ${b.type} hook ${b.hook.toLowerCase()} priority ${prioText(b.prio, fam, b.hook.toLowerCase(), o.numPrio || o.numeric)}; policy ${ch.policy === 'DROP' ? 'drop' : 'accept'};`);
    if (withRules) for (const r of ch.rules) L.push(`\t\t${this.ruleStr(fam, tname, r)}${o.handle ? ` # handle ${r.h}` : ''}`);
    L.push('\t}');
    return L.join('\n').split('\n');
  }
  tableLines(fam, name, t, only) {
    const o = this.o, L = [];
    this.xtWarn(fam, name, only ? t.chains.filter((c) => c.name === only) : t.chains);
    L.push(`table ${fam} ${name} {${o.handle ? ` # handle ${t.h}` : ''}`);
    let delim = false;
    if (t.dormant) { L.push('\tflags dormant'); delim = true; }
    if (t.cm != null) L.push(`\tcomment "${t.cm}"`);
    for (const ch of t.chains) {
      if (only && ch.name !== only) continue;
      if (delim) L.push('');
      L.push(...this.chainLines(fam, name, ch, true));
      delim = true;
    }
    L.push('}');
    return L;
  }
  list(c) {
    const out = (L) => { for (const l of L) this.run.out(l); };
    const all = tablesOf(this.nf).filter((x) => !c.fam || x.fam === c.fam);
    if (this.o.json) return this.listJ(c, all);
    switch (c.obj) {
      case 'ruleset': for (const x of all) out(this.tableLines(x.fam, x.name, x.t)); return;
      case 'table': { const t = this.tab(c.fam, c.table); if (t) out(this.tableLines(c.fam, c.table, t)); return; }
      case 'chain': {
        const t = this.tab(c.fam, c.table), ch = t && chainOf(t, c.chain);
        if (!ch) return;
        this.xtWarn(c.fam, c.table, [ch]);
        out([`table ${c.fam} ${c.table} {`, ...this.chainLines(c.fam, c.table, ch, true), '}']);
        return;
      }
      case 'tables': for (const x of all) this.run.out(`table ${x.fam} ${x.name}`); return;
      case 'chains':
        for (const x of all) {
          out([`table ${x.fam} ${x.name} {`, ...x.t.chains.flatMap((ch) => this.chainLines(x.fam, x.name, ch, false)), '}']);
        }
        return;
      case 'sets': case 'maps': case 'meters': case 'flowtables':
        // do_list_sets / do_list_flowtables：每一張表都印（這個模擬的表裡沒有 set）
        for (const x of all) out([`table ${x.fam} ${x.name} {`, '}']);
        return;
      default: return; // counters、quotas …：沒有具名的物件，什麼都不印（do_list_obj 跳過空的表）
    }
  }
  /** reset rules（先把計數器的值拿回來、再歸零：印出來的是歸零前的）/ reset rule … handle N（不印） */
  reset(c) {
    if (c.obj !== 'rules' && c.obj !== 'rule') return;
    const pick = tablesOf(this.nf).filter((x) => (!c.fam || x.fam === c.fam) && (c.table == null || x.name === c.table));
    if (c.obj === 'rule') {
      const t = this.tab(c.fam, c.table), ch = t && chainOf(t, c.chain), r = ch && ch.rules.find((x) => x.h === c.handle);
      if (!r) return this.e(null, 'ENOENT', c);
      this.zero.push(r);
      return;
    }
    const items = [];
    for (const x of pick) {
      if (c.chain != null && !chainOf(x.t, c.chain)) continue;
      if (this.o.json) items.push(...this.tableJ(x.fam, x.name, x.t, c.chain));
      else for (const l of this.tableLines(x.fam, x.name, x.t, c.chain)) this.run.out(l);
      for (const ch of x.t.chains) if (c.chain == null || ch.name === c.chain) for (const r of ch.rules) this.zero.push(r);
    }
    if (this.o.json) this.run.out(listLine(items));
  }
  get zero() { return (this._zero ||= []); }
}
/** 同一張表（家族、名字、handle 都一樣）在另一份規則集裡的那一個 */
function sameTable(from, t, to) {
  for (const fam of FAMS) for (const [n, x] of Object.entries(from[fam] || {})) if (x === t) { const y = (to[fam] || {})[n]; return y && y.h === t.h ? y : null; }
  return null;
}
function handlesMoved(from, to) {
  if ((from.th || 0) > (to.th || 0)) return true;
  for (const fam of FAMS) for (const [n, x] of Object.entries(to[fam] || {})) { const y = (from[fam] || {})[n]; if (y && y.h === x.h && y.hs > x.hs) return true; }
  return false;
}
/** 交易取消（或重來）的時候：核心裡 table_handle、每張表的 hgenerator 已經往前走了 */
function carryHandles(from, to) {
  to.th = Math.max(to.th || 0, from.th || 0);
  for (const fam of FAMS) for (const [n, x] of Object.entries(to[fam] || {})) { const y = (from[fam] || {})[n]; if (y && y.h === x.h) x.hs = Math.max(x.hs, y.hs); }
}
/** nf_tables_check_loops：從 to 走下去會不會走回 ch */
function loops(t, ch, to, seen = new Set()) {
  if (to === ch) return true;
  if (seen.has(to)) return false;
  seen.add(to);
  for (const r of to.rules) for (const j of jumpsOf(r)) { const x = chainOf(t, j); if (x && loops(t, ch, x, seen)) return true; }
  return false;
}
/** 存進核心的 statement：拿掉位置（只有解析、錯誤訊息用得到）、counter 的初始值另外設 */
function clean(s) {
  const o = {};
  for (const [k, v] of Object.entries(s)) if (k !== 'loc' && k !== 'cLoc' && k !== 'init' && k !== 'prefixLoc') o[k] = v;
  return o;
}

// ───────────── 主程式（main.c） ─────────────
/** json_loads(buf, 0)：整段是一個 JSON 的物件或陣列（不然 nft 交給 bison 的解析器） */
function isJson(text) {
  try { const v = JSON.parse(text); return v !== null && typeof v === 'object'; } catch { return false; }
}
export function nftMain(argv, ctx) {
  const lines = [];
  const prog = argv[0] || 'nft';
  // nft_options_check：選項要在指令的前面（{ 開始的參數之後不看；-d -I -f -D 的值跳過）
  {
    let skip = false, non = false, pos = 0;
    for (let i = 1; i < argv.length; i++) {
      pos += argv[i - 1].length + 1;
      const a = argv[i];
      if (a[0] === '{') break;
      if (skip) { skip = false; continue; }
      if (a[0] === '-') {
        if (non) {
          lines.push({ t: 'Error: syntax error, options must be specified before commands', e: true });
          lines.push({ t: argv.map((x) => x + ' ').join(''), e: true });
          lines.push({ t: '   ^'.padEnd(4) + '~~'.padStart(Math.max(pos - 2, 2)) });
          return { lines, code: 1, changed: false };
        }
        if (['d', 'I', 'f', 'D'].includes(a[1]) || ['--debug', '--includepath', '--define', '--file'].includes(a)) skip = true;
      } else non = true;
    }
  }
  const o = { incPaths: [], defines: [] };
  let file = null, interactive = false;
  const g = new Getopt(argv.slice(), OPTSTRING);
  const flushErrs = () => { for (const t of g.errs) lines.push({ t, e: true }); g.errs = []; };
  for (;;) {
    const v = g.next(LONGS);
    flushErrs();
    if (v === -1) break;
    const ch = String.fromCharCode(v);
    switch (ch) {
      case 'h': for (const t of helpLines(prog)) lines.push({ t }); return { lines, code: 0, changed: false };
      case 'v': lines.push({ t: NFT_VERSION }); return { lines, code: 0, changed: false };
      case 'V':
        for (const t of [NFT_VERSION, '  cli:\t\teditline', '  json:\t\tyes', '  minigmp:\tno', '  libxtables:\tyes']) lines.push({ t });
        return { lines, code: 0, changed: false };
      case 'D': {
        const k = g.optarg.indexOf('=');
        if (k < 0) { lines.push({ t: `Failed to define variable '${g.optarg}'`, e: true }); return { lines, code: 1, changed: false }; }
        o.defines.push([g.optarg.slice(0, k), g.optarg.slice(k + 1)]);
        break;
      }
      case 'c': o.check = true; break;
      case 'f':
        if (interactive) { lines.push({ t: 'Error: -i/--interactive and -f/--file options cannot be combined', e: true }); return { lines, code: 1, changed: false }; }
        file = g.optarg;
        break;
      case 'i':
        if (file) { lines.push({ t: 'Error: -i/--interactive and -f/--file options cannot be combined', e: true }); return { lines, code: 1, changed: false }; }
        interactive = true;
        break;
      case 'I': o.incPaths.push(g.optarg); break;
      case 'n': o.numeric = true; o.numPrio = true; o.numProto = true; break;
      case 's': o.stateless = true; break;
      case 'N': o.rdns = true; break;
      case 'S': o.service = true; break;
      case 'd': {
        for (const lv of g.optarg.split(',')) if (!DEBUG.includes(lv)) { lines.push({ t: `invalid debug parameter \`${lv}'`, e: true }); return { lines, code: 1, changed: false }; }
        o.debug = true;
        break;
      }
      case 'a': o.handle = true; break;
      case 'e': o.echo = true; break;
      case 'j': o.json = true; break;
      case 'u': case 'T': case 't': break; // 這幾個只影響 UID / GID、時間、set 的內容（這個模擬的規則裡沒有）
      case 'y': o.numPrio = true; break;
      case 'p': o.numProto = true; break;
      case 'o': o.optimize = true; break;
      default: return { lines, code: 1, changed: false }; // '?'：getopt 已經印了
    }
  }
  if (!file && o.defines.length) { lines.push({ t: 'Error: -D/--define can only be used with -f/--filename', e: true }); return { lines, code: 1, changed: false }; }
  const rest = g.argv.slice(g.optind);
  const R = new Run(ctx, o);
  R.lines = lines;
  const done = (code) => ({ lines: R.lines, code, changed: R.changed, rules: !!R.ruleChange });
  const later = (what) => { R.hint(`這個模擬的 nft 沒有做 ${what}`); return done(1); };
  if (o.debug) return later('-d / --debug（印出掃描器、解析器、核心訊息的除錯資料）');
  if (o.optimize) return later('-o / --optimize（把規則合併成集合）');
  if (rest.length) {
    // 命令列：參數用空白接起來，最後加一個 \n（有 -f 也是跑命令列的）
    const text = rest.join(' ') + '\n';
    // -j：nft_parse_json_buffer 先試，是 JSON 的話照 JSON 的指令跑（不是 JSON 才給 bison）
    if (o.json && isJson(text)) return later('JSON 格式的指令（nft -j \'{"nftables": [...]}\'）');
    return done(R.run({ kind: 'buffer', name: '<cmdline>', text }, [new Map()], true));
  }
  if (file != null) {
    const name = file === '-' ? '/dev/stdin' : file;
    let src;
    if (name === '/dev/stdin') {
      const L = ctx.stdin || [];
      src = { kind: 'stdin', name, text: L.join('\n') + (L.length ? '\n' : '') };
    } else {
      const f = ctx.readFile(name);
      const internal = { src: { kind: 'internal' } };
      if (f.err) {
        const msg = /Is a directory/.test(f.err) ? `Not a regular file: "${name}"\n` : `Could not open file "${name}": ${f.err}\n`;
        for (const t of erecLines({ loc: internal.src && { ...internal, line: 0, c1: 0, c2: 0 }, msg })) R.err(t);
        return done(1);
      }
      src = { kind: 'file', name, text: f.lines.join('\n') + (f.lines.length ? '\n' : '') };
    }
    // load_cmdline_vars：-D 的變數先用命令列解析一次（define a=b; …）
    const scope = [new Map()];
    if (o.defines.length) {
      const vsrc = { kind: 'buffer', name: '<cmdline>', text: o.defines.map(([k, v]) => `define ${k}=${v}; `).join('') + '\n' };
      const p = new Parser(vsrc.text, { scope });
      const r = p.parse();
      stamp(r, vsrc);
      if (r.errs.length) { R.msgs.push(...r.errs); R.printMsgs(); return done(1); }
    }
    if (o.json && isJson(src.text)) return later('JSON 格式的規則檔（nft -j -f）');
    return done(R.run(src, scope, false));
  }
  if (interactive) return later('-i（互動的 nft> 提示字元）：請一次下一個指令，例如 sudo nft list ruleset');
  R.err(`${prog}: no command specified`);
  return done(1);
}
