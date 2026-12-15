// iptables 1.8.10（nf_tables 後端）印東西的那一半：輸出（stdout / stderr 照位元組流切成行）、iptables 看到的鏈（快取）、
// -L（nft_rule_list、print_header、print_rule_details、print_fragment、print_ifaces、print_ipv4_addresses）、-S（nft_rule_list_save）、
// iptables-save（xtables-save.c 的 __do_output）、-h（xshared.c 的 xtables_printhelp）、-v 的回顯（FMT_PRINT_RULE）。
// 解析指令、改規則的那一半在 ui/term-iptables.js。
import { BUILTIN, ETC_PROTO, tableOf, cntOf, protoNum, ruleSpec, netOfStr } from '../engine/netfilter.js';
import { XT, STD_HELP, helpOf } from './term-xt.js';
import { iptView, NftParseFail } from './ipt-nft.js';
import { fmtIp } from '../engine/ip.js';
import { fmtIp6 } from '../engine/ip6.js';

export const IPT_VER = '1.8.10 (nf_tables)';

/** exit()：程式在這裡結束（code 是結束碼） */
export class Exit { constructor(code) { this.code = code; } }

/**
 * 程式的輸出：printf / fputs / fprintf(stderr) 寫的是位元組，換行才是一行（訊息裡的 \n 會多出一行、甚至空白行，和真的一樣）。
 * stdout 可以被 iptables-save -f 換成檔案（dup2）。
 */
export class Out {
  constructor() { this.lines = []; this.po = ''; this.pe = ''; this.file = null; }
  w(s, e) {
    const parts = ((e ? this.pe : this.po) + s).split('\n');
    const rest = parts.pop();
    for (const t of parts) {
      if (!e && this.file) this.file.push(t);
      else this.lines.push(e ? { t, e: true } : { t });
    }
    if (e) this.pe = rest; else this.po = rest;
  }
  out(s) { this.w(s, false); }
  err(s) { this.w(s, true); }
  /** 遊戲的說明（不是程式印的） */
  hint(t) { this.lines.push({ t: '  ↳ ' + t, h: true }); }
  end() {
    if (this.po) { if (this.file) this.file.push(this.po); else this.lines.push({ t: this.po }); this.po = ''; }
    if (this.pe) { this.lines.push({ t: this.pe, e: true }); this.pe = ''; }
  }
}

// ───────────── iptables 看到的鏈（nft_cache_add_base_chain） ─────────────
export const HOOKS = ['PREROUTING', 'INPUT', 'FORWARD', 'OUTPUT', 'POSTROUTING'];
const strcmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
/**
 * 一張表在 iptables 眼裡的樣子：內建鏈一個 hook 一格（名字、類型、優先順序要和 iptables 自己建的一樣，不然整張表「tainted」，那條鏈 iptables 看不到）、
 * 使用者的鏈照名字排（nft_cache_sort_chains）
 */
export function viewOf(t, tname) {
  const base = {}, user = [];
  let tainted = false;
  for (const c of t ? t.chains : []) {
    if (c.hook) {
      if (c.name !== c.hook || !(BUILTIN[tname] || []).includes(c.hook) || c.alien || base[c.hook]) { tainted = true; continue; }
      base[c.hook] = c;
    } else user.push(c);
  }
  user.sort((a, b) => strcmp(a.name, b.name));
  return { base, user, tainted };
}
/** nft_chain_find：內建鏈的格子或使用者的鏈 */
export const findChain = (v, name) => (Object.prototype.hasOwnProperty.call(v.base, name) ? v.base[name] : null) || v.user.find((c) => c.name === name) || null;
/**
 * nft 寫的規則在 iptables 眼裡的樣子（nft_rule_to_iptables_command_state）：還原不了的印 Error: …，丟 NftParseFail（呼叫的人印 Parsing nftables rule failed）
 */
export function asIpt(io, r, fam) {
  if (!r || !r.n) return r;
  const { r: v, errs } = iptView(r, fam, protoToName);
  if (errs.length) { for (const e of errs) io.err(`Error: ${e}\n`); throw new NftParseFail(errs); }
  return v;
}
/** 有沒有 iptables 認不得的規則（nft 加的、iptables 寫不出來的東西：r.nx） */
export const chainIncompat = (c) => !!c && (c.alien || c.rules.some((r) => r.nx));
/** 快取裡（iptables 看得到）的每一條鏈 */
const inView = (v) => [...Object.values(v.base), ...v.user];
const FAKE = (name) => ({ name, hook: name, policy: 'ACCEPT', rules: [], fake: true });
/** 印的時候的鏈：內建鏈照 hook 的順序（核心裡沒有的用假的補上：nft_xt_fake_builtin_chains），再來是使用者的鏈 */
export function listChains(v, tname, only) {
  const out = [];
  for (const h of HOOKS) {
    if (!(BUILTIN[tname] || []).includes(h)) continue;
    if (v.base[h]) out.push(v.base[h]);
    else if (!only || only === h) out.push(FAKE(h));
  }
  return out.concat(v.user);
}
/** 被幾條規則跳過來（-j / -g）：iptables -L 的 (N references) */
export function refsOf(t, name) {
  let n = 0;
  // 核心的 chain->use：nft 寫的規則 jump / goto 過來的也算
  for (const c of t ? t.chains : []) for (const r of c.rules) if (r.n ? r.n.some((x) => x.k === 'v' && x.c === name) : r.j === name && !XT[r.j]) n++;
  return n;
}

// ───────────── 格式 ─────────────
export const F = { NUMERIC: 1, NOCOUNTS: 2, KMG: 4, OPTIONS: 8, NOTABLE: 16, NOTARGET: 32, VIA: 64, NONEWLINE: 128, LINENUMBERS: 256 };
export const FMT_PRINT_RULE = F.NOCOUNTS | F.OPTIONS | F.VIA | F.NUMERIC | F.NOTABLE;
/** xtables_print_num */
export function pnum(n, fmt) {
  const nt = fmt & F.NOTABLE;
  if (!(fmt & F.KMG)) return nt ? `${n} ` : `${String(n).padStart(8)} `;
  if (n <= 99999) return nt ? `${n} ` : `${String(n).padStart(5)} `;
  for (const u of ['K', 'M', 'G']) {
    n = Math.floor((n + 500) / 1000);
    if (n <= 9999) return nt ? `${n}${u} ` : `${String(n).padStart(4)}${u} `;
  }
  n = Math.floor((n + 500) / 1000);
  return nt ? `${n}T ` : `${String(n).padStart(4)}T `;
}
/** proto_to_name：xtables_chain_protos 先，再查 /etc/protocols（nolookup 就不查） */
const CHAIN_PROTOS = [['tcp', 6], ['sctp', 132], ['udp', 17], ['udplite', 136], ['icmp', 1], ['ipv6-icmp', 58], ['icmpv6', 58], ['esp', 50], ['ah', 51], ['mobility-header', 135], ['ipv6-mh', 135], ['mh', 135], ['all', 0]];
export function protoToName(n, nolookup) {
  const c = CHAIN_PROTOS.find(([, v]) => v === n);
  if (c) return c[0];
  if (n && !nolookup) { const e = ETC_PROTO.find(([, v]) => v === n); if (e) return e[0]; }
  return null;
}
const ALL4 = 0xffffffff, ALL6 = (1n << 128n) - 1n;
/** 一個位址欄：-n 是數字，不然問名字（getnameinfo：/etc/hosts、systemd-resolved、DNS 的 PTR；問不到就是數字）；/32、/128 不寫 */
function addrText(s, v6, fmt, ctx) {
  const num = fmt & F.NUMERIC;
  const c = s ? netOfStr(s) : { v6, net: v6 ? 0n : 0, bits: 0, mask: v6 ? 0n : 0 };
  if (!c) return s;
  const mask = c.mask != null ? c.mask : v6 ? (c.bits ? (ALL6 << BigInt(128 - c.bits)) & ALL6 : 0n) : c.bits ? (ALL4 << (32 - c.bits)) >>> 0 : 0;
  if (v6) {
    if (c.net === 0n && !num) return 'anywhere';
    const a = fmtIp6(c.net), name = num ? a : (ctx && ctx.rname && ctx.rname(a, true)) || a;
    return name + (c.bits === 128 ? '' : c.bits >= 0 ? `/${c.bits}` : `/${fmtIp6(mask)}`);
  }
  if (mask === 0 && !num) return 'anywhere';
  const a = fmtIp(c.net), name = num ? a : (ctx && ctx.rname && ctx.rname(a, false)) || a;
  return name + (c.bits === 32 ? '' : c.bits >= 0 ? `/${c.bits}` : `/${fmtIp(mask)}`);
}
/** 目標的選項加上預設值（開機時別的模組放進來的規則可能沒有寫全） */
export const targetX = (r, fam) => ({ ...(XT[r.j] && XT[r.j].target ? XT[r.j].init(fam) : {}), ...(r.x || {}) });
/** 一條規則印成 -L 的一行（nft_ipv4_print_rule / nft_ipv6_print_rule） */
export function ruleLine(r, fam, num, fmt, ctx, cnt) {
  const nt = fmt & F.NOTABLE, v6 = fam === 'ip6';
  const T = (s, w) => (nt ? `${s} ` : `${String(s).padEnd(w)} `);
  let s = '';
  if (fmt & F.LINENUMBERS) s += T(num, 4);
  if (!(fmt & F.NOCOUNTS)) { const c = cnt || cntOf(r); s += pnum(c.p, fmt) + pnum(c.b, fmt); }
  if (!(fmt & F.NOTARGET)) s += T(r.j || '', 9);
  s += r.pn ? '!' : ' ';
  const pn = protoNum(r.p) < 0 ? 0 : protoNum(r.p), pname = protoToName(pn, fmt & F.NUMERIC);
  s += (fmt & (F.NUMERIC | F.NOTABLE)) === F.NUMERIC || !pname ? T(pn, 4) : T(pname, 4);
  if (fmt & F.OPTIONS) {
    if (nt) s += 'opt ';
    s += (v6 ? '--' : (r.f === false ? '!' : '-') + (r.f != null ? 'f' : '-')) + ' ';
  }
  if (fmt & F.VIA) {
    const any = fmt & F.NUMERIC ? '*' : 'any';
    const a = (r.in ? '!' : '') + (r.i || any), b = (r.on ? '!' : '') + (r.o || any);
    s += nt ? `in ${a} ` : ` ${a.padEnd(6)} `;
    s += nt ? `out ${b} ` : `${b.padEnd(6)} `;
  }
  const src = addrText(r.s, v6, fmt, ctx), dst = addrText(r.d, v6, fmt, ctx);
  s += (r.sn ? '!' : ' ') + (nt ? `${src} ` : `${src.padEnd(19)} `);
  s += (r.dn ? '!' : ' ') + (nt ? `-> ${dst}` : `${dst.padEnd(19)} `);
  if (nt) s += '  ';
  if (r.g) s += '[goto] ';
  const X = { fam, pnum: pn }, numeric = !!(fmt & F.NUMERIC);
  for (const m of r.m || []) { const e = XT[m.n]; if (e && e.print) s += e.print(m, numeric, X); }
  if (r.j && XT[r.j] && XT[r.j].target) s += XT[r.j].print(targetX(r, fam), numeric, X);
  return s;
}
/** -L 的鏈標題與欄位名稱（print_header） */
function headerLines(c, fmt, refs) {
  let s = `Chain ${c.name}`;
  if (c.hook) {
    s += ` (policy ${c.policy || 'ACCEPT'}`;
    if (!(fmt & F.NOCOUNTS)) { const k = c.fake ? { p: 0, b: 0 } : cntOf(c); s += ' ' + pnum(k.p, fmt | F.NOTABLE) + 'packets, ' + pnum(k.b, fmt | F.NOTABLE) + 'bytes'; }
    s += ')';
  } else s += ` (${refs} references)`;
  let h = '';
  const nt = fmt & F.NOTABLE;
  if (fmt & F.LINENUMBERS) h += nt ? 'num ' : `${'num'.padEnd(4)} `;
  if (!(fmt & F.NOCOUNTS)) h += fmt & F.KMG ? `${'pkts'.padStart(5)} ${'bytes'.padStart(5)} ` : `${'pkts'.padStart(8)} ${'bytes'.padStart(10)} `;
  if (!(fmt & F.NOTARGET)) h += `${'target'.padEnd(9)} `;
  h += ' prot ';
  if (fmt & F.OPTIONS) h += 'opt';
  if (fmt & F.VIA) h += ` ${'in'.padEnd(6)} ${'out'.padEnd(6)} `;
  h += ` ${'source'.padEnd(19)} `;
  h += ` ${'destination'.padEnd(19)} `;
  return [s, h];
}
const TAINT = (t) => `# Table \`${t}' contains incompatible base-chains, use 'nft' tool to list them.\n`;
/**
 * nft_assert_table_compatible：iptables 寫不出來的東西（nft 加的）就不印，整個指令失敗；鏈被 nft 改過（tainted）只多印一行提醒。
 * 回傳 null（可以印）或錯誤訊息
 */
export function assertCompat(io, t, v, tname, chain) {
  const bad = chain ? chainIncompat(findChain(v, chain)) : inView(v).some(chainIncompat);
  if (!bad) { if (v.tainted) io.out(TAINT(tname)); return null; }
  return chain ? `chain \`${chain}' in table \`${tname}' is incompatible, use 'nft' tool.` : `table \`${tname}' is incompatible, use 'nft' tool.`;
}
/** -L（nft_rule_list）：回傳 false 是找不到那條鏈（ENOENT） */
export function listRules(io, nf, fam, tname, chain, rulenum, fmt, ctx) {
  const t = tableOf(nf, fam, tname), v = viewOf(t, tname);
  const chains = listChains(v, tname, chain);
  let first = true;
  const one = (c, quiet) => {
    if (!quiet) {
      if (!first) io.out('\n');
      first = false;
      const [a, b] = headerLines(c, fmt, refsOf(t, c.name));
      io.out(a + '\n' + b + '\n');
    }
    if (rulenum > 0) { const r = c.rules[rulenum - 1]; if (r) io.out(ruleLine(asIpt(io, r, fam), fam, rulenum, fmt, ctx) + '\n'); return; }
    c.rules.forEach((r, i) => io.out(ruleLine(asIpt(io, r, fam), fam, i + 1, fmt, ctx) + '\n'));
  };
  if (chain) {
    const c = chains.find((x) => x.name === chain);
    if (!c) return false;
    one(c, rulenum > 0);
    return true;
  }
  for (const c of chains) one(c, false);
  return true;
}
/** -S（nft_rule_list_save）：counters 是 -v（每條規則加 -c 封包 位元組） */
export function listSave(io, nf, fam, tname, chain, rulenum, counters) {
  const t = tableOf(nf, fam, tname), v = viewOf(t, tname);
  const chains = listChains(v, tname, chain);
  const head = (c) => {
    if (!c.hook) { io.out(`-N ${c.name}\n`); return; }
    const k = c.fake ? { p: 0, b: 0 } : cntOf(c);
    io.out(`-P ${c.name} ${c.policy || 'ACCEPT'}${counters ? ` -c ${k.p} ${k.b}` : ''}\n`);
  };
  const rules = (c, n) => {
    const list = n > 0 ? (c.rules[n - 1] ? [c.rules[n - 1]] : []) : c.rules;
    for (const r of list) io.out(ruleSpec(c.name, asIpt(io, r, fam), fam, counters ? cntOf(r) : null) + '\n');
  };
  if (chain) {
    const c = chains.find((x) => x.name === chain);
    if (!c) return false;
    if (!rulenum) head(c);
    rules(c, rulenum);
    return true;
  }
  for (const c of chains) head(c);
  for (const c of chains) rules(c, 0);
  return true;
}
/** iptables-save 的一張表（__do_output）；withCounters：-c（規則前面加 [封包:位元組]） */
export function saveTable(io, nf, fam, tname, withCounters, prog, ctime) {
  const t = tableOf(nf, fam, tname), v = viewOf(t, tname);
  if (inView(v).some(chainIncompat)) { io.out(`# Table \`${tname}' is incompatible, use 'nft' tool.\n`); return; }
  if (v.tainted) io.out(TAINT(tname));
  io.out(`# Generated by ${prog} v${IPT_VER} on ${ctime()}\n`);
  io.out(`*${tname}\n`);
  const chains = listChains(v, tname, null);
  for (const c of chains) {
    const k = c.hook && !c.fake ? cntOf(c) : { p: 0, b: 0 };
    io.out(`:${c.name} ${c.hook ? c.policy || 'ACCEPT' : '-'} [${k.p}:${k.b}]\n`);
  }
  for (const c of chains) for (const r of c.rules) {
    const k = cntOf(r);
    io.out(`${withCounters ? `[${k.p}:${k.b}] ` : ''}${ruleSpec(c.name, asIpt(io, r, fam), fam)}\n`);
  }
  io.out('COMMIT\n');
  io.out(`# Completed on ${ctime()}\n`);
}

// ───────────── -h（xtables_printhelp） ─────────────
/** 說明文字；exts：用到的目標（-j 的）與比對（-m 的、-p 自動載入的），照 print_extension_helps 的順序 */
export function helpText(prog, fam, target, matches) {
  const p = prog, v4 = fam === 'ip';
  let s = `${p} v${IPT_VER}\n\n`
    + `Usage: ${p} -[ACD] chain rule-specification [options]\n`
    + `       ${p} -I chain [rulenum] rule-specification [options]\n`
    + `       ${p} -R chain rulenum rule-specification [options]\n`
    + `       ${p} -D chain rulenum [options]\n`
    + `       ${p} -[LS] [chain [rulenum]] [options]\n`
    + `       ${p} -[FZ] [chain] [options]\n`
    + `       ${p} -[NX] chain\n`
    + `       ${p} -E old-chain-name new-chain-name\n`
    + `       ${p} -P chain target [options]\n`
    + `       ${p} -h (print this help information)\n\n`;
  s += 'Commands:\n'
    + 'Either long or short options are allowed.\n'
    + '  --append  -A chain\t\tAppend to chain\n'
    + '  --check   -C chain\t\tCheck for the existence of a rule\n'
    + '  --delete  -D chain\t\tDelete matching rule from chain\n'
    + '  --delete  -D chain rulenum\n'
    + '\t\t\t\tDelete rule rulenum (1 = first) from chain\n'
    + '  --insert  -I chain [rulenum]\n'
    + '\t\t\t\tInsert in chain as rulenum (default 1=first)\n'
    + '  --replace -R chain rulenum\n'
    + '\t\t\t\tReplace rule rulenum (1 = first) in chain\n'
    + '  --list    -L [chain [rulenum]]\n'
    + '\t\t\t\tList the rules in a chain or all chains\n'
    + '  --list-rules -S [chain [rulenum]]\n'
    + '\t\t\t\tPrint the rules in a chain or all chains\n'
    + '  --flush   -F [chain]\t\tDelete all rules in  chain or all chains\n'
    + '  --zero    -Z [chain [rulenum]]\n'
    + '\t\t\t\tZero counters in chain or all chains\n'
    + '  --new     -N chain\t\tCreate a new user-defined chain\n'
    + '  --delete-chain\n'
    + '            -X [chain]\t\tDelete a user-defined chain\n'
    + '  --policy  -P chain target\n'
    + '\t\t\t\tChange policy on chain to target\n'
    + '  --rename-chain\n'
    + '            -E old-chain new-chain\n'
    + '\t\t\t\tChange chain name, (moving any references)\n'
    + '\n'
    + 'Options:\n';
  s += `    --ipv4\t-4\t\t${v4 ? 'Nothing' : 'Error'} (line is ignored by ip6tables-restore)\n`
    + `    --ipv6\t-6\t\t${v4 ? 'Error' : 'Nothing'} (line is ignored by iptables-restore)\n`
    + "[!] --protocol\t-p proto\tprotocol: by number or name, eg. `tcp'\n"
    + '[!] --source\t-s address[/mask][...]\n'
    + '\t\t\t\tsource specification\n'
    + '[!] --destination -d address[/mask][...]\n'
    + '\t\t\t\tdestination specification\n';
  s += '[!] --in-interface -i input name[+]\n'
    + '\t\t\t\tnetwork interface name ([+] for wildcard)\n'
    + ' --jump\t-j target\n'
    + '\t\t\t\ttarget for rule (may load target extension)\n';
  s += '  --goto      -g chain\n'
    + '\t\t\t       jump to chain with no return\n';
  s += '  --match\t-m match\n'
    + '\t\t\t\textended match (may load extension)\n'
    + '  --numeric\t-n\t\tnumeric output of addresses and ports\n'
    + '[!] --out-interface -o output name[+]\n'
    + '\t\t\t\tnetwork interface name ([+] for wildcard)\n'
    + "  --table\t-t table\ttable to manipulate (default: `filter')\n"
    + '  --verbose\t-v\t\tverbose mode\n'
    + '  --wait\t-w [seconds]\tmaximum wait to acquire xtables lock before give up\n'
    + '  --line-numbers\t\tprint line numbers when listing\n'
    + '  --exact\t-x\t\texpand numbers (display exact values)\n';
  if (v4) s += '[!] --fragment\t-f\t\tmatch second or further fragments only\n';
  s += '  --modprobe=<command>\t\ttry to insert modules using this command\n'
    + '  --set-counters -c PKTS BYTES\tset the counter during insert/append\n'
    + '[!] --version\t-V\t\tprint package version.\n';
  if (target) s += '\n' + (target.std ? STD_HELP : helpOf(target.e, fam)).join('\n') + '\n';
  for (const m of matches) s += '\n' + helpOf(m.e, fam).join('\n') + '\n';
  return s;
}
