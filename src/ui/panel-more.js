// 設定頁面（續）：RADIUS / 802.1X、靜態 NAT、IPv6、本機帳號與 SNMP
import { h, button } from './dom.js';
import { sessionLog, clearSessionLog, arpRows, sessionRows, clearSessions, fmtDur } from '../engine/sim.js';
import { ndRows } from '../engine/ndp.js';
import { syslogRows, clearSyslog, SIM_EPOCH, logRows } from '../engine/ops.js';
import { inp, sel, toggle, field, note, kv, del, cardHead, grid2, bind, isIp } from './form.js';
import { fmtIp, parseIp } from '../engine/ip.js';
import { CORP_CA, fmtDate, certDaysLeft, issueCert } from '../engine/web.js';
import { deviceTime } from '../engine/ops.js';
import { sendMail } from '../engine/mail.js';

// ───────────────────────── RADIUS / 802.1X ─────────────────────────

/** 驗證者（交換器、基地台）這一端：要去問哪一台 RADIUS 伺服器 */
export function radiusClientCard(ctx) {
  const { dev } = ctx;
  const r = (dev.radius ||= { ip: '', secret: '' });
  return h('div', { class: 'card' }, cardHead('RADIUS 伺服器（802.1X 驗證）'),
    grid2(
      field('伺服器 IP', inp(ctx, ...bind(r, 'ip'), { ph: '例如 192.168.10.5', check: isIp })),
      field('共用密鑰', inp(ctx, ...bind(r, 'secret'), { ph: '要和伺服器上的設定一致' }))),
    ctx.live(() => {
      const i = dev.ifaces.find((x) => x.rt && x.rt.ip != null);
      return i ? note('muted', `這台設備會用自己的 IP ${fmtIp(i.rt.ip)} 向 RADIUS 伺服器查詢使用者的帳密。`)
        : note('warn', '這台設備自己還沒有 IP，連不到 RADIUS 伺服器。');
    }));
}

/** RADIUS 伺服器（主機）上的帳號資料庫 */
export function radiusServerTab(ctx, body) {
  const { dev } = ctx;
  const r = dev.radiusServer;
  body.append(h('p', { class: 'tip', text: '交換器與基地台（驗證者）會把使用者輸入的帳密送到這裡查核。兩邊必須設定同一組共用密鑰，RADIUS 才會接受對方的請求。' }));
  const card = h('div', { class: 'card' }, cardHead('RADIUS 服務 · UDP 1812'),
    field('共用密鑰 (shared secret)', inp(ctx, ...bind(r, 'secret'), { ph: '例如 Radius#Key2026' })),
    h('div', { class: 'thead c-user' }, h('span', { text: '帳號' }), h('span', { text: '密碼' }), h('span')));
  r.users.forEach((u, n) => card.append(h('div', { class: 'trow c-user' },
    inp(ctx, ...bind(u, 'user'), { ph: '帳號', mono: false }), inp(ctx, ...bind(u, 'pass'), { ph: '密碼' }),
    del(() => { r.users.splice(n, 1); ctx.commit(true); }))));
  card.append(h('div', { class: 'addrow' }, button('新增帳號', { ic: 'plus', small: true, onclick: () => { r.users.push({ user: '', pass: '' }); ctx.commit(true); } })),
    ctx.live(() => (!r.secret ? note('warn', '還沒有設定共用密鑰。') : !r.users.some((u) => u.user) ? note('muted', '還沒有任何帳號。') : note('ok', `共 ${r.users.filter((u) => u.user).length} 個帳號可以登入。`))));
  body.append(card);
  // 伺服器憑證：PEAP 與 EAP-TLS 的用戶端都會先檢查它（簽發者要在信任清單裡、而且在有效期間內）
  const cc = h('div', { class: 'card' }, cardHead('伺服器憑證與 EAP-TLS'));
  cc.append(ctx.live(() => {
    const c = r.cert;
    if (!c) return note('muted', '這台 RADIUS 伺服器沒有特別設定憑證（當作已經裝好一張用戶端都信任的憑證）。');
    const left = certDaysLeft(ctx.state, c), ago = Math.floor((SIM_EPOCH + (ctx.state.clock || 0) * 1000 - c.to) / 86400000);
    return h('div', null, kv('名稱 (CN)', c.cn), kv('簽發者', c.issuer), kv('有效期間', `${fmtDate(c.from)} ～ ${fmtDate(c.to)}`),
      left < 0 ? note('bad', `已經過期 ${Math.max(1, ago)} 天：用戶端（PEAP 與 EAP-TLS）會拒絕這台伺服器，全部登入失敗。`) : left < 30 ? note('warn', `再 ${left} 天到期。`) : note('ok', `還有 ${left} 天到期。`));
  }));
  cc.append(h('div', { class: 'addrow' }, button('向公司的 CA 重新申請伺服器憑證', { ic: 'shield', small: true, onclick: () => {
    const cn = (r.cert && r.cert.cn) || `${dev.name}.corp.local`;
    r.cert = issueCert(ctx.state, { cn, issuer: CORP_CA, days: 730 });
    ctx.commit(true);
  } })),
    toggle(ctx, () => r.tls !== false, (v) => { if (v) delete r.tls; else r.tls = false; }, '接受 EAP-TLS（用戶端用憑證登入）'),
    note('muted', `EAP-TLS 只接受「${(r.trust || [CORP_CA]).join('、')}」簽發、而且還在有效期間內的用戶端憑證（用這台伺服器自己的時鐘判斷）。`));
  body.append(cc);
}

/** 終端設備的 802.1X 用戶端 (supplicant) */
export function hostDot1x(ctx) {
  const d = ctx.dev.dot1x, dev = ctx.dev;
  const method = field('驗證方式', sel(ctx, () => d.method || 'peap', (v) => { if (v === 'peap') delete d.method; else d.method = v; }, [['peap', 'PEAP（帳號密碼）'], ['tls', 'EAP-TLS（電腦憑證）']], { rerender: true }));
  if (d.method === 'tls') {
    return h('div', { class: 'sub' }, h('span', { class: 'f-label', text: '有線網路的 802.1X 登入' }), method, ctx.live(() => {
      const c = d.cert;
      if (!c) return note('warn', '這台電腦沒有用戶端憑證：加入網域的電腦會自動向公司的 CA 申請，沒有加入的就沒有。');
      const now = deviceTime(ctx.state, dev).ms;
      return h('div', null, kv('憑證', `${c.cn}（${c.issuer} 簽發）`), kv('有效期間', `${fmtDate(c.from)} ～ ${fmtDate(c.to)}`),
        now < c.from || now > c.to ? note('warn', `用這台電腦自己的時鐘（${fmtDate(now)}）看，憑證不在有效期間內。`) : null);
    }));
  }
  return h('div', { class: 'sub' }, h('span', { class: 'f-label', text: '有線網路的 802.1X 登入' }), method,
    grid2(
      field('帳號', inp(ctx, ...bind(d, 'user'), { ph: '個人帳號', mono: false })),
      field('密碼', inp(ctx, ...bind(d, 'pass'), { ph: '密碼' }))));
}

// ───────────────────────── 靜態 NAT ─────────────────────────

export function staticNatCard(ctx) {
  const { dev } = ctx;
  const list = dev.staticNat;
  const card = h('div', { class: 'card' }, cardHead('靜態 NAT（一對一）'));
  if (!list.length) card.append(note('muted', '沒有任何對應。靜態 NAT 會把一個公用 IP 完整地對應到一台內部主機。'));
  else card.append(h('div', { class: 'thead c-nat' }, h('span', { text: '公用 IP' }), h('span'), h('span', { text: '內部 IP' }), h('span')));
  list.forEach((n, k) => card.append(h('div', { class: 'trow c-nat' },
    inp(ctx, ...bind(n, 'pub'), { ph: '203.0.113.11', check: isIp }), h('span', { class: 'muted', text: '↔' }),
    inp(ctx, ...bind(n, 'priv'), { ph: '192.168.10.11', check: isIp }),
    del(() => { list.splice(k, 1); ctx.commit(true); }))));
  card.append(h('div', { class: 'addrow' }, button('新增對應', { ic: 'plus', small: true, onclick: () => { list.push({ pub: '', priv: '' }); ctx.commit(true); } })),
    ctx.live(() => {
      const bad = list.find((n) => isIp(n.pub || '') && !dev.ifaces.some((i) => i.rt && i.rt.vips.length && i.rt.vips.some((v) => fmtIp(v) === n.pub.trim())));
      if (bad) return note('warn', `${bad.pub} 不在任何介面的網段內，ISP 的封包送不到這台路由器。`);
      return list.some((n) => n.pub && n.priv) && !dev.ifaces.some((i) => i.nat || i.natOut) ? note('warn', '沒有任何介面設成 NAT 的外部 (ip nat outside)：靜態 NAT 只轉換從外部介面進來的封包，現在不會生效。') : null;
    }));
  return card;
}

/** NAT 位址池（CLI 設定）：範圍、哪一條規則在用、借出去幾個，overload 開關 */
export function natPoolCard(ctx) {
  const { dev, state } = ctx;
  const rules = dev.natPoolRules || [], pools = dev.natPools || {};
  if (!rules.length && !Object.keys(pools).length) return null;
  const card = h('div', { class: 'card' }, cardHead('NAT 位址池'));
  for (const [name, p] of Object.entries(pools)) {
    const tot = (parseIp(p.end) >>> 0) - (parseIp(p.start) >>> 0) + 1;
    const used = Object.keys((((state.dyn || {}).natPool || {})[dev.id] || {})[name] || {}).length;
    card.append(h('div', { class: 'trow' }, h('b', { class: 'mono', text: name }), h('span', { class: 'mono', text: `${p.start} – ${p.end}（${tot} 個）` }),
      h('span', { class: used >= tot ? 'bad' : 'muted', text: `借出 ${used} / ${tot}` })));
  }
  for (const r of rules) {
    card.append(h('div', { class: 'sub' }, h('span', { class: 'mono', text: `ip nat inside source list ${r.acl} pool ${r.pool}${r.overload ? ' overload' : ''}` }),
      toggle(ctx, () => !!r.overload, (v) => { if (v) r.overload = true; else delete r.overload; }, 'overload（PAT：大家共用位址池的第一個位址）', { rerender: true }),
      !pools[r.pool] ? note('warn', `位址池 ${r.pool} 不存在：符合 ACL ${r.acl} 的封包不會被轉換`) : null,
      !r.overload ? note('muted', '沒有 overload 是一對一的動態 NAT：一台主機佔一個公用位址，閒置 24 小時才還回去，位址借光了晚到的人就上不了網。') : null));
  }
  card.append(note('muted', '位址池在 CLI 設定：ip nat pool <名稱> <起> <迄> netmask <遮罩>；show ip nat statistics 看借出狀況。'));
  return card;
}

// ───────────────────────── IPv6 ─────────────────────────

// 介面、路由、DHCPv6 位址池、IPv6 ACL 的頁面在 panel-v6.js
export { hostV6, routerV6, v6Routes, dhcp6PoolsCard, acl6Cards } from './panel-v6.js';

// ───────────────────────── 本機帳號與 SNMP ─────────────────────────

export const weakPass = (p) => p === 'admin' || p.length < 12 || !/[a-z]/.test(p) || !/[A-Z]/.test(p) || !/\d/.test(p);

export function accountCard(ctx) {
  const m = ctx.dev.mgmt;
  return h('div', { class: 'card' }, cardHead('本機管理帳號'),
    grid2(
      field('帳號', inp(ctx, () => m.user ?? 'admin', (v) => { m.user = v; }, { mono: false })),
      field('密碼', inp(ctx, () => m.pass ?? 'admin', (v) => { m.pass = v; }))),
    ctx.live(() => {
      const p = m.pass ?? 'admin';
      if (p === 'admin') return note('warn', '還在使用出廠預設密碼。預設帳密是公開資訊，攻擊者第一個就會試。');
      if (weakPass(p)) return note('warn', '密碼太弱：至少要 12 個字元，並同時包含大寫、小寫字母與數字。');
      return note('ok', '密碼的長度與複雜度足夠。');
    }));
}

export function snmpFields(ctx) {
  const m = ctx.dev.mgmt;
  const ver = m.snmp || 'off';
  return [
    grid2(
      field('SNMP', sel(ctx, () => ver, (v) => { m.snmp = v; }, [['v2c', 'v2c（Community 明文）'], ['v3', 'v3（驗證加上加密）'], ['off', '關閉']], { rerender: true })),
      ver === 'v2c' && field('Community', inp(ctx, () => m.community ?? 'public', (v) => { m.community = v; }))),
    ver === 'v2c' && note('warn', 'SNMP v1 / v2c 的 Community 字串在網路上是明文，而且 public 是人人都知道的預設值。'),
  ];
}

// ───────────────────────── 連線紀錄、NAT 轉換、ARP 快取 ─────────────────────────

const svcOf = (e) => (e.proto === 'icmp' ? 'ICMP' : `${e.proto.toUpperCase()} ${e.dport}`);
const LOG_TAG = { allow: ['ok', '放行'], deny: ['bad', '拒絕'], snat: ['nat', 'NAT'], dnat: ['nat', '轉發'] };

function historyRows(ctx) {
  const log = sessionLog(ctx.dev);
  if (!log.length) return [note('muted', '還沒有任何紀錄。執行測試或從終端機 ping 之後，經過這台設備的連線會列在這裡。')];
  return log.map((e) => {
    const [cls, tag] = LOG_TAG[e.act];
    const main = e.act === 'snat' ? `${fmtIp(e.src)} ⇒ ${fmtIp(e.nsrc)}`
      : e.act === 'dnat' ? `${fmtIp(e.dst)}:${e.dport} ⇒ ${fmtIp(e.ndst)}:${e.ndport}`
        : `${fmtIp(e.src)} → ${fmtIp(e.dst)}`;
    const sub = e.act === 'snat' ? `來源位址轉換 · 目的 ${fmtIp(e.dst)} · ${svcOf(e)}`
      : e.act === 'dnat' ? `目的位址轉換 · 來自 ${fmtIp(e.src)} · ${e.proto.toUpperCase()}`
        : `${svcOf(e)} · ${e.inIf} → ${e.outIf} · ${e.rule ? '政策 #' + e.rule : e.act === 'deny' ? '沒有符合的政策（隱含拒絕）' : '內建規則'}`;
    return h('div', { class: 'srow ' + cls }, h('span', { class: 'tag', text: tag }), h('b', { class: 'mono', text: main }), h('span', { class: 'mono muted', text: sub }));
  });
}

export function sessionCard(ctx, title = '連線紀錄與 NAT 轉換') {
  return h('div', { class: 'card' },
    cardHead(title, button('清除', { small: true, onclick: () => { clearSessionLog(ctx.dev); ctx.app.refreshLive(); } })),
    ctx.live(() => historyRows(ctx)));
}

const ST_NAME = { syn: '交握中', est: '已建立', fin: '關閉中' };

/** 目前還留在表裡的連線：每一筆都在倒數，閒置太久就會被移除 */
export function sessionTableCard(ctx, title = '連線表（NAT 轉換）') {
  const { dev, state } = ctx;
  return h('div', { class: 'card' },
    cardHead(title, button('清除', { small: true, onclick: () => { clearSessions(state, dev); ctx.app.refreshLive(); } })),
    ctx.live(() => {
      const rows = sessionRows(state, dev);
      if (!rows.length) return note('muted', '目前沒有任何連線。經過這台設備的連線會記在這裡，閒置太久就會被移除：ICMP 大約一分鐘、UDP 幾分鐘、TCP 關閉之後一兩分鐘。');
      return rows.slice(0, 30).map((e) => {
        const snat = e.nSrc !== e.src, dnat = e.nDst !== e.dst;
        const sub = [e.proto === 'tcp' ? ST_NAME[e.st] || '' : '', snat && `來源換成 ${fmtIp(e.nSrc)}`, dnat && `目的換成 ${fmtIp(e.nDst)}:${e.nDport}`,
          e.rule ? `政策 #${e.rule}` : '', `剩 ${fmtDur(e.left)}`].filter(Boolean).join(' · ');
        return h('div', { class: 'srow nat' }, h('span', { class: 'tag', text: e.proto.toUpperCase() }),
          h('b', { class: 'mono', text: `${fmtIp(e.src)}${e.proto === 'icmp' ? '' : ':' + e.sport} → ${fmtIp(e.dst)}${e.proto === 'icmp' ? '' : ':' + e.dport}` }),
          h('span', { class: 'mono muted', text: sub }));
      });
    }));
}

export function logTab(ctx, body) {
  body.append(
    h('p', { class: 'tip', text: '防火牆會記下每一條經過它的新連線：被哪一條政策放行或拒絕、有沒有做位址轉換。排查問題時先來這裡看：封包有沒有到、是被誰處理的。' }),
    sessionTableCard(ctx, '目前的連線 (session table)'),
    sessionCard(ctx, '流量紀錄（最新的在上面）'));
  const an = anomalyCard(ctx); // 沒有 DoS 政策也沒有紀錄時是 null（原生的 append 會把 null 印成文字）
  if (an) body.append(an);
}

/** DoS 政策的異常紀錄（subtype="anomaly"）：有設 DoS 政策、或已經有紀錄的時候才出現 */
function anomalyCard(ctx) {
  const { dev, state } = ctx;
  const rows = () => logRows(state, dev).filter((r) => /subtype="anomaly"/.test(r.line)).slice(-8).reverse();
  if (!(dev.dos || []).length && !rows().length) return null;
  return h('div', { class: 'card anomaly-log' }, cardHead('異常紀錄（DoS 政策，最新的在上面）'), ctx.live(() => {
    const r = rows();
    if (!r.length) return note('muted', '還沒有任何異常紀錄。流量超過 DoS 政策的門檻才會記一筆：action="detected" 是只記錄，clear_session 是已經丟掉。');
    return r.map((x) => h('div', { class: 'logline mono', text: x.line }));
  }));
}

// ───────────────────────── Syslog 伺服器 ─────────────────────────

const SEV_NAME = ['緊急', '警報', '嚴重', '錯誤', '警告', '注意', '資訊', '除錯'];
const two = (n) => String(n).padStart(2, '0');

/** 收集各設備送來的紀錄（UDP 514）。時間是伺服器收到的時間，不是設備自己寫的時間 */
export function syslogTab(ctx, body) {
  const { dev, state } = ctx;
  body.append(h('p', { class: 'tip', text: '各設備把自己的紀錄送到這裡集中保存，設備重開機之後紀錄也還在。左邊的時間是這台伺服器收到的時間；訊息裡的時間是設備自己寫的 — 設備沒有對時的話，兩邊會對不起來。' }));
  body.append(h('div', { class: 'card' },
    cardHead('收到的訊息 · UDP 514', button('清除', { small: true, onclick: () => { clearSyslog(state, dev); ctx.app.refreshLive(); } })),
    ctx.live(() => {
      const rows = syslogRows(state, dev);
      if (!rows.length) return note('muted', '還沒有收到任何訊息。設備要把 Syslog 伺服器指向這台主機的 IP，而且兩邊要連得通；之後介面上線、斷線等事件就會出現在這裡。');
      return h('div', { class: 'logbox tall' }, rows.slice(-80).reverse().map((r) => {
        const x = new Date(SIM_EPOCH + r.t * 1000 + 8 * 3600000);
        const from = state.devices[r.dev];
        return h('div', { class: 'll s' + r.sev },
          h('span', { class: 'lt', text: `${two(x.getUTCHours())}:${two(x.getUTCMinutes())}:${two(x.getUTCSeconds())}  ${r.ip}${from ? ` (${from.name})` : ''}  ${SEV_NAME[r.sev] || ''}` }),
          h('span', { text: r.line.replace(/^<\d+>(\d+: )?/, '') }));
      }));
    })));
}

export function arpCard(ctx) {
  return h('div', { class: 'card' }, cardHead('ARP 快取'), ctx.live(() => {
    const rows = arpRows(ctx.state, ctx.dev);
    if (!rows.length) return note('muted', 'ARP 快取是空的 — 要送出封包時才會廣播詢問下一站的 MAC 位址。');
    return rows.map((r) => h('div', { class: 'line' }, h('b', { class: 'mono', text: fmtIp(r.ip) }), h('span', { class: 'mono muted', text: `${r.mac} · ${r.age} 秒前` })));
  }));
}

/** IPv6 的鄰居快取（NDP）：相當於 IPv4 的 ARP 快取，但每一筆有狀態 */
const ND_TEXT = { REACH: 'REACHABLE', STALE: 'STALE', DELAY: 'DELAY', PROBE: 'PROBE', INCMP: '沒有回應' };
export function ndCard(ctx) {
  if (!ctx.state.v6 || !ctx.dev.ifaces.some((i) => i.rt && i.rt.v6 && i.rt.v6.ll != null)) return null;
  return h('div', { class: 'card' }, cardHead('IPv6 鄰居快取 (NDP)'), ctx.live(() => {
    const rows = ndRows(ctx.state, ctx.dev);
    if (!rows.length) return note('muted', 'IPv6 沒有 ARP：要送封包給同一個網段的位址時，用 Neighbor Solicitation 問它的 MAC，問到的記在這裡。');
    return [...rows.map((r) => h('div', { class: 'line nd-line' }, h('b', { class: 'mono', text: r.key }),
      h('span', { class: 'mono muted', text: `${r.mac || '—'}${r.router ? ' · 路由器' : ''} · ${ND_TEXT[r.state]}` }))),
    note('muted', 'REACHABLE：30 秒內確認過對方還在。STALE：沒再確認，項目還在、照樣能用；一用到就變 DELAY，5 秒後用單點傳送的 NS 再問一次。')];
  }));
}

// ───────────────────────── TACACS+（設備管理的 AAA 伺服器） ─────────────────────────

/** 模擬時間 → 台灣時間的 時:分:秒（two 在上面 Syslog 的區段） */
const hhmmss = (t) => { const x = new Date(SIM_EPOCH + t * 1000 + 8 * 3600 * 1000); return `${two(x.getUTCHours())}:${two(x.getUTCMinutes())}:${two(x.getUTCSeconds())}`; };

export function tacacsServerTab(ctx, body) {
  const { dev } = ctx, t = dev.tacacsServer;
  t.users ||= []; t.clients ||= [];
  body.append(h('p', { class: 'tip', text: '集中管理網路設備的管理員（像 Cisco ISE 的 Device Administration）：設備把登入、每一行指令能不能執行（授權）、打了什麼（記錄）都送到這裡。TACACS+ 走 TCP 49，整個封包都加密，而且認證、授權、記錄是分開的。' }));
  const card = h('div', { class: 'card' }, cardHead('TACACS+ 服務 · TCP 49'),
    field('共用密鑰 (shared secret)', inp(ctx, ...bind(t, 'key'), { ph: '例如 Tac@csKey2026' })),
    field('網路設備（只回應這些來源 IP，空白表示全部）', inp(ctx, () => t.clients.join(', '), (v) => { t.clients = v.split(/[,\s]+/).filter(Boolean); }, { ph: '例如 10.1.99.1, 10.1.99.11', check: (v) => v.split(/[,\s]+/).filter(Boolean).every(isIp) }),
      '設備送 TACACS+ 用的來源位址要在這裡登記；沒有登記的設備，伺服器直接不理（設備那邊會等到逾時）'));
  body.append(card);
  const uc = h('div', { class: 'card' }, cardHead('管理員帳號'),
    h('div', { class: 'thead c-tac' }, h('span', { text: '帳號' }), h('span', { text: '密碼' }), h('span', { text: '權限' }), h('span', { text: '可以用的指令' }), h('span')));
  t.users.forEach((u, n) => uc.append(h('div', { class: 'trow c-tac' },
    inp(ctx, ...bind(u, 'user'), { ph: '帳號', mono: false }), inp(ctx, ...bind(u, 'pass'), { ph: '密碼' }),
    sel(ctx, () => String(u.priv || 1), (v) => { u.priv = +v; }, [['15', '15（特權）'], ['1', '1（使用者）']]),
    sel(ctx, () => u.cmds || 'all', (v) => { u.cmds = v; }, [['all', '全部指令'], ['show', '只能 show']]),
    del(() => { t.users.splice(n, 1); ctx.commit(true); }))));
  uc.append(h('div', { class: 'addrow' }, button('新增帳號', { ic: 'plus', small: true, onclick: () => { t.users.push({ user: '', pass: '', priv: 1, cmds: 'show' }); ctx.commit(true); } })),
    note('muted', '權限要搭配設備上的 aaa authorization exec 才會生效（沒有設定的話，登入之後一律是 1 級）；「只能 show」要搭配 aaa authorization commands 15。'));
  body.append(uc);
  const lc = h('div', { class: 'card' }, cardHead('指令記錄 (accounting)'));
  lc.append(ctx.live(() => {
    const log = (t.log || []).slice(-40).reverse();
    if (!log.length) return note('muted', '還沒有記錄。設備要設定 aaa accounting commands 15 default start-stop group tacacs+，管理員打的 15 級指令才會送到這裡。');
    return h('div', { class: 'tac-log mono' }, log.map((e) => h('div', { class: 'tac-row' },
      h('span', { class: 'muted', text: hhmmss(e.t) }), h('span', { text: e.dev }), h('b', { text: e.user }), h('span', { class: 'muted', text: `${e.line || ''} ${e.ip || ''}` }), h('span', { class: 'tac-cmd', text: e.cmd }))));
  }));
  body.append(lc);
}

/** Active Directory（網域控制站）：帳號、群組、停用；LDAP (TCP 389 / LDAPS 636) 給防火牆等設備查詢 */
export function adTab(ctx, body) {
  const { dev } = ctx;
  const ad = dev.ad;
  body.append(h('p', { class: 'tip', text: `網域 ${ad.domain}（${ad.base}）。防火牆、VPN 用 LDAP 來查帳號：先用服務帳號登入 (bind)，再找使用者、檢查密碼與群組。帳號停用之後，所有用 AD 驗證的地方都會一起失效。` }));
  const card = h('div', { class: 'card' }, cardHead(`使用者（${ad.users.length}）`),
    h('div', { class: 'thead c-ad' }, h('span', { text: '登入名稱' }), h('span', { text: '密碼' }), h('span', { text: '群組（逗號分隔）' }), h('span', { text: '停用' }), h('span')));
  ad.users.forEach((u, n) => card.append(h('div', { class: 'trow c-ad' },
    inp(ctx, ...bind(u, 'user'), { ph: '例如 alice', mono: false }), inp(ctx, ...bind(u, 'pass'), { ph: '密碼' }),
    inp(ctx, () => (u.groups || []).join(', '), (v) => { u.groups = String(v).split(/[,，]\s*/).map((x) => x.trim()).filter(Boolean); }, { ph: '例如 VPN-Users', mono: false }),
    toggle(ctx, () => !!u.disabled, (v) => { u.disabled = v; }, ''),
    del(() => { ad.users.splice(n, 1); ctx.commit(true); }))));
  card.append(h('div', { class: 'addrow' }, button('新增使用者', { ic: 'plus', small: true, onclick: () => { ad.users.push({ user: '', pass: '', groups: [] }); ctx.commit(true); } })));
  card.append(toggle(ctx, () => !!ad.ldaps, (v) => { ad.ldaps = v; }, 'LDAPS（TCP 636）：伺服器有憑證，查詢的內容加密'));
  body.append(card);
}

/** 郵件伺服器：網域、信箱、寄不出去的佇列 */
export function mailServerTab(ctx, body) {
  const { dev } = ctx;
  const m = dev.mail;
  body.append(h('p', { class: 'tip', text: `網域 ${m.domain}。員工的電腦用 TCP 587 把信交給這台；寄到別的網域時，這台查收件人網域的 MX，再用 TCP 25 交給對方。外面寄進來的信，要能從網際網路連到這台的 TCP 25（MX 指向的公用位址）。` }));
  const card = h('div', { class: 'card' }, cardHead('信箱'));
  for (const u of m.users || []) {
    const box = (m.boxes || {})[u] || [];
    card.append(h('div', { class: 'line' }, h('b', { text: `${u}@${m.domain}` }), h('span', { class: 'muted', text: `${box.length} 封` })));
    // 最近收到的幾封：寄件者、主旨（FortiGate 的郵件過濾標記過的會看得出來）
    for (const x of box.slice(-4).reverse()) card.append(...[h('div', { class: 'line mail-item' + (x.tag ? ' tagged' : '') }, h('span', { class: 'mono', text: x.from || '' }), h('span', { text: x.subj || '（沒有主旨）' })), x.tag && note('warn', `被標記的原因：${x.tag}`)].filter(Boolean));
  }
  body.append(card);
  const q = h('div', { class: 'card' }, cardHead(`佇列（寄不出去的信：${(m.queue || []).length}）`));
  if (!(m.queue || []).length) q.append(note('muted', '佇列是空的：送得出去的信都已經交給對方了。'));
  for (const x of (m.queue || []).slice(-6).reverse()) q.append(h('div', { class: 'line' }, h('b', { text: x.to })), note('warn', x.why));
  if ((m.queue || []).length) q.append(h('div', { class: 'addrow' }, button('清除佇列', { ic: 'trash', small: true, onclick: () => { m.queue = []; ctx.commit(true); } })));
  body.append(q);
}

/** 員工電腦的寄件設定與測試信 */
export function mailClientTab(ctx, body) {
  const { dev, state } = ctx;
  const c = dev.mailClient;
  const card = h('div', { class: 'card' }, cardHead('郵件（寄件伺服器）'),
    field('電子郵件地址', inp(ctx, ...bind(c, 'addr'), { ph: 'amy@corp.com.tw', mono: false })),
    field('寄件伺服器 (SMTP)', inp(ctx, ...bind(c, 'server'), { ph: 'mail.corp.com.tw 或 IP' })),
    field('連接埠', inp(ctx, () => String(c.port || 587), (v) => { c.port = +v || 587; }, { ph: '587' })));
  let to = '', out = null;
  const res = h('div');
  card.append(h('div', { class: 'addrow' }, inp(ctx, () => to, (v) => { to = v; }, { ph: '收件人，例如 bob@partner.com', mono: false }),
    button('寄測試信', { ic: 'send', small: true, onclick: () => { out = sendMail(state, dev.id, to); ctx.app.showTrace(`${dev.name} 寄信給 ${to}`, out.log, out.hops, out); res.replaceChildren(note(out.ok ? 'ok' : 'warn', out.ok ? `已送達 ${to}` : out.why)); ctx.app.refreshLive(); } })), res);
  body.append(card);
}
