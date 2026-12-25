// 封包轉送：服務、ACL、NAT、防火牆政策、交給本機的服務、逐站轉送、連線表、廣播的波形
// （從 sim.js 拆出來的一部分；其他程式一律從 engine/sim.js 引入，不直接引入這裡）
import { isEdge, tlocsOf } from '../csdwan.js';
import { rlocOf, sdaArpProxy, sdaArpWhy, sdaSgt, nmrPrefix } from '../sda.js';
import { aciArpProxy, aciArpWhy, aciZoning, aciDenyLog, fabricPath, epgOfIf } from '../aci.js';
import { BCAST, countGiant, debugOf, flowTraceStart, onHop, thFlags } from '../wire.js';
import { sdwanPick, polOn, isMember, ZONE } from '../sdwan.js';
import { CATALOG } from '../model.js';
import { IPSEC_OVERHEAD, MTU_DEF, WIFI_MTU, icmpTypeMatch, ipMtu, isNexus, l2Mtu, mssClampOf, rxMtu } from '../mtu.js';
import { portSpecHit } from '../aclport.js';
import { agentOn } from '../snmp.js';
import { daemonsOf, hasPort } from '../procs.js';
import { rpcDaemonAt } from '../oncrpc.js';
import { bgpAccepts } from '../bgp.js';
import { cloudOwns, cloudStep } from '../cloud.js';
import { debugLog, longIf } from '../ops.js';
import { dockerDeliver } from '../docker.js';
import { fmtIp, isPrivate, parseIp, sameNet } from '../ip.js';
import { aclRules, vtyAllows, mgmtOn } from '../policy.js';
import { NULL0, TR_OFF } from './core.js';
import { PBR_HITS, PROTO_NUM, QUIET, cidrList, denyLog, fmtDur, hash, hit, ipLen, selMatch, sess, sessId, setQuiet, vrfOf, isVlanSw, isTrunk } from './core.js';
import { answerMac, arpTtl, floodPorts, l2Explore, learnPath, learns, macAgeOf, macKnown, macTwin, reversed, staticStray } from './l2.js';
import { arpSuppressed, evpnVrfWhy } from '../evpn.js';
import { daiBlock } from './auth.js';
import { findTunnel } from './tunnels.js';
import { ldpId, mplsOn } from '../mplsvpn.js';
import { lookupRoute, lookupRouteOn } from './l3.js';
import { GRE_OVERHEAD, greRx, greTarget, isTun, nhrpRedirect, tunMode } from './gre.js';
import { haLostNote } from '../ha.js';
import { zbfActive, zbfCheck, zbfNeeds } from '../zbf.js';
import { utmCheck, appIpsCheck, avCheck, emailCheck, utmHeavy } from '../utm.js';
import { redirectFor, learnRedirect, redirectRoute } from '../redirect.js';
import { reflexAdd, reflexHit } from '../reflex.js';
import { prouteLookup } from '../proute.js';
import { ltmPick, pickText, noVsReason } from '../ltm.js';
import { floodedWhy, sessFull, floodSessions, SESSION_MAX, fmtCount } from '../dos.js';
import { ddosDrop } from '../ddos.js';
import { sgaclCheck } from '../cts.js';
import { cpWhy } from '../copp.js';
import { hasNf, nfHook, nfWhy, natTo } from '../netfilter.js';
import { isAuthIp } from '../dnsauth.js';

// ───────────────────────────── 封包轉送 ─────────────────────────────

const SERVICES = {
  ALL: () => true,
  PING: (p) => p.proto === 'icmp',
  HTTP: (p) => p.proto === 'tcp' && p.dport === 80,
  HTTPS: (p) => p.proto === 'tcp' && p.dport === 443,
  DNS: (p) => p.dport === 53 && (p.proto === 'udp' || p.proto === 'tcp'),
  SSH: (p) => p.proto === 'tcp' && p.dport === 22,
  MYSQL: (p) => p.proto === 'tcp' && p.dport === 3306,
  RDP: (p) => p.proto === 'tcp' && p.dport === 3389,
  SMB: (p) => p.proto === 'tcp' && p.dport === 445,
  SMTP: (p) => p.proto === 'tcp' && p.dport === 25,
  SMTPS: (p) => p.proto === 'tcp' && (p.dport === 465 || p.dport === 587),
  IMAPS: (p) => p.proto === 'tcp' && p.dport === 993,
};
export const SERVICE_NAMES = Object.keys(SERVICES);
const MGMT = { 22: ['ssh', 'SSH'], 23: ['telnet', 'Telnet'], 80: ['http', 'HTTP'], 443: ['https', 'HTTPS'] };

/** 政策的服務欄位可以列出好幾個服務 */
export const svcMatch = (spec, pkt) => {
  const list = String(spec || 'ALL').split(/[,\s]+/).filter((s) => SERVICES[s.toUpperCase()]);
  return !list.length || list.some((s) => SERVICES[s.toUpperCase()](pkt));
};

/**
 * 防火牆每個介面各自決定開放哪些管理協定（FortiGate 的 allowaccess）。
 * 還沒有個別設定過的介面沿用舊的規則：WAN 只看 ping 的開關，其他介面依管理頁的全域開關。
 */
export function accessOf(dev, i) {
  if (Array.isArray(i.access)) return i.access;
  const mgmt = /^wan/.test(i.id) ? [] : ['https', 'ssh', 'http', 'telnet'].filter((k) => dev.mgmt && dev.mgmt[k]);
  return [...(i.ping !== false ? ['ping'] : []), ...mgmt];
}

function addrMatch(spec, ip) {
  const s = String(spec || '').trim().toLowerCase();
  if (s === '' || s === 'any' || s === 'all') return true;
  return selMatch(cidrList(s), ip);
}

/** 剛剛出現 recursive routing、還沒被 IOS 關掉的 Tunnel：外層的封包照原本的路走（不然會一直包進自己裡面） */
const loopedTun = (dev) => dev.kind === 'router' && dev.ifaces.some((i) => i.rt && i.rt.tun && i.rt.tun.recurSeen);
function lookupNoTun(dev, ip, vrf) {
  const all = dev.rt.routes;
  dev.rt.routes = all.filter((r) => !(r.iface && isTun(r.iface)));
  try { return lookupRoute(dev, ip, undefined, vrf); } finally { dev.rt.routes = all; }
}
/** 關卡的檢查用：這份 ACL 會不會讓這個封包過（不累加命中次數） */
export function aclPasses(list, pkt) {
  const prev = setQuiet(true);
  try { return aclCheck(list, pkt) === null; } finally { setQuiet(prev); }
}
/**
 * 無狀態 ACL：回傳 null 代表放行，否則回傳被拒絕的原因。
 * rx = { state, dev }：套在介面上的 ACL 才有，給 Reflexive ACL 記下 / 比對暫時規則
 */
function aclCheck(list, pkt, rx) {
  if (!list || !list.length) return null;
  for (let n = 0; n < list.length; n++) {
    const r = list[n];
    if (r.tr && TR_OFF.has(r)) continue; // time-range 現在不在時間內：這條規則當作不存在
    // evaluate <名稱>：比對 reflexive list 的暫時規則（自己這邊先送出去的連線的回應），沒有符合就往下一條
    if (r.evaluate) { if (rx && reflexHit(rx.state, rx.dev, r.evaluate, pkt)) { hit(r); return null; } continue; }
    if (r.established && !(pkt.proto === 'tcp' && (pkt.reply || pkt.ack || pkt.bulk || pkt.data))) continue; // established：只比對有 ACK 的 TCP
    if (r.proto && r.proto !== 'ip' && r.proto !== pkt.proto) continue;
    if (r.icmp && !icmpTypeMatch(r.icmp, pkt)) continue; // permit icmp any any packet-too-big
    if (!addrMatch(r.src, pkt.src) || !addrMatch(r.dst, pkt.dst)) continue;
    // 埠：eq（可以好幾個）、neq、gt、lt、range
    if (r.port && (pkt.proto === 'tcp' || pkt.proto === 'udp') && !portSpecHit(r.port, pkt.dport)) continue;
    if (r.sport && (pkt.proto === 'tcp' || pkt.proto === 'udp') && !portSpecHit(r.sport, pkt.sport)) continue;
    hit(r);
    if (r.action === 'permit' && r.reflect && rx) reflexAdd(rx.state, rx.dev, r.reflect, pkt, r.rtimeout);
    return r.action === 'permit' ? null : `ACL 第 ${n + 1} 條規則拒絕了這個封包`;
  }
  return 'ACL 沒有任何規則符合，隱含拒絕 (implicit deny any)';
}

/** ICMP Destination Unreachable 的 code：0 路由器沒有往那個網段的路由、1 問不到那台主機（ARP 沒有回應）、3 目的地的那個 UDP 埠沒有程式在聽、13 被 ACL 擋掉 */
// PR、NP、HP 只有 Linux 主機的 iptables REJECT 才會送（--reject-with icmp-proto-unreachable / icmp-net-prohibited / icmp-host-prohibited）
export const UNREACH_CODE = { N: 0, H: 1, PR: 2, U: 3, NP: 9, HP: 10, A: 13 };
export const UNREACH_NAME = { 0: 'network unreachable', 1: 'host unreachable', 2: 'protocol unreachable', 3: 'port unreachable', 9: 'network administratively prohibited', 10: 'host administratively prohibited', 13: 'administratively prohibited' };
/** iptables / ip6tables 的 --reject-with → 模擬裡 ICMP 錯誤的代號（IPv4：UNREACH_CODE；IPv6：sim6.js 的 ERR6）；tcp-reset 是回 RST */
export const REJECT_CODE = {
  'icmp-net-unreachable': 'N', 'icmp-host-unreachable': 'H', 'icmp-port-unreachable': 'U', 'icmp-proto-unreachable': 'PR', 'icmp-net-prohibited': 'NP', 'icmp-host-prohibited': 'HP', 'icmp-admin-prohibited': 'A',
  'icmp6-no-route': 'N', 'icmp6-adm-prohibited': 'A', 'icmp6-addr-unreachable': 'H', 'icmp6-port-unreachable': 'U', 'icmp6-policy-fail': 'PF', 'icmp6-reject-route': 'RR',
};

/** connect() 卡住的時候 Linux 重送 SYN 的間隔（秒）：1、2、4、8、16、32（tcp_syn_retries = 6），最後一次再等 64 秒才放棄 */
export const SYN_RTO = [1, 2, 4, 8, 16, 32];

export function pktDesc(p) {
  const what =
    p.icmpErr === 'timex' ? 'ICMP Time Exceeded (type 11 code 0，TTL 在轉送途中用完)'
    : p.icmpErr === 'unreach' ? `ICMP Destination Unreachable (type 3 code ${p.code}，${UNREACH_NAME[p.code] || ''})`
    : p.icmpErr ? `ICMP 需要分段 (type 3 code 4，MTU ${p.mtu})`
    : p.proto === 'icmp' ? (p.icmp === 'timestamp' ? (p.reply ? 'ICMP Timestamp Reply (type 14)' : 'ICMP Timestamp Request (type 13)') : p.reply ? 'ICMP Echo Reply' : 'ICMP Echo Request')
      : p.proto === 'tcp' && p.th ? `TCP [${thFlags(p.th)}]${p.reply ? `（來自埠 ${p.sport}）` : ` → 埠 ${p.dport}`}`
      : p.proto === 'tcp' ? (p.rst && p.rstOnly && !p.reply ? `TCP RST → 埠 ${p.dport}` : p.rst && !p.reply ? `TCP RST, ACK → 埠 ${p.dport}` : p.rst ? `TCP RST（來自埠 ${p.sport}）` : p.fin ? `TCP FIN, ACK${p.reply ? `（來自埠 ${p.sport}）` : ` → 埠 ${p.dport}`}` : p.bulk ? `TCP 資料 ${p.len} 位元組${p.df ? '（DF）' : ''}` : p.ack ? `TCP ACK → 埠 ${p.dport}` : p.reply ? `TCP SYN-ACK（來自埠 ${p.sport}${p.retx ? '，重送' : ''}）` : `TCP SYN → 埠 ${p.dport}${p.retx ? `（第 ${p.retx} 次重送）` : ''}`)
        : p.proto === 'esp' ? 'ESP 加密封包' : p.proto === 'gre' ? 'GRE 封包' : p.natt ? 'NAT-T（UDP 4500 裡的 ESP）'
          : (p.reply ? `UDP 回應（來自埠 ${p.sport}）` : `UDP → 埠 ${p.dport}`);
  return `${what}　${fmtIp(p.src)} → ${fmtIp(p.dst)}`;
}

export function isLocal(dev, ip, vrf) {
  if (dev.ifaces.some((i) => (vrf == null || vrfOf(i) === vrf) && (i.rt.ip === ip || i.rt.vips.includes(ip)))) return true;
  if (dev.rt.tunnels.some((t) => t.vip === ip)) return true;
  if (dev.kind === 'cloud') return cloudOwns(dev, ip);
  return dev.kind === 'internet' && (dev.inet.hosts.some((h) => parseIp(h.ip) === ip) || isAuthIp(ip)); // 根、TLD 這些權威伺服器也在網際網路上（engine/dnsauth.js）
}

export function findOwner(state, ip) {
  for (const d of Object.values(state.devices)) if (isLocal(d, ip)) return d;
  return null;
}

/** 好幾台設備都用這個 IP（VRF 隔開的不同客戶）的時候，錯誤訊息要說同一個 VLAN 的那一台，不是別的客戶的 */
function nearOwner(state, dev, outIf, ip) {
  const all = Object.values(state.devices).filter((d) => isLocal(d, ip));
  if (all.length < 2) return all[0] || null;
  const vlan = outIf.bind.vlan || null;
  const inVlan = (d) => d.ifaces.some((i) => {
    if (!i.rt || i.rt.ip !== ip) return false;
    if (i.bind.vlan) return i.bind.vlan === vlan;
    const c = state.cables.find((x) => (x.a.dev === d.id && x.a.port === i.bind.port) || (x.b.dev === d.id && x.b.port === i.bind.port)), o = c && (c.a.dev === d.id ? c.b : c.a);
    if (o && o.dev === dev.id) return o.port === outIf.bind.port;
    const sw = o && state.devices[o.dev], pc = sw && sw.sw && sw.sw.ports[o.port];
    return !!pc && vlan != null && +pc.vlan === +vlan;
  });
  return all.find(inVlan) || all[0];
}

/** 這台設備身上如果有一條「有原因的」斷線（被 shutdown、對面關機、線太長），附在錯誤訊息後面 */
function deadLink(state, dev) {
  const c = state.cables.find((x) => (x.a.dev === dev.id || x.b.dev === dev.id) && state.rt.why[x.id]);
  return c ? `（${state.rt.why[c.id]}）` : '';
}

export function noRouteReason(state, dev, dst) {
  const bad = dev.rt.routes.find((r) => r.bad && r.bits === 0);
  if (dev.kind === 'host') {
    const i = dev.ifaces.find((x) => x.rt.ip != null && x.rt.link);
    if (!i) {
      const cfg = dev.ifaces.find((x) => x.rt.ip != null);
      if (cfg && cfg.bind.t === 'wlan') return `${dev.name} 的 Wi-Fi 沒有連線：${cfg.rt.note || '尚未連上基地台'}`;
      if (cfg) {
        const cb = state.cables.find((c) => (c.a.dev === dev.id && c.a.port === cfg.bind.port) || (c.b.dev === dev.id && c.b.port === cfg.bind.port));
        return cb ? `${dev.name} 的網路孔沒有燈號：${state.rt.why[cb.id] || '對端的連接埠被停用，或對端設備沒有電'}` : `${dev.name} 的網路線沒有接上`;
      }
      const n = dev.ifaces.map((x) => x.rt.note).find(Boolean), dh = dev.ifaces.find((x) => x.mode === 'dhcp' && x.rt.link && x.rt.note);
      // DHCP 要不到：Ubuntu 的 NetworkManager 不會自己編 169.254，網卡上就是沒有 IPv4 位址
      if (dh && dh.released) return `${dev.name} 的網卡上沒有 IPv4 位址：${dh.rt.note}`;
      if (dh) return `${dev.name} 向 DHCP 要不到 IP 位址（${dh.rt.note}），網卡上沒有 IPv4 位址`;
      // 只有 IPv6 的網路（NAT64 / DNS64）：不是沒有連上，是 IPv4 的目的地本來就到不了
      if (state.v6 && dev.ifaces.some((x) => x.rt.v6 && x.rt.v6.addrs.some((a) => !a.rogue))) return `${dev.name} 只有 IPv6 位址，到不了 IPv4 的 ${fmtIp(dst)}（名稱只有 A 記錄的話，要靠 DNS64 與 NAT64）`;
      return `${dev.name} 還沒有 IP 位址${n ? '（' + n + '）' : ''}`;
    }
    if (i.rt.src === 'apipa') return `${dev.name} 只有 dhcpcd 的 IPv4 link-local 位址 ${fmtIp(i.rt.ip)}，代表 DHCP 沒有成功${i.rt.note ? '（' + i.rt.note + '）' : ''}`;
    if (bad) return `${dev.name} 的${bad.bad}`;
    return `${fmtIp(dst)} 不在 ${dev.name} 自己的子網路內，而且沒有設定預設閘道`;
  }
  if (bad) return `${dev.name} 的${bad.bad}${deadLink(state, dev)}`;
  const forming = (dev.rt.nbrs || []).filter((n) => n.state === 'forming');
  if (forming.length) return `${dev.name} 的路由表裡還沒有通往 ${fmtIp(dst)} 的路由：OSPF 鄰居關係還在建立，再 ${Math.ceil(Math.max(...forming.map((n) => n.left)))} 秒才會交換路由`;
  const wan = dev.ifaces.find((x) => x.rt.ip == null && x.rt.note && (x.mode === 'dhcp' || x.mode === 'pppoe'));
  return `${dev.name} 的路由表裡沒有通往 ${fmtIp(dst)} 的路由${wan ? `（${wan.label}：${wan.rt.note}）` : deadLink(state, dev)}`;
}

/** 第二層從 from 走到 to，非經過不可的線裡第一條沒有燈號的（能靠有燈號的線走到的話就沒有）。中間只能經過會轉送訊框的設備 */
function deadOnPath(state, from, to) {
  const bridges = (id) => { const d = state.devices[id]; return !!d && (!!d.sw || ['switch', 'hub', 'patch', 'ap', 'homerouter', 'hypervisor'].includes(d.kind)); };
  // 0-1 BFS：有燈號的線不用錢，沒有燈號的算 1
  const cost = { [from]: 0 }, first = {}, q = [from];
  while (q.length) {
    const u = q.shift();
    if (u === to) return first[u] || null;
    if (u !== from && !bridges(u)) continue;
    for (const c of state.cables) {
      const v = c.a.dev === u ? c.b.dev : c.b.dev === u ? c.a.dev : null;
      if (v == null || !state.devices[v]) continue;
      const bad = !!state.rt.why[c.id], n = cost[u] + (bad ? 1 : 0);
      if (n >= (cost[v] ?? Infinity)) continue;
      cost[v] = n; first[v] = first[u] || (bad ? c : null);
      if (bad) q.push(v); else q.unshift(v);
    }
  }
  return null;
}

function arpFail(state, dev, outIf, nh, viaGw, eps) {
  const b = outIf.bind;
  if ((b.t === 'port' || b.t === 'sub') && !state.rt.links[dev.id + ':' + b.port]) return `${dev.name} 的 ${outIf.label} 沒有連線`;
  const owner = nearOwner(state, dev, outIf, nh);
  const who = viaGw ? `下一站（閘道）${fmtIp(nh)}` : fmtIp(nh);
  if (eps.dot1x) return `ARP 沒有回應：連接埠還沒有通過 802.1X 驗證（${eps.dot1x}）`;
  if (eps.macsec) return `ARP 沒有回應：${eps.macsec}（燈號是亮的，可是資料過不去）`;
  if (eps.ps) return `ARP 沒有回應：${dev.name} 的訊框被 ${eps.ps} 的 Port Security 擋下（不是允許的 MAC 位址）`;
  if (!owner) {
    // 雲端業者配置給你的彈性 IP：還沒有關聯到執行個體，或 VPC 沒有連接網際網路閘道，業者就不會替它回應
    const cl = Object.values(state.devices).find((d) => d.kind === 'cloud' && d.vpc && d.vpc.eips.includes(fmtIp(nh)));
    if (cl) return `${fmtIp(nh)} 是 ${cl.name} 的彈性 IP，但${cl.vpc.igw ? '還沒有關聯到任何執行個體或 NAT 閘道' : ' VPC 沒有連接網際網路閘道 (IGW)'}，雲端業者不會替它收封包`;
    return `ARP 沒有回應：找不到 ${who}，沒有任何設備使用這個 IP`;
  }
  if (eps.span) return `ARP 沒有回應：${state.devices[eps.span.dev].name} 的 ${eps.span.pid} 是 SPAN（連接埠鏡像）的目的埠。交換器只會從這個埠送出複製的訊框，接在上面的設備送進來的封包一律不轉送`;
  if (eps.stp) {
    const s = eps.stp;
    return `${state.devices[s.dev].name} 的 ${s.pid} 剛連上，還在 STP 的${s.left > 15 ? ' listening ' : s.left > 2 ? ' learning ' : '協商'}狀態，再 ${Math.ceil(s.left)} 秒才會開始轉送資料${s.left > 2 ? '（接電腦或伺服器的埠可以啟用 PortFast，跳過這段等待）' : ''}`;
  }
  if (eps.stpv) {
    const s = eps.stpv;
    return `ARP 沒有回應：${state.devices[s.dev].name} 的 ${s.pid}（VLAN ${s.v}）原本被 STP 擋下當備援，正在改成轉送：傳統的 STP（spanning-tree mode pvst）${s.phase === 'age' ? '要先等原本記著的 BPDU 過期 (max age)，再經過' : '要經過'} listening、learning，再 ${Math.ceil(s.left)} 秒才會開始轉送資料（Rapid PVST+ 不用等）`;
  }
  // 埠或 SVI 所在的 VLAN 不存在：埠是 inactive（VLAN 被刪掉了、或被 VTP 的通告整份取代）
  const noVlan = (sw, vid) => isVlanSw(sw) && !sw.sw.vlans.some((v) => v.id === vid);
  const first = (b.t === 'port' || b.t === 'sub') && state.rt.links[dev.id + ':' + b.port];
  const sw = first && state.devices[first.dev], pc = sw && sw.sw && sw.sw.ports[first.port];
  if (pc && pc.mode !== 'routed' && !isTrunk(sw, first.port) && noVlan(sw, pc.vlan)) {
    const lab = (sw.ports.find((p) => p.id === first.port) || {}).label || first.port;
    return `ARP 沒有回應：${sw.name} 的 ${lab} 設在 VLAN ${pc.vlan}，但 ${sw.name} 的 VLAN 資料庫裡沒有 VLAN ${pc.vlan}，這個埠是 inactive（show vlan brief 看不到它）`;
  }
  const svi = owner.ifaces.find((i) => i.bind.t === 'svi' && parseIp(i.ip || '') === nh && noVlan(owner, i.bind.vlan));
  if (svi) return `ARP 沒有回應：${owner.name} 的 ${svi.label} 沒有作用 — ${owner.name} 的 VLAN 資料庫裡沒有 VLAN ${svi.bind.vlan}`;
  // 路徑上如果有沒燈號的線，把原因一起說出來
  const dead = deadOnPath(state, dev.id, owner.id);
  const extra = dead ? `。另外，${state.devices[dead.a.dev].name} ↔ ${state.devices[dead.b.dev].name} 的連線沒有燈號：${state.rt.why[dead.id]}` : '';
  return `ARP 沒有回應：${owner.name} 是 ${fmtIp(nh)}，但從 ${dev.name} 的第二層（接線 / VLAN / 無線）到不了它${extra}`;
}

/**
 * 從 outIf 出去時要不要做 NAT。路由器可以用 ACL 指定哪些流量才轉換（ip nat inside source list），
 * 或在圖形介面填「NAT 例外」的目的網段；兩者都沒有就是全部轉換。
 */
/**
 * FortiGate 政策上的 tcp-mss-sender / tcp-mss-receiver：SYN 經過時記下來。
 * sender 改的是 SYN 裡的 MSS（伺服器之後送回來的資料一段最多這麼大），receiver 改的是 SYN-ACK 裡的（用戶端送過去的）
 */
function policyMss(ctx, dev, rule, pkt, log) {
  const p = dev.kind === 'firewall' && rule ? dev.policies[rule - 1] : null;
  if (!p || pkt.proto !== 'tcp' || pkt.ack || pkt.bulk || pkt.reply || !(+p.mssS > 0 || +p.mssR > 0)) return;
  if (+p.mssS > 0) ctx.mssDown = Math.min(ctx.mssDown ?? Infinity, +p.mssS);
  if (+p.mssR > 0) ctx.mssUp = Math.min(ctx.mssUp ?? Infinity, +p.mssR);
  log.push({ dev: dev.id, kind: 'info', text: `政策 #${rule} 的 tcp-mss：${[+p.mssS > 0 ? `SYN 裡的 MSS 最多 ${+p.mssS}（tcp-mss-sender：回來的資料一段最多這麼大）` : '', +p.mssR > 0 ? `SYN-ACK 裡的 MSS 最多 ${+p.mssR}（tcp-mss-receiver：送過去的資料）` : ''].filter(Boolean).join('；')}` });
}
/**
 * 政策路由 (PBR)：依 route-map 的順序比對 match ip address <ACL>。
 * 符合 permit 的那一條：set ip next-hop 是直連而且介面亮著就直接交給它（不查路由表）；
 * set ip default next-hop 只有在路由表裡沒有更明確的路（只有預設路由）時才用。
 * 符合 deny、下一站不通、一條都沒有符合：照一般的路由表
 */
function pbrRoute(dev, name, pkt, vrf, log) {
  const rm = (dev.routeMaps || {})[name];
  if (!rm) return null;
  const say = (text) => log.push({ dev: dev.id, kind: 'info', text });
  const conn = (ip) => dev.ifaces.find((i) => i.rt && i.rt.ip != null && i.rt.link && !i.shut && vrfOf(i) === vrf && sameNet(ip, i.rt.ip, i.rt.bits) && ip !== i.rt.ip);
  const to = (x) => { const ip = parseIp(x), i = ip != null && conn(ip); return i ? { iface: i, via: ip, type: 'P', ad: 0, metric: 0, pbr: name } : null; };
  for (const e of rm.slice().sort((a, b) => a.seq - b.seq)) {
    const m = e.match || {};
    if (m.pl || m.fl) continue; // 封包沒有 prefix-list、AS path 可以比
    if (m.acl) {
      const rules = aclRules(dev, m.acl);
      if (rules && rules.length && aclCheck(rules, pkt) !== null) continue; // ACL 沒有放行：這一條不符合
    }
    if (!QUIET) { const c = PBR_HITS.get(e) || { pk: 0, by: 0 }; c.pk++; c.by += ipLen(pkt) + 14; PBR_HITS.set(e, c); }
    if (e.action === 'deny') { say(`政策路由：符合 route-map ${name} 的 deny ${e.seq}，照一般的路由表轉送`); return null; }
    const s = e.set || {};
    for (const x of s.nh || []) {
      const r = to(x);
      if (r) { say(`政策路由 (PBR)：符合 route-map ${name} 第 ${e.seq} 條${m.acl ? `（ACL ${m.acl}）` : ''}，不查路由表，直接交給 ${x}`); return r; }
    }
    if ((s.defNh || []).length) {
      const r0 = lookupRoute(dev, pkt.dst, pkt.src, vrf);
      if (r0 && r0.bits > 0) { say(`政策路由：路由表裡有往 ${fmtIp(pkt.dst)} 的明確路由，set ip default next-hop 不起作用`); return null; }
      for (const x of s.defNh) { const r = to(x); if (r) { say(`政策路由：路由表裡沒有更明確的路，照 set ip default next-hop 交給 ${x}`); return r; } }
    }
    if ((s.nh || []).length || (s.defNh || []).length) say(`政策路由：route-map ${name} 第 ${e.seq} 條指定的下一站 ${[...(s.nh || []), ...(s.defNh || [])].join('、')} 不是直連網段、或那個介面沒有啟用，改照路由表轉送`);
    return null;
  }
  return null;
}

/** NAT 位址池：ip nat inside source list <ACL> pool <名稱> [overload]。回傳 { ip } 或 { drop }，不適用時是 null */
export function natPoolPick(state, dev, outIf, pkt) {
  if (!(dev.natPoolRules || []).length || !outIf.natOut || outIf.rt.ip == null) return null;
  for (const r of dev.natPoolRules) {
    const acl = (dev.aclDefs || {})[r.acl];
    if (!acl || !acl.length || aclCheck(acl, pkt) !== null) continue; // ACL 不存在或不符合：這條不轉換
    const p = (dev.natPools || {})[r.pool];
    if (!p) return null; // 位址池不存在：IOS 不轉換，封包帶著私有位址出去
    const a = parseIp(p.start) >>> 0, b = parseIp(p.end) >>> 0;
    if (r.overload) return { ip: a, pool: r.pool, pat: true };
    const tbl = (((state.dyn.natPool ||= {})[dev.id] ||= {})[r.pool] ||= {});
    const ttl = +((dev.natTimeout || {}).simple) || 86400;
    for (const [k, v] of Object.entries(tbl)) if (state.clock - v.t > ttl) delete tbl[k]; // 閒置太久的轉換到期
    const mine = tbl[pkt.src];
    if (mine) { if (!QUIET) mine.t = state.clock; return { ip: mine.ip, pool: r.pool }; }
    const used = new Set(Object.values(tbl).map((v) => v.ip));
    for (let x = a; x <= b; x++) {
      if (used.has(x)) continue;
      if (!QUIET) tbl[pkt.src] = { ip: x, t: state.clock, t0: state.clock };
      return { ip: x, pool: r.pool, fresh: true };
    }
    if (!QUIET) { const m = ((state.dyn.natMiss ||= {})[dev.id] ||= {}); m[r.pool] = (m[r.pool] || 0) + 1; }
    return { drop: `${dev.name} 的 NAT 位址池 ${r.pool} 的 ${b - a + 1} 個位址都被別的內部主機佔走了（沒有 overload：一個內部位址佔用一個公用位址，閒置 ${Math.round(ttl / 3600)} 小時才釋放），${fmtIp(pkt.src)} 轉換不了，封包被丟掉` };
  }
  return null;
}

function natPermits(dev, outIf, pkt) {
  if (selMatch(cidrList(outIf.natSkip), pkt.dst)) return false;
  // ip nat inside source route-map <名稱>：由上往下找第一個符合的，permit 才轉換；沒有 match 的那一條全部符合，都不符合就不轉換
  if (outIf.natMap) {
    for (const e of (dev.routeMaps || {})[outIf.natMap] || []) {
      if (e.match.pl || e.match.fl) continue; // 封包沒有 prefix-list、AS path 可以比
      const l = e.match.acl && aclRules(dev, e.match.acl);
      if (!l || !l.length || aclCheck(l, pkt) === null) return e.action === 'permit';
    }
    return false;
  }
  const rules = outIf.natAcl && (dev.aclDefs || {})[outIf.natAcl];
  return !rules || !rules.length || aclCheck(rules, pkt) === null;
}

function matchPortForward(dev, inIf, pkt) {
  for (const f of dev.portForwards || []) {
    if (f.off || (f.proto || 'tcp') !== pkt.proto || +f.port !== pkt.dport) continue;
    if (f.extIf && (!inIf || inIf.id !== f.extIf)) continue; // FortiGate 的 extintf：只轉換從那個介面進來的
    const ext = parseIp(f.extIp || '');
    if (ext != null ? ext !== pkt.dst : pkt.dst !== inIf.rt.ip) continue;
    const ip = parseIp(f.toIp);
    if (ip == null) continue;
    return { ip, port: +(f.toPort || f.port) };
  }
  return null;
}

function filter(dev, inIf, outIf, pkt, dnat) {
  // 負載平衡器：只轉送 virtual server 收下的連線（預設拒絕）
  if (dev.kind === 'lb') return dnat && dnat.lb ? { ok: true, lbSnat: dnat.lb.vs.snat === 'automap' } : { ok: false, reason: noVsReason(dev, pkt) };
  if (dev.kind === 'homerouter') {
    if (inIf.id === 'wan' && !dnat) return { ok: false, reason: `${dev.name} 的防火牆擋下來自 WAN 的主動連線（沒有對應的連接埠轉發）` };
    return { ok: true, nat: outIf.nat };
  }
  if (dev.kind === 'firewall') {
    const list = dev.policies || [];
    for (let n = 0; n < list.length; n++) {
      const p = list[n];
      if (p.off) continue;
      if (p.src6 && !String(p.src || '').trim()) continue; // 只有 IPv6 位址的政策
      if (!polOn(dev, p.srcIf, inIf) || !polOn(dev, p.dstIf, outIf)) continue;
      if (!addrMatch(p.src, pkt.src) || !addrMatch(p.dst, pkt.dst)) continue;
      if (!svcMatch(p.service, pkt)) continue;
      hit(p);
      if (p.action === 'accept') return { ok: true, nat: !!p.nat, rule: n + 1 };
      return { ok: false, rule: n + 1, reason: `${dev.name} 的政策 #${n + 1}「${p.name || '未命名'}」拒絕了這個連線` };
    }
    return { ok: false, reason: `${dev.name} 沒有符合的政策（${inIf.label} → ${outIf.label}${isMember(dev, outIf.id) ? `，${outIf.label} 是 SD-WAN 的成員：政策的目的介面要用 ${ZONE}` : ''}），預設全部拒絕 (implicit deny)` };
  }
  // IOS 的 Zone-Based Firewall：不同 zone 之間要有 zone-pair 的 inspect / pass
  if (dev.kind === 'router' && zbfActive(dev)) {
    const z = zbfCheck(dev, inIf, outIf, pkt, zbfAcl(dev));
    if (!z.ok) return { ok: false, reason: z.reason };
    return { ok: true, nat: outIf.nat, zbf: z.pair ? z : null };
  }
  return { ok: true, nat: outIf.nat };
}
/** ZBF 的 class-map 用 match access-group 時：ACL 有沒有放行這個封包 */
const zbfAcl = (dev) => (name, p) => { const r = aclRules(dev, name); return !!r && r.length > 0 && aclCheck(r, p) === null; };

/** NAT 設備替後面的 NAT-T 對端留著的轉換：外面送進來的 UDP 4500 轉給 NAT 後面那台路由器 */
function nattMap(state, dev, pkt) {
  if (!pkt.natt) return null;
  const m = (state.rt.natt || []).find((x) => x.by === dev.id && x.peer === pkt.src);
  return m ? { ip: m.local, port: 4500, natt: true } : null;
}

/** 加權輪流：第 n 個（從 0 算）來問的分給誰。每一輪每個人加上自己的權重，最多的那個拿走、再扣掉總和 —— 150/50 就是 A A B A、A A B A… */
function wrrPick(list, n) {
  const g = list.reduce((a, y) => { let [p, q] = [a, y.w]; while (q) [p, q] = [q, p % q]; return p; }, 0);
  const w = list.map((y) => y.w / g), tot = w.reduce((a, x) => a + x, 0), cur = w.map(() => 0);
  let pick = 0;
  for (let k = n % tot; k >= 0; k--) {
    w.forEach((x, j) => { cur[j] += x; });
    pick = cur.indexOf(Math.max(...cur));
    cur[pick] -= tot;
  }
  return list[pick];
}

function glbpPick(state, dev, outIf, nh, cands, known, eps) {
  const m = cands.find((e) => e.iface.rt.vrrp && e.iface.rt.vrrp.glbp && e.iface.vrrp && parseIp(e.iface.vrrp.vip || '') === nh);
  if (!m) return null;
  const k = m.iface.rt.vrrp.glbp, G = (state.rt.glbp || {})[k];
  if (!G || !G.fwds.length) return null;
  const tbl = ((state.dyn.glbp || {})[k] ||= { fw: {}, lost: {} });
  const H = outIf.rt.mac;
  let f = known && G.fwds.find((x) => x.mac === known.mac); // 主機的 ARP 快取裡已經有某個虛擬 MAC：繼續用它
  if (!f) {
    const lb = (m.iface.vrrp.lb || 'round-robin');
    const live = G.fwds.filter((x) => x.owner);
    if (!live.length) return { drop: `GLBP 群組 ${k.split('|')[1]} 沒有任何 AVF 在轉送` };
    const as = (tbl.assign ||= {});
    if (lb === 'host-dependent') f = live[hash(H + '|' + k) % live.length];
    else {
      // round-robin / weighted：依主機第一次來問 ARP 的順序輪流分配；引擎內部的試算不改紀錄，用這個網段上主機的固定順序
      let idx = as[H];
      if (idx == null) {
        const order = [...new Set([...eps.map((e) => e.iface.rt.mac), H])].filter((x) => !cands.some((c) => c.iface.rt.mac === x)).sort();
        idx = QUIET ? order.indexOf(H) : (tbl.rr = (tbl.rr ?? -1) + 1);
        if (!QUIET) as[H] = idx;
      }
      // weighted：照權重的比例輪流，只分給還在轉送自己虛擬 MAC 的 AVF（權重太低、被別人接手的不再分給新的主機）
      const prim = lb !== 'weighted' ? [] : live.filter((x) => !x.low && x.prim === x.owner).map((x) => ({ x, w: ((G.w || {})[x.owner] || { w: 100 }).w })).filter((y) => y.w > 0);
      f = prim.length ? wrrPick(prim, Math.max(0, idx)).x : live[Math.max(0, idx) % live.length];
    }
  }
  if (!f.owner) return { drop: `GLBP：負責虛擬 MAC ${f.mac} 的 AVF（${f.prev ? state.devices[f.prev.split('/')[0]].name : '?'}）失聯了，其他 AVF 還要 ${Math.ceil(f.wait)} 秒才接手（holdtime 10 秒）` };
  const tgt = cands.find((e) => e.dev + '/' + e.iface.id === f.owner);
  return tgt ? { tgt, mac: f.mac, n: f.n } : null;
}

/** 暫時在聽的 TCP 埠（state.dyn.listen）：FTP 被動模式下伺服器替資料連線開的埠、主動模式下用戶端等伺服器連回來的埠（engine/hostftp.js） */
const listening = (state, dev, port) => (((state.dyn || {}).listen || {})[dev.id] || []).some((x) => x.port === port && (state.clock || 0) < x.until);

// ───── FTP 的資料連線（ctx.rel = { ctl: 控制連線的 cid, rev: 主動模式，方向和控制連線相反 }）─────
// 列目錄、傳檔案都另外開一條 TCP 連線：被動模式是用戶端連到伺服器臨時開的埠，主動模式是伺服器從 20 埠連回用戶端。
// 這條連線的位址與埠是在控制連線（TCP 21）裡講好的，路上的設備要「看得懂 FTP」才知道它和哪一條控制連線有關：
//   FortiGate 的 session helper（預設就有 ftp）：替資料連線先開好洞（expectation），不用另外的政策，位址轉換也跟著控制連線；
//   IOS 與家用路由器的 NAT：改寫控制連線裡的位址（ALG），資料連線照樣轉換 —— 但 IOS 的 ACL 是無狀態的，不認得，該擋的照擋；
//   IOS 的 ZBF：class-map 要有 match protocol ftp（inspect）才會替資料連線開洞，只 match protocol tcp 的不會。
/** 這台設備的連線表裡，那條控制連線的紀錄（沒有就是 null：控制連線沒有經過它，或它不記連線） */
function relCtl(state, ctx, dev) {
  if (!ctx.rel) return null;
  if (ctx.rel.tftp) return ctx.rel.ctl[dev.id] || null; // TFTP：送到 UDP 69 的那個要求
  return (((state.dyn || {}).ct || {})[dev.id] || []).find((x) => x.cid === ctx.rel.ctl && x.st !== 'fin' && state.clock - x.t < sessionTtl(dev, x)) || null;
}
/** 這台設備會不會改寫 FTP 控制連線裡的位址、替資料連線做同樣的位址轉換（ALG）。家用路由器的「FTP ALG」可以關掉（dev.ftpAlgOff） */
export const ftpAlg = (dev) => (dev.kind === 'firewall' || dev.kind === 'homerouter' || dev.kind === 'router' || dev.kind === 'l3switch') && !dev.ftpAlgOff;
/**
 * TFTP 也一樣（ctx.rel.tftp）：要求送到 UDP 69，伺服器從新的埠回來（engine/sim/tftp.js），不是同一條 UDP 連線的回覆。FortiGate 的 session helper（預設就有 tftp）、
 * IOS 與家用路由器的 NAT 認得；ZBF 的 class-map 要有 match protocol tftp。ctx.rel.ctl 是 { 設備: 它替那個要求記的紀錄 }
 */
const relAlg = (ctx, dev) => (ctx.rel.tftp ? ftpAlg({ kind: dev.kind }) : ftpAlg(dev));
const relName = (ctx) => (ctx.rel && ctx.rel.tftp ? 'TFTP' : 'FTP');
/** 這台設備會不會替這條控制連線的資料連線開洞（不用另外的政策 / zone-pair） */
function ftpPinhole(dev, e, ctx) {
  if (dev.kind === 'firewall') return true;
  if (!e.zp || e.zbfPass) return false;
  const cm = dev.zbf && dev.zbf.cmaps[e.zcls];
  return !!cm && cm.match.some((m) => m.t === 'protocol' && m.v === relName(ctx).toLowerCase());
}
/** 資料連線的目的位址要不要照控制連線的位址轉換改掉：主動模式是伺服器連到用戶端轉換後的位址，被動模式是用戶端連到伺服器對外的位址 */
function relDnat(state, ctx, dev, pkt) {
  const e = relCtl(state, ctx, dev);
  if (!e || !relAlg(ctx, dev)) return null;
  if (ctx.rel.rev) return e.nSrc !== e.src && pkt.dst === e.nSrc ? { ip: e.src, port: pkt.dport, alg: true } : null;
  return e.nDst !== e.dst && pkt.dst === e.dst ? { ip: e.nDst, port: pkt.dport, alg: true } : null;
}
/**
 * FTP 的 ALG 改寫內容：位址轉換只改 IP 標頭，但 FTP 把位址寫在內容裡 —— 主動模式的 EPRT / PORT 寫著用戶端的位址，PASV 的回應（227）寫著伺服器的位址。
 * 看得懂 FTP 的設備（ftpAlg）在轉換控制連線的位址時把內容裡的那個位址一起改掉；看不懂的照原樣送過去，對方就會照一個到不了（或不對）的位址去連。
 * from → to：這台設備替這條連線做的位址轉換（要求方向是來源位址，回應方向是伺服器的位址）
 */
function ftpFix(dev, pkt, from, to, log) {
  const d = pkt.data;
  if (!d || d.kind !== 'ftp' || from === to || !ftpAlg(dev)) return;
  const a = fmtIp(from), b = fmtIp(to), commas = (x) => x.split('.').join(',');
  const swap = (s, x, y) => (s.includes(x) ? s.split(x).join(y) : null);
  let out = null;
  if (d.req != null && !pkt.reply) out = d.req.startsWith('EPRT ') ? swap(d.req, `|${a}|`, `|${b}|`) : d.req.startsWith('PORT ') ? swap(d.req, `PORT ${commas(a)},`, `PORT ${commas(b)},`) : null;
  else if (d.rsp != null && pkt.reply && d.rsp.startsWith('227 ')) out = swap(d.rsp, `(${commas(a)},`, `(${commas(b)},`);
  if (out == null) return;
  pkt.data = d.req != null ? { ...d, req: out } : { ...d, rsp: out };
  log.push({ dev: dev.id, kind: 'nat', text: `FTP 的 ALG：${dev.name} 看得懂 FTP，把${d.req != null ? '指令' : '回應'}內容裡寫的位址 ${a} 也改成 ${b}（只改 IP 標頭的話，對方會照內容裡那個位址去連）` });
}

export function deliver(dev, inIf, pkt, state) {
  const ok = { ok: true, dev: dev.id };
  const no = (reason) => ({ ok: false, dev: dev.id, reason });
  // 那個埠沒有程式在聽（或程式不接受這個來源）：TCP 回 RST、UDP 回 ICMP Port Unreachable —— 送的人馬上就知道，不用等到逾時
  const refuse = (reason) => ({ ...no(reason), closed: true });
  if (pkt.toSock) return ok; // 送到用戶端正在等的那個 UDP 埠（TFTP 伺服器從新的埠回來的封包）
  if (pkt.proto === 'esp' || (pkt.proto === 'udp' && pkt.natt)) {
    // 同一個對端可能有好幾個 SA（crypto map、VTI、DMVPN）：用 SPI 找出是哪一個
    const cand = dev.rt.tunnels.filter((x) => x.up && x.peerIp === pkt.src);
    const t = cand.find((x) => x.peer && hash(x.peer.dev + '/' + x.peer.name) === pkt.spi) || cand[0];
    return t ? { ok: true, dev: dev.id, tun: t } : no(`${dev.name} 收到來源不明的加密封包，直接丟棄`);
  }
  if (pkt.proto === 'mpls') return { ok: true, dev: dev.id, mpls: true };
  if (pkt.proto === 'gre' || pkt.proto === 'ipv6ip') {
    const g = greRx(null, dev, pkt);
    return g.iface ? { ok: true, dev: dev.id, gre: g.iface } : no(g.why);
  }
  if (pkt.reply || pkt.icmpErr) return ok;
  const PROTO = pkt.proto.toUpperCase();
  // BGP：只接受設定成鄰居的那個位址連進來的 TCP 179
  // Cisco SD-WAN：TLOC（sdwan 底下設了 tunnel-interface 的 WAN 介面）收 DTLS / BFD / IPsec（UDP 12346）
  // SD-Access：LISP 的控制連線（TCP 4342，map-server / map-resolver）與 VXLAN（UDP 4789，fabric 節點的 RLOC）
  if (pkt.proto === 'tcp' && pkt.dport === 4342 && dev.lisp) return dev.lisp.v4.ms || dev.lisp.v4.mr ? ok : refuse(`${dev.name} 不是 map-server / map-resolver：TCP 4342 沒有在聽（連線被拒絕）`);
  if (pkt.proto === 'udp' && pkt.dport === 4789 && dev.lisp && rlocOf(dev) === pkt.dst) return ok;
  if (pkt.proto === 'udp' && pkt.dport === 12346 && isEdge(dev)) return tlocsOf(dev).some((x) => x.up && x.ip === pkt.dst) ? ok : no(`${dev.name} 的 ${fmtIp(pkt.dst)} 不是 TLOC：WAN 介面要在 sdwan 底下設 tunnel-interface（encapsulation ipsec）`);
  if (pkt.proto === 'tcp' && pkt.dport === 179) return bgpAccepts(dev, pkt.src) ? ok : refuse(`${dev.name} 沒有把 ${fmtIp(pkt.src)} 設成 BGP 鄰居，拒絕了 TCP 179 的連線`);
  if (dev.kind === 'internet') {
    const h = dev.inet.hosts.find((x) => parseIp(x.ip) === pkt.dst);
    if (pkt.proto === 'icmp') return ok;
    if (h && hasPort(h.services, pkt.proto, pkt.dport)) return ok;
    if (pkt.dport === 53 && isAuthIp(pkt.dst)) return ok; // 權威伺服器：UDP 與 TCP 53
    // 公開的 FTP 伺服器（engine/pubftp.js）：被動模式的資料連線連的是它暫時開的埠
    if (h && h.ftp && pkt.proto === 'tcp' && state && listening(state, dev, pkt.dport)) return ok;
    return refuse(`${h ? h.name : fmtIp(pkt.dst)} 沒有在 ${PROTO}/${pkt.dport} 提供服務`);
  }
  const owner = dev.ifaces.find((i) => i.rt.ip === pkt.dst);
  const fromWan = inIf && /^wan/.test(inIf.id) && (dev.kind === 'firewall' || dev.kind === 'homerouter');
  // 負載平衡器：virtual address 上沒有這個埠的 virtual server 就重設；self IP 的 Port Lockdown 預設 Allow None（管理在獨立的管理埠）。
  // BIG-IP 預設（tm.rejectunmatched）對這種封包回 RST（UDP 是 ICMP Port Unreachable），不是默默丟掉
  if (dev.kind === 'lb' && pkt.proto !== 'icmp') {
    const udp = pkt.proto === 'udp';
    return refuse(owner ? `${dev.name} 的 self IP ${fmtIp(pkt.dst)} 的 Port Lockdown 是 Allow None：不接受 ${PROTO}/${pkt.dport} 的${udp ? '封包，回 ICMP Port Unreachable' : '連線，連線被重設'}（BIG-IP 的管理介面在獨立的管理埠）`
      : `${fmtIp(pkt.dst)} 是 ${dev.name} 的 virtual address，但 ${PROTO}/${pkt.dport} 沒有 virtual server（或被停用了）：${udp ? 'BIG-IP 回 ICMP Port Unreachable' : 'BIG-IP 直接重設連線，連線被重設 (RST)'}`);
  }
  if (pkt.proto === 'icmp') {
    if (dev.kind === 'firewall' && owner && inIf === owner && !accessOf(dev, owner).includes('ping')) return no(`${dev.name} 的 ${owner.label} 介面沒有開放 ping（allowaccess 裡沒有 ping）`);
    if (dev.kind !== 'firewall' && owner && owner.ping === false && inIf === owner) return no(`${dev.name} 的 ${owner.label} 介面不回應來自外部的 ping（安全性預設值）`);
    return ok;
  }
  if (pkt.dport === 53 && dev.dnsProxy && !fromWan) return ok; // dnsmasq：UDP 與 TCP 53 都聽
  if (pkt.proto === 'tcp' && pkt.dport === 49 && dev.tacacsServer) return ok; // TACACS+
  if (pkt.proto === 'udp') {
    if (pkt.dport === 67 && dev.dhcpScopes) return ok;
    if ((pkt.dport === 1812 || pkt.dport === 1813) && dev.radiusServer) return ok;
    if ((pkt.dport === 500 || pkt.dport === 4500) && dev.vpns && (dev.vpns.length || dev.ifaces.some((x) => isTun(x) && x.tun && x.tun.prot))) return ok;
    if (pkt.dport === 123 && dev.rt.ntpServe) return ok; // 設成 ntp master，或自己已經對好時的設備可以替別人報時
    if ((pkt.dport === 5246 || pkt.dport === 5247) && dev.kind === 'wlc') return ok; // CAPWAP 控制 / 資料
    if (pkt.dport === 4789 && dev.nve) return ok; // VXLAN：有 NVE 介面的設備收外層的 UDP（VNI 對不對、nve1 有沒有開，由 vxlan.js 判斷）
    // Samba 的 nmbd（NetBIOS 名稱與資料包服務）跟著 smbd：ss 看得到它在聽，封包也要收得到（rpcbind 與 NFS 的 RPC 程式在下面）
    if (dev.kind === 'host' && (pkt.dport === 137 || pkt.dport === 138) && daemonsOf(dev).includes('nmbd')) return ok;
    if (pkt.dport === 161 && dev.ups && dev.kind === 'host') return ok; // APC 的網路管理卡：SNMPv1 預設開著（engine/udpsrv.js）
    if (pkt.dport === 161 && dev.mgmt && agentOn(dev)) {
      // FortiGate 每個介面要在 allowaccess 開放 snmp，代理才會回答
      if (dev.kind === 'firewall' && inIf && !accessOf(dev, inIf).includes('snmp')) return no(`${dev.name} 的 ${inIf.label} 介面沒有開放 SNMP（allowaccess 裡沒有 snmp）`);
      return ok;
    }
  }
  if (pkt.proto === 'tcp' && dev.vpnServer && dev.vpnServer.on && pkt.dport === (+dev.vpnServer.port || 10443)) return ok; // SSL-VPN
  // NETCONF（SSH 的 830 埠）：netconf-yang 開了、而且有 RSA 金鑰（SSH 伺服器在聽）
  if (pkt.proto === 'tcp' && pkt.dport === 830 && dev.mgmt && dev.kind !== 'firewall' && dev.kind !== 'host') {
    if (!dev.mgmt.netconf) return refuse(`${dev.name} 沒有啟用 NETCONF（netconf-yang），830 埠沒有在聽（連線被拒絕）`);
    if (!(dev.mgmt.sshKey && dev.mgmt.sshKey.bits >= 768)) return refuse(`${dev.name} 沒有 RSA 金鑰，SSH（NETCONF 的 830 埠）沒有在聽（連線被拒絕）`);
    if (!vtyAllows(dev, pkt.src)) return refuse(`來源 ${fmtIp(pkt.src)} 不在 ${dev.name} 允許管理的位址範圍內`);
    return ok;
  }
  if (pkt.proto === 'tcp' && dev.mgmt && MGMT[pkt.dport]) {
    const [k, name] = MGMT[pkt.dport];
    if (dev.kind === 'firewall' && inIf) {
      if (!accessOf(dev, inIf).includes(k)) return no(`${dev.name} 的 ${inIf.label} 介面沒有開放 ${name} 管理（allowaccess 裡沒有 ${k}）`);
    } else {
      if (!mgmtOn(dev, k)) return refuse(`${dev.name} 沒有開啟 ${name} 管理服務（連線被拒絕）`);
      if (fromWan) return no(`${dev.name} 的管理介面不對 WAN 開放`);
      // IOS 沒有 RSA 金鑰就沒有 SSH 伺服器在聽
      const cisco = !dev.locked && CATALOG[dev.model].vendor === 'Cisco' && ['router', 'mswitch', 'l3switch'].includes(dev.kind);
      if (k === 'ssh' && cisco && !(dev.mgmt.sshKey && dev.mgmt.sshKey.bits >= 768)) {
        return refuse(`${dev.name} 的 SSH 沒有啟用（連線被拒絕）：${dev.mgmt.sshKey ? 'RSA 金鑰只有 ' + dev.mgmt.sshKey.bits + ' 位元，SSH 2 至少要 768' : '還沒有 RSA 金鑰。先設定 ip domain name，再 crypto key generate rsa modulus 2048'}`);
      }
    }
    // 來源不在允許的範圍：IOS 的 access-class 回 RST（Connection refused）；FortiGate 的 trusted hosts 默默丟掉（逾時）
    if (!vtyAllows(dev, pkt.src)) return (dev.kind === 'firewall' ? no : refuse)(`來源 ${fmtIp(pkt.src)} 不在 ${dev.name} 允許管理的位址範圍內`);
    return ok;
  }
  if (pkt.proto === 'tcp' && state && listening(state, dev, pkt.dport)) return ok; // FTP 的資料連線：這個埠是暫時開的
  // ONC RPC：rpcbind（111，NFS 的伺服器與用戶端都有），NFS 伺服器的 rpc.mountd、rpc.statd、lockd 開機時拿到的隨機埠（engine/oncrpc.js）
  if ((pkt.proto === 'tcp' || pkt.proto === 'udp') && dev.kind === 'host' && rpcDaemonAt(dev, pkt.proto, pkt.dport)) return ok;
  if (dev.docker) { const dk = dockerDeliver(dev, pkt); if (dk) return dk.ok ? ok : dk.reset ? { ...no(dk.reason), reset: true } : refuse(dk.reason); }
  if (pkt.proto === 'tcp' && pkt.dport === 5201 && dev.kind === 'host') return ok; // 每台主機都當作有跑 iperf3 -s，可以拿來測速
  if (hasPort(dev.services, pkt.proto, pkt.dport)) return ok;
  // 家用路由器 / 光纖數據機：從網際網路連進來、又沒有對應的連接埠轉發，到這裡就被擋下
  if (fromWan && dev.kind === 'homerouter') return no(`${dev.name} 沒有 ${PROTO} ${pkt.dport} 的連接埠轉發：從網際網路連進來的連線到了它這裡就被擋下${dev.ont ? '，轉不到後面的路由器（兩層 NAT：後面那台設的連接埠轉發根本收不到）' : ''}`);
  // closed：到了目的地，那個埠沒有程式在聽 —— TCP 是對方回 RST，UDP 是對方回 ICMP Port Unreachable（traceroute 靠它知道到了）。防火牆對自己的位址默默丟掉
  if (dev.kind === 'firewall') return no(`${dev.name} 沒有在 ${PROTO}/${pkt.dport} 提供服務：打給防火牆自己、又沒有開的埠，它默默丟掉（不回 ${pkt.proto === 'udp' ? 'ICMP Port Unreachable' : 'RST'}）`);
  return refuse(`${dev.name} 沒有在 ${PROTO}/${pkt.dport} 提供服務（連線被拒絕）`);
}

/** MAC 位址寫成 Cisco 的 xxxx.xxxx.xxxx */
const dotted = (mac) => String(mac || '').replace(/:/g, '').replace(/(.{4})(?=.)/g, '$1.');

/**
 * IPv4 的識別碼（ip_select_ident）：同一個封包切出來的每一片都一樣，目的地靠「來源、目的、協定、識別碼」拼回來。
 * 路上的路由器再切的時候不改它，所以在來源就要決定好（見下面送出去之前那一段）
 */
const ip4Ident = (state, pkt) => ((hash(`${pkt.src}>${pkt.dst}|${pkt.proto}|${pkt.sport}|${pkt.dport}|${ipLen(pkt)}`) + Math.round(state.clock * 1e4)) & 0xffff) || 1;
/**
 * 把一個 IPv4 封包切成好幾片（ip_fragment / IOS 的分段）：每一片都是 20 個位元組的 IP 標頭加上一段資料，除了最後一片，資料都是 8 的倍數
 * （Fragment Offset 的單位是 8 個位元組）。已經切過的封包（路上 MTU 更小的地方）每一片再各自切，MF 照原本那一片的。
 * pkt.frag4 = { id, total: 原本整個封包的大小, pieces: [{ off, n, more }] }；pkt.len 改成最大的那一片，後面的 MTU 比對照它
 */
function fragment4(state, pkt, mtu) {
  const per = Math.floor((mtu - 20) / 8) * 8, F = pkt.frag4, total = F ? F.total : ipLen(pkt);
  const pieces = [];
  for (const q of F ? F.pieces : [{ off: 0, n: total - 20, more: false }]) {
    if (20 + q.n <= mtu) { pieces.push(q); continue; }
    for (let o = 0; o < q.n; o += per) { const n = Math.min(per, q.n - o); pieces.push({ off: q.off + o, n, more: o + n < q.n || q.more }); }
  }
  pkt.ipid ??= ip4Ident(state, pkt);
  pkt.frag4 = { id: pkt.ipid, total, pieces };
  pkt.len = 20 + Math.max(...pieces.map((q) => q.n));
  return pieces.length;
}

export function forward(state, ctx, startId, pkt) {
  const { log, hops } = ctx;
  let dev = state.devices[startId];
  let inIf = null;
  const drop = (reason) => {
    log.push({ dev: dev.id, kind: 'drop', text: reason });
    return { ok: false, dev: dev.id, reason, vrf: vrfOf(inIf), rxIf: inIf }; // vrf：封包進來的那個介面屬於哪個 VRF（回 ICMP 錯誤訊息時要查那張路由表）；rxIf：從哪個介面進來的
  };
  let twinWhy = ''; // 訊框被送到另一張用同一個 MAC 的網卡那裡（見 macTwin）
  if ((state.down || {})[dev.id]) return drop(`${dev.name} 已經關機`);
  if (state.rt.rommon && state.rt.rommon[dev.id]) return drop(`${dev.name} 停在 ROMMON，沒有開機成功：${state.rt.rommon[dev.id]}`);
  if (state.rt.booting && state.rt.booting[dev.id] > 0) return drop(`${dev.name} 還在開機中（還要 ${Math.ceil(state.rt.booting[dev.id])} 秒）`);
  if (state.rt.off[dev.id]) return drop((state.rt.offWhy || {})[dev.id] || `${dev.name} 沒有電 — 它需要接在有 PoE 供電的連接埠上`);
  const seen = new Map(); // 路由迴圈：這個封包從哪個介面進過哪一台（當時的 TTL）
  let lastMac = null; // 上一站送出這個訊框的 MAC（Linux 主機的 iptables LOG 印的 MAC=）
  for (let n = 0; n < 64; n++) {
    let established = false, dnat = null, ttlDead = false;
    // 路由迴圈：同一個封包第二次從同一個介面進同一台設備，之後就是一圈一圈重複到 TTL 用完。中間那幾十圈不一站一站走（紀錄與動畫會多到看不完）：
    // 算出每一圈 TTL 少多少，直接跳到最後一圈 —— TTL 在哪一台歸零、誰回 Time Exceeded，和一圈一圈走的結果一樣
    if (inIf) {
      const key = [dev.id, inIf.id, pkt.proto, pkt.src, pkt.sport, pkt.dst, pkt.dport].join('|'), was = seen.get(key);
      if (was == null) seen.set(key, pkt.ttl);
      else if (was > pkt.ttl) {
        const lap = was - pkt.ttl, laps = Math.floor((pkt.ttl - 1) / lap);
        if (laps > 0) {
          log.push({ dev: dev.id, kind: 'info', text: `路由迴圈：封包又從 ${inIf.label} 回到 ${dev.name}（繞一圈 TTL 少 ${lap}）。它會這樣一圈一圈繞到 TTL 用完：中間的 ${laps} 圈不畫了，TTL ${pkt.ttl} → ${pkt.ttl - laps * lap}` });
          pkt.ttl -= laps * lap;
        }
      }
    }
    const o = { src: pkt.src, sport: pkt.sport, dst: pkt.dst, dport: pkt.dport };
    // TTL 用完：丟掉，並且讓呼叫的人知道是誰、從哪個介面收到的（它要回 ICMP Time Exceeded；裡面夾帶的是封包剛進來時的樣子）。
    // 外層的封裝封包（ESP、VXLAN、GRE…）與 ICMP 錯誤訊息自己用完 TTL，不會有人回給原本的來源
    const ttlDrop = () => ({ ...drop('TTL 歸零，封包被丟棄（可能有路由迴圈）'),
      ...(pkt.outer || pkt.proto === 'esp' || pkt.natt || pkt.icmpErr ? {} : { ttlx: { at: dev.id, ip: inIf.rt.ip ?? null, vrf: vrfOf(inIf), pkt: { ...pkt, ...o, ttl: 1 } } }) });
    const stateful = dev.kind === 'firewall' || dev.kind === 'homerouter';
    // FortiGate 的 diagnose debug flow：記下這個封包在防火牆裡的每一步
    const tr = !QUIET && inIf ? flowTraceStart(state, dev, pkt) : null;
    const T = (fn, msg) => { if (tr) tr(fn, msg); };
    // IOS 的 debug ip packet / debug ip icmp
    const dbg = !QUIET ? debugOf(state, dev.id) : null;
    const D = (what, text) => { if (dbg && dbg[what]) debugLog(state, dev, text); };
    // 雲端的 VPC：子網路的路由表、網際網路閘道 / NAT 閘道、安全群組與網路 ACL 由 cloud.js 處理
    let cloud = null;
    if (dev.kind === 'cloud') {
      const c = cloudStep(state, ctx, dev, inIf, pkt, { findTunnel, track });
      if (c.drop) return drop(c.drop);
      if (c.done) return { ok: true, dev: dev.id };
      // VPC peering / Transit Gateway：經過雲端業者的骨幹直接到下一個 VPC（沒有實體的線）
      if (c.jump) {
        hops.push({ from: dev.id, to: c.jump.dev, fromPort: c.jump.via.id, toPort: c.jump.via.id, reply: pkt.reply, proto: pkt.proto, cloud: true });
        dev = state.devices[c.jump.dev];
        inIf = c.jump.via;
        continue;
      }
      if (!c.pass) cloud = c;
    }
    if (inIf && !cloud) {
      if (tr) {
        const n = PROTO_NUM[pkt.proto] || 0, dp = pkt.proto === 'icmp' ? (pkt.reply ? 0 : 2048) : pkt.dport;
        const extra = pkt.proto === 'icmp' ? ` type=${pkt.reply ? 0 : 8}, code=0, id=${pkt.reply ? pkt.dport : pkt.sport}, seq=1.`
          : pkt.proto === 'tcp' ? ` flag [${pkt.rst ? 'R.' : pkt.fin ? 'F.' : pkt.data ? 'P.' : pkt.ack ? '.' : pkt.reply ? 'S.' : 'S'}], seq ${pkt.rst ? 0 : pkt.seq ?? 1}, ack ${pkt.ack || pkt.reply ? pkt.ackno ?? 1 : 0}, win ${pkt.rst ? 0 : 64240}` : '';
        T('print_pkt_detail', `vd-root:0 received a packet(proto=${n}, ${fmtIp(pkt.src)}:${pkt.sport}->${fmtIp(pkt.dst)}:${dp}) tun_id=0.0.0.0 from ${inIf.id.replace(/^vpn:/, '')}.${extra}`);
      }
      const deny = pkt.mpls ? null : aclCheck(inIf.aclIn, pkt, { state, dev });
      if (deny) {
        D('packet', `IP: s=${fmtIp(pkt.src)} (${longIf(inIf.label)}), d=${fmtIp(pkt.dst)}, len ${ipLen(pkt)}, access denied`);
        return drop(`${dev.name} 的 ${inIf.label}（進入方向）：${deny}`);
      }
      const ct = ctx.ct[dev.id];
      const e = ct && ct.find((x) => x.proto === pkt.proto && x.nDst === pkt.src && x.nSrc === pkt.dst && x.nDport === pkt.sport && x.nSport === pkt.dport);
      // 同一條連線後續的封包（三向交握的 ACK）：有連線紀錄的設備直接比對紀錄，套用同樣的位址轉換，不再重新比對政策
      const flow = !pkt.reply && pkt.ack && ct && ct.find((x) => x.proto === pkt.proto && x.src === pkt.src && x.sport === pkt.sport && x.dst === pkt.dst && x.dport === pkt.dport);
      if (flow) {
        established = true;
        T('resolve_ip_tuple_fast', `Find an existing session, id-${sessId(flow)}, original direction`);
        // 看到 FIN：這條連線進入關閉中，之後的 ACK 不會讓它變回「已建立」
        flow.t = state.clock; flow.st = pkt.fin || flow.st === 'fin' ? 'fin' : 'est';
        ftpFix(dev, pkt, flow.src, flow.nSrc, log);
        pkt.src = flow.nSrc; pkt.sport = flow.nSport; pkt.dst = flow.nDst; pkt.dport = flow.nDport;
      } else if (pkt.icmpErr && ct && pkt.inner) {
        const q = pkt.inner;
        const rel = ct.find((x) => x.proto === q.proto && x.nSrc === q.src && x.nSport === q.sport && x.nDst === q.dst && x.nDport === q.dport)
          || ct.find((x) => x.proto === q.proto && ((x.src === q.dst && x.dst === q.src) || (x.nSrc === q.dst && x.nDst === q.src)));
        if (rel) {
          established = true; // 和既有連線有關的 ICMP 錯誤：有狀態的設備直接放行
          if (rel.nSrc === q.src && rel.nSport === q.sport && rel.src !== rel.nSrc) {
            log.push({ dev: dev.id, kind: 'nat', text: `NAT 還原：ICMP 錯誤訊息裡夾帶的原始封包是 ${fmtIp(q.src)}，送回內部的 ${fmtIp(rel.src)}` });
            pkt.dst = rel.src; pkt.inner = { ...q, src: rel.src, sport: rel.sport };
          }
        }
      } else if (e && pkt.reply) {
        established = !e.zbfPass;
        T('resolve_ip_tuple_fast', `Find an existing session, id-${sessId(e)}, reply direction`);
        if (e.nSrc !== e.src) T('__ip_session_run_tuple', `DNAT ${fmtIp(pkt.dst)}:${pkt.dport}->${fmtIp(e.src)}:${e.sport}`);
        e.t = state.clock; // 有封包經過，閒置的計時重新開始
        if (pkt.rst) { e.st = 'fin'; e.rst = true; } // 對方回 RST：連線被拒絕，這條紀錄很快就會被清掉
        else if (pkt.fin) e.st = 'fin'; // 對方的 FIN：關閉中
        if (e.src !== pkt.dst || e.dst !== pkt.src) {
          log.push({ dev: dev.id, kind: 'nat', text: `NAT 還原：${fmtIp(pkt.src)} → ${fmtIp(pkt.dst)}　改回　${fmtIp(e.dst)} → ${fmtIp(e.src)}` });
        }
        ftpFix(dev, pkt, e.nDst, e.dst, log);
        pkt.src = e.dst; pkt.sport = e.dport; pkt.dst = e.src; pkt.dport = e.sport;
      } else if (!pkt.reply) {
        const sn = (dev.staticNat || []).find((x) => parseIp(x.pub || '') === pkt.dst && parseIp(x.priv || '') != null && (!x.extIf || (inIf && inIf.id === x.extIf)));
        if (sn && dev.kind === 'router' && inIf && !inIf.nat && !inIf.natOut) {
          // 從 inside 進來、要找靜態 NAT 的公用位址（NAT hairpin / loopback）：IOS 不轉換，封包到不了伺服器
          return drop(`${dev.name} 從 inside 介面 ${inIf.label} 收到要給 ${sn.pub} 的封包：傳統的 inside / outside NAT 只轉換「從 outside 介面進來」的封包，這個位址只是路由器替靜態 NAT 回應 ARP 的別名，封包到不了伺服器（NAT hairpin 不通）。內部的人要用內部位址連（內部 DNS 回私有位址：split DNS）`);
        }
        dnat = sn ? { ip: parseIp(sn.priv), port: pkt.dport, stat: true } : matchPortForward(dev, inIf, pkt) || relDnat(state, ctx, dev, pkt) || nattMap(state, dev, pkt) || ltmPick(state, dev, pkt);
        // 負載平衡器：virtual server 沒有可用的成員（連線被重設）。ctx.vsHold：用戶端交握的 ACK 到了（BIG-IP 先收下連線，接著才回 RST）
        // TCP 的 SYN 先不寫進追蹤紀錄：BIG-IP 是先收下連線（SYN-ACK），交握完成才重設 —— 那幾步由 transact 接著做，原因寫在 RST 那裡
        if (dnat && dnat.drop) {
          if (ctx.vsHold) return { ok: false, dev: dev.id, held: true, reason: dnat.drop };
          const syn = pkt.proto === 'tcp' && !pkt.ack && !pkt.reply && dev.kind === 'lb' && ctx.vsLater;
          return { ...(syn ? { ok: false, dev: dev.id, reason: dnat.drop, vrf: vrfOf(inIf), rxIf: inIf } : drop(dnat.drop)), reset: true };
        }
        if (dnat) {
          sess(dev, { act: 'dnat', proto: pkt.proto, src: pkt.src, sport: pkt.sport, dst: pkt.dst, dport: pkt.dport, ndst: dnat.ip, ndport: dnat.port });
          log.push({ dev: dev.id, kind: 'nat', text: dnat.lb ? pickText(dnat, pkt) : dnat.stat ? `靜態 NAT：目的位址 ${fmtIp(pkt.dst)} 換成 ${fmtIp(dnat.ip)}` : dnat.natt ? `NAT 還原（NAT-T）：UDP 4500 的轉換一直有 IPsec 的封包在用，${fmtIp(pkt.dst)}:4500 轉回裡面的 ${fmtIp(dnat.ip)}:4500`
            : dnat.alg && ctx.rel.tftp ? `TFTP：${dev.name} 看過送到 UDP 69 的要求（${dev.kind === 'firewall' ? 'session helper' : 'NAT 的 ALG'}），知道伺服器會從新的埠回來，照那個要求的位址轉換把 ${fmtIp(pkt.dst)}:${pkt.dport} 轉給 ${fmtIp(dnat.ip)}:${dnat.port}`
            : dnat.alg ? `FTP 的資料連線：${dev.name} 看得懂 FTP 的控制連線（${dev.kind === 'firewall' ? 'session helper' : 'NAT 的 ALG'}），知道這個埠是剛才講好的資料連線，照控制連線的位址轉換把 ${fmtIp(pkt.dst)}:${pkt.dport} 轉給 ${fmtIp(dnat.ip)}:${dnat.port}` : `連接埠轉發：${fmtIp(pkt.dst)}:${pkt.dport} → ${fmtIp(dnat.ip)}:${dnat.port}` });
          pkt.dst = dnat.ip; pkt.dport = dnat.port;
        }
      }
      // 例外：骨幹路由器自己回的 ICMP 錯誤（來源在 100.64.0.0/10，業者之間共用的位址）不是客戶沒做 NAT 漏出來的封包，別家業者照樣轉送 —— traceroute 才看得到那幾站
      if (dev.kind === 'internet' && !pkt.reply && isPrivate(pkt.src) && !(pkt.icmpErr && (pkt.src >>> 22) === 0x191)) {
        return drop(`來源 ${fmtIp(pkt.src)} 是私有 IP，ISP 直接丟棄 — 出口路由器沒有做 NAT`);
      }
      // 業者內部故障：線路的燈號正常、ISP 那一端的閘道也回應，但封包再也出不去（只看介面狀態的備援偵測不到）
      if (dev.kind === 'internet' && dev.inet.fault && !dev.ifaces.some((i) => i.rt.ip === pkt.dst)) {
        return drop(`${dev.name} 的骨幹故障：封包到了業者那一端就出不去（線路燈號正常，介面沒有 down）`);
      }
      // 業者的 DDoS 防護：客戶送來的 Flowspec 規則、清洗中心
      if (dev.kind === 'internet' && dev.inet.ddos) { const why = ddosDrop(state, dev, pkt); if (why) return drop(why); }
      if (isLocal(dev, pkt.dst, vrfOf(inIf))) {
        if (dev.kind === 'router' && !pkt.reply && !pkt.toSock && zbfActive(dev)) {
          const z = zbfCheck(dev, inIf, null, pkt, zbfAcl(dev));
          if (!z.ok) return drop(z.reason);
        }
        T('vf_ip_route_input_common', `find a route: flag=84000000 gw-${fmtIp(pkt.dst)} via root`);
        // Linux 主機：封包先過自己的 netfilter（iptables / nft / ufw 的規則）—— raw、mangle、nat 的 PREROUTING，再來 filter 的 INPUT
        if (hasNf(dev)) {
          const v = nfHook(state, dev, 'in', pkt, { in: inIf.id, smac: lastMac, dmac: inIf.rt.mac });
          if (v && v.v === 'DROP') return drop(nfWhy(dev, v));
          // REJECT：核心回 ICMP 錯誤（或 TCP RST）給送來的人 —— 只有新連線的第一個封包才由 transact 接著送回去；回應、ICMP 錯誤訊息被 REJECT 掉，對方看到的和 DROP 一樣
          if (v && v.v === 'REJECT') {
            if (pkt.reply || pkt.icmpErr || (pkt.ack && !pkt.lone) || pkt.fin || pkt.data || pkt.bulk || pkt.rst) return drop(nfWhy(dev, v));
            const reason = nfWhy(dev, v);
            log.push({ dev: dev.id, kind: 'drop', text: reason });
            return { ok: false, dev: dev.id, reason, fwRej: v.x.with || 'icmp-port-unreachable', vrf: vrfOf(inIf), rxIf: inIf };
          }
          // nat 表的 REDIRECT / DNAT 到自己：改的是要交給哪一個埠
          // （往容器的 DNAT 在下面的 dockerDeliver 交給容器：它照發佈的埠找得到是哪一個）
          const to = v && v.nat && !v.fwd ? (v.nat.j === 'REDIRECT' ? { port: v.nat.x.port ?? null } : v.nat.j === 'DNAT' ? natTo(v.nat.x.to) : null) : null;
          if (to && to.port != null && to.port !== pkt.dport) {
            log.push({ dev: dev.id, kind: 'nat', text: `${dev.name} 的 iptables（nat 表 ${v.nat.chain} 鏈的 ${v.nat.j}）：目的埠 ${pkt.dport} 換成 ${to.port}` });
            pkt.dport = to.port;
          }
          if (v && v.fwd && v.F) log.push({ dev: dev.id, kind: 'nat', text: `${dev.name} 的 iptables（nat 表 DOCKER 鏈的 DNAT）：目的 ${fmtIp(pkt.dst)}:${pkt.dport} 換成容器的 ${fmtIp(v.F.dst)}:${v.F.dport}，從 docker0 轉送過去（走 FORWARD 鏈）` });
        }
        // 這個服務正被 SYN flood 塞滿：新的連線排不進半開連線的佇列
        const fl = floodedWhy(state, dev, pkt) || cpWhy(state, dev, pkt);
        const r = fl ? { ok: false, dev: dev.id, reason: fl } : deliver(dev, inIf, pkt, state);
        if (!r.ok) { log.push({ dev: dev.id, kind: 'drop', text: r.reason }); T('fw_local_in_handler', 'iprope_in_check() check failed on policy 0, drop'); }
        else if (pkt.proto !== 'esp') {
          D('packet', `IP: s=${fmtIp(pkt.src)} (${longIf(inIf.label)}), d=${fmtIp(pkt.dst)} (${longIf(inIf.label)}), len ${ipLen(pkt)}, rcvd 3`);
          if (pkt.proto === 'icmp') D('icmp', pkt.reply ? `ICMP: echo reply rcvd, src ${fmtIp(pkt.src)}, dst ${fmtIp(pkt.dst)}, topology BASE, dscp 0 topoid 0` : `ICMP: echo reply sent, src ${fmtIp(pkt.dst)}, dst ${fmtIp(pkt.src)}, topology BASE, dscp 0 topoid 0`);
        }
        // 外層的封裝封包（VXLAN、NAT-T…）打到沒在聽的埠：那是封裝的那兩台之間的事，不是原本的來源會收到的錯誤
        if (r.closed && (pkt.outer || pkt.natt)) delete r.closed;
        return r.ok ? r : { ...r, vrf: vrfOf(inIf), rxIf: inIf };
      }
      if (!dev.routing) return drop(`${dev.name} 收到不是給自己的封包（目的 ${fmtIp(pkt.dst)}），它不是路由器所以直接丟棄${twinWhy ? '。' + twinWhy : ''}`);
      // ACI：從 iVXLAN 拆出來的封包，TTL 在進入 fabric 的那台 Leaf 已經處理過了
      // TTL 減到 0 就不轉送了。但「沒有路由」檢查得比它早（回的是 Destination Unreachable，traceroute 上那一台只出現一次），所以等查完路由才真的丟
      ttlDead = !(inIf.bind && inIf.bind.t === 'aci') && --pkt.ttl <= 0;
      if (!pkt.reply && !pkt.ack && !pkt.icmpErr && pkt.proto !== 'esp' && !pkt.natt && !pkt.outer) ctx.l3.push({ dev: dev.id, ip: inIf.rt.ip });
    } else if (!cloud && isLocal(dev, pkt.dst, dev.id === ctx.vrfDev ? ctx.vrf : '')) {
      return { ok: true, dev: dev.id };
    }
    // 從網際網路（業者那一邊）出發的封包：一出發就經過業者的邊界，Flowspec 與清洗中心在這裡處理
    if (!inIf && dev.kind === 'internet' && dev.inet.ddos) { const why = ddosDrop(state, dev, pkt); if (why) return drop(why); }

    // VPN：符合通道的本地 / 遠端網段就加密後送給對端
    let tun = cloud ? cloud.tunnel || null : pkt.proto !== 'esp' && !pkt.natt && findTunnel(dev, pkt);
    if (tun && dev.kind === 'router' && inIf && !pkt.reply && tun.up) {
      // 路由器的處理順序是「先 NAT，再比對要不要加密」。來源位址一旦被換掉，就不再符合 VPN 的加密範圍
      const wan = lookupRoute(dev, tun.peerIp);
      if (wan && wan.iface !== inIf && wan.iface.nat && natPermits(dev, wan.iface, pkt)) {
        log.push({ dev: dev.id, kind: 'info', text: `注意：${dev.name} 會先做 NAT 再檢查 VPN。這個封包的來源會被換成 ${wan.iface.label} 的位址，就不符合通道「${tun.name}」的加密範圍了 — 往對端內網的流量要設成 NAT 例外` });
        tun = null;
      }
    }
    // 已經建立的連線，半路上的封包來到防火牆時連線表裡卻沒有它（閒置太久被移除了）：FortiGate 不會把它當成新連線
    if (tr && !established && !pkt.reply && !ctx.mid) T('init_ip_session_common', `allocate a new session-${sessId({ proto: pkt.proto, ...o })}, tun_id=0.0.0.0`);
    const lostSession = () => (T('ip_session_handler', 'no session matched'), drop(pkt.lone ? `${dev.name} 的連線表裡沒有這條連線：不是 SYN 開頭的 TCP 封包（${pkt.th ? thFlags(pkt.th) : '只有 ACK'}），有狀態的防火牆直接丟掉` : haLostNote(state, dev) || `${dev.name} 的連線表裡已經沒有這條連線：閒置超過 ${sessionTtl(dev, { proto: 'tcp', st: 'est' })} 秒就會被移除。防火牆不會讓半路出現、不是 SYN 的 TCP 封包通過，直接丟棄 (no session matched)`));
    if (tun && ttlDead) return ttlDrop();
    if (tun) {
      if (!tun.up) return drop(`VPN 通道「${tun.name}」沒有建立：${tun.why}`);
      if (inIf && !established && (ctx.mid || pkt.lone) && dev.kind === 'firewall') return lostSession();
      T('vf_ip_route_input_common', `find a route: flag=04000000 gw-${fmtIp(tun.peerIp)} via ${tun.name}`);
      if (inIf && !established) {
        const relT = !pkt.reply ? relCtl(state, ctx, dev) : null; // FTP 的資料連線：session helper 已經替它開好洞
        const v = relT && ftpPinhole(dev, relT, ctx) ? { ok: true, helper: true, rule: relT.rule || 0 } : filter(dev, inIf, tun.iface, pkt, dnat);
        T('fw_forward_handler', v.ok ? `Allowed by Policy-${v.rule || 0}:` : `Denied by forward policy check (policy ${v.rule || 0})`);
        if (stateful) sess(dev, { act: v.ok ? 'allow' : 'deny', proto: pkt.proto, ...o, rule: v.rule || 0, inIf: inIf.label, outIf: tun.iface.label });
        if (!v.ok) { denyLog(state, dev, pkt, o, inIf, tun.iface, v.rule); return drop(v.reason); }
        if (v.rule) log.push({ dev: dev.id, kind: 'fwd', text: `符合政策 #${v.rule}，放行（${inIf.label} → ${tun.iface.label}）` });
        policyMss(ctx, dev, v.rule, pkt, log);
        if (!pkt.reply && stateful) track(state, ctx, dev, { proto: pkt.proto, ...o, nSrc: pkt.src, nSport: pkt.sport, nDst: pkt.dst, nDport: pkt.dport, inIf: inIf.label, outIf: tun.iface.label, rule: v.rule || 0 });
      }
      const ssl = !tun.cfg; // 遠端存取是 SSL-VPN（包在 TLS 裡），站對站是 IPsec（包在 ESP 裡）
      let espLen;
      if (!ssl && !cloud && (dev.kind === 'router' || dev.kind === 'firewall')) {
        const wan = lookupRoute(dev, tun.peerIp);
        const wm = wan ? ipMtu(state, dev, wan.iface) : MTU_DEF, tm = wm - IPSEC_OVERHEAD;
        // 加密前的 SYN 也會被 WAN 介面上的 ip tcp adjust-mss 改小
        if (pkt.proto === 'tcp' && !pkt.ack && !pkt.bulk) ctx.mssClamp = Math.min(ctx.mssClamp ?? Infinity, mssClampOf(state, dev, inIf, wan && wan.iface));
        if (ipLen(pkt) > tm) {
          if (pkt.df) {
            const reason = `${dev.name} 要把 ${ipLen(pkt)} 位元組的封包送進 VPN 通道「${tun.name}」：加密後多了 ${IPSEC_OVERHEAD} 位元組的標頭，會超過 ${wan ? wan.iface.label : 'WAN'} 的 MTU ${wm}（通道裡最多只能放 ${tm}）。封包設了 DF 不能分段，只好丟掉`;
            log.push({ dev: dev.id, kind: 'drop', text: reason });
            if (!inIf) return { ok: false, dev: dev.id, local: true, mtu: tm, reason };
            return { ok: false, dev: dev.id, reason, ptb: { at: dev.id, mtu: tm, vrf: vrfOf(inIf), pkt: { ...pkt }, ...(unreachMuted(dev, inIf) ? { muted: inIf } : {}) } };
          }
          const len0 = ipLen(pkt), again = !!pkt.frag4, n = fragment4(state, pkt, tm);
          log.push({ dev: dev.id, kind: 'info', text: again ? `加密前先分段：進來的已經是切過的封包，最大的一片 ${len0} 位元組加上 IPsec 的標頭會超過 MTU ${wm}，太大的那幾片再各自切開（每片最多 ${tm}），一共 ${n} 片，再分別加密`
            : `加密前先分段：${len0} 位元組加上 IPsec 的標頭會超過 MTU ${wm}，先切成 ${n} 片（每片最多 ${tm}）再分別加密` });
        }
        espLen = ipLen(pkt) + IPSEC_OVERHEAD;
      }
      T('ipsecdev_hard_start_xmit', `enter IPsec interface-${tun.name}`);
      T('esp_output4', `IPsec encrypt/auth`);
      T('ipsec_output_finish', `send to ${fmtIp(tun.peerIp)} via intf-${tun.cfg && tun.cfg.wan ? tun.cfg.wan : 'wan1'}`);
      log.push({ dev: dev.id, kind: 'vpn', text: `加密：整個封包包進 ${ssl ? 'TLS（SSL-VPN 的 TCP 連線）' : 'ESP'}，外層位址 ${fmtIp(tun.localIp)} → ${fmtIp(tun.peerIp)}` });
      if (tun.natT) log.push({ dev: dev.id, kind: 'vpn', text: `NAT-T：中間有 NAT，ESP 再包進 UDP 4500（${fmtIp(tun.localIp)}:4500 → ${fmtIp(tun.peerIp)}:4500）才穿得過 PAT` });
      const r = forward(state, ctx, dev.id, { ...(tun.natT ? { proto: 'udp', sport: 4500, dport: 4500, natt: true } : { proto: 'esp', sport: 0, dport: 0 }), src: tun.localIp, dst: tun.peerIp, ttl: 64, reply: pkt.reply, ssl, spi: hash(dev.id + '/' + tun.name), ...(espLen ? { len: espLen + (tun.natT ? 8 : 0) } : {}),
        // 切開的封包每一片各自加密：WAN 上是好幾個 ESP
        ...(espLen && pkt.frag4 ? { burst: pkt.frag4.pieces.map((q) => 20 + q.n + IPSEC_OVERHEAD + (tun.natT ? 8 : 0)) } : {}) });
      if (!r.ok) {
        if (!tun.stale) return r;
        return drop(`VPN 通道「${tun.name}」在 ${dev.name} 上看起來還是 Up（SA 還沒過期），封包照樣加密送了出去，但對端已經失聯：${tun.stale.why}。${dev.name} 還要 ${fmtDur(tun.stale.until - state.clock)} 才會發現${tun.stale.dpd ? '（DPD 探測中）' : '（沒有設定 keepalive，只能等 SA 到期）'}`);
      }
      if (!QUIET && tun.cfg) {
        // 加密、解密的封包數（show crypto ipsec sa 的 #pkts encaps / decaps）
        const sa1 = state.dyn.sa[dev.id + '/' + tun.name], sa2 = r.tun && state.dyn.sa[r.dev + '/' + r.tun.name];
        if (sa1) sa1.tx++;
        if (sa2) sa2.rx++;
      }
      dev = state.devices[r.dev];
      inIf = r.tun.iface;
      log.push({ dev: dev.id, kind: 'vpn', text: `解密：還原出內層封包 ${fmtIp(pkt.src)} → ${fmtIp(pkt.dst)}（從 ${inIf.label} 進來）` });
      continue;
    }

    if (dev.kind === 'internet' && isPrivate(pkt.dst)) {
      return drop(`${fmtIp(pkt.dst)} 是私有 IP，在網際網路上無法路由（上一台路由器把它交給了預設路由 — 是不是少了通往這個網段的路由或 VPN？）`);
    }

    // 自己送出的封包：ping vrf X 指定的 VRF 只套用在發出 ping 的那一台（回應的那一台用它自己的全域路由表）
    const srcIf = !inIf && dev.id !== ctx.vrfDev && dev.routing ? dev.ifaces.find((i) => i.rt && i.rt.ip === pkt.src && vrfOf(i)) : null;
    // 貼了標籤的外層封包（mpls）走全域的路由表：ping vrf 從 PE 自己送出去時，ctx.vrf 說的是裡面那一層
    const vrfNow = inIf ? vrfOf(inIf) : pkt.proto === 'mpls' ? '' : dev.id === ctx.vrfDev ? ctx.vrf : srcIf ? vrfOf(srcIf) : '';
    // 政策路由：介面上的 ip policy route-map（路由器自己送出的封包看 ip local policy route-map）先決定下一站，沒有符合才查路由表
    const pbrName = cloud ? null : inIf ? inIf.policyRm : dev.localPolicy;
    // 主機的目的地快取：之前收到 ICMP Redirect 的目的地，直接送給 Redirect 指定的下一站
    const rdRoute = !inIf && !cloud && dev.kind === 'host' && !vrfNow ? redirectRoute(state, dev, pkt.dst) : null;
    if (rdRoute) log.push({ dev: dev.id, kind: 'info', text: `${dev.name} 的目的地快取：之前收到 ${state.devices[rdRoute.redirect.by] ? state.devices[rdRoute.redirect.by].name : '路由器'} 的 ICMP Redirect，往 ${fmtIp(pkt.dst)} 直接送給 ${fmtIp(rdRoute.via)}（不經過預設閘道）` });
    // FortiGate 的政策路由（config router policy）：比路由表、SD-WAN 規則都先看
    const fgPr = !cloud && dev.kind === 'firewall' && (dev.proutes || []).length && !vrfNow ? prouteLookup(dev, inIf, pkt, (text) => log.push({ dev: dev.id, kind: 'info', text })) : null;
    if (fgPr) hit(fgPr.e);
    let route = (fgPr && fgPr.route) || (pbrName && pbrRoute(dev, pbrName, pkt, vrfNow, log)) || (cloud ? cloud.out : rdRoute || (!inIf && pkt.oif && lookupRouteOn(dev, pkt.dst, pkt.oif, vrfNow)) || (!inIf && pkt.outer && loopedTun(dev) && lookupNoTun(dev, pkt.dst, vrfNow)) || lookupRoute(dev, pkt.dst, pkt.src, vrfNow, true, pkt));
    // SD-WAN：查到的是 SD-WAN 的預設路由，就由 SD-WAN 規則挑成員（沒有符合的規則：照來源位址分散）
    if (route && route.sdwan != null) {
      const pk = sdwanPick(state, dev, pkt);
      if (pk && pk.route) { route = pk.route; log.push({ dev: dev.id, kind: 'info', text: pk.why }); }
      else if (pk && !pk.route) return drop(`${dev.name}：${pk.why}`);
    }
    if (!route) {
      D('packet', `IP: s=${fmtIp(pkt.src)} (${inIf ? longIf(inIf.label) : 'local'}), d=${fmtIp(pkt.dst)}, len ${ipLen(pkt)}, unroutable`);
      // VXLAN EVPN 的租戶 VRF：說得出是哪一台的哪個 VRF 有這個網段、為什麼沒有匯入
      return drop((vrfNow && evpnVrfWhy(state, dev, vrfNow, pkt.dst)) || noRouteReason(state, dev, pkt.dst));
    }
    // ACI：同一個 BD 裡橋接到別台 Leaf 的封包不算一站（TTL 不變，見下面包進 iVXLAN 的地方）：TTL 只剩 1 也照樣送得到
    if (ttlDead && route.aci && !pkt.aci) { const s = epgOfIf(inIf), e = route.aci.ep; if (s && e && s.tenant === e.tenant && s.bd === e.bd) ttlDead = false; }
    if (ttlDead) return ttlDrop();
    // Linux 主機自己送出的封包：查完路由之後過自己的 netfilter（OUTPUT、POSTROUTING）。被 DROP 的話，送出的程式馬上拿到 EPERM（Operation not permitted）；
    // 被 REJECT 的話，核心回 ICMP 錯誤（或 RST）給自己。線上什麼都看不到（tcpdump 抓不到）。
    // 程式自己組好乙太網路訊框、從 packet socket 直接送的（nmap --send-eth、ARP ping）不經過 IP 層，netfilter 看不到
    if (!inIf && hasNf(dev) && !pkt.outer && !pkt.arpProbe && !pkt.rawEth) {
      const v = nfHook(state, dev, 'out', pkt, { out: route.iface ? route.iface.id : '' });
      if (v && v.v !== 'ACCEPT') {
        const reason = nfWhy(dev, v);
        log.push({ dev: dev.id, kind: 'drop', text: reason });
        return { ok: false, dev: dev.id, reason, ...(v.v === 'DROP' ? { eperm: true } : { selfRej: v.x.with || 'icmp-port-unreachable' }) };
      }
    }
    if (route.rtbh) {
      const cust = state.devices[route.rtbh];
      return drop(`${dev.name} 把往 ${fmtIp(pkt.dst)} 的封包丟掉了：${cust ? cust.name : '客戶'} 用 BGP 發布了 ${fmtIp(route.net)}/${route.bits}，帶著黑洞的 community 65535:666（RTBH）。往這個位址的流量在業者的網路裡就被丟掉，不會再進客戶的線路 —— 代價是它從外面完全連不到`);
    }
    if (route.null0) {
      D('packet', `IP: s=${fmtIp(pkt.src)} (${inIf ? longIf(inIf.label) : 'local'}), d=${fmtIp(pkt.dst)} (Null0), len ${ipLen(pkt)}, discard`);
      // SD-Access 的 border：fabric 的 IP pool 是 LISP 裝的 Null0 路由，註冊過的端點才有 /32 的 map-cache
      if (route.sda) return drop(`${dev.name}：${fmtIp(pkt.dst)} 在 fabric 的 IP pool ${fmtIp(route.net)}/${route.bits} 裡，但 map-resolver 回的是 Negative Map-Reply —— 沒有任何 edge 註冊這個端點（control plane 上 show lisp site 看不到它），封包丟掉`);
      // null0：丟棄路由丟掉的 —— IOS 會回 ICMP host unreachable 給來源（見 unreachWould）
      return { ...drop(`${dev.name}：往 ${fmtIp(pkt.dst)} 最符合的路由是 ${fmtIp(route.net)}/${route.bits} → Null0（${route.type === 'S' ? '靜態的丟棄路由' : '彙總自動產生的丟棄路由：彙總的範圍裡沒有這個位址更明確的路'}），封包在這裡丟掉${isNexus(dev) ? '（NX-OS 往 Null0 的封包在硬體裡直接丟掉，不回 ICMP）' : ''}`), null0: true };
    }
    if (route.mpls && !pkt.mpls) {
      const L = route.mpls, pe = state.devices[L.pe];
      if (!pe) return drop(`${dev.name}：VPNv4 路由的 PE 不存在`);
      log.push({ dev: dev.id, kind: 'vpn', text: `MPLS L3VPN：VRF ${vrfNow} 往 ${fmtIp(pkt.dst)} 的路是 ${pe.name}（${fmtIp(L.nh)}）送來的 VPNv4 路由（RD ${L.rd}）：封包貼上 VPN 標籤 ${L.label}，外面再貼一層往 ${fmtIp(L.nh)} 的 LDP 標籤，走業者的骨幹。核心的路由器只看外層的標籤，看不到客戶的位址` });
      const r = forward(state, ctx, dev.id, { proto: 'mpls', src: ldpId(dev) ?? 0, dst: L.nh, sport: 0, dport: 0, ttl: 255, reply: pkt.reply, outer: true, mpls: { label: L.label, vrf: L.vrf }, len: ipLen(pkt) + 8 });
      if (!r.ok) return r;
      if (r.dev !== pe.id) return drop(`帶著 VPN 標籤 ${L.label} 的封包到了 ${state.devices[r.dev].name}，不是送出這條路的 ${pe.name}`);
      dev = pe;
      // 對面的 PE 自己要回 ICMP 錯誤（TTL 用完、沒有路）時，用的是這個 VRF 往目的地那個介面的位址（traceroute 上看到的就是它）
      const face = (lookupRoute(pe, pkt.dst, undefined, L.vrf) || {}).iface || pe.ifaces.find((i) => vrfOf(i) === L.vrf && i.rt && i.rt.ip != null);
      inIf = { id: 'mpls:' + L.vrf, label: `MPLS（VPN 標籤 ${L.label}）`, vrf: L.vrf, bind: { t: 'mpls' }, rt: { ip: face && vrfOf(face) === L.vrf && face.rt ? face.rt.ip : L.nh, vips: [], link: true } };
      log.push({ dev: dev.id, kind: 'vpn', text: `${pe.name} 收到：外層標籤在上一站已經拿掉（PHP），看 VPN 標籤 ${L.label} 知道是 VRF ${L.vrf}，用 ${L.vrf} 的路由表繼續轉送` });
      continue;
    }
    if (route.vx3 && !pkt.vx3) {
      const L = route.vx3, pe = state.devices[L.dev], me = dev.rt.nve;
      if (!pe || !me || !me.up) return drop(`${dev.name}：往 ${fmtIp(pkt.dst)} 的路要用 VXLAN 送給 ${fmtIp(L.nh)}，但這台的 nve1 沒有起來`);
      log.push({ dev: dev.id, kind: 'vpn', text: `VXLAN 路由：VRF ${vrfNow} 往 ${fmtIp(pkt.dst)} 的路是 ${pe.name}（VTEP ${fmtIp(L.nh)}）用 BGP EVPN 發布的。封包包進 VXLAN，VNI 寫 ${L.vni}（${pe.name} 的 VRF ${L.vrf} 的 L3VNI${L.asym ? '：和自己這個 VRF 的不一樣，誰發布路由就用誰的 VNI' : ''}），外層 ${fmtIp(me.ip)} → ${fmtIp(L.nh)}` });
      const r = forward(state, ctx, dev.id, { proto: 'udp', src: me.ip, dst: L.nh, sport: 49152 + ((pkt.src ^ pkt.dst) & 0x3fff), dport: 4789, ttl: 255, reply: pkt.reply, outer: true, len: ipLen(pkt) + 50,
        vx3: { vni: L.vni, vrf: L.vrf, inner: { proto: pkt.proto, src: pkt.src, dst: pkt.dst, sport: pkt.sport, dport: pkt.dport, reply: !!pkt.reply } } });
      if (!r.ok) return r;
      if (r.dev !== pe.id) return drop(`VNI ${L.vni} 的 VXLAN 封包到了 ${state.devices[r.dev].name}，不是發布這條路由的 ${pe.name}`);
      const rv = pe.rt.evpn && pe.rt.evpn.vrfs.find((x) => x.vni === L.vni && x.up);
      if (!rv) return drop(`${pe.name} 收到 VNI ${L.vni} 的 VXLAN 封包，但它的這個 L3VNI 沒有起來（或已經不屬於任何 VRF）：丟掉`);
      dev = pe;
      inIf = { id: 'l3vni:' + rv.name, label: `nve1（L3VNI ${L.vni}）`, vrf: rv.name, bind: { t: 'nve' }, rt: { ip: L.nh, vips: [], link: true } };
      log.push({ dev: dev.id, kind: 'vpn', text: `${pe.name} 拆開 VXLAN：VNI ${L.vni} 是 VRF ${rv.name} 的 L3VNI，用 ${rv.name} 的路由表繼續轉送` });
      continue;
    }
    // SD-Access：LISP 的 map-cache 查到的 EID（或查不到，送給 border 的 PETR）。包進 VXLAN（UDP 4789，VNI = instance-id），來源的 SGT 放在 VXLAN-GPO
    if (route.sda && !pkt.sda) {
      const L = route.sda, pe = state.devices[L.dev], my = rlocOf(dev);
      if (!pe || my == null) return drop(`${dev.name}：LISP 的路由沒有可用的 RLOC`);
      const sgt = L.petr && !inIf ? 0 : sdaSgt(dev, pkt.src, inIf && inIf.bind && inIf.bind.t === 'svi' ? inIf.bind.vlan : null);
      if (L.petr && !pkt.reply) {
        // 查不到：先送 PETR，同時 map-request 得到 Negative Map-Reply（記在 map-cache）
        const nm = nmrPrefix(state, L.iid, pkt.dst), tbl = (((state.dyn.lispNmr ||= {})[dev.id] ||= {})[L.iid] ||= []);
        if (!tbl.some((x) => x.net === nm.net && x.bits === nm.bits)) tbl.push(nm);
        log.push({ dev: dev.id, kind: 'vpn', text: `SD-Access：${dev.name} 的 map-cache 沒有 ${fmtIp(pkt.dst)}，送給 PETR（border ${pe.name}，${fmtIp(L.rloc)}），同時 map-request 得到 Negative Map-Reply（${fmtIp(nm.net)}/${nm.bits}）` });
      } else log.push({ dev: dev.id, kind: 'vpn', text: `SD-Access：VN ${vrfNow} 往 ${fmtIp(pkt.dst)} 的 map-cache 是 ${pe.name}（RLOC ${fmtIp(L.rloc)}）。封包包進 VXLAN（VNI ${L.iid}），VXLAN-GPO 帶著 SGT ${sgt}，外層 ${fmtIp(my)} → ${fmtIp(L.rloc)}` });
      const r = forward(state, ctx, dev.id, { proto: 'udp', src: my, dst: L.rloc, sport: 49152 + ((pkt.src ^ pkt.dst) & 0x3fff), dport: 4789, ttl: 255, reply: pkt.reply, outer: true, len: ipLen(pkt) + 50,
        sda: { iid: L.iid, sgt, inner: { proto: pkt.proto, src: pkt.src, dst: pkt.dst, sport: pkt.sport, dport: pkt.dport, reply: !!pkt.reply } } });
      if (!r.ok) return r;
      if (r.dev !== pe.id) return drop(`VXLAN 的封包到了 ${state.devices[r.dev].name}，不是 ${pe.name}`);
      ctx.sgtIn = { dev: pe.id, sgt, reply: !!pkt.reply, how: `${dev.name} 分類，放在 VXLAN-GPO 裡帶過來` };
      dev = pe;
      inIf = { id: 'lisp:' + L.iid, label: `LISP0.${L.iid}`, vrf: vrfNow, bind: { t: 'lisp' }, rt: { ip: L.rloc, vips: [], link: true } };
      log.push({ dev: dev.id, kind: 'vpn', text: `${pe.name} 拆開 VXLAN：VNI ${L.iid} 是 VN ${vrfNow}，用它的路由表繼續轉送` });
      continue;
    }
    // ACI：別台 Leaf 的端點（Spine 的 COOP 查得到）。ingress 的 Leaf 先查 zoning rule（來源 EPG → 目的 EPG），再包進 iVXLAN 經過 Spine 送過去
    if (route.aci && !pkt.aci) {
      const L = route.aci, pe = state.devices[L.dev], src = epgOfIf(inIf);
      if (src && !pkt.reply) {
        const z = aciZoning(state, dev, src, L.ep, pkt);
        if (z.drop) { aciDenyLog(state, dev, inIf, pkt, { ...src, vrfKey: vrfNow }); return drop(z.drop); }
        if (z.note) log.push({ dev: dev.id, kind: 'info', text: z.note });
      }
      const fp = fabricPath(state, dev.id, pe.id);
      if (!fp.ok) return drop(`ACI：${fp.why}`);
      // 同一個 BD：橋接（iVXLAN 用 BD 的 VNID、TTL 不變、來源 MAC 是主機自己的）；不同的 BD：在這台 Leaf 路由（VRF 的 VNID）
      const br = !!(src && src.tenant === L.ep.tenant && src.bd === L.ep.bd);
      const vnid = (state.rt.aci.vnid || {})[br ? `bd:${src.tenant}:${src.bd}` : vrfNow];
      if (br) {
        pkt.ttl++;
        const se = (state.rt.aci.eps || []).find((x) => x.ip === pkt.src && x.vrfKey === vrfNow);
        if (se) pkt.aciBr = se.mac;
      }
      log.push({ dev: dev.id, kind: 'vpn', text: `ACI：${dev.name} 的端點表裡 ${fmtIp(pkt.dst)} 在 ${pe.name}（TEP ${L.tep}）後面。${br ? `同一個 BD（${src.bd}）：橋接，封包包進 iVXLAN（BD 的 VNID ${vnid}` : `不同的 BD：在 ${dev.name} 路由，封包包進 iVXLAN（VRF 的 VNID ${vnid}`}${src ? `，sclass ${src.pctag}` : ''}），經過 ${state.devices[fp.spine].name} 送過去` });
      for (const h of fp.hops) hops.push({ ...h, tag: null, reply: !!pkt.reply, proto: 'udp', port: 48879 });
      dev = pe;
      inIf = { id: 'aci:' + vrfNow, label: 'tunnel（iVXLAN）', vrf: vrfNow, bind: { t: 'aci' }, rt: { ip: parseIp(L.tep), vips: [], link: true } };
      log.push({ dev: dev.id, kind: 'vpn', text: `${pe.name} 拆開 iVXLAN：${br ? `BD ${src.bd}` : `VRF ${vrfNow}`}，交給 EPG ${L.ep.tenant}:${L.ep.ap}:${L.ep.epg}` });
      continue;
    }
    // Cisco SD-WAN：OMP 學到的路（code m），封包包進 IPsec（UDP 12346）走 VPN 0 的 underlay 到對面 Edge 的 TLOC，在那裡拆開、用同一個 VPN 繼續查
    if (route.sdw && !pkt.sdw) {
      const L = route.sdw, pe = state.devices[L.dev];
      if (!pe) return drop(`${dev.name}：OMP 路由的 Edge 不存在`);
      log.push({ dev: dev.id, kind: 'vpn', text: `SD-WAN：VPN ${vrfNow} 往 ${fmtIp(pkt.dst)} 的路是 ${pe.name}（system-ip ${L.sysIp}）用 OMP 發布的。封包包進 IPsec（UDP 12346），外層 ${fmtIp(L.src)} → ${fmtIp(L.tloc)}（對面的 TLOC，color ${L.color}），走 VPN 0 的 underlay` });
      const r = forward(state, ctx, dev.id, { proto: 'udp', src: L.src, dst: L.tloc, sport: 12346, dport: 12346, ttl: 255, reply: pkt.reply, outer: true, len: ipLen(pkt) + IPSEC_OVERHEAD,
        sdw: { vrf: vrfNow, inner: { proto: pkt.proto, src: pkt.src, dst: pkt.dst, sport: pkt.sport, dport: pkt.dport, reply: !!pkt.reply } } });
      if (!r.ok) return r;
      if (r.dev !== pe.id) return drop(`SD-WAN 的 IPsec 封包到了 ${state.devices[r.dev].name}，不是 ${pe.name}`);
      if (!(pe.vrfs || {})[vrfNow]) return drop(`${pe.name} 收到 VPN ${vrfNow} 的封包，但它沒有這個 VPN：丟掉`);
      dev = pe;
      inIf = { id: 'sdw:' + vrfNow, label: `SD-WAN 通道（VPN ${vrfNow}）`, vrf: vrfNow, bind: { t: 'sdw' }, rt: { ip: L.tloc, vips: [], link: true } };
      log.push({ dev: dev.id, kind: 'vpn', text: `${pe.name} 拆開 IPsec：VPN ${vrfNow}，用它的路由表繼續轉送` });
      continue;
    }
    const outIf = route.iface;
    const nh = route.via ?? pkt.dst;
    // ICMP Redirect：從同一個介面進出、下一站和來源在同一個網段 → 照樣轉送，同時告訴來源以後直接送給下一站
    const rdr = redirectFor(state, dev, inIf, outIf, nh, pkt, startId);
    if (rdr) {
      learnRedirect(state, rdr.host, pkt.dst, rdr.gw, dev.id);
      D('icmp', `ICMP: redirect sent to ${fmtIp(pkt.src)} for dest ${fmtIp(pkt.dst)}, use gw ${fmtIp(rdr.gw)}`);
      log.push({ dev: dev.id, kind: 'info', text: `${dev.name} 從 ${inIf.label} 收到，又要從同一個介面送出去（下一站 ${fmtIp(nh)} 和 ${state.devices[rdr.host].name} 在同一個網段）：照樣轉送，同時送一個 ICMP Redirect 告訴 ${state.devices[rdr.host].name}「往 ${fmtIp(pkt.dst)} 直接送給 ${fmtIp(rdr.gw)}」，之後的封包就不再經過 ${dev.name}（介面上 no ip redirects 就不送）` });
    }
    // 路由器自己送出的封包才會出現在 debug ip packet；經過它轉送的封包由 CEF 處理，不會出現
    if (!inIf) D('packet', `IP: s=${fmtIp(pkt.src)} (local), d=${fmtIp(pkt.dst)} (${longIf(outIf.label)}), len ${ipLen(pkt)}, sending`);


    if (inIf && !established && (ctx.mid || pkt.lone) && (dev.kind === 'firewall' || (dev.kind === 'router' && zbfNeeds(dev, inIf, outIf)))) return lostSession();
    T('vf_ip_route_input_common', `find a route: flag=04000000 gw-${fmtIp(nh)} via ${outIf.id}`);
    if (inIf && !established) {
      // 連線表滿了（SYN flood 的半開連線把它塞滿）：經過這台的所有新連線都建立不起來，不只是被打的那台
      if (dev.kind === 'firewall' && !pkt.flood && !pkt.reply && sessFull(state, dev)) {
        T('fw_forward_handler', 'session table full, drop');
        return drop(`${dev.name} 的連線表滿了（${fmtCount(floodSessions(state, dev))} / ${fmtCount(SESSION_MAX[dev.model] || 700000)} 筆，幾乎都是 SYN flood 留下的半開連線）：新的連線一律建立不起來，經過這台的每一個人都受影響`);
      }
      // FTP 的資料連線：這台設備看得懂它的控制連線（FortiGate 的 session helper、ZBF 的 match protocol ftp），已經替它開好洞 —— 不再比對政策
      const rel = !pkt.reply ? relCtl(state, ctx, dev) : null, pin = !!rel && ftpPinhole(dev, rel, ctx);
      const v = pin ? { ok: true, helper: true, rule: rel.rule || 0, nat: dev.kind === 'firewall' ? !ctx.rel.rev && rel.nSrc !== rel.src : outIf.nat, ...(rel.zp ? { zbf: { pair: rel.zp, cls: rel.zcls, act: 'inspect', ftp: relName(ctx) } } : {}) }
        : filter(dev, inIf, outIf, pkt, dnat);
      T('fw_forward_handler', v.ok ? `Allowed by Policy-${v.rule || 0}:${v.nat ? ' SNAT' : ''}` : `Denied by forward policy check (policy ${v.rule || 0})`);
      if (stateful && !ctx.mid) sess(dev, { act: v.ok ? 'allow' : 'deny', proto: pkt.proto, ...o, rule: v.rule || 0, inIf: inIf.label, outIf: outIf.label });
      if (!v.ok) { denyLog(state, dev, pkt, o, inIf, outIf, v.rule); return drop(v.reason); }
      if (v.helper && dev.kind === 'firewall') log.push({ dev: dev.id, kind: 'fwd', text: ctx.rel.tftp ? `TFTP：${dev.name} 的 session helper 看過送到 UDP 69 的要求${v.rule ? `（政策 #${v.rule}）` : ''}，知道伺服器會從新的埠（${pkt.sport}）回來，先開好了洞（expectation）—— 不用另外的政策就放行（${inIf.label} → ${outIf.label}）` : `FTP 的資料連線：${dev.name} 的 session helper 在控制連線${v.rule ? `（政策 #${v.rule}）` : ''}裡看到了這條資料連線的位址與埠，先開好了洞（expectation）—— 不用另外的政策就放行（${inIf.label} → ${outIf.label}）` });
      else if (v.rule) log.push({ dev: dev.id, kind: 'fwd', text: `符合政策 #${v.rule}，放行（${inIf.label} → ${outIf.label}）` });
      policyMss(ctx, dev, v.rule, pkt, log);
      // 安全設定檔（網頁過濾、SSL 檢查）
      if (v.rule && dev.kind === 'firewall') {
        const u = utmCheck(state, dev, dev.policies[v.rule - 1], v.rule, pkt);
        if (u.note) log.push({ dev: dev.id, kind: 'info', text: u.note });
        if (u.deep) ctx.deep = { dev: dev.id, rule: v.rule };
        // ctx.l7：安全設定檔是看到內容（網址、應用程式、檔案）之後才擋的 —— 三向交握其實已經完成，用戶端不會卡在 connect 重送 SYN
        if (u.drop) { T('fw_forward_handler', `webfilter block, policy-${v.rule}`); if (u.block) ctx.wfBlock = { ...u.block, dev: dev.id }; ctx.l7 = true; return drop(u.drop); }
        const ai = appIpsCheck(dev, dev.policies[v.rule - 1], v.rule, pkt);
        if (ai.note) log.push({ dev: dev.id, kind: 'info', text: ai.note });
        if (ai.drop) { T('fw_forward_handler', `${ai.ips ? 'IPS' : 'application control'} block, policy-${v.rule}`); ctx.l7 = true; return drop(ai.drop); }
        const avr = avCheck(state, dev, dev.policies[v.rule - 1], v.rule, pkt);
        if (avr.note) log.push({ dev: dev.id, kind: 'info', text: avr.note });
        if (avr.drop) { T('fw_forward_handler', `antivirus block, policy-${v.rule}`); ctx.l7 = true; return drop(avr.drop); }
        const efr = emailCheck(state, dev, dev.policies[v.rule - 1], v.rule, pkt);
        if (efr.note) log.push({ dev: dev.id, kind: efr.tag ? 'warn' : 'info', text: efr.note });
        if (efr.drop) { T('fw_forward_handler', `emailfilter block, policy-${v.rule}`); ctx.l7 = true; return drop(efr.drop); }
        if (efr.tag) ctx.mailTag = { ...efr.tag, dev: dev.id };
        const pol = dev.policies[v.rule - 1];
        if (pol && pol.utm && pol.dnsf && (pkt.proto === 'udp' || pkt.proto === 'tcp') && pkt.dport === 53 && !pkt.reply) ctx.dnsf = { dev: dev.id, rule: v.rule };
        // 要過安全檢查引擎的連線：傳輸速率受這台 FortiGate 的 Threat Protection 規格限制（Active-Active 分給兩台）
        if (utmHeavy(pol) && !pkt.reply && !(ctx.utm || []).some((u) => u.dev === dev.id)) (ctx.utm ||= []).push({ dev: dev.id, rule: v.rule });
      }
      // ACI：同一台 Leaf 上、不同 EPG 之間（從一個 VLAN 介面進來、另一個出去）照 zoning rule
      if (outIf && outIf.aci && inIf && inIf.aci && outIf !== inIf && !pkt.reply) {
        const z = aciZoning(state, dev, inIf.aci, outIf.aci, pkt);
        if (z.drop) { aciDenyLog(state, dev, inIf, pkt, { ...inIf.aci, vrfKey: vrfNow }); return drop(z.drop); }
        if (z.note) log.push({ dev: dev.id, kind: 'info', text: z.note });
      }
      // TrustSec：目的地接在這台的 VLAN 上（出去的這一台）時，比對「來源 SGT → 目的 SGT」的 SGACL
      // SGACL 沒有連線的狀態：回覆的封包一樣要比對（方向相反的那一格）
      if (dev.cts && dev.cts.enforce && outIf && outIf.bind.t === 'svi') {
        const sg = sgaclCheck(state, dev, ctx.hops, pkt, outIf.bind.vlan, ctx.sgtIn && ctx.sgtIn.dev === dev.id && ctx.sgtIn.reply === !!pkt.reply ? ctx.sgtIn : null);
        if (sg.note) log.push({ dev: dev.id, kind: 'info', text: sg.note });
        if (sg.drop) return drop(sg.drop);
      }
      if (v.zbf && v.zbf.ftp) log.push({ dev: dev.id, kind: 'fwd', text: `ZBF：zone-pair ${v.zbf.pair} 的 class ${v.zbf.cls} 有 match protocol ${v.zbf.ftp.toLowerCase()}（inspect）—— ${v.zbf.ftp === 'TFTP' ? `路由器看過送到 UDP 69 的要求，替伺服器從新的埠（${pkt.sport}）回來的資料開了洞` : `路由器看得懂 FTP 的控制連線，替它的資料連線（埠 ${pkt.dport}）開了洞`}，不用另外的 zone-pair` });
      else if (v.zbf) log.push({ dev: dev.id, kind: 'fwd', text: `ZBF：zone-pair ${v.zbf.pair} 的 class ${v.zbf.cls} → ${v.zbf.act}${pkt.reply ? '' : v.zbf.act === 'inspect' ? '（記下連線，回程自動放行）' : '（無狀態：回程要另外放行）'}` });
      if (!pkt.reply) {
        let nSrc = pkt.src;
        const st = (dev.staticNat || []).find((x) => parseIp(x.priv || '') === pkt.src && outIf.rt.vips.includes(parseIp(x.pub || '')));
        const pp = !st && outIf !== inIf ? natPoolPick(state, dev, outIf, pkt) : null;
        if (pp && pp.drop) return drop(pp.drop);
        if (st) nSrc = parseIp(st.pub); // 靜態 NAT 的主機固定用自己的公用 IP 出去
        else if (rel && ctx.rel.rev && relAlg(ctx, dev) && rel.nDst !== rel.dst && pkt.src === rel.nDst) nSrc = rel.dst; // FTP 主動模式：伺服器在這台的 NAT 後面，它連出去的資料連線來源換成用戶端當初連的那個位址
        else if (pp) {
          if (pp.pat && pkt.proto === 'esp' && !pkt.ssl) return drop(`${dev.name} 用位址池 ${pp.pool} 做 PAT（overload）：ESP 封包沒有連接埠號碼，沒辦法轉換。兩端要用 NAT-T`);
          nSrc = pp.ip;
        } else if (v.lbSnat && outIf.rt.ip != null) {
          nSrc = outIf.rt.ip; // BIG-IP 的 SNAT Automap：換成出去那個 VLAN 的 self IP
        } else if (v.nat && (outIf !== inIf || dev.kind === 'firewall') && outIf.rt.ip != null && natPermits(dev, outIf, pkt)) {
          // ESP（IP 協定 50）沒有連接埠號碼：PAT（多對一）沒辦法替它轉換。家用路由器多半有「IPsec passthrough」可以讓一條通過
          if (pkt.proto === 'esp' && !pkt.ssl && dev.kind !== 'homerouter') return drop(`${dev.name} 做的是 PAT（多個位址共用 ${outIf.label} 的位址）：ESP 封包沒有連接埠號碼，PAT 沒辦法替它轉換，只好丟掉。中間有 NAT 時兩端都要用 NAT-T（ESP 包在 UDP 4500 裡）`);
          nSrc = outIf.rt.ip;
        }
        if (nSrc !== pkt.src || dnat || stateful || v.zbf) {
          track(state, ctx, dev, { proto: pkt.proto, ...o, nSrc, nSport: pkt.sport, nDst: pkt.dst, nDport: pkt.dport, inIf: inIf.label, outIf: outIf.label, rule: v.rule || 0, ...(v.zbf ? { zp: v.zbf.pair, zcls: v.zbf.cls, ...(v.zbf.act === 'pass' ? { zbfPass: true } : {}) } : {}) });
        }
        if (nSrc !== pkt.src) {
          T('__ip_session_run_tuple', `SNAT ${fmtIp(pkt.src)}->${fmtIp(nSrc)}:${pkt.sport}`);
          sess(dev, { act: 'snat', proto: pkt.proto, src: pkt.src, sport: pkt.sport, nsrc: nSrc, dst: pkt.dst, dport: pkt.dport });
          log.push({ dev: dev.id, kind: 'nat', text: v.lbSnat ? `SNAT Automap：來源位址 ${fmtIp(pkt.src)} 換成 ${dev.name} 的 self IP ${fmtIp(nSrc)}（${outIf.label}），成員的回應才會回到 ${dev.name}` : `NAT：來源位址 ${fmtIp(pkt.src)} 換成 ${fmtIp(nSrc)}（${outIf.label}）` });
          pkt.src = nSrc;
        }
      }
    }
    if (inIf) {
      const deny = pkt.mpls ? null : aclCheck(outIf.aclOut, pkt, { state, dev });
      if (deny) return drop(`${dev.name} 的 ${outIf.label}（離開方向）：${deny}`);
    }
    // TCP 的 SYN / SYN-ACK 經過時記下 MSS 的上限（ip tcp adjust-mss、家用路由器自動調整）
    if (pkt.proto === 'tcp' && !pkt.ack && !pkt.bulk) ctx.mssClamp = Math.min(ctx.mssClamp ?? Infinity, mssClampOf(state, dev, inIf, outIf));
    // 可能被切開的封包（沒有 DF、比 576 大；TCP 自己照 MSS 切）：識別碼在來源就決定好，路上的路由器再切也是同一個，每一段線路上看到的都一樣
    if (!inIf && pkt.ipid == null && !pkt.df && pkt.proto !== 'tcp' && ipLen(pkt) > 576) pkt.ipid = ip4Ident(state, pkt);
    {
      // 來源照記下來的路徑 MTU 先切（engine/pmtu4.js：比出口介面的 MTU 小）
      const ifm = ipMtu(state, dev, outIf), viaPmtu = !inIf && pkt.fragMtu && pkt.fragMtu < ifm, m = viaPmtu ? pkt.fragMtu : ifm, len = ipLen(pkt);
      if (len > m) {
        if (pkt.df && !inIf && pkt.bulk) {
          pkt.len = m; // 自己送的 TCP 資料：作業系統知道自己的介面 MTU，一開始就送小一點
        } else if (pkt.df) {
          const reason = !inIf ? `封包 ${len} 位元組比 ${dev.name} 自己的 ${outIf.label} 的 MTU（${m}）還大，又設了 DF（不可分段）：在本機就送不出去`
            : `${dev.name} 要從 ${outIf.label}（MTU ${m}）送出 ${len} 位元組的封包，但封包設了 DF（不可分段）：丟掉${unreachMuted(dev, inIf) ? `。${mutedIf(dev, inIf)}：不回報 ICMP「需要分段」，送的人不會知道要改小` : '，並回報 ICMP「需要分段」'}`;
          log.push({ dev: dev.id, kind: 'drop', text: reason });
          if (!inIf) return { ok: false, dev: dev.id, local: true, mtu: m, reason };
          // ICMP 回給「封包進來時」的來源：這一台自己剛做過 NAT 的話，要用轉換之前的位址（不然會回給自己的對外位址，送的人永遠收不到）
          return { ok: false, dev: dev.id, reason, ptb: { at: dev.id, mtu: m, vrf: vrfOf(inIf), pkt: { ...pkt, ...o }, ...(unreachMuted(dev, inIf) ? { muted: inIf } : {}) } };
        } else {
          const again = !!pkt.frag4, n = fragment4(state, pkt, m);
          log.push({ dev: dev.id, kind: 'info', text: again ? `分段：已經切過的封包（最大的一片 ${len} 位元組）超過 ${outIf.label} 的 MTU ${m}，太大的那幾片再各自切開，一共 ${n} 片送出（到了目的地再組回來）`
            : viaPmtu ? `分段：${len} 位元組的封包超過往 ${fmtIp(pkt.dst)} 的路徑 MTU ${m}（之前收到「需要分段」記下的，ip route get 看得到），自己先切成 ${n} 片送出（到了目的地再組回來）`
            : `分段：${len} 位元組的封包超過 ${outIf.label} 的 MTU ${m}，切成 ${n} 片送出（到了目的地再組回來）` });
        }
      }
    }

    // Tunnel 介面：GRE 再包一層 IP 標頭送給對面（mGRE 靠 NHRP 找出對面的 NBMA 位址）；VTI 直接用 IPsec 加密
    if (isTun(outIf)) {
      const mode = tunMode(outIf);
      if (mode === 'mgre' && inIf && inIf === outIf) nhrpRedirect(state, ctx, dev, outIf, pkt, ctx.greFrom, nh);
      if (mode === 'ipsec') {
        const T = dev.rt.tunnels.find((t) => t.tif === outIf.id);
        if (!T || !T.up) return drop(`${dev.name} 的 ${outIf.label} 沒有 IPsec SA：${T ? T.why : '找不到 tunnel protection 的設定'}`);
        log.push({ dev: dev.id, kind: 'vpn', text: `加密（VTI）：路由指向 ${outIf.label}，整個封包包進 ESP，外層位址 ${fmtIp(T.localIp)} → ${fmtIp(T.peerIp)}` });
        const r = forward(state, ctx, dev.id, { ...(T.natT ? { proto: 'udp', sport: 4500, dport: 4500, natt: true } : { proto: 'esp', sport: 0, dport: 0 }), src: T.localIp, dst: T.peerIp, ttl: 64, reply: pkt.reply, outer: true, spi: hash(dev.id + '/' + T.name), len: ipLen(pkt) + IPSEC_OVERHEAD + (T.natT ? 8 : 0),
          ...(pkt.frag4 ? { burst: pkt.frag4.pieces.map((q) => 20 + q.n + IPSEC_OVERHEAD + (T.natT ? 8 : 0)) } : {}) });
        if (!r.ok) return r;
        if (!r.tun) return drop(`${state.devices[r.dev].name} 收到了 ESP 封包，但沒有對應的 IPsec SA`);
        if (!QUIET) { const a = state.dyn.sa[dev.id + '/' + T.name], b = state.dyn.sa[r.dev + '/' + r.tun.name]; if (a) a.tx++; if (b) b.rx++; }
        dev = state.devices[r.dev];
        inIf = r.tun.iface;
        log.push({ dev: dev.id, kind: 'vpn', text: `解密：還原出內層封包 ${fmtIp(pkt.src)} → ${fmtIp(pkt.dst)}（從 ${inIf.label} 進來）` });
        continue;
      }
      const g = greTarget(state, ctx, dev, outIf, nh, pkt);
      if (g.drop) return drop(g.drop);
      const src = outIf.rt.tun.src, key = outIf.tun.key != null && outIf.tun.key !== '' ? +outIf.tun.key : null;
      log.push({ dev: dev.id, kind: 'vpn', text: `GRE 封裝：從 ${outIf.label} 送出，外面再包一層 ${fmtIp(src)} → ${fmtIp(g.nbma)}（IP 協定 47${key != null ? `，key ${key}` : ''}）${g.viaHub ? '，先送給 hub' : ''}。GRE 本身不加密，裡面的封包沿路都看得到` });
      const r = forward(state, ctx, dev.id, {
        proto: 'gre', src, dst: g.nbma, sport: 0, dport: 0, ttl: 255, reply: pkt.reply, outer: true, greKey: key, len: ipLen(pkt) + GRE_OVERHEAD, ...(pkt.frag4 ? { burst: pkt.frag4.pieces.map((q) => 20 + q.n + GRE_OVERHEAD) } : {}),
        gre: { key, inner: { proto: pkt.proto, src: pkt.src, dst: pkt.dst, sport: pkt.sport, dport: pkt.dport, reply: !!pkt.reply, ttl: pkt.ttl } },
      });
      if (!r.ok) return r;
      if (!r.gre) return drop(`${state.devices[r.dev].name} 收到 GRE 封包，但沒有交給任何 Tunnel 介面`);
      ctx.greFrom = { dev: dev.id, iface: outIf.id };
      dev = state.devices[r.dev];
      inIf = r.gre;
      log.push({ dev: dev.id, kind: 'vpn', text: `GRE 解封裝：拿掉外層標頭，還原出 ${fmtIp(pkt.src)} → ${fmtIp(pkt.dst)}（從 ${inIf.label} 進來）` });
      continue;
    }

    const eps = l2Explore(state, dev.id, outIf);
    if (eps.storm) return drop(`廣播風暴！${state.devices[eps.storm].name} 所在的網段形成了迴圈，訊框不斷繞圈把網路塞爆`);
    const all = eps.filter((e) => e.iface.rt.ip === nh || e.iface.rt.vips.includes(nh));
    // PPPoE 的 ISP 線路只理撥接成功的連線：沒有撥接、自己填一個位址的介面，送出去的乙太網路封包沒有人收
    const undialed = (line, x) => !!line.line && line.line.type === 'pppoe' && x.rt.src !== 'pppoe';
    const cands = all.filter((e) => !undialed(e.iface, outIf) && !undialed(outIf, e.iface));
    if (all.length && !cands.length) return drop(outIf.line ? `${dev.name} 送不到 ${fmtIp(nh)}：用戶端還沒有用 PPPoE 撥接` : `ARP 沒有回應：這條 ISP 線路要用 PPPoE 撥接（帳號、密碼）才會通，直接在 ${outIf.label} 填固定 IP 沒有用`);
    // SD-Access：同網段的主機在別台 edge 底下 → 這台 edge 用 anycast gateway 的 MAC 代答
    // ACI：同一個 BD 的端點在別台 Leaf → 這台 Leaf 的 pervasive gateway 代答
    const lispPx = !cands.length ? sdaArpProxy(state, eps, nh) || aciArpProxy(state, eps, nh) : null;
    if (lispPx) cands.push(lispPx);
    let tgt = null, dai = null;
    for (const e of cands) {
      const blk = daiBlock(state, e.path, outIf, e.iface);
      if (!blk) { tgt = e; break; }
      dai ||= blk;
    }
    // 真實網路裡，第一次要和某個 IP 通訊前得先用 ARP 廣播問出它的 MAC；問到之後會記在 ARP 快取裡
    const cache = (state.dyn.arp[dev.id] ||= {});
    const known = cache[nh];
    // GLBP：同一個虛擬 IP 有好幾台在轉送，看這台主機分到哪一台 AVF 的虛擬 MAC
    const gl = cands.length ? glbpPick(state, dev, outIf, nh, cands, known && state.clock - known.t < arpTtl(dev) ? known : null, eps) : null;
    if (gl && gl.drop) return drop(gl.drop);
    if (gl) tgt = gl.tgt;
    // 快取裡有、還沒過期、而且那個 MAC 現在仍然是這個 IP 的主人，才不用重新詢問
    const needArp = !!pkt.arpProbe || !(known && state.clock - known.t < arpTtl(dev) && (gl ? known.mac === gl.mac : cands.some((e) => answerMac(e, nh) === known.mac)));
    // ARP suppression（VXLAN EVPN）：要問的主機在別台 VTEP 後面，而進來的這台 VTEP 已經從 BGP 的 Type-2 路由知道它的 MAC 與 IP
    // → 這台直接代答，ARP 不必複製給每一台 VTEP。sup = { vtep, cut（路徑上進 VXLAN 之前有幾段）, via }
    let sup = null;
    if (needArp && tgt && !gl && !dai) {
      const k = tgt.path.findIndex((h) => h.vx), h = k >= 0 ? tgt.path[k] : null, vtep = h ? state.devices[h.vx.a.dev] : null;
      const hit = vtep ? arpSuppressed(state, vtep, h.vx.a.key, nh) : null;
      if (hit) sup = { vtep, cut: k, via: hit.nh };
    }
    const near = sup ? eps.filter((e) => !e.path.some((h) => h.vx)) : eps; // 代答的時候，ARP 只在這台 VTEP 自己的 VLAN 裡
    if (needArp) {
      log.push({ dev: dev.id, kind: 'arp', text: `ARP 廣播：誰是 ${fmtIp(nh)}？同一個廣播網域的每台設備都會收到` });
      if (sup) log.push({ dev: sup.vtep.id, kind: 'arp', text: `ARP suppression：${sup.vtep.name} 已經從 BGP EVPN 知道 ${fmtIp(nh)} 的 MAC（在 VTEP ${fmtIp(sup.via)} 後面），直接替它回答。這個 ARP 不必複製給每一台 VTEP` });
      const wave = buildWave(near);
      if (wave.length) hops.push({ wave, proto: 'arp' });
      const done = new Set();
      for (const e of near) learnPath(state, e.path, outIf.rt.mac, done); // 廣播經過的每一台交換器都學到發問者的 MAC
      if (!QUIET) {
        const req = { proto: 'arp', smac: outIf.rt.mac, dmac: BCAST, arp: { op: 1, sip: outIf.rt.ip, tip: nh, sha: outIf.rt.mac } };
        for (const lvl of wave) for (const x of lvl) onHop(state, x, req, null);
      }
    }
    // Linux 的主機記下問不到的位址（ip neigh 的 INCOMPLETE / FAILED）：鄰居不到 128 個的時候核心不做回收，項目一直留著，直到下一次問到或是 flush
    if (!tgt && !dai && !QUIET && dev.kind === 'host') { const f = (state.dyn.arpFail ||= {}); const m = (f[dev.id] ||= {}); if (!m[nh] || state.clock - m[nh].t >= 3) m[nh] = { t: state.clock, i: outIf.id }; }
    if (!tgt) return drop(dai || sdaArpWhy(state, eps, nh) || aciArpWhy(state, eps, nh, dev, outIf) || arpFail(state, dev, outIf, nh, route.via != null, eps));
    if (lispPx && tgt === lispPx && needArp && state.devices[lispPx.dev].aciNode) log.push({ dev: lispPx.dev, kind: 'arp', text: `ACI：BD ${lispPx.iface.aci.bd} 沒有開 ARP flooding（hardware proxy），ARP 不在 BD 裡泛洪。${state.devices[lispPx.dev].name} 的端點表（Spine 的 COOP）知道 ${fmtIp(nh)} 在 ${state.devices[lispPx.aciEp.leaf].name}，把 ARP 請求以 unicast 包進 iVXLAN 送過去，由 ${state.devices[lispPx.aciEp.host].name} 自己回覆` });
    else if (lispPx && tgt === lispPx && needArp) log.push({ dev: lispPx.dev, kind: 'arp', text: `SD-Access：${state.devices[lispPx.dev].name} 的 map-cache 知道 ${fmtIp(nh)} 在別台 edge 底下，用 anycast gateway 的 MAC 代答（封包先交給這台 edge，再包進 VXLAN 送過去）` });
    if (pkt.mpls && !(mplsOn(dev, outIf) && mplsOn(state.devices[tgt.dev], tgt.iface))) {
      const nx = state.devices[tgt.dev];
      const where = !mplsOn(dev, outIf) ? `${dev.name} 的 ${outIf.label}` : `${nx.name} 的 ${tgt.iface.label}`;
      return drop(`${where} 沒有 mpls ip：${dev.name} 和 ${nx.name} 之間沒有 LDP 鄰居，${dev.name} 沒有往 ${fmtIp(pkt.dst)} 的標籤可以換（LFIB 是 No Label）。拿掉外層標籤之後只剩 VPN 標籤，${nx.name} 不認得這個標籤，封包被丟掉。骨幹的每一段線，兩端都要 mpls ip`);
    }
    const tmac = gl ? gl.mac : answerMac(tgt, nh);
    if (!needArp) known.t = state.clock; // 有流量在走，項目就會一直被確認、不會過期
    if (needArp && !sup) {
      // ARP 回覆是單點傳送給發問者的：回程路上有交換器用靜態項目把發問者的 MAC 指到別的埠，回覆就回不來
      const lost = staticStray(state, reversed(tgt.path), outIf.rt.mac);
      if (lost) {
        const lab = (lost.sw.ports.find((p) => p.id === lost.port) || {}).label || lost.port;
        return drop(`ARP 沒有回應：${state.devices[tgt.dev].name} 有回覆，但是 ${lost.sw.name} 的靜態項目（mac address-table static ${dotted(outIf.rt.mac)} vlan ${lost.vlan} interface ${lab}）把 ${dev.name} 的 MAC 指到 ${lab}，回覆被送往那個埠，回不到 ${dev.name}。靜態的項目不會被學到的位址蓋掉，也不會過期`);
      }
    }
    if (needArp) {
      cache[nh] = { mac: tmac, t: state.clock, i: outIf.id };
      if (state.dyn.arpFail && state.dyn.arpFail[dev.id]) delete state.dyn.arpFail[dev.id][nh]; // 問到了：FAILED 的項目換成有 MAC 的
      if (outIf.rt.ip != null && !sup) (state.dyn.arp[tgt.dev] ||= {})[outIf.rt.ip] = { mac: outIf.rt.mac, t: state.clock, i: tgt.iface.id }; // 被問的那一方也順便記下發問者
      log.push({ dev: tgt.dev, kind: 'arp', text: `ARP 回覆：${fmtIp(nh)} 的 MAC 位址是 ${tmac}${gl ? `（GLBP 的 AVG 指派 ${state.devices[tgt.dev].name} 的虛擬 MAC：第 ${gl.n} 號 AVF）` : /^00:00:5e:00:01:/.test(tmac) ? '（VRRP 的虛擬 MAC）' : /^00:00:0c:07:ac:/.test(tmac) ? '（HSRP 的虛擬 MAC）' : ''}（${dev.name} 記入 ARP 快取）` });
      const back = sup ? tgt.path.slice(0, sup.cut) : tgt.path; // 代答：回覆是從那台 VTEP 送回來的
      for (const h of [...back].reverse()) hops.push({ cable: h.cable, wifi: h.wifi, from: h.to, to: h.from, tag: h.tag, reply: true, proto: 'arp' });
      if (!sup) learnPath(state, reversed(tgt.path), tmac); // ARP 回覆是單點傳送：沿路的交換器學到回覆者的 MAC
      if (!QUIET) {
        const rep = { proto: 'arp', smac: tmac, dmac: outIf.rt.mac, arp: { op: 2, sip: nh, tip: outIf.rt.ip, sha: tmac } };
        for (const x of reversed(back)) onHop(state, x, rep, null);
      }
    }
    if (pkt.arpProbe) return { ok: true, dev: tgt.dev, arp: true, mac: tmac, dup: cands.length > 1 };
    if (cands.length > 1 && !dai && !gl) {
      log.push({ dev: dev.id, kind: 'info', text: `注意：這個網段上有 ${cands.length} 台設備都聲稱自己是 ${fmtIp(nh)}（IP 衝突或 ARP 欺騙），封包被送往最先回應的 ${state.devices[tgt.dev].name}` });
    }
    // 對方的 MAC 和自己的一樣（有一邊是改過的）：訊框的來源和目的 MAC 相同，交換器認為目的地就在進來的那個埠，不轉送
    if (tmac === outIf.rt.mac && tgt.iface !== outIf && (outIf.hwaddr || tgt.iface.hwaddr) && tgt.path.length > 1 && learns(state.devices[tgt.path[0].to])) {
      return drop(`${dev.name} 和 ${state.devices[tgt.dev].name} 用的是同一個 MAC 位址（${tmac}）：送出去的訊框來源和目的 MAC 一樣，${state.devices[tgt.path[0].to].name} 剛從進來的埠學到這個 MAC，認為目的地就在同一個埠，不會往別的埠送`);
    }
    // 同一個廣播網域裡有另一張網卡用同一個 MAC：交換器的 MAC 位址表記的是「最後送出訊框的那一張」在哪個埠
    const tw = !gl && !dai ? macTwin(state, dev, outIf, eps, tgt, tmac) : null;
    if (tw) {
      const real = state.devices[tgt.dev], other = state.devices[tw.twin.dev], pl = (tw.sw.ports.find((p) => p.id === tw.e.port) || {}).label || tw.e.port;
      log.push({ dev: tw.sw.id, kind: 'info', text: `${tw.sw.name} 的 MAC 位址表：${tmac} 在 ${pl}（${Math.max(0, Math.floor(state.clock - tw.e.t))} 秒前從那個埠收到這個來源 MAC 的訊框）。${other.name} 的網卡用了和 ${real.name} 一樣的 MAC 位址，而且比較晚送出訊框：要給 ${real.name} 的訊框被送到 ${other.name} 那裡` });
      twinWhy = `這個訊框本來是要給 ${real.name} 的：${other.name} 的網卡用了和它一樣的 MAC 位址（${tmac}），${tw.sw.name} 的 MAC 位址表現在把這個 MAC 指到 ${pl}（最後送出訊框的那一張）`;
      tgt = tw.twin;
    } else twinWhy = '';
    // 靜態項目把目的 MAC 指到別的埠：訊框走到那一台交換器就被送錯地方
    const stray = staticStray(state, tgt.path, tmac);
    let giant = null;
    {
      // h.over：這一段是 VXLAN 的 underlay，外層多了 50 位元組（裡面 1500 的封包在這裡是 1550）
      const len = ipLen(pkt), vxMax = tgt.path.some((h) => h.over) ? 50 : 0;
      for (let k = 0; k < tgt.path.length && len + vxMax > 1500; k++) {
        const h = tgt.path[k], to = state.devices[h.to], last = k === tgt.path.length - 1;
        let lim = h.wifi ? WIFI_MTU : Infinity, out = null, size = len + (h.over || 0);
        if (!last) {
          lim = Math.min(lim, l2Mtu(state, to, h.toPort));
          // Nexus 每個埠各自的 MTU：出去的埠也要夠大（進來的埠收得下、出去的埠送不出去：問題在出去的那個埠）
          if (size <= lim && isNexus(to)) {
            const nx = tgt.path[k + 1], o = l2Mtu(state, to, nx.fromPort), next = len + (nx.over || 0);
            if (next > o) { out = nx.fromPort; lim = o; size = next; }
          }
        } else if (h.over) {
          // 最後一段是 VXLAN 的 underlay（目的地就是拆封裝那台 VTEP 的 VLAN 介面）：實體埠要收得下封裝之後的大小，拆開之後才交給 VLAN 介面
          lim = Math.min(lim, l2Mtu(state, to, h.toPort));
          if (size <= lim) { size = len; lim = rxMtu(state, to, tgt.iface); }
        } else lim = Math.min(lim, rxMtu(state, to, tgt.iface));
        if (size > lim) { giant = { k, lim, to, size, port: out || h.toPort, ...(out ? { egress: true } : {}), ...(size > len ? { vx: true } : {}) }; break; }
      }
    }
    const astray = stray && (!giant || stray.n <= giant.k) ? stray : null;
    const path = astray ? tgt.path.slice(0, astray.n) : giant ? tgt.path.slice(0, giant.k + 1) : tgt.path;
    const names = [dev.name, ...path.map((h) => state.devices[h.to].name)];
    const tags = [...new Set(path.map((h) => h.tag).filter((t) => t != null))];
    log.push({
      dev: dev.id, kind: 'l2',
      text: (route.via != null ? `查路由 → 下一站 ${fmtIp(nh)}：` : '') + names.join(' → ') + (tags.length ? `　[802.1Q VLAN ${tags.join(',')}]` : '')
        + (path.some((h) => h.vx) ? `　[VXLAN VNI ${[...new Set(path.filter((h) => h.vx).map((h) => h.vx.vni))].join(',')}：${[...new Set(path.filter((h) => h.vx).map((h) => `${fmtIp(h.vx.a.ip)} → ${fmtIp(h.vx.b.ip)}`))].join('、')}]` : '')
        + (tgt.path.some((h) => h.wifi) ? '　[Wi-Fi]' : ''),
      // 這一段第二層旅程上的訊框內容，給「封包檢視」用
      frame: { smac: pkt.aciBr && dev.aciNode ? pkt.aciBr : outIf.rt.mac, dmac: tmac, tags, src: pkt.src, dst: pkt.dst, ttl: pkt.ttl, proto: pkt.proto, sport: pkt.sport, dport: pkt.dport, reply: pkt.reply, ack: !!pkt.ack, ...(pkt.rst ? { rst: true } : {}), ...(pkt.fin ? { fin: true } : {}), ...(pkt.retx ? { retx: pkt.retx } : {}), ...(pkt.seq != null ? { seq: pkt.seq, ackno: pkt.ackno } : {}), ssl: !!pkt.ssl, wifi: tgt.path.some((h) => h.wifi), ...(pkt.icmpErr ? { icmpErr: pkt.icmpErr, code: pkt.code, mtu: pkt.mtu } : {}), ...(path.some((h) => h.vx) ? { vx: { vni: path.find((h) => h.vx).vx.vni, src: path.find((h) => h.vx).vx.a.ip, dst: path.find((h) => h.vx).vx.b.ip } } : {}), ...(pkt.gre ? { gre: pkt.gre } : {}), ...(pkt.vx3 ? { vx3: pkt.vx3 } : {}), ...(pkt.natt ? { natt: true } : {}) },
    });
    // 沿路的交換器從進來的埠學到來源 MAC。目的 MAC 不在表裡（太久沒看到而過期）的話，只能往整個 VLAN 泛洪
    const keys = learnPath(state, path, outIf.rt.mac);
    let leaked = false, flooded = false;
    path.forEach((h, n) => {
      const hub = hubLeak(state, tgt.path, n);
      let leak = hub;
      const sw = state.devices[h.from];
      if (n > 0 && !h.wifi && learns(sw) && keys[n - 1] != null && !macKnown(state, sw, keys[n - 1], tmac)) {
        const extra = floodPorts(state, sw, keys[n - 1], tgt.path[n - 1].toPort, h.fromPort);
        if (extra.length) leak = [...(leak || []), ...extra];
        if (!flooded) {
          flooded = true;
          log.push({ dev: sw.id, kind: 'info', text: `${sw.name} 的 MAC 位址表裡沒有 ${tmac}（${state.clock - ((state.dyn.macClr || {})[sw.id] ?? -Infinity) < macAgeOf(sw) ? '剛剛清除過，之後還沒看到它送出訊框' : `超過 ${macAgeOf(sw)} 秒沒看到它送出的訊框，項目已經過期`}）：不知道它在哪個埠，只好送往這個 VLAN 的每一個埠 (unknown unicast flooding)。對方一回覆，交換器就會重新學起來` });
        }
      }
      if (hub && !leaked) {
        leaked = true;
        log.push({ dev: h.from, kind: 'info', text: `${state.devices[h.from].name} 是 Hub：訊框被複製到其他所有連接埠，${leak.map((x) => state.devices[x.to].name).join('、')} 也收到了，發現不是給自己的就丟棄` });
      }
      hops.push({ ...h, reply: pkt.reply, proto: pkt.proto, ssl: !!pkt.ssl, leak, ...(pkt.natt ? { natt: true } : {}), ...(pkt.proto === 'tcp' || pkt.proto === 'udp' ? { port: pkt.reply ? pkt.sport : pkt.dport } : {}), ...(pkt.ack ? { ack: true } : {}), ...(pkt.rst ? { rst: true } : {}), ...(pkt.fin ? { fin: true } : {}), ...(pkt.bulk ? { bulk: true } : {}), ...(pkt.icmpErr ? { err: pkt.icmpErr } : {}) });
      if (!QUIET) {
        // 切開的封包：線路上是好幾個訊框，每一片各自計數、被擷取；IPsec 先分段再加密的，外層的 ESP 也是好幾個
        const many = pkt.frag4 ? pkt.frag4.pieces.map((q) => ({ len: 20 + q.n, frag4: { id: pkt.frag4.id, total: pkt.frag4.total, off: q.off, n: q.n, more: q.more } }))
          : pkt.burst ? pkt.burst.map((len, k) => ({ len, ...(pkt.ipid != null ? { ipid: (pkt.ipid + k) & 0xffff } : {}) })) : [null]; // 好幾個封包：識別碼一個加一
        for (const one of many) onHop(state, h, {
          proto: pkt.proto, smac: pkt.aciBr && dev.aciNode ? pkt.aciBr : outIf.rt.mac, dmac: tmac, src: pkt.src, dst: pkt.dst, sport: pkt.sport, dport: pkt.dport, ttl: pkt.ttl,
          reply: !!pkt.reply, ack: !!pkt.ack, ...(pkt.rst ? { rst: true } : {}), ...(pkt.fin ? { fin: true } : {}), ...(pkt.retx ? { retx: pkt.retx } : {}), ...(pkt.seq != null ? { seq: pkt.seq } : {}), ...(pkt.ackno != null ? { ackno: pkt.ackno } : {}), ssl: !!pkt.ssl, data: pkt.data || null, spi: pkt.spi, ...(pkt.gre ? { gre: pkt.gre } : {}), ...(pkt.natt ? { natt: true } : {}),
          ...(pkt.len ? { len: pkt.len } : {}), ...(pkt.df ? { df: true } : pkt.df === false ? { df: false } : {}), ...(pkt.bulk ? { bulk: true } : {}), ...(pkt.icmpErr ? { icmpErr: pkt.icmpErr, mtu: pkt.mtu, code: pkt.code, inner: pkt.inner } : {}),
          ...(pkt.qname ? { qname: pkt.qname } : {}), ...(pkt.host ? { host: pkt.host } : {}), ...(pkt.ftpd ? { ftpd: pkt.ftpd } : {}),
          ...(pkt.icmpSeq != null ? { icmpId: pkt.icmpId, icmpSeq: pkt.icmpSeq, icmpT: pkt.icmpT } : {}),
          ...(pkt.nm ? { nm: pkt.nm } : {}), ...(pkt.rstOnly ? { rstOnly: true } : {}), ...(pkt.lone ? { lone: true } : {}), ...(pkt.icmp ? { icmp: pkt.icmp } : {}),
          ...(pkt.ipid != null ? { ipid: pkt.ipid } : {}), ...(pkt.tos != null ? { tos: pkt.tos } : {}), ...(pkt.th ? { th: pkt.th } : {}), ...(pkt.ih ? { ih: pkt.ih } : {}), ...(pkt.uq ? { uq: pkt.uq } : {}), ...(one || {}),
        }, leak);
      }
    });
    if (astray) {
      const sw = astray.sw, lab = (pid) => (sw.ports.find((p) => p.id === pid) || {}).label || pid;
      const l = state.rt.links[sw.id + ':' + astray.port], nb = l ? state.devices[l.dev] : null;
      if (l) {
        const hop = { cable: l.cable, from: sw.id, fromPort: astray.port, to: l.dev, toPort: l.port, tag: null };
        hops.push({ ...hop, reply: pkt.reply, proto: pkt.proto });
        if (!QUIET) onHop(state, hop, { proto: pkt.proto, smac: outIf.rt.mac, dmac: tmac, src: pkt.src, dst: pkt.dst, sport: pkt.sport, dport: pkt.dport, ttl: pkt.ttl, reply: !!pkt.reply }, null);
      }
      const reason = `${sw.name} 的靜態項目（mac address-table static ${dotted(tmac)} vlan ${astray.vlan} interface ${lab(astray.port)}）說 ${tmac} 在 ${lab(astray.port)}：訊框只送往那個埠${nb ? `（${nb.name} 收到，發現不是給自己的就丟掉）` : '（那個埠沒有連線）'}，到不了在 ${lab(tgt.path[astray.n].fromPort)} 那一側的 ${state.devices[tgt.dev].name}。靜態的項目不會被學到的位址蓋掉，也不會過期：設備換了埠，項目要跟著改`;
      log.push({ dev: sw.id, kind: 'drop', text: reason });
      return { ok: false, dev: sw.id, reason, l2: true };
    }
    if (giant) {
      // 第二層的設備不會回 ICMP：送的人只會一直等到逾時
      if (!QUIET) countGiant(state, giant.to.id, giant.port);
      const pl = (giant.to.ports.find((p) => p.id === giant.port) || {}).label || giant.port || '';
      const who = giant.to.kind === 'host' || giant.k === tgt.path.length - 1 ? `${giant.to.name} 的網卡` : giant.to.name;
      const vxNote = giant.vx ? `（裡面的封包是 ${ipLen(pkt)} 位元組，VXLAN 封裝之後多了 50：underlay 每一段的 MTU 都要比裡面的大 50 以上）` : '';
      const reason = giant.egress
        ? `${who} 要把 ${giant.size + 14} 位元組的訊框從 ${pl} 送出去，但那個埠的 MTU 只有 ${giant.lim}：直接丟掉${vxNote}。第二層的設備不會回報 ICMP，送的人完全不知道，只能等到逾時`
        : `${who}（${pl}）收到 ${giant.size + 14} 位元組的訊框，超過它能收的 MTU ${giant.lim}：當成 giant 直接丟掉${vxNote}。第二層的設備不會回報 ICMP，送的人完全不知道，只能等到逾時`;
      log.push({ dev: giant.to.id, kind: 'drop', text: reason });
      return { ok: false, dev: giant.to.id, reason, l2: true, mtu: giant.lim };
    }
    lastMac = pkt.aciBr && dev.aciNode ? pkt.aciBr : outIf.rt.mac;
    dev = state.devices[tgt.dev];
    inIf = tgt.iface;
  }
  return drop('封包繞了太多站仍未抵達（路由迴圈）');
}

// ───────────────────── 連線紀錄、命中次數、廣播 ─────────────────────

// ── 連線表：防火牆的 session、路由器的 NAT 轉換 ──
// 每一筆都有閒置逾時：沒有新的封包經過，時間到就從表裡移除。
const SESSION_TTL = {
  // 路由器 (IOS)：ip nat translation 的預設值
  router: { tcp: 86400, syn: 60, fin: 60, rst: 60, udp: 300, dns: 60, icmp: 60 },
  // FortiGate：session-ttl 預設 3600 秒、UDP 180 秒、半開的連線 10 秒、收到 RST 之後 5 秒（tcp-rst-timer）
  firewall: { tcp: 3600, syn: 10, fin: 120, rst: 5, udp: 180, dns: 180, icmp: 60 },
  // 家用路由器
  homerouter: { tcp: 1800, syn: 120, fin: 120, rst: 10, udp: 180, dns: 180, icmp: 30 },
};
/** 這一筆連線可以閒置多久（秒）。可以用 ip nat translation … 或 config system session-ttl 調整 */
export function sessionTtl(dev, e) {
  const base = SESSION_TTL[dev.kind] || SESSION_TTL.router, o = dev.natTimeout || {};
  const k = e.proto === 'tcp' ? (e.st === 'est' ? 'tcp' : e.st === 'fin' ? (e.rst ? 'rst' : 'fin') : 'syn') : e.proto === 'udp' ? (e.dport === 53 ? 'dns' : 'udp') : 'icmp';
  // IOS 的 ip nat translation finrst-timeout 一個數字管 FIN 與 RST
  return +o[k] > 0 ? +o[k] : k === 'rst' && +o.fin > 0 ? +o.fin : base[k];
}
function track(state, ctx, dev, e) {
  (ctx.ct[dev.id] ||= []).push(e);
  if (QUIET) return;
  e.t0 = e.t = state.clock;
  e.st = e.proto === 'tcp' ? (ctx.mid ? 'est' : 'syn') : 'new';
  if (ctx.cid) e.cid = ctx.cid; // 屬於哪一條長時間保持的連線（SSH / Telnet）
  const tbl = (state.dyn.ct[dev.id] ||= []);
  // 重送的 SYN：這台設備已經有這條連線還沒建立完成的那一筆，不會多一筆（閒置的計時重新開始，建立的時間照舊）
  if (ctx.retx && e.proto === 'tcp') {
    const k = tbl.findIndex((x) => x.proto === 'tcp' && x.st !== 'fin' && x.src === e.src && x.sport === e.sport && x.dst === e.dst && x.dport === e.dport);
    if (k >= 0) { e.t0 = tbl[k].t0; tbl.splice(k, 1); }
  }
  tbl.push(e);
  if (tbl.length > 200) tbl.shift();
}
/** 連線表目前的內容（過期的不算），最新的在前面。left 是還能閒置幾秒 */
export function sessionRows(state, dev) {
  const now = state.clock;
  return ((state.dyn && state.dyn.ct && state.dyn.ct[dev.id]) || [])
    .map((e) => { const ttl = sessionTtl(dev, e); return { ...e, ttl, left: Math.ceil(ttl - (now - e.t)), age: Math.floor(now - e.t0) }; })
    .filter((e) => e.left > 0).reverse();
}
/** clear ip nat translation * / diagnose sys session clear */
export function clearSessions(state, dev) { if (state.dyn && state.dyn.ct) delete state.dyn.ct[dev.id]; }


/** 把廣播會走到的每一段線，依距離分層（給動畫一波一波播放） */
export function buildWave(eps) {
  const levels = [], seen = new Set();
  for (const e of eps) {
    e.path.forEach((h, n) => {
      const k = (h.cable || 'air:' + h.from + ':' + h.to) + '>' + h.to;
      if (seen.has(k)) return;
      seen.add(k);
      (levels[n] ||= []).push({ cable: h.cable, wifi: h.wifi, from: h.from, fromPort: h.fromPort, to: h.to, toPort: h.toPort, tag: h.tag });
    });
  }
  return levels.filter(Boolean);
}

/** Hub 不看位址：訊框從它送出時，其他有接線的埠也會收到一份 */
function hubLeak(state, path, n) {
  const h = path[n], hub = state.devices[h.from];
  if (!hub || hub.kind !== 'hub') return undefined;
  const inPort = n > 0 ? path[n - 1].toPort : null;
  const out = [];
  for (const p of hub.ports) {
    if (p.id === h.fromPort || p.id === inPort) continue;
    const l = state.rt.links[hub.id + ':' + p.id];
    if (l) out.push({ cable: l.cable, from: hub.id, to: l.dev });
  }
  return out.length ? out : undefined;
}

/** 這一次失敗有沒有收到 ICMP Destination Unreachable（路由器回的錯誤訊息真的送回來了才算）：回傳 { code: 'A' | 'N' | 'H', from: 送出它的路由器位址, dev } 或 null */
export const unreachOf = (state, srcId, r) => (r && r.unr) || null;

/** 封包為什麼被丟掉（照原因的文字分類）：'A' 被 ACL 擋掉、'H' ARP 問不到下一站、'N' 沒有路由；其他的是 null */
export const dropCode = (reason) => {
  const why = String(reason || '');
  return /ACL|access-list|拒絕了這個封包|隱含拒絕/.test(why) ? 'A' : /^ARP 沒有回應/.test(why) ? 'H' : /路由表裡(還)?沒有通往/.test(why) ? 'N' : null;
};

/**
 * 從這個介面進來的封包被丟掉時，這台設備不回 ICMP Destination Unreachable（沒有路由、問不到主機、被 ACL 擋掉、「需要分段」）。
 * IOS 預設會回，介面上設了 no ip unreachables 才不回；NX-OS 反過來：介面預設不回，要設 ip unreachables 才回
 */
export const unreachMuted = (dev, iface) => !!iface && (isNexus(dev) ? iface.unreach !== true : iface.unreach === false);
/**
 * 打到這台設備自己沒開的 UDP 埠時，不回 ICMP Port Unreachable。IOS 和上面是同一個開關（no ip unreachables）；
 * NX-OS 是另一個指令 ip port-unreachable，預設開著（traceroute 的最後一站靠它），no ip port-unreachable 才不回
 */
export const portUnreachMuted = (dev, iface) => !!iface && (isNexus(dev) ? iface.portUnreach === false : iface.unreach === false);
/** 畫面上怎麼說「這個介面不回」：IOS 是有人設了 no ip unreachables；NX-OS 是預設就不回（沒有設 ip unreachables）。port：說的是 Port Unreachable */
export const mutedIf = (dev, iface, port = false) => (!isNexus(dev) || iface.null0 ? `${iface.label} 設了 no ip unreachables`
  : port ? `${iface.label} 設了 no ip port-unreachable` : `${iface.label} 沒有設 ip unreachables（NX-OS 的介面預設不回這種 ICMP 錯誤訊息）`);
export const mutedWhy = (dev, iface, port = false) => `${dev.name} 的 ${mutedIf(dev, iface, port)}`;

/**
 * 這一次失敗，丟掉封包的那台設備會不會回 ICMP Destination Unreachable：回傳 { code: 'A' | 'N' | 'H', from, dev } 或 null。
 * r.rxIf：封包是從哪個介面進到那台設備的 —— 那個介面不回的話（IOS 的 no ip unreachables、NX-OS 沒有設 ip unreachables）是 { muted: 介面 }，錯誤訊息的來源位址也是它的位址。
 * r.null0：封包被路由到 Null0（丟棄路由）。IOS 回 host unreachable（interface Null0 底下設了 no ip unreachables 才不回）；NX-OS 在硬體裡直接丟掉，什麼都不回
 */
export function unreachWould(state, srcId, r) {
  if (!r || r.ok || r.phase === 'reply' || r.silent || !r.failDev || r.failDev === srcId) return null;
  const fd = state.devices[r.failDev];
  if (!fd || !(fd.kind === 'router' || fd.kind === 'l3switch')) return null; // FortiGate 預設不回 ICMP，直接丟掉
  if (r.null0 && isNexus(fd)) return null;
  const code = r.null0 ? 'H' : dropCode(r.reason);
  if (!code) return null;
  // 往 Null0 的看的是 Null0 自己的設定（出口那個介面），和封包從哪個介面進來無關
  if (r.null0 ? fd.null0Unreach === false : unreachMuted(fd, r.rxIf)) return { muted: r.null0 ? NULL0 : r.rxIf, dev: fd.id };
  const hop = (r.l3 || []).slice().reverse().find((x) => x.dev === fd.id && x.ip != null);
  const ip = r.rxIf && r.rxIf.rt && r.rxIf.rt.ip != null ? r.rxIf.rt.ip : hop ? hop.ip : (fd.ifaces.find((i) => i.rt && i.rt.ip != null) || { rt: {} }).rt.ip;
  return ip == null ? null : { code, from: ip, dev: fd.id };
}
