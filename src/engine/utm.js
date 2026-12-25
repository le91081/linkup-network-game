// FortiGate 的安全設定檔（NGFW）：FortiGuard 網頁過濾、SSL 檢查、應用程式控管、IPS
//
// 網頁過濾設定檔：d.wf = { 名稱: { block: [類別編號], comment } }
// 政策：p.utm（set utm-status enable）、p.wf（webfilter-profile）、p.ssl（ssl-ssh-profile：no-inspection / certificate-inspection / deep-inspection）
// - HTTP：看得到網址，依 FortiGuard 類別封鎖（回一頁 403 的封鎖頁面）
// - HTTPS：no-inspection 什麼都看不到；certificate-inspection 看 SNI / 憑證上的名稱就能依類別封鎖；
//   deep-inspection 解密整個連線，但 FortiGate 用自己的 CA (Fortinet_CA_SSL) 重新簽發憑證 → 電腦沒裝這張 CA 就跳憑證錯誤
// 網際網路上的主機用 inet.hosts[].cat 標示類別（沒有的算 Unrated）

import { fmtIp, netOf, parseCidr, parseIp, parseMask, fmtMask } from './ip.js';

/** 10.0.0.0/24 → 10.0.0.0 255.255.255.0（FortiOS 印網段的寫法） */
const cidrMask = (s) => { const c = parseCidr(s); return c ? `${fmtIp(c.net)} ${fmtMask(c.bits)}` : s; };
export const FG_CATS = {
  11: 'Gambling', 14: 'Pornography', 20: 'Games', 23: 'Web-based Email', 24: 'File Sharing and Storage', 25: 'Streaming Media and Download',
  26: 'Malicious Websites', 31: 'Finance and Banking', 36: 'News and Media', 37: 'Social Networking', 41: 'Search Engines and Portals', 42: 'Shopping',
  49: 'Business', 52: 'Information Technology', 59: 'Proxy Avoidance', 61: 'Phishing', 72: 'Peer-to-peer File Sharing', 86: 'Spam URLs', 0: 'Unrated',
};
export const CAT_ZH = {
  11: '線上博弈', 14: '色情', 20: '遊戲', 23: '網頁郵件', 24: '檔案分享與儲存', 25: '串流媒體與下載', 26: '惡意網站', 31: '金融', 36: '新聞', 37: '社群網路',
  41: '搜尋引擎與入口網站', 42: '購物', 49: '商業', 52: '資訊科技', 59: '代理伺服器規避', 61: '網路釣魚', 72: '點對點檔案分享', 86: '垃圾郵件網址', 0: '未分類',
};
export const SSL_PROFILES = ['no-inspection', 'certificate-inspection', 'deep-inspection'];
export const FG_SSL_CA = 'Fortinet_CA_SSL';
const KNOWN = { 'www.example.com': 52, 'example.com': 52, 'dns.google': 41 };
export const catName = (c) => `${FG_CATS[c] || 'Unrated'}（${CAT_ZH[c] || '未分類'}）`;

/** 網際網路上這個主機（名稱或 IP）的 FortiGuard 類別 */
export function rate(state, host, ip) {
  for (const d of Object.values(state.devices)) {
    if (d.kind !== 'internet') continue;
    const h = d.inet.hosts.find((x) => (host && (x.name === host || x.fqdn === host)) || (ip != null && ipOf(x.ip) === ip));
    if (h && h.cat != null) return +h.cat;
    if (host && KNOWN[host] != null) return KNOWN[host];
    if (h && KNOWN[h.name] != null) return KNOWN[h.name];
  }
  return 0;
}
const ipOf = (s) => { const p = String(s).split('.').map(Number); return p.length === 4 && p.every((x) => x >= 0 && x <= 255) ? ((p[0] << 24) | (p[1] << 16) | (p[2] << 8) | p[3]) >>> 0 : null; };
/** IP 對應回網際網路上的名稱（用憑證 / SNI 時要用到） */
function nameOf(state, ip) {
  for (const d of Object.values(state.devices)) {
    if (d.kind !== 'internet') continue;
    const n = Object.entries(d.inet.dns || {}).find(([, v]) => ipOf(v) === ip);
    if (n) return n[0];
    const h = d.inet.hosts.find((x) => ipOf(x.ip) === ip);
    if (h) return h.fqdn || h.name;
  }
  return null;
}

/**
 * 政策 #n（p）放行之後，安全設定檔要不要擋：回傳 { drop, note, deep, block }
 * pkt.host 是網址上的主機名稱（HTTP 的 Host、HTTPS 的 SNI）
 */
export function utmCheck(state, dev, p, n, pkt) {
  if (!p || !p.utm || pkt.reply || pkt.proto !== 'tcp' || pkt.ack) return {};
  const web = pkt.dport === 80 || pkt.dport === 443;
  if (!web) return {};
  const https = pkt.dport === 443, ssl = p.ssl || 'no-inspection';
  const deep = https && ssl === 'deep-inspection';
  if (!p.wf) return deep ? { deep: true } : {};
  const prof = (dev.wf || {})[p.wf];
  if (!prof) return {};
  if (https && ssl === 'no-inspection') return { note: `政策 #${n} 的 SSL 檢查是 no-inspection：HTTPS 是加密的，FortiGate 看不到網址，網頁過濾「${p.wf}」沒有作用（至少要 certificate-inspection）` };
  const host = pkt.host || nameOf(state, pkt.dst);
  const cat = rate(state, host, pkt.dst);
  if ((prof.block || []).map(Number).includes(cat)) {
    const what = host || `${pkt.dst >>> 24}.${(pkt.dst >>> 16) & 255}.${(pkt.dst >>> 8) & 255}.${pkt.dst & 255}`;
    const how = https ? (deep ? '（deep-inspection：解密後看到完整的網址）' : '（certificate-inspection：看 SNI / 憑證上的名稱）') : '';
    return { drop: `FortiGuard 網頁過濾：${what} 屬於「${catName(cat)}」，被政策 #${n} 的設定檔「${p.wf}」封鎖${how}`, block: { cat, host: what, http: !https }, deep };
  }
  return { deep, note: `FortiGuard 網頁過濾：${host || '這個網站'} 屬於「${catName(cat)}」，允許` };
}

/** deep-inspection：FortiGate 用自己的 CA 重新簽發的憑證 */
export const resignCert = (host, from, to) => ({ cn: host, san: [host], issuer: FG_SSL_CA, from, to, resigned: true });

// ── FortiOS 的 config webfilter profile（兩層的 config：ftgd-wf → filters，整段收下來再套用） ──
export function wfConfigLines(d) {
  const o = [];
  const all = Object.entries(d.wf || {});
  if (!all.length) return o;
  o.push('config webfilter profile');
  for (const [n, p] of all) {
    o.push(`    edit "${n}"`);
    if (p.comment) o.push(`        set comment "${p.comment}"`);
    o.push('        config ftgd-wf', '            config filters');
    (p.block || []).forEach((c, k) => o.push(`                edit ${k + 1}`, `                    set category ${c}`, '                    set action block', '                next'));
    o.push('            end', '        end', '    next');
  }
  o.push('end');
  return o;
}

const ENTRY404 = 'entry not found in datasource';
/** 依類別的清單（filters）：編號 → { cat, act }。設定檔裡只有「封鎖的類別」，編號照 show 印出來的順序 */
const blockRows = (block) => new Map((block || []).map((cat, k) => [String(k + 1), { cat, act: 'block' }]));
const rowsBlock = (rows) => [...new Set([...rows.values()].filter((r) => r.act === 'block' && r.cat != null).map((r) => r.cat))];
const putRow = (rows, f) => {
  if (f.cat == null) return;
  for (const [k, r] of rows) if (k !== f.k && r.cat === f.cat) rows.delete(k); // 同一個類別只有一筆
  rows.set(f.k, { cat: f.cat, act: f.act });
};
/** 套用 config webfilter profile 的內容（edit / delete / next；filters 裡的 category 與 action）。回傳錯誤訊息或 null */
export function applyWfCli(d, lines) {
  const wf = JSON.parse(JSON.stringify(d.wf || {}));
  let cur = null, filt = null, inFilters = false, rows = null;
  const tok = (l) => (l.match(/"[^"]*"|\S+/g) || []).map((x) => x.replace(/^"|"$/g, ''));
  for (const l of lines) {
    const t = tok(l), w = (t[0] || '').toLowerCase();
    if (w === 'edit' && !inFilters) { cur = (wf[t[1]] ||= { block: [] }); continue; }
    if (w === 'delete' && !inFilters) { delete wf[t[1]]; continue; }
    if (!cur) return `command parse error before '${t[0]}'`;
    if (w === 'config') { if ((t[1] || '').toLowerCase() === 'filters') { inFilters = true; rows = blockRows(cur.block); } continue; }
    if (w === 'end') { if (inFilters) { inFilters = false; if (filt) commit(); cur.block = rowsBlock(rows); } continue; }
    if (inFilters) {
      if (w === 'edit') { if (filt) commit(); filt = { k: t[1], ...(rows.get(t[1]) || { cat: null, act: 'block' }) }; continue; }
      if (w === 'next') { if (filt) commit(); continue; }
      if (w === 'delete') { if (!rows.delete(t[1])) return ENTRY404; continue; }
      if (w === 'set' && t[1] === 'category') { if (!(+t[2] in FG_CATS) || !/^\d+$/.test(t[2])) return `value parse error before '${t[2]}'（這個模擬認得的類別：${Object.keys(FG_CATS).filter((x) => x !== '0').join('、')}）`; filt.cat = +t[2]; continue; }
      if (w === 'set' && t[1] === 'action') { if (!['block', 'monitor', 'warning', 'authenticate'].includes(t[2])) return `value parse error before '${t[2]}'`; filt.act = t[2]; continue; }
      continue;
    }
    if (w === 'set' && t[1] === 'comment') { cur.comment = t.slice(2).join(' '); continue; }
    if (w === 'next') { cur = null; continue; }
  }
  function commit() { if (filt) putRow(rows, filt); filt = null; }
  if (Object.keys(wf).length) d.wf = wf; else delete d.wf;
  return null;
}

// ── 應用程式控管（application list）：依特徵辨識應用程式，封鎖整個類別 ──
// d.appList = { 名稱: { block: [類別編號] } }；政策 p.app
export const APP_CATS = { 2: 'P2P', 5: 'Video/Audio', 6: 'Proxy', 8: 'Game', 23: 'Social.Media' };
export const APP_CAT_ZH = { 2: '點對點下載', 5: '影音串流', 6: '代理 / 匿名網路', 8: '線上遊戲', 23: '社群媒體' };
// 這個模擬認得的應用程式：用埠號或網址上的主機名稱辨識（真的 FortiGate 看封包內容的特徵）
export const APPS = [
  { name: 'BitTorrent', cat: 2, port: [6881, 6889] },
  { name: 'Tor', cat: 6, port: [9001, 9001] },
  { name: 'Tor', cat: 6, port: [9030, 9030] },
  { name: 'Facebook', cat: 23, host: /(^|\.)facebook\./ },
  { name: 'YouTube', cat: 5, host: /(^|\.)youtube\./ },
  { name: 'Steam', cat: 8, port: [27015, 27015] },
  // DNS over HTTPS：看起來就是一條連到 443 的 HTTPS。認得出大家都知道的 DoH 伺服器（SNI）；自己架的 DoH 伺服器要 deep-inspection。
  // 不能用類別擋（它屬於網路服務，整個類別擋掉連一般上網都壞了）：在清單裡指定這個應用程式（set application 47816）
  { name: 'DNS.Over.HTTPS', id: 47816, host: /(^|\.)(cloudflare-dns\.com|dns\.google|dns\.quad9\.net|doh\.opendns\.com)$/ },
];
/** 用應用程式編號指定的（不是整個類別）：FortiGuard 的應用程式 ID */
export const APP_IDS = { 47816: 'DNS.Over.HTTPS' };
/** 這個連線是哪個應用程式（認不出來就是 null） */
export function appOf(pkt) {
  return APPS.find((a) => (a.port && (pkt.proto === 'tcp' || pkt.proto === 'udp') && pkt.dport >= a.port[0] && pkt.dport <= a.port[1]) || (a.host && pkt.host && a.host.test(pkt.host))) || null;
}

// ── IPS：特徵比對；感測器決定封鎖哪些嚴重程度 ──
// d.ips = { 名稱: { sev: ['high', 'critical'] } }；政策 p.ips
export const IPS_SEV = ['info', 'low', 'medium', 'high', 'critical'];
export const ATTACKS = {
  log4j: { sig: 'Apache.Log4j.Error.Log.Remote.Code.Execution', sev: 'critical', cve: 'CVE-2021-44228' },
  sqli: { sig: 'HTTP.URI.SQL.Injection', sev: 'high', cve: '' },
  shellshock: { sig: 'Bash.Function.Definitions.Remote.Code.Execution', sev: 'critical', cve: 'CVE-2014-6271' },
};

/** 應用程式控管與 IPS（在網頁過濾之後檢查）：回傳 { drop, note } */
export function appIpsCheck(dev, p, n, pkt) {
  if (!p || !p.utm || pkt.reply || pkt.ack) return {};
  if (pkt.attack && p.ips) {
    const a = ATTACKS[pkt.attack], s = (dev.ips || {})[p.ips];
    if (a && s && (s.sev || []).includes(a.sev)) return { drop: `IPS：偵測到攻擊 ${a.sig}${a.cve ? `（${a.cve}）` : ''}，嚴重程度 ${a.sev}，被政策 #${n} 的 IPS 感測器「${p.ips}」封鎖`, ips: a };
    if (a && s) return { note: `IPS：偵測到 ${a.sig}（${a.sev}），但感測器「${p.ips}」沒有封鎖這個嚴重程度，只記錄` };
  }
  if (p.app) {
    const app = appOf(pkt), l = (dev.appList || {})[p.app];
    const byId = app && app.id && l && (l.apps || []).map(Number).includes(app.id);
    if (app && l && (byId || (l.block || []).map(Number).includes(app.cat))) {
      if (app.host && pkt.dport === 443 && (p.ssl || 'no-inspection') === 'no-inspection') return { note: `應用程式控管：${app.name} 走 HTTPS，SSL 檢查是 no-inspection，辨識不出來` };
      return { drop: `應用程式控管：辨識出 ${app.name}（${byId ? `應用程式 ${app.id}` : `${APP_CATS[app.cat]}，${APP_CAT_ZH[app.cat]}`}），被政策 #${n} 的「${p.app}」封鎖`, app };
    }
  }
  return {};
}

// ── FortiOS：config application list / config ips sensor（兩層：entries） ──
export function appIpsConfigLines(d) {
  const o = [];
  const apps = Object.entries(d.appList || {}), ips = Object.entries(d.ips || {});
  if (apps.length) {
    o.push('config application list');
    for (const [n, l] of apps) {
      o.push(`    edit "${n}"`, '        config entries');
      let k = 0;
      if ((l.block || []).length) o.push(`            edit ${++k}`, `                set category ${l.block.join(' ')}`, '                set action block', '            next');
      if ((l.apps || []).length) o.push(`            edit ${++k}`, `                set application ${l.apps.join(' ')}`, '                set action block', '            next');
      o.push('        end', '    next');
    }
    o.push('end');
  }
  if (ips.length) {
    o.push('config ips sensor');
    for (const [n, s] of ips) {
      o.push(`    edit "${n}"`, '        config entries');
      if ((s.sev || []).length) o.push('            edit 1', `                set severity ${s.sev.join(' ')}`, '                set action block', '            next');
      o.push('        end', '    next');
    }
    o.push('end');
  }
  return o;
}

/** 套用 config application list / ips sensor 的內容。kind：'app' | 'ips'。回傳錯誤訊息或 null */
export function applyAppIpsCli(d, kind, lines) {
  const key = kind === 'app' ? 'appList' : 'ips', field = kind === 'app' ? 'block' : 'sev';
  const all = JSON.parse(JSON.stringify(d[key] || {}));
  let cur = null, ent = null, inEnt = false, rows = null;
  const tok = (l) => (l.match(/"[^"]*"|\S+/g) || []).map((x) => x.replace(/^"|"$/g, ''));
  // 編號照 show 印出來的：整個類別（或嚴重程度）一筆、指定的應用程式一筆
  const load = () => {
    rows = new Map(); let k = 0;
    if ((cur[field] || []).length) rows.set(String(++k), { vals: [...cur[field]], act: 'block' });
    if ((cur.apps || []).length) rows.set(String(++k), { ids: [...cur.apps], act: 'block' });
  };
  const commit = () => { if (ent) { const { k, ...e } = ent; rows.set(k, e); } ent = null; };
  // 由上往下，先符合的那一筆決定：前面放行的，後面再封鎖也沒有用
  const store = () => {
    for (const [key2, f] of [['vals', field], ['ids', 'apps']]) {
      const seen = new Map();
      for (const r of rows.values()) for (const x of r[key2] || []) if (!seen.has(x)) seen.set(x, r.act);
      cur[f] = [...seen].filter(([, a]) => a === 'block').map(([x]) => x);
    }
    if (!cur.apps.length) delete cur.apps;
  };
  for (const l of lines) {
    const t = tok(l), w = (t[0] || '').toLowerCase();
    if (!inEnt && w === 'edit') { cur = (all[t[1]] ||= { [field]: [] }); continue; }
    if (!inEnt && w === 'delete') { delete all[t[1]]; continue; }
    if (!cur) return `command parse error before '${t[0]}'`;
    if (w === 'config') { if ((t[1] || '').toLowerCase() === 'entries') { inEnt = true; load(); } continue; }
    if (w === 'end') { if (inEnt) { commit(); store(); inEnt = false; } continue; }
    if (inEnt) {
      if (w === 'edit') { commit(); const old = rows.get(t[1]); ent = old ? { ...old, k: t[1] } : { k: t[1], act: 'block' }; continue; }
      if (w === 'next') { commit(); continue; }
      if (w === 'delete') { if (!rows.delete(t[1])) return ENTRY404; continue; }
      if (!ent) return `command parse error before '${t[0]}'`;
      if (w === 'set' && kind === 'app' && t[1] === 'category') {
        const bad = t.slice(2).find((x) => !(x in APP_CATS));
        if (bad) return `value parse error before '${bad}'（這個模擬認得的應用程式類別：${Object.entries(APP_CATS).map(([k, v]) => `${k} ${v}`).join('、')}）`;
        ent.vals = t.slice(2).map(Number); continue;
      }
      if (w === 'set' && kind === 'app' && t[1] === 'application') {
        const bad = t.slice(2).find((x) => !(x in APP_IDS));
        if (bad) return `value parse error before '${bad}'（這個模擬認得的應用程式 ID：${Object.entries(APP_IDS).map(([k, v]) => `${k} ${v}`).join('、')}）`;
        ent.ids = t.slice(2).map(Number); continue;
      }
      if (w === 'set' && kind === 'ips' && t[1] === 'severity') {
        const bad = t.slice(2).find((x) => !IPS_SEV.includes(x));
        if (bad) return `value parse error before '${bad}'（severity：${IPS_SEV.join('、')}）`;
        ent.vals = t.slice(2); continue;
      }
      if (w === 'set' && t[1] === 'action') { if (!['block', 'pass', 'monitor', 'reset', 'default'].includes(t[2])) return `value parse error before '${t[2]}'`; ent.act = t[2] === 'reset' ? 'block' : t[2]; continue; }
      continue;
    }
    if (w === 'next') { cur = null; continue; }
  }
  if (Object.keys(all).length) d[key] = all; else delete d[key];
  return null;
}

// ── DNS 過濾（config dnsfilter profile）：DNS 查詢經過 FortiGate 時，依 FortiGuard 類別改回封鎖頁面的位址 ──
// d.dnsf = { 名稱: { block: [類別編號] } }；政策 p.dnsf（dnsfilter-profile）
// 不用解密：HTTPS 的網站也擋得住（查不到真正的位址）；可是電腦改用 DoH（DNS over HTTPS）或直接打 IP 就繞過了
export const DNS_BLOCK_IP = '208.91.112.55'; // FortiGuard 的封鎖頁面
/** 網際網路上那一台封鎖頁面的伺服器（有 FortiGate 設了 DNS 過濾才放）：查到這個位址的電腦真的連得上，看到的是封鎖頁面 */
export function ensureInetBlock(d) {
  if (!d.inet || d.inet.transit || d.inet.hosts.some((h) => h.ip === DNS_BLOCK_IP)) return;
  d.inet.hosts.push({ ip: DNS_BLOCK_IP, name: 'FortiGuard 封鎖頁面', services: [{ proto: 'tcp', port: 80 }, { proto: 'tcp', port: 443 }] });
}
export const isBlockIp = (ip) => ip != null && ip === ipOf(DNS_BLOCK_IP);
/** 開了 IPS、防毒或應用程式控管的政策，一台最多處理多少（原廠規格的 Threat Protection Throughput，Mbps） */
export const TP_MBPS = { fg60f: 700, fg100f: 1000 };
/** 這條政策是不是要過安全檢查引擎（IPS、防毒、應用程式控管） */
export const utmHeavy = (p) => !!(p && p.utm && (p.ips || p.av || p.app));
export function dnsfVerdict(state, dev, p, n, name) {
  if (!p || !p.utm || !p.dnsf) return null;
  const prof = (dev.dnsf || {})[p.dnsf];
  if (!prof) return null;
  const cat = rate(state, name, null);
  if ((prof.block || []).map(Number).includes(cat)) return { block: true, cat, note: `FortiGate 的 DNS 過濾：${name} 屬於「${catName(cat)}」，政策 #${n} 的設定檔「${p.dnsf}」把答案換成封鎖頁面的位址 ${DNS_BLOCK_IP}` };
  return { block: false, cat, note: `FortiGate 的 DNS 過濾：${name} 屬於「${catName(cat)}」，允許` };
}

// ── 防毒（config antivirus profile）：下載的檔案比對病毒碼 ──
// d.av = { 名稱: { scan: ['http', 'ftp'] } }；政策 p.av（av-profile）；網際網路上的主機用 inet.hosts[].virus 標示放了什麼病毒
export function virusOf(state, host, ip) {
  for (const d of Object.values(state.devices)) {
    if (d.kind !== 'internet') continue;
    const h = d.inet.hosts.find((x) => (host && (x.name === host || x.fqdn === host)) || (ip != null && ipOf(x.ip) === ip));
    if (h && h.virus) return h.virus;
  }
  return null;
}
// ── FortiSandbox：病毒碼裡還沒有的檔案（零時差），送到沙箱裡執行，看它做了什麼 ──
// 網際網路上的主機用 inet.hosts[].zeroday = { file, name } 標示放了什麼檔案
// FortiGate：d.fsb = { on, server, inline }（config system fortisandbox：status、server、inline-scan）；FortiGate 用 OFTP（TCP 514）把檔案送過去
// 防毒設定檔：prof.sandbox = 'inline' | 'analytics-suspicious' | 'analytics-everything'（set fortisandbox-mode）
//   inline：檔案先留在 FortiGate，等沙箱判定完才放行或擋下（使用者等幾十秒）
//   analytics：檔案照樣先給使用者，同時送去分析；結果出來以後（FSB_TIME 秒），FortiGate 的惡意檔案資料庫才擋得住下一次
export const FSB_TIME = 300;
export const FSB_MODES = ['inline', 'analytics-suspicious', 'analytics-everything'];
export function zeroDayOf(state, host, ip) {
  for (const d of Object.values(state.devices)) {
    if (d.kind !== 'internet') continue;
    const h = d.inet.hosts.find((x) => (host && (x.name === host || x.fqdn === host)) || (ip != null && ipOf(x.ip) === ip));
    if (h && h.zeroday) return h.zeroday;
  }
  return null;
}
/** 每次重算時看一次：每台開了 FortiSandbox 的 FortiGate 連不連得到它（TCP 514）。probe 是不留紀錄的 transact */
export function fsbTick(state, probe) {
  const out = {};
  for (const d of Object.values(state.devices)) {
    if (d.kind !== 'firewall' || !d.fsb || !d.fsb.on) continue;
    const ip = ipOf(d.fsb.server || '');
    if (ip == null) { out[d.id] = { ok: false, why: 'server 的位址不對' }; continue; }
    const r = probe(d.id, { proto: 'tcp', dst: ip, dport: 514, quiet: true });
    const sd = r.ok && state.devices[r.responder];
    out[d.id] = sd && /^fsa/.test(sd.model) ? { ok: true, dev: sd.id } : { ok: false, why: r.ok ? `${d.fsb.server} 不是 FortiSandbox` : r.reason };
  }
  state.rt.fsb = out;
}
function sandboxCheck(state, dev, p, n, prof, z) {
  const mode = prof.sandbox, fsb = dev.fsb, reach = ((state.rt && state.rt.fsb) || {})[dev.id];
  const pass = `病毒碼裡沒有這個檔案（${z.file}：零時差的惡意程式，特徵還沒有收進病毒碼），放行`;
  if (!mode) return { note: `FortiGate 防毒：${pass}；設定檔「${p.av}」沒有開 FortiSandbox（set fortisandbox-mode）` };
  if (!fsb || !fsb.on) return { note: `FortiGate 防毒：${pass}；FortiSandbox 沒有啟用（config system fortisandbox → set status enable）` };
  if (!reach || !reach.ok) return { note: `FortiGate 防毒：${pass}；連不上 FortiSandbox ${fsb.server}（TCP 514）：${(reach && reach.why) || '還沒檢查'}` };
  if (mode === 'inline') {
    if (!fsb.inline) return { note: `FortiGate 防毒：${pass}；設定檔是 inline 模式，但 config system fortisandbox 沒有 set inline-scan enable，沒辦法先把檔案留住` };
    return { drop: `FortiSandbox inline 掃描：檔案先留在 FortiGate，FortiSandbox 在虛擬機器裡執行 ${z.file}，看到它改登錄檔、連到外面的 C&C，判定為惡意（${z.name}，High Risk）——被政策 #${n} 的設定檔「${p.av}」擋下` };
  }
  // analytics：先放行，送去分析；結果出來之後才擋得住之後的下載
  const seen = ((state.dyn ||= {}).fsbSeen ||= {});
  const at = seen[z.file];
  if (at != null && (state.clock || 0) >= at + FSB_TIME) return { drop: `FortiGate 防毒：${z.file} 先前送去 FortiSandbox 分析過，結果是惡意（${z.name}），已經在 FortiGate 的惡意檔案資料庫裡——被政策 #${n} 的設定檔「${p.av}」擋下` };
  if (at == null) seen[z.file] = state.clock || 0;
  return { note: `FortiGate 防毒：${pass}；FortiSandbox 是 ${mode}（事後分析）：檔案已經給了使用者，同時送去分析，結果大約 ${FSB_TIME / 60} 分鐘後才出來，只擋得住之後的下載` };
}
export function avCheck(state, dev, p, n, pkt) {
  if (!p || !p.utm || !p.av || pkt.reply || pkt.proto !== 'tcp' || pkt.ack) return {};
  const prof = (dev.av || {})[p.av];
  if (!prof || (pkt.dport !== 80 && pkt.dport !== 443)) return {};
  const host = pkt.host || nameOf(state, pkt.dst);
  const v = virusOf(state, host, pkt.dst), z = v ? null : zeroDayOf(state, host, pkt.dst);
  if (!v && !z) return {};
  if (pkt.dport === 443 && (p.ssl || 'no-inspection') !== 'deep-inspection') return { note: `FortiGate 防毒：HTTPS 下載是加密的，政策 #${n} 的 SSL 檢查是 ${p.ssl || 'no-inspection'}，防毒設定檔「${p.av}」看不到檔案內容（要 deep-inspection 才掃得到）` };
  if (!(prof.scan || []).includes('http')) return { note: `FortiGate 防毒：設定檔「${p.av}」沒有掃描 HTTP（config http → set av-scan block）` };
  const mon = (prof.mon || []).includes('http');
  if (mon && v) return { note: `FortiGate 防毒：下載的檔案裡有病毒「${v}」，可是設定檔「${p.av}」的 HTTP 是 av-scan monitor —— 只記錄，檔案照樣給使用者` };
  if (z) return sandboxCheck(state, dev, p, n, prof, z);
  return { drop: `FortiGate 防毒：下載的檔案裡有病毒「${v}」，被政策 #${n} 的設定檔「${p.av}」擋下（使用者看到一頁「High Security Alert」的替換訊息）` };
}

/** config dnsfilter profile / config antivirus profile 的設定檔 */
export function dnsfAvConfigLines(d) {
  const o = [];
  const dn = Object.entries(d.dnsf || {}), av = Object.entries(d.av || {});
  if (dn.length) {
    o.push('config dnsfilter profile');
    for (const [n, p] of dn) {
      o.push(`    edit "${n}"`, '        config ftgd-dns', '            config filters');
      (p.block || []).forEach((c, k) => o.push(`                edit ${k + 1}`, `                    set category ${c}`, '                    set action block', '                next'));
      o.push('            end', '        end', '    next');
    }
    o.push('end');
  }
  if (av.length) {
    o.push('config antivirus profile');
    for (const [n, p] of av) {
      o.push(`    edit "${n}"`);
      if (p.sandbox) o.push(`        set fortisandbox-mode ${p.sandbox}`);
      for (const x of ['http', 'ftp']) if ((p.scan || []).includes(x)) o.push(`        config ${x}`, `            set av-scan ${(p.mon || []).includes(x) ? 'monitor' : 'block'}`, '        end');
      o.push('    next');
    }
    o.push('end');
  }
  return o;
}
/** 套用 config dnsfilter profile（kind 'dnsf'）或 config antivirus profile（kind 'av'）。回傳錯誤訊息或 null */
export function applyDnsfAvCli(d, kind, lines) {
  const key = kind === 'dnsf' ? 'dnsf' : 'av';
  const all = JSON.parse(JSON.stringify(d[key] || {}));
  let cur = null, filt = null, sub = null, depth = 0, rows = null;
  const tok = (l) => (l.match(/"[^"]*"|\S+/g) || []).map((x) => x.replace(/^"|"$/g, ''));
  const commit = () => { if (filt) putRow(rows, filt); filt = null; };
  for (const l of lines) {
    const t = tok(l), w = (t[0] || '').toLowerCase();
    if (!depth && w === 'edit') { cur = (all[t[1]] ||= kind === 'dnsf' ? { block: [] } : { scan: [] }); continue; }
    if (!depth && w === 'delete') { delete all[t[1]]; continue; }
    if (!depth && w === 'next') { cur = null; continue; }
    if (!cur) return `command parse error before '${t[0]}'`;
    if (kind === 'av' && !depth && t[1] === 'fortisandbox-mode') {
      if (w === 'unset') { delete cur.sandbox; continue; }
      if (w === 'set') { if (!FSB_MODES.includes(t[2])) return `value parse error before '${t[2] || ''}'（fortisandbox-mode：${FSB_MODES.join('、')}）`; cur.sandbox = t[2]; continue; }
    }
    if (w === 'config') { depth++; sub = (t[1] || '').toLowerCase(); if (kind === 'dnsf' && sub === 'filters') rows = blockRows(cur.block); continue; }
    if (w === 'end') { if (filt) commit(); if (rows) { cur.block = rowsBlock(rows); rows = null; } depth = Math.max(0, depth - 1); sub = depth && sub !== 'filters' ? sub : null; continue; }
    if (kind === 'dnsf' && sub === 'filters') {
      if (w === 'edit') { if (filt) commit(); filt = { k: t[1], ...(rows.get(t[1]) || { cat: null, act: 'block' }) }; continue; }
      if (w === 'next') { commit(); continue; }
      if (w === 'delete') { if (!rows.delete(t[1])) return ENTRY404; continue; }
      if (!filt) return `command parse error before '${t[0]}'`;
      if (w === 'set' && t[1] === 'category') { if (!/^\d+$/.test(t[2] || '') || !(+t[2] in FG_CATS)) return `value parse error before '${t[2]}'（這個模擬認得的類別：${Object.keys(FG_CATS).filter((x) => x !== '0').join('、')}）`; filt.cat = +t[2]; continue; }
      if (w === 'set' && t[1] === 'action') { if (!['block', 'monitor'].includes(t[2])) return `value parse error before '${t[2]}'`; filt.act = t[2]; continue; }
      continue;
    }
    if (kind === 'av' && (sub === 'http' || sub === 'ftp') && w === 'set' && t[1] === 'av-scan') {
      if (!['block', 'monitor', 'disable'].includes(t[2])) return `value parse error before '${t[2]}'`;
      cur.scan = (cur.scan || []).filter((x) => x !== sub); if (t[2] !== 'disable') cur.scan.push(sub);
      cur.mon = (cur.mon || []).filter((x) => x !== sub); if (t[2] === 'monitor') cur.mon.push(sub); // monitor：掃得到、只記錄，檔案照樣下載
      if (!cur.mon.length) delete cur.mon;
      continue;
    }
  }
  if (Object.keys(all).length) d[key] = all; else delete d[key];
  return null;
}

// ── 郵件過濾（config emailfilter profile）：從網際網路進來的 SMTP（TCP 25），依 FortiGuard 與黑名單判斷是不是垃圾信 ──
// d.ef = { 名稱: { on（spam-filtering）, opts: ['spamfsip', 'spamfsurl', 'spamfsphish', 'spamrbl', 'spambal'], action: 'tag' | 'discard' | 'pass', tagMsg, bal: 清單編號 } }
// d.efBal = { 編號: { name, entries: [{ pattern: '*@example.com', action: 'clear' | 'spam' | 'reject' }（type ip 的是 { ip: true, pattern: '198.51.100.0/24' }）] } }（config emailfilter block-allow-list）
// 政策：p.ef（emailfilter-profile）。信的內容：網際網路上寄件的郵件主機 inet.hosts[].mail.spam = { fsip, url, urlKind: 'spam' | 'phish', rbl }
export const EF_OPTS = {
  spamfsip: 'FortiGuard 的寄件 IP 信譽',
  spamfsurl: 'FortiGuard 的垃圾信網址（信裡的連結）',
  spamfsphish: 'FortiGuard 的釣魚網址（信裡的連結）',
  spamrbl: 'DNSBL 黑名單（RBL）',
  spambal: '自己的允許 / 封鎖清單 (block-allow-list)',
};
export const EF_ACTIONS = ['tag', 'discard', 'pass'];
const globMatch = (pat, s) => new RegExp('^' + String(pat).toLowerCase().split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$').test(String(s).toLowerCase());
function verdict(prof, n, p, why) {
  const act = prof.action || 'discard';
  if (act === 'discard') return { drop: `郵件過濾：${why}——政策 #${n} 的「${p.ef}」把信丟掉（discard：收件人什麼都不會看到）` };
  if (act === 'tag') return { tag: { msg: prof.tagMsg || 'Spam', why }, note: `郵件過濾：${why}——主旨加上「${prof.tagMsg || 'Spam'}」後照樣送達（tag）` };
  return { note: `郵件過濾：${why}——動作是 pass，只記錄` };
}
/** 這封信的判定：{ drop } 丟掉、{ tag: { msg, why } } 標記、{ note } 只記錄 */
export function emailCheck(state, dev, p, n, pkt) {
  if (!p || !p.utm || !p.ef || pkt.reply || pkt.proto !== 'tcp' || pkt.dport !== 25 || !pkt.mail) return {};
  const prof = (dev.ef || {})[p.ef], m = pkt.mail, sp = m.spam || {};
  if (!prof) return {};
  if (!prof.on) return { note: `郵件過濾「${p.ef}」沒有打開 spam-filtering：信直接放行` };
  const opts = prof.opts || [];
  if (opts.includes('spambal') && prof.bal != null) {
    const t = (dev.efBal || {})[prof.bal], from = parseIp(m.ip || ''), e = t && (t.entries || []).find((x) => { if (!x.ip) return globMatch(x.pattern, m.from); const c = parseCidr(x.pattern); return !!c && from != null && netOf(from, c.bits) === c.net; });
    const who = e && e.ip ? `寄件的郵件主機 ${m.ip}` : `寄件者 ${m.from}`;
    if (e && e.action === 'clear') return { note: `郵件過濾：${who} 符合允許清單「${t.name || prof.bal}」的 ${e.pattern}（clear）：不再做其他檢查，放行` };
    if (e && e.action === 'reject') return { drop: `郵件過濾：${who} 符合封鎖清單「${t.name || prof.bal}」的 ${e.pattern}：拒收 (550)` };
    if (e && e.action === 'spam') return verdict(prof, n, p, `${who} 符合封鎖清單「${t.name || prof.bal}」的 ${e.pattern}`);
  }
  const hit = [];
  if (opts.includes('spamfsip') && sp.fsip) hit.push(`FortiGuard 的 IP 信譽把寄件的郵件主機 ${m.ip} 列為垃圾信來源`);
  if (opts.includes('spamrbl') && sp.rbl) hit.push(`寄件的郵件主機 ${m.ip} 列在 DNSBL 黑名單上`);
  if (opts.includes('spamfsphish') && sp.urlKind === 'phish') hit.push(`信裡的連結 ${sp.url} 是 FortiGuard 列的釣魚網址`);
  if (opts.includes('spamfsurl') && sp.urlKind === 'spam') hit.push(`信裡的連結 ${sp.url} 是 FortiGuard 列的垃圾信網址`);
  if (!hit.length) {
    const miss = sp.urlKind === 'phish' && !opts.includes('spamfsphish') ? `（信裡有 ${sp.url}，可是沒有勾 spamfsphish 檢查釣魚網址）` : sp.urlKind === 'spam' && !opts.includes('spamfsurl') ? `（信裡有 ${sp.url}，可是沒有勾 spamfsurl）` : '';
    return { note: `郵件過濾「${p.ef}」：${m.from} 的信沒有命中任何檢查，放行${miss}` };
  }
  return verdict(prof, n, p, hit.join('；'));
}
export function efConfigLines(d) {
  const o = [], bal = Object.entries(d.efBal || {}), ef = Object.entries(d.ef || {});
  if (bal.length) {
    o.push('config emailfilter block-allow-list');
    for (const [id, t] of bal) {
      o.push(`    edit ${id}`, `        set name "${t.name || 'list' + id}"`, '        config entries');
      (t.entries || []).forEach((e, k) => o.push(`            edit ${k + 1}`, `                set type ${e.ip ? 'ip' : 'email'}`, e.ip ? `                set ip4-subnet ${cidrMask(e.pattern)}` : `                set email-pattern "${e.pattern}"`, `                set action ${e.action}`, '            next'));
      o.push('        end', '    next');
    }
    o.push('end');
  }
  if (ef.length) {
    o.push('config emailfilter profile');
    for (const [n, p] of ef) {
      o.push(`    edit "${n}"`, `        set spam-filtering ${p.on ? 'enable' : 'disable'}`);
      if ((p.opts || []).length) o.push(`        set options ${p.opts.join(' ')}`);
      if (p.bal != null) o.push(`        set spam-bwl-table ${p.bal}`);
      o.push('        config smtp', `            set action ${p.action || 'discard'}`);
      if ((p.action || 'discard') === 'tag') o.push('            set tag-type subject', `            set tag-msg "${p.tagMsg || 'Spam'}"`);
      o.push('        end', '    next');
    }
    o.push('end');
  }
  return o;
}
/** 套用 config emailfilter profile（kind 'ef'）或 config emailfilter block-allow-list（kind 'efbal'）。回傳錯誤訊息或 null */
export function applyEfCli(d, kind, lines) {
  const key = kind === 'ef' ? 'ef' : 'efBal';
  const all = JSON.parse(JSON.stringify(d[key] || {}));
  let cur = null, ent = null, sub = null, depth = 0, rows = null;
  const tok = (l) => (l.match(/"[^"]*"|\S+/g) || []).map((x) => x.replace(/^"|"$/g, ''));
  const commit = () => { if (ent && ent.pattern) { const { k, ...e } = ent; rows.set(k, { ...e, action: e.action || 'spam' }); } ent = null; };
  for (const l of lines) {
    const t = tok(l), w = (t[0] || '').toLowerCase();
    if (!depth && w === 'edit') {
      if (kind === 'efbal' && !/^\d+$/.test(t[1] || '')) return 'entry not found in datasource（清單的編號要是數字）';
      cur = (all[t[1]] ||= kind === 'ef' ? { on: false, opts: [], action: 'discard' } : { name: '', entries: [] }); continue;
    }
    if (!depth && w === 'delete') { delete all[t[1]]; continue; }
    if (!depth && w === 'next') { cur = null; continue; }
    if (!cur) return `command parse error before '${t[0]}'`;
    if (w === 'config') { depth++; sub = (t[1] || '').toLowerCase(); if (kind === 'efbal' && sub === 'entries') rows = new Map((cur.entries || []).map((e, k) => [String(k + 1), e])); continue; }
    if (w === 'end') { if (ent) commit(); if (rows) { cur.entries = [...rows.entries()].sort((a, b) => a[0] - b[0]).map(([, e]) => e); rows = null; } depth = Math.max(0, depth - 1); if (!depth) sub = null; continue; }
    if (kind === 'ef') {
      if (!depth && w === 'set' && t[1] === 'spam-filtering') { cur.on = t[2] === 'enable'; continue; }
      if (!depth && w === 'set' && t[1] === 'options') {
        const bad = t.slice(2).find((x) => !(x in EF_OPTS));
        if (bad) return `value parse error before '${bad}'（這個模擬認得的 options：${Object.keys(EF_OPTS).join(' ')}）`;
        cur.opts = t.slice(2); continue;
      }
      if (!depth && w === 'set' && t[1] === 'spam-bwl-table') { if (!/^\d+$/.test(t[2] || '')) return `value parse error before '${t[2] || ''}'`; cur.bal = +t[2]; continue; }
      if (!depth && w === 'unset' && t[1] === 'spam-bwl-table') { delete cur.bal; continue; }
      if (sub === 'smtp' && w === 'set' && t[1] === 'action') { if (!EF_ACTIONS.includes(t[2])) return `value parse error before '${t[2] || ''}'（action：${EF_ACTIONS.join('、')}）`; cur.action = t[2]; continue; }
      if (sub === 'smtp' && w === 'set' && t[1] === 'tag-msg') { cur.tagMsg = t[2] || 'Spam'; continue; }
      continue;
    }
    if (!depth && w === 'set' && t[1] === 'name') { cur.name = t[2] || ''; continue; }
    if (sub === 'entries') {
      if (w === 'edit') { if (ent) commit(); ent = { ...(rows.get(t[1]) || { pattern: '', action: 'spam' }), k: t[1] }; continue; }
      if (w === 'next') { commit(); continue; }
      if (w === 'delete') { if (!rows.delete(t[1])) return ENTRY404; continue; }
      if (!ent) return `command parse error before '${t[0]}'`;
      if (w === 'set' && t[1] === 'type') { if (!['ip', 'email'].includes(t[2])) return `value parse error before '${t[2] || ''}'（type：ip 比對寄件主機的位址、email 比對寄件者）`; if (t[2] === 'ip') ent.ip = true; else delete ent.ip; if (!!ent.ip !== /^\d/.test(ent.pattern)) ent.pattern = ''; continue; }
      if (w === 'set' && t[1] === 'ip4-subnet') {
        const m = t[3] != null ? parseMask(t[3]) : null, c = parseCidr(m != null ? `${t[2]}/${m}` : String(t[2] || '').includes('/') ? t[2] : `${t[2]}/32`);
        if (!ent.ip || !c) return `value parse error before '${t[2] || ''}'（先 set type ip，再 set ip4-subnet <網段> <遮罩>）`;
        ent.pattern = `${fmtIp(c.net)}/${c.bits}`; continue;
      }
      if (w === 'set' && t[1] === 'email-pattern') { if (ent.ip) return `command parse error before 'email-pattern'（這一筆是 type ip：用 set ip4-subnet）`; ent.pattern = (t[2] || '').toLowerCase(); continue; }
      if (w === 'set' && t[1] === 'action') { if (!['clear', 'spam', 'reject'].includes(t[2])) return `value parse error before '${t[2] || ''}'（action：clear、spam、reject）`; ent.action = t[2]; continue; }
      continue;
    }
  }
  if (Object.keys(all).length) d[key] = all; else delete d[key];
  return null;
}
