// nmap 7.94SVN 的服務偵測（-sV）：照 service_scan.cc 寫的。
//   探測的順序（NULL → 這個埠可能的探測 → 其他埠的探測，照 rarity 與 --version-intensity）、每個探測等多久（totalwaitms）、
//   tcpwrapped 的判斷（tcpwrappedms 之內被關掉）、soft match 之後只試認得那個服務的探測、比對到 ssl 就改用 SSL 重來一次、
//   比對用 nmap-service-probes 的 match 規則（engine/nmapprobes.js，工具從 nmap 的檔案產生），版本的樣板（$1、$P()、$SUBST()、$I()、cpe），
//   沒有比對到的服務的指紋（SF-Port…），以及輸出用的 VERSION 欄、Service Info、XML 的 <service>。
// 網路的部分（連線、送資料、收資料、關掉）交給 net（ui/nmap-svnet.js 走真的封包；產生器用的是直接呼叫伺服器模型的版本）。

import { pcre, LIMIT } from '../engine/pcre.js';

export const PS = { INITIAL: 0, NULLPROBE: 1, MATCHING: 2, NONMATCHING: 3, HARD: 4, SOFT: 5, NOMATCH: 6, TCPWRAPPED: 7, INCOMPLETE: 8, EXCLUDED: 9 };
const MAXFALLBACKS = 20;
export const NMAP_VERSION = '7.94SVN', NMAP_PLATFORM = 'x86_64-pc-linux-gnu';

// ───────────────────────── 探測的資料庫 ─────────────────────────

/** 「T:9100-9107」這種寫法（Exclude 指令；沒有 T: / U: 的埠兩種都算） */
function parseExclude(spec) {
  const out = { tcp: [], udp: [], sctp: [] };
  if (!spec) return out;
  let cur = null;
  for (let tok of spec.split(',')) {
    tok = tok.trim();
    const m = tok.match(/^([TUS]):(.*)$/);
    if (m) { cur = { T: 'tcp', U: 'udp', S: 'sctp' }[m[1]]; tok = m[2]; }
    const [a, b] = tok.split('-').map(Number);
    const r = [a, b == null || Number.isNaN(b) ? a : b];
    if (cur) out[cur].push(r); else { out.tcp.push(r); out.udp.push(r); }
  }
  return out;
}
const inRanges = (rs, port) => rs.some(([a, b]) => port >= a && port <= b);

/**
 * 從資料建好探測的資料庫（AllProbes）。data = { exclude, probes: [{ proto, name, q, rarity, ports, sslports, wait, wrap, fallback, matches, services? }] }，
 * match = { svc, re（nmap-service-probes 裡 m|…| 中間的字）, flags（i、s）, soft, line, p, v, i, h, o, d, cpe: [] }；比對用 engine/pcre.js（照 PCRE2 數步數）
 */
export function svDb(data) {
  const all = data.probes.map((p) => ({ ...p, matches: p.matches.map((m) => ({ ...m, rx: m.rx || pcre(m.re, m.flags || '') })) }));
  const nullProbe = all.find((p) => p.name === 'NULL' && p.proto === 'TCP') || null;
  const probes = all.filter((p) => p !== nullProbe);
  // AllProbes::getProbeByName：同一個協定的先找，找不到就不管協定（TCP 的 DNSVersionBindReqTCP 的 fallback 是 UDP 的 DNSVersionBindReq）
  const byName = (name, proto) => (proto === 'TCP' && nullProbe && name === nullProbe.name ? nullProbe : probes.find((p) => p.name === name && p.proto === proto) || probes.find((p) => p.name === name) || null);
  for (const p of all) {
    // detectedServices：這個探測自己的 match 認得的服務（soft match 之後決定要不要送）；產生器給的是完整的清單
    p.detected = new Set(p.services || p.matches.map((m) => m.svc));
    if (p === nullProbe) { p.fb = [p]; continue; }
    const fb = [p];
    if (p.fallback) for (const n of p.fallback.split(/[,\r\n\t ]+/).filter(Boolean).slice(0, MAXFALLBACKS - 2)) { const f = byName(n, p.proto); if (f) fb.push(f); }
    if (p.proto === 'TCP' && nullProbe) fb.push(nullProbe);
    p.fb = fb;
  }
  const ex = parseExclude(data.exclude);
  return { probes, nullProbe, all, excluded: (port, proto) => inRanges(ex[proto] || [], port), exclude: data.exclude };
}
const probable = (p, tunnel, port) => inRanges(tunnel === 'ssl' ? p.sslports : p.ports, port);

// ───────────────────────── 比對與版本樣板 ─────────────────────────

const isDigit = (c) => c >= '0' && c <= '9';
const isPrint = (c) => { const x = c.charCodeAt(0); return x >= 0x20 && x <= 0x7e; };
const isSpaceC = (c) => c === ' ' || c === '\t' || c === '\n' || c === '\v' || c === '\f' || c === '\r';
/** cstring_unescape：$SUBST 的字串參數 */
function unescapeC(s) {
  let r = '';
  for (let i = 0; i < s.length; i++) {
    if (s[i] !== '\\') { r += s[i]; continue; }
    const n = s[++i];
    if (n === 'x') { r += String.fromCharCode(parseInt(s.substr(i + 1, 2), 16)); i += 2; } else r += { 0: '\0', a: '\x07', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v' }[n] ?? n;
  }
  return r;
}
/** getsubstcommandargs：( 之後的參數，到 ) 為止 */
function substArgs(s, p) {
  const args = [];
  while (p < s.length && s[p] !== ')') {
    while (isSpaceC(s[p] || '')) p++;
    if (s[p] === ')') break;
    if (s[p] === '"') {
      let v = '';
      for (;;) {
        p++;
        if (p >= s.length) break;
        if (s[p] === '"' && (s[p - 1] !== '\\' || s[p - 2] === '\\')) break;
        v += s[p];
      }
      args.push(unescapeC(v));
      p++;
    } else {
      const m = s.slice(p).match(/^\s*([+-]?(?:0[xX][0-9a-fA-F]+|0[0-7]*|[1-9]\d*))/);
      if (!m) return null;
      args.push(parseInt(m[1].replace(/^([+-]?)0([0-7]+)$/, (x, sg, o) => sg + parseInt(o, 8)), m[1].match(/^[+-]?0[xX]/) ? 16 : 10));
      p += m[0].length;
    }
    const k = s.slice(p).search(/[,)]/);
    if (k < 0) return null;
    p += k;
    if (s[p] === ',') p++;
  }
  if (s[p] === ')') p++;
  return { args, end: p };
}
/** substvar：$1 這種，或 $P(1)、$SUBST(1,"_",".")、$I(1,">") */
function substVar(t, p, r) {
  p++;
  let cmd = '', args = null;
  if (!isDigit(t[p] || '')) {
    const k = t.indexOf('(', p);
    if (k < 0 || k === p || k - p >= 16) return null;
    cmd = t.slice(p, k);
    const a = substArgs(t, k + 1);
    if (!a || !a.args.length) return null;
    args = a.args; p = a.end;
  } else p++;
  const grp = (n) => (typeof n !== 'number' || n > 9 || n <= 0 || n >= r.length || r[n] == null ? null : r[n]);
  let out;
  if (!cmd) out = grp(Number(t[p - 1]));
  else if (cmd === 'P') { if (args.length !== 1) return null; const g = grp(args[0]); out = g == null ? null : [...g].filter(isPrint).join(''); }
  else if (cmd === 'SUBST') {
    if (args.length !== 3 || typeof args[1] !== 'string' || typeof args[2] !== 'string') return null;
    const g = grp(args[0]);
    if (g == null) return null;
    out = '';
    for (let i = 0; i < g.length;) { if (args[1] && g.startsWith(args[1], i)) { out += args[2]; i += args[1].length; } else out += g[i++]; }
  } else if (cmd === 'I') {
    if (args.length !== 2 || typeof args[1] !== 'string' || args[1].length !== 1) return null;
    const g = grp(args[0]);
    if (g == null || g.length > 8 || !'<>'.includes(args[1])) return null;
    let v = 0n;
    const b = [...g].map((c) => BigInt(c.charCodeAt(0)));
    for (const x of args[1] === '>' ? b : b.reverse()) v = (v << 8n) + x;
    out = v.toString();
  } else return null;
  return out == null ? null : { s: out, end: p };
}
/** CPE 裡不能直接放的字元換成 %XX、空白換成 _、英文字母改小寫 */
export const cpeSafe = (s) => [...s].map((c) => (':/?#[]@!$&\'()*+,;=%<>"'.includes(c) ? '%' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0') : isSpaceC(c) ? '_' : c >= 'A' && c <= 'Z' ? c.toLowerCase() : c)).join('');
/** dotmplsubst：把樣板裡的變數換掉（放不下就是 null），最後拿掉結尾的空白與逗號 */
function tmplSubst(tmpl, r, len, tf) {
  let out = '', i = 0;
  const trim = (s) => s.replace(/[ \t\n\v\f\r,]+$/, '');
  while (i < tmpl.length) {
    const k = tmpl.indexOf('$', i);
    if (k < 0) {
      for (; i < tmpl.length; i++) { if (out.length >= len - 1) return null; out += tmpl[i]; }
      return trim(out);
    }
    const lit = tmpl.slice(i, k);
    if (lit.length) { if (len - out.length <= lit.length - 1) return null; out += lit; }
    const v = substVar(tmpl, k, r);
    if (!v) return null;
    const s = tf ? tf(v.s) : v.s;
    if (out.length + s.length >= len - 1) return null;
    out += s;
    i = v.end;
  }
  if (out.length >= len - 1) return null;
  return trim(out);
}
const FIELDS = [['p', 'product', 80, 'Capture exceeds length?'], ['v', 'version', 80, 'Capture exceeds length?'], ['i', 'info', 256, 'Capture exceeds length?'], ['h', 'hostname', 80, 'Capture exceeds length?'], ['o', 'ostype', 32, 'Capture exceeds length?'], ['d', 'devicetype', 32, 'Too long?']];
/** 一條 match 規則比對到了：照樣板填出產品、版本… warn(訊息) 是 nmap 用 error() 印的警告 */
function details(m, r, buf, warn) {
  const md = { svc: m.svc, soft: !!m.soft, line: m.line };
  for (const [k, name, len, why] of FIELDS) {
    if (m[k] == null) continue;
    const s = tmplSubst(m[k], r, len, null);
    if (s == null) {
      const tail = k === 'p' || k === 'v' || k === 'i' ? `${k}/${m.p || ''}/${m.v || ''}/${m.i || ''}` : `${k}/${m[k]}/`;
      warn(`Warning: Servicescan failed to fill ${name === 'info' ? 'info' : name}_template (subjectlen: ${buf.length}, ${name}len: ${len}). ${why} Match string was line ${m.line}: ${tail}`);
    } else if (s) md[name] = s;
  }
  for (const c of m.cpe || []) {
    const part = c[5];
    if (!'aho'.includes(part)) { warn(`Warning: ignoring cpe:// template with unknown part '${isPrint(part || '.') ? part : '.'}' (0x${(part || '\0').charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')})`); continue; }
    const s = tmplSubst(c, r, 80, cpeSafe);
    if (s == null) { warn(`Warning: Servicescan failed to fill cpe_${part} (subjectlen: ${buf.length}, cpelen: 80). Too long? Match string was line ${m.line}: ${c}`); delete md['cpe_' + part]; } else if (s) md['cpe_' + part] = s;
  }
  return md;
}
/**
 * ServiceProbe::testMatch：這個探測的 match 規則照順序比，第一個比對到的（soft 也算）。from：從第幾條開始（產生器記得同樣的回應比到哪一條）。
 * 撞到 match limit（100000 步）的當成沒有比對到；lim(m)：-d 或 -vv 時印警告
 */
export function testMatch(probe, buf, warn = () => {}, hook = null, from = 0, lim = null) {
  const list = probe.matches;
  for (let k = from; k < list.length; k++) {
    const m = list[k], r = m.rx.exec(buf);
    if (r === LIMIT) { if (lim) lim(m); continue; }
    if (!r) continue;
    if (hook) hook(probe, m, k);
    return details(m, r, buf, warn);
  }
  return null;
}

// ───────────────────────── 指紋（SF-Port…） ─────────────────────────

const PUNCT = (x) => (x >= 0x21 && x <= 0x2f) || (x >= 0x3a && x <= 0x40) || (x >= 0x5b && x <= 0x60) || (x >= 0x7b && x <= 0x7e);
/** addToServiceFingerprint：74 個字元一行（接下來的行以 SF: 開頭），回應最多記 900 個位元組（-d 是 1300），整個指紋超過 2200 個字元（-d 是 10000）就不再加 */
function fpAdd(svc, probeName, resp, S) {
  if (svc.fp.length > (S.debugging ? 10000 : 2200)) return;
  const used = Math.min(resp.length, S.debugging ? 1300 : 900);
  let s = svc.fp;
  const ch = (c) => { if (s.length % 75 === 74) s += '\nSF:'; s += c; };
  const str = (t) => { for (const c of t) ch(c); };
  if (!s.length) {
    const md = S.monthDay(S.now()), sec = Math.floor(S.epoch(S.now()));
    str(`SF-Port${svc.port}-${svc.proto.toUpperCase()}:V=${NMAP_VERSION}${svc.tunnel === 'ssl' ? '%T=SSL' : ''}%I=${S.intensity}%D=${md}%Time=${sec.toString(16).toUpperCase()}%P=${NMAP_PLATFORM}`);
  }
  str(`%r(${probeName},${resp.length.toString(16).toUpperCase()},"`);
  for (let i = 0; i < used; i++) {
    const c = resp[i], x = c.charCodeAt(0);
    if ((x >= 0x30 && x <= 0x39) || (x >= 0x41 && x <= 0x5a) || (x >= 0x61 && x <= 0x7a)) ch(c);
    else if (x === 0) str(i + 1 >= used || !isDigit(resp[i + 1]) ? '\\0' : '\\x00');
    else if ('\\?"[]().*+$^|'.includes(c)) { ch('\\'); ch(c); }
    else if (PUNCT(x)) ch(c);
    else if (c === '\r') str('\\r');
    else if (c === '\n') str('\\n');
    else if (c === '\t') str('\\t');
    else str('\\x' + x.toString(16).padStart(2, '0'));
  }
  ch('"'); ch(')');
  svc.fp = s;
}

// ───────────────────────── 服務偵測（service_scan） ─────────────────────────

/**
 * 跑一次服務偵測：產生器，yield 下一個事件的時間（呼叫的人睡到那時候再 next()），結束時回傳 { end }。
 * S = {
 *   db, svcs: [{ host, ip（字串）, port, proto }], start（開始的時間，秒）, intensity, par（同時幾個）, versionTrace, debugging,
 *   net: { connect(iod, t, ssl) → { at, ok, status, errno }, send(iod, data, t), close(iod, t, rst) }（net.io 會被設成 { at, push }：伺服器的回應排進來）,
 *   plain(t, 文字)（LOG_PLAIN）、err(t, 文字)（stderr）、out(t, 文字)（stdout）、adjust(svc, t)（UDP 的 open|filtered 收到回應變成 open）、
 *   progress(已完成的比例, t)、done(svc, t)（一個服務做完了）、timedOut(host, t)、started(host, t)（開始送這台主機的探測：主機的時鐘開始走）、epoch(t)（秒）、monthDay(t)（「12/16」）, hook（產生器記下比對到的規則）,
 *   early(host) → [[埠, 內容], …]（-sU 收到的 UDP 回應，照收到的順序：EarlySvcResponse）
 * }
 * svcs 的每一項跑完會多出：state、tunnel、matched、P（產品…）、fp（指紋）
 */
export function* serviceScan(S) {
  const { db } = S;
  const N = db.probes.length;
  let now = S.start;
  S.now = () => now;
  const Q = [];
  let qs = 0;
  const at = (t, fn) => { Q.push({ t: Math.max(t, now), s: qs++, fn }); };
  const remaining = [...S.svcs], inprog = [], finished = [], iods = new Set();
  let iodSeq = 0, evSerial = 1, warnLow = true;
  const warn = (text) => S.err(now, text);
  const limWarn = (m) => { if (S.debugging || S.verbose > 1) warn(`Warning: Hit PCRE_ERROR_MATCHLIMIT when probing for service ${m.svc} with the regex '${m.re}'`); };
  // nsock 的紀錄（--version-trace 或 -d2 以上：NSOCK INFO）；事件編號是 (序號 << 3) | 種類（CONNECT 0、SSL-CONNECT 1、READ 2、WRITE 3）
  const L = (fn, msg) => { const tr = S.nsock; if (tr) tr(now, fn, msg); };
  const CB = 'nsock_trace_handler_callback';
  const eid = (type) => (evSerial++ << 3) | type;
  const peer = (iod) => `${iod.svc.ip}:${iod.svc.port}`;
  const ERRNO = { ECONNREFUSED: 111, ECONNRESET: 104, EHOSTUNREACH: 113, ENETUNREACH: 101, ETIMEDOUT: 110, EPIPE: 32, ECONNABORTED: 103, EHOSTDOWN: 112, ENONET: 64, EIO: 5 };
  const STRERR = { ECONNREFUSED: 'Connection refused', ECONNRESET: 'Connection reset by peer', EHOSTUNREACH: 'No route to host', ENETUNREACH: 'Network is unreachable', ETIMEDOUT: 'Connection timed out', EPIPE: 'Broken pipe', ECONNABORTED: 'Software caused connection abort', EHOSTDOWN: 'Host is down', ENONET: 'Machine is not on the network', EIO: 'Input/output error' };
  const errStr = (e) => (e ? `[${STRERR[e] || e} (${ERRNO[e] || 0})] ` : '');
  const shown = (d) => (d.length < 80 ? ': ' + [...d].map((c) => (isPrint(c) ? c : '.')).join('') : '');

  for (const svc of S.svcs) Object.assign(svc, { state: PS.INITIAL, tunnel: 'none', idx: -1, soft: false, matched: null, P: {}, resp: '', fp: '', exec: now, wrap: true, iod: null });
  // ServiceGroup 的最後：連接埠掃描收到的 UDP 回應先拿去比對（payload_service_match）—— 同一個埠的內容是一起送的，不知道是哪一個引出來的，
  // 所以照 nmap-service-probes 的順序，每一個內容的探測（與它的 fallback）都比比看；hard match 的這個埠就不用再送探測了
  function earlyMatches() {
    if (!S.early) return;
    const hosts = [];
    for (const svc of S.svcs) if (!hosts.includes(svc.host)) hosts.push(svc.host);
    for (const h of hosts) {
      for (const [port, d] of S.early(h) || []) {
        let md = null;
        for (const p of db.probes) {
          if (p.proto !== 'UDP' || p.noPayload || !inRanges(p.ports, port)) continue;
          for (const f of p.fb) { md = (S.match || testMatch)(f, d, warn, S.hook, 0, limWarn); if (md) break; }
          if (md) break;
        }
        const svc = md && S.svcs.find((x) => x.host === h && x.proto === 'udp' && x.port === port);
        if (svc && processMatch(md, svc, 'port scan', 'udp payload') && !scanThroughTunnel(svc)) end(svc, PS.HARD, null);
      }
    }
  }

  // ── ServiceNFO ──
  function nextProbe(svc, newresp) {
    let drop = false;
    if (newresp) svc.resp = '';
    if (svc.state === PS.INITIAL) { svc.state = PS.NULLPROBE; if (svc.proto === 'tcp' && db.nullProbe) return db.nullProbe; }
    const P = svc.proto.toUpperCase();
    if (svc.state === PS.NULLPROBE) { svc.state = PS.MATCHING; drop = true; svc.idx = 0; }
    if (svc.state === PS.MATCHING) {
      if (!drop && svc.idx < N) svc.idx++;
      for (; svc.idx < N; svc.idx++) {
        const p = db.probes[svc.idx];
        if (p.proto === P && probable(p, svc.tunnel, svc.port) && (!svc.soft || S.intensity >= 9 || p.detected.has(svc.matched))) return p;
      }
      svc.state = PS.NONMATCHING; drop = true; svc.idx = 0;
    }
    if (svc.state === PS.NONMATCHING) {
      if (!drop && svc.idx < N) svc.idx++;
      for (; svc.idx < N; svc.idx++) {
        const p = db.probes[svc.idx];
        if (p.proto === P && !probable(p, svc.tunnel, svc.port) && ((!svc.soft && p.rarity <= S.intensity) || (svc.soft && (S.intensity >= 9 || p.detected.has(svc.matched))))) return p;
      }
      svc.state = svc.soft ? PS.SOFT : PS.NOMATCH;
      return null;
    }
    throw new Error('nextProbe called for probe in state ' + svc.state);
  }
  function currentProbe(svc) {
    if (svc.state === PS.INITIAL) return nextProbe(svc, true);
    if (svc.state === PS.NULLPROBE) return db.nullProbe;
    if (svc.state === PS.MATCHING || svc.state === PS.NONMATCHING) return db.probes[svc.idx];
    return null;
  }
  const usedMs = (svc) => Math.trunc((now - svc.exec) * 1000 + 1e-6);
  const leftMs = (svc, probe) => Math.max(0, probe.wait - usedMs(svc));

  // ── nsock ──
  function newIod(svc) { const iod = { id: ++iodSeq, svc, inq: [], read: null, dead: false, eof: false }; iods.add(iod); L('nsock_iod_new2', `nsock_iod_new (IOD #${iod.id})`); return iod; }
  function delIod(iod) {
    if (!iod || iod.dead) return;
    L('nsock_iod_delete', `nsock_iod_delete (IOD #${iod.id})`);
    if (iod.read) L('nevent_delete', `nevent_delete on event #${iod.read.eid} (type READ)`);
    iod.dead = true; iod.read = null; iods.delete(iod);
    // 還有沒讀的資料就 close()：核心送 RST（不是 FIN）
    S.net.close(iod, now, iod.inq.some((x) => x.d != null));
  }
  function read(iod, ms) {
    const rd = { until: now + ms / 1000, eid: eid(2) };
    L('nsock_read', `Read request from IOD #${iod.id} [${peer(iod)}] (timeout: ${ms}ms) EID ${rd.eid}`);
    iod.read = rd;
    at(rd.until, () => { if (iod.read !== rd || iod.dead) return; iod.read = null; L(CB, `Callback: READ TIMEOUT for EID ${rd.eid} [${peer(iod)}]`); onRead(iod, { status: 'TIMEOUT' }); });
    at(now, () => deliver(iod));
  }
  function deliver(iod) {
    if (!iod.read || iod.dead) return;
    const rd = iod.read;
    if (!iod.inq.length) { if (iod.eof) { iod.read = null; L(CB, `Callback: READ EOF for EID ${rd.eid} [${peer(iod)}]`); onRead(iod, { status: 'EOF' }); } return; }
    const h = iod.inq[0];
    if (h.d != null) {
      let d = '';
      while (iod.inq.length && iod.inq[0].d != null) d += iod.inq.shift().d;
      iod.read = null;
      // 同一次讀到資料又讀到 0（對方送完就關了）：nsock 標 [EOF]，下一次讀才是 EOF
      const eofToo = iod.inq.length && iod.inq[0].eof;
      L(CB, `Callback: READ SUCCESS for EID ${rd.eid} [${peer(iod)}] ${eofToo ? '[EOF]' : ''}(${d.length} bytes)${shown(d)}`);
      onRead(iod, { status: 'SUCCESS', d });
    } else {
      iod.inq.shift();
      iod.read = null;
      if (h.eof) { iod.eof = true; L(CB, `Callback: READ EOF for EID ${rd.eid} [${peer(iod)}]`); onRead(iod, { status: 'EOF' }); }
      else { L(CB, `Callback: READ ERROR ${errStr(h.err)}for EID ${rd.eid} [${peer(iod)}]`); onRead(iod, { status: 'ERROR', errno: h.err }); }
    }
  }
  // 伺服器的資料、FIN、RST 到了 nmap 這台（net 排進來的）
  const push = (iod, item) => { if (iod.dead) return; iod.inq.push(item); deliver(iod); };
  S.net.io = { at, push };

  // ── service_scan.cc ──
  function sendProbe(svc, iod, probe) {
    if (S.debugging > 1 || S.versionTrace) S.plain(now, `Service scan sending probe ${probe.name} to ${svc.ip}:${svc.port} (${svc.proto})`);
    if (probe === db.nullProbe) return;
    const e = eid(3);
    L('nsock_write', `Write request for ${probe.q.length} bytes to IOD #${iod.id} EID ${e} [${peer(iod)}]`);
    S.net.send(iod, probe.q, now);
    // servicescan_write_handler：一開始先看有沒有按鍵（printStats），成功就沒有別的事（iod 刪掉了的話事件安靜地取消，不會呼叫）
    at(now, () => {
      if (iod.dead) return;
      L(CB, `Callback: WRITE SUCCESS for EID ${e} [${peer(iod)}]`);
      if (S.key) S.key(now, finished.length / (remaining.length + inprog.length + finished.length));
    });
  }
  function startNextProbe(svc, iod, always) {
    const initial = svc.state === PS.INITIAL;
    let probe = currentProbe(svc);
    if (!always && probe === db.nullProbe) {
      probe = nextProbe(svc, false);
      if (probe) { svc.exec = now; sendProbe(svc, iod, probe); read(iod, leftMs(svc, probe)); }
      else end(svc, svc.soft ? PS.SOFT : PS.NOMATCH, null); // 這條連線沒有關（nsock 的 pool 刪掉的時候才關）
      return;
    }
    if (iod) delIod(iod);
    if (!initial) probe = nextProbe(svc, true);
    if (!probe) { end(svc, svc.soft ? PS.SOFT : PS.NOMATCH, null); return; }
    const io = (svc.iod = newIod(svc)), ssl = svc.tunnel === 'ssl', ce = eid(ssl ? 1 : 0);
    if (ssl) L('nsock_connect_ssl', svc.proto === 'udp' ? `DTLS connection requested to ${svc.ip}:${svc.port}/udp (IOD #${io.id}) EID ${ce}` : `SSL connection requested to ${svc.ip}:${svc.port}/${svc.proto} (IOD #${io.id}) EID ${ce}`);
    else if (svc.proto === 'udp') L('nsock_connect_udp', `UDP connection requested to ${svc.ip}:${svc.port} (IOD #${io.id}) EID ${ce}`);
    else L('nsock_connect_tcp', `TCP connection requested to ${svc.ip}:${svc.port} (IOD #${io.id}) EID ${ce}`);
    const r = S.net.connect(io, now, ssl);
    at(r.at, () => { if (io.dead) return; if (r.sslErr) L('handle_connect_result', `EID ${ce} ${r.sslErr}`); L(CB, `Callback: ${ssl ? 'SSL-CONNECT' : 'CONNECT'} ${r.ok ? 'SUCCESS' : r.status} ${r.ok ? '' : errStr(r.errno)}for EID ${ce} [${peer(io)}]`); onConnect(io, r); });
  }
  function onConnect(iod, r) {
    if (iod.dead) return;
    const svc = iod.svc, probe = currentProbe(svc);
    if (S.timedOut(svc.host, now)) end(svc, PS.INCOMPLETE, iod);
    else if (r.ok) {
      if (svc.proto === 'tcp') S.adjust(svc, now);
      svc.exec = now;
      sendProbe(svc, iod, probe);
      read(iod, leftMs(svc, probe));
    } else {
      if (S.debugging) warn(`Got nsock CONNECT response with status ${r.status} - aborting this service`);
      end(svc, PS.INCOMPLETE, iod);
    }
    launch();
  }
  function processMatch(md, svc, probeName, fbName) {
    if (!md) return false;
    if (md.soft && svc.matched) {
      if (svc.matched !== md.svc) warn(`WARNING: Service ${svc.ip}:${svc.port} had already soft-matched ${svc.matched}, but now soft-matched ${md.svc}; ignoring second value`);
      return false;
    }
    if (S.debugging > 1 || S.versionTrace) S.plain(now, `Service scan ${md.soft ? 'soft' : 'hard'} match (Probe ${probeName} matched with ${fbName} line ${md.line}): ${svc.ip}:${svc.port} is ${svc.tunnel === 'ssl' ? 'SSL/' : ''}${md.svc}.  Version: |${md.product || ''}|${md.version || ''}|${md.info || ''}|`);
    svc.matched = md.svc;
    svc.wrap = false;
    for (const k of ['product', 'version', 'info', 'hostname', 'ostype', 'devicetype', 'cpe_a', 'cpe_h', 'cpe_o']) if (md[k]) svc.P[k] = md[k];
    svc.soft = md.soft;
    return !md.soft;
  }
  function scanThroughTunnel(svc) {
    if (svc.matched && svc.matched.startsWith('ssl/')) { svc.tunnel = 'ssl'; svc.matched = svc.matched.slice(4); return false; }
    if (svc.tunnel !== 'none') return false;
    if (!svc.matched || (svc.matched !== 'ssl' && svc.matched !== 'dtls')) return false;
    svc.tunnel = 'ssl'; svc.matched = null; svc.P = {}; svc.soft = false;
    svc.resp = ''; svc.fp = ''; svc.state = PS.INITIAL;
    return true;
  }
  function onRead(iod, ev) {
    const svc = iod.svc, probe = currentProbe(svc);
    if (S.timedOut(svc.host, now)) { svc.wrap = false; end(svc, PS.INCOMPLETE, iod); }
    else if (ev.status === 'SUCCESS') {
      svc.wrap = false;
      S.adjust(svc, now);
      svc.resp += ev.d;
      let md = null, fb = null;
      for (const f of probe.fb) { md = (S.match || testMatch)(f, svc.resp, warn, S.hook, 0, limWarn); if (md) { fb = f; break; } }
      if (md && processMatch(md, svc, probe.name, fb.name)) {
        if (scanThroughTunnel(svc)) startNextProbe(svc, iod, true);
        else end(svc, PS.HARD, iod);
      } else if (leftMs(svc, probe) > 0 && svc.resp.length < 4096) read(iod, leftMs(svc, probe));
      else { if (svc.resp.length) fpAdd(svc, probe.name, svc.resp, S); startNextProbe(svc, iod, false); }
    } else if (ev.status === 'TIMEOUT') {
      svc.wrap = false;
      if (svc.resp.length) fpAdd(svc, probe.name, svc.resp, S);
      startNextProbe(svc, iod, false);
    } else if (ev.status === 'EOF') {
      if (svc.resp.length) { fpAdd(svc, probe.name, svc.resp, S); svc.wrap = false; }
      if (svc.wrap && probe === db.nullProbe && !svc.resp.length && usedMs(svc) < probe.wrap) end(svc, PS.TCPWRAPPED, iod);
      else startNextProbe(svc, iod, true);
    } else {
      switch (ev.errno) {
        case 'ECONNRESET': case 'ECONNREFUSED': case 'ECONNABORTED':
          if (svc.wrap && probe === db.nullProbe && usedMs(svc) < probe.wrap) end(svc, PS.TCPWRAPPED, iod);
          else startNextProbe(svc, iod, true);
          break;
        case 'EHOSTDOWN': case 'ENONET': case 'ENETUNREACH': case 'EHOSTUNREACH':
          svc.wrap = false; end(svc, PS.INCOMPLETE, iod); break;
        default: startNextProbe(svc, iod, true);
      }
    }
    launch();
  }
  function end(svc, state, iod) {
    svc.state = svc.wrap ? PS.TCPWRAPPED : state;
    let k = inprog.indexOf(svc);
    if (k >= 0) inprog.splice(k, 1); else if ((k = remaining.indexOf(svc)) >= 0) remaining.splice(k, 1);
    finished.push(svc);
    // considerPrintingStats：先看要不要印（--stats-every），再看要不要照 -v 的規則印
    if (S.key) S.key(now, finished.length / (remaining.length + inprog.length + finished.length), true);
    S.progress(finished.length / (remaining.length + inprog.length + finished.length), now);
    if (S.done) S.done(svc, now);
    if (iod) delIod(iod);
  }
  function launch() {
    while (inprog.length < S.par && remaining.length) {
      const svc = remaining[0];
      if (S.timedOut(svc.host, now)) { end(svc, PS.INCOMPLETE, null); continue; }
      if (S.started) S.started(svc.host, now);
      startNextProbe(svc, null, true);
      if (svc.state === PS.NOMATCH) {
        if (warnLow && S.debugging) { S.plain(now, 'Service scan: Not probing some ports due to low intensity'); warnLow = false; }
        continue;
      }
      if (remaining[0] === svc) { remaining.shift(); inprog.push(svc); }
    }
  }

  earlyMatches();
  launch();
  // 服務都做完了，nsock_loop 就結束（還在排隊的逾時不用等）
  while (Q.length && (remaining.length || inprog.length)) {
    let k = 0;
    for (let i = 1; i < Q.length; i++) if (Q[i].t < Q[k].t || (Q[i].t === Q[k].t && Q[i].s < Q[k].s)) k = i;
    const e = Q.splice(k, 1)[0];
    if (e.t > now) { now = e.t; yield now; }
    e.fn();
  }
  // nsock_pool_delete：還開著的連線（沒有下一個探測、留著沒關的）這時候才關
  for (const iod of [...iods]) delIod(iod);
  return { end: now, finished };
}

// ───────────────────────── 結果與輸出 ─────────────────────────

const FLEN = { product: 80, version: 80, info: 256, hostname: 80, ostype: 32, devicetype: 32 };
/** cstringSanityCheck：截斷，印不出來的字元換成 . */
const sane = (s, n) => (s ? [...s.slice(0, n)].map((c) => (isPrint(c) ? c : '.')).join('') : null);
/**
 * processResults + setServiceProbeResults：一個服務偵測完的結果 → 這個埠的 serviceDeductions。
 * table(port, proto)：nmap-services 的名稱（沒有是 null）
 */
export function deduction(svc, S, table) {
  const st = svc.state;
  const hard = st === PS.HARD, soft = st === PS.SOFT;
  let name = st === PS.NOMATCH ? null : svc.matched, conf, method;
  if (hard || soft) { conf = 10; method = 'probed'; }
  else if (st === PS.TCPWRAPPED) { method = 'probed'; name = name || 'tcpwrapped'; conf = 8; }
  else { name = name || table(svc.port, svc.proto); method = 'table'; conf = 3; }
  const P = st === PS.NOMATCH ? {} : st === PS.EXCLUDED ? { product: 'Excluded from version scan' } : svc.P;
  const fp = st === PS.NOMATCH ? svc.fp : !hard && S.intensity >= 7 ? svc.fp : '';
  return {
    name, conf, method, tunnel: svc.tunnel,
    product: sane(P.product, FLEN.product), version: sane(P.version, FLEN.version), extrainfo: sane(P.info, FLEN.info),
    hostname: sane(P.hostname, FLEN.hostname), ostype: sane(P.ostype, FLEN.ostype), devicetype: sane(P.devicetype, FLEN.devicetype),
    cpe: [P.cpe_a, P.cpe_h, P.cpe_o].filter(Boolean).map((c) => sane(c, 80)),
    fp: fp ? fp + ';' : null,
  };
}
/** populateFullVersionString：產品 版本 (其他資訊)，最多 159 個字元（放不下的用 ... 截斷） */
export function fullVersion(sd) {
  let dst = '', left = 159, pad = false;
  if (sd.product && left >= 8) {
    if (left < sd.product.length) { dst += sd.product.slice(0, left - 3) + '...'; left = 0; } else { dst += sd.product; left -= sd.product.length; }
    pad = true;
  }
  if (sd.version && left >= 8) {
    if (pad) { dst += ' '; left--; }
    if (left < sd.version.length) { dst += sd.version.slice(0, left - 3) + '...'; left = 0; } else { dst += sd.version; left -= sd.version.length; }
    pad = true;
  }
  if (sd.extrainfo && left >= 8) {
    if (pad) { dst += ' '; left--; }
    dst += '(';
    if (left - 2 < sd.extrainfo.length) { dst += sd.extrainfo.slice(0, left - 5) + '...'; left = 1; } else { dst += sd.extrainfo; left -= sd.extrainfo.length + 2; }
    dst += ')';
  }
  return dst;
}
/** Port::getNmapServiceName：ssl/ 開頭（SSL 裡面）；只查了表的名稱加 ?（-sV 而且埠開著） */
export function serviceName(sd, open, servicescan, table) {
  const pre = sd && sd.tunnel === 'ssl' ? 'ssl/' : '';
  const name = sd && sd.name ? sd.name : table;
  if (name && name !== 'unknown') return `${pre}${name}${servicescan && open && (!sd || sd.conf <= 5) ? '?' : ''}`;
  return `${pre}unknown`;
}
/** 指紋放進 XML：拿掉每一行開頭的 \nSF:（& 開頭、還沒有 ; 結束的字串切掉） */
export function fpForXml(fp) {
  let out = '', amp = -1;
  for (let i = 0; i < fp.length;) {
    if (fp.startsWith('\nSF:', i)) { i += 4; continue; }
    if (fp[i] === '&') amp = out.length; else if (fp[i] === ';') amp = -1;
    out += fp[i++];
  }
  return amp >= 0 ? out.slice(0, amp) : out;
}
/** printserviceinfooutput：Service Info: Host: …; OS: …; Device: …; CPE: …（每一種最多 5 個；主機名稱和反查到的一樣就不寫；CPE 只寫 h 與 o） */
export function serviceInfo(sds, hostName) {
  const H = [], O = [], D = [], C = [];
  const add = (list, v, same) => { if (list.length >= 5 || list.some((x) => same(x, v))) return; list.push(v); };
  const eq = (a, b) => a === b, ieq = (a, b) => a.toLowerCase() === b.toLowerCase();
  for (const sd of sds) {
    if (sd.hostname && !ieq(hostName || '', sd.hostname)) add(H, sd.hostname, ieq);
    if (sd.ostype) add(O, sd.ostype, eq);
    if (sd.devicetype) add(D, sd.devicetype, eq);
    for (const c of sd.cpe) { if (C.some((x) => x === c)) continue; if (c[5] === 'a') continue; add(C, c, eq); }
  }
  if (!H.length && !O.length && !D.length && !C.length) return null;
  const parts = [];
  if (H.length) parts.push(`Host${H.length === 1 ? '' : 's'}: ${H.join(', ')}`);
  if (O.length) parts.push(`OS${O.length === 1 ? '' : 's'}: ${O.join(', ')}`);
  if (D.length) parts.push(`Device${D.length === 1 ? '' : 's'}: ${D.join(', ')}`);
  if (C.length) parts.push(`CPE: ${C.join(', ')}`);
  return 'Service Info: ' + parts.join('; ');
}
