// NX-OS 的 ECMP：show ip load-sharing、show routing hash、show hardware profile dlb、show system config reload-pending
// 輸出格式照 Cisco Nexus 9000 NX-OS Unicast Routing Configuration Guide 10.5(x) 的範例。
import { isNexus } from '../engine/mtu.js';
import { parseIp, fmtIp } from '../engine/ip.js';
import { lookupRoute, routesTo } from '../engine/sim.js';
import { LSH_TEXT, lshOf, nxHash, dlbCfg, dlbRunning, dlbGroup, dlbPending, dlbSupported } from '../engine/ecmp.js';

const NOT = ['% Invalid command at \'^\' marker.（這是 NX-OS 的指令：Nexus 才有）'];
const hex8 = (n) => '0x' + (n >>> 0).toString(16).padStart(8, '0');
const hms = (s) => { s = Math.max(0, Math.floor(s)); return [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60].map((n) => String(n).padStart(2, '0')).join(':'); };
const age = (st, r) => { const s = Math.max(0, Math.floor(st.clock - (r.since ?? st.clock))); return s < 86400 ? hms(s) : `${Math.floor(s / 86400)}d${String(Math.floor((s % 86400) / 3600)).padStart(2, '0')}h`; };

/** show ip load-sharing：雜湊的種子與看哪些欄位 */
export function showLoadSharing(st, d) {
  if (!isNexus(d)) return NOT;
  const c = lshOf(d);
  return ['IPv4/IPv6 ECMP load sharing:', `Universal-id (Random Seed): ${c.seed}`, `Load-share mode : ${LSH_TEXT[c.mode]}`, 'GRE-Outer hash is disabled',
    `Concatenation is ${c.concat ? 'enabled' : 'disabled'}`, `Rotate: ${c.rotate}`,
    `（Universal-id 是雜湊的種子${c.auto ? '，沒有設定的時候 NX-OS 自己挑一個' : ''}：每一台交換器都不一樣，同一條流在不同的交換器上才不會老是挑到同一個位置。${c.mode === 'sdp' ? '' : `現在的模式${c.mode === 'sd' ? '不看第四層的埠：同一對位址之間不管開幾條連線，都走同一條路' : c.mode === 'dp' ? '只看目的位址與目的埠：送往同一個服務的流量全部走同一條路' : '只看來源位址'}。`}）`];
}

/** NX-OS 的 show ip route 裡一條路的寫法 */
function viaLine(st, d, r) {
  const how = r.type === 'B' ? `bgp-${(d.bgp || {}).asn || ''}, ${r.ibgp ? 'internal' : 'external'}, tag ${String(r.aspath || '').trim().split(/[\s,]+/)[0] || (d.bgp || {}).asn || 0}`
    : r.type === 'O' ? `ospf-1, ${{ IA: 'inter', E1: 'type-1', E2: 'type-2' }[r.sub] || 'intra'}` : r.type === 'S' ? 'static' : r.type === 'C' || r.type === 'L' ? 'direct' : r.type === 'E' ? 'eigrp' : r.type === 'R' ? 'rip' : 'static';
  return `    *via ${r.via != null ? fmtIp(r.via) : fmtIp(r.iface.rt.ip)}, ${r.iface.label}, [${r.ad}/${r.metric}], ${age(st, r)}, ${how}`;
}

/**
 * show routing hash <來源> <目的> [<來源埠> <目的埠>] [vrf <名稱>]：這一條流會被雜湊到哪一條路。
 * args：指令後面的字
 */
export function showRoutingHash(st, d, args) {
  if (!isNexus(d)) return NOT;
  const t = String(args || '').trim().split(/\s+/).filter(Boolean);
  const USAGE = '用法：show routing hash <來源位址> <目的位址> [<來源埠> <目的埠>] [vrf <名稱>]';
  const src = parseIp(t[0] || ''), dst = parseIp(t[1] || '');
  if (src == null || dst == null) return [USAGE];
  let n = 2, sport = 0, dport = 0, vrf = '';
  if (/^\d+$/.test(t[n] || '')) {
    if (!/^\d+$/.test(t[n + 1] || '') || +t[n] < 1 || +t[n] > 65535 || +t[n + 1] < 1 || +t[n + 1] > 65535) return [USAGE + '（埠是 1–65535，來源埠與目的埠要一起給）'];
    sport = +t[n]; dport = +t[n + 1]; n += 2;
  }
  if ((t[n] || '').toLowerCase() === 'vrf') { vrf = t[n + 1] || ''; n += 2; if (vrf === 'default') vrf = ''; }
  if (n < t.length) return [USAGE];
  if (vrf && !(d.vrfs || {})[vrf]) return [`% VRF ${vrf} does not exist`];
  const c = lshOf(d), l4 = { sport, dport };
  const ties = routesTo(d, dst, vrf);
  const pick = lookupRoute(d, dst, src, vrf, false, { ecmp: l4 });
  const head = ['Load-share parameters used for software forwarding:', `load-share mode: ${LSH_TEXT[c.mode]}`, `Universal-id seed: ${hex8(c.seed)}`, `Hash for VRF "${vrf || 'default'}"`];
  if (!pick || !ties.length) return [...head, `% No route to ${fmtIp(dst)}`];
  const h = nxHash(d, src, dst, l4);
  const o = [...head, `Hashing to path *${pick.via != null ? fmtIp(pick.via) : fmtIp(pick.iface.rt.ip)} (hash: 0x${(h & 0xff).toString(16).padStart(2, '0')}), for route:`,
    `${fmtIp(pick.net)}/${pick.bits}, ubest/mbest: ${ties.length}/0`, ...ties.map((r) => viaLine(st, d, r))];
  const notes = [];
  if (ties.length < 2) notes.push('往這個目的地只有一條路：沒有東西可以挑');
  else {
    notes.push(`這一條流從 ${pick.iface.label} 出去（${ties.length} 條等價的路裡的第 ${ties.indexOf(pick) + 1} 條）`);
    if (c.mode !== 'sdp' && (sport || dport)) notes.push(`現在的負載分擔模式是 ${LSH_TEXT[c.mode]}：${c.mode === 'sd' || c.mode === 's' ? '埠不算在雜湊裡，換哪一個埠結果都一樣' : '來源位址與來源埠不算在雜湊裡'}`);
    if (c.mode === 'sdp' && !sport) notes.push('沒有給埠：這是沒有第四層埠的封包（例如 ping）會走的路。TCP / UDP 的連線要連埠一起給，結果才對');
    if (dlbGroup(st, d, ties)) notes.push('這幾條出口都交給 DLB 了：真正的出口是照當下的負載動態挑的，show routing hash 的結果對 DLB 的群組不適用');
  }
  return [...o, ...notes.map((x) => `（${x}）`)];
}

/** show hardware profile dlb：設定的（Configured）與目前生效的（Applied） */
export function showDlb(st, d) {
  if (!isNexus(d)) return NOT;
  if (!dlbSupported(d)) return ['% 這個機型不支援動態負載平衡（DLB 要 Nexus 9300-FX3 / GX / GX2 / H1 / H2R）'];
  const c = dlbCfg(d), r = dlbRunning(st, d);
  const list = (x) => (x && x.ifs.length ? x.ifs.join(',') : 'None');
  const mode = (x) => (x ? x.mode : 'None');
  const o = ['DLB Configuration:', `  Configured Interface-list : ${list(c)}`, `  Applied Interface-list    : ${list(r)}`, `  Configured DLB mode       : ${mode(c)}`, `  Applied DLB mode          : ${mode(r)}`,
    `  Flowlet aging             : ${(c || r || { aging: 500 }).aging} usec`, `  DRE thresholds            : ${(c || r || { dre: [30, 20, 15, 10, 10, 10, 5] }).dre.join(' ')}`, `  DLB MAC address           : ${(c || r || { mac: '00:cc:cc:cc:cc:cc' }).mac}`];
  if (dlbPending(st, d)) o.push('（Configured 和 Applied 不一樣：hardware profile 的設定要重新開機才生效。copy running-config startup-config 之後 reload）');
  else if (r && r.ifs.length) o.push(`（生效中：往這幾個埠的 ECMP 群組不再照雜湊分，${r.mode === 'flowlet' ? `一條流停頓超過 ${r.aging} 微秒之後的下一批封包（flowlet）改走當下最不忙的那一條` : '每個封包各自挑出口（封包會亂序）'}）`);
  else if (!c) o.push('（還沒有設定：configure terminal → hardware profile dlb → dlb-interface Eth1/x,Eth1/y,…）');
  return o;
}

/** show system config reload-pending：哪些設定要重新開機才生效 */
export function showReloadPending(st, d) {
  if (!isNexus(d)) return NOT;
  if (!dlbSupported(d) || !dlbPending(st, d)) return ['No pending configuration that requires a reload.'];
  const c = dlbCfg(d);
  return ['Configuration pending reload:', '  hardware profile dlb', ...(c ? [`    dlb-interface ${c.ifs.join(',') || '(none)'}`, `    mode ${c.mode}`] : ['    (removed)'])];
}
