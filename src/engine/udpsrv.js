// UDP 的伺服器程式收到一個資料包會怎麼回 —— nmap -sU 送的 nmap-service-probes 內容、-sV 的 UDP 探測、NSE 的 UDP 腳本都問這裡。
// 每一種照它的原始碼與 Ubuntu 24.04 的套件版本回應（回的位元組決定 nmap 比對出來的 VERSION 欄）：
//   DNS：BIND 9.18（named 的 _bind view）、dnsmasq（家用路由器、光纖數據機的 DNS 代理）、公共 DNS
//   NTP：chrony 4.5、IOS 的 NTP（ntp master 或已經對好時）、time.google.com
//   SNMP：net-snmp 5.9.4、IOS / NX-OS / FortiOS 的代理（v1 / v2c 的 Get、v3 的 engine ID 探索）
//   tftpd-hpa 5.2（從另一個埠回）、Samba 4.19 的 nmbd（NetBIOS Node Status）、rpcbind 1.2.6、Asterisk 20 的 PJSIP、Cisco SD-WAN 控制器的 DTLS
//
// udpServe(state, 收到的設備, 目的位址, 埠, 內容, { src, sport }) →
//   { d, key }          從同一個埠回這些位元組（latin1 字串）；key 是哪一個程式
//   { d, sport, key }   從另一個埠回（tftpd-hpa 每個要求 fork 一個子程序、綁一個新的埠）：送的人沒有 socket 認得它
//   { silent, key }     不回，silent 是原因
import { hash, macOf, ifaceMac } from './sim/core.js';
import { fmtIp, parseIp } from './ip.js';
import { daemonOf } from './procs.js';
import { agentOn, authorize, mibRows } from './snmp.js';
import { ntpInfo, deviceTime, uptimeOf, SIM_EPOCH, INET_NTP, NTP_POLL } from './ops.js';
import { serialOf } from './ha.js';
import { CATALOG } from './model.js';
import { rpcDaemonAt, rpcAnswer, rpcCall } from './oncrpc.js';
import { ikeV1Props } from './sim/tunnels.js';

// ───────────────────────── 位元組 ─────────────────────────
const C = String.fromCharCode;
const be16 = (n) => C((n >> 8) & 255, n & 255);
const be32 = (n) => C((n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
const u16 = (s, i) => ((s.charCodeAt(i) << 8) | s.charCodeAt(i + 1)) >>> 0;
const Z = (n) => '\0'.repeat(n);
const u8 = (s) => new TextEncoder().encode(String(s)).reduce((a, b) => a + C(b), ''); // UTF-8 → latin1 字串
/** 可以重現的亂數位元組 */
function noise(seed, n) {
  let x = (hash(String(seed)) || 1) >>> 0, s = '';
  for (let i = 0; i < n; i++) { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; s += C(x & 255); }
  return s;
}

// ───────────────────────── 版本（Ubuntu 24.04 noble 的套件） ─────────────────────────
export const VERS = {
  ssh: 'OpenSSH_9.6p1 Ubuntu-3ubuntu13.13', vsftpd: '3.0.5', nginx: '1.24.0', apache: '2.4.58', bind: '9.18.39-0ubuntu0.24.04.9-Ubuntu',
  mysql: '8.0.46-0ubuntu0.24.04.6', samba: '4.19.5-Ubuntu', cups: '2.4', asterisk: '20.6.0~dfsg+~cs6.13.40431414-2build5', rsync: 31,
};
/** 家用路由器（ASUS 的 388 版韌體）與光纖數據機的 dnsmasq */
const DNSMASQ = { homerouter: '2.89', ont: '2.80' };

/** 主機名稱（/etc/hostname；hostnamectl 改過的照改過的） */
export function hostOf(d) {
  const s = d.sysHost && d.sysHost.stat;
  return s || (d.git ? 'backup' : d.name.replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase() || d.id.replace(/[^\w-]+/g, '-').toLowerCase());
}

// ───────────────────────── DNS ─────────────────────────
const VERSION_BIND = '\x07version\x04bind\0';
/** DNS 標頭與第一個問題；太短是 null */
function dnsHead(q) {
  if (q.length < 12) return null;
  const f1 = q.charCodeAt(2), f2 = q.charCodeAt(3);
  const h = { id: q.slice(0, 2), qr: f1 >> 7, op: (f1 >> 3) & 15, rd: f1 & 1, cd: f2 & 0x10, qd: u16(q, 4) };
  if (h.qd) {
    let i = 12;
    while (i < q.length && q.charCodeAt(i) && q.charCodeAt(i) < 64) i += 1 + q.charCodeAt(i);
    if (i + 5 > q.length) return { ...h, bad: true };
    Object.assign(h, { question: q.slice(12, i + 5), qname: q.slice(12, i + 1).toLowerCase(), qtype: u16(q, i + 1), qclass: u16(q, i + 3) });
  }
  return h;
}
const txtRR = (ttl, s) => { const t = C(s.length) + s; return '\xc0\x0c\0\x10\0\x03' + be32(ttl) + be16(t.length) + t; };

/**
 * BIND 9.18：CH 類別的查詢由內建的 _bind view 回答（recursion no：不帶 RA）。
 * version.bind 照實回答版本（TTL 0，authority 是 version.bind 的 NS）；hostname.bind 是主機名稱；其他 CH 的名稱 REFUSED。
 * 不認得的 opcode（STATUS）又沒有問題：判斷不出類別，NOTIMP（dns_message_reply 只留 RD 與 CD）。回傳 null 是丟掉（太短、或本身是回應）
 */
export function bindAnswer(q, ver, host) {
  const h = dnsHead(q);
  if (!h || h.qr || h.bad) return null;
  const keep = (rc) => C(0x80 | (h.op << 3) | h.rd, h.cd | rc);
  if (!h.qd) return h.id + keep(h.op === 0 ? 1 : 4) + Z(8); // QUERY 沒有問題是 FORMERR、STATUS 這類沒實作的 opcode 是 NOTIMP
  if (h.op !== 0) return h.id + keep(4) + '\0\x01' + Z(6) + h.question;
  if (h.qclass === 3 && (h.qtype === 16 || h.qtype === 255)) {
    const txt = h.qname === VERSION_BIND ? ver : h.qname === '\x08hostname\x04bind\0' ? host : null;
    if (txt != null) {
      const auth = '\xc0\x0c\0\x02\0\x03' + Z(4) + be16(2) + '\xc0\x0c';
      return h.id + C(0x84 | h.rd, h.cd) + '\0\x01\0\x01\0\x01\0\0' + h.question + txtRR(0, txt) + auth;
    }
  }
  return h.id + C(0x80 | h.rd, h.cd | 5) + '\0\x01' + Z(6) + h.question; // REFUSED
}

/**
 * dnsmasq：CHAOS 的 version.bind 是內建的 TXT 紀錄（dnsmasq-版本，TTL 0）。answer_request 最後清掉 AA / TC、設 QR 與 RA，
 * 自己回答的（不是轉給上游的）再設 AA。不是 QUERY 的 opcode 轉給上游，上游回 NOTIMP
 */
function dnsmasqAnswer(q, ver) {
  const h = dnsHead(q);
  if (!h || h.qr || h.bad) return null;
  if (h.op !== 0 || !h.qd) return h.id + C(0x80 | (h.op << 3) | h.rd, 0x80 | 4) + Z(8);
  if (h.qclass === 3 && (h.qtype === 16 || h.qtype === 255) && h.qname === VERSION_BIND) {
    return h.id + C(0x84 | h.rd, 0x80 | h.cd) + '\0\x01\0\x01\0\0\0\0' + h.question + txtRR(0, 'dnsmasq-' + ver);
  }
  return h.id + C(0x80 | h.rd, 0x80 | 5) + '\0\x01' + Z(6) + h.question;
}

/**
 * 公共 DNS 的遞迴伺服器：CHAOS 類別不回版本。Cloudflare（1.1.1.1）回 NOTIMP（nmap-service-probes 有這一條）；
 * Google 與 HiNet 沒有公開的資料，這裡當作 REFUSED（docs/limits.md）。這裡只處理探測：真的查詢在 engine/sim/resolve.js
 */
function resolverAnswer(q, cloudflare) {
  const h = dnsHead(q);
  if (!h || h.qr || h.bad) return null;
  if (h.op !== 0 || !h.qd) return h.id + C(0x80 | (h.op << 3) | h.rd, 0x80 | 4) + Z(8);
  return h.id + C(0x80 | h.rd, 0x80 | (h.qclass === 3 && cloudflare ? 4 : 5)) + '\0\x01' + Z(6) + h.question;
}

// ───────────────────────── NTP ─────────────────────────
const NTP_DELTA = 2208988800; // 1900 到 1970 的秒數
const ntpTs = (ms) => { const s = Math.floor(ms / 1000); return be32((s + NTP_DELTA) >>> 0) + be32(Math.floor(((ms - s * 1000) / 1000) * 4294967296) >>> 0); };
const fix16 = (sec) => be32(Math.max(0, Math.round(sec * 65536)) >>> 0);
/**
 * NTP 伺服器的回應（48 個位元組）：版本照要求的、client（mode 3）回 server（mode 4）；x.passive 的實作對陌生的 symmetric active（mode 1）回 passive（mode 2）。
 * origin 是要求裡的 transmit timestamp。x = { li, stratum, refid（4 個位元組）, prec, rdelay, rdisp（秒）, refMs, nowMs, poll（null 是照抄要求的）, passive }
 */
function ntpAnswer(q, x) {
  if (q.length < 48) return null;
  const b0 = q.charCodeAt(0), vn = (b0 >> 3) & 7, mode = b0 & 7;
  if (vn < 1 || vn > 4) return null;
  const rmode = mode === 3 ? 4 : mode === 1 && x.passive ? 2 : 0;
  if (!rmode) return null;
  const poll = x.poll ?? q.charCodeAt(2);
  return C((x.li << 6) | (vn << 3) | rmode, x.stratum, poll, x.prec & 255) + fix16(x.rdelay) + fix16(x.rdisp) + x.refid + ntpTs(x.refMs) + q.slice(40, 48) + ntpTs(x.nowMs) + ntpTs(x.nowMs + 0.03);
}
const ip4 = (s) => be32(parseIp(s) >>> 0);
const jit = (seed, n) => hash(seed) % n;

// ───────────────────────── SNMP（BER） ─────────────────────────
function berRead(s, i) {
  if (i + 2 > s.length) return null;
  const tag = s.charCodeAt(i);
  let n = s.charCodeAt(i + 1), p = i + 2;
  if (n & 0x80) {
    const k = n & 0x7f;
    if (!k || k > 3 || p + k > s.length) return null;
    n = 0;
    for (let j = 0; j < k; j++) n = n * 256 + s.charCodeAt(p++);
  }
  if (p + n > s.length) return null;
  return { tag, v: s.slice(p, p + n), end: p + n };
}
function berList(s) {
  const out = [];
  for (let i = 0; i < s.length;) { const x = berRead(s, i); if (!x) return null; out.push(x); i = x.end; }
  return out;
}
const berLen = (n) => (n < 128 ? C(n) : n < 256 ? '\x81' + C(n) : '\x82' + be16(n));
const ber = (tag, body) => C(tag) + berLen(body.length) + body;
/** 非負整數（INTEGER、Counter32、Gauge32、Timeticks、Counter64）：最短的寫法，最高位元是 1 前面補 0 */
function berUint(tag, n) {
  let v = Math.max(0, Math.floor(+n || 0)), s = '';
  do { s = C(v % 256) + s; v = Math.floor(v / 256); } while (v > 0);
  if (s.charCodeAt(0) & 0x80) s = '\0' + s;
  return ber(tag, s);
}
const intOf = (v) => { let n = 0; for (let i = 0; i < v.length; i++) n = n * 256 + v.charCodeAt(i); return v.length && v.charCodeAt(0) & 0x80 ? n - 256 ** v.length : n; };
function oidEnc(oid) {
  const p = String(oid).replace(/^\./, '').split('.').map(Number);
  let s = C(40 * p[0] + (p[1] || 0));
  for (const n of p.slice(2)) { let t = C(n & 0x7f), v = Math.floor(n / 128); while (v > 0) { t = C(0x80 | (v & 0x7f)) + t; v = Math.floor(v / 128); } s += t; }
  return ber(6, s);
}
function oidDec(v) {
  if (!v.length) return '';
  const a = v.charCodeAt(0), out = [Math.min(2, Math.floor(a / 40)), a - 40 * Math.min(2, Math.floor(a / 40))];
  let n = 0;
  for (let i = 1; i < v.length; i++) { const c = v.charCodeAt(i); n = n * 128 + (c & 0x7f); if (!(c & 0x80)) { out.push(n); n = 0; } }
  return out.join('.');
}
const cmpOid = (a, b) => {
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let k = 0; k < Math.min(x.length, y.length); k++) if (x[k] !== y[k]) return x[k] - y[k];
  return x.length - y.length;
};

/** 收到的 SNMP 訊息：v1 / v2c { ver, community, pdu, reqid, oids }、v3 { ver: 3, msgId, flags, engine, reqid } */
function snmpParse(q) {
  const top = berRead(q, 0);
  if (!top || top.tag !== 0x30) return null;
  const f = berList(top.v);
  if (!f || f.length < 3 || f[0].tag !== 2) return null;
  const ver = intOf(f[0].v);
  if (ver === 0 || ver === 1) {
    const pf = f[1].tag === 4 && berList(f[2].v);
    if (!pf || pf.length < 4) return null;
    const vbs = (berList(pf[3].v) || []).map((x) => { const y = berList(x.v); return y && y[0] && y[0].tag === 6 ? oidDec(y[0].v) : null; });
    if (vbs.includes(null)) return null;
    return { ver, community: f[1].v, pdu: f[2].tag, reqid: pf[0].v, oids: vbs };
  }
  if (ver === 3 && f.length >= 4) {
    const g = berList(f[1].v), usm = f[2].tag === 4 && berRead(f[2].v, 0), u = usm && berList(usm.v);
    if (!g || g.length < 4 || !u || u.length < 6) return null;
    // ScopedPDU：沒有加密的才看得到 request-id（加密的是 OCTET STRING）
    const sp = f[3].tag === 0x30 ? berList(f[3].v) : null, pdu = sp && sp[2] && berList(sp[2].v);
    return { ver: 3, msgId: g[0].v, flags: g[2].v.charCodeAt(0) || 0, engine: u[0].v, user: u[3].v, reqid: pdu && pdu[0] ? pdu[0].v : '\0' };
  }
  return null;
}

/** mibRows 的一列 → BER 的值 */
function rowVal(r) {
  const num = () => { const m = String(r.val).match(/\((\d+)\)|-?\d+/); return m ? +(m[1] ?? m[0]) : 0; };
  switch (r.type) {
    case 'STRING': return /ifPhysAddress/.test(r.name) ? ber(4, String(r.val).split(':').filter(Boolean).map((x) => C(parseInt(x, 16) & 255)).join('')) : ber(4, u8(r.val));
    case 'OID': return oidEnc(String(r.val).replace(/^SNMPv2-SMI::enterprises\./, '1.3.6.1.4.1.'));
    case 'Timeticks': return berUint(0x43, num());
    case 'Counter32': return berUint(0x41, num());
    case 'Gauge32': return berUint(0x42, num());
    case 'Counter64': return berUint(0x46, num());
    default: return berUint(2, num());
  }
}
/** net-snmp 在主機上：Ubuntu 的 snmpd.conf 預設 rocommunity public default -V systemonly（只看得到 system 群組） */
function hostMib(state, d) {
  const S = '1.3.6.1.2.1.1', host = hostOf(d);
  return [
    { oid: S + '.1.0', name: 'sysDescr', type: 'STRING', val: `Linux ${host} 6.8.0-45-generic #45-Ubuntu SMP PREEMPT_DYNAMIC Fri Aug 30 12:02:04 UTC 2024 x86_64` },
    { oid: S + '.2.0', name: 'sysObjectID', type: 'OID', val: 'SNMPv2-SMI::enterprises.8072.3.2.10' },
    { oid: S + '.3.0', name: 'sysUpTime', type: 'Timeticks', val: `(${Math.floor(uptimeOf(state, d) * 100)})` },
    { oid: S + '.4.0', name: 'sysContact', type: 'STRING', val: 'Me <me@example.org>' },
    { oid: S + '.5.0', name: 'sysName', type: 'STRING', val: host },
    { oid: S + '.6.0', name: 'sysLocation', type: 'STRING', val: 'Sitting on the Dock of the Bay' },
    { oid: S + '.7.0', name: 'sysServices', type: 'INTEGER', val: '72' },
  ];
}
/** v1 / v2c 的 Get / GetNext：v1 找不到是 noSuchName（error-index 指到那一個），v2c 是 noSuchObject / endOfMibView */
function snmpGet(m, rows) {
  const vbs = [];
  let err = 0, idx = 0;
  m.oids.forEach((oid, k) => {
    let r = null;
    if (m.pdu === 0xa0) r = rows.find((x) => x.oid === oid) || null;
    else if (m.pdu === 0xa1 || m.pdu === 0xa5) r = rows.find((x) => cmpOid(x.oid, oid) > 0) || null;
    if (r) { vbs.push(ber(0x30, oidEnc(r.oid) + rowVal(r))); return; }
    if (m.ver === 0) { if (!err) { err = 2; idx = k + 1; } vbs.push(ber(0x30, oidEnc(oid) + '\x05\0')); return; }
    vbs.push(ber(0x30, oidEnc(oid) + (m.pdu === 0xa0 ? '\x80\0' : '\x82\0')));
  });
  const pdu = ber(0xa2, ber(2, m.reqid) + berUint(2, err) + berUint(2, idx) + ber(0x30, vbs.join('')));
  return ber(0x30, berUint(2, m.ver) + ber(4, m.community) + pdu);
}
/** SNMPv3 的探索（engine ID 是空的）：回 Report，usmStatsUnknownEngineIDs.0 加一（要求要設 reportable） */
function snmpReport(state, d, m, eng) {
  if (!(m.flags & 4)) return null;
  const cnt = ((state.dyn.snmpUnkEng ||= {})[d.id] = (((state.dyn.snmpUnkEng || {})[d.id]) || 0) + 1);
  const usm = ber(0x30, ber(4, eng.id) + berUint(2, eng.boots) + berUint(2, eng.time) + ber(4, '') + ber(4, '') + ber(4, ''));
  const vb = ber(0x30, ber(0x30, oidEnc('1.3.6.1.6.3.15.1.1.4.0') + berUint(0x41, cnt)));
  const scoped = ber(0x30, ber(4, eng.id) + ber(4, '') + ber(0xa8, ber(2, m.reqid) + berUint(2, 0) + berUint(2, 0) + vb));
  const global = ber(0x30, ber(2, m.msgId) + berUint(2, eng.max) + ber(4, '\0') + berUint(2, 3));
  return ber(0x30, berUint(2, 3) + global + ber(4, usm) + scoped);
}
/** 這台的 SNMP engine ID（RFC 3411 的格式：80 + 廠商的 enterprise 號碼 + 格式 + 內容） */
function engineOf(state, d) {
  const up = Math.floor(uptimeOf(state, d)), boots = 1 + (hash('boots/' + d.id) % 7);
  if (d.ups) return { id: '\x80\0\x01\x3e\x03' + nmcMac(d), boots, time: up, max: 1472 }; // APC（enterprise 318）的網路管理卡：MAC 格式
  const vendor = d.kind === 'host' || d.kind === 'server' ? 'net-snmp' : (CATALOG[d.model] || {}).vendor;
  if (vendor === 'Cisco') {
    const i = d.ifaces.find((x) => x.bind && x.bind.t === 'port'), mac = i ? ifaceMac(d, i) : macOf(d.id, (d.ports[0] || {}).id || 'base', d.model);
    return { id: '\x80\0\0\x09\x03\0' + String(mac).split(':').map((x) => C(parseInt(x, 16))).join(''), boots, time: up, max: 1500 };
  }
  if (vendor === 'Fortinet' || d.kind === 'firewall') return { id: '\x80\0\x30\x44\x04' + serialOf(d), boots, time: up, max: 65507 };
  if (vendor === 'Juniper') { const ip = (d.ifaces.find((x) => x.rt && x.rt.ip != null) || {}).rt; return { id: '\x80\0\x0a\x4c\x01' + be32(ip ? ip.ip >>> 0 : 0), boots, time: up, max: 65507 }; }
  // net-snmp：80001f88 80 + 4 個亂數位元組 + 4 個位元組的建立時間（第一次啟動時寫進 /var/lib/snmp/snmpd.conf）
  return { id: '\x80\0\x1f\x88\x80' + noise('engine/' + d.id, 4) + be32((SIM_EPOCH / 1000 - 86400 * (30 + jit('eng/' + d.id, 300))) >>> 0), boots, time: up, max: 65507 };
}

/** APC 網路管理卡（NMC2）的 MAC */
const nmcMac = (d) => String(macOf(d.id, (d.ports[0] || {}).id || 'mgmt', d.model)).split(':').map((x) => C(parseInt(x, 16))).join('');
/**
 * APC 的網路管理卡（Smart-UPS 上的 NMC2）有自己的 SNMP 代理（不是 net-snmp）：出廠是 SNMPv1 開著、public 可以讀；
 * v3 的探索回 APC（enterprise 318）的 engine ID。system 群組的 sysName 是管理卡上設的名稱
 */
function nmcSnmp(state, d, q) {
  const m = snmpParse(q);
  if (!m) return { silent: `${d.name} 的網路管理卡收到的不是 SNMP 訊息，丟掉` };
  if (m.ver === 3) {
    if (m.engine) return { silent: `${d.name}：SNMPv3 的使用者驗證這個模擬只做到探索` };
    const r = snmpReport(state, d, m, engineOf(state, d));
    return r ? { d: r } : { silent: 'SNMPv3 的探索沒有設 reportable 旗標' };
  }
  if (m.community !== 'public') return { silent: `${d.name} 的網路管理卡：community「${m.community}」不對，丟掉（送一個 authenticationFailure Trap）` };
  const S = '1.3.6.1.2.1.1', mac = Array.from(nmcMac(d), (c) => c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')).join('');
  const rows = [
    { oid: S + '.1.0', name: 'sysDescr', type: 'STRING', val: `APC Web/SNMP Management Card (MB:v4.1.0 PF:v6.9.6 PN:apc_hw05_aos_696.bin AF1:v6.9.6 AN1:apc_hw05_sumx_696.bin MN:AP9631 HR:05 SN: 5A${mac.slice(6)}10 MD:01/12/2023)` },
    { oid: S + '.2.0', name: 'sysObjectID', type: 'OID', val: 'SNMPv2-SMI::enterprises.318.1.3.27' },
    { oid: S + '.3.0', name: 'sysUpTime', type: 'Timeticks', val: `(${Math.floor(uptimeOf(state, d) * 100)})` },
    { oid: S + '.4.0', name: 'sysContact', type: 'STRING', val: 'Unknown' },
    { oid: S + '.5.0', name: 'sysName', type: 'STRING', val: d.name },
    { oid: S + '.6.0', name: 'sysLocation', type: 'STRING', val: 'Unknown' },
    { oid: S + '.7.0', name: 'sysServices', type: 'INTEGER', val: '72' },
  ];
  return { d: snmpGet(m, rows) };
}

// ───────────────────────── 其他協定 ─────────────────────────
/** NetBIOS 的名稱（16 個位元組的第一層編碼的反過來：每兩個字母一個位元組） */
function nbDecode(s) {
  let out = '';
  for (let i = 0; i + 1 < s.length; i += 2) out += C(((s.charCodeAt(i) - 65) << 4) | (s.charCodeAt(i + 1) - 65));
  return out;
}
/**
 * Samba 的 nmbd 回 Node Status（process_node_status_request）：自己的名稱放最前面（status_compare），其他照名稱排；
 * 每個名稱 15 個字元補空白、1 個位元組的類型、2 個位元組的旗標（B 節點、ACTIVE；群組名稱多一個 G）。後面的統計資料都是 0（Samba 沒有 MAC）
 */
function nmbdStatus(d, q) {
  if (q.length < 50) return { silent: 'nmbd：封包太短，不是 NetBIOS 名稱服務的要求' };
  const flags = u16(q, 2);
  if (flags & 0x8000 || (flags >> 11) & 15 || u16(q, 4) !== 1 || q.charCodeAt(12) !== 32) return { silent: 'nmbd：不是名稱查詢，不回' };
  const qtype = u16(q, 46), name = nbDecode(q.slice(13, 45));
  const nb = hostOf(d).split('.')[0].toUpperCase().slice(0, 15), wg = 'WORKGROUP';
  if (qtype !== 0x21) return { silent: 'nmbd：nmap 問的不是 Node Status' };
  if (name[0] !== '*' && name.slice(0, 15).trim() !== nb) return { silent: `nmbd：問的名稱「${name.slice(0, 15).trim()}」不是這台的，不回` };
  const ent = (n, t, grp) => n.padEnd(15, ' ') + C(t) + (grp ? '\x84\0' : '\x04\0');
  const names = [ent(nb, 0x00), ent(nb, 0x03), ent(nb, 0x20), ent('\x01\x02__MSBROWSE__\x02', 0x01, true), ent(wg, 0x00, true), ent(wg, 0x1d), ent(wg, 0x1e, true)];
  const rdata = C(names.length) + names.join('') + Z(46);
  return { d: q.slice(0, 2) + '\x84\0' + '\0\0\0\x01\0\0\0\0' + q.slice(12, 46) + '\0\x21\0\x01' + Z(4) + be16(rdata.length) + rdata };
}
/** ONC RPC 的程式（rpcbind、rpc.mountd、rpc.statd、lockd）收到 UDP 的呼叫：見 engine/oncrpc.js */
const RPC_COMM = { rpcbind: 'rpcbind', mountd: 'rpc.mountd', statd: 'rpc.statd', notify: 'rpc.statd', lockd: 'lockd' };
function rpcUdp(state, d, who, q, e, nowMs) {
  const r = rpcAnswer(who, q, { dev: d, state, netid: 'udp', src: e.src, sport: e.sport, nowMs });
  if (r != null) return { d: r };
  const c = rpcCall(q), name = RPC_COMM[who] || who;
  if (who === 'notify') return { silent: 'rpc.statd 的這個埠（保留埠）是它送 SM_NOTIFY 給別台用的：只收那些通知的回覆，別的丟掉' };
  if (!c || c.bad) return { silent: `${name}：不是 ONC RPC 的呼叫（標頭解不開），丟掉` };
  if (who === 'rpcbind') return { silent: 'rpcbind 的 CALLIT（替別人轉呼叫）：Ubuntu 的 rpcbind 預設沒有開 remote calls（要加 -r），什麼都不回' };
  return { silent: `${name} 不回這個呼叫` };
}
/** tftpd-hpa：每個要求 fork 一個子程序，綁一個新的埠（ip_local_port_range 32768 – 60999）再 connect 回去；RRQ / WRQ 以外的直接結束 */
function tftpdHpa(d, q, env) {
  if (q.length < 4) return { silent: 'in.tftpd：太短，不是 TFTP 的要求' };
  const op = u16(q, 0);
  if (op !== 1 && op !== 2) return { silent: `in.tftpd 收到 opcode ${op}：只處理讀（RRQ）與寫（WRQ），子程序什麼都不回就結束` };
  const sport = 32768 + (hash(`tftp/${d.id}/${env.src}/${env.sport}/${q}`) % 28232);
  // dis：Wireshark 從 RRQ 記得這段對話（tftp 的 conversation），從新的埠回來的也認得是 TFTP
  const nak = (code, msg) => ({ d: '\0\x05' + be16(code) + msg + '\0', sport, dis: 'TFTP' });
  const z1 = q.indexOf('\0', 2), z2 = z1 < 0 ? -1 : q.indexOf('\0', z1 + 1);
  if (z1 < 0 || z2 < 0) return nak(4, 'Request not null-terminated');
  const mode = q.slice(z1 + 1, z2).toLowerCase();
  if (mode !== 'octet' && mode !== 'netascii') return nak(4, 'Unknown mode');
  // --secure：檔名都在 /srv/tftp 底下；沒有 --create，寫入的檔案要先存在而且大家都能寫
  if (op === 2) return nak(2, 'Access violation');
  return nak(1, 'File not found');
}
// ───────────────────────── DTLS ─────────────────────────
const be24 = (n) => C((n >> 16) & 255, (n >> 8) & 255, n & 255);
/** 一筆 DTLS 紀錄：種類、版本、epoch、48 位元的序號、長度、內容 */
const dtlsRec = (type, ver, epoch, seq, body) => C(type) + be16(ver) + be16(epoch) + be16(0) + be32(seq) + be16(body.length) + body;
/** 一個沒有分段的 DTLS 交握訊息：種類、長度、message_seq、fragment_offset 0、fragment_length 等於長度 */
const dtlsHs = (type, mseq, body) => C(type) + be24(body.length) + be16(mseq) + be24(0) + be24(body.length) + body;
/** 一個資料包裡的 DTLS 紀錄（OpenSSL 一次送一整批，好幾筆放同一個資料包）；格式不對是 null */
export function dtlsRecords(q) {
  const out = [];
  let p = 0;
  while (p + 13 <= q.length) {
    const len = u16(q, p + 11);
    if ((q.charCodeAt(p + 1) & 255) !== 0xfe || p + 13 + len > q.length) return null;
    out.push({ type: q.charCodeAt(p) & 255, ver: u16(q, p + 1), epoch: u16(q, p + 3), seq: u16(q, p + 9), body: q.slice(p + 13, p + 13 + len) });
    p += 13 + len;
  }
  return out.length && p === q.length ? out : null;
}
// OpenSSL 3.0 的預設（cipher list DEFAULT、DTLS 沒有 TLS 1.3 的套件）：套件、supported_groups、signature_algorithms 的順序
const DTLS_SUITES = [0xc02c, 0xc030, 0x009f, 0xcca9, 0xcca8, 0xccaa, 0xc02b, 0xc02f, 0x009e, 0xc024, 0xc028, 0x006b, 0xc023, 0xc027, 0x0067, 0xc00a, 0xc014, 0x0039, 0xc009, 0xc013, 0x0033, 0x009d, 0x009c, 0x003d, 0x003c, 0x0035, 0x002f, 0x00ff];
const DTLS_GROUPS = [0x1d, 0x17, 0x1e, 0x19, 0x18, 0x100, 0x101, 0x102, 0x103, 0x104];
const DTLS_SIGALGS = [0x0403, 0x0503, 0x0603, 0x0807, 0x0808, 0x0809, 0x080a, 0x080b, 0x0804, 0x0805, 0x0806, 0x0401, 0x0501, 0x0601, 0x0303, 0x0301, 0x0302, 0x0402, 0x0502, 0x0602];
const list16 = (xs) => { const b = xs.map(be16).join(''); return be16(b.length) + b; };
const ext = (t, b) => be16(t) + be16(b.length) + b;
/**
 * nmap 的 DTLS 連線（nsock_pool_dtls_init：DTLS_client_method、cipher list DEFAULT、不加 padding 免得 ClientHello 被分段）用 OpenSSL 3.0 送的 ClientHello。
 * 第一次沒有 cookie，記錄層的版本是 DTLS 1.0（0xfeff）；收到 HelloVerifyRequest 之後帶著 cookie 再送一次（紀錄序號與 message_seq 都是 1）。
 * 用 IP 位址連線所以沒有 SNI
 */
export function dtlsClientHello(seed, cookie = '') {
  const n = cookie ? 1 : 0;
  const exts = ext(0x0b, '\x03\x00\x01\x02') + ext(0x0a, list16(DTLS_GROUPS)) + ext(0x23, '') + ext(0x16, '') + ext(0x17, '') + ext(0x0d, list16(DTLS_SIGALGS));
  const body = '\xfe\xfd' + noise('cr/' + seed, 32) + '\0' + C(cookie.length) + cookie + list16(DTLS_SUITES) + '\x01\0' + be16(exts.length) + exts;
  return dtlsRec(0x16, 0xfeff, 0, n, dtlsHs(1, n, body));
}
/**
 * 伺服器要用戶端憑證時，nmap（沒有憑證）的第二批：空的 Certificate、ClientKeyExchange（X25519 的公鑰）、ChangeCipherSpec、
 * 加密過的 Finished（epoch 1：8 個位元組的 explicit nonce＋24＋16 個位元組的 GCM 標籤）
 */
export function dtlsClientFlight(seed) {
  return dtlsRec(0x16, 0xfefd, 0, 2, dtlsHs(11, 2, '\0\0\0')) + dtlsRec(0x16, 0xfefd, 0, 3, dtlsHs(16, 3, C(32) + noise('ck/' + seed, 32)))
    + dtlsRec(0x14, 0xfefd, 0, 4, '\x01') + dtlsRec(0x16, 0xfefd, 1, 0, noise('cf/' + seed, 48));
}
/** ClientHello 裡的 cookie（沒有就是 ''）；不是 ClientHello 是 null */
function helloCookie(r) {
  const h = r.body;
  if (r.type !== 0x16 || h.length < 12 + 35 || h.charCodeAt(0) !== 1) return null;
  let p = 12 + 34;
  p += 1 + h.charCodeAt(p);
  if (p >= h.length) return null;
  return h.slice(p + 1, p + 1 + h.charCodeAt(p));
}
/**
 * Cisco SD-WAN 的控制器（vBond / vSmart / vManage）的 vdaemon：DTLS 1.2，有 cookie 交換，而且一定要用戶端憑證（控制連線是雙向的憑證驗證）。
 * 沒有 cookie 的 ClientHello 先回 HelloVerifyRequest（記錄層與內容的版本都是 DTLS 1.0、紀錄序號照抄對方的）；
 * cookie 對了才回整批（ServerHello、Certificate、ServerKeyExchange、CertificateRequest、ServerHelloDone，放在同一個資料包）；
 * 用戶端送來空的 Certificate 就回致命的 handshake_failure 警告（OpenSSL：peer did not return a certificate）
 */
function vdaemonDtls(d, q, env) {
  const recs = dtlsRecords(q);
  if (!recs) return { silent: 'vdaemon：不是 DTLS 的紀錄，丟掉' };
  const r = recs[0], cookie = helloCookie(r), want = noise(`hvr/${d.id}/${env.src}/${env.sport}`, 20);
  if (cookie != null && cookie !== want) {
    const body = '\xfe\xff' + C(20) + want;
    return { d: dtlsRec(0x16, 0xfeff, 0, r.seq, dtlsHs(3, 0, body)) };
  }
  if (cookie != null) {
    const seed = `${d.id}/${env.src}/${env.sport}`, seq = r.seq;
    // ServerHello：選 ECDHE-RSA-AES256-GCM-SHA384（控制器的憑證是 RSA）；renegotiation_info、ec_point_formats、session_ticket、extended_master_secret
    const shx = ext(0xff01, '\0') + ext(0x0b, '\x03\x00\x01\x02') + ext(0x23, '') + ext(0x17, '');
    const sh = '\xfe\xfd' + noise('sr/' + seed, 32) + C(32) + noise('sid/' + seed, 32) + '\xc0\x30\0' + be16(shx.length) + shx;
    const der = '\x30\x82' + be16(860) + noise('crt/' + d.id, 860);
    const cert = be24(der.length + 3) + be24(der.length) + der;
    const ske = '\x03\0\x1d' + C(32) + noise('ske/' + seed, 32) + '\x08\x04' + be16(256) + noise('sig/' + seed, 256);
    const cr = '\x03\x01\x02\x40' + list16([0x0403, 0x0503, 0x0603, 0x0804, 0x0805, 0x0806, 0x0401, 0x0501, 0x0601]) + '\0\0';
    return { d: dtlsRec(0x16, 0xfefd, 0, seq, dtlsHs(2, 1, sh)) + dtlsRec(0x16, 0xfefd, 0, seq + 1, dtlsHs(11, 2, cert)) + dtlsRec(0x16, 0xfefd, 0, seq + 2, dtlsHs(12, 3, ske))
      + dtlsRec(0x16, 0xfefd, 0, seq + 3, dtlsHs(13, 4, cr)) + dtlsRec(0x16, 0xfefd, 0, seq + 4, dtlsHs(14, 5, '')) };
  }
  if (r.type === 0x16 && r.body.charCodeAt(0) === 11) {
    const certs = r.body.length >= 15 ? (r.body.charCodeAt(12) << 16) | u16(r.body, 13) : -1;
    if (certs === 0) return { d: dtlsRec(0x15, 0xfefd, 0, 6, '\x02\x28') };
    return { silent: 'vdaemon：用戶端的憑證不是控制器信任的 CA 簽的（這個模擬的 nmap 沒有憑證）' };
  }
  return { silent: 'vdaemon：還沒有交握的對方送來的不是 ClientHello，丟掉' };
}

// ───────────────────────── SIP ─────────────────────────
/** SIP 要求的開頭與標頭（第一個 Via） */
function sipReq(b) {
  const end = b.indexOf('\r\n\r\n');
  const req = end < 0 ? b : b.slice(0, end);
  const m = req.match(/^([A-Z]+) (\S+) SIP\/2\.0\r\n/);
  if (!m) return null;
  const h = (k) => ((req.match(new RegExp(`^${k}:[ \\t]*(.*)$`, 'im')) || [])[1] || '').replace(/\r$/, '');
  return { method: m[1], uri: m[2], h };
}
/**
 * PJSIP 的 Via：sent-by 之後依序是 rport、received、branch、其他參數（pjsip_via_hdr_print）。
 * 要求裡有 rport（RFC 3581）就填上來源埠；received 填看到的來源位址
 */
export function pjsipVia(via, src, sport) {
  const m = String(via).match(/^(\S+\s+[^;]+)(.*)$/);
  if (!m) return via;
  const ps = m[2].split(';').filter(Boolean), get = (k) => ps.find((p) => p.split('=')[0].toLowerCase() === k);
  const rport = get('rport'), branch = get('branch');
  const rest = ps.filter((p) => !['rport', 'received', 'branch'].includes(p.split('=')[0].toLowerCase()));
  return m[1] + (rport != null ? `;rport=${sport}` : '') + `;received=${src}` + (branch ? ';' + branch : '') + rest.map((p) => ';' + p).join('');
}
/** Asterisk 20（chan_pjsip）回 OPTIONS：200 OK，To 加上 PJSIP 產生的 tag（Asterisk 的 UUID），Server 是 Asterisk PBX 與版本 */
export function pjsipOptions(b, src, sport, ver) {
  const r = sipReq(b);
  if (!r) return null;
  const tag = [8, 4, 4, 4, 12].map((n, k) => Array.from(noise(`tag/${r.h('Call-ID')}/${k}`, n), (c) => (c.charCodeAt(0) & 15).toString(16)).join('')).join('-');
  return ['SIP/2.0 200 OK', `Via: ${pjsipVia(r.h('Via'), src, sport)}`, `Call-ID: ${r.h('Call-ID')}`, `From: ${r.h('From')}`, `To: ${r.h('To')};tag=${tag}`, `CSeq: ${r.h('CSeq')}`,
    'Accept: application/sdp, application/dialog-info+xml, application/simple-message-summary, application/xpidf+xml, application/cpim-pidf+xml, application/pidf+xml, application/pidf+xml, application/dialog-info+xml, application/simple-message-summary, message/sipfrag;version=2.0',
    'Allow: OPTIONS, REGISTER, SUBSCRIBE, NOTIFY, PUBLISH, INVITE, ACK, BYE, CANCEL, UPDATE, PRACK, MESSAGE, REFER', 'Supported: 100rel, timer, replaces, norefersub, histinfo', 'Accept-Encoding: text/plain', 'Accept-Language: en',
    `Server: Asterisk PBX ${ver}`, 'Content-Length:  0', '', ''].join('\r\n');
}
/** 雲端總機業者的 SBC：OPTIONS 回 200 OK（拿來當保活），不帶 Server 標頭；Via 照 RFC 3581 把 rport 填上、後面加 received */
function sbcOptions(b, src, sport) {
  const r = sipReq(b);
  if (!r) return null;
  const via = r.h('Via').replace(/;rport(?=;|$)/i, `;rport=${sport}`) + `;received=${src}`;
  return ['SIP/2.0 200 OK', `Via: ${via}`, `From: ${r.h('From')}`, `To: ${r.h('To')};tag=${noise('sbc/' + r.h('Call-ID'), 6).split('').map((c) => (c.charCodeAt(0) & 15).toString(16)).join('')}`, `Call-ID: ${r.h('Call-ID')}`, `CSeq: ${r.h('CSeq')}`, 'Content-Length: 0', '', ''].join('\r\n');
}

// ───────────────────────── 哪一個程式在聽 ─────────────────────────
/** ISAKMP 封包的 SA 酬載：第一個提案與它的每個轉換 { num, a（屬性：類型 → 數值）, raw（整個轉換酬載） }；解不開是 null */
function ikeSaOf(q) {
  if (q.charCodeAt(16) !== 1 || q.length < 28 + 4) return null;
  const sa = q.slice(28, 28 + u16(q, 30));
  if (sa.length < 20) return null;
  const pLen = u16(sa, 14), prop = sa.slice(12, 12 + pLen), spi = prop.charCodeAt(6), n = prop.charCodeAt(7);
  if (prop.length < 8 || prop.charCodeAt(5) !== 1) return null;
  const trs = [];
  for (let o = 8 + spi, k = 0; k < n && o + 8 <= prop.length; k++) {
    const len = u16(prop, o + 2), raw = prop.slice(o, o + len), a = {};
    if (len < 8 || raw.length < len) return null;
    for (let i = 8; i + 4 <= len;) {
      const t = u16(raw, i);
      if (t & 0x8000) { a[t & 0x7fff] = u16(raw, i + 2); i += 4; } else { const l = u16(raw, i + 2); a[t] = raw.slice(i + 4, i + 4 + l); i += 4 + l; }
    }
    trs.push({ num: raw.charCodeAt(4), a, raw });
    o += len;
  }
  return { propNum: prop.charCodeAt(4), trs };
}
// 屬性的數值（RFC 2409 附錄 A）：加密 1、雜湊 2、驗證 3（1 是預先共用金鑰）、DH 群組 4、金鑰長度 14
const IKE_ENC = { aes128: [7, 128], aes192: [7, 192], aes256: [7, 256], '3des': [5, null], des: [1, null] };
const IKE_HASH = { md5: 1, sha1: 2, sha256: 4, sha384: 5, sha512: 6 };
const ikeOk = (p, a) => { const e = IKE_ENC[p.enc] || []; return a[1] === e[0] && (a[14] ?? null) === e[1] && a[2] === IKE_HASH[p.hash] && a[3] === 1 && a[4] === +p.dh; };
// FortiOS 回 Main Mode 第二個訊息帶的 Vendor ID（DPD、FORTIGATE、FRAGMENTATION 兩種）；對方有送 NAT-T 的才會再回選好的 RFC 3947
const FGT_VIDS = ['afcad71368a1f1c96b8696fc77570100', '8299031757a36082c6a621de00000000', '4048b7d56ebce88525e7de7f00d6c2d3', '4048b7d56ebce88525e7de7f00d6c2d3c0000000'];
const hexBytes = (h) => h.match(/../g).map((x) => C(parseInt(x, 16))).join('');
/**
 * IKE（UDP 500 / 4500）：只理設定好的對端；陌生的來源直接丟掉。
 * IKEv1 的 Main Mode（第一個訊息）：從對方的轉換裡挑一個這台接受的（IOS 照 isakmp policy 的順序一個一個比對方的轉換；
 * FortiGate 照對方的轉換順序比自己的提案），挑到了回第二個訊息：SA 只留挑中的那個轉換，FortiGate 後面接 Vendor ID，
 * IOS 的 Vendor ID（Unity、DPD、XAUTH）要到第四個訊息才送。都不接受、或其他的交換（Aggressive Mode 等）回 NO-PROPOSAL-CHOSEN
 */
function ike(d, q, env) {
  const v = (d.vpns || []).find((x) => parseIp(String(x.peer || '')) === env.src);
  if (!v) return { silent: `${d.name} 的 IKE 只理設定好的 VPN 對端，${fmtIp(env.src)} 不是：直接丟掉，不回` };
  if (q.length < 28 || (q.charCodeAt(17) & 0xf0) !== 0x10) return { silent: `${d.name} 收到的不是 IKEv1 的封包，丟掉` };
  const notify = '\0\0' + be16(12) + be32(1) + '\x01\0' + be16(14);
  const no = { d: q.slice(0, 8) + Z(8) + '\x0b\x10\x05\0' + Z(4) + be32(28 + notify.length) + notify };
  const vendor = (CATALOG[d.model] || {}).vendor, props = ikeV1Props(d, v);
  if (q.charCodeAt(18) !== 2 || !props || (vendor !== 'Fortinet' && vendor !== 'Cisco')) return no;
  const sa = ikeSaOf(q);
  if (!sa) return no;
  let pick = null;
  if (vendor === 'Cisco') { for (const p of props) { pick = sa.trs.find((t) => ikeOk(p, t.a)); if (pick) break; } }
  else pick = sa.trs.find((t) => props.some((p) => ikeOk(p, t.a)));
  if (!pick) return no;
  const vids = vendor === 'Fortinet' ? FGT_VIDS.map(hexBytes) : [];
  const tr = '\0' + pick.raw.slice(1);
  const prop = '\0\0' + be16(8 + tr.length) + C(sa.propNum, 1, 0, 1) + tr;
  let body = C(vids.length ? 13 : 0, 0) + be16(12 + prop.length) + be32(1) + be32(1) + prop;
  vids.forEach((x, i) => { body += C(i < vids.length - 1 ? 13 : 0, 0) + be16(4 + x.length) + x; });
  return { d: q.slice(0, 8) + noise('ikeR/' + d.id + '/' + q.slice(0, 8), 8) + '\x01\x10\x02\0' + Z(4) + be32(28 + body.length) + body };
}

const DNS_NAME = { '8.8.8.8': 'google', '8.8.4.4': 'google', '1.1.1.1': 'cloudflare', '1.0.0.1': 'cloudflare' };

/** 收到這個 UDP 資料包的程式怎麼回（見檔案開頭） */
export function udpServe(state, devId, dst, port, data, env = {}) {
  const d = state.devices[devId];
  if (!d) return { silent: '沒有這台設備' };
  const src = env.src != null ? env.src >>> 0 : 0, srcS = fmtIp(src), e = { src, sport: env.sport || 0 };
  const wall = SIM_EPOCH + (state.clock || 0) * 1000;
  const out = (key, r, why) => (r == null ? { key, silent: why } : typeof r === 'string' ? { key, d: r } : { key, ...r });
  // 網際網路上的主機
  if (d.kind === 'internet') {
    const ip = fmtIp(dst), h = (d.inet.hosts || []).find((x) => parseIp(x.ip) === dst) || {};
    if (port === 53) return out('resolver', resolverAnswer(data, DNS_NAME[ip] === 'cloudflare'), `${h.name || ip} 看不懂這個封包（不是 DNS 的查詢），丟掉`);
    if (port === 123 && ip === INET_NTP) {
      return out('gntp', ntpAnswer(data, { li: 0, stratum: 1, refid: 'GOOG', prec: -20, rdelay: 0, rdisp: (10 + jit('gd' + state.clock, 40)) / 65536, refMs: wall - 1000 * (1 + jit('gr' + Math.floor(state.clock), 14)), nowMs: wall }),
        'time.google.com 只回答 client 模式（mode 3）的要求，其他的丟掉');
    }
    if (port === 5060) return out('sbc', sbcOptions(data, srcS, e.sport), `${h.name || ip} 收到的不是 SIP 的要求，丟掉`);
    return { key: 'unknown', silent: `${h.name || ip} 在 UDP ${port} 上的程式看不懂這個內容，不回` };
  }
  // 網路設備（家用路由器、光纖數據機沒有 mgmt）
  if (d.kind !== 'host' && d.kind !== 'server') {
    if (port === 161) {
      if (!d.mgmt || !agentOn(d)) return { key: 'snmp', silent: `${d.name} 的 SNMP 代理沒有開` };
      const m = snmpParse(data);
      if (!m) return { key: 'snmp', silent: `${d.name} 的 SNMP 代理收到的不是 SNMP 訊息（ASN.1 解不開），丟掉（snmpInASNParseErrs 加一）` };
      if (m.ver === 3) {
        if (m.engine) return { key: 'snmp', silent: `${d.name}：SNMPv3 的使用者驗證這個模擬只做到探索（engine ID 是空的那一步）` };
        return out('snmp', snmpReport(state, d, m, engineOf(state, d)), 'SNMPv3 的探索沒有設 reportable 旗標：代理不回 Report');
      }
      const why = authorize(state, d, { ver: m.ver === 0 ? 'v1' : 'v2c', community: m.community }, src);
      if (why) return { key: 'snmp', silent: why };
      return { key: 'snmp', d: snmpGet(m, mibRows(state, d)) };
    }
    if (port === 123) {
      if (!d.rt || !d.rt.ntpServe) return { key: 'ntp', silent: `${d.name} 沒有替別人報時（沒有 ntp master，自己也還沒對好時）` };
      const n = ntpInfo(state, d), t = deviceTime(state, d).ms;
      const refid = n.synced && n.server != null ? be32(n.server >>> 0) : ip4('127.127.1.1');
      const x = { li: 0, stratum: n.stratum, refid, prec: -10, rdelay: n.synced ? (2 + jit('rd/' + d.id, 40)) / 1000 : 0, rdisp: (n.synced ? 20 : 10) / 1000 + jit('rp/' + d.id, 30) / 1000, refMs: t - 1000 * (n.synced ? n.when || 0 : 16), nowMs: t, poll: Math.max(4, data.charCodeAt(2) || 0) };
      return out('ios-ntp', ntpAnswer(data, x), `${d.name} 的 NTP 只回答 client 模式的要求：陌生的 symmetric active（mode 1）不建立關聯，丟掉`);
    }
    if (port === 53 && d.dnsProxy) return out('dnsmasq', dnsmasqAnswer(data, DNSMASQ[d.ont ? 'ont' : 'homerouter']), `${d.name} 的 dnsmasq 看不懂這個封包（不是 DNS 的查詢），丟掉`);
    if (port === 67) return { key: 'dhcpd', silent: `${d.name} 的 DHCP 伺服器對 DHCPINFORM 回的 DHCPACK 送到 ciaddr 的 68 埠：nmap 的探測把 ciaddr 填成 255.255.255.255，回答變成區網的廣播，不會回到 nmap 送出的那個埠` };
    if (port === 500 || port === 4500) return { key: 'ike', ...ike(d, data, e) };
    if (port === 1812 || port === 1813) return { key: 'radius', silent: `${d.name} 的 RADIUS 伺服器：要求沒有正確的 Message-Authenticator（不知道 shared secret），直接丟掉` };
    if (port === 5246 || port === 5247) return { key: 'capwap', silent: `${d.name} 的 CAPWAP 只理 AP 的 Discovery / Join Request，其他的丟掉` };
    if (port === 4789) return { key: 'vxlan', silent: `${d.name} 的 VXLAN：外層 UDP 裡不是 VXLAN 的標頭，丟掉` };
    if (port === 12346) return { key: 'sdwan', silent: `${d.name} 的 TLOC（UDP 12346）只跟控制器與其他 Edge 建 DTLS / IPsec，陌生的封包丟掉` };
    return { key: 'device', silent: `${d.name} 在 UDP ${port} 上的程式不回這個內容` };
  }
  // 主機與伺服器
  if (d.ups && port === 161) return { key: 'apc-nmc', ...nmcSnmp(state, d, data) };
  const rw = rpcDaemonAt(d, 'udp', port);
  if (rw) return { key: rw === 'notify' ? 'statd' : rw, ...rpcUdp(state, d, rw, data, e, wall) };
  const k = daemonOf(d, 'udp', port), host = hostOf(d);
  switch (k) {
    case 'named': return out('named', bindAnswer(data, VERS.bind, host), 'named 丟掉看不懂的封包（太短，或本身就是回應）');
    case 'chronyd': {
      // chronyd 4.5：向 time.google.com 對時（stratum 2）；client 回 server、陌生的 symmetric active 回 passive；poll 照抄對方的
      const x = { li: 0, stratum: 2, refid: ip4(INET_NTP), prec: -25, rdelay: (8 + jit('cd/' + d.id, 30)) / 1000, rdisp: (200 + jit('cp' + Math.floor((state.clock || 0) / NTP_POLL), 600)) / 1e6,
        refMs: wall - 1000 * (1 + jit('cr' + Math.floor((state.clock || 0) / NTP_POLL), 60)), nowMs: wall, passive: true };
      return out('chronyd', ntpAnswer(data, x), 'chronyd 丟掉不是 NTP 的封包（太短，或版本、模式不對）');
    }
    case 'snmpd': {
      const m = snmpParse(data);
      if (!m) return { key: 'snmpd', silent: 'snmpd 收到的不是 SNMP 訊息，丟掉（snmpInASNParseErrs 加一）' };
      if (m.ver === 3) {
        if (m.engine) return { key: 'snmpd', silent: 'snmpd：SNMPv3 的使用者驗證這個模擬只做到探索（engine ID 是空的那一步）' };
        return out('snmpd', snmpReport(state, d, m, engineOf(state, d)), 'SNMPv3 的探索沒有設 reportable 旗標：snmpd 不回 Report');
      }
      if (m.community !== 'public') return { key: 'snmpd', silent: `snmpd：community「${m.community}」不對（snmpd.conf 是 rocommunity public），直接丟掉，只記一筆 snmpInBadCommunityNames` };
      return { key: 'snmpd', d: snmpGet(m, hostMib(state, d)) };
    }
    case 'intftpd': return { key: 'in.tftpd', ...tftpdHpa(d, data, e) };
    case 'nmbd':
      if (port === 138) return { key: 'nmbd', silent: 'nmbd 的 138 埠是 NetBIOS 資料包服務（瀏覽清單的公告）：收到的不是給它的資料包，丟掉 —— 名稱查詢要送 137' };
      return { key: 'nmbd', ...nmbdStatus(d, data) };
    case 'asterisk':
      if (port === 5060) return out('asterisk', pjsipOptions(data, srcS, e.sport, VERS.asterisk), 'Asterisk 收到的不是 SIP 的要求，丟掉');
      return { key: 'asterisk', silent: 'Asterisk 的 RTP 埠：沒有在通話中，收到的封包丟掉' };
    case 'vdaemon': return { key: 'vdaemon', ...vdaemonDtls(d, data, e) };
    case 'rsyslogd': return { key: 'rsyslogd', silent: 'rsyslogd 只收 syslog 訊息，從來不回（收到的內容當成一筆紀錄）' };
    case 'snmptrapd': return { key: 'snmptrapd', silent: 'snmptrapd 只收 Trap：看不懂的封包丟掉，Trap 也不回（Inform 才回）' };
    case 'nfcapd': return { key: 'nfcapd', silent: 'nfcapd 只收 NetFlow 匯出的封包，從來不回' };
    case 'freeradius': return { key: 'freeradius', silent: `freeradius：${srcS} 不在 clients.conf 裡（Ignoring request from unknown client），丟掉` };
    default: return { key: k || 'unknown', silent: `${d.name} 在 UDP ${port} 上的程式收到看不懂的封包，不回` };
  }
}

