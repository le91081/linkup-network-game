// 供電與連線、err-disabled、DTP、語音 VLAN、LACP、STP 與連接埠的 STP 計時
// （從 sim.js 拆出來的一部分；其他程式一律從 engine/sim.js 引入，不直接引入這裡）
import { patchThrough } from '../patch.js';
import { prepVpc, lagIdentity } from '../vpc.js';
import { mostCommon, preparePo, rememberPo } from '../pochan.js';
import { stackPortDown } from '../stack.js';
import { stpPrio, stpMode, stpTimersCfg, uplinkFast, backboneFast, isMst, mstKey, bpduFilterIf, bpduGuardOn, loopGuardOn , udldOn } from '../stpcfg.js';
import { CABLES, CATALOG, DAC_MARGIN, DTP_MODELS, POE_CLASS_W, poeMax, cableDist, cableKind, cableMax, linkInfo, fiberLink, looseNext, portOf, portSpeed } from '../model.js';
import { rejectsOptic } from '../optics.js';
import { pseBt } from '../poe.js';
import { cdpOn, lldpRxOn, lldpTxOn, speaksCdp } from '../disc.js';
import { spanDest } from '../wire.js';
import { cmp, isTrunk, isVlanSw, macOf } from './core.js';
import { isBridgePort, macsBehind, vlanAllowed, vlanExists } from './l2.js';
import { psecEval, psecForget, stormLimit } from '../l2sec.js';

// ───────────────────── 供電、連線、LACP、STP、Wi-Fi ─────────────────────

/**
 * PoE：受電設備 (PD) 從交換器 (PSE) 的 PoE 埠拿電。交換器有總預算，依埠的順序分配，不夠的埠會被拒絕供電。
 * 每個 PD 依等級保留上限（Class 2 是 7 W、Class 0 / 3 是 15.4 W）；Cisco 電話和 Cisco 交換器之間開著 CDP 時，
 * 會用 CDP 協商出實際需要的瓦數，保留得比較少。power inline never 的埠不供電。
 *
 * 802.3bt（Class 5 – 8，45 / 60 / 75 / 90 W）：硬體分級要 PSE 也在 802.3bt 模式才認得。PoE+ 的埠、或還在 802.3at 模式的 UPOE 交換器
 * （Catalyst 9300 的 UPOE 機種出廠就是這樣，要 hw-module switch 1 upoe-plus）只認得到 Class 4：照 30 W 供電（降級，demotion）。
 * 受電設備有低功率模式（CATALOG 的 poe.low）就用那個模式開機，沒有就開不了機。埠本身的上限（30 / 60 / 90 W）也會把等級往下壓。
 * 回傳 { '交換器:埠': { pd, state: 'on' | 'denied' | 'never' | 'off' | 'under', watts, alloc, cls, need, low, max, cdp, lldp } }
 *   cls 是交換器認定的等級、need 是受電設備要的等級；low：降級之後用低功率模式運作；under：降級之後的電不夠它開機
 */
export function poeTable(state, isDead) {
  const out = {}, cut = state.cut || {};
  const shutPort = (D, pid) => !!(D.sw && D.sw.ports[pid] && D.sw.ports[pid].shut);
  for (const d of Object.values(state.devices)) {
    if (!d.ports.some((p) => p.poe)) continue;
    const budget = CATALOG[d.model].poeBudget ?? Infinity;
    let sum = 0;
    for (const p of d.ports) {
      if (!p.poe) continue;
      const c = state.cables.find((x) => (x.a.dev === d.id && x.a.port === p.id) || (x.b.dev === d.id && x.b.port === p.id));
      if (!c || cut[c.id]) continue;
      const o = c.a.dev === d.id && c.a.port === p.id ? c.b : c.a, x = state.devices[o.dev], xm = CATALOG[x.model];
      if (!xm.needsPoe || (xm.poeIn && xm.poeIn !== o.port)) continue;
      const key = d.id + ':' + p.id, need = xm.poe ? xm.poe.cls : 0, max = poeMax(p);
      // 交換器認定的等級：802.3at 模式最多認到 Class 4；埠的上限不夠的也往下降
      let cls = need;
      while (cls > 4 && (!pseBt(d) || POE_CLASS_W[cls] > max + 1e-9)) cls--;
      const demoted = cls < need, low = demoted && xm.poe && xm.poe.low ? xm.poe.low : 0;
      const watts = !xm.poe ? 12 : demoted ? low : xm.poe.watts;
      const pc = d.sw && d.sw.ports[p.id];
      if (pc && pc.poe === 'never') { out[key] = { pd: x.id, state: 'never', watts: 0, alloc: 0, cls, need, max }; continue; }
      if (isDead(d.id) || shutPort(d, p.id)) { out[key] = { pd: x.id, state: 'off', watts: 0, alloc: 0, cls, need, max }; continue; }
      // 降級之後的電不夠它開機（沒有低功率模式）：交換器照樣保留了那個等級的電，設備卻起不來
      if (demoted && !low) {
        const a = POE_CLASS_W[cls], fits = sum + a <= budget + 1e-9;
        if (fits) sum += a;
        out[key] = { pd: x.id, state: fits ? 'under' : 'denied', watts: 0, alloc: a, cls, need, max };
        continue;
      }
      const cdp = speaksCdp(x) && !isDead(x.id) && cdpOn(d, p.id) && cdpOn(x, o.port); // 還在開機的電話還沒送 CDP，先依等級保留
      // Cisco 的 AP 也會用 LLDP 的 Power via MDI 協商（802.3at 的 DLL 分級）：兩邊的 LLDP 都要能送能收
      const lldp = !cdp && xm.lwap && xm.vendor === 'Cisco' && !isDead(x.id) && lldpTxOn(d, p.id) && lldpRxOn(d, p.id) && lldpTxOn(x, o.port) && lldpRxOn(x, o.port);
      // power inline static：不管接了什麼都保留設定的上限；consumption：用設定的值代替等級的上限；auto max：等級比上限高就不供電
      const lim = pc && pc.poeLim ? pc.poeLim / 1000 : null, fixed = pc && pc.poe === 'static';
      const alloc = fixed ? lim ?? max : cdp || lldp ? watts : pc && pc.poeCons ? pc.poeCons / 1000 : POE_CLASS_W[cls];
      if (lim != null && (fixed ? watts : pc.poeCons ? alloc : POE_CLASS_W[cls]) > lim + 1e-9) { out[key] = { pd: x.id, state: 'denied', over: true, watts: 0, alloc, cls, need, max, cdp, lldp }; continue; }
      if (sum + alloc > budget + 1e-9) { out[key] = { pd: x.id, state: 'denied', watts: 0, alloc, cls, need, max, cdp, lldp }; continue; }
      sum += alloc;
      out[key] = { pd: x.id, state: 'on', watts, alloc, cls, need, max, cdp, lldp, ...(demoted ? { low: true } : {}) };
    }
  }
  return out;
}

export function prepPhysical(state) {
  const rt = state.rt, down = state.down || {}, cut = state.cut || {};
  // 交換器的連接埠，或路由器的實體介面被 shutdown
  const shut = (D, pid) => !!(D.sw && D.sw.ports[pid] && D.sw.ports[pid].shut) || D.ifaces.some((i) => i.shut && i.bind.t === 'port' && i.bind.port === pid);
  rt.poe = poeTable(state, (id) => !!down[id]);
  const powered = new Set(Object.values(rt.poe).filter((e) => e.state === 'on').map((e) => e.pd));
  // 只拿到降級的電、用低功率模式運作的設備（基地台會關掉 6 GHz 的無線電）
  rt.lowPower = Object.fromEntries(Object.values(rt.poe).filter((e) => e.state === 'on' && e.low && !state.devices[e.pd].injector).map((e) => [e.pd, true]));
  for (const d of Object.values(state.devices)) if (CATALOG[d.model] && CATALOG[d.model].needsPoe && !powered.has(d.id) && !d.injector) rt.off[d.id] = true; // d.injector：用 PoE 電源供應器供電
  // 接觸不良的網路線：下一次斷線或恢復的時間點要重算一次
  for (const c of state.cables) if (c.loose && state.devices[c.a.dev] && state.devices[c.b.dev]) rt.pending.push({ at: looseNext(state, c), dev: c[c.loose === 'a' ? 'a' : 'b'].dev, kind: 'link', text: `${state.devices[c.a.dev].name} ↔ ${state.devices[c.b.dev].name}：網路線接觸不良，連線一下斷一下` });
  for (const c of state.cables) {
    const A = state.devices[c.a.dev], B = state.devices[c.b.dev];
    const sk = stackPortDown(state, A, c.a.port) || stackPortDown(state, B, c.b.port); // 堆疊的成員故障：它的埠都斷線
    if (cut[c.id] || sk || down[A.id] || down[B.id] || rt.off[A.id] || rt.off[B.id] || shut(A, c.a.port) || shut(B, c.b.port)) {
      rt.cable[c.id] = 'down';
      const dead = [A, B].find((x) => down[x.id]);
      const adm = shut(A, c.a.port) ? [A, c.a.port] : shut(B, c.b.port) ? [B, c.b.port] : null;
      if (cut[c.id]) rt.why[c.id] = (state.cutWhy || {})[c.id] || '線路斷了';
      else if (sk) rt.why[c.id] = sk;
      else if (dead) rt.why[c.id] = `${dead.name} 已經關機`;
      else if ([A, B].some((x) => (rt.offWhy || {})[x.id])) rt.why[c.id] = rt.offWhy[[A, B].find((x) => (rt.offWhy || {})[x.id]).id];
      else if (adm) rt.why[c.id] = `${adm[0].name} 的 ${(adm[0].ports.find((p) => p.id === adm[1]) || {}).label || adm[1]} 被停用 (shutdown)`;
      continue;
    }
    // 線材的距離上限看速率（被動銅纜在 400G 只有 3 公尺）；被動銅纜超過一點點還會亮燈，但有 CRC 錯誤（見 linkInfo）
    const kind = CABLES[cableKind(c)], meters = cableDist(state, c);
    const ppa = portOf(A, c.a.port), ppb = portOf(B, c.b.port), sp = ppa && ppb ? Math.min(portSpeed(A, ppa), portSpeed(B, ppb)) : 0;
    const lim = cableMax(cableKind(c), sp);
    if (meters > lim * (cableKind(c) === 'dac' && sp >= 400000 ? DAC_MARGIN : 1) && !fiberLink(state, c)) {
      rt.cable[c.id] = 'down';
      rt.why[c.id] = `${kind.name}${lim !== kind.max ? `在 ${sp / 1000}G ` : ''}最長只能拉 ${lim} 公尺，但這兩台設備相距 ${meters} 公尺`;
      continue;
    }
    const neg = linkInfo(state, A.id, c.a.port);
    if (neg && neg.down) { rt.cable[c.id] = 'down'; rt.why[c.id] = neg.down; continue; }
    rt.links[A.id + ':' + c.a.port] = { dev: B.id, port: c.b.port, cable: c.id };
    rt.links[B.id + ':' + c.b.port] = { dev: A.id, port: c.a.port, cable: c.id };
    rt.cable[c.id] = 'up';
  }
  patchThrough(state); // 配線架：經過它的兩段線接成一條端對端的連線
  // ── err-disabled ──
  // 違規一發生埠就被關掉，而且會一直維持：就算原因排除了（拔掉那台設備、改了設定）也不會自己恢復，
  // 要 shutdown 再 no shutdown；或是設定了 errdisable recovery，計時器到了交換器自己試著打開（原因還在就馬上又被關掉）。
  // 設備關機、重新開機也會清掉。state.dyn.errdis = { '設備:埠': { cause: 'psec' | 'bpdu' | 'storm', at, n（第幾次被關） } }
  const ED = (state.dyn.errdis ||= {}), now = state.clock, retry = {};
  const cutPort = (d, pid, l, why) => {
    delete rt.links[d.id + ':' + pid];
    delete rt.links[l.dev + ':' + l.port];
    rt.cable[l.cable] = 'down';
    rt.why[l.cable] = why;
  };
  // Port Security：每個埠算出安全位址與違規。restrict / protect 在 l2 的 ingress 丟掉違規的訊框，shutdown 把整個埠關掉。
  // dry：只看原因還在不在（已經 err-disabled 的埠不會再學新的安全位址）
  const alive = (x) => x && !down[x.id] && !rt.off[x.id];
  const psecRun = (d, pid, dry) => {
    const pc = d.sw.ports[pid];
    if (!pc.ps || !pc.ps.on) return null;
    if (!rt.links[d.id + ':' + pid]) { if (!dry) psecForget(state, d, pid); return null; }
    const seen = macsBehind(state, d, pid);
    const fl = seen.find((m) => { const x = state.devices[m.dev]; return alive(x) && x.macFlood; });
    const flood = fl ? { mac: 'macof', dev: fl.dev } : null;
    if (dry) {
      const r = psecEval({ dyn: { psec: { [d.id + ':' + pid]: JSON.parse(JSON.stringify((state.dyn.psec || {})[d.id + ':' + pid] || { dyn: [], viol: 0 })) } } }, { ...d, sw: { ...d.sw, ports: { ...d.sw.ports, [pid]: { ...pc, ps: { ...pc.ps } } } } }, pid, seen, flood, now);
      return r;
    }
    const r = psecEval(state, d, pid, seen, flood, now);
    (d.rt.psec ||= {})[pid] = r;
    return r;
  };
  const psecBad = (d, pid, dry) => { const r = psecRun(d, pid, dry); return !!r && r.mode === 'shutdown' && r.bad.length > 0; };
  // Storm Control：這個埠後面有人狂送廣播，超過門檻；action shutdown 才會把埠關掉（其他的只是丟掉超過的部分）
  const stormSrc = (d, pid) => {
    const pc = d.sw.ports[pid];
    if (!pc.storm || !rt.links[d.id + ':' + pid]) return null;
    const li = linkInfo(state, d.id, pid), speed = (li && li.speed) || 1000, lim = stormLimit(pc, speed);
    if (lim == null) return null;
    const src = macsBehind(state, d, pid).map((m) => state.devices[m.dev]).find((x) => alive(x) && +x.bcastFlood > 0);
    if (!src) return null;
    const rate = Math.min(+src.bcastFlood, speed);
    return rate > lim ? { src, rate, lim, speed } : null;
  };
  const stormBad = (d, pid) => { const pc = d.sw.ports[pid]; return !!(pc.storm && pc.storm.action === 'shutdown' && stormSrc(d, pid)); };
  const bpduBad = (d, pid) => {
    const pc = d.sw.ports[pid], l = rt.links[d.id + ':' + pid];
    if (!l || !bpduGuardOn(d, pid, portfastOn(d, pc, pid)) || bpduFilterIf(d, pid)) return false;
    const x = state.devices[l.dev];
    if (x && (x.kind === 'switch' || x.kind === 'hub' || (x.evc && x.evc.l2pt))) return stpSegments(state).some((att) => att.some((a) => a.S === d && a.port === pid) && att.some((a) => !(a.S === d && a.port === pid) && !bpduFilterIf(a.S, a.port)));
    return isVlanSw(x) && !(x.sw.stp && x.sw.stp.on === false) && isBridgePort(x, l.port) && !bpduFilterIf(x, l.port);
  };
  // 第三方的收發器：Cisco 的交換器不接受（gbic-invalid），除非 service unsupported-transceiver
  const gbicPn = (d, pid) => {
    const c = state.cables.find((x) => (x.a.dev === d.id && x.a.port === pid) || (x.b.dev === d.id && x.b.port === pid));
    const f = c && fiberLink(state, c);
    return f ? f.optics[c.a.dev === d.id && c.a.port === pid ? 'a' : 'b'] : null;
  };
  const gbicBad = (d, pid) => { const pn = gbicPn(d, pid); return !!pn && rejectsOptic(d, pn, (CATALOG[d.model] || {}).vendor); };
  // UDLD：這條線是單向的（c.uni 是收不到的那一端），而且兩端都開了 UDLD
  const uniCable = (d, pid) => {
    const c = state.cables.find((x) => (x.a.dev === d.id && x.a.port === pid) || (x.b.dev === d.id && x.b.port === pid));
    if (!c || !c.uni) return null;
    const o = c.a.dev === d.id && c.a.port === pid ? c.b : c.a;
    return { c, l: { dev: o.dev, port: o.port, cable: c.id } };
  };
  const udldBad = (d, pid) => { const u = uniCable(d, pid); if (!u || rt.cable[u.c.id] !== 'up') return false; const x = state.devices[u.l.dev]; return isVlanSw(x) && udldOn(d, pid) && udldOn(x, u.l.port); };
  const what = (c) => (c === 'udld' ? 'UDLD 偵測到單向的連線' : c === 'bpdu' ? 'BPDU Guard 收到 BPDU' : c === 'storm' ? 'Storm Control 偵測到廣播風暴' : c === 'gbic' ? '插了不支援的收發器 (gbic-invalid)' : 'Port Security 違規');
  const markErr = (d, pid, cause) => { d.rt.err[pid] = cause === 'bpdu' || cause === 'storm' || cause === 'gbic' || cause === 'udld' ? cause : true; };
  for (const [key, e] of Object.entries(ED)) {
    const k = key.indexOf(':'), d = state.devices[key.slice(0, k)], pid = key.slice(k + 1);
    if (!d || !isVlanSw(d) || !d.sw.ports[pid] || down[d.id] || shut(d, pid)) { delete ED[key]; continue; }
    const secs = errRecoverSecs(d, e.cause);
    // 計時器到了：埠重新打開，下面照常檢查，原因還在就再關一次
    if (secs && now >= e.at + secs - 1e-9) { retry[key] = e.n || 1; delete ED[key]; continue; }
    const still = e.cause === 'udld' ? !!uniCable(d, pid) : e.cause === 'bpdu' ? bpduBad(d, pid) : e.cause === 'storm' ? stormBad(d, pid) : e.cause === 'gbic' ? gbicBad(d, pid) : psecBad(d, pid, true);
    markErr(d, pid, e.cause);
    const l = rt.links[key];
    if (l) {
      cutPort(d, pid, l, still
        ? `${d.name} 的 ${pid} 處於 err-disabled（${what(e.cause)}），原因還在${secs ? `：errdisable recovery 打開之後會馬上再被關掉` : ''}`
        : `${d.name} 的 ${pid} 還是 err-disabled：${what(e.cause)}的原因已經排除，但埠不會自己恢復，要 shutdown 再 no shutdown${secs ? `，或等 errdisable recovery（還要 ${Math.ceil(e.at + secs - now)} 秒）` : ''}`);
    }
    if (secs && !still) rt.pending.push({ at: e.at + secs, dev: d.id, kind: 'errdis', text: `${d.name} ${pid}：errdisable recovery` });
  }
  const errOn = (d, pid, cause, why) => {
    const key = d.id + ':' + pid, l = rt.links[key];
    ED[key] = { cause, at: now, n: (retry[key] || 0) + 1 };
    markErr(d, pid, cause);
    cutPort(d, pid, l, why + '。排除原因之後要 shutdown 再 no shutdown 才會恢復' + (errRecoverSecs(d, cause) ? '（或等 errdisable recovery 的計時器）' : ''));
  };
  // Port Security：算出每個埠的安全位址；shutdown 模式發現超過 maximum 的 MAC 就把整個埠關掉
  for (const d of Object.values(state.devices)) {
    if (!isVlanSw(d)) continue;
    for (const pid of Object.keys(d.sw.ports)) {
      if (ED[d.id + ':' + pid]) continue;
      const r = psecRun(d, pid, false);
      if (r && r.mode === 'shutdown' && r.bad.length) {
        const b = r.bad[0];
        errOn(d, pid, 'psec', `${d.name} 的 ${pid} 因為 Port Security 違規而被關閉 (err-disabled)：${b.flood ? `${(state.devices[b.dev] || {}).name || '後面的設備'} 在狂送來源 MAC 都不一樣的訊框 (MAC flooding)` : `看到第 ${r.max + 1} 個 MAC ${b.mac}（最多只允許 ${r.max} 個）`}`);
      }
    }
  }
  // 第三方的收發器：插上去（線接好）就被關成 err-disabled
  for (const d of Object.values(state.devices)) {
    if (!isVlanSw(d)) continue;
    for (const pid of Object.keys(d.sw.ports)) {
      if (ED[d.id + ':' + pid] || !gbicBad(d, pid)) continue;
      errOn(d, pid, 'gbic', `${d.name} 的 ${pid} 插的 ${gbicPn(d, pid)} 不是 Cisco 的收發器，交換器不接受，連接埠被關閉 (err-disabled，原因 gbic-invalid)：換成原廠的收發器，或設定 service unsupported-transceiver`);
    }
  }
  // UDLD：兩端都開了 UDLD，單向的光纖兩端都被 err-disable（原因 udld）
  for (const d of Object.values(state.devices)) {
    if (!isVlanSw(d)) continue;
    for (const pid of Object.keys(d.sw.ports)) {
      if (ED[d.id + ':' + pid] || !udldBad(d, pid)) continue;
      const u = uniCable(d, pid), x = state.devices[u.l.dev], deaf = u.c.uni === 'a' ? u.c.a : u.c.b;
      const why = `UDLD 偵測到單向的連線：${state.devices[deaf.dev].name} 的 ${deaf.port} 收不到對面送來的封包（光纖的其中一芯或收發器壞了），${d.name} 的 ${pid} 與 ${x.name} 的 ${u.l.port} 被關閉 (err-disabled，原因 udld)`;
      const xp = u.l.port;
      errOn(d, pid, 'udld', why);
      if (!ED[x.id + ':' + xp]) { ED[x.id + ':' + xp] = { cause: 'udld', at: now, n: (retry[x.id + ':' + xp] || 0) + 1 }; markErr(x, xp, 'udld'); }
    }
  }
  // 單向的線（沒有被 UDLD 關掉）：收不到的那一端，對面送來的訊框都掉了（第二層的轉送看 rt.deaf）
  rt.deaf = new Set();
  for (const c of state.cables) if (c.uni && rt.cable[c.id] === 'up') { const e = c.uni === 'a' ? c.a : c.b; rt.deaf.add(e.dev + ':' + e.port); }
  // Storm Control 的 shutdown：廣播超過門檻就把埠關掉（err-disabled，原因是 storm-control）
  for (const d of Object.values(state.devices)) {
    if (!isVlanSw(d)) continue;
    for (const pid of Object.keys(d.sw.ports)) {
      if (ED[d.id + ':' + pid] || !stormBad(d, pid)) continue;
      const x = stormSrc(d, pid);
      errOn(d, pid, 'storm', `${d.name} 的 ${pid} 收到的廣播超過 storm-control 的門檻（${x.src.name} 每秒送出約 ${Math.round(x.rate)} Mbps 的廣播，門檻 ${+d.sw.ports[pid].storm.bcast}%），連接埠被關閉 (err-disabled)`);
    }
  }
  // Root Guard：啟用的埠只能是 Designated。如果從這個埠收到「根橋在對面」的 BPDU（superior BPDU），
  // 埠就進入 root-inconsistent 而被擋下。擋下之後拓撲改變，所以要重複檢查到穩定為止。
  {
    const swOn = (x) => isVlanSw(x) && !(x.sw.stp && x.sw.stp.on === false) && !down[x.id];
    // 優先權和生成樹用同一套（每個 VLAN 各自的、MST 的 instance、UplinkFast），一個 VLAN 一個 VLAN 比
    const stpSws = Object.values(state.devices).filter(swOn), region = stpSws.length > 0 && stpSws.every((d) => isMst(d) && mstKey(d) === mstKey(stpSws[0]));
    const bridgeId = (x, v) => [stpPrio(x, v, region), macOf(x.id, 'br', x.model)];
    const better = (a, b) => a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);
    // 這個時候 DTP 還沒算：照兩端的模式先看會不會變成 Trunk
    const trunkNow = (D, pid) => {
      const m = D.sw.ports[pid].mode, l = rt.links[D.id + ':' + pid], mine = DYN[m];
      if (m === 'trunk' || !mine || !l || !dtpSpeaker(D)) return m === 'trunk';
      const p = dtpOf(state.devices[l.dev], l.port);
      return p === 'trunk' || p === 'desirable' || (mine === 'desirable' && p === 'auto');
    };
    const carries = (D, pid, v) => { const pc = D.sw.ports[pid]; return vlanExists(D, v) && (trunkNow(D, pid) ? vlanAllowed(pc, v) : +pc.vlan === +v || +pc.voice === +v); };
    /** 這條線兩端都有的 VLAN；一個都沒有（兩端的 VLAN 不一樣）就只看不帶標籤的那一個，線不分 VLAN */
    const vlansOn = (d, pid, x, xp) => {
      const vl = d.sw.vlans.map((y) => y.id).filter((v) => carries(d, pid, v) && carries(x, xp, v)), pc = d.sw.ports[pid];
      return vl.length ? vl.map((v) => [v, (D, p) => carries(D, p, v)]) : [[+(trunkNow(d, pid) ? pc.native : pc.vlan) || 1, () => true]];
    };
    /** 從 start 出發、不經過 skipDev 這台交換器，能走到的所有交換器 */
    const reach = (start, skipDev, on) => {
      const seen = new Map([[start.id, start]]), todo = [start];
      while (todo.length) {
        const x = todo.pop();
        for (const p of x.ports) {
          const l = rt.links[x.id + ':' + p.id];
          if (!l || l.dev === skipDev || seen.has(l.dev)) continue;
          const y = state.devices[l.dev];
          if (!swOn(y) || !isBridgePort(x, p.id) || !isBridgePort(y, l.port) || !on(x, p.id) || !on(y, l.port)) continue;
          seen.set(y.id, y); todo.push(y);
        }
      }
      return seen;
    };
    /** 從 start 走到 target 最少要經過幾段交換器之間的線（不經過 skipDev）；走不到是 Infinity */
    const hops = (start, skipDev, target, on) => {
      if (start.id === target) return 0;
      const dist = new Map([[start.id, 0]]), q = [start];
      while (q.length) {
        const x = q.shift();
        for (const p of x.ports) {
          const l = rt.links[x.id + ':' + p.id];
          if (!l || l.dev === skipDev || dist.has(l.dev)) continue;
          const y = state.devices[l.dev];
          if (!swOn(y) || !isBridgePort(x, p.id) || !isBridgePort(y, l.port) || !on(x, p.id) || !on(y, l.port)) continue;
          dist.set(y.id, dist.get(x.id) + 1);
          if (y.id === target) return dist.get(y.id);
          q.push(y);
        }
      }
      return Infinity;
    };
    for (let round = 0, again = true; again && round < 16; round++) {
      again = false;
      scan: for (const d of Object.values(state.devices)) {
        if (!swOn(d)) continue;
        for (const [pid, pc] of Object.entries(d.sw.ports)) {
          const l = rt.links[d.id + ':' + pid];
          if (!l || !pc.rootguard || !isBridgePort(d, pid)) continue;
          const x = state.devices[l.dev];
          if (!swOn(x) || !isBridgePort(x, l.port)) continue;
          // 真的只擋出事的那個 VLAN；這裡只要有一個 VLAN 被搶，就把整個埠擋下
          const vl = vlansOn(d, pid, x, l.port);
          let hit = null;
          for (const [v, on] of vl) {
            const bid = (y) => bridgeId(y, v);
            let root = d;
            for (const y of reach(d, null, on).values()) if (better(bid(y), bid(root))) root = y;
            if (root === d || !reach(x, d.id, on).has(root.id)) continue; // 自己就是根橋，或對面不會送來根橋的 BPDU
            // 對面送來的是「更好的」BPDU 才算（這個埠會變成 Root Port）：環狀的拓撲裡，根橋也可能從別的埠更近
            const viaX = 1 + hops(x, d.id, root.id, on);
            let best = Infinity, bestNb = null;
            for (const p of d.ports) {
              if (p.id === pid) continue;
              const l2 = rt.links[d.id + ':' + p.id];
              if (!l2 || !isBridgePort(d, p.id) || !on(d, p.id)) continue;
              const y = state.devices[l2.dev];
              if (!swOn(y) || !isBridgePort(y, l2.port) || !on(y, l2.port)) continue;
              const c = 1 + hops(y, d.id, root.id, on);
              if (c < best || (c === best && bestNb && better(bid(y), bid(bestNb)))) { best = c; bestNb = y; }
            }
            if (viaX > best || (viaX === best && bestNb && better(bid(bestNb), bid(x)))) continue;
            hit = { v, root };
            break;
          }
          if (!hit) continue;
          const root = hit.root;
          d.rt.err[pid] = 'root';
          (d.rt.rootInc ||= {})[pid] = hit.v;
          delete rt.links[d.id + ':' + pid];
          delete rt.links[l.dev + ':' + l.port];
          rt.cable[l.cable] = 'down';
          rt.why[l.cable] = `${d.name} 的 ${pid} 啟用了 Root Guard，卻從這個埠收到更優先的根橋 BPDU（${root.name}${vl.length > 1 ? `，VLAN ${hit.v}` : ''}），連接埠已被擋下 (root-inconsistent)`;
          again = true;
          break scan;
        }
      }
    }
  }
  // BPDU Guard：接使用者的埠如果收到 BPDU（對面是一台交換器），就把埠關掉
  for (const d of Object.values(state.devices)) {
    if (!isVlanSw(d)) continue;
    for (const pid of Object.keys(d.sw.ports)) {
      if (ED[d.id + ':' + pid] || !bpduBad(d, pid)) continue;
      errOn(d, pid, 'bpdu', `${d.name} 的 ${pid} 啟用了 BPDU Guard，偵測到對面是交換器，連接埠已被關閉 (err-disabled)`);
    }
  }
}

/** errdisable recovery 認得的原因（IOS 的名稱） */
export const ERR_CAUSES = { psec: 'psecure-violation', bpdu: 'bpduguard', storm: 'storm-control', gbic: 'gbic-invalid', udld: 'udld' };
export const ERR_RECOVERY_DEFAULT = 300;
/** 這個原因有設定 errdisable recovery 的話，回傳計時器的秒數；沒有設定回傳 0 */
export function errRecoverSecs(d, cause) {
  const r = d.sw && d.sw.errRec;
  if (!r || !(r.causes || []).includes(ERR_CAUSES[cause])) return 0;
  return +r.interval > 0 ? +r.interval : ERR_RECOVERY_DEFAULT;
}
/** 交換器上目前 err-disabled 的埠：[{ pid, cause, at, n, left（recovery 還要幾秒，沒設定是 null） }] */
export function errdisRows(state, d) {
  const ED = (state.dyn && state.dyn.errdis) || {}, out = [];
  for (const [key, e] of Object.entries(ED)) {
    if (!key.startsWith(d.id + ':')) continue;
    const secs = errRecoverSecs(d, e.cause);
    out.push({ pid: key.slice(d.id.length + 1), cause: e.cause, at: e.at, n: e.n || 1, left: secs ? Math.max(0, Math.ceil(e.at + secs - state.clock)) : null });
  }
  return out;
}
/** 圖形介面的「重新啟用」：等於 shutdown 再 no shutdown */
export function bouncePort(state, d, pid) { if (state.dyn && state.dyn.errdis) delete state.dyn.errdis[d.id + ':' + pid]; }

// ── DTP ──
// Catalyst 的連接埠預設是 dynamic auto：對面要求 (trunk / desirable) 才變成 Trunk。兩端都是 auto 就維持 Access。
// switchport nonegotiate 不送 DTP，對面的 dynamic 埠永遠等不到要求。路由器、電腦、Nexus 都不講 DTP。
const DYN = { 'dynamic-auto': 'auto', 'dynamic-desirable': 'desirable' };
export const dtpSpeaker = (d) => isVlanSw(d) && DTP_MODELS.has(d.model);
/** 對面那個埠在 DTP 裡的態度：trunk / desirable / auto / access，或 null（不送 DTP） */
function dtpOf(x, port) {
  if (x.kind === 'host' && x.dtp) return x.dtp; // 攻擊工具（例如 Yersinia）假裝成交換器送 DTP
  if (!dtpSpeaker(x)) return null;
  const pc = x.sw.ports[port];
  if (!pc || pc.mode === 'routed' || pc.noneg) return null;
  return pc.mode === 'trunk' ? 'trunk' : pc.mode === 'access' ? 'access' : DYN[pc.mode] || null;
}
export function prepDtp(state) {
  for (const d of Object.values(state.devices)) {
    if (!isVlanSw(d)) continue;
    d.rt.dtp = {};
    for (const [pid, pc] of Object.entries(d.sw.ports)) {
      if (pc.mode === 'routed') continue;
      const l = state.rt.links[d.id + ':' + pid];
      let oper = pc.mode === 'trunk' ? 'trunk' : 'access', why = '', peer = null;
      if (!l) oper = 'down';
      else if (DYN[pc.mode] && dtpSpeaker(d)) {
        const x = state.devices[l.dev];
        peer = dtpOf(x, l.port);
        const mine = DYN[pc.mode];
        if (peer === 'trunk' || peer === 'desirable' || (mine === 'desirable' && peer === 'auto')) {
          oper = 'trunk';
          why = `和 ${x.name} 用 DTP 協商成 Trunk（這一端 ${mine}、對面 ${peer}）`;
        } else {
          why = !peer ? `${x.name} 不送 DTP，所以維持 Access` : peer === 'auto' ? '兩端都是 dynamic auto，沒有人主動要求，維持 Access' : `對面是 ${peer}，維持 Access`;
        }
      }
      d.rt.dtp[pid] = { admin: pc.mode, oper, why, peer };
    }
  }
}

// ── IP 電話的語音 VLAN ──
// 電話從交換器的 CDP（Appliance VLAN）或 LLDP-MED（Network Policy）知道語音 VLAN 是幾號，之後語音流量就帶著這個標籤。
// 兩種都沒有，就跟接在後面的電腦一樣不帶標籤，拿到的是資料 VLAN 的位址（也可以在電話上手動設定）
export function prepVoice(state) {
  for (const d of Object.values(state.devices)) {
    if (!d.sw || d.sw.mode !== 'phone') continue;
    const l = state.rt.links[d.id + ':sw'];
    const manual = d.phone && +d.phone.vlan > 0 ? +d.phone.vlan : null;
    if (manual) { d.rt.voice = { vlan: manual, via: 'manual' }; continue; }
    const x = l && state.devices[l.dev];
    if (!x || !isVlanSw(x)) continue;
    const pc = x.sw.ports[l.port];
    if (!pc || !pc.voice || isTrunk(x, l.port)) continue;
    if (cdpOn(x, l.port) && cdpOn(d, 'sw')) d.rt.voice = { vlan: pc.voice, via: 'cdp', from: x.id };
    else if (lldpTxOn(x, l.port) && lldpRxOn(x, l.port) && lldpTxOn(d, 'sw') && lldpRxOn(d, 'sw')) d.rt.voice = { vlan: pc.voice, via: 'lldp', from: x.id };
  }
}

export function prepLag(state) {
  const rt = state.rt, groups = new Map();
  const lagOf = (D, pid) => (isVlanSw(D) && isBridgePort(D, pid) && +D.sw.ports[pid].lag > 0 ? D.sw.ports[pid] : null);
  const labelOf = (D, pid) => (portOf(D, pid) || {}).label || pid;
  for (const d of Object.values(state.devices)) {
    if (!isVlanSw(d)) continue;
    const mem = [];
    for (const [pid, pc] of Object.entries(d.sw.ports)) {
      if (!(+pc.lag > 0)) continue;
      d.rt.lag[pid] = { state: 'down', why: '沒有連線', id: +pc.lag };
      if (lagOf(d, pid)) mem.push([pid, pc, !!rt.links[d.id + ':' + pid]]);
    }
    preparePo(state, d, mem); // 每個 Port-channel 的設定，以及和它不一樣的成員
  }
  prepVpc(state); // Nexus 的 vPC：先決定對端、peer-link、keepalive 與角色
  const mark = (e, x) => { const D = state.devices[e.dev], pc = lagOf(D, e.port); if (pc) D.rt.lag[e.port] = { ...x, id: +pc.lag }; };
  const isOn = (pc) => (pc.lagMode || 'active') === 'on';
  // noLacp：這一端用 LACP，對面沒有送（IOS 記的是 %ETC-5-L3DONTBNDL2）；vs、ios：和誰不相容、原因（%EC-5-CANNOT_BUNDLE2）
  const suspend = (c, why, noLacp) => {
    for (const e of [c.a, c.b]) { const pc = lagOf(state.devices[e.dev], e.port); mark(e, { state: 'suspended', why, ...(noLacp && pc && !isOn(pc) ? { noLacp: true } : {}) }); }
    rt.cable[c.id] = 'susp';
  };
  const lone = [];
  for (const c of state.cables) {
    if (rt.cable[c.id] !== 'up') continue;
    const A = state.devices[c.a.dev], B = state.devices[c.b.dev];
    const la = lagOf(A, c.a.port), lb = lagOf(B, c.b.port);
    if (!la && !lb) continue;
    // 成員的設定和自己的 Port-channel 不一樣：只有這一條停用。停用的埠不送 LACP，對面用 LACP 的也跟著停用；
    // 對面是靜態 (on) 的話不會知道，照樣當成在用
    const oa = la && A.rt.po[+la.lag].odd[c.a.port], ob = lb && B.rt.po[+lb.lag].odd[c.b.port];
    if (oa || ob) {
      for (const [e, pc, mine, o, X, theirs] of [[c.a, la, oa, c.b, B, ob], [c.b, lb, ob, c.a, A, oa]]) {
        if (!pc) continue;
        if (mine) mark(e, { state: 'suspended', why: `${labelOf(state.devices[e.dev], e.port)} 的設定和 Port-channel 不一樣：${mine.zh}`, vs: `Po${+pc.lag}`, ios: mine.ios });
        else if (isOn(pc)) { mark(e, { state: 'bundled', carrier: false }); lone.push(e); }
        else mark(e, { state: 'suspended', why: `收不到對端的 LACP：${X.name} 的 ${labelOf(X, o.port)} 被停用了（${theirs.zh}）`, noLacp: true });
      }
      rt.cable[c.id] = 'susp';
      continue;
    }
    if (!la || !lb) { suspend(c, `對端 ${(la ? B : A).name} 的連接埠沒有加入 Port-channel`, true); continue; }
    const ma = la.lagMode || 'active', mb = lb.lagMode || 'active';
    if ((ma === 'on') !== (mb === 'on')) { suspend(c, '一端是靜態 (on)、另一端是 LACP，模式不相容', true); continue; }
    // vPC 被暫停（secondary 在 peer-link 斷線時、或設定不一致）：這一端的成員埠不參與協商
    const vs = [[A, c.a.port, la], [B, c.b.port, lb]].map(([D, pid, l]) => (+l.vpc > 0 && D.rt.vpc && (D.rt.vpc.susp || (D.rt.vpc.role === 'secondary' && D.rt.vpc.bad[+l.vpc])) ? `${D.name} 的 vPC ${+l.vpc} 被暫停：${D.rt.vpc.susp ? D.rt.vpc.why : D.rt.vpc.bad[+l.vpc]}` : null)).find(Boolean);
    if (vs) { suspend(c, vs, true); continue; }
    if (ma === 'passive' && mb === 'passive') { suspend(c, '兩端都是 LACP passive，沒有任何一端主動發起協商', true); continue; }
    const sa = lagIdentity(state, A, c.a.port), sb = lagIdentity(state, B, c.b.port); // vPC：兩台 Nexus 報出同一個身分
    const key = sa < sb ? sa + '|' + sb : sb + '|' + sa;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(c);
  }
  const owner = {};
  for (const key of groups.keys()) for (const s of key.split('|')) (owner[s] ||= []).push(key);
  // LACP：成員接到不同的對端（system ID 不一樣）時，只留先協商好的那一個對端，其他的 suspended；已經綁好的不會因為另一條線接上來就換掉
  const was = (state.dyn && state.dyn.lagPeer) || {}, keep = {}, now = {};
  const lacp = (key) => groups.get(key).every((c) => [c.a, c.b].every((e) => !isOn(state.devices[e.dev].sw.ports[e.port])));
  const wasPhy = (state.dyn && state.dyn.lagPhy) || {}, nowPhy = {};
  for (const [s, keys] of Object.entries(owner)) if (keys.length > 1 && keys.every(lacp)) keep[s] = keys.includes(was[s]) ? was[s] : keys[0];
  for (const [key, all] of groups) {
    const why = key.split('|').some((s) => (keep[s] ? keep[s] !== key : owner[s].length > 1)) ? '同一個 Port-channel 的成員接到了不同的對端' + (lacp(key) ? '（LACP 的 system ID 不一樣）：只留先協商好的那一個' : '') : '';
    if (why) { all.forEach((c) => suspend(c, why)); continue; }
    for (const s of key.split('|')) now[s] = key;
    // 速率、雙工也要一樣：和已經綁好的不同的那一條停用（兩端看到的都一樣）
    const phy = all.map((c) => { const li = linkInfo(state, c.a.dev, c.a.port) || {}; return { c, speed: li.speed, half: li.duplex === 'half' || li.peerDuplex === 'half', key: `${li.speed}/${li.duplex === 'half' || li.peerDuplex === 'half' ? 'half' : 'full'}` }; });
    const ref = phy.find((x) => x.key === wasPhy[key]) || phy.find((x) => x.key === mostCommon(phy.map((y) => y.key)));
    nowPhy[key] = ref.key;
    for (const x of phy) {
      if (x.key === ref.key) continue;
      for (const s of ['a', 'b']) {
        const D = state.devices[x.c[s].dev], me = labelOf(D, x.c[s].port), re = [ref.c.a, ref.c.b].find((e) => e.dev === D.id), po = re ? labelOf(D, re.port) : `Po${+D.sw.ports[x.c[s].port].lag}`;
        const sp = x.speed !== ref.speed, dup = (h) => (h ? 'half' : 'full');
        mark(x.c[s], { state: 'suspended', why: sp ? `${me} 的速率是 ${x.speed} Mbps，其他成員是 ${ref.speed} Mbps` : `${me} 是${x.half ? '半' : '全'}雙工，其他成員是${ref.half ? '半' : '全'}雙工`,
          vs: po, ios: sp ? `speed of ${me} is ${x.speed}M, ${po} is ${ref.speed}M` : `duplex of ${me} is ${dup(x.half)}, ${po} is ${dup(ref.half)}` });
      }
      rt.cable[x.c.id] = 'susp';
    }
    const list = phy.filter((x) => x.key === ref.key).map((x) => x.c);
    list.forEach((c, n) => {
      for (const e of [c.a, c.b]) {
        const D = state.devices[e.dev];
        D.rt.lag[e.port] = { state: 'bundled', carrier: n === 0, id: +D.sw.ports[e.port].lag, size: list.length };
      }
      if (n > 0) rt.cable[c.id] = 'lag';
    });
  }
  for (const e of lone) { const D = state.devices[e.dev], l = D.rt.lag[e.port]; l.size = Object.values(D.rt.lag).filter((x) => x.id === l.id && x.state === 'bundled').length; }
  for (const [k, v] of [['lagPeer', now], ['lagPhy', nowPhy]]) if (Object.keys(v).length) (state.dyn ||= {})[k] = v; else if (state.dyn) delete state.dyn[k];
  rememberPo(state);
}

/** 每個 VLAN 各算一棵生成樹（近似 Rapid PVST+） */
/**
 * 交換器不是直接相連：中間隔著不跑 STP 的交換器或 Hub（它們照樣把 BPDU 轉送出去），接在同一團上的 STP 埠互相看得到 BPDU。
 * 回傳每一團的 [{ S（跑 STP 的交換器）, port, c（接到這一團的那條線）}]
 */
export function stpSegments(state) {
  const rt = state.rt, down = state.down || {};
  const transparent = (x) => x && !down[x.id] && !rt.off[x.id] && (x.kind === 'switch' || x.kind === 'hub' || !!(x.evc && x.evc.l2pt)); // 業者的專線開了 L2PT：客戶的 BPDU 透通
  const seen = new Set(), out = [];
  for (const t of Object.values(state.devices)) {
    if (!transparent(t) || seen.has(t.id)) continue;
    const comp = new Set([t.id]), st = [t];
    while (st.length) {
      const x = st.pop();
      for (const c of state.cables) {
        if (rt.cable[c.id] !== 'up') continue;
        const o = c.a.dev === x.id ? c.b : c.b.dev === x.id ? c.a : null, y = o && state.devices[o.dev];
        if (transparent(y) && !comp.has(y.id)) { comp.add(y.id); st.push(y); }
      }
    }
    comp.forEach((id) => seen.add(id));
    const att = [];
    for (const c of state.cables) {
      if (rt.cable[c.id] !== 'up') continue;
      for (const [me, o] of [[c.a, c.b], [c.b, c.a]]) {
        const S = state.devices[o.dev];
        if (comp.has(me.dev) && isVlanSw(S) && !down[S.id] && !(S.sw.stp && S.sw.stp.on === false) && isBridgePort(S, o.port)) att.push({ S, port: o.port, c });
      }
    }
    if (att.length > 1) out.push(att);
  }
  return out;
}

export function prepStp(state) {
  const rt = state.rt, down = state.down || {};
  const sws = Object.values(state.devices).filter((d) => isVlanSw(d) && !down[d.id]);
  for (const d of sws) {
    const s = d.sw.stp || {};
    d.rt.stp = { on: s.on !== false, prio: s.prio == null || s.prio === '' ? 32768 : +s.prio, mac: macOf(d.id, 'br', d.model), blocked: new Set(), roles: {}, root: {}, mode: stpMode(d), dist: {}, nb: {}, trans: {}, phase: {} };
  }
  // 優先權依 VLAN（PVST+）或 MST 的 instance；MST 要所有交換器都是同一個區域才照 instance 算
  const stpSws = sws.filter((d) => d.rt.stp.on), region = stpSws.length > 0 && stpSws.every((d) => isMst(d) && mstKey(d) === mstKey(stpSws[0]));
  for (const d of sws) d.rt.stp.region = isMst(d) ? (region ? 'same' : 'boundary') : null;
  let curV = 1;
  const bid = (d) => [((d.rt.stp.vp ||= {})[curV] = stpPrio(d, curV, region)), d.rt.stp.mac];
  const edges = [];
  for (const c of state.cables) {
    if (rt.cable[c.id] !== 'up') continue;
    const A = state.devices[c.a.dev], B = state.devices[c.b.dev];
    if (!isVlanSw(A) || !isVlanSw(B) || !A.rt.stp.on || !B.rt.stp.on) continue;
    if (!isBridgePort(A, c.a.port) || !isBridgePort(B, c.b.port)) continue;
    edges.push({ c, A, B, pa: c.a.port, pb: c.b.port, filt: bpduFilterIf(A, c.a.port) || bpduFilterIf(B, c.b.port) || !!c.uni, deaf: c.uni ? (c.uni === 'a' ? A : B) : null });
  }
  const selfLoops = [];
  const nbOf = (e) => { (e.A.rt.stp.nb[e.pa] ||= []).push(e.B.id); (e.B.rt.stp.nb[e.pb] ||= []).push(e.A.id); };
  edges.forEach(nbOf);
  for (const att of stpSegments(state)) {
    for (let i = 0; i < att.length; i++) for (let j = i + 1; j < att.length; j++) {
      const a = att[i], b = att[j];
      if (!a.S.rt.stp || !b.S.rt.stp) continue;
      if (a.S === b.S) { selfLoops.push({ S: a.S, p1: a.port, p2: b.port, c1: a.c, c2: b.c }); continue; }
      edges.push({ c: a.c, cA: a.c, cB: b.c, A: a.S, B: b.S, pa: a.port, pb: b.port, filt: bpduFilterIf(a.S, a.port) || bpduFilterIf(b.S, b.port), via: true });
      nbOf(edges[edges.length - 1]);
    }
  }
  if (!edges.length && !selfLoops.length) return;
  const vlans = new Set();
  for (const d of sws) for (const v of d.sw.vlans) vlans.add(v.id);
  const carries = (D, pid, v) => {
    const pc = D.sw.ports[pid];
    return vlanExists(D, v) && (isTrunk(D, pid) ? vlanAllowed(pc, v) : pc.vlan === v || pc.voice === v);
  };
  const pidx = (D, pid) => D.ports.findIndex((p) => p.id === pid);
  let role = (D, pid, v, r) => { (D.rt.stp.roles[pid] ||= {})[v] = r; };
  /**
   * 一個 VLAN 的生成樹。apply 為 false 時只回傳每個埠的角色（給 Loop Guard 判斷「BPDU 正常的話這個埠應該是什麼」）
   */
  const tree = (v, es, apply) => {
    const R = new Map();
    if (!apply) {
      const r0 = role;
      role = (D, pid, vv, r) => R.set(D.id + ':' + pid, r);
      try { solve(v, es, false); } finally { role = r0; }
      return R;
    }
    solve(v, es, true);
    return R;
  };
  for (const v of vlans) {
    curV = v;
    for (const L of selfLoops) {
      const S = L.S;
      if (!carries(S, L.p1, v) || !carries(S, L.p2, v) || bpduFilterIf(S, L.p1) || bpduFilterIf(S, L.p2)) continue;
      const [hi, c] = pidx(S, L.p1) > pidx(S, L.p2) ? [L.p1, L.c1] : [L.p2, L.c2];
      role(S, hi, v, 'back');
      S.rt.stp.blocked.add(hi + '|' + v);
      rt.cable[c.id] = 'blocked';
    }
    const all = edges.filter((e) => carries(e.A, e.pa, v) && carries(e.B, e.pb, v));
    const es = all.filter((e) => !e.filt);
    if (es.length) tree(v, es, true);
    // BPDU Filter 的線：開 filter 的那一端不送 BPDU，對面收不到，以為自己是 Designated 也開始轉送（迴圈）。
    // 對面開了 Loop Guard：原本應該是 Root / Alternate 的埠收不到 BPDU，就擋下來 (loop-inconsistent)
    const filt = all.filter((e) => e.filt);
    if (!filt.length) continue;
    let healthy = null;
    for (const e of filt) {
      for (const [O, op, F, fp] of [[e.A, e.pa, e.B, e.pb], [e.B, e.pb, e.A, e.pa]]) {
        const hearsNothing = e.deaf ? O === e.deaf : !bpduFilterIf(O, op) && bpduFilterIf(F, fp); // 單向的線：收不到的那一端聽不到 BPDU
        if (!hearsNothing || !loopGuardOn(O, op)) continue;
        healthy ||= tree(v, all, false);
        const r = healthy.get(O.id + ':' + op);
        if (r !== 'root' && r !== 'altn') continue;
        role(O, op, v, 'loopinc');
        O.rt.stp.blocked.add(op + '|' + v);
        (O.rt.stp.loopinc ||= {})[op] = [...(O.rt.stp.loopinc[op] || []), v];
        rt.cable[e.c.id] = 'blocked';
      }
    }
  }
  function solve(v, es, apply) {
    const adj = new Map();
    const add = (x, a) => { if (!adj.has(x)) adj.set(x, []); adj.get(x).push(a); };
    for (const e of es) {
      add(e.A, { e, port: e.pa, nb: e.B, nport: e.pb });
      add(e.B, { e, port: e.pb, nb: e.A, nport: e.pa });
    }
    const todo = new Set(adj.keys());
    while (todo.size) {
      const first = todo.values().next().value;
      todo.delete(first);
      const comp = [], st = [first];
      while (st.length) {
        const x = st.pop();
        comp.push(x);
        for (const a of adj.get(x)) if (todo.has(a.nb)) { todo.delete(a.nb); st.push(a.nb); }
      }
      let root = comp[0];
      for (const x of comp) if (cmp(bid(x), bid(root)) < 0) root = x;
      const dist = new Map([[root, 0]]), q = [root];
      while (q.length) {
        const x = q.shift();
        for (const a of adj.get(x)) if (!dist.has(a.nb)) { dist.set(a.nb, dist.get(x) + 1); q.push(a.nb); }
      }
      const rootEdge = new Map();
      for (const x of comp) {
        if (apply) { x.rt.stp.root[v] = root.id; x.rt.stp.dist[v] = dist.get(x); }
        if (x === root) continue;
        let best = null;
        for (const a of adj.get(x)) {
          const k = [dist.get(a.nb), ...bid(a.nb), pidx(a.nb, a.nport), pidx(x, a.port)];
          if (!best || cmp(k, best.k) < 0) best = { a, k };
        }
        rootEdge.set(x, best.a.e);
        role(x, best.a.port, v, 'root');
      }
      for (const e of es) {
        if (!comp.includes(e.A)) continue;
        if (rootEdge.get(e.A) === e) { role(e.B, e.pb, v, 'desg'); continue; }
        if (rootEdge.get(e.B) === e) { role(e.A, e.pa, v, 'desg'); continue; }
        const aWins = cmp([dist.get(e.A), ...bid(e.A)], [dist.get(e.B), ...bid(e.B)]) <= 0;
        const [D, dp, X, xp] = aWins ? [e.A, e.pa, e.B, e.pb] : [e.B, e.pb, e.A, e.pa];
        role(D, dp, v, 'desg');
        role(X, xp, v, 'altn');
        if (!apply) continue;
        X.rt.stp.blocked.add(xp + '|' + v);
        rt.cable[(X === e.A ? e.cA || e.c : e.cB || e.c).id] = 'blocked'; // 隔著不跑 STP 的交換器：標記被擋下的那一端的線
      }
    }
  }
}

/** 這個 VLAN 現在用的計時器：根橋設定的值（BPDU 帶著，整棵樹都照它的） */
export function stpTimers(state, d, v) {
  const r = d.rt && d.rt.stp && state.devices[d.rt.stp.root[v]];
  return stpTimersCfg(r && r.sw ? r : d, +v);
}

/**
 * 傳統的 802.1D（spanning-tree mode pvst）：原本被擋下的埠要改成轉送，得先經過 listening、learning（各一個 forward delay，預設 15 秒）。
 *   · 直接的故障（自己的 Root Port 那條線斷了）：馬上改用備援的埠，2 × forward delay（30 秒）；開了 UplinkFast 就直接轉送
 *   · 間接的故障（別的地方斷了：鄰居送來比較差的 BPDU，要等原本記著的那一份過期）：先等 max age（20 秒）再走 30 秒，一共 50 秒；
 *     每一台都開了 BackboneFast 就不用等 max age
 *   · 更好的 BPDU（有人調了優先權、接了新的線）：馬上採用，30 秒
 * Rapid PVST+ / MST 用 proposal / agreement，馬上轉送；只有對面是傳統 STP 的 Designated 埠會退回用計時器。
 * 上一輪的樹記在 dyn.stpv[交換器][VLAN] = { rb（根橋的 Bridge ID）, dist, rp, blk: [被擋的埠], tr: { 埠: { at, age, fwd } } }
 * 轉換中的埠繼續留在 rt.stp.blocked（不轉送資料），rt.stp.trans['埠|VLAN'] = { left, phase: 'age' | 'lsn' | 'lrn' }
 */
export function prepStpSlow(state) {
  const rt = state.rt, dyn = state.dyn, now = state.clock, down = state.down || {};
  const old = dyn.stpv || {}, cur = {};
  const sws = Object.values(state.devices).filter((d) => isVlanSw(d) && !down[d.id] && d.rt.stp && d.rt.stp.on);
  const rlq = sws.every((d) => d.rt.stp.mode !== 'pvst' || backboneFast(d)); // RLQ 要整條路上的交換器都認得
  for (const d of sws) {
    const s = d.rt.stp, mine = (cur[d.id] = {});
    for (const [pid, roles] of Object.entries(s.roles)) {
      for (const [v, r] of Object.entries(roles)) {
        const root = state.devices[s.root[v]] || d;
        const c = (mine[v] ||= { rb: [(root.rt.stp.vp || {})[v] ?? root.rt.stp.prio, root.rt.stp.mac], dist: s.dist[v] || 0, rp: null, blk: [], tr: {} });
        if (r === 'root') c.rp = pid;
        else if (r !== 'desg') c.blk.push(pid);
      }
    }
  }
  const key = (c) => [...c.rb, c.dist];
  const better = (id, v) => { const a = (cur[id] || {})[v], b = (old[id] || {})[v]; return !!a && !!b && cmp(key(a), key(b)) < 0; };
  for (const d of sws) {
    const s = d.rt.stp;
    for (const [v, c] of Object.entries(cur[d.id])) {
      const prev = (old[d.id] || {})[v];
      if (!prev) continue;
      for (const [pid, roles] of Object.entries(s.roles)) {
        const r = roles[v];
        if (r !== 'root' && r !== 'desg') continue;
        let t = prev.tr[pid];
        if (!t && prev.blk.includes(pid)) {
          const nbs = s.nb[pid] || [];
          const legacy = nbs.some((id) => state.devices[id].rt.stp && state.devices[id].rt.stp.mode === 'pvst');
          if (s.mode !== 'pvst' && !(r === 'desg' && legacy)) continue; // RSTP：馬上轉送
          const tm = stpTimers(state, d, v);
          const direct = !!prev.rp && !rt.links[d.id + ':' + prev.rp];
          const good = r === 'root' ? nbs.some((id) => better(id, v)) : better(d.id, v);
          const fast = (dyn.stpFast ||= {});
          if (r === 'root' && !good && direct && uplinkFast(d)) { (fast[d.id] ||= {}).ulf = ((fast[d.id] || {}).ulf || 0) + 1; continue; } // UplinkFast：備援的上行埠直接轉送
          // 鄰居的資訊變差了：傳統的 STP 不理比較差的 BPDU，要等原本記著的那一份過期；RSTP 馬上採用（只是傳統的鄰居不會回 agreement，還是得走計時器）
          const lost = !good && !(r === 'root' && direct), aged = lost && s.mode === 'pvst' && !rlq;
          if (lost && s.mode === 'pvst' && rlq) (fast[d.id] ||= {}).bbf = ((fast[d.id] || {}).bbf || 0) + 1; // BackboneFast：用 RLQ 問根橋還在不在，不用等 max age
          t = { at: now, age: aged ? tm.age : 0, fwd: tm.fwd, why: good ? 'better' : r === 'root' && direct ? 'direct' : 'indirect' };
        }
        if (!t) continue;
        const until = t.at + t.age + 2 * t.fwd;
        if (now >= until) continue; // 走完了：開始轉送（擋下的清單變了，stpTopologyChange 會發出 TC）
        c.tr[pid] = t;
        s.blocked.add(pid + '|' + v);
        const left = until - now, phase = now < t.at + t.age ? 'age' : left > t.fwd ? 'lsn' : 'lrn';
        s.trans[pid + '|' + v] = { left, phase, why: t.why };
        const l = rt.links[d.id + ':' + pid];
        if (l) rt.wait[l.cable] = Math.max(rt.wait[l.cable] || 0, left);
        rt.pending.push({ at: until, dev: d.id, kind: 'stp', text: `${d.name} 的 ${pid}（VLAN ${v}）：STP ${phase === 'age' ? '等舊的 BPDU 過期 (max age)' : phase === 'lsn' ? 'listening' : 'learning'}` });
      }
    }
  }
  dyn.stpv = cur;
}

// ── STP 的連接埠狀態 ──
const STP_P2P_DELAY = 2; // 交換器之間用 RSTP 的 proposal / agreement 快速協商
/** PortFast：這個埠接的是終端設備，連線後直接開始轉送 */
export const portfastOn = (d, pc, pid) => (pc.portfast != null ? !!pc.portfast : !!(d.sw.stp && d.sw.stp.portfastDefault) && !(pid ? isTrunk(d, pid) : pc.mode === 'trunk'));

export function prepStpTimers(state) {
  const rt = state.rt, dyn = state.dyn, now = state.clock, live = new Set();
  rt.tcSrc = []; // 這一輪開始轉送的非 Edge 埠（拓撲變更的來源）
  for (const d of Object.values(state.devices)) {
    if (!isVlanSw(d) || (d.sw.stp && d.sw.stp.on === false) || (state.down || {})[d.id]) continue;
    for (const [pid, pc] of Object.entries(d.sw.ports)) {
      const l = rt.links[d.id + ':' + pid];
      if (!l || pc.mode === 'routed' || (d.sw.span && spanDest(d, pid))) continue; // SPAN 的目的埠不跑 STP
      const key = d.id + ':' + pid;
      live.add(key);
      // 連線剛建立，或這個埠換了 VLAN / 模式：STP 要重新走一次
      // 換了模式（pvst ↔ rapid-pvst）：原本的 STP 整個停掉、用新的模式重新開始，每個埠都要重新走一次
      const classic = d.rt.stp.mode === 'pvst';
      const sig = (isTrunk(d, pid) ? `t|${pc.native}|${pc.allowed}` : `a|${pc.vlan}|${pc.voice || ''}`) + (classic ? '|pvst' : '');
      let rec = dyn.port[key];
      if (!rec || rec.sig !== sig) {
        // Trunk 只是增減允許的 VLAN：每個 VLAN 各跑一個 STP (PVST+)，原本就在轉送的 VLAN 不受影響
        const keep = rec && rec.sig.startsWith('t|') && sig.startsWith('t|') && rec.sig.split('|')[1] === sig.split('|')[1] && rec.sig.endsWith('|pvst') === classic;
        rec = dyn.port[key] = { since: keep ? rec.since : dyn.boot ? -1e9 : now, sig };
      }
      const x = state.devices[l.dev];
      const toSwitch = isVlanSw(x) && !(x.sw.stp && x.sw.stp.on === false) && isBridgePort(x, l.port);
      // listening + learning 各一個 forward delay（根橋設定的，預設 15 秒）。交換器之間的線：兩端都是 RSTP 才能快速協商，
      // 有一端是傳統的 STP 就退回用計時器
      const fwd = Math.max(...portVlans(d, pid).map((v) => stpTimers(state, d, v).fwd), 0) || 15;
      const slow = toSwitch && (classic || stpMode(x) === 'pvst');
      const delay = toSwitch && !slow ? STP_P2P_DELAY : !toSwitch && portfastOn(d, pc, pid) ? 0 : 2 * fwd;
      const left = rec.since + delay - now;
      if (left <= 0) {
        // 非 Edge 的埠（交換器之間的線、沒有 PortFast 的埠）開始轉送：發出拓撲變更 (TC)
        if (!rec.fwd) {
          rec.fwd = true;
          if (rec.since > -1e8 && (toSwitch || !portfastOn(d, pc, pid))) rt.tcSrc.push({ dev: d.id, pid, vlans: portVlans(d, pid), at: rec.since + delay });
        }
        continue;
      }
      d.rt.wait[pid] = left;
      d.rt.stp.phase[pid] = toSwitch && !slow ? 'neg' : left > fwd ? 'lsn' : 'lrn';
      rt.wait[l.cable] = Math.max(rt.wait[l.cable] || 0, left);
      rt.pending.push({ at: rec.since + delay, dev: d.id, kind: 'stp', text: `${d.name} 的 ${pid}：STP ${toSwitch && !slow ? '協商中' : left > fwd ? 'listening' : 'learning'}` });
    }
  }
  for (const k of Object.keys(dyn.port)) if (!live.has(k)) delete dyn.port[k];
}

/** 這個埠帶著哪些 VLAN（Trunk 是允許的、這台也有的 VLAN） */
export function portVlans(d, pid) {
  const pc = d.sw.ports[pid];
  return isTrunk(d, pid) ? d.sw.vlans.map((v) => v.id).filter((v) => vlanAllowed(pc, v)) : [pc.vlan, ...(pc.voice ? [pc.voice] : [])];
}

/** TC 從 origin 的 pid 開始，沿著這個 VLAN 在轉送的交換器之間的線傳出去：[[交換器, 從哪個埠收到]] */
function tcReach(state, origin, pid, v) {
  const rt = state.rt, out = [[origin, pid]], seen = new Set([origin]), q = [origin];
  const fwd = (x, p) => isBridgePort(x, p) && !(x.rt.stp && x.rt.stp.blocked.has(p + '|' + v)) && portVlans(x, p).includes(v);
  while (q.length) {
    const x = state.devices[q.shift()];
    for (const p of x.ports) {
      const l = rt.links[x.id + ':' + p.id];
      if (!l || seen.has(l.dev) || !fwd(x, p.id)) continue;
      const y = state.devices[l.dev];
      if (!isVlanSw(y) || !y.rt.stp || !y.rt.stp.on || !fwd(y, l.port)) continue;
      seen.add(y.id); q.push(y.id); out.push([y.id, l.port]);
    }
  }
  return out;
}

/**
 * 拓撲變更 (Topology Change)：非 Edge 的埠開始轉送，或某個埠的生成樹狀態變了（被擋下、解除）。
 * TC 傳遍那個 VLAN 的交換器，每一台都把那個 VLAN 學到的 MAC 清掉重學（RSTP），
 * show spanning-tree detail 的 Number of topology changes 加一、記下從哪個埠收到。
 * 回傳這一輪要清掉 MAC 的 VLAN（字串）
 */
export function stpTopologyChange(state) {
  const dyn = state.dyn, rt = state.rt, now = state.clock;
  const tcs = (dyn.tc ||= {}), sig = (dyn.stpSigDev ||= {});
  const events = [...(rt.tcSrc || [])];
  for (const d of Object.values(state.devices)) {
    if (!isVlanSw(d) || !d.rt.stp || (state.down || {})[d.id]) continue;
    const s = [...d.rt.stp.blocked].sort().join(',');
    if (sig[d.id] != null && sig[d.id] !== s) {
      const a = new Set(sig[d.id] ? sig[d.id].split(',') : []), b = new Set(s ? s.split(',') : []);
      for (const k of [...a].filter((x) => !b.has(x)).concat([...b].filter((x) => !a.has(x)))) {
        const cut = k.lastIndexOf('|');
        events.push({ dev: d.id, pid: k.slice(0, cut), vlans: [+k.slice(cut + 1)], at: now });
      }
    }
    sig[d.id] = s;
  }
  const flush = new Set();
  for (const e of events) {
    for (const v of e.vlans) {
      flush.add(String(v));
      for (const [id, pid] of tcReach(state, e.dev, e.pid, v)) {
        const r = ((tcs[id] ||= {})[v] ||= { n: 0 });
        r.n++; r.at = e.at; r.from = pid;
      }
    }
  }
  return flush;
}
