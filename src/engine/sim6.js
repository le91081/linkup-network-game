// IPv6 模擬：link-local、手動位址、SLAAC 與 DHCPv6（依 Router Advertisement 的 M / O / A 旗標）、
// 靜態路由與 OSPFv3、等價多路徑、鄰居探索 (NDP)、IPv6 ACL（ipv6 traffic-filter，含隱含的 ND 允許規則）、ICMPv6 / TCP / UDP。
// 只在關卡開啟 state.v6 時才會執行。
//
// 設定：
//   路由器介面：i.ip6、i.ll6（手動指定的 link-local）、i.ra（送 RA）、i.raM / i.raO（RA 的 M / O 旗標）、
//     i.raNoAuto（前綴的 A 旗標關掉：ipv6 nd prefix default no-autoconfig）、i.raNoPfx（RA 不放前綴：… no-advertise）、i.dhcp6（ipv6 dhcp server <位址池>）、
//     i.relay6（ipv6 dhcp relay destination <位址>）、i.acl6In / i.acl6Out（ipv6 traffic-filter <名稱> in | out）
//   設備：d.routes6 = [{ dst, via, ad }]、d.dhcp6Pools = { 名稱: { prefix, dns: [位址], domain } }、
//     d.acl6 = { 名稱: [{ seq, action, proto, src, dst, sport, port, icmp }] }（src / dst：'any'、'host <位址>'、'<前綴>/<長度>'）
// 執行期：i.rt.v6 = { ll, addrs: [{ ip, bits, src: 'static' | 'slaac' | 'dhcp6' }], gw, note, router, dns, domain, ra, dhcp }
//   i.rt.v6.temps = [{ ip, bits: 64, src: 'slaac', tmp: true, since, dep }]：桌機的暫時位址（新的排前面），不算在 addrs 裡
//   d.rt.routes6、state.dyn.lease6（DHCPv6 的 binding）、state.dyn.rtSince6（OSPFv3 路由的存在時間）、
//   state.dyn.tmp6（暫時位址是什麼時候產生的）
import { parseIp6, fmtIp6, parseCidr6, net6, linkLocal, eui64, isLinkLocal, hashIid, LL_PREFIX } from './ip6.js';
import { l2Explore, learnPath } from './sim.js';
import { onHop } from './wire.js';
import { solicited, ndResolve, ndFail, ndConfirm, dataFrame6, len6, fragments6, fragCount6, piece6 } from './ndp.js';
import { ip6Mtu, mssClamp6Of } from './mtu.js';
import { hasPort } from './procs.js';
import { portSpecHit, portSpecText } from './aclport.js';
import { computeOspf6 } from './ospf.js';

import { raBlocked } from './l2sec.js';
import { forward, isTun, tunMode, GRE_OVERHEAD, svcMatch, transact, SYN_RTO, ephPort, httpConv, REJECT_CODE, selfReject } from './sim.js';
import { tftpPlan, tftpText } from './sim/tftp.js';
import { fmtIp } from './ip.js';
import { CATALOG } from './model.js';
import { polOn } from './sdwan.js';
import { zbfActive, zbfCheck } from './zbf.js';
import { aclRules, vtyLimited, mgmtOn } from './policy.js';
import { sockAccepted, sockEstab, sockTimeWait } from './socks.js';
import { hasNf, nfHook, nfWhy } from './netfilter.js';

export const mode6 = (dev, i) => i.mode6 || (dev.kind === 'host' ? 'auto' : 'static');
const owns6 = (i, ip) => !!i.rt.v6 && (i.rt.v6.ll === ip || i.rt.v6.addrs.some((a) => a.ip === ip) || (i.rt.v6.temps || []).some((a) => a.ip === ip));
/** 網際網路上的主機（inet.hosts 的 ip6） */
const inetHost6 = (dev, ip) => (dev.kind === 'internet' ? (dev.inet.hosts || []).find((h) => h.ip6 && parseIp6(h.ip6) === ip) : null);
const isLocal6 = (dev, ip) => dev.ifaces.some((i) => owns6(i, ip)) || !!inetHost6(dev, ip);

/** DHCPv6 address prefix 的預設壽命：preferred 1 天、valid 2 天（IOS 的預設值） */
export const DHCP6_PREF = 86400, DHCP6_VALID = 172800;
const ALL_DHCP = parseIp6('ff02::1:2'); // All_DHCP_Relay_Agents_and_Servers

// ───────────────────────── 小工具 ─────────────────────────

/** 字串雜湊（FNV-1a），用來產生 DUID、DHCPv6 位址、等價多路徑的選擇 */
function fnv(s) {
  let h = 0x811c9dc5;
  for (let n = 0; n < s.length; n++) { h ^= s.charCodeAt(n); h = Math.imul(h, 0x01000193) >>> 0; }
  return h >>> 0;
}
const hex2 = (n) => n.toString(16).padStart(2, '0').toUpperCase();
/** Windows 的 DUID-LLT：類型 1、硬體類型 1（乙太網路）、建立的時間、MAC */
export function duidOf(i) {
  const mac = (i.rt && i.rt.mac) || '00:00:00:00:00:00';
  const t = (0x2a000000 + (fnv(mac) % 0x01000000)) >>> 0;
  return ['00', '01', '00', '01', hex2(t >>> 24), hex2((t >>> 16) & 255), hex2((t >>> 8) & 255), hex2(t & 255), ...mac.split(':').map((x) => x.toUpperCase())].join('-');
}
/** Windows 的 IAID（每張網路卡一個 32 位元的識別碼） */
export const iaidOf = (i) => 100000000 + (fnv('iaid:' + ((i.rt && i.rt.mac) || '')) % 900000000);

// ───────────────────────── 主機的介面識別碼 ─────────────────────────

/**
 * 桌機、筆電與手機（NetworkManager 的 addr-gen-mode=stable-privacy、iOS）：介面識別碼不從 MAC 推導，
 * 用 RFC 7217 的穩定隱私識別碼 — 同一台設備在同一個前綴永遠一樣，換了前綴就完全不同，別人沒辦法靠後 64 位元跨網路追蹤這台設備。
 * 伺服器（netplan / systemd-networkd）與印表機、攝影機、IP 電話這些嵌入式設備照舊用 EUI-64
 */
const PRIVACY6 = new Set(['pc', 'laptop', 'laptop7', 'laptopold', 'laptop6e', 'phone']);
export const privacy6 = (d) => d.kind === 'host' && PRIVACY6.has(d.model);
const stableIid = (d, i, prefix) => hashIid(`${d.id}|${i.id}|${prefix.toString(16)}`);

/** RA 的前綴壽命（IOS 的預設：valid 30 天、preferred 7 天），每 200 秒一次的 RA 會把它重新填滿 */
export const RA_VALID = 2592000, RA_PREF = 604800, RA_INTERVAL = 200;
/** 暫時位址的壽命（Linux 的 temp_valid_lft / temp_prefered_lft）：7 天、1 天；到期前 5 秒先產生下一個 (regen_advance) */
export const TEMP_VALID = 604800, TEMP_PREF = 86400, TEMP_REGEN = 5;
/** 每個暫時位址的 preferred 壽命再扣掉一段隨機的時間（最多 10 分鐘，max_desync_factor），免得整個網段同時換位址 */
const tempPref = (key, n) => TEMP_PREF - Number(hashIid(`desync|${key}|${n}`) % 600n);

/**
 * 暫時位址 (RFC 8981，Linux 的 use_tempaddr=2)：每個 SLAAC 的前綴另外配一個隨機的位址，往外連線時優先用它。
 * preferred 大約 1 天：快到期時先產生下一個，舊的變成 deprecated（不再用來發起新的連線，已經連上的還能用），滿 7 天才消失。
 * 前綴不見了（網路線拔掉、RA 沒了）就整組清掉，回來之後是全新的位址
 */
function tempAddrs(state, devs) {
  const dyn = (state.dyn.tmp6 ||= {}), now = state.clock || 0, live = new Set();
  const make = (t) => ({ t, n: (state.dyn.tmp6n = (state.dyn.tmp6n || 0) + 1) });
  for (const d of devs) {
    if (!privacy6(d)) continue;
    for (const i of d.ifaces) {
      const v = i.rt.v6;
      if (!v) continue;
      v.temps = [];
      for (const a of v.addrs) {
        if (a.src !== 'slaac') continue;
        const pfx = net6(a.ip, 64), key = `${d.id}|${i.id}|${pfx.toString(16)}`;
        live.add(key);
        const list = dyn[key] || [];
        let last = list[list.length - 1];
        if (!last) list.push(last = make(now));
        // 時間一次跳過好幾天：中間每一天該產生的都補上
        while (now - last.t >= tempPref(key, last.n) - TEMP_REGEN) list.push(last = make(last.t + tempPref(key, last.n) - TEMP_REGEN));
        dyn[key] = list.filter((e) => now - e.t < TEMP_VALID);
        for (const e of dyn[key].slice().reverse()) {
          const pref = tempPref(key, e.n);
          v.temps.push({ ip: pfx | hashIid(`tmp|${key}|${e.n}`), bits: 64, src: 'slaac', tmp: true, since: e.t, pref, dep: now - e.t >= pref, ...(a.rogue ? { rogue: true } : {}) });
        }
      }
    }
  }
  for (const k of Object.keys(dyn)) if (!live.has(k)) delete dyn[k];
}
/** 來源位址選到 SLAAC 的那一個、同一個前綴又有還沒 deprecated 的暫時位址：改用暫時位址（RFC 6724 的規則 7） */
const preferTemp = (v, a) => (a.src === 'slaac' && (v.temps || []).find((t) => !t.dep && net6(t.ip, 64) === net6(a.ip, 64))) || a;
/** 這個介面全部的全域位址，照 ip addr 列出來的順序：暫時位址（新的在前）、SLAAC、其他 */
export const addrs6 = (v) => [...(v.temps || []), ...v.addrs];
/**
 * 位址還剩多少壽命（秒）：{ valid, pref }，手動設定的回傳 null（forever）。
 * SLAAC 的每收到一次 RA 就重新填滿；DHCPv6 的過了 T1（preferred 的一半）會續約；暫時位址不會延長，只會一路倒數到換下一個
 */
export function lft6(state, i, a) {
  const now = state.clock || 0, ra = now % RA_INTERVAL;
  if (a.tmp) { const age = now - a.since; return { valid: Math.min(TEMP_VALID - age, RA_VALID - ra), pref: Math.max(0, Math.min(a.pref - age, RA_PREF - ra)) }; }
  if (a.src === 'slaac') return { valid: RA_VALID - ra, pref: RA_PREF - ra };
  if (a.src === 'dhcp6') {
    const v = i.rt.v6, b = v && v.dhcp && v.dhcp.server ? ((state.dyn.lease6 || {})[v.dhcp.server] || {})[duidOf(i)] : null;
    const age = b ? (now - b.since) % (DHCP6_PREF / 2) : 0;
    return { valid: DHCP6_VALID - age, pref: DHCP6_PREF - age };
  }
  return null;
}

// ───────────────────────── IPv6 ACL ─────────────────────────

const HITS6 = new WeakMap();
/** 某條 IPv6 ACL 規則被命中的次數 */
export const hits6Of = (rule) => HITS6.get(rule) || 0;
/** clear ipv6 access-list：這一條規則的命中次數歸零 */
export function clearHits6(rule) { HITS6.delete(rule); }
/** IOS 的 IPv6 ACL 結尾有三條看不見的規則：允許鄰居探索，然後全部拒絕 */
export const ACL6_IMPLICIT = [
  { action: 'permit', proto: 'icmp', src: 'any', dst: 'any', icmp: 'nd-na', implicit: true },
  { action: 'permit', proto: 'icmp', src: 'any', dst: 'any', icmp: 'nd-ns', implicit: true },
  { action: 'deny', proto: 'ipv6', src: 'any', dst: 'any', implicit: true },
];
export const ICMP6_TYPES = ['echo-request', 'echo-reply', 'nd-ns', 'nd-na', 'router-solicitation', 'router-advertisement', 'packet-too-big', 'unreachable', 'no-route', 'no-admin', 'port-unreachable', 'time-exceeded', 'hop-limit'];
/** Destination Unreachable 的 code：no-route 0、no-admin 1（被擋掉）、port-unreachable 4 */
const UNREACH6_CODE = { 'no-route': 0, 'no-admin': 1, 'port-unreachable': 4 };
/** 一個 ICMPv6 封包符不符合 ACL 寫的類型（unreachable 是所有的 Destination Unreachable；hop-limit 是 Time Exceeded 的 code 0，這裡的 Time Exceeded 只有這一種） */
function icmp6TypeMatch(type, pkt) {
  if (type in UNREACH6_CODE) return pkt.icmp === 'unreachable' && !!pkt.err && pkt.err.code === UNREACH6_CODE[type];
  if (type === 'hop-limit') return pkt.icmp === 'time-exceeded';
  return pkt.icmp === type;
}
function addr6Match(spec, ip) {
  const s = String(spec || 'any').trim().toLowerCase();
  if (s === 'any') return true;
  if (s.startsWith('host ')) return parseIp6(s.slice(5)) === ip;
  const c = parseCidr6(s);
  return !!c && net6(ip, c.bits) === net6(c.ip, c.bits);
}
function acl6Match(r, pkt) {
  if (r.proto && r.proto !== 'ipv6' && r.proto !== pkt.proto) return false;
  if (!addr6Match(r.src, pkt.src) || !addr6Match(r.dst, pkt.dst)) return false;
  const l4 = pkt.proto === 'tcp' || pkt.proto === 'udp';
  if (r.port && (!l4 || !portSpecHit(r.port, pkt.dport))) return false;
  if (r.sport && (!l4 || !portSpecHit(r.sport, pkt.sport))) return false;
  if (r.icmp && (pkt.proto !== 'icmp' || !icmp6TypeMatch(r.icmp, pkt))) return false;
  return true;
}
export const acl6Line = (r) => `${r.action} ${r.proto || 'ipv6'} ${r.src}${portSpecText(r.sport)} ${r.dst}${portSpecText(r.port)}${r.icmp ? ' ' + r.icmp : ''}`;
/** 依序比對；回傳 null 代表放行，不然是 { rule, text }。套用了不存在的 ACL：IOS 當作全部放行 */
export function acl6Check(d, name, pkt, quiet) {
  const list = (d.acl6 || {})[name];
  if (!list) return null;
  for (const r of [...list.slice().sort((a, b) => a.seq - b.seq), ...ACL6_IMPLICIT]) {
    if (!acl6Match(r, pkt)) continue;
    if (!quiet && !r.implicit) HITS6.set(r, (HITS6.get(r) || 0) + 1);
    if (r.action === 'permit') return null;
    return { rule: r, text: r.implicit ? '沒有任何規則符合，最後隱含的 deny ipv6 any any' : `sequence ${r.seq}「${acl6Line(r)}」` };
  }
  return null;
}

// ───────────────────────── 位址與路由表 ─────────────────────────

/**
 * RA 沿著 path 反方向走回來（從送 RA 的那一台到收的人）：路上有交換器在 RA 進來的那個埠掛了 RA Guard 的 host 政策，就被丟掉
 */
function raGuarded(state, path) {
  for (const h of path) {
    const sw = state.devices[h.from];
    if (sw && sw.sw && h.fromPort && raBlocked(sw, h.fromPort)) return sw.name + ' 的 ' + h.fromPort;
  }
  return null;
}
/**
 * 這個介面收到的 RA：合法的路由器送的，加上冒牌的（主機上的 i.rogueRa，例如私接的家用路由器、攻擊工具）。
 * 主機會用每一個 RA 的前綴各產生一個 SLAAC 位址，預設閘道選 Router Preference 最高的（冒牌的通常設成 high）
 */
function raOf(state, d, i) {
  const cands = [];
  for (const e of l2Explore(state, d.id, i)) {
    const r = e.iface, rd = state.devices[e.dev];
    const guard = raGuarded(state, e.path);
    if (rd.routing && (rd.v6routing || rd.kind === 'internet' || rd.kind === 'firewall') && r.ra && r.rt.v6 && r.rt.v6.addrs.length) {
      const pfx = r.rt.v6.addrs.find((a) => a.bits === 64) || r.rt.v6.addrs[0];
      cands.push({ dev: rd.id, iface: r, M: !!r.raM, O: !!r.raO, A: !r.raNoAuto && !r.raNoPfx, ...(r.raNoPfx ? { noPfx: true } : {}), prefix: net6(pfx.ip, pfx.bits), bits: pfx.bits, ll: r.rt.v6.ll, prio: 'medium', guard, mtu: ip6Mtu(state, rd, r) });
    } else if (r.rogueRa && r.rt.v6 && r.rt.v6.ll != null) {
      const c = parseCidr6(r.rogueRa.prefix || '');
      if (c) cands.push({ dev: rd.id, iface: r, M: false, O: false, A: true, prefix: net6(c.ip, c.bits), bits: c.bits, ll: r.rt.v6.ll, prio: r.rogueRa.prio || 'high', rogue: true, guard });
    }
  }
  const ok = cands.filter((c) => !c.guard);
  if (!ok.length) return null;
  const rank = { high: 0, medium: 1, low: 2 };
  const best = ok.slice().sort((a, b) => rank[a.prio] - rank[b.prio])[0];
  return { ...best, all: ok, blocked: cands.filter((c) => c.guard) };
}

export function recompute6(state, logEvent = () => {}, computeEigrp6 = () => {}, computeRipng = () => {}) {
  const devs = Object.values(state.devices);
  // 1. 介面：link-local、手動位址
  for (const d of devs) {
    d.rt.routes6 = [];
    d.rt.gp = {}; // DHCPv6 PD 拿到的一般前綴 (general prefix)
    for (const i of d.ifaces) {
      const v = (i.rt.v6 = { ll: null, addrs: [], gw: null, note: '', router: null, dns: [], domain: '', ra: null, dhcp: null });
      if (d.kind === 'internet') {
        const c = i.line && i.line.v6 && parseCidr6(i.line.v6.link || '');
        if (c && i.rt.link) { v.ll = linkLocal(i.rt.mac); v.addrs.push({ ip: net6(c.ip, c.bits) | 1n, bits: c.bits, src: 'static' }); }
        continue;
      }
      const m = mode6(d, i);
      if (!i.rt.active || !i.rt.link || m === 'off') continue;
      const ll = parseIp6(i.ll6 || '');
      v.ll = ll != null && isLinkLocal(ll) ? ll : privacy6(d) ? LL_PREFIX | stableIid(d, i, LL_PREFIX) : linkLocal(i.rt.mac);
      if (m !== 'static') continue;
      const c = parseCidr6(i.ip6 || '');
      if (c && isLinkLocal(c.ip)) v.note = 'fe80:: 開頭的是 link-local 位址，不能當成全域位址；要手動指定 link-local 請用 ipv6 address fe80::1 link-local';
      else if (c && c.bits < 128) v.addrs.push({ ip: c.ip, bits: c.bits, src: 'static' });
      else if (c && c.bits === 128 && i.bind.t === 'loop') v.addrs.push({ ip: c.ip, bits: 128, src: 'static' });
      else if ((i.ip6 || '').trim()) v.note = 'IPv6 位址要寫成「位址/前綴長度」，例如 2001:db8:a::1/64';
      v.gw = parseIp6(i.gw6 || '');
    }
  }
  // 2. 自動取得：RA 的 A 旗標 → SLAAC；預設閘道永遠來自 RA（DHCPv6 不提供閘道）
  //    路由器的 WAN（ipv6 address autoconfig）先做；接著 DHCPv6 PD 與一般前綴的位址；主機最後做
  const autoconf = (hosts) => {
  for (const d of devs) {
    if ((d.kind === 'host') !== hosts) continue;
    for (const i of d.ifaces) {
      const v = i.rt.v6;
      if (mode6(d, i) !== 'auto' || v.ll == null) continue;
      const ra = raOf(state, d, i);
      if (!ra) { v.note = '沒有收到 Router Advertisement — 路由器要啟用 IPv6 路由，並在這個網段的介面上開啟 RA'; continue; }
      v.ra = { dev: ra.dev, M: ra.M, O: ra.O, A: ra.A, prefix: ra.prefix, bits: ra.bits, rogue: !!ra.rogue, prio: ra.prio, ...(ra.noPfx ? { noPfx: true } : {}), ...(ra.mtu ? { mtu: ra.mtu } : {}) }; // mtu：RA 的 MTU 選項（路由器那個介面的 ipv6 mtu）
      // 每一個收到的 RA 都產生一個 SLAAC 位址（同一張網卡同時有合法與冒牌的前綴）
      for (const x of ra.all) if (x.A && x.bits === 64 && !v.addrs.some((a) => net6(a.ip, 64) === x.prefix)) v.addrs.push({ ip: privacy6(d) ? x.prefix | stableIid(d, i, x.prefix) : eui64(x.prefix, i.rt.mac), bits: 64, src: 'slaac', ...(x.rogue ? { rogue: true } : {}) });
      // 路由器要寫 ipv6 address autoconfig default 才會把 RA 的路由器當成預設路由
      v.gw = hosts || i.v6default ? ra.ll : null;
      v.router = ra.dev;
      v.routers = ra.all.map((x) => ({ dev: x.dev, ll: fmtIp6(x.ll), prio: x.prio, rogue: !!x.rogue, mac: x.iface.rt.mac }));
      if (ra.blocked.length) v.raBlocked = ra.blocked.map((x) => ({ dev: x.dev, where: x.guard }));
    }
  }
  };
  autoconf(false);
  // DHCPv6 Prefix Delegation：WAN 介面向 ISP 要一整段前綴（例如 /56），存成一般前綴；LAN 介面再從裡面切出 /64
  const pdRoutes = [];
  for (const d of devs) {
    if (d.kind === 'host' || d.kind === 'internet') continue;
    for (const i of d.ifaces) {
      if (!i.pd6 || !i.rt.v6 || i.rt.v6.ll == null) continue;
      const isp = l2Explore(state, d.id, i).find((e) => state.devices[e.dev].kind === 'internet' && e.iface.line && e.iface.line.v6 && e.iface.line.v6.pd);
      if (!isp) { d.rt.gp[i.pd6] = { why: `${i.label} 送出 DHCPv6 Solicit（要求前綴委派），但這條鏈路上沒有提供 PD 的 ISP` }; continue; }
      const c = parseCidr6(isp.iface.line.v6.pd);
      d.rt.gp[i.pd6] = { prefix: net6(c.ip, c.bits), bits: c.bits, iface: i.id, isp: isp.dev, dns: isp.iface.line.v6.dns || [] };
      pdRoutes.push({ inet: state.devices[isp.dev], iface: isp.iface, net: net6(c.ip, c.bits), bits: c.bits, via: i.rt.v6.ll });
    }
  }
  // 用一般前綴寫的位址：ipv6 address HOME ::1:0:0:0:1/64 → 前綴 + 後面這一段
  for (const d of devs) {
    for (const i of d.ifaces) {
      const g = i.gp6, v = i.rt.v6;
      if (!g || !v || v.ll == null) continue;
      const p = d.rt.gp[g.name], sfx = parseCidr6(g.suffix || '');
      if (!sfx) { v.note = `ipv6 address ${g.name} 後面的位址寫錯了（例如 ::1:0:0:0:1/64）`; continue; }
      if (!p || p.prefix == null) { v.note = `一般前綴 ${g.name} 還沒有拿到${p && p.why ? '：' + p.why : '（WAN 介面要有 ipv6 dhcp client pd ' + g.name + '）'}`; continue; }
      v.addrs.push({ ip: p.prefix | (sfx.ip & ((1n << BigInt(128 - p.bits)) - 1n)), bits: sfx.bits, src: 'static', gp: g.name });
    }
  }
  autoconf(true);
  tempAddrs(state, devs);
  // 3. 直連與靜態路由（DHCPv6 的轉送要用到路由表，所以先算）
  const build = () => {
    for (const d of devs) {
      const r = (d.rt.routes6 = []);
      for (const i of d.ifaces) {
        const v = i.rt.v6;
        for (const a of v.addrs) if (a.src !== 'dhcp6') r.push({ net: net6(a.ip, a.bits), bits: a.bits, via: null, iface: i, type: 'C', ad: 0, metric: 0 });
        // RA 公告的前綴是「在這條鏈路上」(on-link)：A 旗標關掉、只有 DHCPv6 的 /128 位址時，同網段照樣直接送
        if (v.ra && !v.ra.noPfx && !r.some((x) => x.type === 'C' && x.iface === i && x.net === v.ra.prefix && x.bits === v.ra.bits)) r.push({ net: v.ra.prefix, bits: v.ra.bits, via: null, iface: i, type: 'C', ad: 0, metric: 0, onlink: true });
        if (v.gw != null && v.ll != null) r.push({ net: 0n, bits: 0, via: v.gw, iface: i, type: 'S', ad: 1, metric: 0, nd: v.ra != null });
      }
      for (const s of d.routes6 || []) {
        const c = parseCidr6(s.dst || ''), via = parseIp6(s.via || '');
        if (!c || via == null) continue;
        // 下一站可以是同網段的全域位址，也可以是 link-local（要指定出口介面，這裡用「哪個介面的鏈路上有它」來判斷）
        const i = d.ifaces.find((x) => x.rt.v6 && (isLinkLocal(via) ? l2Explore(state, d.id, x).some((e) => e.iface.rt.v6 && e.iface.rt.v6.ll === via)
          : x.rt.v6.addrs.some((a) => net6(via, a.bits) === net6(a.ip, a.bits) && via !== a.ip)));
        r.push({ net: net6(c.ip, c.bits), bits: c.bits, via, iface: i || null, type: 'S', ad: Math.max(1, +s.ad || 1), metric: 0, bad: i ? null : `下一站 ${fmtIp6(via)} 不在任何直連的 IPv6 網段上` });
      }
    }
  };
  build();
  for (const x of pdRoutes) x.inet.rt.routes6.push({ net: x.net, bits: x.bits, via: x.via, iface: x.iface, type: 'S', ad: 1, metric: 0, pd: true });
  // 4. OSPFv3，接著 EIGRP for IPv6
  computeOspf6(state);
  computeRipng(state);
  computeEigrp6(state, { log: (d, msg) => logEvent(state, d, 5, 'DUAL-5-NBRCHANGE', msg), logx: (d, sev, tag, msg) => logEvent(state, d, sev, tag, msg) });
  // RIPng 重分配 EIGRP 的路：EIGRP 算好之後，拿掉 RIPng 的路再算一次
  if (devs.some((d) => d.ripng && (d.ripng.redist || []).some((r) => r.src === 'eigrp'))) {
    for (const d of devs) if (d.rt.routes6) d.rt.routes6 = d.rt.routes6.filter((r) => r.type !== 'R');
    computeRipng(state);
  }
  // 5. DHCPv6：M 旗標 → 向 DHCPv6 要位址 (stateful)；只有 O 旗標 → 只要 DNS 這些「其他設定」(stateless)
  const leases = (state.dyn.lease6 ||= {});
  for (const d of devs) {
    for (const i of d.ifaces) {
      const v = i.rt.v6;
      // 主機是 Ubuntu 的 NetworkManager（ipv6.method auto）：DHCPv6 照 RA 的旗標啟動（nm-device.c 的 _dev_ipdhcp6_set_dhcp_level），
      // 收不到 RA 就不問 DHCPv6、只剩 link-local（Windows 才會收不到 RA 還自己試 stateful DHCPv6）
      if (!v.ra || !(v.ra.M || v.ra.O)) continue;
      const f = dhcp6Find(state, d, i);
      const stateful = v.ra.M;
      if (!f || f.why) {
        v.dhcp = { stateful, ok: false, why: f ? f.why : `RA 的 ${stateful ? 'M' : 'O'} 旗標要求使用 DHCPv6，但這個網段上沒有 DHCPv6 伺服器，也沒有設定轉送 (ipv6 dhcp relay)` };
        if (stateful && !v.addrs.length) v.note = '沒有全域位址：' + v.dhcp.why;
        continue;
      }
      const pool = f.pool;
      v.dns = (pool.dns || []).map(parseIp6).filter((x) => x != null);
      v.domain = pool.domain || '';
      v.dhcp = { stateful, ok: true, server: f.server.id, pool: f.name, relay: f.relay ? f.relay.id : null };
      if (!stateful) continue;
      const pc = parseCidr6(pool.prefix || '');
      const link = f.link.rt.v6.addrs.find((a) => pc && net6(a.ip, pc.bits) === net6(pc.ip, pc.bits));
      if (!pc) { v.dhcp.ok = false; v.dhcp.why = `位址池「${f.name}」沒有 address prefix，只能提供 DNS 這類資訊 (stateless)，發不出位址`; continue; }
      if (!link) { v.dhcp.ok = false; v.dhcp.why = `位址池「${f.name}」的前綴 ${fmtIp6(net6(pc.ip, pc.bits))}/${pc.bits} 和這個網段（${f.link.rt.v6.addrs.map((a) => fmtIp6(net6(a.ip, a.bits)) + '/' + a.bits).join('、') || '沒有全域位址'}）不符`; continue; }
      const duid = duidOf(i);
      const host = BigInt(fnv(duid + '|' + f.name)) << 32n | BigInt(fnv(f.name + '|' + duid));
      const ip = net6(pc.ip, pc.bits) | (host & ((1n << BigInt(128 - pc.bits)) - 1n));
      v.addrs.push({ ip, bits: 128, src: 'dhcp6' });
      const tbl = (leases[f.server.id] ||= {});
      const old = tbl[duid];
      tbl[duid] = { addr: fmtIp6(ip), pool: f.name, iaid: iaidOf(i), client: fmtIp6(v.ll), iface: f.relay ? null : f.siface.label, since: old && old.addr === fmtIp6(ip) ? old.since : state.clock };
    }
  }
  // 6. OSPFv3 路由的存在時間
  const since = (state.dyn.rtSince6 ||= {});
  for (const d of devs) {
    const old = since[d.id] || {}, now = {};
    for (const r of d.rt.routes6) {
      if (r.type !== 'O' && r.type !== 'E' && r.type !== 'R') continue;
      const k = r.net + '/' + r.bits + '|' + r.via;
      r.since = now[k] = old[k] ?? state.clock;
    }
    if (Object.keys(now).length) since[d.id] = now; else delete since[d.id];
  }
}

/** 用戶端的鏈路上誰會回應 DHCPv6（送到 ff02::1:2）：自己當伺服器的路由器介面，或轉送 (relay) 給別台 */
function dhcp6Find(state, client, ci) {
  for (const e of l2Explore(state, client.id, ci)) {
    const rd = state.devices[e.dev], ri = e.iface;
    if (!rd.routing || !rd.v6routing || !ri.rt.v6 || ri.rt.v6.ll == null || !(ri.dhcp6 || ri.relay6)) continue;
    // 進方向的 IPv6 ACL 也會看到 DHCPv6（UDP 546 → 547）
    if (ri.acl6In) {
      const x = acl6Check(rd, ri.acl6In, { proto: 'udp', src: ci.rt.v6.ll, dst: ALL_DHCP, sport: 546, dport: 547 }, true);
      if (x) return { why: `${rd.name} 的 ${ri.label} 進方向的 IPv6 ACL「${ri.acl6In}」擋掉了 DHCPv6（UDP 547）：${x.text}` };
    }
    if (ri.dhcp6) {
      const pool = (rd.dhcp6Pools || {})[ri.dhcp6];
      if (!pool) return { why: `${rd.name} 的 ${ri.label} 指定的 DHCPv6 位址池「${ri.dhcp6}」不存在` };
      return { server: rd, siface: ri, pool, name: ri.dhcp6, link: ri, relay: null };
    }
    const dst = parseIp6(ri.relay6);
    if (dst == null) return { why: `${rd.name} 的 ${ri.label}：DHCPv6 轉送的目的位址「${ri.relay6}」格式不正確` };
    // Relay-Forward 是一般的 UDP 547 單播，要真的走得到伺服器
    const r = transact6(state, rd.id, dst, { proto: 'udp', dport: 547, sport: 547, quiet: true });
    if (!r.ok) return { why: `${rd.name} 把 DHCPv6 轉送到 ${fmtIp6(dst)}，但送不到：${r.reason}` };
    const sd = state.devices[r.responder], si = r.rxIf;
    if (!si || !si.dhcp6) return { why: `${sd.name} 收到轉送過來的 DHCPv6，但收到的介面${si ? ' ' + si.label : ''}沒有設定 ipv6 dhcp server` };
    const pool = (sd.dhcp6Pools || {})[si.dhcp6];
    if (!pool) return { why: `${sd.name} 的 ${si.label} 指定的 DHCPv6 位址池「${si.dhcp6}」不存在` };
    return { server: sd, siface: si, pool, name: si.dhcp6, link: ri, relay: rd };
  }
  return null;
}

/** DHCPv6 的四個訊息（stateful）或兩個訊息（stateless），給終端機的 dhcpcd 與任務測試的紀錄用 */
export function dhcp6Trace(state, devId) {
  const d = state.devices[devId], log = [];
  const i = d.ifaces.find((x) => x.rt.v6 && x.rt.v6.ra && (x.rt.v6.ra.M || x.rt.v6.ra.O));
  if (!i) {
    const ra = d.ifaces.find((x) => x.rt.v6 && x.rt.v6.ra);
    const why = ra ? 'RA 的 M、O 旗標都沒有設：這個網段只用 SLAAC，不使用 DHCPv6' : '沒有收到 Router Advertisement，不知道要不要用 DHCPv6';
    log.push({ dev: d.id, kind: 'drop', text: why });
    return { ok: false, reason: why, log, hops: [] };
  }
  const v = i.rt.v6, sv = v.dhcp && v.dhcp.server ? state.devices[v.dhcp.server] : null;
  const relay = v.dhcp && v.dhcp.relay ? state.devices[v.dhcp.relay] : null;
  const via = relay ? `（經由 ${relay.name} 轉送）` : '';
  if (v.ra.M) {
    log.push({ dev: d.id, kind: 'tx', text: `Solicit：${fmtIp6(v.ll)} → ff02::1:2（找 DHCPv6 伺服器，DUID ${duidOf(i)}）` });
    if (!v.dhcp || !sv) { log.push({ dev: d.id, kind: 'drop', text: v.dhcp ? v.dhcp.why : '沒有回應' }); return { ok: false, reason: v.dhcp ? v.dhcp.why : '沒有回應', log, hops: [] }; }
    log.push({ dev: sv.id, kind: 'rx', text: `Advertise${via}：${sv.name} 的位址池「${v.dhcp.pool}」` });
    if (!v.dhcp.ok) { log.push({ dev: sv.id, kind: 'drop', text: v.dhcp.why }); return { ok: false, reason: v.dhcp.why, log, hops: [] }; }
    const a = v.addrs.find((x) => x.src === 'dhcp6');
    log.push({ dev: d.id, kind: 'tx', text: `Request：要 ${fmtIp6(a.ip)}` });
    log.push({ dev: sv.id, kind: 'ok', text: `Reply${via}：${fmtIp6(a.ip)}/128，DNS ${v.dns.map(fmtIp6).join('、') || '（沒有）'}。預設閘道不是 DHCPv6 給的，來自 RA：${fmtIp6(v.gw)}` });
  } else {
    log.push({ dev: d.id, kind: 'tx', text: `Information-Request：${fmtIp6(v.ll)} → ff02::1:2（位址用 SLAAC，只要 DNS 這些設定）` });
    if (!v.dhcp || !v.dhcp.ok || !sv) { const why = v.dhcp ? v.dhcp.why : '沒有回應'; log.push({ dev: d.id, kind: 'drop', text: why }); return { ok: false, reason: why, log, hops: [] }; }
    log.push({ dev: sv.id, kind: 'ok', text: `Reply${via}：DNS ${v.dns.map(fmtIp6).join('、') || '（位址池沒有設定 dns-server）'}${v.domain ? '，網域 ' + v.domain : ''}` });
  }
  return { ok: true, reason: '', log, hops: [] };
}

/** DHCPv6 伺服器的 binding（show ipv6 dhcp binding） */
export const dhcp6Bindings = (state, devId) => Object.entries((state.dyn.lease6 || {})[devId] || {}).map(([duid, b]) => ({ duid, ...b }));

// ───────────────────────── 轉送 ─────────────────────────

/** 最長相符，再比管理距離與 metric；等價的路依來源與目的位址雜湊（和 IPv4 的 CEF 一樣） */
export function lookup6(d, ip, src) {
  let best = null;
  const ties = [];
  for (const r of d.rt.routes6 || []) {
    if (r.bad || net6(ip, r.bits) !== r.net) continue;
    if (!best || r.bits > best.bits || (r.bits === best.bits && (r.ad < best.ad || (r.ad === best.ad && r.metric < best.metric)))) { best = r; ties.length = 0; ties.push(r); }
    else if (r.bits === best.bits && r.ad === best.ad && r.metric === best.metric && r.via !== best.via) ties.push(r);
  }
  if (ties.length > 1 && src != null) return ties[fnv(src.toString(16) + '>' + ip.toString(16)) % ties.length];
  return best;
}

/** 鄰居探索本身也要通過 ACL：對方進方向的 ACL 要讓 NS 進來，自己進方向的 ACL 要讓 NA 回來 */
export function ndBlocked(state, dev, ifc, tgt) {
  const td = state.devices[tgt.dev];
  const myAddr = ifc.rt.v6.ll, nh = tgt.iface.rt.v6.ll;
  const tell = (d, i, name, what, x) => `鄰居探索 (NDP) 失敗：${d.name} 的 ${i.label} 進方向的 IPv6 ACL「${name}」擋掉了 ${what}（${x.text}）。`
    + 'IPv6 ACL 結尾隱含的 permit icmp any any nd-ns / nd-na 排在隱含的 deny 之前；自己在最後寫了 deny ipv6 any any，就要在它前面明確允許 nd-ns 與 nd-na';
  if (td.routing && tgt.iface.acl6In) {
    const x = acl6Check(td, tgt.iface.acl6In, { proto: 'icmp', icmp: 'nd-ns', src: myAddr, dst: solicited(nh) }, true);
    if (x) return tell(td, tgt.iface, tgt.iface.acl6In, 'Neighbor Solicitation', x);
  }
  if (dev.routing && ifc.acl6In) {
    const x = acl6Check(dev, ifc.acl6In, { proto: 'icmp', icmp: 'nd-na', src: nh, dst: myAddr }, true);
    if (x) return tell(dev, ifc, ifc.acl6In, 'Neighbor Advertisement', x);
  }
  return '';
}

/** 封包到了目的地：有沒有服務在聽 */
function deliver6(state, dev, pkt, inIf, quiet) {
  // FortiGate 介面設了 ip6-allowaccess：裡面沒有 ping 就不回 ping6（沒有設過的介面照舊回應）
  if (pkt.proto === 'icmp' && !pkt.reply && dev.kind === 'firewall' && inIf && Array.isArray(inIf.access6) && !inIf.access6.includes('ping') && owns6(inIf, pkt.dst)) return `${dev.name} 的 ${inIf.label} 介面的 ip6-allowaccess 裡沒有 ping：不回應 IPv6 的 ping`;
  if (pkt.reply || pkt.proto === 'icmp') return '';
  const h = inetHost6(dev, pkt.dst);
  if (h) {
    if (hasPort(h.services, pkt.proto, pkt.dport)) return '';
    // 公開的 FTP 伺服器：EPSV 暫時開的埠
    if (h.ftp && pkt.proto === 'tcp' && (((state.dyn || {}).listen || {})[dev.id] || []).some((x) => x.port === pkt.dport && (state.clock || 0) < x.until)) return '';
    return `${h.name} 沒有在 ${pkt.proto.toUpperCase()}/${pkt.dport} 提供服務（連線被拒絕）`;
  }
  if (pkt.proto === 'udp' && pkt.dport === 547 && dev.ifaces.some((i) => i.dhcp6)) return '';
  if ((pkt.proto === 'udp' || pkt.proto === 'tcp') && pkt.dport === 53 && (dev.dnsZone || dev.dnsRecords || dev.dnsProxy)) return ''; // DNS 伺服器也用 IPv6 回答
  if (pkt.proto === 'tcp' && pkt.dport === 5201 && dev.kind === 'host') return '';
  if (hasPort(dev.services, pkt.proto, pkt.dport)) return '';
  if (pkt.proto === 'tcp' && dev.mgmt && (pkt.dport === 22 || pkt.dport === 23)) return mgmt6(dev, inIf, pkt, quiet);
  // FTP 的資料連線（EPSV 開的埠、EPRT 叫伺服器連回來的埠）：這個埠是暫時開的
  if (pkt.proto === 'tcp' && (((state.dyn || {}).listen || {})[dev.id] || []).some((x) => x.port === pkt.dport && (state.clock || 0) < x.until)) return '';
  return `${dev.name} 沒有在 ${pkt.proto.toUpperCase()}/${pkt.dport} 提供服務（連線被拒絕）`;
}

/**
 * 用 IPv6 連設備的管理介面（SSH / Telnet）。IPv4 的限制管不到 IPv6：IOS 的 line vty 要另外設 ipv6 access-class（access-class 只看 IPv4），
 * FortiGate 的介面要在 config ipv6 底下設 ip6-allowaccess（allowaccess 只管 IPv4）。回傳拒絕的原因，空字串是接受
 */
function mgmt6(dev, inIf, pkt, quiet) {
  const [k, name] = pkt.dport === 22 ? ['ssh', 'SSH'] : ['telnet', 'Telnet'], m = dev.mgmt;
  if (dev.kind === 'firewall') {
    if (!inIf) return '';
    const acc = Array.isArray(inIf.access6) ? inIf.access6 : [];
    return acc.includes(k) ? '' : `${dev.name} 的 ${inIf.label} 介面沒有開放 IPv6 的 ${name} 管理：IPv6 要在介面的 config ipv6 底下設 ip6-allowaccess（現在是${acc.length ? '「' + acc.join(' ') + '」' : '空的'}；IPv4 的 allowaccess 不管 IPv6）`;
  }
  if (!mgmtOn(dev, k)) return `${dev.name} 沒有開啟 ${name} 管理服務（連線被拒絕）`;
  const cisco = !dev.locked && (CATALOG[dev.model] || {}).vendor === 'Cisco' && ['router', 'mswitch', 'l3switch'].includes(dev.kind);
  if (k === 'ssh' && cisco && !(m.sshKey && m.sshKey.bits >= 768)) return `${dev.name} 的 SSH 沒有啟用（連線被拒絕）：${m.sshKey ? 'RSA 金鑰只有 ' + m.sshKey.bits + ' 位元，SSH 2 至少要 768' : '還沒有 RSA 金鑰。先設定 ip domain name，再 crypto key generate rsa modulus 2048'}`;
  if (m.acl6Vty) {
    const x = acl6Check(dev, m.acl6Vty, pkt, quiet);
    if (x) return `來源 ${fmtIp6(pkt.src)} 被 ${dev.name} 的 line vty 的 ipv6 access-class ${m.acl6Vty} in 拒絕了（${x.text}）`;
  }
  return '';
}

// ───────────────────────── IOS 的 ZBF 管 IPv6 ─────────────────────────
// IPv4 與 IPv6 用同一套 zone、zone-pair、policy-map：介面加進 zone 之後，兩種位址的流量都要有 zone-pair 才過得去。
// class-map 的 match protocol 兩種都比對（icmp 也比對 ICMPv6），match access-group name 只比對同一種的 ACL —— IPv6 的封包要用 ipv6 access-list 分類。
// inspect 記下的連線放在 state.dyn.zbf6[設備]（位址是字串：state.dyn 會被 JSON 複製），閒置的時間照 parameter-map type inspect 的預設值：
// TCP 建立之後 3600 秒（idle-time）、還在交握 30 秒（synwait-time）、FIN / RST 之後 1 秒（finwait-time）、UDP 30 秒、ICMP 10 秒。
// 鄰居探索（NS / NA / RS / RA）、DHCPv6、OSPFv3 這些給路由器自己的控制封包不經過這裡（照樣放行）
const ZBF6_TTL = { syn: 30, est: 3600, fin: 1, open: 30, udp: 30, icmp: 10 };
const zbf6Ttl = (e) => (e.proto === 'tcp' ? ZBF6_TTL[e.st] || 30 : ZBF6_TTL[e.proto] || 30);
/** 這台路由器還沒過期的 IPv6 inspect 連線（show policy-map type inspect zone-pair sessions 用），舊的在前面 */
export function zbf6Rows(state, dev) {
  const now = state.clock || 0;
  return (((state.dyn || {}).zbf6 || {})[dev.id] || []).filter((e) => now - e.t < zbf6Ttl(e));
}
/** 清掉這台路由器的 IPv6 inspect 連線（clear zone-pair inspect sessions） */
export function zbf6Clear(state, dev) { if (state.dyn && state.dyn.zbf6) delete state.dyn.zbf6[dev.id]; }
// ICMPv6 Echo 用識別碼當作「埠」：Echo Request 與 Echo Reply 的識別碼一樣
const zbf6Ports = (p) => (p.proto === 'icmp' ? [p.id || 0, p.id || 0] : [p.sport || 0, p.dport || 0]);
const zbf6Find = (list, proto, a, ap, b, bp) => list.find((e) => e.proto === proto
  && ((e.src === a && e.sport === ap && e.dst === b && e.dport === bp) || (e.src === b && e.sport === bp && e.dst === a && e.dport === ap)));
/** class-map 的 match access-group name：IPv6 的封包只比對 ipv6 access-list（同名的 IPv4 ACL 比對不到） */
const zbfAcl6 = (dev, quiet) => (name, p) => !!(dev.acl6 || {})[name] && acl6Check(dev, name, p, quiet) === null;
/**
 * ZBF 對這個 IPv6 封包的判斷（outIf 是 null：給路由器自己的，self zone）。回傳空字串是放行，不然是丟掉的原因（ZBF 丟掉不回 ICMPv6 錯誤）
 */
function zbf6(state, ctx, dev, inIf, outIf, pkt) {
  const now = state.clock || 0, lab = (i) => (i ? i.label : dev.name);
  const say = (text) => ctx.log.push({ dev: dev.id, kind: 'fwd', text });
  // 同一次往返裡、不留紀錄的（quiet）連線記在 ctx.zs
  const live = [...(ctx.zs || []).filter((e) => e.dev === dev.id), ...zbf6Rows(state, dev)];
  // ICMPv6 的錯誤訊息（Packet Too Big、Time Exceeded、Destination Unreachable）：裡面夾帶的原始封包屬於一條 inspect 的連線，就跟著放行
  if (pkt.err && pkt.err.orig) {
    const o = pkt.err.orig, op = o.proto === 'icmp6' ? 'icmp' : o.proto, [oa, ob] = zbf6Ports({ ...o, proto: op });
    const e = zbf6Find(live, op, o.src6, oa, o.dst6, ob);
    if (e) { say(`ZBF：這個 ICMPv6 錯誤訊息裡夾帶的封包屬於 zone-pair ${e.zp} inspect 的連線，跟著放行`); return ''; }
  }
  const a = fmtIp6(pkt.src), b = fmtIp6(pkt.dst), [ap, bp] = zbf6Ports(pkt);
  const e = pkt.err ? null : zbf6Find(live, pkt.proto, a, ap, b, bp);
  if (e) {
    if (e.q || !ctx.quiet) {
      e.t = now;
      if (pkt.proto === 'tcp') { if (pkt.rst || pkt.fin) e.st = 'fin'; else if (e.st === 'syn' && pkt.reply) e.st = 'est'; }
    }
    if (pkt.reply && !pkt.ack && !pkt.fin) say(`ZBF：zone-pair ${e.zp} 的 class ${e.zcls} inspect 記下了這條連線，回程自動放行`);
    return '';
  }
  const add = (zp, zcls) => {
    const rec = { proto: pkt.proto, src: a, sport: ap, dst: b, dport: bp, zp, zcls, st: pkt.proto === 'tcp' ? 'syn' : 'open', t0: now, t: now, inIf: lab(inIf), outIf: lab(outIf) };
    if (ctx.quiet) { (ctx.zs ||= []).push({ ...rec, dev: dev.id, q: true }); return; }
    const tbl = (((state.dyn ||= {}).zbf6 ||= {})[dev.id] = zbf6Rows(state, dev));
    tbl.push(rec);
    if (tbl.length > 200) tbl.shift();
  };
  // TFTP：伺服器從新的埠回來。送到 UDP 69 的要求是 match protocol tftp（inspect）的 class 記下的，才認得
  if (pkt.rel6 && pkt.rel6.tftp && !pkt.reply) {
    const c = live.find((x) => x.proto === 'udp' && x.src === b && x.sport === bp && x.dst === a && x.dport === 69);
    if (c && ((dev.zbf.cmaps[c.zcls] || {}).match || []).some((m) => m.t === 'protocol' && m.v === 'tftp')) {
      add(c.zp, c.zcls);
      say(`ZBF：zone-pair ${c.zp} 的 class ${c.zcls} 有 match protocol tftp（inspect）—— 路由器看過送到 UDP 69 的要求，替伺服器從新的埠（${ap}）回來的資料開了洞`);
      return '';
    }
  }
  const z = zbfCheck(dev, inIf, outIf, pkt, zbfAcl6(dev, ctx.quiet), ctx.quiet);
  if (!z.ok) {
    if (!z.pair) return z.reason + '。IPv6 也一樣：介面加進 zone 之後，IPv4 與 IPv6 都照 zone-pair 走';
    // class-map 只用 IPv4 的 ACL 分類：IPv6 的封包永遠比對不到
    const pm = (dev.zbf.pmaps[dev.zbf.pairs[z.pair].policy] || []);
    const v4 = pm.flatMap((c) => ((dev.zbf.cmaps[c.cls] || {}).match || []).filter((m) => m.t === 'acl' && !(dev.acl6 || {})[m.v] && aclRules(dev, m.v)).map((m) => [c.cls, m.v]));
    return z.reason + (z.cls === 'class-default' && v4.length ? `（class ${v4[0][0]} 的 match access-group name ${v4[0][1]} 是 IPv4 的 ACL，比對不到 IPv6 的封包：IPv6 要另外寫 ipv6 access-list，再用 match access-group name 加進 class-map）` : '');
  }
  if (!z.pair) return ''; // 同一個 zone、或兩邊都不在 zone 裡
  // inspect 只讓新連線的第一個封包建立紀錄：TCP 的 SYN、ICMPv6 的 Echo Request、UDP 的任何一個
  const first = pkt.proto === 'tcp' ? !pkt.reply && !pkt.ack : pkt.proto === 'icmp' ? pkt.icmp === 'echo-request' : !pkt.err;
  if (z.act === 'inspect') {
    if (!first) {
      const what = pkt.proto === 'tcp' ? (pkt.reply && !pkt.ack ? 'SYN-ACK' : '不是 SYN 的 TCP 封包') : pkt.err ? '不屬於任何連線的 ICMPv6 錯誤訊息' : '沒有對應 Echo Request 的 ICMPv6 封包';
      const zn = (i) => (i ? i.zone : 'self');
      return `${dev.name} 的 zone-pair ${z.pair}（${zn(inIf)} → ${zn(outIf)}）用 class ${z.cls} inspect，但是 inspect 的連線表裡沒有這條連線：${what}會被丟掉 —— 只有新連線的第一個封包能建立紀錄；記下的連線閒置太久也會被移除（TCP 3600 秒、UDP 30 秒、ICMP 10 秒）${pkt.reply ? '。去程如果是 pass（無狀態），回程要用 pass 放行；去程用 inspect 的話回程會自動放行' : ''}`;
    }
    add(z.pair, z.cls);
    say(`ZBF：zone-pair ${z.pair} 的 class ${z.cls} → inspect（記下連線，回程自動放行）`);
  } else if (first || (pkt.reply && !pkt.ack)) say(`ZBF：zone-pair ${z.pair} 的 class ${z.cls} → pass${pkt.reply ? '' : '（無狀態：回程要另外放行）'}`);
  return '';
}

const desc6 = (p) => (p.err ? `ICMPv6 ${ERR6[p.err.k].name}` : p.proto === 'icmp' ? `ICMPv6 ${p.reply ? 'Echo Reply' : 'Echo Request'}` : p.proto === 'tcp' ? (p.rst ? `TCP RST（來自埠 ${p.sport}）` : p.fin ? `TCP FIN, ACK${p.reply ? `（來自埠 ${p.sport}）` : ` → 埠 ${p.dport}`}` : p.reply ? `TCP SYN-ACK（來自埠 ${p.sport}${p.retx ? '，重送' : ''}）` : `TCP SYN → 埠 ${p.dport}${p.retx ? `（第 ${p.retx} 次重送）` : ''}`) : p.reply ? `UDP 回應（來自埠 ${p.sport}）` : `UDP → 埠 ${p.dport}`)
  + `　${fmtIp6(p.src)} → ${fmtIp6(p.dst)}`;

function forward6(state, ctx, startId, pkt) {
  let dev = state.devices[startId], inIf = null;
  // code：這次丟棄，路由器會回哪一種 ICMPv6 錯誤給來源（N 沒有路由、A 被 ACL 擋掉、H 問不到下一站的 MAC、T Hop Limit 用完、
  // P 封包比出口的 MTU 大 —— mtu 是那個出口的 MTU）；沒有給就是默默丟掉
  const drop = (reason, code, mtu) => {
    ctx.log.push({ dev: dev.id, kind: 'drop', text: reason });
    return { ok: false, dev: dev.id, reason, code, inIf, ...(mtu ? { mtu } : {}) };
  };
  if ((state.down || {})[dev.id]) return drop(`${dev.name} 已經關機`);
  const seen = new Map(); // 路由迴圈：這個封包從哪個介面進過哪一台（當時的 Hop Limit）
  let lastMac = null; // 上一站送出這個訊框的 MAC（Linux 主機的 ip6tables LOG 印的 MAC=）
  for (let n = 0; n < 64; n++) {
    let hlDead = false;
    // 路由迴圈：同一個封包第二次從同一個介面進同一台設備，之後就是一圈一圈重複到 Hop Limit 用完。中間那幾十圈不一站一站走：
    // 算出每一圈少多少，直接跳到最後一圈 —— 在哪一台歸零、誰回 Time Exceeded，和一圈一圈走的結果一樣
    if (inIf) {
      const key = [dev.id, inIf.id, pkt.proto, pkt.src, pkt.sport, pkt.dst, pkt.dport].join('|'), was = seen.get(key);
      if (was == null) seen.set(key, pkt.hl);
      else if (was > pkt.hl) {
        const lap = was - pkt.hl, laps = Math.floor((pkt.hl - 1) / lap);
        if (laps > 0) {
          ctx.log.push({ dev: dev.id, kind: 'info', text: `路由迴圈：封包又從 ${inIf.label} 回到 ${dev.name}（繞一圈 Hop Limit 少 ${lap}）。它會這樣一圈一圈繞到 Hop Limit 用完：中間的 ${laps} 圈不畫了，Hop Limit ${pkt.hl} → ${pkt.hl - laps * lap}` });
          pkt.hl -= laps * lap;
        }
      }
    }
    // 進方向的 ACL：給路由器自己的封包也會被檢查
    if (inIf && inIf.acl6In && dev.routing) {
      const x = acl6Check(dev, inIf.acl6In, pkt, ctx.quiet);
      if (x) return drop(`${dev.name} 的 ${inIf.label} 進方向的 IPv6 ACL「${inIf.acl6In}」拒絕了這個封包：${x.text}`, 'A');
    }
    if (isLocal6(dev, pkt.dst)) {
      // 給路由器自己的（self zone）：有指向 self 的 zone-pair 才檢查，和 IPv4 一樣
      if (inIf && dev.kind === 'router' && !pkt.reply && !pkt.toSock && zbfActive(dev)) {
        const why = zbf6(state, ctx, dev, inIf, null, pkt);
        if (why) return drop(why);
      }
      // Linux 主機：封包先過自己的 ip6tables（raw / mangle / nat 的 PREROUTING，再來 filter 的 INPUT）
      if (inIf && hasNf(dev)) {
        const v = nfHook(state, dev, 'in', pkt, { in: inIf.id, smac: lastMac, dmac: inIf.rt.mac, len6: len6(pkt), frame: dataFrame6(pkt, lastMac || '00:00:00:00:00:00', inIf.rt.mac), quiet: ctx.quiet });
        if (v && v.v === 'DROP') return drop(nfWhy(dev, v));
        if (v && v.v === 'REJECT') {
          if (pkt.reply || pkt.err || pkt.ack || pkt.fin || pkt.data || pkt.bulk || pkt.rst) return drop(nfWhy(dev, v));
          const reason = nfWhy(dev, v);
          ctx.log.push({ dev: dev.id, kind: 'drop', text: reason });
          return { ok: false, dev: dev.id, reason, inIf, rxIf: inIf, fwRej: v.x.with || 'icmp6-port-unreachable' };
        }
        if (v && v.nat && (v.nat.j === 'REDIRECT' || v.nat.j === 'DNAT') && v.nat.x.port != null) {
          ctx.log.push({ dev: dev.id, kind: 'nat', text: `${dev.name} 的 ip6tables（nat 表 ${v.nat.chain} 鏈的 ${v.nat.j}）：目的埠 ${pkt.dport} 換成 ${v.nat.x.port}` });
          pkt.dport = v.nat.x.port;
        }
      }
      return { ok: true, dev: dev.id, rxIf: inIf };
    }
    // NAT64：目的地在 NAT64 的前綴裡（例如 64:ff9b::/96），從啟用 nat64 的介面進來 → 交給 transact6 換成 IPv4
    if (inIf && !pkt.reply && dev.nat64 && dev.nat64.prefix) {
      const c = parseCidr6(dev.nat64.prefix);
      if (c && net6(pkt.dst, c.bits) === net6(c.ip, c.bits)) {
        if (inIf.nat64) return { ok: true, dev: dev.id, rxIf: inIf, nat64: true };
        if (!lookup6(dev, pkt.dst, pkt.src)) return drop(`${dev.name} 的 ${inIf.label} 沒有 nat64 enable：目的地在 NAT64 的前綴 ${dev.nat64.prefix} 裡，但這個介面進來的封包不會做 NAT64`);
      }
    }
    if (inIf) {
      if (!dev.routing) return drop(`${dev.name} 收到不是給自己的 IPv6 封包，它不是路由器所以直接丟棄`);
      if (!dev.v6routing && dev.kind !== 'internet' && dev.kind !== 'firewall') return drop(`${dev.name} 沒有啟用 IPv6 路由 (ipv6 unicast-routing)，不會轉送 IPv6 封包`);
      // Hop Limit 減到 0 就不轉送了。但「沒有路由」檢查得比它早（回的是 no route，traceroute 上那一台只出現一次），所以等查完路由才真的丟
      hlDead = --pkt.hl <= 0;
      if (!pkt.reply && !pkt.ack) ctx.l3.push({ dev: dev.id, ip6: inIf.rt.v6.addrs[0] ? inIf.rt.v6.addrs[0].ip : inIf.rt.v6.ll });
    }
    const r = lookup6(dev, pkt.dst, pkt.src);
    if (r && r.null0) return drop(`${dev.name} 往 ${fmtIp6(pkt.dst)} 的路是 EIGRP 彙總產生的 Null0（範圍裡沒有更明確的路）：封包被丟掉`);
    if (!r) {
      const any = dev.ifaces.some((i) => i.rt.v6 && i.rt.v6.addrs.length);
      const note = dev.ifaces.map((i) => i.rt.v6 && i.rt.v6.note).find(Boolean);
      if (dev.kind === 'host') return drop(any ? `${fmtIp6(pkt.dst)} 不在 ${dev.name} 的網段內，而且沒有 IPv6 預設閘道${note ? '（' + note + '）' : ''}` : `${dev.name} 沒有可用的 IPv6 位址${note ? '（' + note + '）' : ''}`, 'N');
      // 3fff::/20：traceroute 上那幾站骨幹路由器的位址（ispPath6）。它們不是真的設備，直接送給它們的封包沒有人回
      if (dev.kind === 'internet' && pkt.dst >> 108n === 0x3fff0n) return drop(`${fmtIp6(pkt.dst)} 是業者骨幹裡的路由器（traceroute 上看到的那幾站）：這個模擬裡它們只負責轉送，不回應直接送給它們的封包`);
      if (dev.kind === 'internet') return drop(`${fmtIp6(pkt.dst)} 不是 ISP 配給任何客戶的前綴：網際網路上沒有往它的路由（是不是用了以前的 ISP 或自己編的前綴？）`, 'N');
      const bad = (dev.rt.routes6 || []).find((x) => x.bad);
      return drop(`${dev.name} 的 IPv6 路由表裡沒有通往 ${fmtIp6(pkt.dst)} 的路由${bad ? '（' + bad.bad + '）' : ''}`, 'N');
    }
    if (hlDead) return drop('Hop Limit 歸零，封包被丟棄（可能有路由迴圈）', 'T');
    // Linux 主機自己送出的封包：查完路由之後過自己的 ip6tables（OUTPUT、POSTROUTING）。DROP：送的程式拿到 EPERM；REJECT：核心回 ICMPv6 錯誤（或 RST）給自己
    if (!inIf && hasNf(dev)) {
      const v = nfHook(state, dev, 'out', pkt, { out: r.iface ? r.iface.id : '', len6: len6(pkt), quiet: ctx.quiet });
      if (v && v.v !== 'ACCEPT') {
        const reason = nfWhy(dev, v);
        ctx.log.push({ dev: dev.id, kind: 'drop', text: reason });
        return { ok: false, dev: dev.id, reason, ...(v.v === 'DROP' ? { eperm: true } : { selfRej: v.x.with || 'icmp6-port-unreachable' }) };
      }
    }
    // 防火牆的政策：IPv6 要比對政策的 srcaddr6 / dstaddr6（回程封包由連線紀錄放行）
    if (inIf && dev.kind === 'firewall' && !pkt.reply && !pkt.ack) {
      // FTP 的資料連線：session helper 看得懂控制連線上的 EPSV / EPRT，照放行控制連線（TCP 21）的那一條政策開洞；
      // 主動模式是伺服器連回來（rev），方向和控制連線相反
      const v = pkt.rel6 ? (pkt.rel6.rev ? fw6Filter(dev, r.iface, inIf, { ...pkt, src: pkt.dst, dst: pkt.src, sport: pkt.dport, dport: pkt.rel6.tftp ? 69 : 21 }) : fw6Filter(dev, inIf, r.iface, { ...pkt, dport: 21 })) : fw6Filter(dev, inIf, r.iface, pkt);
      if (!v.ok) return drop(pkt.rel6 ? `${dev.name} 沒有放行這條 ${pkt.rel6.tftp ? 'TFTP 伺服器從新的埠回來的' : 'FTP '}資料連線：${v.reason}` : v.reason);
      ctx.log.push({ dev: dev.id, kind: 'info', text: pkt.rel6 && pkt.rel6.tftp ? `${dev.name} 的 TFTP session helper 看過送到 UDP 69 的要求，認得伺服器從新的埠（${pkt.sport}）回來的封包：跟著允許那個要求的政策 #${v.rule} 放行` : pkt.rel6 ? `${dev.name} 的 FTP session helper 看過控制連線上的 ${pkt.rel6.rev ? 'EPRT' : 'EPSV'}，認得這條資料連線（${fmtIp6(pkt.src)} 埠 ${pkt.sport} → 埠 ${pkt.dport}）：跟著允許控制連線的政策 #${v.rule} 放行` : `${dev.name} 的政策 #${v.rule} 允許這個 IPv6 連線` });
    }
    // IOS 的 Zone-Based Firewall 也管 IPv6：同一套 zone 與 zone-pair（路由器自己送出的不檢查，和 IPv4 一樣）
    if (inIf && dev.kind === 'router' && zbfActive(dev)) {
      const why = zbf6(state, ctx, dev, inIf, r.iface, pkt);
      if (why) return drop(why);
    }
    // 出方向的 ACL 只檢查轉送的封包（路由器自己送出的不檢查，和 IOS 一樣）
    if (inIf && r.iface.acl6Out && dev.routing) {
      const x = acl6Check(dev, r.iface.acl6Out, pkt, ctx.quiet);
      if (x) return drop(`${dev.name} 的 ${r.iface.label} 出方向的 IPv6 ACL「${r.iface.acl6Out}」拒絕了這個封包：${x.text}`, 'A');
    }
    // TCP 的 SYN / SYN-ACK 經過時，裡面的 MSS 會被 ipv6 tcp adjust-mss 改小（家用路由器自動照 WAN 的 MTU 調整）
    if (inIf && pkt.proto === 'tcp' && !pkt.ack && pkt.mss) {
      const c = mssClamp6Of(state, dev, inIf, r.iface);
      if (c < pkt.mss) {
        ctx.log.push({ dev: dev.id, kind: 'info', text: `${dev.name} 把 ${pkt.reply ? 'SYN-ACK' : 'SYN'} 裡的 MSS 從 ${pkt.mss} 改成 ${c}（${dev.kind === 'homerouter' ? 'WAN 的 MTU − 60，自動調整' : 'ipv6 tcp adjust-mss'}）：兩端之後送的區段就不會超過它` });
        pkt.mss = c;
      }
    }
    // MTU：IPv6 的路由器不會分段。比出口的 MTU 大的封包，自己送的由來源切成幾片（設了不可分段就送不出去）；轉送中的丟掉，回 ICMPv6 Packet Too Big
    {
      const m = ip6Mtu(state, dev, r.iface), len = len6(pkt);
      if (!inIf) {
        // 來源：出口的 MTU，加上之前收到 Packet Too Big 記下來的路徑 MTU（pmtuProbe：tracepath 的 IPV6_PMTUDISC_PROBE，不理會記下來的，每次從網卡的 MTU 重新量）
        const pm = Math.min(m, (pkt.pmtuProbe ? 0 : pmtuOf(state, ctx, dev, pkt.dst)) || Infinity), v6r = r.iface.rt.v6 && r.iface.rt.v6.ra;
        const what = (pm < m ? `往 ${fmtIp6(pkt.dst)} 的路徑 MTU` : `出口介面 ${r.iface.label} 的 MTU`) + ` ${pm}` + (pm === m && v6r && v6r.mtu === pm && !(+r.iface.mtu6) && pm < 1500 ? '（路由器的 RA 公告的）' : '');
        if (len > pm && pkt.bulk) pkt.len = pm; // 自己送的 TCP 資料：作業系統知道路徑 MTU，一開始就裝小一點
        else if (len > pm && pkt.df) {
          const reason = `封包 ${len} 位元組比${what} 還大，又指定了不可分段：${dev.name} 在本機就送不出去`;
          ctx.log.push({ dev: dev.id, kind: 'drop', text: reason });
          return { ok: false, dev: dev.id, reason, local: true, mtu: pm };
        } else if (len > pm) {
          pkt.frag = pm;
          ctx.log.push({ dev: dev.id, kind: 'info', text: `分段：${len} 位元組的封包超過${what}，${dev.name} 自己切成 ${fragCount6(len, pm)} 片送出（IPv6 只有來源可以分段，路上的路由器不會幫忙切）` });
        }
      } else {
        const piece = piece6(len, pkt.frag);
        if (piece > m) {
          return drop(`${dev.name} 要從 ${r.iface.label}（IPv6 MTU ${m}）送出 ${piece} 位元組的封包：IPv6 的路由器不會分段，只能丟掉，並回報 ICMPv6 Packet Too Big（MTU ${m}）`, 'P', m);
        }
      }
    }
    const nh = r.via ?? pkt.dst;
    // IPv6 從 Tunnel 出去：外面包一層 IPv4（GRE 是協定 47、6in4 是協定 41），經過只有 IPv4 的網路送到對面
    if (isTun(r.iface)) {
      const t = r.iface, rt = t.rt.tun, mode = tunMode(t);
      if (!t.rt.link || !rt || !rt.up) return drop(`${dev.name} 的 ${t.label} 是 line protocol down：${(rt && rt.why) || '沒有啟用'}`);
      if (mode === 'ipsec') return drop(`${dev.name} 的 ${t.label} 是 tunnel mode ipsec ipv4：這種 VTI 只載送 IPv4，IPv6 要用 GRE（tunnel mode gre ip）或 tunnel mode ipv6ip`);
      if (mode === 'mgre') return drop(`${dev.name} 的 ${t.label} 是 multipoint GRE：IPv6 要另外設定 ipv6 nhrp，這個模擬沒有`);
      const v6in4 = mode === 'ipv6ip', key = t.tun.key != null && t.tun.key !== '' ? +t.tun.key : null;
      ctx.log.push({ dev: dev.id, kind: 'vpn', text: `${v6in4 ? '6in4' : 'GRE'} 封裝：IPv6 封包從 ${t.label} 送出，外面包一層 IPv4 ${fmtIp(rt.src)} → ${fmtIp(rt.dst)}（IP 協定 ${v6in4 ? 41 : 47}）` });
      const ctx4 = { ct: {}, log: ctx.log, hops: ctx.hops, l3: [] };
      const o = forward(state, ctx4, dev.id, { proto: v6in4 ? 'ipv6ip' : 'gre', src: rt.src, dst: rt.dst, sport: 0, dport: 0, ttl: 255, reply: pkt.reply, outer: true, greKey: v6in4 ? null : key, len: piece6(len6(pkt), pkt.frag) + (v6in4 ? 20 : GRE_OVERHEAD), gre: { key, v6: true, inner: { proto: pkt.proto, src6: pkt.src.toString(16), dst6: pkt.dst.toString(16), reply: !!pkt.reply } } });
      if (!o.ok) return { ok: false, dev: o.dev, reason: o.reason };
      if (!o.gre) return drop(`${state.devices[o.dev].name} 收到封裝的 IPv6，但沒有交給任何 Tunnel 介面`);
      dev = state.devices[o.dev];
      inIf = o.gre;
      if (!inIf.rt.v6 || inIf.rt.v6.ll == null) return drop(`${dev.name} 的 ${inIf.label} 沒有啟用 IPv6（沒有 ipv6 address），解封裝出來的 IPv6 封包被丟掉`);
      ctx.log.push({ dev: dev.id, kind: 'vpn', text: `解封裝：還原出 IPv6 封包（從 ${inIf.label} 進來）` });
      continue;
    }
    const eps = l2Explore(state, dev.id, r.iface);
    if (eps.storm) return drop(`廣播風暴！${state.devices[eps.storm].name} 所在的網段形成了迴圈`);
    const tgt = eps.find((e) => owns6(e.iface, nh));
    if (!tgt) { ndFail(state, ctx, dev, r.iface, nh, eps, pkt); return drop(`鄰居探索 (NDP) 沒有回應：這個網段上找不到 ${fmtIp6(nh)}`, 'H'); }
    const nd = ndBlocked(state, dev, r.iface, tgt);
    if (nd) { ndFail(state, ctx, dev, r.iface, nh, eps, pkt); return drop(nd, 'H'); }
    // 鄰居快取裡沒有下一站的 MAC 就先問（NS / NA）；有的話直接用
    const tmac = ndResolve(state, ctx, dev, r.iface, nh, tgt, eps, pkt, !inIf);
    ctx.log.push({ dev: dev.id, kind: 'l2', text: (r.via != null ? `查路由 → 下一站 ${fmtIp6(nh)}${r.type === 'O' ? '（OSPFv3）' : r.type === 'E' ? '（EIGRP）' : r.type === 'R' ? '（RIPng）' : ''}：` : '') + [dev.name, ...tgt.path.map((h) => state.devices[h.to].name)].join(' → '),
      // 這一段第二層旅程上的訊框內容，給「封包檢視」用
      frame: { v6: true, smac: r.iface.rt.mac, dmac: tmac, tags: [...new Set(tgt.path.map((h) => h.tag).filter((t) => t != null))], src6: fmtIp6(pkt.src), dst6: fmtIp6(pkt.dst), hl: pkt.hl,
        proto: pkt.proto, sport: pkt.sport, dport: pkt.dport, reply: !!pkt.reply, id: pkt.id, wifi: tgt.path.some((h) => h.wifi), len: len6(pkt), ...(pkt.err ? { err: pkt.err } : {}),
        ...(pkt.ack ? { ack: true } : {}), ...(pkt.rst ? { rst: true } : {}), ...(pkt.fin ? { fin: true } : {}), ...(pkt.retx ? { retx: pkt.retx } : {}), ...(pkt.bulk ? { bulk: true } : {}), ...(pkt.mss && !pkt.ack ? { mss: pkt.mss } : {}), ...(pkt.frag && len6(pkt) > pkt.frag ? { frag: pkt.frag, pieces: fragCount6(len6(pkt), pkt.frag) } : {}) } });
    for (const h of tgt.path) ctx.hops.push({ ...h, reply: pkt.reply, proto: pkt.proto === 'icmp' ? 'icmp6' : pkt.proto, ...(pkt.proto === 'tcp' || pkt.proto === 'udp' ? { port: pkt.reply ? pkt.sport : pkt.dport } : {}), ...(pkt.err ? { err: pkt.err.type } : {}), ...(pkt.ack ? { ack: true } : {}), ...(pkt.rst ? { rst: true } : {}), ...(pkt.bulk ? { bulk: true } : {}) });
    if (!ctx.quiet) {
      // 線路上真的有訊框：沿路的交換器學到來源 MAC，介面的計數器、封包擷取、SPAN 都看得到
      learnPath(state, tgt.path, r.iface.rt.mac);
      // 來源切過的封包：線路上是好幾片（每一片都有自己的 Fragment 標頭）
      const fs = fragments6(dataFrame6(pkt, r.iface.rt.mac, tmac), pkt.frag);
      for (const h of tgt.path) for (const f of fs) onHop(state, h, f, null);
    }
    lastMac = r.iface.rt.mac;
    dev = state.devices[tgt.dev];
    inIf = tgt.iface;
  }
  return drop('封包繞了太多站仍未抵達（路由迴圈）');
}

/** 防火牆的 IPv6 政策：srcaddr6 / dstaddr6 是 all 或 IPv6 的網段；沒有寫的政策不比對 IPv6 */
function fw6Filter(dev, inIf, outIf, pkt) {
  const m6 = (spec, ip) => {
    const s = String(spec || '').trim().toLowerCase();
    if (!s) return false;
    if (s === 'all' || s === 'any') return true;
    return s.split(/[,\s]+/).some((x) => { const c = parseCidr6(x.includes('/') ? x : x + '/128'); return c && net6(ip, c.bits) === net6(c.ip, c.bits); });
  };
  const ifOk = (p) => polOn(dev, p.srcIf, inIf) && polOn(dev, p.dstIf, outIf);
  const list = dev.policies || [];
  for (let n = 0; n < list.length; n++) {
    const p = list[n];
    if (p.off || !ifOk(p)) continue;
    if (!m6(p.src6, pkt.src) || !m6(p.dst6, pkt.dst)) continue;
    if (!svcMatch(p.service, pkt)) continue;
    if (p.action === 'accept') return { ok: true, rule: n + 1 };
    return { ok: false, rule: n + 1, reason: `${dev.name} 的政策 #${n + 1}「${p.name || '未命名'}」拒絕了這個 IPv6 連線` };
  }
  const v4only = list.find((p) => !p.off && ifOk(p) && !String(p.src6 || '').trim());
  return { ok: false, reason: `${dev.name} 沒有符合的 IPv6 政策（${inIf.label} → ${outIf.label}），預設全部拒絕 (implicit deny)${v4only ? `：政策 #${list.indexOf(v4only) + 1}「${v4only.name || '未命名'}」只寫了 IPv4 的位址（srcaddr / dstaddr），IPv6 要另外設定 srcaddr6 / dstaddr6` : ''}` };
}

/** 這台設備往 dst 送封包時用哪個來源位址：出口介面上同網段的優先，其次是第一個全域位址 */
export const src6For = (dev, dst) => srcFor(dev, dst);
function srcFor(dev, dst) {
  const r = lookup6(dev, dst);
  if (r && r.iface) {
    const v = r.iface.rt.v6;
    const same = v.addrs.find((a) => net6(dst, a.bits) === net6(a.ip, a.bits));
    return preferTemp(v, same || v.addrs[0] || { ip: v.ll }).ip;
  }
  const any = dev.ifaces.find((i) => i.rt.v6 && i.rt.v6.addrs.length);
  return any ? preferTemp(any.rt.v6, any.rt.v6.addrs[0]).ip : 0n;
}

/** 路由器丟掉轉送中的封包時回的 ICMPv6 錯誤（RFC 4443）。k 是 forward6 給的代碼 */
export const ERR6 = {
  N: { type: 'unreach', code: 0, name: 'Destination Unreachable（code 0，no route to destination：我沒有往那裡的路由）' },
  A: { type: 'unreach', code: 1, name: 'Destination Unreachable（code 1，administratively prohibited：被 ACL 擋掉）' },
  H: { type: 'unreach', code: 3, name: 'Destination Unreachable（code 3，address unreachable：問不到這個位址的 MAC）' },
  U: { type: 'unreach', code: 4, name: 'Destination Unreachable（code 4，port unreachable：那個埠沒有程式在聽）' },
  T: { type: 'timex', code: 0, name: 'Time Exceeded（code 0，hop limit exceeded in transit）' },
  P: { type: 'toobig', code: 0, name: 'Packet Too Big（type 2：封包比下一段的 MTU 大，IPv6 的路由器不會分段）' },
  // ip6tables 的 REJECT 才會送的這兩種
  PF: { type: 'unreach', code: 5, name: 'Destination Unreachable（code 5，source address failed ingress/egress policy）' },
  RR: { type: 'unreach', code: 6, name: 'Destination Unreachable（code 6，reject route to destination）' },
};

// ───────────────────────── 路徑 MTU ─────────────────────────

/** 收到 Packet Too Big 記下來的路徑 MTU 多久之後忘掉（Linux 的 net.ipv6.route.mtu_expires、IOS 也是 10 分鐘） */
export const PMTU6_EXPIRES = 600;
/**
 * 這台設備往 dst 送封包時，之前學到的路徑 MTU（沒有就是 0）。
 * state.dyn.pmtu6[設備][目的位址] = { mtu, t: 學到的時間 }；ctx.pmtu 是這一趟裡剛學到的（引擎內部的檢查不寫進 state）
 */
function pmtuOf(state, ctx, dev, dst) {
  const k = fmtIp6(dst), own = ctx.pmtu && ctx.pmtu[dev.id + '|' + k];
  if (own) return own;
  const e = (((state.dyn && state.dyn.pmtu6) || {})[dev.id] || {})[k];
  return e && state.clock >= e.t && state.clock - e.t < PMTU6_EXPIRES ? e.mtu : 0;
}
function pmtuLearn(state, ctx, devId, dst, mtu) {
  const k = fmtIp6(dst);
  (ctx.pmtu ||= {})[devId + '|' + k] = mtu;
  if (ctx.quiet || !state.dyn) return;
  ((state.dyn.pmtu6 ||= {})[devId] ||= {})[k] = { mtu, t: state.clock };
}
/** 給指令用（show ipv6 mtu、ip -6 route show cache）：[{ dst, ip, mtu, age（學到多久了）, left（還有幾秒過期） }] */
export function pmtuRows(state, dev) {
  const tab = ((state.dyn && state.dyn.pmtu6) || {})[dev.id] || {}, now = state.clock;
  return Object.entries(tab).filter(([, e]) => now >= e.t && now - e.t < PMTU6_EXPIRES)
    .map(([dst, e]) => ({ dst, ip: parseIp6(dst), mtu: e.mtu, age: Math.floor(now - e.t), left: Math.max(1, Math.ceil(PMTU6_EXPIRES - (now - e.t))) }))
    .sort((a, b) => (a.ip < b.ip ? -1 : a.ip > b.ip ? 1 : 0));
}
/** clear ipv6 mtu / ip -6 route flush cache。回傳清掉幾筆 */
export function clearPmtu(state, dev) {
  const tab = state.dyn && state.dyn.pmtu6 && state.dyn.pmtu6[dev.id];
  if (!tab) return 0;
  const n = Object.keys(tab).length;
  delete state.dyn.pmtu6[dev.id];
  return n;
}
/** 每次重算都做：關機的設備忘掉全部，過期的項目清掉 */
export function pmtuMaintain(state) {
  const all = state.dyn && state.dyn.pmtu6;
  if (!all) return;
  const now = state.clock, down = state.down || {}, off = (state.rt && state.rt.off) || {};
  for (const id of Object.keys(all)) {
    if (!state.devices[id] || down[id] || off[id]) { delete all[id]; continue; }
    for (const [k, e] of Object.entries(all[id])) if (now < e.t || now - e.t >= PMTU6_EXPIRES) delete all[id][k];
    if (!Object.keys(all[id]).length) delete all[id];
  }
}

/**
 * 轉送中的封包被路由器丟掉：回一個 ICMPv6 錯誤給來源。這個錯誤訊息是真的封包 —— 照那台路由器自己的路由表送回去，
 * 路上的 ACL、鄰居探索照樣算，擷取得到；送不回去的話，來源就只看到逾時。
 * FortiGate 預設默默丟掉不回；來源自己送不出去的（沒有路由、問不到鄰居）是本機的錯誤，線路上沒有封包。
 * a.deep：錯誤訊息到這台設備之前已經走了幾站（業者骨幹深處的路由器、網際網路上的主機回的）。
 * 回傳 { code: 'N' | 'A' | 'H' | 'T' | 'P', from: 錯誤訊息的來源位址, dev, same: traceroute 的這一站就是它自己那一列, mtu（Packet Too Big）, rttl: 送到來源時還剩多少 Hop Limit } 或 null；
 * 送了但是沒有送到的話，ctx.errLost = { by: 回報的那一台, dev: 在哪裡被丟掉, reason }
 */
function icmpError6(state, ctx, fromId, req, a) {
  const fd = state.devices[a.dev], e = ERR6[a.code], inIf = a.inIf;
  delete ctx.errLost; delete ctx.errMuted;
  if (!e || !fd || a.dev === fromId || !inIf || !inIf.rt || !inIf.rt.v6) return null;
  // Packet Too Big（不回的話大的封包永遠過不去）與 Time Exceeded，每一種會轉送的設備都回；Port Unreachable 是目的地自己回的（防火牆對自己的位址默默丟掉）；
  // 其他的錯誤，防火牆預設不回
  if (!(fd.kind === 'router' || fd.kind === 'l3switch' || fd.kind === 'internet' || a.code === 'P' || a.code === 'T' || (a.code === 'U' && fd.kind !== 'firewall') || a.rej)) return null;
  // 介面上的 no ipv6 unreachables：不回 Destination Unreachable（type 1 的每一種 code）。Packet Too Big（type 2）與 Time Exceeded（type 3）是別的類型，照樣回 —— IPv6 的 PMTUD 不會因為它變成黑洞
  if (e.type === 'unreach' && inIf.unreach6 === false) {
    ctx.errMuted = `${fd.name} 的 ${inIf.label} 設了 no ipv6 unreachables：不回 ICMPv6 Destination Unreachable，${state.devices[fromId].name} 什麼都收不到，只能等到逾時`;
    ctx.log.push({ dev: fd.id, kind: 'info', text: ctx.errMuted });
    return null;
  }
  // 來源位址：封包進來的那個介面的全域位址（往來源的方向）；那個介面只有 link-local 的話，用這台設備別的全域位址
  const v = inIf.rt.v6, other = fd.ifaces.find((i) => i.rt && i.rt.v6 && i.rt.v6.addrs.length);
  // a.srcIp / a.name：業者骨幹裡的路由器（沒有自己的設備，由業者的閘道代送）
  const ip = a.srcIp ?? (a.code === 'U' ? req.dst : v.addrs[0] ? v.addrs[0].ip : other ? other.rt.v6.addrs[0].ip : v.ll); // Port Unreachable 是被探測的那個位址回的
  // 錯誤訊息裡帶著原本那個封包（到這一站時的樣子），來源靠它知道是哪一個連線出了問題
  // 整個錯誤訊息不超過 1280 個位元組（IPv6 最小的 MTU）：原本的封包放得下多少就放多少
  const whole = piece6(len6(req), req.frag);
  const orig = { src6: fmtIp6(req.src), dst6: fmtIp6(req.dst), proto: req.proto === 'icmp' ? 'icmp6' : req.proto, hl: Math.max(0, req.hl), id: req.id, seq: req.seq, sport: req.sport, dport: req.dport,
    len: Math.min(whole, 1232), ...(whole > 1232 ? { full: whole } : {}), ...(req.reply ? { reply: true } : {}), ...(req.ack ? { ack: true } : {}) };
  const pkt = { src: ip, dst: req.src, hl: 64 - (a.deep || 0), reply: true, proto: 'icmp', icmp: e.type === 'toobig' ? 'packet-too-big' : e.type === 'unreach' ? 'unreachable' : 'time-exceeded',
    err: { k: a.code, type: e.type, code: e.code, ...(a.code === 'P' ? { mtu: a.mtu } : {}), orig } };
  const same = a.code === 'N' && ctx.l3.length > 0 && ctx.l3[ctx.l3.length - 1].dev === fd.id;
  ctx.log.push({ dev: fd.id, kind: 'tx', text: '回給來源 ' + desc6(pkt) + (a.code === 'P' ? `（MTU ${a.mtu}）` : '') });
  const b = forward6(state, ctx, fd.id, pkt);
  if (!b.ok || b.dev !== fromId) {
    ctx.errLost = { by: fd.id, dev: b.dev, reason: b.ok ? `送到了 ${state.devices[b.dev].name}，不是原本送封包的那一台` : b.reason };
    return null;
  }
  ctx.log.push({ dev: fromId, kind: 'rx', text: `收到 ${fmtIp6(ip)}（${a.name || fd.name}）的 ICMPv6 錯誤訊息：${e.name}${a.code === 'P' ? `：下一段的 MTU 只有 ${a.mtu}` : ''}` });
  return { code: a.code, from: ip, dev: fd.id, same, rttl: pkt.hl, ...(a.code === 'P' ? { mtu: a.mtu } : {}), ...(a.isp ? { isp: true } : {}) };
}

/**
 * TCP 的資料區段（IPv6）：照 MSS 裝滿。IPv6 沒有 DF 位元 —— 每一個封包本來就不能在路上分段；
 * 路由器回報 Packet Too Big 就照它說的 MTU 改小再送（Path MTU Discovery），最多重試幾次。
 * o = { from: 送資料的設備, seg: 位址與埠 }；回傳 { ok, mss } 或 { ok: false, reason, dev }
 */
function bulkSend6(state, ctx, o, mss) {
  let len = mss + 60;
  const me = state.devices[o.from];
  for (let k = 0; k < 4; k++) {
    const seg = { proto: 'tcp', ...o.seg, hl: 64, ack: true, bulk: true, len };
    ctx.log.push({ dev: o.from, kind: 'tx', text: `送出資料：TCP 區段 ${len} 位元組（MSS ${len - 60}；IPv6 的封包在路上不能分段）` });
    const f = forward6(state, ctx, o.from, seg);
    if (f.ok) return { ok: true, mss: seg.len - 60 };
    if (f.code === 'P') {
      const u = icmpError6(state, ctx, o.from, seg, f), who = state.devices[f.dev].name;
      if (u && u.mtu < seg.len) {
        pmtuLearn(state, ctx, o.from, o.seg.dst, u.mtu);
        len = u.mtu;
        ctx.log.push({ dev: o.from, kind: 'info', text: `Path MTU Discovery：${me.name} 記下往 ${fmtIp6(o.seg.dst)} 的路徑 MTU 是 ${u.mtu}，改送 ${len} 位元組的區段再試一次` });
        continue;
      }
      const lost = ctx.errLost;
      return { ok: false, dev: (lost && lost.dev) || f.dev, reason: `PMTUD 黑洞：TCP 連線建立得起來，但 ${seg.len} 位元組的資料區段到了 ${who} 就過不去（下一段的 MTU 只有 ${f.mtu}，IPv6 的路由器又不會分段）。${who} 回報的 ICMPv6 Packet Too Big 送不回 ${me.name}${lost ? '：' + lost.reason : ''}。${me.name} 不知道要改小，一直重送一樣大的封包 —— ICMPv6 的 packet-too-big 一定要放行` };
    }
    return { ok: false, dev: f.dev, reason: '資料送不過去：' + f.reason };
  }
  return { ok: false, dev: o.from, reason: '資料一直送不過去（路徑上的 MTU 一再變小）' };
}

/**
 * 網際網路裡面的那幾站（IPv6；IPv4 的在 sim/transact.js 的 ispPath）：目的地是網際網路上的主機時，封包到了業者的閘道之後，
 * 還要在業者與上游的骨幹裡走幾站才到。骨幹路由器的位址用 3fff::/20（RFC 9637 保留給文件用的範圍，不會和關卡裡的 2001:db8:… 撞在一起），
 * 其中一站可能不回應 traceroute（null，畫面上是 * * *）。每個目的地的站數與位址是固定的（由目的位址算出來）。
 * 回傳 { edge: 業者閘道的位址（封包進來的那個介面）, hops: [位址 | null] }
 */
function ispPath6(net, dst, rxIf) {
  const s = fmtIp6(dst), h = fnv('isp6/' + s), n = 2 + (h % 4);
  const quiet = (h >>> 8) % (n + 1); // 哪一站不回應（等於 n 就是每一站都回應）
  const hops = Array.from({ length: n }, (_, k) => {
    const x = fnv(s + '/' + k);
    return k === quiet ? null : parseIp6(`3fff:${(1 + (x % 0xffe)).toString(16)}:${(1 + ((x >>> 12) % 0xfe)).toString(16)}::${(1 + ((x >>> 20) % 0xfe)).toString(16)}`);
  });
  const g = (i) => (i && i.rt && i.rt.v6 && i.rt.v6.addrs[0] ? i.rt.v6.addrs[0].ip : null);
  return { edge: g(rxIf) ?? g(net.ifaces.find((i) => g(i) != null)), hops };
}

/**
 * IPv6 的一次往返：dst 是 BigInt。spec.proto 預設 ICMPv6 Echo；'tcp' / 'udp' 要給 dport；spec.src 指定來源位址（IOS 的 ping … source）。
 * 回傳 { ok, reason, failDev, failCode, unr（收到的 ICMPv6 錯誤）, log, hops, l3, responder, rxIf, phase, srcIp（這台選的來源位址） }
 */
let seq6 = 0;
/** TFTP 的要求到了伺服器之後（和 sim/transact.js 的 tftpRun 一樣）：伺服器從新的埠送第一個封包，用戶端再回到那個新的埠 */
function tftpRun6(state, ctx, { spec, req, target, fromId, rxIf }) {
  const src = state.devices[fromId], q = req.data && req.data.kind === 'tftp' ? req.data : null;
  const plan = tftpPlan(state, target, `${fmtIp6(req.src)}.${req.sport}`, q, spec.tftp ? spec.tftp(target) : null), Y = plan.port;
  const c2 = { ...ctx, hops: [], l3: [], rttl: undefined };
  const fin = (r) => { ctx.hops.push(...c2.hops.map((h) => ({ ...h, reply: !h.reply, ...(h.port === req.sport ? { port: Y } : {}) }))); return { responder: target.id, rxIf, sport: req.sport, tftp: { port: Y, op: plan.first.data.op }, ...r }; };
  const mk = (p) => ({ proto: 'udp', data: p.data, len: 48 + p.pay, toSock: true, rel6: { tftp: true, rev: true } });
  const one = { ...mk(plan.first), src: req.dst, dst: req.src, sport: Y, dport: req.sport, hl: 64 - (ctx.isp ? ctx.isp.hops.length + 1 : 0), reply: false };
  ctx.log.push({ dev: target.id, kind: 'rx', text: `收到 TFTP 的要求。${target.name} 替這次傳輸另外開一個新的埠 ${Y}（不是從 69 回），送出 ${tftpText(plan.first.data)} 到 [${fmtIp6(one.dst)}]:${one.dport}` });
  const a = forward6(state, c2, target.id, one);
  if (!a.ok || a.dev !== fromId) {
    return fin({ ok: false, delivered: true, phase: 'data', failDev: a.dev, reason: `要求到了 ${target.name} 的 UDP 69，但是它從新的埠 ${Y} 送回來的封包到不了 ${src.name}：${a.ok ? `被送到 ${state.devices[a.dev].name}` : a.reason}` });
  }
  if (plan.nak) {
    ctx.log.push({ dev: fromId, kind: 'info', text: `收到 ${tftpText(plan.first.data)}` });
    return fin({ ok: true, nak: plan.nak });
  }
  const two = { ...mk(plan.second), src: one.dst, dst: one.src, sport: one.dport, dport: Y, hl: 64, reply: true };
  ctx.log.push({ dev: fromId, kind: 'tx', text: `收到 ${tftpText(plan.first.data)}，送出 ${tftpText(plan.second.data)} 到 [${fmtIp6(two.dst)}]:${Y}（伺服器的新埠）` });
  const b = forward6(state, c2, fromId, two);
  if (!b.ok || b.dev !== target.id) {
    if (plan.whole) { ctx.log.push({ dev: fromId, kind: 'ok', text: '檔案只有一塊：用戶端已經收完了，最後的確認沒有送到，只有伺服器不知道' }); return fin({ ok: true }); }
    return fin({ ok: false, delivered: true, mid: true, phase: 'data', failDev: b.dev, reason: `${target.name} 收下要求之後改用新的埠 ${Y}，${src.name} 送往那個埠的${plan.put ? '資料' : '確認'}到不了：${b.ok ? `被送到 ${state.devices[b.dev].name}` : b.reason}` });
  }
  ctx.log.push({ dev: target.id, kind: 'ok', text: `${target.name} 收到${plan.put ? '第一塊資料' : '確認'}：TFTP 的傳輸走得通（用戶端的埠 ${two.sport} ↔ 伺服器的新埠 ${Y}）` });
  return fin({ ok: true });
}

export function transact6(state, fromId, dst, spec = {}) {
  const ctx = { log: [], hops: [], l3: [], quiet: !!spec.quiet };
  const src = state.devices[fromId];
  const proto = spec.proto || 'icmp';
  let from = null;
  // learned：這一趟有人（來源或回應方）收到 Packet Too Big、記下了新的路徑 MTU —— 下一個封包的結果會不一樣
  const done = (r) => ({ ...(ctx.sport ? { sport: ctx.sport } : {}), ...r, srcIp: from, log: ctx.log, hops: ctx.hops, l3: ctx.l3, ...(ctx.pmtu ? { learned: true } : {}), ...(ctx.isp ? { isp: ctx.isp } : {}) });
  if (isLocal6(src, dst)) {
    ctx.log.push({ dev: fromId, kind: 'ok', text: `${fmtIp6(dst)} 就是自己，本機迴路成功` });
    return done({ ok: true, responder: fromId });
  }
  from = spec.src ?? srcFor(src, dst);
  // 每一條連線（每一次 UDP 的要求）換一個暫時埠，和 IPv4 一樣（Linux 的 32768–60999）：同時開著的控制連線與資料連線、前後兩次 ssh 不會是同一個埠
  const sport = spec.sport || (proto === 'icmp' ? 0 : ephPort(src, 1000 + (seq6++ % 20000)));
  if (proto === 'tcp') ctx.sport = sport;
  // ICMPv6 Echo 的識別碼（同一個 ping 的每個封包都一樣）與序號
  const echo = proto === 'icmp' ? { id: 1 + (fnv('echo|' + fromId) % 65000), seq: spec.seq || 1 } : {};
  // spec.size：整個 IPv6 封包的大小（ping -s 的資料 + 48）；spec.df：不讓來源分段（ping -M do）；spec.pmtuProbe：不准分段，而且不理會之前記下來的路徑 MTU（tracepath）
  const size = proto !== 'tcp' && +spec.size > 0 ? Math.max(48, +spec.size) : 0;
  const myIf = (lookup6(src, dst, from) || {}).iface || null;
  const req = { src: from, dst, hl: spec.hl || 64, reply: false, proto, sport, dport: spec.dport || 0, icmp: proto === 'icmp' ? 'echo-request' : undefined, ...echo,
    ...(size ? { len: size } : {}), ...(spec.df ? { df: true } : {}), ...(spec.pmtuProbe ? { pmtuProbe: true } : {}), ...(proto === 'tcp' ? { mss: ip6Mtu(state, src, myIf) - 60 } : {}), ...(spec.retx && proto === 'tcp' ? { retx: +spec.retx } : {}),
    ...(proto === 'udp' && spec.data ? { data: spec.data } : {}), // UDP 的內容（TFTP 的 Read / Write Request）：擷取看得到
    ...(spec.rel6 ? { rel6: spec.rel6 } : {}) }; // FTP 的資料連線（控制連線上講好的埠）：FortiGate 的 session helper 認得
  ctx.log.push({ dev: fromId, kind: 'tx', text: (req.retx ? `等了 ${SYN_RTO[req.retx - 1] || 64} 秒沒有回答，重送 ` : '送出 ') + desc6(req) + (size ? `（${size} 位元組）` : '') });
  const a = forward6(state, ctx, fromId, req);
  // 比自己的 MTU（或記下來的路徑 MTU）大，又不准分段：在本機就送不出去
  if (!a.ok && a.local) return done({ ok: false, reason: a.reason, failDev: fromId, phase: 'request', dfLocal: a.mtu });
  // 自己的 ip6tables 擋下了要送出去的封包：DROP 是 EPERM；REJECT 是核心回給自己的 ICMPv6 錯誤或 RST
  if (!a.ok && a.eperm) return done({ ok: false, reason: a.reason, failDev: fromId, phase: 'request', eperm: true });
  if (!a.ok && a.selfRej) return done(selfReject(a, from, fromId));
  // 對方的 ip6tables 用 REJECT 拒絕：回 ICMPv6 Destination Unreachable（照 --reject-with）或 TCP RST
  if (!a.ok && a.fwRej) {
    const res = { ok: false, reason: a.reason, failDev: a.dev, phase: 'request', responder: a.dev, rxIf: a.rxIf, fwRej: a.fwRej };
    if (a.fwRej === 'tcp-reset' && proto === 'tcp') {
      const rst = { src: dst, dst: from, hl: 64, reply: true, rst: true, proto, sport: req.dport, dport: sport };
      ctx.log.push({ dev: a.dev, kind: 'rx', text: `REJECT --reject-with tcp-reset：${state.devices[a.dev].name} 的核心回覆 ${desc6(rst)}` });
      const b = forward6(state, ctx, a.dev, rst);
      if (b.ok && b.dev === fromId) { res.rst = true; res.rhl = rst.hl; }
      else { res.phase = 'reply'; res.failDev = b.dev; res.rstLost = true; res.reason += `。它回的 RST 沒有回到 ${src.name}：${b.ok ? `被送到 ${state.devices[b.dev].name}` : b.reason}`; }
      return done(res);
    }
    const code = REJECT_CODE[a.fwRej] || 'U';
    const unr = icmpError6(state, ctx, fromId, req, { dev: a.dev, code, inIf: a.rxIf, srcIp: dst, rej: true });
    if (unr) { res.unr = unr; if (code === 'U' && proto === 'udp') res.closed = true; }
    else if (ctx.errLost) res.reason += `；它回的 ICMPv6 錯誤訊息送不回來（${ctx.errLost.reason}）`;
    return done(res);
  }
  if (!a.ok) {
    const unr = icmpError6(state, ctx, fromId, req, a);
    let reason = a.reason;
    if (unr && unr.code === 'P') {
      // 收到 Packet Too Big：記下這條路徑的 MTU，之後送往那裡的封包自己先切小（或照它裝 TCP 的區段）
      pmtuLearn(state, ctx, fromId, dst, unr.mtu);
      ctx.log.push({ dev: fromId, kind: 'info', text: `${src.name} 記下往 ${fmtIp6(dst)} 的路徑 MTU 是 ${unr.mtu}（${PMTU6_EXPIRES / 60} 分鐘內有效）：下一個封包它會自己先切小` });
    } else if (a.code === 'P' && ctx.errLost) reason += `；它回報的 ICMPv6 Packet Too Big 也送不回來（${ctx.errLost.reason}）`;
    else if (ctx.errMuted) reason += '。' + ctx.errMuted;
    // ttlx：Hop Limit 在路上用完（traceroute 的探測封包就是要這樣；有沒有收到 Time Exceeded 看 unr）
    return done({ ok: false, reason, failDev: a.dev, failCode: a.code, phase: 'request', ...(unr ? { unr } : {}), ...(a.code === 'T' ? { ttlx: true } : {}), ...(ctx.errMuted ? { muted: true } : {}) });
  }
  if (a.nat64 && spec.keep) {
    const reason = `${state.devices[a.dev].name} 會把這個連線做 NAT64，但這個模擬的 NAT64 只做一次往返的連線：ssh、scp、sftp、ftp 這種一直開著的連線不能經過 NAT64（用 IPv4 連，或連目的地自己的 IPv6 位址）`;
    ctx.log.push({ dev: a.dev, kind: 'drop', text: reason });
    return done({ ok: false, reason, failDev: a.dev, phase: 'request', nat64keep: true });
  }
  if (a.nat64) return done(nat64Trip(state, ctx, state.devices[a.dev], req, sport, from, fromId));
  const target = state.devices[a.dev];
  // 目的地在網際網路上（不是業者的閘道自己）：到了業者的閘道之後，骨幹裡還有幾站。Hop Limit 不夠走完的話，停在其中一站
  if (target.kind === 'internet' && !target.ifaces.some((i) => owns6(i, dst))) {
    ctx.isp = ispPath6(target, dst, a.rxIf);
    const list = [ctx.isp.edge, ...ctx.isp.hops].filter((x, k) => k > 0 || x != null);
    if (req.hl <= list.length) {
      const at = list[req.hl - 1], edge = req.hl === 1 && ctx.isp.edge != null;
      const res = { ok: false, failDev: a.dev, failCode: 'T', phase: 'request', ttlx: true, ispHop: true, ispIdx: req.hl - 1 };
      let reason = `Hop Limit 用完了：封包停在${edge ? `業者的閘道（${target.name}）` : '業者骨幹裡的一台路由器'}，還沒到 ${fmtIp6(dst)}`;
      if (at == null) reason += '。這一站不回應 traceroute（骨幹的路由器常常不回 ICMPv6 Time Exceeded，不代表不通）';
      ctx.log.push({ dev: a.dev, kind: 'drop', text: reason });
      if (at != null) {
        const unr = icmpError6(state, ctx, fromId, { ...req, hl: 1 }, { dev: a.dev, code: 'T', inIf: a.rxIf, srcIp: at, isp: true, deep: req.hl - (ctx.isp.edge != null ? 1 : 0), ...(edge ? {} : { name: '業者骨幹裡的路由器' }) });
        if (unr) res.unr = unr;
        else if (ctx.errLost) reason += `；它回報的 ICMPv6 Time Exceeded 送不回來（${ctx.errLost.reason}）`;
      }
      return done({ ...res, reason });
    }
  }
  const refuse = deliver6(state, target, req, a.rxIf, ctx.quiet);
  // 只限制了 IPv4 的管理來源（access-class / trusted hosts）：IPv6 的連線不受它限制
  if (!refuse && proto === 'tcp' && target.mgmt && target.kind !== 'firewall' && (req.dport === 22 || req.dport === 23) && vtyLimited(target) && !target.mgmt.acl6Vty) {
    ctx.log.push({ dev: a.dev, kind: 'info', text: `${target.name} 的 line vty 只有 access-class（IPv4）：它不管 IPv6 的連線，所以 ${fmtIp6(from)} 連得進來。要限制 IPv6 的來源，line vty 底下還要設 ipv6 access-class <IPv6 ACL> in` });
  }
  if (refuse) {
    ctx.log.push({ dev: a.dev, kind: 'drop', text: refuse });
    // closed：到了目的地，那個埠沒有程式在聽。TCP 是對方回 RST（rst：它真的回到來源了）；UDP 是對方回 ICMPv6 Port Unreachable（traceroute 靠它知道到了）。防火牆對自己的位址默默丟掉
    const unr = proto === 'udp' ? icmpError6(state, ctx, fromId, req, { dev: a.dev, code: 'U', inIf: a.rxIf, ...(ctx.isp ? { deep: ctx.isp.hops.length + 1 } : {}) }) : null;
    const res = { ok: false, reason: refuse + (proto === 'udp' && ctx.errMuted ? '。' + ctx.errMuted : ''), failDev: a.dev, phase: 'request', responder: a.dev, rxIf: a.rxIf, ...(target.kind !== 'firewall' ? { closed: true } : {}), ...(unr ? { unr } : {}), ...(proto === 'udp' && ctx.errMuted ? { muted: true } : {}) };
    if (proto === 'tcp' && res.closed) {
      // RST 是真的封包：對方的核心回 RST, ACK，沿著回程的路走回來（路上的 ACL、鄰居探索照樣算）。回得來，用戶端才知道被拒絕；回不來就只能等到逾時
      const rst = { src: dst, dst: from, hl: 64 - (ctx.isp ? ctx.isp.hops.length + 1 : 0), reply: true, rst: true, proto, sport: req.dport, dport: sport };
      ctx.log.push({ dev: a.dev, kind: 'rx', text: `那個埠不接受連線，回覆 ${desc6(rst)}：重設這條連線` });
      const b = forward6(state, ctx, a.dev, rst);
      if (b.ok && b.dev === fromId) {
        res.rst = true;
        res.rhl = rst.hl;
        ctx.log.push({ dev: fromId, kind: 'drop', text: `收到 ${fmtIp6(dst)} 的 RST：連線被拒絕 (Connection refused)。封包到得了那一台，只是那個埠不接受連線` });
      } else {
        const lost = b.ok ? `被送到 ${state.devices[b.dev].name}，不是 ${src.name}` : b.reason;
        if (b.ok) ctx.log.push({ dev: b.dev, kind: 'drop', text: `RST ${lost}` });
        delete res.closed;
        Object.assign(res, { phase: 'reply', failDev: b.dev, rstLost: true, reason: `${refuse.replace(/（連線被拒絕）$/, '')}，它回了 RST，但是 RST 沒有回到 ${src.name}：${lost}。${src.name} 什麼都沒收到，只能等到逾時` });
      }
    }
    return done(res);
  }
  if (proto === 'udp' && req.dport === 69) return done(tftpRun6(state, ctx, { spec, req, target, fromId, rxIf: a.rxIf }));
  // 回應方從哪個介面回（Echo reply 和請求一樣大；SYN-ACK 帶著自己的 MSS）
  const peerIf = (lookup6(target, from, dst) || {}).iface || a.rxIf || null;
  const rep = { src: dst, dst: from, hl: 64, reply: true, proto, sport: req.dport, dport: sport, icmp: proto === 'icmp' ? 'echo-reply' : undefined, ...echo,
    ...(size ? { len: size } : {}), ...(proto === 'tcp' ? { mss: ip6Mtu(state, target, peerIf) - 60 } : {}), ...(spec.retxBack && proto === 'tcp' ? { retx: true } : {}) };
  ctx.log.push({ dev: a.dev, kind: 'rx', text: '收到，回覆 ' + desc6(rep) });
  const b = forward6(state, ctx, a.dev, rep);
  if (!b.ok) {
    // 回程的封包太大：Packet Too Big 是回給「回應的那一台」，它記下路徑 MTU 之後，下一個回應才會切小；這一個就掉了
    let more = '';
    if (b.code === 'P') {
      const u = icmpError6(state, ctx, a.dev, rep, b);
      if (u) {
        pmtuLearn(state, ctx, a.dev, from, u.mtu);
        more = `。${target.name} 收到了 Packet Too Big，記下回程的路徑 MTU 是 ${u.mtu}：下一個回應它會自己先切小`;
        ctx.log.push({ dev: a.dev, kind: 'info', text: `${target.name} 記下往 ${fmtIp6(from)} 的路徑 MTU 是 ${u.mtu}` });
      }
    }
    return done({ ok: false, reason: '回程失敗：' + b.reason + more, failDev: b.dev, phase: 'reply', responder: a.dev, rxIf: a.rxIf });
  }
  if (proto !== 'tcp') {
    ctx.log.push({ dev: fromId, kind: 'ok', text: '收到回應，連線成功' });
    return done({ ok: true, responder: a.dev, rxIf: a.rxIf });
  }
  // TCP 要三個封包才算建立連線：SYN → SYN-ACK → ACK
  const ack = { src: from, dst, hl: 64, reply: false, ack: true, proto, sport, dport: req.dport };
  ctx.log.push({ dev: fromId, kind: 'tx', text: `收到 SYN-ACK，送出 TCP ACK → 埠 ${req.dport}（三向交握的第三步）` });
  const c = forward6(state, ctx, fromId, ack);
  if (!c.ok) return done({ ok: false, reason: '三向交握的最後一步 (ACK) 沒有送達：' + c.reason, failDev: c.dev, phase: 'ack', responder: a.dev, rxIf: a.rxIf });
  ctx.log.push({ dev: fromId, kind: 'ok', text: 'TCP 連線建立完成（SYN → SYN-ACK → ACK），可以開始傳送資料' });
  ndConfirm(state, ctx.nd); // 三向交握完成：兩端的上層都知道對方還在
  // 交握完成之後送一個裝滿的資料區段：MTU 的問題要到這一步才會出現（交握的封包都很小）
  let mss;
  if (!ctx.quiet) sockAccepted(state, a.dev, req.dport);
  // keep：連線先不關（ssh、scp、sftp、ftp 的控制連線）：資料之後由 flowSend6 / flowBulk6 送，結束時 closeFlow6 送 FIN
  if (spec.bulk !== false && !spec.keep) {
    // 兩端各自在 SYN / SYN-ACK 裡說自己的 MSS（MTU − 60），路上的 ipv6 tcp adjust-mss 可能把它改小；取小的那一個
    mss = Math.max(1, Math.min(req.mss, rep.mss));
    const d = bulkSend6(state, ctx, spec.bulk === 'up' ? { from: fromId, seg: { src: from, dst, sport, dport: req.dport, reply: false } } : { from: a.dev, seg: { src: dst, dst: from, sport: req.dport, dport: sport, reply: true } }, mss);
    if (!d.ok) return done({ ok: false, reason: d.reason, failDev: d.dev, phase: 'data', responder: a.dev, rxIf: a.rxIf, mss });
    mss = d.mss;
  }
  // 做完就關掉：FIN, ACK → FIN, ACK → ACK 也是真的封包（擷取、計數器、ACL 的命中次數都算；動畫與追蹤紀錄只留一行）。
  // tseq / tack：相對的序號與確認號 —— 送了多少位元組的資料，對方就確認到哪裡
  if (!ctx.quiet && !spec.keep) {
    // 區段帶著時間戳記的選項（12 個位元組）：MSS 1440 的區段裝 1428 個位元組
    const seg = mss ? mss - 12 : 0, sent = spec.bulk === 'up' ? seg : 0, got = spec.bulk !== 'up' ? seg : 0, sub = { ...ctx, log: [], hops: [], l3: [] };
    const fwd = { src: from, dst, hl: 64, reply: false, ack: true, proto, sport, dport: req.dport };
    const f1 = forward6(state, sub, fromId, { ...fwd, fin: true, tseq: 1 + sent, tack: 1 + got });
    const f2 = f1.ok && f1.dev === a.dev ? forward6(state, sub, a.dev, { src: dst, dst: from, hl: 64 - (ctx.isp ? ctx.isp.hops.length + 1 : 0), reply: true, ack: true, fin: true, proto, sport: req.dport, dport: sport, tseq: 1 + got, tack: 2 + sent }) : null;
    if (f2 && f2.ok && f2.dev === fromId) {
      forward6(state, sub, fromId, { ...fwd, tseq: 2 + sent, tack: 2 + got });
      sockTimeWait(state, fromId, { v6: true, l: { ip: from, port: sport }, r: { ip: dst, port: req.dport } });
      ctx.log.push({ dev: fromId, kind: 'info', text: '連線結束：FIN, ACK → FIN, ACK → ACK（這三個封包不播動畫，封包擷取裡看得到）' });
    } else {
      const x = f2 || f1;
      ctx.log.push({ dev: fromId, kind: 'info', text: `連線結束：${f2 ? '對方回的 FIN, ACK 沒有回來' : `${src.name} 送出的 FIN 沒有到對方`}（${x.ok ? `被送到 ${state.devices[x.dev].name}` : x.reason}）` });
    }
  }
  // back：對方看到的這條連線（IPv6 沒有 NAT，就是反過來）；mss6：兩端在 SYN / SYN-ACK 裡說的（路上的 adjust-mss 改過之後）比較小的那一個
  if (spec.keep && !ctx.quiet) {
    sockEstab(state, fromId, { cid: spec.keep, v6: true, l: { ip: from, port: sport }, r: { ip: dst, port: req.dport }, comm: spec.comm || null, login: spec.login || null });
    sockEstab(state, a.dev, { cid: spec.keep, v6: true, l: { ip: dst, port: req.dport }, r: { ip: from, port: sport }, server: true, login: spec.login || null });
  }
  return done({ ok: true, responder: a.dev, rxIf: a.rxIf, ...(mss ? { mss } : {}), ...(spec.keep ? { back: { src: dst, dst: from, sport: req.dport, dport: sport }, mss6: Math.max(1, Math.min(req.mss, rep.mss)) } : {}) });
}

// ───────────────────────── 保持著的 TCP 連線（IPv6）：sim/transact.js 的 flowSend / flowPush / flowBulk / closeFlow 遇到 IPv6 的位址就交給這裡 ─────────────────────────
// IPv6 沒有 NAT，路上的設備也不記連線（FortiGate 的 IPv6 政策只看新的連線，之後的封包都放行；IOS 的 IPv6 ACL 每個封包都比對）

const sub6 = () => ({ log: [], hops: [], l3: [] });
const with6 = (ctx, r) => ({ ...r, log: ctx.log, hops: ctx.hops, l3: ctx.l3 });

/** 用戶端送一個小封包、對方回一個（指令與回應、加密的 SSH 封包）。flow 和 IPv4 的 flowSend 一樣（位址是 BigInt） */
export function flowSend6(state, fromId, flow) {
  const ctx = sub6();
  const pkt = { proto: 'tcp', src: flow.src, dst: flow.dst, sport: flow.sport, dport: flow.dport, hl: 64, reply: false, ack: true, data: flow.data || null, ...(flow.tcp || {}) };
  const a = forward6(state, ctx, fromId, pkt);
  if (!a.ok) return with6(ctx, { ok: false, reason: a.reason, failDev: a.dev, failCode: a.code, phase: 'request' });
  if (a.dev !== flow.to) return with6(ctx, { ok: false, reason: `封包被送到 ${state.devices[a.dev].name}，不是原本連線的那一台`, failDev: a.dev, phase: 'request' });
  const echo = typeof flow.echo === 'function' ? flow.echo(pkt.data) : flow.echo;
  const rp = { proto: 'tcp', src: flow.dst, dst: flow.src, sport: flow.dport, dport: flow.sport, hl: 64, reply: true, ack: true, data: echo || null, ...(flow.rtcp || {}) };
  const b = forward6(state, ctx, a.dev, rp);
  if (!b.ok) return with6(ctx, { ok: false, reason: '回程失敗：' + b.reason, failDev: b.dev, phase: 'reply' });
  if (b.dev !== fromId) return with6(ctx, { ok: false, reason: `回應被送到 ${state.devices[b.dev].name}`, failDev: b.dev, phase: 'reply' });
  return with6(ctx, { ok: true, heard: pkt.data, got: rp.data });
}

/** 對方先送資料過來（FTP 伺服器的 150 / 226、資料連線上的目錄清單），用戶端回一個 ACK。flow.back 是 transact6 回傳的 back */
export function flowPush6(state, flow) {
  const ctx = sub6(), peer = state.devices[flow.to], me = state.devices[flow.from];
  if (!peer || !me) return with6(ctx, { ok: false, reason: '連線的另一端已經不存在', failDev: flow.to, phase: 'reply' });
  const rp = { proto: 'tcp', ...flow.back, hl: 64, reply: true, ack: true, data: flow.data || null, ...(flow.tcp || {}) };
  const a = forward6(state, ctx, flow.to, rp);
  if (!a.ok) return with6(ctx, { ok: false, reason: a.reason, failDev: a.dev, phase: 'reply' });
  if (a.dev !== flow.from) return with6(ctx, { ok: false, reason: `對方送的資料被送到 ${state.devices[a.dev].name}`, failDev: a.dev, phase: 'reply' });
  forward6(state, ctx, flow.from, { proto: 'tcp', src: flow.src, dst: flow.dst, sport: flow.sport, dport: flow.dport, hl: 64, reply: false, ack: true, ...(flow.atcp || {}) });
  return with6(ctx, { ok: true, got: rp.data });
}

/**
 * 在一條建立好的連線上傳一大筆資料（scp / sftp 的檔案、FTP-DATA）：和 IPv4 的 flowBulk 一樣，先送一個小封包（要求，flow.back 有給就不送），
 * 再送一個裝滿的資料區段 —— IPv6 的路由器不分段，太大就回 Packet Too Big；來源記下路徑 MTU 之後改小（收不到就是 PMTUD 黑洞）。
 * flow.mss6：建立連線時兩端講好的 MSS（transact6 的 mss6）
 */
export function flowBulk6(state, fromId, flow, up) {
  const ctx = sub6(), me = state.devices[fromId], peer = state.devices[flow.to], mark = flow.mark || {};
  let rv = flow.back || null;
  if (!rv) {
    const pkt = { proto: 'tcp', src: flow.src, dst: flow.dst, sport: flow.sport, dport: flow.dport, hl: 64, reply: false, ack: true, data: flow.data || null };
    const a = forward6(state, ctx, fromId, pkt);
    if (!a.ok) return with6(ctx, { ok: false, reason: a.reason, failDev: a.dev, phase: 'request' });
    if (a.dev !== flow.to) return with6(ctx, { ok: false, reason: `封包被送到 ${state.devices[a.dev].name}，不是原本連線的那一台`, failDev: a.dev, phase: 'request' });
    rv = { src: flow.dst, dst: flow.src, sport: flow.dport, dport: flow.sport };
  }
  const myIf = (lookup6(me, flow.dst, flow.src) || {}).iface || null, peerIf = (lookup6(peer, flow.src, flow.dst) || {}).iface || null;
  const mss = Math.max(1, Math.min(ip6Mtu(state, me, myIf) - 60, ip6Mtu(state, peer, peerIf) - 60, flow.mss6 ?? Infinity));
  // 比一個區段還小的檔案只送一個小區段：資料加上 12 個位元組的時間戳記選項（裝滿的區段實際裝 MSS − 12 個位元組）
  const first = flow.bytes > 0 && flow.bytes < mss - 12 ? flow.bytes + 12 : mss;
  const d = bulkSend6(state, ctx, up ? { from: fromId, seg: { src: flow.src, dst: flow.dst, sport: flow.sport, dport: flow.dport, reply: false, ...mark } } : { from: flow.to, seg: { ...rv, reply: true, ...mark } }, first);
  if (!d.ok) return with6(ctx, { ok: false, reason: d.reason, failDev: d.dev, phase: 'data' });
  if (up) {
    const b = forward6(state, ctx, flow.to, { proto: 'tcp', ...rv, hl: 64, reply: true, ack: true, data: flow.echo || null });
    if (!b.ok || b.dev !== fromId) return with6(ctx, { ok: false, reason: '回程失敗：' + (b.ok ? `回應被送到 ${state.devices[b.dev].name}` : b.reason), failDev: b.dev, phase: 'reply' });
  }
  return with6(ctx, { ok: true, mss: first < mss ? mss : d.mss });
}

/**
 * 連線結束：FIN, ACK → FIN, ACK → ACK（真的封包，不播動畫）。flow = { from, to, src, sport, dst, dport, peerFirst, back, sent, got }，和 IPv4 的 closeFlow 一樣
 */
export function closeFlow6(state, flow) {
  if (!state.devices[flow.from] || !state.devices[flow.to]) return;
  const ctx = sub6(), sent = flow.sent || 0, got = flow.got || 0;
  const fwd = { proto: 'tcp', src: flow.src, dst: flow.dst, sport: flow.sport, dport: flow.dport, hl: 64, reply: false, ack: true };
  const bk = { proto: 'tcp', ...(flow.back || { src: flow.dst, dst: flow.src, sport: flow.dport, dport: flow.sport }), hl: 64, reply: true, ack: true };
  if (flow.peerFirst) {
    const p = forward6(state, ctx, flow.to, { ...bk, fin: true, seq: 1 + got, ackno: 1 + sent });
    if (!p.ok || p.dev !== flow.from) return;
    const q = forward6(state, ctx, flow.from, { ...fwd, fin: true, seq: 1 + sent, ackno: 2 + got });
    if (!q.ok || q.dev !== flow.to) return;
    forward6(state, ctx, flow.to, { ...bk, seq: 2 + got, ackno: 2 + sent });
    return;
  }
  const a = forward6(state, ctx, flow.from, { ...fwd, fin: true, seq: 1 + sent, ackno: 1 + got });
  if (!a.ok || a.dev !== flow.to) return;
  const b = forward6(state, ctx, flow.to, { ...bk, fin: true, seq: 1 + got, ackno: 2 + sent });
  if (!b.ok || b.dev !== flow.from) return;
  forward6(state, ctx, flow.from, { ...fwd, seq: 2 + sent, ackno: 2 + got });
}

/** IPv6 的 HTTP 要求與回應（sim/transact.js 的 httpConv）：MSS 是兩端說的比較小的那一個（mss6），封包在路上不能分段、PMTUD 照 Packet Too Big */
export function httpExchange6(state, fromId, flow) {
  const ctx = sub6(), me = state.devices[fromId], peer = state.devices[flow.to];
  const io = {
    hdr: 40,
    name: (id) => (state.devices[id] || {}).name || id,
    send: (dev, pkt) => forward6(state, ctx, dev, pkt),
    ttl: () => ({ hl: 64 }),
    mss: () => {
      const myIf = (lookup6(me, flow.dst, flow.src) || {}).iface || null, peerIf = (lookup6(peer, flow.src, flow.dst) || {}).iface || null;
      return Math.max(1, Math.min(ip6Mtu(state, me, myIf) - 60, ip6Mtu(state, peer, peerIf) - 60, flow.mss6 ?? Infinity));
    },
    bulk: (from, seg, mss) => bulkSend6(state, ctx, { from, seg }, mss),
    close: (sent, got, peerFirst, rv) => closeFlow6(state, { from: fromId, to: flow.to, src: flow.src, sport: flow.sport, dst: flow.dst, dport: flow.dport, sent, got, peerFirst, back: rv }),
  };
  return with6(ctx, httpConv(io, { ...flow, from: fromId }));
}

/**
 * NAT64（stateful）：路由器把 IPv6 封包換成 IPv4（目的地是前綴後面的 32 位元、來源是外面介面的位址），
 * 用 IPv4 走完一趟，再把回應換回 IPv6 送給原來的電腦
 */
function nat64Trip(state, ctx, r, req, sport, from, fromId) {
  const n = r.nat64, fail = (reason, phase = 'request') => { ctx.log.push({ dev: r.id, kind: 'drop', text: reason }); return { ok: false, reason, failDev: r.id, phase }; };
  const out = r.ifaces.find((x) => x.id === n.out);
  if (!n.list || !out) return fail(`${r.name} 有 NAT64 的前綴，但還沒有指定轉換的方式：nat64 v6v4 list <IPv6 ACL> interface <外面的介面> overload`);
  if (!out.nat64) return fail(`${r.name} 的 ${out.label} 沒有 nat64 enable：NAT64 的兩邊（IPv6 那一側與 IPv4 那一側）都要啟用`);
  if (out.rt.ip == null) return fail(`${r.name} 的 ${out.label} 沒有 IPv4 位址，NAT64 換不出來源位址`);
  if (!(r.acl6 || {})[n.list]) return fail(`NAT64 用的 IPv6 ACL「${n.list}」不存在`);
  const x = acl6Check(r, n.list, req, true);
  if (x) return fail(`${fmtIp6(req.src)} 不在 NAT64 的來源清單「${n.list}」允許的範圍裡（${x.text}）`);
  const v4 = Number(req.dst & 0xffffffffn) >>> 0;
  ctx.log.push({ dev: r.id, kind: 'nat', text: `NAT64：${fmtIp6(req.src)} → ${fmtIp6(req.dst)} 換成 IPv4 ${fmtIp(out.rt.ip)} → ${fmtIp(v4)}（前綴 ${n.prefix} 後面的 32 位元就是 IPv4 位址）` });
  const r4 = transact(state, r.id, { proto: req.proto, dst: v4, dport: req.dport, srcIp: out.rt.ip, quiet: ctx.quiet });
  ctx.log.push(...r4.log); ctx.hops.push(...r4.hops);
  if (!r4.ok) return { ok: false, reason: `NAT64 之後的 IPv4 連線失敗：${r4.reason}`, failDev: r4.failDev, phase: 'request' };
  ctx.log.push({ dev: r.id, kind: 'nat', text: `NAT64：IPv4 的回應換回 IPv6，送回 ${fmtIp6(from)}` });
  const rep = { src: req.dst, dst: from, hl: 64, reply: true, proto: req.proto, sport: req.dport, dport: sport };
  const b = forward6(state, ctx, r.id, rep);
  if (!b.ok) return { ok: false, reason: '回程失敗：' + b.reason, failDev: b.dev, phase: 'reply' };
  ctx.log.push({ dev: fromId, kind: 'ok', text: req.proto === 'tcp' ? 'TCP 連線建立完成（經過 NAT64）' : '收到回應，連線成功（經過 NAT64）' });
  if (!ctx.quiet) nat64Track(state, r, { proto: req.proto, v6src: from, sport, v6dst: req.dst, dport: req.dport, v4src: out.rt.ip, v4dst: v4 });
  return { ok: true, responder: r4.responder, nat64: r.id };
}

// ── NAT64 的轉換表（show nat64 translations）：和 IOS 的 ip nat translation 一樣有閒置逾時 ──
const N64_TTL = { tcp: 86400, udp: 300, icmp: 60 };
function nat64Track(state, r, e) {
  const tbl = ((state.dyn.nat64 ||= {})[r.id] ||= []);
  // 表裡的位址存成字串（state.dyn 要能存檔），比對時也要轉成字串
  const s6 = e.v6src.toString(), d6 = e.v6dst.toString();
  const same = tbl.find((x) => x.proto === e.proto && x.v6src === s6 && x.sport === e.sport && x.v6dst === d6 && x.dport === e.dport);
  const st = ((state.dyn.nat64st ||= {})[r.id] ||= { created: 0, found: 0, v6v4: 0, v4v6: 0 });
  const pkts = e.proto === 'tcp' ? 3 : 1;
  st.v6v4 += pkts; st.v4v6 += pkts;
  if (same) { same.t = state.clock; st.found++; return; }
  st.created++;
  // overload：來源都換成外面介面的位址，用不同的埠號分開（ICMP 用識別碼）
  const nport = 1024 + (st.created - 1) % 64000;
  tbl.push({ ...e, v6src: e.v6src.toString(), v6dst: e.v6dst.toString(), nport, t0: state.clock, t: state.clock });
  if (tbl.length > 200) tbl.shift();
}
/** NAT64 轉換表目前的內容（過期的不算），最新的在前面 */
export function nat64Rows(state, dev) {
  const now = state.clock;
  return (((state.dyn && state.dyn.nat64) || {})[dev.id] || [])
    .map((e) => { const ttl = N64_TTL[e.proto] || 60; return { ...e, v6src: BigInt(e.v6src), v6dst: BigInt(e.v6dst), ttl, left: Math.ceil(ttl - (now - e.t)) }; })
    .filter((e) => e.left > 0).reverse();
}
export const nat64Stats = (state, dev) => (((state.dyn && state.dyn.nat64st) || {})[dev.id]) || { created: 0, found: 0, v6v4: 0, v4v6: 0 };
export function clearNat64(state, dev) { if (state.dyn && state.dyn.nat64) delete state.dyn.nat64[dev.id]; }

/** 設備第一個全域 IPv6 位址（沒有就回傳 null）。DHCPv6 拿到的優先於 SLAAC（Windows 也會優先用它） */
export function globalIp6(dev) {
  for (const src of ['static', 'dhcp6', 'slaac']) for (const i of dev.ifaces) {
    const a = i.rt.v6 && i.rt.v6.addrs.find((x) => x.src === src);
    if (a) return a.ip;
  }
  return null;
}

export function route6Rows(dev) {
  const name = { C: '直連', S: '靜態', O: 'OSPFv3', E: 'EIGRP', R: 'RIPng' };
  return (dev.rt.routes6 || []).map((r) => ({
    type: r.type, typeName: name[r.type] || r.type, sub: r.sub || '',
    dst: r.bits === 0 ? '::/0（預設）' : `${fmtIp6(r.net)}/${r.bits}`,
    via: r.via == null ? '直連' : fmtIp6(r.via), iface: r.iface ? r.iface.label : '—', bad: r.bad || '', ad: r.ad, metric: r.metric,
  }));
}
