// Catalyst Center 的 SD-Access：fabric 站點、角色（control plane、border、edge）、Virtual Network、IP pool、Host Onboarding、Group-Based Access Control。
// 佈建（provision）就是把設定組出來，用 SSH 推到設備上（和範本的部署一樣真的走網路）；設定的內容見 sda.js 的 router lisp。
//
// ctl.dnac.fabric = {
//   site, key（LISP 註冊用的金鑰，控制器自己產生的）, cp, borders: [id], edges: [id], anycastMac,
//   vns: [{ name, iid }],
//   pools: [{ name, vn, net（10.50.0.0/24）, gw, vlan, l2, group }],           每個 pool 在每台 edge 上都是一個 VLAN 介面（anycast gateway）
//   groups: [{ name, sgt }], policy: [{ from, to, act: 'deny' | 'permit' }],   群組之間的政策（沒寫的照預設放行）
//   polDep: 上次每台 edge 都部署成功的矩陣（polKey；null 是上次有失敗的）
//   ports: [{ dev, port, pool }],                                                Host Onboarding：每個埠接哪一個 pool
//   handoff: { dev, port, vn, vlan, ip, mask, peer },                            border 往 fusion router 的交接（IP transit：每個 VN 一個 VLAN 介面，走 trunk）
//   deployed: { 設備: { t, status, detail } }
// }
import { parseIp, fmtIp, parseCidr, fmtMask, netOf } from './ip.js';
import { transact } from './sim.js';
import { iosSession, hostName } from './ios.js';
import { longIf } from './ops.js';

const ROLE_NAME = { cp: 'Control Plane', border: 'Border', edge: 'Edge' };
export const rolesOf = (F, id) => [...(F.cp === id ? ['cp'] : []), ...(F.borders.includes(id) ? ['border'] : []), ...(F.edges.includes(id) ? ['edge'] : [])];
export const roleText = (F, id) => rolesOf(F, id).map((r) => ROLE_NAME[r]).join(' + ');
const loIp = (d) => { const i = d.ifaces.find((x) => x.bind.t === 'loop' && x.bind.n === 0); return i ? i.ip : ''; };
const grpSgt = (F, name) => (F.groups.find((g) => g.name === name) || { sgt: 0 }).sgt;
const dynName = (p) => `${p.name}-IPV4`;
const cidrOf = (p) => { const c = parseCidr(p.net); return { net: netOf(c.net, c.bits), bits: c.bits }; };

/** 一台 fabric 節點要的設定（Catalyst Center 佈建時推下去的那一份） */
export function fabricConfig(state, ctl, id) {
  const F = ctl.dnac.fabric, d = state.devices[id], roles = rolesOf(F, id);
  if (!d || !roles.length) return [];
  const cpIp = loIp(state.devices[F.cp]), me = loIp(d), set = `rloc_${hostName(d).toLowerCase()}`;
  const petr = F.borders.length ? loIp(state.devices[F.borders[0]]) : '';
  const o = [];
  for (const vn of F.vns) o.push(`vrf definition ${vn.name}`, ` rd 1:${vn.iid}`, ' address-family ipv4', ' exit-address-family', ' exit');
  if (roles.includes('edge')) {
    for (const p of F.pools) {
      const c = parseCidr(p.net);
      o.push(`vlan ${p.vlan}`, ` name ${p.name}`, ' exit',
        `interface Vlan${p.vlan}`, ' description Configured from Cisco DNA-Center', ` mac-address ${F.anycastMac}`, ` vrf forwarding ${p.vn}`, ` ip address ${p.gw} ${fmtMask(c.bits)}`, ' no ip redirects', ' no lisp mobility liveness test', ` lisp mobility ${dynName(p)}`, ' no shutdown', ' exit');
    }
    for (const pt of F.ports.filter((x) => x.dev === id)) {
      const p = F.pools.find((x) => x.name === pt.pool);
      if (p) o.push(`interface ${longIf(pt.port)}`, ' switchport mode access', ` switchport access vlan ${p.vlan}`, ' spanning-tree portfast', ' exit');
    }
    for (const p of F.pools) if (p.group) o.push(`cts role-based sgt-map vlan-list ${p.vlan} sgt ${grpSgt(F, p.group)}`);
    o.push('cts role-based enforcement');
    o.push(...policyLines(F));
  }
  if (roles.includes('border') && F.handoff && F.handoff.dev === id) {
    const h = F.handoff;
    o.push(`vlan ${h.vlan}`, ' exit', `interface Vlan${h.vlan}`, ' description vrf interface to External router', ` vrf forwarding ${h.vn}`, ` ip address ${h.ip} ${h.mask}`, ' no ip redirects', ' no shutdown', ' exit',
      `interface ${longIf(h.port)}`, ' switchport mode trunk', ` switchport trunk allowed vlan ${h.vlan}`, ' exit', `ip route vrf ${h.vn} 0.0.0.0 0.0.0.0 ${h.peer}`);
  }
  o.push('router lisp', ' locator-table default', ` locator-set ${set}`, '  IPv4-interface Loopback0 priority 10 weight 10', '  exit-locator-set', ` locator default-set ${set}`,
    ' service ipv4', '  encapsulation vxlan', `  itr map-resolver ${cpIp}`, `  etr map-server ${cpIp} key ${F.key}`, `  etr map-server ${cpIp} proxy-reply`,
    ...(roles.includes('edge') ? ['  etr'] : []), '  sgt', ...(roles.includes('edge') ? ['  no map-cache away-eids send-map-request', ...(petr ? [`  use-petr ${petr}`] : [])] : []),
    ...(roles.includes('border') ? ['  proxy-etr'] : []), `  proxy-itr ${me}`, ...(roles.includes('cp') ? ['  map-server', '  map-resolver'] : []), '  exit-service-ipv4');
  for (const vn of F.vns) {
    o.push(` instance-id ${vn.iid}`, '  remote-rloc-probe on-route-change');
    if (roles.includes('edge')) for (const p of F.pools.filter((x) => x.vn === vn.name)) o.push(`  dynamic-eid ${dynName(p)}`, `   database-mapping ${p.net} locator-set ${set}`, '   exit-dynamic-eid');
    o.push('  service ipv4', `   eid-table vrf ${vn.name}`, ...(roles.includes('edge') ? ['   map-cache 0.0.0.0/0 map-request'] : []), '   sgt', '   exit-service-ipv4', '  exit-instance-id');
  }
  if (roles.includes('cp')) {
    o.push(' site site_uci', '  description map-server configured from Cisco DNA-Center', `  authentication-key ${F.key}`,
      ...F.pools.map((p) => `  eid-record instance-id ${(F.vns.find((v) => v.name === p.vn) || { iid: 0 }).iid} ${p.net} accept-more-specifics`), '  exit-site');
  }
  o.push(' ipv4 locator reachability minimum-mask-length 32', ' ipv4 source-locator Loopback0', ' exit-router-lisp');
  return o;
}

/** Group-Based Access Control：每一格政策變成一個 role-based ACL 與 cts role-based permissions（真的 fabric 是從 ISE 下載） */
export function policyLines(F) {
  const o = [], acls = new Set();
  for (const p of F.policy) {
    const acl = p.act === 'deny' ? 'Deny_IP' : 'Permit_IP';
    if (!acls.has(acl)) { acls.add(acl); o.push(`ip access-list role-based ${acl}`, ` ${p.act === 'deny' ? 'deny' : 'permit'} ip`, ' exit'); }
    o.push(`cts role-based permissions from ${grpSgt(F, p.from)} to ${grpSgt(F, p.to)} ${acl}`);
  }
  return o;
}

/** 佈建一台：控制器用 SSH 登入、照順序下設定。回傳 { status: 'SUCCESS' | 'FAILURE', detail } */
export function provision(state, ctl, id, lines) {
  const C = ctl.dnac, d = state.devices[id], m = (C.managed || []).find((x) => x.id === id);
  const res = { t: state.clock || 0, status: 'FAILURE', detail: '' };
  ((C.fabric.deployed ||= {}))[id] = res;
  if (!d || !m) { res.detail = '這台設備不在 Catalyst Center 的設備清單裡'; return res; }
  const ssh = transact(state, ctl.id, { proto: 'tcp', dst: parseIp(m.ip), dport: 22, quiet: true });
  if (!ssh.ok) { res.detail = `控制器用 SSH 連不到 ${m.ip}：${ssh.reason}`; return res; }
  const src = (ctl.ifaces[0].rt || {}).ip;
  const S = iosSession(() => state.devices[id], () => state, { user: C.user, line: 'vty0', ip: src != null ? fmtIp(src) : ctl.name });
  S.exec('configure terminal');
  const body = lines || fabricConfig(state, ctl, id);
  for (const [n, l] of body.entries()) {
    const r = S.exec(l.trim());
    const e = ((r && r.out) || []).find((x) => /^% (Invalid|Incomplete|Ambiguous)|不認識的指令|^%\s*Error/.test(x));
    if (e) { S.exec('end'); res.detail = `第 ${n + 1} 行「${l.trim()}」：${e}`; return res; }
  }
  S.exec('end');
  // 每一行都接受了：控制器接著把設定存進 startup-config（真的 Catalyst Center 推完會存檔，重新開機不會掉）。
  // 中途失敗的那一台不存：running-config 裡留著送到一半的設定，等修好再佈建一次
  S.exec('write memory');
  Object.assign(res, { status: 'SUCCESS', detail: `${body.length} 行設定已套用，並存進 startup-config` });
  return res;
}

/** 政策矩陣的內容（比對「現在的矩陣」和「上次部署成功的」用） */
export const polKey = (P) => JSON.stringify(P.map((x) => [x.from, x.to, x.act]).sort());
/** 矩陣有沒有還沒部署（或上次沒有每台都部署成功）的變更。F.polDep 記在 fabric 裡：跟著復原、存檔走 */
export const policyDirty = (F) => polKey(F.policy) !== (F.polDep ?? polKey([]));

/** 群組政策部署到每一台 edge（先清掉舊的 permissions，再推新的）。每台都成功才算部署完成 */
export function deployPolicy(state, ctl) {
  const F = ctl.dnac.fabric;
  const rows = F.edges.map((id) => {
    const d = state.devices[id], old = (d && d.cts && d.cts.perms) || [];
    const clear = old.map((p) => `no cts role-based permissions from ${p.from} to ${p.to}`);
    return { dev: id, ...provision(state, ctl, id, [...clear, ...policyLines(F)]) };
  });
  F.polDep = rows.every((x) => x.status === 'SUCCESS') ? polKey(F.policy) : null;
  return rows;
}

/** Host Onboarding：某個埠改接另一個 pool（Catalyst Center 存檔時就推下去） */
export function onboardPort(state, ctl, dev, port, pool) {
  const F = ctl.dnac.fabric, p = F.pools.find((x) => x.name === pool);
  const e = F.ports.find((x) => x.dev === dev && x.port === port);
  if (e) e.pool = pool; else F.ports.push({ dev, port, pool });
  if (!p) return { status: 'FAILURE', detail: `沒有 pool ${pool}` };
  return provision(state, ctl, dev, [`interface ${longIf(port)}`, ' switchport mode access', ` switchport access vlan ${p.vlan}`, ' spanning-tree portfast', ' exit']);
}

export { cidrOf };
