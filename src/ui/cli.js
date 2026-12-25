// IOS 風格的 CLI：用 show 指令查看狀態；configure terminal 之後可以直接用指令修改設定
import { esOf, esMembers } from '../engine/vpc.js';
import { macsecSummaryLines, mkaSessionLines, sgtMapLines, permLines, counterLines } from '../engine/cts.js';
import { showTelTransport, showTelCollector, telLines } from '../engine/nxtel.js';
import { sdwShow } from '../engine/csdwan.js';
import { lispShow, deviceTracking } from '../engine/sda.js';
import { h, ownKeys, escLine } from './dom.js';
import { fmtIp, parseIp, parseMask, netOf } from '../engine/ip.js';
import { fmtIp6, parseIp6, parseCidr6, net6 } from '../engine/ip6.js';
import { dhcp6Bindings, hits6Of, clearHits6, DHCP6_PREF, DHCP6_VALID, transact6, pmtuRows, clearPmtu } from '../engine/sim6.js';
import { acl6Text } from '../engine/ios.js';
import { closeFlow, vlanAllowed as vlanOk, transact, isBridgePort, arpRows, clearArp, hitsOf, clearHits, fmtDur, portfastOn, macRows, clearMac, macAgeOf, sessionRows, clearSessions, saInfo, isTrunk, dtpSpeaker, unreachOf } from '../engine/sim.js';
import { pingStats, iosMs } from '../engine/latency.js';
import { traceroute, unrWhy } from '../engine/traceroute.js';
import { cdpCfg, lldpCfg, cdpOn, lldpTxOn, lldpRxOn, neighbors, ndCounters, cdpCapText, nxChassis } from '../engine/disc.js';
import { dscpName, COS_DSCP_DEFAULT, portTrust, egressOf, shapeMbps, QLIMIT } from '../engine/qos.js';
import { ospfArea, ospfAuthOf, ospfPassive, isLoopback, ospfProcs, ospfKeys, ospfAreaCfg, ospfAreaType } from '../engine/ospf.js';
import { bgpCfg, fmtComm, BEST_REASON } from '../engine/bgp.js';
import { ikeVer, errdisRows, ERR_CAUSES, vrfOf, pbrHits } from '../engine/sim.js';
import { ERR_RECOVERY_CAUSES } from '../engine/ios.js';
import { fhrpProto, fhrpGroup, fhrpAuth, fhrpTimers, trackUp, trackText, trackedRoute, trackUsers, slaKey, SLA_FREQ } from '../engine/track.js';
import { archiveFiles, nextArchiveName, cfgDiff, ARCH_MAX_DEFAULT } from '../engine/archive.js';
import { psMax, psMode, psConfigured, camSize, stormLimit } from '../engine/l2sec.js';
import { iosClock, deviceTime, ntpInfo, ntpNums, logRows, clearLog, syslogStats, uptimeOf, routerId, longIf, SEVERITY, NTP_POLL, vtyRows, idleLimit, localUsers } from '../engine/ops.js';
import { quietLeft } from '../engine/remote.js';
import { counters, clearCounters, clearedAt, spanDest, rspanReach, debugOf, setDebug, consoleRows } from '../engine/wire.js';
import { DEBUG_KINDS } from '../engine/debug.js';
import { ensureFlash, IMAGES, PLATFORM, fsName, flashUsed, buildOf, installedImgs, imgTag, xe1710, iosSshVer, iosHead, nxosVersion } from '../engine/files.js';
import { hostKey, vtyMode, sshMethods } from '../engine/remote.js';
import { pubLine } from '../engine/sshkeys.js';
import { iosSshProf } from './ssh-wire.js';
import { snmpStats } from '../engine/snmp.js';
import { portByName } from '../engine/ios.js';
import { isHopCmd, hopStart, hopInput } from './ioshop.js';
import { isIos, confregOf, hex4 } from '../engine/ios.js';
import { fmtMask } from '../engine/ip.js';
import { nat64Rows, nat64Stats, clearNat64, zbf6Rows } from '../engine/sim6.js';
import { ndRows, clearNd } from '../engine/ndp.js';
import { vtpCapable, vtpOf, vtpStatusLines } from '../engine/vtp.js';
import { zbfActive, zbfL7 } from '../engine/zbf.js';
import { envPowerLines } from '../engine/power.js';
import { powerInlineLines, powerInlineBtLines, powerInlineDetail } from '../engine/poe.js';
import { coppLines, cpuLines } from '../engine/copp.js';
import { eemPolicyLines, eemHistoryLines } from '../engine/eem.js';
import { ripngLines, ripngDbLines, ripngHopLines } from '../engine/ripng.js';
import { eigrpNeighborLines, eigrpTopoLines, eigrpTopoEntryLines, eigrpIfLines, eigrpProtoLines, eigrpBw, eigrpDly } from '../engine/eigrp.js';
import { ripDbLines, ripProtoLines } from '../engine/rip.js';
import { epcCmd, epcDelete, epcShow } from '../engine/epc.js';
import { timeRangeLines } from '../engine/timerange.js';
import { mstOf, isMst, stpPrio, vlanText, loopGuardOn, udldOn, udldMode, stpTimersCfg, uplinkFast, backboneFast } from '../engine/stpcfg.js';
import { TR_OFF } from '../engine/sim/core.js';
import { CATALOG, MEDIA, linkInfo, phyConfig, fiberLink } from '../engine/model.js';
import { xcvrAt, xcvrSerial, MEDIA_TYPE } from '../engine/optics.js';
import { PLATFORM as PID_OF } from '../engine/dnac.js';
import { showSwitch, showSwitchDetail, showStackPorts, showRedundancy, stackChassis } from './cli-stack.js';
import { showVpc, showVpcKeepalive, showVpcConsistency } from './cli-vpc.js';
import { showPfc, showQueuing, showPfcQueue, showNxPolicy, showPolicySystem, showNxClassMap } from './cli-roce.js';
import { showLoadSharing, showRoutingHash, showDlb, showReloadPending } from './cli-ecmp.js';
import { showFec } from './cli-fec.js';
import { showNvePeers, showNveVni, showNveIr, showNveInterface, showVxlan, showIntNve, showNveVrf, showNveMsLinks } from './cli-vxlan.js';
import { showEvpnSummary, showEvpnTable, showL2routeMac, showL2routeMacIp, showArpSuppression } from './cli-evpn.js';
import { registerShow } from '../engine/automation.js';
import { showSystemMode, showMaintProfile, showSnapshots, showSnapCompare } from './cli-gir.js';
import { schedShow } from '../engine/nxsched.js';
import { guestShow } from '../engine/nxshell.js';
import { authSessions, bgpNotes, cefLines, dhcpPoolLines, featureLines, hsrpBrief, lacpNeighbor, lineLines, moduleLines, nxBgpSummary, nxOspfNeighbors, runDiff, runSection, vlanLines } from './cli-common.js';
import { showLdpNeighbor, showMplsInterfaces, showMplsForwarding, showVpnv4, showVrfDetail } from './cli-mpls.js';
import { iosSession, runningConfig, startupConfig, hostName as host, aclName, aclLine, aclSeqs, aclCatalog } from '../engine/ios.js';
import { ipMtu, ip6Mtu, l2Mtu, jumboNow, isCat2960, isCat9300, isNexus } from '../engine/mtu.js';
import { tunMode } from '../engine/sim/gre.js';
import { tunByName, tunnelDetail, dmvpnLines, nhrpLines, nhsLines, ipsecProfileLines, cryptoSessionLines, transformSetLines, bfdLines, pkiCertLines, pkiTrustpointLines } from './cli-tun.js';
import { cacheFlowLines, flowMonitorLines, flowExporterLines } from './cli-flow.js';
import { stpDetailLines, stpRootCost, stpMember, stpPortName, stpPortNo } from './cli-stp.js';
import { reflexLists } from '../engine/reflex.js';
import { snoopOn, querierOf, arpTrusted, dhcpSnoopOn, isVlanSw, l2Explore, portVlan } from '../engine/sim.js';
import { guardVlans, vlanRanges } from '../engine/ios.js';

const pad = (s, n) => String(s).padEnd(n);
/** 介面說明用的短名稱：Vlan10 → Vl10、Loopback0 → Lo0 */
const shortIf = (l) => String(l).replace(/^Vlan/, 'Vl').replace(/^Loopback/, 'Lo').replace(/^Tunnel/, 'Tu').replace(/^Dialer/, 'Di');
/** 一個埠的說明：自己寫的 description；沒寫的話是 running-config 自動產生的「to 對端」（看不到接線的關卡沒有） */
function ifDesc(st, d, p) {
  const pc = d.sw && d.sw.ports[p.id], pi = d.ifaces.find((x) => x.bind.t === 'port' && x.bind.port === p.id);
  if ((pc && pc.desc) || (pi && pi.desc)) return (pc && pc.desc) || pi.desc;
  const c = st.hideCables ? null : st.cables.find((x) => (x.a.dev === d.id && x.a.port === p.id) || (x.b.dev === d.id && x.b.port === p.id));
  const o = c && st.devices[c.a.dev === d.id ? c.b.dev : c.a.dev];
  return o ? 'to ' + (o.kind === 'internet' ? 'ISP' : host(o)) : '';
}
const BADCMD = ["% Invalid command at '^' marker."], BADNX = ['% Invalid input detected（這是 NX-OS 的指令）'];
const isTunIf = (i) => i.bind && i.bind.t === 'gre';
const isSw = (d) => !!d.sw && d.sw.mode === 'vlan';
/** Port-channel 停用的成員：有燈號，line protocol 是 down */
const poSusp = (d, pid) => ((d.rt.lag || {})[pid] || {}).state === 'suspended';
const dotMac = (m) => m.replace(/:/g, '').replace(/(.{4})(?=.)/g, '$1.');
const RX_ROUTING_HASH = /^sh(?:o(?:w)?)?\s+routing\s+(?:ip\s+)?hash(?:\s+(.*))?$/i;
const RX_EVPN_VNI = /^sh(?:o(?:w)?)?\s+bgp\s+l2vpn\s+evpn\s+vni-id\s+(\d+)$/i;
const RX_INT_NVE = /^sh(?:o(?:w)?)?\s+int(?:e(?:r(?:f(?:a(?:c(?:e)?)?)?)?)?)?\s+nve\s*1$/i;
const RX_SNAP_COMPARE =/^sh(?:o(?:w)?)?\s+snap(?:s(?:h(?:o(?:t(?:s)?)?)?)?)?\s+comp(?:a(?:r(?:e)?)?)?\s+(\S+)\s+(\S+)(?:\s+(sum\w*))?$/i;
/**
 * IOS / IOS XE 的 show ip arp [<位址>]、show ip arp vrf <名稱> [<位址>]：沒寫 vrf 只有全域路由表的介面。
 * 只有跑 ARP 的介面（乙太網路、SVI、子介面）：Loopback、Tunnel、Dialer 沒有。自己的位址 Age 是「-」；同一個介面的列在一起
 */
function iosArp(st, d, { vrf = '', ip = null } = {}) {
  const o = [], learned = arpRows(st, d);
  let other = 0;
  for (const i of d.ifaces) {
    if (['loop', 'gre', 'dialer'].includes(i.bind.t)) continue;
    const rows = learned.filter((r) => r.iface === i.id).map((r) => [r.ip, String(Math.floor(r.age / 60)), r.mac]);
    if (i.rt && i.rt.ip != null) rows.push([i.rt.ip, '-', i.rt.mac]);
    if ((vrfOf(i) || '') !== vrf) { other += vrfOf(i) ? rows.length : 0; continue; }
    for (const [a, age, mac] of rows.sort((x, y) => x[0] - y[0])) if (ip == null || a === ip) o.push(`Internet  ${pad(fmtIp(a), 15)}${age.padStart(10)}   ${dotMac(mac)}  ARPA   ${i.bind.t === 'svi' ? 'Vlan' + i.bind.vlan : longIf(i.label)}`);
  }
  const head = o.length || ip == null ? ['Protocol  Address          Age (min)  Hardware Addr   Type   Interface'] : [`（${vrf ? `VRF ${vrf} 的` : ''} ARP 表裡沒有 ${fmtIp(ip)}：要送過封包給它才會問它的 MAC${vrf || !other ? '' : '；也可能在別的 VRF'}）`.replace('（ ', '（')];
  return [...head, ...o, ...(!vrf && ip == null && other ? [`（另外有 ${other} 筆在 VRF 裡：show ip arp vrf <名稱>，有哪些 VRF 看 show vrf）`] : [])];
}

/**
 * NX-OS 的 show ip arp [<位址>] [vrf <名稱> | all]：只有學到的，不列自己的位址；沒寫 vrf 是 default（管理介面與租戶的不在裡面）。
 * 欄位與 Flags 的說明照 Nexus 9000 7.0(3)I7 之後的輸出
 */
function nxArp(st, d, { vrf = '', ip = null } = {}) {
  const all = vrf === 'all', of = (r) => d.ifaces.find((i) => i.id === r.iface);
  const rows = arpRows(st, d).filter((r) => of(r) && (all || (vrfOf(of(r)) || '') === vrf) && (ip == null || r.ip === ip));
  rows.sort((a, b) => d.ifaces.indexOf(of(a)) - d.ifaces.indexOf(of(b)) || a.ip - b.ip);
  const name = (i) => (i.bind.t === 'svi' ? 'Vlan' + i.bind.vlan : longIf(i.label)), other = vrf || ip != null ? 0 : arpRows(st, d).filter((r) => of(r) && vrfOf(of(r))).length;
  return ['', 'Flags: * - Adjacencies learnt on non-active FHRP router', '       + - Adjacencies synced via CFSoE', '       # - Adjacencies Throttled for Glean', '       CP - Added via L2RIB, Control plane Adjacencies', '       PS - Added via L2RIB, Peer Sync',
    '       RO - Re-Originated Peer Sync Entry', '       D - Static Adjacencies attached to down interface', '',
    `IP ARP Table for ${all ? 'all contexts' : 'context ' + (vrf || 'default')}`, `Total number of entries: ${rows.length}`, pad('Address', 16) + pad('Age', 10) + pad('MAC Address', 16) + pad('Interface', 16) + 'Flags',
    ...rows.map((r) => pad(fmtIp(r.ip), 16) + pad(hms(r.age), 10) + pad(dotMac(r.mac), 16) + pad(name(of(r)), 16)),
    ...(other ? [`（另外有 ${other} 筆在別的 VRF：show ip arp vrf all）`] : [])];
}
const hms = (s) => { s = Math.max(0, Math.floor(s)); return [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60].map((n) => String(n).padStart(2, '0')).join(':'); };
/** OSPF 鄰居表的 Dead Time：00:00:38、00:01:54（120 秒的 point-to-multipoint） */
const deadT = (v) => hms(Math.max(0, Math.ceil(v)));
const upText = (s) => {
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return [d && `${d} day${d > 1 ? 's' : ''}`, (d || h) && `${h} hour${h === 1 ? '' : 's'}`, `${m} minute${m === 1 ? '' : 's'}`].filter(Boolean).join(', ');
};
/** 第三層介面的名稱（Gi0/0/1、Gi0/0/1.10、Vlan10、Lo0、Tunnel 0、tu0、Dialer1）→ 介面；找不到是 undefined */
const l3IfByName = (d, text) => {
  const name = String(text || '').replace(/\s+/g, ''), split = (x) => x.replace(/\s+/g, '').match(/^([a-z-]+)(\d.*)$/i), m = split(name);
  const hit = m && d.ifaces.find((i) => { const l = split(longIf(i.label)); return l && l[2] === m[2] && l[1].toLowerCase().startsWith(m[1].toLowerCase()); });
  if (hit) return hit;
  const p = portByName(d, name.replace(/\.\d+$/, '')), sub = name.match(/\.(\d+)$/);
  return p ? d.ifaces.find((x) => x.bind.port === p.id && (sub ? x.bind.t === 'sub' && x.id === `${p.id}.${+sub[1]}` : x.bind.t === 'port')) : undefined;
};
/** 站對站通道（有設定的那種），連同它從哪個介面出去 */
const cryptoTunnels = (d) => (d.rt.tunnels || []).filter((t) => t.cfg).map((t) => ({ t, iface: t.tif ? d.ifaces.find((i) => i.id === t.tif) : d.ifaces.find((i) => i.rt && i.rt.ip != null && i.rt.ip === t.localIp) }));

const SHOW = {
  'show running-config': (st, d) => runningConfig(st, d),
  'show startup-config': (st, d) => {
    const c = startupConfig(st, d);
    return c ? c.filter((l) => l !== 'Building configuration...') : ['startup-config is not present'];
  },
  'show version': (st, d) => versionLines(st, d),
  'show ip pim interface': (st, d) => {
    const ifs = d.ifaces.filter((i) => i.pim && i.rt && i.rt.ip != null);
    return ['Address          Interface                Ver/   Nbr    Query  DR         DR', '                                          Mode   Count  Intvl  Prior',
      ...ifs.map((i) => { const nb = pimNbrs(st, d, i); const dr = [i.rt.ip, ...nb.map((n) => n.ip)].reduce((a, b) => (b > a ? b : a)); return pad(fmtIp(i.rt.ip), 17) + pad(longIf(i.label), 25) + pad('v2/' + i.pim[0].toUpperCase(), 7) + pad(nb.length, 7) + pad(30, 7) + pad(1, 11) + fmtIp(dr); }),
      ...(ifs.length ? [] : ['（沒有任何介面開 PIM：interface … → ip pim sparse-mode）']), ...(!d.mcastRouting && ifs.length ? ['（沒有 ip multicast-routing：PIM 不會轉送多點傳送）'] : [])];
  },
  'show ip pim neighbor': (st, d) => {
    const rows = d.ifaces.filter((i) => i.pim && i.rt && i.rt.ip != null).flatMap((i) => pimNbrs(st, d, i).map((n) => pad(fmtIp(n.ip), 17) + pad(longIf(i.label), 25) + pad('00:12:41/00:01:33', 18) + pad('v2', 5) + `1 / ${n.ip > i.rt.ip && pimNbrs(st, d, i).every((x) => x.ip <= n.ip) ? 'DR ' : ''}S P G`));
    return ['PIM Neighbor Table', 'Mode: B - Bidir Capable, DR - Designated Router, N - Default DR Priority,', '      P - Proxy Capable, S - State Refresh Capable, G - GenID Capable', 'Neighbor          Interface                Uptime/Expires    Ver   DR', 'Address                                                            Prio/Mode', ...rows];
  },
  'show ip pim rp mapping': (st, d) => (d.pimRp ? ['PIM Group-to-RP Mappings', '', 'Group(s): 224.0.0.0/4, Static', `    RP: ${d.pimRp} (?)`] : ['PIM Group-to-RP Mappings', '', '（沒有設定 RP：sparse-mode 的群組加入不了）']),
  'show ip mroute': (st, d) => {
    if (!d.mcastRouting) return ['% 這台沒有 ip multicast-routing：沒有多點傳送路由表'];
    const l = ((st.rt && st.rt.mroutes) || {})[d.id] || [];
    const o = ['IP Multicast Routing Table', 'Flags: D - Dense, S - Sparse, B - Bidir Group, s - SSM Group, C - Connected,', '       L - Local, P - Pruned, R - RP-bit set, F - Register flag,', '       T - SPT-bit set, J - Join SPT, M - MSDP created entry', 'Outgoing interface flags: H - Hardware switched, A - Assert winner', ' Timers: Uptime/Expires', ' Interface state: Interface, Next-Hop or VCD, State/Mode', ''];
    for (const m of l) {
      const mode = m.mode === 'D' ? 'Dense' : 'Sparse', oil = m.oil.map((x) => `    ${longIf(x)}, Forward/${mode}, 00:05:12/00:02:40`);
      if (m.mode !== 'D' && d.pimRp) o.push(`(*, ${m.group}), 00:05:12/stopped, RP ${d.pimRp}, flags: S${m.oil.length ? 'C' : 'P'}`, `  Incoming interface: ${m.iif ? longIf(m.iif) : 'Null'}, RPF nbr ${m.rpf != null ? fmtIp(m.rpf) : '0.0.0.0'}`, '  Outgoing interface list:', ...(oil.length ? oil : ['    Null']), '');
      o.push(`(${fmtIp(m.src)}, ${m.group}), 00:05:10/00:02:58, flags: ${m.mode === 'D' ? '' : 'T'}`, `  Incoming interface: ${m.iif ? longIf(m.iif) : 'Null'}, RPF nbr ${m.rpf != null ? fmtIp(m.rpf) : '0.0.0.0'}`, '  Outgoing interface list:', ...(oil.length ? oil : ['    Null']), '');
    }
    if (!l.length) o.push('（沒有任何串流經過這台：接收端的閘道要往來源一站一站加入，路上每一台都要 ip multicast-routing 與 ip pim）');
    return o;
  },
  'show ip igmp groups': (st, d) => {
    const rows = [];
    for (const i of d.ifaces) {
      if (!i.pim || !i.rt || i.rt.ip == null) continue;
      for (const h of Object.values(st.devices)) for (const hi of (h.kind === 'host' ? h.ifaces : [])) {
        if (!hi.rt || hi.rt.ip == null || netOf(hi.rt.ip, i.rt.bits) !== netOf(i.rt.ip, i.rt.bits) || hi.rt.ip === i.rt.ip) continue;
        for (const g of h.igmp || []) rows.push(pad(g, 17) + pad(longIf(i.label), 25) + pad('00:03:11', 10) + pad('00:02:49', 10) + fmtIp(hi.rt.ip));
      }
    }
    return ['IGMP Connected Group Membership', 'Group Address    Interface                Uptime    Expires   Last Reporter', ...rows, ...(rows.length ? [] : ['（開了 PIM 的介面上沒有人加入任何群組）'])];
  },
  'show ip igmp snooping': (st, d) => {
    if (!isSw(d)) return ['% 這個指令只適用於交換器'];
    const on = snoopOn(d), g = d.sw.igmp || {}, o = ['Global IGMP Snooping configuration:', '-------------------------------------------', `IGMP snooping                : ${on ? 'Enabled' : 'Disabled'}`,
      'IGMPv3 snooping (minimal)    : Enabled', 'Report suppression           : Enabled', 'TCN solicit query            : Disabled', 'TCN flood query count        : 2', 'Robustness variable          : 2', 'Last member query count      : 2', 'Last member query interval   : 1000', ''];
    for (const v of d.sw.vlans) {
      const vOn = on && !(g.vlanOff || []).includes(v.id), q = querierOf(st, v.id);
      o.push(`Vlan ${v.id}:`, '--------', `IGMP snooping                       : ${vOn ? 'Enabled' : 'Disabled'}`, 'IGMPv2 immediate leave              : Disabled', 'Explicit host tracking              : Enabled',
        'Multicast router learning mode      : pim-dvmrp', 'CGMP interoperability mode          : IGMP_ONLY', `Querier                             : ${q ? `${fmtIp(q.ip)}${q.dev === d.id ? '（這台）' : `（${st.devices[q.dev].name}）`}` : 'none（沒有 querier：表項大約 260 秒後過期，多點傳送又會泛洪到整個 VLAN）'}`, '');
    }
    return o;
  },
  'show ip igmp snooping groups': (st, d) => {
    if (!isSw(d)) return ['% 這個指令只適用於交換器'];
    const t = ((st.rt && st.rt.mgroups) || {})[d.id] || {}, lab = (pid) => (d.ports.find((p) => p.id === pid) || {}).label || pid;
    const rows = Object.entries(t).map(([k, ports]) => { const [v, g] = k.split('|'); return pad(v, 10) + pad(g, 25) + pad('igmp', 12) + pad('v2', 12) + [...new Set(ports)].map(lab).join(', '); });
    return ['Vlan      Group                    Type        Version     Port List', '-----------------------------------------------------------------------', ...rows,
      ...(rows.length ? [] : ['（表是空的：沒有人加入多點傳送群組，或這個 VLAN 沒有 IGMP querier，Report 學到的表項已經過期）'])];
  },
  'show ip igmp snooping querier': (st, d) => {
    if (!isSw(d)) return ['% 這個指令只適用於交換器'];
    const rows = d.sw.vlans.map((v) => [v.id, querierOf(st, v.id)]).filter(([, q]) => q);
    return ['Vlan      IP Address               IGMP Version   Port', '-------------------------------------------------------------',
      ...rows.map(([v, q]) => pad(v, 10) + pad(fmtIp(q.ip), 25) + pad('v2', 15) + (q.dev === d.id ? 'Switch' : st.devices[q.dev].name)), ...(rows.length ? [] : ['（沒有任何 VLAN 有 IGMP querier）'])];
  },
  'show install summary': (st, d) => {
    if (PLATFORM[d.model] !== 'cat9k') return ['% install 模式只有 IOS XE 的 Catalyst 9300 有'];
    ensureFlash(d);
    const imgs = installedImgs(d), pend = d.install && d.install.pending;
    return ['[ Switch 1 ] Installed Package(s) Information:', 'State (St): I - Inactive, U - Activated & Uncommitted,', '            C - Activated & Committed, D - Deactivated & Uncommitted', '-'.repeat(80), 'Type  St   Filename/Version', '-'.repeat(80),
      ...imgs.map((x) => `IMG   ${x.active ? (pend && pend.img === x.img ? 'U' : 'C') : 'I'}    ${buildOf(x.img)}${x.complete ? '' : '（套件不完整）'}`),
      ...((d.fw || {}).mode !== 'install' ? [`（現在是 BUNDLE 模式：從 ${(d.fw || {}).image} 開機）`] : []), '', '-'.repeat(80), `Auto abort timer: ${pend ? 'active , time before rollback - 05:59:58' : 'inactive'}`, '-'.repeat(80)];
  },
  'show ip ssh': (st, d) => {
    const m = d.mgmt || {}, k = m.sshKey;
    if (!k || k.bits < 768) return [`SSH Disabled - version ${iosSshVer(d)}`, '%Please create RSA keys to enable SSH (and of atleast 768 bits for SSH v2).',
      ...(!m.domain ? ['（還沒有設定 ip domain name：產生金鑰之前要先有網域名稱）'] : []), ...(/^(Router|Switch)$/i.test(host(d)) ? ['（主機名稱還是原廠的預設值：產生金鑰之前要先改掉）'] : [])];
    // 演算法的清單和 SSH 伺服器的 KEXINIT 是同一份（ui/ssh-wire.js；nmap 的 ssh2-enum-algos 看到的）
    const P = iosSshProf(PLATFORM[d.model], xe1710((d.fw || {}).ver));
    return [`SSH Enabled - version ${iosSshVer(d)}`, `Authentication methods:${sshMethods(d).join(',')}`, `Authentication Publickey Algorithms:${P.hk}`, `Hostkey Algorithms:${P.hk}`,
      `Encryption Algorithms:${P.enc}`, `MAC Algorithms:${P.mac}`, `KEX Algorithms:${P.kex}`,
      `Authentication timeout: ${m.sshTimeout || 120} secs; Authentication retries: ${m.sshRetries || 3}`, 'Minimum expected Diffie Hellman key size : 2048 bits',
      `IOS Keys in SECSH format(ssh-rsa, base64 encoded): ${host(d)}.${m.domain}`, `（RSA 金鑰 ${k.bits} 位元，指紋 ${hostKey(d)}；line vty 的登入方式：${{ local: 'login local（本機帳號）', line: 'login（只問線路密碼，SSH 不能用）', none: 'no login（不驗證）' }[vtyMode(d)]}）`];
  },
  'show crypto key mypubkey rsa': (st, d) => {
    const m = d.mgmt || {}, k = m.sshKey;
    if (!k) return ['% No Signature RSA Keys found in configuration.'];
    return [`% Key pair was generated at: ${iosClock(st, d)}`, `Key name: ${host(d)}.${m.domain || ''}`, 'Key type: RSA KEYS', ` Storage Device: private-config`, ' Usage: General Purpose Key', ' Key is not exportable.', ' Key Data:', `  30820122 300D0609 2A864886 F70D0101 ${[...hostKey(d).slice(7, 19)].map((c) => c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')).join('').match(/.{8}/g).join(' ')} ...（${k.bits} 位元）`];
  },
  'show pppoe session': (st, d) => {
    const on = d.ifaces.filter((i) => i.rt && i.rt.src === 'pppoe' && i.rt.ip != null && i.rt.link);
    const trying = d.ifaces.filter((i) => i.mode === 'pppoe' && !on.includes(i));
    const why = trying.map((i) => `（${longIf(i.label)} 還沒有撥接成功：${(i.rt && i.rt.note) || '線路沒有連線'}）`);
    if (!on.length) return why.length ? why : ['（沒有 PPPoE 的連線：實體介面要 pppoe-client dial-pool-number，Dialer 介面要 ip address negotiated、dialer pool）'];
    const o = [`     ${on.length} client session${on.length > 1 ? 's' : ''} `, '', 'Uniq ID  PPPoE  RemMAC          Port                    VT  VA         State', '           SID  LocMAC                                      VA-st      Type'];
    on.forEach((i, n) => {
      const di = d.ifaces.find((x) => x.id === i.viaDialer), peer = Object.values(st.devices).flatMap((x) => x.ifaces || []).find((x) => x.line && x.rt && x.rt.ip === i.rt.gw), dot = (m) => String(m || '0000.0000.0000').replace(/:/g, '').replace(/(.{4})(?=.)/g, '$1.');
      o.push(`${String('N/A').padStart(7)}${String(16 + n).padStart(7)}  ${dot(peer && peer.rt.mac).padEnd(16)}${pad(i.label, 24)}${pad(di ? `Di${di.bind.n}` : 'Di1', 4)}${pad('Vi2', 11)}UP`, `${' '.repeat(16)}${dot(i.rt.mac).padEnd(44)}UP`);
    });
    return [...o, ...why];
  },
  'show ip interface brief': (st, d) => {
    const o = [pad('Interface', 24) + pad('IP-Address', 16) + pad('OK? Method', 11) + pad('Status', 22) + 'Protocol'];
    for (const i of d.ifaces) {
      if (!i.rt || i.rt.active === false) continue;
      // PPPoE：位址在 Dialer 上，實體介面是 unassigned
      if (i.bind.t === 'dialer') { const ph = d.ifaces.find((x) => x.viaDialer === i.id); const ip = ph && ph.rt && ph.rt.ip; o.push(pad(longIf(i.label), 24) + pad(ip != null ? fmtIp(ip) : 'unassigned', 16) + pad(ip != null ? 'YES IPCP' : 'YES unset', 11) + pad('up', 22) + (ip != null ? 'up' : 'down')); continue; }
      if (i.viaDialer) { o.push(pad(longIf(i.label), 24) + pad('unassigned', 16) + pad('YES NVRAM', 11) + pad(i.rt.link ? 'up' : 'down', 22) + (i.rt.link ? 'up' : 'down')); continue; }
      const pc = d.sw && i.bind.port && d.sw.ports[i.bind.port];
      const adm = (pc && pc.shut) || i.shut;
      o.push(pad(i.bind.t === 'svi' ? 'Vlan' + i.bind.vlan : longIf(i.label), 24) + pad(i.rt.ip != null ? fmtIp(i.rt.ip) : 'unassigned', 16)
        + pad((i.rt.ip != null ? 'YES ' : 'NO  ') + (i.mode === 'static' ? (i.rt.ip != null ? 'manual' : 'unset') : i.mode.toUpperCase()), 11) + pad(adm ? 'administratively down' : i.rt.link || i.bind.t === 'gre' ? 'up' : 'down', 22) + (i.rt.link ? 'up' : 'down'));
    }
    if (isSw(d)) {
      for (const p of d.ports) {
        if (!isBridgePort(d, p.id)) continue;
        const up = !!st.rt.links[d.id + ':' + p.id];
        if (!up && !d.sw.ports[p.id].shut) continue;
        o.push(pad(longIf(p.label), 24) + pad('unassigned', 16) + pad('YES unset', 11) + pad(d.sw.ports[p.id].shut ? 'administratively down' : 'up', 22) + (up && !poSusp(d, p.id) ? 'up' : 'down'));
      }
    }
    return o;
  },
  'show ap summary': (st, d) => {
    if (d.kind !== 'wlc') return ['% 這個指令只有無線控制器有'];
    const aps = Object.values(st.devices).filter((x) => x.lwap && ((st.dyn.capwap || {})[x.id] || {}).wlc === d.id);
    const o = [`Number of APs: ${aps.filter((x) => (st.dyn.capwap[x.id] || {}).joined).length}`, '',
      pad('AP Name', 33) + pad('Slots', 9) + pad('AP Model', 21) + pad('Ethernet MAC', 16) + pad('Location', 18) + pad('Country', 9) + pad('IP Address', 17) + 'State', '-'.repeat(130)];
    for (const x of aps) {
      const rec = st.dyn.capwap[x.id];
      o.push(pad(x.name, 33) + pad(2, 9) + pad('C9120AXI-T', 21) + pad(dotMac(x.ifaces[0].rt.mac || '0000.0000.0000'), 16) + pad('default location', 18) + pad('TW', 9) + pad(x.ifaces[0].rt.ip != null ? fmtIp(x.ifaces[0].rt.ip) : '0.0.0.0', 17) + (rec.joined ? 'Registered' : 'Joining'));
    }
    const lost = Object.values(st.devices).filter((x) => x.lwap && !aps.includes(x));
    if (lost.length) o.push('', ...lost.map((x) => `（${x.name} 沒有加入這台控制器：${(x.rt.capwap || {}).why || ((st.dyn.capwap || {})[x.id] || {}).why || '找不到控制器'}）`));
    return o;
  },
  'show wlan summary': (st, d) => {
    if (d.kind !== 'wlc') return ['% 這個指令只有無線控制器有'];
    const SEC = { open: '[open]', wep: '[WEP]', wpa2: '[WPA2][PSK][AES]', wpa2wpa3: '[WPA2][WPA3][PSK][SAE][AES]', wpa3: '[WPA3][SAE][AES]', wpa2ent: '[WPA2][802.1x][AES]' };
    return [`Number of WLANs: ${d.wlc.wlans.length}`, '', pad('ID', 5) + pad('Profile Name', 33) + pad('SSID', 33) + pad('Status', 7) + 'Security', '-'.repeat(110),
      ...d.wlc.wlans.map((w) => pad(w.id, 5) + pad(w.ssid || '', 33) + pad(w.ssid || '', 33) + pad(w.on === false ? 'DOWN' : 'UP', 7) + (SEC[w.sec || 'wpa2'] || '') + (w.ft ? '[FT]' : '') + (w.kv ? '[11k/v]' : ''))];
  },
  'show wireless client summary': (st, d) => {
    if (d.kind !== 'wlc') return ['% 這個指令只有無線控制器有'];
    const list = [...(st.rt.clients[d.id] || []).map((c) => ({ c, ap: c.ap, mode: 'Local' })),
      ...Object.values(st.devices).filter((x) => x.lwap && x.rt.capwap && x.rt.capwap.wlc === d.id).flatMap((x) => (st.rt.clients[x.id] || []).map((c) => ({ c, ap: x.id, mode: 'Flex' })))];
    return [`Number of Clients: ${list.length}`, '', pad('MAC Address', 15) + pad('AP Name', 33) + pad('Type ID', 10) + pad('State', 13) + pad('Protocol', 10) + pad('Method', 11) + 'Role', '-'.repeat(100),
      ...list.map(({ c, ap, mode }) => { const a = c.iface.rt.assoc; const w = d.wlc.wlans.find((x) => x.ssid === a.ssid) || {}; return pad(dotMac(c.iface.rt.mac), 15) + pad(st.devices[ap].name, 33) + pad('WLAN ' + (w.id || '?'), 10) + pad(c.iface.rt.ip != null ? 'Run' : 'IP Learn', 13) + pad(a.band === '5GHz' ? '11ac' : '11n(2.4)', 10) + pad(a.sec === 'wpa2ent' ? 'Dot1x' : a.sec === 'open' ? 'None' : 'PSK', 11) + mode; })];
  },
  'show ap dot11 24ghz summary': (st, d) => apRadio(st, d, 'ch24'),
  'show ap dot11 5ghz summary': (st, d) => apRadio(st, d, 'ch5'),
  'show ip route': (st, d) => routeLines(st, d, () => true),
  'show ip route connected': (st, d) => routeLines(st, d, (r) => r.type === 'C' || r.type === 'L'),
  'show ip route static': (st, d) => routeLines(st, d, (r) => r.type === 'S' || r.type === 'D'),
  'show ip route ospf': (st, d) => routeLines(st, d, (r) => r.type === 'O'),
  'show ip route bgp': (st, d) => routeLines(st, d, (r) => r.type === 'B'),
  'show ip route eigrp': (st, d) => routeLines(st, d, (r) => r.type === 'E'),
  'show ip route rip': (st, d) => routeLines(st, d, (r) => r.type === 'R'),
  'show ip rip database': (st, d) => ripDbLines(st, d, longIf, hms),
  'show ip eigrp neighbors': (st, d) => eigrpNeighborLines(st, d, longIf, hms),
  'show ip eigrp topology': (st, d) => eigrpTopoLines(st, d, longIf, false, { hms }),
  'show ip eigrp topology all-links': (st, d) => eigrpTopoLines(st, d, longIf, true),
  'show ip eigrp interfaces': (st, d) => eigrpIfLines(st, d, longIf),
  'show ip eigrp neighbors detail': (st, d) => eigrpNeighborLines(st, d, longIf, hms, { detail: true }),
  'show ip eigrp topology active': (st, d) => eigrpTopoLines(st, d, longIf, false, { active: true, hms }),
  'show ipv6 eigrp neighbors': (st, d) => eigrpNeighborLines(st, d, longIf, hms, { af: 6 }),
  'show ipv6 eigrp neighbors detail': (st, d) => eigrpNeighborLines(st, d, longIf, hms, { af: 6, detail: true }),
  'show ipv6 eigrp topology': (st, d) => eigrpTopoLines(st, d, longIf, false, { af: 6, hms }),
  'show ipv6 eigrp topology all-links': (st, d) => eigrpTopoLines(st, d, longIf, true, { af: 6, hms }),
  'show ipv6 eigrp topology active': (st, d) => eigrpTopoLines(st, d, longIf, false, { af: 6, active: true, hms }),
  'show ipv6 eigrp interfaces': (st, d) => eigrpIfLines(st, d, longIf, { af: 6 }),
  'show ipv6 route eigrp': (st, d) => route6Lines(st, d, (r) => r.type === 'E'),
  'show ipv6 route rip': (st, d) => route6Lines(st, d, (r) => r.type === 'R'),
  'show ipv6 rip': (st, d) => ripngLines(st, d, longIf),
  'show ipv6 rip database': (st, d) => ripngDbLines(st, d, longIf),
  'show ipv6 rip next-hops': (st, d) => ripngHopLines(st, d, longIf),
  'show ipv6 protocols': (st, d) => {
    const e = eigrpProtoLines(st, d, longIf, hms, { af: 6 });
    const o = ['IPv6 Routing Protocol is "connected"', 'IPv6 Routing Protocol is "application"', 'IPv6 Routing Protocol is "ND"'];
    if (d.ospf6) o.push('IPv6 Routing Protocol is "ospf 1"', '  Router ID ' + ((d.rt.ospf6 && d.rt.ospf6.rid != null) ? fmtIp(d.rt.ospf6.rid) : '0.0.0.0'));
    if (d.ripng) o.push(`IPv6 Routing Protocol is "rip ${d.ripng.name}"`, '  Interfaces:', ...Object.keys((d.rt.ripng || {}).ifs || {}).map((id) => `    ${longIf((d.ifaces.find((i) => i.id === id) || { label: id }).label)}`), '  Redistribution:', ...((d.ripng.redist || []).length ? d.ripng.redist.map((r) => `    Redistributing protocol ${r.src}${r.as ? ' ' + r.as : ''}`) : ['    None']));
    return [...o, ...e];
  },
  // named mode 的寫法：show eigrp address-family ipv4 | ipv6 …
  'show eigrp address-family ipv4 neighbors': (st, d) => eigrpNeighborLines(st, d, longIf, hms),
  'show eigrp address-family ipv4 neighbors detail': (st, d) => eigrpNeighborLines(st, d, longIf, hms, { detail: true }),
  'show eigrp address-family ipv4 topology': (st, d) => eigrpTopoLines(st, d, longIf, false, { hms }),
  'show eigrp address-family ipv4 topology all-links': (st, d) => eigrpTopoLines(st, d, longIf, true, { hms }),
  'show eigrp address-family ipv4 topology active': (st, d) => eigrpTopoLines(st, d, longIf, false, { active: true, hms }),
  'show eigrp address-family ipv4 interfaces': (st, d) => eigrpIfLines(st, d, longIf),
  'show eigrp address-family ipv6 neighbors': (st, d) => eigrpNeighborLines(st, d, longIf, hms, { af: 6 }),
  'show eigrp address-family ipv6 neighbors detail': (st, d) => eigrpNeighborLines(st, d, longIf, hms, { af: 6, detail: true }),
  'show eigrp address-family ipv6 topology': (st, d) => eigrpTopoLines(st, d, longIf, false, { af: 6, hms }),
  'show eigrp address-family ipv6 topology active': (st, d) => eigrpTopoLines(st, d, longIf, false, { af: 6, active: true, hms }),
  'show eigrp address-family ipv6 interfaces': (st, d) => eigrpIfLines(st, d, longIf, { af: 6 }),
  'show ipv6 route': (st, d) => route6Lines(st, d, () => true),
  'show ipv6 route connected': (st, d) => route6Lines(st, d, (r) => r.type === 'C'),
  'show ipv6 route local': (st, d) => route6Lines(st, d, (r) => r.type === 'L'),
  'show ipv6 route static': (st, d) => route6Lines(st, d, (r) => r.type === 'S'),
  'show ipv6 route ospf': (st, d) => route6Lines(st, d, (r) => r.type === 'O'),
  'show ipv6 interface brief': (st, d) => {
    if (!d.ifaces.some((i) => i.rt && i.rt.v6)) return ['% 這台設備沒有 IPv6'];
    return d.ifaces.filter((i) => i.rt && i.rt.v6 && i.bind.t !== 'mgmt').flatMap((i) => {
      const v = i.rt.v6, upDown = i.rt.link ? '[up/up]' : i.shut ? '[administratively down/down]' : '[down/down]';
      return [`${pad(longIf(i.label), 24)}${upDown}`, ...(v.ll == null ? ['    unassigned'] : ['    ' + fmtIp6(v.ll).toUpperCase(), ...v.addrs.map((a) => '    ' + fmtIp6(a.ip).toUpperCase())])];
    });
  },
  'show ipv6 interface': (st, d) => d.ifaces.filter((i) => i.rt && i.rt.v6 && i.rt.v6.ll != null).flatMap((i) => [...ipv6IfLines(st, d, i), '']),
  'show ipv6 ospf': (st, d) => {
    const o = d.rt.ospf6;
    if (!d.ospf6) return ['% 這台設備沒有設定 OSPFv3（ipv6 router ospf 1）'];
    if (!o || o.norid) return ['%OSPFv3-4-NORTRID: Process 1 could not pick a router-id, please configure manually', '（OSPFv3 的 Router ID 還是 32 位元的 IPv4 格式。這台路由器沒有任何 IPv4 位址，選不出來：在 ipv6 router ospf 1 底下設定 router-id）'];
    const areas = o.areas || [];
    return [` OSPFv3 Router with ID (${fmtIp(o.rid)}) (Process ID 1)`, ' Event-log enabled, Maximum number of events: 1000, Mode: cyclic',
      ...(o.pending ? ['（設定了新的 router-id，要 clear ipv6 ospf process 才會換）'] : []),
      ...(o.abr ? [' It is an area border router'] : []), ...(o.asbr ? [' It is an autonomous system boundary router', ' Redistributing External Routes from,', '   default'] : []),
      ' Router is not originating router-LSAs with maximum metric', ' Initial SPF schedule delay 5000 msecs', ' Minimum hold time between two consecutive SPFs 10000 msecs',
      ' Maximum wait time between two consecutive SPFs 10000 msecs', ' Minimum LSA interval 5 secs', ' Minimum LSA arrival 1000 msecs',
      ` Number of areas in this router is ${areas.length}. ${areas.length} normal 0 stub 0 nssa`, ` Reference bandwidth unit is ${+(d.ospf6.refBw || 100)} mbps`,
      ...areas.flatMap((a) => [`    Area ${a === 0 ? 'BACKBONE(0)' : a}`, `        Number of interfaces in this area is ${Object.values(o.ifs).filter((x) => x.area === a).length}`, '        SPF algorithm executed 2 times'])];
  },
  'show ipv6 ospf neighbor': (st, d) => {
    const o = d.rt.ospf6;
    if (!d.ospf6 || !o) return ['% 這台設備沒有在跑 OSPFv3'];
    if (o.norid) return ['%OSPFv3-4-NORTRID: Process 1 could not pick a router-id, please configure manually'];
    const n = d.rt.nbrs6 || [];
    const ST = { full: 'FULL', '2way': '2WAY', exstart: 'EXSTART', forming: 'INIT', dying: 'FULL' };
    const role = (x) => (x.role === 'P2P' || x.role === 'P2MP' ? ' -' : x.role === 'WAITING' ? 'DROTHER' : x.role || 'DROTHER');
    const ifId = (x) => { const od = st.devices[x.dev]; const j = od && od.ifaces.findIndex((y) => y.rt && y.rt.v6 && y.rt.v6.ll === x.ip); return j >= 0 ? j + 1 : 0; };
    const notes = n.filter((x) => x.note).map((x) => `（${(st.devices[x.dev] || {}).name}：${x.note}）`);
    return [`            OSPFv3 Router with ID (${fmtIp(o.rid)}) (Process ID 1)`, '',
      pad('Neighbor ID', 16) + pad('Pri', 6) + pad('State', 16) + pad('Dead Time', 12) + pad('Interface ID', 16) + 'Interface',
      ...n.map((x) => pad(fmtIp(x.rid), 16) + pad(x.prio ?? 1, 6) + pad(`${ST[x.state] || 'INIT'}/${role(x)}`, 16) + pad(deadT(x.state === 'dying' ? x.left : x.dead), 12) + pad(ifId(x), 16) + longIf((d.ifaces.find((i) => i.id === x.iface) || {}).label || '')),
      ...(n.length ? [] : ['（沒有鄰居。OSPFv3 用 link-local 位址互相認識：兩端的全域前綴不一樣也能成為鄰居，但區域與 Hello / Dead 要一致）']), ...notes];
  },
  'show ipv6 ospf interface': (st, d) => ospf6IfLines(st, d, null),
  'show ipv6 ospf interface brief': (st, d) => {
    const o = d.rt.ospf6;
    if (!o || !Object.keys(o.ifs).length) return ['（沒有任何介面啟用 OSPFv3）'];
    const SHORT = { DROTHER: 'DROTH', WAITING: 'WAIT', P2P: 'P2P', P2MP: 'P2MP', LOOP: 'LOOP', PASSIVE: 'DR' };
    return [pad('Interface', 12) + pad('PID', 6) + pad('Area', 16) + pad('Intf ID', 11) + pad('Cost', 6) + pad('State', 6) + 'Nbrs F/C',
      ...d.ifaces.filter((i) => o.ifs[i.id]).map((i) => {
        const f = o.ifs[i.id], nb = (d.rt.nbrs6 || []).filter((x) => x.iface === i.id);
        return pad(i.label.replace('Loopback', 'Lo'), 12) + pad(1, 6) + pad(f.area, 16) + pad(d.ifaces.indexOf(i) + 1, 11) + pad(f.cost, 6) + pad(SHORT[f.state] || f.state, 6) + `${nb.filter((x) => x.state === 'full').length}/${nb.length}`;
      })];
  },
  'show ipv6 dhcp pool': (st, d) => {
    const pools = Object.entries(d.dhcp6Pools || {});
    if (!pools.length) return ['（沒有任何 DHCPv6 位址池）'];
    const binds = dhcp6Bindings(st, d.id);
    return pools.flatMap(([name, pl]) => {
      const used = binds.filter((b) => b.pool === name).length;
      return [`DHCPv6 pool: ${name}`, ...(pl.prefix ? [`  Address allocation prefix: ${pl.prefix.toUpperCase()} valid ${DHCP6_VALID} preferred ${DHCP6_PREF} (${used} in use, 0 conflicts)`] : []),
        ...(pl.dns || []).map((a) => `  DNS server: ${a.toUpperCase()}`), ...(pl.domain ? [`  Domain name: ${pl.domain}`] : []), `  Active clients: ${used}`,
        ...(pl.prefix ? [] : ['（沒有 address prefix：這個位址池只提供 DNS 這些「其他設定」，給 stateless DHCPv6 用）'])];
    });
  },
  'show ipv6 dhcp binding': (st, d) => {
    const b = dhcp6Bindings(st, d.id);
    if (!b.length) return ['（沒有任何 binding。stateful DHCPv6 才會有：RA 要設 M 旗標 (ipv6 nd managed-config-flag)，位址池要有 address prefix）'];
    return b.flatMap((x) => {
      const left = Math.max(0, Math.round(DHCP6_VALID - ((st.clock - x.since) % (DHCP6_PREF / 2)))); // 過了 T1 用戶端會續約
      return [`Client: ${x.client.toUpperCase()}`, `  DUID: ${x.duid.replace(/-/g, '')}`, '  Username : unassigned', '  VRF : default',
        `  IA NA: IA ID 0x${(x.iaid >>> 0).toString(16).toUpperCase().padStart(8, '0')}, T1 ${DHCP6_PREF / 2}, T2 ${DHCP6_PREF * 0.8}`,
        `    Address: ${x.addr.toUpperCase()}`, `            preferred lifetime ${DHCP6_PREF}, valid lifetime ${DHCP6_VALID}`, `            expires in ${left} seconds`];
    });
  },
  'show ipv6 general-prefix': (st, d) => {
    const gp = (d.rt && d.rt.gp) || {};
    const names = [...new Set([...Object.keys(gp), ...d.ifaces.filter((i) => i.gp6).map((i) => i.gp6.name)])];
    if (!names.length) return ['（沒有任何一般前綴：WAN 介面用 ipv6 dhcp client pd <名稱> 向 ISP 要）'];
    return names.flatMap((n) => {
      const p = gp[n], users = d.ifaces.filter((i) => i.gp6 && i.gp6.name === n);
      if (!p || p.prefix == null) return [`IPv6 Prefix ${n}, acquired via DHCP PD`, `  （還沒有拿到前綴${p && p.why ? '：' + p.why : '：沒有任何介面設定 ipv6 dhcp client pd ' + n}）`];
      return [`IPv6 Prefix ${n}, acquired via DHCP PD`, `  ${fmtIp6(p.prefix).toUpperCase()}/${p.bits} Valid lifetime 2591999, preferred lifetime 604799`, ...users.map((i) => `  ${longIf(i.label)} (Address command)`)];
    });
  },
  'show ipv6 dhcp interface': (st, d) => {
    const on = d.ifaces.filter((i) => i.dhcp6 || i.relay6 || i.pd6);
    if (!on.length) return ['（沒有任何介面是 DHCPv6 伺服器、轉送或用戶端）'];
    return on.flatMap((i) => i.pd6 ? (() => {
      const p = ((d.rt && d.rt.gp) || {})[i.pd6];
      const ok = p && p.prefix != null;
      return [`${longIf(i.label)} is in client mode`, `  Prefix State is ${ok ? 'OPEN' : 'SOLICIT'}`, '  Renew will be sent in 3d11h', `  Address State is IDLE`, `  List of known servers:`,
        ...(ok ? [`    Reachable via address: ${fmtIp6(st.devices[p.isp].ifaces.find((x) => x.line && x.line.v6 && parseCidr6(x.line.v6.pd || '') && net6(parseCidr6(x.line.v6.pd).ip, parseCidr6(x.line.v6.pd).bits) === p.prefix).rt.v6.ll).toUpperCase()}`, `    Prefix: ${fmtIp6(p.prefix).toUpperCase()}/${p.bits} preferred lifetime 604800, valid lifetime 2592000`] : ['    （沒有收到任何 DHCPv6 Advertise）']),
        `  Prefix name: ${i.pd6}`, '  Rapid-Commit: disabled'];
    })() : i.dhcp6
      ? [`${longIf(i.label)} is in server mode`, `  Using pool: ${i.dhcp6}`, '  Preference value: 0', '  Hint from client: ignored', '  Rapid-Commit: disabled']
      : [`${longIf(i.label)} is in relay mode`, '  Relay destinations:', `    ${i.relay6.toUpperCase()}`]);
  },
  'show ipv6 access-list': (st, d) => acl6ShowLines(d),
  'show vlan brief': (st, d) => {
    if (!isSw(d)) return ['% 這個指令只適用於交換器'];
    const o = [pad('VLAN', 6) + pad('Name', 18) + pad('Status', 10) + 'Ports', '---- ' + '-'.repeat(17) + ' --------- ' + '-'.repeat(30)];
    for (const v of d.sw.vlans.slice().sort((a, b) => a.id - b.id)) {
      const ports = d.ports.filter((p) => { const pc = d.sw.ports[p.id]; return pc.mode !== 'routed' && !isTrunk(d, p.id) && (pc.vlan === v.id || pc.voice === v.id); }).map((p) => p.label);
      o.push(pad(v.id, 6) + pad(v.name.slice(0, 16), 18) + pad('active', 10) + ports.slice(0, 6).join(', ') + (ports.length > 6 ? ', ...' : ''));
    }
    return o;
  },
  'show environment power': (st, d) => envPowerLines(st, d),
  'show environment': (st, d) => envPowerLines(st, d),
  'show zone security': (st, d) => {
    if (d.kind !== 'router') return ['% 這個指令只適用於路由器'];
    const z = d.zbf || { zones: {} };
    const o = ['zone self', '  Description: System defined zone', ''];
    for (const [n, x] of Object.entries(z.zones)) {
      const mem = d.ifaces.filter((i) => i.zone === n);
      o.push(`zone ${n}`, ...(x.desc ? [`  Description: ${x.desc}`] : []), ...(mem.length ? ['  Member Interfaces:', ...mem.map((i) => `    ${longIf(i.label)}`)] : []), '');
    }
    return o;
  },
  'show zone-pair security': (st, d) => {
    if (d.kind !== 'router') return ['% 這個指令只適用於路由器'];
    const pairs = Object.entries((d.zbf && d.zbf.pairs) || {});
    if (!pairs.length) return ['（沒有任何 zone-pair：不同 zone 之間全部拒絕）'];
    return pairs.flatMap(([n, p], k) => [`Zone-pair name ${n} ${k + 1}`, `    Source-Zone ${p.src}  Destination-Zone ${p.dst} `, `    service-policy ${p.policy || 'not present'}`]);
  },
  'show policy-map type inspect zone-pair sessions': (st, d) => zbfSessions(st, d),
  'show policy-map type inspect zone-pair': (st, d) => zbfSessions(st, d, true),
  // MACsec 與 TrustSec
  'show macsec summary': (st, d) => (isSw(d) ? macsecSummaryLines(st, d) : ['% 這個指令只適用於交換器']),
  'show mka sessions': (st, d) => (isSw(d) ? mkaSessionLines(st, d) : ['% 這個指令只適用於交換器']),
  'show cts role-based sgt-map all': (st, d) => sgtMapLines(d),
  'show cts role-based permissions': (st, d) => permLines(d),
  'show cts role-based counters': (st, d) => counterLines(st, d),
  'show vtp status': (st, d) => {
    if (!isSw(d)) return ['% 這個指令只適用於交換器'];
    if (!vtpCapable(d)) return ['% 這台交換器沒有 VTP'];
    const mac = (d.ifaces[0] && d.ifaces[0].rt && d.ifaces[0].rt.mac) || '00:00:00:00:00:00';
    return vtpStatusLines(st, d, mac.replace(/:/g, '').replace(/(.{4})(?!$)/g, '$1.'));
  },
  'show vtp password': (st, d) => {
    if (!isSw(d) || !vtpCapable(d)) return ['% 這台交換器沒有 VTP'];
    const p = vtpOf(d).pass;
    return [p ? `VTP Password: ${p}` : 'The VTP password is not configured.'];
  },
  'show interfaces trunk': (st, d) => {
    if (!isSw(d)) return ['% 這個指令只適用於交換器'];
    // 綁成功的 EtherChannel 是一個埠：只列 Po，不列成員
    const tr = d.ports.filter((p) => isTrunk(d, p.id) && !stpMember(d, p.id)).map((p) => ({ id: p.id, label: stpPortName(d, p.id) }));
    if (!tr.length) return ['沒有任何 Trunk 埠（dynamic auto 的埠要對面主動要求才會變成 Trunk）'];
    const mode = (pc) => (pc.mode === 'trunk' ? 'on' : pc.mode.replace('dynamic-', ''));
    const o = [pad('Port', 14) + pad('Mode', 13) + pad('Encapsulation', 15) + pad('Status', 12) + 'Native vlan'];
    for (const p of tr) o.push(pad(p.label, 14) + pad(mode(d.sw.ports[p.id]), 13) + pad('802.1q', 15) + pad('trunking', 12) + d.sw.ports[p.id].native);
    const allowed = (pc) => (pc.allowed === 'all' || !pc.allowed ? '1-4094' : pc.allowed);
    const active = (pc) => d.sw.vlans.map((v) => v.id).filter((v) => pc.allowed === 'all' || !pc.allowed || String(pc.allowed).split(',').some((r) => { const [a, b] = r.split('-').map(Number); return b ? v >= a && v <= b : v === a; })).sort((a, b) => a - b);
    o.push('', pad('Port', 14) + 'Vlans allowed on trunk');
    for (const p of tr) o.push(pad(p.label, 14) + allowed(d.sw.ports[p.id]));
    o.push('', pad('Port', 14) + 'Vlans allowed and active in management domain');
    for (const p of tr) o.push(pad(p.label, 14) + (active(d.sw.ports[p.id]).join(',') || 'none'));
    o.push('', pad('Port', 14) + 'Vlans in spanning tree forwarding state and not pruned');
    const pruned = (pid, v) => !!(d.rt.vtp && d.rt.vtp.pruned && d.rt.vtp.pruned.has(pid + '|' + v));
    for (const p of tr) o.push(pad(p.label, 14) + (active(d.sw.ports[p.id]).filter((v) => !(d.rt.stp && d.rt.stp.blocked.has(p.id + '|' + v)) && !pruned(p.id, v)).join(',') || 'none'));
    return o;
  },
  'show mac address-table': (st, d) => {
    if (!isSw(d)) return ['% 這個指令只適用於交換器'];
    const rows = macRows(st, d);
    const o = ['          Mac Address Table', '-------------------------------------------', '', pad('Vlan', 8) + pad('Mac Address', 18) + pad('Type', 12) + 'Ports', pad('----', 8) + pad('-----------', 18) + pad('--------', 12) + '-----'];
    for (const r of rows) o.push(pad(String(r.vlan).padStart(4), 8) + pad(dotMac(r.mac), 18) + pad(r.type, 12) + r.label);
    const bg = rows.bogus;
    if (bg) {
      for (const m of bg.sample) o.push(pad(String(bg.vlan).padStart(4), 8) + pad(dotMac(m), 18) + pad('DYNAMIC', 12) + bg.label);
      o.push(`（… 另外還有 ${(bg.n - bg.sample.length).toLocaleString('en')} 筆，全部學在 ${bg.label}：來源 MAC 都是亂造的，有人在跑 MAC flooding 的工具（macof）。表的容量 ${camSize(d).toLocaleString('en')} 筆已經滿了，新的 MAC 學不進來，目的地不在表裡的訊框只能往整個 VLAN 泛洪）`);
    }
    o.push(`Total Mac Addresses for this criterion: ${rows.length + (bg ? bg.n : 0)}`);
    if (!rows.length && !bg) o.push(`（表是空的。交換器要收到訊框才會學到來源 MAC：讓電腦 ping 一下，項目就會出現；${macAgeOf(d)} 秒沒有再看到就會過期）`);
    return o;
  },
  'show mac address-table count': (st, d) => {
    if (!isSw(d)) return ['% 這個指令只適用於交換器'];
    const rows = macRows(st, d), bg = rows.bogus, by = {};
    for (const r of rows) { const b = (by[r.vlan] ||= { dyn: 0, st: 0 }); if (r.type === 'STATIC') b.st++; else b.dyn++; }
    if (bg) (by[bg.vlan] ||= { dyn: 0, st: 0 }).dyn += bg.n;
    const total = rows.length + (bg ? bg.n : 0), o = [];
    for (const v of Object.keys(by).sort((a, b) => a - b)) o.push(`Mac Entries for Vlan ${v}:`, '---------------------------', `Dynamic Address Count  : ${by[v].dyn}`, `Static  Address Count  : ${by[v].st}`, `Total Mac Addresses    : ${by[v].dyn + by[v].st}`, '');
    o.push(`Total Mac Address Space Available: ${Math.max(0, camSize(d) - total)}`);
    if (bg) o.push('', `（表滿了：${bg.label} 後面的設備送出大量來源 MAC 都不一樣的訊框。Port Security 限制那個埠最多幾個 MAC 就擋得住；亂造的項目要等 ${macAgeOf(d)} 秒老化，或 clear mac address-table dynamic）`);
    return o;
  },
  'show mac address-table static': (st, d) => {
    if (!isSw(d)) return ['% 這個指令只適用於交換器'];
    const rows = macRows(st, d).filter((r) => r.type === 'STATIC');
    return ['          Mac Address Table', '-------------------------------------------', '', pad('Vlan', 8) + pad('Mac Address', 18) + pad('Type', 12) + 'Ports', pad('----', 8) + pad('-----------', 18) + pad('--------', 12) + '-----',
      ...rows.map((r) => pad(String(r.vlan).padStart(4), 8) + pad(dotMac(r.mac), 18) + pad(r.type, 12) + r.label), `Total Mac Addresses for this criterion: ${rows.length}`];
  },
  'show storm-control': (st, d) => stormLines(st, d, null),
  'show storm-control broadcast': (st, d) => stormLines(st, d, null),
  'show vlan private-vlan': (st, d) => {
    if (!isSw(d)) return ['% 這個指令只適用於交換器'];
    const pri = d.sw.vlans.filter((v) => v.pvlan === 'primary'), o = [pad('Primary', 8) + pad('Secondary', 10) + pad('Type', 18) + 'Ports', pad('-------', 8) + pad('---------', 10) + pad('-----------------', 18) + '------------------------------------------'];
    for (const p of pri) {
      const promisc = d.ports.filter((x) => d.sw.ports[x.id].mode === 'pvlan-promisc' && +(d.sw.ports[x.id].pvMap || {}).primary === p.id).map((x) => x.label);
      for (const sid of p.assoc || []) {
        const sv = d.sw.vlans.find((v) => v.id === sid);
        const hosts = d.ports.filter((x) => d.sw.ports[x.id].mode === 'pvlan-host' && +(d.sw.ports[x.id].pvHost || {}).secondary === sid).map((x) => x.label);
        const ord = (l) => d.ports.findIndex((x) => x.label === l);
        o.push(pad(p.id, 8) + pad(sid, 10) + pad(sv ? sv.pvlan || 'non-operational' : 'non-operational', 18) + [...promisc, ...hosts].sort((a, b) => ord(a) - ord(b)).join(', '));
      }
      if (!(p.assoc || []).length) o.push(pad(p.id, 8) + pad('', 10) + pad('', 18) + promisc.join(', '));
    }
    const lone = d.sw.vlans.filter((v) => v.pvlan && v.pvlan !== 'primary' && !pri.some((p) => (p.assoc || []).includes(v.id)));
    for (const v of lone) o.push(pad('none', 8) + pad(v.id, 10) + pad(v.pvlan, 18) + '（還沒有和任何 primary VLAN 關聯：primary 底下要 private-vlan association）');
    return pri.length || lone.length ? o : ['（沒有設定任何 Private VLAN）'];
  },
  'show ipv6 nd raguard policy': (st, d) => {
    if (!isSw(d)) return ['% 這個指令只適用於交換器'];
    const all = Object.entries(d.sw.raPolicies || {});
    // 介面上只寫 ipv6 nd raguard（沒有指定政策）：套用預設的政策 default（device-role host）
    if (Object.values(d.sw.ports).some((x) => x.raGuard === true)) all.unshift([true, { role: 'host' }]);
    if (!all.length) return ['（沒有任何 RA Guard 政策）'];
    return all.flatMap(([k, p]) => { const n = k === true ? 'default' : k; return [`RA guard policy ${n} configuration:`, `  device-role ${p.role || 'host'}`, ...(p.trusted ? ['  trusted-port'] : []), 'Policy ' + n + ' is applied on the following targets:', pad('Target', 18) + pad('Type', 6) + pad('Policy', 16) + pad('Feature', 12) + 'Target range',
      ...d.ports.filter((x) => d.sw.ports[x.id].raGuard === k).map((x) => pad(x.label, 18) + pad('PORT', 6) + pad(n, 16) + pad('RA guard', 12) + 'vlan all'), '']; });
  },
  'show mac address-table aging-time': (st, d) => (isSw(d) ? [`Global Aging Time:  ${macAgeOf(d)}`] : ['% 這個指令只適用於交換器']),
  'show spanning-tree mst configuration': (st, d) => {
    if (!isSw(d)) return ['% 這個指令只適用於交換器'];
    const m = mstOf(d), map = m.map || {};
    const used = Object.values(map).flat();
    const rest = vlanText([...Array(4094).keys()].map((k) => k + 1).filter((v) => !used.includes(v)));
    return [`Name      [${m.name || ''}]`, `Revision  ${+m.rev || 0}     Instances configured ${Object.keys(map).length + 1}`, '', 'Instance  Vlans mapped', '--------  ---------------------------------------------------------------------',
      `0         ${rest}`, ...Object.entries(map).map(([i, l]) => `${String(i).padEnd(10)}${vlanText(l)}`), '-------------------------------------------------------------------------------',
      ...(isMst(d) ? [] : ['（這台的 spanning-tree mode 不是 mst：區域設定不會生效）']), ...(d.rt.stp && d.rt.stp.region === 'boundary' ? ['（和其他交換器的區域設定不一樣（名稱、revision 或 VLAN 對應）：在這個模擬裡各 instance 的優先權不生效，全部照 instance 0）'] : [])];
  },
  'show spanning-tree mst': (st, d) => {
    if (!isSw(d) || !d.rt.stp) return ['% 這個指令只適用於交換器'];
    if (!isMst(d)) return ['% 這台的 spanning-tree mode 不是 mst'];
    const m = mstOf(d), s = d.rt.stp, o = [];
    for (const i of [0, ...Object.keys(m.map || {}).map(Number)]) {
      const vl = i === 0 ? null : (m.map || {})[i];
      const v = vl ? vl[0] : 1, root = st.devices[s.root[v] || d.id];
      o.push(`##### MST${i}    vlans mapped:   ${vl ? vlanText(vl) : '（其他所有 VLAN）'}`, `Bridge        address ${s.mac}  priority      ${(s.vp || {})[v] ?? stpPrio(d, v, s.region === 'same')} (${(s.vp || {})[v] ?? stpPrio(d, v, s.region === 'same')} sysid ${i})`,
        root === d ? 'Root          this switch for ' + (i === 0 ? 'the CIST' : `MST${i}`) : `Root          address ${root.rt.stp.mac}  priority      ${(root.rt.stp.vp || {})[v] ?? root.rt.stp.prio}`, '');
    }
    if (s.region === 'boundary') o.push('（和其他交換器不在同一個 MST 區域：各 instance 的根橋沒有照設定分開）');
    return o;
  },
  'show spanning-tree': (st, d) => {
    const s = d.rt.stp;
    if (!isSw(d) || !s) return ['% 這個指令只適用於交換器'];
    if (!s.on) return ['No spanning tree instance exists.（STP 已關閉）'];
    const o = [];
    const vl = Object.keys(s.root).length ? Object.keys(s.root) : ['1'];
    for (const v of vl) {
      const root = st.devices[s.root[v] || d.id];
      // 計時器：Root ID 那一段是根橋的值（整棵樹實際在用的），Bridge ID 那一段是這台自己設定的（當上根橋才有用）
      const rp = Object.keys(s.roles).find((p) => s.roles[p][v] === 'root');
      o.push(`VLAN${String(v).padStart(4, '0')}`, `  Spanning tree enabled protocol ${s.region ? 'mstp' : s.mode === 'pvst' ? 'ieee' : 'rstp'}`,
        `  Root ID    Priority    ${((root.rt.stp.vp || {})[v] ?? root.rt.stp.prio) + (s.region ? 0 : +v)}`, `             Address     ${dotMac(root.rt.stp.mac)}`,
        ...(root === d ? ['             This bridge is the root'] : rp ? [`             Cost        ${stpRootCost(st, d, v)}`, `             Port        ${stpPortNo(d, rp)} (${longIf(stpPortName(d, rp))})`] : []),
        stpTimeLine(stpTimersCfg(root, +v)), '',
        `  Bridge ID  Priority    ${((s.vp || {})[v] ?? s.prio) + (s.region ? 0 : +v)}  (priority ${(s.vp || {})[v] ?? s.prio} sys-id-ext ${s.region ? 0 : v})`, `             Address     ${dotMac(s.mac)}`,
        stpTimeLine(stpTimersCfg(d, +v)), `             Aging Time  ${macAgeOf(d)} sec`, ...(uplinkFast(d) ? ['  Uplinkfast enabled'] : []), '', pad('Interface', 16) + pad('Role', 6) + pad('Sts', 5) + 'Type');
      for (const [pid, roles] of Object.entries(s.roles)) {
        const r = roles[v];
        if (!r) continue;
        // loop-inconsistent：收不到 BPDU、本來要變成 Designated，被 Loop Guard 擋下
        // 傳統的 STP 還在等原本記著的 BPDU 過期 (max age)：這個埠還以為自己是備援
        const tr = s.trans[pid + '|' + v], waiting = tr && tr.phase === 'age';
        const legacy = s.mode !== 'pvst' && (s.nb[pid] || []).some((id) => st.devices[id] && st.devices[id].rt.stp && st.devices[id].rt.stp.mode === 'pvst');
        o.push(pad(stpPortName(d, pid), 16) + pad(waiting ? 'Altn' : { root: 'Root', desg: 'Desg', altn: 'Altn', back: 'Back', loopinc: 'Desg' }[r], 6) + pad(r === 'altn' || r === 'back' ? 'BLK' : r === 'loopinc' ? 'BKN*' : stpState(d, pid, v), 5)
          + (r === 'loopinc' ? 'P2p *LOOP_Inc' : legacy ? 'P2p Peer(STP)' : 'P2p'));
      }
      // 接終端設備的埠：一律是 Designated；還沒走完 listening / learning 的會顯示 LSN / LRN
      for (const p of d.ports) {
        const pc = d.sw.ports[p.id];
        if (!st.rt.links[d.id + ':' + p.id] || pc.mode === 'routed' || (s.roles[p.id] && s.roles[p.id][v]) || stpMember(d, p.id)) continue;
        if (!isTrunk(d, p.id) && pc.vlan !== +v && pc.voice !== +v) continue;
        o.push(pad(stpPortName(d, p.id), 16) + pad('Desg', 6) + pad(stpState(d, p.id), 5) + (portfastOn(d, pc, p.id) ? 'P2p Edge' : 'P2p'));
      }
      // Root Guard 擋下的埠
      for (const p of d.ports) if (d.rt.err[p.id] === 'root' && stpVlans(d, p.id).includes(+v)) o.push(pad(p.label, 16) + pad('Desg', 6) + pad('BKN*', 5) + 'P2p *ROOT_Inc');
      o.push('');
    }
    return o;
  },
  // 每個 VLAN 的根橋：Bridge ID、到根橋的成本、根橋的計時器（整棵樹實際在用的）、這台的 Root Port
  'show spanning-tree root': (st, d) => {
    const s = d.rt.stp;
    if (!isSw(d) || !s) return ['% 這個指令只適用於交換器'];
    if (!s.on) return ['No spanning tree instance exists.（STP 已關閉）'];
    const o = ['', '                                        Root    Hello Max Fwd', 'Vlan                   Root ID          Cost    Time  Age Dly  Root Port', '---------------- -------------------- --------- ----- --- ---  ------------'];
    for (const v of Object.keys(s.root).length ? Object.keys(s.root) : ['1']) {
      const root = st.devices[s.root[v] || d.id], t = stpTimersCfg(root, +v), rp = Object.keys(s.roles).find((p) => s.roles[p][v] === 'root');
      o.push(pad('VLAN' + String(v).padStart(4, '0'), 17) + String(((root.rt.stp.vp || {})[v] ?? root.rt.stp.prio) + (s.region ? 0 : +v)).padStart(5) + ' ' + dotMac(root.rt.stp.mac)
        + String(root === d ? 0 : stpRootCost(st, d, v)).padStart(10) + String(t.hello).padStart(5) + String(t.age).padStart(5) + String(t.fwd).padStart(4) + '  ' + (rp ? stpPortName(d, rp) : ''));
    }
    return o;
  },
  // 每個 VLAN 這台自己的 Bridge ID 與設定的計時器（當上根橋才有用）
  'show spanning-tree bridge': (st, d) => {
    const s = d.rt.stp;
    if (!isSw(d) || !s) return ['% 這個指令只適用於交換器'];
    if (!s.on) return ['No spanning tree instance exists.（STP 已關閉）'];
    const o = ['', '                                                   Hello  Max  Fwd', 'Vlan                         Bridge ID              Time  Age  Dly  Protocol', '---------------- --------------------------------- -----  ---  ---  --------'];
    for (const v of Object.keys(s.root).length ? Object.keys(s.root) : ['1']) {
      const p = (s.vp || {})[v] ?? s.prio, ext = s.region ? 0 : +v, t = stpTimersCfg(d, +v);
      o.push(pad('VLAN' + String(v).padStart(4, '0'), 17) + pad(`${String(p + ext).padStart(5)} (${String(p).padStart(5)},${String(ext).padStart(4)}) ${dotMac(s.mac)}`, 34) + String(t.hello).padStart(5) + String(t.age).padStart(6) + String(t.fwd).padStart(5) + '  ' + (s.region ? 'mstp' : s.mode === 'pvst' ? 'ieee' : 'rstp'));
    }
    return o;
  },
  // UplinkFast：Root Port 那條線斷掉時，備援的上行埠不用等 listening / learning。只有傳統的 PVST+ 用得到
  'show spanning-tree uplinkfast': (st, d) => {
    const s = d.rt.stp;
    if (!isSw(d) || !s) return ['% 這個指令只適用於交換器'];
    if (!(d.sw.stp || {}).uplinkfast) return ['UplinkFast is disabled'];
    const o = [uplinkFast(d) ? 'UplinkFast is enabled' : `UplinkFast is enabled but inactive in ${s.mode} mode`, '', 'Station update rate set to 150 packets/sec.', '', 'UplinkFast statistics', '-----------------------',
      `Number of transitions via uplinkFast (all VLANs)            : ${((st.dyn.stpFast || {})[d.id] || {}).ulf || 0}`, 'Number of proxy multicast addresses transmitted (all VLANs) : 0', '',
      pad('Name', 21) + 'Interface List', '-------------------- ------------------------------------'];
    for (const v of Object.keys(s.root)) {
      const up = Object.keys(s.roles).filter((p) => ['root', 'altn'].includes(s.roles[p][v])).sort((a, b) => (s.roles[a][v] === 'root' ? -1 : 0) - (s.roles[b][v] === 'root' ? -1 : 0));
      o.push(pad('VLAN' + String(v).padStart(4, '0'), 21) + up.map((p) => p + (s.roles[p][v] === 'root' && stpState(d, p, v) === 'FWD' ? '(fwd)' : '')).join(', '));
    }
    return o;
  },
  // BackboneFast：別的地方斷線（收到比較差的 BPDU）時，用 RLQ 問根橋還在不在，不用等 max age。每一台都要開
  'show spanning-tree backbonefast': (st, d) => {
    const s = d.rt.stp;
    if (!isSw(d) || !s) return ['% 這個指令只適用於交換器'];
    if (!(d.sw.stp || {}).backbonefast) return ['BackboneFast is disabled'];
    const n = ((st.dyn.stpFast || {})[d.id] || {}).bbf || 0;
    return [backboneFast(d) ? 'BackboneFast is enabled' : `BackboneFast is enabled but inactive in ${s.mode} mode`, '', 'BackboneFast statistics', '-----------------------',
      `Number of transition via backboneFast (all VLANs)           : ${n}`, `Number of inferior BPDUs received (all VLANs)               : ${n}`, 'Number of RLQ request PDUs received (all VLANs)             : 0',
      `Number of RLQ response PDUs received (all VLANs)            : ${n}`, `Number of RLQ request PDUs sent (all VLANs)                 : ${n}`, 'Number of RLQ response PDUs sent (all VLANs)                : 0'];
  },
  'show spanning-tree detail': (st, d) => (!isSw(d) || !d.rt.stp ? ['% 這個指令只適用於交換器'] : !d.rt.stp.on ? ['No spanning tree instance exists.（STP 已關閉）'] : stpDetailLines(st, d)),
  'show udld': (st, d) => udldLines(st, d, false),
  'show udld neighbors': (st, d) => udldLines(st, d, true),
  'show spanning-tree inconsistentports': (st, d) => {
    if (!isSw(d) || !d.rt.stp) return ['% 這個指令只適用於交換器'];
    const rows = [], lab = (pid) => longIf((d.ports.find((p) => p.id === pid) || {}).label || pid);
    for (const [pid, vl] of Object.entries(d.rt.stp.loopinc || {})) for (const v of vl) rows.push([v, lab(pid), 'Loop Inconsistent']);
    for (const p of d.ports) if (d.rt.err[p.id] === 'root') for (const v of stpVlans(d, p.id)) rows.push([v, lab(p.id), 'Root Inconsistent']);
    rows.sort((a, b) => a[0] - b[0]);
    return [pad('Name', 21) + pad('Interface', 25) + 'Inconsistency', '-------------------- ------------------------ ------------------',
      ...rows.map(([v, i, w]) => pad('VLAN' + String(v).padStart(4, '0'), 21) + pad(i, 25) + w), '', `Number of inconsistent ports (segments) in the system : ${rows.length}`];
  },
  'show spanning-tree summary': (st, d) => {
    const s = d.rt.stp;
    if (!isSw(d) || !s) return ['% 這個指令只適用於交換器'];
    if (!s.on) return ['No spanning tree instance exists.（STP 已關閉）'];
    const c = d.sw.stp || {}, en = (x) => (x ? 'enabled' : 'disabled');
    const vl = Object.keys(s.root).length ? Object.keys(s.root).map(Number) : [1];
    const mine = vl.filter((v) => s.root[v] === d.id);
    const o = [`Switch is in ${s.mode} mode`, `Root bridge for: ${mine.length ? mine.map((v) => 'VLAN' + String(v).padStart(4, '0')).join(', ') : 'none'}`,
      'Extended system ID                      is enabled', `Portfast Default                        is ${en(c.portfastDefault)}`, `Portfast Edge BPDU Guard Default        is ${en(c.bpduguardDefault)}`,
      `Portfast Edge BPDU Filter Default       is ${en(c.bpdufilterDefault)}`, `Loopguard Default                       is ${en(c.loopguardDefault)}`, 'EtherChannel misconfig guard            is enabled',
      'Configured Pathcost method used is short', `UplinkFast                              is ${c.uplinkfast ? (s.mode === 'pvst' ? 'enabled' : `enabled but inactive in ${s.mode} mode`) : 'disabled'}`,
      `BackboneFast                            is ${c.backbonefast ? (s.mode === 'pvst' ? 'enabled' : `enabled but inactive in ${s.mode} mode`) : 'disabled'}`, '',
      pad('Name', 23) + 'Blocking Listening Learning Forwarding STP Active', '---------------------- -------- --------- -------- ---------- ----------'];
    const tot = [0, 0, 0, 0];
    for (const v of vl) {
      const n = [0, 0, 0, 0];
      for (const p of d.ports) {
        if (!st.rt.links[d.id + ':' + p.id] && d.rt.err[p.id] !== 'root') continue;
        if (d.sw.ports[p.id].mode === 'routed' || !stpVlans(d, p.id).includes(v) || stpMember(d, p.id)) continue;
        const tr = s.trans[p.id + '|' + v], blk = d.rt.err[p.id] === 'root' || (s.blocked.has(p.id + '|' + v) && !tr), w = stpState(d, p.id, v);
        n[blk || w === 'BLK' ? 0 : w === 'LSN' ? 1 : w === 'LRN' ? 2 : 3]++;
      }
      n.forEach((x, k) => { tot[k] += x; });
      o.push(pad('VLAN' + String(v).padStart(4, '0'), 22) + n.map((x, k) => String(x).padStart([9, 10, 9, 11][k])).join('') + String(n.reduce((a, b) => a + b, 0)).padStart(11));
    }
    o.push('---------------------- -------- --------- -------- ---------- ----------', pad(`${vl.length} vlan${vl.length > 1 ? 's' : ''}`, 22) + tot.map((x, k) => String(x).padStart([9, 10, 9, 11][k])).join('') + String(tot.reduce((a, b) => a + b, 0)).padStart(11));
    const lg = d.ports.filter((p) => isBridgePort(d, p.id) && loopGuardOn(d, p.id) && st.rt.links[d.id + ':' + p.id]).map((p) => p.label);
    if (lg.length) o.push('', `（Loop Guard 開著的埠：${lg.join('、')}）`);
    return o;
  },
  'show etherchannel summary': (st, d) => {
    const e = Object.entries(d.rt.lag || {});
    if (!e.length) return ['沒有設定任何 Port-channel'];
    const by = {}, proto = {};
    for (const [pid, l] of e) proto[l.id] ??= ((d.sw && d.sw.ports[pid]) || {}).lagMode === 'on' ? (isNexus(d) ? 'NONE' : '-') : 'LACP';
    for (const [pid, l] of e) (by[l.id] ||= []).push(`${pid}(${l.state === 'bundled' ? 'P' : l.state === 'suspended' ? 's' : 'D'})`);
    return ['Flags:  P - bundled in port-channel   s - suspended   D - down', '', pad('Group', 7) + pad('Port-channel', 14) + pad('Protocol', 10) + 'Ports',
      ...Object.entries(by).map(([id, ps]) => pad(id, 7) + pad(`Po${id}(S${ps.some((x) => x.endsWith('(P)')) ? 'U' : 'D'})`, 14) + pad(proto[id], 10) + ps.join(' ')),
      ...e.filter(([, l]) => l.state === 'suspended').map(([pid, l]) => `（${l.why.startsWith(pid) ? '' : pid + ' 被停用：'}${l.why}）`)];
  },
  'show port-security': (st, d) => {
    if (!isSw(d)) return ['% 這個指令只適用於交換器'];
    const ps = d.ports.filter((p) => d.sw.ports[p.id].ps && d.sw.ports[p.id].ps.on);
    if (!ps.length) return ['沒有任何連接埠啟用 Port Security'];
    const ACT = { shutdown: 'Shutdown', restrict: 'Restrict', protect: 'Protect' };
    return [pad('Secure Port', 12) + pad('MaxSecureAddr', 15) + pad('CurrentAddr', 13) + pad('SecurityViolation', 19) + 'Security Action', pad('', 12) + pad('(Count)', 15) + pad('(Count)', 13) + '(Count)',
      '---------------------------------------------------------------------------',
      ...ps.map((p) => {
        const c = d.sw.ports[p.id].ps, r = (d.rt.psec || {})[p.id], rec = (st.dyn.psec || {})[d.id + ':' + p.id] || { viol: 0 };
        const cur = r ? r.allowed.size : psConfigured(c).length;
        return pad(p.label, 12) + pad(psMax(c), 15) + pad(cur, 13) + pad(rec.viol || 0, 19) + ACT[psMode(c)] + (d.rt.err[p.id] === true ? '   (err-disabled)' : '');
      }), '---------------------------------------------------------------------------',
      `Total Addresses in System (excluding one mac per port)     : ${Math.max(0, ps.reduce((n, p) => n + ((d.rt.psec || {})[p.id] ? d.rt.psec[p.id].allowed.size : 0), 0) - ps.length)}`,
      `Max Addresses limit in System (excluding one mac per port) : ${camSize(d) >= 8192 ? 4096 : 1024}`];
  },
  'show crypto isakmp sa': (st, d) => {
    const o = ['IPv4 Crypto ISAKMP SA', pad('dst', 16) + pad('src', 16) + pad('state', 15) + pad('conn-id', 8) + 'status'];
    cryptoTunnels(d).filter(({ t }) => ikeVer(d, t.cfg) === 1).forEach(({ t }, n) => {
      const sa = saInfo(st, d.id, t.name);
      if (sa) o.push(pad(fmtIp(t.peerIp), 16) + pad(fmtIp(t.localIp), 16) + pad('QM_IDLE', 15) + pad(1001 + n, 8) + 'ACTIVE' + (t.stale ? '   （對端已經沒有回應，這筆 SA 還沒過期）' : ''));
      else if (t.nego) o.push(pad(fmtIp(t.peerIp), 16) + pad(fmtIp(t.localIp), 16) + pad('MM_KEY_EXCH', 15) + pad(0, 8) + 'ACTIVE');
    });
    const v1 = cryptoTunnels(d).filter(({ t }) => ikeVer(d, t.cfg) === 1);
    if (o.length === 2) o.push('', '（沒有任何 IKEv1 的 SA' + (v1.length ? '：' + v1.map(({ t }) => `${t.name} — ${t.why || '尚未建立'}`).join('；') : '') + (cryptoTunnels(d).length > v1.length ? '。IKEv2 的通道請用 show crypto ikev2 sa' : '') + '）');
    return o;
  },
  'show crypto ikev2 sa': (st, d) => {
    const list = cryptoTunnels(d).filter(({ t }) => ikeVer(d, t.cfg) === 2);
    const o = [' IPv4 Crypto IKEv2  SA ', '', pad('Tunnel-id', 10) + pad('Local', 22) + pad('Remote', 22) + pad('fvrf/ivrf', 21) + 'Status'];
    list.forEach(({ t }, n) => {
      const sa = saInfo(st, d.id, t.name);
      if (!sa && !t.nego) return;
      o.push(pad(n + 1, 10) + pad(`${fmtIp(t.localIp)}/500`, 22) + pad(`${fmtIp(t.peerIp)}/500`, 22) + pad('none/none', 21) + (sa ? 'READY' : 'IN-NEG'));
      if (sa) o.push(`      Encr: AES-CBC, keysize: ${(t.cfg.enc || 'aes128') === 'aes256' ? 256 : 128}, PRF: ${(t.cfg.hash || 'sha1').toUpperCase()}, Hash: ${(t.cfg.hash || 'sha1').toUpperCase()}96, DH Grp:${t.cfg.dh || 2}, Auth sign: PSK, Auth verify: PSK`,
        `      Life/Active Time: ${sa.life1}/${sa.life1 - sa.left1} sec`, ...(t.pfsBad ? [`      （注意：${t.pfsBad}。第一次重新協商 CHILD_SA 時會失敗，還有 ${Math.max(0, Math.ceil(t.rekeyFail - st.clock))} 秒）`] : []));
    });
    if (o.length === 3) o.push('', '（沒有任何 IKEv2 SA' + (list.length ? '：' + list.map(({ t }) => `${t.name} — ${t.why || '尚未建立'}`).join('；') : '：crypto map 要 set ikev2-profile 才會用 IKEv2') + '）');
    return o;
  },
  'show ip cache flow': (st, d) => cacheFlowLines(st, d),
  'show flow exporter': (st, d) => flowExporterLines(st, d),
  'show ip flow export': (st, d) => flowExporterLines(st, d),
  'show bfd neighbors': (st, d) => bfdLines(st, d, false),
  'show bfd neighbors details': (st, d) => bfdLines(st, d, true),
  'show dmvpn': (st, d) => dmvpnLines(st, d),
  'show dmvpn detail': (st, d) => dmvpnLines(st, d),
  'show ip nhrp': (st, d) => nhrpLines(st, d, false),
  'show ip nhrp brief': (st, d) => nhrpLines(st, d, true),
  'show ip nhrp nhs': (st, d) => nhsLines(st, d),
  'show ip nhrp nhs detail': (st, d) => nhsLines(st, d),
  'show crypto ipsec profile': (st, d) => ipsecProfileLines(st, d),
  'show crypto ipsec transform-set': (st, d) => transformSetLines(st, d),
  'show crypto session': (st, d) => cryptoSessionLines(st, d),
  'show crypto session detail': (st, d) => cryptoSessionLines(st, d),
  'show crypto ikev2 profile': (st, d) => {
    const profs = Object.entries((d.ikev2 || {}).profs || {});
    if (!profs.length) return ['（沒有任何 IKEv2 profile）'];
    return profs.flatMap(([n, x]) => [`IKEv2 profile: ${n}`, ' Ref Count: ' + (d.vpns || []).filter((t) => t.ikev2 === n).length, ' Match criteria:', '  Fvrf: global', '  Local address/interface: none', '  Identities:', `   address ${x.remote || '(none)'} 255.255.255.255`,
      ' Local identity: none', ' Remote identity: none', ' Local authentication method: pre-share', ' Remote authentication method(s): pre-share', ` Keyring: ${x.keyring || '(none)'}`, ` Lifetime: ${+x.life || 86400} seconds`, '']);
  },
  'show crypto ipsec sa': (st, d) => {
    const list = cryptoTunnels(d);
    if (!list.length) return ['No SAs found'];
    const o = [];
    for (const { t, iface } of list) {
      const sa = saInfo(st, d.id, t.name);
      const id = (c) => `(${fmtIp(c.net)}/${fmtMask(c.bits)}/${t.proto === 'gre' ? 47 : 0}/0)`;
      const ts = t.prot ? (d.tsets || {})[((d.ipsecProfiles || {})[t.cfg.prot] || {}).tset] : (d.tsets || {})[t.cfg.tset];
      o.push(`interface: ${iface ? longIf(iface.label) : '(none)'}`, `    Crypto map tag: ${t.prot ? `${iface ? iface.label : 'Tunnel'}-head-0` : t.cfg.cmap || 'CMAP'}, local addr ${t.localIp != null ? fmtIp(t.localIp) : '0.0.0.0'}`, '');
      t.local.forEach((l, k) => {
        const r = t.remote[k] || t.remote[0];
        o.push(`   local  ident (addr/mask/prot/port): ${id(l)}`, `   remote ident (addr/mask/prot/port): ${r ? id(r) : '(0.0.0.0/0.0.0.0/0/0)'}`,
          `   current_peer ${t.peerIp != null ? fmtIp(t.peerIp) : '0.0.0.0'} port ${t.natT ? 4500 : 500}`,
          `    #pkts encaps: ${sa ? sa.tx : 0}, #pkts encrypt: ${sa ? sa.tx : 0}, #pkts digest: ${sa ? sa.tx : 0}`,
          `    #pkts decaps: ${sa ? sa.rx : 0}, #pkts decrypt: ${sa ? sa.rx : 0}, #pkts verify: ${sa ? sa.rx : 0}`);
        if (sa) {
          o.push(`     local crypto endpt.: ${fmtIp(t.localIp)}, remote crypto endpt.: ${fmtIp(t.peerIp)}`,
            `     in use settings ={${t.natT ? 'Tunnel UDP-Encaps' : ts && ts.mode === 'transport' && !t.vti ? 'Transport' : 'Tunnel'}, }`,
            '     inbound esp sas:', `        sa timing: remaining key lifetime (k/sec): (4608000/${sa.left2})`, '        Status: ACTIVE(ACTIVE)',
            '     outbound esp sas:', `        sa timing: remaining key lifetime (k/sec): (4608000/${sa.left2})`, '        Status: ACTIVE(ACTIVE)',
            ...(sa.rekey2 ? [`     （這組金鑰已經重新協商過 ${sa.rekey2} 次，每 ${sa.life2} 秒一次）`] : []));
        } else o.push('     inbound esp sas:', '', '     outbound esp sas:', '', `     （沒有 SA：${t.why || '通道尚未建立'}）`);
        o.push('');
      });
    }
    return o;
  },
  'show ip ospf neighbor': (st, d) => {
    if (isNexus(d)) return nxOspfNeighbors(st, d, ospfViews(st, d));
    const n = ospfViews(st, d).flatMap((v) => v.nbrs);
    if (!n.length) return ['沒有 OSPF 鄰居'];
    const rid = (x) => fmtIp(x.rid ?? routerId(st.devices[x.dev]) ?? x.ip);
    const ST = { full: 'FULL', '2way': '2WAY', exstart: 'EXSTART', forming: 'INIT', dying: 'FULL' };
    const role = (x) => (x.role === 'P2P' || x.role === 'P2MP' ? ' -' : x.role === 'WAITING' ? 'DROTHER' : x.role || 'DROTHER');
    const lines = n.map((x) => pad(rid(x), 17) + pad(x.prio ?? 1, 5) + pad(`${ST[x.state] || 'INIT'}/${role(x)}`, 16)
      + pad(deadT(x.state === 'dying' ? x.left : x.dead), 11) + pad(fmtIp(x.ip), 17) + (d.ifaces.find((i) => i.id === x.iface) || {}).label);
    const notes = n.filter((x) => x.note).map((x) => `（${(st.devices[x.dev] || {}).name}：${x.note}）`);
    return [pad('Neighbor ID', 17) + pad('Pri', 5) + pad('State', 16) + pad('Dead Time', 11) + pad('Address', 17) + 'Interface', ...lines, ...notes];
  },
  'show ip dhcp binding': (st, d) => {
    const o = [pad('IP address', 18) + pad('Client', 22) + pad('Lease expiration', 20) + 'Type'];
    for (const [key, tbl] of Object.entries(st.leases)) {
      if (!key.startsWith(d.id + '/')) continue;
      const hold = (st.dyn.hold || {})[key] || {};
      for (const [c, ip] of Object.entries(tbl)) o.push(pad(fmtIp(ip), 18) + pad(st.devices[c.split('/')[0]].name, 22) + pad(hold[c] ? fmtDur(hold[c].exp - st.clock) + '後' : '-', 20) + 'Automatic');
    }
    return o.length > 1 ? o : ['沒有任何租約'];
  },
  // DHCP Snooping：全域有沒有開、哪些 VLAN、哪些埠是信任的
  'show ip dhcp snooping': (st, d) => {
    if (!isVlanSw(d)) return ['% 這個指令只適用於交換器'];
    const g = d.sw.snoop || {}, v = g.on || g.vlans ? guardVlans(d, g) : [], tr = d.ports.filter((p) => d.sw.ports[p.id] && d.sw.ports[p.id].trust);
    const act = g.on ? v.filter((x) => d.sw.vlans.some((y) => y.id === x)) : [];
    return [`Switch DHCP snooping is ${g.on ? 'enabled' : 'disabled'}`, 'Switch DHCP gleaning is disabled', 'DHCP snooping is configured on following VLANs:', vlanRanges(v) || 'none', 'DHCP snooping is operational on following VLANs:', vlanRanges(act) || 'none',
      'Insertion of option 82 is enabled', 'Verification of hwaddr field is enabled', 'DHCP snooping trust/rate is configured on the following Interfaces:', '',
      pad('Interface', 27) + pad('Trusted', 11) + pad('Allow option', 16) + 'Rate limit (pps)', pad('-----------------------', 27) + pad('-------', 11) + pad('------------', 16) + '----------------',
      ...tr.map((p) => pad(longIf(p.label), 27) + pad('yes', 11) + pad('yes', 16) + 'unlimited')];
  },
  // 綁定表：從不信任的埠拿到位址的用戶端（MAC、IP、VLAN、埠）。DAI 就是用這張表核對 ARP
  'show ip dhcp snooping binding': (st, d) => {
    if (!isVlanSw(d)) return ['% 這個指令只適用於交換器'];
    const rows = [];
    for (const [key, tbl] of Object.entries(st.leases || {})) for (const [ck, ip] of Object.entries(tbl)) {
      const [cid, iid] = ck.split('/'), c = st.devices[cid], i = c && c.ifaces.find((x) => x.id === iid);
      if (!i || i.rt.src !== 'dhcp' || i.rt.ip !== ip) continue; // 重新租到別的位址：舊的綁定（例如冒牌的 DHCP 發的）就換掉了
      const l = (l2Explore(st, cid, i, { trace: true }).links || []).find((x) => x.to === d.id && d.sw.ports[x.toPort]);
      if (!l || d.sw.ports[l.toPort].trust) continue;
      const v = portVlan(d, l.toPort, l.tag), h = ((st.dyn.hold || {})[key] || {})[ck];
      if (dhcpSnoopOn(d, v)) rows.push({ mac: i.rt.mac.toUpperCase(), ip, left: h ? Math.max(0, Math.round(h.exp - st.clock)) : 86400, v, port: longIf((d.ports.find((p) => p.id === l.toPort) || {}).label || l.toPort) });
    }
    rows.sort((a, b) => a.ip - b.ip);
    return [pad('MacAddress', 20) + pad('IpAddress', 17) + pad('Lease(sec)', 12) + pad('Type', 15) + pad('VLAN', 6) + 'Interface', pad('------------------', 20) + pad('---------------', 17) + pad('----------', 12) + pad('-------------', 15) + pad('----', 6) + '--------------------',
      ...rows.map((r) => pad(r.mac, 20) + pad(fmtIp(r.ip), 17) + pad(r.left, 12) + pad('dhcp-snooping', 15) + pad(r.v, 6) + r.port), `Total number of bindings: ${rows.length}`];
  },
  'show ip arp inspection': (st, d) => {
    if (!isVlanSw(d)) return ['% 這個指令只適用於交換器'];
    const g = d.sw.dai || {}, v = g.on ? guardVlans(d, g) : [], num = (x) => String(x).padStart(5);
    return ['Source Mac Validation      : Disabled', 'Destination Mac Validation : Disabled', 'IP Address Validation      : Disabled', '',
      ' Vlan     Configuration    Operation   ACL Match          Static ACL', ' ----     -------------    ---------   ---------          ----------',
      ...v.map((x) => num(x) + '     ' + pad('Enabled', 17) + (d.sw.vlans.some((y) => y.id === x) ? 'Active' : 'Inactive'))];
  },
  'show ip arp inspection interfaces': (st, d) => {
    if (!isVlanSw(d)) return ['% 這個指令只適用於交換器'];
    return [' Interface        Trust State     Rate (pps)    Burst Interval', ' ---------------  -----------     ----------    --------------',
      ...d.ports.filter((p) => d.sw.ports[p.id] && d.sw.ports[p.id].mode !== 'routed').map((p) => { const t = arpTrusted(d.sw.ports[p.id]); return ' ' + pad(p.label, 17) + pad(t ? 'Trusted' : 'Untrusted', 16) + (t ? 'None' : '15').padStart(10) + (t ? 'N/A' : '1').padStart(18); })];
  },
  'show ip dhcp conflict': (st, d) => {
    const hit = Object.entries(st.rt.dhcpConflict || {}).filter(([k]) => k.startsWith(d.id + '/')).flatMap(([, v]) => v);
    return hit.length ? [pad('IP address', 18) + pad('Detection method', 19) + 'Detection time', ...hit.map((ip) => pad(fmtIp(ip), 18) + pad('Ping', 19) + 'now')] : ['沒有偵測到位址衝突'];
  },
  'show clock': (st, d) => [iosClock(st, d)],
  'show clock detail': (st, d) => {
    // 每台設備有自己的時鐘。前面的 * 代表不可信（沒有對過時），. 代表曾經對過時但現在失去同步
    const t = deviceTime(st, d);
    const src = { ntp: t.sync ? 'Time source is NTP' : 'Time source is NTP（目前失去同步，時鐘照原本的速度自己走）', manual: 'Time source is user configuration', rtc: 'Time source is hardware calendar', boot: 'No time source' }[t.src];
    const hint = t.src === 'boot' ? '（這台設備沒有硬體時鐘，時間是從開機那一刻的出廠預設值算起的。設定 ntp server 對時，或用 clock set 手動設定）'
      : t.src === 'rtc' ? '（時間來自設備自己的硬體時鐘，沒有對過時，可能快或慢幾分鐘）' : null;
    return [iosClock(st, d), src, hint].filter(Boolean);
  },
  'show ntp status': (st, d) => {
    const n = ntpInfo(st, d);
    if (n.synced) {
      return [`Clock is synchronized, stratum ${n.stratum}, reference is ${fmtIp(n.server)}`, `system poll interval is ${NTP_POLL}, last update was ${n.when} sec ago.`,
        n.lost && `（最近的輪詢沒有收到 ${fmtIp(n.server)} 的回應：${n.why}。連續八次都沒有回應就會失去同步）`].filter(Boolean);
    }
    if (n.master) return [`Clock is synchronized, stratum ${n.master}, reference is 127.127.1.1`, '（ntp master：這台設備把自己的時鐘當成時間來源，替別人報時。它自己的時間如果是錯的，下游全部跟著錯）'];
    const why = n.server == null ? '沒有設定 NTP 伺服器（ntp server <IP>）'
      : n.clash ? n.clash
        : n.wait > 0 ? `已經收到 ${fmtIp(n.server)} 的回應，還要連續幾次輪詢才會採信，大約再 ${fmtDur(n.wait)}`
          : !n.reachable ? `連不到 ${fmtIp(n.server)}：${n.why || '還沒有收到回應'}（每 ${NTP_POLL} 秒重試一次，下一次在 ${n.next} 秒後）` : '';
    return ['Clock is unsynchronized, stratum 16, no reference clock', why && `（${why}）`].filter(Boolean);
  },
  'show ntp associations': (st, d) => {
    const n = ntpInfo(st, d);
    const o = ['  address         ref clock       st   when   poll reach  delay  offset   disp'];
    const row = (flag, addr, ref, stv, when, reach, x) => `${flag}${pad(addr, 16)}${pad(ref, 16)}${String(stv).padStart(2)} ${String(when).padStart(6)} ${String(NTP_POLL).padStart(6)} ${reach.toString(8).padStart(5)} ${x.delay.padStart(6)} ${x.offset.padStart(7)} ${x.disp.padStart(6)}`;
    // 已經有上游可以對時，本機時鐘 (127.127.1.1) 就只是備援，不會是 sys.peer
    if (n.master) o.push(row(n.synced ? ' ~' : '*~', '127.127.1.1', '.LOCL.', n.master - 1, st.clock % 16 | 0, 255, { delay: '0.000', offset: '0.000', disp: '0.232' }));
    for (const p of n.peers) o.push(row((p.sel || ' ') + '~', p.text, p.refid, p.stratum, p.when, p.reach, ntpNums(st, d, p)));
    if (o.length === 1) return ['（沒有設定任何 NTP 伺服器）'];
    o.push(' * sys.peer, # selected, + candidate, - outlyer, x falseticker, ~ configured');
    if (n.clash) o.push(`（${n.clash}）`);
    const bad = n.peers.find((p) => !p.reachable && p.why);
    if (bad) o.push(`（${bad.text}：${bad.why}）`);
    return o;
  },
  'show ntp associations detail': (st, d) => {
    const n = ntpInfo(st, d);
    if (!n.peers.length && !n.master) return ['（沒有設定任何 NTP 伺服器）'];
    const o = [];
    if (n.master) o.push(`127.127.1.1 configured, ${n.synced ? '' : 'our_master, '}sane, valid, stratum ${n.master - 1}`, 'ref ID .LOCL., our mode active, peer mode passive, our poll intvl 16, peer poll intvl 16', '');
    for (const p of n.peers) {
      const x = ntpNums(st, d, p);
      const role = p.sel === '*' ? 'our_master' : p.sel === '+' ? 'candidate' : p.sel === 'x' ? 'falseticker' : '';
      // 有寫 key 而且簽章驗過的才會出現 authenticated；沒有回應的是 insane, invalid, unsynced
      const words = ['configured', p.authed && 'authenticated', role, p.reachable ? 'sane' : 'insane', p.reachable ? 'valid' : 'invalid', p.reachable ? `stratum ${p.stratum}` : 'unsynced, stratum 16'].filter(Boolean);
      o.push(`${p.text} ${words.join(', ')}`,
        `ref ID ${p.refid}, our mode client, peer mode ${p.reachable ? 'server' : 'unspec'}, our poll intvl ${NTP_POLL}, peer poll intvl ${p.reachable ? NTP_POLL : 1024}`,
        `root delay 0.00 msec, root disp ${p.reachable ? x.disp : '0.00'}, reach ${p.reach.toString(8)}, sync dist ${p.reachable ? (+x.delay / 2 + +x.disp).toFixed(2) : '16000.00'}`,
        `delay ${x.delay} msec, offset ${x.offset} msec, dispersion ${x.disp}`,
        ...(p.key && !p.authed ? [`（這一台指定了 key ${p.key}：${p.why || '還沒有收到驗證過的回應'}）`] : []),
        ...(!p.key && n.auth ? ['（開了 ntp authenticate，但這一行 ntp server 沒有寫 key：這一台不會被驗證，照樣採信）'] : []), '');
    }
    return o.slice(0, -1);
  },
  // NX-OS：Syslog 伺服器的設定（IOS 沒有這個指令，看 show logging 開頭那幾行）
  'show logging server': (st, d) => {
    if (!isNexus(d)) return ['% Invalid input detected（show logging server 是 NX-OS 的指令；IOS 用 show logging）'];
    const m = d.mgmt || {}, s = syslogStats(st, d);
    if (!m.syslog) return ['Logging server:                 disabled'];
    return ['Logging server:                 enabled', `{${m.syslog}}`, ...(s.why ? ['        This server is temporarily unreachable'] : []), `        server severity:        ${['emergencies', 'alerts', 'critical', 'errors', 'warnings', 'notifications', 'information', 'debugging'][m.logTrap == null || m.logTrap === '' ? 6 : +m.logTrap]}`,
      '        server facility:        local7', `        server VRF:             ${m.syslogVrf || 'default'}`, '        server port:            514', ...(s.why ? [`（送不到：${s.why}）`] : [])];
  },
  'show logging': (st, d) => {
    const rows = logRows(st, d), s = syslogStats(st, d), m = d.mgmt || {};
    const trap = m.logTrap == null || m.logTrap === '' ? 6 : +m.logTrap;
    const o = ['Syslog logging: enabled', `    Console logging: level debugging, ${rows.length} messages logged`, `    Buffer logging:  level debugging, ${rows.length} messages logged`,
      `    Trap logging: level ${SEVERITY[trap]}, ${s.sent + s.lost} message lines logged`];
    if (m.syslog) o.push(`        Logging to ${m.syslog}  (udp port 514), ${s.sent} message lines logged, ${s.lost} message lines dropped${s.lost ? `（${s.why}）` : ''}`);
    o.push('', 'Log Buffer (8192 bytes):', '', ...rows.map((r) => r.line));
    if (!rows.length) o.push('（緩衝區是空的：介面上線或斷線、鄰居關係改變、有人改設定時才會留下紀錄。重新開機之後這裡的內容會消失）');
    return o;
  },
  'show time-range': (st, d) => timeRangeLines(st, d),
  'show access-lists': (st, d) => aclShowLines(st, d),
  'show ip access-lists': (st, d) => aclShowLines(st, d),
  // IPv6 的鄰居快取（相當於 IPv4 的 ARP 表）。Age 是距離上一次確認對方還在過了幾分鐘
  'show ipv6 neighbors': (st, d) => {
    if (!d.ifaces.some((i) => i.rt && i.rt.v6 && i.rt.v6.ll != null)) return ['% 這台設備沒有 IPv6'];
    const rows = ndRows(st, d), lab = (id) => (d.ifaces.find((i) => i.id === id) || {}).label || id;
    if (isNexus(d)) {
      const live = rows.filter((r) => r.mac);
      return ['IPv6 Adjacency Table for VRF default', `Total number of entries: ${live.length}`, pad('Address', 40) + pad('Age', 10) + pad('MAC Address', 16) + pad('Pref', 5) + pad('Source', 11) + 'Interface',
        ...live.map((r) => pad(r.key, 40) + pad(hms(r.age), 10) + pad(dotMac(r.mac), 16) + pad('50', 5) + pad('icmpv6', 11) + longIf(lab(r.iface)))];
    }
    const o = [pad('IPv6 Address', 42) + 'Age Link-layer Addr State Interface'];
    for (const r of rows) o.push(pad(r.key.toUpperCase(), 41) + String(Math.floor(r.age / 60)).padStart(4) + ' ' + pad(r.mac ? dotMac(r.mac) : '-', 15) + ' ' + pad(r.state, 5) + ' ' + lab(r.iface));
    if (!rows.length) o.push('（鄰居快取是空的：要送 IPv6 封包給同一個網段的位址時，才會用 Neighbor Solicitation 問它的 MAC）');
    return o;
  },
  'show ipv6 neighbor': (st, d) => SHOW['show ipv6 neighbors'](st, d),
  // 路徑 MTU 的快取：這台自己送的封包收到 ICMPv6 Packet Too Big 之後記下來的（10 分鐘過期）
  'show ipv6 mtu': (st, d) => {
    if (!d.ifaces.some((i) => i.rt && i.rt.v6 && i.rt.v6.ll != null)) return ['% 這台設備沒有 IPv6'];
    const rows = pmtuRows(st, d);
    return [pad('MTU', 8) + pad('Since', 10) + 'Destination Address', ...rows.map((r) => pad(String(r.mtu), 8) + pad(hms(r.age), 10) + r.dst.toUpperCase()),
      ...(rows.length ? [] : ['（空的：這台自己送出去的 IPv6 封包還沒有收過 ICMPv6 Packet Too Big。轉送別人的封包不會記在這裡 —— 路徑 MTU 是來源自己要記的）'])];
  },
  'show ip arp': (st, d) => SHOW['show arp'](st, d),
  'show arp': (st, d) => {
    if (isNexus(d)) return nxArp(st, d);
    return iosArp(st, d);
  },
  'show ip nat translations': (st, d) => natTable(st, d, false),
  'show ip nat translations verbose': (st, d) => natTable(st, d, true),
  'show nat64 translations': (st, d) => {
    const rows = nat64Rows(st, d);
    if (!(d.nat64 && d.nat64.prefix)) return ['（這台沒有設定 NAT64：nat64 prefix stateful <前綴>/96）'];
    const W = 22, o = [pad('Proto', 7) + pad('Original IPv4', W) + 'Translated IPv4', pad('', 7) + pad('Translated IPv6', W) + 'Original IPv6', '-'.repeat(76), ''];
    for (const e of rows) {
      const dp = e.proto === 'icmp' ? e.nport : e.dport;
      o.push(pad(e.proto, 7) + pad(`${fmtIp(e.v4dst)}:${dp}`, W) + `[${fmtIp6(e.v6dst)}]:${e.proto === 'icmp' ? e.sport : e.dport}`);
      o.push(pad('', 7) + pad(`${fmtIp(e.v4src)}:${e.nport}`, W) + `[${fmtIp6(e.v6src)}]:${e.sport}`, '');
    }
    o.push(`Total number of translations: ${rows.length}`);
    if (!rows.length) o.push('（目前沒有轉換：從 IPv6 那一側連到 NAT64 前綴裡的位址才會建立。閒置太久會被移除：ICMP 60 秒、UDP 5 分鐘）');
    return o;
  },
  'show nat64 statistics': (st, d) => {
    if (!(d.nat64 && d.nat64.prefix)) return ['（這台沒有設定 NAT64：nat64 prefix stateful <前綴>/96）'];
    const x = nat64Stats(st, d), rows = nat64Rows(st, d), ifs = d.ifaces.filter((i) => i.nat64);
    return ['NAT64 Statistics', '', `Total active translations: ${rows.length} (0 static, ${rows.length} dynamic; ${rows.filter((e) => e.proto !== 'icmp').length} extended)`,
      `Sessions found: ${x.found}`, `Sessions created: ${x.created}`, `Expired translations: ${Math.max(0, x.created - rows.length)}`, 'Global Stats:',
      '   Packets translated (IPv4 -> IPv6)', '      Stateless: 0', `      Stateful: ${x.v4v6}`, '   Packets translated (IPv6 -> IPv4)', '      Stateless: 0', `      Stateful: ${x.v6v4}`, '',
      'Interface Statistics', ...(ifs.length ? ifs.flatMap((i) => [`   ${longIf(i.label)} (IPv4 ${i.rt.ip != null ? 'configured' : 'not configured'}, IPv6 ${i.rt.v6 && i.rt.v6.addrs.length ? 'configured' : 'not configured'}):`, '      NAT64 enabled']) : ['   （沒有任何介面 nat64 enable）']),
      '', `Dynamic Mapping Statistics`, ...(d.nat64.list ? [`   v6v4`, `      access-list ${d.nat64.list} interface ${d.nat64.out ? longIf((d.ifaces.find((i) => i.id === d.nat64.out) || {}).label || d.nat64.out) : '-'} overload`] : ['   （還沒有 nat64 v6v4 list … overload）']),
      'Prefix Statistics', `   Stateful Prefix: ${d.nat64.prefix}`];
  },
  'show ip nat statistics': (st, d) => {
    const dyn = sessionRows(st, d).filter((e) => e.nSrc !== e.src || e.nDst !== e.dst).length;
    const stat = (d.staticNat || []).filter((n) => n.pub && n.priv).length + (d.portForwards || []).filter((f) => f.port && f.toIp && !f.off).length;
    const outIf = d.ifaces.filter((i) => i.nat || i.natOut).map((i) => i.label), inIf = d.ifaces.filter((i) => !i.nat && !i.natOut && i.rt && i.rt.ip != null).map((i) => i.label);
    natPoolGc(st, d);
    const alloc = ((st.dyn.natPool || {})[d.id]) || {}, miss = ((st.dyn.natMiss || {})[d.id]) || {};
    const one = Object.values(alloc).reduce((n, t) => n + Object.keys(t).length, 0);
    const pools = (d.natPoolRules || []).flatMap((r, k) => {
      const p = (d.natPools || {})[r.pool];
      if (!p) return [`[Id: ${k + 1}] access-list ${r.acl} pool ${r.pool} refcount 0`, ` pool ${r.pool}: id 0, not found`];
      const tot = (parseIp(p.end) >>> 0) - (parseIp(p.start) >>> 0) + 1, used = r.overload ? (sessionRows(st, d).some((e) => e.nSrc === parseIp(p.start)) ? 1 : 0) : Object.keys(alloc[r.pool] || {}).length;
      return [`[Id: ${k + 1}] access-list ${r.acl} pool ${r.pool}${r.overload ? ' overload' : ''} refcount ${used}`, ` pool ${r.pool}: netmask ${fmtIp(p.bits ? (0xffffffff << (32 - p.bits)) >>> 0 : 0)}`, `\tstart ${p.start} end ${p.end}`,
        `\ttype generic, total addresses ${tot}, allocated ${used} (${Math.round((used * 100) / tot)}%), misses ${miss[r.pool] || 0}`];
    });
    return [`Total active translations: ${dyn + stat + one} (${stat} static, ${dyn + one} dynamic; ${dyn} extended)`, 'Outside interfaces:', '  ' + (outIf.join(', ') || '(none)'), 'Inside interfaces:', '  ' + (inIf.join(', ') || '(none)'),
      ...(pools.length ? ['Dynamic mappings:', '-- Inside Source', ...pools] : [])];
  },
  // 每個埠收送的位元組數，以及單播 / 群播 / 廣播各幾個：找誰在狂送廣播就看 InBcastPkts
  'show interfaces counters': (st, d) => {
    const ports = d.ports.filter((p) => st.rt.links[d.id + ':' + p.id] || ((st.dyn.ifc || {})[d.id] || {})[p.id]);
    const n = (v) => String(v).padStart(15), head = (l) => pad('Port', 10) + l.map((x) => x.padStart(15)).join('');
    const C = ports.map((p) => [p.label, counters(st, d.id, p.id)]);
    return [head(['InOctets', 'InUcastPkts', 'InMcastPkts', 'InBcastPkts']), ...C.map(([l, c]) => pad(l, 10) + n(c.ib) + n(Math.max(0, c.ip - c.imc - c.ibc)) + n(c.imc) + n(c.ibc)), '',
      head(['OutOctets', 'OutUcastPkts', 'OutMcastPkts', 'OutBcastPkts']), ...C.map(([l, c]) => pad(l, 10) + n(c.ob) + n(Math.max(0, c.op - c.omc - c.obc)) + n(c.omc) + n(c.obc))];
  },
  'show interfaces counters errors': (st, d) => {
    const ports = d.ports.filter((p) => st.rt.links[d.id + ':' + p.id] || ((st.dyn.ifc || {})[d.id] || {})[p.id]);
    const n = (v) => String(v).padStart(11);
    return [pad('Port', 10) + ['Align-Err', 'FCS-Err', 'Xmit-Err', 'Rcv-Err', 'UnderSize', 'OutDiscards'].map((x) => x.padStart(11)).join(''),
      ...ports.map((p) => { const c = counters(st, d.id, p.id); return pad(p.label, 10) + n(0) + n(c.crc) + n(0) + n(c.crc + c.runts) + n(c.runts) + n(0); }), '',
      pad('Port', 10) + ['Single-Col', 'Multi-Col', 'Late-Col', 'Excess-Col', 'Carri-Sen', 'Runts'].map((x) => x.padStart(11)).join(''),
      ...ports.map((p) => { const c = counters(st, d.id, p.id); const coll = Math.max(0, c.coll - c.late); return pad(p.label, 10) + n(Math.ceil(coll * 0.7)) + n(Math.floor(coll * 0.3)) + n(c.late) + n(0) + n(0) + n(c.runts); })];
  },
  'show monitor': (st, d) => monitorLines(d, null, st),
  'show vlan remote-span': (st, d) => { const l = ((d.sw || {}).vlans || []).filter((v) => v.rspan).map((v) => v.id); return ['Remote SPAN VLANs', '------------------------------------------------------------------------------', l.join(',')]; },
  'show debugging': (st, d) => {
    const x = debugOf(st, d.id);
    if (!x) return ['（目前沒有開啟任何 debug）'];
    const grp = (title, keys) => (keys.some((k) => x[k]) ? [title, ...keys.filter((k) => x[k]).map((k) => `  ${DEBUG_KINDS[k]} on`)] : []);
    return [...grp('IP:', ['packet', 'icmp']), ...grp('OSPF:', ['ospfAdj', 'ospfHello']), ...grp('IP routing:', ['rip']), ...grp('DHCP server:', ['dhcpPkt', 'dhcpEv']), ...grp('FTP:', ['ftp']), ...grp('Cryptographic Subsystem:', ['isakmp', 'ipsec']), ...grp('IKEv2:', ['ikev2']),
      '','（debug 的輸出會出現在 console 上，也會進紀錄緩衝區 (show logging)。用 SSH 登入的話，要先輸入 terminal monitor 才看得到）'];
  },
  'show ip protocols': (st, d) => {
    const o = protocolLines(st, d, ''), e = [...eigrpProtoLines(st, d, longIf, hms), ...(eigrpProtoLines(st, d, longIf, hms).length && ripProtoLines(st, d, longIf, hms).length ? [''] : []), ...ripProtoLines(st, d, longIf, hms)];
    if (!e.length) return o;
    return o.length === 1 && o[0].startsWith('（') ? ['*** IP Routing is NSF aware ***', '', ...e] : [...o, '', ...e]; // OSPF 在前，接著 EIGRP、RIP
  },
  'show ip ospf interface brief': (st, d) => {
    const rows = [];
    const SHORT = { DROTHER: 'DROTH', WAITING: 'WAIT', P2P: 'P2P', P2MP: 'P2MP', LOOP: 'LOOP', PASSIVE: 'DR' };
    for (const v of ospfViews(st, d)) {
      const ifs = (v.o2 && v.o2.ifs) || {};
      for (const i of d.ifaces.filter((x) => ifs[x.id])) {
        const f = ifs[i.id], nb = v.nbrs.filter((n) => n.iface === i.id), full = nb.filter((n) => n.state === 'full');
        rows.push(pad(i.label.replace('Loopback', 'Lo'), 12) + pad(v.pid, 6) + pad(f.area, 16) + pad(`${fmtIp(i.rt.ip)}/${i.rt.bits}`, 20) + pad(f.cost, 6) + pad(SHORT[f.state] || f.state, 6) + `${full.length}/${nb.length}`);
      }
    }
    if (!rows.length) return ['（沒有任何介面啟用 OSPF）'];
    return [pad('Interface', 12) + pad('PID', 6) + pad('Area', 16) + pad('IP Address/Mask', 20) + pad('Cost', 6) + pad('State', 6) + 'Nbrs F/C', ...rows];
  },
  'show ip ospf interface': (st, d) => ospfIfLines(st, d, null),
  'show ip bgp': (st, d) => bgpTable(st, d, null),
  'show ip bgp summary': (st, d) => {
    if (isNexus(d)) return nxBgpSummary(st, d);
    const b = d.rt.bgp;
    if (!b) return ['% BGP not active'];
    const o = [`BGP router identifier ${fmtIp(b.rid)}, local AS number ${b.asn}`, `BGP table version is ${10 + b.table.length}, main routing table version ${10 + b.table.length}`,
      `${new Set(b.table.map((r) => r.net + '/' + r.bits)).size} network entries using ${new Set(b.table.map((r) => r.net + '/' + r.bits)).size * 248} bytes of memory`,
      `${b.table.length} path entries using ${b.table.length * 136} bytes of memory`, '',
      pad('Neighbor', 16) + pad('V', 5) + pad('AS', 9) + pad('MsgRcvd', 8) + pad('MsgSent', 8) + pad('TblVer', 9) + pad('InQ', 5) + pad('OutQ', 5) + pad('Up/Down', 9) + 'State/PfxRcd'];
    const msgs = (p) => Math.max(1, Math.floor(p.up / 60)) + 3;
    for (const p of b.peers.filter((x) => x.v4 !== false && !x.noAf)) o.push(pad(p.ip, 16) + pad(4, 5) + pad(p.remoteAs, 9) + pad(p.state === 'Established' ? msgs(p) : 0, 8) + pad(p.state === 'Established' ? msgs(p) + 1 : 0, 8) + pad(10 + b.table.length, 9) + pad(0, 5) + pad(0, 5)
      + pad(p.state === 'Established' ? hms(p.up) : 'never', 9) + (p.state === 'Established' ? String(p.pfx) : p.state));
    o.push(...bgpNotes(b));
    return o;
  },
  'show ip prefix-list': (st, d) => {
    const all = Object.entries(d.prefixLists || {});
    if (!all.length) return ['（沒有任何 prefix-list）'];
    return all.flatMap(([n, l]) => [`ip prefix-list ${n}: ${l.length} entries`, ...l.slice().sort((a, b) => a.seq - b.seq).map((e) => `   seq ${e.seq} ${e.action} ${fmtIp(e.net)}/${e.bits}${e.ge ? ' ge ' + e.ge : ''}${e.le ? ' le ' + e.le : ''}`)]);
  },
  'show route-map': (st, d) => {
    const all = Object.entries(d.routeMaps || {});
    if (!all.length) return ['（沒有任何 route-map）'];
    return all.flatMap(([n, l]) => l.flatMap((e) => { const h = pbrHits(e); return [`route-map ${n}, ${e.action}, sequence ${e.seq}`, '  Match clauses:', ...(e.match.pl ? [`    ip address prefix-lists: ${e.match.pl} `] : []), ...(e.match.acl ? [`    ip address (access-lists): ${e.match.acl} `] : []), ...(e.match.fl ? [`    as-path (as-path filter): ${e.match.fl} `] : []), ...(e.match.tag != null ? [`    tag ${e.match.tag} `] : []), ...(e.match.cl ? [`    Community (community-list filter): ${e.match.cl} `] : []),
      '  Set clauses:', ...(e.set.lp != null ? [`    local-preference ${e.set.lp}`] : []), ...(e.set.prepend ? [`    as-path prepend ${e.set.prepend.join(' ')}`] : []), ...(e.set.med != null ? [`    metric ${e.set.med}`] : []), ...(e.set.metricType ? [`    metric-type type-${e.set.metricType}`] : []), ...(e.set.tag != null ? [`    tag ${e.set.tag}`] : []), ...(e.set.weight != null ? [`    weight ${e.set.weight}`] : []), ...(e.set.comm ? [`    community ${e.set.comm.length ? e.set.comm.join(' ') : 'none'}${e.set.commAdd ? ' additive' : ''}`] : []),
      ...((e.set.nh || []).length ? [`    ip next-hop ${e.set.nh.join(' ')}`] : []), ...((e.set.defNh || []).length ? [`    ip default next-hop ${e.set.defNh.join(' ')}`] : []), `  Policy routing matches: ${h.pk} packets, ${h.by} bytes`]; }));
  },
  'show ip policy': (st, d) => {
    const ifs = d.ifaces.filter((i) => i.policyRm);
    if (!ifs.length && !d.localPolicy) return ['（沒有任何介面套用政策路由：interface 底下 ip policy route-map <名稱>）'];
    return ['Interface      Route map', ...(d.localPolicy ? [pad('local', 15) + d.localPolicy] : []), ...ifs.map((i) => pad(i.label, 15) + i.policyRm + ((d.routeMaps || {})[i.policyRm] ? '' : '  （這個 route-map 不存在：封包照一般的路由表）'))];
  },
  'show ip as-path-access-list': (st, d) => {
    const all = Object.entries(d.asPathAcl || {});
    if (!all.length) return ['（沒有任何 as-path access-list）'];
    return all.flatMap(([n, l]) => [`AS path access list ${n}`, ...l.map((e) => `    ${e.action} ${e.re}`)]);
  },
  'show ip ospf': (st, d) => {
    const vs = ospfViews(st, d).filter((v) => v.o2);
    if (!vs.length) return ['%OSPF: Router process 1 is not running, please configure a router-id'];
    return vs.flatMap((v, k) => [...(k ? [''] : []), ...ospfProcLines(st, d, v)]);
  },
  'show ip ospf database': (st, d) => {
    const vs = ospfViews(st, d).filter((v) => v.o2 && v.db);
    if (!vs.length) return ['%OSPF: Router process 1 is not running'];
    return vs.flatMap((v, k) => [...(k ? [''] : []), ...ospfDbLines(st, d, v)]);
  },
  'show ip ospf database external': (st, d) => {
    const vs = ospfViews(st, d).filter((v) => v.o2 && v.db);
    if (!vs.length) return ['%OSPF: Router process 1 is not running'];
    return vs.flatMap((v, k) => [...(k ? [''] : []), ...ospfDbLines(st, d, v, true)]);
  },
  'show snmp': (st, d) => {
    const m = d.mgmt || {};
    if (!m.snmp || m.snmp === 'off') return ['%SNMP agent not enabled'];
    const bad = snmpStats(st, d).bad;
    return [`Chassis: ${host(d)}`, ...(m.contact ? [`Contact: ${m.contact}`] : []), ...(m.location ? [`Location: ${m.location}`] : []),
      `${bad} SNMP packets input`, `    0 Bad SNMP version errors`, `    ${bad} Unknown community name`, '    0 Illegal operation for community name supplied',
      `SNMP logging: ${m.traps && (m.trapHosts || []).length ? 'enabled' : 'disabled'}`, ...(m.trapHosts || []).map((h) => `    Logging to ${h.ip}.162, 0/10, 0 sent, 0 dropped.`)];
  },
  'show snmp user': (st, d) => {
    const u = (d.mgmt || {}).snmpUser;
    if (!u || d.mgmt.snmp !== 'v3') return ['（沒有任何 SNMPv3 使用者）'];
    const mac = (d.ifaces.find((i) => i.rt && i.rt.mac) || { rt: { mac: '' } }).rt.mac.replace(/:/g, '').toUpperCase();
    return [`User name: ${u.user}`, `Engine ID: 800000090300${mac}`, 'storage-type: nonvolatile        active',
      'Authentication Protocol: SHA', `Privacy Protocol: ${u.priv ? 'AES128' : 'None'}`, `Group-name: ${u.group || d.mgmt.snmpGroup || 'NMS'}`];
  },
  'show snmp host': (st, d) => {
    const m = d.mgmt || {};
    if (!(m.trapHosts || []).length) return ['（沒有設定 Trap 的接收端：snmp-server host）'];
    return (m.trapHosts || []).flatMap((h) => [`Notification host: ${h.ip}  udp-port: 162  type: trap`, `user: ${h.name}  security model: ${h.ver === 'v3' ? 'v3 priv' : 'v2c'}`, ''])
      .concat(m.traps ? [] : ['（還沒有 snmp-server enable traps：設定好了也不會送）']);
  },
  // NX-OS：帳號、角色，和寫在帳號上的 SSH 公鑰（username <帳號> sshkey …）
  'show user-account': (st, d) => {
    if (!isNexus(d)) return ['% Invalid input detected：show user-account 是 NX-OS 的指令（IOS 看 show running-config | include username、show ip ssh）'];
    const pk = (d.mgmt && d.mgmt.pubkeys) || {};
    return localUsers(d.mgmt).flatMap((u) => [`user:${u.user}`, '        this user account has no expiry date', `        roles:${u.priv >= 15 ? 'network-admin' : 'network-operator'}`,
      ...(pk[u.user] || []).filter((e) => e.blob).map((e) => `        ssh public key: ${pubLine(e)}`)]);
  },
  'show users': (st, d) => {
    const o = ['    Line       User       Host(s)              Idle       Location', '*  0 con 0                idle                 00:00:00'];
    vtyRows(st, d).forEach((v, n) => o.push(`   ${String(n + 2).padStart(1)} vty ${n}     ${pad(v.user, 11)}${pad('idle', 21)}${hms(st.clock - v.last)} ${String(v.ip).includes(':') ? String(v.ip).toUpperCase() : v.ip}`)); // IOS 印 IPv6 的位址是大寫
    const lim = idleLimit(d);
    o.push('', lim > 0 ? `（遠端登入閒置超過 ${fmtDur(lim)}會自動登出：line vty 的 exec-timeout）` : '（exec-timeout 0 0：遠端登入不會因為閒置而登出）');
    return o;
  },
  'show login': (st, d) => {
    const b = d.mgmt && d.mgmt.block, q = quietLeft(st, d);
    const fails = ((st.dyn.login || {})[d.id] || { fails: [] }).fails.filter((t) => !b || st.clock - t < b.within).length;
    if (!b) return ['     No login delay has been applied.', '     No Quiet-Mode access list has been configured.', '', '     Router NOT enabled to watch for login Attacks', '（還沒有設定 login block-for：密碼可以被無限次地嘗試）'];
    return ['     A default login delay of 1 seconds is applied.', '     No Quiet-Mode access list has been configured.', '', '     Router enabled to watch for login Attacks.',
      `     If more than ${b.tries} login failures occur in ${b.within} seconds or less,`, `     logins will be disabled for ${b.sec} seconds.`, '',
      q ? `     Router presently in Quiet-Mode.\n     Will remain in Quiet-Mode for ${q} seconds.` : '     Router presently in Normal-Mode.', `     Present login failure count ${fails}.`].join('\n').split('\n');
  },
  'show interfaces status': (st, d) => {
    const o = [pad('Port', 14) + pad('Name', 19) + pad('Status', 14) + pad('Vlan', 8) + pad('Duplex', 9) + pad('Speed', 9) + 'Type'];
    for (const p of d.ports) {
      const pc = d.sw && d.sw.ports[p.id];
      const up = !!st.rt.links[d.id + ':' + p.id];
      const li = up && linkInfo(st, d.id, p.id);
      const status = pc && pc.shut ? 'disabled' : d.rt.err[p.id] ? 'err-disabled' : d.sw && spanDest(d, p.id) ? 'monitoring' : up ? (poSusp(d, p.id) ? 'suspended' : 'connected') : 'notconnect';
      const vlan = !pc || pc.mode === 'routed' ? 'routed' : isTrunk(d, p.id) ? 'trunk' : pc.vlan;
      // 前面有 a- 的是自動協商出來的結果，沒有的是手動寫死的設定
      const cfg = phyConfig(d, p.id);
      const dup = cfg.duplex || (li ? 'a-' + li.duplex : 'auto'), spd = cfg.speed != null ? String(cfg.speed) : li ? 'a-' + li.speed : 'auto';
      const x = xcvrAt(st, d, p.id, fiberLink);
      o.push(pad(p.label, 14) + pad(ifDesc(st, d, p).slice(0, 18) || (isNexus(d) ? '--' : ''), 19) + pad(status, 14) + pad(vlan, 8) + pad(dup, 9) + pad(spd, 9) + (x ? MEDIA_TYPE[x.pn] || x.pn : p.media === 'rj45' ? '10/100/1000BaseTX' : MEDIA[p.media].name));
    }
    return o;
  },
  // IOS 的四欄：狀態是 up / down / admin down；有寫 description 的才有最後一欄。NX-OS 是 Port / Type / Speed / Description
  'show interfaces description': (st, d) => {
    if (isNexus(d)) {
      const sp = (p) => { const c = phyConfig(d, p.id), l = st.rt.links[d.id + ':' + p.id] && linkInfo(st, d.id, p.id), m = c.speed != null ? c.speed : l ? l.speed : null; return m == null ? 'auto' : m >= 1000 ? m / 1000 + 'G' : String(m); };
      return ['-------------------------------------------------------------------------------', pad('Port', 14) + pad('Type', 7) + pad('Speed', 8) + 'Description', '-------------------------------------------------------------------------------',
        ...d.ports.map((p) => pad(p.label, 14) + pad('eth', 7) + pad(sp(p), 8) + (ifDesc(st, d, p) || '--'))];
    }
    const row = (lab, shut, up, desc) => (pad(shortIf(lab), 31) + pad(shut ? 'admin down' : up ? 'up' : 'down', 15) + pad(up && !shut ? 'up' : 'down', 9) + desc).trimEnd();
    const o = [pad('Interface', 31) + pad('Status', 15) + pad('Protocol', 9) + 'Description'];
    for (const i of d.ifaces) if (i.bind.t === 'svi' || i.bind.t === 'bridge') o.push(row(i.bind.vlan ? 'Vlan' + i.bind.vlan : i.label, i.shut, i.rt && i.rt.link, i.desc || ''));
    for (const p of d.ports) {
      const pc = d.sw && d.sw.ports[p.id], pi = d.ifaces.find((x) => x.bind.t === 'port' && x.bind.port === p.id);
      o.push(row(p.label, (pc && pc.shut) || (pi && pi.shut), !!st.rt.links[d.id + ':' + p.id] && !d.rt.err[p.id], ifDesc(st, d, p)));
      for (const i of d.ifaces) if (i.bind.t === 'sub' && i.bind.port === p.id) o.push(row(i.label, i.shut, i.rt && i.rt.link, i.desc || ''));
    }
    for (const i of d.ifaces) if (i.bind.t === 'loop' || i.bind.t === 'gre' || i.bind.t === 'dialer') o.push(row(i.label, i.shut, i.rt && (i.rt.link || i.bind.t === 'gre'), i.desc || ''));
    return o;
  },
  'show system mtu': (st, d) => {
    if (isCat2960(d)) {
      const now = jumboNow(st, d), next = +d.sw.jumbo || 1500;
      return ['', 'System MTU size is 1500 bytes', `System Jumbo MTU size is ${now} bytes`, 'System Alternate MTU size is 1500 bytes', 'Routing MTU size is 1500 bytes',
        ...(next !== now ? [`On next reload, System Jumbo MTU size will be ${next} bytes`, '（system mtu jumbo 要重新開機才生效：先 write memory，再 reload）'] : [])];
    }
    if (isCat9300(d)) return ['', `Global Ethernet MTU is ${+d.sw.sysMtu || 1500} bytes.`];
    if (isNexus(d)) return ['% Nexus 沒有整台的 MTU：每個介面各自設定（show interface ethernet1/1 看 MTU）'];
    return ['% 這台設備沒有 system mtu：路由器的 MTU 在介面上設定（show interfaces 看 MTU）'];
  },
  'show vrf': (st, d) => vrfTable(d, true),
  'show ip vrf': (st, d) => vrfTable(d, false),
  'show archive': (st, d) => {
    const a = d.archive;
    if (!a || !a.path) return ['Archive feature not enabled（先在 archive 底下設定 path flash:<名稱>）'];
    const max = +a.max || ARCH_MAX_DEFAULT, list = archiveFiles(d);
    const o = [`The maximum archive configurations allowed is ${max}.`, `There are currently ${list.length} archive configurations saved.`, `The next archive file will be named ${nextArchiveName(d).replace(/^/, (d.archive.path.match(/^\w+:/) || ['flash:'])[0])}`, ' Archive #  Name'];
    for (let k = 0; k < max; k++) {
      const x = list[k];
      o.push(`   ${String(k + 1).padEnd(9)}${x ? (d.archive.path.match(/^\w+:/) || ['flash:'])[0] + x.name + (k === list.length - 1 ? ' <- Most Recent' : '') : ''}`);
    }
    return o;
  },
  // 收發器的數位診斷 (DOM)：發射與接收的光功率；低於靈敏度標 --（low alarm），只差 1 dB 以內標 -（low warning）
  'show interfaces transceiver': (st, d) => {
    const rows = d.ports.map((p) => [p, xcvrAt(st, d, p.id, fiberLink)]).filter(([, x]) => x);
    if (!rows.length) return ['（這台設備沒有插任何光纖收發器）'];
    const o = ['If device is externally calibrated, only calibrated values are printed.', '++ : high alarm, +  : high warning, -  : low warning, -- : low alarm.', 'NA or N/A: not applicable, Tx: transmit, Rx: receive.', 'mA: milliamperes, dBm: decibels (milliwatts).', '',
      '                                             Optical   Optical', '            Temperature  Voltage  Current   Tx Power  Rx Power', 'Port        (Celsius)    (Volts)  (mA)      (dBm)     (dBm)', '---------   -----------  -------  --------  --------  --------'];
    for (const [p, x] of rows) {
      const seed = [...(d.id + p.id)].reduce((s, ch) => s + ch.charCodeAt(0), 0);
      const rx = x.link.down ? -40 : x.link.rx[x.end];
      const flag = rx < x.o.rx ? ' --' : rx < x.o.rx + 1 ? ' -' : '';
      o.push(pad(p.label, 12) + (28 + (seed % 70) / 10).toFixed(1).padStart(6) + '       3.29' + (5.5 + (seed % 25) / 10).toFixed(1).padStart(9) + x.o.tx.toFixed(1).padStart(10) + rx.toFixed(1).padStart(10) + flag);
    }
    return o;
  },
  'show switch': (st, d) => showSwitch(st, d),
  'show mpls ldp neighbor': (st, d) => showLdpNeighbor(st, d),
  'show mpls interfaces': (st, d) => showMplsInterfaces(st, d),
  'show mpls forwarding-table': (st, d) => showMplsForwarding(st, d),
  'show bgp vpnv4 unicast all': (st, d) => showVpnv4(st, d, false),
  'show bgp vpnv4 unicast all summary': (st, d) => showVpnv4(st, d, true),
  'show ip bgp vpnv4 all': (st, d) => showVpnv4(st, d, false),
  'show ip bgp vpnv4 all summary': (st, d) => showVpnv4(st, d, true),
  'show vrf detail': (st, d) => showVrfDetail(st, d),
  'show vpc': (st, d) => showVpc(st, d),
  'show vpc brief': (st, d) => showVpc(st, d),
  'show vpc peer-keepalive': (st, d) => showVpcKeepalive(st, d),
  // NX-OS 的無損乙太網路（PFC、ECN、三種 QoS 政策）
  'show interface priority-flow-control': (st, d) => showPfc(st, d),
  'show queuing pfc-queue': (st, d) => showPfcQueue(st, d),
  'show policy-map system': (st, d) => showPolicySystem(st, d),
  'show policy-map system type network-qos': (st, d) => showPolicySystem(st, d, 'nq'),
  'show policy-map system type queuing': (st, d) => showPolicySystem(st, d, 'que'),
  'show policy-map type qos': (st, d) => showNxPolicy(st, d, 'qos'),
  'show policy-map type network-qos': (st, d) => showNxPolicy(st, d, 'nq'),
  'show policy-map type queuing': (st, d) => showNxPolicy(st, d, 'que'),
  'show class-map type qos': (st, d) => showNxClassMap(st, d),
  'show ip load-sharing': (st, d) => showLoadSharing(st, d),
  'show interface fec': (st, d) => showFec(st, d),
  'show hardware profile dlb': (st, d) => showDlb(st, d),
  'show system config reload-pending': (st, d) => showReloadPending(st, d),
  'show system mode': (st, d) => showSystemMode(st, d),
  'show hostname': (st, d) => (isNexus(d) ? [host(d) + ' '] : ["% Invalid input detected at '^' marker."]),
  // NX-OS 的排程與 guest shell
  'show scheduler config': (st, d) => schedShow(st, d, 'config'),
  'show scheduler job': (st, d) => schedShow(st, d, 'job'),
  'show scheduler schedule': (st, d) => schedShow(st, d, 'schedule'),
  'show scheduler logfile': (st, d) => schedShow(st, d, 'logfile'),
  'show guestshell detail': (st, d) => guestShow(d, 'detail'),
  'show virtual-service list': (st, d) => guestShow(d, 'list'),
  'show nve peers': (st, d) => showNvePeers(st, d),
  // SD-Access 的 LISP
  'show lisp session': (st, d) => lispShow(st, d, 'session'),
  'show lisp site': (st, d) => lispShow(st, d, 'site'),
  'show lisp service ipv4 statistics': (st, d) => lispShow(st, d, 'statistics'),
  'show device-tracking database': (st, d) => deviceTracking(st, d),
  // Cisco SD-WAN 的 WAN Edge
  'show sdwan control connections': (st, d) => sdwShow(st, d, 'control connections'),
  'show sdwan control connection-history': (st, d) => sdwShow(st, d, 'control connection-history'),
  'show sdwan control local-properties': (st, d) => sdwShow(st, d, 'control local-properties'),
  'show sdwan bfd sessions': (st, d) => sdwShow(st, d, 'bfd sessions'),
  'show sdwan omp routes': (st, d) => sdwShow(st, d, 'omp routes'),
  // model-driven telemetry：送給收集器（Nexus Dashboard）的每一條連線
  'show telemetry transport': (st, d) => showTelTransport(st, d, false),
  'show telemetry transport detail': (st, d) => showTelTransport(st, d, true),
  'show telemetry data collector brief': (st, d) => showTelCollector(st, d),
  'show running-config telemetry': (st, d) => (telLines(d).length ? ['!Command: show running-config telemetry', '', 'feature telemetry', '', ...telLines(d)] : ['（沒有 telemetry 的設定）']),
  'show nve vni': (st, d) => showNveVni(st, d),
  'show nve multisite dci-links': (st, d) => showNveMsLinks(st, d, 'dci'),
  'show nve multisite fabric-links': (st, d) => showNveMsLinks(st, d, 'fabric'),
  // ESI 多重歸屬：每個 ES 的成員、誰是 DF
  'show nve ethernet-segment': (st, d) => {
    if (!d.esiMh) return ['（沒有 evpn esi multihoming）'];
    const seen = new Set(), o = [];
    for (const [pid, pc] of Object.entries((d.sw && d.sw.ports) || {})) {
      const es = esOf(d, pid);
      if (!es || seen.has(pc.lag)) continue;
      seen.add(pc.lag);
      const m = esMembers(st, es), me = m.find((x) => x.dev === d.id), lag = (d.rt.lag || {})[pid];
      o.push(`ESI: 03${es.mac.split('.').join('')}${(+es.id).toString(16).padStart(6, '0')}（type 3：system-mac + ES 編號）`,
        `   Parent interface: port-channel${pc.lag}`, `  ES State: ${me ? 'Up' : 'Down'}`, `  Port-channel state: ${lag && lag.state === 'bundled' ? 'Up' : 'Down'}`,
        `  NVE Interface: nve1`, `   NVE State: ${d.rt.nve && d.rt.nve.up ? 'Up' : 'Down'}`, '   Host Learning Mode: control-plane',
        `  DF: ${m.length ? (m[0].dev === d.id ? 'this VTEP' : st.devices[m[0].dev].name) : '-'}`,
        `  Active VTEPs: ${m.map((x) => `${fmtIp(x.ip)}${x.dev === d.id ? '*' : ''}`).join(', ') || '-'}`, '');
    }
    return o.length ? o : ['（沒有任何 Port-channel 設了 ethernet-segment 與 system-mac）'];
  },
  'show nve vni ingress-replication': (st, d) => showNveIr(st, d),
  'show nve interface': (st, d) => showNveInterface(st, d, false),
  'show nve interface nve1': (st, d) => showNveInterface(st, d, false),
  'show nve interface nve1 detail': (st, d) => showNveInterface(st, d, true),
  'show vxlan': (st, d) => showVxlan(st, d),
  'show nve vrf': (st, d) => showNveVrf(st, d),
  'show bgp l2vpn evpn': (st, d) => showEvpnTable(st, d, null),
  'show bgp l2vpn evpn summary': (st, d) => showEvpnSummary(st, d),
  'show l2route evpn mac all': (st, d) => showL2routeMac(st, d),
  'show l2route evpn mac-ip all': (st, d) => showL2routeMacIp(st, d),
  'show ip arp suppression-cache detail': (st, d) => showArpSuppression(st, d),
  'show interface nve1': (st, d) => showIntNve(st, d),
  'show maintenance profile': (st, d) => showMaintProfile(st, d),
  'show maintenance profile maintenance-mode': (st, d) => showMaintProfile(st, d, 'maintenance-mode'),
  'show maintenance profile normal-mode': (st, d) => showMaintProfile(st, d, 'normal-mode'),
  'show snapshots': (st, d) => showSnapshots(st, d),
  'show port-channel summary': (st, d) => SHOW['show etherchannel summary'](st, d),
  'show switch detail': (st, d) => showSwitchDetail(st, d),
  'show switch stack-ports': (st, d) => showStackPorts(st, d),
  'show redundancy': (st, d) => showRedundancy(st, d),
  'show inventory': (st, d) => {
    const m = CATALOG[d.model] || {};
    const sk = stackChassis(st, d), title = m.title || d.model, descr = !m.vendor || title.startsWith(m.vendor) ? title : `${m.vendor} ${title}`;
    const o = sk ? sk.flatMap((n) => [`NAME: "Switch ${n} Chassis", DESCR: "${descr}"`, `PID: ${(PID_OF[d.model] || d.model.toUpperCase()).padEnd(18)}, VID: V02  , SN: ${xcvrSerial(d.model, d.id + n)}`, '']) : [`NAME: "Chassis", DESCR: "${descr}"`, `PID: ${(PID_OF[d.model] || d.model.toUpperCase()).padEnd(18)}, VID: V02  , SN: ${xcvrSerial(d.model, d.id)}`, ''];
    for (const p of d.ports) {
      const x = xcvrAt(st, d, p.id, fiberLink);
      if (!x) continue;
      const third = x.o.vendor !== 'Cisco';
      o.push(`NAME: "${longIf(p.label)}", DESCR: "${MEDIA_TYPE[x.pn] || x.pn}"`, `PID: ${x.pn.padEnd(18)}, VID: ${third ? '    ' : 'V02 '}, SN: ${xcvrSerial(x.pn, d.id + p.id)}${third ? '   （不是 Cisco 的料號）' : ''}`, '');
    }
    return o;
  },
  'show interfaces status err-disabled': (st, d) => {
    if (!d.sw) return ['% Invalid input detected（這台設備沒有交換埠）'];
    const rows = errdisRows(st, d);
    const o = [pad('Port', 10) + pad('Name', 19) + pad('Status', 13) + pad('Reason', 21) + 'Err-disabled Vlans'];
    for (const r of rows) o.push(pad(r.pid, 10) + pad((d.sw.ports[r.pid] || {}).desc || '', 19) + pad('err-disabled', 13) + ERR_CAUSES[r.cause]);
    if (!rows.length) o.push('（目前沒有 err-disabled 的埠）');
    return o;
  },
  'show errdisable recovery': (st, d) => {
    if (!d.sw) return ['% Invalid input detected（這台設備沒有交換埠）'];
    const r = d.sw.errRec || { causes: [] };
    const o = [pad('ErrDisable Reason', 29) + 'Timer Status', pad('-----------------', 29) + '--------------'];
    for (const c of ERR_RECOVERY_CAUSES) o.push(pad(c, 29) + ((r.causes || []).includes(c) ? 'Enabled' : 'Disabled'));
    o.push('', `Timer interval: ${+r.interval || 300} seconds`, '', 'Interfaces that will be enabled at the next timeout:', '');
    const rows = errdisRows(st, d).filter((x) => x.left != null);
    if (rows.length) {
      o.push(pad('Interface', 16) + pad('Errdisable reason', 24) + 'Time left(sec)', pad('---------', 16) + pad('-----------------', 24) + '--------------');
      for (const x of rows) o.push(pad(x.pid, 16) + pad(ERR_CAUSES[x.cause], 24) + String(x.left).padStart(6));
    }
    const stuck = errdisRows(st, d).filter((x) => x.left == null);
    if (stuck.length) o.push(`（${stuck.map((x) => x.pid).join('、')} 的原因沒有開 recovery：不會自己恢復，要 shutdown 再 no shutdown）`);
    return o;
  },
  'show cdp': (st, d) => {
    const c = cdpCfg(d);
    if (!c.run) return ['% CDP is not enabled'];
    return ['Global CDP information:', `\tSending CDP packets every ${c.timer} seconds`, `\tSending a holdtime value of ${c.hold} seconds`, `\tSending CDPv2 advertisements is  ${c.v2 ? 'enabled' : 'not enabled'}`];
  },
  'show cdp neighbors': (st, d) => cdpTable(st, d),
  'show cdp neighbors detail': (st, d) => cdpDetail(st, d),
  'show cdp entry *': (st, d) => cdpDetail(st, d),
  'show cdp interface': (st, d) => {
    const c = cdpCfg(d);
    if (!c.run) return ['% CDP is not enabled'];
    const o = [];
    for (const p of d.ports) {
      if (!cdpOn(d, p.id)) continue;
      const up = !!st.rt.links[d.id + ':' + p.id];
      o.push(`${longIf(p.label)} is ${up ? 'up' : 'down'}, line protocol is ${up ? 'up' : 'down'}`, '  Encapsulation ARPA', `  Sending CDP packets every ${c.timer} seconds`, `  Holdtime is ${c.hold} seconds`);
    }
    const off = d.ports.filter((p) => !cdpOn(d, p.id)).map((p) => p.label);
    if (off.length) o.push('', `（這些介面關掉了 CDP：${off.join('、')}）`);
    return o;
  },
  'show cdp traffic': (st, d) => {
    if (!cdpCfg(d).run) return ['% CDP is not enabled'];
    const c = ndCounters(st, d);
    return ['CDP counters :', `\tTotal packets output: ${c.cdpOut}, Input: ${c.cdpIn}`, '\tHdr syntax: 0, Chksum error: 0, Encaps failed: 0', '\tNo memory: 0, Invalid packet: 0,',
      '\tCDP version 1 advertisements output: 0, Input: 0', `\tCDP version 2 advertisements output: ${c.cdpOut}, Input: ${c.cdpIn}`];
  },
  'show lldp': (st, d) => {
    const l = lldpCfg(d);
    if (!l.run) return ['% LLDP is not enabled', '（Catalyst 與 ISR 出廠時 LLDP 是關的，要在設定模式下 lldp run）'];
    return ['', 'Global LLDP Information:', '    Status: ACTIVE', `    LLDP advertisements are sent every ${l.timer} seconds`, `    LLDP hold time advertised is ${l.hold} seconds`, '    LLDP interface reinitialisation delay is 2 seconds'];
  },
  'show lldp neighbors': (st, d) => lldpTable(st, d),
  'show lldp neighbors detail': (st, d) => lldpDetail(st, d),
  'show lldp entry *': (st, d) => lldpDetail(st, d),
  'show lldp interface': (st, d) => {
    if (!lldpCfg(d).run) return ['% LLDP is not enabled'];
    return d.ports.flatMap((p) => { const up = !!st.rt.links[d.id + ':' + p.id]; return [`${longIf(p.label)}:`, `    Tx: ${lldpTxOn(d, p.id) ? 'enabled' : 'disabled'}`, `    Rx: ${lldpRxOn(d, p.id) ? 'enabled' : 'disabled'}`, `    Tx state: ${up ? 'IDLE' : 'INIT'}`, `    Rx state: ${up ? 'WAIT FOR FRAME' : 'WAIT PORT OPER'}`, '']; });
  },
  'show lldp traffic': (st, d) => {
    if (!lldpCfg(d).run) return ['% LLDP is not enabled'];
    const c = ndCounters(st, d);
    return ['', 'LLDP traffic statistics: ', `    Total frames out: ${c.lldpOut}`, '    Total entries aged: 0', `    Total frames in: ${c.lldpIn}`, '    Total frames received in error: 0', '    Total frames discarded: 0', '    Total TLVs discarded: 0', '    Total TLVs unrecognized: 0'];
  },
  'show dtp': (st, d) => {
    if (!dtpSpeaker(d)) return ['% 這台設備不支援 DTP'];
    const n = Object.entries(d.sw.ports).filter(([, pc]) => pc.mode !== 'routed' && pc.mode !== 'access' && !pc.noneg).length;
    return ['Global DTP information', '\tSending DTP Hello packets every 30 seconds', '\tDynamic Trunk timeout is 300 seconds', `\t${n} interfaces using DTP`];
  },
  'show interfaces switchport': (st, d) => (isSw(d) ? d.ports.filter((p) => d.sw.ports[p.id].mode !== 'routed').flatMap((p) => [...switchportLines(st, d, p), '']) : ['% 這個指令只適用於交換器']),
  'show power inline': (st, d) => powerInlineLines(st, d),
  'show power inline upoe-plus': (st, d) => powerInlineBtLines(st, d),
  'show class-map': (st, d) => {
    if (isNexus(d)) return showNxClassMap(st, d);
    const all = Object.entries(d.classMaps || {});
    const o = [' Class Map match-any class-default (id 0)', '   Match any ', ''];
    for (const [name, m] of all) {
      o.push(` Class Map match-${m.any ? 'any' : 'all'} ${name}`);
      for (const r of m.rules) o.push('   Match ' + (r.t === 'any' ? 'any' : r.t === 'dscp' ? `  dscp ${r.v.map((x) => `${dscpName(x)} (${x})`).join(' ')}` : r.t === 'cos' ? `cos  ${r.v.join(' ')}` : r.t === 'acl' ? `access-group name ${r.v}` : `protocol ${r.v}`));
      o.push('');
    }
    return o;
  },
  'show policy-map': (st, d) => {
    if (isNexus(d)) return [...showNxPolicy(st, d, 'qos'), ...showNxPolicy(st, d, 'que'), ...showNxPolicy(st, d, 'nq')];
    const all = Object.entries(d.policyMaps || {});
    if (!all.length) return ['（還沒有任何 policy-map）'];
    const o = [];
    for (const [name, pm] of all) {
      o.push(`  Policy Map ${name}`);
      for (const c of pm) {
        o.push(`    Class ${c.cls}`);
        if (c.priority) o.push(c.priority.kbps ? `      priority ${c.priority.kbps} (kbps)` : `      priority ${c.priority.pct} (%)`);
        if (c.bandwidth) o.push(c.bandwidth.kbps ? `      bandwidth ${c.bandwidth.kbps} (kbps)` : c.bandwidth.rpct ? `      bandwidth remaining ${c.bandwidth.rpct} (%)` : `      bandwidth ${c.bandwidth.pct} (%)`);
        if (c.fq) o.push('      fair-queue');
        if (c.set) o.push(`      set dscp ${dscpName(c.set.dscp)}`);
        if (c.police) o.push(`      police cir ${c.police.bps} bc 1500`, '        conform-action transmit ', '        exceed-action drop ');
        if (c.shape) o.push(`      Average Rate Traffic Shaping`, `      cir ${c.shape.pct ? c.shape.pct + ' %' : c.shape.bps + ' (bps)'}`);
        if (c.child) o.push(`      service-policy ${c.child}`);
      }
    }
    return o;
  },
  'show policy-map control-plane': (st, d) => coppLines(st, d),
  'show event manager policy registered': (st, d) => eemPolicyLines(d),
  'show event manager history events': (st, d) => eemHistoryLines(st, d, hms),
  'show processes cpu': (st, d) => cpuLines(st, d),
  'show processes cpu sorted': (st, d) => cpuLines(st, d),
  'show policy-map interface': (st, d) => d.ifaces.filter((i) => i.qosIn || i.qosOut).flatMap((i) => policyIfLines(st, d, i)),
  'show mls qos': (st, d) => (d.kind !== 'mswitch' ? ['% 這個指令只適用於 Catalyst 2960 這類交換器'] : [`QoS is ${d.sw.qos && d.sw.qos.on ? 'enabled' : 'disabled'}`, 'QoS ip packet dscp rewrite is enabled',
    ...(d.sw.qos && d.sw.qos.on ? [] : ['（mls qos 沒有開：交換器不看也不改封包上的標記，原樣轉送）'])]),
  'show mls qos interface': (st, d) => (d.kind !== 'mswitch' ? ['% 這個指令只適用於 Catalyst 2960 這類交換器'] : d.ports.filter((p) => st.rt.links[d.id + ':' + p.id]).flatMap((p) => [...mlsQosLines(st, d, p), ''])),
  'show mls qos maps cos-dscp': (st, d) => {
    const m = (d.sw && d.sw.qos && d.sw.qos.cosDscp) || COS_DSCP_DEFAULT;
    return ['   Cos-dscp map:', '        cos:   0  1  2  3  4  5  6  7', '     --------------------------------', '       dscp: ' + m.map((x) => String(x).padStart(2)).join(' ')];
  },
  'show vrrp brief': (st, d) => {
    const v = fhrpIfs(d, 'vrrp');
    if (!v.length) return ['（這台沒有設定 VRRP）'];
    const o = [pad('Interface', 19) + pad('Grp', 4) + pad('Pri', 4) + pad('Time', 6) + pad('Own', 4) + pad('Pre', 4) + pad('State', 8) + pad('Master addr', 16) + 'Group addr'];
    for (const i of v) {
      const r = i.rt.vrrp || { state: 'init' }, m = fhrpView(st, d, i);
      const pri = r.prio != null ? r.prio : +i.vrrp.prio || 100;
      o.push(pad(i.label, 19) + pad(fhrpGroup(i.vrrp), 4) + pad(pri, 4) + pad(Math.round(fhrpNow(i).hold * 1000 + ((256 - pri) * 1000) / 256), 6) + pad(i.vrrp.vip && i.rt.ip != null && i.vrrp.vip === fmtIp(i.rt.ip) ? 'Y' : '', 4) + pad(r.pre ? 'Y' : '', 4)
        + pad({ master: 'Master', backup: 'Backup', init: 'Init' }[r.state], 8) + pad(m.active || 'unknown', 16) + (i.vrrp.vip || ''));
      if (r.wait > 0) o.push(`（聽不到 Master，${Math.ceil(r.wait)} 秒後接手）`);
    }
    return o;
  },
  // 詳細：通告間隔、驗證、Master 是誰、多久沒聽到就接手
  'show vrrp': (st, d) => {
    const v = fhrpIfs(d, 'vrrp');
    if (!v.length) return ['（這台沒有設定 VRRP）'];
    return v.flatMap((i) => {
      const r = i.rt.vrrp || { state: 'init' }, m = fhrpView(st, d, i), g = fhrpGroup(i.vrrp), tm = fhrpNow(i), own = fhrpTimers(i.vrrp);
      const pri = r.prio != null ? r.prio : +i.vrrp.prio || 100;
      const mst = (r.members || []).map(([dv, id]) => { const x = st.devices[dv], j = x && x.ifaces.find((y) => y.id === id); return j && j.rt && j.rt.vrrp && j.rt.vrrp.state === 'master' ? j.rt.vrrp : null; }).find(Boolean);
      return [`${longIf(i.label)} - Group ${g}`, `  State is ${{ master: 'Master', backup: 'Backup', init: 'Init' }[r.state]}`, `  Virtual IP address is ${i.vrrp.vip || 'unknown'}`,
        `  Virtual MAC address is 0000.5e00.01${g.toString(16).padStart(2, '0')}`, `  Advertisement interval is ${own.hello.toFixed(3)} sec`,
        `  Preemption ${r.pre ? 'enabled' : 'disabled'}`, `  Priority is ${pri}`,
        ...(i.vrrp.track || []).map((t) => { const u = trackUp(st, d, t.obj); return `    Track object ${t.obj} state ${u.up ? 'Up' : 'Down'} ${t.shut ? 'shutdown' : `decrement ${t.dec != null ? t.dec : 10}`}`; }),
        ...fhrpAuthLines(d, i),
        `  Master Router is ${m.active ? (m.active === 'local' ? fmtIp(i.rt.ip) + ' (local)' : m.active) : 'unknown'}, priority is ${r.state === 'master' ? pri : mst ? mst.prio : 'unknown'}`,
        `  Master Advertisement interval is ${tm.hello.toFixed(3)} sec${r.learned ? ' (learned)' : ''}`,
        `  Master Down interval is ${(tm.hold + (256 - pri) / 256).toFixed(3)} sec`,
        ...(r.wait > 0 ? [`（聽不到 Master，${Math.ceil(r.wait)} 秒後接手）`] : []), ...(r.why ? [`（${r.why}）`] : []), ...fhrpBadLines(st, i), ...(m.odd ? [m.odd] : []), ''];
    });
  },
  'show glbp brief': (st, d) => SHOW['_glbp'](st, d),
  'show glbp detail': (st, d) => SHOW['_glbp'](st, d),
  '_glbp': (st, d) => {
    const v = fhrpIfs(d, 'glbp');
    if (!v.length) return ['（這台沒有設定 GLBP）'];
    const o = [pad('Interface', 12) + pad('Grp', 5) + pad('Fwd', 4) + pad('Pri', 4) + pad('State', 9) + pad('Address', 16) + pad('Active router', 16) + 'Standby router'];
    for (const i of v) {
      const r = i.rt.vrrp || { state: 'init' }, m = fhrpView(st, d, i), G = ((st.rt.glbp || {})[r.glbp]) || { fwds: [] };
      o.push(pad(i.label, 12) + pad(fhrpGroup(i.vrrp), 5) + pad('-', 4) + pad(r.prio != null ? r.prio : +i.vrrp.prio || 100, 4) + pad(m.hsrpState, 9) + pad(i.vrrp.vip || '', 16) + pad(m.active || 'unknown', 16) + (m.standby || 'unknown'));
      for (const f of G.fwds) {
        const mine = f.owner === d.id + '/' + i.id;
        const od = f.owner && st.devices[f.owner.split('/')[0]], oi = od && od.ifaces.find((y) => od.id + '/' + y.id === f.owner);
        const owner = f.owner ? (f.owner.startsWith(d.id + '/') ? 'local' : oi && oi.rt.ip != null ? fmtIp(oi.rt.ip) : od.name) : '-';
        o.push(pad(i.label, 12) + pad(fhrpGroup(i.vrrp), 5) + pad(f.n, 4) + pad('-', 4) + pad(mine ? 'Active' : f.owner ? 'Listen' : 'Init', 9) + pad(dotMac(f.mac), 16) + pad(owner, 16) + '-');
      }
    }
    return o;
  },
  // 詳細：權重、門檻、weighting track，每一個 forwarder 由誰轉送
  'show glbp': (st, d) => {
    const v = fhrpIfs(d, 'glbp');
    if (!v.length) return ['（這台沒有設定 GLBP）'];
    return v.flatMap((i) => {
      const r = i.rt.vrrp || { state: 'init' }, m = fhrpView(st, d, i), g = fhrpGroup(i.vrrp), G = ((st.rt.glbp || {})[r.glbp]) || { fwds: [], w: {} };
      const w = r.weight || { w: 100, max: 100, lower: 1, upper: 100, down: [] };
      const who = (key) => { if (!key) return 'unknown'; if (key.startsWith(d.id + '/')) return 'local'; const od = st.devices[key.split('/')[0]], oi = od && od.ifaces.find((y) => od.id + '/' + y.id === key); return oi && oi.rt.ip != null ? fmtIp(oi.rt.ip) : od ? od.name : key; };
      return [`${longIf(i.label)} - Group ${g}`, `  State is ${m.hsrpState}`, `  Virtual IP address is ${i.vrrp.vip || 'unknown'}`, fhrpTimeLine(i), ...fhrpAuthLines(d, i),
        `  Preemption ${r.pre ? 'enabled' : 'disabled'}`, `  Active is ${m.active || 'unknown'}`, `  Standby is ${m.standby || 'unknown'}`,
        `  Priority ${r.prio != null ? r.prio : +i.vrrp.prio || 100} (${+i.vrrp.prio && +i.vrrp.prio !== 100 ? 'configured' : 'default'})`,
        `  Weighting ${w.w} (${i.vrrp.weight ? 'configured' : 'default'} ${w.max}), thresholds: lower ${w.lower}, upper ${w.upper}`,
        ...(i.vrrp.wtrack || []).map((t) => { const u = trackUp(st, d, t.obj); return `    Track object ${t.obj} state ${u.up ? 'Up' : 'Down'} decrement ${t.dec != null ? t.dec : 10}`; }),
        `  Load balancing: ${i.vrrp.lb || 'round-robin'}`,
        `  There are ${G.fwds.length} forwarders (${G.fwds.filter((f) => f.owner === d.id + '/' + i.id).length} active)`,
        ...G.fwds.flatMap((f) => {
          const pw = (G.w || {})[f.prim] || {};
          return [`  Forwarder ${f.n}`, `    State is ${f.owner === d.id + '/' + i.id ? 'Active' : f.owner ? 'Listen' : 'Init'}`, `    MAC address is ${dotMac(f.mac)} (${f.prim && f.prim.startsWith(d.id + '/') ? 'default' : 'learnt'})`,
            `    Owner ID is ${who(f.prim)}${f.low ? `（權重 ${pw.w} 低於 lower ${pw.lower}：不再轉送，交給別的 AVF）` : ''}`, `    Active is ${who(f.owner)}${f.owner && f.owner !== f.prim ? ' (secondary)' : ' (primary)'}, weighting ${((G.w || {})[f.owner] || {}).w ?? '-'}`];
        }),
        ...(r.why ? [`（${r.why}）`] : []), ...fhrpBadLines(st, i), ''];
    });
  },
  'show standby brief': (st, d) => {
    const v = fhrpIfs(d, 'hsrp');
    if (!v.length) return ['（這台沒有設定 HSRP）'];
    const o = ['                     P indicates configured to preempt.', '                     |',
      pad('Interface', 12) + pad('Grp', 5) + pad('Pri', 4) + pad('P', 2) + pad('State', 8) + pad('Active', 16) + pad('Standby', 16) + 'Virtual IP'];
    for (const i of v) {
      const r = i.rt.vrrp || { state: 'init' }, m = fhrpView(st, d, i);
      o.push(pad(i.label, 12) + pad(fhrpGroup(i.vrrp), 5) + pad(r.prio != null ? r.prio : +i.vrrp.prio || 100, 4) + pad(r.pre ? 'P' : '', 2) + pad(m.hsrpState, 8)
        + pad(m.active || 'unknown', 16) + pad(m.standby || 'unknown', 16) + (i.vrrp.vip || ''));
    }
    return o;
  },
  'show standby': (st, d) => {
    const v = fhrpIfs(d, 'hsrp');
    if (!v.length) return ['（這台沒有設定 HSRP）'];
    return v.flatMap((i) => {
      const r = i.rt.vrrp || { state: 'init' }, m = fhrpView(st, d, i), g = fhrpGroup(i.vrrp);
      const pri = r.prio != null ? r.prio : +i.vrrp.prio || 100;
      return [`${longIf(i.label)} - Group ${g}`, `  State is ${m.hsrpState}`, `  Virtual IP address is ${i.vrrp.vip || 'unknown'}`,
        `  Active virtual MAC address is 0000.0c07.ac${g.toString(16).padStart(2, '0')}`, fhrpTimeLine(i), ...fhrpAuthLines(d, i),
        `  Preemption ${r.pre ? 'enabled' : 'disabled'}`, `  Active router is ${m.active || 'unknown'}`, `  Standby router is ${m.standby || 'unknown'}`,
        `  Priority ${pri} (configured ${+i.vrrp.prio || 100})`,
        ...(i.vrrp.track || []).map((t) => { const u = trackUp(st, d, t.obj); return `    Track object ${t.obj} state ${u.up ? 'Up' : 'Down'} ${t.shut ? 'shutdown' : `decrement ${t.dec != null ? t.dec : 10}`}`; }),
        ...(r.why ? [`（${r.why}）`] : []), ...fhrpBadLines(st, i), ...(m.odd ? [m.odd] : []), ''];
    });
  },
  'show track': (st, d) => {
    const T = Object.entries(d.track || {});
    if (!T.length) return ['（這台沒有設定 track 物件）'];
    const now = st.clock;
    return T.flatMap(([n, t]) => {
      const u = trackUp(st, d, n), rec = ((st.dyn && st.dyn.track) || {})[slaKey(d, n)] || { n: 0, at: now };
      const ago = Math.max(0, Math.round(now - rec.at)), hms = [Math.floor(ago / 3600), Math.floor(ago / 60) % 60, ago % 60].map((x) => String(x).padStart(2, '0')).join(':');
      const sla = t.type === 'sla' ? ((st.dyn && st.dyn.sla) || {})[slaKey(d, t.sla)] : null;
      const users = trackUsers(d, n), rr = t.type === 'route' && u.up ? trackedRoute(d, t) : null;
      return [`Track ${n}`, `  ${trackText(d, t)}`, `  ${t.type === 'iface' ? 'Line protocol' : 'Reachability'} is ${u.up ? 'Up' : 'Down'}${rr ? ` (${{ S: 'static', C: 'connected', O: 'OSPF', B: 'BGP', D: 'EIGRP', R: 'RIP' }[String(rr.type)[0]] || rr.type})` : ''}`,
        `    ${rec.n} change${rec.n === 1 ? '' : 's'}, last change ${hms}`,
        ...(t.type === 'route' ? [`  First-hop interface is ${rr && rr.iface ? longIf(rr.iface.label) : 'unknown'}`] : []),
        ...(t.type === 'sla' ? [`  Latest operation return code: ${sla ? sla.code : 'Unknown'}`, ...(sla && sla.ok ? [`  Latest RTT (millisecs) ${sla.rtt}`] : [])] : []),
        ...(users.length ? ['Tracked by:', ...users.map((x) => '  ' + x)] : []), ...(u.why && !u.up ? [`（${u.why}）`] : [])];
    });
  },
  'show ip sla statistics': (st, d) => {
    const ops = Object.entries(d.sla || {});
    if (!ops.length) return ['（這台沒有設定 IP SLA）'];
    const o = ['IPSLAs Latest Operation Statistics', ''];
    for (const [n, op] of ops) {
      const r = ((st.dyn && st.dyn.sla) || {})[slaKey(d, n)];
      o.push(`IPSLA operation id: ${n}`);
      if (!op.sched || !r) { o.push('        Latest RTT: NoConnection/Busy/Timeout', 'Latest operation start time: Unknown', 'Latest operation return code: Unknown', 'Number of successes: Unknown', 'Number of failures: Unknown', 'Operation time to live: 0', `（還沒有開始探測：${op.sched ? '等下一次計算' : `ip sla schedule ${n} life forever start-time now`}）`, ''); continue; }
      o.push(`        Latest RTT: ${r.ok ? r.rtt + ' milliseconds' : 'NoConnection/Busy/Timeout'}`, `Latest operation start time: ${iosClock({ ...st, clock: r.last }, d)}`,
        `Latest operation return code: ${r.code}`, `Number of successes: ${r.okN}`, `Number of failures: ${r.failN}`, 'Operation time to live: Forever',
        `（每 ${+op.freq || SLA_FREQ} 秒探測一次，下一次在 ${Math.max(0, Math.ceil(r.last + (+op.freq || SLA_FREQ) - st.clock))} 秒後）`, '');
    }
    return o;
  },
  'show ip sla configuration': (st, d) => {
    const ops = Object.entries(d.sla || {});
    if (!ops.length) return ['（這台沒有設定 IP SLA）'];
    return ops.flatMap(([n, op]) => {
      const si = op.src && d.ifaces.find((x) => x.id === op.src);
      return ['IP SLAs Infrastructure Engine-III', `Entry number: ${n}`, 'Type of operation to perform: icmp-echo', `Target address/Source interface: ${op.dst || '(未設定)'}/${si ? longIf(si.label) : '(未設定)'}`,
        'Operation timeout (milliseconds): 5000', 'Type Of Service parameters: 0x0', 'Request size (ARR data portion): 28', 'Verify data: No', 'Vrf Name: ', 'Schedule:',
        `   Operation frequency (seconds): ${+op.freq || SLA_FREQ}  (not considered if randomly scheduled)`, `   Next Scheduled Start Time: ${op.sched ? 'Start Time already passed' : 'Pending trigger'}`,
        `   Life (seconds): ${op.sched ? 'Forever' : '3600'}`, `   Entry Ageout (seconds): never`, ''];
    });
  },
  // 工作上最常打的幾個（ui/cli-common.js）。放在最後：縮寫的比對先找到前面的，原本能打的縮寫不會變
  'show vlan': (st, d) => vlanLines(st, d, SHOW['show vlan brief'](st, d)),
  'show authentication sessions': (st, d) => (isNexus(d) ? BADCMD : authSessions(st, d)),
  'show lacp neighbor': (st, d) => lacpNeighbor(st, d),
  'show ip dhcp pool': (st, d) => (isNexus(d) ? BADCMD : dhcpPoolLines(st, d)),
  'show ip cef': (st, d) => (isNexus(d) ? BADCMD : cefLines(st, d, d.routing ? ribOf(d).rib : [])),
  'show line': (st, d) => (isNexus(d) ? BADCMD : lineLines(st, d)),
  'show feature': (st, d) => (isNexus(d) ? featureLines(st, d) : BADNX),
  'show bgp ipv4 unicast summary': (st, d) => SHOW['show ip bgp summary'](st, d),
  'show running-config diff': (st, d) => (isNexus(d) ? runDiff(st, d) : BADNX),
  'show running-config bgp': (st, d) => (isNexus(d) ? runSection(st, d, 'bgp') : BADNX),
  'show running-config ospf': (st, d) => (isNexus(d) ? runSection(st, d, 'ospf') : BADNX),
  'show module': (st, d) => (isNexus(d) ? moduleLines(st, d) : ['% Invalid input detected（遊戲裡只有 Nexus 有這個指令；這台的型號與序號看 show version、show inventory）']),
  'show ip ospf neighbors': (st, d) => (isNexus(d) ? nxOspfNeighbors(st, d, ospfViews(st, d)) : BADNX),
  'show hsrp brief': (st, d) => (isNexus(d) ? hsrpBrief(st, d, fhrpIfs(d, 'hsrp'), (i) => fhrpView(st, d, i)) : BADNX),
};
// ───────────────────────── CDP / LLDP / switchport ─────────────────────────
/** CDP 表格裡的介面寫法：Gig 0/1、Ten 1/1/1、Eth 1/49 */
const cdpIf = (s) => String(s).replace(/^(GigabitEthernet|Gi)(?=\d)/, 'Gig ').replace(/^(TenGigabitEthernet|Te)(?=\d)/, 'Ten ').replace(/^(Ethernet|Eth)(?=\d)/, 'Eth ');
function cdpTable(st, d) {
  if (!cdpCfg(d).run) return ['% CDP is not enabled'];
  const rows = neighbors(st, d, 'cdp');
  const o = ['Capability Codes: R - Router, T - Trans Bridge, B - Source Route Bridge', '                  S - Switch, H - Host, I - IGMP, r - Repeater, P - Phone,', '                  D - Remote, C - CVTA, M - Two-port Mac Relay', '',
    'Device ID        Local Intrfce     Holdtme    Capability  Platform  Port ID'];
  for (const r of rows) {
    const tail = pad(cdpIf(r.label), 18) + pad(String(r.left).padStart(5), 11) + pad(r.info.caps.join(' ').padStart(11), 12) + pad(r.info.platform.slice(0, 9), 10) + cdpIf(r.info.port);
    if (r.info.id.length > 16) o.push(r.info.id, ' '.repeat(17) + tail); // 名稱太長時自己一行（真的 IOS 也是這樣）
    else o.push(pad(r.info.id, 17) + tail);
  }
  o.push('', `Total cdp entries displayed : ${rows.length}`);
  if (!rows.length) o.push('（沒有收到任何 CDP 通告：對面不是 Cisco 設備、對面關掉了 CDP，或還沒到下一次通告的時間）');
  return o;
}
function cdpDetail(st, d) {
  if (!cdpCfg(d).run) return ['% CDP is not enabled'];
  const o = [];
  for (const r of neighbors(st, d, 'cdp')) {
    const i = r.info;
    o.push('-------------------------', `Device ID: ${i.id}`, 'Entry address(es): ', ...(i.ip ? [`  IP address: ${i.ip}`] : []),
      `Platform: ${/^Cisco/.test(i.platform) ? i.platform : 'cisco ' + i.platform},  Capabilities: ${cdpCapText(i.caps)} `,
      `Interface: ${longIf(r.label)},  Port ID (outgoing port): ${i.port}`, `Holdtime : ${r.left} sec`, '', 'Version :', ...String(i.ver).split(/\r?\n/), '', 'advertisement version: 2',
      ...(i.voice ? [`Appliance VLAN-ID TLV: 語音 VLAN ${i.voice}`] : []), ...(i.power ? [`Power drawn: ${i.power.toFixed(3)} Watts`] : []),
      ...(i.native != null ? ["VTP Management Domain: ''", `Native VLAN: ${i.native}`] : []), `Duplex: ${i.duplex}`, 'Management address(es): ', ...(i.ip ? [`  IP address: ${i.ip}`] : []), '');
  }
  o.push(`Total cdp entries displayed : ${neighbors(st, d, 'cdp').length}`);
  return o;
}
const LLDP_CAP = { R: 'R', B: 'B', T: 'T', W: 'W' };
function lldpTable(st, d) {
  if (!lldpCfg(d).run) return ['% LLDP is not enabled', '（Catalyst 與 ISR 出廠時 LLDP 是關的，要在設定模式下 lldp run）'];
  const rows = neighbors(st, d, 'lldp');
  const o = ['Capability codes:', '    (R) Router, (B) Bridge, (T) Telephone, (C) DOCSIS Cable Device', '    (W) WLAN Access Point, (P) Repeater, (S) Station, (O) Other', '',
    pad('Device ID', 20) + pad('Local Intf', 15) + pad('Hold-time', 11) + pad('Capability', 16) + 'Port ID'];
  for (const r of rows) o.push(pad(r.info.id.slice(0, 19), 20) + pad(r.label, 15) + pad(r.hold, 11) + pad(r.info.caps.map((c) => LLDP_CAP[c] || c).join(','), 16) + r.info.port);
  o.push('', `Total entries displayed: ${rows.length}`);
  return o;
}
function lldpDetail(st, d) {
  if (!lldpCfg(d).run) return ['% LLDP is not enabled'];
  const o = [];
  for (const r of neighbors(st, d, 'lldp')) {
    const i = r.info, x = st.devices[r.dev];
    const mac = x && ((x.ifaces.find((y) => y.rt && y.rt.mac) || {}).rt || {}).mac;
    o.push('------------------------------------------------', `Local Intf: ${r.label}`, `Chassis id: ${mac ? dotMac(mac) : i.id}`, `Port id: ${i.port}`, `Port Description: ${longIf(i.port)}`, `System Name: ${i.id}`, '',
      'System Description: ', ...String(i.ver).split(/\r?\n/), '', `Time remaining: ${r.left} seconds`, `System Capabilities: ${i.caps.join(',')}`, `Enabled Capabilities: ${i.caps.join(',')}`,
      'Management Addresses:', i.ip ? `    IP: ${i.ip}` : '    （沒有）', 'Auto Negotiation - supported, enabled', 'Physical media capabilities:', '    1000baseT(FD)', '    100base-TX(FD)', 'Media Attachment Unit type: 30',
      ...(i.native != null ? [`Vlan ID: ${i.native}`] : []),
      ...(i.med ? ['', 'MED Information:', '', '    MED Codes:', '          (NP) Network Policy, (LI) Location Identification', '          (PS) Power Source Entity, (PD) Power Device', '          (IN) Inventory', '',
        '    H/W revision: 1', '    F/W revision: ' + i.ver, '    Manufacturer: Cisco Systems, Inc.', '    Model: ' + i.platform, '    Capabilities: NP, PD, IN', '    Device type: Endpoint Class III', `    PD device, Power source: Unknown, Power Priority: High, Wattage: ${i.power || 6.3}`] : []),
      ...(i.voice ? ['', `    Network Policy(Voice): VLAN ${i.voice}, tagged, Layer-2 priority: 5, DSCP: 46`, '    （LLDP-MED：交換器告訴電話語音 VLAN 是幾號）'] : []), '');
  }
  o.push(`Total entries displayed: ${neighbors(st, d, 'lldp').length}`);
  return o;
}
/** show port-security interface <埠> */
function psecIfLines(st, d, p) {
  const pc = d.sw.ports[p.id], c = pc.ps;
  if (!c) return ['Port Security              : Disabled', 'Port Status                : Secure-down', 'Violation Mode             : Shutdown', 'Maximum MAC Addresses      : 1', 'Total MAC Addresses        : 0'];
  const r = (d.rt.psec || {})[p.id], rec = (st.dyn.psec || {})[d.id + ':' + p.id] || { viol: 0, dyn: [] };
  const err = d.rt.err[p.id] === true, cfg = psConfigured(c);
  const status = !c.on ? 'Secure-down' : err ? 'Secure-shutdown' : st.rt.links[d.id + ':' + p.id] ? 'Secure-up' : 'Secure-down';
  const total = r ? r.allowed.size : cfg.length;
  const last = rec.last ? (rec.last === 'macof' ? '（macof 亂造的 MAC）' : rec.last.replace(/:/g, '').replace(/(.{4})(?=.)/g, '$1.')) : '0000.0000.0000';
  return [`Port Security              : ${c.on ? 'Enabled' : 'Disabled'}`, `Port Status                : ${status}`, `Violation Mode             : ${({ shutdown: 'Shutdown', restrict: 'Restrict', protect: 'Protect' })[psMode(c)]}`,
    'Aging Time                 : 0 mins', 'Aging Type                 : Absolute', 'SecureStatic Address Aging : Disabled',
    `Maximum MAC Addresses      : ${psMax(c)}`, `Total MAC Addresses        : ${total}`, `Configured MAC Addresses   : ${String(c.macs || '').split(/[,\s]+/).filter(Boolean).length}`, `Sticky MAC Addresses       : ${String(c.stickyMacs || '').split(/[,\s]+/).filter(Boolean).length}`,
    `Last Source Address:Vlan   : ${last}:${pc.vlan}`, `Security Violation Count   : ${rec.viol || 0}`,
    ...(r && r.bad.length && psMode(c) !== 'shutdown' ? [`（違規的訊框被丟掉了：${psMode(c) === 'protect' ? 'protect 不記紀錄也不計次數' : 'restrict 會記一筆 syslog、違規次數加一'}，埠本身維持 up）`] : []),
    ...(err ? ['（埠因為違規被關閉 (err-disabled)：排除原因之後 shutdown 再 no shutdown，或設定 errdisable recovery cause psecure-violation）'] : [])];
}
/** show storm-control [介面] */
function stormLines(st, d, only) {
  if (!isSw(d)) return ['% 這個指令只適用於交換器'];
  const list = d.ports.filter((p) => (only ? p === only : d.sw.ports[p.id].storm));
  if (!list.length) return ['（沒有任何連接埠設定 storm-control）'];
  const o = [pad('Interface', 11) + pad('Filter State', 15) + pad('Upper', 13) + pad('Lower', 13) + 'Current', pad('---------', 11) + pad('-------------', 15) + pad('-----------', 13) + pad('-----------', 13) + '----------'];
  for (const p of list) {
    const pc = d.sw.ports[p.id], li = st.rt.links[d.id + ':' + p.id] && linkInfo(st, d.id, p.id), speed = (li && li.speed) || 1000;
    const lim = stormLimit(pc, speed);
    // 從這個埠進來的廣播：看狂送廣播的設備在不在這個埠後面
    const k = (st.rt.links[d.id + ':' + p.id] || {}).cable + '>' + d.id, cur = ((st.rt.bcast || {})[k] || 0) / speed * 100;
    const state = d.rt.err[p.id] === 'storm' ? 'Link Down' : !li ? 'Link Down' : lim != null && cur > +pc.storm.bcast ? 'Blocking' : 'Forwarding';
    const pct = (x) => (x == null ? '100.00%' : (+x).toFixed(2) + '%');
    o.push(pad(p.label, 11) + pad(state, 15) + pad(pct(pc.storm && pc.storm.bcast), 13) + pad(pct(pc.storm && pc.storm.bcast), 13) + pct(Math.min(100, cur)));
  }
  return o;
}
/** show interfaces <埠> switchport */
function switchportLines(st, d, p) {
  const pc = d.sw.ports[p.id], t = (d.rt.dtp || {})[p.id] || { oper: 'down' };
  const vname = (v) => { const x = d.sw.vlans.find((y) => y.id === v); return x ? x.name.replace(/\s+/g, '_') : 'Inactive'; };
  const pvl = pc.mode === 'pvlan-host' ? 'private-vlan host' : pc.mode === 'pvlan-promisc' ? 'private-vlan promiscuous' : null;
  const adm = pvl || (pc.mode === 'dynamic-auto' ? 'dynamic auto' : pc.mode === 'dynamic-desirable' ? 'dynamic desirable' : pc.mode === 'trunk' ? 'trunk' : 'static access');
  const oper = t.oper === 'down' ? 'down' : pvl || (t.oper === 'trunk' ? 'trunk' : 'static access');
  const neg = dtpSpeaker(d) && pc.mode !== 'access' && !pc.noneg;
  return [`Name: ${p.label}`, 'Switchport: Enabled', `Administrative Mode: ${adm}`, `Operational Mode: ${oper}`, 'Administrative Trunking Encapsulation: dot1q',
    `Operational Trunking Encapsulation: ${t.oper === 'trunk' ? 'dot1q' : 'native'}`, `Negotiation of Trunking: ${neg ? 'On' : 'Off'}`,
    `Access Mode VLAN: ${pc.vlan} (${pc.vlan === 1 ? 'default' : vname(pc.vlan)})`, `Trunking Native Mode VLAN: ${pc.native} (${pc.native === 1 ? 'default' : vname(pc.native)})`,
    `Administrative Native VLAN tagging: ${d.sw.tagNative ? 'enabled' : 'disabled'}`, `Voice VLAN: ${pc.voice ? `${pc.voice} (${vname(pc.voice)})` : 'none'}`,
    `Administrative private-vlan host-association: ${pc.pvHost ? `${pc.pvHost.primary} (${vname(pc.pvHost.primary)}) ${pc.pvHost.secondary} (${vname(pc.pvHost.secondary)})` : 'none'}`,
    `Administrative private-vlan mapping: ${pc.pvMap ? `${pc.pvMap.primary} (${vname(pc.pvMap.primary)}) ${(pc.pvMap.secondaries || []).join(',')}` : 'none'}`,
    `Operational private-vlan: ${pc.mode === 'pvlan-host' && pc.pvHost ? `${pc.pvHost.primary} (${vname(pc.pvHost.primary)}) ${pc.pvHost.secondary} (${vname(pc.pvHost.secondary)})` : pc.mode === 'pvlan-promisc' && pc.pvMap ? `${pc.pvMap.primary} (${vname(pc.pvMap.primary)}) ${(pc.pvMap.secondaries || []).join(',')}` : 'none'}`,
    `Trunking VLANs Enabled: ${pc.allowed === 'all' || !pc.allowed ? 'ALL' : pc.allowed}`, 'Pruning VLANs Enabled: 2-1001', 'Capture Mode Disabled', 'Capture VLANs Allowed: ALL', '',
    `Protected: ${pc.protected ? 'true' : 'false'}`, 'Unknown unicast blocked: disabled', 'Unknown multicast blocked: disabled', 'Appliance trust: none',
    ...(t.why ? [`（DTP：${t.why}）`] : []), ...(pc.noneg ? ['（nonegotiate：這個埠不送 DTP，對面的 dynamic 埠不會因為它而變成 Trunk）'] : [])];
}

// ───────────────────────── BGP ─────────────────────────
/** 有類別的網段（A /8、B /16、C /24）不印長度，其他的才印，和 IOS 一樣 */
const bgpNet = (r) => { const a = r.net >>> 24, cls = a < 128 ? 8 : a < 192 ? 16 : 24; return r.bits === cls || (r.net === 0 && r.bits === 0) ? fmtIp(r.net) : `${fmtIp(r.net)}/${r.bits}`; };
/** show ap dot11 24ghz | 5ghz summary：RRM 指定的頻道 */
function apRadio(st, d, k) {
  if (d.kind !== 'wlc') return ['% 這個指令只有無線控制器有'];
  const aps = Object.values(st.devices).filter((x) => x.lwap && x.rt.capwap && x.rt.capwap.joined && x.rt.capwap.wlc === d.id);
  return [pad('AP Name', 33) + pad('Mac Address', 16) + pad('Slot', 6) + pad('Admin State', 13) + pad('Oper State', 12) + pad('Width', 7) + pad('Txpwr', 10) + 'Channel', '-'.repeat(110),
    ...aps.map((x) => pad(x.name, 33) + pad(dotMac(x.ifaces[0].rt.mac || '0000.0000.0000'), 16) + pad(k === 'ch24' ? 0 : 1, 6) + pad('Enabled', 13) + pad('Up', 12) + pad(k === 'ch24' ? 20 : 40, 7) + pad(`*${{ low: 6, mid: 4, high: 1 }[x.wifi.power || 'mid']}/8`, 10) + `(${x.rt.rrm ? x.rt.rrm[k] : '-'})*`),
    '', '（* 代表由 RRM 自動指定）'];
}

// ── show ip route：和真的 IOS 一樣依主網段 (classful) 分組、列出介面自己的位址 (L)、動態路由的存在時間 ──
const ROUTE_CODES = ['Codes: L - local, C - connected, S - static, R - RIP, M - mobile, B - BGP',
  '       D - EIGRP, EX - EIGRP external, O - OSPF, IA - OSPF inter area',
  '       N1 - OSPF NSSA external type 1, N2 - OSPF NSSA external type 2',
  '       E1 - OSPF external type 1, E2 - OSPF external type 2',
  '       i - IS-IS, su - IS-IS summary, L1 - IS-IS level-1, L2 - IS-IS level-2',
  '       ia - IS-IS inter area, * - candidate default, U - per-user static route',
  '       o - ODR, P - periodic downloaded static route, H - NHRP, l - LISP',
  '       + - replicated route, % - next hop override, m - OMP', ''];
/** A / B / C 類的主網段長度 */
const classBits = (net) => { const a = net >>> 24; return a < 128 ? 8 : a < 192 ? 16 : 24; };
/** 路由存在多久：一天以內 hh:mm:ss，再久就是 1d02h */
const rtAge = (st, r) => {
  const s = Math.max(0, Math.floor(st.clock - (r.since ?? st.clock)));
  return s < 86400 ? hms(s) : `${Math.floor(s / 86400)}d${String(Math.floor((s % 86400) / 3600)).padStart(2, '0')}h`;
};
/** 路由代碼：O IA、O*E2、S*、B* … （DHCP 學到的預設路由在 IOS 也是 S*） */
const routeCode = (r) => { const t = r.type === 'D' ? 'S' : r.type === 'E' ? 'D' : r.type, def = r.bits === 0 ? '*' : ''; return t + def + (r.sub ? (def ? '' : ' ') + r.sub : ''); }; // E：EIGRP（D 已經是 DHCP 學到的預設路由）
/**
 * 真正放進路由表的路：每個網段只留管理距離（再來是 metric）最好的那一種，等價的全部留下；再加上每個介面自己的 /32 (L)。
 * 沒放進去的（下一站不通的靜態路由、管理距離比較大的備援路由）另外列出來，畫面上用提示說明原因
 */
function ribOf(d, vrf = '') {
  // PPPoE 撥接的路由都掛在 Dialer 上：兩端的位址各一條 /32，寫出口介面的靜態路由是 directly connected
  const dial = (r) => { const di = r.iface && r.iface.viaDialer && d.ifaces.find((x) => x.id === r.iface.viaDialer); if (!di) return [r]; return r.type === 'C' ? [r.iface.rt.gw, r.iface.rt.ip].map((net) => ({ ...r, net, bits: 32, iface: di })) : [{ ...r, iface: di, ...(r.exitIf ? { via: null } : {}) }]; };
  const all = (d.rt.routes || []).filter((r) => (r.vrf || '') === vrf).flatMap(dial), key = (r) => r.net + '/' + r.bits, best = {};
  for (const r of all) {
    if (r.bad) continue;
    const b = best[key(r)];
    if (!b || r.ad < b.ad || (r.ad === b.ad && r.metric < b.metric)) best[key(r)] = r;
  }
  const rib = [], out = [];
  for (const r of all) { const b = best[key(r)]; (!r.bad && b && b.ad === r.ad && b.metric === r.metric && b.type === r.type ? rib : out).push(r); }
  for (const i of d.ifaces) if (i.rt && i.rt.ip != null && i.rt.link && i.rt.bits < 32 && !i.viaDialer && vrfOf(i) === vrf) rib.push({ net: i.rt.ip, bits: 32, via: null, iface: i, type: 'L', ad: 0, metric: 0 });
  rib.sort((a, b) => a.net - b.net || a.bits - b.bits); // 穩定排序：等價的路維持原本的順序
  return { rib, out };
}
const routeTail = (st, r) => {
  if (r.type === 'C' || r.type === 'L') return `is directly connected, ${longIf(r.iface.label)}`;
  if (r.null0 && r.type !== 'l') return r.type === 'S' ? 'is directly connected, Null0' : `is a summary, ${rtAge(st, r)}, Null0`; // 丟棄路由
  const m = `[${r.ad}/${r.metric}] via ${fmtIp(r.via)}`;
  if (r.type === 'O') return `${m}, ${rtAge(st, r)}, ${longIf(r.iface.label)}`;
  if (r.type === 'E') return `[${r.ad}/${r.real ?? r.metric}] via ${fmtIp(r.via)}, ${rtAge(st, r)}, ${longIf(r.iface.label)}`; // variance 的路：路由表照最佳的分流，顯示自己的 metric
  // 同一台 PE 上從另一個 VRF 匯入的直連網段（route-target 對得上）：和 IOS 一樣寫成 directly connected，後面是來源的介面
  if (r.type === 'B' && r.leakVrf && r.via == null) return `is directly connected, ${rtAge(st, r)}, ${longIf(r.iface.label)}`;
  if (r.type === 'B') return `[${r.ad}/${r.metric}] via ${fmtIp(r.bnh ?? r.via)}${r.leakVrf ? ` (${r.leakVrf})` : ''}, ${rtAge(st, r)}${r.vx3 ? `, segid: ${r.vx3.vni}${r.vx3.asym ? ' (Asymmetric)' : ''} tunnelid: 0x${(r.vx3.nh >>> 0).toString(16)} encap: VXLAN` : ''}`; // BGP 的下一站要再查一次路由表（遞迴），所以不寫介面
  if (r.type === 'H') return `${m}, ${rtAge(st, r)}, ${longIf(r.iface.label)}`;
  if (r.type === 'l' && r.null0) return `[${r.ad}/${r.metric}], ${rtAge(st, r)}, Null0`; // border：fabric 的 IP pool
  if (r.type === 'l') return `[${r.ad}/${r.metric}] via ${fmtIp(r.sda.rloc)}, ${rtAge(st, r)}, LISP0.${r.sda.iid}`; // SD-Access：LISP 的 map-cache
  if (r.type === 'm') return `[${r.ad}/${r.metric}] via ${r.sdw.sysIp}, ${rtAge(st, r)}, Sdwan-system-intf`; // SD-WAN 的 OMP：下一站是對面 Edge 的 system-ip
  if (r.type === 'R') return `${m}, ${hms(r.ripAge || 0)}, ${longIf(r.iface.label)}`; // RIP：距離上一次收到更新的時間（每 30 秒歸零）
  if (r.via == null && r.iface) return `is directly connected, ${longIf(r.iface.label)}`; // ip route … Tunnel0：只寫出口介面
  return r.exitIf && r.iface ? `${m}, ${longIf(r.iface.label)}` : m; // 靜態路由只寫下一站；有寫出口介面的才印介面
};
function routeLines(st, d, keep, vrf = '') {
  if (!d.routing) {
    // L2 交換器沒有路由表：只有管理用的預設閘道
    const gw = d.ifaces.find((i) => i.rt && i.rt.gw != null);
    return [gw ? `Default gateway is ${fmtIp(gw.rt.gw)}` : 'Default gateway is not set', '', 'Host               Gateway           Last Use    Total Uses  Interface', 'ICMP redirect cache is empty',
      '（這是一台 L2 交換器，沒有啟用 ip routing：它只有管理用的預設閘道，不會替別人轉送封包）'];
  }
  const { rib, out } = ribOf(d, vrf);
  const def = rib.filter((r) => r.bits === 0).sort((a, b) => a.ad - b.ad)[0];
  const o = [...(vrf ? ['', `Routing Table: ${vrf}`] : []), ...ROUTE_CODES, def ? `Gateway of last resort is ${def.via != null ? fmtIp(def.via) : '0.0.0.0'} to network 0.0.0.0` : 'Gateway of last resort is not set', ''];
  // 依主網段分組；比主網段還大的（預設路由、supernet）自己一組、不印標題
  const groups = [];
  for (const r of rib.filter(keep)) {
    const cb = classBits(r.net), major = r.bits >= cb ? netOf(r.net, cb) : null;
    let g = groups[groups.length - 1];
    if (!g || major == null || g.major !== major) { g = { major, cb, rows: [] }; groups.push(g); }
    g.rows.push(r);
  }
  for (const g of groups) {
    const nets = new Set(g.rows.map((r) => r.net + '/' + r.bits)), masks = new Set(g.rows.map((r) => r.bits));
    const header = g.major != null && !(nets.size === 1 && g.rows[0].bits === g.cb);
    if (header) {
      o.push(masks.size === 1 ? `      ${fmtIp(g.major)}/${g.rows[0].bits} is subnetted, ${nets.size} subnets`
        : `      ${fmtIp(g.major)}/${g.cb} is variably subnetted, ${nets.size} subnets, ${masks.size} masks`);
    }
    const width = header ? 9 : 6, withMask = !header || masks.size > 1;
    let prev = null;
    for (const r of g.rows) {
      const dst = fmtIp(r.net) + (withMask ? '/' + r.bits : '');
      // 等價多路徑：第二條以後只印「[AD/metric] via …」，對齊在第一條的 [ 底下
      if (prev && prev.net === r.net && prev.bits === r.bits && prev.type === r.type && r.via != null) o.push(' '.repeat(width + dst.length + 1) + routeTail(st, r));
      else o.push(routeCode(r).padEnd(width) + dst + ' ' + routeTail(st, r));
      prev = r;
    }
  }
  if (rib.some((r) => r.vx3 && keep(r))) o.push('', '（encap: VXLAN 的路是別台 VTEP 用 BGP EVPN 發布的：封包包進 VXLAN 送給 via 的那台 VTEP，segid 是寫在 VXLAN 標頭裡的 VNI —— 發布這條路的那個 VRF 的 L3VNI。Asymmetric：和自己這個 VRF 的 L3VNI 不一樣，那是匯入別的 VRF 的路由）');
  const hidden = out.filter(keep);
  if (hidden.length) {
    o.push('');
    for (const r of hidden) {
      const what = `${routeCode(r)} ${fmtIp(r.net)}/${r.bits} [${r.ad}/${r.metric}] ${r.via != null ? `via ${fmtIp(r.via)}` : `is directly connected, ${r.exitIf && !r.iface ? '(介面 down)' : longIf((r.iface || { label: '' }).label)}`}`;
      o.push(r.bad ? `（沒有放進路由表：${what}。${r.bad}）` : `（沒有放進路由表：${what}。同一個網段已經有管理距離更小的路，這條是備援，平常不會用到）`);
    }
  }
  return o;
}
/** show ip route <位址> [遮罩]：單一網段的詳細資料 */
function routeEntry(st, d, rs) {
  const r = rs[0], def = r.bits === 0;
  const o = [`Routing entry for ${fmtIp(r.net)}/${r.bits}${r.bits < classBits(r.net) ? ', supernet' : ''}`];
  const metricLine = (m) => `      Route metric is ${m}, traffic share count is 1`;
  if (r.type === 'C' || r.type === 'L') {
    o.push(`  Known via "connected", distance 0, metric 0 (connected${r.type === 'C' ? ', via interface' : ''})`, '  Routing Descriptor Blocks:', `  * directly connected, via ${longIf(r.iface.label)}`, metricLine(0));
  } else if (r.type === 'S' || r.type === 'D') {
    o.push(`  Known via "static", distance ${r.ad}, metric 0${def ? ', candidate default path' : ''}`, ...(r.tag != null ? [`  Tag ${r.tag}`] : []), '  Routing Descriptor Blocks:');
    rs.forEach((x, k) => o.push(`  ${k ? ' ' : '*'} ${x.via != null ? fmtIp(x.via) : `directly connected, via ${longIf(x.iface.label)}`}`, metricLine(0), ...(x.tag != null ? [`      Route tag ${x.tag}`] : [])));
  } else if (r.type === 'O' && r.null0) {
    o.push('  Known via "ospf 1", distance 110, metric 0, type intra area', '  Routing Descriptor Blocks:', '  * directly connected, via Null0', metricLine(0), '（area range 自動產生的丟棄路由：彙總的範圍裡沒有更明確的路時，封包在這裡丟掉）');
  } else if (r.type === 'O') {
    const type = { IA: 'inter area', E2: 'extern 2', E1: 'extern 1', N2: 'NSSA extern 2', N1: 'NSSA extern 1' }[r.sub] || 'intra area';
    const pid = r.vrf ? +((d.ospfVrf || {})[r.vrf] || {}).pid || 1 : 1;
    if (/^[EN][12]$/.test(r.sub || '')) o.push(`  Known via "ospf ${pid}", distance ${r.ad}, metric ${r.metric}${def ? ', candidate default path' : ''}`, `  Tag ${r.tag ?? (def ? 1 : 0)}, type ${type}${/2$/.test(r.sub) ? `, forward metric ${r.fwd ?? 1}` : ''}`);
    else o.push(`  Known via "ospf ${pid}", distance ${r.ad}, metric ${r.metric}${def ? ', candidate default path' : ''}, type ${type}`);
    o.push(`  Last update from ${fmtIp(r.via)} on ${longIf(r.iface.label)}, ${rtAge(st, r)} ago`, '  Routing Descriptor Blocks:');
    rs.forEach((x, k) => o.push(`  ${k ? ' ' : '*'} ${fmtIp(x.via)}, from ${x.adv != null ? fmtIp(x.adv) : fmtIp(x.via)}, ${rtAge(st, x)} ago, via ${longIf(x.iface.label)}`, metricLine(x.metric)));
  } else if (r.type === 'E') {
    const as = (d.eigrp || {}).as;
    const vec = (x) => [`      Total delay is ${x.dly ?? 0} microseconds, minimum bandwidth is ${x.bw ?? 0} Kbit`, '      Reliability 255/255, minimum MTU 1500 bytes', `      Loading 1/255, Hops ${x.hops ?? 0}`];
    o.push(`  Known via "eigrp ${as}", distance ${r.ad}, metric ${r.metric}${def ? ', candidate default path' : ''}, type ${r.sub === 'EX' ? 'external' : 'internal'}`, `  Redistributing via eigrp ${as}`);
    if (r.null0) o.push('  Routing Descriptor Blocks:', '  * directly connected, via Null0', `      Route metric is ${r.metric}, traffic share count is 1`, ...vec(r));
    else {
      if (r.sub === 'EX') o.push(`  Tag ${r.tag || 0}`);
      o.push(`  Last update from ${fmtIp(r.via)} on ${longIf(r.iface.label)}, ${rtAge(st, r)} ago`, '  Routing Descriptor Blocks:');
      rs.forEach((x, k) => o.push(`  ${k ? ' ' : '*'} ${fmtIp(x.via)}, from ${fmtIp(x.via)}, ${rtAge(st, x)} ago, via ${longIf(x.iface.label)}`, `      Route metric is ${x.real ?? x.metric}, traffic share count is ${x.share || 1}`, ...vec(x)));
      if (rs.some((x) => x.share > 1)) o.push(`（variance ${(d.eigrp || {}).variance}：metric 不一樣的路一起用，流量照 traffic share count 的比例分配）`);
    }
  } else if (r.type === 'B') {
    const asn = (bgpCfg(d) || {}).asn, path = r.aspath || [];
    const nh = (x) => x.bnh ?? x.via;
    o.push(`  Known via "bgp ${asn}", distance ${r.ad}, metric ${r.metric}${def ? ', candidate default path' : ''}`, `  Tag ${path[0] ?? 0}, type ${r.ibgp ? 'internal' : 'external'}`,
      `  Last update from ${fmtIp(nh(r))} ${rtAge(st, r)} ago`, '  Routing Descriptor Blocks:');
    rs.forEach((x, k) => o.push(`  ${k ? ' ' : '*'} ${fmtIp(nh(x))}, from ${fmtIp(nh(x))}, ${rtAge(st, x)} ago`, metricLine(x.metric), `      AS Hops ${path.length}`, `      Route tag ${path[0] ?? 0}`, '      MPLS label: none',
      ...(x.ibgp && x.via !== x.bnh ? [`      （下一站 ${fmtIp(x.bnh)} 不在直連的網段上：轉送時再查一次路由表，實際從 ${longIf(x.iface.label)} 交給 ${fmtIp(x.via)}）`] : [])));
  }
  return o;
}

// ── show ipv6 route：IOS 的格式（每筆兩行，L 是介面自己的 /128，最後有 FF00::/8） ──
const ROUTE6_CODES = ['Codes: C - Connected, L - Local, S - Static, U - Per-user Static route',
  '       B - BGP, R - RIP, H - NHRP, I1 - ISIS L1',
  '       I2 - ISIS L2, IA - ISIS interarea, IS - ISIS summary, D - EIGRP',
  '       EX - EIGRP external, ND - ND Default, NDp - ND Prefix, DCE - Destination',
  '       NDr - Redirect, RL - RPL, O - OSPF Intra, OI - OSPF Inter',
  '       OE1 - OSPF ext 1, OE2 - OSPF ext 2, ON1 - OSPF NSSA ext 1',
  '       ON2 - OSPF NSSA ext 2, a - Application'];
const v6up = (n) => fmtIp6(n).toUpperCase();
const code6 = (r) => (r.type === 'O' ? (r.sub === 'IA' ? 'OI' : r.sub === 'E2' ? 'OE2' : 'O') : r.type === 'E' ? (r.sub === 'EX' ? 'EX' : 'D') : r.type);
/** 放進 IPv6 路由表的路：每個前綴只留管理距離最好的那種（等價的全部留），加上 L 與 FF00::/8 */
function rib6Of(d) {
  const all = d.rt.routes6 || [], key = (r) => r.net + '/' + r.bits, best = {};
  for (const r of all) { if (r.bad) continue; const b = best[key(r)]; if (!b || r.ad < b.ad || (r.ad === b.ad && r.metric < b.metric)) best[key(r)] = r; }
  const rib = [], out = [];
  for (const r of all) { const b = best[key(r)]; (!r.bad && b && b.ad === r.ad && b.metric === r.metric && b.type === r.type ? rib : out).push(r); }
  if (d.routing) {
    for (const i of d.ifaces) for (const a of (i.rt && i.rt.v6 ? i.rt.v6.addrs : [])) rib.push({ net: a.ip, bits: 128, via: null, iface: i, type: 'L', ad: 0, metric: 0 });
    rib.push({ net: parseIp6('ff00::'), bits: 8, via: null, iface: null, type: 'L', ad: 0, metric: 0, null0: true });
  }
  rib.sort((a, b) => (a.net < b.net ? -1 : a.net > b.net ? 1 : a.bits - b.bits));
  return { rib, out };
}
function route6Lines(st, d, keep) {
  if (!d.routing) return ['% 這台設備沒有 IPv6 路由功能'];
  if (!d.v6routing) return ['% IPv6 routing not enabled（ipv6 unicast-routing）'];
  const { rib, out } = rib6Of(d);
  const rows = rib.filter(keep);
  const o = [`IPv6 Routing Table - default - ${new Set(rib.map((r) => r.net + '/' + r.bits)).size} entries`, ...ROUTE6_CODES];
  let prev = null;
  for (const r of rows) {
    const same = prev && prev.net === r.net && prev.bits === r.bits && prev.type === r.type;
    if (!same) o.push(`${pad(code6(r), 4)}${v6up(r.net)}/${r.bits} [${r.ad}/${r.metric}]${r.sub === 'E2' ? ', tag 1' : ''}`);
    if (r.null0) o.push(r.type === 'E' ? '     via Null0, directly connected' : '     via Null0, receive');
    else if (r.type === 'C') o.push(`     via ${longIf(r.iface.label)}, directly connected`);
    else if (r.type === 'L') o.push(`     via ${longIf(r.iface.label)}, receive`);
    else if (r.type === 'O') o.push(`     via ${v6up(r.via)}, ${longIf(r.iface.label)}`);
    else o.push(`     via ${v6up(r.via)}${isLl6(r.via) && r.iface ? ', ' + longIf(r.iface.label) : ''}`);
    prev = r;
  }
  const hidden = out.filter(keep);
  if (hidden.length) o.push('', ...hidden.map((r) => `（沒有放進路由表：${code6(r)} ${v6up(r.net)}/${r.bits} via ${r.via != null ? v6up(r.via) : '-'}。${r.bad || '同一個前綴已經有管理距離更小的路'}）`));
  return o;
}
const isLl6 = (ip) => ip != null && (ip >> 118n) === 0x3fan;
/** show ipv6 route <位址或前綴> */
function route6Entry(st, d, rs) {
  const r = rs[0];
  const o = [`Routing entry for ${v6up(r.net)}/${r.bits}`];
  if (r.type === 'C' || r.type === 'L') {
    o.push(`  Known via "${r.type === 'C' ? 'connected' : 'local'}", distance 0, metric 0, type ${r.type === 'C' ? 'connected' : 'receive'}`, '  Route count is 1/1, share count 0', '  Routing paths:',
      r.null0 ? '    receive' : `    directly connected via ${longIf(r.iface.label)}`, '      Last updated 00:00:00 ago');
    return o;
  }
  const how = r.type === 'O' ? `"ospf 1", distance 110, metric ${r.metric}, type ${r.sub === 'IA' ? 'inter area' : r.sub === 'E2' ? 'extern 2' : 'intra area'}` : r.type === 'E' ? `"eigrp ${(d.eigrp6 || {}).as || ''}", distance ${r.ad}, metric ${r.metric}, type ${r.sub === 'EX' ? 'external' : 'internal'}` : `"static", distance ${r.ad}, metric 0`;
  o.push(`  Known via ${how}`, `  Route count is ${rs.length}/${rs.length}, share count 0`, '  Routing paths:');
  for (const x of rs) {
    o.push(`    ${v6up(x.via)}${x.iface ? ', ' + longIf(x.iface.label) : ''}`, `      Route metric is ${x.metric}, traffic share count is 1`);
    if (x.type === 'O' || x.type === 'E') o.push(`      From ${v6up(x.via)}`, `      Last updated ${hms(st.clock - (x.since ?? st.clock))} ago`);
  }
  return o;
}
/** show ip interface <介面>：位址、MTU、套用的 ACL、NAT、TCP MSS 調整 */
function ipIfLines(st, d, i) {
  const rt = i.rt || {}, up = rt.link && !i.shut;
  const acl = (dir, k) => (i[k] && i[k].length ? aclName(i, dir) : null);
  const ins = acl('in', 'aclIn'), outs = acl('out', 'aclOut');
  if (isNexus(d)) {
    // NX-OS 的格式。ICMP unreachable 分兩行：Port Unreachable 預設開著，其他的（沒有路由、被 ACL 擋掉、需要分段）預設不回，要在介面上設 ip unreachables
    const vrf = vrfOf(i) || 'default', vid = vrf === 'default' ? 1 : vrf === 'management' ? 2 : 3 + Object.keys(d.vrfs || {}).filter((k) => k !== 'management').sort().indexOf(vrf);
    const name = i.bind.t === 'svi' ? 'Vlan' + i.bind.vlan : longIf(i.label), st3 = `${up ? 'protocol-up/link-up' : 'protocol-down/link-down'}/${i.shut ? 'admin-down' : 'admin-up'}`;
    if (rt.ip == null) return [`IP Interface Status for VRF "${vrf}"(${vid})`, `${name}, Interface status: ${st3}, iod: ${d.ifaces.indexOf(i) + 2},`, '  IP is disabled'];
    const mtu = ipMtu(st, d, i);
    return [`IP Interface Status for VRF "${vrf}"(${vid})`, `${name}, Interface status: ${st3}, iod: ${d.ifaces.indexOf(i) + 2},`,
      `  IP address: ${fmtIp(rt.ip)}, IP subnet: ${fmtIp(netOf(rt.ip, rt.bits))}/${rt.bits} route-preference: 0, tag: 0 `, '  IP broadcast address: 255.255.255.255', '  IP multicast groups locally joined: none',
      `  IP MTU: ${mtu} bytes (using link MTU)`, '  IP primary address route-preference: 0, tag: 0', '  IP proxy ARP : disabled', '  IP Local Proxy ARP : disabled', `  IP multicast routing: ${i.pim ? 'enabled' : 'disabled'}`,
      `  IP icmp redirects: ${i.redirects === false ? 'disabled' : 'enabled'}`, '  IP directed-broadcast: disabled ', `  IP Forwarding: ${i.ipFwd ? 'enabled' : 'disabled'} `,
      `  IP icmp unreachables (except port): ${i.unreach === true ? 'enabled' : 'disabled'}`, `  IP icmp port-unreachable: ${i.portUnreach === false ? 'disabled' : 'enabled'}`,
      '  IP unicast reverse path forwarding: none', '  IP load sharing: none ', '  IP interface statistics last reset: never',
      ...(ins ? [`  IP inbound access list: ${ins}`] : []), ...(outs ? [`  IP outbound access list: ${outs}`] : []),
      ...(i.unreach === true ? [] : ['', '（NX-OS 的介面預設不回 ICMP unreachable：封包太大又設了 DF 時來源收不到「需要分段」，PMTUD 會失效。要回的話在介面上設 ip unreachables）'])];
  }
  return [`${longIf(i.label)} is ${i.shut ? 'administratively down' : up ? 'up' : 'down'}, line protocol is ${up ? 'up' : 'down'}`,
    ...(rt.ip != null ? [`  Internet address is ${fmtIp(rt.ip)}/${rt.bits}`, '  Broadcast address is 255.255.255.255'] : ['  Internet protocol processing disabled']),
    ...(rt.ip != null ? [
      `  MTU is ${ipMtu(st, d, i)} bytes`, `  Helper address is ${i.helper || 'not set'}`, '  Directed broadcast forwarding is disabled',
      `  Outgoing Common access list is not set`, `  Outgoing access list is ${outs || 'not set'}`, `  Inbound Common access list is not set`, `  Inbound  access list is ${ins || 'not set'}`,
      '  Proxy ARP is enabled', '  Security level is default', '  Split horizon is enabled', `  ICMP redirects are ${i.redirects === false ? 'never' : 'always'} sent`, `  ICMP unreachables are ${i.unreach === false ? 'never' : 'always'} sent`, '  ICMP mask replies are never sent',
      '  IP fast switching is enabled', '  IP Flow switching is disabled', '  IP CEF switching is enabled', '  IP multicast fast switching is enabled',
      `  Network address translation is ${i.nat || i.natOut || i.natRule ? 'enabled, interface in domain ' + (i.nat || i.natOut ? 'outside' : 'inside') : 'disabled'}`,
      ...(+i.adjMss ? [`  TCP Adjust MSS is ${+i.adjMss}`] : []),
      '  BGP Policy Mapping is disabled', '  Input features: MCI Check', `  IPv4 WCCP Redirect outbound is disabled`] : []),
    ...(ins || outs ? ['', '（這個介面上的 ACL 也會擋到路由器自己以外的 ICMP：擋掉「需要分段」(packet-too-big) 會讓 PMTUD 失效）'] : [])];
}
/** show ipv6 interface <介面> */
function ipv6IfLines(st, d, i) {
  const v = i.rt.v6;
  if (!v || v.ll == null) return [`${longIf(i.label)} is ${i.rt.link ? 'up' : 'down'}, line protocol is ${i.rt.link ? 'up' : 'down'}`, '  IPv6 is disabled'];
  const o6 = d.rt.ospf6 && d.rt.ospf6.ifs[i.id];
  const groups = ['FF02::1', ...(d.routing && d.v6routing ? ['FF02::2'] : []), ...(o6 ? ['FF02::5', ...(['DR', 'BDR'].includes(o6.state) ? ['FF02::6'] : [])] : []), ...(i.dhcp6 ? ['FF02::1:2'] : []),
    ...[...new Set([v.ll, ...v.addrs.map((a) => a.ip)].map((a) => fmtIp6(parseIp6('ff02::1:ff00:0') | (a & 0xffffffn)).toUpperCase()))]];
  const hosts = i.raM ? 'Hosts use DHCP to obtain routable addresses.' : i.raO ? 'Hosts use stateless autoconfig for addresses.\n  Hosts use DHCP to obtain other configuration.' : 'Hosts use stateless autoconfig for addresses.';
  return [`${longIf(i.label)} is up, line protocol is up`, `  IPv6 is enabled, link-local address is ${v6up(v.ll)}`, '  No Virtual link-local address(es):',
    ...(v.addrs.length ? ['  Global unicast address(es):', ...v.addrs.map((a) => `    ${v6up(a.ip)}, subnet is ${v6up(net6(a.ip, a.bits))}/${a.bits}${a.src === 'slaac' ? ' [EUI]' : ''}`)] : ['  No global unicast address is configured']),
    '  Joined group address(es):', ...groups.map((g) => '    ' + g), `  MTU is ${ip6Mtu(st, d, i)} bytes`, '  ICMP error messages limited to one every 100 milliseconds', '  ICMP redirects are enabled', `  ICMP unreachables are ${i.unreach6 === false ? 'not sent' : 'sent'}`,
    ...(i.acl6In ? [`  Inbound access list ${i.acl6In}`] : []), ...(i.acl6Out ? [`  Outgoing access list ${i.acl6Out}`] : []),
    '  ND DAD is enabled, number of DAD attempts: 1', '  ND reachable time is 30000 milliseconds (using 30000)',
    ...(d.routing ? ['  ND advertised reachable time is 0 (unspecified)', '  ND advertised retransmit interval is 0 (unspecified)',
      ...(i.ra && d.v6routing ? ['  ND router advertisements are sent every 200 seconds', '  ND router advertisements live for 1800 seconds', '  ND advertised default router preference is Medium', ...hosts.split('\n').map((x) => '  ' + x.trim()).map((x) => x)]
        : ['  ND RAs are suppressed (periodic)']),
      ...(i.raNoPfx ? ['（RA 裡沒有放前綴 (no-advertise)：主機不能用 SLAAC 自己產生位址，也不知道這個網段就在同一條鏈路上）'] : i.raNoAuto ? ['（前綴的 A 旗標關掉了：主機不能用 SLAAC 自己產生位址）'] : [])] : []),
  ];
}

/** show ip bgp：只看某個鄰居時，adv = 送給它的（advertised-routes），不然是從它收到的 */
function bgpTable(st, d, only) {
  const b = d.rt.bgp;
  if (!b) return ['% BGP not active'];
  let rows = b.table;
  if (only && !only.adv) rows = rows.filter((r) => r.peerIp != null && fmtIp(r.peerIp) === only.ip);
  if (only && only.adv) {
    // 送給這個鄰居的：以這一台送出去的為準（對方因為 AS_PATH 迴圈或 inbound 的過濾丟掉的也算）
    const p = b.peers.find((x) => x.ip === only.ip);
    rows = ((p && p.adv) || []).map((r) => ({ ...r, best: true, nh: 0, lp: undefined, weight: 0, adv: true, sentPath: r.aspath })).sort((x, y) => (x.net >>> 0) - (y.net >>> 0) || x.bits - y.bits);
  }
  const o = [`BGP table version is ${10 + b.table.length}, local router ID is ${fmtIp(b.rid)}`, 'Status codes: s suppressed, d damped, h history, * valid, > best, i - internal,', '              r RIB-failure, S Stale, m multipath, b backup-path, f RT-Filter,',
    '              x best-external, a additional-path, c RIB-compressed,', 'Origin codes: i - IGP, e - EGP, ? - incomplete', 'RPKI validation codes: V valid, I invalid, N Not found', '',
    '     ' + pad('Network', 17) + pad('Next Hop', 20) + pad('Metric', 7) + pad('LocPrf', 7) + pad('Weight', 7) + 'Path'];
  let prev = null;
  for (const r of rows) {
    const k = r.net + '/' + r.bits;
    const net = k === prev ? '' : bgpNet(r);
    prev = k;
    // 第一欄：r = RIB-failure（路由表裡有管理距離更小的路）、* = 有效（下一站查得到）；> = 最佳；i = 從 iBGP 學到的
    const v = r.ribFail ? 'r' : r.valid === false ? ' ' : '*';
    o.push(` ${v}${r.best ? '>' : r.multi ? 'm' : ' '}${r.ibgp && !r.adv ? 'i' : ' '} ` + pad(net, 17) + pad(r.local || r.adv ? '0.0.0.0' : fmtIp(r.nh), 20) + pad(r.med != null ? String(r.med).padStart(6) : r.local ? '     0' : '', 7)
      + pad(!r.adv && r.lp != null && (r.lp !== 100 || r.ibgp) ? String(r.lp).padStart(6) : '', 7) + pad(String(r.weight || 0).padStart(6), 7) + ((r.adv ? r.sentPath : r.aspath).join(' ') + ' ' + (r.origin || 'i')).trim());
  }
  o.push('', `Total number of prefixes ${new Set(rows.map((r) => r.net + '/' + r.bits)).size} `);
  if (rows.some((r) => r.valid === false)) o.push('（第一欄沒有 * 的路：下一站在路由表裡查不到 (inaccessible)，不能當最佳路徑。從 iBGP 學到的路下一站不會變，往往是外面 ISP 的位址：在邊界路由器上 neighbor … next-hop-self）');
  if (rows.some((r) => r.ribFail)) o.push('（r：RIB-failure，路由表裡已經有同一個網段、管理距離更小的路（例如 OSPF 的 110 比 iBGP 的 200 小），這條沒有裝進路由表）');
  return o;
}
/** show ip bgp <網段>：每一條路的細節 */
function bgpEntry(st, d, ip, bits) {
  const b = d.rt.bgp;
  if (!b) return ['% BGP not active'];
  let rows = b.table.filter((r) => (bits != null ? r.bits === bits && r.net === netOf(ip, bits) : netOf(ip, r.bits) === r.net));
  if (bits == null && rows.length) { const L = Math.max(...rows.map((r) => r.bits)); rows = rows.filter((r) => r.bits === L); }
  if (!rows.length) return ['% Network not in table'];
  const r0 = rows[0], bi = rows.findIndex((r) => r.best);
  const who = (r) => { const x = Object.values(st.devices).find((y) => y.rt && y.rt.bgp && y.rt.bgp.rid === r.peerRid); return x; };
  const o = [`BGP routing table entry for ${fmtIp(r0.net)}/${r0.bits}, version ${10 + b.table.indexOf(r0)}`, `Paths: (${rows.length} available, ${bi >= 0 ? `best #${bi + 1}` : 'no best path'}, table default)`];
  // 最佳路徑會送給哪些鄰居：學到它的那一個不送；從 iBGP 學到的不送給其他 iBGP 鄰居（route reflector 例外）
  const best = rows.find((r) => r.best), cfgOf = (ip) => ((d.bgp || {}).neighbors || []).find((n) => n.ip === ip) || {};
  const sentTo = !best ? [] : b.peers.filter((p) => p.state === 'Established' && !(best.peerIp != null && fmtIp(best.peerIp) === p.ip) && !(best.ibgp && p.ibgp && !best.fromClient && !cfgOf(p.ip).rrClient));
  o.push(sentTo.length ? '  Advertised to update-groups:' : '  Not advertised to any peer', ...(sentTo.length ? ['     ' + sentTo.map((p) => p.ip).join('  ')] : []), '  Refresh Epoch 1');
  rows.forEach((r, k) => {
    o.push('  ' + (r.aspath.length ? r.aspath.join(' ') : 'Local') + (r.ibgp && r.fromClient ? ', (Received from a RR-client)' : ''));
    if (r.local) o.push('    0.0.0.0 from 0.0.0.0 (' + fmtIp(b.rid) + ')');
    else o.push(`    ${fmtIp(r.nh)}${r.valid === false ? ' (inaccessible)' : r.igp ? ` (metric ${r.igp})` : ''} from ${fmtIp(r.peerIp)} (${fmtIp(r.peerRid)})`);
    const flags = [r.valid !== false && 'valid', r.local ? 'sourced' : r.ibgp ? 'internal' : 'external', r.best && 'best'].filter(Boolean).join(', ');
    o.push(`      Origin ${{ i: 'IGP', e: 'EGP', '?': 'incomplete' }[r.origin] || 'IGP'}, metric ${r.med || 0}, localpref ${r.lp ?? 100}${r.weight ? `, weight ${r.weight}` : ''}, ${flags}`);
    if ((r.comm || []).length) o.push('      Community: ' + r.comm.map((c) => fmtComm(c, d.commNewFormat)).join(' '));
    if (r.originator != null) o.push(`      Originator: ${fmtIp(r.originator)}, Cluster list: ${(r.cluster || []).map(fmtIp).join(' ')}`);
    if (r.ribFail) o.push('      （RIB-failure：路由表裡有管理距離更小的路，這條沒有裝進去）');
    o.push('      rx pathid: 0, tx pathid: ' + (r.best ? '0x0' : '0'));
    if (!r.best && bi >= 0 && r.valid !== false) o.push(`      （沒有被選上：最佳路徑 #${bi + 1} 的 ${BEST_REASON(rows[bi], r)}）`);
    void who; void k;
  });
  if (rows.some((r) => r.valid === false)) o.push('', '（inaccessible：下一站在路由表裡查不到。iBGP 送路由時下一站不會變，通常是外面 ISP 的位址；在邊界路由器的 iBGP 鄰居上加 next-hop-self，或把那個網段放進 IGP）');
  return o;
}

// ───────────────────────── OSPF ─────────────────────────
/** 介面的 OSPF 驗證：沒有設定就不印；有開驗證卻沒有金鑰，用的是編號 0 的空金鑰 */
function ospfAuthLines(d, i, area) {
  const a = ospfAuthOf(d, i, area);
  if (a.t === 'none') return [];
  if (a.t !== 'md5') return ['  Simple password authentication enabled'];
  const k = i.ospfKey || {};
  return ['  Cryptographic authentication enabled', k.key ? `    Youngest key id is ${k.id}` : '      No key configured, using default key id 0'];
}

/** show ip ospf interface [介面] */
function ospfIfLines(st, d, only) {
  const o = [];
  for (const v of ospfViews(st, d)) {
    const ifs = (v.o2 && v.o2.ifs) || {}, rid = v.o2 ? v.o2.rid : null;
    const list = d.ifaces.filter((i) => ifs[i.id] && (!only || i === only));
    const who = (k) => { if (!k) return null; const [id, iid] = k.split('/'); const x = st.devices[id]; const i = x && x.ifaces.find((y) => y.id === iid); const xo = x && x.rt[ospfKeys(v.vrf).key]; return x && i ? { rid: xo ? xo.rid : null, ip: i.rt.ip } : null; };
    for (const i of list) {
      const f = ifs[i.id], nb = v.nbrs.filter((n) => n.iface === i.id), full = nb.filter((n) => n.state === 'full');
      const dr = who(f.dr), bdr = who(f.bdr);
      o.push(`${longIf(i.label)} is up, line protocol is up`, `  Internet Address ${fmtIp(i.rt.ip)}/${i.rt.bits}, Area ${f.area}, Attached via Network Statement`,
        `  Process ID ${v.pid}, Router ID ${rid != null ? fmtIp(rid) : '0.0.0.0'}, Network Type ${f.type === 'point-to-point' ? 'POINT_TO_POINT' : f.type === 'point-to-multipoint' ? 'POINT_TO_MULTIPOINT' : f.type === 'loopback' ? 'LOOPBACK' : 'BROADCAST'}, Cost: ${f.cost}`);
      if (f.type === 'loopback') { o.push('  Loopback interface is treated as a stub Host', ''); continue; }
      o.push(`  Transmit Delay is 1 sec, State ${f.state === 'P2P' ? 'POINT_TO_POINT' : f.state === 'P2MP' ? 'POINT_TO_MULTIPOINT' : f.state === 'PASSIVE' ? 'DR' : f.state}${f.type === 'broadcast' ? `, Priority ${f.prio}` : ''}`);
      if (f.type === 'broadcast' && dr) o.push(`  Designated Router (ID) ${fmtIp(dr.rid)}, Interface address ${fmtIp(dr.ip)}`);
      if (f.type === 'broadcast' && bdr) o.push(`  Backup Designated router (ID) ${fmtIp(bdr.rid)}, Interface address ${fmtIp(bdr.ip)}`);
      o.push(`  Timer intervals configured, Hello ${f.hello}, Dead ${f.dead}, Wait ${f.dead}, Retransmit 5`);
      if (f.passive) o.push('    No Hellos (Passive interface)');
      else o.push(`    Hello due in ${hms(f.hello - (st.clock % f.hello))}`);
      o.push(`  Neighbor Count is ${nb.length}, Adjacent neighbor count is ${full.length}`,
        ...full.map((n) => `    Adjacent with neighbor ${fmtIp(n.rid ?? n.ip)}${n.role === 'DR' ? '  (Designated Router)' : n.role === 'BDR' ? '  (Backup Designated Router)' : ''}`),
        ...ospfAuthLines(d, i, f.area), ...(i.mtu ? [`  （ip mtu ${i.mtu}：兩端的 MTU 要一樣，不然資料庫交換會卡在 EXSTART）`] : []),
        ...f.why.map((w) => `  （沒有成為鄰居：${w}）`), '');
    }
  }
  if (!o.length) return [only ? `%OSPF: OSPF not enabled on ${only.label}` : '（沒有任何介面啟用 OSPF）'];
  return o;
}

/** show ipv6 ospf interface [介面] */
function ospf6IfLines(st, d, only) {
  const p = d.rt.ospf6;
  if (!d.ospf6 || !p) return ['% 這台設備沒有在跑 OSPFv3'];
  if (p.norid) return ['%OSPFv3-4-NORTRID: Process 1 could not pick a router-id, please configure manually'];
  const o = [], TYPE = { 'point-to-point': 'POINT_TO_POINT', 'point-to-multipoint': 'POINT_TO_MULTIPOINT', loopback: 'LOOPBACK' };
  const who = (k) => { const [id, iid] = String(k || '').split('/'), x = st.devices[id], i = x && x.ifaces.find((y) => y.id === iid); return i && x.rt.ospf6 ? { rid: x.rt.ospf6.rid, ll: i.rt.v6.ll } : null; };
  for (const i of d.ifaces.filter((x) => p.ifs[x.id] && (!only || x === only))) {
    const f = p.ifs[i.id], nb = (d.rt.nbrs6 || []).filter((n) => n.iface === i.id), full = nb.filter((n) => n.state === 'full'), dr = who(f.dr), bdr = who(f.bdr);
    o.push(`${longIf(i.label)} is up, line protocol is up`, `  Link Local Address ${fmtIp6(i.rt.v6.ll).toUpperCase()}, Interface ID ${d.ifaces.indexOf(i) + 1}`,
      `  Area ${f.area}, Process ID 1, Instance ID 0, Router ID ${fmtIp(p.rid)}`, `  Network Type ${TYPE[f.type] || 'BROADCAST'}, Cost: ${f.cost}`);
    if (f.type === 'loopback') { o.push('  Loopback interface is treated as a stub Host', ''); continue; }
    o.push(`  Transmit Delay is 1 sec, State ${f.state === 'P2P' ? 'POINT_TO_POINT' : f.state === 'P2MP' ? 'POINT_TO_MULTIPOINT' : f.state === 'PASSIVE' ? 'DR' : f.state}${f.type === 'broadcast' ? `, Priority ${f.prio}` : ''}`);
    if (f.type === 'broadcast' && dr) o.push(`  Designated Router (ID) ${fmtIp(dr.rid)}, local address ${fmtIp6(dr.ll).toUpperCase()}`);
    if (f.type === 'broadcast' && bdr) o.push(`  Backup Designated router (ID) ${fmtIp(bdr.rid)}, local address ${fmtIp6(bdr.ll).toUpperCase()}`);
    o.push(`  Timer intervals configured, Hello ${f.hello}, Dead ${f.dead}, Wait ${f.dead}, Retransmit 5`, f.passive ? '    No Hellos (Passive interface)' : `    Hello due in ${hms(f.hello - (st.clock % f.hello))}`,
      `  Neighbor Count is ${nb.length}, Adjacent neighbor count is ${full.length}`,
      ...full.map((n) => `    Adjacent with neighbor ${fmtIp(n.rid)}${n.role === 'DR' ? '  (Designated Router)' : n.role === 'BDR' ? '  (Backup Designated Router)' : ''}`),
      ...f.why.map((w) => `  （沒有成為鄰居：${w}）`),
      ...(isTunIf(i) && tunMode(i) === 'ipsec' && !nb.length ? ['  （tunnel mode ipsec ipv4 只載送 IPv4 的封包：OSPFv3 的 Hello 是 IPv6，送不出去）'] : []), '');
  }
  return o.length ? o : [only ? `%OSPFv3: OSPF not enabled on ${only.label}` : '（沒有任何介面啟用 OSPFv3：介面上 ipv6 ospf 1 area <區域>）'];
}

/** 這台設備的每一個 IPv4 OSPF 程序：設定、執行狀態、鄰居、資料庫（全域的排第一個） */
function ospfViews(st, d) {
  return ospfProcs(d).map(({ vrf, pid, c }) => { const k = ospfKeys(vrf); return { vrf, pid, c, ns: k.ns, o2: d.rt[k.key], nbrs: d.rt[k.nkey] || [], db: st.rt.ospf }; });
}
/** 區域種類的統計：「2 normal 1 stub 0 nssa」 */
function areaCounts(v, areas) {
  const k = (a) => (v.o2 && v.o2.kinds ? v.o2.kinds[a] : ospfAreaType(v.c, a)) || 'normal';
  const n = (t) => areas.filter((a) => k(a) === t).length;
  return `${n('normal')} normal ${n('stub')} stub ${n('nssa')} nssa`;
}
/** show ip ospf：一個程序 */
function ospfProcLines(st, d, v) {
  const o2 = v.o2, c = v.c, areas = o2.areas || [];
  const dom = v.db && (v.db.domain || {})[o2.id], same = (id) => ((v.db && v.db.domain) || {})[id] === dom;
  const ext5 = v.db ? Object.entries(v.db.exts || {}).filter(([id]) => same(id)).reduce((n, [, l]) => n + l.length, 0) + (v.db.translated || []).filter((x) => same(x.by)).length : 0;
  const hasNormal = areas.some((a) => ((o2.kinds || {})[a] || 'normal') === 'normal');
  return [` Routing Process "ospf ${v.pid}" with ID ${o2.rid != null ? fmtIp(o2.rid) : '0.0.0.0'}`,
    ...(v.vrf ? [`   Domain ID type 0x0005, value 0.0.0.${v.pid}`] : []),
    ' Start time: 00:00:12.345, Time elapsed: ' + hms(st.clock + 273600),
    ...(o2.pending ? [` （設定了新的 router-id ${c.ospfRid}，但要 clear ip ospf process 才會生效）`] : []),
    ' Supports only single TOS(TOS0) routes', ' Supports opaque LSA', ' Supports Link-local Signaling (LLS)', ' Supports area transit capability', ' Supports NSSA (compatible with RFC 3101)',
    ...(v.vrf ? [` Connected to MPLS VPN Superbackbone, VRF ${v.vrf}`] : []),
    ...(o2.abr && o2.asbr ? [' It is an area border and autonomous system boundary router'] : o2.abr ? [' It is an area border router'] : o2.asbr ? [' It is an autonomous system boundary router'] : []),
    ...(o2.asbr && (c.ospfRedist || []).length ? [' Redistributing External Routes from,', ...(c.ospfRedist || []).map((r) => `    ${r.src}${r.as != null ? ' ' + r.as : ''}${r.metric != null ? ', metric ' + r.metric : ''}${r.type === 1 ? ', metric-type 1' : ''}, includes subnets in redistribution${r.rm ? ', route-map ' + r.rm : ''}`)] : []),
    ' Router is not originating router-LSAs with maximum metric', ' Initial SPF schedule delay 5000 msecs',
    ` Number of external LSA ${hasNormal ? ext5 : 0}`,
    ` Number of areas in this router is ${areas.length}. ${areaCounts(v, areas)}`, ` Reference bandwidth unit is ${+c.ospfRefBw || 100} mbps`,
    ...areas.flatMap((a) => {
      const n = Object.values(o2.ifs).filter((x) => x.area === a).length;
      const t = (o2.kinds || {})[a] || 'normal', ac = ospfAreaCfg(c, a);
      const kind = t === 'stub' ? [`        It is a stub area${ac.noSum ? ', no summary LSA in this area' : ''}`, ...(o2.abr ? [`          generates stub default route with cost ${ac.cost ?? 1}`] : [])]
        : t === 'nssa' ? [`        It is a NSSA area${ac.noSum ? ', no summary LSA in this area' : ''}`, ...((o2.translates || []).includes(a) ? ['        Perform type-7/type-5 LSA translation'] : []),
          ...(o2.abr && (ac.noSum || ac.nssaDef) ? [`          generates NSSA default route with cost ${ac.cost ?? 1}`] : [])] : [];
      return [`    Area ${a === 0 ? 'BACKBONE(0)' : a}`, `        Number of interfaces in this area is ${n}`, ...kind,
        `        Area has ${(c.ospfAreaAuth || {})[a] === 'md5' ? 'message digest authentication' : (c.ospfAreaAuth || {})[a] === 'plain' ? 'simple password authentication' : 'no authentication'}`,
        ...(c.ospfRanges || []).filter((r) => +r.area === a).map((r) => `        Area ranges are\n           ${fmtIp(r.net)}/${r.bits} Active ${r.noAdv ? 'DoNotAdvertise' : 'Advertise'}`).join('\n').split('\n').filter(Boolean)];
    })];
}
/** show ip ospf database：一個程序 */
function ospfDbLines(st, d, v, extDetail = false) {
  const o2 = v.o2, db = v.db;
  const age = (x) => String(((x * 7 + st.clock) % 1800) | 0).padStart(4);
  const seq = (x) => '0x800000' + (((x >>> 0) % 200) + 16).toString(16).toUpperCase().padStart(2, '0');
  const ck = (x) => '0x00' + ((x >>> 0) % 0xffff).toString(16).padStart(4, '0').toUpperCase();
  // 節點 id：全域的程序是設備 id，VRF 的程序是「設備@VRF」
  const split = (id) => { const k = id.indexOf('@'); return k < 0 ? [id, ''] : [id.slice(0, k), id.slice(k + 1)]; };
  const ridOf = (id) => { const [dv, vr] = split(id); return db.rid[id] ?? ((st.dyn['rid' + ospfKeys(vr).ns] || {})[dv] || {}).rid; };
  const lsdb = o2.lsdb || {}, dom = (db.domain || {})[o2.id];
  const sameDom = (id) => (db.domain || {})[id] === dom;
  const o = [`            OSPF Router with ID (${fmtIp(o2.rid)}) (Process ID ${v.pid})`];
  const kinds = o2.kinds || {};
  for (const a of o2.areas || []) {
    // 這個區域裡的路由器：每一台送一筆 Router LSA (Type 1)
    const inArea = new Set(lsdb[a] || []);
    const rs = Object.entries(db.stubs).filter(([id, l]) => inArea.has(id) && l.some((x) => x.area === a)).map(([id]) => id);
    o.push('', `		Router Link States (Area ${a})`, '', 'Link ID         ADV Router      Age         Seq#       Checksum Link count');
    for (const id of rs) { const r = ridOf(id); if (r == null) continue; o.push(pad(fmtIp(r), 16) + pad(fmtIp(r), 16) + pad(age(r), 12) + pad(seq(r), 11) + pad(ck(r), 9) + db.stubs[id].filter((x) => x.area === a).length); }
    // 有 DR 的廣播網段：DR 送一筆 Network LSA (Type 2)
    const nets = [];
    for (const id of inArea) { const [dv, vr] = split(id), x = st.devices[dv], xo = x && x.rt && x.rt[ospfKeys(vr).key]; if (!xo) continue; for (const i of x.ifaces) { const f = xo.ifs[i.id]; if (f && f.area === a && f.state === 'DR' && f.full) nets.push({ ip: i.rt.ip, rid: xo.rid }); } }
    if (nets.length) { o.push('', `		Net Link States (Area ${a})`, '', 'Link ID         ADV Router      Age         Seq#       Checksum'); for (const n of nets) o.push(pad(fmtIp(n.ip), 16) + pad(fmtIp(n.rid), 16) + pad(age(n.ip), 12) + pad(seq(n.ip), 11) + ck(n.ip)); }
    // ABR 送進這個區域的 Summary LSA (Type 3)：stub 區域裡會有一筆 0.0.0.0（預設路由）
    const sums = [];
    for (const b of db.abrs.filter((x) => inArea.has(x))) {
      const list = a === 0 ? Object.values(db.sumInto0[b] || {}) : Object.values(((db.sumOut[b] || {})[a]) || {});
      for (const x of list) sums.push({ ...x, rid: db.rid[b] });
    }
    if (sums.length) { o.push('', `		Summary Net Link States (Area ${a})`, '', 'Link ID         ADV Router      Age         Seq#       Checksum'); for (const x of sums) o.push(pad(fmtIp(x.net), 16) + pad(fmtIp(x.rid), 16) + pad(age(x.net), 12) + pad(seq(x.net), 11) + ck(x.net)); }
    // NSSA：區域裡的 ASBR 送的 Type-7
    const t7 = kinds[a] === 'nssa' ? ((db.type7 || {})[a] || []).filter((x) => inArea.has(x.asbr)) : [];
    if (t7.length) { o.push('', `		Type-7 AS External Link States (Area ${a})`, '', 'Link ID         ADV Router      Age         Seq#       Checksum Tag'); for (const x of t7) o.push(pad(fmtIp(x.net), 16) + pad(fmtIp(ridOf(x.asbr)), 16) + pad(age(x.net + 3), 12) + pad(seq(x.net + 3), 11) + pad(ck(x.net + 11), 9) + (x.tag || 0)); }
  }
  // Type-5：整個網域的一般區域都有同一份；只在 stub / NSSA 區域裡的路由器完全沒有
  const hasNormal = (o2.areas || []).some((a) => (kinds[a] || 'normal') === 'normal');
  const ext = hasNormal ? [...db.asbrs.filter(sameDom).flatMap((id) => ((db.exts || {})[id] || []).map((x) => ({ ...x, rid: db.rid[id] }))), ...(db.translated || []).filter((x) => sameDom(x.by)).map((x) => ({ ...x, rid: db.rid[x.by] }))] : [];
  // show ip ospf database external：每一筆 Type-5 的細節（是哪一台 ASBR 送的、metric 的種類、路由標籤）
  if (extDetail) {
    o.length = 1;
    if (!ext.length) return [...o, '', '（這個網域裡沒有 Type-5 的外部路由：沒有任何一台把別的來源重分配進 OSPF）'];
    o.push('', '\t\tType-5 AS External Link States');
    for (const x of ext) {
      o.push('', `  LS age: ${age(x.net + 1).trim()}`, '  Options: (No TOS-capability, DC, Upward)', '  LS Type: AS External Link', `  Link State ID: ${fmtIp(x.net)} (External Network Number )`, `  Advertising Router: ${fmtIp(x.rid)}`,
        `  LS Seq Number: ${seq(x.net + 1).slice(2)}`, `  Checksum: ${ck(x.net + 7)}`, '  Length: 36', `  Network Mask: /${x.bits}`,
        `        Metric Type: ${x.type === 1 ? '1 (Comparable directly to link state metric)' : '2 (Larger than any link state path)'}`, '        MTID: 0 ', `        Metric: ${x.metric} `,
        `        Forward Address: ${x.fa != null ? fmtIp(x.fa) : '0.0.0.0'}`, `        External Route Tag: ${x.tag || (x.def ? 1 : 0)}`);
    }
    return o;
  }
  if (ext.length) { o.push('', '\t\tType-5 AS External Link States', '', 'Link ID         ADV Router      Age         Seq#       Checksum Tag'); for (const x of ext) o.push(pad(fmtIp(x.net), 16) + pad(fmtIp(x.rid), 16) + pad(age(x.net + 1), 12) + pad(seq(x.net + 1), 11) + pad(ck(x.net + 7), 9) + (x.tag || (x.def ? 1 : 0))); }
  return o;
}
/** show ip protocols [vrf <名稱>]：這個路由表的 OSPF 程序 */
function protocolLines(st, d, vrf) {
  if (!d.routing) return ['% 這台設備沒有啟用 IP 路由'];
  const v = ospfViews(st, d).find((x) => x.vrf === vrf);
  const c = v && v.c;
  const stmts = (c && c.ospfNets) || [], on = d.ifaces.filter((i) => (i.vrf || '') === vrf && i.ospf && i.rt && i.rt.ip != null && ospfArea(d, i) != null);
  if (!c || (!stmts.length && !on.length)) return [vrf ? `（VRF ${vrf} 沒有啟用任何動態路由協定，路由表只有直連與靜態路由）` : '（沒有啟用任何動態路由協定，路由表只有直連與靜態路由）'];
  const rid = v.o2 ? v.o2.rid : vrf ? null : routerId(d), wild = (b) => fmtIp(b === 0 ? 0xffffffff : ((1 << (32 - b)) - 1) >>> 0);
  const areas = (v.o2 || {}).areas || [0];
  const mine = (i) => (i.vrf || '') === vrf && ospfArea(d, i) != null;
  return [...(vrf ? [`Routing Protocol is "ospf ${v.pid}"`] : ['*** IP Routing is NSF aware ***', '', 'Routing Protocol is "ospf 1"']), '  Outgoing update filter list for all interfaces is not set', '  Incoming update filter list for all interfaces is not set',
    `  Router ID ${rid != null ? fmtIp(rid) : '0.0.0.0'}`, ...(v.o2 && v.o2.asbr ? ['  It is an autonomous system boundary router'] : []), `  Number of areas in this router is ${areas.length}. ${areaCounts(v, areas)}`, `  Maximum path: ${+c.ospfMaxPaths || 4}`, '  Routing for Networks:',
    ...stmts.map((n) => `    ${fmtIp(n.net)} ${wild(n.bits)} area ${+(n.area || 0)}`),
    ...(d.ifaces.some((i) => mine(i) && ospfPassive(d, i) && !isLoopback(i)) ? ['  Passive Interface(s):', ...d.ifaces.filter((i) => mine(i) && ospfPassive(d, i) && !isLoopback(i)).map((i) => '    ' + longIf(i.label))] : []),
    ...on.filter((i) => !stmts.some((n) => (i.rt.ip >>> (32 - n.bits || 0)) === (n.net >>> (32 - n.bits || 0)))).map((i) => `    ${longIf(i.label)}`),
    ...((c.ospfRedist || []).length ? [`  Redistributing: ${(c.ospfRedist || []).map((r) => r.src + (r.as != null ? ' ' + r.as : '')).join(', ')}`] : []),
    '  Routing Information Sources:', '    Gateway         Distance      Last Update',
    ...v.nbrs.filter((n) => n.state === 'full').map((n) => `    ${pad(fmtIp(n.rid ?? n.ip), 16)}${pad((c.ospfDist || {}).intra || 110, 14)}${hms(Math.min(st.clock, 3600))}`),
    ...((c.ospfDistOut || []).length ? ['  Outgoing update filter list for all interfaces is not set', ...c.ospfDistOut.map((f) => `    ${f.src || 'redistributed routes'} filtered by ${f.pl ? '(prefix-list) ' + f.pl : f.acl}`)] : []),
    ...(c.ospfDistIn ? [`  Incoming routes filtered by ${c.ospfDistIn.rm ? 'route-map ' + c.ospfDistIn.rm : 'prefix-list ' + c.ospfDistIn.pl}（distribute-list … in）`] : []),
    c.ospfDist ? `  Distance: intra-area ${c.ospfDist.intra || 110} inter-area ${c.ospfDist.inter || 110} external ${c.ospfDist.ext || 110}` : '  Distance: (default is 110)'];
}

// ───────────────────────── QoS ─────────────────────────
const bps = (mbps) => String(Math.round(mbps * 1e6));
/** show policy-map interface：每個 class 的流量與丟棄，數字來自目前在跑的背景流量與通話 */
function policyIfLines(st, d, i) {
  const o = [` ${longIf(i.label)} `, ''];
  for (const [dir, name] of [['input', i.qosIn], ['output', i.qosOut]]) {
    if (!name) continue;
    const pm = (d.policyMaps || {})[name] || [];
    o.push(`  Service-policy ${dir}: ${name}`, '');
    // 這個介面送出去的方向：找出對應的那一段線路與它的負載
    const l = st.rt.links[d.id + ':' + i.bind.port];
    const h = l && { cable: l.cable, from: d.id, fromPort: i.bind.port, to: l.dev, toPort: l.port, tag: i.bind.t === 'sub' ? i.bind.vlan : null };
    const eg = dir === 'output' && h ? egressOf(st, h) : null;
    const q = h ? (st.rt.qload || {})[h.cable + '>' + h.to] : null;
    const offered = q ? q.offered : 0, fixed = q ? q.fixed / 1000 : 0;
    void offered;
    const rate = eg ? eg.rate : 0;
    const cong = eg && q && q.elastic.length && offered >= rate * 0.98;
    const drops = (st.dyn && st.dyn.qdrop) || {}, dk = h ? h.cable + '>' + h.to : '';
    const classLines = (list, ind, base) => {
      for (const c of list) {
        // 整形整個介面的 parent：整個介面的量；其他 class：分到這個 class 的 TCP 速率加上語音
        const by = (c.shape && eg && eg.shape != null) || (!eg || !eg.queues) ? { n: q ? q.elastic.length : 0, fixed: q ? q.fixed : 0, rate: q ? q.rate : 0 } : (q && q.byCls[c.cls]) || { n: 0, fixed: 0, rate: 0 };
        const off = by.rate + by.fixed / 1000;
        const p = c.fq ? 0.002 : Math.min(0.12, 0.02 + 0.015 * by.n);
        const drop = cong && by.n && !c.priority && !c.shape ? by.rate * p : 0;
        const total = drops[dk + '|' + (eg && eg.queues ? c.cls : 'fifo')] || 0;
        o.push(`${ind}Class-map: ${c.cls} (match-${c.cls === 'class-default' ? 'any' : (d.classMaps[c.cls] || {}).any ? 'any' : 'all'})  `,
          `${ind}  30 second offered rate ${bps(off)} bps, drop rate ${bps(drop)} bps`);
        if (c.cls === 'class-default') o.push(`${ind}  Match: any `);
        else for (const r of (d.classMaps[c.cls] || { rules: [] }).rules) o.push(`${ind}  Match: ${r.t === 'dscp' ? ` dscp ${r.v.map((x) => `${dscpName(x)} (${x})`).join(' ')}` : r.t === 'acl' ? `access-group name ${r.v}` : r.t === 'protocol' ? `protocol ${r.v}` : r.t === 'cos' ? `cos ${r.v.join(' ')}` : 'any'}`);
        if (c.priority) o.push(`${ind}  Priority: ${c.priority.kbps ? c.priority.kbps + ' kbps' : `${c.priority.pct}% (${Math.round((base * c.priority.pct) / 100 * 1000)} kbps)`}, burst bytes 1500, b/w exceed drops: 0`, '');
        else if ((c.bandwidth || c.fq || c.cls === 'class-default') && !c.child) { // 有子政策的 parent：佇列在子政策裡
          o.push(`${ind}  Queueing`, `${ind}  queue limit ${c.qlimit || QLIMIT} packets`, `${ind}  (queue depth/total drops/no-buffer drops) ${cong && by.n && !c.fq ? Math.round((c.qlimit || QLIMIT) * 0.7) : cong && by.n ? 2 : 0}/${total}/0`);
          if (c.bandwidth) o.push(`${ind}  bandwidth ${c.bandwidth.kbps ? c.bandwidth.kbps + ' kbps' : c.bandwidth.rpct ? 'remaining ' + c.bandwidth.rpct + '%' : c.bandwidth.pct + '%'}`);
          if (c.fq) o.push(`${ind}  Fair-queue: per-flow queue limit 16 packets`);
          o.push('');
        }
        if (c.set) o.push(`${ind}  QoS Set`, `${ind}    dscp ${dscpName(c.set.dscp)}`, '');
        if (c.shape) { const cir = Math.round(shapeMbps(c, eg ? eg.phys : 1000) * 1e6); o.push(`${ind}  shape (average) cir ${cir}, bc ${Math.round(cir / 250)}, be ${Math.round(cir / 250)}`, `${ind}  target shape rate ${cir}`, ''); }
        if (c.child && (d.policyMaps || {})[c.child]) { o.push(`${ind}  Service-policy : ${c.child}`, ''); classLines(d.policyMaps[c.child], ind + '    ', c.shape ? shapeMbps(c, eg ? eg.phys : 1000) : base); }
      }
    };
    classLines(pm, '    ', dir === 'output' ? rate : offered);
    if (dir === 'output' && eg && eg.cir) o.push(`    （這條線是營運商的線路，合約頻寬 ${eg.cir} Mbps${eg.shape && eg.shape <= eg.cir ? '：已經整形到合約以內，不會被營運商丟封包' : '：送出去的量超過的話，營運商那一端會直接丟掉'}）`);
    void fixed;
  }
  return o;
}
function mlsQosLines(st, d, p) {
  const pc = d.sw.ports[p.id], tr = portTrust(st, d, p.id);
  const l = st.rt.links[d.id + ':' + p.id], x = l && st.devices[l.dev];
  return [longIf(p.label), `trust state: ${!(d.sw.qos && d.sw.qos.on) ? 'not trusted' : tr === 'none' ? 'not trusted' : 'trust ' + tr}`, `trust mode: ${pc.qosTrust ? 'trust ' + pc.qosTrust : 'not trusted'}`,
    `trust enabled flag: ${tr !== 'none' ? 'ena' : 'dis'}`, 'COS override: dis', 'default COS: 0', 'DSCP Mutation Map: Default DSCP Mutation Map', `Trust device: ${pc.trustDevice || 'none'}`, 'qos mode: port-based',
    ...(pc.trustDevice && tr === 'none' && d.sw.qos && d.sw.qos.on ? [`（trust device cisco-phone：${x ? x.name : '對面'} 不是 Cisco 的 IP 電話（或 CDP 沒有開），所以不信任）`] : []),
    ...(d.sw.qos && d.sw.qos.on && !pc.qosTrust ? ['（這個埠沒有 trust：收到的封包 DSCP 一律改成 0）'] : [])];
}

/** show version：跑的是哪一個版本、從哪一個映像檔開機 */
/** show version 的最後一行：這一次開機用的 config-register，和下次開機要用的不一樣時括號裡寫出來 */
function confregLine(st, d) {
  const x = (n) => hex4(n).replace('0X', '0x');
  const c = (st.dyn && st.dyn.clk && st.dyn.clk[d.id]) || {}, next = confregOf(d), cur = d.kind === 'router' && c.confreg != null ? c.confreg : next;
  return `Configuration register is ${x(d.kind === 'router' ? cur : 0x102)}${d.kind === 'router' && cur !== next ? ` (will be ${x(next)} at next reload)` : ''}`;
}
function versionLines(st, d) {
  ensureFlash(d);
  const p = PLATFORM[d.model], fw = d.fw || {}, fs = fsName(d);
  if (p === 'n9k') {
    // Last reset：關卡開始之後 reload 過就有時間與原因；沒有（或斷電）是 Unknown
    const up = uptimeOf(st, d), h = (((st.dyn && st.dyn.clk && st.dyn.clk[d.id]) || {}).hist || []).at(-1), t = deviceTime(st, d);
    const x = h && h.clean ? new Date(t.ms + t.tz.off * 3600000 - ((st.clock || 0) - h.end) * 1000).toUTCString().match(/^(\w+), (\d+) (\w+) (\d+) ([\d:]+)/) : null;
    return [...nxosVersion(d, { chassis: nxChassis(d), name: host(d), up, last: x && `${Math.round((h.end * 7919 % 1000) * 1000)} usecs after ${x[1]} ${x[3]} ${String(+x[2]).padStart(2)} ${x[5]} ${x[4]}` }),
      ...(d.flash ? [`（${fs} 已經用了 ${Math.round(flashUsed(d) / 1048576)} MB / ${Math.round(d.flash.size / 1048576)} MB）`] : [])];
  }
  const xeVer = (fw.image || '').match(/\.(\d+\.\d+\.\d+\w*)\.SPA/) || (fw.mode === 'install' && d.flash && d.flash.files['packages.conf'] ? [0, imgTag(d.flash.files['packages.conf'].img)] : null);
  // 開頭：IOS XE 先一行「Cisco IOS XE Software, Version 17.09.05a」，接著跟 IOS 一樣是 sysDescr 那四行（軟體名稱、Technical Support、Copyright、Compiled：engine/files.js 的 iosBanner）
  const head = [...(xeVer ? [`Cisco IOS XE Software, Version ${xeVer[1]}`] : []), ...iosHead(p, fw.ver)];
  return [...head, '', `${host(d)} uptime is ${upText(uptimeOf(st, d))}`, 'System returned to ROM by reload',
    `System image file is "${fs}:${fw.image}"`, '', `cisco ${CATALOG[d.model].title.replace(/^Cisco /, '')} processor with 4194304K bytes of memory.`,
    `${d.ports.length} Gigabit Ethernet interfaces`, ...(d.flash ? [`${Math.round(d.flash.size / 1024)}K bytes of ${fs === 'flash' ? 'flash-simulated non-volatile configuration memory' : 'flash memory at bootflash:'}.`] : []), '',
    confregLine(st, d), ...(p === 'cat9k' ? ['', 'Switch Ports Model              SW Version        SW Image              Mode', '------ ----- -----              ----------        ----------            ----',
      `*    1 ${String(d.ports.length).padEnd(5)} ${'C9300-24T'.padEnd(18)} ${(xeVer ? xeVer[1] : fw.ver).padEnd(17)} ${'CAT9K_IOSXE'.padEnd(21)} ${fw.mode === 'install' ? 'INSTALL' : 'BUNDLE'}`] : []),
    ...(d.flash ? [`（${fs} 已經用了 ${Math.round(flashUsed(d) / 1048576)} MB / ${Math.round(d.flash.size / 1048576)} MB）`] : [])];
}
void IMAGES;

/** show monitor [session n] */
function monitorLines(d, only, st) {
  const span = (d.sw && d.sw.span) || {};
  const lab = (pid) => (d.ports.find((p) => p.id === pid) || {}).label || pid;
  const ids = Object.keys(span).filter((k) => only == null || k === String(only));
  if (!ids.length) return [only == null ? '（沒有設定任何 SPAN session）' : `% Session ${only} does not exist`];
  const o = [];
  for (const k of ids) {
    const s = span[k], src = Object.entries(s.src || {});
    const list = (dir) => src.filter(([, v]) => v === dir).map(([p]) => lab(p)).join(',');
    const type = s.dstVlan != null ? 'Remote Source Session' : s.srcVlan != null ? 'Remote Destination Session' : 'Local Session';
    o.push(`Session ${k}`, '---------', `Type                   : ${type}`,
      ...(s.srcVlan != null ? [`Source RSPAN VLAN      : ${s.srcVlan}`] : ['Source Ports           :', ...(['both', 'rx', 'tx'].filter((x) => list(x)).map((x) => `    ${pad({ both: 'Both', rx: 'RX Only', tx: 'TX Only' }[x], 19)}: ${list(x)}`))]),
      ...(s.dstVlan != null ? [`Dest RSPAN VLAN        : ${s.dstVlan}`] : [`Destination Ports      : ${s.dst ? lab(s.dst) : ''}`, '    Encapsulation      : Native', '          Ingress      : Disabled']), '');
    if (s.dstVlan != null && st) { const r = rspanReach(st, d.id, s.dstVlan); if (!r.targets.length) o.push(...r.why.map((w) => `（鏡像送不到任何目的埠：${w}）`), ''); }
  }
  return o;
}

/** show interfaces <名稱>：一個連接埠的完整狀態與計數器 */
function ifaceDetail(st, d, p) {
  const pc = d.sw && d.sw.ports[p.id], i = d.ifaces.find((x) => x.bind.t === 'port' && x.bind.port === p.id);
  const up = !!st.rt.links[d.id + ':' + p.id], err = d.rt.err && d.rt.err[p.id];
  const admin = (pc && pc.shut) || (i && i.shut);
  const L = longIf(p.label);
  const state = admin ? 'is administratively down, line protocol is down (disabled)' : err ? 'is down, line protocol is down (err-disabled)'
    : d.sw && spanDest(d, p.id) ? `is up, line protocol is down (monitoring)` : up && poSusp(d, p.id) ? 'is up, line protocol is down (suspended)' : up ? `is up, line protocol is up${pc ? ' (connected)' : ''}` : `is down, line protocol is down${pc ? ' (notconnect)' : ''}`;
  const mac = (i && i.rt && i.rt.mac) || (d.ifaces.find((x) => x.rt && x.rt.mac) || { rt: {} }).rt.mac || '0000.0000.0000';
  const li = up && linkInfo(st, d.id, p.id), cfg = phyConfig(d, p.id);
  const c = counters(st, d.id, p.id), clr = clearedAt(st, d.id, p.id);
  const ago = (t) => (t == null ? 'never' : hms(st.clock - t));
  const speed = li ? li.speed : cfg.speed || (p.media === 'rj45' ? 1000 : 10000);
  const dup = li ? (li.duplex === 'half' ? 'Half-duplex' : 'Full-duplex') : cfg.duplex === 'half' ? 'Half-duplex' : 'Auto-duplex';
  const load = (bps) => Math.max(1, Math.min(255, Math.round((bps / (speed * 1e6)) * 255)));
  const inErr = c.crc + c.runts + (c.giants || 0);
  const mtu = pc ? (pc.mode === 'routed' && i ? ipMtu(st, d, i) : l2Mtu(st, d, p.id)) : i ? (+i.l2mtu || 1500) : 1500;
  return [`${L} ${state}`,
    `  Hardware is ${p.media === 'rj45' ? 'Gigabit Ethernet' : 'Ten Gigabit Ethernet'}, address is ${dotMac(mac)} (bia ${dotMac(mac)})`,
    ...(i && i.rt && i.rt.ip != null ? [`  Internet address is ${fmtIp(i.rt.ip)}/${i.rt.bits}`] : []),
    `  MTU ${mtu} bytes, BW ${i ? eigrpBw(st, d, i) : speed * 1000} Kbit/sec, DLY ${i ? eigrpDly(st, d, i) : 10} usec,`,
    `     reliability ${inErr && c.ip ? Math.max(1, Math.round(255 * (1 - Math.min(1, inErr / Math.max(1, c.ip + inErr))))) : 255}/255, txload ${load(c.outRate)}/255, rxload ${load(c.inRate)}/255`,
    '  Encapsulation ARPA, loopback not set', '  Keepalive set (10 sec)',
    `  ${dup}, ${speed >= 1000 ? speed / 1000 + '000' : speed}Mb/s, media type is ${p.media === 'rj45' ? '10/100/1000BaseTX' : (() => { const x = xcvrAt(st, d, p.id, fiberLink); return x ? MEDIA_TYPE[x.pn] || x.pn : p.media === 'qsfpdd' ? 'QSFP-DD 400G CU' : p.media === 'qsfp' ? 'QSFP 100G CU' : 'SFP-10GBase-CU'; })()}`,
    `  Last input ${ago(c.lastIn)}, output ${ago(c.lastOut)}, output hang never`,
    `  Last clearing of "show interface" counters ${clr == null ? 'never' : hms(st.clock - clr)}`,
    '  Input queue: 0/75/0/0 (size/max/drops/flushes); Total output drops: 0', '  Queueing strategy: fifo', '  Output queue: 0/40 (size/max)',
    `  5 minute input rate ${c.inRate} bits/sec, ${c.inPps} packets/sec`, `  5 minute output rate ${c.outRate} bits/sec, ${c.outPps} packets/sec`,
    `     ${c.ip} packets input, ${c.ib} bytes, 0 no buffer`, `     Received ${c.ibc + c.imc} broadcasts (${c.imc} multicasts)`,
    `     ${c.runts} runts, ${c.giants || 0} giants, 0 throttles`, `     ${inErr} input errors, ${c.crc} CRC, 0 frame, 0 overrun, 0 ignored`,
    `     0 watchdog, ${c.imc} multicast, 0 pause input`, '     0 input packets with dribble condition detected',
    `     ${c.op} packets output, ${c.ob} bytes, 0 underruns`, `     ${c.late} output errors, ${c.coll} collisions, 1 interface resets`,
    '     0 unknown protocol drops', `     0 babbles, ${c.late} late collision, 0 deferred`, '     0 lost carrier, 0 no carrier, 0 pause output', '     0 output buffer failures, 0 output buffers swapped out',
    ...(c.giants ? ['', `（giants 是比這個埠的 MTU（${mtu}）還大的訊框，被直接丟掉：對面、或同一台交換器上封包進來的那個埠開了 Jumbo Frame，這個埠沒有）`] : []),
    ...(c.crc || c.late ? ['', `（${c.crc ? 'CRC 錯誤與 runts 代表收到的訊框是壞的' : ''}${c.crc && c.late ? '；' : ''}${c.late ? 'late collision 代表這一端是半雙工，卻在訊框送到一半之後才撞到' : ''} — 典型的 duplex mismatch 或線路品質問題）`] : [])];
}

/** show interfaces <子介面 | VLAN 介面 | Loopback>：沒有自己的實體埠，狀態跟著底下的埠 / VLAN 走 */
const isVirtIf = (i) => ['sub', 'svi', 'loop'].includes(i.bind.t) && !!i.rt && i.rt.active !== false;
function virtIfDetail(st, d, i) {
  const t = i.bind.t, up = !!i.rt.link, L = t === 'svi' ? 'Vlan' + i.bind.vlan : longIf(i.label);
  const pp = t === 'sub' && d.ports.find((p) => p.id === i.bind.port), par = t === 'sub' && d.ifaces.find((x) => x.bind.t === 'port' && x.bind.port === i.bind.port);
  const adm = i.shut || (par && par.shut);
  const mac = i.rt.mac || (d.ifaces.find((x) => x.rt && x.rt.mac) || { rt: {} }).rt.mac || '0000.0000.0000';
  const hw = t === 'loop' ? 'Loopback' : t === 'svi' ? 'Ethernet SVI' : pp && pp.media === 'rj45' ? 'Gigabit Ethernet' : 'Ten Gigabit Ethernet';
  return [`${L} is ${adm ? 'administratively down' : up ? 'up' : 'down'}, line protocol is ${!adm && up ? 'up' : 'down'}`,
    `  Hardware is ${hw}${t === 'loop' ? '' : `, address is ${dotMac(mac)} (bia ${dotMac(mac)})`}`,
    ...(i.desc ? [`  Description: ${i.desc}`] : []),
    ...(i.rt.ip != null ? [`  Internet address is ${fmtIp(i.rt.ip)}/${i.rt.bits}`] : []),
    `  MTU ${t === 'loop' ? 1514 : ipMtu(st, d, i)} bytes, BW ${eigrpBw(st, d, i)} Kbit/sec, DLY ${eigrpDly(st, d, i)} usec,`,
    '     reliability 255/255, txload 1/255, rxload 1/255',
    t === 'loop' ? '  Encapsulation LOOPBACK, loopback not set' : t === 'svi' ? '  Encapsulation ARPA, loopback not set' : i.bind.vlan == null ? '  Encapsulation ARPA, loopback not set' : `  Encapsulation 802.1Q Virtual LAN, Vlan ID  ${i.bind.vlan}.`,
    ...(t === 'loop' ? ['  Keepalive set (10 sec)'] : ['  ARP type: ARPA, ARP Timeout 04:00:00', '  Keepalive not supported']),
    '  Last clearing of "show interface" counters never',
    ...(t === 'sub' && i.bind.vlan == null ? ['（還沒有 encapsulation dot1Q：這個子介面不知道自己是哪個 VLAN，不能設 IP 位址，也收不到封包）'] : []),
    ...(t === 'sub' && !adm && !up && i.bind.vlan != null ? [`（子介面跟著實體埠走：${longIf(pp ? pp.label : i.bind.port)} 沒有 up）`] : [])];
}

/** 這台設備能不能送 IPv6：有介面啟用了 IPv6 才行。不行的話印出 IOS 的錯誤訊息 */
function v6Ready(st, d, print) {
  if (st.v6 && d.ifaces.some((i) => i.rt && i.rt.v6 && i.rt.v6.ll != null)) return true;
  print('% Unrecognized host or address, or protocol not running.', 'bad');
  print('  ↳ 這台設備沒有任何介面啟用 IPv6（介面上要有 ipv6 address … 或 ipv6 enable）', 'hint');
  return false;
}
/** IOS 的 IPv6 ping：ping <IPv6 位址>、ping ipv6 <位址> [source <介面 | 位址>] */
function ping6Lines(app, d, target, print, line) {
  const st = app.state, ip = parseIp6(target || '');
  if (ip == null) { print('% 用法：ping ipv6 <IPv6 位址> [size <位元組>] [source <介面 | IPv6 位址>]', 'warn'); return; }
  if (!v6Ready(st, d, print)) return;
  // source <介面 | 位址>：用哪個位址當來源；size：整個 IPv6 封包的大小（含 40 位元組的標頭，預設 100）
  const words = line.trim().split(/\s+/), so = words.findIndex((w, k) => k > 1 && 'source'.startsWith(w.toLowerCase()) && w.length >= 2);
  const sz = words.findIndex((w, k) => k > 1 && 'size'.startsWith(w.toLowerCase()) && w.length >= 2), size = sz > 0 ? +words[sz + 1] : 100;
  if (!(Number.isInteger(size) && size >= 48 && size <= 18024)) { print('% 用法：ping ipv6 <IPv6 位址> size <48-18024>', 'warn'); return; }
  let src;
  if (so > 0) {
    const nm = words[so + 1] || '', a = parseIp6(nm), sub = nm.match(/\.(\d+)$/);
    const p = a == null && portByName(d, nm.replace(/\.\d+$/, ''));
    const si = a != null ? d.ifaces.find((x) => x.rt && x.rt.v6 && (x.rt.v6.ll === a || x.rt.v6.addrs.some((y) => y.ip === a)))
      : /^lo/i.test(nm) ? d.ifaces.find((x) => isLoopback(x) && x.bind.n === +(nm.match(/(\d+)$/) || [])[1])
        : p && d.ifaces.find((x) => x.bind.port === p.id && (sub ? x.bind.t === 'sub' && x.id === `${p.id}.${+sub[1]}` : x.bind.t === 'port'));
    const v = si && si.rt && si.rt.v6;
    if (!v || v.ll == null) { print('% Invalid source. Must use IPv6 address or full interface name without spaces (e.g. Serial0/1)', 'warn'); return; }
    src = a != null ? a : v.addrs[0] ? v.addrs[0].ip : v.ll;
  }
  const opt = { ...(src != null ? { src } : {}), ...(size !== 100 ? { size } : {}) };
  // 五個封包一個一個送。有人收到 Packet Too Big、記下路徑 MTU 的那一個會掉（來源收到的印 B，回程才掉的印 .），下一個就照新的 MTU 切小：最多看到第三個就知道後面的結果
  let r, first = null;
  const log = [], hops = [], lost = [];
  for (let n = 1; n <= 3; n++) {
    r = transact6(st, d.id, ip, { ...opt, seq: n });
    log.push(...r.log); hops.push(...r.hops);
    if (r.ok || !r.learned) break;
    const b = !!(r.unr && r.unr.code === 'P');
    if (b && !first) first = r;
    lost.push(b ? 'B' : '.');
    if (n === 3) lost.pop();
  }
  const big = lost.length > 0;
  app.showTrace(`${d.name}# ${line}`, log, hops, r);
  print('Type escape sequence to abort.', 'dim');
  print(`Sending 5, ${size}-byte ICMP Echos to ${fmtIp6(ip).toUpperCase()}, timeout is 2 seconds:`);
  if (src != null) print(`Packet sent with a source address of ${fmtIp6(src).toUpperCase()}`);
  // 自己的路由表裡就沒有往那裡的路：一個都送不出去
  if (!r.ok && r.failDev === d.id && r.failCode === 'N') {
    print('');
    print('% No valid route for destination', 'bad');
    print('Success rate is 0 percent (0/1)');
    print('  ↳ ' + r.reason, 'hint');
    return;
  }
  // 路上的路由器回了 ICMPv6 錯誤：U 沒有路由、A 被 ACL 擋掉、H 問不到那個位址、T Hop Limit 用完
  const u = r.unr, ch = u ? { N: 'U', A: 'A', H: 'H', T: 'T', P: 'B' }[u.code] : '.';
  const rest = 5 - lost.length, got = r.ok ? rest : 0;
  print(lost.join('') + (r.ok ? '!'.repeat(rest) : u && u.code === 'H' ? '.H.H.'.slice(0, rest) : ch.repeat(rest)), r.ok && !big ? 'ok' : r.ok ? 'warn' : 'bad');
  const t = r.ok ? pingStats(st, r, got, size + 18) : null;
  print(`Success rate is ${got * 20} percent (${got}/5)${r.ok ? `, round-trip min/avg/max = ${iosMs(t.min)}/${iosMs(t.avg)}/${iosMs(t.max)} ms` : ''}`);
  if (first) print(`（B 代表 ${fmtIp6(first.unr.from).toUpperCase()} 回了 ICMPv6 Packet Too Big：${size} 位元組的封包比它下一段的 MTU（${first.unr.mtu}）大，IPv6 的路由器不會分段。這台記下路徑 MTU 之後，後面的封包自己先切成幾片再送 —— show ipv6 mtu 看得到）`, 'hint');
  if (lost.includes('.') && r.ok) print('（前面的 . ：封包到了，但是一樣大的回應在回程被丟掉 —— Packet Too Big 是回給對方的，它記下路徑 MTU 之後，下一個回應才會自己切小）', 'hint');
  if (u) print(`（${ch} 代表 ${fmtIp6(u.from).toUpperCase()} 回了 ICMPv6 ${{ N: 'Destination Unreachable（no route to destination：它沒有往這裡的路由）', A: 'Destination Unreachable（administratively prohibited：被 ACL 擋掉）', H: 'Destination Unreachable（address unreachable：它在自己的網段上問不到這個位址）。中間的 . 是它要先用 Neighbor Solicitation 問三次（3 秒）才放棄，比 ping 等的 2 秒還久', T: 'Time Exceeded（Hop Limit 用完了，路上有迴圈）', P: `Packet Too Big（封包比它下一段的 MTU ${u.mtu} 大）` }[u.code]}）`, 'hint');
  if (!r.ok) print('  ↳ ' + r.reason, 'hint');
}
/** source <介面 | 位址> 指到的介面（traceroute 用）：找不到就是 null */
function sourceIface(d, nm, v6) {
  const a = v6 ? parseIp6(nm) : parseIp(nm), sub = nm.match(/\.(\d+)$/);
  const p = a == null && portByName(d, nm.replace(/\.\d+$/, ''));
  if (a != null) return d.ifaces.find((x) => x.rt && (v6 ? x.rt.v6 && (x.rt.v6.ll === a || x.rt.v6.addrs.some((y) => y.ip === a)) : x.rt.ip === a)) || null;
  if (/^lo/i.test(nm)) return d.ifaces.find((x) => isLoopback(x) && x.bind.n === +(nm.match(/(\d+)$/) || [])[1]) || null;
  return (p && d.ifaces.find((x) => x.bind.port === p.id && (sub ? x.bind.t === 'sub' && x.id === `${p.id}.${+sub[1]}` : x.bind.t === 'port'))) || null;
}

/**
 * IOS 的 traceroute：一站一站送 UDP 的探測封包（目的埠 33434 起，每送一個加 1），每一站三個。
 * traceroute [vrf <名稱>] <位址> [source <介面 | 位址>] [probe <幾個>] [ttl <從第幾站> <到第幾站>] [port <埠>] [numeric]；IPv6 是 traceroute ipv6 <位址>（或直接給 IPv6 位址）
 */
/**
 * NX-OS 的 traceroute：traceroute <IP> [source <IP>] [source-interface <介面>] [vrf <名稱>]（沒寫 vrf 是 default）。
 * 輸出像 Linux：traceroute to … 30 hops max, 40 byte packets，每一站「位址 (位址)」再加三個時間，沒有回答是 *，!N / !H / !X
 */
function nxTrace(app, d, line, print) {
  const st = app.state, w = line.trim().split(/\s+/), dst = parseIp(w[1] || '');
  const opt = (k) => { const i = w.findIndex((x, n) => n >= 2 && x.toLowerCase() === k); return i > 0 ? w[i + 1] ?? '' : null; };
  const vrfName = opt('vrf') ?? 'default', vrf = vrfName === 'default' ? '' : vrfName;
  if (dst == null) { print(`% Invalid host/interface ${w[1] || ''}`, 'warn'); return; }
  if (vrf && !(d.vrfs || {})[vrf]) { print(`% VRF ${vrfName} not found`, 'warn'); return; }
  let src;
  const sIf = opt('source-interface'), sIp = opt('source');
  if (sIf || sIp != null) {
    const i = sIf ? d.ifaces.find((x) => x.label.toLowerCase() === sIf.toLowerCase() || x.id.toLowerCase() === sIf.toLowerCase()) : d.ifaces.find((x) => x.rt && x.rt.ip === parseIp(sIp));
    if (!i || !i.rt || i.rt.ip == null) { print("% Invalid command at '^' marker.", 'warn'); return; }
    src = i.rt.ip;
  }
  const t = traceroute(st, d.id, { dst, v6: false, probes: 3, first: 1, max: 30, bytes: 40, ...(src != null ? { src } : {}), ...(vrf ? { vrf } : {}) });
  const res = t.res, ip = fmtIp(dst);
  app.showTrace(`${d.name}# ${line}`, t.log, t.hops, { ...res, ok: t.reached });
  print(`traceroute to ${ip} (${ip}), 30 hops max, 40 byte packets`);
  if (!t.reached && res.failDev === d.id && res.failCode === 'N' && !t.rows.some((x) => x.probes.some((p) => p.from != null))) {
    print('traceroute: sendto: No route to host', 'bad');
    const mg = d.ifaces.find((i) => (i.vrf || '') === 'management' && i.rt && i.rt.ip != null);
    print(vrf === '' && mg ? `（沒寫 vrf 查的是 default 的路由表；往管理網路要寫 traceroute ${ip} vrf management）` : `（${vrfName} 這個路由表沒有往 ${ip} 的路）`, 'hint');
    return;
  }
  const MARK = { N: '!N', H: '!H', A: '!X', NP: '!X', HP: '!X', PR: '!P', PF: '!<5>', RR: '!<6>' }, ms = (v) => `${Math.max(0.001, v).toFixed(3)} ms`;
  for (const x of t.rows) {
    let text = String(x.ttl).padStart(2) + ' ', last = null;
    for (const p of x.probes) {
      if (p.from == null) { text += ' *'; continue; }
      if (p.from !== last) { text += ` ${fmtIp(p.from)} (${fmtIp(p.from)})`; last = p.from; }
      text += `  ${ms(p.ms)}${p.code ? ' ' + MARK[p.code] : ''}`;
    }
    print(text, x.probes.some((p) => p.reached) ? 'ok' : x.probes.some((p) => p.code) ? 'bad' : 'pre');
  }
  if (t.stuck) {
    const n = t.rows.length ? t.rows[t.rows.length - 1].ttl : 0;
    for (let j = n + 1; j <= Math.min(30, n + 2); j++) print(String(j).padStart(2) + '  * * *', 'bad');
    print('  ↳ ' + res.reason, 'hint');
  } else if (!t.reached && res.reason) print('  ↳ ' + res.reason, 'hint');
}

function traceLines(app, d, line, print) {
  const st = app.state, words = line.trim().split(/\s+/), low = words.map((w) => w.toLowerCase());
  if (isNexus(d) && low[0] !== 'traceroute6' && low[1] !== 'ipv6' && low[1] !== 'vrf' && !(words[1] || '').includes(':')) { nxTrace(app, d, line, print); return; }
  let k = 1, vrf = '';
  if (low[k] === 'vrf') {
    vrf = words[k + 1] || '';
    if (!(d.vrfs || {})[vrf]) { print(`% VRF ${vrf || '<名稱>'} does not have a usable source address`, 'warn'); return; }
    k += 2;
  }
  const v6 = low[0] === 'traceroute6' || low[k] === 'ipv6' || (words[k] || '').includes(':');
  if (low[k] === 'ipv6' || low[k] === 'ip') k++;
  const dst = v6 ? parseIp6(words[k] || '') : parseIp(words[k] || '');
  if (dst == null) { print(v6 ? '% 用法：traceroute ipv6 <IPv6 位址> [source <介面 | 位址>] [probe <1-65535>] [ttl <最小> <最大>]' : '% 用法：traceroute [vrf <名稱>] <IPv4 位址> [source <介面 | 位址>] [probe <1-65535>] [ttl <最小> <最大>] [port <埠>]', 'warn'); return; }
  if (v6 ? !v6Ready(st, d, print) : !d.ifaces.some((i) => i.rt && i.rt.ip != null)) { if (!v6) print('% 這台設備沒有任何 IP 位址，無法送出封包', 'warn'); return; }
  // 後面的選項：source、probe、ttl、port、timeout、numeric（縮寫也可以）
  const opt = (name, min = 2) => low.findIndex((w, n) => n > k && w.length >= min && name.startsWith(w));
  const num = (at, lo, hi) => { const v = words[at]; return /^\d+$/.test(v || '') && +v >= lo && +v <= hi ? +v : null; };
  let src, probes = 3, first = 1, max = 30, port;
  const so = opt('source');
  if (so > 0) {
    const si = sourceIface(d, words[so + 1] || '', v6), r = si && si.rt, a = v6 ? parseIp6(words[so + 1] || '') : null;
    if (v6 ? !(r && r.v6 && r.v6.ll != null) : !(r && r.ip != null)) { print(v6 ? '% Invalid source. Must use IPv6 address or full interface name without spaces (e.g. Serial0/1)' : '% Invalid source address- IP address not on any of our up interfaces', 'warn'); return; }
    src = v6 ? (a != null ? a : r.v6.addrs[0] ? r.v6.addrs[0].ip : r.v6.ll) : r.ip;
  }
  const po = opt('probe');
  if (po > 0) { probes = num(po + 1, 1, 10); if (probes == null) { print('% 用法：traceroute <位址> probe <1-10>（真的 IOS 可以到 65535，這裡最多 10）', 'warn'); return; } }
  const to = opt('ttl');
  if (to > 0) {
    first = num(to + 1, 1, 255); max = num(to + 2, 1, 255);
    if (first == null || max == null || first > max) { print('% 用法：traceroute <位址> ttl <最小 1-255> <最大 1-255>', 'warn'); return; }
  }
  const pt = v6 ? -1 : opt('port');
  if (pt > 0) { port = num(pt + 1, 1, 65535); if (port == null) { print('% 用法：traceroute <位址> port <1-65535>', 'warn'); return; } }
  const up = (a) => (v6 ? fmtIp6(a).toUpperCase() : fmtIp(a));
  const t = traceroute(st, d.id, { dst, v6, probes, first, max, bytes: v6 ? 60 : 46, ...(port ? { port } : {}), ...(src != null ? { src } : {}), ...(vrf ? { vrf } : {}) });
  const res = t.res;
  app.showTrace(`${d.name}# ${line}`, t.log, t.hops, { ...res, ok: t.reached });
  print('Type escape sequence to abort.');
  print(`Tracing the route to ${up(dst)}`);
  print(v6 ? '' : 'VRF info: (vrf in name/id, vrf out name/id)');
  // 自己的路由表裡就沒有往那裡的路：一個都送不出去
  if (v6 && !t.reached && res.failDev === d.id && res.failCode === 'N') { print('% No valid route for destination', 'bad'); print('  ↳ ' + res.reason, 'hint'); return; }
  // 每一列：站數、回答的位址，然後每個探測封包一格 —— 時間、*（沒有回答）、或回的是哪一種 Destination Unreachable（!N 沒有路由、!H 找不到主機、!A 被 ACL 擋掉）
  const MARK = { N: '!N', H: '!H', A: '!A', NP: '!A', HP: '!A', PR: '!P', PF: '!A', RR: '!A' }, stars = String(' * ').repeat(probes);
  const lineOf = (x) => {
    let text = String(x.ttl).padStart(3) + ' ', shown = false;
    for (const p of x.probes) {
      if (p.from == null) { text += ' * '; continue; }
      if (!shown) { text += up(p.from); shown = true; }
      text += p.code ? ` ${MARK[p.code]} ` : ` ${Math.round(p.ms)} msec`;
    }
    return shown ? text.trimEnd() : text;
  };
  let mark = null;
  for (const x of t.rows) {
    const m = x.probes.find((p) => p.code), hit = x.probes.some((p) => p.reached), none = !x.probes.some((p) => p.from != null);
    if (m) mark = m;
    print(lineOf(x), hit ? 'ok' : m || (t.stuck && none && x === t.rows[t.rows.length - 1]) ? 'bad' : 'pre');
  }
  const last = t.rows.length ? t.rows[t.rows.length - 1] : null, n = last ? last.ttl : first - 1;
  const lost = t.rows.find((x) => x !== last && x.why && !x.isp && !x.noIp);
  if (lost) print(`  ↳ 第 ${lost.ttl} 站的 * ：探測封包到了那一站，它回的錯誤訊息卻沒有回到這裡 —— ${lost.why}`, 'hint');
  if (t.reached) {
    if (last.probes.some((p) => p.from == null)) print('  ↳ 最後一站中間的 * ：目的地的 ICMP unreachable 有速率限制（ip icmp rate-limit unreachable，預設 500 毫秒一個），緊接著送的那個探測封包沒有得到回答 —— 不是掉封包', 'hint');
    return;
  }
  if (mark) {
    print(`  ↳ ${MARK[mark.code]}：${unrWhy(mark.code, v6)}${!v6 && last.probes.some((p) => p.from == null) ? '。中間的 * 是那一站限制 ICMP 錯誤訊息的速率' : ''}`, 'hint');
    print('  ↳ ' + res.reason, 'hint');
    return;
  }
  if (t.stuck) {
    // 探測封包在同一個地方被默默丟掉：之後每一站都一樣（真的 IOS 會一站一站等到逾時，一直印到第 30 站）
    for (let j = n + 1; j <= Math.min(max, n + 2); j++) print(String(j).padStart(3) + ' ' + stars, 'bad');
    if (n + 2 < max) print(`  ↳ 之後一直到第 ${max} 站都是 * ：真的 IOS 每一個探測封包都要等 3 秒逾時，這裡省略（Ctrl+Shift+6 可以中斷）`, 'hint');
    print('  ↳ ' + res.reason, 'hint');
    // 探測封包是 UDP：只放行 ping 的 ACL / 防火牆會把它擋掉
    const icmp = v6 ? transact6(st, d.id, dst, { quiet: true, ...(src != null ? { src } : {}) }) : transact(st, d.id, { proto: 'icmp', dst, quiet: true, ...(vrf ? { vrf } : {}), ...(src != null ? { srcIp: src } : {}) });
    if (icmp.ok) print(`  ↳ ping 得到 ${up(dst)}，traceroute 卻走不完：IOS 的 traceroute 送的是 UDP（目的埠 33434 起），路上的防火牆或 ACL 只放行了 ICMP`, 'hint');
    return;
  }
  if (n >= max) print(t.looped ? `  ↳ 走了 ${max} 站還沒到：同樣的幾台路由器一再出現，就是路由迴圈 —— 封包在它們之間繞到 TTL 用完` : `  ↳ 走到第 ${max} 站還沒到（ttl <最小> <最大> 可以調整，預設到 30）`, 'hint');
}

/**
 * 命令列上的即時輸出：IOS 的紀錄（console logging，包含 debug）、FortiGate 的 sniffer 與 debug flow。
 * key 代表是哪一個畫面在看（CLI 分頁、某一條 SSH 連線），各自記得看到哪裡。回傳印了幾行
 */
export function consoleFollow(app, devId, key, print) {
  const st = app.state, d = st.devices[devId];
  if (!d || !st.dyn) return 0;
  const rows = d.kind === 'firewall' ? consoleRows(st, devId) : isIos(d) ? logRows(st, d) : [];
  const seen = (app.conSeen ||= {});
  const last = rows.length ? rows[rows.length - 1].n : 0;
  if (seen[key] == null) { seen[key] = last; return 0; } // 第一次打開：不把以前的紀錄全部倒出來
  let k = 0;
  for (const r of rows) if (r.n > seen[key]) { print(r.line, d.kind === 'firewall' ? 'pre' : 'con'); k++; }
  seen[key] = Math.max(seen[key], last);
  return k;
}

/** NAT 轉換表：動態的項目閒置太久會被移除，靜態的一直都在 */
/** show policy-map type inspect zone-pair [sessions]：每個 zone-pair 的 class、命中次數與 inspect 的連線 */
function zbfSessions(st, d, counts) {
  if (d.kind !== 'router') return ['% 這個指令只適用於路由器'];
  const z = d.zbf, pairs = Object.entries((z && z.pairs) || {});
  if (!zbfActive(d) || !pairs.length) return ['（沒有任何套用了政策的 zone-pair）'];
  const rows = sessionRows(st, d).filter((e) => e.zp && !e.zbfPass), rows6 = zbf6Rows(st, d);
  // ICMP 的連線：來源那一邊印 Echo 的類型（ICMP 8、ICMPv6 128），目的那一邊印識別碼。IPv6 的位址放在中括號裡、印成大寫，外面沒有小括號
  const v4 = (e) => (e.proto === 'icmp' ? `(${fmtIp(e.src)}:8)=>(${fmtIp(e.dst)}:${e.sport || 0})` : `(${fmtIp(e.src)}:${e.sport})=>(${fmtIp(e.dst)}:${e.dport})`);
  const v6 = (e) => `[${e.src.toUpperCase()}]:${e.proto === 'icmp' ? 128 : e.sport}=>[${e.dst.toUpperCase()}]:${e.dport}`;
  const o = [];
  for (const [n, p] of pairs) {
    if (!p.policy) continue;
    o.push(`policy exists on zp ${n}`, `  Zone-pair: ${n}`, '', `  Service-policy inspect : ${p.policy}`, '');
    for (const c of z.pmaps[p.policy] || []) {
      const cm = z.cmaps[c.cls];
      o.push(`    Class-map: ${c.cls} (${c.cls === 'class-default' ? 'match-any' : cm && cm.any ? 'match-any' : 'match-all'})`);
      if (cm) for (const m of cm.match) o.push(m.t === 'protocol' ? `      Match: protocol ${m.v}` : `      Match: access-group name ${m.v}`);
      else o.push('      Match: any');
      const act = c.act || 'drop';
      o.push(`      ${act === 'inspect' ? 'Inspect' : act === 'pass' ? 'Pass' : 'Drop'}`);
      if (counts || act !== 'inspect') o.push(`        ${c.hits || 0} packets`);
      if (act === 'inspect') {
        const ss = rows.filter((e) => e.zp === n && e.zcls === c.cls), ss6 = rows6.filter((e) => e.zp === n && e.zcls === c.cls);
        o.push(ss.length || ss6.length ? '        Established Sessions' : '        （目前沒有連線）');
        ss.forEach((e, k) => o.push(`         Session ID 0x${(k + 1).toString(16).padStart(8, '0')} ${v4(e)} ${zbfL7(d, c.cls, e)} SIS_OPEN`));
        ss6.forEach((e, k) => o.push(`         Session ID 0x${(ss.length + k + 1).toString(16).padStart(8, '0')} ${v6(e)} ${zbfL7(d, c.cls, e)} ${e.st === 'syn' ? 'SIS_OPENING' : e.st === 'fin' ? 'SIS_CLOSING' : 'SIS_OPEN'}`));
      }
      o.push('');
    }
  }
  return o;
}

/** 位址池的一對一轉換閒置超過 ip nat translation timeout（預設 24 小時）就還回去 */
function natPoolGc(st, d) {
  const ttl = +((d.natTimeout || {}).simple) || 86400;
  for (const tbl of Object.values(((st.dyn.natPool || {})[d.id]) || {})) for (const [k, v] of Object.entries(tbl)) if (st.clock - v.t > ttl) delete tbl[k];
}
function natTable(st, d, verbose) {
  const W = 22;
  const o = [pad('Pro', 5) + pad('Inside global', W) + pad('Inside local', W) + pad('Outside local', W) + 'Outside global'];
  for (const e of sessionRows(st, d)) {
    const snat = e.nSrc !== e.src, dnat = e.nDst !== e.dst;
    if (!snat && !dnat) continue;
    const far = (ip, port) => `${fmtIp(ip)}:${e.proto === 'icmp' ? e.sport : port}`; // ICMP 沒有埠號，IOS 顯示的是識別碼
    if (snat) o.push(pad(e.proto, 5) + pad(`${fmtIp(e.nSrc)}:${e.nSport}`, W) + pad(`${fmtIp(e.src)}:${e.sport}`, W) + pad(far(e.dst, e.dport), W) + far(e.dst, e.dport));
    else o.push(pad(e.proto, 5) + pad(`${fmtIp(e.dst)}:${e.dport}`, W) + pad(`${fmtIp(e.nDst)}:${e.nDport}`, W) + pad(`${fmtIp(e.src)}:${e.sport}`, W) + `${fmtIp(e.src)}:${e.sport}`);
    if (verbose) o.push(`    create ${hms(e.age)}, use ${hms(st.clock - e.t)}, timeout: ${e.ttl}, left ${hms(e.left)}`);
  }
  const pub = d.ifaces.find((i) => i.nat && i.rt && i.rt.ip != null);
  for (const f of d.portForwards || []) {
    if (f.off || !f.port || !f.toIp || !pub) continue;
    o.push(pad(f.proto || 'tcp', 5) + pad(`${f.extIp || fmtIp(pub.rt.ip)}:${f.port}`, W) + pad(`${f.toIp}:${f.toPort || f.port}`, W) + pad('---', W) + '---');
  }
  for (const n of d.staticNat || []) if (n.pub && n.priv) o.push(pad('---', 5) + pad(n.pub, W) + pad(n.priv, W) + pad('---', W) + '---');
  // 位址池的一對一轉換（沒有 overload）：連線結束了也還留著，閒置到逾時才釋放
  natPoolGc(st, d);
  for (const tbl of Object.values(((st.dyn.natPool || {})[d.id]) || {})) {
    for (const [src, v] of Object.entries(tbl)) {
      o.push(pad('---', 5) + pad(fmtIp(v.ip), W) + pad(fmtIp(+src), W) + pad('---', W) + '---');
      if (verbose) o.push(`    create ${hms(st.clock - (v.t0 ?? v.t))}, use ${hms(st.clock - v.t)}, timeout: ${+((d.natTimeout || {}).simple) || 86400}`);
    }
  }
  if (o.length === 1) return ['目前沒有任何 NAT 轉換（先讓流量經過這台設備，例如從內部的電腦 ping 外面。動態的轉換閒置一段時間就會從表裡移除：ICMP 60 秒、UDP 5 分鐘、TCP 連線關閉後 60 秒）'];
  return o;
}

/** show vrf（IOS XE，有 Protocols 欄）與 show ip vrf */
function vrfTable(d, xe) {
  const vs = Object.entries(d.vrfs || {});
  if (!vs.length) return ['（這台沒有設定任何 VRF：所有介面都在全域的路由表裡）'];
  const o = [xe ? '  Name                             Default RD            Protocols   Interfaces' : '  Name                             Default RD            Interfaces'];
  for (const [n, v] of vs) {
    const ifs = d.ifaces.filter((i) => i.vrf === n).map((i) => i.label);
    o.push(`  ${pad(n, 33)}${pad(v.rd || '<not set>', 22)}${xe ? pad(v.af4 ? 'ipv4' : '', 12) : ''}${ifs[0] || ''}`);
    for (const x of ifs.slice(1)) o.push(' '.repeat(xe ? 69 : 57) + x);
  }
  return o;
}
/** 這台設備上某個協定的 FHRP 介面 */
const fhrpIfs = (d, proto) => d.ifaces.filter((i) => i.vrrp && (i.vrrp.on || i.vrrp.vip) && fhrpProto(i.vrrp) === proto);
/** 這個介面現在用的計時器：自己設定的，或從 Active 的 Hello 學來的 */
const fhrpNow = (i) => { const r = i.rt.vrrp || {}, own = fhrpTimers(i.vrrp); return { hello: r.hello || own.hello, hold: r.hold || own.hold, learned: !!r.learned }; };
const fhrpSecs = (s) => (Number.isInteger(s) ? `${s} sec` : `${Math.round(s * 1000)} msec`);
/** show standby / show glbp 的 Hello time 那一行 */
const fhrpTimeLine = (i) => { const t = fhrpNow(i); return `  Hello time ${fhrpSecs(t.hello)}, hold time ${fhrpSecs(t.hold)}${t.learned ? '（從 Active 的 Hello 學來的）' : ''}`; };
/** Authentication 那一行：沒有設定的時候不印（HSRP 的預設是明文的 cisco） */
function fhrpAuthLines(d, i) {
  const a = fhrpAuth(d, i.vrrp);
  if (!a || a.def) return [];
  if (a.mode === 'text') return [`  Authentication text "${a.key}"`];
  return [`  Authentication MD5, ${a.chain ? `key-chain "${a.chain}"` : 'key-string'}`, ...(a.bad ? [`（key chain ${a.chain} 不存在，或裡面沒有 key-string：對方的 Hello 全部驗證失敗）`] : [])];
}
/** 同一個網段上、同一組，但是驗證或通告間隔對不上的對方 */
function fhrpBadLines(st, i) {
  const r = i.rt.vrrp || {}, name = (p) => `${st.devices[p.dev] ? st.devices[p.dev].name : p.dev}（${fmtIp(p.ip)}）`;
  return [...(r.badAuth || []).map((p) => `（${name(p)} 的驗證和這台不一樣：它的 Hello 被丟掉，兩台各自都當 ${r.proto === 'vrrp' ? 'Master' : 'Active'}）`),
    ...(r.badTimer || []).map((p) => `（${name(p)} 的通告間隔是 ${p.adv} 秒，和這台不一樣：它的通告被丟掉。兩台設成一樣，或在 Backup 上設 vrrp <群組> timers learn）`)];
}
/** 同一組的成員：誰是 Active / Master、誰是 Standby；HSRP 第三台以後是 Listen */
function fhrpView(st, d, i) {
  const r = i.rt.vrrp || { state: 'init', members: [] };
  const mem = (r.members || []).map(([dv, id]) => { const x = st.devices[dv], j = x && x.ifaces.find((y) => y.id === id); return j && j.rt && j.rt.vrrp ? { ip: fmtIp(j.rt.ip), r: j.rt.vrrp } : null; }).filter(Boolean);
  const me = { ip: 'local', r }, all = [me, ...mem];
  const key = (x) => [x.r.prio || 0, x.ip === 'local' ? (i.rt.ip || 0) : 0];
  const act = all.find((x) => x.r.state === 'master');
  const backs = all.filter((x) => x.r.state === 'backup').sort((a, b) => (b.r.prio || 0) - (a.r.prio || 0) || (key(b)[1] - key(a)[1]));
  const sb = backs[0];
  const hsrpState = r.state === 'init' ? 'Init' : r.state === 'master' ? 'Active' : sb === me ? 'Standby' : 'Listen';
  const odd = r.odd ? `（同一個網段上的 ${st.devices[r.odd.dev] ? st.devices[r.odd.dev].name : r.odd.dev} 用的是 ${r.odd.proto === 'hsrp' ? 'HSRP' : 'VRRP'} 群組 ${r.odd.grp}：協定或群組號碼不同，彼此不會協調，各自都當 Active）` : '';
  return { active: act && act.ip, standby: sb && sb.ip, hsrpState, odd };
}
/** 這個介面上的 PIM 鄰居：同一個網段、也開了 PIM 的其他路由器 */
const pimNbrs = (st, d, i) => Object.values(st.devices).filter((x) => x !== d && x.routing && x.mcastRouting && !(st.down || {})[x.id]).flatMap((x) => x.ifaces.filter((y) => y.pim && y.rt && y.rt.ip != null && netOf(y.rt.ip, i.rt.bits) === netOf(i.rt.ip, i.rt.bits)).map((y) => ({ dev: x.id, ip: y.rt.ip })));
/** 埠的 STP 狀態。v：傳統 STP 把這個 VLAN 原本擋下的埠改成轉送的過程（等 max age 的時候還是 BLK） */
const stpState = (d, pid, v) => {
  const t = v != null && d.rt.stp && d.rt.stp.trans && d.rt.stp.trans[pid + '|' + v];
  if (t) return t.phase === 'age' ? 'BLK' : t.phase === 'lsn' ? 'LSN' : 'LRN';
  if (!(d.rt.wait && d.rt.wait[pid] > 0)) return 'FWD';
  return ((d.rt.stp && d.rt.stp.phase) || {})[pid] === 'lsn' ? 'LSN' : 'LRN';
};
const stpTimeLine = (t) => `             Hello Time  ${String(t.hello).padStart(2)} sec  Max Age ${String(t.age).padStart(2)} sec  Forward Delay ${String(t.fwd).padStart(2)} sec`;
/** 這個埠帶著哪些 VLAN（Trunk 是允許的、這台也有的 VLAN） */
const stpVlans = (d, pid) => { const pc = d.sw.ports[pid]; return isTrunk(d, pid) ? d.sw.vlans.map((v) => v.id).filter((v) => vlanOk(pc, v)) : [pc.vlan, ...(pc.voice ? [pc.voice] : [])]; };

/** show udld / show udld neighbors：每個開了 UDLD 的埠、雙向還是單向 */
function udldLines(st, d, nb) {
  if (!d.sw) return ['% Invalid input detected（這台設備沒有交換埠）'];
  const ports = d.ports.filter((p) => udldOn(d, p.id));
  if (!ports.length) return ['（沒有任何埠開 UDLD：全域 udld enable（光纖埠）、或介面 udld port [aggressive]）'];
  const ED = (st.dyn && st.dyn.errdis) || {};
  const stateOf = (p) => {
    const c = st.cables.find((x) => (x.a.dev === d.id && x.a.port === p.id) || (x.b.dev === d.id && x.b.port === p.id));
    if (!c) return ['Unknown', 'None'];
    const o = c.a.dev === d.id && c.a.port === p.id ? c.b : c.a, x = st.devices[o.dev];
    if ((ED[d.id + ':' + p.id] || {}).cause === 'udld') return ['Unidirectional (err-disabled)', x.name];
    if (st.rt.cable[c.id] !== 'up') return ['Unknown', 'None'];
    if (!(x.sw && udldOn(x, o.port))) return ['Unknown (neighbor not running UDLD)', x.name];
    return [c.uni ? 'Unidirectional' : 'Bidirectional', x.name, o.port];
  };
  if (nb) return ['Port       Device Name       Device ID     Port ID       Neighbor State', '----       -----------       ---------     -------       --------------', ...ports.map((p) => { const s = stateOf(p); return `${p.label.padEnd(11)}${(s[1] || '').padEnd(18)}${'1'.padEnd(14)}${(s[2] || '-').padEnd(14)}${s[0]}`; })];
  return ports.flatMap((p) => { const s = stateOf(p); return ['', `Interface ${longIf(p.label)}`, '---', `Port enable administrative configuration setting: Enabled${udldMode(d, p.id) === 'aggressive' ? ' / in aggressive mode' : ''}`, 'Port enable operational state: Enabled', `Current bidirectional state: ${s[0]}`, `Current operational state: ${/err/.test(s[0]) ? 'Disabled port' : 'Advertisement - Single neighbor detected'}`, 'Message interval: 15000 ms', 'Time out interval: 5000 ms']; });
}
/**
 * show access-lists [<名稱>]：這台設備上每一份 IPv4 ACL —— 掛在介面上的、還沒掛的、標準 ACL、reflexive list。
 * 同一份 ACL 掛在好幾個介面上只列一次，命中次數是每個介面加起來的（真的設備上本來就只有一份）
 */
function aclShowLines(st, d, want) {
  const W = want == null ? null : String(want).toUpperCase(), o = [];
  const stdAddr = (src) => { const c = String(src); if (c === 'any') return 'any'; const [ip, b] = c.split('/'); return b == null || +b === 32 ? ip : `${ip}, wildcard bits ${fmtIp((~parseIp(fmtMask(+b))) >>> 0)}`; };
  for (const a of aclCatalog(d)) {
    if (W != null && a.name.toUpperCase() !== W) continue;
    const l = a.lists[0], qs = aclSeqs(l);
    o.push(`${a.std ? 'Standard' : 'Extended'} IP access list ${a.name}`);
    l.forEach((r, n) => {
      const hits = a.lists.reduce((s, x) => s + (x[n] ? hitsOf(x[n]) : 0), 0);
      o.push(`    ${qs[n]} ${a.std ? `${r.action} ${stdAddr(r.src)}` : aclLine(r)}${r.tr ? (TR_OFF.has(r) ? ' (inactive)' : ' (active)') : ''}${hits ? ` (${hits} match${hits > 1 ? 'es' : ''})` : ''}`);
    });
  }
  // Reflexive ACL：暫時規則（位址與埠和送出去的那個封包相反）與剩下的秒數
  const ph = (ip, p) => `host ${fmtIp(ip)}${p != null ? ' eq ' + p : ''}`;
  for (const x of reflexLists(st, d)) if (W == null || x.name.toUpperCase() === W) o.push(`Reflexive IP access list ${x.name}`, ...x.rows.map((e) => `     permit ${e.proto} ${ph(e.src, e.sport)} ${ph(e.dst, e.dport)}${e.hits ? ` (${e.hits} match${e.hits > 1 ? 'es' : ''})` : ''} (time left ${e.left})`));
  if (o.length) return o;
  return [W == null ? '沒有設定任何 ACL' : `（這台設備沒有叫「${W}」的 ACL：show access-lists 不加名稱可以列出全部）`];
}
/** show ipv6 access-list [<名稱>] */
function acl6ShowLines(d, want) {
  const W = want == null ? null : String(want).toUpperCase();
  const all = Object.entries(d.acl6 || {}).filter(([name]) => W == null || name.toUpperCase() === W);
  if (!all.length) return [W == null ? '（沒有任何 IPv6 ACL）' : `（這台設備沒有叫「${W}」的 IPv6 ACL：show ipv6 access-list 不加名稱可以列出全部）`];
  return all.flatMap(([name, l]) => [`IPv6 access list ${name}`, ...l.slice().sort((a, b) => a.seq - b.seq).map((r) => `    ${acl6Text(r)}${hits6Of(r) ? ` (${hits6Of(r)} match${hits6Of(r) > 1 ? 'es' : ''})` : ''} sequence ${r.seq}`),
    '（結尾隱含：permit icmp any any nd-na、permit icmp any any nd-ns、deny ipv6 any any）']);
}
const CMDS = Object.keys(SHOW).filter((k) => !k.startsWith('_'));
const match = (tokens, cmd) => {
  const w = cmd.split(' ');
  // 完整的關鍵字優先：ip 不是 ipv6 的縮寫
  return tokens.length === w.length && tokens.every((t, i) => w[i].startsWith(t) && !(t === 'ip' && w[i] === 'ipv6'));
};

/** show、clear 與 ping：回傳 false 表示不是這幾種指令 */
/**
 * NX-OS 的 ping：ping <IP> [count <n>] [packet-size <n>] [df-bit] [source <IP>] [source-interface <介面>] [vrf <名稱>]。
 * 沒寫 vrf 就查 default 的路由表（mgmt0 在 vrf management 裡）。輸出是 NX-OS 的樣子（像 BSD 的 ping）：
 * PING … 56 data bytes、64 bytes from …: icmp_seq=0 ttl=… time=… ms、Request 0 timed out、ping: sendto … No route to host
 */
function nxPing(app, d, line, print) {
  const st = app.state, w = line.trim().split(/\s+/), dst = parseIp(w[1] || '');
  const opt = (k) => { const i = w.findIndex((x, n) => n >= 2 && x.toLowerCase() === k); return i > 0 ? w[i + 1] ?? '' : null; };
  const vrfName = opt('vrf') ?? 'default', vrf = vrfName === 'default' ? '' : vrfName;
  const count = opt('count') == null ? 5 : opt('count') === 'unlimited' ? 5 : +opt('count'), size = opt('packet-size') == null ? 56 : +opt('packet-size');
  const df = w.some((x) => x.toLowerCase() === 'df-bit');
  if (dst == null) {
    print(`% Invalid host/interface ${w[1] || ''}`, 'warn');
    // IOS 的寫法 ping vrf <名稱> <IP>：NX-OS 的 vrf 寫在最後
    if ((w[1] || '').toLowerCase() === 'vrf' && parseIp(w[3] || '') != null) print(`（NX-OS 的 vrf 寫在位址後面：ping ${w[3]} vrf ${w[2]}）`, 'hint');
    return;
  }
  if (vrf && !(d.vrfs || {})[vrf]) { print(`% VRF ${vrfName} not found`, 'warn'); return; }
  if (!(count >= 1 && count <= 655350) || !(size >= 1 && size <= 65468)) { print("% Invalid command at '^' marker.", 'warn'); return; }
  let srcIp;
  const sIf = opt('source-interface'), sIp = opt('source');
  if (sIf) {
    const i = d.ifaces.find((x) => x.label.toLowerCase() === sIf.toLowerCase() || x.id.toLowerCase() === sIf.toLowerCase() || ('loopback' + ((x.label.match(/^Lo(?:opback)?(\d+)$/i) || [])[1] ?? '')) === sIf.toLowerCase());
    if (!i || !i.rt || i.rt.ip == null) { print("% Invalid command at '^' marker.", 'warn'); return; }
    srcIp = i.rt.ip;
  } else if (sIp != null) {
    srcIp = parseIp(sIp);
    if (srcIp == null || !d.ifaces.some((x) => x.rt && x.rt.ip === srcIp)) { print(`ping: bind: Cannot assign requested address`, 'bad'); return; }
  }
  const r = transact(st, d.id, { proto: 'icmp', dst, vrf, size: size + 28, df, ...(srcIp != null ? { srcIp } : {}) });
  app.showTrace(`${d.name}# ${line}`, r.log, r.hops, r);
  // 自己的路由表沒有路：sendto 就失敗（No route to host）；同網段問不到 MAC（ARP 沒有回應）只是逾時
  const ip = fmtIp(dst), mine = r.failDev === d.id && r.phase === 'request' && r.failCode === 'N';
  print(`PING ${ip} (${ip}): ${size} data bytes`);
  if (r.ok) {
    const t = pingStats(st, r, count, size + 46), ttl = r.rttl ?? 64 - r.l3.length, ms = (v) => String(parseFloat(v.toFixed(3)));
    t.list.forEach((v, k) => print(`${size + 8} bytes from ${ip}: icmp_seq=${k} ttl=${ttl} time=${ms(v)} ms`, 'ok'));
    print('');
    print(`--- ${ip} ping statistics ---`);
    print(`${count} packets transmitted, ${count} packets received, 0.00% packet loss`);
    print(`round-trip min/avg/max = ${ms(t.min)}/${ms(t.avg)}/${ms(t.max)} ms`);
    return;
  }
  for (let k = 0; k < count; k++) {
    // 自己就送不出去（這個 VRF 沒有路由、問不到下一站的 MAC）：每一個都是 sendto 失敗
    if (mine) print(`ping: sendto ${ip} ${size + 8} chars, No route to host`, 'bad');
    else if (r.dfLocal) print(`ping: sendto ${ip} ${size + 8} chars, Message too long`, 'bad');
    print(`Request ${k} timed out`, 'bad');
  }
  print('');
  print(`--- ${ip} ping statistics ---`);
  print(`${count} packets transmitted, 0 packets received, 100.00% packet loss`);
  const mg = d.ifaces.find((i) => (i.vrf || '') === 'management' && i.rt && i.rt.ip != null);
  if (mine && vrf === '' && mg) print(`（ping 沒寫 vrf 查的是 default 的路由表。往管理網路要寫 ping ${ip} vrf management：mgmt0 在 vrf management 裡）`, 'hint');
  else if (mine) print(`（${vrfName} 這個路由表沒有往 ${ip} 的路：show ip route vrf ${vrfName}）`, 'hint');
  const un = unreachOf(st, d.id, r);
  if (un) print(`（${fmtIp(un.from)} 回了 ICMP ${un.code === 'T' ? 'Time Exceeded（路上有迴圈）' : 'Destination Unreachable'}：NX-OS 的 ping 一樣只印 Request timed out）`, 'hint');
  if (r.reason) print('  ↳ ' + r.reason, 'hint');
}

/** show mac address-table 後面的條件：dynamic、vlan <N>、address <MAC>、interface <埠>，可以一起用；看不懂回傳 null */
function macFilter(st, d, w) {
  const f = {};
  for (let k = 0; k < w.length; k++) {
    if ('dynamic'.startsWith(w[k])) f.dyn = true;
    else if ('vlan'.startsWith(w[k]) && /^\d+$/.test(w[k + 1] || '')) f.vlan = +w[++k];
    else if ('address'.startsWith(w[k]) && w[k + 1]) f.mac = w[++k].replace(/[.:-]/g, '');
    else if (w[k].length >= 3 && 'interface'.startsWith(w[k]) && w[k + 1]) { const q = portByName(d, w.slice(k + 1).join('')); if (!q) return [`% 找不到介面「${w.slice(k + 1).join(' ')}」`]; f.port = q.id; break; } else return null;
  }
  const all = macRows(st, d), bg = all.bogus, one = !f.mac && (f.vlan == null || (bg && bg.vlan === f.vlan)) && (!f.port || (bg && bg.port === f.port)) ? bg : null;
  const rows = all.filter((r) => (!f.dyn || /^dynamic$/i.test(r.type)) && (f.vlan == null || r.vlan === f.vlan) && (!f.mac || r.mac.replace(/:/g, '') === f.mac) && (!f.port || r.port === f.port));
  return ['          Mac Address Table', '-------------------------------------------', '', pad('Vlan', 8) + pad('Mac Address', 18) + pad('Type', 12) + 'Ports', pad('----', 8) + pad('-----------', 18) + pad('--------', 12) + '-----',
    ...rows.map((r) => pad(String(r.vlan).padStart(4), 8) + pad(dotMac(r.mac), 18) + pad(r.type, 12) + r.label),
    ...(one ? [...one.sample.map((m) => pad(String(one.vlan).padStart(4), 8) + pad(dotMac(m), 18) + pad('DYNAMIC', 12) + one.label), `（… 另外還有 ${(one.n - one.sample.length).toLocaleString('en')} 筆，全部學在 ${one.label}）`] : []),
    `Total Mac Addresses for this criterion: ${rows.length + (one ? one.n : 0)}`];
}

function showOrPing(app, devId, line, print) {
  const tok = line.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const st = app.state, d = st.devices[devId];
  if (!tok.length || !d) return true;
  // IPv6：ping <IPv6 位址>、ping ipv6 <位址>（NX-OS 是 ping6）；traceroute 也一樣
  const w1 = line.trim().split(/\s+/);
  if (tok[0] === 'ping6' || ('ping'.startsWith(tok[0]) && tok[0].length >= 2 && (tok[1] === 'ipv6' || (tok[1] || '').includes(':')))) {
    ping6Lines(app, d, tok[1] === 'ipv6' ? w1[2] : w1[1], print, line);
    return true;
  }
  if (tok[0] === 'traceroute6' || (tok[0].length >= 4 && 'traceroute'.startsWith(tok[0]) && (tok[1] === 'ipv6' || (tok[1] || '').includes(':')))) {
    traceLines(app, d, line, print);
    return true;
  }
  if ('ping'.startsWith(tok[0]) && tok[0].length >= 2 && isNexus(d)) { nxPing(app, d, line, print); return true; }
  if ('ping'.startsWith(tok[0]) && tok[0].length >= 2) {
    // ping vrf <名稱> <IP>：從那個 VRF 的路由表送出去
    let vrf = '';
    if (tok[1] === 'vrf') {
      vrf = line.trim().split(/\s+/)[2] || '';
      if (!(d.vrfs || {})[vrf]) { print(`% VRF ${vrf || '<名稱>'} does not have a usable source address`, 'warn'); return true; }
      tok.splice(1, 2);
    }
    const ip = parseIp(tok[1] || '');
    const si = tok.indexOf('size'), size = si > 0 ? +tok[si + 1] : 100, df = tok.includes('df-bit');
    if (si > 0 && !(size >= 36 && size <= 18024)) { print('% 用法：ping <IP> size <36-18024> [df-bit]', 'warn'); return true; }
    // source <介面 | IP>：用哪個位址當來源（從 LAN 的位址送，才會符合 VPN 的加密範圍）
    let srcIp;
    const so = tok.indexOf('source');
    if (so > 0) {
      const nm = line.trim().split(/\s+/)[so + 1] || '';
      const p = parseIp(nm) == null && portByName(d, nm.replace(/\.\d+$/, ''));
      const sub = nm.match(/\.(\d+)$/);
      const si2 = parseIp(nm) != null ? d.ifaces.find((x) => x.rt && x.rt.ip === parseIp(nm))
        : /^lo/i.test(nm) ? d.ifaces.find((x) => isLoopback(x) && x.bind.n === +(nm.match(/(\d+)$/) || [])[1])
          : p && d.ifaces.find((x) => x.bind.port === p.id && (sub ? x.bind.t === 'sub' && x.id === `${p.id}.${+sub[1]}` : x.bind.t === 'port'));
      if (!si2 || !si2.rt || si2.rt.ip == null) { print(`% Invalid source address- IP address not on any of our up interfaces`, 'warn'); return true; }
      srcIp = si2.rt.ip;
    }
    if (ip == null) print('% 用法：ping <IPv4 位址> [size <36-18024>] [df-bit]', 'warn');
    else if (!d.ifaces.some((i) => i.rt && i.rt.ip != null)) print('% 這台設備沒有任何 IP 位址，無法送出封包', 'warn');
    else {
      const r = transact(st, d.id, { proto: 'icmp', dst: ip, vrf, size, df, ...(srcIp != null ? { srcIp } : {}) });
      app.showTrace(`${d.name}# ${line}`, r.log, r.hops, r);
      print('Type escape sequence to abort.', 'dim');
      print(`Sending 5, ${size}-byte ICMP Echos to ${fmtIp(ip)}, timeout is 2 seconds:`);
      if (df) print('Packet sent with the DF bit set');
      // M：收到「需要分段」(could not fragment)
      const un = unreachOf(st, d.id, r);
      // &：收到 Time Exceeded（packet lifetime exceeded）—— TTL 在路上用完了，路上有迴圈。它不受 unreachable 的速率限制，五個都收得到
      print(r.ok ? '!!!!!' : r.ptb || r.dfLocal ? 'MMMMM' : un && un.code === 'T' ? '&&&&&' : un ? 'U.U.U' : '.....', r.ok ? 'ok' : 'bad');
      const t = r.ok ? pingStats(st, r, 5, size + 18) : null;
      print(`Success rate is ${r.ok ? 100 : 0} percent (${r.ok ? 5 : 0}/5)${r.ok ? `, round-trip min/avg/max = ${iosMs(t.min)}/${iosMs(t.avg)}/${iosMs(t.max)} ms` : ''}`);
      if (r.ptb || r.dfLocal) print(`（M 代表 could not fragment：路徑上的 MTU 只有 ${r.ptb ? r.ptb.mtu : r.dfLocal}）`, 'hint');
      if (un && un.code === 'T') print(`（& 代表 ${fmtIp(un.from)} 回了 ICMP Time Exceeded（packet lifetime exceeded）：封包的 TTL 在路上用完了 —— 路上有路由迴圈，traceroute 看得到是哪幾台在互相丟）`, 'hint');
      else if (un) print(`（U 代表 ${fmtIp(un.from)} 回了 ICMP Destination Unreachable（${{ A: 'administratively prohibited：被 ACL 擋掉', N: 'network unreachable：它沒有往這裡的路由', H: 'host unreachable：找不到這台主機' }[un.code]}）；中間的 . 是路由器限制 ICMP 錯誤訊息的速率）`, 'hint');
      if (!r.ok) print('  ↳ ' + r.reason, 'hint');
    }
    return true;
  }
  if (tok[tok.length - 1] === '?' && 'show'.startsWith(tok[0])) { CMDS.forEach((c) => print('  ' + c, 'dim')); return true; }
  // traceroute <IP>
  if (tok[0].length >= 4 && 'traceroute'.startsWith(tok[0])) {
    traceLines(app, d, line, print);
    return true;
  }
  // debug / undebug：只是執行期的開關，不會寫進設定
  const isUndebug = (tok[0].length >= 1 && 'undebug'.startsWith(tok[0]) && tok[0] !== 'u' ? true : tok[0] === 'u' || tok[0] === 'un') || (tok[0] === 'no' && (tok[1] || '').length >= 2 && 'debug'.startsWith(tok[1]));
  if (isUndebug || (tok[0].length >= 3 && 'debug'.startsWith(tok[0]))) {
    const rest = tok.slice(isUndebug && tok[0] === 'no' ? 2 : 1);
    const pre = (x, full, n = 2) => !!x && x.length >= n && full.startsWith(x);
    const [a0, a1, a2] = rest;
    const what = a0 === 'all' ? 'all'
      : a0 === 'ip' && pre(a1, 'packet') ? 'packet' : a0 === 'ip' && pre(a1, 'icmp') ? 'icmp'
      : a0 === 'ip' && pre(a1, 'ospf') && pre(a2, 'adjacency', 1) ? 'ospfAdj' : a0 === 'ip' && pre(a1, 'ospf') && pre(a2, 'hello', 1) ? 'ospfHello'
      : a0 === 'ip' && pre(a1, 'dhcp') && pre(a2, 'server', 1) && pre(rest[3], 'packet', 1) ? 'dhcpPkt' : a0 === 'ip' && pre(a1, 'dhcp') && pre(a2, 'server', 1) && pre(rest[3], 'events', 1) ? 'dhcpEv'
      : a0 === 'ip' && pre(a1, 'rip', 2) ? 'rip' : a0 === 'ip' && pre(a1, 'ftp', 2) ? 'ftp'
      : pre(a0, 'crypto') && pre(a1, 'isakmp', 1) ? 'isakmp' : pre(a0, 'crypto') && pre(a1, 'ipsec', 2) ? 'ipsec' : pre(a0, 'crypto') && pre(a1, 'ikev2', 2) ? 'ikev2' : null;
    const SUPPORTED = 'debug ip packet、debug ip icmp、debug ip ospf adj、debug ip ospf hello、debug ip rip、debug ip dhcp server packet、debug ip dhcp server events、debug ip ftp、debug crypto isakmp、debug crypto ikev2、debug crypto ipsec、undebug all';
    if (!what) { print(`% 這個模擬支援：${SUPPORTED}`, 'warn'); return true; }
    if (what === 'all' && !isUndebug) { print(`% debug all 會把設備塞爆，真的設備上請不要這樣做。這個模擬支援：${SUPPORTED}`, 'warn'); return true; }
    const had = { ...(debugOf(st, d.id) || {}) };
    setDebug(st, d.id, what, !isUndebug);
    if (what === 'all') print('All possible debugging has been turned off');
    else print(`${DEBUG_KINDS[what]} ${isUndebug ? 'off' : 'on'}`);
    if (!isUndebug && what === 'packet') print('（只看得到給這台路由器自己、或它自己送出的封包，以及它丟掉的封包；經過它轉送的封包由 CEF 處理，不會出現在這裡）', 'hint');
    if (!isUndebug && (what === 'ospfAdj' || what === 'ospfHello') && !had.ospfAdj && !had.ospfHello) print('（鄰居建不起來的話，每個 Hello 間隔就會印出原因：區域、計時器、遮罩、驗證、MTU。讓時間前進就看得到；建好的鄰居不會一直印）', 'hint');
    if (!isUndebug && what === 'rip') print('（每 30 秒印一次送出、收到、被丟掉的 RIP 更新：版本不對是 illegal version、驗證不對是 invalid authentication。讓時間前進就看得到）', 'hint');
    if (!isUndebug && what === 'ftp') print('（copy ftp://… 的時候，控制連線（TCP 21）上的每一句都會印出來：---> 是這台設備送的指令，三位數開頭的是伺服器的回應。密碼會照樣印出來：FTP 是明文）', 'hint');
    if (!isUndebug && (what === 'dhcpPkt' || what === 'dhcpEv') && !had.dhcpPkt && !had.dhcpEv) print('（這台路由器發出或續約租約的時候會印出 DISCOVER / OFFER / REQUEST / ACK。用戶端 sudo dhcpcd -n eth0 或重新接線就看得到）', 'hint');
    if (!isUndebug && ['isakmp', 'ikev2', 'ipsec'].includes(what) && !had.isakmp && !had.ikev2 && !had.ipsec) print('（通道協商的過程與失敗的原因會印在這裡。IKEv1 看 debug crypto isakmp，IKEv2 看 debug crypto ikev2，第二階段看 debug crypto ipsec）', 'hint');
    return true;
  }
  // IOS XE 的 Embedded Packet Capture：monitor capture …、no monitor capture <名稱>、show monitor capture [<名稱>] [buffer brief | detailed]
  {
    const raw = line.trim().split(/\s+/), isNo = tok[0] === 'no', mi = isNo ? 1 : 0;
    const isMon = (k) => (tok[k] || '').length >= 3 && 'monitor'.startsWith(tok[k]) && (tok[k + 1] || '').length >= 3 && 'capture'.startsWith(tok[k + 1]);
    if (isMon(mi) && isIos(d)) {
      for (const l of isNo ? epcDelete(st, d, raw[mi + 2]) : epcCmd(st, d, raw.slice(mi + 2))) print(l, l.startsWith('%') ? 'warn' : undefined);
      return true;
    }
    if (tok[0].length >= 2 && 'show'.startsWith(tok[0]) && isMon(1) && isIos(d)) {
      const bi = tok.findIndex((x, k) => k > 2 && x.length >= 3 && 'buffer'.startsWith(x));
      const name = raw[3] && bi !== 3 ? raw[3] : null;
      for (const l of epcShow(st, d, name, bi > 0 ? ((tok[bi + 1] || 'brief').startsWith('d') ? 'detailed' : 'brief') : null)) print(l);
      return true;
    }
  }
  // NX-OS 的 QoS：show queuing interface <埠>、show interface <埠> priority-flow-control、show policy-map type <種類> <名稱>
  {
    const hint = (l) => print(l, l.startsWith('（') ? 'hint' : 'pre');
    if (/^sh(?:o(?:w)?)?\s+int(?:erface)?\s+priority-flow-control(?:\s+detail)?$/i.test(line.trim())) { showPfc(st, d).forEach(hint); return true; }
    // show interface fec：要搶在「show interface <介面名稱>」之前
    if (/^sh(?:o(?:w)?)?\s+int(?:erface)?\s+fec$/i.test(line.trim())) { showFec(st, d).forEach(hint); return true; }
    const q = line.trim().match(/^sh(?:o(?:w)?)?\s+queuing\s+interface\s+(.+)$/i);
    if (q) { showQueuing(st, d, portByName(d, q[1])).forEach(hint); return true; }
    const pf = line.trim().match(/^sh(?:o(?:w)?)?\s+int(?:erface)?\s+(.+?)\s+priority-flow-control$/i);
    if (pf) { const p = portByName(d, pf[1]); if (p) showPfc(st, d, p).forEach(hint); else print('% Invalid interface', 'warn'); return true; }
    const pm = line.trim().match(/^sh(?:o(?:w)?)?\s+policy-map\s+type\s+(qos|network-qos|queuing)\s+(\S+)$/i);
    if (pm) { showNxPolicy(st, d, { qos: 'qos', 'network-qos': 'nq', queuing: 'que' }[pm[1].toLowerCase()], pm[2]).forEach(hint); return true; }
    // show routing hash <來源> <目的> [<來源埠> <目的埠>] [vrf <名稱>]：這一條流會被雜湊到哪一條路
    const rh = line.trim().match(RX_ROUTING_HASH);
    if (rh) { showRoutingHash(st, d, rh[1] || '').forEach(hint); return true; }
    // show snapshots compare <快照 1> <快照 2> [summary]：維護前後的對照
    // show interface nve1 / nve 1：要搶在「show interface <介面名稱>」之前
    if (RX_INT_NVE.test(line.trim())) { showIntNve(st, d).forEach(hint); return true; }
    // show bgp l2vpn evpn vni-id <VNI>：只看某一個 VNI
    const ev = line.trim().match(RX_EVPN_VNI);
    if (ev) { showEvpnTable(st, d, +ev[1]).forEach(hint); return true; }
    // show scheduler job | schedule name <名稱>、show file bootflash:<檔名>
    const sj = line.trim().match(/^sh(?:o(?:w)?)?\s+sched(?:u(?:l(?:e(?:r)?)?)?)?\s+(job|schedule)\s+name\s+(\S+)$/i);
    if (sj) { schedShow(st, d, sj[1].toLowerCase(), sj[2]).forEach(hint); return true; }
    const sf = isNexus(d) && line.trim().match(/^sh(?:o(?:w)?)?\s+file\s+(?:bootflash:)?\/*(\S+)$/i);
    if (sf) {
      ensureFlash(d);
      const f = d.flash.files[sf[1]];
      if (!f) print('No such file or directory', 'warn'); else if (!f.lines) print(`（${sf[1]} 不是文字檔）`, 'hint'); else f.lines.forEach((l) => print(l, 'dim'));
      return true;
    }
    const sc = line.trim().match(RX_SNAP_COMPARE);
    if (sc) { showSnapCompare(st, d, sc[1], sc[2], !!sc[3]).forEach(hint); return true; }
  }
  // show archive config differences [A [B]]、show archive log config all | user <名稱>
  if (tok[0].length >= 2 && 'show'.startsWith(tok[0]) && (tok[1] || '').length >= 3 && 'archive'.startsWith(tok[1]) && tok[2] && tok[2].length >= 3) {
    const raw = line.trim().split(/\s+/);
    if ('config'.startsWith(tok[2]) && tok[3] && tok[3].length >= 3 && 'differences'.startsWith(tok[3])) {
      const pick = (name) => {
        if (!name || /^(nvram:)?startup-config$/i.test(name)) return { lines: startupConfig(st, d), label: 'nvram:startup-config' };
        if (/^(system:)?running-config$/i.test(name)) return { lines: runningConfig(st, d), label: 'system:running-config' };
        const f = d.flash && d.flash.files[name.replace(/^(boot)?flash:\/?/i, '')];
        return f && f.kind === 'config' ? { lines: f.lines, label: name } : { err: `%Error opening ${name} (No such file or directory)` };
      };
      const A = raw[4] ? pick(raw[4]) : pick(null), B = raw[5] ? pick(raw[5]) : raw[4] ? pick('running-config') : pick('running-config');
      if (A.err || B.err) { print(A.err || B.err, 'warn'); return true; }
      if (!A.lines) { print('%Error opening nvram:startup-config (No such file or directory)', 'warn'); return true; }
      const diff = cfgDiff(A.lines, B.lines);
      print('', 'pre');
      print('!Contextual Config Diffs:', 'pre');
      if (!diff.length) print('!No changes were found', 'pre');
      diff.forEach((l) => print(l, /^\s*\+/.test(l) ? 'ok' : /^\s*-/.test(l) ? 'bad' : 'pre'));
      print(`（- 是只在 ${A.label} 裡的，+ 是只在 ${B.label} 裡的）`, 'hint');
      return true;
    }
    if ('log'.startsWith(tok[2]) && tok[3] && 'config'.startsWith(tok[3])) {
      const all = ((st.dyn && st.dyn.cfglog) || {})[d.id] || [];
      const L = d.archive && d.archive.log;
      if (!L || !L.on) { print('（archive log config 沒有開 logging enable：設定變更不會被記錄）', 'hint'); if (!all.length) return true; }
      const user = tok[4] && 'user'.startsWith(tok[4]) ? (raw[5] || '') : null;
      const rows = user ? all.filter((e) => e.user === user) : all;
      print(' idx   sess           user@line      Logged command', 'pre');
      for (const e of rows) print(`${String(e.n).padStart(5)} ${String(e.sess).padStart(6)} ${(e.user + '@' + e.line).padStart(22)}  |${e.cmd}`, 'pre');
      if (!rows.length) print(user ? `（${user} 沒有任何設定變更紀錄）` : '（還沒有任何設定變更紀錄）', 'hint');
      return true;
    }
  }
  // show port-security interface <埠>、show port-security address
  if (tok[0].length >= 2 && 'show'.startsWith(tok[0]) && tok[1] === 'port-security' && tok[2]) {
    if (!isSw(d)) { print('% 這個指令只適用於交換器', 'warn'); return true; }
    if (tok[2].length >= 2 && 'address'.startsWith(tok[2])) {
      print('               Secure Mac Address Table', 'pre');
      print('-----------------------------------------------------------------------------', 'pre');
      print(pad('Vlan', 8) + pad('Mac Address', 17) + pad('Type', 26) + pad('Ports', 10) + 'Remaining Age', 'pre');
      let n = 0;
      for (const p of d.ports) {
        const c = d.sw.ports[p.id].ps;
        if (!c || !c.on) continue;
        const v = d.sw.ports[p.id].vlan, rec = (st.dyn.psec || {})[d.id + ':' + p.id] || { dyn: [] };
        const rows = [...String(c.macs || '').split(/[,\s]+/).filter(Boolean).map((m) => [m, 'SecureConfigured']), ...String(c.stickyMacs || '').split(/[,\s]+/).filter(Boolean).map((m) => [m, 'SecureSticky']), ...rec.dyn.map((m) => [m, 'SecureDynamic'])];
        for (const [m, t] of rows) { print(pad(String(v).padStart(4), 8) + pad(dotMac(m), 17) + pad(t, 26) + pad(p.label, 10) + '-', 'pre'); n++; }
      }
      print('-----------------------------------------------------------------------------', 'pre');
      print(`Total Addresses in System (excluding one mac per port)     : ${Math.max(0, n - 1)}`, 'pre');
      return true;
    }
    if (tok[2].length >= 3 && 'interface'.startsWith(tok[2]) && tok[3]) {
      const p = portByName(d, tok.slice(3).join(''));
      if (!p) { print(`% 找不到介面「${tok.slice(3).join(' ')}」`, 'warn'); return true; }
      psecIfLines(st, d, p).forEach((l) => print(l, l.startsWith('（') ? 'hint' : 'pre'));
      return true;
    }
  }
  // show spanning-tree vlan <n> [detail]
  if (tok[0].length >= 2 && 'show'.startsWith(tok[0]) && tok[1] && tok[1].length >= 2 && 'spanning-tree'.startsWith(tok[1]) && tok[2] === 'vlan' && /^\d+$/.test(tok[3] || '')) {
    if (!isSw(d) || !d.rt.stp) { print('% 這個指令只適用於交換器', 'warn'); return true; }
    const v = +tok[3];
    if (tok[4] && 'detail'.startsWith(tok[4])) { stpDetailLines(st, d, v).forEach((l) => print(l, 'pre')); return true; }
    const all = SHOW['show spanning-tree'](st, d), name = 'VLAN' + String(v).padStart(4, '0'), k = all.indexOf(name);
    if (k < 0) { print(`Spanning tree instance(s) for vlan ${v} does not exist.`, 'warn'); return true; }
    let e = k + 1; while (e < all.length && !/^VLAN\d{4}$/.test(all[e])) e++;
    all.slice(k, e).forEach((l) => print(l, 'pre'));
    return true;
  }
  // show power inline <埠> [detail]
  if (tok[0].length >= 2 && 'show'.startsWith(tok[0]) && tok[1] && tok[1].length >= 3 && 'power'.startsWith(tok[1]) && tok[2] && 'inline'.startsWith(tok[2]) && tok[3] && !'upoe-plus'.startsWith(tok[3])) {
    const det = tok.length > 4 && 'detail'.startsWith(tok[tok.length - 1]);
    const name = tok.slice(3, det ? -1 : undefined);
    const p = portByName(d, name.join(''));
    if (!p) { print(`% 找不到介面「${name.join(' ')}」`, 'warn'); return true; }
    (det ? powerInlineDetail(st, d, p) : powerInlineLines(st, d, p)).forEach((l) => print(l, l.startsWith('（') ? 'hint' : 'pre'));
    return true;
  }
  // show storm-control <埠>
  if (tok[0].length >= 2 && 'show'.startsWith(tok[0]) && tok[1] && tok[1].length >= 5 && 'storm-control'.startsWith(tok[1]) && tok[2] && !'broadcast'.startsWith(tok[2])) {
    const p = portByName(d, tok.slice(2).join(''));
    if (!p) { print(`% 找不到介面「${tok.slice(2).join(' ')}」`, 'warn'); return true; }
    stormLines(st, d, p).forEach((l) => print(l, l.startsWith('（') ? 'hint' : 'pre'));
    return true;
  }
  // show vlan id <N>、show ip dhcp pool <名稱>、show ip cef <位址>、show logging last <N>
  if (tok[0].length >= 2 && 'show'.startsWith(tok[0])) {
    const raw = line.trim().split(/\s+/), p = (l) => { l.forEach((x) => print(x, x.startsWith('（') ? 'hint' : 'pre')); return true; };
    if (tok.length === 4 && 'vlan'.startsWith(tok[1]) && tok[1].length >= 2 && tok[2] === 'id' && /^\d+$/.test(tok[3])) return p(vlanLines(st, d, SHOW['show vlan brief'](st, d), +tok[3]));
    if (tok.length === 5 && tok[1] === 'ip' && tok[2] === 'dhcp' && tok[3] === 'pool' && !isNexus(d)) return p(dhcpPoolLines(st, d, raw[4]));
    if (tok.length === 4 && tok[1] === 'ip' && tok[2] === 'cef' && !isNexus(d) && parseIp(tok[3]) != null) return p(cefLines(st, d, d.routing ? ribOf(d).rib : [], parseIp(tok[3])));
    if (tok.length === 4 && tok[1].length >= 3 && 'logging'.startsWith(tok[1]) && 'last'.startsWith(tok[2]) && isNexus(d)) {
      if (!/^\d+$/.test(tok[3]) || +tok[3] < 1 || +tok[3] > 9999) { print("% Invalid number, range is (1:9999)", 'warn'); return true; }
      return p(logRows(st, d).slice(-tok[3]).map((r) => r.line));
    }
    // show mac address-table dynamic | static | vlan <N> | address <MAC> [vlan <N>] [interface <埠>]
    if (tok[1] === 'mac' && tok[2] && 'address-table'.startsWith(tok[2]) && tok.length >= 4 && isSw(d) && ('dynamic'.startsWith(tok[3]) || (tok.length >= 5 && ['vlan', 'address'].some((k) => k.startsWith(tok[3]))))) {
      const lines = macFilter(st, d, tok.slice(3));
      if (lines) return p(lines);
    }
  }
  // show mac address-table interface <埠>
  if (tok[0].length >= 2 && 'show'.startsWith(tok[0]) && tok[1] === 'mac' && tok[2] && 'address-table'.startsWith(tok[2]) && tok[3] && tok[3].length >= 3 && 'interface'.startsWith(tok[3]) && tok[4]) {
    if (!isSw(d)) { print('% 這個指令只適用於交換器', 'warn'); return true; }
    const p = portByName(d, tok.slice(4).join(''));
    if (!p) { print(`% 找不到介面「${tok.slice(4).join(' ')}」`, 'warn'); return true; }
    const all = macRows(st, d), rows = all.filter((r) => r.port === p.id), bg = all.bogus && all.bogus.port === p.id ? all.bogus : null;
    print('          Mac Address Table', 'pre');
    print('-------------------------------------------', 'pre');
    print(pad('Vlan', 8) + pad('Mac Address', 18) + pad('Type', 12) + 'Ports', 'pre');
    for (const r of rows) print(pad(String(r.vlan).padStart(4), 8) + pad(dotMac(r.mac), 18) + pad(r.type, 12) + r.label, 'pre');
    if (bg) { for (const m of bg.sample) print(pad(String(bg.vlan).padStart(4), 8) + pad(dotMac(m), 18) + pad('DYNAMIC', 12) + bg.label, 'pre'); print(`（… 另外還有 ${(bg.n - bg.sample.length).toLocaleString('en')} 筆亂造的 MAC 都學在這個埠）`, 'hint'); }
    print(`Total Mac Addresses for this criterion: ${rows.length + (bg ? bg.n : 0)}`, 'pre');
    return true;
  }
  // show crypto pki certificates [verbose] [trustpoint]、show crypto pki trustpoints [status]
  if (tok[0].length >= 2 && 'show'.startsWith(tok[0]) && (tok[1] || '').length >= 3 && 'crypto'.startsWith(tok[1]) && tok[2] === 'pki' && (tok[3] || '').length >= 4) {
    const raw = line.trim().split(/\s+/), rest = raw.slice(4).filter((x) => !/^verbose$/i.test(x));
    let lines = null;
    if ('certificates'.startsWith(tok[3])) lines = pkiCertLines(st, d, rest[0]);
    else if ('trustpoints'.startsWith(tok[3])) lines = pkiTrustpointLines(st, d, /^st/i.test(rest[0] || ''));
    if (lines) { lines.forEach((l) => print(l, l.startsWith('（') ? 'hint' : 'pre')); return true; }
  }
  // show flow monitor <名稱> cache：Flexible NetFlow 的快取
  if (tok[0].length >= 2 && 'show'.startsWith(tok[0]) && tok[1] === 'flow' && (tok[2] || '').length >= 3 && 'monitor'.startsWith(tok[2]) && tok[3] && (!tok[4] || 'cache'.startsWith(tok[4]))) {
    flowMonitorLines(st, d, line.trim().split(/\s+/)[3]).forEach((l) => print(l, l.startsWith('（') ? 'hint' : 'pre')); // 名稱分大小寫
    return true;
  }
  // show lisp instance-id <IID> ipv4 map-cache | database
  if (tok[0].length >= 2 && 'show'.startsWith(tok[0]) && tok[1] === 'lisp' && /^instance-id$/i.test(tok[2] || '') && /^[0-9]+$/.test(tok[3] || '') && tok[4] === 'ipv4' && ['map-cache', 'database'].includes(tok[5])) {
    lispShow(st, d, tok[5], tok[3]).forEach((l) => print(l, l.startsWith('（') || l.startsWith('  （') ? 'hint' : 'pre'));
    return true;
  }
  // show telemetry transport <n> [detail]
  if (tok[0].length >= 2 && 'show'.startsWith(tok[0]) && tok[1] === 'telemetry' && tok[2] === 'transport' && /^\d+$/.test(tok[3] || '')) {
    showTelTransport(st, d, (tok[4] || '') === 'detail' || !tok[4], tok[3]).forEach((l) => print(l, l.startsWith('（') ? 'hint' : 'pre'));
    return true;
  }
  // show running-config interface <名稱>：只印那一個介面的設定（名稱可以縮寫：tu0、gi0/0/1、lo0）
  if (tok[0].length >= 2 && 'show'.startsWith(tok[0]) && (tok[1] || '').length >= 3 && 'running-config'.startsWith(tok[1]) && (tok[2] || '').length >= 3 && 'interface'.startsWith(tok[2]) && tok[3]) {
    const want = tok.slice(3).join('').toLowerCase().match(/^([a-z-]+)([\d/.:]+)$/);
    const lines = runningConfig(st, d);
    const at = want ? lines.findIndex((l) => { const k = (l.match(/^interface (\S+)$/) || [])[1]; const m = k && k.toLowerCase().match(/^([a-z-]+)([\d/.:]+)$/); return !!m && m[1].startsWith(want[1]) && m[2] === want[2]; }) : -1;
    if (at < 0) { print(`% 找不到介面「${tok.slice(3).join(' ')}」`, 'warn'); return true; }
    let end = at + 1;
    while (end < lines.length && lines[end].startsWith(' ')) end++;
    const block = lines.slice(at, end);
    ['Building configuration...', '', `Current configuration : ${block.join('\n').length + 1} bytes`, '!', ...block, 'end'].forEach((l) => print(l, 'pre'));
    return true;
  }
  // show interfaces [名稱]、show monitor session <n>
  if (tok[0].length >= 2 && 'show'.startsWith(tok[0]) && tok[1] && tok[1].length >= 3 && 'interfaces'.startsWith(tok[1]) && tok.length >= 4 && tok[tok.length - 1].length >= 2 && 'switchport'.startsWith(tok[tok.length - 1])) {
    const p = portByName(d, tok.slice(2, -1).join(''));
    if (!p) { print(`% 找不到介面「${tok.slice(2, -1).join(' ')}」`, 'warn'); return true; }
    if (!isSw(d) || d.sw.ports[p.id].mode === 'routed') { print(`Name: ${p.label}`, 'pre'); print('Switchport: Disabled', 'pre'); return true; }
    switchportLines(st, d, p).forEach((l) => print(l, l.startsWith('（') ? 'hint' : 'pre'));
    return true;
  }
  if (tok[0].length >= 2 && 'show'.startsWith(tok[0]) && tok[1] && tok[1].length >= 3 && 'interfaces'.startsWith(tok[1]) && !(tok[2] && ['status', 'trunk', 'counters', 'switchport', 'transceiver', 'description'].some((w) => tok[2].length >= 2 && w.startsWith(tok[2])))) {
    const name = tok.slice(2).join('');
    // Null0：永遠是 up 的丟棄介面（IOS）。被丟棄路由丟掉的封包走 CEF，不會算進這裡的計數器
    if (/^null0$/i.test(name) && !isNexus(d) && (d.kind === 'router' || d.kind === 'l3switch')) {
      ['Null0 is up, line protocol is up ', '  Hardware is Unknown', '  MTU 1500 bytes, BW 10000000 Kbit/sec, DLY 0 usec, ', '     reliability 255/255, txload 0/255, rxload 0/255', '  Encapsulation ARPA, loopback not set', '  Keepalive set (10 sec)',
        '  Last input never, output never, output hang never', '  Last clearing of "show interface" counters never', '  Input queue: 0/75/0/0 (size/max/drops/flushes); Total output drops: 0', '  Queueing strategy: fifo', '  Output queue: 0/0 (size/max)',
        '  5 minute input rate 0 bits/sec, 0 packets/sec', '  5 minute output rate 0 bits/sec, 0 packets/sec', '     0 packets input, 0 bytes, 0 no buffer', '     Received 0 broadcasts (0 IP multicasts)', '     0 runts, 0 giants, 0 throttles ',
        '     0 input errors, 0 CRC, 0 frame, 0 overrun, 0 ignored, 0 abort', '     0 packets output, 0 bytes, 0 underruns', '     0 output errors, 0 collisions, 0 interface resets', '     0 unknown protocol drops', '     0 output buffer failures, 0 output buffers swapped out',
        `（Null0 永遠是 up，底下只能設 ip unreachables${d.null0Unreach === false ? '：現在是 no ip unreachables，被丟棄路由丟掉的封包不回 ICMP' : '：現在是預設值，被丟棄路由丟掉的封包會回 ICMP host unreachable 給來源'}。封包是在 CEF 裡丟掉的，不會算進這裡的計數器）`,
      ].forEach((l) => print(l, l.startsWith('（') ? 'hint' : 'pre'));
      return true;
    }
    const tu = name ? tunByName(d, name) : undefined;
    if (tu !== undefined) {
      if (!tu) { print(`% 找不到介面「${tok.slice(2).join(' ')}」`, 'warn'); return true; }
      tunnelDetail(st, d, tu).forEach((l) => print(l, l.startsWith('（') ? 'hint' : 'pre'));
      return true;
    }
    // 子介面、VLAN 介面、Loopback
    const vi = name && !portByName(d, name) ? l3IfByName(d, name) : null;
    if (vi && isVirtIf(vi)) { virtIfDetail(st, d, vi).forEach((l) => print(l, l.startsWith('（') ? 'hint' : 'pre')); return true; }
    const ports = name ? [portByName(d, name)] : d.ports.filter((p) => st.rt.links[d.id + ':' + p.id] || (d.sw && d.sw.ports[p.id] && d.sw.ports[p.id].shut));
    if (name && !ports[0]) { print(`% 找不到介面「${tok.slice(2).join(' ')}」`, 'warn'); return true; }
    for (const p of ports) ifaceDetail(st, d, p).forEach((l) => print(l, l.startsWith('（') ? 'hint' : 'pre'));
    if (!name) for (const i of d.ifaces.filter(isVirtIf)) virtIfDetail(st, d, i).forEach((l) => print(l, l.startsWith('（') ? 'hint' : 'pre'));
    if (!name) for (const i of d.ifaces.filter(isTunIf)) tunnelDetail(st, d, i).forEach((l) => print(l, l.startsWith('（') ? 'hint' : 'pre'));
    return true;
  }
  if (tok[0].length >= 2 && 'show'.startsWith(tok[0]) && (tok[1] || '').length >= 3 && 'policy-map'.startsWith(tok[1]) && tok[2] && tok[2].length >= 3 && 'interface'.startsWith(tok[2]) && tok[3]) {
    const p = portByName(d, tok.slice(3).join('').replace(/\.\d+$/, ''));
    const sub = tok.slice(3).join('').match(/\.(\d+)$/);
    const i = p && d.ifaces.find((x) => x.bind.port === p.id && (sub ? x.bind.t === 'sub' && x.id === `${p.id}.${+sub[1]}` : x.bind.t === 'port'));
    if (!i) { print(`% 找不到介面「${tok.slice(3).join(' ')}」`, 'warn'); return true; }
    const lines = policyIfLines(st, d, i);
    (lines.length ? lines : [`（${i.label} 上沒有套用任何 service-policy）`]).forEach((l) => print(l, l.startsWith('（') ? 'hint' : 'pre'));
    return true;
  }
  if (tok[0].length >= 2 && 'show'.startsWith(tok[0]) && tok[1] === 'ipv6' && (tok[2] || '').length >= 2 && 'route'.startsWith(tok[2]) && tok[3] && (parseIp6(tok[3]) != null || parseCidr6(tok[3]) != null)) {
    if (!d.routing || !d.v6routing) { print('% IPv6 routing not enabled', 'warn'); return true; }
    const c = parseCidr6(tok[3]), exact = tok[3].includes('/');
    const { rib } = rib6Of(d);
    let hit;
    if (exact) hit = rib.filter((r) => r.bits === c.bits && r.net === net6(c.ip, c.bits));
    else {
      const best = rib.filter((r) => net6(c.ip, r.bits) === r.net && (r.bits > 0 || c.ip === 0n) && !r.null0).reduce((a, r) => (!a || r.bits > a.bits ? r : a), null);
      hit = best ? rib.filter((r) => r.net === best.net && r.bits === best.bits && r.type === best.type) : [];
    }
    if (!hit.length) { print('% Route not found', 'warn'); return true; }
    route6Entry(st, d, hit).forEach((l) => print(l, 'pre'));
    return true;
  }
  if (tok[0].length >= 2 && 'show'.startsWith(tok[0]) && tok[1] === 'ip' && (tok[2] || '').length >= 3 && 'interface'.startsWith(tok[2]) && tok[3] && !'brief'.startsWith(tok[3])) {
    const name = tok.slice(3).join('');
    // Null0 沒有位址
    if (/^null0$/i.test(name) && !isNexus(d) && (d.kind === 'router' || d.kind === 'l3switch')) { print('Null0 is up, line protocol is up', 'pre'); print('  Internet protocol processing disabled', 'pre'); return true; }
    const i = l3IfByName(d, name);
    if (!i) { print(`% 找不到介面「${tok.slice(3).join(' ')}」`, 'warn'); return true; }
    ipIfLines(st, d, i).forEach((l) => print(l, l.startsWith('（') ? 'hint' : 'pre'));
    return true;
  }
  if (tok[0].length >= 2 && 'show'.startsWith(tok[0]) && tok[1] === 'ipv6' && (tok[2] || '').length >= 3 && 'interface'.startsWith(tok[2]) && tok[3] && !'brief'.startsWith(tok[3])) {
    const name = tok.slice(3).join('');
    const i = l3IfByName(d, name);
    if (!i) { print(`% 找不到介面「${tok.slice(3).join(' ')}」`, 'warn'); return true; }
    ipv6IfLines(st, d, i).forEach((l) => print(l, l.startsWith('（') ? 'hint' : 'pre'));
    return true;
  }
  // show ip eigrp topology <網段>[/長度] 或 <網段> <遮罩>
  {
    const m = line.trim().match(/^sh(?:o(?:w)?)?\s+ip\s+eigrp\s+(?:\d+\s+)?to(?:p(?:o(?:l(?:o(?:g(?:y)?)?)?)?)?)?\s+(\d+\.\d+\.\d+\.\d+)(?:\/(\d+)|\s+(\d+\.\d+\.\d+\.\d+))?$/i);
    if (m && parseIp(m[1]) != null) {
      const bits = m[2] != null ? +m[2] : m[3] != null ? parseMask(m[3]) : null;
      eigrpTopoEntryLines(st, d, longIf, parseIp(m[1]), bits).forEach((l) => print(l, l.startsWith('（') ? 'hint' : 'pre'));
      return true;
    }
    // show eigrp address-family ipv4 | ipv6 topology <網段>、show ipv6 eigrp topology <前綴>
    const m2 = line.trim().match(/^sh(?:o(?:w)?)?\s+(?:ipv6\s+eigrp|eigrp\s+address-family\s+(ipv4|ipv6))\s+(?:\d+\s+)?to(?:p(?:o(?:l(?:o(?:g(?:y)?)?)?)?)?)?\s+(\S+?)(?:\s+(\d+\.\d+\.\d+\.\d+))?$/i);
    if (m2 && !/^(all-links|active)$/i.test(m2[2])) {
      const v6 = !m2[1] || m2[1].toLowerCase() === 'ipv6';
      if (v6) {
        const c = parseCidr6(m2[2].includes('/') ? m2[2] : m2[2] + '/128');
        if (!c) { print('用法：show ipv6 eigrp topology <前綴/長度>', 'warn'); return true; }
        eigrpTopoEntryLines(st, d, longIf, c.ip, m2[2].includes('/') ? c.bits : null, { af: 6 }).forEach((l) => print(l, l.startsWith('（') ? 'hint' : 'pre'));
        return true;
      }
      const mm = m2[2].match(/^(\d+\.\d+\.\d+\.\d+)(?:\/(\d+))?$/);
      if (mm) {
        const bits = mm[2] != null ? +mm[2] : m2[3] ? parseMask(m2[3]) : null;
        eigrpTopoEntryLines(st, d, longIf, parseIp(mm[1]), bits).forEach((l) => print(l, l.startsWith('（') ? 'hint' : 'pre'));
        return true;
      }
    }
  }
  // show ip protocols vrf <名稱>
  if (tok[0].length >= 2 && 'show'.startsWith(tok[0]) && tok[1] === 'ip' && (tok[2] || '').length >= 4 && 'protocols'.startsWith(tok[2]) && tok[3] === 'vrf') {
    const v = line.trim().split(/\s+/)[4];
    if (!v || !(d.vrfs || {})[v]) { print(v ? `% VRF ${v} does not exist` : '用法：show ip protocols vrf <名稱>', 'warn'); return true; }
    protocolLines(st, d, v).forEach((l) => print(l, l.startsWith('（') ? 'hint' : 'pre'));
    return true;
  }
  // show vrf detail <名稱>
  {
    const m = line.trim().match(/^sh(?:o(?:w)?)?\s+vrf\s+detail\s+(\S+)$/i);
    if (m) { showVrfDetail(st, d, m[1]).forEach((l) => print(l, l.startsWith('（') ? 'hint' : 'pre')); return true; }
  }
  // show vpc consistency-parameters vpc <編號>（NX-OS）
  {
    const m = line.trim().match(/^sh(?:o(?:w)?)?\s+vpc\s+consistency-parameters\s+vpc\s+(\d+)$/i);
    if (m) { showVpcConsistency(st, d, +m[1]).forEach((l) => print(l, l.startsWith('（') ? 'hint' : 'pre')); return true; }
  }
  // show ip arp [<位址>] [vrf <名稱>]（NX-OS 還有 vrf all、vrf default）；IOS 的 vrf 寫在位址前面，也可以是 show arp
  {
    const nx = isNexus(d), W = '(\\d+\\.\\d+\\.\\d+\\.\\d+)', m = line.trim().match(new RegExp(`^sh(?:o(?:w)?)?\\s+${nx ? 'ip\\s+' : '(?:ip\\s+)?'}arp?(?:\\s+${W})?(?:\\s+vrf\\s+(\\S+)${nx ? '()' : `(?:\\s+${W})?`})?$`, 'i'));
    if (m && (m[1] || m[2]) && !(m[1] && m[3])) {
      const v = !m[2] || (nx && m[2] === 'default') ? '' : m[2], a = m[1] || m[3], o = { vrf: v, ip: a ? parseIp(a) : null };
      if (a && o.ip == null) { print(`% Invalid input detected：${a}`, 'warn'); return true; }
      if (v && !(nx && v === 'all') && !(d.vrfs || {})[v]) { print(`（沒有 ${v} 這個 VRF：show vrf 看有哪些，大小寫要一樣）`, 'hint'); return true; }
      (nx ? nxArp : iosArp)(st, d, o).forEach((l) => print(l, l.startsWith('（') ? 'hint' : 'pre'));
      return true;
    }
  }
  // show ip route vrf <名稱> [connected | static | ospf | bgp | <位址> [遮罩]]
  let rvrf = '';
  if (tok[0].length >= 2 && 'show'.startsWith(tok[0]) && tok[1] === 'ip' && (tok[2] || '').length >= 2 && 'route'.startsWith(tok[2]) && tok[3] === 'vrf') {
    const words = line.trim().split(/\s+/), v = words[4];
    if (!v || !(d.vrfs || {})[v]) { print(v ? `% IP routing table ${v} does not exist` : '用法：show ip route vrf <名稱>', 'warn'); return true; }
    const what = (tok[5] || '').toLowerCase();
    const KEEP = { connected: (r) => r.type === 'C' || r.type === 'L', static: (r) => r.type === 'S' || r.type === 'D', ospf: (r) => r.type === 'O', bgp: (r) => r.type === 'B' };
    const kw = what && Object.keys(KEEP).find((k) => k.startsWith(what) && what.length >= 2);
    if (!what || kw) { routeLines(st, d, kw ? KEEP[kw] : () => true, v).forEach((l) => print(l, l.startsWith('（') ? 'hint' : 'pre')); return true; }
    if (parseIp(tok[5]) == null) { print(`% Invalid input detected：${tok[5]}`, 'warn'); return true; }
    rvrf = v;
    tok.splice(3, 2); // 接下來和 show ip route <位址> 一樣處理，只是看這個 VRF 的路由表
  }
  if (tok[0].length >= 2 && 'show'.startsWith(tok[0]) && tok[1] === 'ip' && (tok[2] || '').length >= 2 && 'route'.startsWith(tok[2]) && tok[3] && parseIp(tok[3]) != null) {
    if (!d.routing) { routeLines(st, d, () => true).forEach((l) => print(l, l.startsWith('（') ? 'hint' : 'pre')); return true; }
    const ip = parseIp(tok[3]), bits = tok[4] != null ? parseMask(tok[4]) : null;
    if (tok[4] != null && bits == null) { print(`% Invalid input detected：${tok[4]} 不是子網路遮罩`, 'warn'); return true; }
    // show ip route <網段> <遮罩> longer-prefixes：這個範圍裡所有的路（看彙總底下還有沒有更長的明細）
    if (tok[5] != null) {
      if (!(tok[5].length >= 2 && 'longer-prefixes'.startsWith(tok[5].toLowerCase()))) { print(`% Invalid input detected：${tok[5]}`, 'warn'); return true; }
      routeLines(st, d, (r) => r.bits >= bits && netOf(r.net, bits) === netOf(ip, bits), rvrf).forEach((l) => print(l, l.startsWith('（') ? 'hint' : 'pre'));
      return true;
    }
    const { rib } = ribOf(d, rvrf);
    let hit;
    if (bits != null) hit = rib.filter((r) => r.bits === bits && r.net === netOf(ip, bits));
    else {
      // 和真的 IOS 一樣：只符合預設路由的位址算「不在路由表裡」（要看預設路由就查 0.0.0.0）
      const best = rib.filter((r) => netOf(ip, r.bits) === r.net && (r.bits > 0 || ip === 0)).reduce((a, r) => (!a || r.bits > a.bits ? r : a), null);
      hit = best ? rib.filter((r) => r.net === best.net && r.bits === best.bits) : [];
    }
    if (!hit.length) { print(bits != null ? '% Subnet not in table' : '% Network not in table', 'warn'); return true; }
    if (rvrf) print(`Routing Table: ${rvrf}`, 'pre');
    routeEntry(st, d, hit).forEach((l) => print(l, 'pre'));
    return true;
  }
  // show ip bgp <網段> [遮罩]：每一條路的細節（下一站查不查得到、從誰學到的、community、route reflector）
  if (tok[0].length >= 2 && 'show'.startsWith(tok[0]) && tok[1] === 'ip' && tok[2] === 'bgp' && tok[3] && parseIp(tok[3]) != null) {
    const bits = tok[4] != null ? parseMask(tok[4]) : (tok[3].includes('/') ? null : null);
    if (tok[4] != null && bits == null) { print(`% Invalid input detected：${tok[4]} 不是子網路遮罩`, 'warn'); return true; }
    bgpEntry(st, d, parseIp(tok[3]), bits).forEach((l) => print(l, l.startsWith('（') || l.startsWith('      （') ? 'hint' : 'pre'));
    return true;
  }
  if (tok[0].length >= 2 && 'show'.startsWith(tok[0]) && tok[1] === 'ip' && (tok[2] || '').length >= 3 && 'community-list'.startsWith(tok[2])) {
    const all = Object.entries(d.commLists || {});
    if (!all.length) { print('（沒有任何 community-list）', 'hint'); return true; }
    for (const [n, l] of all) { print(`${/^\d+$/.test(n) ? 'Community standard list' : 'Named Community standard list'} ${n}`, 'pre'); for (const e of l) print(`    ${e.action} ${e.values.join(' ')}`, 'pre'); }
    return true;
  }
  if (tok[0].length >= 2 && 'show'.startsWith(tok[0]) && tok[1] === 'ip' && tok[2] === 'bgp' && tok[3] && tok[3].length >= 3 && 'neighbors'.startsWith(tok[3])) {
    const b = d.rt.bgp;
    if (!b) { print('% BGP not active', 'warn'); return true; }
    const ip = tok[4], what = tok[5] || '';
    const peer = ip && b.peers.find((x) => x.ip === ip);
    if (ip && !peer) { print(`% No such neighbor or address family`, 'warn'); return true; }
    if (!ip || !what) {
      for (const x of peer ? [peer] : b.peers) {
        const nc = ((d.bgp || {}).neighbors || []).find((n) => n.ip === x.ip) || {}, us = nc.updSrc && d.ifaces.find((i) => i.id === nc.updSrc);
        [`BGP neighbor is ${x.ip},  remote AS ${x.remoteAs}, ${x.ibgp ? 'internal' : 'external'} link`, ...(x.desc ? [` Description: ${x.desc}`] : []), `  BGP version 4, remote router ID ${x.state === 'Established' ? (() => { const o = Object.values(st.devices).find((y) => y.ifaces.some((i) => i.rt && fmtIp(i.rt.ip) === x.ip)); return o && o.rt.bgp ? fmtIp(o.rt.bgp.rid) : '0.0.0.0'; })() : '0.0.0.0'}`,
          `  BGP state = ${x.state}${x.state === 'Established' ? `, up for ${hms(x.up)}` : ''}`, ...(x.noAf ? ['  No address family configured'] : []), '  Last read 00:00:12, last write 00:00:21, hold time is 180, keepalive interval is 60 seconds',
          ...(nc.rrClient ? ['  Route-Reflector Client'] : []), ...(nc.nhSelf ? ['  NEXT_HOP is always this router for eBGP paths'] : []), ...(nc.sendComm ? ['  Community attribute sent to this neighbor'] : []),
          ...(us ? [`  Interface associated: ${longIf(us.label)}（update-source：TCP 179 從這個介面的位址送出）`] : []),
          ...(!x.ibgp ? [`  External BGP neighbor ${nc.multihop ? `may be up to ${nc.multihop} hops away` : 'configured for connected checks (single-hop no-disable-connected-check)'}`] : []),
          ...(x.why ? [`  （${x.why}）`] : []), `  Prefixes received ${x.pfx}, advertised ${x.sent}`, ''].forEach((l) => print(l, l.startsWith('  （') ? 'hint' : 'pre'));
      }
      return true;
    }
    if ('advertised-routes'.startsWith(what) || 'received-routes'.startsWith(what) || 'routes'.startsWith(what)) {
      bgpTable(st, d, { ip, adv: what.startsWith('a') }).forEach((l) => print(l, 'pre'));
      return true;
    }
  }
  if (tok[0].length >= 2 && 'show'.startsWith(tok[0]) && /^ip(v6)?$/.test(tok[1] || '') && tok[2] && 'ospf'.startsWith(tok[2]) && tok[2].length >= 2 && tok[3] && tok[3].length >= 3 && 'interface'.startsWith(tok[3]) && tok[4] && !'brief'.startsWith(tok[4])) {
    const i = l3IfByName(d, tok.slice(4).join(''));
    if (!i) { print(`% 找不到介面「${tok.slice(4).join(' ')}」`, 'warn'); return true; }
    (tok[1] === 'ipv6' ? ospf6IfLines(st, d, i) : ospfIfLines(st, d, i)).forEach((l) => print(l, l.startsWith('（') ? 'hint' : 'pre'));
    return true;
  }
  // show track <編號>、show ip sla statistics | configuration <編號>：只看那一個
  {
    const m = tok.join(' ').match(/^sh(?:ow?)? (?:(track)|ip sla (st[a-z]*|c[a-z]*)) (\d+)$/), key = m && (m[1] ? 'track' : 'sla');
    if (m && (d.kind === 'router' || d.kind === 'l3switch')) {
      if (!(d[key] || {})[m[3]]) { print(m[1] ? `% Track object ${m[3]} not found` : `% Entry ${m[3]} not configured`, 'warn'); return true; }
      const one = { ...d, [key]: { [m[3]]: d[key][m[3]] } };
      SHOW[m[1] ? 'show track' : m[2].startsWith('s') ? 'show ip sla statistics' : 'show ip sla configuration'](st, one).forEach((l) => print(l, l.startsWith('（') ? 'hint' : 'pre'));
      return true;
    }
  }
  if (tok[0].length >= 2 && 'show'.startsWith(tok[0]) && tok[1] === 'mls' && tok[2] && 'qos'.startsWith(tok[2]) && tok[3] && 'interface'.startsWith(tok[3]) && tok[4]) {
    const p = portByName(d, tok.slice(4).join(''));
    if (!p || !isSw(d)) { print(`% 找不到介面「${tok.slice(4).join(' ')}」`, 'warn'); return true; }
    mlsQosLines(st, d, p).forEach((l) => print(l, l.startsWith('（') ? 'hint' : 'pre'));
    return true;
  }
  if (tok[0].length >= 2 && 'show'.startsWith(tok[0]) && (tok[1] || '').length >= 3 && 'monitor'.startsWith(tok[1]) && tok[2] && 'session'.startsWith(tok[2]) && tok[3]) {
    monitorLines(d, tok[3], st).forEach((l) => print(l, l.startsWith('（') ? 'hint' : 'pre'));
    return true;
  }
  // show [ip] access-lists <名稱或編號>、show ipv6 access-list <名稱>：只看那一份
  if (tok[0].length >= 2 && 'show'.startsWith(tok[0])) {
    const k = tok[1] === 'ip' || tok[1] === 'ipv6' ? 2 : 1, w = tok[k] || '';
    if (tok.length === k + 2 && w.length >= 3 && 'access-lists'.startsWith(w)) {
      const name = line.trim().split(/\s+/)[k + 1];
      (tok[1] === 'ipv6' ? acl6ShowLines(d, name) : aclShowLines(st, d, name)).forEach((l) => print(l, l.startsWith('（') ? 'hint' : 'pre'));
      return true;
    }
  }
  if (tok[0] === 'clear' && tok.length > 1) {
    const rest = tok.slice(1).join(' ');
    if (rest.startsWith('arp')) clearArp(st, d);
    else if (/^(ip )?access-list( |$)/.test(rest)) {
      // clear [ip] access-list counters [<名稱或編號>]：命中次數歸零（不寫名稱就是全部）
      const k = tok[1] === 'ip' ? 3 : 2, want = tok[k + 1];
      if (!tok[k] || !'counters'.startsWith(tok[k]) || tok.length > k + 2) { print('% 用法：clear access-list counters [<名稱或編號>]', 'warn'); return true; }
      const hitList = aclCatalog(d).filter((a) => !want || a.name.toUpperCase() === want.toUpperCase());
      if (want && !hitList.length) { print(`% 這台設備沒有叫「${want.toUpperCase()}」的 ACL（show access-lists 可以列出全部）`, 'warn'); return true; }
      for (const a of hitList) for (const l of a.lists) l.forEach(clearHits);
    }
    else if (/^ipv6 access-list( |$)/.test(rest)) {
      // clear ipv6 access-list [<名稱>]
      const want = tok[3], all = Object.entries(d.acl6 || {}).filter(([n]) => !want || n.toUpperCase() === want.toUpperCase());
      if (want && !all.length) { print(`% 這台設備沒有叫「${want.toUpperCase()}」的 IPv6 ACL（show ipv6 access-list 可以列出全部）`, 'warn'); return true; }
      for (const [, l] of all) l.forEach(clearHits6);
    }
    else if (/^line\b/.test(rest) && !isNexus(d)) {
      // clear line <n> | clear line vty <n>：把遠端登入的人踢掉（console 是 0、AUX 是 1，vty 從 2 開始）
      const m = /^line (vty )?(\d+)$/.exec(rest), v = vtyRows(st, d), k = m ? +m[2] - (m[1] ? 0 : 2) : -1;
      if (!m) { print('% Incomplete command.（clear line <編號> 或 clear line vty <編號>，編號看 show line 或 show users）', 'warn'); return true; }
      print('[confirm]');
      print(' [OK]');
      if (v[k]) { closeFlow(st, v[k].cid); st.dyn.vty[d.id] = v.filter((x) => x !== v[k]); }
    }
    else if (/^ip arp\b/.test(rest) && isNexus(d)) clearArp(st, d);
    else if (/^ipv6 nei/.test(rest)) clearNd(st, d);
    else if (/^ipv6 mtu/.test(rest)) clearPmtu(st, d);
    else if (/^mac/.test(rest)) clearMac(st, d);
    else if (/^ip nat tr/.test(rest)) { clearSessions(st, d); if (st.dyn.natPool) delete st.dyn.natPool[d.id]; }
    else if (/^nat64 tr/.test(rest)) clearNat64(st, d);
    else if (/^log/.test(rest)) clearLog(st, d);
    else if (/^cou/.test(rest)) {
      // clear counters [介面]
      const name = tok.slice(2).join('');
      const p = name ? portByName(d, name) : null;
      if (name && !p) { print(`% 找不到介面「${name}」`, 'warn'); return true; }
      print(`Clear "show interface" counters on ${p ? 'this interface' : 'all interfaces'} [confirm]`);
      clearCounters(st, d.id, p ? p.id : undefined);
    }
    else return false;
    app.refreshLive();
    return true;
  }
  const cmd = CMDS.find((c) => match(tok, c));
  if (!cmd) return false;
  SHOW[cmd](st, d).forEach((l) => print(l, l.startsWith('（') ? 'hint' : 'pre')); // 表格不折行，太寬時左右捲動；全形括號開頭的是說明
  return true;
}

/**
 * 執行一行 IOS 指令。CLI 分頁和遠端登入 (SSH / Telnet) 共用。
 * 回傳 { clear：要清空畫面, changed：設定或狀態有變動, renamed：設備改名或重新開機了 }
 */
export function iosRun(app, devId, sess, line, print) {
  // 連到別台了（ssh / telnet）：這一行是給對方的（ui/ioshop.js）
  if (sess.hop) return hopInput(app, devId, sess, line, print);
  const text = line.trim(), low = text.toLowerCase();
  if (app.state.devices[devId].kind === 'wlc' && low && !/^(sh|sho|show|ping|tr|traceroute|ter|terminal|exit|end|\?|help|cls|clear$)/.test(low)) {
    print('% 這個模擬的 Catalyst 9800 請用圖形介面設定（CCNA 也只要求用 GUI 設定 WLAN）；CLI 可以用 show ap summary、show wlan summary、show wireless client summary、show ap dot11 24ghz summary 查看', 'warn');
    return {};
  }
  const booting = (app.state.rt.booting || {})[devId], rom = (app.state.rt.rommon || {})[devId];
  if (booting > 0 && !rom) { print(`% 設備還在開機中，還要 ${Math.ceil(booting)} 秒才能下指令`, 'warn'); return {}; }
  const before = app.state.devices[devId].name;
  // NX-OS 的 Bash、guest shell 裡面：整行都是給 Linux 的（? 和 | 也是）
  if (sess.sh && !sess.pending) {
    if (low === 'clear') return { clear: true };
    const r = sess.exec(text);
    r.out.forEach((l) => print(l, 'dim'));
    return { changed: !!r.changed, wait: r.wait || 0 };
  }
  if (text.length > 1 && text.endsWith('?')) {
    // 指令打到一半加上 ?：列出接下來可以輸入的字
    const r = sess.complete(text.slice(0, -1), CMDS);
    print(r.options.length ? '  ' + r.options.join('   ') : '  （沒有符合的指令，或接下來要輸入的是數值 / 位址）', 'dim');
    return {};
  }
  if (low === '?' || low === 'help') {
    print(sess.mode === 'exec' ? '可用指令（可以縮寫，例如 conf t、sh ip int br）：' : '這個模式可用的指令（可以縮寫；前面加 no 是取消）：', 'dim');
    sess.help().forEach((c) => print('  ' + c, 'dim'));
    if (sess.mode !== 'exec') print(`  exit 回上一層　end 回到最外層　${isNexus(app.state.devices[devId]) ? 'show …（NX-OS 在設定模式可以直接打，不用加 do）' : 'do show … 在設定模式下'}查看狀態`, 'dim');
    return {};
  }
  if (low === 'cls' || low === 'clear') return { clear: true };
  // ssh / telnet：設備自己連到別台（設定模式裡不行）
  if ((sess.mode === 'exec' || !sess.mode) && !sess.pending && isHopCmd(app.state.devices[devId], text)) return hopStart(app, devId, sess, text, print);
  // 輸出篩選：show … | include / exclude / begin / section / count <正規表示式>
  const pipe = text.match(/^((?:do\s+)?sh\S*\s.*?\S)\s+\|\s*(\S+)(?:\s+(.*))?$/i);
  if (pipe) {
    const kind = ['include', 'exclude', 'begin', 'section', 'count'].find((k) => k.startsWith(pipe[2].toLowerCase()) && pipe[2].length >= (k === 'count' ? 1 : 1));
    if (!kind || (kind !== 'count' && !pipe[3])) {
      print(`% Invalid input detected：| 後面可以接 include、exclude、begin、section、count，再加上要比對的字（例如 show running-config | include ip route）`, 'warn');
      return {};
    }
    const got = [];
    const res = iosRun(app, devId, sess, pipe[1], (t, c) => got.push([t, c]));
    let re;
    try { re = new RegExp((pipe[3] || '.').trim().replace(/^"(.*)"$/, '$1'), 'i'); } catch { re = new RegExp((pipe[3] || '').trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'); }
    const body = got.filter(([, c]) => c !== 'hint' && c !== 'cmd');
    let keep;
    if (kind === 'include') keep = body.filter(([t]) => re.test(t));
    else if (kind === 'exclude') keep = body.filter(([t]) => !re.test(t));
    else if (kind === 'begin') { const k = body.findIndex(([t]) => re.test(t)); keep = k < 0 ? [] : body.slice(k); }
    else if (kind === 'section') {
      // 區段：標題（不縮排的那一行）符合就整段列出；只有底下的某幾行符合，就列出標題與那幾行
      keep = [];
      const secs = [];
      for (const x of body) { if (!/^\s/.test(x[0]) || !secs.length) secs.push([x]); else secs[secs.length - 1].push(x); }
      for (const [head, ...kids] of secs) {
        if (re.test(head[0])) keep.push(head, ...kids);
        else {
          const m = [];
          for (let k = 0; k < kids.length; k++) {
            if (!re.test(kids[k][0])) continue;
            m.push(kids[k]);
            const ind = kids[k][0].search(/\S/);
            while (k + 1 < kids.length && kids[k + 1][0].search(/\S/) > ind) m.push(kids[++k]);
          }
          if (m.length) keep.push(head, ...m);
        }
      }
    } else { print(`Number of lines which match regexp = ${body.filter(([t]) => re.test(t)).length}`, 'dim'); return res; }
    for (const [t, c] of keep) print(t, c);
    return res;
  }
  const r = sess.exec(text);
  r.out.forEach((l) => print(l, l.startsWith('%') ? 'warn' : 'dim'));
  if (r.pass && !showOrPing(app, devId, r.doLine != null ? r.doLine : text, print)) print(`% Invalid input detected：不認識的指令「${text}」，輸入 ? 查看可用指令`, 'warn');
  const d = app.state.devices[devId];
  return { changed: !!r.changed, reloaded: !!r.reloaded, renamed: !!r.changed && (!!r.reloaded || !d || d.name !== before), wait: r.wait || 0, xfer: r.xfer || null };
}
/** Tab 補齊時要一起列出來的 show 指令 */
export const IOS_CMDS = CMDS;

export function buildCli(ctx, body) {
  const { app, dev } = ctx;
  const sess = ((app.cliSess ||= {})[dev.id] ||= iosSession(() => app.state.devices[dev.id] || dev, () => app.state, null, { console: true }));
  const logs = (app.termLog['cli:' + dev.id] ||= [{
    t: 'IOS 風格的 CLI。用 show 指令查看狀態；輸入 configure terminal 進入設定模式後可以直接下指令修改設定（和其他分頁改的是同一份設定）。輸入 ? 查看目前可用的指令，按 Tab 可以補齊。', c: 'dim',
  }]);
  const hist = (app.termHist['cli:' + dev.id] ||= []);
  let hi = hist.length;
  const out = h('div', { class: 'term-out' });
  const input = h('input', { class: 'term-input', spellcheck: 'false', autocomplete: 'off', placeholder: 'configure terminal' });
  const promptEl = h('span', { class: 'prompt', text: sess.prompt() });
  const draw = () => {
    out.replaceChildren(...logs.map((l) => h('div', { class: 'tl ' + (l.c || ''), text: l.t || ' ' })));
    out.scrollTop = out.scrollHeight;
    const sec = !!(sess.pending && sess.pending.secret), gate = !!(sess.pending && sess.pending.gate);
    promptEl.textContent = sec ? sess.prompt() || 'Password:' : sess.prompt();
    input.type = sec ? 'password' : 'text';
    // 設備在等一個回答（檔名、vrf、yes / no）：不顯示建議的指令
    input.placeholder = gate ? (sec || sess.prompt() ? '' : '按 Enter 開始') : sess.pending ? '' : 'configure terminal';
  };
  const print = (t, c) => logs.push({ t, c });

  // Console 這一邊發生的事：閒置太久被登出、設備重新開機過
  const wake = () => { const o = sess.poll(); o.forEach((l) => print(l, l.startsWith('（') ? 'hint' : 'dim')); return o.length > 0; };
  const follow = () => { const a = consoleFollow(app, dev.id, 'cli:' + dev.id, print), b = wake(); return a || b; };
  follow(); // 上次離開這個分頁之後，console 上出現過的訊息
  let asked = ''; // 開始這一串問答的那一條指令（封包追蹤的標題用它，不用回答的內容：回答可能是密碼）
  const run = (line) => {
    const answer = !!sess.pending;
    if (!answer) asked = line;
    if (!(sess.pending && sess.pending.secret)) print(sess.prompt() + ' ' + line, 'cmd');
    const r = iosRun(app, dev.id, sess, line, print);
    if (r.clear) logs.length = 0;
    if (r.changed) ctx.commit(false);
    if (r.xfer) app.showTrace(`${dev.name}# ${answer ? asked : line}`, r.xfer.log, r.xfer.hops, r.xfer);
    if (r.wait > 0) app.tick(Math.ceil(r.wait)); // copy 這類指令要花時間：模擬時間跟著往前走
    follow();
    if (r.renamed) app.renderPanel(); // 設備改名或重新開機了：整個面板要跟著更新
    else draw();
  };
  // BREAK：開機的前 60 秒按下去，會停在 ROMMON（交換器是按住 Mode 按鈕，停在 switch:）。密碼復原從這裡開始
  const sendBreak = () => {
    const r = sess.sendBreak();
    r.out.forEach((l) => print(l, l.startsWith('（') ? 'hint' : 'dim'));
    if (r.changed) { ctx.commit(false); app.renderPanel(); } else draw();
  };
  // 在別的地方發生的事（介面斷線、debug 的輸出）也會出現在 console 上
  app.refreshers.push(() => { if (follow()) draw(); });
  input.addEventListener('keydown', (e) => {
    if (escLine(e, input)) return;
    if (e.key === 'Enter') {
      const line = input.value.trim();
      input.value = '';
      if (!line && !sess.pending) return; // reload 的 [confirm] 可以直接按 Enter
      if (!(sess.pending && sess.pending.secret)) { hist.push(line); hi = hist.length; } // 密碼不留在歷史紀錄裡
      run(line);
    } else if ((e.key === 'Pause' || e.key === 'Cancel' || e.key === 'Break') && e.ctrlKey) {
      e.preventDefault(); sendBreak(); // Ctrl+Break：終端機程式送出 BREAK 訊號
    } else if (e.key === 'Tab') {
      // Tab 補齊：只有一個候選就補完，有好幾個就列出來
      e.preventDefault();
      const r = sess.complete(input.value, CMDS);
      if (r.line) input.value = r.line;
      if (r.options.length > 1) { print(sess.prompt() + ' ' + input.value, 'cmd'); print('  ' + r.options.join('   '), 'dim'); draw(); }
    } else if (e.key === 'ArrowUp') { if (hi > 0) { hi--; input.value = hist[hi]; } e.preventDefault(); }
    else if (e.key === 'ArrowDown') { hi = Math.min(hist.length, hi + 1); input.value = hist[hi] || ''; e.preventDefault(); }
    ownKeys(e);
  });
  // 一次貼上好幾行（例如整份設定檔）：和真的 console 一樣一行一行執行；最後一行沒有換行的話留在輸入列
  input.addEventListener('paste', (e) => {
    const t = (e.clipboardData && e.clipboardData.getData('text')) || '';
    if (!/\n/.test(t)) return;
    e.preventDefault();
    const lines = t.replace(/\r/g, '').split('\n');
    const last = lines.pop();
    const before = input.value;
    lines[0] = before + lines[0];
    input.value = '';
    for (const l of lines) { if (!l.trim()) continue; hist.push(l.trim()); run(l.trim()); }
    hi = hist.length;
    input.value = last;
  });
  const quick = ['show running-config', 'show ip interface brief', dev.routing ? 'show ip route' : 'show vlan brief', 'configure terminal', 'end'];
  body.append(h('div', { class: 'term', onclick: () => input.focus() }, out, h('div', { class: 'term-line' }, promptEl, input)),
    h('div', { class: 'chips' }, quick.map((x) => h('button', { class: 'chip btnchip', type: 'button', text: x, onclick: () => { hist.push(x); hi = hist.length; run(x); input.focus(); } })),
      ctx.live(() => ((app.state.rt.booting || {})[dev.id] > 0 && !(app.state.rt.rommon || {})[dev.id]
        ? h('button', { class: 'chip btnchip brk', type: 'button', title: '開機的前 60 秒內送出 BREAK（Ctrl+Break），設備會停在開機程式：忘記密碼時從這裡開始復原', text: dev.kind === 'router' ? '送出 BREAK' : '按住 Mode 按鈕', onclick: () => { sendBreak(); input.focus(); } }) : null))));
  draw();
  setTimeout(() => input.focus(), 30);
}

// Ansible 的 nxos_command / ios_command 要拿到完整的 show 輸出：把這裡的指令處理登記給引擎（關卡的示範解法、測試都用得到）
registerShow((state, id, sess, line) => { const out = []; iosRun({ state }, id, sess, line, (t) => out.push(t)); return out; });
