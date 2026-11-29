// NX-OS 的 show interface fec：每個埠設定的 FEC、實際在用的 FEC
// 欄位照 NX-OS 7.0(3)I7(7) 之後的輸出：Name / Ifindex / Admin-fec / Oper-fec / Status / Speed / Type
import { isNexus } from '../engine/mtu.js';
import { linkInfo, portSpeed, cableKind, fiberLink, portOf } from '../engine/model.js';
import { fecAdmin, fecOper, fecApplies } from '../engine/fec.js';
import { OPTICS } from '../engine/optics.js';

const NOT = ['% Invalid command at \'^\' marker.（這是 NX-OS 的指令：Nexus 才有）'];
const pad = (s, n) => String(s).padEnd(n);
/** NX-OS 印出來的寫法 */
const SHOW = { auto: 'auto', 'rs-fec': 'Rs-fec', 'fc-fec': 'Fc-fec', 'rs-ieee': 'Rs-IEEE', 'rs-cons16': 'Rs-cons16', off: 'off' };
const OPER = { rs: 'Rs-fec', fc: 'Fc-fec', off: 'off' };
const speedText = (m) => (m >= 1000 ? m / 1000 + 'G' : m + 'M');
const cableOf = (st, d, pid) => st.cables.find((c) => (c.a.dev === d.id && c.a.port === pid) || (c.b.dev === d.id && c.b.port === pid)) || null;
/** 這個埠接上線之後跑多快：兩端的埠取小的（沒接線就是埠本身的速率） */
export function runSpeed(st, d, p) {
  const c = cableOf(st, d, p.id);
  if (!c) return portSpeed(d, p);
  const o = c.a.dev === d.id && c.a.port === p.id ? c.b : c.a, od = st.devices[o.dev], op = od && portOf(od, o.port);
  return op ? Math.min(portSpeed(d, p), portSpeed(od, op)) : portSpeed(d, p);
}

/** 這個埠上插的是什麼（show interface status 的 Type 欄） */
export function xcvrType(st, d, p) {
  const c = cableOf(st, d, p.id);
  if (!c) return '--';
  const f = fiberLink(st, c);
  if (f) { const pn = f.optics[c.a.dev === d.id && c.a.port === p.id ? 'a' : 'b'], o = OPTICS[pn]; return o ? `${o.form === 'qsfpdd' ? 'QSFP-DD' : o.form === 'qsfp' ? 'QSFP' : 'SFP'}-${o.type.replace(/BASE-/, '-')}` : pn; }
  const run = runSpeed(st, d, p), sp = speedText(run), k = cableKind(c);
  const form = p.media === 'qsfpdd' && run >= 400000 ? 'QSFP-DD' : p.media === 'sfp' ? 'SFP' : 'QSFP';
  return `${form}-${sp}-${k === 'aoc' ? 'AOC' : k === 'aec' ? 'AEC' : 'CR'}`;
}

/** show interface fec */
export function showFec(st, d) {
  if (!isNexus(d)) return NOT;
  const line = '-'.repeat(99);
  const o = [line, `${pad('Name', 14)}${pad('Ifindex', 13)}${pad('Admin-fec', 14)}${pad('Oper-fec', 13)}${pad('Status', 11)}${pad('Speed', 11)}Type`, line];
  const notes = [];
  d.ports.filter((p) => !p.mgmt).forEach((p, n) => {
    const c = cableOf(st, d, p.id);
    if (!c && fecAdmin(d, p.id) === 'auto') return;
    const sp = runSpeed(st, d, p), li = c ? linkInfo(st, d.id, p.id) : null, up = !!st.rt.links[d.id + ':' + p.id];
    const oper = up && fecApplies(sp) ? OPER[fecOper(d, p.id, li && !li.down ? li.speed : sp)] : 'auto';
    o.push(`${pad(p.label, 14)}${pad('0x' + (0x1a000000 + n * 0x200).toString(16), 13)}${pad(SHOW[fecAdmin(d, p.id)] || fecAdmin(d, p.id), 14)}${pad(oper, 13)}${pad(up ? 'connected' : c ? 'notconnect' : 'sfpAbsent', 11)}${pad(speedText(li && !li.down ? li.speed : sp), 11)}${xcvrType(st, d, p)}`);
    if (li && li.fec) notes.push(`${p.label}：${li.down}`);
  });
  if (o.length === 3) o.push('（沒有接線的埠）');
  return [...o, ...notes.map((x) => `（${x}）`), '（Admin-fec 是設定、Oper-fec 是實際在用的。400G 一定是 RS-FEC；100G 預設 RS-FEC；25G 預設 FC-FEC。兩端要一樣，不然連線建立不起來）'];
}
