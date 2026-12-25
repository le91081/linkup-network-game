// 任務目標的檢查
// （從 sim.js 拆出來的一部分；其他程式一律從 engine/sim.js 引入，不直接引入這裡）
import { PHONE_TEXT, callQuality, sipQuality, mosText, phoneState } from '../voice.js';
import { cloneState, primaryIface } from '../model.js';
import { fmtIp, netOf, parseCidr, parseIp } from '../ip.js';
import { globalIp6, transact6 } from '../sim6.js';
import { parseIp6 } from '../ip6.js';
import { remoteClose, remoteLogin, remoteOpen } from '../remote.js';
import { tlsCheck } from '../web.js';
import { dhcpTrace } from './l3.js';
import { fmtDur } from './core.js';
import { recompute, settle } from '../sim.js';
import { sendMail } from '../mail.js';
import { resolveName } from './resolve.js';
import { isBlockIp } from '../utm.js';
import { throughput } from './bandwidth.js';
import { transact, flowSend } from './transact.js';
import { httpStatus } from '../ltm.js';
import { askCheck } from '../ask.js';
import { roceRun, flowLine } from '../roce.js';

// ───────────────────────────── 任務目標 ─────────────────────────────

/**
 * 目標格式：
 *  { type:'ping'|'tcp'|'udp', from, to | ip | name, port, expect:true|false, via?:devId }
 *  { type:'dhcp', dev, subnet? }
 *  { type:'check', test(state) → true | '原因' }
 *  { type:'failover', down?:[devId], cut?:[[devId, portId]], test:{...}, also?:[{...}] }
 *    member:[[devId, 成員編號]] 堆疊的某一台成員故障（它的埠全部斷線，Active 換 Standby 接手）
 *    utility:true 市電中斷（有 UPS 的那一路靠電池撐）；wait: 秒數，停電之後過多久再測
 *    feed:['A'] 某一路電斷了（設備的電源供應器接在哪一路，見 engine/power.js）
 *    keep:{ from, ip, port } 取代 test：故障之前先建立 TCP 連線，故障之後在同一條連線上繼續送資料（連線表要跟著換手）
 *  { type:'http'|'https', … } 連得上之後還要看網站回應的狀態碼（4xx、5xx 算失敗）；https 還要驗證憑證
 *  { type:'ask', id, options | input, answer } 觀察題：玩家看懂網路之後作答，答案存在 state.answers（見 engine/ask.js）
 *  { type:'rdma', flows?, ratio?, storm?:['設備:網路卡'], only?:[流的 id] } 訓練工作的 RDMA 流量（預設是 state.rdma）：每一條都要跑到理想速率的 ratio（預設 0.95）以上；
 *    storm 是故障演練（那張網路卡一直送 PFC pause），這時只看和它無關的流（見 engine/roce.js）
 *  tries: n 同一個測試做 n 次（例如使用者重新整理好幾次：負載平衡器每次可能交給不同的伺服器），每一次都要通過
 */
export function runObjective(state, o) {
  if (o.tries > 1 && !o.try) {
    let last;
    for (let k = 1; k <= o.tries; k++) {
      last = runObjective(state, { ...o, try: k });
      if (!last.pass) return { ...last, reason: `第 ${k} 次（共 ${o.tries} 次）：${last.reason}` };
    }
    return last;
  }
  if (o.type === 'login') {
    // 真的用 SSH / Telnet 登入一次：連得上、而且帳號密碼對得上才算
    const expect = o.expect ?? true, proto = o.proto || 'ssh';
    const op = remoteOpen(state, o.from, proto, parseIp(o.ip), o.user || '');
    let ok = false, reason = '';
    if (!op.ok) reason = op.reason;
    else if (op.open) ok = true;
    else {
      const a = remoteLogin(state, op.conn, o.pass || '');
      ok = a.ok;
      if (!ok) reason = a.reason || (a.hint ? `登入失敗：${a.hint}` : `${proto === 'ssh' ? 'SSH' : 'Telnet'} 連上了，但登入失敗（帳號或密碼不對，或 line vty 的登入方式不對）`);
    }
    if (op.conn) remoteClose(state, op.conn);
    const pass = ok === expect;
    return { pass, ok, reason: pass ? '' : expect ? reason : `${proto === 'ssh' ? 'SSH' : 'Telnet'} 登入成功了，但這應該要被擋下`, failDev: o.from, log: op.res ? op.res.log : [], hops: op.res ? op.res.hops : [] };
  }
  if (o.type === 'ask') {
    const r = askCheck(state, o);
    return { pass: r.pass, ok: r.pass, empty: !!r.empty, reason: r.reason, log: r.pass && o.explain ? [{ dev: o.dev, kind: 'ok', text: o.explain }] : [], hops: [] };
  }
  if (o.type === 'check') {
    const r = o.test(state);
    return { pass: r === true, ok: r === true, reason: r === true ? '' : r, log: [], hops: [] };
  }
  if (o.type === 'phone') {
    // IP 電話已經向 CUCM 註冊（可以指定分機號碼）
    const d = state.devices[o.dev], st = phoneState(state, d);
    const ok = st.st === 'reg' && (!o.ext || st.ext === String(o.ext));
    const reason = ok ? '' : st.st === 'reg' ? `${d.name} 註冊成分機 ${st.ext}，不是 ${o.ext}` : `${d.name}：${st.why || PHONE_TEXT[st.st]}`;
    return { pass: ok, ok, reason, failDev: o.dev, log: [], hops: [] };
  }
  if (o.type === 'call') {
    // 兩支電話之間通話，品質 (MOS) 要達到門檻
    const q = callQuality(state, o.from, o.to), min = o.mos || 4.0;
    const ok = q.ok && q.mos >= min;
    const reason = ok ? '' : !q.ok ? q.why : `通話品質 MOS ${q.mos}（${mosText(q.mos)}），要 ${min} 以上：${q.why || '延遲、抖動或遺失太多'}`;
    return { pass: ok, ok, reason, call: q, failDev: o.from, log: [], hops: [] };
  }
  if (o.type === 'voip') {
    // 電腦上的軟體電話打到網際網路上的 SIP 業者：語音的品質 (MOS)
    const q = sipQuality(state, o.from, parseIp(o.ip), o.port || 16384), min = o.mos || 4.0;
    const ok = q.ok && q.mos >= min;
    const reason = ok ? '' : !q.ok ? `語音封包送不到 ${o.ip}：${q.why}` : `通話品質 MOS ${q.mos}（${mosText(q.mos)}），要 ${min} 以上：${q.why[0] || '延遲、抖動或遺失太多'}`;
    return { pass: ok, ok, reason, failDev: o.from, log: q.res ? q.res.log : [], hops: q.res ? q.res.hops : [], voip: q };
  }
  if (o.type === 'ping6') {
    const expect = o.expect ?? true;
    const dst = o.ip6 ? parseIp6(o.ip6) : globalIp6(state.devices[o.to]);
    if (dst == null) {
      const t = state.devices[o.to];
      const reason = `${t.name} 還沒有 IPv6 位址${t.ifaces.map((i) => i.rt.v6 && i.rt.v6.note).find(Boolean) ? '（' + t.ifaces.map((i) => i.rt.v6 && i.rt.v6.note).find(Boolean) + '）' : ''}`;
      return { pass: !expect, ok: false, reason, failDev: t.id, log: [{ dev: t.id, kind: 'drop', text: reason }], hops: [] };
    }
    // port 有值時測的是 TCP / UDP 連線（例如 IPv6 的 SSH、HTTP），不然是 ICMPv6 Echo
    const r = transact6(state, o.from, dst, o.port ? { proto: o.proto || 'tcp', dport: o.port } : {});
    const what = o.port ? `${(o.proto || 'tcp').toUpperCase()}/${o.port} 的連線` : 'ping ', leak = !r.ok && !expect && leaked(state, o, r);
    if (leak) return { pass: false, ok: false, reason: leak, failDev: r.failDev, log: [...r.log, { dev: r.failDev, kind: 'drop', text: leak }], hops: r.hops };
    return { pass: r.ok === expect, ok: r.ok, reason: r.ok === expect ? '' : expect ? r.reason : `${what}成功了，但這應該要被擋下`, failDev: r.failDev, log: r.log, hops: r.hops };
  }
  if (o.type === 'dhcp') {
    const d = state.devices[o.dev];
    const i = d.ifaces.find((x) => x.rt.src === 'dhcp') || d.ifaces.find((x) => x.mode === 'dhcp' && x.rt.link) || d.ifaces.find((x) => x.mode === 'dhcp') || d.ifaces[0];
    let reason = '';
    if (i.mode !== 'dhcp') reason = `${d.name} 沒有設成「自動取得 IP (DHCP)」`;
    else if (i.rt.src !== 'dhcp') reason = `${d.name} 沒有拿到 DHCP 租約${i.rt.note ? '：' + i.rt.note : ''}`;
    else if (o.subnet) {
      const c = parseCidr(o.subnet);
      const by = state.devices[i.rt.server];
      if (o.server && i.rt.server !== o.server) reason = `${d.name} 的位址 ${fmtIp(i.rt.ip)} 是 ${by ? by.name : '別台'} 發的，不是 ${state.devices[o.server].name}`;
      else if (o.range && !(i.rt.ip >= parseIp(o.range[0]) && i.rt.ip <= parseIp(o.range[1]))) reason = `${d.name} 拿到 ${fmtIp(i.rt.ip)}，不在規定的發放範圍 ${o.range[0]} – ${o.range[1]}`;
      if (netOf(i.rt.ip, c.bits) !== c.net) reason = `${d.name} 拿到 ${fmtIp(i.rt.ip)}（由 ${state.devices[i.rt.server].name} 發出），不在 ${o.subnet} 裡`;
    }
    const tr = dhcpTrace(state, o.dev); // 播放 Discover → Offer → Request → Ack
    const log = [...tr.log];
    if (reason && !log.some((l) => l.text === reason)) log.push({ dev: d.id, kind: 'drop', text: reason });
    return { pass: !reason, ok: !reason, reason, failDev: reason ? d.id : null, log, hops: tr.hops };
  }
  if (o.type === 'mail') {
    // 寄一封信：員工的電腦 → 公司的郵件伺服器 → 對方的 MX；或外面的人從網際網路寄進來
    const r = sendMail(state, o.from, o.to, { via: o.via });
    const expect = o.expect ?? true, pass = r.ok === expect;
    return { pass, ok: r.ok, reason: pass ? '' : expect ? r.why : `${o.to} 收到了，但這封信應該要被擋下`, failDev: o.from, log: r.log, hops: r.hops, ...(r.tagged ? { tagged: r.tagged } : {}) };
  }
  if (o.type === 'roam') {
    // 漫遊：拿著筆電走到另一個位置（在複本上），看它有沒有換到該換的基地台、IP 有沒有變、連線還在不在
    const s2 = cloneState(state);
    recompute(s2);
    const d = s2.devices[o.dev], i = d.ifaces.find((x) => x.bind.t === 'wlan');
    const ip0 = i.rt.ip, ap0 = i.rt.assoc ? i.rt.assoc.ap : null;
    d.pos = [...o.to];
    recompute(s2);
    const a = i.rt.assoc, nm = (id) => (s2.devices[id] || {}).name || id;
    const log = [{ dev: d.id, kind: 'info', text: `${d.name} 走到 ${o.where || '另一個位置'}${ap0 ? `（原本連在 ${nm(ap0)}）` : ''}` }];
    let reason = '';
    if (!a) reason = `${d.name} 走到 ${o.where || '那裡'} 之後連不上無線網路：${i.rt.note || '收不到訊號'}`;
    else if (o.ap && a.ap !== o.ap) {
      reason = a.sticky
        ? `${d.name} 還連在 ${nm(a.ap)}（${a.rssi} dBm），旁邊的 ${nm(a.sticky.ap)} 有 ${a.sticky.rssi} dBm 卻不換：用戶端要等目前的訊號低於 -75 dBm 才會自己找新的基地台 (sticky client)。在 SSID 開啟 802.11k/v，基地台會建議它換過去`
        : `${d.name} 連到了 ${nm(a.ap)}，不是 ${nm(o.ap)}`;
    } else if (o.minRssi && a.rssi < o.minRssi) reason = `${d.name} 連在 ${nm(a.ap)}，訊號只有 ${a.rssi} dBm（要 ${o.minRssi} dBm 以上）`;
    else if (o.maxRoamMs && a.roamed && a.roamed.ms > o.maxRoamMs) reason = `${d.name} 從 ${nm(a.roamed.from)} 換到 ${nm(a.ap)} 中斷了大約 ${a.roamed.ms} ms（要 ${o.maxRoamMs} ms 以內，語音和視訊才不會斷）：${a.roamed.parts.join('、')}`;
    else if (o.keepIp && ip0 != null && i.rt.ip !== ip0) reason = `${d.name} 換到 ${nm(a.ap)} 之後，IP 從 ${fmtIp(ip0)} 變成 ${i.rt.ip != null ? fmtIp(i.rt.ip) : '沒有 IP'}：兩台基地台把同一個 SSID 放進不同的 VLAN，換基地台就換了網段，進行中的連線全部會斷`;
    if (a) log.push({ dev: d.id, kind: 'info', text: `連在 ${nm(a.ap)} · ${a.band} ${a.rssi} dBm${a.roamed ? `（從 ${nm(a.roamed.from)} 漫遊過來：${a.roamed.why}，中斷約 ${a.roamed.ms} ms）` : ''}` });
    if (!reason && o.test) {
      const r = runObjective(s2, o.test);
      return { ...r, log: [...log, ...r.log] };
    }
    return { pass: !reason, ok: !reason, reason, failDev: d.id, log, hops: [] };
  }
  if (o.type === 'after') {
    // 過一段時間之後再測（例如 VPN 第一次重新協商之後）：在複本上把時鐘往前撥，不影響玩家眼前的網路
    const s2 = cloneState(state);
    recompute(s2);
    s2.clock += o.secs;
    recompute(s2);
    const r = runObjective(s2, o.test);
    r.log.unshift({ dev: o.test.from, kind: 'info', text: `時間快轉 ${fmtDur(o.secs)}之後再測試` });
    if (!r.pass && r.reason) r.reason = `${fmtDur(o.secs)}之後：${r.reason}`;
    return r;
  }
  if (o.type === 'failover') {
    const s2 = cloneState(state);
    let keep = null;
    if (o.keep) {
      recompute(s2);
      const dst = parseIp(o.keep.ip), k = transact(s2, o.keep.from, { proto: 'tcp', dst, dport: o.keep.port, keep: 'keep-' + o.keep.port });
      if (!k.ok) return { pass: false, ok: false, reason: `故障之前就連不上 ${o.keep.ip}:${o.keep.port}：${k.reason}`, failDev: k.failDev, log: k.log, hops: k.hops };
      keep = { cid: 'keep-' + o.keep.port, to: k.responder, src: k.srcIp, sport: k.sport, dst, dport: o.keep.port, data: { kind: 'enc' }, echo: { kind: 'out' } };
    }
    s2.down = { ...(state.down || {}), ...Object.fromEntries((o.down || []).map((id) => [id, true])) };
    s2.cut = {};
    const what = (o.down || []).map((id) => state.devices[id].name + ' 斷電');
    for (const [dv, pid] of o.cut || []) {
      const c = s2.cables.find((x) => (x.a.dev === dv && x.a.port === pid) || (x.b.dev === dv && x.b.port === pid));
      if (c) s2.cut[c.id] = true;
      what.push(`${state.devices[dv].name} 的 ${pid} 斷線`);
    }
    // 某一路電斷了（A 路 / B 路）：只接在那一路的設備關機
    if ((o.feed || []).length) {
      s2.feeds = { ...(state.feeds || {}), ...Object.fromEntries(o.feed.map((f) => [f, false])) };
      what.push(...o.feed.map((f) => `${f} 路斷電`));
    }
    // 堆疊的某一台成員故障：member: [['core', 1]]
    for (const [dv, n] of o.member || []) {
      (s2.stackDown ||= {})[dv + ':' + n] = true;
      what.push(`${state.devices[dv].name} 的 Switch ${n} 故障`);
    }
    // 市電中斷（UPS 靠電池撐）：utility: true，wait: 秒數（停電之後過多久再測）
    if (o.utility) { s2.utility = false; s2.utilityAt = s2.clock; what.push('市電中斷' + (o.wait ? `，過了 ${fmtDur(o.wait)}` : '')); }
    for (const id of o.ispFail || []) {
      s2.devices[id].inet = { ...s2.devices[id].inet, fault: true };
      what.push(`${state.devices[id].name} 的骨幹故障（線路燈號正常）`);
    }
    // 故障發生後要等網路重新收斂（VRRP 換手、OSPF 的 Dead timer…）才測試
    recompute(s2);
    if (o.wait) { s2.clock += o.wait; recompute(s2); }
    const t0 = s2.clock;
    // 演練問的是「停電過了這麼久的那一刻」：等網路收斂的時間不算進電池（不然 10 分鐘會變成 11 分鐘）
    if (o.utility) { s2.utilityEl = s2.clock - s2.utilityAt; settle(s2, 60); } else
    settle(s2);
    const took = Math.round(s2.clock - t0);
    let r;
    if (keep) {
      const f = flowSend(s2, o.keep.from, keep);
      r = { pass: f.ok, ok: f.ok, reason: f.ok ? '' : `進行中的連線（${o.keep.ip}:${o.keep.port}）斷了：${f.reason}`, failDev: f.failDev, log: f.log, hops: f.hops };
      if (f.ok) r.log.push({ dev: o.keep.from, kind: 'ok', text: `故障之前建立的連線（${o.keep.ip}:${o.keep.port}）照常收送資料` });
    } else {
      r = runObjective(s2, o.test);
      for (const t of o.also || []) { if (!r.pass) break; r = runObjective(s2, t); } // also：同一次故障還要一起測的
    }
    r.log.unshift({ dev: (o.down || [])[0] || (o.cut || [[]])[0][0], kind: 'info', text: `故障演練：${what.join('、')}${took ? `；${fmtDur(took)}後網路重新收斂，再進行測試` : ''}` });
    if (!r.pass && r.reason) r.reason = `故障演練（${what.join('、')}）：${r.reason}`;
    return r;
  }
  if (o.type === 'rdma') {
    // 訓練工作的 RDMA 流量：每一條（或 only 指定的那幾條）都要跑到理想速率的 ratio 以上
    const flows = o.flows || state.rdma || [];
    const run = roceRun(state, flows, (from, spec) => transact(state, from, spec), { storm: o.storm || [] });
    const ratio = o.ratio ?? 0.95, dead = new Set((o.storm || []).map((x) => x.split(':')[0]));
    const want = run.flows.filter((f) => (o.only ? o.only.includes(f.id) : !dead.has(f.from) && !dead.has(f.to)));
    const need = (f) => f.min ?? o.min ?? f.ideal * ratio;
    const bad = want.find((f) => !f.ok) || want.find((f) => f.gbps + 1e-6 < need(f));
    const log = [];
    if ((o.storm || []).length) log.push({ dev: o.storm[0].split(':')[0], kind: 'info', text: `故障演練：${o.storm.map((x) => { const [d, n] = x.split(':'); return `${state.devices[d].name} 的 ${n} 故障，一直送 PFC pause`; }).join('、')}` });
    for (const f of run.flows) log.push({ dev: f.ok && f.gbps + 1e-6 >= need(f) ? f.from : f.failDev || f.from, kind: !want.includes(f) ? 'info' : f.ok && f.gbps + 1e-6 >= need(f) ? 'ok' : 'drop', text: flowLine(state, f) + (f.why && want.includes(f) && !(f.ok && f.gbps + 1e-6 >= need(f)) ? '。' + f.why : '') });
    const name = (f) => f.label || `${state.devices[f.from].name} → ${state.devices[f.to].name}`;
    const reason = !bad ? '' : !bad.ok ? `「${name(bad)}」不通：${bad.why}` : `「${name(bad)}」只有 ${Math.round(bad.gbps * 10) / 10} Gbps（要 ${Math.round(need(bad) * 10) / 10} Gbps 以上）：${bad.why || bad.share || '分到的頻寬不夠'}`;
    return { pass: !bad, ok: !bad, reason, failDev: bad ? bad.failDev || bad.from : null, log, hops: [], rdma: run };
  }
  const from = state.devices[o.from];
  const log = [], hops = [];
  const expect = o.expect ?? true;
  const what = o.attack ? `攻擊流量（${o.attack}）` : o.type === 'tcp' ? `TCP ${o.port} 的連線` : o.type === 'udp' ? `UDP ${o.port}` : o.type === 'ping' ? 'ping ' : '連線';
  const finish = (ok, reason, failDev) => ({ pass: ok === expect, ok, reason: ok && !expect ? `${what}成功了，但這應該要被擋下` : reason, failDev, log, hops });
  let dst;
  if (o.name) {
    const r = resolveName(state, o.from, o.name, 0, o.type === 'https' || o.type === 'http' ? { browser: true } : {});
    log.push(...r.log); hops.push(...r.hops);
    if (!r.ok) return finish(false, r.reason, r.failDev);
    dst = r.ip;
  } else if (o.ip) {
    dst = parseIp(o.ip);
  } else {
    const t = state.devices[o.to];
    const i = o.toIface ? t.ifaces.find((x) => x.id === o.toIface) : primaryIface(t);
    if (!i || i.rt.ip == null) {
      const why = state.rt.off[t.id] ? '它沒有電' : t.ifaces.map((x) => x.rt.note).find(Boolean);
      const reason = `${t.name} 還沒有 IP 位址${why ? '（' + why + '）' : ''}`;
      log.push({ dev: t.id, kind: 'drop', text: reason });
      return finish(false, reason, t.id);
    }
    dst = i.rt.ip;
  }
  const srcIp = o.srcIp ? parseIp(o.srcIp) : from.kind === 'internet' ? parseIp(from.inet.client) : undefined;
  const proto = o.type === 'ping' ? 'icmp' : o.type === 'speed' || o.type === 'https' || o.type === 'http' ? 'tcp' : o.type;
  const r = transact(state, o.from, { proto, dst, dport: o.type === 'speed' ? o.port ?? 5201 : o.type === 'http' ? o.port ?? 80 : o.port ?? 443, srcIp, ...(o.size ? { size: proto === 'icmp' ? +o.size + 28 : o.size } : {}), ...(o.df ? { df: true } : {}), ...(o.bulk != null ? { bulk: o.bulk } : o.type === 'speed' ? { bulk: 'up' } : {}), ...(o.name ? { host: o.name } : {}), ...(o.attack ? { attack: o.attack } : {}), obj: true });
  log.push(...r.log); hops.push(...r.hops);
  if (r.ok && o.type === 'speed') {
    // 傳輸速率測試（iperf3）：連得上之後，看路徑上最慢的那一段
    const t = throughput(state, r.hops, r.mss, o.bulk === 'down', r.utm), min = o.min || 0, pass = t.mbps >= min;
    log.push({ dev: pass ? o.from : t.dev || o.from, kind: pass ? 'ok' : 'drop', text: `iperf3：${t.mbps} Mbps${t.retr ? `，重傳 ${t.retr} 次` : ''}。最慢的一段是 ${t.where}${r.mss ? `（MSS ${r.mss}）` : ''}` });
    if (!pass) return { pass: false, ok: true, reason: `只跑得到 ${t.mbps} Mbps（目標 ${min} Mbps 以上）。最慢的一段：${t.where}`, failDev: t.dev || o.from, log, hops, speed: t };
    return { pass: true, ok: true, reason: '', failDev: null, log, hops, speed: t };
  }
  // DNS 過濾把答案換成封鎖頁面：連線會成功，可是看到的是「Web Page Blocked」，不是要去的那個網站
  if (r.ok && o.name && isBlockIp(dst) && proto === 'tcp') {
    const why = `${o.name} 查到的是封鎖頁面的位址 ${fmtIp(dst)}（FortiGate 的 DNS 過濾把答案換掉了）：打開看到的是${o.type === 'https' || o.port === 443 ? '憑證警告和' : ''}「Web Page Blocked」，到不了真正的網站`;
    log.push({ dev: o.from, kind: 'drop', text: why });
    return finish(false, why, o.from);
  }
  if (r.ok && o.type === 'https') {
    // HTTPS：TCP 連得上之後還要 TLS 交握，用戶端用自己的信任清單與時鐘驗證憑證
    // strict：用戶端不會自己去下載缺少的中繼憑證（API 用戶端、Java）；沒寫就看作業系統
    const t = tlsCheck(state, from, state.devices[r.responder], o.host || o.name || fmtIp(dst), r.deep && state.devices[r.deep.dev], o.strict ? { aia: false } : {});
    if (!t.ok) {
      log.push({ dev: o.from, kind: 'drop', text: `TLS 交握失敗：${t.msg}（${t.why}）` });
      return finish(false, `憑證錯誤：${t.why}`, o.from);
    }
    log.push({ dev: o.from, kind: 'ok', text: `TLS 交握成功：憑證是「${t.cert.issuer}」簽給 ${(t.cert.san || [t.cert.cn]).join('、')} 的` });
  }
  if (r.ok && (o.type === 'https' || o.type === 'http')) {
    // 網站的狀態碼：連線通了，應用程式也可能是壞的（500、503）
    const srv = state.devices[r.responder], s = httpStatus(srv);
    if (s.code >= 400) {
      log.push({ dev: r.responder, kind: 'drop', text: `${srv.name} 回應 ${s.line}` });
      return finish(false, `${srv.name} 回應 ${s.line}：連線是通的，但網站（應用程式）壞了`, r.responder);
    }
    log.push({ dev: o.from, kind: 'ok', text: `收到 ${s.line}（${srv.name}）` });
  }
  // exact：連到的一定要是 o.to 那一台（同一個位址可能有另一台，例如兩家公司重疊的網段混在一起）
  if (r.ok && o.exact && o.to && r.responder && r.responder !== o.to) {
    const got = state.devices[r.responder], want = state.devices[o.to];
    const own = o.ip && got && got.kind !== 'host' && got.ifaces.some((i) => i.rt.ip === dst);
    const reason = own ? `連線是通的，但回答的是 ${got.name} 自己（${fmtIp(dst)} 是它的位址，它的管理網頁也在 TCP ${o.port}），不是 ${want.name}：還沒有把這個埠轉給 ${want.name}`
      : `連線是通的，但連到的是 ${got ? got.name : r.responder}（同一個位址 ${fmtIp(dst)} 的另一台設備），不是 ${want.name}`;
    log.push({ dev: r.responder, kind: 'drop', text: reason });
    return { pass: false, ok: true, reason, failDev: r.responder, log, hops };
  }
  if (r.ok && (o.via || o.avoid)) {
    const seen = new Set();
    for (const h of r.hops) if (!h.reply && !h.wave) { seen.add(h.from); seen.add(h.to); }
    // via：一定要經過這台；avoid：不能經過這台（例如流量不該繞經實驗室的交換器）
    const reason = o.via && !seen.has(o.via) ? `連線是通的，但封包沒有經過 ${state.devices[o.via].name}`
      : o.avoid && seen.has(o.avoid) ? `連線是通的，但封包繞經了 ${state.devices[o.avoid].name}` : '';
    if (reason) {
      log.push({ dev: o.from, kind: 'drop', text: reason });
      return { pass: false, ok: true, reason, failDev: o.avoid && seen.has(o.avoid) ? o.avoid : o.from, log, hops };
    }
  }
  // 封包其實到了對方，只是沒有連成：不算擋住
  const leak = !r.ok && !expect && leaked(state, o, r);
  if (leak) { log.push({ dev: r.failDev, kind: 'drop', text: leak }); return { pass: false, ok: false, reason: leak, failDev: r.failDev, log, hops }; }
  return finish(r.ok, r.reason, r.failDev);
}
/**
 * 「應該連不到」要的是封包在路上被擋下。封包其實到了對方、只是那個埠沒有程式在聽，或回應回不來：不算擋住（回傳原因）。
 * refuse：這個目標要的就是「對方不提供這個服務」（例如資料庫只聽 127.0.0.1）；網路設備關掉自己的管理服務也算
 */
function leaked(state, o, r) {
  if (o.refuse || !(r.closed || r.phase === 'reply')) return '';
  const got = state.devices[r.closed ? r.failDev : r.responder || o.to] || null;
  if (r.closed && got && got.kind !== 'host') return '';
  return `封包沒有被擋下，已經到了${got ? ' ' + got.name : '對方那裡'}：${r.closed ? '只是那個埠沒有程式在聽' : '只是回應回不來'}（${r.reason}）`;
}
export function evaluate(state, objectives) {
  return objectives.map((o) => runObjective(state, o));
}
