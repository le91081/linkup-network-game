// NX-OS 的 BGP EVPN 指令：nv overlay evpn、router bgp 底下的 address-family l2vpn evpn（全域與 neighbor 底下各一層）、
// evpn → vni <N> l2 → rd / route-target、anycast gateway（fabric forwarding …）。這裡只放設定與指令表，由 ios.js 接進去；
// 算路由的在 evpn.js。
//
// 語法照 Cisco Nexus 9000 NX-OS VXLAN Configuration Guide 10.5(x) 的 Configuring VXLAN BGP EVPN：
//   nv overlay evpn
//   fabric forwarding anycast-gateway-mac 0000.2222.3333
//   interface Vlan10
//     fabric forwarding mode anycast-gateway
//   interface nve1
//     host-reachability protocol bgp
//     member vni 10010
//       ingress-replication protocol bgp
//       suppress-arp
//   router bgp 65101
//     address-family l2vpn evpn
//       retain route-target all                （Spine：自己沒有 VNI，也要把路由留下來轉給別人；eBGP 一定要）
//     neighbor 10.255.0.1
//       remote-as 65000
//       update-source loopback0
//       ebgp-multihop 3
//       address-family l2vpn evpn
//         send-community extended              （route-target 是 extended community：不送就沒有人知道要匯入哪裡）
//         route-map NH-UNCHANGED out           （Spine：set ip next-hop unchanged，下一站要留著原本那台 VTEP）
//   evpn
//     vni 10010 l2
//       rd auto                                （Router ID:(32767 + VLAN 編號)）
//       route-target import auto               （AS:VNI —— 每台 Leaf 的 AS 不一樣時對不上，要手動指定）
//       route-target export auto
//
// 設定存在：
//   d.nvEvpn                 nv overlay evpn
//   d.anycastMac             'aa:bb:cc:dd:ee:ff'；SVI 的 i.anycast = true
//   d.evpn = { vnis: [{ vni, rd: 'auto' | '10.255.1.1:32777', imp: ['auto' | '65000:10010'…], exp: [...] }] }
//   d.bgp.evpn = { retain, nhRm, maxPaths }                      router bgp 底下的 address-family l2vpn evpn
//   neighbor.evpn = { sendComm: 'extended' | 'both' | 'standard', rmIn, rmOut, allowAs, noPeerAsCheck, rrClient }
//   neighbor.v4 === false    這個鄰居只有 l2vpn evpn，不交換 IPv4 的路由（overlay 專用的鄰居）
//   d.nve.hostBgp、member 的 ir: 'bgp'、arpSup（在 nxvxlan.js）
// 沒有做的：rewrite-evpn-rt-asn、route-target 的 4-byte AS 寫法、
//          ND suppression、advertise-pip；feature fabric forwarding 可以打（照文件 Nexus 9000 不需要）。
// L3VNI（member vni … associate-vrf）與 Type-5 在 nxl3vni.js，多重歸屬 (ESI) 在 vpc.js。
import { isNexus } from './mtu.js';

export const NXEV_PROMPT = { nxesi: '(config-evpn-esi)#', nxes: '(config-if-es)#', evpn: '(config-evpn)#', evpnvni: '(config-evpn-evi)#', nxbgpevpn: '(config-router-af)#', nxbgpnbrevpn: '(config-router-neighbor-af)#' };
/** exit 回到哪一層 */
export const NXEV_EXIT = { nxes: ['if', (c) => c.ifs], evpnvni: ['evpn', () => null], nxbgpevpn: ['bgp', () => null], nxbgpnbrevpn: ['nxbgpnbr', (c) => c] };
/** 這一層不認得的指令往哪一層找（貼設定的時候，neighbor 的 address-family 後面接著的是下一個 neighbor） */
export const NXEV_UP = { nxes: ['if', (c) => c.ifs], evpnvni: ['evpn', () => null], nxbgpevpn: ['bgp', () => null], nxbgpnbrevpn: ['bgp', () => null] };
export const NXEV_HELP = {
  nxesi: ['（全域的開關，底下不用再設定；接著 interface port-channel <N> → ethernet-segment <編號> → system-mac <MAC>）'],
  evpn: ['vni <VNI> l2（這個 VNI 的 EVPN 實例：底下設定 rd 與 route-target）', 'no vni <VNI> l2'],
  evpnvni: ['rd auto | rd <Router ID:編號>', 'route-target import | export | both auto（AS:VNI，每台的 AS 都一樣才對得上）', 'route-target import | export | both <AS:編號>（每台 Leaf 的 AS 不一樣時，手動指定同一個值）'],
  nxbgpevpn: ['retain route-target all（自己沒有對應的 VNI 也把路由留著：Spine 要設，不然收到就丟）', 'nexthop route-map <名稱>', 'maximum-paths <n>'],
  nxbgpnbrevpn: ['send-community extended（route-target 是 extended community，一定要送）', 'route-map <名稱> in | out（Spine 往 Leaf：set ip next-hop unchanged）', 'allowas-in [次數]、disable-peer-as-check（每台 Leaf 用同一個 AS 的時候）', 'route-reflector-client（iBGP）'],
};
const NOT_NX = '% Invalid input detected：這是 NX-OS 的指令（Nexus）';
const NEED_EVPN = "% Invalid command at '^' marker.（先在全域設定 nv overlay evpn：開啟 VXLAN 的 EVPN 控制層）";
const RT_RX = /^(?:\d{1,10}|\d+\.\d+\.\d+\.\d+):\d{1,10}$/;

/** route-target 的清單：只剩 auto 的時候，手動加一個就把 auto 換掉（照文件：auto 是沒有另外指定時自動帶上的） */
function addRt(list, v) {
  if (v === 'auto') { if (!list.includes('auto')) list.push('auto'); return; }
  if (list.length === 1 && list[0] === 'auto') list.length = 0;
  if (!list.includes(v)) list.push(v);
}
function delRt(list, v) {
  const k = list.indexOf(v);
  if (k >= 0) list.splice(k, 1);
  if (!list.length) list.push('auto');
}

/** 關掉 nv overlay evpn 的時候，跟著拿掉靠它的設定 */
export function nxevOff(d) {
  delete d.nvEvpn; delete d.evpn;
  if (d.bgp) { delete d.bgp.evpn; for (const n of d.bgp.neighbors || []) delete n.evpn; } // 只有 l2vpn evpn 的鄰居從此沒有 address-family，會停在 Idle
  if (d.nve) { delete d.nve.hostBgp; for (const m of d.nve.members || []) { if (m.ir === 'bgp') m.ir = null; delete m.arpSup; } }
}

export function nxevCommands({ dev, err, S, enter, colonMac }) {
  const on = () => !!dev().nvEvpn;
  const nbOf = (ip) => ((dev().bgp || {}).neighbors || []).find((x) => x.ip === ip) || null;
  const cur = () => nbOf(S.cur);
  const ev = () => { const n = cur(); return n ? (n.evpn ||= {}) : null; };
  const evi = () => S.cur; // evpnvni 模式：正在設定的那一筆
  const rtCmd = (no) => ([dir, v]) => {
    const d = String(dir).toLowerCase(), val = String(v).toLowerCase();
    const which = 'import'.startsWith(d) ? ['imp'] : 'export'.startsWith(d) ? ['exp'] : 'both'.startsWith(d) ? ['imp', 'exp'] : null;
    if (!which || (val !== 'auto' && !RT_RX.test(val))) return err('用法：route-target import | export | both auto | <AS:編號>，例如 route-target both 65000:10010');
    for (const k of which) (no ? delRt : addRt)(evi()[k], val);
    return undefined;
  };
  const nbrAf = [
    // send-community 與 send-community extended 是兩行，可以同時存在（等於 both）
    ['send-community [...]', ([k]) => {
      const t = String(k || '').trim().toLowerCase() || 'standard', e = ev(), had = e.sendComm;
      if (!/^(extended|both|standard)$/.test(t)) return err('用法：send-community [extended | both]');
      e.sendComm = t === 'both' || (had && had !== t) ? 'both' : t;
      return e.sendComm === 'standard' ? '（只送一般的 community：route-target 是 extended community，EVPN 要 send-community extended）' : undefined;
    }],
    ['no send-community [...]', ([k]) => {
      const t = String(k || '').trim().toLowerCase() || 'standard', e = ev();
      if (t === 'both' || e.sendComm === t) delete e.sendComm;
      else if (e.sendComm === 'both') e.sendComm = t === 'extended' ? 'standard' : 'extended';
    }],
    ['route-map <name> <dir>', ([name, dir]) => { const w = /^in$/i.test(dir) ? 'rmIn' : /^out$/i.test(dir) ? 'rmOut' : null; if (!w) return err('用法：route-map <名稱> in | out'); ev()[w] = name; return (dev().routeMaps || {})[name] ? undefined : `（route-map ${name} 還不存在：先定義它，不然這個方向什麼都不放行）`; }],
    ['no route-map <name> <dir>', ([, dir]) => { delete ev()[/^in$/i.test(dir) ? 'rmIn' : 'rmOut']; }],
    ['allowas-in [...]', ([n]) => { if (n != null && n !== '' && (!/^\d+$/.test(n) || +n < 1 || +n > 10)) return err('用法：allowas-in [1-10]'); ev().allowAs = n ? +n : 3; return undefined; }],
    ['no allowas-in [...]', () => { delete ev().allowAs; }],
    ['disable-peer-as-check', () => { ev().noPeerAsCheck = true; }],
    ['no disable-peer-as-check', () => { delete ev().noPeerAsCheck; }],
    ['route-reflector-client', () => { const n = cur(); if (+n.remoteAs !== +dev().bgp.asn) return err('% route-reflector-client 只能設在 iBGP 的鄰居上（remote-as 和自己一樣）'); ev().rrClient = true; return undefined; }],
    ['no route-reflector-client', () => { delete ev().rrClient; }],
    ['soft-reconfiguration inbound [...]', () => undefined],
    ['rewrite-evpn-rt-asn', () => err('% 這個模擬沒有 rewrite-evpn-rt-asn（把 route-target 裡的 AS 換掉，讓每台 AS 不同的 Leaf 也能用 auto）。請在 evpn → vni <VNI> l2 底下手動指定同一個 route-target，例如 route-target both 65000:10010')],
    ['next-hop-self', () => err('% VXLAN EVPN 的下一站要是原本那台 VTEP：不要 next-hop-self（Spine 往 Leaf 用 route-map 設 set ip next-hop unchanged）')],
  ];
  const enterNbrAf = () => {
    if (!on()) return err(NEED_EVPN);
    const n = cur();
    if (!n) return err('% 先設定這個鄰居的 remote-as，再進 address-family');
    // 剛用巢狀寫法建立、還沒有進過任何 address-family 的鄰居：第一個是 l2vpn evpn → 這個鄰居只交換 EVPN 的路由（overlay 專用）
    if (n.afNone) { n.v4 = false; delete n.afNone; }
    n.evpn ||= {};
    S.mode = 'nxbgpnbrevpn';
    return undefined;
  };
  return {
    config: [
      ['nv overlay evpn', () => { if (!isNexus(dev())) return err(NOT_NX); dev().nvEvpn = true; return undefined; }],
      ['no nv overlay evpn', () => { nxevOff(dev()); }],
      // ESI 多重歸屬（vpc.js 的 esOf / esBlocks）
      ['evpn esi multihoming', () => { if (!isNexus(dev())) return err(NOT_NX); dev().esiMh = true; enter('nxesi', null); return undefined; }],
      ['no evpn esi multihoming', () => { delete dev().esiMh; return undefined; }],
      ['fabric forwarding anycast-gateway-mac <mac>', ([mac]) => {
        if (!isNexus(dev())) return err(NOT_NX);
        const m = colonMac(mac);
        if (!m) return err('用法：fabric forwarding anycast-gateway-mac <MAC>，例如 fabric forwarding anycast-gateway-mac 0000.2222.3333');
        if (parseInt(m.slice(0, 2), 16) & 1) return err('% Invalid MAC：不能用群播（multicast）的 MAC 位址');
        dev().anycastMac = m;
        return undefined;
      }],
      ['no fabric forwarding anycast-gateway-mac [...]', () => { delete dev().anycastMac; }],
      ['evpn', () => { if (!isNexus(dev())) return err(NOT_NX); if (!on()) return err(NEED_EVPN); dev().evpn ||= { vnis: [] }; enter('evpn', null); return undefined; }],
      ['no evpn', () => { delete dev().evpn; }],
    ],
    // SVI 底下
    svi: [
      ['fabric forwarding mode anycast-gateway', (i) => { if (!dev().anycastMac) return err('% 先在全域設定 anycast gateway 的 MAC：fabric forwarding anycast-gateway-mac <MAC>（整個 fabric 的每一台 Leaf 都用同一個）'); i.anycast = true; return undefined; }],
      ['no fabric forwarding mode [...]', (i) => { delete i.anycast; }],
    ],
    bgp: [
      ['address-family l2vpn evpn', () => { if (!isNexus(dev())) return err('% 這個模擬只有 NX-OS 有 address-family l2vpn evpn'); if (!on()) return err(NEED_EVPN); dev().bgp.evpn ||= {}; enter('nxbgpevpn', null); return undefined; }],
      ['no address-family l2vpn evpn', () => { delete dev().bgp.evpn; }],
    ],
    nbr: [
      ['address-family l2vpn evpn', enterNbrAf],
      ['no address-family l2vpn evpn', () => { const n = cur(); if (n) delete n.evpn; }],
      ['no address-family ipv4 [...]', () => { const n = cur(); if (n) n.v4 = false; else S.nxAf4 = null; }],
      // multi-site：這個鄰居是其他站點的 BGW（nxmsite.js）
      ['peer-type fabric-external', () => { const n = cur(); if (!n) return err('% 先設定這個鄰居的 remote-as'); n.peerType = 'fabric-external'; return dev().msBgw ? undefined : '（這台不是 Border Gateway：peer-type fabric-external 只在 BGW 上有作用）'; }],
      ['no peer-type [...]', () => { const n = cur(); if (n) delete n.peerType; }],
    ],
    sub: {
      evpn: [
        ['vni <vni> l2', ([vni]) => {
          if (!/^\d+$/.test(vni) || +vni < 1 || +vni > 16777214) return err('用法：vni <1-16777214> l2');
          const e = dev().evpn;
          let x = e.vnis.find((y) => y.vni === +vni);
          if (!x) { x = { vni: +vni, rd: 'auto', imp: ['auto'], exp: ['auto'] }; e.vnis.push(x); e.vnis.sort((a, b) => a.vni - b.vni); }
          enter('evpnvni', x);
          return undefined;
        }],
        ['no vni <vni> l2', ([vni]) => { const e = dev().evpn; e.vnis = e.vnis.filter((y) => y.vni !== +vni); }],
      ],
      evpnvni: [
        ['rd <v>', ([v]) => { const t = String(v).toLowerCase(); if (t !== 'auto' && !RT_RX.test(t)) return err('用法：rd auto | rd <Router ID 或 AS>:<編號>'); evi().rd = t; return undefined; }],
        ['no rd [...]', () => { evi().rd = 'auto'; }],
        ['route-target <dir> <v>', rtCmd(false)],
        ['no route-target <dir> <v>', rtCmd(true)],
      ],
      nxbgpevpn: [
        ['retain route-target all', () => { dev().bgp.evpn.retain = true; }],
        ['no retain route-target [...]', () => { delete dev().bgp.evpn.retain; }],
        ['nexthop route-map <name>', ([name]) => { dev().bgp.evpn.nhRm = name; }],
        ['no nexthop route-map [...]', () => { delete dev().bgp.evpn.nhRm; }],
        ['maximum-paths ibgp <n>', ([n]) => (/^\d+$/.test(n) && +n >= 1 && +n <= 64 ? void (dev().bgp.evpn.maxPathsIbgp = +n) : err('用法：maximum-paths ibgp <1-64>'))],
        ['maximum-paths <n>', ([n]) => (/^\d+$/.test(n) && +n >= 1 && +n <= 64 ? void (dev().bgp.evpn.maxPaths = +n) : err('用法：maximum-paths <1-64>'))],
        ['no maximum-paths [...]', () => { delete dev().bgp.evpn.maxPaths; delete dev().bgp.evpn.maxPathsIbgp; }],
      ],
      nxesi: [], // evpn esi multihoming 底下沒有要設定的東西
      nxbgpnbrevpn: [
        ...nbrAf,
        ['address-family l2vpn evpn', () => undefined],
      ],
    },
  };
}

/** running-config：evpn 那一段（放在最後） */
export function evpnLines(d) {
  const e = d.evpn;
  if (!e || !(e.vnis || []).length) return [];
  const o = ['evpn'];
  for (const x of e.vnis) {
    o.push(`  vni ${x.vni} l2`, `    rd ${x.rd || 'auto'}`);
    for (const r of x.imp) o.push(`    route-target import ${r}`);
    for (const r of x.exp) o.push(`    route-target export ${r}`);
  }
  return [...o, '!'];
}
/** running-config：router bgp 底下全域的 address-family l2vpn evpn */
export function bgpEvpnLines(b) {
  const e = b.evpn;
  if (!e) return [];
  const o = ['  address-family l2vpn evpn'];
  if (e.maxPaths) o.push(`    maximum-paths ${e.maxPaths}`);
  if (e.maxPathsIbgp) o.push(`    maximum-paths ibgp ${e.maxPathsIbgp}`);
  if (e.nhRm) o.push(`    nexthop route-map ${e.nhRm}`);
  if (e.retain) o.push('    retain route-target all');
  return o;
}
/** running-config：neighbor 底下的 address-family l2vpn evpn */
export function nbrEvpnLines(n) {
  const e = n.evpn;
  if (!e) return [];
  const o = ['    address-family l2vpn evpn'];
  if (e.allowAs) o.push(`      allowas-in ${e.allowAs}`);
  if (e.noPeerAsCheck) o.push('      disable-peer-as-check');
  if (e.sendComm === 'standard' || e.sendComm === 'both') o.push('      send-community');
  if (e.sendComm === 'extended' || e.sendComm === 'both') o.push('      send-community extended');
  if (e.rrClient) o.push('      route-reflector-client');
  if (e.rmIn) o.push(`      route-map ${e.rmIn} in`);
  if (e.rmOut) o.push(`      route-map ${e.rmOut} out`);
  return o;
}
