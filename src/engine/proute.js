// FortiGate 的政策路由（config router policy）：查路由表之前，先照進來的介面、來源 / 目的位址、協定與埠決定封包從哪裡出去
//
// d.proutes = [{ id, inIf: ['port2', 'vpn:HQ'], src: ['10.0.10.0/24'], dst: ['8.8.8.8'], proto: 0 | 1 | 6 | 17,
//                dport: [443, 443] | null, sport: [1, 65535] | null, gw: '203.0.113.5', outIf: 'wan2', action: 'permit' | 'deny', off, comments }]
// 由上往下比對，第一條符合而且「算數」的決定：
//   permit：從 output-device 出去、交給 gateway。但路由表裡要有「經過那個介面、到得了目的地」的路才算數（不必是最好的那一條）；
//           沒有的話這一條跳過、繼續往下比對。備援線路的預設路由 distance 比較大、不在路由表裡的時候，往它的政策路由不會生效，就是這個原因
//   deny（圖形介面叫 Stop Policy Routing）：不再看後面的政策路由，照路由表轉送
// 沒有寫 input-device 的政策路由，FortiGate 自己送出去的封包也會比對（寫得太寬會連管理流量一起帶走）
import { fmtIp, netOf, parseCidr, parseIp, sameNet } from './ip.js';

const PNUM = { icmp: 1, tcp: 6, udp: 17, gre: 47, esp: 50 };
export const PROTO_NAME = { 1: 'ICMP', 6: 'TCP', 17: 'UDP', 47: 'GRE', 50: 'ESP' };
const cidrOf = (c) => parseCidr(String(c).includes('/') ? c : c + '/32');
const inNets = (list, ip) => !list || !list.length || list.some((c) => { const p = cidrOf(c); return !!p && netOf(ip, p.bits) === p.net; });
const inPorts = (rng, p) => !rng || (p >= rng[0] && p <= rng[1]);

/** 這個封包符不符合這一條政策路由（inIf：進來的介面，FortiGate 自己送的是 null） */
export function prouteHit(e, inIf, pkt) {
  if (e.off) return false;
  if ((e.inIf || []).length && (!inIf || !e.inIf.includes(inIf.id))) return false;
  if (!inNets(e.src, pkt.src) || !inNets(e.dst, pkt.dst)) return false;
  if (+e.proto > 0) {
    if (PNUM[pkt.proto] !== +e.proto) return false;
    if ((+e.proto === 6 || +e.proto === 17) && (!inPorts(e.dport, pkt.dport) || !inPorts(e.sport, pkt.sport))) return false;
  }
  return true;
}

/** 這一筆路由是不是真的在路由表裡（同一個網段沒有 distance 更小的路） */
const inRib = (d, r) => !d.rt.routes.some((x) => !x.bad && !(x.vrf || '') && x.net === r.net && x.bits === r.bits && x.ad < r.ad);

/**
 * 一條 permit 的政策路由現在算不算數：{ route }，或 { why }（為什麼跳過）
 * 出口：output-device；沒寫的話是 gateway 所在的那個直連網段的介面
 */
export function prouteVia(d, e, dst, to = fmtIp(dst)) {
  const gw = parseIp(e.gw || '');
  const up = (i) => !!(i && i.rt && i.rt.ip != null && i.rt.link && !i.shut);
  const out = e.outIf ? d.ifaces.find((i) => i.id === e.outIf) : gw != null ? d.ifaces.find((i) => up(i) && sameNet(gw, i.rt.ip, i.rt.bits)) : null;
  if (!out) return { why: e.outIf ? `沒有 ${e.outIf} 這個介面` : gw != null ? `gateway ${fmtIp(gw)} 不在任何一個直連的網段上，又沒有寫 output-device` : '沒有寫 output-device 也沒有寫 gateway' };
  if (!up(out)) return { why: `${out.id} 沒有連線或沒有 IP` };
  if (gw != null && !sameNet(gw, out.rt.ip, out.rt.bits)) return { why: `gateway ${fmtIp(gw)} 不在 ${out.id} 的網段（${fmtIp(netOf(out.rt.ip, out.rt.bits))}/${out.rt.bits}）上` };
  const cands = d.rt.routes.filter((r) => !r.bad && !(r.vrf || '') && !r.null0 && r.iface && r.iface.id === out.id && netOf(dst, r.bits) === r.net && inRib(d, r)).sort((a, b) => b.bits - a.bits);
  if (!cands.length) {
    // 有寫在設定裡、但 distance 比較大而沒有進路由表的路：說得出原因
    const lost = d.rt.routes.find((r) => !r.bad && !(r.vrf || '') && r.iface && r.iface.id === out.id && netOf(dst, r.bits) === r.net);
    return { why: lost ? `經過 ${out.id} 往 ${to} 的路（${fmtIp(lost.net)}/${lost.bits}，distance ${lost.ad}）輸給 distance 比較小的路，不在路由表裡` : `路由表裡沒有經過 ${out.id}、到得了 ${to} 的路`, out };
  }
  const r = cands[0];
  return { route: { iface: out, via: gw != null ? gw : r.via, type: 'P', ad: 0, metric: 0, net: r.net, bits: r.bits, pbr: `policy route ${e.id}` }, out };
}

/**
 * 查政策路由：null（沒有任何一條符合，照路由表），或 { e, route }（route 是 null：符合的是 deny，照路由表）
 * say(text) 寫進封包追蹤
 */
export function prouteLookup(d, inIf, pkt, say = () => {}) {
  for (const e of d.proutes || []) {
    if (!prouteHit(e, inIf, pkt)) continue;
    if (e.action === 'deny') { say(`政策路由 ${e.id}：符合，動作是 deny（Stop Policy Routing）：不再比對後面的政策路由，照路由表轉送`); return { e, route: null }; }
    const v = prouteVia(d, e, pkt.dst);
    if (!v.route) { say(`政策路由 ${e.id}：符合，但是${v.why}，這一條不算數，繼續往下比對`); continue; }
    say(`政策路由 ${e.id}：符合（${inIf ? '從 ' + inIf.id + ' 進來' : 'FortiGate 自己送出'}），不照路由表最好的那一條，從 ${v.route.iface.id} 出去${v.route.via != null ? `、交給 ${fmtIp(v.route.via)}` : ''}`);
    return { e, route: v.route };
  }
  return null;
}

/** 設定面板與 diagnose 用：每一條政策路由現在的狀態 */
export function prouteRows(d) {
  return (d.proutes || []).map((e) => {
    if (e.off) return { e, state: 'off', text: '已停用' };
    if (e.action === 'deny') return { e, state: 'stop', text: '符合的封包照路由表轉送' };
    // 沒有目的地可以查的時候，拿政策路由自己寫的第一個目的網段當例子（沒寫就是 0.0.0.0）
    const c = (e.dst || []).map(cidrOf).find(Boolean), v = prouteVia(d, e, c ? c.net : 0, c ? fmtIp(c.net) : '外面');
    return v.route ? { e, state: 'on', text: `從 ${v.route.iface.id} 出去${v.route.via != null ? '、交給 ' + fmtIp(v.route.via) : ''}`, out: v.out } : { e, state: 'skip', text: v.why, out: v.out };
  });
}
