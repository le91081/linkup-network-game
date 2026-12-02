// NX-OS 的 VXLAN 指令：vlan 底下的 vn-segment、interface nve1 與它底下的 member vni、ingress-replication、peer-ip。
// 設定存在 d.sw.vlans[k].vni 與 d.nve（格式見 vxlan.js）。這裡是 CLI 的指令表，由 ios.js 接進去。
//
// 語法照 Cisco Nexus 9000 NX-OS VXLAN Configuration Guide：
//   feature nv overlay
//   feature vn-segment-vlan-based
//   vlan 50
//     vn-segment 10050
//   interface nve1
//     no shutdown
//     source-interface loopback0
//     member vni 10050
//       ingress-replication protocol static
//         peer-ip 10.255.1.2
// BGP EVPN（對端由 BGP 告知，見 nxevpn.js 與 evpn.js）：
//   interface nve1
//     host-reachability protocol bgp
//     member vni 10010
//       suppress-arp
//       ingress-replication protocol bgp
//     member vni 50001 associate-vrf       （L3VNI：見 nxl3vni.js）
// 沒有做的：member vni … mcast-group（記得住，但 underlay 沒有 PIM，VNI 起不來）、global 開頭的設定。
import { isNexus } from './mtu.js';
import { parseIp } from './ip.js';

// 這個檔案只放設定與指令（ios.js 會引入）：不能引入 vxlan.js，那邊會拉進整個轉送引擎，造成循環引入
export const VNI_MAX = 16777214;

export const NXV_PROMPT = { nve: '(config-if-nve)#', nvevni: '(config-if-nve-vni)#', nveir: '(config-if-nve-vni-ingr-rep)#' };
/** 子模式的上一層：exit 回到哪裡 */
export const NXV_UP = { nvevni: ['nve', () => null], nveir: ['nvevni', (c) => c] };
export const NXV_HELP = {
  nve: ['no shutdown / shutdown', 'source-interface loopback<編號>（VTEP 的位址：外層封包的來源，underlay 要送得到）', 'host-reachability protocol bgp（哪個 MAC 在哪台 VTEP 後面由 BGP EVPN 告知，不靠廣播去學）', 'member vni <VNI>（這台要處理哪些 VNI；底下再設定廣播怎麼送）', 'show nve peers、show nve vni、show nve interface 看狀態'],
  nvevni: ['ingress-replication protocol static（廣播一台一台複製給列出來的對端；底下用 peer-ip 列）', 'ingress-replication protocol bgp（對端的清單由 BGP EVPN 自動產生）', 'suppress-arp（遠端主機的 ARP 由這台代答，不必送到每一台 VTEP）', 'mcast-group <群組位址>（用多點傳送送廣播：underlay 要跑 PIM，這個模擬沒有）'],
  nveir: ['peer-ip <對端 VTEP 的位址>（它 nve1 的 source-interface 的位址）', 'no peer-ip <位址>'],
};
const NOT_NX = '% Invalid input detected：這是 NX-OS 的指令（Nexus）';

/** 關掉 feature 的時候，跟著拿掉它的設定（和真的 NX-OS 一樣） */
export function nxvFeatureOff(d, k) {
  if (k === 'nv overlay') delete d.nve;
  if (k === 'vn-segment-vlan-based' && d.sw) for (const v of d.sw.vlans || []) delete v.vni;
}

export function nxvCommands({ dev, err, S, enter }) {
  const feat = (k) => !!(dev().features || {})[k];
  const nve = () => (dev().nve ||= { shut: true, lo: null, members: [] });
  const enterNve = () => {
    const d = dev();
    if (!isNexus(d)) return err(NOT_NX);
    if (!feat('nv overlay')) return err("% Invalid command at '^' marker.（先啟用 feature nv overlay：NVE 介面是 VXLAN 的通道端點）");
    nve();
    enter('nve', null);
    return undefined;
  };
  const member = ([vni, rest]) => {
    if (!/^\d+$/.test(vni) || +vni < 1 || +vni > VNI_MAX) return err(`% Invalid VNI：member vni <1-${VNI_MAX}>`);
    const n = nve();
    let m = n.members.find((x) => +x.vni === +vni);
    const fresh = !m;
    if (!m) { m = { vni: +vni, ir: null, peers: [], mcast: null }; n.members.push(m); n.members.sort((a, b) => a.vni - b.vni); }
    // 指令有錯的時候，剛剛才建立的那一筆不要留著
    const bad = (text) => { if (fresh) n.members = n.members.filter((x) => x !== m); return err(text); };
    const t = String(rest || '').trim().split(/\s+/).filter(Boolean);
    if (t.length) {
      if (t[0] === 'associate-vrf') {
        // L3VNI：這個 VNI 不是某個網段，而是某個 VRF 用來在 VTEP 之間送路由過的封包
        if (!n.hostBgp) return bad('% member vni … associate-vrf 要搭配 BGP EVPN：先在 interface nve1 底下設定 host-reachability protocol bgp');
        if (!fresh && !m.l3 && (m.ir || m.mcast)) return err(`% VNI ${vni} 已經是第二層的 VNI（底下有 ingress-replication 或 mcast-group）：先 no member vni ${vni}`);
        Object.assign(m, { l3: true, ir: null, peers: [], mcast: null }); delete m.arpSup;
        enter('nve', null);
        return Object.values(dev().vrfs || {}).some((v) => +v.vni === +vni) ? undefined : `（還沒有任何 VRF 用 VNI ${vni}：vrf context <名稱> 底下 vni ${vni}）`;
      }
      if (m.l3) return err(`% VNI ${vni} 是 L3VNI（associate-vrf）：先 no member vni ${vni} 才能改成第二層的 VNI`);
      if (!'mcast-group'.startsWith(t[0]) || parseIp(t[1] || '') == null) return bad('用法：member vni <VNI> [mcast-group <群組位址> | associate-vrf]');
      m.mcast = t[1]; m.ir = null;
    }
    if (m.l3) return err(`% VNI ${vni} 是某個 VRF 的 L3VNI（member vni ${vni} associate-vrf）：底下沒有可以設定的東西`);
    enter('nvevni', m);
    return m.mcast ? '（mcast-group：廣播用多點傳送送給同一個群組的 VTEP，underlay 要跑 PIM。這個網路沒有 PIM，VNI 不會起來；改用 ingress-replication protocol static）' : undefined;
  };
  const nveCmds = [
    ['no shutdown', () => { nve().shut = false; }],
    ['shutdown', () => { nve().shut = true; }],
    ['source-interface <...>', ([text]) => {
      const m = text.toLowerCase().replace(/\s+/g, '').match(/^lo(?:opback)?(\d+)$/);
      if (!m) return err('% Invalid interface：source-interface 要是 Loopback（source-interface loopback0）。VTEP 的位址不能綁在實體介面上：那條線斷了，整台 VTEP 就不見了');
      nve().lo = +m[1];
      return dev().ifaces.some((i) => i.bind.t === 'loop' && i.bind.n === +m[1]) ? undefined : `（loopback${m[1]} 還不存在：先 interface loopback${m[1]} 給它一個 /32 的位址，並且讓 underlay 的路由協定把它發布出去）`;
    }],
    ['no source-interface [...]', () => { nve().lo = null; }],
    // multi-site 的 Border Gateway：對其他站點用的共同位址 (VIP)，見 nxmsite.js
    ['multisite border-gateway interface <...>', ([text]) => {
      if (!dev().msBgw) return err("% Invalid command at '^' marker.（先在全域設定 evpn multisite border-gateway <站點編號>）");
      const m = text.toLowerCase().replace(/\s+/g, '').match(/^lo(?:opback)?(\d+)$/);
      if (!m) return err('% Invalid interface：multisite border-gateway interface 要是 Loopback（例如 loopback100）');
      nve().msLo = +m[1];
      return dev().ifaces.some((i) => i.bind.t === 'loop' && i.bind.n === +m[1]) ? undefined : `（loopback${m[1]} 還不存在：給它一個 /32 的位址，同一個站點的 BGW 用同一個，並且發布到 underlay）`;
    }],
    ['no multisite border-gateway interface [...]', () => { delete nve().msLo; }],
    ['member vni <vni> [...]', member],
    ['no member vni <vni> [...]', ([vni]) => { const n = nve(); n.members = n.members.filter((x) => +x.vni !== +vni); enter('nve', null); }],
    ['host-reachability protocol bgp', () => {
      if (!dev().nvEvpn) return err("% Invalid command at '^' marker.（先在全域設定 nv overlay evpn：開啟 VXLAN 的 EVPN 控制層）");
      nve().hostBgp = true;
      return undefined;
    }],
    ['no host-reachability protocol [...]', () => { const n = nve(); delete n.hostBgp; for (const m of n.members) { if (m.ir === 'bgp') m.ir = null; delete m.arpSup; } }],
  ];
  const vniCmds = [
    ['ingress-replication protocol <p>', ([p]) => {
      if ('bgp'.startsWith(p.toLowerCase())) {
        if (!nve().hostBgp) return err('% ingress-replication protocol bgp 要搭配 BGP EVPN：先在 interface nve1 底下設定 host-reachability protocol bgp');
        S.cur.ir = 'bgp'; S.cur.peers = []; S.cur.mcast = null;
        return undefined;
      }
      if (!'static'.startsWith(p.toLowerCase())) return err('用法：ingress-replication protocol static | bgp');
      S.cur.ir = 'static'; S.cur.mcast = null;
      enter('nveir', S.cur);
      return undefined;
    }],
    ['no ingress-replication [...]', () => { S.cur.ir = null; S.cur.peers = []; }],
    ['mcast-group <ip>', ([ip]) => {
      if (parseIp(ip) == null || (parseIp(ip) >>> 28) !== 14) return err('用法：mcast-group <多點傳送的群組位址，224.0.0.0 – 239.255.255.255>');
      S.cur.mcast = ip; S.cur.ir = null;
      return '（mcast-group 要 underlay 跑 PIM：這個網路沒有，VNI 不會起來）';
    }],
    ['no mcast-group [...]', () => { S.cur.mcast = null; }],
    ['suppress-arp', () => { if (!nve().hostBgp) return err('% suppress-arp 要搭配 BGP EVPN（VTEP 靠 BGP 告知的 MAC 與 IP 替遠端的主機回 ARP）：先在 interface nve1 底下設定 host-reachability protocol bgp'); S.cur.arpSup = true; return undefined; }],
    ['suppress-arp disable', () => { delete S.cur.arpSup; }],
    ['multisite ingress-replication', () => { if (!dev().msBgw) return err("% Invalid command at '^' marker.（multisite ingress-replication 只在 Border Gateway 上：先 evpn multisite border-gateway <站點編號>）"); S.cur.msIr = true; return undefined; }],
    ['no multisite ingress-replication [...]', () => { delete S.cur.msIr; }],
    ['no suppress-arp [...]', () => { delete S.cur.arpSup; }],
  ];
  const irCmds = [
    ['peer-ip <ip>', ([ip]) => {
      if (parseIp(ip) == null) return err('用法：peer-ip <對端 VTEP 的 IP 位址>');
      if (!S.cur.peers.includes(ip)) S.cur.peers.push(ip);
      return undefined;
    }],
    ['no peer-ip <ip>', ([ip]) => { S.cur.peers = S.cur.peers.filter((x) => x !== ip); }],
  ];
  return {
    config: [
      ['interface nve1', enterNve],
      ['interface nve <n>', ([n]) => (+n === 1 ? enterNve() : err('% NVE 介面只有一個：interface nve1'))],
      ['no interface nve1', () => { delete dev().nve; }],
      ['no interface nve <n>', () => { delete dev().nve; }],
    ],
    vlan: [
      ['vn-segment <vni>', ([vni]) => {
        const d = dev();
        if (!isNexus(d)) return err(NOT_NX);
        if (!feat('vn-segment-vlan-based')) return err("% Invalid command at '^' marker.（先啟用 feature vn-segment-vlan-based：VLAN 才能對應到 VNI）");
        if (!/^\d+$/.test(vni) || +vni < 4096 || +vni > VNI_MAX + 1) return err('% Invalid VN-Segment：vn-segment <4096-16777215>');
        if (S.cur.id === 1) return err('% VLAN 1 不能對應到 VNI');
        const other = d.sw.vlans.find((v) => v !== S.cur && +v.vni === +vni);
        if (other) return err(`ERROR: VN-Segment ${vni} is already mapped to VLAN ${other.id}（一個 VNI 在一台交換器上只能對應一個 VLAN）`);
        S.cur.vni = +vni;
        return undefined;
      }],
      ['no vn-segment [...]', () => { delete S.cur.vni; }],
    ],
    sub: { nve: nveCmds, nvevni: [...vniCmds, ...nveCmds], nveir: [...irCmds, ...vniCmds, ...nveCmds] },
  };
}

/** running-config：interface nve1 那一段 */
export function nveLines(d) {
  const n = d.nve;
  if (!n) return [];
  const o = ['interface nve1', n.shut === false ? ' no shutdown' : ' shutdown'];
  if (n.hostBgp) o.push(' host-reachability protocol bgp');
  if (n.lo != null) o.push(` source-interface loopback${n.lo}`);
  if (n.msLo != null) o.push(` multisite border-gateway interface loopback${n.msLo}`);
  for (const m of n.members || []) {
    if (m.l3) { o.push(` member vni ${m.vni} associate-vrf`); continue; }
    o.push(m.mcast ? ` member vni ${m.vni} mcast-group ${m.mcast}` : ` member vni ${m.vni}`);
    if (m.arpSup) o.push('  suppress-arp');
    if (m.msIr) o.push('  multisite ingress-replication');
    if (m.ir === 'bgp') o.push('  ingress-replication protocol bgp');
    if (m.ir === 'static') { o.push('  ingress-replication protocol static'); for (const p of m.peers || []) o.push(`   peer-ip ${p}`); }
  }
  return [...o, '!'];
}
