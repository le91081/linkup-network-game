// iptables-nft 1.8.10 讀 nft 寫的規則（iptables/nft.c 的 nft_is_expr_compatible、nft-ruleparse.c 的 nft_rule_to_iptables_command_state）。
//
// iptables 列規則之前先看每一條規則裡的核心運算式是不是它認得的那幾種（match、target、payload、meta、cmp、bitwise、counter、immediate、lookup、range，
// 沒有旗標的封包數 limit、有 group 的 log）：有一條不是，整條鏈（-L 鏈名）或整張表就是「incompatible, use 'nft' tool」。
// 認得的再一個運算式一個運算式還原成 iptables 的樣子：meta l4proto / ip protocol → -p、位址 → -s / -d、介面 → -i / -o、
// 傳輸層的埠與 TCP 旗標 → -m tcp / -m udp、ICMP 的 type / code → -m icmp、meta mark → -m mark、立即值的判決 → -j / -g。
// 還原不了的（ip length 這種 iptables 沒有的欄位、位址的範圍）印 Error: …，最後 Parsing nftables rule failed（VERSION_PROBLEM，結束碼 3）；
// 它不認得名字的運算式（ct、reject、nat…）直接跳過、集合（lookup）在 ip / ip6 也是跳過：iptables -D、-C 拿這樣的結果去比，真的 iptables 也是這樣。
import { FIELDS } from '../engine/nftrule.js';
import { rateOf } from './term-xt.js';
import { parseIp, fmtIp } from '../engine/ip.js';

/** 這條（nft 寫的）規則 iptables 認不認得（nft_is_rule_compatible） */
export function iptCompat(n) {
  return (n || []).every((s) => {
    switch (s.k) {
      case 'm': return !String(s.l).startsWith('ct '); // ct 是 ct 運算式
      case 'counter': case 'v': return s.v !== 'queue'; // queue 是 queue 運算式，accept / drop / jump … 是 immediate
      case 'limit': return !s.bytes && !s.over;
      // log 有 group 的才算（NFLOG）：這個模擬的 iptables 沒有做 NFLOG，當作認不得
      default: return false;
    }
  });
}

/** 還原的時候出了錯（印了 Error: …），iptables 接著 xtables_error(VERSION_PROBLEM, "Parsing nftables rule failed") */
export class NftParseFail extends Error {
  constructor(errs) { super('Parsing nftables rule failed'); this.errs = errs; }
}
/** payload 欄位在標頭裡的位移（iptables 照位移認欄位） */
const OFF = { 'tcp sport': 0, 'tcp dport': 2, 'tcp flags': 13, 'udp sport': 0, 'udp dport': 2, 'th sport': 0, 'th dport': 2, 'icmp type': 0, 'icmp code': 1, 'icmpv6 type': 0, 'icmpv6 code': 1 };
const PKT = ['unicast', 'broadcast', 'multicast', 'otherhost', 'outgoing'];
const bits4 = (m) => { const x = m >>> 0; let b = 0; while (b < 32 && ((x << b) >>> 0) & 0x80000000) b++; return ((x << b) >>> 0) === 0 ? b : -1; };
const ifn = (v) => { const s = String(v); return s.endsWith('*') && !s.endsWith('\\*') ? s.slice(0, -1) + '+' : s; };

/**
 * 一條 nft 寫的規則（{ h, n, cm }）在 iptables 眼裡的樣子：回傳 { r（iptables 的規則：vsrc 指回原來那一條，計數器跟著它）, errs（Error: 的訊息） }。
 * protoToName：數字 → -p 的名字（term-ipt-list.js 的 proto_to_name）
 */
export function iptView(rule, fam, protoToName) {
  const r = { h: rule.h, m: [], vsrc: rule }, errs = [], v6 = fam === 'ip6';
  let proto = 0;
  const match = (name, reuse) => { let m = reuse && r.m.find((x) => x.n === name); if (!m) { m = { n: name }; r.m.push(m); } return m; };
  const setProto = (s) => {
    if (s.r.t !== 'v') { if (s.r.t === 'rg') errs.push(s.l.startsWith('meta') ? 'range sreg type unsupported' : 'range with unknown payload base'); return; } // lookup：沒有 cmp，跳過
    proto = Number(s.r.v);
    r.p = protoToName(proto, false) || String(proto);
    if (s.op === '!=') r.pn = true; else delete r.pn;
  };
  const addr = (s, k) => {
    if (s.r.t === 'set') return;
    if (s.r.t === 'rg') { errs.push('range with unknown payload base'); return; }
    let a;
    if (s.r.t === 'pfx') a = `${s.r.v}/${s.r.n}`;
    else if (s.mask != null && !v6) { const b = bits4(s.mask); a = `${fmtIp(parseIp(String(s.r.v)) & s.mask)}/${b >= 0 ? b : fmtIp(s.mask >>> 0)}`; }
    else a = `${s.r.v}/${v6 ? 128 : 32}`;
    r[k] = a;
    if (s.op === '!=') r[k + 'n'] = true;
  };
  const ports = (m, k, s) => {
    const op = s.op || '==';
    if (s.r.t === 'set') return;
    if (s.r.t === 'rg') { if (op === '!=') m[k + 'n'] = true; m[k] = [Number(s.r.a), Number(s.r.b)]; return; }
    const p = Number(s.r.v), cur = m[k] || [0, 65535];
    if (op === '==' || op === '!=') { m[k] = [p, p]; if (op === '!=') m[k + 'n'] = true; }
    else if (op === '<') m[k] = [cur[0], Math.max(p - 1, 1)];
    else if (op === '<=') m[k] = [cur[0], p];
    else if (op === '>') m[k] = [Math.min(p + 1, 65535), cur[1]];
    else if (op === '>=') m[k] = [p, cur[1]];
  };
  const transport = (s) => {
    const off = OFF[s.l];
    if (s.r.t === 'set') return;
    if (proto === 1 || proto === 58) {
      if (s.r.t !== 'v' || (off !== 0 && off !== 1)) { if (s.r.t === 'v') errs.push('unexpected payload offset'); return; }
      const ic = { type: 255, code: [0, 255] };
      if (off === 0) ic.type = Number(s.r.v); else ic.code = [Number(s.r.v), Number(s.r.v)];
      if (proto === 58 && ic.type === 255) { errs.push('icmp6 code with any type match not supported'); return; }
      // nft_create_match(…, false)：每一個比對都是一個新的 icmp；cmp 的 != 沒有地方放（iptables 印出來是 ==）
      r.m.push({ n: v6 ? 'icmp6' : 'icmp', type: ic.type, code: ic.code[0] === 0 && ic.code[1] === 255 ? null : ic.code });
      return;
    }
    if (proto !== 6 && proto !== 17) { errs.push('unsupported layer 4 protocol value'); return; }
    if (off === 0 || off === 2) { ports(match(proto === 6 ? 'tcp' : 'udp', true), off === 0 ? 'sp' : 'dp', s); return; }
    if (off === 13 && proto === 6 && s.r.t === 'v') {
      const m = match('tcp', true);
      m.fl = { mask: s.mask != null ? s.mask & 0xff : 0xff, cmp: Number(s.r.v) & 0xff, n: s.op === '!=' };
    }
  };
  const ttl = (s) => {
    if (s.r.t === 'set') return;
    if (s.r.t === 'rg') { errs.push('range with unknown payload base'); return; }
    let v = Number(s.r.v), op = { '==': 'eq', '!=': 'ne', '<': 'lt', '>': 'gt' }[s.op || '=='];
    if (s.op === '<=') { if (v === 255) { errs.push('invalid ttl field match'); return; } op = 'lt'; v++; }
    if (s.op === '>=') { if (v === 0) { errs.push('invalid ttl field match'); return; } op = 'gt'; v--; }
    r.m.push({ n: v6 ? 'hl' : 'ttl', op, v });
  };
  for (const s of rule.n || []) {
    switch (s.k) {
      case 'm': {
        const l = String(s.l), f = FIELDS[l] || {};
        if (l.startsWith('ct ')) break; // ct 運算式：nft_rule_to_iptables_command_state 不認得名字，跳過
        if (l === 'meta l4proto' || l === 'ip protocol' || l === 'ip6 nexthdr') { if ((l === 'ip protocol' && v6) || (l === 'ip6 nexthdr' && !v6)) { errs.push('unknown payload offset'); break; } setProto(s); break; }
        if (l === 'ip saddr' || l === 'ip6 saddr') { addr(s, 's'); break; }
        if (l === 'ip daddr' || l === 'ip6 daddr') { addr(s, 'd'); break; }
        if (l === 'ip ttl' || l === 'ip6 hoplimit') { ttl(s); break; }
        if (l === 'meta iifname' || l === 'meta oifname' || l === 'meta iif' || l === 'meta oif') {
          if (s.r.t !== 'v') break;
          const k = l.includes('iif') ? 'i' : 'o', raw = String(s.r.v);
          const name = l.endsWith('name') ? ifn(raw) : raw.startsWith('#') ? '' : raw; // if_indextoname 找不到是空的
          if (name) r[k] = name;
          if (s.op === '!=') r[k + 'n'] = true;
          break;
        }
        if (l === 'meta mark') { if (s.r.t === 'v') r.m.push({ n: 'mark', v: Number(s.r.v) >>> 0, mask: s.mask != null ? s.mask >>> 0 : 0xffffffff, ...(s.op === '!=' ? { not: true } : {}) }); break; }
        if (l === 'meta pkttype') { if (s.r.t === 'v') r.m.push({ n: 'pkttype', t: PKT[Number(s.r.v)] || String(s.r.v), ...(s.op === '!=' ? { not: true } : {}) }); break; }
        if (l.startsWith('meta ')) { if (s.r.t !== 'set') errs.push(`unknown ${v6 ? 'ipv6' : 'ipv4'} meta key`); break; }
        if (f.base === 1) break; // 鏈結層的 payload：不是 bridge 的表直接略過
        if (f.base === 2) { if (s.r.t !== 'set') errs.push(s.r.t === 'rg' ? 'range with unknown payload base' : 'unknown payload offset'); break; }
        if (f.base === 3) transport(s);
        break;
      }
      case 'v':
        if (s.v === 'accept') r.j = 'ACCEPT';
        else if (s.v === 'drop') r.j = 'DROP';
        else if (s.v === 'return') r.j = 'RETURN';
        else if (s.v === 'jump' || s.v === 'goto') { r.j = s.c; if (s.v === 'goto') r.g = true; }
        break;
      case 'limit': {
        const avg = Math.floor((10000 * (s.unit || 1)) / Math.max(1, s.rate)), q = rateOf(avg);
        r.m.push({ n: 'limit', avg: q.n, per: q.per, burst: s.burst ?? 5 });
        break;
      }
      default: break; // counter（計數器跟著原來的規則）、其他不認得的運算式
    }
  }
  if (rule.cm != null) r.m.push({ n: 'comment', c: rule.cm });
  return { r, errs };
}
