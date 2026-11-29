// NX-OS 的維護模式（GIR）：show system mode、show maintenance profile、show snapshots [compare <a> <b> [summary]]
// 輸出照 Cisco Nexus 9000 NX-OS System Management Configuration Guide 10.5(x)（Graceful Insertion and Removal）的範例。
// compare 的表格：文件的範例只印出 basic summary 與 interfaces 兩段的前幾列（其餘省略），這裡就做那幾列，再加上 ipv4 paths；
// 沒有 summary 的逐項對照（每個介面、每個鄰居一段）沒有做，印的是同一張表
import { isNexus } from '../engine/mtu.js';
import { deviceTime } from '../engine/ops.js';
import { inMaint, girProfile, SNAP_DELAY } from '../engine/nxgir.js';

const NOT = ['% Invalid command at \'^\' marker.（這是 NX-OS 的指令：Nexus 才有）'];
const pad = (s, n) => String(s).padEnd(n);
const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const two = (n) => String(n).padStart(2, '0');
/** 快照拍下來的時間（設備自己的時鐘）：Wed Aug 19 13:53:28 2015 */
function snapTime(st, d, snap) {
  const t = deviceTime(st, d), x = new Date(t.ms - ((st.clock || 0) - snap.at) * 1000 + t.tz.off * 3600000);
  return `${DAY[x.getUTCDay()]} ${MON[x.getUTCMonth()]} ${String(x.getUTCDate()).padStart(2)} ${two(x.getUTCHours())}:${two(x.getUTCMinutes())}:${two(x.getUTCSeconds())} ${x.getUTCFullYear()}`;
}

export function showSystemMode(st, d) {
  if (!isNexus(d)) return NOT;
  return [`System Mode: ${inMaint(d) ? 'Maintenance' : 'Normal'}`,
    ...(inMaint(d) && !(d.bgp && d.bgp.isolate) && d.bgp && d.bgp.asn ? ['（系統模式是 Maintenance，但 router bgp 底下的 isolate 被拿掉了：這台還是會收到流量）'] : []),
    ...(!inMaint(d) && d.bgp && d.bgp.isolate ? ['（系統模式是 Normal，但 router bgp 底下手動下了 isolate：BGP 還是隔離的，no isolate 才會放回去）'] : [])];
}

/** show maintenance profile [maintenance-mode | normal-mode]：進出維護模式時會套用的設定（第一次進維護模式時自動產生） */
export function showMaintProfile(st, d, which = '') {
  if (!isNexus(d)) return NOT;
  const made = inMaint(d) || !!(d.snapshots && d.snapshots.before_maintenance), p = made ? girProfile(d) : { maint: [], normal: [] };
  const o = [];
  if (which !== 'maintenance-mode') o.push('[Normal Mode]', ...p.normal);
  if (!which) o.push('');
  if (which !== 'normal-mode') o.push('[Maintenance Mode]', ...p.maint);
  if (!made) o.push('', '（還沒有 profile：第一次 system mode maintenance 的時候，系統會照現在開著的路由協定自動產生）');
  return o;
}

const ready = (s) => s && s.v;
export function showSnapshots(st, d) {
  if (!isNexus(d)) return NOT;
  const all = Object.entries(d.snapshots || {}).filter(([, s]) => ready(s)).sort((a, b) => a[1].at - b[1].at);
  const o = [pad('Snapshot Name', 26) + pad('Time', 26) + 'Description', '-'.repeat(76), ...all.map(([n, s]) => pad(n, 26) + pad(snapTime(st, d, s), 26) + s.desc)];
  if (!all.length) o.push('（還沒有快照：進入維護模式（system mode maintenance）的時候會自動拍一張 before_maintenance，離開之後再拍一張 after_maintenance）');
  else if (d.snapDue) o.push(`（${d.snapDue.name} 還沒拍：離開維護模式 ${SNAP_DELAY} 秒後才拍，讓路由先收斂。還要 ${Math.max(1, Math.ceil(d.snapDue.at - (st.clock || 0)))} 秒）`);
  return o;
}

const ROWS = [
  ['basic summary'],
  ['# of interfaces', 'ifs'], ['# of vlans', 'vlans'], ['# of ipv4 routes vrf default', 'routes'], ['# of ipv4 paths  vrf default', 'paths'],
  [''],
  ['interfaces'],
  ['# of eth interfaces', 'eth'], ['# of eth interfaces up', 'ethUp'], ['# of eth interfaces down', 'ethDown'], ['# of eth interfaces other', null],
  [''],
  ['# of vlan interfaces', 'svi'], ['# of vlan interfaces up', 'sviUp'], ['# of vlan interfaces down', 'sviDown'], ['# of vlan interfaces other', null],
];
/** show snapshots compare <a> <b> [summary]：兩張快照的對照，不一樣的那一列後面有 * */
export function showSnapCompare(st, d, a, b, summary = false) {
  if (!isNexus(d)) return NOT;
  const S = d.snapshots || {};
  for (const n of [a, b]) {
    if (ready(S[n])) continue;
    if (d.snapDue && d.snapDue.name === n) return [`% Snapshot ${n} not found`, `（${n} 還沒拍：離開維護模式 ${SNAP_DELAY} 秒後才拍，讓路由先收斂。還要 ${Math.max(1, Math.ceil(d.snapDue.at - (st.clock || 0)))} 秒，可以按時鐘旁的快轉）`];
    return [`% Snapshot ${n} not found`, `（show snapshots 列出現有的快照${n === 'after_maintenance' && inMaint(d) ? '；after_maintenance 要等離開維護模式（no system mode maintenance）之後才會拍' : ''}）`];
  }
  const A = S[a].v, B = S[b].v;
  const o = ['='.repeat(80), pad('feature', 32) + pad(a, 20) + pad(b, 20) + 'changed', '='.repeat(80)];
  for (const [label, key] of ROWS) {
    if (key === undefined) { o.push(label); continue; }
    const x = key ? A[key] : 0, y = key ? B[key] : 0;
    o.push(pad(label, 38) + pad(x, 20) + pad(y, 14) + (x !== y ? '*' : ''));
  }
  const notes = [];
  if (A.routes !== B.routes || A.paths !== B.paths) notes.push(`路由表從 ${A.routes} 筆（${A.paths} 條路徑）變成 ${B.routes} 筆（${B.paths} 條路徑）`);
  if (A.bgpUp !== B.bgpUp) notes.push(`BGP 的鄰居：維護前 ${A.bgpUp} 個 Established，之後 ${B.bgpUp} 個（show ip bgp summary）`);
  if (A.ethUp !== B.ethUp) notes.push(`亮著的埠從 ${A.ethUp} 個變成 ${B.ethUp} 個（show interface status）`);
  if (notes.length) o.push('', `（和維護之前不一樣：${notes.join('；')}。少了的東西要先找回來，才算維護完成）`);
  else o.push('', '（兩張快照一樣：介面、路由都回到維護之前的樣子）');
  if (!summary) o.push('（真的設備不加 summary 時，會把每個介面、每個鄰居的計數器逐項列出來；這裡只做了 summary 的表）');
  return o;
}
