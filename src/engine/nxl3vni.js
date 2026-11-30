// NX-OS 的租戶路由（VXLAN EVPN 的 L3VNI）：每個租戶一個 VRF，VRF 有自己的 L3VNI；跨機櫃的路由由 BGP EVPN 的 Type-5 帶，
// 封包在進來的 Leaf 查好路由、用發布那條路由的 VRF 的 L3VNI 封裝，對面的 Leaf 拆開之後在那個 VRF 裡再查一次（symmetric IRB）。
// 這裡只放設定與指令表，由 ios.js 接進去；算路由的在 evpn.js，轉送在 sim/forward.js。
//
// 語法照 Cisco Nexus 9000 NX-OS VXLAN Configuration Guide 10.5(x) 的 Configure VXLAN BGP EVPN：
//   vlan 2501
//     vn-segment 50001                         （這個 VLAN 只是 L3VNI 的載體，底下不接主機）
//   vrf context TENANT-A
//     vni 50001                                （新的寫法 vni 50001 l3 不需要上面那個 VLAN 與下面的 Vlan 介面）
//     rd auto
//     address-family ipv4 unicast
//       route-target both auto evpn            （auto 是自己的 AS:VNI，只適用 iBGP；eBGP 與 VNI 不一樣的 VRF 之間要手動指定）
//       route-target import 65000:50999 evpn   （匯入別的 VRF 的路由：共用服務就是這樣接的）
//   interface Vlan2501
//     no shutdown
//     vrf member TENANT-A
//     ip forward
//   interface Vlan11                           （主機的閘道）
//     no shutdown
//     vrf member TENANT-A
//     ip address 10.1.1.1/24
//   interface nve1
//     member vni 50001 associate-vrf
//   router bgp 65101
//     vrf TENANT-A
//       address-family ipv4 unicast
//         redistribute direct route-map ALL-DIRECT
//
// 設定存在：
//   d.vrfs[名稱] = { style: 'ctx', vni, vniL3（vni <n> l3）, rd: 'auto' | 'x:y', evpn: { imp: [], exp: [] }, rtx: { imp: [], exp: [] } }
//     evpn 是後面帶 evpn 的 route-target（EVPN 的路由用這一組）；兩個清單都空的 = 沒有另外指定 = auto
//   VLAN 介面的 i.ipFwd（ip forward）、d.nve.members[k].l3（member vni … associate-vrf）
//   d.bgp.vrfAf[名稱] = { conn, connRm, static, staticRm, adv, nets: ['10.1.1.0/24'] }
// 沒有做的：IPv6 的 address-family、同一台設備上兩個 VRF 之間照 route-target 互相匯入、import map / export map、
//          import vrf default（集中式的 route leaking）、VRF 裡的 BGP 鄰居（接外部路由器）、aggregate-address。
import { isNexus } from './mtu.js';
import { parseIp, fmtIp, netOf } from './ip.js';

export const NXL3_PROMPT = { vrfctxaf: '(config-vrf-af-ipv4)#', nxbgpvrf: '(config-router-vrf)#', nxbgpvrfaf: '(config-router-vrf-af)#' };
export const NXL3_EXIT = { vrfctxaf: ['vrfctx', (c) => c], nxbgpvrf: ['bgp', () => null], nxbgpvrfaf: ['nxbgpvrf', (c) => c] };
export const NXL3_UP = { vrfctxaf: ['vrfctx', (c) => c], nxbgpvrf: ['bgp', () => null], nxbgpvrfaf: ['bgp', () => null] };
export const NXL3_HELP = {
  vrfctx: ['vni <VNI>（這個 VRF 的 L3VNI：跨機櫃的路由用它封裝）', 'rd auto', 'address-family ipv4 unicast（底下設定 route-target）', 'ip route <網段>/<長度> <下一站>'],
  vrfctxaf: ['route-target both auto evpn（自己的 AS:VNI，整個 fabric 同一個 AS 才對得上）', 'route-target import | export | both <AS:編號> evpn（手動指定；匯入別的 VRF 的 route-target 就看得到它的網段）'],
  nxbgpvrf: ['address-family ipv4 unicast（底下決定這個 VRF 要把哪些路由發布出去）'],
  nxbgpvrfaf: ['redistribute direct route-map <名稱>（把這個 VRF 的直連網段發布出去）', 'network <網段>/<長度>', 'advertise l2vpn evpn'],
};
const RT_RX = /^(?:\d{1,10}|\d+\.\d+\.\d+\.\d+):\d{1,10}$/;
const VNI_MAX = 16777214;
export const vrfEvpn = (v) => (v.evpn ||= { imp: [], exp: [] });

export function nxl3Commands({ dev, err, S, enter }) {
  const vrf = () => (dev().vrfs || {})[S.cur];
  const af = () => ((dev().bgp.vrfAf ||= {})[S.cur] ||= {});
  const rtCmd = (no) => ([dir, rest]) => {
    const d = String(dir).toLowerCase(), w = String(rest || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
    const which = 'import'.startsWith(d) ? ['imp'] : 'export'.startsWith(d) ? ['exp'] : 'both'.startsWith(d) ? ['imp', 'exp'] : null;
    const val = w[0], evpn = w[1] === 'evpn';
    if (!which || !val || (val !== 'auto' && !RT_RX.test(val)) || (w[1] && !evpn) || w.length > 2) return err('用法：route-target import | export | both auto | <AS:編號> [evpn]，例如 route-target both 65000:50001 evpn');
    const v = vrf(), box = evpn ? vrfEvpn(v) : (v.rtx ||= { imp: [], exp: [] });
    for (const k of which) {
      const list = box[k], at = list.indexOf(val);
      if (no) { if (at >= 0) list.splice(at, 1); } else if (at < 0) list.push(val);
    }
    return !no && !evpn ? '（後面沒有 evpn 的 route-target 是給這台自己的 VRF 之間用的；VXLAN EVPN 的路由看的是帶 evpn 的那一組：route-target … evpn）' : undefined;
  };
  const redist = (no) => ([rest]) => {
    const w = String(rest || '').trim().split(/\s+/).filter(Boolean), src = (w[0] || '').toLowerCase();
    const k = 'direct'.startsWith(src) && src.length >= 1 ? 'conn' : 'static'.startsWith(src) && src.length >= 1 ? 'static' : null;
    if (!k) return err('用法：redistribute direct | static route-map <名稱>');
    const a = af();
    if (no) { delete a[k]; delete a[k + 'Rm']; return undefined; }
    if (!/^route-map$/i.test(w[1] || '') || !w[2]) return err(`% Incomplete command.（NX-OS 的 redistribute 一定要指定 route-map：redistribute ${k === 'conn' ? 'direct' : 'static'} route-map <名稱>）`);
    a[k] = true; a[k + 'Rm'] = w[2];
    return (dev().routeMaps || {})[w[2]] ? undefined : `（route-map ${w[2]} 還不存在：先定義它（例如 route-map ${w[2]} permit 10），不然什麼都不會發布）`;
  };
  const cidr = (p) => { const m = String(p).match(/^(\d+\.\d+\.\d+\.\d+)\/(\d+)$/), ip = m && parseIp(m[1]); return ip != null && +m[2] <= 32 ? `${fmtIp(netOf(ip, +m[2]))}/${+m[2]}` : null; };
  return {
    // vrf context 底下
    vrfctx: [
      ['vni <vni> [...]', ([vni, kw]) => {
        const d = dev(), k = String(kw || '').trim().toLowerCase();
        if (!isNexus(d)) return err('% Invalid input detected：這是 NX-OS 的指令（Nexus）');
        if (!(d.features || {})['nv overlay']) return err("% Invalid command at '^' marker.（先啟用 feature nv overlay）");
        if (!/^\d+$/.test(vni) || +vni < 1 || +vni > VNI_MAX || (k && k !== 'l3')) return err(`用法：vni <1-${VNI_MAX}> [l3]`);
        const other = Object.entries(d.vrfs || {}).find(([n, v]) => n !== S.cur && +v.vni === +vni);
        if (other) return err(`% VNI ${vni} 已經是 VRF ${other[0]} 的 L3VNI：一個 VNI 只能給一個 VRF`);
        if ((d.nve && d.nve.members || []).some((m) => +m.vni === +vni && !m.l3 && (m.ir || m.mcast))) return err(`% VNI ${vni} 已經在 nve1 底下當第二層的 VNI（L2VNI）用了`);
        const v = vrf();
        v.vni = +vni;
        if (k === 'l3') v.vniL3 = true; else delete v.vniL3;
        vrfEvpn(v); v.rd ||= 'auto';
        return undefined;
      }],
      ['no vni [...]', () => { const v = vrf(); delete v.vni; delete v.vniL3; }],
      ['rd <v>', ([x]) => { const t = String(x).toLowerCase(); if (t !== 'auto' && !RT_RX.test(t)) return err('用法：rd auto | rd <Router ID 或 AS>:<編號>'); vrf().rd = t; return undefined; }],
      ['no rd [...]', () => { const v = vrf(); if (v.vni) v.rd = 'auto'; else delete v.rd; }],
      ['address-family ipv4 [...]', () => { vrf().af4 = true; S.mode = 'vrfctxaf'; return undefined; }],
      ['address-family ipv6 [...]', () => err('% 這個模擬的 VRF 只有 IPv4')],
    ],
    sub: {
      vrfctxaf: [
        ['route-target <dir> <...>', rtCmd(false)],
        ['no route-target <dir> <...>', rtCmd(true)],
      ],
      nxbgpvrf: [
        ['address-family ipv4 [...]', () => { af(); S.mode = 'nxbgpvrfaf'; return undefined; }],
        ['address-family ipv6 [...]', () => err('% 這個模擬的 VRF 只有 IPv4')],
      ],
      nxbgpvrfaf: [
        ['redistribute <...>', redist(false)],
        ['no redistribute <...>', redist(true)],
        ['advertise l2vpn evpn', () => { af().adv = true; }],
        ['no advertise l2vpn evpn', () => { delete af().adv; }],
        ['network <p>', ([p]) => { const c = cidr(p); if (!c) return err('用法：network <網段>/<長度>，例如 network 10.1.1.0/24'); const a = af(); a.nets ||= []; if (!a.nets.includes(c)) a.nets.push(c); return undefined; }],
        ['no network <p>', ([p]) => { const c = cidr(p), a = af(); if (c && a.nets) a.nets = a.nets.filter((x) => x !== c); }],
        ['maximum-paths [...]', () => undefined],
      ],
    },
    // VLAN 介面底下
    svi: [
      ['ip forward', (i) => { i.ipFwd = true; }],
      ['no ip forward', (i) => { delete i.ipFwd; }],
    ],
    // router bgp 底下
    bgp: [
      ['vrf <name>', ([name]) => {
        const d = dev();
        if (!isNexus(d)) return err('% Invalid input detected：IOS 的寫法是 address-family ipv4 vrf <名稱>');
        if (!(d.vrfs || {})[name]) return err(`% VRF ${name} 還不存在（先用 vrf context ${name} 建立）`);
        (d.bgp.vrfAf ||= {})[name] ||= {};
        enter('nxbgpvrf', name);
        return undefined;
      }],
      ['no vrf <name>', ([name]) => { const a = dev().bgp.vrfAf; if (a) { delete a[name]; if (!Object.keys(a).length) delete dev().bgp.vrfAf; } }],
    ],
  };
}

/** running-config：vrf context 底下的 vni、rd 與 route-target */
export function vrfCtxLines(v) {
  const o = [];
  if (v.vni) o.push(` vni ${v.vni}${v.vniL3 ? ' l3' : ''}`);
  if (v.rd) o.push(` rd ${v.rd}`);
  const x = v.rtx || { imp: [], exp: [] }, e = v.evpn || { imp: [], exp: [] };
  if (!v.vni && !x.imp.length && !x.exp.length && !e.imp.length && !e.exp.length) return o;
  o.push(' address-family ipv4 unicast');
  const emit = (box, tail) => {
    const both = box.imp.filter((r) => box.exp.includes(r));
    for (const r of both) o.push(`  route-target both ${r}${tail}`);
    for (const r of box.imp.filter((y) => !both.includes(y))) o.push(`  route-target import ${r}${tail}`);
    for (const r of box.exp.filter((y) => !both.includes(y))) o.push(`  route-target export ${r}${tail}`);
  };
  emit(x, '');
  // 沒有另外指定的時候，NX-OS 自己帶上 auto
  if (v.vni && !e.imp.length && !e.exp.length) o.push('  route-target both auto evpn'); else emit(e, ' evpn');
  return o;
}
/** running-config：router bgp 底下每個 VRF 的那一段（NX-OS） */
export function bgpVrfLines(b) {
  const o = [];
  for (const [name, a] of Object.entries(b.vrfAf || {})) {
    o.push(`  vrf ${name}`, '    address-family ipv4 unicast');
    if (a.adv) o.push('      advertise l2vpn evpn');
    for (const n of a.nets || []) o.push(`      network ${n}`);
    if (a.conn) o.push(`      redistribute direct route-map ${a.connRm}`);
    if (a.static) o.push(`      redistribute static route-map ${a.staticRm}`);
  }
  return o;
}
