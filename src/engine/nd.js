// Nexus Dashboard（ND）：資料中心的維運平台。這裡做的是 Insights：
//   交換器用 model-driven telemetry 把資料推過來（nxtel.js，gRPC 57500），ND 依照收到的資料找出異常 (anomalies)。
//   沒有送資料的交換器，ND 什麼都看不到 —— 那台的問題不會出現在異常清單上。
//   兩端都要有資料的異常（例如一條線兩端的 MTU 不一樣），兩台都要在送。
//
// d.ndash = { site, switches: [{ id, ip }] }   ND 管理的站點（fabric）與交換器的管理位址（onboarding）
import { parseIp } from './ip.js';
import { transact } from './sim.js';
import { telSessions } from './nxtel.js';
import { l2Mtu, isNexus } from './mtu.js';
import { CATALOG } from './model.js';
import { PLATFORM } from './dnac.js';

export const isNd = (d) => !!(d && (CATALOG[d.model] || {}).nd);
const SEV = { critical: 0, major: 1, minor: 2, warning: 3 };
export const SEV_NAME = { critical: 'Critical', major: 'Major', minor: 'Minor', warning: 'Warning' };

/** ND 自己的位址（管理埠與資料埠） */
const ndIps = (nd) => nd.ifaces.map((i) => i.rt && i.rt.ip).filter((x) => x != null);

/** 站點裡的每台交換器：連不連得到、有沒有在送遙測資料、沒有的話為什麼 */
export function ndSwitches(state, nd) {
  const mine = ndIps(nd);
  return ((nd.ndash || {}).switches || []).map((m) => {
    const d = state.devices[m.id];
    if (!d) return null;
    const ssh = transact(state, nd.id, { proto: 'tcp', dst: parseIp(m.ip), dport: 22, quiet: true });
    const sess = telSessions(state, d);
    const toMe = sess.filter((e) => mine.includes(parseIp(e.ip)));
    const ok = toMe.find((e) => e.status === 'Connected' && e.to === nd.id);
    let why = '';
    if (!ok) {
      if (!((d.features || {}).telemetry)) why = 'feature telemetry 沒有開';
      else if (!toMe.length) why = sess.length ? `遙測資料送到別的地方（${[...new Set(sess.map((e) => e.ip))].join('、')}），不是 Nexus Dashboard` : '沒有送到 Nexus Dashboard 的訂閱：telemetry 底下的 destination-group 要寫 ND 的位址，subscription 要同時有 dst-grp 與 snsr-grp';
      else why = toMe[0].why || toMe[0].status;
    }
    return { dev: d.id, name: d.name, ip: m.ip, model: PLATFORM[d.model] || d.model, ver: (d.fw && d.fw.ver) || '10.4(3)', reach: ssh.ok, reachWhy: ssh.ok ? '' : ssh.reason, tel: !!ok, telWhy: why, ms: ok ? ok.ms : 0 };
  }).filter(Boolean);
}

/** 這條線兩端是哪兩台、哪兩個埠 */
const ends = (c) => [[c.a.dev, c.a.port], [c.b.dev, c.b.port]];

/**
 * Insights 的異常清單（只看得到有在送遙測資料的交換器）：
 * [{ sev: 'critical' | 'major' | 'minor' | 'warning', cat, devs: [id], title, detail, fix }]
 */
export function ndAnomalies(state, nd) {
  const sw = ndSwitches(state, nd);
  const live = new Set(sw.filter((x) => x.tel).map((x) => x.dev));
  const out = [];
  const shutOf = (d, pid) => { const pc = d.sw && d.sw.ports[pid]; const i = d.ifaces.find((x) => x.bind.t === 'port' && x.bind.port === pid); return !!((pc && pc.shut) || (i && i.shut)); };
  for (const c of state.cables) {
    const [[ad, ap], [bd, bp]] = ends(c);
    const A = state.devices[ad], Bd = state.devices[bd];
    if (!A || !Bd || (!live.has(ad) && !live.has(bd))) continue;
    // 介面有開、線也接了，卻沒有通（看得到的那一端回報）
    for (const [d, p, o, op] of [[A, ap, Bd, bp], [Bd, bp, A, ap]]) {
      if (!live.has(d.id) || /^mgmt/.test(p) || shutOf(d, p)) continue;
      if (state.rt.links[d.id + ':' + p]) continue;
      out.push({ sev: 'major', cat: 'Connectivity', devs: [d.id], title: 'Interface down', detail: `${d.name} 的 ${p}（接 ${o.name} 的 ${op}）是開著的，但是沒有通`, fix: '看兩端的 show interface：對面是不是關掉了、速率或收發器對不上' });
    }
    // MTU：兩端都要有資料才比得出來
    if (live.has(ad) && live.has(bd) && isNexus(A) && isNexus(Bd) && !/^mgmt/.test(ap) && state.rt.links[ad + ':' + ap]) {
      const ma = l2Mtu(state, A, ap), mb = l2Mtu(state, Bd, bp);
      if (ma !== mb) out.push({ sev: 'major', cat: 'Connectivity', devs: [ad, bd], title: 'Interface MTU mismatch', detail: `${A.name} ${ap} 的 MTU 是 ${ma}，對面 ${Bd.name} ${bp} 是 ${mb}`, fix: 'VXLAN 的 underlay 每一段都要一樣大（通常 9216）：外層多了 50 位元組，比較小的那一端放不下的封包會被丟掉，而且不會通知任何人' });
    }
  }
  for (const id of live) {
    const d = state.devices[id];
    for (const p of ((d.rt && d.rt.bgp && d.rt.bgp.peers) || [])) {
      if (p.state === 'Established') continue;
      out.push({ sev: 'critical', cat: 'Connectivity', devs: [id], title: 'BGP peer not established', detail: `${d.name} 往 ${p.ip} 的 BGP 鄰居是 ${p.state}${p.why ? `：${p.why}` : ''}`, fix: 'show bgp l2vpn evpn summary / show ip bgp summary：兩端的 remote-as、位址、update-source 與底層的路由' });
    }
    const nve = d.rt && d.rt.nve;
    if (nve && d.nve) {
      if (!nve.up) out.push({ sev: 'critical', cat: 'Connectivity', devs: [id], title: 'NVE interface down', detail: `${d.name} 的 nve1 沒有起來${nve.why ? `：${nve.why}` : ''}`, fix: 'show nve interface nve1 detail' });
      for (const v of nve.vnis || []) {
        if (!v.up) out.push({ sev: 'major', cat: 'Connectivity', devs: [id], title: 'VNI down', detail: `${d.name} 的 VNI ${v.vni} 沒有起來${v.why ? `：${v.why}` : ''}`, fix: 'show nve vni' });
        for (const p of v.peers || []) if (!p.up) out.push({ sev: 'major', cat: 'Connectivity', devs: [id], title: 'NVE peer down', detail: `${d.name} 的 VNI ${v.vni} 到 ${p.ip} 不通${p.why ? `：${p.why}` : ''}`, fix: 'show nve peers' });
      }
    }
  }
  // 同一筆異常可能從兩端各回報一次：合併
  const seen = new Set();
  return out.filter((a) => { const k = a.title + '|' + a.detail; if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((a, b) => SEV[a.sev] - SEV[b.sev] || a.title.localeCompare(b.title) || a.detail.localeCompare(b.detail));
}
