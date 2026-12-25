// 故障演練的進階故障：路由協定（BGP、EIGRP、OSPF）、備援（EtherChannel、HSRP / VRRP）、VPN（IPsec、GRE）、
// IPv6、MPLS VPN 與資料中心的 VXLAN / RoCE。基本的（閘道、VLAN、Trunk、靜態路由、NAT、ACL…）在 faults.js。
//
// 每一種都是「兩端不一致」或「少了一行」：介面燈號正常、設定看起來也很完整，要去看鄰居的狀態才找得到。
// 會不會真的讓目標失敗由 injectFaults 在副本上試過才算數，所以這裡只要列出可能的地方。
import { ospfArea } from './ospf.js';
import { peerOf } from './model.js';
import { isCiscoOs } from './files.js';
import { isNexus } from './mtu.js';
import { fmtIp, parseIp } from './ip.js';

const ifOf = (s, d, i) => s.devices[d.id].ifaces.find((x) => x.id === i.id);
/** 位址的最後一段換掉（IPv6：主機部分加上 dead） */
const bump6 = (a, to = 'dead') => { const [ip, len] = String(a).split('/'); return ip.replace(/[^:]*$/, to) + (len ? '/' + len : ''); };
const FHRP = { hsrp: 'HSRP', glbp: 'GLBP' };

/** d 這台設備上可以壞的地方；add(kind, 設備, 區域, 說明, apply)、bump(ip, k) 由 faults.js 提供 */
export function advancedFaults(state, d, add, bump) {
  const l3 = d.routing && d.kind !== 'internet' && d.kind !== 'cloud';
  const dev = (s) => s.devices[d.id];

  // ── OSPF：區域、計時器、被動介面 ──
  if (l3) {
    for (const i of d.ifaces) {
      const area = i.bind.t === 'loop' || !i.ip ? null : ospfArea(d, i);
      if (area == null) continue;
      const bad = area === 99 ? 98 : 99;
      add('rt-ospf-area', d, 'OSPF', `${d.name} 的 ${i.label} 被放到 OSPF area ${bad}（應該是 area ${area}）：兩端的區域不同，不會成為鄰居`, (s) => { Object.assign(ifOf(s, d, i), { ospf: true, ospfArea: bad }); });
      if (!i.ospfHello && !i.ospfDead && !i.ospfFast) add('rt-ospf-hello', d, 'OSPF', `${d.name} 的 ${i.label} 被加了 ip ospf hello-interval 25：兩端的計時器不同，不會成為鄰居`, (s) => { ifOf(s, d, i).ospfHello = 25; });
      if (!i.vrf && !d.ospfPassiveDefault && !(d.ospfPassive || []).includes(i.id)) add('rt-ospf-pass', d, 'OSPF', `${d.name} 的 ${i.label} 被設成 passive-interface：不再送 Hello，鄰居就斷了`, (s) => { (dev(s).ospfPassive ||= []).push(i.id); });
    }
  }

  // ── EIGRP：AS 編號、network ──
  if (d.eigrp && d.eigrp.as) {
    const as = d.eigrp.as;
    // AS 不能直接改，要整個程序刪掉重打：只挑設定單純的（沒有 variance、重分配、named mode…），不然修好 AS 又掉了別的
    if (Object.keys(d.eigrp).every((k) => ['as', 'nets', 'rid', 'passive'].includes(k)) && !d.ifaces.some((i) => i.eigrpSum || i.eigrpAuth)) add('rt-eigrp-as', d, 'EIGRP', `${d.name} 的 EIGRP AS 被改成 ${as + 10}（應該是 ${as}）：AS 不同不會成為鄰居`, (s) => { dev(s).eigrp.as = as + 10; });
    (d.eigrp.nets || []).forEach((n, k) => add('rt-eigrp-net', d, 'EIGRP', `${d.name} 的 EIGRP 少了 network ${fmtIp(n.net)}/${n.bits}`, (s) => { dev(s).eigrp.nets.splice(k, 1); }));
  }

  // ── BGP：AS 編號、鄰居被關、update-source、宣告的網段 ──
  if (d.bgp && d.bgp.asn) {
    d.bgp.neighbors.forEach((n, k) => {
      if (n.shut || !n.remoteAs) return;
      add('rt-bgp-as', d, 'BGP', `${d.name} 的 BGP 鄰居 ${n.ip} 的 remote-as 被改成 ${n.remoteAs + 1}（應該是 ${n.remoteAs}）`, (s) => { dev(s).bgp.neighbors[k].remoteAs = n.remoteAs + 1; });
      add('rt-bgp-shut', d, 'BGP', `${d.name} 的 BGP 鄰居 ${n.ip} 被 shutdown`, (s) => { dev(s).bgp.neighbors[k].shut = true; });
      if (n.nhSelf) add('rt-bgp-nhs', d, 'BGP', `${d.name} 的 BGP 鄰居 ${n.ip} 少了 next-hop-self：對方收到路由，但不知道怎麼走到下一站`, (s) => { delete dev(s).bgp.neighbors[k].nhSelf; });
    });
    (d.bgp.networks || []).forEach((n, k) => add('rt-bgp-net', d, 'BGP', `${d.name} 的 BGP 少了 network ${fmtIp(n.net)}/${n.bits}，對方就學不到這個網段`, (s) => { dev(s).bgp.networks.splice(k, 1); }));
  }

  // ── 閘道的備援：虛擬 IP 打錯 ──
  for (const i of d.ifaces || []) {
    if (!i.vrrp || !i.vrrp.on || !i.vrrp.vip) continue;
    const bad = bump(i.vrrp.vip, 60);
    add('rt-vip', d, '閘道備援', `${d.name} 的 ${i.label} 的 ${FHRP[i.vrrp.proto] || 'VRRP'} 虛擬 IP 被改成 ${bad}（應該是 ${i.vrrp.vip}）`, (s) => { ifOf(s, d, i).vrrp.vip = bad; });
  }

  // ── 交換器：EtherChannel 的模式、Native VLAN、Port Security ──
  if (d.sw && d.sw.mode === 'vlan' && d.kind !== 'wlc') {
    const groups = new Map();
    for (const p of d.ports) {
      const pc = d.sw.ports[p.id], peer = pc && peerOf(state, d.id, p.id), other = peer && state.devices[peer.dev];
      if (!pc || !other || pc.shut) continue;
      if (+pc.lag > 0 && other.sw && !pc.peerLink) (groups.get(+pc.lag) || groups.set(+pc.lag, { mode: pc.lagMode || 'active', ports: [], to: other.name }).get(+pc.lag)).ports.push(p.id);
      const vlans = d.sw.vlans.map((v) => v.id);
      if (pc.mode === 'trunk' && !(+pc.lag > 0) && (other.sw || other.kind === 'router')) {
        const wrong = vlans.find((v) => v !== +pc.native && v !== 1);
        if (wrong) add('sw-native', d, 'Trunk', `${d.name} 的 ${p.label}（往 ${other.name} 的 Trunk）的 Native VLAN 被改成 ${wrong}（應該是 ${pc.native}）：沒有標籤的訊框會跑到別的 VLAN`, (s) => { dev(s).sw.ports[p.id].native = wrong; });
      }
      if (isCiscoOs(d) && !isNexus(d) && pc.mode === 'access' && other.kind === 'host' && !(pc.ps && pc.ps.on) && !(+pc.lag > 0)) {
        add('sw-ps', d, 'Port Security', `${d.name} 的 ${p.label}（接 ${other.name}）被開啟 Port Security，綁的是另一台電腦的 MAC 位址：${other.name} 的訊框都被丟掉`, (s) => { dev(s).sw.ports[p.id].ps = { on: true, macs: '3c:52:82:4e:19:a7', mode: 'restrict' }; });
      }
    }
    for (const [n, g] of groups) {
      const bad = g.mode === 'on' ? 'active' : 'on';
      add('sw-lag', d, 'EtherChannel', `${d.name} 往 ${g.to} 的 Port-channel ${n} 被改成 mode ${bad}（應該是 ${g.mode}）：一端用 LACP 協商、另一端是固定綁定，兩端綁不起來`, (s) => { for (const id of g.ports) dev(s).sw.ports[id].lagMode = bad; });
      // 只有一個成員的設定不一樣：那一條被停用，其他的照常。要看成員數的目標才會發現（NX-OS 的成員不能單獨改，不會有這種事）
      if (g.ports.length > 1 && !isNexus(d)) for (const id of g.ports) {
        const pc = d.sw.ports[id], wrong = pc.mode === 'trunk' && d.sw.vlans.map((v) => v.id).find((v) => v !== +pc.native && v !== 1);
        if (wrong) add('sw-lag-member', d, 'EtherChannel', `${d.name} 的 ${id}（Port-channel ${n} 的成員）的 Native VLAN 被改成 ${wrong}（應該是 ${pc.native}）：和 Port-channel 不一樣，只有這一條被停用`, (s) => { dev(s).sw.ports[id].native = wrong; });
      }
    }
  }

  // ── VPN：預先共用金鑰、第一階段的提案、通道的對端 ──
  if (!d.vpc) {
    (d.vpns || []).forEach((t, k) => {
      if (!t.psk || !t.peer) return;
      add('vpn-psk', d, 'VPN', `${d.name} 往 ${t.peer} 的 VPN 的預先共用金鑰被改掉了（原本是 ${t.psk}）：兩端不同，通道建不起來`, (s) => {
        const D = dev(s); D.vpns[k].psk = t.psk + '1';
        if (D.ikeKeys && D.ikeKeys[t.peer]) D.ikeKeys[t.peer] = t.psk + '1';
      });
      if (!(d.isakmp || []).length && t.dh) add('vpn-p1', d, 'VPN', `${d.name} 往 ${t.peer} 的 VPN 的 DH 群組被改成 5（應該是 ${t.dh}）：第一階段的提案和對方談不攏`, (s) => { dev(s).vpns[k].dh = '5'; });
    });
    if (!(d.vpns || []).length) for (const [peer, key] of Object.entries(d.ikeKeys || {})) add('vpn-psk', d, 'VPN', `${d.name} 的 IPsec 預先共用金鑰（address ${peer}）被改掉了（原本是 ${key}）：和對方不同，加密的通道建不起來`, (s) => { dev(s).ikeKeys[peer] = key + '1'; });
    if ((d.isakmp || []).length === 1) add('vpn-p1', d, 'VPN', `${d.name} 的 crypto isakmp policy ${d.isakmp[0].n} 的 group 被改成 5（應該是 ${d.isakmp[0].dh}）：第一階段的提案和對方談不攏`, (s) => { dev(s).isakmp[0].dh = '5'; });
  }
  for (const i of d.ifaces || []) if (i.tun && parseIp(i.tun.dst || '') != null) add('rt-tun', d, 'VPN', `${d.name} 的 ${i.label} 的 tunnel destination 被改成 ${bump(i.tun.dst, 30)}（應該是 ${i.tun.dst}）`, (s) => { ifOf(s, d, i).tun.dst = bump(i.tun.dst, 30); });

  // ── IPv6：位址、閘道、路由通告、路由 ──
  for (const i of d.ifaces || []) {
    const host = d.kind === 'host';
    if (host && i.mode6 === 'static' && i.gw6) add('h6-gw', d, 'IPv6', `${d.name} 的 IPv6 預設閘道被改成 ${bump6(i.gw6)}（應該是 ${i.gw6}）`, (s) => { ifOf(s, d, i).gw6 = bump6(i.gw6); });
    if (!l3 || !i.ip6 || i.bind.t === 'loop') continue;
    add('rt-ip6', d, 'IPv6', `${d.name} 的 ${i.label} 的 IPv6 位址被改成 ${bump6(i.ip6, 'a1')}（應該是 ${i.ip6}）`, (s) => { ifOf(s, d, i).ip6 = bump6(i.ip6, 'a1'); });
    if (i.ra) add('rt-ra', d, 'IPv6', `${d.name} 的 ${i.label} 不再送路由通告（RA）：用 SLAAC 的電腦拿不到位址與閘道`, (s) => { ifOf(s, d, i).ra = false; });
    if (i.ospf6Area != null) add('rt-ospf6', d, 'IPv6', `${d.name} 的 ${i.label} 沒有跑 OSPFv3 了`, (s) => { delete ifOf(s, d, i).ospf6Area; });
  }
  if (l3) (d.routes6 || []).forEach((r, k) => { if (r.via) add('rt-route6', d, 'IPv6', `${d.name} 往 ${r.dst} 的 IPv6 靜態路由被刪掉了（下一站 ${r.via}）`, (s) => { dev(s).routes6.splice(k, 1); }); });

  // ── 業者的骨幹與資料中心：標籤交換、route-target、VXLAN、RoCE ──
  for (const i of d.ifaces || []) {
    if (i.mpls) add('rt-mpls', d, 'MPLS', `${d.name} 的 ${i.label} 少了 mpls ip：這一段不交換標籤，VPN 的流量過不去`, (s) => { delete ifOf(s, d, i).mpls; });
  }
  for (const [name, v] of Object.entries(d.vrfs || {})) (v.rtImp || []).forEach((rt, k) => add('rt-rt', d, 'MPLS VPN', `${d.name} 的 VRF ${name} 的 route-target import 被改成 ${rt}9（應該是 ${rt}）：收得到對方的路由，但不會放進這個 VRF`, (s) => { dev(s).vrfs[name].rtImp[k] = rt + '9'; }));
  for (const v of (d.sw && d.sw.vlans) || []) {
    if (!v.vni) continue;
    add('nx-vni', d, 'VXLAN', `${d.name} 的 VLAN ${v.id} 的 vn-segment 被改成 ${+v.vni + 5}（應該是 ${v.vni}）：兩邊的 VNI 不同，就不是同一個網段`, (s) => { dev(s).sw.vlans.find((x) => x.id === v.id).vni = +v.vni + 5; });
  }
  if (d.nve && !d.nve.shut) add('nx-nve', d, 'VXLAN', `${d.name} 的 interface nve1 被 shutdown`, (s) => { dev(s).nve.shut = true; });
  ((d.evpn && d.evpn.vnis) || []).forEach((x, k) => {
    if ((x.imp || []).length !== 1) return;
    add('nx-rt', d, 'EVPN', `${d.name} 的 EVPN 裡 VNI ${x.vni} 的 route-target import 被改成 ${x.imp[0]}9（應該是 ${x.imp[0]}）：對方的 MAC 路由收到了卻不會用`, (s) => { dev(s).evpn.vnis[k].imp = [x.imp[0] + '9']; });
  });
  for (const p of (d.sw && d.ports) || []) {
    const pc = d.sw.ports[p.id], peer = pc && peerOf(state, d.id, p.id);
    if (!peer || pc.shut) continue;
    const to = state.devices[peer.dev].name;
    if (+pc.mtu > 1500) add('nx-mtu', d, 'MTU', `${d.name} 的 ${p.label}（往 ${to}）的 MTU 被改成 1500（應該是 ${pc.mtu}）：大的封包過不去`, (s) => { dev(s).sw.ports[p.id].mtu = 1500; });
    if (pc.pfc === 'on') add('nx-pfc', d, 'PFC', `${d.name} 的 ${p.label}（往 ${to}）的 priority-flow-control 被關掉：塞住的時候會丟掉 RoCE 的封包`, (s) => { dev(s).sw.ports[p.id].pfc = 'off'; });
  }
}
