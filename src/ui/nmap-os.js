// nmap -O（IPv4 的第二代 OS 偵測）：照 nmap 7.94 的 osscan2.cc、osscan.cc、FingerPrintResults.cc 與 output.cc。
//   每一輪（try）先對一個開著的 TCP 埠送六個 SYN（SEQ，間隔 100 毫秒），再送兩個 ICMP Echo（IE）、一個送到關著的 UDP 埠的 U1、
//   ECN 與 T1–T7（間隔 25 毫秒；沒有回應的等逾時重送，最多送四次）。收到的封包照 processResp 一個位元組一個位元組地解讀，
//   makeFP 組成指紋，和 nmap-os-db（engine/osdb.js 是其中用得到的那一小部分）照 MatchPoints 計分；完全符合就停，不然最多試五次
//   （指紋不適合提交的話兩次）。輸出照 printosscanoutput：Device type、Running、OS CPE、OS details / Aggressive OS guesses、指紋、
//   Uptime guess、Network Distance、TCP Sequence Prediction、IP ID Sequence Generation，XML 的 <os>…。
import { PRB_OPTS, PRB_WIN, TH } from '../engine/osstack.js';
import { ipBytes } from '../engine/nmaptrace.js';
import { adjustTo } from '../engine/nmapengine.js';

// ───────────── 指紋的格式（FingerPrintDef::test_attrs） ─────────────
export const TESTS = ['SEQ', 'OPS', 'WIN', 'ECN', 'T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'U1', 'IE'];
const TT = ['R', 'DF', 'T', 'TG', 'W', 'S', 'A', 'F', 'O', 'RD', 'Q'];
export const ATTRS = {
  SEQ: ['SP', 'GCD', 'ISR', 'TI', 'CI', 'II', 'SS', 'TS'],
  OPS: ['O1', 'O2', 'O3', 'O4', 'O5', 'O6'],
  WIN: ['W1', 'W2', 'W3', 'W4', 'W5', 'W6'],
  ECN: ['R', 'DF', 'T', 'TG', 'W', 'O', 'CC', 'Q'],
  T1: ['R', 'DF', 'T', 'TG', 'S', 'A', 'F', 'RD', 'Q'],
  T2: TT, T3: TT, T4: TT, T5: TT, T6: TT, T7: TT,
  U1: ['R', 'DF', 'T', 'TG', 'IPL', 'UN', 'RIPL', 'RID', 'RIPCK', 'RUCK', 'RUD'],
  IE: ['R', 'DFI', 'T', 'TG', 'CD'],
};
const hasR = (t) => ATTRS[t][0] === 'R';
const hex = (n) => (n >>> 0).toString(16).toUpperCase();
const newTest = (id) => ({ id, v: new Array(ATTRS[id].length).fill(null) });
const setA = (t, k, val) => { t.v[ATTRS[t.id].indexOf(k)] = val; };
const getA = (t, k) => t.v[ATTRS[t.id].indexOf(k)];

/** FingerTest::str2AVal：nmap-os-db 的一個測試。有 R 的測試：其他屬性有寫的話 R 一律是 Y，只有 R 的是 N；沒有 R 的測試寫 R=N 是「全部沒有」 */
function parseTest(id, body) {
  const A = ATTRS[id], v = new Array(A.length).fill(null);
  if (!hasR(id) && body === 'R=N') return v;
  let max = 0;
  if (body) for (const kv of body.split('%')) { const i = kv.indexOf('='), k = A.indexOf(kv.slice(0, i)); if (k < 0) continue; v[k] = kv.slice(i + 1); max = Math.max(max, k); }
  if (hasR(id)) v[0] = max > 0 ? 'Y' : 'N';
  return v;
}
const testsOf = (s) => { const o = {}; for (const m of s.matchAll(/([A-Z0-9]+)\(([^)]*)\)/g)) if (ATTRS[m[1]]) o[m[1]] = parseTest(m[1], m[2]); return o; };

let DB = null, RAW = null;
/** 資料庫用到才載入（另外一個檔案，網頁一開始不用下載）：nmap 也是有 -O 才讀 nmap-os-db */
export async function loadOsDb() {
  if (!RAW) RAW = await import('../engine/osdb.js');
  return osDb();
}
/** 載入過的 engine/osdb.js */
export function osDb() {
  if (DB) return DB;
  if (!RAW) throw new Error('nmap-os-db 還沒載入（先 await loadOsDb()）');
  return (DB = buildOsDb(RAW));
}
/** 解析 { OS_POINTS, OS_PRINTS }（engine/osdb.js 的格式；照 nmap-os-db 的順序，每一筆的 numprints 是它所有屬性的分數加起來） */
export function buildOsDb({ OS_POINTS, OS_PRINTS }) {
  const mp = {};
  for (const m of OS_POINTS.matchAll(/([A-Z0-9]+)\(([^)]*)\)/g)) { const A = ATTRS[m[1]], v = new Array(A.length).fill(0); for (const kv of m[2].split('%')) { const i = kv.indexOf('='); v[A.indexOf(kv.slice(0, i))] = Number(kv.slice(i + 1)); } mp[m[1]] = v; }
  const prints = OS_PRINTS.map(([line, name, cls, t]) => {
    const tests = testsOf(t);
    let numprints = 0;
    for (const [id, v] of Object.entries(tests)) v.forEach((x, i) => { if (x != null) numprints += mp[id][i]; });
    return { line, name, cls: cls.map(([vendor, family, gen, type, cpe]) => ({ vendor, family, gen: gen || null, type, cpe: cpe || [] })), tests, numprints };
  });
  return { mp, prints };
}

// ───────────── 比對（osscan.cc 的 expr_match、AVal_match、compare_fingerprints、match_fingerprint） ─────────────
const isHex = (c) => c != null && /[0-9A-Fa-f]/.test(c);
/** strtol(s + i, &end, 16)：回傳 [值, end]（沒有數字的話 end 是起點 i） */
function strtol16(s, i0) {
  let i = i0;
  while (i < s.length && ' \t\n\v\f\r'.includes(s[i])) i++;
  let neg = false;
  if (s[i] === '+' || s[i] === '-') { neg = s[i] === '-'; i++; }
  if (s[i] === '0' && (s[i + 1] === 'x' || s[i + 1] === 'X') && isHex(s[i + 2])) i += 2;
  const st = i;
  let v = 0;
  while (i < s.length && isHex(s[i])) { v = v * 16 + parseInt(s[i], 16); i++; }
  if (i === st) return [0, i0];
  return [neg ? -v : v, i];
}
const u32n = (v) => ((v % 4294967296) + 4294967296) % 4294967296;
/**
 * expr_match：值 val 符不符合參考指紋的運算式（| 分開的幾個選項：<N、>N、A-B 的範圍、一模一樣的字串）。
 * 照 C 的寫法：數值的值遇到運算式後面任何地方有 '-'，這一段就只當範圍看；「不是最後一段」的字串比對是 strncmp，只比那一段的長度（前綴符合就算）
 */
export function exprMatch(val, expr) {
  const [vn0, ve] = strtol16(val, 0), isNum = ve === val.length, vn = u32n(vn0);
  let p = 0;
  for (;;) {
    const q = expr.indexOf('|', p), endOk = (e) => (q >= 0 && e === q) || e === expr.length;
    if (isNum && (expr[p] === '<' || expr[p] === '>')) {
      const [en, e] = strtol16(expr, p + 1);
      if (endOk(e) && ((expr[p] === '<' && vn < u32n(en)) || (expr[p] === '>' && vn > u32n(en)))) return true;
    } else if (isNum && expr.indexOf('-', p) >= 0) {
      const q1 = expr.indexOf('-', p), [a, e] = strtol16(expr, p);
      if (e === q1) { const [b, e1] = strtol16(expr, q1 + 1); if (endOk(e1) && vn >= u32n(a) && vn <= u32n(b)) return true; }
    } else if (q >= 0 ? val.startsWith(expr.slice(p, q)) : expr.slice(p) === val) return true;
    if (q < 0) return false;
    p = q + 1;
  }
}
/** compare_fingerprints：拿到的分數 ÷ 兩邊都有的屬性的總分（verbose 的話把不符合的列出來，-d 的 osscan 不用） */
export function compareFp(ref, fp, mp, miss) {
  let tot = 0, ok = 0;
  for (const id of TESTS) {
    const r = ref.tests[id], f = fp[id];
    if (!r || !f) continue;
    for (let i = 0; i < r.length; i++) {
      if (r[i] == null || f.v[i] == null) continue;
      tot += mp[id][i];
      if (exprMatch(f.v[i], r[i])) ok += mp[id][i];
      else if (miss) miss.push(`${id}.${ATTRS[id][i]}: "${f.v[i]}" NOMATCH "${r[i]}" (${mp[id][i]} point${mp[id][i] === 1 ? '' : 's'})`);
    }
  }
  return tot ? ok / tot : 0;
}
const MAX_FP_RESULTS = 36, THRESHOLD = 0.85;
/** match_fingerprint：同一個 OS 名稱只留分數最高的一筆；依分數排（一樣的照資料庫的順序），最多 36 筆 */
export function matchFp(fp, db = osDb(), thr = THRESHOLD) {
  const R = { overall: 'success', m: [], acc: [], perfect: 0 };
  let ent = thr;
  for (const p of db.prints) {
    const acc = compareFp(p, fp, db.mp);
    if (!(acc >= ent || acc === 1)) continue;
    const k = R.m.findIndex((x) => x.name === p.name);
    if (k >= 0) { if (R.acc[k] >= acc) continue; R.m.splice(k, 1); R.acc.splice(k, 1); }
    if (acc === 1) { if (R.perfect === MAX_FP_RESULTS) { R.overall = 'toomany'; return R; } R.perfect++; }
    let i = R.acc.findIndex((a) => a < acc);
    if (i < 0) i = R.acc.length;
    R.m.splice(i, 0, p); R.acc.splice(i, 0, acc);
    if (R.m.length > MAX_FP_RESULTS) { R.m.length = MAX_FP_RESULTS; R.acc.length = MAX_FP_RESULTS; }
    if (R.m.length === MAX_FP_RESULTS) ent = Math.min(R.acc[MAX_FP_RESULTS - 1] + 0.00001, 1);
  }
  if (!R.m.length && R.overall === 'success') R.overall = 'nomatch';
  return R;
}
/** populateClassification：每一筆的分類（廠商、家族、世代、設備類型）去掉重複的；有完全符合的話不收其他的 */
function classify(R) {
  const O = { overall: 'success', cls: [], acc: [], perfect: 0 };
  if (R.overall === 'toomany') { O.overall = 'toomany'; return O; }
  for (let i = 0; i < R.m.length; i++) {
    for (const c of R.m[i].cls) {
      if (O.cls.some((x) => x.vendor === c.vendor && x.family === c.family && x.type === c.type && x.gen === c.gen)) continue;
      if (O.cls.length === MAX_FP_RESULTS) { if (i < R.perfect) O.overall = 'toomany'; return O; }
      if (O.perfect > 0 && i >= R.perfect) return O;
      O.cls.push(c); O.acc.push(R.acc[i]);
      if (i < R.perfect) O.perfect++;
    }
  }
  if (!O.cls.length) O.overall = 'nomatch';
  return O;
}

// ───────────── 指紋的文字（osscan.cc 的 test2str、mergeFPs、WriteSInfo） ─────────────
const testStr = (t) => `${t.id}(${ATTRS[t.id].map((k, i) => (t.v[i] == null ? null : `${k}=${t.v[i]}`)).filter(Boolean).join('%')})`;
/** FingerTestCmp：同一個測試排在一起；值一樣的只留一個；沒有的屬性排前面，其他照 strcmp */
function testCmp(a, b) {
  const ia = TESTS.indexOf(a.id), ib = TESTS.indexOf(b.id);
  if (ia !== ib) return ia - ib;
  for (let i = 0; i < a.v.length; i++) {
    const x = a.v[i], y = b.v[i];
    if (x == null && y == null) continue;
    if (x == null) return -1;
    if (y == null) return 1;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}
const isPrivate = (ip) => { const a = ip >>> 24, b = (ip >>> 16) & 255; return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254) || (a === 192 && b === 168); };
/**
 * mergeFPs：SCAN 這一行加上每一輪的測試（一樣的只印一次）。wrap 的話每一行 OS: 加 72 個字（FP_RESULT_WRAP_LINE_LEN 74）
 * F = { FPs, ip, distance, dmethod, mac, ot, ct, cu, good }；when = { md: 'M/D', tm: epoch 秒 }
 */
export function mergeFPs(F, wrap, when) {
  if (!F.FPs.length) return '(None)';
  const all = [];
  for (const fp of F.FPs) for (const id of TESTS) if (fp[id] && !all.some((x) => testCmp(x, fp[id]) === 0)) all.push(fp[id]);
  all.sort(testCmp);
  const dc = { L: 'L', D: 'D', I: 'I', T: 'T' }[F.dmethod] || '';
  const scan = `SCAN(V=${F.version}%E=4%D=${when.md}%OT=${F.ot !== -1 ? F.ot : ''}%CT=${F.ct !== -1 ? F.ct : ''}%CU=${F.cu !== -1 ? F.cu : ''}%PV=${isPrivate(F.ip) ? 'Y' : 'N'}`
    + `${F.distance !== -1 ? `%DS=${F.distance}` : ''}${dc ? `%DC=${dc}` : ''}%G=${F.good ? 'Y' : 'N'}${F.mac ? `%M=${F.mac.slice(0, 6)}` : ''}%TM=${hex(when.tm)}%P=${F.platform})`;
  if (!wrap) return [scan, ...all.map(testStr)].join('\n') + '\n';
  const s = scan + all.map(testStr).join('');
  let out = '';
  for (let i = 0; i < s.length; i += 72) out += 'OS:' + s.slice(i, i + 72) + '\n';
  return out;
}

// ───────────── 封包 ─────────────
const NMF = { tool: 'nmap' };
const rnd16 = () => Math.floor(Math.random() * 65536);
const rnd32 = () => Math.floor(Math.random() * 4294967296);
const u16 = (b, i) => ((b[i] << 8) | b[i + 1]) >>> 0;
const u32 = (b, i) => (((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0);
function cksum(b, from, n) { let s = 0; for (let i = 0; i < n; i += 2) s += (b[from + i] << 8) | (b[from + i + 1] || 0); while (s >>> 16) s = (s & 0xffff) + (s >>> 16); return ~s & 0xffff; }
let CRC = null;
function crc32(b, from, n) {
  if (!CRC) { CRC = new Uint32Array(256); for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; CRC[i] = c >>> 0; } }
  let c = 0xffffffff;
  for (let i = 0; i < n; i++) c = CRC[(c ^ b[from + i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
/** 送出去的探測的訊框（和 tcpdump、pcap 匯出看到的是同一個封包） */
export function probeFrame(q, src, dst) {
  if (q.proto === 'tcp') return { proto: 'tcp', src, dst, sport: q.sport, dport: q.dport, ttl: q.ttl, reply: false, nm: { ...NMF, ipid: q.ipid }, ipid: q.ipid, df: !!q.df, th: q.th, len: 14 + 40 + q.th.opts.length };
  if (q.proto === 'icmp') return { proto: 'icmp', src, dst, sport: q.ih.id, dport: 0, ttl: q.ttl, reply: false, nm: { ...NMF, ipid: q.ipid }, ipid: q.ipid, df: !!q.df, ih: q.ih, len: 14 + 28 + q.ih.dlen };
  return { proto: 'udp', src, dst, sport: q.sport, dport: q.dport, ttl: q.ttl, reply: false, nm: { ...NMF, ipid: q.ipid }, u1: true, data: { kind: 'raw', b: q.payload }, len: 14 + 28 + q.payload.length };
}
/** 收到的回應的訊框（engine/nmapscan.js 的 osProbe 的結果）；quoteAll：ICMP 錯誤是整個引用（Linux）還是只引用 28 個位元組 */
export function replyFrame(q, r, src, dst, quoteAll) {
  if (r.got === 'tcp') return { proto: 'tcp', src: dst, dst: src, sport: q.dport, dport: q.sport, ttl: r.ttl, reply: true, nm: NMF, df: r.os.df, ipid: r.os.id, th: r.os.th, len: 14 + 40 + r.os.th.opts.length };
  if (r.got === 'echo') return { proto: 'icmp', src: dst, dst: src, sport: 0, dport: q.ih.id, ttl: r.ttl, reply: true, nm: NMF, df: r.os.df, ipid: r.os.id, ih: r.os.ih, len: 14 + 28 + q.ih.dlen };
  const inner = { ...probeFrame(q, src, dst), ttl: r.os && r.os.qttl != null ? r.os.qttl : q.ttl, len: q.proto === 'udp' ? 28 + q.payload.length : probeFrame(q, src, dst).len - 14 };
  if (r.got === 'unreach' && r.os) return { proto: 'icmp', icmpErr: 'unreach', code: r.code ?? 3, src: r.from != null ? r.from >>> 0 : dst, dst: src, sport: 0, dport: 0, reply: false, ttl: r.ttl, nm: NMF, ipid: r.os.id, df: r.os.df, uq: r.os.uq, len: r.os.ipl + 14, inner };
  if (r.got === 'unreach' || r.got === 'icmperr') {
    const timex = r.type === 11;
    return { proto: 'icmp', icmpErr: timex ? 'timex' : 'unreach', code: r.code || 0, src: r.from != null ? r.from >>> 0 : dst, dst: src, sport: 0, dport: 0, reply: false, ttl: r.ttl || 64, nm: NMF, len: (quoteAll ? Math.min(576, 28 + inner.len) : 56) + 14, inner };
  }
  return null;
}

// ───────────── 送哪些探測（HostOsScan::send*Probe） ─────────────
const TYPE = { TSEQ: 1, TOPS: 2, TECN: 3, T1_7: 4, TICMP: 5, TUDP: 6 };
const TYPESTR = { 1: 'OFP_TSEQ', 2: 'OFP_TOPS', 3: 'OFP_TECN', 4: 'OFP_T1_7', 5: 'OFP_TICMP', 6: 'OFP_TUDP' };
const T17 = [
  [TH.SYN, 0, false], [0, 7, true], [TH.SYN | TH.FIN | TH.URG | TH.PSH, 8, false], [TH.ACK, 9, true],
  [TH.SYN, 10, false], [TH.ACK, 11, true], [TH.FIN | TH.PSH | TH.URG, 12, false],
];
function buildProbe(S, hs, pr, ttl) {
  const tcp = (sport, dport, seq, ack, x2, flags, wi, urp, oi, df) => ({ proto: 'tcp', sport, dport, ttl, df, ipid: rnd16(), th: { seq: seq >>> 0, ack: ack >>> 0, flags, win: PRB_WIN[wi], urp, x2, opts: PRB_OPTS[oi] } });
  switch (pr.type) {
    case TYPE.TSEQ: return tcp(S.tcpPortBase + pr.sub, hs.open, S.tcpSeqBase + pr.sub, S.tcpAck, 0, TH.SYN, pr.sub, 0, pr.sub, false);
    case TYPE.TOPS: return tcp(S.tcpPortBase + 6 + pr.sub, hs.open, S.tcpSeqBase, S.tcpAck, 0, TH.SYN, pr.sub, 0, pr.sub, false);
    case TYPE.TECN: return tcp(S.tcpPortBase + 12, hs.open, S.tcpSeqBase, 0, 8, TH.CWR | TH.ECE | TH.SYN, 6, 63477, 6, false);
    case TYPE.T1_7: {
      const [fl, oi, df] = T17[pr.sub];
      return tcp(S.tcpPortBase + 13 + pr.sub, pr.sub < 4 ? hs.open : hs.closed, S.tcpSeqBase, S.tcpAck, 0, fl, pr.sub === 0 ? 0 : oi, 0, oi, df);
    }
    case TYPE.TICMP: return pr.sub === 0
      ? { proto: 'icmp', ttl, df: true, ipid: rnd16(), ih: { code: 9, id: S.icmpEchoId & 0xffff, seq: S.icmpEchoSeq, dlen: 120, tos: 0 } }
      : { proto: 'icmp', ttl, df: false, ipid: rnd16(), ih: { code: 0, id: (S.icmpEchoId + 1) & 0xffff, seq: S.icmpEchoSeq + 1, dlen: 150, tos: 4 } };
    default: return { proto: 'udp', sport: S.udpPortBase, dport: hs.closedUdp, ttl: S.udpttl, ipid: 0x1042, payload: 'C'.repeat(300) };
  }
}

// ───────────── 指紋的計算（makeTSeqFP、get_ipid_sequence_16、makeFP） ─────────────
const IPID = { UNKNOWN: 0, INCR: 1, BROKEN_INCR: 2, RPI: 3, RD: 4, CONSTANT: 5, ZERO: 6, INCR_BY_2: 7 };
const IPID_TXT = { 5: 'Duplicated ipid (!)', 1: 'Incremental', 7: 'Incrementing by 2', 2: 'Broken little-endian incremental', 4: 'Randomized', 3: 'Random positive increments', 6: 'All zeros', 0: 'Busy server or unknown class' };
const TSC = { UNKNOWN: 0, ZERO: 1, HZ2: 2, HZ100: 3, HZ1000: 4, OTHER: 5, UNSUP: 6 };
const TS_TXT = { 1: 'zero timestamp', 2: '2HZ', 3: '100HZ', 4: '1000HZ', 5: 'other', 6: 'none returned (unsupported)', 0: 'unknown class' };
export const seqDifficulty = (i) => (i < 3 ? 'Trivial joke' : i < 6 ? 'Easy' : i < 11 ? 'Medium' : i < 12 ? 'Formidable' : i < 16 ? 'Worthy challenge' : 'Good luck!');
function identify(diffs, local) {
  const n = diffs.length;
  if (local && diffs.every((d) => d >= 2)) for (let i = 0; i < n; i++) diffs[i] = diffs[i] % 256 === 0 ? (diffs[i] - 256) >>> 0 : diffs[i] - 1;
  if (diffs.every((d) => d === 0)) return IPID.CONSTANT;
  if (diffs.some((d) => d > 1000 && (d % 256 !== 0 || d >= 25600))) return IPID.RPI;
  if (diffs.every((d) => d <= 5120 && d % 256 === 0)) return IPID.BROKEN_INCR;
  if (diffs.every((d) => d % 2 === 0)) return IPID.INCR_BY_2;
  if (diffs.every((d) => d <= 9)) return IPID.INCR;
  return IPID.UNKNOWN;
}
function ipidSeq16(ids, local) {
  const n = ids.length;
  if (n < 2) return IPID.UNKNOWN;
  const diffs = [];
  let allz = true;
  for (let i = 1; i < n; i++) {
    if (ids[i - 1] !== 0 || ids[i] !== 0) allz = false;
    diffs.push((ids[i] - ids[i - 1]) >>> 0);
    if (n > 2 && diffs[i - 1] > 20000) return IPID.RD;
  }
  if (allz) return IPID.ZERO;
  return identify(diffs.map((d) => d & 0xffff), local);
}
const ipidAval = (cls, ids) => ({ [IPID.CONSTANT]: hex(ids[0]), [IPID.INCR_BY_2]: 'I', [IPID.INCR]: 'I', [IPID.BROKEN_INCR]: 'BI', [IPID.RPI]: 'RI', [IPID.RD]: 'RD', [IPID.ZERO]: 'Z' }[cls] ?? null);
const modDiff = (a, b) => Math.min((a - b) >>> 0, (b - a) >>> 0);
function gcdN(v) {
  if (!v.length) return 1;
  let a = v[0];
  for (let k = 1; k < v.length; k++) { let b = v[k], c; if (a < b) { c = a; a = b; b = c; } while (b) { c = a % b; a = b; b = c; } }
  return a;
}
const initialTtl = (t) => (t <= 32 ? 32 : t <= 64 ? 64 : t <= 128 ? 128 : 255);

/** HostOsScanStats::initScanStats 的那一部分：每一輪重新開始 */
function freshRound(hs) {
  Object.assign(hs, {
    tests: {}, TOps: new Array(6).fill(null), TWin: new Array(6).fill(null), TOpsN: 0, TWinN: 0, lastipid: 0,
    si: { seqs: new Array(6).fill(0), ipids: new Array(6).fill(0), ts: new Array(6).fill(0), responses: 0, tsClass: TSC.UNKNOWN, lastboot: 0, index: 0, ipidClass: IPID.UNKNOWN },
    ipid: { tcp: new Array(6).fill(-1), closed: new Array(6).fill(-1), icmp: new Array(6).fill(-1) },
    seqSent: new Array(6).fill(0), echo: null, echoNo: -1, upi: null, toSend: [], active: [], fp: null,
  });
}

/** makeTSeqFP */
function makeSeq(S, E, hs) {
  const T = newTest('SEQ'), si = hs.si;
  const seqDiffs = [], tsDiffs = [], usDiffs = [], rates = [];
  let avg = 0, j = 0;
  for (let i = 0; i < 6; i++) {
    if (si.seqs[i] === 0) continue;
    if (j < i) { si.seqs[j] = si.seqs[i]; si.ipids[j] = si.ipids[i]; si.ts[j] = si.ts[i]; hs.seqSent[j] = hs.seqSent[i]; }
    if (j > 0) {
      seqDiffs[j - 1] = modDiff(si.seqs[j], si.seqs[j - 1]);
      tsDiffs[j - 1] = modDiff(si.ts[j], si.ts[j - 1]);
      usDiffs[j - 1] = hs.seqSent[j] - hs.seqSent[j - 1] || 1;
      rates[j - 1] = Math.fround((seqDiffs[j - 1] * 1000000.0) / usDiffs[j - 1]);
      avg += rates[j - 1];
    }
    j++;
  }
  si.responses = j;
  let rate = 0, gcd = 1;
  if (si.responses >= 4 && E.scanDelay <= 1000) {
    avg /= si.responses - 1;
    rate = avg;
    gcd = gcdN(seqDiffs.slice(0, si.responses - 1));
    if (!gcd) { rate = 0; si.index = 0; } else {
      rate = Math.trunc((Math.log(rate) / Math.log(2)) * 8 + 0.5) >>> 0;
      const div = gcd > 9 ? gcd : 1;
      let sd = 0;
      for (let i = 0; i < si.responses - 1; i++) { const x = rates[i] / div - avg / div; sd += x * x; }
      sd = Math.sqrt(sd / (si.responses - 2));
      si.index = sd <= 1 ? 0 : Math.trunc((Math.log(sd) / Math.log(2)) * 8 + 0.5);
    }
    setA(T, 'SP', hex(si.index)); setA(T, 'GCD', hex(gcd)); setA(T, 'ISR', hex(rate));
  } else if (si.responses > 0 && E.debugging) E.plain(`Insufficient responses from ${hs.ipS} for TCP sequencing (${si.responses}), OS detection may be less accurate`);
  // IP ID：開著的埠（SEQ 的回應）至少 3 個、關著的（T5–T7）與 ICMP 至少 2 個
  const good = (a) => a.filter((x) => x !== -1);
  const tcpIds = good(hs.ipid.tcp), closedIds = good(hs.ipid.closed), icmpIds = good(hs.ipid.icmp);
  const tcpCls = tcpIds.length >= 3 ? ipidSeq16(tcpIds, hs.local) : IPID.UNKNOWN;
  si.ipidClass = tcpCls;
  const closedCls = closedIds.length >= 2 ? ipidSeq16(closedIds, hs.local) : IPID.UNKNOWN;
  const icmpCls = icmpIds.length >= 2 ? ipidSeq16(icmpIds, hs.local) : IPID.UNKNOWN;
  setA(T, 'TI', ipidAval(tcpCls, tcpIds)); setA(T, 'CI', ipidAval(closedCls, closedIds)); setA(T, 'II', ipidAval(icmpCls, icmpIds));
  const incr = (c) => c === IPID.INCR || c === IPID.BROKEN_INCR || c === IPID.RPI;
  if (incr(tcpCls) && incr(icmpCls)) {
    const n = tcpIds.length, a = Math.trunc(((tcpIds[n - 1] - tcpIds[0]) >>> 0) / (n - 1)) >>> 0;
    setA(T, 'SS', icmpIds[0] < ((tcpIds[n - 1] + 3 * a) >>> 0) ? 'S' : 'O');
  }
  // TCP 時間戳記：每秒平均增加多少
  let hz = 0;
  if (si.tsClass === TSC.UNKNOWN && si.responses >= 2) {
    let up = 0;
    for (let i = 0; i < si.responses - 1; i++) hz += tsDiffs[i] / (usDiffs[i] / 1000000.0) / (si.responses - 1);
    if (hz > 0 && hz < 5.66) { si.tsClass = TSC.HZ2; up = Math.floor(si.ts[0] / 2); }
    else if (hz > 70 && hz < 150) { si.tsClass = TSC.HZ100; up = Math.floor(si.ts[0] / 100); }
    else if (hz > 724 && hz < 1448) { si.tsClass = TSC.HZ1000; up = Math.floor(si.ts[0] / 1000); }
    else if (hz > 0) { si.tsClass = TSC.OTHER; up = Math.floor(si.ts[0] / Math.trunc(0.5 + hz)); }
    if (up > 63072000) {
      if (E.debugging) E.out(`Ignoring claimed ${hs.ipS} uptime of ${Math.trunc(up / 86400)} days`);
      up = 0;
    }
    si.lastboot = Math.floor(E.epoch(hs.seqSent[0] / 1e6)) - up;
  }
  if (si.tsClass === TSC.ZERO) setA(T, 'TS', '0');
  else if (si.tsClass === TSC.UNSUP) setA(T, 'TS', 'U');
  else if (si.tsClass !== TSC.UNKNOWN) {
    const v = hz <= 5.66 ? 1 : hz > 70 && hz <= 150 ? 7 : hz > 150 && hz <= 350 ? 8 : Math.trunc(0.5 + Math.log(hz) / Math.log(2));
    setA(T, 'TS', hex(v));
  }
  hs.tests.SEQ = T;
}
/** makeFP：沒有回應的 ECN、T1–T7、U1、IE 記成 R=N；收到的 TTL 換成「一開始的 TTL」（知道距離的話加回去，不知道就猜 TG） */
function makeFP(S, E, hs) {
  if (!hs.tests.SEQ) makeSeq(S, E, hs);
  if (!hs.tests.OPS && hs.TOpsN === 6 && hs.TOps.every((x) => x != null)) { const t = newTest('OPS'); t.v = [...hs.TOps]; hs.tests.OPS = t; }
  if (!hs.tests.WIN && hs.TWinN === 6 && hs.TWin.every((x) => x != null)) { const t = newTest('WIN'); t.v = [...hs.TWin]; hs.tests.WIN = t; }
  TESTS.slice(3).forEach((id, k) => {
    const i = k + 3;
    if (!hs.tests[id] && ((i >= 3 && i <= 7 && hs.open !== -1) || (i >= 8 && i <= 10 && hs.F.ct !== -1) || i >= 11)) {
      const t = newTest(id); setA(t, 'R', 'N'); hs.tests[id] = t;
    } else if (hs.tests[id]) {
      const t = hs.tests[id], rt = getA(t, 'T');
      if (rt != null) {
        const ttl = parseInt(rt, 16);
        if (hs.distanceGuess === -1) hs.distanceGuess = initialTtl(ttl) - ttl;
        if (hs.distance !== -1) setA(t, 'T', hex(ttl + hs.distance - 1));
        else { setA(t, 'TG', hex(initialTtl(ttl))); setA(t, 'T', null); }
      }
    }
  });
  const fp = {};
  for (const id of TESTS) if (hs.tests[id]) fp[id] = { id, v: [...hs.tests[id].v] };
  return fp;
}

// ───────────── 收到的封包（processResp 與各個 process*Resp） ─────────────
/** get_tcpopt_string：M5B4ST11NW7（MSS 用 %hX、視窗縮放 %hhX、時間戳記兩個值是不是 0）；解析不完回 -1 */
function tcpOptStr(b, T) {
  let len = (b[T + 12] >> 4) * 4 - 20, q = T + 20, s = '';
  while (len > 0 && s.length < 256 - 5) {
    const op = b[q++];
    if (!op) { s += 'L'; len--; }
    else if (op === 1) { s += 'N'; len--; }
    else if (op === 2) { if (len < 4) break; s += 'M' + hex(u16(b, q + 1)); q += 3; len -= 4; }
    else if (op === 3) { if (len < 3) break; s += 'W' + hex(b[q + 1]); q += 2; len -= 3; }
    else if (op === 4) { if (len < 2) break; s += 'S'; q += 1; len -= 2; }
    else if (op === 8) { if (len < 10) break; s += 'T' + (u32(b, q + 1) ? '1' : '0') + (u32(b, q + 5) ? '1' : '0'); q += 9; len -= 10; }
  }
  return len > 0 ? null : s;
}
function quirks(b, T) { const fl = b[T + 13]; return ((b[T + 12] & 0x0f) ? 'R' : '') + (!(fl & TH.URG) && u16(b, T + 18) ? 'U' : ''); }
const DF = (b) => (u16(b, 6) & 0x4000 ? 'Y' : 'N');
function tcpFlagsStr(fl) { return [[TH.ECE, 'E'], [TH.URG, 'U'], [TH.ACK, 'A'], [TH.PSH, 'P'], [TH.RST, 'R'], [TH.SYN, 'S'], [TH.FIN, 'F']].filter(([f]) => fl & f).map(([, c]) => c).join(''); }

function procTSeq(S, E, hs, b, T, no) {
  const id = u16(b, 4);
  if (hs.lastipid !== 0 && id === hs.lastipid) return false; // 掃自己的時候常常收到重複的
  hs.lastipid = id;
  const fl = b[T + 13];
  if (fl & TH.RST) {
    if (hs.si.responses === 0) E.err(`WARNING: RST from ${hs.ipS} port ${hs.open} -- is this port really open?`);
    return false;
  }
  if ((fl & (TH.SYN | TH.ACK)) !== (TH.SYN | TH.ACK)) return false;
  let n = ((u32(b, T + 8) - S.tcpSeqBase - 1) | 0);
  if (n !== no) {
    if (E.debugging) { E.err(`Unable to associate os scan response with sent packet for ${hs.ipS}.`); E.err(`Received ack: ${hex(u32(b, T + 8))}; sequence sent: ${hex(S.tcpSeqBase)}. Packet:`); }
    n = no;
  }
  if (hs.si.seqs[n] !== 0) return false;
  hs.si.responses++;
  hs.si.seqs[n] = u32(b, T + 4);
  hs.si.ipids[n] = id;
  // 時間戳記：沒有這個選項（任何一個回應）就是 U，值是 0 是「0」
  let ts = null;
  for (let len = (b[T + 12] >> 4) * 4 - 20, q = T + 20; len > 0;) {
    const op = b[q];
    if (op === 0) break;
    if (op === 1) { q++; len--; continue; }
    const ol = b[q + 1] || 2;
    if (op === 8 && ol === 10) { ts = u32(b, q + 2); break; }
    q += ol; len -= ol;
  }
  if (ts == null) hs.si.tsClass = TSC.UNSUP;
  else if (ts === 0) hs.si.tsClass = TSC.ZERO;
  hs.si.ts[n] = ts || 0;
  return true;
}
function procTOps(hs, b, T, no) {
  if (hs.tests.OPS || hs.TOps[no] != null) return false;
  hs.TOps[no] = tcpOptStr(b, T) || '';
  hs.TOpsN++;
  return true;
}
function procTWin(hs, b, T, no) {
  if (hs.tests.WIN || hs.TWin[no] != null) return false;
  hs.TWin[no] = hex(u16(b, T + 14));
  hs.TWinN++;
  return true;
}
function procTEcn(hs, b, T) {
  if (hs.tests.ECN) return false;
  const t = newTest('ECN'), fl = b[T + 13];
  setA(t, 'R', 'Y'); setA(t, 'DF', DF(b)); setA(t, 'T', hex(b[8])); setA(t, 'W', hex(u16(b, T + 14)));
  setA(t, 'O', tcpOptStr(b, T) || '');
  setA(t, 'CC', fl & TH.ECE && fl & TH.CWR ? 'S' : fl & TH.ECE ? 'Y' : !(fl & TH.CWR) ? 'N' : 'O');
  setA(t, 'Q', quirks(b, T));
  hs.tests.ECN = t;
  return true;
}
function procT17(S, hs, b, T, no) {
  const id = `T${no + 1}`;
  if (hs.tests[id]) return false;
  const t = newTest(id), fl = b[T + 13], seq = u32(b, T + 4), ack = u32(b, T + 8);
  setA(t, 'R', 'Y'); setA(t, 'DF', DF(b)); setA(t, 'T', hex(b[8]));
  if (no !== 0) setA(t, 'W', hex(u16(b, T + 14)));
  setA(t, 'S', seq === 0 ? 'Z' : seq === S.tcpAck ? 'A' : seq === ((S.tcpAck + 1) >>> 0) ? 'A+' : 'O');
  setA(t, 'A', ack === 0 ? 'Z' : ack === S.tcpSeqBase ? 'S' : ack === ((S.tcpSeqBase + 1) >>> 0) ? 'S+' : 'O');
  setA(t, 'F', tcpFlagsStr(fl));
  if (no !== 0) setA(t, 'O', tcpOptStr(b, T) || '');
  const thl = (b[T + 12] >> 4) * 4, dl = u16(b, 2) - (T) - thl;
  setA(t, 'RD', fl & TH.RST && dl > 0 ? hex(crc32(b, T + thl, dl)) : '0');
  setA(t, 'Q', quirks(b, T));
  hs.tests[id] = t;
  return true;
}
function procTUdp(S, hs, b, I) {
  if (hs.tests.U1) return false;
  const ip2 = I + 8, h2 = (b[ip2] & 15) * 4, udp = ip2 + h2;
  if (!hs.upi || u16(b, udp) !== hs.upi.sport || u16(b, udp + 2) !== hs.upi.dport) return false;
  const t = newTest('U1');
  setA(t, 'R', 'Y');
  if (hs.F.cu === -1) hs.F.cu = hs.upi.dport;
  setA(t, 'DF', DF(b)); setA(t, 'T', hex(b[8])); setA(t, 'IPL', hex(u16(b, 2))); setA(t, 'UN', hex(u32(b, I + 4)));
  setA(t, 'RIPL', u16(b, ip2 + 2) === 328 ? 'G' : hex(u16(b, ip2 + 2)));
  setA(t, 'RID', u16(b, ip2 + 4) === hs.upi.ipid ? 'G' : hex(u16(b, ip2 + 4)));
  const ck = u16(b, ip2 + 10);
  if (ck === 0) setA(t, 'RIPCK', 'Z');
  else { const c = [...b.slice(ip2, ip2 + 20)]; c[10] = 0; c[11] = 0; setA(t, 'RIPCK', cksum(c, 0, 20) === ck ? 'G' : 'I'); }
  setA(t, 'RUCK', u16(b, udp + 6) === hs.upi.udpck ? 'G' : hex(u16(b, udp + 6)));
  let ok = true;
  for (let i = udp + 8; i < u16(b, 2); i++) if (b[i] !== 0x43) { ok = false; break; }
  setA(t, 'RUD', ok ? 'G' : 'I');
  if (hs.distance === -1) hs.distance = S.udpttl - b[ip2 + 8] + 1;
  hs.tests.U1 = t;
  return true;
}
function procTIcmp(hs, b, no) {
  if (hs.tests.IE) return false;
  if (!hs.echo) { hs.echo = b; hs.echoNo = no; return true; }
  if (hs.echoNo === no) return false;
  const [b1, b2] = hs.echoNo === 0 ? [hs.echo, b] : [b, hs.echo];
  const t = newTest('IE'), d1 = u16(b1, 6) & 0x4000, d2 = u16(b2, 6) & 0x4000;
  setA(t, 'R', 'Y');
  setA(t, 'DFI', d1 && d2 ? 'Y' : d1 && !d2 ? 'S' : !d1 && !d2 ? 'N' : 'O');
  setA(t, 'T', hex(b1[8]));
  const c1 = b1[(b1[0] & 15) * 4 + 1], c2 = b2[(b2[0] & 15) * 4 + 1];
  setA(t, 'CD', c1 === c2 ? (c1 === 0 ? 'Z' : hex(c1)) : c1 === 9 && c2 === 0 ? 'S' : 'O');
  hs.tests.IE = t;
  return true;
}

// ───────────── 排程（doSeqTests、doTUITests、startRound、endRound） ─────────────
function perfOf(P) {
  const low = P.minPar || 1, max = Math.max(low, P.maxPar || 300);
  return { low, max, init: Math.max(low, Math.min(max, 10)), ssthresh: 75, caIncr: P.level < 4 ? 1 : 2, div: P.level <= 3 ? 1.5 : P.level <= 4 ? 4 / 3 : 5 / 4 };
}
const newTiming = (perf) => ({ cwnd: perf.init, ssthresh: perf.ssthresh, exp: 0, recv: 0, lastDrop: -1 });
function tAck(x, perf) {
  x.recv++;
  const cc = Math.min(x.exp / x.recv, 50);
  if (x.cwnd < x.ssthresh) { x.cwnd += cc; if (x.cwnd > x.ssthresh) x.cwnd = x.ssthresh; } else x.cwnd += (perf.caIncr / x.cwnd) * cc;
  if (x.cwnd > perf.max) x.cwnd = perf.max;
}

/**
 * 對一組主機做 OS 偵測（OSScan::os_scan_ipv4）。產生器：yield 下一個時刻（模擬時鐘的秒）。
 * E = {
 *   hosts: [{ key, ip, ipS, name（NameIP）, open, closed, closedUdp（-1 是沒有）, ot, ct, cu（從連接埠的結果找到的，SCAN 那一行用）, unrel, local, mac, to（主機的 timeout_info） }],
 *   start（秒）, send(hs, q, t) → { at, frame（回應的訊框）} | null（同時記 Sent、印 SENT）, rcvd(hs, frame, t)（記 Rcvd、印 RCVD）,
 *   timedOut(hs, t), clockStart(hs, t), clockStop(hs, t), P（timing 的參數）, initialRtt（毫秒）, scanDelay（毫秒）, maxTries, ttl（--ttl，-1 是每個封包隨機）,
 *   verbose, debugging, out(行)（LOG_STDOUT）, plain(行), err(行), epoch(秒) → 掃描主機的時鐘（秒）, magic（magic_port）, magicSet
 * }
 * 回傳每台主機的結果 { hs }：hs.F 是 FingerPrintResults（FPs、matches…），hs.done 是有完全符合
 */
export function* osScan(E) {
  let now = E.start;
  const perf = perfOf(E.P), stats = { timing: newTiming(perf), to: { srtt: -1, rttvar: -1, timeout: E.initialRtt * 1000 }, active: 0, sent: 0, sentAtWait: 0 };
  const us = () => Math.round(now * 1e6);
  const S = {
    tcpPortBase: E.magicSet ? E.magic : E.magic + Math.floor(Math.random() * 256),
    udpPortBase: E.magicSet ? E.magic : E.magic + Math.floor(Math.random() * 256),
  };
  const reinit = () => Object.assign(S, { tcpSeqBase: rnd32(), tcpAck: rnd32(), tcpMss: 265, icmpEchoId: rnd16(), icmpEchoSeq: 295, udpttl: (Math.floor(E.epoch(now)) % 14) + 51 });
  reinit();
  const all = [];
  for (const h of E.hosts) {
    if (E.timedOut(h, now)) continue;
    if (h.unrel && E.osscanLimit) { if (E.verbose) E.plain(`Skipping OS Scan against ${h.name} due to absence of open (or perhaps closed) ports`); continue; }
    const hs = { ...h, F: { FPs: [], matches: null, ot: h.ot, ct: h.ct, cu: h.cu, distance: -1, dmethod: null, maxTimingRatio: 0, unrel: !!h.unrel, incomplete: false }, distance: -1, distanceGuess: -1,
      sendDelayMs: Math.max(E.scanDelay, 25), lastProbeSent: us(), timing: newTiming(perf), matches: [], done: false, sentN: 0, started: false };
    freshRound(hs);
    all.push(hs);
  }
  // begin_sniffer：開 pcap（-d 印過濾條件）
  if (all.length && E.debugging && E.sniffer) E.plain(E.sniffer);
  let inc = [...all], nextI = 0;
  const numInitial = inc.length, startT = now;
  const nextHost = () => { const h = inc[nextI % inc.length]; nextI = (nextI + 1) % inc.length; return h; };
  const timeout = (hs) => (hs.to.srtt > 0 ? hs.to.timeout : stats.to.srtt > 0 ? stats.to.timeout : hs.to.timeout);
  const sendOK = () => !(stats.sent - stats.sentAtWait >= 50) && !(stats.timing.cwnd < stats.active + 0.5);
  const arrivals = [];
  const removeCompleted = () => {
    for (const hs of [...inc]) {
      const to = E.timedOut(hs, now);
      if (!hs.done && !to) continue;
      const k = inc.indexOf(hs);
      if (E.verbose && numInitial > 50) {
        const remain = inc.length - 1;
        if (remain && !to) E.out(`Completed os scan against ${hs.ipS} in ${(now - startT).toFixed(3)}s (${remain} ${remain === 1 ? 'host left' : 'hosts left'})`);
        else if (to) E.out(`${hs.ipS} timed out during os scan (${remain} ${remain === 1 ? 'host left' : 'hosts left'})`);
      }
      inc.splice(k, 1);
      if (nextI > k) nextI--;
      if (inc.length) nextI %= inc.length; else nextI = 0;
      E.clockStop(hs, now);
    }
  };

  // 送一個探測：sendNextProbe
  const sendNext = (hs) => {
    const pr = hs.toSend.shift();
    if (!pr) return;
    if (!hs.started) { hs.started = true; E.clockStart(hs, now); }
    const ttl = E.ttl !== -1 ? E.ttl : 37 + Math.floor(Math.random() * 23);
    const q = buildProbe(S, hs, pr, ttl);
    if (pr.type === TYPE.TSEQ) hs.seqSent[pr.sub] = us();
    if (pr.type === TYPE.TUDP) {
      const pb = ipBytes(probeFrame(q, hs.src, hs.ip));
      hs.upi = { sport: q.sport, dport: q.dport, ipid: 0x1042, udpck: u16(pb, 26) };
    }
    const got = E.send(hs, q, now);
    if (got) arrivals.push({ at: got.at, hs, frame: got.frame });
    pr.tryno++;
    if (pr.tryno > 0) { pr.retx = true; pr.prevSent = pr.sent; }
    pr.sent = us();
    hs.lastProbeSent = us();
    hs.sentN++; stats.sent++;
    hs.active.push(pr); stats.active++;
    if (E.debugging > 1) E.plain(`Send probe (type: ${TYPESTR[pr.type]}, subid: ${pr.sub}) to ${hs.ipS}`);
  };
  const addProbe = (hs, type, sub) => hs.toSend.push({ type, sub, tryno: -1, sent: 0, retx: false });
  const getActive = (hs, type, sub) => {
    const k = hs.active.findIndex((p) => p.type === type && p.sub === sub);
    if (k < 0 && E.debugging > 1) E.plain(`Probe doesn't exist! Probe type: ${type}. Probe subid: ${sub}`);
    return k;
  };
  // adjust_times：回應拿來算往返時間；重送過的探測收到回應表示前一個掉了
  const adjust = (hs, pr) => {
    const d = us() - pr.sent;
    adjustTo(hs.to, d, E.P); adjustTo(stats.to, d, E.P);
    stats.timing.exp++; hs.timing.exp++;
    if (pr.tryno > 0) {
      if (E.debugging > 1) E.plain(`OS scan DROPPED probe to ${hs.ipS} detected (tryno ${pr.tryno})`);
      if (pr.sent > hs.timing.lastDrop) { hs.timing.cwnd = perf.low; hs.timing.ssthresh = Math.trunc(Math.max(hs.active.length / perf.div, 2)); hs.timing.lastDrop = us(); }
      if (pr.sent > stats.timing.lastDrop) { stats.timing.cwnd = Math.max(perf.low, stats.timing.cwnd / 2); stats.timing.ssthresh = Math.trunc(Math.max(stats.active / perf.div, 2)); stats.timing.lastDrop = us(); }
    }
    tAck(stats.timing, perf); tAck(hs.timing, perf);
  };
  /** processResp：照收到的封包找是哪一個探測的回應 */
  const processResp = (hs, b) => {
    const len = u16(b, 2), I = (b[0] & 15) * 4;
    if (len < 20 || len < I + 4) return false;
    let l = len - I, useful = false, k = -1;
    if (b[9] === 6) {
      if (l < 20 || l < (b[I + 12] >> 4) * 4) return false;
      const no = u16(b, I + 2) - S.tcpPortBase;
      if (no >= 0 && no < 6) {
        useful = procTSeq(S, E, hs, b, I, no);
        if (useful) { hs.ipid.tcp[no] = u16(b, 4); k = getActive(hs, TYPE.TSEQ, no); }
        if (no === 0) procT17(S, hs, b, I, 0);
        procTOps(hs, b, I, no);
        procTWin(hs, b, I, no);
      } else if (no >= 6 && no < 12) {
        useful = procTOps(hs, b, I, no - 6);
        useful = procTWin(hs, b, I, no - 6) || useful;
        if (useful) k = getActive(hs, TYPE.TOPS, no - 6);
      } else if (no === 12) {
        useful = procTEcn(hs, b, I);
        if (useful) k = getActive(hs, TYPE.TECN, 0);
      } else if (no >= 13 && no < 20) {
        useful = procT17(S, hs, b, I, no - 13);
        if (useful) {
          k = getActive(hs, TYPE.T1_7, no - 13);
          if (no >= 17) hs.ipid.closed[no - 17] = u16(b, 4);
        }
      }
    } else if (b[9] === 1) {
      if (l < 8) return false;
      if (b[I] === 0) {
        const no = u16(b, I + 4) - S.icmpEchoId;
        if (no === 0 || no === 1) {
          useful = procTIcmp(hs, b, no);
          if (useful) k = getActive(hs, TYPE.TICMP, no);
          if (useful && k >= 0 && !hs.active[k].retx) hs.ipid.icmp[no] = u16(b, 4);
        }
      }
      if (b[I] === 3 && b[I + 1] === 3) {
        l -= 8;
        if (l < 28) return false;
        l -= (b[I + 8] & 15) * 4;
        if (l < 8) return false;
        useful = procTUdp(S, hs, b, I);
        if (useful) k = getActive(hs, TYPE.TUDP, 0);
      }
    }
    if (useful && k >= 0) {
      const pr = hs.active[k];
      adjust(hs, pr);
      if (E.debugging > 1) E.plain(`Got a valid response for probe (type: ${TYPESTR[pr.type]} subid: ${pr.sub}) from ${hs.ipS}`);
      hs.active.splice(k, 1); stats.active--;
      return true;
    }
    return false;
  };
  // readipv4_pcap：最多等 toUs 微秒；收到的封包照到達的時間一個一個讀
  const readUntil = function* (stime, expect) {
    let timedout = false;
    do {
      const toUs = Math.max(2000, Math.round((stime - now) * 1e6));
      arrivals.sort((a, b) => a.at - b.at);
      const a = arrivals[0];
      if (!a || a.at > now + toUs / 1e6) {
        now += toUs / 1e6 + 0.00003 + Math.random() * 0.00007;
        yield now;
        if (stime < now) { timedout = true; break; }
        continue;
      }
      arrivals.shift();
      now = Math.max(now, a.at) + 0.000004;
      yield now;
      if (now - stime > 0.2) timedout = true;
      E.rcvd(a.hs, a.frame, now);
      if (!inc.includes(a.hs)) continue;
      const b = ipBytes(a.frame);
      if (processResp(a.hs, b)) expect.n--;
    } while (!timedout && expect.n > 0);
  };
  const seqSendOK = (hs) => {
    if (E.timedOut(hs, now)) return { ok: false, when: now };
    const maxWait = Math.max(100 * 1000, hs.sendDelayMs * 1000), pack = us() - hs.lastProbeSent;
    if (pack < maxWait) return { ok: false, when: (hs.lastProbeSent + maxWait) / 1e6 };
    if (hs.timing.cwnd >= hs.active.length + 0.5) return { ok: true, when: now };
    let early = now + 10;
    for (const p of hs.active) early = Math.min(early, (p.sent + Math.trunc(timeout(hs) / 1000) * 1000) / 1e6);
    let send = (hs.lastProbeSent + maxWait) / 1e6;
    if (send < now) send = now;
    const td = early - send;
    if (td < 0) early = send; else if (td > 0 && hs.timing.cwnd > hs.active.length + 0.5) early = send;
    return { ok: false, when: early };
  };
  const tuiSendOK = (hs) => {
    if (E.timedOut(hs, now)) return { ok: false, when: now };
    if (hs.sendDelayMs > 0) { const pack = Math.trunc((us() - hs.lastProbeSent) / 1000); if (pack < hs.sendDelayMs) return { ok: false, when: (hs.lastProbeSent + hs.sendDelayMs * 1000) / 1e6 }; }
    if (hs.timing.cwnd >= hs.active.length + 0.5) return { ok: true, when: now };
    let early = now + 10;
    for (const p of hs.active) early = Math.min(early, (p.sent + Math.trunc(timeout(hs) / 1000) * 1000) / 1e6);
    if (hs.sendDelayMs > 0) {
      let send = (hs.lastProbeSent + hs.sendDelayMs * 1000) / 1e6;
      if (send < now) send = now;
      const td = early - send;
      if (td < 0) early = send; else if (td > 0 && hs.timing.cwnd > hs.active.length + 0.5) early = send;
    }
    return { ok: false, when: early };
  };
  const nextTimeout = (hs) => { if (!hs.active.length) return null; return Math.min(...hs.active.map((p) => (p.sent + timeout(hs)) / 1e6)); };
  // 送、等、處理逾時：doSeqTests 與 doTUITests 的迴圈一樣，只差「可以送了嗎」與逾時的處理
  const phase = function* (sendOKFn, onTimeout, sleepMsg) {
    let sleep = 0;
    for (;;) {
      if (sleep > 0) { if (E.debugging > 1) E.plain(sleepMsg(Math.round(sleep * 1e6))); now += sleep; yield now; }
      const expect = { n: 0 };
      let unable = 0;
      if (E.debugging > 2) for (const hs of inc) E.plain(`Host ${hs.ipS}. ProbesToSend ${hs.toSend.length}: \tProbesActive ${hs.active.length}`);
      while (inc.length && unable < inc.length && sendOK()) {
        const hs = nextHost();
        if (hs.toSend.length && sendOKFn(hs).ok) { sendNext(hs); expect.n++; unable = 0; } else unable++;
      }
      stats.sentAtWait = stats.sent;
      let stime;
      if (!sendOK()) {
        stime = now + 1;
        for (const hs of inc) { const t = nextTimeout(hs); if (t != null && t < stime) stime = t; }
      } else {
        let found = false;
        for (const hs of inc) {
          const r = sendOKFn(hs);
          if (r.ok) { stime = r.when; found = true; break; }
          if (!found || r.when < stime) { stime = r.when; found = true; }
        }
        if (!found) stime = now;
      }
      if (E.debugging > 2) E.plain(`pcap wait time is ${Math.max(2000, Math.round((stime - now) * 1e6))}.`);
      yield* readUntil(stime, expect);
      removeCompleted();
      let left = 0;
      for (const hs of inc) { onTimeout(hs); left += hs.toSend.length + hs.active.length; }
      sleep = expect.n === 0 ? stime - now : 0;
      if (left <= 0) return;
    }
  };
  const seqTimeouts = (hs) => { for (const p of [...hs.active]) if (us() - p.sent > timeout(hs)) { hs.active.splice(hs.active.indexOf(p), 1); stats.active--; } };
  const tuiTimeouts = (hs) => {
    for (const p of [...hs.active]) {
      if (us() - p.sent <= timeout(hs)) continue;
      hs.active.splice(hs.active.indexOf(p), 1); stats.active--;
      if (p.tryno < 3) hs.toSend.push(p);
    }
  };

  const maxTries = E.maxTries;
  const unmatched = [];
  let itry = 0;
  while (inc.length) {
    if (itry > 0) { now += 1; yield now; }
    if (itry === 3) { now += 1.5; yield now; }
    if (E.verbose) E.out(`${itry === 0 ? 'Initiating' : 'Retrying'} OS detection (try #${itry + 1}) against ${inc.length === 1 ? inc[0].name : `${inc.length} hosts`}`);
    // startRound
    reinit();
    for (const hs of inc) { freshRound(hs); hs.F.FPs[itry] = null; }
    // doSeqTests
    for (const hs of inc) if (hs.open !== -1 && !hs.tests.SEQ) for (let i = 0; i < 6; i++) addProbe(hs, TYPE.TSEQ, i);
    yield* phase(seqSendOK, seqTimeouts, (u) => `Sleep ${u}us for next sequence probe`);
    // doTUITests（順序和 IP ID 的計算有關：六個 SEQ 之後接著 ICMP）
    for (const hs of inc) {
      if (!hs.tests.IE) { addProbe(hs, TYPE.TICMP, 0); addProbe(hs, TYPE.TICMP, 1); }
      if (!hs.tests.U1) addProbe(hs, TYPE.TUDP, 0);
      if (hs.open !== -1) {
        if (!hs.tests.OPS || !hs.tests.WIN) for (let i = 0; i < 6; i++) if (hs.TOps[i] == null || hs.TWin[i] == null) addProbe(hs, TYPE.TOPS, i);
        if (!hs.tests.ECN) addProbe(hs, TYPE.TECN, 0);
        for (let i = 0; i < 4; i++) if (!hs.tests[`T${i + 1}`]) addProbe(hs, TYPE.T1_7, i);
      }
      if (hs.closed !== -1) for (let i = 4; i < 7; i++) if (!hs.tests[`T${i + 1}`]) addProbe(hs, TYPE.T1_7, i);
    }
    yield* phase(tuiSendOK, tuiTimeouts, (u) => `Time to sleep ${u}. Sleeping. `);
    // endRound
    for (const hs of [...inc]) {
      const fp = makeFP(S, E, hs);
      hs.F.FPs[itry] = fp;
      const tr = hs.open < 0 ? 0 : Math.trunc((hs.seqSent[5] - hs.seqSent[0]) / 1000) / 500;
      if (hs.open >= 0 && E.debugging) E.plain(`OS detection timingRatio() == (${E.epoch(hs.seqSent[5] / 1e6).toFixed(3)} - ${E.epoch(hs.seqSent[0] / 1e6).toFixed(3)}) * 1000 / 500 == ${tr.toFixed(3)}`);
      hs.F.maxTimingRatio = Math.max(hs.F.maxTimingRatio, tr);
      const M = matchFp(fp);
      hs.matches[itry] = M;
      if (M.overall === 'success' && M.perfect > 0) {
        hs.seq = { ...hs.si };
        if (itry > 0 && E.verbose) E.out(`WARNING: OS didn't match until try #${itry + 1}`);
        hs.F.matches = M; hs.F.numFPs = itry + 1;
        hs.done = true;
      }
      if (hs.local) { hs.F.distance = 0; hs.F.dmethod = 'L'; }
      else if (hs.mac) { hs.F.distance = 1; hs.F.dmethod = 'D'; }
      else if (hs.distance !== -1) { hs.F.distance = hs.distance; hs.F.dmethod = 'I'; }
      else { hs.F.distance = -1; hs.F.dmethod = null; }
      hs.F.distanceGuess = hs.distanceGuess;
    }
    removeCompleted();
    // expireUnmatchedHosts：試的次數到了（指紋不能提交的話最多 2 次）
    for (const hs of [...inc]) {
      const mt = omitReason(hs.F, E) ? Math.min(maxTries, 2) : maxTries;
      if (hs.F.FPs.filter(Boolean).length >= mt) {
        E.clockStop(hs, now);
        inc.splice(inc.indexOf(hs), 1);
        nextI = 0;
        unmatched.push(hs);
      }
    }
    itry++;
  }
  // findBestFPs：沒有完全符合的，挑分數最高的那一輪
  for (const hs of unmatched) {
    hs.seq = { ...hs.si };
    let best = 0, bi = 0;
    for (let i = 0; i < hs.F.FPs.length; i++) {
      const M = hs.matches[i];
      if (M && M.overall === 'success' && M.m.length && M.acc[0] > best) { best = M.acc[0]; bi = i; if (M.perfect) break; }
    }
    hs.F.matches = matchFp(hs.F.FPs[bi]);
    hs.F.numFPs = hs.F.FPs.length;
    if (E.debugging > 1) {
      E.noxlt(`No OS matches for ${hs.ipS} by new os scan system.\n\nTCP/IP fingerprint:\n${mergeFPs({ ...fpInfo(hs, E), good: true }, false, E.when(now))}`);
    }
  }
  return { end: now, hosts: all };
}

// 目標的距離（currenths->distance）：--traceroute 碰到目標的話是它量到的（DIST_METHOD_TRACEROUTE，traceroute.cc 的 transfer_hops）；
// 判斷能不能提交（OmitSubmissionFP）看的是 OS 偵測自己記的（FPR->distance）
const fpInfo = (hs, E) => ({ FPs: hs.F.FPs.filter(Boolean), ip: hs.ip, distance: hs.tdist ?? hs.F.distance, dmethod: hs.tdist != null ? 'T' : hs.F.dmethod, mac: hs.mac ? hs.mac.toUpperCase().replace(/[^0-9A-F]/g, '') : null, ot: hs.F.ot, ct: hs.F.ct, cu: hs.F.cu, version: E.version, platform: E.platform });

/** FingerPrintResults::OmitSubmissionFP：為什麼這個指紋不適合提交（null 是可以） */
export function omitReason(F, E) {
  if (E.scanDelay > 500) return `Scan delay (${E.scanDelay}) is greater than 500`;
  if (E.level > 4) return 'Timing level 5 (Insane) used';
  if (F.ot <= 0) return 'Missing an open TCP port so results incomplete';
  if (F.ct <= 0) return 'Missing a closed TCP port so results incomplete';
  if (F.distance < -1) return `Host distance (${F.distance} network hops) appears to be negative`;
  if (F.distance > 5) return `Host distance (${F.distance} network hops) is greater than five`;
  if (F.maxTimingRatio > 1.4) return `maxTimingRatio (${F.maxTimingRatio.toExponential(6).replace(/e([+-])(\d)$/, 'e$10$2')}) is greater than 1.4`;
  if (F.cu < 0 && !E.udpscan) return "Didn't receive UDP response. Please try again with -sSU";
  if (F.incomplete) return 'Some probes failed to send so results incomplete';
  return null;
}

// ───────────── 輸出（output.cc 的 printosscanoutput、printosclassificationoutput、write_xml_osmatch） ─────────────
/**
 * 一台主機的 OS 偵測結果。O = { plain(文字), mach(文字), out(文字)（LOG_NORMAL | LOG_SKID_NOXLT | LOG_STDOUT）, X, verbose, debugging, guess（--osscan-guess）,
 *   nowEpoch（現在，秒）, ctime(秒) → 'Wed Dec 17 10:00:00 2026', when → { md, tm }, version, platform, scanDelay, level, udpscan }
 */
export function osOutput(hs, O) {
  const F = hs.F, X = O.X;
  if (!F) return;
  X.start('os');
  const used = (state, proto, port) => { X.empty('portused', [['state', state], ['proto', proto], ['portid', port]]); X.nl(); };
  if (F.ot > 0) used('open', 'tcp', F.ot);
  if (F.ct > 0) used('closed', 'tcp', F.ct);
  if (F.cu > 0) used('closed', 'udp', F.cu);
  const M = F.matches || { overall: 'nomatch', m: [], acc: [], perfect: 0 };
  if (F.unrel && !(M.overall === 'toomany' || (M.perfect > 8 && !O.debugging))) O.plain('Warning: OSScan results may be unreliable because we could not find at least 1 open and 1 closed port\n');
  const reason = omitReason(F, O);
  classOut(classify(M), O.guess || !!reason, O);
  const info = { ...fpInfo(hs, O), good: reason == null };
  const merged = (good, wrap) => mergeFPs({ ...info, good }, wrap, O.when);
  const writeFp = (good, wrap) => {
    const s = merged(good, wrap);
    O.out(`TCP/IP fingerprint:\n${s}\n`);
    X.empty('osfingerprint', [['fingerprint', s]]); X.nl();
  };
  const osmatch = (p, acc) => {
    X.open('osmatch'); X.attr('name', p.name); X.attr('accuracy', Math.trunc(acc * 100)); X.attr('line', p.line);
    if (!p.cls.length) X.closeEmpty();
    else {
      X.closeStart(); X.nl();
      for (const c of p.cls) {
        X.open('osclass'); X.attr('type', c.type); X.attr('vendor', c.vendor); X.attr('osfamily', c.family); if (c.gen) X.attr('osgen', c.gen); X.attr('accuracy', Math.trunc(acc * 100));
        if (!c.cpe.length) X.closeEmpty();
        else { X.closeStart(); for (const cpe of c.cpe) { X.start('cpe'); X.raw(xmlText(cpe)); X.end(); } X.end(); }
        X.nl();
      }
      X.end();
    }
    X.nl();
  };
  if (M.overall === 'success' && (M.perfect <= 8 || O.debugging)) {
    if (M.perfect > 0) {
      for (let i = 0; i < M.perfect; i++) osmatch(M.m[i], M.acc[i]);
      O.mach(`\tOS: ${M.m.slice(0, M.perfect).map((p) => p.name).join('|')}`);
      O.plain(`OS details: ${M.m.slice(0, M.perfect).map((p) => p.name).join(', ')}\n`);
      if (O.debugging || O.verbose > 1) writeFp(reason == null, true);
    } else {
      if ((O.verbose > 1 || O.debugging) && reason) O.out(`OS fingerprint not ideal because: ${reason}\n`);
      for (let i = 0; i < 10 && i < M.m.length && M.acc[i] > M.acc[0] - 0.1; i++) osmatch(M.m[i], M.acc[i]);
      if ((O.guess || reason) && M.m.length) {
        let s = `Aggressive OS guesses: ${M.m[0].name} (${Math.floor(M.acc[0] * 100)}%)`;
        for (let i = 1; i < 10 && M.m.length > i && M.acc[i] > M.acc[0] - 0.1; i++) s += `, ${M.m[i].name} (${Math.floor(M.acc[i] * 100)}%)`;
        O.plain(s + '\n');
      }
      if (!reason) { O.out('No exact OS matches for host (If you know what OS is running on it, see https://nmap.org/submit/ ).\n'); writeFp(true, true); }
      else { O.out('No exact OS matches for host (test conditions non-ideal).\n'); if (O.verbose > 1 || O.debugging) writeFp(false, false); }
    }
  } else if (M.overall === 'nomatch') {
    if (!reason) { O.out('No OS matches for host (If you know what OS is running on it, see https://nmap.org/submit/ ).\n'); writeFp(true, true); }
    else { O.out(`OS fingerprint not ideal because: ${reason}\n`); O.out('No OS matches for host\n'); if (O.debugging || O.verbose > 1) writeFp(false, false); }
  } else {
    O.out('Too many fingerprints match this host to give specific OS details\n');
    if (O.debugging || O.verbose > 1) writeFp(false, false);
  }
  X.end(); X.nl();
  const seq = hs.seq || hs.si;
  if (seq.lastboot) {
    const up = O.nowEpoch - seq.lastboot, tm = O.ctime(seq.lastboot);
    if (O.verbose) O.plain(`Uptime guess: ${(up / 86400).toFixed(3)} days (since ${tm})\n`);
    X.empty('uptime', [['seconds', up.toFixed(0)], ['lastboot', tm]]); X.nl();
  }
  const dist = hs.tdist ?? F.distance;
  if (dist !== -1) {
    O.plain(`Network Distance: ${dist} hop${dist === 1 ? '' : 's'}\n`);
    X.empty('distance', [['value', dist]]); X.nl();
  }
  if (seq.responses > 3) {
    X.empty('tcpsequence', [['index', seq.index], ['difficulty', seqDifficulty(seq.index)], ['values', seq.seqs.slice(0, seq.responses).map(hex).join(',')]]); X.nl();
    if (O.verbose) O.plain(`TCP Sequence Prediction: Difficulty=${seq.index} (${seqDifficulty(seq.index)})\n`);
    O.mach(`\tSeq Index: ${seq.index}`);
  }
  if (seq.responses > 2) {
    X.empty('ipidsequence', [['class', IPID_TXT[seq.ipidClass]], ['values', seq.ipids.slice(0, seq.responses).map((v) => hex(v & 0xffff)).join(',')]]); X.nl();
    if (O.verbose) O.plain(`IP ID Sequence Generation: ${IPID_TXT[seq.ipidClass]}\n`);
    O.mach(`\tIP ID Seq: ${IPID_TXT[seq.ipidClass]}`);
    X.empty('tcptssequence', [['class', TS_TXT[seq.tsClass]], ...(seq.tsClass !== TSC.UNSUP ? [['values', seq.ts.slice(0, seq.responses).map(hex).join(',')]] : [])]); X.nl();
  }
}
const xmlText = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** printosclassificationoutput：Device type、Running（沒有完全符合是 JUST GUESSING）、OS CPE —— 最多 8 種，超過就整段不印 */
function classOut(R, guess, O) {
  if (R.overall !== 'success') return;
  const types = [], cpes = [], fam = [], gens = [], facc = [];
  let overflow = false;
  const add = (arr, v) => { if (arr.includes(v)) return; if (arr.length >= 8) { overflow = true; return; } arr.push(v); };
  for (let i = 0; i < R.cls.length; i++) {
    if ((!guess && i >= R.perfect) || R.acc[i] <= R.acc[0] - 0.1 || (R.acc[i] < 1.0 && i > 9)) break;
    const c = R.cls[i];
    add(types, c.type);
    for (const x of c.cpe) add(cpes, x);
    const full = c.vendor === c.family ? c.family : `${c.vendor} ${c.family}`;
    const k = fam.indexOf(full);
    if (k >= 0) { if (c.gen && !gens[k].includes(c.gen)) gens[k] += (gens[k] ? '|' : '') + c.gen; continue; }
    if (fam.length >= 8) { overflow = true; break; }
    fam.push(full); gens.push(c.gen || ''); facc.push(R.acc[i]);
  }
  if (overflow || !fam.length) return;
  O.plain(`Device type: ${types.join('|')}\n`);
  O.plain(`Running${R.perfect === 0 ? ' (JUST GUESSING)' : ''}: ${fam.map((f, k) => `${f}${gens[k] ? ' ' + gens[k] : ''}${k >= R.perfect ? ` (${Math.floor(facc[k] * 100)}%)` : ''}`).join(', ')}\n`);
  if (cpes.length) O.plain(`OS CPE: ${cpes.join(' ')}\n`);
}
