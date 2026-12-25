// 網路模擬引擎
// L1 供電 / 連線狀態、L2 橋接 / VLAN / STP / LACP / Port Security / DHCP Snooping / Wi-Fi、
// L3 路由 / OSPF / VRRP、DHCP（含 Relay）、PPPoE、NAT、ACL、防火牆政策、IPsec 與遠端存取 VPN、DNS
// 依層級拆在 engine/sim/ 底下：core（共用）、phys（供電、連線、STP）、l2（VLAN、MAC、ARP）、wifi、l3（DHCP、VRRP、路由表）、
// tunnels（VPN）、auth（802.1X、DAI）、forward（逐站轉送）、transact（一次請求 + 回應）、resolve（DNS）、objectives（任務目標）、bandwidth（頻寬）。
// 這個檔案留下「重新計算」與模擬時鐘，並匯出各模組對外公開的函式：其他程式一律 import 這裡。
import { CATALOG } from './model.js';
import { UPTIME0, logEvent, opsAfter, opsBefore } from './ops.js';
import { schedDrain } from './nxsched.js';
import { background } from './wire.js';
import { cdpOn } from './disc.js';
import { fmtIp, hostAddrProblem, netOf, parseIp, parseMask, sameNet } from './ip.js';
import { phoneTick } from './voice.js';
import { prepTimeRanges } from './timerange.js';
import { prepCloud } from './cloud.js';
import { recompute6, ndBlocked, pmtuMaintain } from './sim6.js';
import { pmtu4Maintain } from './pmtu4.js';
import { ndMaintain } from './ndp.js';
import { setCdpCheck } from './qos.js';
import { slaTick, trackTick } from './track.js';
import { syncVsw } from './virt.js';
import { acquire, computeEigrp6, computeRipng, dhcpcdDrops, fhrpAnnounce, keepReleased, leaseLen, prepVrrp, putLease, relayPass, relayProbe, routesAll } from './sim/l3.js';
import { NM_RESET, nmAfter, nmBegin, nmFail, nmGates } from './netman.js';
import { capwapTick, prepWifi, wlcVlans } from './sim/wifi.js';
import { computeAuth } from './sim/auth.js';
import { dnsList, hash, ifaceMac, isVlanSw, vrfOf } from './sim/core.js';
import { flowsTick } from './sim/bandwidth.js';
import { roceTick } from './roce.js';
import { computeDos, dosLog, floodTrack } from './dos.js';
import { fsbTick } from './utm.js';
import { prepMacsec } from './cts.js';
import { computeFc } from './fc.js';
import { ucsApply, ucsBoot } from './ucs.js';
import { immApply } from './imm.js';
import { ucsFwTick, ucsWatch } from './ucsfw.js';
import { computeCopp } from './copp.js';
import { eemDrain } from './eem.js';
import { ifaceActive, isBridgePort, l2Explore, macAgeOf, prepL2Attacks } from './sim/l2.js';
import { prepMcast } from './sim/mcast.js';
export { isMcast, snoopOn, querierOf } from './sim/mcast.js';
import { prepDtp, prepLag, prepPhysical, prepStp, prepStpSlow, prepStpTimers, prepVoice, stpTopologyChange } from './sim/phys.js';
import { prepTunnels } from './sim/tunnels.js';
import { prepNve, isNvePort, nvePortUp } from './vxlan.js';
import { computeSdwan } from './csdwan.js';
import { computeSda } from './sda.js';
import { aciApply, computeAci } from './aci.js';
import { sessionTtl } from './sim/forward.js';
import { scriptTick } from './script.js';
import { prepHa, haIdle, haMacs } from './ha.js';
import { markHosts } from './hostname.js';
import { prepVtp } from './vtp.js';
import { prepPower } from './power.js';
export { portalPending, portalAccept } from './portal.js';
import { transact } from './sim/transact.js';
setCdpCheck((d, pid, x, xp) => cdpOn(d, pid) && cdpOn(x, xp));

export { arpTrusted, daiOn, dhcpSnoopOn, isVlanSw, portVlan } from './sim/core.js';
export { clearHits, clearSessionLog, ephPort, fmtDur, hitsOf, ifaceMac, initTtl, isTrunk, legacyMac, macOf, osOf, pbrHits, sessionLog, vrfOf } from './sim/core.js';
export { macVendor } from './oui.js';
export { MAC_AGE, VRRP_MAC, arpFailRows, arpRows, clearArp, clearMac, ifaceActive, isBridgePort, l2Explore, learnPath, macAgeOf, macRows, macsBehind, reversed, vlanAllowed } from './sim/l2.js';
export { ERR_CAUSES, ERR_RECOVERY_DEFAULT, bouncePort, dtpSpeaker, errRecoverSecs, errdisRows, poeTable, portfastOn } from './sim/phys.js';
export { CAPWAP_JOIN, WALL_MATS, WIFI_SEC, apRange, rfAt, ssidsOf, visibleSsids, wallsBetween, wlansOf, CH5, DFS, blockOf, apChannel, CH6, on6, has6, airOf, lowRate, MIN_RATES, wifiEff, fairShare, crowdOf } from './sim/wifi.js';
export { DEFAULT_LEASE, dhcpLost, dhcpRelease, dhcpRenew, dhcpTrace, leaseLen, lookupRoute, ospfOn, routeRows, routesTo, setOspf } from './sim/l3.js';
export { IKE_TIME, P1, P2, ikeVer, pskOf, saInfo } from './sim/tunnels.js';
export { GRE_OVERHEAD, MODE_TEXT, NHRP_HOLD, isTun, nhrpCache, tunMode, tunOverhead } from './sim/gre.js';
export { REJECT_CODE, SERVICE_NAMES, SYN_RTO, accessOf, aclPasses, buildWave, clearSessions, forward, ftpAlg, sessionRows, sessionTtl, svcMatch, unreachOf } from './sim/forward.js';
export { CONN_ERR, NEIGH_FAIL, closeFlow, connErrno, connHangs, flowBulk, flowPush, flowSend, httpConv, httpExchange, neighHangs, selfReject, transact } from './sim/transact.js';
export { dnsQuery, dualStack, eaiAgain, hasGlobal6, resolveAll, resolveName, dnsXferTick, dnsSoa, dnsAxfr } from './sim/resolve.js';
import { dnsXferTick } from './sim/resolve.js';
export { evaluate, runObjective } from './sim/objectives.js';
export { dirKeyOf, linkCap, linkUtil, throughput } from './sim/bandwidth.js';

// ───────────────────────── 模擬時鐘 ─────────────────────────
// state.clock 是從關卡開始算起的秒數。state.dyn 是「需要時間才會改變」的狀態，跨次計算保留下來：
// 連接埠什麼時候啟用、OSPF 鄰居什麼時候建立、DHCP 租約什麼時候到期、ARP 快取什麼時候學到。
// 關卡一開始的狀態當作已經運作很久（全部收斂完成），之後的變動才需要等待。

/** 讓模擬時間前進 secs 秒，再重新計算網路的狀態 */
/** dhcpcd 的 IPv4LL 挑的位址（169.254.1.0 – 169.254.254.255，RFC 3927 前後各 256 個保留；同一張網卡每次挑一樣的） */
export const ipv4llAddr = (d, i) => { const h = hash(d.id + i.id); return parseIp(`169.254.${(h % 254) + 1}.${((h >>> 8) % 254) + 1}`); };
/**
 * 這張網卡從什麼時候開始用 dhcpcd 的 IPv4LL 位址（null：沒有）。ui/terminal.js 記在 state.dyn.dhcpcd[設備]，重新開機之後就沒有了：
 * 還在背景跑的 dhcpcd（沒有 -L）照它印 using IPv4LL address 的時間；之後 DHCP 又要不到（包括租約過期）馬上用；-1 用過就結束的位址留在網卡上
 */
const ipv4llFrom = (state, d, i) => {
  const B = state.dyn.dhcpcd && state.dyn.dhcpcd[d.id];
  if (!B || B.boot !== (((state.dyn.clk || {})[d.id] || {}).boot ?? null)) return null;
  let at = B.left && B.left[i.id] ? 0 : null;
  for (const r of Object.values(B.d || {})) {
    if (!r || !(r.ifs || []).includes(i.id)) continue;
    const t = r.llAt && r.llAt[i.id] != null ? r.llAt[i.id] : (r.ll4 ?? (r.ll && r.ll[i.id] != null)) ? 0 : null;
    if (t != null && (at == null || t < at)) at = t;
  }
  return at;
};

export function advance(state, secs) {
  state.clock = (state.clock || 0) + Math.max(0, secs);
  return recompute(state);
}
/** 還沒走完的收斂計時（STP、OSPF、VRRP），最快完成的排在前面 */
export const pendingOf = (state) => ((state.rt && state.rt.pending) || []).slice().sort((a, b) => a.at - b.at);
/**
 * 重新計算，並讓時間前進到網路穩定為止（最多前進 max 秒）。
 * NetworkManager 在等下一次送 DHCPDISCOVER 的（四次都失敗之後封鎖 5 分鐘）另外多等 NM_RESET 再加 10 秒
 */
export function settle(state, max = 300) {
  recompute(state);
  const end = state.clock + max, endNm = end + NM_RESET + 10;
  for (let n = 0; n < 400; n++) {
    const p = pendingOf(state).find((x) => x.at <= (x.kind === 'nm' ? endNm : end));
    if (!p) break;
    state.clock = Math.max(state.clock, p.at);
    recompute(state);
  }
  return state;
}
// ───────────────────────────── 重新計算 ─────────────────────────────


/** 設定或接線變動後呼叫：重新計算所有執行期狀態 */
/** IP SLA 的 icmp-echo：從 source-interface 的位址送一次 ping（不記入封包紀錄） */
function slaProbe(state, d, op) {
  const dst = parseIp(op.dst || '');
  if (dst == null) return { ok: false, rtt: 0, code: 'Format error' };
  let srcIp;
  if (op.src) {
    const i = d.ifaces.find((x) => x.id === op.src);
    if (!i || i.rt.ip == null || !i.rt.link || (op.srcIp && parseIp(op.srcIp) !== i.rt.ip)) return { ok: false, rtt: 0, code: 'No connection' };
    srcIp = i.rt.ip;
  }
  const r = transact(state, d.id, { proto: 'icmp', dst, srcIp, quiet: true });
  return r.ok ? { ok: true, rtt: Math.max(1, Math.round((r.hops || []).length * 2.5)), code: 'OK' } : { ok: false, rtt: 0, code: 'Timeout' };
}

export function recompute(state) {
  if (typeof state.clock !== 'number') state.clock = 0;
  if (!state.dyn) state.dyn = { boot: true }; // 第一次計算：目前的狀態當作已經運作很久
  nmBegin(state);
  for (const k of ['port', 'adj', 'lsa', 'vrrp', 'lease', 'hold', 'arp', 'mac', 'ct', 'sa', 'clk', 'log', 'syslog', 'ev', 'vty', 'login']) state.dyn[k] ||= {};
  // 擷取到的封包、命令列上的輸出可能很多，而且和這次計算無關：先拿出來，算完再放回去
  const side = {};
  for (const k of ['cap', 'con']) if (state.dyn[k]) { side[k] = state.dyn[k]; delete state.dyn[k]; }
  // 關卡劇本：時間到了的事件（線路被挖斷、修好）先套用到網路上
  if (!state.dyn.boot) scriptTick(state);
  // 還在開機的設備：這一次計算把它當成關機（沒有燈號、不轉送、不回應），算完再把 state.down 還原
  wlcVlans(state);
  for (const d of Object.values(state.devices)) if (d.kind === 'hypervisor') syncVsw(d); // 連接埠群組 → vSwitch 的 VLAN
  // 光纖數據機的橋接模式：PON 埠併進 LAN 的橋接，自己的介面都停用（撥接、NAT、DHCP 交給後面的路由器）
  for (const d of Object.values(state.devices)) if (d.ont && d.sw) { if (d.ont.bridge) d.sw.ports.wan ||= {}; else delete d.sw.ports.wan; }
  const booting = opsBefore(state), realDown = state.down, ids = Object.keys(booting);
  if (ids.length) state.down = { ...(realDown || {}), ...Object.fromEntries(ids.map((id) => [id, true])) };
  try {
    let auth = { dot1x: {}, ent: {} };
    const passes = () => {
      // 802.1X 可能要算好幾輪。前幾輪只是試算，計時的狀態以最後一輪為準，所以每一輪都從同一份起點開始
      const dyn0 = JSON.stringify(state.dyn);
      for (let round = 0; round < 3; round++) {
        if (round) state.dyn = JSON.parse(dyn0);
        computePass(state, auth);
        const next = computeAuth(state);
        if (JSON.stringify(next) === JSON.stringify(auth)) break;
        auth = next; // 802.1X 的結果改變了連接埠的狀態，要重算一次
      }
    };
    passes();
    // 輕量型 AP 加入或離開 WLC 之後，它放送的 SSID 跟著改變：用新的狀態再算一輪，用戶端才會連上 / 斷線
    if (capwapTick(state)) { passes(); capwapTick(state); }
    // IP SLA：用剛算好的路由真的探測一次。結果改變了（追蹤它的靜態路由、HSRP 優先權跟著變），再算一輪
    for (let k = 0; k < 3 && slaTick(state, (d, op) => slaProbe(state, d, op)); k++) passes();
    trackTick(state, logEvent);
    dnsXferTick(state); // DNS 的次要伺服器：照 refresh / NOTIFY 向主要伺服器拿區域
    fsbTick(state, (from, spec) => transact(state, from, spec)); // FortiGate 連不連得到 FortiSandbox
    if (state.v6) recompute6(state, logEvent, computeEigrp6, computeRipng);
    nmAfter(state, Object.values(state.devices), CATALOG); // NetworkManager：拿到位址、拔線的結束那一段要不到位址的期間（IPv6 算好之後）
    state.rt.booting = booting;
    markHosts(state);
    ucsWatch(state, transact); // UCS 的 FI 或刀鋒正在重新開機：監看服務設定檔的位址通不通
    for (const id of ids) if (isFinite(booting[id])) state.rt.pending.push({ at: state.clock + booting[id], dev: id, kind: 'boot', text: `${state.devices[id].name}：開機中` });
    state.rt.rommon = Object.fromEntries(ids.filter((id) => !isFinite(booting[id])).map((id) => [id, state.dyn.clk[id].rommon.why]));
    Object.assign(state.dyn, side);
    phoneTick(state); // IP 電話的註冊（通話要用到）
    // 背景流量先算進計數器，網管伺服器這一輪的輪詢才看得到
    // 多點傳送：要等路由算好（PIM 的 RPF 檢查看單點傳送的路由表）
    prepMcast(state);
    state.rt.ltmOk = true; // 路由算好了：負載平衡器的健康檢查從這裡開始算一次就留著用
    background(state, { isBridge: isBridgePort, uptime0: UPTIME0, explore: l2Explore });
    if (state.v6) ndMaintain(state, ndBlocked); // IPv6 的鄰居快取：RA 帶來的路由器、DELAY 到期的確認、過期的項目
    if (state.v6) pmtuMaintain(state); // 收到 Packet Too Big 記下來的路徑 MTU：10 分鐘過期
    pmtu4Maintain(state); // IPv4 的「需要分段」記下來的（Linux 主機）：一樣 10 分鐘
    // DoS：攻擊流量打不打得到、有沒有被 DoS 政策丟掉（要等路由與政策都算好）
    if ((state.attacks || []).length) {
      state.rt.dos = computeDos(state, (from, spec) => transact(state, from, spec));
      state.rt.flood = state.rt.dos.load; // 洪水流量在每一段線路上佔掉的頻寬（sim/bandwidth.js 的 linkCap 會扣掉）
      // 打設備自己位址的洪水：看 CoPP 放多少進 CPU
      if (state.attacks.some((a) => a && a.cp)) { const cp = computeCopp(state, (from, spec) => transact(state, from, spec)); state.rt.copp = cp.byDev; state.rt.dos.list.push(...cp.list); }
      dosLog(state, (d, sev, forti) => logEvent(state, d, sev, '', '', forti));
    }
    floodTrack(state); // 主機被 SYN flood 打的時段（負載平均）
    flowsTick(state);
    // 訓練工作的 RDMA 流量（無損乙太網路）：pause、丟棄、ECN 標記累加到計數器；watchdog 關掉佇列時記一筆
    if ((state.rdma || []).length) {
      roceTick(state, (from, spec) => transact(state, from, spec));
      for (const e of (state.rt.roce && state.rt.roce.events) || []) logEvent(state, state.devices[e.dev], 2, 'TAHUSD-SLOT1-2-TAHUSD_SYSLOG_PFCWD_QUEUE_SHUTDOWN', `Queue ${e.cos[0]} of ${e.port.replace(/^Eth/, 'Ethernet')} is shutdown due to PFC watchdog timer expiring`);
    } else if (state.rt.roce) delete state.rt.roce;
    opsAfter(state);
  } finally {
    if (realDown === undefined) delete state.down; else state.down = realDown;
  }
  delete state.dyn.boot;
  // EEM：這一次計算寫進紀錄的事件觸發了 applet → 執行它的指令，設定變了就再算一次（連鎖最多四層）
  if ((state.dyn.eemQ || []).length) {
    const depth = state.dyn.eemDepth || 0;
    if (depth >= 4) delete state.dyn.eemQ;
    else if (eemDrain(state, logEvent)) {
      state.dyn.eemDepth = depth + 1;
      try { recompute(state); } finally { if (depth) state.dyn.eemDepth = depth; else delete state.dyn.eemDepth; }
    }
  }
  // NX-OS 的排程：這一次計算發現時間到了的工作，現在執行；它改了什麼就再算一次
  if ((state.dyn.schedQ || []).length && schedDrain(state)) recompute(state);
  return state;
}

function computePass(state, auth) {
  const devs = Object.values(state.devices);
  const down = state.down || {};
  ucsFwTick(state); // UCS 的 Auto Install：FI 重新開機完成就往下一步
  ucsApply(state); // UCS：服務設定檔決定 FI 的埠、刀鋒的 MAC 與 vHBA
  const imm = immApply(state); // Intersight Managed Mode：部署了的 domain/server profile 決定 FI 的 VLAN、埠與伺服器的 vNIC
  const aci = aciApply(state); // ACI：APIC 的設定算繪成每台 Leaf 的 VLAN、埠與 pervasive gateway
  state.rt = { links: {}, off: {}, clients: {}, cable: {}, why: {}, auth, wait: {}, pending: [], ...(aci ? { aci } : {}), ...(imm ? { imm } : {}) };
  for (const d of devs) {
    d.rt = { routes: [], nbrs: [], tunnels: [], lag: {}, err: {}, stp: null, interf: [], vpn: null, unauth: null, wait: {}, dtp: null, voice: null };
    if (isVlanSw(d)) {
      for (const [pid, pc] of Object.entries(d.sw.ports)) {
        const a = auth.dot1x[d.id + ':' + pid];
        if (pc.dot1x && !(a && a.ok)) (d.rt.unauth ||= {})[pid] = (a && a.why) || '等待 802.1X 驗證';
      }
    }
    for (const i of d.ifaces) {
      i.rt = { ip: null, bits: 0, gw: null, dns: [], src: null, note: '', active: ifaceActive(d, i), link: true, mac: ifaceMac(d, i), vips: [], assoc: null };
    }
  }
  prepTimeRanges(state); // time-range：哪些 ACL 規則現在不在時間內
  prepPower(state, CATALOG); // 電源供應器全部沒電的設備：當作關機（UPS 的電池、市電中斷）
  prepPhysical(state);
  prepMacsec(state); // MACsec：每條線兩端的 MKA，沒有 Secured 的埠（must-secure）不轉送資料
  computeFc(state); // Fibre Channel：登入、fabric、zoning、主機看到的路徑（不是乙太網路，獨立算）
  ucsBoot(state); // UCS 刀鋒：從 SAN 開機成功的才有作業系統（位址）
  prepDtp(state);
  prepVtp(state); // VTP：Trunk 協商好之後，同一個網域的交換器同步 VLAN 資料庫
  prepVoice(state);
  prepLag(state);
  prepStp(state);
  prepStpSlow(state);
  prepStpTimers(state);
  prepWifi(state);
  // FortiGate 的 HA：選出主要機、把設定同步給次要機（要先知道每個埠的燈號）
  prepHa(state, (d, i) => ({ ip: null, bits: 0, gw: null, dns: [], src: null, note: '', active: ifaceActive(d, i), link: true, mac: ifaceMac(d, i), vips: [], assoc: null }));
  for (const d of devs) {
    const dead = down[d.id] || state.rt.off[d.id];
    for (const i of d.ifaces) {
      const b = i.bind;
      if (dead) i.rt.link = false;
      else if (b.t === 'port' || b.t === 'sub') i.rt.link = !!state.rt.links[d.id + ':' + b.port];
      else if (b.t === 'wlan') i.rt.link = !!i.rt.assoc;
      else if (b.t === 'loop') i.rt.link = !i.shut;
      else if (b.t === 'gre') i.rt.link = false; // Tunnel 的 line protocol 等外層的路由算好才知道（sim/l3.js 的 routesAll）
      if (haIdle(d, i)) { i.rt.active = false; i.rt.note = 'HA 的次要機：這個介面由主要機運作，次要機不回應、不轉送'; continue; }
      if (!i.rt.active || i.mode !== 'static') continue;
      const ip = parseIp(i.ip), bits = parseMask(i.mask);
      if (ip == null || bits == null) continue;
      const prob = hostAddrProblem(ip, bits);
      if (prob) { i.rt.note = prob; continue; }
      // 路由器、L3 交換器、防火牆：同一個路由表 (VRF) 裡不能有重疊的網段，IOS 會直接拒絕這個位址
      if (d.kind === 'router' || d.kind === 'l3switch' || d.kind === 'firewall') {
        const clash = d.ifaces.find((x) => x !== i && x.rt.ip != null && vrfOf(x) === vrfOf(i) && sameNet(ip, x.rt.ip, Math.min(bits, x.rt.bits)));
        if (clash) {
          i.rt.note = `${fmtIp(netOf(ip, bits))}/${bits} 和 ${clash.label} 的網段重疊，這個位址沒有生效（IOS：% ${fmtIp(netOf(ip, bits))} overlaps with ${clash.label}）。同一個路由表裡網段不能重疊；真的要重疊，就把它們放進不同的 VRF`;
          continue;
        }
      }
      Object.assign(i.rt, { ip, bits, src: 'static', gw: parseIp(i.gateway), dns: dnsList(i.dns) });
    }
  }
  for (const d of devs) {
    for (const n of d.staticNat || []) {
      const pub = parseIp(n.pub || '');
      const i = pub != null && d.ifaces.find((x) => x.rt.ip != null && x.rt.ip !== pub && sameNet(pub, x.rt.ip, x.rt.bits));
      if (i) i.rt.vips.push(pub); // 讓這個介面替靜態 NAT 的公用 IP 回應 ARP
    }
    // 連接埠轉發 (VIP) 指定了對外的位址：FortiGate 預設也替它回應 ARP (arp-reply enable)
    for (const f of d.portForwards || []) {
      const pub = parseIp(f.extIp || '');
      const i = pub != null && d.ifaces.find((x) => x.rt.ip != null && x.rt.ip !== pub && sameNet(pub, x.rt.ip, x.rt.bits));
      if (i && !i.rt.vips.includes(pub)) i.rt.vips.push(pub);
    }
    // 負載平衡器的 virtual address：BIG-IP 預設替它回應 ARP
    for (const v of (d.ltm && d.ltm.virtuals) || []) {
      const pub = parseIp(v.dst || '');
      const i = pub != null && d.ifaces.find((x) => x.rt.ip != null && x.rt.ip !== pub && sameNet(pub, x.rt.ip, x.rt.bits));
      if (i && !i.rt.vips.includes(pub)) i.rt.vips.push(pub);
    }
    // NAT 位址池：落在 ip nat outside 介面網段裡的位址，也由那個介面回應 ARP
    for (const p of Object.values(d.natPools || {})) {
      const a = parseIp(p.start), b = parseIp(p.end);
      if (a == null || b == null || (b >>> 0) - (a >>> 0) > 4096) continue;
      for (let x = a >>> 0; x <= b >>> 0; x++) {
        const i = d.ifaces.find((y) => y.natOut && y.rt.ip != null && y.rt.ip !== x && sameNet(x, y.rt.ip, y.rt.bits));
        if (i && !i.rt.vips.includes(x)) i.rt.vips.push(x);
      }
    }
  }
  haMacs(state); // HA 的主要機：介面用叢集的虛擬 MAC
  prepL2Attacks(state); // macof 把 MAC 位址表塞滿、狂送廣播佔掉整個 VLAN 的線路
  prepCloud(state); // 雲端：彈性 IP 掛到網際網路閘道上
  const old = state.leases || {};
  state.leases = {};
  // 伺服器手上還沒到期的租約：就算用戶端現在不在線上，那個位址也不會發給別人
  const now = state.clock;
  for (const [key, tbl] of Object.entries(old)) {
    const hold = (state.dyn.hold[key] ||= {});
    for (const [ck, ip] of Object.entries(tbl)) {
      if (!state.devices[ck.slice(0, ck.indexOf('/'))]) { delete hold[ck]; continue; } // 設備已經不存在
      if (!hold[ck] || hold[ck].ip !== ip) hold[ck] = { ip, t0: now, exp: now + leaseLen(state, key) }; // 舊存檔，或關卡預先放進去的租約
      if (hold[ck].exp > now) (state.leases[key] ||= {})[ck] = ip; else delete hold[ck];
    }
    for (const ck of Object.keys(hold)) if (!(ck in tbl)) delete hold[ck];
  }
  for (const d of devs) for (const i of d.ifaces) if (i.released) keepReleased(state, d, i);
  for (const d of devs) dhcpcdDrops(state, d);
  const dyn0 = (i) => i.rt.active && i.rt.ip == null && !i.released && (i.mode === 'dhcp' || i.mode === 'pppoe');
  // NetworkManager 要不到位址的那段期間：只有送 DHCPDISCOVER 的那一刻要得到（engine/netman.js），還沒到的這一次不要
  const gate = (state.rt.nmGate = nmGates(state, devs, CATALOG));
  const dyn = (i, d) => dyn0(i) && !gate.has(d.id + '/' + i.id);
  state.rt.l2fast = true; // 這一段拓撲不會變：同一台交換器、同一個 VLAN 的 DHCP 用戶端共用一次泛洪（sim/l2.js 的 hostDomain）
  for (let pass = 0; pass < 4; pass++) {
    let changed = false;
    for (const d of devs) for (const i of d.ifaces) if (dyn(i, d) && acquire(state, old, d, i)) changed = true;
    if (!changed) break;
  }
  delete state.rt.l2fast; delete state.rt.l2dom; delete state.rt.macSens;
  prepVrrp(state);
  routesAll(state);
  let again = relayPass(state, old);
  for (const d of devs) {
    for (const i of d.ifaces) {
      if (!dyn0(i) || i.mode !== 'dhcp' || !i.rt.link) continue;
      // 這一次沒有要到位址。手上的租約還沒到期的話繼續用（伺服器暫時連不到並不會讓電腦馬上斷線）
      const ck = d.id + '/' + i.id, L = state.dyn.lease[ck];
      if (L && L.exp > now && state.devices[L.server]) {
        Object.assign(i.rt, { ip: L.ip, bits: L.bits, gw: L.gw, dns: L.dns, tftp: L.tftp || [], wlc: L.wlc || [], src: 'dhcp', server: L.server, relay: L.relay, exp: L.exp, held: i.rt.note || 'DHCP 伺服器沒有回應' });
        if (L.key) putLease(state, L.key, ck, L.ip);
        again = true;
        continue;
      }
      delete state.dyn.lease[ck];
      if (d.kind !== 'host' || CATALOG[d.model].phone) continue;
      // NetworkManager：記下這段要不到位址的期間；還在等下一個 DISCOVER 的話，問問看伺服器現在有沒有回應（不改任何東西）
      nmFail(state, d, i, gate, () => acquire(state, old, d, i, true) || relayProbe(state, old, d, i));
      // Ubuntu 24.04 的 NetworkManager 1.46：ipv4.link-local 預設是 default，沒有全域設定就當 auto，auto 只有 ipv4.method 是 link-local
      // 才打開（nm-device.c 的 _prop_get_ipv4_link_local）—— DHCP 要不到就沒有 IPv4 位址。手動跑的 dhcpcd（預設有 IPv4LL）還在的話才有 169.254
      const llAt = ipv4llFrom(state, d, i);
      if (llAt == null) continue;
      if (llAt > now) { state.rt.pending.push({ at: llAt, dev: d.id, kind: 'ipv4ll', text: `${d.name}：dhcpcd 正在探測 ${i.id} 的 IPv4LL 位址` }); continue; }
      Object.assign(i.rt, { ip: ipv4llAddr(d, i), bits: 16, src: 'apipa' });
      again = true;
    }
  }
  if (again) routesAll(state);
  // IP 位址衝突：同一個廣播網域裡有另一個介面用了一樣的 IP。
  // 先數每個 IP 出現幾次：只有出現兩次以上的才需要走一遍第二層（大型拓撲時，每個介面都走一遍會變成 n²）
  const ipUse = new Map();
  for (const d of devs) for (const i of d.ifaces) if (i.rt.ip != null) ipUse.set(i.rt.ip, (ipUse.get(i.rt.ip) || 0) + 1);
  for (const d of devs) {
    for (const i of d.ifaces) {
      if (i.rt.ip == null || !i.rt.link || i.rt.src === 'apipa' || ipUse.get(i.rt.ip) < 2) continue;
      const dup = l2Explore(state, d.id, i).find((e) => e.iface.rt.ip === i.rt.ip);
      if (dup) i.rt.conflict = dup.dev;
    }
  }
  prepTunnels(state);
  prepNve(state); // VXLAN：路由算好了才知道每台 VTEP 到不到得了對端
  computeSdwan(state); // Cisco SD-WAN：控制連線、BFD、OMP 的路由（underlay 的路由算好之後）
  computeSda(state); // SD-Access：LISP 的 session、註冊、map-cache（underlay 的路由算好之後）
  computeAci(state); // ACI：端點學習、別台 Leaf 的端點經過 Spine（路由算好之後）
  // 介面斷線時，從那個介面學到的 ARP 項目會被清掉
  for (const d of devs) {
    const cache = state.dyn.arp[d.id];
    if (!cache) continue;
    for (const [ip, e] of Object.entries(cache)) {
      const i = d.ifaces.find((x) => x.id === e.i);
      if (!i || !i.rt.link || down[d.id]) delete cache[ip];
    }
  }
  // MAC 位址表：連接埠斷線時，從那個埠學到的位址馬上清掉；設備關機整張表就沒了。
  // 生成樹的拓撲一變 (Topology Change)，那個 VLAN 的交換器都會把學到的位址清掉重學
  const flush = stpTopologyChange(state);
  for (const d of devs) {
    const tbl = state.dyn.mac[d.id];
    if (tbl) {
      if (down[d.id] || state.rt.off[d.id]) delete state.dyn.mac[d.id];
      else for (const [k, e] of Object.entries(tbl)) if (now - e.t >= macAgeOf(d) || (isNvePort(e.port) ? !nvePortUp(d, e.port) : e.port !== 'wlan' && !state.rt.links[d.id + ':' + e.port]) || flush.has(k.slice(0, k.lastIndexOf('|')))) delete tbl[k];
    }
    // 連線表：閒置太久的項目移除
    const ct = state.dyn.ct[d.id];
    if (ct) {
      if (down[d.id] || state.rt.off[d.id]) delete state.dyn.ct[d.id];
      else state.dyn.ct[d.id] = ct.filter((e) => now - e.t < sessionTtl(d, e));
    }
  }
  fhrpAnnounce(state);
  return state;
}
