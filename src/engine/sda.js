// Cisco SD-Access：Catalyst Center 建的園區 fabric。控制層是 LISP、資料層是 VXLAN、群組政策是 SGT。
//
// 角色（同一台可以兼好幾個）：
//   Control plane（CP）  LISP 的 Map-Server / Map-Resolver：每台 edge 把接在自己底下的端點（IP /32）註冊上來，別台查詢時回答
//   Edge                  ITR / ETR + anycast gateway：主機的閘道就在它接的那台 edge 上（每台 edge 同一個 IP、同一個 MAC）
//   Border                fabric 對外的出口（PETR）：edge 查不到的目的地都送給它，它再交給外面的 fusion router
// 設定（IOS XE 的 router lisp，Catalyst Center 佈建時推下去的那一份，見下面的指令表）：d.lisp
//   locSets: { 名稱: { ifs: [{ if: 'Loopback0', pri, wt }] } }、defSet、locTable
//   v4 / eth: { vxlan, itrMr: [IP], etrMs: [{ ip, key }], proxyReply: [IP], etr, itr, sgt, noAway, usePetr: [IP], proxyEtr, proxyItr, ms, mr }
//   iids: { 4099: { probe, dyn: { 名稱: { maps: [{ net, bits, set }] } }, v4: { vrf, mcDefault, sgt, maps, routeImport }, eth: { vlan, bcast, flood, macMap } } }
//   sites: { 名稱: { desc, key, recs: [{ iid, net, bits, more } | { iid, anyMac }], defEtr: [iid] } }
//   minMask、srcLoc
// 介面：i.lispMob（lisp mobility <dynamic-eid>）、i.lispNoLive、i.macOv（mac-address，anycast gateway 的虛擬 MAC）
//
// 執行期（computeSda，路由算好之後）：state.rt.sda = { nodes: { id: { rloc, sessions, eps, db } }, regs: { CP: [...] }, cnt: { CP: { reg, auth, novalid } } }
//   1. LISP session：每台 fabric 節點從自己的 RLOC（Loopback0）用 TCP 4342 真的連到 map-server / map-resolver
//   2. 註冊：edge 的 device-tracking 找出 lisp mobility 的 VLAN 介面底下、dynamic-eid 範圍內的主機，用 etr map-server 的金鑰註冊；
//      CP 的 site 要有涵蓋它的 eid-record，authentication-key 要和 edge 的金鑰一樣
//   3. map-cache：其他節點向 map-resolver 查得到的 EID 放進那個 VN（VRF）的路由表（code l，下一站是對方的 RLOC），
//      查不到的走 map-cache 0.0.0.0/0 → use-petr（border）
//   資料層（sim/forward.js）：封包包進 VXLAN（UDP 4789，VNI = instance-id），來源的 SGT 放在 VXLAN-GPO 裡帶過去，在 egress 的 edge 照 SGACL 執行；
//   主機問的是同網段、在別台 edge 底下的主機時，這台 edge 用 anycast gateway 的 MAC 代答 ARP
// 沒有做的：L2 instance 的橋接（ARP 轉單播、flood arp-nd）、Pub/Sub、多台 CP、無線（fabric WLC）、extended node、LISP 的 RLOC probing。
import { parseIp, fmtIp, netOf, parseCidr } from './ip.js';
import { transact } from './sim.js';
import { l2Explore } from './sim/l2.js';
import { findOwner } from './sim/forward.js';
import { lookupRoute } from './sim/l3.js';
import { classify } from './cts.js';
import { CATALOG } from './model.js';

const XE = new Set(['isr4321', 'isr4331', 'c9300', 'c9300u']);
export const lispCapable = (d) => !!(d && XE.has(d.model) && CATALOG[d.model]);
const hex = (s) => [...String(s)].map((c) => c.charCodeAt(0).toString(16).padStart(4, '0')).join('');
const unhex = (h) => (h.match(/.{4}/g) || []).map((x) => String.fromCharCode(parseInt(x, 16))).join('');
/** key 7 <加密>（和這個模擬的 service password-encryption 同一種可逆的編碼）或明文 → 明文 */
const readKey = (rest) => { const t = String(rest || '').trim().split(/\s+/); return t[0] === '7' && t[1] && /^([0-9a-f]{4})+$/i.test(t[1]) ? unhex(t[1]) : t[0] === '0' ? t[1] || '' : t.join(' '); };

export const LISP_PROMPT = {
  lisp: '(config-router-lisp)#', lisploc: '(config-router-lisp-locator-set)#', lispsvc: '(config-router-lisp-serv-ipv4)#', lispsvce: '(config-router-lisp-serv-eth)#',
  lispiid: '(config-router-lisp-inst)#', lispdyn: '(config-router-lisp-inst-dyn-eid)#', lispiidv4: '(config-router-lisp-inst-serv-ipv4)#', lispiide: '(config-router-lisp-inst-serv-eth)#', lispsite: '(config-router-lisp-site)#',
};
export const LISP_HELP = {
  lisp: ['locator-set <名稱>', 'locator default-set <名稱>', 'service ipv4 | ethernet', 'instance-id <IID>', 'site <名稱>（control plane）', 'ipv4 locator reachability minimum-mask-length 32', 'ipv4 source-locator Loopback0', 'exit-router-lisp'],
  lisploc: ['IPv4-interface Loopback0 priority 10 weight 10', 'exit-locator-set'],
  lispsvc: ['encapsulation vxlan', 'itr map-resolver <IP>', 'etr map-server <IP> key [7] <金鑰>', 'etr', 'sgt', 'use-petr <border 的 RLOC>', 'proxy-etr', 'proxy-itr <IP>', 'map-server', 'map-resolver', 'exit-service-ipv4'],
  lispsvce: ['itr map-resolver <IP>', 'etr map-server <IP> key [7] <金鑰>', 'etr', 'exit-service-ethernet'],
  lispiid: ['dynamic-eid <名稱>', 'service ipv4 | ethernet', 'remote-rloc-probe on-route-change', 'exit-instance-id'],
  lispdyn: ['database-mapping <網段> locator-set <名稱>', 'exit-dynamic-eid'],
  lispiidv4: ['eid-table vrf <VN> | eid-table default', 'map-cache 0.0.0.0/0 map-request', 'sgt', 'database-mapping <網段> locator-set <名稱>', 'exit-service-ipv4'],
  lispiide: ['eid-table vlan <VLAN>', 'broadcast-underlay <群組>', 'flood arp-nd', 'database-mapping mac locator-set <名稱>', 'exit-service-ethernet'],
  lispsite: ['authentication-key [7] <金鑰>', 'eid-record instance-id <IID> <網段> accept-more-specifics', 'eid-record instance-id <IID> any-mac', 'description <文字>', 'exit-site'],
};
export const LISP_UP = {
  lisploc: ['lisp', () => null], lispsvc: ['lisp', () => null], lispsvce: ['lisp', () => null], lispiid: ['lisp', () => null], lispsite: ['lisp', () => null],
  lispdyn: ['lispiid', (c) => c.iid], lispiidv4: ['lispiid', (c) => c], lispiide: ['lispiid', (c) => c],
};
const NOT = '% Invalid input detected：router lisp 要 IOS XE（Catalyst 9300、ISR 4000）';
const svc = () => ({ vxlan: false, itrMr: [], etrMs: [], proxyReply: [], etr: false, itr: false, sgt: false, noAway: false, usePetr: [], proxyEtr: false, proxyItr: '', ms: false, mr: false });
export const newLisp = () => ({ locTable: '', locSets: {}, defSet: '', v4: svc(), eth: svc(), iids: {}, sites: {}, minMask: null, srcLoc: '' });
const addU = (list, v) => { if (!list.includes(v)) list.push(v); };
const cidr = (s) => { const c = parseCidr(String(s)); return c ? { net: netOf(c.ip ?? c.net, c.bits), bits: c.bits } : null; };

export function lispCommands({ dev, err, S, enter, each, colonMac }) {
  const L = () => dev().lisp;
  const toConfig = () => { S.mode = 'config'; S.cur = null; return undefined; };
  // service ipv4 與 service ethernet 共用的指令（k 是 v4 或 eth）
  const svcCmds = (k, exitWord) => [
    ['encapsulation vxlan', () => { L()[k].vxlan = true; }],
    ['itr map-resolver <ip>', ([ip]) => { if (parseIp(ip) == null) return err('用法：itr map-resolver <IP>'); addU(L()[k].itrMr, ip); return undefined; }],
    ['no itr map-resolver <ip>', ([ip]) => { L()[k].itrMr = L()[k].itrMr.filter((x) => x !== ip); }],
    ['etr map-server <ip> proxy-reply', ([ip]) => { addU(L()[k].proxyReply, ip); }],
    ['etr map-server <ip> key [...]', ([ip, rest]) => {
      if (parseIp(ip) == null || !String(rest || '').trim()) return err('用法：etr map-server <IP> key [7] <金鑰>');
      const list = L()[k].etrMs, e = list.find((x) => x.ip === ip), key = readKey(rest);
      if (e) e.key = key; else list.push({ ip, key });
      return undefined;
    }],
    ['no etr map-server <ip> [...]', ([ip]) => { L()[k].etrMs = L()[k].etrMs.filter((x) => x.ip !== ip); L()[k].proxyReply = L()[k].proxyReply.filter((x) => x !== ip); }],
    ['etr', () => { L()[k].etr = true; }], ['no etr', () => { L()[k].etr = false; }],
    ['itr', () => { L()[k].itr = true; }], ['no itr', () => { L()[k].itr = false; }],
    ['sgt', () => { L()[k].sgt = true; }], ['no sgt', () => { L()[k].sgt = false; }],
    ['no map-cache away-eids send-map-request', () => { L()[k].noAway = true; }],
    ['use-petr <ip> [...]', ([ip]) => { if (parseIp(ip) == null) return err('用法：use-petr <border 的 RLOC>'); addU(L()[k].usePetr, ip); return undefined; }],
    ['no use-petr <ip> [...]', ([ip]) => { L()[k].usePetr = L()[k].usePetr.filter((x) => x !== ip); }],
    ['proxy-etr', () => { L()[k].proxyEtr = true; }], ['no proxy-etr', () => { L()[k].proxyEtr = false; }],
    ['proxy-itr <ip>', ([ip]) => { if (parseIp(ip) == null) return err('用法：proxy-itr <自己的 RLOC>'); L()[k].proxyItr = ip; return undefined; }],
    ['no proxy-itr [...]', () => { L()[k].proxyItr = ''; }],
    ['map-server', () => { L()[k].ms = true; }], ['no map-server', () => { L()[k].ms = false; }],
    ['map-resolver', () => { L()[k].mr = true; }], ['no map-resolver', () => { L()[k].mr = false; }],
    [exitWord, () => { enter('lisp', null); return undefined; }],
  ];
  const iid = () => L().iids[S.cur];
  return {
    config: [
      ['router lisp', () => { if (!lispCapable(dev())) return err(NOT); dev().lisp ||= newLisp(); enter('lisp', null); return undefined; }],
      ['no router lisp', () => { delete dev().lisp; }],
    ],
    sub: {
      lisp: [
        ['locator-table default', () => { L().locTable = 'default'; }],
        ['locator-set <name>', ([n]) => { L().locSets[n] ||= { ifs: [] }; enter('lisploc', n); return undefined; }],
        ['no locator-set <name>', ([n]) => { delete L().locSets[n]; }],
        ['locator default-set <name>', ([n]) => { L().defSet = n; return L().locSets[n] ? undefined : `（locator-set ${n} 還不存在）`; }],
        ['service ipv4', () => { enter('lispsvc', null); return undefined; }],
        ['service ethernet', () => { enter('lispsvce', null); return undefined; }],
        ['instance-id <n>', ([n]) => { if (!/^\d+$/.test(n) || +n > 16777215) return err('用法：instance-id <0-16777215>'); L().iids[+n] ||= { probe: false, dyn: {}, v4: null, eth: null }; enter('lispiid', +n); return undefined; }],
        ['no instance-id <n>', ([n]) => { delete L().iids[+n]; }],
        ['site <name>', ([n]) => { L().sites[n] ||= { desc: '', key: '', recs: [], defEtr: [] }; enter('lispsite', n); return undefined; }],
        ['no site <name>', ([n]) => { delete L().sites[n]; }],
        ['ipv4 locator reachability minimum-mask-length <n>', ([n]) => { L().minMask = +n; }],
        ['ipv4 source-locator <if>', ([i]) => { L().srcLoc = i; }],
        ['exit-router-lisp', toConfig],
      ],
      lisploc: [
        ['ipv4-interface <if> priority <p> weight <w>', ([i, p, w]) => { const s = L().locSets[S.cur]; s.ifs = s.ifs.filter((x) => x.if.toLowerCase() !== i.toLowerCase()); s.ifs.push({ if: i, pri: +p, wt: +w }); return undefined; }],
        ['no ipv4-interface <if> [...]', ([i]) => { const s = L().locSets[S.cur]; s.ifs = s.ifs.filter((x) => x.if.toLowerCase() !== i.toLowerCase()); }],
        ['exit-locator-set', () => { enter('lisp', null); return undefined; }],
      ],
      lispsvc: svcCmds('v4', 'exit-service-ipv4'),
      lispsvce: svcCmds('eth', 'exit-service-ethernet'),
      lispiid: [
        ['remote-rloc-probe on-route-change', () => { iid().probe = true; }],
        ['dynamic-eid <name>', ([n]) => { iid().dyn[n] ||= { maps: [] }; enter('lispdyn', { iid: S.cur, name: n }); return undefined; }],
        ['no dynamic-eid <name>', ([n]) => { delete iid().dyn[n]; }],
        ['service ipv4', () => { iid().v4 ||= { vrf: null, mcDefault: false, sgt: false, maps: [], routeImport: false }; enter('lispiidv4', S.cur); return undefined; }],
        ['service ethernet', () => { iid().eth ||= { vlan: null, bcast: '', flood: false, macMap: '' }; enter('lispiide', S.cur); return undefined; }],
        ['exit-instance-id', () => { enter('lisp', null); return undefined; }],
      ],
      lispdyn: [
        ['database-mapping <net> locator-set <name>', ([n, set]) => { const c = cidr(n); if (!c) return err('用法：database-mapping <網段/長度> locator-set <名稱>'); const d = L().iids[S.cur.iid].dyn[S.cur.name]; d.maps = d.maps.filter((x) => !(x.net === c.net && x.bits === c.bits)); d.maps.push({ ...c, set }); return undefined; }],
        ['no database-mapping <net> [...]', ([n]) => { const c = cidr(n), d = L().iids[S.cur.iid].dyn[S.cur.name]; if (c) d.maps = d.maps.filter((x) => !(x.net === c.net && x.bits === c.bits)); }],
        ['exit-dynamic-eid', () => { enter('lispiid', S.cur.iid); return undefined; }],
      ],
      lispiidv4: [
        ['eid-table vrf <v>', ([v]) => { L().iids[S.cur].v4.vrf = v; return (dev().vrfs || {})[v] ? undefined : `（VRF ${v} 還不存在：vrf definition ${v}）`; }],
        ['eid-table default', () => { L().iids[S.cur].v4.vrf = ''; }],
        ['map-cache 0.0.0.0/0 map-request', () => { L().iids[S.cur].v4.mcDefault = true; }],
        ['no map-cache 0.0.0.0/0 map-request', () => { L().iids[S.cur].v4.mcDefault = false; }],
        ['sgt', () => { L().iids[S.cur].v4.sgt = true; }],
        ['database-mapping <net> locator-set <name>', ([n, set]) => { const c = cidr(n); if (!c) return err('用法：database-mapping <網段/長度> locator-set <名稱>'); const v = L().iids[S.cur].v4; v.maps = v.maps.filter((x) => !(x.net === c.net && x.bits === c.bits)); v.maps.push({ ...c, set }); return undefined; }],
        ['route-import database bgp [...]', () => { L().iids[S.cur].v4.routeImport = true; }],
        ['exit-service-ipv4', () => { enter('lispiid', S.cur); return undefined; }],
      ],
      lispiide: [
        ['eid-table vlan <n>', ([n]) => { L().iids[S.cur].eth.vlan = +n; }],
        ['broadcast-underlay <ip>', ([ip]) => { L().iids[S.cur].eth.bcast = ip; }],
        ['flood arp-nd', () => { L().iids[S.cur].eth.flood = true; }],
        ['database-mapping mac locator-set <name>', ([set]) => { L().iids[S.cur].eth.macMap = set; }],
        ['exit-service-ethernet', () => { enter('lispiid', S.cur); return undefined; }],
      ],
      lispsite: [
        ['description <...>', ([t]) => { L().sites[S.cur].desc = t; }],
        ['authentication-key [...]', ([rest]) => { if (!String(rest || '').trim()) return err('用法：authentication-key [7] <金鑰>'); L().sites[S.cur].key = readKey(rest); return undefined; }],
        ['no authentication-key [...]', () => { L().sites[S.cur].key = ''; }],
        ['eid-record instance-id <n> any-mac', ([n]) => { const s = L().sites[S.cur]; if (!s.recs.some((r) => r.iid === +n && r.anyMac)) s.recs.push({ iid: +n, anyMac: true }); }],
        ['eid-record instance-id <n> <net> [...]', ([n, p, rest]) => {
          const c = cidr(p);
          if (!c) return err('用法：eid-record instance-id <IID> <網段/長度> [accept-more-specifics]');
          const s = L().sites[S.cur];
          s.recs = s.recs.filter((r) => !(r.iid === +n && r.net === c.net && r.bits === c.bits));
          s.recs.push({ iid: +n, ...c, more: /accept-more-specifics/i.test(rest || '') });
          return undefined;
        }],
        ['no eid-record instance-id <n> <net> [...]', ([n, p]) => { const c = cidr(p), s = L().sites[S.cur]; if (c) s.recs = s.recs.filter((r) => !(r.iid === +n && r.net === c.net && r.bits === c.bits)); }],
        ['allow-locator-default-etr instance-id <n> ipv4', ([n]) => { addU(L().sites[S.cur].defEtr, +n); }],
        ['exit-site', () => { enter('lisp', null); return undefined; }],
      ],
    },
    // VLAN 介面：anycast gateway 的虛擬 MAC、lisp mobility
    ifc: [
      ['lisp mobility <name>', ([n]) => each((t) => (t.iface && t.iface.bind.t === 'svi' ? void (t.iface.lispMob = n) : err(`${t.name}：lisp mobility 要設在 VLAN 介面上`)))],
      ['no lisp mobility liveness test', () => each((t) => { if (t.iface) t.iface.lispNoLive = true; })],
      ['no lisp mobility [...]', () => each((t) => { if (t.iface) delete t.iface.lispMob; })],
      ['mac-address <mac>', ([m]) => { const v = colonMac(m); if (!v) return err('用法：mac-address <MAC>，例如 mac-address 0000.0c9f.f341'); return each((t) => (t.iface ? void (t.iface.macOv = v) : err(`${t.name}：mac-address 要設在第三層介面上`))); }],
      ['no mac-address [...]', () => each((t) => { if (t.iface) delete t.iface.macOv; })],
    ],
  };
}

const dotMac = (m) => String(m || '').replace(/:/g, '').replace(/(.{4})(?=.)/g, '$1.');
/** 介面底下多出來的那幾行（放在 ip 設定之後） */
export const lispIfLines = (i) => [...(i.lispNoLive ? [' no lisp mobility liveness test'] : []), ...(i.lispMob ? [` lisp mobility ${i.lispMob}`] : [])];
export const macOvLine = (i) => (i.macOv ? [` mac-address ${dotMac(i.macOv)}`] : []);

/** running-config：router lisp 那一段 */
export function lispLines(d) {
  const l = d.lisp;
  if (!l) return [];
  const o = ['router lisp'];
  if (l.locTable) o.push(` locator-table ${l.locTable}`);
  for (const [n, s] of Object.entries(l.locSets)) o.push(` locator-set ${n}`, ...s.ifs.map((x) => `  IPv4-interface ${x.if} priority ${x.pri} weight ${x.wt}`), '  exit-locator-set', ' !');
  if (l.defSet) o.push(` locator default-set ${l.defSet}`);
  const svcL = (v, name, exitWord) => {
    const any = v.vxlan || v.itrMr.length || v.etrMs.length || v.etr || v.itr || v.sgt || v.usePetr.length || v.proxyEtr || v.proxyItr || v.ms || v.mr || v.noAway;
    if (!any) return;
    o.push(` service ${name}`, ...(v.vxlan ? ['  encapsulation vxlan'] : []), ...v.itrMr.map((x) => `  itr map-resolver ${x}`),
      ...v.etrMs.map((x) => `  etr map-server ${x.ip} key 7 ${hex(x.key)}`), ...v.proxyReply.map((x) => `  etr map-server ${x} proxy-reply`),
      ...(v.itr ? ['  itr'] : []), ...(v.etr ? ['  etr'] : []), ...(v.sgt ? ['  sgt'] : []), ...(v.noAway ? ['  no map-cache away-eids send-map-request'] : []),
      ...v.usePetr.map((x) => `  use-petr ${x}`), ...(v.proxyEtr ? ['  proxy-etr'] : []), ...(v.proxyItr ? [`  proxy-itr ${v.proxyItr}`] : []),
      ...(v.ms ? ['  map-server'] : []), ...(v.mr ? ['  map-resolver'] : []), `  ${exitWord}`, ' !');
  };
  svcL(l.v4, 'ipv4', 'exit-service-ipv4');
  svcL(l.eth, 'ethernet', 'exit-service-ethernet');
  const pfx = (x) => `${fmtIp(x.net)}/${x.bits}`;
  for (const [n, I] of Object.entries(l.iids).sort((a, b) => +a[0] - +b[0])) {
    o.push(` instance-id ${n}`, ...(I.probe ? ['  remote-rloc-probe on-route-change'] : []));
    for (const [dn, dd] of Object.entries(I.dyn)) o.push(`  dynamic-eid ${dn}`, ...dd.maps.map((m) => `   database-mapping ${pfx(m)} locator-set ${m.set}`), '   exit-dynamic-eid', '  !');
    if (I.v4) o.push('  service ipv4', I.v4.vrf ? `   eid-table vrf ${I.v4.vrf}` : '   eid-table default', ...I.v4.maps.map((m) => `   database-mapping ${pfx(m)} locator-set ${m.set}`), ...(I.v4.mcDefault ? ['   map-cache 0.0.0.0/0 map-request'] : []), ...(I.v4.routeImport ? ['   route-import database bgp'] : []), ...(I.v4.sgt ? ['   sgt'] : []), '   exit-service-ipv4', '  !');
    if (I.eth) o.push('  service ethernet', ...(I.eth.vlan != null ? [`   eid-table vlan ${I.eth.vlan}`] : []), ...(I.eth.bcast ? [`   broadcast-underlay ${I.eth.bcast}`] : []), ...(I.eth.flood ? ['   flood arp-nd'] : []), ...(I.eth.macMap ? [`   database-mapping mac locator-set ${I.eth.macMap}`] : []), '   exit-service-ethernet', '  !');
    o.push('  exit-instance-id', ' !');
  }
  for (const [n, s] of Object.entries(l.sites)) {
    o.push(` site ${n}`, ...(s.desc ? [`  description ${s.desc}`] : []), ...(s.key ? [`  authentication-key 7 ${hex(s.key)}`] : []),
      ...s.recs.map((r) => (r.anyMac ? `  eid-record instance-id ${r.iid} any-mac` : `  eid-record instance-id ${r.iid} ${pfx(r)}${r.more ? ' accept-more-specifics' : ''}`)), ...s.defEtr.map((n2) => `  allow-locator-default-etr instance-id ${n2} ipv4`), '  exit-site', ' !');
  }
  if (l.minMask != null) o.push(` ipv4 locator reachability minimum-mask-length ${l.minMask}`);
  if (l.srcLoc) o.push(` ipv4 source-locator ${l.srcLoc}`);
  return [...o, ' exit-router-lisp', '!'];
}

// ───────────────────────── 執行期 ─────────────────────────

const alive = (state, d) => !(state.down || {})[d.id] && !(state.rt.off || {})[d.id];
const loopOf = (d, name) => { const m = String(name || '').match(/^lo\w*?(\d+)$/i); return m ? d.ifaces.find((i) => i.bind.t === 'loop' && i.bind.n === +m[1]) : null; };
/** 這台 fabric 節點的 RLOC（locator-set 裡的 Loopback 的位址） */
export function rlocOf(d) {
  const l = d.lisp;
  if (!l) return null;
  const set = l.locSets[l.defSet] || Object.values(l.locSets)[0];
  const i = set && set.ifs[0] ? loopOf(d, set.ifs[0].if) : null;
  return i && i.rt && i.rt.link && i.rt.ip != null ? i.rt.ip : null;
}
const inNet = (ip, x) => netOf(ip, x.bits) === x.net;

/** device-tracking：lisp mobility 的 VLAN 介面底下、dynamic-eid 範圍內的主機 */
export function trackEndpoints(state, d) {
  const l = d.lisp, out = [];
  if (!l) return out;
  for (const [iidNo, I] of Object.entries(l.iids)) {
    if (!I.v4) continue;
    for (const svi of d.ifaces.filter((i) => i.bind.t === 'svi' && i.lispMob && I.dyn[i.lispMob] && (i.vrf || '') === (I.v4.vrf || ''))) {
      if (!svi.rt || !svi.rt.link || svi.rt.ip == null) continue;
      const maps = I.dyn[svi.lispMob].maps;
      for (const e of l2Explore(state, d.id, svi)) {
        const ip = e.iface && e.iface.rt && e.iface.rt.ip;
        if (e.dev === d.id || ip == null || !maps.some((m) => inNet(ip, m)) || out.some((x) => x.ip === ip && x.iid === +iidNo)) continue;
        const first = (e.path || [])[0], port = !first ? '' : first.from === d.id ? first.fromPort : first.to === d.id ? first.toPort : '';
        out.push({ ip, mac: e.iface.rt.mac, iid: +iidNo, vlan: svi.bind.vlan, svi: svi.id, port, dev: e.dev, sgt: classify(d, ip, svi.bind.vlan) ?? 0 });
      }
    }
  }
  return out;
}
/** CP 的 site 裡涵蓋這個 EID 的 eid-record */
const siteFor = (C, iid, ip) => {
  for (const [name, s] of Object.entries(C.lisp.sites)) {
    const r = s.recs.find((x) => !x.anyMac && x.iid === iid && inNet(ip, x) && (x.more || x.bits === 32));
    if (r) return { name, s, rec: r };
  }
  return null;
};

/** 到現在為止收到的 Map-Register：每個端點每分鐘一個 */
const regCount = (a, now) => { const n = 1 + Math.floor(Math.max(0, now - a.since) / 60); return Object.fromEntries(['reg', 'auth', 'novalid'].map((k) => [k, a.base[k] + (a.rate[k] || 0) * n])); };

export function computeSda(state) {
  const out = (state.rt.sda = { nodes: {}, regs: {}, cnt: {} });
  const nodes = Object.values(state.devices).filter((d) => d.lisp && alive(state, d));
  if (!nodes.length) return;
  for (const N of nodes) out.nodes[N.id] = { rloc: rlocOf(N), sessions: [], eps: [], db: [] };
  const cpOk = (C) => !!(C && C.lisp && alive(state, C) && (C.lisp.v4.ms || C.lisp.v4.mr));
  // 1. LISP session（TCP 4342，從 RLOC 出去）
  for (const N of nodes) {
    const R = out.nodes[N.id], peers = [...new Set([...N.lisp.v4.itrMr, ...N.lisp.v4.etrMs.map((x) => x.ip)])];
    for (const p of peers) {
      const ip = parseIp(p);
      const s = { ip: p, up: false, why: '', cp: null };
      R.sessions.push(s);
      if (R.rloc == null) { s.why = 'locator-set 的 Loopback 沒有位址（RLOC）'; continue; }
      const r = transact(state, N.id, { proto: 'tcp', dst: ip, dport: 4342, srcIp: R.rloc, quiet: true });
      const C = r.ok ? state.devices[r.responder] : null;
      if (!r.ok) s.why = r.reason;
      else if (!cpOk(C)) s.why = `${C ? C.name : p} 不是 map-server / map-resolver`;
      else Object.assign(s, { up: true, cp: C.id });
    }
  }
  const sessTo = (N, ip) => out.nodes[N.id].sessions.find((s) => s.ip === ip && s.up);
  // 2. 註冊
  for (const N of nodes) {
    const R = out.nodes[N.id];
    if (!N.lisp.v4.etr) continue;
    R.eps = trackEndpoints(state, N);
    for (const ms of N.lisp.v4.etrMs) {
      const s = sessTo(N, ms.ip);
      for (const ep of R.eps) {
        const rec = { ep, ms: ms.ip, ack: false, why: '' };
        R.db.push(rec);
        if (!s) { rec.why = `和 map-server ${ms.ip} 沒有 LISP session`; continue; }
        const C = state.devices[s.cp], cnt = (out.cnt[C.id] ||= { reg: 0, auth: 0, novalid: 0 });
        cnt.reg++;
        const site = siteFor(C, ep.iid, ep.ip);
        if (!site) { cnt.novalid++; rec.why = `${C.name} 的 site 沒有涵蓋 ${fmtIp(ep.ip)} 的 eid-record（instance-id ${ep.iid}）：Not valid site eid prefix`; continue; }
        if (site.s.key !== ms.key) { cnt.auth++; rec.why = `金鑰和 ${C.name} 的 site ${site.name} 的 authentication-key 不一樣：註冊被拒絕（Authentication failure）`; continue; }
        rec.ack = true;
        (out.regs[C.id] ||= []).push({ site: site.name, rec: site.rec, iid: ep.iid, ip: ep.ip, mac: ep.mac, rloc: R.rloc, by: N.id, sgt: ep.sgt });
      }
    }
  }
  // 每台 edge 每 60 秒重新註冊一次：show lisp service ipv4 statistics 的數字會一直往上加（開場時已經跑了兩個小時）
  const now = state.clock, acc = ((state.dyn ||= {}).sdaCnt ||= {});
  for (const [id, c] of Object.entries(out.cnt)) {
    const a = (acc[id] ||= { since: now - 7200, rate: { ...c }, base: { reg: 0, auth: 0, novalid: 0 } });
    if (JSON.stringify(a.rate) !== JSON.stringify(c)) Object.assign(a, { base: regCount(a, now), rate: { ...c }, since: now });
  }
  // 3. map-cache：查得到的 EID 放進 VN 的路由表；查不到的走 PETR
  for (const N of nodes) {
    const v4 = N.lisp.v4;
    if (!(v4.itr || v4.proxyItr || v4.itrMr.length)) continue;
    const mr = v4.itrMr.map((ip) => sessTo(N, ip)).find(Boolean);
    for (const [iidNo, I] of Object.entries(N.lisp.iids)) {
      if (!I.v4 || I.v4.vrf == null) continue;
      const vrf = I.v4.vrf;
      if (mr) {
        for (const r of (out.regs[mr.cp] || []).filter((x) => x.iid === +iidNo && x.by !== N.id)) {
          const g = underlay(N, r.rloc);
          if (!g) continue;
          N.rt.routes.push({ net: r.ip, bits: 32, via: r.rloc, iface: g.iface, type: 'l', ad: 10, metric: 1, vrf, sda: { dev: r.by, rloc: r.rloc, iid: +iidNo } });
        }
      }
      // border（proxy ETR）：每個 fabric 的 IP pool 是一條 LISP 的 Null0 路由 —— 外面回來的封包先被吸進來，
      // 有註冊的端點走上面的 /32，沒有的就丟掉（不會再丟回 fusion router 繞圈子）
      if (v4.proxyEtr && mr) {
        const C = state.devices[mr.cp];
        for (const site of Object.values(C.lisp.sites)) {
          for (const rec of site.recs.filter((x) => !x.anyMac && x.iid === +iidNo && x.bits > 0)) {
            if (N.rt.routes.some((x) => x.sda && x.net === rec.net && x.bits === rec.bits && (x.vrf || '') === vrf)) continue;
            N.rt.routes.push({ net: rec.net, bits: rec.bits, iface: null, type: 'l', ad: 250, metric: 1, vrf, null0: true, sda: { dev: N.id, rloc: null, iid: +iidNo, pool: true } });
          }
        }
      }
      if (I.v4.mcDefault && v4.usePetr.length) {
        const petr = parseIp(v4.usePetr[0]), P = findOwner(state, petr);
        const g = P && P.id !== N.id && P.lisp && P.lisp.v4.proxyEtr ? underlay(N, petr) : null;
        if (g) N.rt.routes.push({ net: 0, bits: 0, via: petr, iface: g.iface, type: 'l', ad: 250, metric: 1, vrf, sda: { dev: P.id, rloc: petr, iid: +iidNo, petr: true } });
      }
    }
  }
}
/** 往某個 RLOC 的 underlay 路由（minimum-mask-length 32：要有 /32 的路由才算到得了） */
function underlay(N, rloc) {
  const g = lookupRoute(N, rloc, undefined, '');
  if (!g || !g.iface) return null;
  if (N.lisp.minMask === 32 && g.bits !== 32 && g.type !== 'C' && g.type !== 'L') return null;
  return g;
}

/** 這個封包從哪個 SGT 出發（ingress 的 edge 照 VLAN 分類） */
export const sdaSgt = (d, ip, vlan) => classify(d, ip, vlan) ?? 0;

/**
 * 主機 ARP 問的位址不在同一個廣播網域裡：如果這個網域裡有 SD-Access 的 edge（lisp mobility 的 VLAN 介面），
 * 而它的 map-cache 查得到那個 EID，就由這台 edge 用 anycast gateway 的 MAC 代答。回傳代答的那個端點，或 null
 */
export function sdaArpProxy(state, eps, ip) {
  for (const e of eps) {
    const d = state.devices[e.dev], i = e.iface;
    if (!d || !d.lisp || !i || i.bind.t !== 'svi' || !i.lispMob || !i.rt || i.rt.ip == null || !inNet(ip, { net: netOf(i.rt.ip, i.rt.bits), bits: i.rt.bits })) continue;
    if ((d.rt.routes || []).some((r) => r.sda && !r.sda.petr && r.net === ip && r.bits === 32 && (r.vrf || '') === (i.vrf || ''))) return e;
  }
  return null;
}
/** 代答不了的時候說為什麼（給 ARP 失敗的訊息用）。不是 SD-Access 的網段回傳 null */
export function sdaArpWhy(state, eps, ip) {
  const e = eps.find((x) => { const d = state.devices[x.dev]; return d && d.lisp && x.iface && x.iface.lispMob; });
  if (!e) return null;
  const d = state.devices[e.dev], i = e.iface, S = state.rt.sda || { regs: {}, nodes: {} };
  const iid = Object.entries(d.lisp.iids).find(([, I]) => I.v4 && (I.v4.vrf || '') === (i.vrf || ''));
  const R = S.nodes[d.id] || { sessions: [] };
  if (!R.sessions.some((s) => s.up)) return `ARP 沒有回應：${fmtIp(ip)} 不在 ${d.name} 底下，而 ${d.name} 和 control plane 沒有 LISP session（${(R.sessions[0] || {}).why || '沒有設定 map-resolver'}），查不到它在哪裡`;
  const reg = Object.values(S.regs).flat().find((r) => r.ip === ip && (!iid || r.iid === +iid[0]));
  if (!reg) return `ARP 沒有回應：${d.name} 向 map-resolver 查 ${fmtIp(ip)}，得到的是 Negative Map-Reply —— control plane 上沒有這個 EID 的註冊（show lisp site）。在別台 edge 底下的話，看那台的 show lisp instance-id ${iid ? iid[0] : '<IID>'} ipv4 database：註冊有沒有被接受`;
  return `ARP 沒有回應：control plane 上有 ${fmtIp(ip)} 的註冊（在 RLOC ${fmtIp(reg.rloc)} 後面），但 ${d.name} 的 underlay 到不了那個 RLOC（Loopback 的 /32 要在路由表裡）`;
}

/** Negative Map-Reply 的範圍：包含 dst、和每個 eid-record 都不重疊的最大的區塊 */
export function nmrPrefix(state, iid, dst) {
  const recs = Object.values(state.devices).filter((d) => d.lisp).flatMap((d) => Object.values(d.lisp.sites).flatMap((s) => s.recs.filter((r) => !r.anyMac && r.iid === iid)));
  const regs = Object.values((state.rt.sda || {}).regs || {}).flat().filter((r) => r.iid === iid).map((r) => ({ net: r.ip, bits: 32 }));
  const all = [...recs, ...regs];
  for (let b = 1; b <= 32; b++) {
    const net = netOf(dst, b);
    const end = (net + 2 ** (32 - b) - 1) >>> 0;
    if (!all.some((x) => { const xe = (x.net + 2 ** (32 - x.bits) - 1) >>> 0; return !((x.net >>> 0) > end || xe < (net >>> 0)); })) return { net, bits: b };
  }
  return { net: dst, bits: 32 };
}

// ───────────────────────── show lisp … ─────────────────────────

const pad = (s, n) => String(s).padEnd(n);
const NOT_LISP = ['% LISP is not configured（這台沒有 router lisp）'];
export function lispShow(state, d, what, arg) {
  if (!d.lisp) return NOT_LISP;
  const S = state.rt.sda || { nodes: {}, regs: {}, cnt: {} }, R = S.nodes[d.id] || { sessions: [], eps: [], db: [] };
  if (what === 'session') {
    // 自己往 map-server / map-resolver 的 session（CP 自己就是的話不算）；CP 再列出每台 fabric 節點連進來的 session（對方的 RLOC:來源埠）
    const me = R.rloc != null ? fmtIp(R.rloc) : null;
    const rows = R.sessions.filter((s) => s.ip !== me).map((s) => ({ peer: `${s.ip}:4342`, up: s.up, users: s.up ? 2 + R.db.filter((x) => x.ms === s.ip && x.ack).length : 0, why: s.why, ip: s.ip }));
    if (d.lisp.v4.ms || d.lisp.v4.mr) {
      for (const [id, N] of Object.entries(S.nodes)) {
        if (id === d.id || N.rloc == null || !N.sessions.some((s) => s.up && s.cp === d.id)) continue;
        rows.push({ peer: `${fmtIp(N.rloc)}:${41000 + (N.rloc & 0xfff)}`, up: true, users: 2 + N.db.filter((x) => x.ack).length });
      }
    }
    return [`Sessions for VRF default, total: ${rows.length}, established: ${rows.filter((s) => s.up).length}`, 'Peer                           State      Up/Down        In/Out    Users',
      ...rows.map((s) => pad(s.peer, 31) + pad(s.up ? 'Up' : 'Down', 11) + pad(s.up ? '1d04h' : 'never', 15) + pad(s.up ? `${s.users * 4 + 3}/${s.users * 2 + 5}` : '0/0', 10) + s.users),
      ...rows.filter((s) => !s.up).map((s) => `（${s.ip} 的 session 沒有起來：${s.why}）`)];
  }
  if (what === 'site') {
    if (!Object.keys(d.lisp.sites).length) return ['% No LISP site configured（這台不是 map-server）'];
    const regs = S.regs[d.id] || [];
    const o = ['LISP Site Registration Information', '* = Some locators are down or unreachable', '# = Some registrations are sourced by reliable transport', '',
      'Site Name      Last      Up     Who Last             Inst     EID Prefix', '               Register         Registered           ID'];
    for (const [name, s] of Object.entries(d.lisp.sites)) {
      let first = true;
      const row = (last, up, who, iid, eid) => { o.push(pad(first ? name : '', 15) + pad(last, 10) + pad(up, 7) + pad(who, 21) + pad(iid, 9) + eid); first = false; };
      for (const r of s.recs.filter((x) => !x.anyMac)) {
        const under = regs.filter((x) => x.site === name && x.iid === r.iid && inNet(x.ip, r));
        row(under.length ? '00:00:12' : 'never', under.length ? 'yes#' : 'no', under.length ? `${fmtIp(under[under.length - 1].rloc)}:${41000 + (under[under.length - 1].rloc & 0xfff)}` : '--', r.iid, `${fmtIp(r.net)}/${r.bits}`);
        for (const x of under) row('00:00:12', 'yes#', `${fmtIp(x.rloc)}:${41000 + (x.rloc & 0xfff)}`, x.iid, `${fmtIp(x.ip)}/32`);
      }
    }
    return o;
  }
  if (what === 'statistics') {
    const a = ((state.dyn || {}).sdaCnt || {})[d.id], c = a ? regCount(a, state.clock) : { reg: 0, auth: 0, novalid: 0 };
    return ['LISP EID Statistics for instance ID 0 - last cleared: never', 'Control Packets:', `  Map-Registers in/out:                     ${c.reg}/0`, `    Authentication failures:                ${c.auth}`, `    Not valid site eid prefix:              ${c.novalid}`, `  Map-Requests in/out:                      ${Object.values(S.nodes).length * 3}/0`, '  Map-Notify in/out:                        0/0'];
  }
  const I = d.lisp.iids[+arg];
  if (!I || !I.v4) return [`% LISP instance-id ${arg} is not configured`];
  const vrfLbl = I.v4.vrf ? `vrf ${I.v4.vrf}` : 'default';
  if (what === 'map-cache') {
    const rs = (d.rt.routes || []).filter((r) => r.sda && r.sda.iid === +arg);
    const nmr = ((((state.dyn || {}).lispNmr || {})[d.id] || {})[+arg]) || [];
    // 每一筆：{ net, bits, lines }，最後照 EID 的位址排（和 IOS XE 一樣）
    const ents = [];
    const def = rs.find((r) => r.sda.petr);
    if (def) ents.push({ net: 0, bits: 0, lines: [`0.0.0.0/0, uptime: 4d03h, expires: 00:11:31, via map-reply, unknown-eid-forward`, '  action: send-map-request + Encapsulating to proxy ETR', '  PETR         Uptime  State  Pri/Wgt  Encap-IID  Metric', `  ${pad(fmtIp(def.sda.rloc), 13)}4d03h   up     10/10    -          0`] });
    // Negative Map-Reply：fabric 裡沒有這段位址。有 use-petr 的 edge 照樣包 VXLAN 送給 border（不是自己用 underlay 直接送）
    for (const x of nmr) ents.push({ net: x.net, bits: x.bits, lines: [`${fmtIp(x.net)}/${x.bits}, uptime: 00:00:03, expires: 00:14:56, via map-reply, forward-native`, def ? '  Encapsulating to proxy ETR' : '  Negative cache entry, action: forward-native'] });
    // edge 自己的 dynamic-EID 網段：同一個網段的主機可能在別台 edge 底下（漫遊走了），所以這個網段一律先問 map-resolver
    if (d.lisp.v4.itr || d.lisp.v4.itrMr.length) {
      for (const dd of Object.values(I.dyn)) for (const m of dd.maps) ents.push({ net: m.net, bits: m.bits, lines: [`${fmtIp(m.net)}/${m.bits}, uptime: 4d03h, expires: never, via dynamic-EID, send-map-request`, '  Negative cache entry, action: send-map-request'] });
    }
    // border 上 fabric 的 IP pool（control plane 的 eid-record）：要查了才知道在哪一台 edge 後面
    for (const r of rs.filter((x) => x.sda.pool)) ents.push({ net: r.net, bits: r.bits, lines: [`${fmtIp(r.net)}/${r.bits}, uptime: 4d03h, expires: never, via static-send-map-request`, '  Negative cache entry, action: send-map-request'] });
    for (const r of rs.filter((x) => !x.sda.petr && !x.sda.pool)) ents.push({ net: r.net, bits: 32, lines: [`${fmtIp(r.net)}/32, uptime: 06:11:42, expires: 17:48:17, via map-reply, complete`, '  Locator        Uptime    State  Pri/Wgt  Encap-IID', `  ${pad(fmtIp(r.sda.rloc), 15)}06:11:42  up     10/10    -`] });
    ents.sort((a, b) => (a.net >>> 0) - (b.net >>> 0) || a.bits - b.bits);
    const o = [`LISP IPv4 Mapping Cache for LISP 0 EID-table ${vrfLbl} (IID ${arg}), ${ents.length} entries`, '', ...ents.flatMap((e) => e.lines)];
    // 只有自己的 dynamic-EID 網段（或什麼都沒有）：還沒從 map-resolver 查到任何東西
    if (!rs.length) o.push(R.sessions.some((s) => s.up) ? '（還沒有從 map-resolver 查到任何項目）' : '（和 map-resolver 沒有 LISP session：show lisp session）');
    return o;
  }
  if (what === 'database') {
    const rows = R.db.filter((x) => x.ep.iid === +arg);
    const dyn = Object.keys(I.dyn)[0] || '';
    const o = [`LISP ETR IPv4 Mapping Database for LISP 0 EID-table ${vrfLbl} (IID ${arg}), LSBs: 0x1`, `Entries total ${new Set(rows.map((x) => x.ep.ip)).size}, no-route 0, inactive 0, do-not-register 1`, ''];
    for (const ip of [...new Set(rows.map((x) => x.ep.ip))]) {
      const rr = rows.filter((x) => x.ep.ip === ip);
      o.push(`${fmtIp(ip)}/32, dynamic-eid ${dyn}, inherited from default locator-set ${d.lisp.defSet}`, '  Locator       Pri/Wgt  Source    State', `  ${pad(R.rloc != null ? fmtIp(R.rloc) : '-', 14)}10/10   cfg-intf  site-self, reachable`, '  Map-server     Uptime    ACK  Domain-ID',
        ...rr.map((x) => `  ${pad(x.ms, 15)}${pad(x.ack ? '04:27:07' : 'never', 10)}${pad(x.ack ? 'Yes' : 'No', 5)}0`), ...rr.filter((x) => !x.ack).map((x) => `  （${x.why}）`));
    }
    if (!rows.length) o.push(d.lisp.v4.etr ? '（沒有任何本地的端點：lisp mobility 的 VLAN 介面底下、dynamic-eid 範圍內的主機才會註冊）' : '（這台沒有 etr：不註冊本地的端點）');
    return o;
  }
  return ['% Invalid input'];
}

/** show device-tracking database */
export function deviceTracking(state, d) {
  const R = ((state.rt.sda || {}).nodes || {})[d.id];
  const eps = R ? R.eps : [];
  const o = ['Binding Table has ' + eps.length + ' entries, ' + eps.length + ' dynamic (limit 200000)', 'Codes: L - Local, S - Static, ND - Neighbor Discovery, ARP - Address Resolution Protocol, DH4 - IPv4 DHCP, DH6 - IPv6 DHCP, PKT - Other Packet, API - API created', '',
    '    Network Layer Address                    Link Layer Address     Interface  vlan       prlvl      age        state      Time left'];
  for (const e of eps) o.push(`ARP ${pad(fmtIp(e.ip), 41)}${pad(dotMac(e.mac), 23)}${pad(e.port || '-', 11)}${pad(e.vlan, 11)}${pad('0005', 11)}${pad('76s', 11)}${pad('REACHABLE', 11)}165 s try 0`);
  return o;
}
