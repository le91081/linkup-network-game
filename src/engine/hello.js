// 設備定期自己送出去的 L3 控制封包：OSPF / EIGRP 的 Hello、RIP 的更新、VRRP / HSRP / GLBP 的通告、PIM Hello、IGMP 查詢。
//
// 這些都是送到多點傳送位址（224.0.0.x）或廣播的 IP 封包：交換器會把它們泛洪到同一個 VLAN 的每一個埠，
// 所以接在同一個 VLAN 的電腦開 Wireshark 就看得到：閘道跑哪一種路由協定、Router ID 是多少、HSRP 的群組與優先權，
// 甚至明文的驗證密碼。使用者那一側的介面要設 passive-interface、路由協定與 FHRP 要開驗證，就是這個原因。
//
// l3Hellos(state, d, i) → [{ f: 訊框, every: 幾秒送一次, elect: 'igmp'（同一個網段只有 IP 最小的那一台會送）}]
// （只讀各協定算好放在 d.rt 裡的結果，不 import 那些模組：wire.js 會被它們間接 import，繞一圈回來容易出事）
import { parseIp } from './ip.js';
import { fmtIp6, parseCidr6, net6 } from './ip6.js';
import { ip6Mtu } from './mtu.js';

const BCAST = 'ff:ff:ff:ff:ff:ff';
const K_DEFAULT = [1, 0, 1, 0, 0];
const hx = (n) => (n & 255).toString(16).padStart(2, '0');
/** 224.0.0.n */
const G = (n) => 0xe0000000 + n;
/** 多點傳送的 IP 對應的 MAC：01:00:5e 加上位址的後 23 個位元 */
export const mcastMac = (ip) => `01:00:5e:${hx((ip >>> 16) & 0x7f)}:${hx(ip >>> 8)}:${hx(ip)}`;

/** 這個介面會不會出來選 IGMP querier：開了 PIM 的路由器介面，或 ip igmp snooping querier 的交換器的 VLAN 介面 */
export function igmpCand(d, i) {
  if (!d || !i || !i.rt || i.rt.ip == null) return false;
  if (d.routing && i.pim) return true;
  const g = d.sw && d.sw.mode === 'vlan' && d.sw.igmp;
  return !!(g && g.querier && !g.off && i.bind.t === 'svi' && !(g.vlanOff || []).includes(+i.bind.vlan));
}

/** 每 300 秒只留最近的幾個就夠了：一次跳很久的時間，擷取畫面上不用把每一個都補出來 */
export const HELLO_KEEP = 300;

export function l3Hellos(state, d, i) {
  const out = [], rt = i.rt, mac = rt.mac, ip = rt.ip, vrf = (i && i.vrf) || '';
  // len：IP 封包的長度（不足 46 的補到 Ethernet 最短的訊框）；dscp 48 = CS6，路由器自己送的控制封包都標這個
  const ipf = (proto, dst, len, more) => ({ proto, smac: mac, dmac: dst === 0xffffffff ? BCAST : mcastMac(dst), src: ip, dst, ttl: 1, dscp: 48, len: Math.max(46, len), ...more });
  const ifIp = (devId, ifId) => { const x = state.devices[devId], j = x && x.ifaces.find((y) => y.id === ifId); return (j && j.rt && j.rt.ip) || 0; };

  // ── OSPF Hello：224.0.0.5，預設每 10 秒。passive 的介面不送 ──
  const o = d.rt[vrf ? 'ospf@' + vrf : 'ospf'], inf = o && o.ifs && o.ifs[i.id];
  if (inf && o.rid != null && !inf.passive && inf.state !== 'PASSIVE' && inf.state !== 'LOOP') {
    const ipOfKey = (k) => { if (!k) return 0; const cut = k.indexOf('/'); return cut < 0 ? 0 : ifIp(k.slice(0, cut).split('@')[0], k.slice(cut + 1)); };
    const nbrs = (d.rt[vrf ? 'nbrs@' + vrf : 'nbrs'] || []).filter((n) => n.iface === i.id && n.state !== 'dying' && n.rid != null).map((n) => n.rid);
    const au = inf.auth || 'none', key = i.ospfKey || {};
    out.push({ every: inf.hello, f: ipf('ospf', G(5), 64 + 4 * nbrs.length + (au === 'md5' ? 16 : 0), {
      ospf: { rid: o.rid, area: inf.area, bits: rt.bits, hello: inf.hello, dead: inf.dead, prio: inf.prio, dr: ipOfKey(inf.dr), bdr: ipOfKey(inf.bdr), nbrs,
        auth: au, ...(au === 'plain' ? { key: String(key.key || '') } : au === 'md5' ? { keyId: +key.id || 1 } : {}) },
    }) });
  }

  // ── EIGRP Hello：224.0.0.10，預設每 5 秒，IP 協定 88 ──
  const e = d.rt.eigrp, ei = e && !e.shut && !e.norid && e.ifs && e.ifs[i.id];
  if (ei && !ei.passive) out.push({ every: ei.hello, f: ipf('eigrp', G(10), 60, { ttl: 2, eigrp: { as: e.as, k: Array.isArray(d.eigrp.k) && d.eigrp.k.length === 5 ? d.eigrp.k.map(Number) : K_DEFAULT, hold: ei.hold } }) });

  // ── RIP：每 30 秒把整張表送一次。v2 送到 224.0.0.9，v1 是廣播 ──
  const r = d.rt.rip, ri = r && r.ifs && r.ifs[i.id];
  if (ri && !ri.passive) {
    for (const s of ri.sent || []) {
      const routes = (s.list || []).slice(0, 25).map((v) => ({ net: v.net, bits: v.bits, metric: v.metric }));
      if (!routes.length) continue;
      out.push({ every: +((d.rip.timers || [])[0]) || 30, f: ipf('udp', +s.ver === 1 ? 0xffffffff : G(9), 32 + 20 * routes.length, { sport: 520, dport: 520, ttl: +s.ver === 1 ? 1 : 2, rip: { ver: +s.ver, routes } }) });
    }
  }

  // ── FHRP：VRRP 只有 Master 每秒通告；HSRP 是 Active 與 Standby 每 3 秒；GLBP 每一台都送 ──
  const fv = rt.vrrp, cfg = i.vrrp;
  if (fv && cfg && cfg.on && fv.state && fv.state !== 'init') {
    const vip = parseIp(cfg.vip || '') || 0, grp = +fv.grp || 0;
    // 驗證：明文的字串就在封包裡；MD5 只有摘要
    const a = fv.auth, au = !a ? { auth: 'none' } : a.mode === 'md5' ? { auth: 'md5' } : { auth: 'text', key: a.key, ...(a.def ? { def: true } : {}) };
    const hello = fv.hello || 3, hold = fv.hold || 10;
    if (fv.proto === 'vrrp') {
      // 通告的來源 MAC 是虛擬 MAC：交換器靠它知道虛擬 MAC 現在在哪一個埠
      if (fv.state === 'master') out.push({ every: fv.hello || 1, f: ipf('vrrp', G(18), 40 + (au.auth === 'md5' ? 16 : 0), { ttl: 255, smac: `00:00:5e:00:01:${hx(grp)}`, vrrp: { vrid: grp, prio: fv.prio, vip, adv: fv.hello || 1, ...au } }) });
    } else {
      // Standby：還沒當上 Active 的那幾台裡優先權最高的；其他的是 Listen（HSRP 的 Listen 不送 Hello）
      const others = (fv.members || []).map(([dv, id]) => { const x = state.devices[dv], j = x && x.ifaces.find((y) => y.id === id); return j && j.rt && j.rt.vrrp && j.rt.vrrp.state === 'backup' ? j : null; }).filter(Boolean);
      const standby = fv.state === 'backup' && !others.some((j) => j.rt.vrrp.prio > fv.prio || (j.rt.vrrp.prio === fv.prio && j.rt.ip > ip));
      const role = fv.state === 'master' ? 'Active' : standby ? 'Standby' : 'Listen';
      if (fv.proto === 'hsrp' && role !== 'Listen') {
        out.push({ every: hello, f: ipf('udp', G(2), 48 + (au.auth === 'md5' ? 30 : 0), { sport: 1985, dport: 1985, smac: role === 'Active' ? `00:00:0c:07:ac:${hx(grp)}` : mac, hsrp: { state: role, grp, prio: fv.prio, vip, hello, hold, ...au } }) });
      }
      if (fv.proto === 'glbp') {
        const fwd = +fv.fwd || 0;
        const alen = au.auth === 'md5' ? 24 : au.auth === 'text' ? 4 + au.key.length : 0;
        out.push({ every: hello, f: ipf('udp', G(102), 68 + (fwd ? 20 : 0) + alen, { sport: 3222, dport: 3222, ttl: 255,
          glbp: { state: role, grp, prio: fv.prio, vip, fwd, vmac: fwd ? `00:07:b4:00:${hx(grp)}:${hx(fwd)}` : null, weight: (fv.weight || {}).w ?? 100, hello, hold, ...au } }) });
      }
    }
  }

  // ── 多點傳送：PIM Hello（每 30 秒，224.0.0.13）；IGMP 的一般查詢（每 60 秒，224.0.0.1，只有 querier 送）──
  if (d.routing && i.pim) out.push({ every: 30, f: ipf('pim', G(13), 54, { pim: { hold: 105, drPrio: 1, mode: i.pim } }) });
  if (igmpCand(d, i)) out.push({ every: 60, elect: 'igmp', f: ipf('igmp', G(1), 32, { igmp: { ver: 2, max: 10 } }) });

  // ── IPv6 的 Router Advertisement：每 200 秒送到 ff02::1（所有節點，MAC 是 33:33:00:00:00:01）。
  //    主機靠它知道前綴（自己組出位址）、預設閘道（就是 RA 的來源：路由器的 link-local）與 M / O 旗標。
  //    ra: true → 路上有交換器在進來的埠掛了 RA Guard（host 政策）的話，後面的主機收不到 ──
  const v6 = rt.v6;
  if (state.v6 && v6 && v6.ll != null) {
    const raf = (prefix, bits, more) => ({ v6: true, proto: 'icmp6', smac: mac, dmac: '33:33:00:00:00:01', src6: fmtIp6(v6.ll), dst6: 'ff02::1', hl: 255, len: 104,
      icmp6: { type: 'ra', lla: mac, prefix: `${fmtIp6(prefix)}/${bits}`, life: 1800, mtu: i.rogueRa && !(d.routing && i.ra) ? 1500 : ip6Mtu(state, d, i), a: true, ...more } });
    if (d.routing && (d.v6routing || d.kind === 'internet' || d.kind === 'firewall') && i.ra && v6.addrs.length) {
      const p = v6.addrs.find((a) => a.bits === 64) || v6.addrs[0];
      out.push({ every: 200, ra: true, f: raf(net6(p.ip, p.bits), p.bits, { m: !!i.raM, o: !!i.raO, a: !i.raNoAuto, pref: 'medium', ...(i.raNoPfx ? { prefix: null } : {}) }) });
    } else if (i.rogueRa) {
      // 冒牌的 RA（私接的家用路由器、攻擊工具）：優先權通常設成 high，主機就把它當成預設閘道
      const c = parseCidr6(i.rogueRa.prefix || '');
      if (c) out.push({ every: 200, ra: true, f: raf(net6(c.ip, c.bits), c.bits, { m: false, o: false, pref: i.rogueRa.prio || 'high' }) });
    }
  }
  // 只有 IPv6 的介面：上面那些 IPv4 的控制封包都不會有
  return ip != null ? out : out.filter((h) => h.f.v6);
}
