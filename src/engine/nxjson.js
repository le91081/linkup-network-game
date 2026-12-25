// NX-OS 的結構化輸出：設備上的 Python 用 clid("show …") 拿到的 JSON（TABLE_x / ROW_x 的那一種）
//
// 欄位的名稱照 NX-OS 10.x 的 | json。實機的兩件事也照做：
//   - 值多半是字串（"65000"、"5"），要算數要自己 int()
//   - 只有一筆的時候 ROW_x 是一個 dict，兩筆以上才是 list：用迴圈之前要先看是哪一種
// 不是每一個指令都有結構化輸出，沒有的話 clid() 丟例外。
// 這裡做的：show ip bgp summary、show interface status、show version、show clock、show hostname
import { fmtIp } from './ip.js';
import { hostName } from './ios.js';
import { linkInfo, phyConfig } from './model.js';
import { ensureFlash } from './files.js';
import { iosClock, uptimeOf } from './ops.js';
import { isTrunk } from './sim/core.js';

const row = (list) => (list.length === 1 ? list[0] : list);
const two = (n) => String(n).padStart(2, '0');
const hms = (s) => { s = Math.max(0, Math.floor(s)); return `${two(Math.floor(s / 3600))}:${two(Math.floor((s % 3600) / 60))}:${two(s % 60)}`; };

const CMDS = [
  [/^sho?w?\s+(?:ip\s+bgp|bgp\s+ipv4\s+unicast)\s+sum(?:m(?:a(?:r(?:y)?)?)?)?$/i, (st, d) => {
    const b = (d.rt || {}).bgp;
    if (!b) return null;
    const peers = b.peers.filter((p) => p.v4 !== false && !p.noAf).map((p) => {
      const up = p.state === 'Established', n = up ? Math.max(1, Math.floor(p.up / 60)) + 3 : 0;
      return { neighborid: p.ip, neighborversion: '4', msgrecvd: String(n), msgsent: String(up ? n + 1 : 0), neighbortableversion: String(10 + b.table.length), inq: '0', outq: '0', neighboras: String(p.remoteAs), time: up ? hms(p.up) : 'never', state: up ? 'Established' : p.state, prefixreceived: String(up ? p.pfx : 0) };
    });
    return { TABLE_vrf: { ROW_vrf: { 'vrf-name-out': 'default', 'vrf-router-id': fmtIp(b.rid), 'vrf-local-as': String(b.asn), TABLE_af: { ROW_af: { 'af-id': '1', TABLE_saf: { ROW_saf: { safi: '1', 'af-name': 'IPv4 Unicast', tableversion: String(10 + b.table.length), configuredpeers: String(peers.length), capablepeers: String(peers.filter((p) => p.state === 'Established').length),
      ...(peers.length ? { TABLE_neighbor: { ROW_neighbor: row(peers) } } : {}) } } } } } } };
  }],
  [/^sho?w?\s+int(?:e(?:r(?:f(?:a(?:c(?:e)?)?)?)?)?)?\s+stat(?:u(?:s)?)?$/i, (st, d) => ({ TABLE_interface: { ROW_interface: row(d.ports.filter((p) => !p.mgmt).map((p) => {
    const pc = (d.sw && d.sw.ports[p.id]) || {}, up = !!st.rt.links[d.id + ':' + p.id], li = up && linkInfo(st, d.id, p.id), cfg = phyConfig(d, p.id);
    return { interface: String(p.label).replace(/^Eth(?=\d)/, 'Ethernet'), ...(pc.desc ? { name: pc.desc } : {}), state: pc.shut ? 'disabled' : up ? 'connected' : 'notconnec', vlan: pc.mode === 'routed' ? 'routed' : isTrunk(d, p.id) ? 'trunk' : String(pc.vlan ?? 1), duplex: cfg.duplex || (li ? li.duplex : 'auto'), speed: String(cfg.speed ?? (li ? li.speed : 'auto')) };
  })) } })],
  [/^sho?w?\s+ver(?:s(?:i(?:o(?:n)?)?)?)?$/i, (st, d) => {
    ensureFlash(d);
    const up = uptimeOf(st, d);
    return { header_str: 'Cisco Nexus Operating System (NX-OS) Software', nxos_ver_str: d.fw.ver, nxos_file_name: `bootflash:///${d.fw.image}`, host_name: hostName(d), kern_uptm_days: String(Math.floor(up / 86400)), kern_uptm_hrs: String(Math.floor((up % 86400) / 3600)), kern_uptm_mins: String(Math.floor((up % 3600) / 60)), kern_uptm_secs: String(Math.floor(up % 60)) };
  }],
  [/^sho?w?\s+clo(?:c(?:k)?)?$/i, (st, d) => ({ simple_time: iosClock(st, d) })],
  [/^sho?w?\s+host(?:n(?:a(?:m(?:e)?)?)?)?$/i, (st, d) => ({ hostname: hostName(d) })],
];

/** 這個 show 指令的結構化輸出；沒有的話是 null */
export function nxJson(state, d, cmd) {
  const c = String(cmd).trim(), hit = CMDS.find(([re]) => re.test(c));
  return hit ? hit[1](state, d) : null;
}
