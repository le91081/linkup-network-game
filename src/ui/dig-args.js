// dig 9.18 的參數（dig.c 的 parse_args、plus_option、dash_option、printgreeting；ui/term-dns.js 用）：
// 先讀完全部的參數才開始查。第一個名稱之前的選項、類型、@伺服器是每一個名稱共用的，名稱後面的只算前面那一個名稱；
// +short 與 +cmd 是整個程式一份，寫在哪裡都一樣
import { parseIp } from '../engine/ip.js';
import { ptrName } from '../engine/dns.js';

export const DIG_VERSION = '9.18.28-0ubuntu0.24.04.1-Ubuntu';
/** 寫了就當成類型的字（dns_rdatatype_fromtext）；模擬有做的是 term-dns.js 的 DIG_TYPES */
const RR_TYPES = new Set(('A AAAA AFSDB AMTRELAY ANY APL ATMA AVC AXFR CAA CDNSKEY CDS CERT CNAME CSYNC DHCID DLV DNAME DNSKEY DOA DS EID EUI48 EUI64 GID GPOS HINFO HIP HTTPS IPSECKEY ISDN IXFR KEY KX L32 L64 LOC LP '
  + 'MAILA MAILB MB MD MF MG MINFO MR MX NAPTR NID NIMLOC NINFO NS NSAP NSAP-PTR NSEC NSEC3 NSEC3PARAM NULL NXT OPENPGPKEY OPT PTR PX RKEY RP RRSIG RT SIG SINK SMIMEA SOA SPF SRV SSHFP SVCB TA TALINK TKEY TLSA TSIG TXT '
  + 'UID UINFO UNSPEC URI WKS X25 ZONEMD').split(' '));
const isType = (v) => RR_TYPES.has(v) || /^TYPE\d+$/.test(v) || /^IXFR=/.test(v);
/** 類別（dns_rdataclass_fromtext）：ANY 會先當成類型 */
const CLASSES = { IN: 'IN', CH: 'CH', CHAOS: 'CH', HS: 'HS', HESIOD: 'HS', ANY: 'ANY', NONE: 'NONE', RESERVED0: 'RESERVED0' };
const classOf = (v) => CLASSES[v] || (/^CLASS\d+$/.test(v) ? v : null);

/**
 * +選項的全名與最短可以縮寫成幾個字：plus_option 先看前面幾個字元決定是哪一個，再比是不是全名的開頭（FULLCHECK）。
 * 後面的 = 是一定要有值的（沒有值、或前面加 no，就是認不得的選項）
 */
const PLUS = ('aaonly:2 aaflag:2 additional:3 adflag:2 all:2 answer:2 authority:2 badcookie:2 besteffort:2 bufsize:2 cdflag:2 class:2 cmd:2 comments:3 cookie:3 crypto:2 defname:2 dns64prefix:4 dnssec:4 domain:3= '
  + 'dscp:2 edns:4 ednsflags:5 ednsnegotiation:5 ednsopt:5 expandaaaa:4 expire:4 fail:2 fuzztime:2 header-only:2 https:5 https-post:7 https-get:7 http-plain:10 http-plain-post:12 http-plain-get:12 identify:3 idnin:4 idnout:4 ignore:1 '
  + 'keepalive:5 keepopen:5 mapped:2 multiline:2 ndots:2= nsid:3 nssearch:3 onesoa:2 opcode:2 padding:1 qid:2 qr:2 question:2 raflag:2 rdflag:2 recurse:3 retry:3= retries:3= rrcomments:2 search:2 short:4 showbadcookie:5 showsearch:5 '
  + 'sigchase:2 split:2 stats:2 subnet:2 tcflag:3 tcp:3 timeout:2= tls:3 tls-ca:5 tls-certfile:5 tls-hostname:5 tls-keyfile:5 topdown:2 trace:3 tries:3= trusted-key:3 ttl:3 ttlid:4 ttlunits:4 unexpected:3 unknownformat:3 vc:1 yaml:1 zflag:1')
  .split(' ').map((x) => { const m = /^(.+):(\d+)(=?)$/.exec(x); return { name: m[1], min: +m[2], need: !!m[3] }; });
function plusOf(text) {
  const [, raw, , value] = /^([^=]*)(=(.*))?$/.exec(text);
  const no = /^no/i.test(raw), cmd = (no ? raw.slice(2) : raw).toLowerCase();
  if (cmd === 'do') return { name: 'dnssec', on: !no }; // +do 是 +dnssec 的別名
  const p = PLUS.find((x) => x.name === cmd) || PLUS.find((x) => cmd.length >= x.min && x.name.startsWith(cmd));
  return p && !(p.need && (no || !value)) ? { name: p.name, on: !no, value } : null;
}

const USAGE = ['Usage:  dig [@global-server] [domain] [q-type] [q-class] {q-opt}', '            {global-d-opt} host [@local-server] {local-d-opt}', '            [ host [@local-server] {local-d-opt} [...]]', '', 'Use "dig -h" (or "dig -h | more") for complete list of options'];
const invalid = (o) => ({ err: [`Invalid option: ${o}`, ...USAGE] });
/** -x 後面的位址：IPv4 倒過來接 in-addr.arpa（get_reverse 不檢查是不是數字）；IPv6 是 null */
const reverseOf = (v) => (v.includes(':') ? null : parseIp(v) != null ? ptrName(parseIp(v)) : `${v.split('.').reverse().join('.')}.in-addr.arpa`);

/**
 * 讀參數。addServer(文字) 回傳 { ip, named } 或 null（查不到那台伺服器：已經印了錯誤，整個指令結束）。回傳
 * { lookups, short, cmd, greeting, warn, port } 或 { err: [行…] }、{ version }、{ help }、{ abort }。
 * lookups 的每一筆：{ name, type, cls, servers, question, answer, authority, additional, comments, stats, dnssec, cd, tcp, recurse, trace }
 */
export function digArgs(args, addServer) {
  const g = { lookups: [], short: false, cmd: true, greeting: [], warn: [], port: 53 };
  const def = { name: '', type: 'A', typeSet: false, cls: 'IN', clsSet: false, servers: [], question: true, answer: true, authority: true, additional: true, comments: true, stats: true, dnssec: false, cd: false, tcp: false, recurse: true, trace: false };
  let cur = def, open = true, first = true, found = 0, plusQuestion = false, plusComments = false;
  const add = (name, over = {}) => {
    cur = { ...def, servers: [...def.servers], ...over, name: name === '.' ? name : name.replace(/\.$/, '') };
    // 標頭在看到第一個名稱的時候就組好：後面的 +nocmd 只決定印不印
    if (first && g.cmd) g.greeting = ['', `; <<>> DiG ${DIG_VERSION} <<>> ${args.join(' ')}`, ...(found ? [`; (${found} server${found > 1 ? 's' : ''} found)`] : []), `;; global options:${g.short ? ' +short' : ''} +cmd`];
    first = false;
    g.lookups.push(cur);
  };
  const setType = (v) => {
    if (cur.typeSet) g.warn.push(';; Warning, extra type option');
    cur.type = v; cur.typeSet = true;
    if (/^[AI]XFR/.test(v)) { cur.question = plusQuestion; cur.comments = plusComments; } // 區域轉送預設只印記錄
  };
  const setClass = (v) => { if (cur.clsSet) g.warn.push(';; Warning, extra class option'); cur.cls = v; cur.clsSet = true; };
  const plus = (o) => {
    const p = plusOf(o);
    if (!p) return false;
    const { name, on } = p;
    if (name === 'all') { for (const k of ['question', 'answer', 'authority', 'additional', 'comments', 'stats']) cur[k] = on; g.cmd = on; }
    else if (name === 'short') {
      g.short = on;
      if (on) { g.cmd = false; Object.assign(cur, { question: false, answer: true, authority: false, additional: false, comments: false, stats: false }); }
    } else if (name === 'cmd') g.cmd = on;
    else if (['question', 'answer', 'authority', 'additional', 'comments', 'stats', 'dnssec'].includes(name)) cur[name] = on;
    else if (name === 'trace') { cur.trace = on; if (on) Object.assign(cur, { recurse: true, comments: false, stats: false, additional: false, authority: true, question: false, dnssec: true }); } // 後面的選項還可以改回來（+nodnssec）
    else if (name === 'cdflag') cur.cd = on;
    else if (name === 'tcp' || name === 'vc') cur.tcp = on;
    else if (name === 'recurse' || name === 'rdflag') cur.recurse = on;
    if (cur === def && name === 'question') plusQuestion = on;
    if (cur === def && name === 'comments') plusComments = on;
    return true;
  };
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (a.startsWith('%')) break;
    if (a.startsWith('@')) {
      const s = addServer(a.slice(1));
      if (!s) return { abort: true };
      cur.servers.push(s); found = 1;
    } else if (a.startsWith('+')) {
      if (!plus(a.slice(1))) return invalid(a.split('=')[0]);
    } else if (a.startsWith('-')) {
      // 不帶值的可以連在一起、寫在帶值的前面（-4x 8.8.8.8）
      const flags = /^[46dhimnruv]*/.exec(a.slice(1))[0], rest = a.slice(1 + flags.length);
      if (flags.includes('h')) return { help: true };
      if (flags.includes('v')) return { version: `DiG ${DIG_VERSION}` };
      if (!rest && flags) continue;
      const opt = rest[0] || '', v = rest.length > 1 ? rest.slice(1) : args[++k], up = (v ?? '').toUpperCase();
      if (v == null || !opt || !'bcfkpqtxy'.includes(opt)) return invalid(`-${rest}`);
      if (opt === 'q') add(v);
      else if (opt === 'x') { const rev = reverseOf(v); add(rev ?? v, { ...(def.typeSet ? {} : { type: 'PTR' }), ...(rev == null ? { rev6: true } : {}) }); }
      else if (opt === 't') { open = false; if (isType(up) && up !== 'IXFR') setType(up); else g.warn.push(`;; Warning, ignoring invalid type ${v}`); }
      else if (opt === 'c') { open = false; if (classOf(up)) setClass(classOf(up)); else g.warn.push(`;; Warning, ignoring invalid class ${v}`); }
      else if (opt === 'p') { if (!/^\d+$/.test(v) || +v > 65535) return { err: ["dig: Couldn't parse port number"] }; g.port = +v; }
      else if (opt === 'f') return { batch: true };
    } else {
      const up = a.toUpperCase();
      if (open && up === 'IXFR') g.warn.push(';; Warning, ixfr requires a serial number');
      else if (open && isType(up)) setType(up);
      else if (open && classOf(up)) setClass(classOf(up));
      else add(a);
    }
  }
  return g;
}
