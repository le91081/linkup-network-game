// nmap 7.94SVN（Ubuntu 24.04 的 nmap 7.94+git20230807.3be01efb1+dfsg-3build2）。照 nmap.cc 的 parse_options / apply_delayed_options、
// NmapOps::ValidateOptions、scan_lists.cc 的埠清單、TargetGroup.cc 的目標寫法、output.cc 的輸出做的。
// 選項是 glibc 的 getopt_long_only：長選項也可以只用一個 -（-iL、-oN、-sI 是長選項），沒有歧義的前綴也算（--top = --top-ports）。
// 探測是真的封包（engine/nmapscan.js）；送的時間照 nmap 的掃描引擎（ultra_scan：壅塞視窗、往返時間的估計、逾時重送、對方的 ICMP 速率限制）
// 在模擬時鐘上排，tcpdump 抓得到一樣的時間與重送。
import { TOP_TCP, TOP_UDP, SVC_COUNT, SVC_NAME, MAC_VENDOR, inServices } from '../engine/nmapsvc.js';
import { parseIp, fmtIp } from '../engine/ip.js';
import { parseIp6, fmtIp6 as fmtAddr6 } from '../engine/ip6.js';
import { lookupRoute } from '../engine/sim.js';
import { nmapProbe, osProbe, isOwn, srcFor, icmpLimiter, udpPayloads } from '../engine/nmapscan.js';
import { loadOsDb, osScan, osOutput, probeFrame as osProbeFrame, replyFrame as osReplyFrame } from './nmap-os.js';
import { routeState, traceRemote, traceDirect, traceOutput, ispHopMs } from './nmap-route.js';
import { iflistTables } from './nmap-iflist.js';
import { TH, kernelIpid } from '../engine/osstack.js';
import { osOf } from '../engine/sim/core.js';
import { ultraScan, newTo, basePorts, adjustTo } from '../engine/nmapengine.js';
import { hdrInfo, ipBytes, arpInfo, LOW, MEDIUM, HIGH } from '../engine/nmaptrace.js';
import { dnsPayload } from '../engine/pcap.js';
import { svDb, serviceScan, deduction, fullVersion, serviceName, fpForXml, serviceInfo, PS as SVPS } from './nmap-sv.js';
import { NSP } from '../engine/nmapprobes.js';
import { gameNet } from './nmap-svnet.js';
import { nseScan, unknownScripts, scriptStr, scriptLines, protectXml, Tostr } from './nmap-nse.js';
import { chooseScripts, parseArgs, prettyArgs } from './nse-select.js';

// nmap-service-probes（engine/nmapprobes.js）：第一次 -sV 的時候才編譯規則
let SVDB = null;
const svDbOf = () => SVDB || (SVDB = svDb(NSP));

export const NMAP_VERSION = '7.94SVN';
const NMAP_URL = 'https://nmap.org';

/** nmap -h（printusage，nmap.cc 193–312；和 docs/nmap.usage.txt 一字不差） */
const USAGE = [
  "Nmap 7.94SVN ( https://nmap.org )",
  "Usage: nmap [Scan Type(s)] [Options] {target specification}",
  "TARGET SPECIFICATION:",
  "  Can pass hostnames, IP addresses, networks, etc.",
  "  Ex: scanme.nmap.org, microsoft.com/24, 192.168.0.1; 10.0.0-255.1-254",
  "  -iL <inputfilename>: Input from list of hosts/networks",
  "  -iR <num hosts>: Choose random targets",
  "  --exclude <host1[,host2][,host3],...>: Exclude hosts/networks",
  "  --excludefile <exclude_file>: Exclude list from file",
  "HOST DISCOVERY:",
  "  -sL: List Scan - simply list targets to scan",
  "  -sn: Ping Scan - disable port scan",
  "  -Pn: Treat all hosts as online -- skip host discovery",
  "  -PS/PA/PU/PY[portlist]: TCP SYN/ACK, UDP or SCTP discovery to given ports",
  "  -PE/PP/PM: ICMP echo, timestamp, and netmask request discovery probes",
  "  -PO[protocol list]: IP Protocol Ping",
  "  -n/-R: Never do DNS resolution/Always resolve [default: sometimes]",
  "  --dns-servers <serv1[,serv2],...>: Specify custom DNS servers",
  "  --system-dns: Use OS's DNS resolver",
  "  --traceroute: Trace hop path to each host",
  "SCAN TECHNIQUES:",
  "  -sS/sT/sA/sW/sM: TCP SYN/Connect()/ACK/Window/Maimon scans",
  "  -sU: UDP Scan",
  "  -sN/sF/sX: TCP Null, FIN, and Xmas scans",
  "  --scanflags <flags>: Customize TCP scan flags",
  "  -sI <zombie host[:probeport]>: Idle scan",
  "  -sY/sZ: SCTP INIT/COOKIE-ECHO scans",
  "  -sO: IP protocol scan",
  "  -b <FTP relay host>: FTP bounce scan",
  "PORT SPECIFICATION AND SCAN ORDER:",
  "  -p <port ranges>: Only scan specified ports",
  "    Ex: -p22; -p1-65535; -p U:53,111,137,T:21-25,80,139,8080,S:9",
  "  --exclude-ports <port ranges>: Exclude the specified ports from scanning",
  "  -F: Fast mode - Scan fewer ports than the default scan",
  "  -r: Scan ports sequentially - don't randomize",
  "  --top-ports <number>: Scan <number> most common ports",
  "  --port-ratio <ratio>: Scan ports more common than <ratio>",
  "SERVICE/VERSION DETECTION:",
  "  -sV: Probe open ports to determine service/version info",
  "  --version-intensity <level>: Set from 0 (light) to 9 (try all probes)",
  "  --version-light: Limit to most likely probes (intensity 2)",
  "  --version-all: Try every single probe (intensity 9)",
  "  --version-trace: Show detailed version scan activity (for debugging)",
  "SCRIPT SCAN:",
  "  -sC: equivalent to --script=default",
  "  --script=<Lua scripts>: <Lua scripts> is a comma separated list of",
  "           directories, script-files or script-categories",
  "  --script-args=<n1=v1,[n2=v2,...]>: provide arguments to scripts",
  "  --script-args-file=filename: provide NSE script args in a file",
  "  --script-trace: Show all data sent and received",
  "  --script-updatedb: Update the script database.",
  "  --script-help=<Lua scripts>: Show help about scripts.",
  "           <Lua scripts> is a comma-separated list of script-files or",
  "           script-categories.",
  "OS DETECTION:",
  "  -O: Enable OS detection",
  "  --osscan-limit: Limit OS detection to promising targets",
  "  --osscan-guess: Guess OS more aggressively",
  "TIMING AND PERFORMANCE:",
  "  Options which take <time> are in seconds, or append 'ms' (milliseconds),",
  "  's' (seconds), 'm' (minutes), or 'h' (hours) to the value (e.g. 30m).",
  "  -T<0-5>: Set timing template (higher is faster)",
  "  --min-hostgroup/max-hostgroup <size>: Parallel host scan group sizes",
  "  --min-parallelism/max-parallelism <numprobes>: Probe parallelization",
  "  --min-rtt-timeout/max-rtt-timeout/initial-rtt-timeout <time>: Specifies",
  "      probe round trip time.",
  "  --max-retries <tries>: Caps number of port scan probe retransmissions.",
  "  --host-timeout <time>: Give up on target after this long",
  "  --scan-delay/--max-scan-delay <time>: Adjust delay between probes",
  "  --min-rate <number>: Send packets no slower than <number> per second",
  "  --max-rate <number>: Send packets no faster than <number> per second",
  "FIREWALL/IDS EVASION AND SPOOFING:",
  "  -f; --mtu <val>: fragment packets (optionally w/given MTU)",
  "  -D <decoy1,decoy2[,ME],...>: Cloak a scan with decoys",
  "  -S <IP_Address>: Spoof source address",
  "  -e <iface>: Use specified interface",
  "  -g/--source-port <portnum>: Use given port number",
  "  --proxies <url1,[url2],...>: Relay connections through HTTP/SOCKS4 proxies",
  "  --data <hex string>: Append a custom payload to sent packets",
  "  --data-string <string>: Append a custom ASCII string to sent packets",
  "  --data-length <num>: Append random data to sent packets",
  "  --ip-options <options>: Send packets with specified ip options",
  "  --ttl <val>: Set IP time-to-live field",
  "  --spoof-mac <mac address/prefix/vendor name>: Spoof your MAC address",
  "  --badsum: Send packets with a bogus TCP/UDP/SCTP checksum",
  "OUTPUT:",
  "  -oN/-oX/-oS/-oG <file>: Output scan in normal, XML, s|<rIpt kIddi3,",
  "     and Grepable format, respectively, to the given filename.",
  "  -oA <basename>: Output in the three major formats at once",
  "  -v: Increase verbosity level (use -vv or more for greater effect)",
  "  -d: Increase debugging level (use -dd or more for greater effect)",
  "  --reason: Display the reason a port is in a particular state",
  "  --open: Only show open (or possibly open) ports",
  "  --packet-trace: Show all packets sent and received",
  "  --iflist: Print host interfaces and routes (for debugging)",
  "  --append-output: Append to rather than clobber specified output files",
  "  --resume <filename>: Resume an aborted scan",
  "  --noninteractive: Disable runtime interactions via keyboard",
  "  --stylesheet <path/URL>: XSL stylesheet to transform XML output to HTML",
  "  --webxml: Reference stylesheet from Nmap.Org for more portable XML",
  "  --no-stylesheet: Prevent associating of XSL stylesheet w/XML output",
  "MISC:",
  "  -6: Enable IPv6 scanning",
  "  -A: Enable OS detection, version detection, script scanning, and traceroute",
  "  --datadir <dirname>: Specify custom Nmap data file location",
  "  --send-eth/--send-ip: Send using raw ethernet frames or IP packets",
  "  --privileged: Assume that the user is fully privileged",
  "  --unprivileged: Assume the user lacks raw socket privileges",
  "  -V: Print version number",
  "  -h: Print this help summary page.",
  "EXAMPLES:",
  "  nmap -v -A scanme.nmap.org",
  "  nmap -v -sn 192.168.0.0/16 10.0.0.0/8",
  "  nmap -v -iR 10000 -Pn -p 80",
  "SEE THE MAN PAGE (https://nmap.org/book/man.html) FOR MORE OPTIONS AND EXAMPLES"
];

/** nmap -V（display_nmap_version）：Ubuntu 的套件連到系統的函式庫，只有 libdnet 是 nmap 自己帶的 */
const VERSION_LINES = [
  `Nmap version ${NMAP_VERSION} ( ${NMAP_URL} )`,
  'Platform: x86_64-pc-linux-gnu',
  'Compiled with: liblua-5.4.6 openssl-3.0.13 libssh2-1.11.0 libz-1.3 libpcre2-10.42 libpcap-1.10.4 nmap-libdnet-1.12 ipv6',
  'Compiled without:',
  'Available nsock engines: epoll poll select',
];

// ---------------------------------------------------------------------------------------------------------------------------
// getopt_long_only（glibc 2.39）

const OPTSTRING = '46Ab:D:d::e:Ffg:hIi:M:m:nO::o:P::p:qRrS:s::T:Vv::';
const SHORT = (() => {
  const m = new Map();
  for (let i = 0; i < OPTSTRING.length; i++) {
    const c = OPTSTRING[i];
    let n = 0;
    if (OPTSTRING[i + 1] === ':') { n = 1; i++; if (OPTSTRING[i + 1] === ':') { n = 2; i++; } }
    m.set(c, n);
  }
  return m;
})();
// 長選項，照 nmap.cc 的 long_options 的順序（歧義的時候 glibc 照這個順序列出來）：名稱:參數（0 沒有、1 一定要、2 可有可無）[:對應的短選項]
const LONG = ('version:0:V verbose:0:v datadir:1 servicedb:1 versiondb:1 debug:2:d help:0:h iflist:0 release-memory:0 nogcc:0 max-os-tries:1 '
  + 'max-parallelism:1:M min-parallelism:1 timing:1:T max-rtt-timeout:1 min-rtt-timeout:1 initial-rtt-timeout:1 excludefile:1 exclude:1 '
  + 'max-hostgroup:1 min-hostgroup:1 open:0 scanflags:1 defeat-rst-ratelimit:0 defeat-icmp-ratelimit:0 host-timeout:1 scan-delay:1 '
  + 'max-scan-delay:1 max-retries:1 oA:1 oN:1 oM:1 oG:1 oS:1 oH:1 oX:1 iL:1 iR:1 sI:1 source-port:1:g randomize-hosts:0 nsock-engine:1 '
  + 'proxies:1 proxy:1 discovery-ignore-rst:0 osscan-limit:0 osscan-guess:0 fuzzy:0 packet-trace:0 version-trace:0 data:1 data-string:1 '
  + 'data-length:1 send-eth:0 send-ip:0 stylesheet:1 no-stylesheet:0 webxml:0 rH:0 vv:0 ff:0 privileged:0 unprivileged:0 mtu:1 '
  + 'append-output:0 noninteractive:0 spoof-mac:1 thc:0 badsum:0 ttl:1 traceroute:0 reason:0 allports:0 version-intensity:1 '
  + 'version-light:0 version-all:0 system-dns:0 resolve-all:0 unique:0 log-errors:0 deprecated-xml-osclass:0 yoloscan:0 dns-servers:1 '
  + 'port-ratio:1 exclude-ports:1 top-ports:1 script:1 script-trace:0 script-updatedb:0 script-args:1 script-args-file:1 script-help:1 '
  + 'script-timeout:1 ip-options:1 min-rate:1 max-rate:1 adler32:0 stats-every:1 disable-arp-ping:0 route-dst:1 resume:1')
  .split(' ').map((x) => { const [name, has, val] = x.split(':'); return { name, has: +has, val: val || null }; });

/**
 * 一個一個取出選項（glibc 的順序：選項照寫的順序處理，不是選項的參數（目標）收到 rest，-- 之後全部是目標）。
 * 回傳 next()：{ c（短選項的字母，長選項沒有對應的是 0）, name（長選項）, arg } | { err: 訊息 } | null（沒有了）
 */
function getopt(argv) {
  const prog = argv[0], st = { i: 1, nc: null, rest: [] };
  const longOpt = (body, prefix) => {
    const eq = body.indexOf('='), name = eq < 0 ? body : body.slice(0, eq);
    let found = LONG.find((l) => l.name === name);
    if (!found) {
      const cands = LONG.filter((l) => l.name.startsWith(name));
      if (cands.length > 1) { st.i++; return { err: `${prog}: option '${prefix}${body}' is ambiguous; possibilities:${cands.map((l) => ` '${prefix}${l.name}'`).join('')}` }; }
      found = cands[0];
    }
    if (!found) {
      if (prefix === '--' || !SHORT.has(body[0])) { st.i++; return { err: `${prog}: unrecognized option '${prefix}${body}'` }; }
      return -1; // 當成短選項
    }
    st.i++;
    let arg = null;
    if (eq >= 0) {
      if (!found.has) return { err: `${prog}: option '${prefix}${found.name}' doesn't allow an argument` };
      arg = body.slice(eq + 1);
    } else if (found.has === 1) {
      if (st.i < argv.length) arg = argv[st.i++];
      else return { err: `${prog}: option '${prefix}${found.name}' requires an argument` };
    }
    return { c: found.val || 0, name: found.name, arg };
  };
  const shortOpt = () => {
    const c = st.nc[0];
    st.nc = st.nc.slice(1) || null;
    if (!SHORT.has(c) || c === ':') { st.nc = null; return { err: `${prog}: invalid option -- '${c}'` }; }
    const has = SHORT.get(c);
    let arg = null;
    if (has === 1) {
      if (st.nc) { arg = st.nc; st.nc = null; } else if (st.i < argv.length) arg = argv[st.i++];
      else return { err: `${prog}: option requires an argument -- '${c}'` };
    } else if (has === 2) { arg = st.nc || null; st.nc = null; }
    return { c, arg };
  };
  const next = () => {
    for (;;) {
      if (st.nc) return shortOpt();
      if (st.i >= argv.length) return null;
      const a = argv[st.i];
      if (a === '--') { st.rest.push(...argv.slice(st.i + 1)); st.i = argv.length; return null; }
      if (a[0] !== '-' || a.length === 1) { st.rest.push(a); st.i++; continue; }
      if (a[1] === '-') return longOpt(a.slice(2), '--');
      if (a.length > 2 || !SHORT.has(a[1])) { const r = longOpt(a.slice(1), '-'); if (r !== -1) return r; }
      st.nc = a.slice(1);
      st.i++;
    }
  };
  return { next, rest: st.rest };
}

// ---------------------------------------------------------------------------------------------------------------------------
// 小工具（nbase）

/** fatal()：訊息、QUITTING!，結束碼 1（pfatal：「訊息: strerror (errno)」，沒有 QUITTING!） */
class Fatal { constructor(msg, p = false) { this.msg = msg; this.p = p; } }
/** exit(n)（-h、-V、getopt 的錯誤…） */
class Exit { constructor(code) { this.code = code; } }
const fatal = (msg) => { throw new Fatal(msg); };

/** C 的 strtod：開頭的數字（後面可以有別的字），沒有數字是 { v: 0, tail: 原字串 } */
function strtod(s) {
  const m = /^[ \t\n\v\f\r]*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|[+-]?(?:inf(?:inity)?|nan))/i.exec(s);
  if (!m) return { v: 0, tail: s, none: true };
  const t = m[1].toLowerCase().replace(/^\+/, '');
  const v = /inf/.test(t) ? (t[0] === '-' ? -Infinity : Infinity) : /nan/.test(t) ? NaN : Number(t);
  return { v, tail: s.slice(m[0].length) };
}
/** atoi */
const atoi = (s) => { const m = /^[ \t\n\v\f\r]*([+-]?\d+)/.exec(s || ''); return m ? Math.trunc(Number(m[1])) | 0 : 0; };
/** tval2secs：數字加上 ms / s / m / h（不分大小寫），沒有單位是秒；看不懂是 -1 */
function tval2secs(s) {
  if (!s) return -1;
  const { v, tail } = strtod(s);
  const u = tail.toLowerCase();
  if (u === 'ms') return v / 1000;
  if (u === '' || u === 's') return v;
  if (u === 'm') return v * 60;
  if (u === 'h') return v * 3600;
  return -1;
}
const tval2msecs = (s) => { const x = tval2secs(s); return x === -1 ? -1 : Math.trunc(x * 1000); };
const tvalUnit = (s) => { const { tail } = strtod(s); return tail ? tail : null; };
/** printf 的 %g */
export function fmtG(x, prec = 6) {
  if (!isFinite(x)) return isNaN(x) ? 'nan' : x < 0 ? '-inf' : 'inf';
  if (x === 0) return '0';
  const e = Math.floor(Math.log10(Math.abs(x)));
  let s;
  if (e < -4 || e >= prec) {
    s = x.toExponential(prec - 1).replace(/\.?0+e/, 'e');
    s = s.replace(/e([+-])(\d)$/, 'e$10$2');
  } else s = x.toFixed(Math.max(0, prec - 1 - e)).replace(/\.?0+$/, '');
  return s;
}
/** num_to_string_sigdigits（nbase）：有效位數 digits 位、不用科學記號 —— 「Host is up (0.00016s latency).」 */
export function sigDigits(d, digits = 2) {
  let shift;
  if (d === 0) shift = -digits;
  else {
    shift = Math.floor(Math.log10(Math.abs(d))) - digits + 1;
    d = Math.floor(d / Math.pow(10, shift) + 0.5) * Math.pow(10, shift);
  }
  return d.toFixed(Math.max(0, -shift));
}

// ---------------------------------------------------------------------------------------------------------------------------
// 埠清單（scan_lists.cc 的 getpts_aux、services.cc 的 gettoppts）

const PT = 1, PU = 2, PS = 4, PP = 8; // SCAN_TCP_PORT、SCAN_UDP_PORT、SCAN_SCTP_PORT、SCAN_PROTOCOLS

/** utils.cc 的 wildtest：* 與 ?，不分大小寫 */
function wildtest(w, t) {
  let i = 0, j = 0;
  const lc = (c) => (c || '').toLowerCase();
  while (i < w.length || j < t.length) {
    if (w[i] === '*') {
      while (w[i + 1] === '*') i++;
      if (i + 1 >= w.length) return true;
      for (let k = j; k < t.length; k++) if ((lc(w[i + 1]) === lc(t[k]) || w[i + 1] === '?') && wildtest(w.slice(i + 1), t.slice(k))) return true;
      return false;
    }
    if (w[i] === '?' && j >= t.length) return false;
    if (w[i] !== '?' && lc(w[i]) !== lc(t[j])) return false;
    i++; j++;
  }
  return lc(w[i]) === lc(t[j]);
}

/** 埠的名稱（nmap-services）：這個模擬只帶了最常見的 1000 個與關卡裡的服務用到的埠的名稱，其他的是 unknown */
export const svcName = (proto, port) => (SVC_NAME[proto] && SVC_NAME[proto].get(port)) || 'unknown';

/**
 * getpts_aux：解析埠的寫法，填進 tbl（每個埠一個位元組：PT / PU / PS / PP 位元）。
 * st = { warned, err（印到 stderr） }；change：可以用 T: U: S: P: 換協定（-p、--exclude-ports 可以；-PS 之類的不行）
 */
function getptsAux(s, start, nested, tbl, rt, st, change = true) {
  const ex = change ? '-100,200-1024,T:3000-4000,U:60000-' : '-100,200-1024,3000-4000,60000-';
  const isSp = (c) => c === ' ' || c === '\t' || c === '\n' || c === '\v' || c === '\f' || c === '\r';
  const isDig = (c) => c != null && c >= '0' && c <= '9';
  let i = start, rs = 0, re = 0;
  const strtol = () => { let j = i; while (isDig(s[j])) j++; const v = Number(s.slice(i, j)); i = j; return v; };
  const bound = (v) => {
    if (rt & PP) { if (v < 0 || v > 255) fatal('Protocols specified must be between 0 and 255 inclusive'); } else if (v < 0 || v > 65535) fatal('Ports specified must be between 0 and 65535 inclusive');
  };
  do {
    while (isSp(s[i])) i++;
    if (change && s[i + 1] === ':') {
      const m = { T: PT, U: PU, S: PS, P: PP }[s[i]];
      if (!m) fatal(`Error parsing port list: Unknown protocol specifier '${s[i]}'.`);
      rt = m;
      i += 2;
      continue;
    }
    if (s[i] === '[') {
      if (nested) fatal("Can't nest [] brackets in port/protocol specification");
      i++;
      getptsAux(s, i, 1, tbl, rt, st);
      while (s[i] !== ']' && i < s.length) i++;
      if (s[i] === ']') i++;
      if (s[i] === ',') i++;
      continue;
    } else if (s[i] === ']') {
      if (!nested) fatal('Unexpected ] character in port/protocol specification');
      return;
    } else if (s[i] === '-') {
      rs = rt & PP ? 0 : 1;
    } else if (isDig(s[i])) {
      rs = strtol();
      bound(rs);
      while (isSp(s[i])) i++;
    } else if ((s[i] >= 'a' && s[i] <= 'z') || s[i] === '*' || s[i] === '?') {
      let m = '';
      while (i < s.length && !isSp(s[i]) && s[i] !== ',' && s[i] !== ']') {
        m += s[i++];
        if (m.length >= 127) fatal('A service mask in the port/protocol specification is either malformed or too long');
      }
      if (i < s.length && s[i] !== ']') i++;
      let n = 0;
      for (const proto of ['tcp', 'udp']) {
        const bit = proto === 'tcp' ? PT : PU;
        if (!(rt & bit)) continue;
        for (const [p, name] of SVC_NAME[proto]) if (wildtest(m, name)) { tbl[p] |= bit; n++; }
      }
      if (!n) fatal(`Found no matches for the service mask '${m}' and your specified protocols`);
      continue;
    } else {
      fatal(`Error #485: Your port specifications are illegal.  Example of proper form: "${ex}"`);
    }
    if (i >= s.length || s[i] === ',' || s[i] === ']') re = rs;
    else if (s[i] === '-') {
      i++;
      if (i >= s.length || s[i] === ',' || s[i] === ']') re = rt & PP ? 255 : 65535;
      else if (isDig(s[i])) { re = strtol(); bound(re); }
      else fatal(`Error #486: Your port specifications are illegal.  Example of proper form: "${ex}"`);
      if (re < rs) fatal(`Your ${rt & PP ? 'protocol' : 'port'} range ${rs}-${re} is backwards. Did you mean ${re}-${rs}?`);
    } else fatal(`Error #487: Your port specifications are illegal.  Example of proper form: "${ex}"`);
    for (let p = rs; p <= re; p++) {
      if (tbl[p] & rt) {
        if (!st.warned) { st.err('WARNING: Duplicate port number(s) specified.  Are you alert enough to be using Nmap?  Have some coffee or Jolt(tm).'); st.warned = true; }
      } else if (nested) {
        if ((rt & PT) && inServices('tcp', p)) tbl[p] |= PT;
        if ((rt & PU) && inServices('udp', p)) tbl[p] |= PU;
      } else tbl[p] |= rt;
    }
    while (isSp(s[i])) i++;
    if (s[i] === ']') { if (!nested) fatal('Unexpected ] character in port/protocol specification'); return; }
    if (i < s.length && s[i] !== ',') fatal(`Error #488: Your port specifications are illegal.  Example of proper form: "${ex}"`);
    if (s[i] === ',') i++;
  } while (i < s.length);
}

/** 表 → 每個協定的清單（由小到大） */
function tblLists(tbl) {
  const L = { tcp: [], udp: [], sctp: [], prot: [] };
  for (let p = 0; p < 65536; p++) {
    const b = tbl[p];
    if (!b) continue;
    if (b & PT) L.tcp.push(p);
    if (b & PU) L.udp.push(p);
    if (b & PS) L.sctp.push(p);
    if ((b & PP) && p < 256) L.prot.push(p);
  }
  return L;
}

// ---------------------------------------------------------------------------------------------------------------------------
// 目標（TargetGroup.cc：NetBlock::parse_expr）

/** parse_long：只有數字（沒有正負號、空白） */
const parseLong = (s) => { const m = /^\d+/.exec(s); return m ? { v: Number(m[0]), tail: s.slice(m[0].length) } : { v: 0, tail: s, none: true }; };

/** parse_ipv4_ranges：四段，每段是 * 或「N、N-M、-M、N-、-」用逗號接起來；回傳四個 Set 或 null */
function ipv4Ranges(spec) {
  const oct = [new Set(), new Set(), new Set(), new Set()];
  let p = 0, k = 0;
  while (p < spec.length && k < 4) {
    if (spec[p] === '*') { for (let i = 0; i < 256; i++) oct[k].add(i); p++; } else {
      for (;;) {
        let a = parseLong(spec.slice(p)), start, end;
        if (a.none) { if (spec[p] === '-') start = 0; else return null; } else start = a.v;
        if (start < 0 || start > 255) return null;
        p += a.none ? 0 : String(spec.slice(p)).length - a.tail.length;
        if (spec[p] === '-') {
          p++;
          a = parseLong(spec.slice(p));
          end = a.none ? 255 : a.v;
          if (end < 0 || end > 255 || end < start) return null;
          p += a.none ? 0 : spec.slice(p).length - a.tail.length;
        } else end = start;
        for (let i = start; i <= end; i++) oct[k].add(i);
        if (spec[p] !== ',') break;
        p++;
      }
    }
    k++;
    if (k < 4) { if (spec[p] !== '.') return null; p++; }
  }
  if (p < spec.length || k < 4) return null;
  return oct;
}

/**
 * 一個目標的寫法 → { kind: 'ranges', oct, bits } | { kind: 'name', name, bits } | { kind: 'v6', addr, bits } | null（印了錯誤，跳過）
 * af：4 或 6
 */
function parseTargetExpr(expr, af, err) {
  const slash = expr.lastIndexOf('/');
  let host = expr, bits = -1;
  if (slash >= 0) {
    const l = parseLong(expr.slice(slash + 1));
    if (l.none || l.tail !== '' || l.v > 2147483647) { err(`Unable to split netmask from target expression: "${expr}"`); return null; }
    bits = l.v;
    host = expr.slice(0, slash);
  }
  if (af === 4 && bits > 32) { err(`Illegal netmask in "${expr}". Assuming /32 (one host)`); bits = -1; }
  if (af === 4) {
    const oct = ipv4Ranges(host);
    if (oct) return { kind: 'ranges', oct: applyMask4(oct, bits), bits, expr: host };
  }
  const v6 = parseIp6(host.replace(/%[^%]+$/, ''));
  if (v6 != null) {
    if (af !== 6) { err(`${host} looks like an IPv6 target specification -- you have to use the -6 option.`); return null; }
    return { kind: 'v6', addr: v6, bits, expr: host };
  }
  return { kind: 'name', name: host, bits, expr: host };
}

/** apply_ipv4_netmask：每一段的主機位元都填滿（/24 是 .0 到 .255，256 個位址都算） */
function applyMask4(oct, bits) {
  if (bits < 0 || bits > 32) return oct;
  for (let k = 0; k < 4; k++) {
    const nb = Math.max(0, Math.min(8, bits - k * 8)); // 這一段裡網路的位元數
    if (nb >= 8) continue;
    const keep = nb === 0 ? 0 : (0xff << (8 - nb)) & 0xff, out = new Set();
    for (const v of oct[k]) for (let h = 0; h < (1 << (8 - nb)); h++) out.add((v & keep) | h);
    oct[k] = out;
  }
  return oct;
}

/** 四段的集合依序展開（最後一段變化最快） */
function* expand4(oct) {
  const s = oct.map((x) => [...x].sort((a, b) => a - b));
  for (const a of s[0]) for (const b of s[1]) for (const c of s[2]) for (const d of s[3]) yield ((a << 24) | (b << 16) | (c << 8) | d) >>> 0;
}
const count4 = (oct) => oct.reduce((n, x) => n * x.size, 1);

// ---------------------------------------------------------------------------------------------------------------------------
// 選項（nmap.cc 的 parse_options）

const PG = { NONE: 1, ICMP_PING: 2, ICMP_MASK: 4, ICMP_TS: 8, TCP: 16, ACK: 32, SYN: 64, CONNECT: 256, UDP: 512, PROTO: 2048, SCTP: 4096 };
// nmap.h 的 DEFAULT_IPV4_PING_TYPES 與 DEFAULT_IPV6_PING_TYPES（IPv6 沒有 ICMP Timestamp）
const DEFAULT_PING = PG.ICMP_PING | PG.TCP | PG.ACK | PG.SYN | PG.ICMP_TS;
const DEFAULT_PING6 = PG.ICMP_PING | PG.TCP | PG.ACK | PG.SYN;
const MAX_PAYLOAD_ALLOWED = 65535 - 60 - 40;
// parse_options 裡的 k[]（小端序的整數拼成的字串）：長選項 yoloscan、它印的字、-T11 印的字
const K = { yolo: 'yoloscan', leeroy: 'LEEROY JENKINS!!!', nigel: 'ok nigel' };

/** NmapOps 的預設值（NmapOps::Initialize） */
function newOpts(root) {
  return {
    root, verbose: 0, debugging: 0, reason: false, af: 0, stdoutNull: false, statsInterval: 0, noninteractive: false,
    listscan: false, noportscan: false, synscan: 0, connectscan: 0, ackscan: 0, udpscan: 0, finscan: 0, nullscan: 0, xmasscan: 0, windowscan: 0, maimonscan: 0,
    ipprotscan: 0, idlescan: 0, sctpinit: 0, sctpcookie: 0, bouncescan: 0, servicescan: false, osscan: false, script: false, traceroute: false,
    pingtype: 0, ping: { syn: [], ack: [], udp: [], sctp: [], proto: [] },
    portlist: null, fastscan: false, top: -1, excludePorts: null, randomizePorts: true, randomizeHosts: false, pingGroup: 4096,
    noresolve: false, alwaysResolve: false, resolveAll: false, unique: false, systemDns: false, openOnly: false, defeatRst: false, defeatIcmp: false, ignoreRst: false,
    implicitArp: true, sendpref: '', magicPort: null, ttl: -1, fragscan: 0, numdecoys: 0, spoofsource: false, device: '', appendOutput: false, scanflags: -1,
    level: 3, minRtt: 100, maxRtt: 10000, initialRtt: 1000, maxRetries: 10, hostTimeout: 0, scanDelay: 0, maxTcpDelay: 1000, maxUdpDelay: 1000, maxSctpDelay: 1000,
    minPar: 0, maxPar: 0, minRate: 0, maxRate: 0, minHostGroup: 1, maxHostGroup: 100000, versionIntensity: 7, versionTrace: false, allports: false,
    input: null, unsup: [], files: {}, maxOsTries: 5, osscanLimit: false, osscanGuess: false,
  };
}
// NmapOps 的 setter：最大、最小、一開始的逾時互相牽動
const setMaxRtt = (o, v) => { if (v <= 0) fatal('setMaxRttTimeout: maximum round trip time must be greater than 0'); o.maxRtt = v; if (v < o.minRtt) o.minRtt = v; if (v < o.initialRtt) o.initialRtt = v; };
const setMinRtt = (o, v) => { if (v < 0) fatal('setMinRttTimeout: minimum round trip time must be at least 0'); o.minRtt = v; if (v > o.maxRtt) o.maxRtt = v; if (v > o.initialRtt) o.initialRtt = v; };
const setInitRtt = (o, v) => { if (v <= 0) fatal('setInitialRttTimeout: initial round trip time must be greater than 0'); o.initialRtt = v; if (v > o.maxRtt) o.maxRtt = v; if (v < o.minRtt) o.minRtt = v; };
const TCPScan = (o) => !!(o.ackscan || o.bouncescan || o.connectscan || o.finscan || o.idlescan || o.maimonscan || o.nullscan || o.synscan || o.windowscan || o.xmasscan);
const UDPScan = (o) => !!o.udpscan;
const SCTPScan = (o) => !!(o.sctpinit || o.sctpcookie);
const RawScan = (o) => !!(o.ackscan || o.finscan || o.idlescan || o.ipprotscan || o.maimonscan || o.nullscan || o.osscan || o.synscan || o.udpscan || o.windowscan || o.xmasscan || o.sctpinit || o.sctpcookie || o.traceroute)
  || !!(o.pingtype & (PG.ICMP_PING | PG.ICMP_MASK | PG.ICMP_TS | PG.ACK | PG.UDP | PG.PROTO | PG.SCTP)) || !!((o.pingtype & PG.SYN) && o.root);

/** getpts_simple：-PS、-PA、-PU 的埠（不能用 T: U:） */
function getptsSimple(spec, rt) {
  const tbl = new Uint8Array(65536), st = { warned: false, err: () => {} };
  getptsAux(spec, 0, 0, tbl, rt, st, false);
  const out = [];
  for (let p = 0; p < 65536; p++) if (tbl[p] & rt) out.push(p);
  return out;
}

/** output.cc 的 logfilename：%H %M %S %T %R %m %d %y %Y %D %F 換成時間，其他的 %x 只留 x */
function logfilename(s, tm) {
  const p2 = (n) => String(n).padStart(2, '0');
  const map = { H: p2(tm.H), M: p2(tm.M), S: p2(tm.S), T: p2(tm.H) + p2(tm.M) + p2(tm.S), R: p2(tm.H) + p2(tm.M), m: p2(tm.mon), d: p2(tm.d), y: p2(tm.y % 100), Y: String(tm.y), D: p2(tm.mon) + p2(tm.d) + p2(tm.y % 100), F: `${tm.y}-${p2(tm.mon)}-${p2(tm.d)}` };
  let out = '';
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '%' && i + 1 < s.length) { i++; out += map[s[i]] ?? s[i]; } else out += s[i];
  }
  return out;
}

function testFileName(f, opt) {
  if (f[0] === '-' && f.length > 1) fatal(`Output filename begins with '-'. Try '-${opt} ./${f}' if you really want it to be named as such.`);
  else if (opt === 'o' && 'NAXGS'.includes(f[0]) && f[0]) fatal(`You are using a deprecated option in a dangerous way. Did you mean: -o${f[0]} ${f.slice(1)}`);
  else if (f[0] === '-' && opt === 'oA') fatal('Cannot display multiple output types to stdout.');
}

/**
 * parse_options：照命令列的順序處理每一個選項。io = { out(行), err(行), tm（本地時間的欄位，logfilename 用）, readInput(路徑) → { text } | { errno } }
 * 回傳 { o, dl（delayed_options）, rest（目標） }；-h、-V、--thc、getopt 的錯誤丟 Exit，fatal 丟 Fatal
 */
function parseOptions(argv, io) {
  const o = newOpts(io.root);
  const dl = { maxPar: -1, scanDelay: -1, maxScanDelay: -1, initRtt: -1, minRtt: -1, maxRtt: -1, maxRetries: -1, hostTimeout: -1, scriptTimeout: -1, af: 0, advanced: false, verboseOut: [], raw: false, iflist: false, excludeSpec: null, excludeFile: null, decoys: null, spoofSource: null, spoofmac: null };
  const warnDep = (given, rep) => dl.verboseOut.push(`Warning: The -${given} option is deprecated. Please use -${rep}`);
  const unsup = (what) => { if (!o.unsup.includes(what)) o.unsup.push(what); };
  const error = (m) => io.err(m);
  for (let i = 1; i < argv.length; i++) if (/^[‐-―]/.test(argv[i])) fatal(`Unparseable option (dash, not '-') in argument ${i}`);
  const g = getopt(argv);
  const openInput = (arg) => {
    if (o.input) fatal('Only one input filename allowed');
    if (arg === '-') { o.input = { stdin: true }; return; }
    const r = io.readInput(arg);
    if (r.errno) throw new Fatal(`Failed to open input file ${arg} for reading: ${r.errno}`, true);
    o.input = { text: r.text };
  };
  const unitFatal = (name, arg, l, limit) => {
    if (l >= limit && tvalUnit(arg) == null) fatal(`Since April 2010, the default unit for --${name} is seconds, so your time of "${arg}" is ${fmtG(l / 1000)} seconds. Use "${arg}ms" for ${fmtG(l / 1000)} milliseconds.`);
  };
  const P = (arg) => {
    if (!arg) { warnDep('P', 'PE'); o.pingtype |= PG.ICMP_PING; return; }
    const buf = 'P' + arg[0];
    if (arg.length > 1 && !'STAUYBO'.includes(arg[0])) fatal(`Unknown -P option -P${arg}.`);
    const portsOf = (rt, def, name) => {
      const l = arg.length > 1 ? getptsSimple(arg.slice(1), rt) : getptsSimple(def, rt);
      if (arg.length > 1 && !l.length) fatal(`Bogus argument to -${name}: ${arg.slice(1)}`);
      return l;
    };
    switch (arg[0]) {
      case 'I': warnDep(buf, 'PE'); // 接著做 E
      // fallthrough
      case 'E': o.pingtype |= PG.ICMP_PING; break;
      case 'M': o.pingtype |= PG.ICMP_MASK; break;
      case 'P': o.pingtype |= PG.ICMP_TS; break;
      case '0': case 'N': case 'D': warnDep(buf, 'Pn');
      // fallthrough
      case 'n':
        if (o.verbose > 0) error('Host discovery disabled (-Pn). All addresses will be marked \'up\' and scan times may be slower.');
        o.pingtype |= PG.NONE;
        break;
      case 'R': if (o.verbose > 0) error('The -PR option is deprecated. ARP scan is always done when possible.'); break;
      case 'S':
        if (o.ping.syn.length > 0) fatal('Only one -PS option is allowed. Combine port ranges with commas.');
        o.pingtype |= PG.TCP | PG.SYN; o.ping.syn = portsOf(PT, '80', 'PS'); break;
      case 'T': warnDep(buf, 'PA');
      // fallthrough
      case 'A':
        if (o.ping.ack.length > 0) fatal('Only one -PA or -PB option is allowed. Combine port ranges with commas.');
        o.pingtype |= PG.TCP | PG.ACK; o.ping.ack = portsOf(PT, '80', 'PA'); break;
      case 'U':
        if (o.ping.udp.length > 0) fatal('Only one -PU option is allowed. Combine port ranges with commas.');
        o.pingtype |= PG.UDP; o.ping.udp = portsOf(PU, '40125', 'PU'); break;
      case 'Y':
        if (o.ping.sctp.length > 0) fatal('Only one -PY option is allowed. Combine port ranges with commas.');
        o.pingtype |= PG.SCTP; o.ping.sctp = portsOf(PS, '80', 'PY'); unsup('-PY（SCTP INIT ping）'); break;
      case 'B':
        if (o.ping.ack.length > 0) fatal('Only one -PA or -PB option is allowed. Combine port ranges with commas.');
        o.pingtype = DEFAULT_PING; o.ping.ack = portsOf(PT, '80', 'PB'); break;
      case 'O':
        if (o.ping.proto.length > 0) fatal('Only one -PO option is allowed. Combine protocol ranges with commas.');
        o.pingtype |= PG.PROTO; o.ping.proto = portsOf(PP, '1,2,4', 'PO'); unsup('-PO（IP protocol ping）'); break;
      default: fatal('Illegal Argument to -P, use -Pn, -PE, -PS, -PA, -PP, -PM, -PU, -PY, or -PO');
    }
  };
  const T = (arg0) => {
    // p=optarg+1; *p = *p>'5' ? *p : *(p-1)!=*p ? '\0' : *(p-1) = ('\0'==(*p-'1') ? (error("ok nigel"),'5') : *p);
    let arg = arg0;
    const c1 = arg[0] || '', c2 = arg[1] || '';
    if (!(c2 > '5')) {
      if (c1 !== c2) arg = c1;
      else { const v = c2 === '1' ? (error(K.nigel), '5') : c2; arg = v + v + arg.slice(2); }
    }
    const is = (d, name) => arg[0] === d || arg.toLowerCase() === name;
    if (is('0', 'paranoid')) { o.level = 0; o.maxPar = 1; o.scanDelay = 300000; setInitRtt(o, 300000); }
    else if (is('1', 'sneaky')) { o.level = 1; o.maxPar = 1; o.scanDelay = 15000; setInitRtt(o, 15000); }
    else if (is('2', 'polite')) { o.level = 2; o.maxPar = 1; o.scanDelay = 400; }
    else if (is('3', 'normal')) { /* 預設 */ }
    else if (is('4', 'aggressive')) { o.level = 4; setMinRtt(o, 100); setMaxRtt(o, 1250); setInitRtt(o, 500); o.maxTcpDelay = 10; o.maxSctpDelay = 10; o.maxRetries = 6; }
    else if (is('5', 'insane')) { o.level = 5; setMinRtt(o, 50); setMaxRtt(o, 300); setInitRtt(o, 250); o.hostTimeout = 900000; o.maxTcpDelay = 5; o.maxSctpDelay = 5; o.maxRetries = 2; }
    else fatal('Unknown timing mode (-T argument).  Use either "Paranoid", "Sneaky", "Polite", "Normal", "Aggressive", "Insane" or a number from 0 (Paranoid) to 5 (Insane)');
  };
  const s = (arg) => {
    if (!arg) { USAGE.forEach((l) => io.out(l)); error('An option is required for -s, most common are -sT (tcp scan), -sS (SYN scan), -sF (FIN scan), -sU (UDP scan) and -sn (Ping scan)'); throw new Exit(255); }
    for (const c of arg) {
      switch (c) {
        case 'P': warnDep('sP', 'sn');
        // fallthrough
        case 'n': o.noportscan = true; break;
        case 'A': o.ackscan = 1; break;
        case 'B': fatal("No scan type 'B', did you mean bounce scan (-b)?"); break;
        case 'C': o.script = true; break;
        case 'F': o.finscan = 1; break;
        case 'L': o.listscan = true; o.noportscan = true; o.pingtype |= PG.NONE; break;
        case 'M': o.maimonscan = 1; break;
        case 'N': o.nullscan = 1; break;
        case 'O': o.ipprotscan = 1; break;
        case 'R': o.servicescan = true; warnDep('sR', 'sV'); error('WARNING: -sR is now an alias for -sV and activates version detection as well as RPC scan.'); break;
        case 'S': o.synscan = 1; break;
        case 'T': o.connectscan = 1; break;
        case 'U': o.udpscan++; break;
        case 'V': o.servicescan = true; break;
        case 'W': o.windowscan = 1; break;
        case 'X': o.xmasscan++; break;
        case 'Y': o.sctpinit = 1; break;
        case 'Z': o.sctpcookie = 1; break;
        default: USAGE.forEach((l) => io.out(l)); error(`Scantype ${c} not supported\n`); throw new Exit(255);
      }
    }
  };
  const vd = (arg, isD) => {
    if (arg && /^\d/.test(arg)) {
      const n = Math.max(0, Math.min(10, atoi(arg)));
      if (isD) { o.debugging = o.verbose = n; } else { o.verbose = n; if (n === 0) o.stdoutNull = true; }
    } else {
      const inc = () => { if (isD && o.debugging < 10) o.debugging++; if (o.verbose < 10) o.verbose++; };
      inc();
      let p = 0;
      const a = arg || '';
      while (a[p] === (isD ? 'd' : 'v')) { inc(); p++; }
      if (p < a.length) fatal(`Invalid argument to -${isD ? 'd' : 'v'}: "${arg}".`);
    }
    if (isD) o.reason = true;
  };
  for (;;) {
    const x = g.next();
    if (!x) break;
    if (x.err) { io.err(x.err); io.err('See the output of nmap -h for a summary of options.'); throw new Exit(255); }
    const arg = x.arg, name = x.name;
    if (x.c === 0) {
      let l;
      switch (name) {
        // NmapOps::chooseScripts：逗號切開，--script 給幾次都接在一起
        case 'script': o.script = true; (o.scriptRules ||= []).push(...arg.split(',')); break;
        case 'script-args': o.scriptArgs = arg; break;
        case 'script-args-file': o.scriptArgsFile = arg; break;
        case 'script-trace': o.scriptTrace = true; break;
        case 'script-updatedb': o.scriptUpdatedb = true; break;
        case 'script-help': unsup('--script-help（NSE 腳本）'); break;
        case 'script-timeout': { const d = tval2secs(arg); if (d < 0 || d > 2147483647) fatal('Bogus --script-timeout argument specified'); dl.scriptTimeout = d; break; }
        case 'max-os-tries': l = atoi(arg); if (l < 1 || l > 50) fatal('Bogus --max-os-tries argument specified, must be between 1 and 50 (inclusive)'); o.maxOsTries = l; break;
        case 'max-rtt-timeout':
          l = tval2msecs(arg);
          if (l < 5) fatal('Bogus --max-rtt-timeout argument specified, must be at least 5ms');
          unitFatal(name, arg, l, 50 * 1000);
          if (l < 20) error(`WARNING: You specified a round-trip time timeout (${l} ms) that is EXTRAORDINARILY SMALL.  Accuracy may suffer.`);
          dl.maxRtt = l; break;
        case 'min-rtt-timeout':
          l = tval2msecs(arg);
          if (l < 0) fatal('Bogus --min-rtt-timeout argument specified');
          unitFatal(name, arg, l, 50 * 1000);
          dl.minRtt = l; break;
        case 'initial-rtt-timeout':
          l = tval2msecs(arg);
          if (l <= 0) fatal('Bogus --initial-rtt-timeout argument specified.  Must be positive');
          unitFatal(name, arg, l, 50 * 1000);
          dl.initRtt = l; break;
        case 'excludefile': dl.excludeFile = arg; break;
        case 'exclude': dl.excludeSpec = arg; break;
        case 'max-hostgroup': {
          const sz = atoi(arg) >>> 0;
          if (sz < o.minHostGroup) fatal(`Maximum host group size may not be set to less than the minimum size (currently ${o.minHostGroup})\n`);
          if (sz <= 0) fatal('Max host size must be at least 1');
          o.maxHostGroup = sz; break;
        }
        case 'min-hostgroup': {
          const sz = atoi(arg) >>> 0;
          if (sz > o.maxHostGroup) fatal(`Minimum host group size may not be set to greater than maximum size (currently ${o.maxHostGroup})\n`);
          o.minHostGroup = sz;
          if (atoi(arg) > 100) error('Warning: You specified a highly aggressive --min-hostgroup.');
          break;
        }
        case 'open': o.openOnly = true; o.defeatRst = true; break;
        case 'scanflags': {
          dl.raw = true;
          let f = 0;
          if (/^\d/.test(arg)) { const m = /^(0x[0-9a-f]+|0[0-7]*|[1-9]\d*)$/i.exec(arg); f = m ? Number(m[1].replace(/^0(?=[0-7])/, '0o')) : -1; if (f > 255) f = -1; }
          else {
            const u = arg.toUpperCase();
            const bits = { FIN: 1, SYN: 2, RST: 4, RESET: 4, PSH: 8, PUSH: 8, ACK: 16, URG: 32, ECE: 64, CWR: 128 };
            for (const [k, v] of Object.entries(bits)) if (u.includes(k)) f |= v;
            if (u.includes('ALL')) f = 255;
            if (u.includes('NONE')) f = 0;
          }
          if (f < 0) fatal('--scanflags option must be a number between 0 and 255 (inclusive) or a string like "URGPSHFIN".');
          o.scanflags = f; unsup('--scanflags（自訂 TCP 旗標）'); break;
        }
        case 'iflist': dl.iflist = true; break;
        case 'osscan-limit': o.osscanLimit = true; break;
        case 'osscan-guess': case 'fuzzy': o.osscanGuess = true; break;
        case 'nogcc': case 'release-memory': case 'log-errors': case 'deprecated-xml-osclass': case 'adler32': break;
        case 'noninteractive': o.noninteractive = true; break;
        case 'stylesheet': o.xsl = arg; break;
        case 'no-stylesheet': o.xsl = null; break;
        case 'webxml': o.xsl = 'https://svn.nmap.org/nmap/docs/nmap.xsl'; break;
        case 'min-parallelism':
          o.minPar = atoi(arg);
          if (o.minPar < 1) fatal('Argument to --min-parallelism must be at least 1!');
          if (o.minPar > 100) error('Warning: Your --min-parallelism option is pretty high!  This can hurt reliability.');
          break;
        case 'host-timeout':
          l = tval2msecs(arg);
          if (l < 0) fatal('Bogus --host-timeout argument specified');
          if (l >= 10000 * 1000 && tvalUnit(arg) == null) fatal(`Since April 2010, the default unit for --host-timeout is seconds, so your time of "${arg}" is ${(l / 1000 / 60 / 60).toFixed(1)} hours. If this is what you want, use "${arg}s".`);
          dl.hostTimeout = l; break;
        case 'ttl': dl.raw = true; o.ttl = atoi(arg); if (o.ttl < 0 || o.ttl > 255) fatal('ttl option must be a number between 0 and 255 (inclusive)'); break;
        case 'datadir': unsup('--datadir（另外的資料目錄）'); break;
        case 'servicedb': o.fastscan = true; unsup('--servicedb（另外的 nmap-services）'); break;
        case 'versiondb': unsup('--versiondb（另外的 nmap-service-probes）'); break;
        case 'append-output': o.appendOutput = true; break;
        case 'spoof-mac': dl.spoofmac = arg; dl.raw = true; unsup('--spoof-mac'); break;
        case 'allports': o.allports = true; break;
        case 'version-intensity': o.versionIntensity = atoi(arg); if (o.versionIntensity < 0 || o.versionIntensity > 9) fatal('version-intensity must be between 0 and 9'); break;
        case 'version-light': o.versionIntensity = 2; break;
        case 'version-all': o.versionIntensity = 9; break;
        case 'scan-delay':
          l = tval2msecs(arg);
          if (l < 0) fatal('Bogus --scan-delay argument specified.');
          if (l >= 100 * 1000 && tvalUnit(arg) == null) fatal(`Since April 2010, the default unit for --scan-delay is seconds, so your time of "${arg}" is ${(l / 1000 / 60).toFixed(1)} minutes. Use "${arg}ms" for ${fmtG(l / 1000)} milliseconds.`);
          dl.scanDelay = l; break;
        case 'defeat-rst-ratelimit': o.defeatRst = true; break;
        case 'defeat-icmp-ratelimit': o.defeatIcmp = true; break;
        case 'max-scan-delay':
          l = tval2msecs(arg);
          if (l < 0) fatal('Bogus --max-scan-delay argument specified.');
          if (l >= 100 * 1000 && tvalUnit(arg) == null) fatal(`Since April 2010, the default unit for --max-scan-delay is seconds, so your time of "${arg}" is ${(l / 1000 / 60).toFixed(1)} minutes. If this is what you want, use "${arg}s".`);
          dl.maxScanDelay = l; break;
        case 'max-retries': dl.maxRetries = atoi(arg); if (dl.maxRetries < 0) fatal('max-retries must be positive'); break;
        case 'randomize-hosts': case 'rH': o.randomizeHosts = true; o.pingGroup = 4096 * 4; break;
        case 'nsock-engine': if (!['epoll', 'poll', 'select'].includes(arg)) fatal(`Unknown or non-available engine: ${arg}`); break;
        case 'proxies': case 'proxy': unsup('--proxies（透過 proxy 連線）'); break;
        case 'discovery-ignore-rst': o.ignoreRst = true; break;
        case 'packet-trace': o.packetTrace = true; break;
        case 'version-trace': o.versionTrace = true; o.debugging++; break;
        case 'data': {
          dl.raw = true;
          if (o.payload) fatal("Can't use the --data option(s) multiple times, or together.");
          const h = String(arg).replace(/^0x/i, '').replace(/\\x/gi, '');
          if (!h || h.length % 2 || !/^[0-9a-f]+$/i.test(h)) fatal('Invalid hex string specified');
          o.payload = h.length / 2;
          if (o.payload > 1400) error('WARNING: Payloads bigger than 1400 bytes may not be sent successfully.');
          unsup('--data（探測帶的內容）'); break;
        }
        case 'data-string':
          dl.raw = true;
          if (o.payload) fatal("Can't use the --data option(s) multiple times, or together.");
          if (arg.length > MAX_PAYLOAD_ALLOWED) fatal(`string length must be between 0 and ${MAX_PAYLOAD_ALLOWED}`);
          if (arg.length > 1400) error('WARNING: Payloads bigger than 1400 bytes may not be sent successfully.');
          o.payload = arg.length || 1; unsup('--data-string（探測帶的內容）'); break;
        case 'data-length': {
          dl.raw = true;
          if (o.payload) fatal("Can't use the --data option(s) multiple times, or together.");
          const n = Math.trunc(strtod(arg).v) || 0;
          if (n < 0 || n > MAX_PAYLOAD_ALLOWED) fatal(`data-length must be between 0 and ${MAX_PAYLOAD_ALLOWED}`);
          if (n > 1400) error('WARNING: Payloads bigger than 1400 bytes may not be sent successfully.');
          o.payload = n || 1; unsup('--data-length（探測帶的內容）'); break;
        }
        case 'send-eth': o.sendpref = 'eth'; break;
        case 'send-ip': o.sendpref = 'ip'; break;
        case 'system-dns': o.systemDns = true; break;
        case 'dns-servers': o.dnsServers = arg; break;
        case 'resolve-all': o.resolveAll = true; break;
        case 'unique': o.unique = true; break;
        case 'yoloscan': io.out(K.leeroy); dl.advanced = true; break;
        case 'oN': testFileName(arg, name); o.files.normal = logfilename(arg, io.tm); break;
        case 'oG': case 'oM': testFileName(arg, name); o.files.machine = logfilename(arg, io.tm); if (name === 'oM') warnDep('oM', 'oG'); break;
        case 'oS': testFileName(arg, name); o.files.skid = logfilename(arg, io.tm); break;
        case 'oH': fatal('HTML output is not directly supported, though Nmap includes an XSL for transforming XML output into HTML.  See the man page.'); break;
        case 'oX': testFileName(arg, name); o.files.xml = logfilename(arg, io.tm); break;
        case 'oA': { testFileName(arg, name); const b = logfilename(arg, io.tm); o.files.normal = b + '.nmap'; o.files.machine = b + '.gnmap'; o.files.xml = b + '.xml'; break; }
        case 'thc': io.out('!!Greets to Van Hauser, Plasmoid, Skyper and the rest of THC!!'); throw new Exit(0);
        case 'badsum': dl.raw = true; unsup('--badsum'); break;
        case 'iL': openInput(arg); break;
        case 'iR': if (!/^\s*[+-]?\d+$/.test(arg)) fatal('ERROR: -iR argument must be the maximum number of random IPs you wish to scan (use 0 for unlimited)'); unsup('-iR（隨機的網際網路位址）'); break;
        case 'sI': o.idlescan = 1; if (arg.length > 254) fatal('ERROR: -sI argument must be less than 254 characters'); break;
        case 'vv': o.verbose = Math.min(10, o.verbose + 2); break;
        case 'ff': dl.raw = true; o.fragscan += 16; break;
        case 'privileged': o.root = true; o.forcedPriv = true; break;
        case 'unprivileged': o.root = false; break;
        case 'mtu': dl.raw = true; o.fragscan = atoi(arg); if (o.fragscan <= 0 || o.fragscan % 8 !== 0) fatal('Data payload MTU must be >0 and multiple of 8'); break;
        case 'port-ratio': { const r = strtod(arg); o.top = r.v; if (r.none || o.top < 0 || o.top >= 1) fatal('--port-ratio should be between [0 and 1)'); o.portRatio = true; break; }
        case 'exclude-ports': if (o.excludePorts) fatal('Only 1 --exclude-ports option allowed, separate multiple ranges with commas.'); o.excludePorts = arg; break;
        case 'top-ports': { const r = strtod(arg); o.top = r.v; if (r.none || o.top < 1 || Math.trunc(o.top) !== o.top) fatal('--top-ports should be an integer 1 or greater'); break; }
        case 'ip-options': dl.raw = true; unsup('--ip-options'); break;
        case 'traceroute': o.traceroute = true; break;
        case 'reason': o.reason = true; break;
        case 'min-rate': case 'max-rate': {
          const r = strtod(arg), v = r.none ? NaN : r.v;
          if (!(v > 0)) fatal(`Argument to --${name} must be a positive floating-point number`);
          if (name === 'min-rate') o.minRate = Math.fround(v); else o.maxRate = Math.fround(v);
          break;
        }
        // LONG_MAX（x86_64 的 Linux 是 2^63 − 1，跟 double 比的時候是 2^63）
        case 'stats-every': { const d = tval2secs(arg); if (d < 0 || d > 2 ** 63) fatal('Bogus --stats-every argument specified'); o.statsInterval = d; break; }
        case 'disable-arp-ping': o.implicitArp = false; break;
        case 'route-dst': unsup('--route-dst'); break;
        case 'resume': fatal('Cannot use --resume with other options. Usage: nmap --resume <filename>'); break;
        default: fatal(`Unknown long option (${name}) given@#!$#$`);
      }
      continue;
    }
    switch (x.c) {
      case '4': if (dl.af === 6) fatal('Cannot use both -4 and -6 in one scan.'); dl.af = 4; break;
      case '6': if (dl.af === 4) fatal('Cannot use both -4 and -6 in one scan.'); dl.af = 6; break;
      case 'A': dl.advanced = true; break;
      case 'b':
        o.bouncescan++;
        if (!/^(?:[^:@]*(?::[^@]*)?@)?[^:@]+(?::\d+)?$/.test(arg)) fatal('Your argument to -b is b0rked. Use the normal url style:  user:pass@server:port or just use server and use default anon login\n  Use -h for help');
        break;
      case 'D': dl.raw = true; dl.decoys = arg; break;
      case 'd': vd(arg, true); break;
      case 'e': o.device = String(arg).slice(0, 63); break;
      case 'F': o.fastscan = true; break;
      case 'f': dl.raw = true; o.fragscan += 8; break;
      case 'g': dl.raw = true; o.magicPort = atoi(arg) & 0xffff; if (o.magicPort === 0) error('WARNING: a source port of zero may not work on all systems.'); break;
      case 'h': USAGE.forEach((l) => io.out(l)); throw new Exit(0);
      case 'I': error('WARNING: identscan (-I) no longer supported.  Ignoring -I'); break;
      case 'i': warnDep('i', 'iL'); openInput(arg); break;
      case 'M':
        dl.maxPar = atoi(arg);
        if (dl.maxPar < 1) fatal('Argument to -M must be at least 1!');
        if (dl.maxPar > 900) error('Warning: Your max-parallelism (-M) option is extraordinarily high, which can hurt reliability');
        break;
      case 'm': warnDep('m', 'oG'); testFileName(arg, 'oG'); o.files.machine = logfilename(arg, io.tm); break;
      case 'n': o.noresolve = true; break;
      case 'O':
        if (!arg || arg[0] === '2') o.osscan = true;
        else if (arg[0] === '1') fatal('First-generation OS detection (-O1) is no longer supported. Use -O instead.');
        else fatal('Unknown argument to -O.');
        break;
      case 'o': warnDep('o', 'oN'); testFileName(arg, 'o'); o.files.normal = logfilename(arg, io.tm); break;
      case 'P': P(arg); break;
      case 'p': if (o.portlist != null) fatal('Only 1 -p option allowed, separate multiple ranges with commas.'); o.portlist = arg; break;
      case 'R': o.alwaysResolve = true; break;
      case 'r': o.randomizePorts = false; break;
      case 'S': if (o.spoofsource) fatal('You can only use the source option once!  Use -D <decoy1> -D <decoy2> etc. for decoys\n'); dl.spoofSource = arg; dl.raw = true; o.spoofsource = true; break;
      case 's': s(arg); break;
      case 'T': T(arg || ''); break;
      case 'V': VERSION_LINES.forEach((l) => io.out(l)); throw new Exit(0);
      case 'v': vd(arg, false); break;
    }
  }
  return { o, dl, rest: g.rest };
}

/** validate_scan_lists：預設的主機探索方式（root 照位址家族挑，-6 沒有 ICMP Timestamp）；一般帳號的 TCP ping 變成 connect() */
function validateScanLists(o, err) {
  if (o.pingtype === 0) {
    if (o.root) { o.pingtype = o.af === 6 ? DEFAULT_PING6 : DEFAULT_PING; o.ping.ack = [80]; o.ping.syn = [443]; } else { o.pingtype = PG.TCP; o.ping.syn = [80, 443]; }
  }
  if ((o.pingtype & PG.TCP) && !o.root) {
    if (o.ping.ack.length) { o.ping.syn = [...new Set([...o.ping.syn, ...o.ping.ack])].sort((a, b) => a - b); o.ping.ack = []; }
    o.pingtype &= ~PG.ACK;
    o.pingtype |= PG.SYN;
  }
  if (!o.root && (o.pingtype & (PG.ICMP_PING | PG.ICMP_MASK | PG.ICMP_TS))) {
    err('Warning:  You are not root -- using TCP pingscan rather than ICMP');
    o.pingtype = PG.TCP;
    if (!o.ping.syn.length) o.ping.syn = [80];
  }
}

/** NmapOps::ValidateOptions */
function validateOptions(o, err, out) {
  if (!o.noportscan && !(TCPScan(o) || UDPScan(o) || SCTPScan(o) || o.ipprotscan)) { if (o.root) o.synscan = 1; else o.connectscan = 1; }
  if (o.pingtype !== PG.NONE && o.spoofsource) err('WARNING: If -S is being used to fake your source address, you may also have to use -e <interface> and -Pn .  If you are using it to specify your real source address, you can ignore this warning.');
  if (o.pingtype !== PG.NONE && o.idlescan) err('WARNING: Many people use -Pn w/Idlescan to prevent pings from their true IP.  On the other hand, timing info Nmap gains from pings can allow for faster, more reliable scans.');
  if (o.numdecoys > 1 && o.idlescan) err("WARNING: Your decoys won't be used in the Idlescan portion of your scanning (although all packets sent to the target are spoofed anyway");
  if (o.connectscan && o.spoofsource) err("WARNING: -S will only affect the source address used in a connect() scan if you specify one of your own addresses.  Use -sS or another raw scan if you want to completely spoof your source address, but then you need to know what you're doing to obtain meaningful results.");
  if ((o.pingtype & PG.UDP) && !o.root) fatal('Sorry, UDP Ping (-PU) only works if you are root (because we need to read raw responses off the wire)');
  if ((o.pingtype & PG.SCTP) && !o.root) fatal('Sorry, SCTP INIT Ping (-PY) only works if you are root (because we need to read raw responses off the wire)');
  if ((o.pingtype & PG.PROTO) && !o.root) fatal('Sorry, IPProto Ping (-PO) only works if you are root (because we need to read raw responses off the wire)');
  if (o.ipprotscan && (TCPScan(o) || UDPScan(o) || SCTPScan(o))) fatal('Sorry, the IPProtoscan (-sO) must currently be used alone rather than combined with other scan types.');
  if (o.noportscan && (TCPScan(o) || UDPScan(o) || SCTPScan(o) || o.ipprotscan)) fatal('-sL and -sn (skip port scan) are not valid with any other scan types');
  if (o.af === 6 && (o.pingtype & (PG.ICMP_MASK | PG.ICMP_TS))) fatal('ICMP Timestamp and Address Mask pings are only valid for IPv4.');
  if (!o.root) {
    if (o.ackscan || o.finscan || o.idlescan || o.ipprotscan || o.maimonscan || o.nullscan || o.synscan || o.udpscan || o.windowscan || o.xmasscan || o.sctpinit || o.sctpcookie) fatal('You requested a scan type which requires root privileges.');
    if (o.numdecoys > 0) fatal('Sorry, but decoys (-D) require root privileges.');
    if (o.fragscan) fatal('Sorry, but fragscan requires root privileges.');
    if (o.osscan) fatal('TCP/IP fingerprinting (for OS scan) requires root privileges.');
  }
  if (o.bouncescan && o.pingtype !== PG.NONE) out("Hint: if your bounce scan target hosts aren't reachable from here, remember to use -Pn so we don't try and ping them prior to the scan");
  if (o.ackscan + o.bouncescan + o.connectscan + o.finscan + o.idlescan + o.maimonscan + o.nullscan + o.synscan + o.windowscan + o.xmasscan > 1) fatal('You specified more than one type of TCP scan.  Please choose only one of -sA, -b, -sT, -sF, -sI, -sM, -sN, -sS, -sW, and -sX');
  if (o.numdecoys > 0 && (o.bouncescan || o.connectscan)) err('WARNING: Decoys are irrelevant to the bounce or connect scans');
  if (o.fragscan && !(o.ackscan || o.finscan || o.maimonscan || o.nullscan || o.synscan || o.windowscan || o.xmasscan) && !(o.pingtype & (PG.ICMP_TS | PG.TCP)) && !(o.fragscan === 8 && (o.pingtype & PG.ICMP_MASK)) && !((o.payload || 0) + 8 > o.fragscan)) fatal('Fragscan only works with TCP, ICMP Timestamp or ICMP Mask (mtu=8) ping types or ACK, FIN, Maimon, NULL, SYN, Window, and XMAS scan types');
  if (o.osscan && o.bouncescan) err('Combining bounce scan with OS scan seems silly, but I will let you do whatever you want!');
  if (o.osscan && o.noportscan) fatal('WARNING: OS Scan is unreliable without a port scan.  You need to use a scan type along with it, such as -sS, -sT, -sF, etc instead of -sn');
  if (o.osscan && o.ipprotscan) { err('WARNING: Disabling OS Scan (-O) as it is incompatible with the IPProto Scan (-sO)'); o.osscan = false; }
  if (o.servicescan && o.ipprotscan) { err('WARNING: Disabling Service Scan (-sV) as it is incompatible with the IPProto Scan (-sO)'); o.servicescan = false; }
  if (o.servicescan && o.noportscan) o.servicescan = false;
  if (o.defeatRst && !o.synscan && !o.openOnly) fatal('Option --defeat-rst-ratelimit works only with a SYN scan (-sS)');
  if (o.defeatIcmp && !o.udpscan) fatal('Option --defeat-icmp-ratelimit works only with a UDP scan (-sU)');
  if (o.magicPort != null && o.connectscan) err('WARNING: -g is incompatible with the default connect() scan (-sT).  Use a raw scan such as -sS if you want to set the source port.');
  if (o.maxPar && o.minPar && o.minPar > o.maxPar) fatal(`--min-parallelism=${o.minPar} must be less than or equal to --max-parallelism=${o.maxPar}`);
  if (o.minRate && o.maxRate && o.minRate > o.maxRate) fatal(`--min-rate=${fmtG(o.minRate)} must be less than or equal to --max-rate=${fmtG(o.maxRate)}`);
}

/** services.cc 的 gettoppts 加上 scan_lists.cc 的 removepts：回傳 { tcp, udp, sctp, prot }；這個模擬只帶了最常見的 1000 個埠的排名，要更後面的排名就是 null（印提示） */
/** scan_lists.cc 的 getpts：協定照要做的掃描（T:、U: 可以換） */
function makeGetpts(o, err, used) {
  return (expr) => {
    const rt = (TCPScan(o) ? PT : 0) | (UDPScan(o) ? PU : 0) | (SCTPScan(o) ? PS : 0) | (o.ipprotscan ? PP : 0) | (o.noportscan && o.excludePorts ? PT | PU | PS : 0);
    const tbl = new Uint8Array(65536), st = { warned: false, err };
    if (/[[a-z*?]/.test(expr)) used.add('nmap-services');
    getptsAux(expr, 0, 0, tbl, rt, st);
    const L = tblLists(tbl);
    if (rt !== 0 && L.tcp.length + L.udp.length + L.sctp.length + L.prot.length === 0) fatal('No ports specified -- If you really don\'t want to scan any ports use ping scan...');
    return L;
  };
}
function gettoppts(o, err, used) {
  const getpts = makeGetpts(o, err, used);
  let level = o.top, ports;
  if (o.ipprotscan) ports = getpts(o.portlist != null ? o.portlist : o.fastscan ? '[P:0-]' : '0-');
  else if (level === -1 && o.portlist != null) ports = getpts(o.portlist);
  else {
    used.add('nmap-services');
    if (level === -1) level = o.fastscan ? 100 : 1000;
    let pts = null;
    if (o.portlist != null) pts = getpts(o.portlist);
    else if (o.excludePorts) pts = getpts('-');
    if (pts && o.excludePorts) removepts(o.excludePorts, pts, getpts);
    if (level >= 1) { if (level > 65536) fatal(`Level argument to gettoppts (${fmtG(level)}) is too large`); } else if (level <= 0) fatal(`Argument to gettoppts (${fmtG(level)}) should be a positive ratio below 1 or an integer of 1 or higher`);
    else return null; // --port-ratio：沒有帶 nmap-services 的比例
    const pick = (proto, on, list, top) => {
      if (!on) return [];
      let max = Math.min(pts ? pts[proto].length : 65536, SVC_COUNT[proto], level);
      const want = pts ? new Set(pts[proto]) : null, out = [];
      for (const p of top) { if (!max) break; if (!want || want.has(p)) { out.push(p); max--; } }
      // 還要更多，而且 nmap-services 裡排名在 1000 名之後的埠可能也算：這個模擬不知道那些埠的排名
      if (max > 0 && (!want || [...want].some((p) => inServices(proto, p) && !top.includes(p)))) return null;
      return out.sort((a, b) => a - b);
    };
    const tcp = pick('tcp', TCPScan(o), null, TOP_TCP), udp = pick('udp', UDPScan(o), null, TOP_UDP);
    if (tcp == null || udp == null) return null;
    ports = { tcp, udp, sctp: [], prot: [] };
  }
  return ports;
}
function removepts(expr, ports, getpts) {
  if (!expr) return;
  const ex = getpts(expr);
  for (const k of ['tcp', 'udp', 'sctp', 'prot']) { const s = new Set(ex[k]); ports[k] = ports[k].filter((p) => !s.has(p)); }
  if (ports.ping) for (const [k, src] of [['syn', 'tcp'], ['ack', 'tcp'], ['udp', 'udp']]) { const s = new Set(ex[src]); ports.ping[k] = ports.ping[k].filter((p) => !s.has(p)); }
}

// ---------------------------------------------------------------------------------------------------------------------------
// 執行（nmap.cc 的 nmap_main、targets.cc、scan_engine.cc、output.cc）

const ST = { closed: 1, open: 2, filtered: 3, unfiltered: 6, 'open|filtered': 7, 'closed|filtered': 8 };
const UNREACH_REASON = { 0: 'net-unreach', 1: 'host-unreach', 2: 'proto-unreach', 3: 'port-unreach', 9: 'net-prohibited', 10: 'host-prohibited', 13: 'admin-prohibited' };
// Linux 的 icmp_err_convert：SYN_SENT 收到 ICMP 錯誤，connect() 馬上失敗，errno 照 code
const CONNECT_ERRNO = { 0: 'ENETUNREACH', 1: 'EHOSTUNREACH', 2: 'ENOPROTOOPT', 3: 'ECONNREFUSED', 5: 'EOPNOTSUPP', 6: 'ENETUNREACH', 7: 'EHOSTDOWN', 8: 'ENONET', 9: 'ENETUNREACH', 10: 'EHOSTUNREACH', 11: 'ENETUNREACH', 12: 'EHOSTUNREACH', 13: 'EHOSTUNREACH', 14: 'EHOSTUNREACH', 15: 'EHOSTUNREACH' };
/** handleConnectResult：errno → { host（'up' | 'down' | null）, state, reason } | { strange: 'n - 訊息' } */
const CONNECT_RESULT = {
  ECONNREFUSED: { host: 'up', state: 'closed', reason: 'conn-refused' }, EACCES: { host: 'down', state: 'filtered', reason: 'admin-prohibited' },
  ENOPROTOOPT: { host: 'down', state: 'filtered', reason: 'proto-unreach' }, EHOSTUNREACH: { host: 'down', state: 'filtered', reason: 'host-unreach' },
  ETIMEDOUT: { host: 'down', state: 'filtered', reason: 'no-response' }, EHOSTDOWN: { host: 'down', state: 'filtered', reason: 'no-response' },
  ENETUNREACH: { host: 'down', state: 'filtered', reason: 'net-unreach' }, ENONET: { host: 'down', state: 'filtered', reason: 'dest-unreach' },
  EOPNOTSUPP: { strange: "95 - 'Operation not supported'" }, EPERM: { strange: "1 - 'Operation not permitted'" },
};
/** 一個 connect() 的探測的回應 → errno（0 是連上了；null 是還沒有結果：ICMP 需要分段、沒有回應） */
function connectErrno(r) {
  if (r.eperm) return 'EPERM';
  if (r.got === 'synack') return 0;
  if (r.got === 'rst') return 'ECONNREFUSED';
  if (r.got === 'timex') return 'EHOSTUNREACH';
  if (r.got === 'unreach') return r.code === 4 ? null : CONNECT_ERRNO[r.code] || 'EHOSTUNREACH';
  return null;
}
/** connect() 的結果在 --packet-trace 的 CONN 行：strerror */
const STRERR = { ECONNREFUSED: 'Connection refused', EACCES: 'Permission denied', ENOPROTOOPT: 'Protocol not available', EHOSTUNREACH: 'No route to host', ETIMEDOUT: 'Connection timed out', EHOSTDOWN: 'Host is down', ENETUNREACH: 'Network is unreachable', ENONET: 'Machine is not on the network', EOPNOTSUPP: 'Operation not supported', EPERM: 'Operation not permitted' };
/** 訊框上標著是 nmap 送的（engine/pcap.js 照這個組 nmap 的探測與回應） */
const NMF = { tool: 'nmap' };
/** DNS 的名稱 → 位元組（一段一段：長度、字元，最後一個 0） */
const dnsName = (nm) => [...String(nm).split('.').filter(Boolean).flatMap((l) => [l.length, ...[...l].map((c) => c.charCodeAt(0) & 255)]), 0];
const ptrQ = (ip) => `${ip & 255}.${(ip >>> 8) & 255}.${(ip >>> 16) & 255}.${ip >>> 24}.in-addr.arpa`;
/** DNS::Factory::buildReverseRequest 的大小：標頭 12、名稱、種類與類別 4（沒有 EDNS）；回應的位元組照 engine/pcap.js（和擷取到的一樣） */
const dnsQueryLen = (ip) => 12 + dnsName(ptrQ(ip)).length + 4;
const POP_PORTS = [80, 23, 443, 21, 22, 25, 3389, 110, 445, 139, 143, 53, 135, 3306, 8080, 1723, 111, 995, 993, 5900, 1025, 587, 8888, 199, 1720, 113, 554, 256];
const SCAN_NAME = { arp: 'ARP Ping Scan', ping: 'Ping Scan', syn: 'SYN Stealth Scan', connect: 'Connect Scan', udp: 'UDP Scan', ack: 'ACK Scan', fin: 'FIN Scan', null: 'NULL Scan', xmas: 'XMAS Scan' };
// -sF / -sN / -sX 的旗標（ultra_scan 的 pspec：FIN、沒有旗標、FIN + PSH + URG）。探測沒有選項、視窗 1024（build_tcp 的預設），IP 封包 40 個位元組
const FLAG_SCAN = { fin: TH.FIN, null: 0, xmas: TH.FIN | TH.PSH | TH.URG };
const TCP_FL = { syn: TH.SYN, ack: TH.ACK, ...FLAG_SCAN };
/** probespec2ascii 的旗標：S F R P A U E C 的順序，沒有旗標是 (none) */
const flagStr = (f) => (f ? [[TH.SYN, 'S'], [TH.FIN, 'F'], [TH.RST, 'R'], [TH.PSH, 'P'], [TH.ACK, 'A'], [TH.URG, 'U'], [TH.ECE, 'E'], [TH.CWR, 'C']].filter(([b]) => f & b).map(([, c]) => c).join('') : '(none)');
// 探測與回應的 IP 封包大小（Raw packets sent / Rcvd）：SYN 有 MSS 選項 44、ACK 40、Echo 28、Timestamp 40、ARP 28、UDP 28 + 內容
const PKT = { syn: 44, ack: 40, echo: 28, timestamp: 40, arp: 28, udp: 28, rst: 40, synack: 44, unreach: 56, tsreply: 40, timex: 56 };

/** nbase 的 format_bytecount */
const fmtBytes = (n) => (n < 1000 ? `${n}B` : n < 1000000 ? `${(n / 1000).toFixed(3)}KB` : `${(n / 1000000).toFixed(3)}MB`);
const ipStr = (n) => fmtIp(n >>> 0);

/** read_host_from_file：空白分開，# 到行尾是註解 */
function hostTokens(text) {
  const out = [];
  for (const line of String(text).split('\n')) for (const w of line.replace(/#.*/, '').split(/\s+/)) if (w) out.push(w);
  return out;
}
function shortfry(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * 65536) % (i + 1); if (i !== j) [a[i], a[j]] = [a[j], a[i]]; } return a; }
function randomPortCheat(a) {
  let early = 0;
  for (let i = 0; i < a.length; i++) if (POP_PORTS.includes(a[i])) { if (i !== early) { const p = a[i]; a[i] = a[early]; a[early] = p; } early++; }
  return a;
}

// ── output.cc 的 log_write：LOG_NORMAL（-oN）、LOG_MACHINE（-oG）、LOG_SKID（-oS）、LOG_XML（-oX）與 LOG_STDOUT；LOG_PLAIN 是一般的輸出 ──
// LOG_NOXLT（LOG_SKID_NOXLT）：-oS 照原樣寫，不換成 s|<ipT k!dd!3 的寫法（指紋）
const LOG_NORMAL = 1, LOG_MACHINE = 2, LOG_SKID = 4, LOG_XML = 8, LOG_STDOUT = 1024, LOG_NOXLT = 2048, LOG_PLAIN = LOG_NORMAL | LOG_SKID | LOG_STDOUT;
const LOG_KEYS = ['normal', 'machine', 'skid', 'xml'], LOG_TYPES = ['normal', 'machine', '$Cr!pT |<!dd!3', 'XML'];
const ERRNO_OF = { 'No such file or directory': 2, 'Permission denied': 13, 'Is a directory': 21 };
/** skid_output：每個字元一半的機會換成 4 3 !|1 0 $ z s，沒換的英文字母三分之一的機會換大小寫 */
function skidify(s) {
  const a = [...s], r8 = () => Math.floor(Math.random() * 256);
  for (let i = 0; i < a.length; i++) {
    if ((r8() & 1) === 0) {
      switch (a[i]) {
        case 'A': a[i] = '4'; break;
        case 'e': case 'E': a[i] = '3'; break;
        case 'i': case 'I': a[i] = '!|1'[r8() % 3]; break;
        case 'o': case 'O': a[i] = '0'; break;
        case 's': case 'S': a[i] = i + 1 < a.length && !/[A-Za-z0-9]/.test(a[i + 1]) ? 'z' : '$'; break;
        case 'z': a[i] = 's'; break;
        case 'Z': a[i] = 'S'; break;
      }
    } else if (a[i] >= 'A' && a[i] <= 'Z' && r8() % 3 === 0) a[i] = a[i].toLowerCase();
    else if (a[i] >= 'a' && a[i] <= 'z' && r8() % 3 === 0) a[i] = a[i].toUpperCase();
  }
  return a.join('');
}
/** xml.cc 的 escape：< > & " ' 換成實體、註解裡的 -- 換成 -&#45;、控制字元與 ASCII 以外的位元組寫成 &#x..; */
const UTF8 = new TextEncoder();
function xmlEsc(s) {
  let r = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i], n = s.charCodeAt(i);
    if (c === '<') r += '&lt;';
    else if (c === '>') r += '&gt;';
    else if (c === '&') r += '&amp;';
    else if (c === '"') r += '&quot;';
    else if (c === "'") r += '&apos;';
    else if (c === '-' && i > 0 && s[i - 1] === '-') r += '&#45;';
    else if (n < 0x20) r += `&#x${n.toString(16)};`;
    else if (n > 0x7f) { const cp = s.codePointAt(i); if (cp > 0xffff) i++; for (const b of UTF8.encode(String.fromCodePoint(cp))) r += `&#x${b.toString(16)};`; }
    else r += c;
  }
  return r;
}
/** join_quoted：有空白的參數加上雙引號（" 與 \ 前面加 \） */
const joinQuoted = (argv) => argv.map((a) => { const q = String(a).replace(/["\\]/g, '\\$&'); return /[ \t\n\v\f\r]/.test(a) ? `"${q}"` : q; }).join(' ');
/** output_rangelist_given_ports：排好的埠號，連續的寫成 a-b */
function rangeList(ports) {
  const p = [...ports].sort((a, b) => a - b), r = [];
  for (let i = 0; i < p.length;) {
    let j = i;
    while (j + 1 < p.length && p[j + 1] === p[j] + 1) j++;
    r.push(i === j ? String(p[i]) : `${p[i]}-${p[j]}`);
    i = j + 1;
  }
  return r.join(',');
}
/**
 * 每次執行一份：stdout（逐行給 ctx.out）、四個記錄檔（-oN / -oG / -oS / -oX；檔名是 - 的那個改寫到 stdout，原本的 stdout 丟掉）、XML 的標籤堆疊。
 * 寫進檔案的先放著，log_flush_all 的時候才寫出去（Ctrl+C 的話，還沒 flush 的就沒了）
 */
function makeLog(ctx) {
  const L = { quiet: false, files: [null, null, null, null], so: '', stack: [], tagOpen: false, rootWritten: false };
  const stdout = (text) => { L.so += text; let k; while ((k = L.so.indexOf('\n')) >= 0) { ctx.out(L.so.slice(0, k)); L.so = L.so.slice(k + 1); } };
  const lw = (mask, text) => {
    if (!text) return;
    if (mask & LOG_STDOUT && !L.quiet) stdout(text);
    for (let i = 0; i < 4; i++) {
      const f = L.files[i];
      if (!(mask & (1 << i)) || !f) continue;
      const t = i === 2 && !(mask & LOG_NOXLT) ? skidify(text) : text;
      if (f.std) { stdout(t); continue; }
      f.cur += t;
      let k;
      while ((k = f.cur.indexOf('\n')) >= 0) { f.pend.push(f.cur.slice(0, k)); f.cur = f.cur.slice(k + 1); }
    }
  };
  const flush = () => { for (const f of L.files) if (f && !f.std && f.pend.length) { ctx.writeFile(f.path, f.pend, true); f.pend = []; } };
  // log_open：照 normal、machine、skid、XML 的順序打開（--append-output 是附加，不然清空）；打不開是 pfatal
  const open = (files, append) => {
    for (let i = 0; i < 4; i++) {
      const path = files[LOG_KEYS[i]];
      if (path == null) continue;
      if (path === '-') { L.files[i] = { std: true }; L.quiet = true; continue; }
      const e = ctx.writeFile(path, [], !!append);
      if (e) throw new Fatal(`Failed to open ${LOG_TYPES[i]} output file ${path} for writing: ${e} (${ERRNO_OF[e] ?? 2})`, true);
      L.files[i] = { path, cur: '', pend: [] };
    }
  };
  // 結束：寫完還沒寫的（最後一行沒有換行的也寫）
  const close = () => {
    for (const f of L.files) if (f && !f.std && f.cur) { f.pend.push(f.cur); f.cur = ''; }
    flush();
    if (L.so) { ctx.out(L.so); L.so = ''; }
  };
  const xw = (s) => lw(LOG_XML, s);
  const x = {
    doc: (root) => { xw('<?xml version="1.0" encoding="UTF-8"?>\n'); xw(`<!DOCTYPE ${root}>\n`); },
    pi: (name, attrs) => { xw(`<?${name}`); for (const [k, v] of attrs) xw(` ${k}="${xmlEsc(String(v))}"`); xw('?>'); },
    comment: (text) => { xw('<!--'); xw(xmlEsc(text)); xw('-->'); },
    open: (name) => { xw(`<${name}`); L.stack.push(name); L.tagOpen = true; L.rootWritten = true; },
    attr: (k, v) => xw(` ${k}="${xmlEsc(String(v))}"`),
    raw: (s) => xw(s),
    closeStart: () => { xw('>'); L.tagOpen = false; },
    closeEmpty: () => { L.stack.pop(); xw('/>'); L.tagOpen = false; },
    start: (name) => { x.open(name); x.closeStart(); },
    end: () => xw(`</${L.stack.pop()}>`),
    nl: () => xw('\n'),
    empty: (name, attrs) => { x.open(name); for (const [k, v] of attrs) x.attr(k, v); x.closeEmpty(); },
    depth: () => L.stack.length,
  };
  return { L, lw, flush, open, close, x, hasXml: () => !!L.files[3] };
}

/**
 * 執行 nmap。ctx = {
 *   root, env, user, state() → 模擬狀態, devId, out(行), err(行), hint(文字),
 *   msAt(模擬秒) → 這台主機的時鐘（毫秒）, strftime(格式, 毫秒), ctime(毫秒),
 *   sleepUntil(模擬秒) → Promise<{ aborted }>, yieldUI() → Promise, readFile(路徑) → { text } | { errno },
 *   stdin（管線進來的文字）, resolve(名稱) → { addrs: [{ v, n }], eai }, rdns(位址, DNS 伺服器) → { name, rcode, q, ms } | { refused } | { fail: 'dead' },
 *   sysRdns(位址) → { name, ms } | { fail: 'dead', wait }（--system-dns）, writeFile(路徑, 行, 附加) → 錯誤訊息（沒有錯是空字串）
 * }。回傳結束碼
 */
export async function nmapRun(argv, ctx) {
  const st = ctx.state;
  const LG = makeLog(ctx);
  const out = (l) => LG.lw(LOG_STDOUT, l + '\n');
  const err = (m) => String(m).split('\n').forEach((l) => ctx.err(l));
  // nmap 的 error()：stderr，也寫進 -oN 的檔案
  const error = (m) => { err(m); LG.lw(LOG_NORMAL, m + '\n'); };
  const T0 = st().clock || 0;
  // 掃了幾個、幾個是開著的、現在的時間（fatal 的時候 XML 的 runstats 要用）
  const stats = { scanned: 0, up: 0, now: T0 };
  // print_xml_finished_open 與 print_xml_hosts：<runstats><finished …/><hosts …/></runstats>
  const runstats = (exit, msg) => {
    const X = LG.x, sec = Math.floor(ctx.msAt(stats.now) / 1000), ts = ctx.strftime('%a %b %e %H:%M:%S %Y', sec * 1000), el = (stats.now - T0).toFixed(2);
    X.start('runstats');
    X.open('finished'); X.attr('time', sec); X.attr('timestr', ts);
    X.attr('summary', `Nmap done at ${ts}; ${stats.scanned} IP address${stats.scanned === 1 ? '' : 'es'} (${stats.up} host${stats.up === 1 ? '' : 's'} up) scanned in ${el} seconds`);
    X.attr('elapsed', el); X.attr('exit', exit); if (msg != null) X.attr('errormsg', msg); X.closeEmpty();
    X.empty('hosts', [['up', stats.up], ['down', stats.scanned - stats.up], ['total', stats.scanned]]);
    X.nl(); X.end(); X.nl();
  };
  const tmOf = (ms) => { const [y, mon, d, H, M, S] = ctx.strftime('%Y %m %d %H %M %S', ms).split(' ').map(Number); return { y, mon, d, H, M, S }; };
  const hm = (t) => ctx.strftime('%H:%M', ctx.msAt(t));
  const used = new Set();
  // nmap_tty.cc：打開的 /dev/tty（ctx.tty；沒有 --noninteractive 才開）；被 Ctrl+C 中斷的話 tty 把還沒讀的鍵清掉
  let tty = null, killed = false;
  try {
    if (argv.length < 2) { USAGE.forEach(out); return 255; }
    let root = !!ctx.root;
    if (ctx.env && ctx.env.NMAP_PRIVILEGED != null) root = true;
    else if (ctx.env && ctx.env.NMAP_UNPRIVILEGED != null) root = false;
    const { o, dl, rest } = parseOptions(argv, { root, out, err, tm: tmOf(ctx.msAt(T0)), readInput: ctx.readFile });
    LG.L.quiet = o.stdoutNull;
    // tty_init（nmap_main：parse_options 之後）：打開 /dev/tty、關掉 ICANON 與 ECHO —— 按的鍵不顯示，掃描的時候一個一個讀（keyWasPressed）；結束時 tty_done 還原
    if (!o.noninteractive && ctx.tty && ctx.tty.open()) tty = ctx.tty;

    // ── apply_delayed_options ──
    o.af = dl.af || 4;
    if (o.verbose > 0) dl.verboseOut.forEach(err);
    if (dl.advanced) { o.servicescan = true; o.script = true; if (o.root) { o.osscan = true; o.traceroute = true; } }
    if (dl.maxPar !== -1) o.maxPar = dl.maxPar;
    if (dl.scanDelay !== -1) {
      o.scanDelay = dl.scanDelay;
      if (o.scanDelay > o.maxTcpDelay) o.maxTcpDelay = o.scanDelay;
      if (o.scanDelay > o.maxUdpDelay) o.maxUdpDelay = o.scanDelay;
      if (o.scanDelay > o.maxSctpDelay) o.maxSctpDelay = o.scanDelay;
      if (dl.maxPar !== -1 || o.minPar !== 0) err('Warning: --min-parallelism and --max-parallelism are ignored with --scan-delay.');
    }
    if (dl.maxScanDelay !== -1) o.maxTcpDelay = o.maxUdpDelay = o.maxSctpDelay = dl.maxScanDelay;
    if (dl.initRtt !== -1) setInitRtt(o, dl.initRtt);
    if (dl.minRtt !== -1) setMinRtt(o, dl.minRtt);
    if (dl.maxRtt !== -1) setMaxRtt(o, dl.maxRtt);
    if (dl.maxRetries !== -1) o.maxRetries = dl.maxRetries;
    if (dl.hostTimeout !== -1) o.hostTimeout = dl.hostTimeout;
    if (o.pingtype & PG.NONE) o.pingtype = PG.NONE;
    validateScanLists(o, err);
    validateOptions(o, err, out);
    if (o.verbose > 1) o.reason = true;
    // NmapOps::packetTrace()：-d3 以上也算 --packet-trace；setPacketTrace 改的是 pTrace（執行中按 d、p、P 馬上生效）
    o.pTrace = !!o.packetTrace;
    Object.defineProperty(o, 'packetTrace', { get: () => o.debugging >= 3 || o.pTrace, enumerable: true });
    // 這個模擬還沒有做的（真的 nmap 會照做；這裡在印 Starting 之前就說明，結束碼 1）
    if (o.af === 6) o.unsup.push('-6（IPv6 掃描）');
    if (o.windowscan || o.maimonscan) o.unsup.push('-sW / -sM');
    if (o.ipprotscan) o.unsup.push('-sO（IP protocol 掃描）');
    if (o.idlescan) o.unsup.push('-sI（idle 掃描）');
    if (o.sctpinit || o.sctpcookie) o.unsup.push('-sY / -sZ（SCTP）');
    if (o.bouncescan) o.unsup.push('-b（FTP bounce）');
    // 選到的腳本裡，遊戲裡沒有、也判斷不了會不會對到服務的（--script 指名、vuln、brute、discovery 類的大部分）
    if (o.script || o.servicescan) {
      const ch = chooseScripts(o.scriptRules || [], { dflt: o.script, version: o.servicescan });
      const u = ch.error ? [] : unknownScripts(ch.scripts.map((x) => x.id));
      if (u.length) o.unsup.push(`NSE 腳本 ${u.slice(0, 6).join('、')}${u.length > 6 ? ` 等 ${u.length} 個` : ''}（default、version 類的都有）`);
    }
    if (dl.decoys) o.unsup.push('-D（誘餌）');
    if (o.spoofsource) o.unsup.push('-S（假的來源位址）');
    if (o.fragscan) o.unsup.push('-f / --mtu（切成小片段）');
    if (o.pingtype & PG.ICMP_MASK) o.unsup.push('-PM（ICMP Address Mask ping）');
    if (o.forcedPriv && !ctx.root) o.unsup.push('一般帳號加 --privileged（開不了 raw socket）');
    if (o.input && o.input.stdin) o.unsup.push('-iL -（從標準輸入讀目標）');
    if (o.unsup.length) { ctx.hint(`這個模擬的 nmap 還沒有做：${o.unsup.join('、')}`); return 1; }
    // 打開 -oN / -oG / -oS / -oX 的檔案（apply_delayed_options 的最後）
    LG.open(o.files, o.appendOutput);
    const startMs = ctx.msAt(T0), sk = (l) => LG.lw(LOG_STDOUT | LOG_SKID, l + '\n');
    sk(`Starting Nmap ${NMAP_VERSION} ( ${NMAP_URL} ) at ${ctx.strftime('%Y-%m-%d %H:%M %Z', startMs)}`);
    if (o.verbose) {
      const tm = tmOf(startMs);
      if (tm.mon === 9 && tm.d === 1) { const n = tm.y - 1997, a = n % 100; sk(`Happy ${n}${a >= 11 && a <= 13 ? 'th' : a % 10 === 1 ? 'st' : a % 10 === 2 ? 'nd' : a % 10 === 3 ? 'rd' : 'th'} Birthday to Nmap, may it live to be ${tm.y - 1900 + 3}!`); }
      else if (tm.mon === 12 && tm.d === 25) sk('Nmap wishes you a merry Christmas! Specify -sX for Xmas Scan (https://nmap.org/book/man-port-scanning-techniques.html).');
    }
    if (o.traceroute && !o.root) fatal('Traceroute has to be run as root');
    if (o.traceroute && o.idlescan) fatal('Traceroute does not support idle scan');
    if (o.noportscan && (o.portlist != null || o.fastscan)) fatal('You cannot use -F (fast scan) or -p (explicit port selection) when not doing a port scan');
    if (o.portlist != null && o.fastscan) fatal('You cannot use -F (fast scan) with -p (explicit port selection) but see --top-ports and --port-ratio to fast scan a range of ports');
    let ports = { tcp: [], udp: [], sctp: [], prot: [] };
    const getpts = makeGetpts(o, err, used);
    if (o.ipprotscan || !o.noportscan) {
      if (!o.ipprotscan && o.portlist != null) {
        const pl = o.portlist;
        for (let i = 0; i + 1 < pl.length; i++) {
          if (pl[i + 1] !== ':') continue;
          if (pl[i] === 'T' && !TCPScan(o)) error('WARNING: Your ports include "T:" but you haven\'t specified any TCP scan type.');
          if (pl[i] === 'U' && !UDPScan(o)) error('WARNING: Your ports include "U:" but you haven\'t specified UDP scan with -sU.');
          if (pl[i] === 'S' && !SCTPScan(o)) error('WARNING: Your ports include "S:" but you haven\'t specified any SCTP scan type.');
          if (pl[i] === 'P' && !o.ipprotscan) error('WARNING: Your ports include "P:" but you haven\'t specified IP Protocol scan with -sO.');
        }
      }
      const r = gettoppts(o, err, used);
      if (r == null) { ctx.hint(`這個模擬的 nmap 還沒有做：${o.portRatio ? '--port-ratio（這個模擬沒有帶 nmap-services 每個埠的比例）' : '--top-ports 要用到排名 1000 名以後的埠（這個模擬只帶了最常見的 1000 個埠的排名）'}`); return 1; }
      {
        ports = r;
        if (o.debugging && (o.top !== -1 || o.portlist == null)) out(`PORTS: Using ports open on 0% or more average hosts (TCP:${ports.tcp.length}, UDP:${ports.udp.length}, SCTP:${ports.sctp.length})`);
      }
    }
    ports.ping = o.ping;
    removepts(o.excludePorts, ports, getpts);
    if (TCPScan(o) && !ports.tcp.length) error('WARNING: a TCP scan type was requested, but no tcp ports were specified.  Skipping this scan type.');
    if (SCTPScan(o) && !ports.sctp.length) error('WARNING: a SCTP scan type was requested, but no sctp ports were specified.  Skipping this scan type.');
    if (UDPScan(o) && !ports.udp.length) error('WARNING: UDP scan was requested, but no udp ports were specified.  Skipping this scan type.');
    if (o.ipprotscan && !ports.prot.length) error('WARNING: protocol scan was requested, but no protocols were specified to be scanned.  Skipping this scan type.');
    if ((o.pingtype & PG.TCP) && o.ping.syn.length + o.ping.ack.length === 0) error('WARNING: a TCP ping scan was requested, but after excluding requested TCP ports, none remain. Skipping this scan type.');
    if ((o.pingtype & PG.UDP) && !o.ping.udp.length) error('WARNING: a UDP ping scan was requested, but after excluding requested UDP ports, none remain. Skipping this scan type.');
    const dev0 = st().devices[ctx.devId];
    if (o.device && !dev0.ifaces.some((i) => i.id === o.device && i.rt && i.rt.ip != null) && o.device !== 'lo') fatal(`I cannot figure out what source address to use for device ${o.device}, does it even exist?`);
    let excludeText = null;
    if (dl.excludeFile) {
      const r = ctx.readFile(dl.excludeFile);
      if (r.errno) throw new Fatal(`Failed to open exclude file ${dl.excludeFile} for reading: ${r.errno}`, true);
      excludeText = r.text;
    }
    if (dl.raw && (!o.root || o.connectscan)) error(`You have specified some options that require raw socket access.\nThese options will not be honored ${o.root ? 'for TCP Connect scan' : 'without the necessary privileges'}.`);
    // --iflist（nmap_main：apply_delayed_options 之後、--route-dst 之後）：介面與路由的兩個表格（LOG_PLAIN，-oN 也有），印完就 exit(0)，沒有 Nmap done
    if (dl.iflist) {
      const { irows, rrows } = iflistTables(st(), dev0);
      LG.lw(LOG_PLAIN, '************************INTERFACES************************\n');
      LG.lw(LOG_PLAIN, printableTable(irows) + '\n');
      LG.flush();
      LG.lw(LOG_PLAIN, '**************************ROUTES**************************\n');
      LG.lw(LOG_PLAIN, printableTable(rrows) + '\n');
      LG.flush();
      throw new Exit(0);
    }

    // XML 的開頭（xml-stylesheet、註解、nmaprun、每一種掃描的 scaninfo、verbose、debugging），-oN / -oG 的第一行；-v 的話 -oG 再寫掃了哪些埠
    {
      const X = LG.x, sec = Math.floor(ctx.msAt(T0) / 1000), mytime = ctx.strftime('%a %b %e %H:%M:%S %Y', sec * 1000), args = joinQuoted(argv);
      X.doc('nmaprun');
      if (o.xsl !== null) { X.pi('xml-stylesheet', [['href', o.xsl ?? 'file:///usr/bin/../share/nmap/nmap.xsl'], ['type', 'text/xsl']]); X.nl(); }
      X.comment(` Nmap ${NMAP_VERSION} scan initiated ${mytime} as: ${args} `); X.nl();
      X.open('nmaprun');
      for (const [k, v] of [['scanner', 'nmap'], ['args', args], ['start', sec], ['startstr', mytime], ['version', NMAP_VERSION], ['xmloutputversion', '1.05']]) X.attr(k, v);
      X.closeStart(); X.nl();
      const info = (type, proto, list) => { X.open('scaninfo'); X.attr('type', type); X.attr('protocol', proto); X.attr('numservices', list.length); X.raw(` services="${rangeList(list)}"`); X.closeEmpty(); X.nl(); };
      if (o.synscan) info('syn', 'tcp', ports.tcp);
      if (o.ackscan) info('ack', 'tcp', ports.tcp);
      if (o.connectscan) info('connect', 'tcp', ports.tcp);
      if (o.nullscan) info('null', 'tcp', ports.tcp);
      if (o.xmasscan) info('xmas', 'tcp', ports.tcp);
      if (o.finscan) info('fin', 'tcp', ports.tcp);
      if (o.udpscan) info('udp', 'udp', ports.udp);
      LG.flush();
      X.empty('verbose', [['level', o.verbose]]); X.nl();
      X.empty('debugging', [['level', o.debugging]]); X.nl();
      LG.lw(LOG_NORMAL | LOG_MACHINE, '# ');
      LG.lw(LOG_NORMAL | LOG_MACHINE, `Nmap ${NMAP_VERSION} scan initiated ${mytime} as: ${args}`);
      LG.lw(LOG_NORMAL | LOG_MACHINE, '\n');
      if (o.verbose) {
        LG.lw(LOG_MACHINE, `# Ports scanned: TCP(${ports.tcp.length};${rangeList(ports.tcp)}) UDP(${ports.udp.length};${rangeList(ports.udp)}) SCTP(${ports.sctp.length};${rangeList(ports.sctp)}) PROTOCOLS(${ports.prot.length};${rangeList(ports.prot)})\n`);
        LG.flush();
      }
    }
    if (o.debugging > 1) out(`The max # of sockets we are using is: ${o.maxPar}`);
    if (o.debugging) {
      const plain = (l) => LG.lw(LOG_PLAIN, l + '\n');
      plain('--------------- Timing report ---------------');
      plain(`  hostgroups: min ${o.minHostGroup}, max ${o.maxHostGroup}`);
      plain(`  rtt-timeouts: init ${o.initialRtt}, min ${o.minRtt}, max ${o.maxRtt}`);
      plain(`  max-scan-delay: TCP ${o.maxTcpDelay}, UDP ${o.maxUdpDelay}, SCTP ${o.maxSctpDelay}`);
      plain(`  parallelism: min ${o.minPar}, max ${o.maxPar}`);
      plain(`  max-retries: ${o.maxRetries}, host-timeout: ${o.hostTimeout}`);
      plain(`  min-rate: ${fmtG(o.minRate)}, max-rate: ${fmtG(o.maxRate)}`);
      plain('---------------------------------------------');
    }
    if (o.randomizePorts) {
      if (ports.tcp.length) randomPortCheat(shortfry(ports.tcp));
      if (ports.udp.length) shortfry(ports.udp);
    }
    const code = await scanAll({ o, ports, rest, excludeText, dl, ctx, out, err, error, LG, stats, runstats, T0, hm, used, tty });
    LG.close();
    return code;
  } catch (e) {
    if (e instanceof Fatal) {
      // fatal / pfatal：stderr 與 -oN；XML 關掉打開的標籤，補上 exit="error" 的 runstats（還沒寫過 nmaprun 的話只有 <nmaprun>）
      err(e.msg); if (!e.p) ctx.err('QUITTING!');
      LG.lw(LOG_NORMAL, e.msg + (e.p ? '\n' : '\nQUITTING!\n'));
      const X = LG.x;
      if (LG.L.tagOpen) X.closeStart();
      if (!LG.L.rootWritten) X.start('nmaprun');
      while (X.depth() > 1) { X.end(); X.nl(); }
      if (X.depth() === 1) { runstats('error', e.msg); X.end(); X.nl(); }
      LG.close();
      return 1;
    }
    if (e instanceof Exit) { LG.close(); return e.code; }
    // Ctrl+C：nmap 被訊號結束，還沒 flush 的就沒寫進檔案
    if (e instanceof Aborted) { killed = true; if (LG.L.so) ctx.out(LG.L.so); return 130; }
    throw e;
  } finally {
    // tty_done（atexit；Ctrl+C 是 shutdown_clean）：終端機的設定還原
    if (tty) tty.close(killed);
  }
}
class Aborted {}
// keyWasPressed 的 ?
const KEY_HELP = [
  'Interactive keyboard commands:',
  '?               Display this information',
  'v/V             Increase/decrease verbosity',
  'd/D             Increase/decrease debugging',
  'p/P             Enable/disable packet tracing',
  'anything else   Print status',
  'More help: https://nmap.org/book/man-runtime-interaction.html',
];

/**
 * 排除清單（nbase_addrset.c 的 addrset_add_spec）：nmap 把 nbase 的 log_user 設成 fatal，所以寫錯的項目印了原因就結束（訊息帶換行，QUITTING! 前面有一行空白）。
 * 先當成數字的位址（不問 DNS），再當成 IPv4 的範圍，最後才問 DNS
 */
function loadExclude(o, ctx, spec, text) {
  const list = [];
  const add = (s) => {
    const slash = s.indexOf('/');
    let host = s, bits = -1;
    if (slash >= 0) {
      host = s.slice(0, slash);
      const l = parseLong(s.slice(slash + 1));
      if (l.none || l.tail !== '') fatal(`Error parsing netmask in "${s}".\n`);
      bits = l.v;
    }
    const ip = /^\d+\.\d+\.\d+\.\d+$/.test(host) ? parseIp(host) : null;
    if (ip != null) {
      if (bits > 32) fatal(`Illegal netmask in "${s}". Must be smaller than address bit length.\n`);
      list.push({ net: ip >>> 0, bits: bits < 0 ? 32 : bits });
      return;
    }
    const oct = ipv4Ranges(host);
    if (oct) {
      if (bits > 32) fatal(`Illegal netmask in "${s}". Must be between 0 and 32.\n`);
      list.push({ oct: applyMask4(oct, bits) });
      return;
    }
    const r = ctx.resolve(host);
    if (!r.addrs.length) fatal(`Error resolving name "${host}": ${r.eai || 'Name or service not known'}\n`);
    for (const a of r.addrs) {
      if (a.v !== 4) continue;
      if (bits > 32) fatal(`Illegal netmask in "${s}". Must be between 0 and 32.\n`);
      list.push({ net: a.n >>> 0, bits: bits < 0 ? 32 : bits });
    }
  };
  if (text != null) for (const w of hostTokens(text)) { if (w.length >= 1024) fatal('One of your exclude file specifications was too long to read (>= 1024 chars)'); add(w); }
  if (spec != null) for (const w of String(spec).split(',')) add(w);
  return (ip) => list.some((x) => (x.oct ? x.oct.every((set, k) => set.has((ip >>> (24 - 8 * k)) & 255)) : x.bits === 0 || ((ip ^ x.net) >>> (32 - x.bits)) === 0));
}

/** 掃描：目標一批一批（ping 一批 4096 個），連接埠掃描再分成小組 */
async function scanAll(A) {
  const { o, ports, rest, ctx, out, err, error, LG, stats, runstats, T0, hm, used, tty } = A;
  // LOG_PLAIN（螢幕與 -oN / -oS）、LOG_MACHINE（-oG）、--packet-trace 的行（螢幕與 -oN）、XML
  const plain = (l) => LG.lw(LOG_PLAIN, l + '\n'), mach = (t) => LG.lw(LOG_MACHINE, t), tro = (l) => LG.lw(LOG_STDOUT | LOG_NORMAL, l + '\n'), X = LG.x;
  const st = ctx.state, devId = ctx.devId, dev = () => st().devices[devId];
  const excluded = loadExclude(o, ctx, A.dl.excludeSpec, A.excludeText);
  const nextBase = basePorts();
  // 這次執行的虛擬時間（秒）：「scanned in」從程式啟動算（NmapOps 是全域物件，建構的時候就記下時間），讀 nmap-services 也要一點時間
  // -O：nmap_main 一開始就讀 nmap-os-db（五千多筆，要幾十毫秒）
  if (o.osscan) { await loadOsDb(); used.add('nmap-os-db'); }
  let now = T0 + 0.004 + Math.random() * 0.002 + (used.has('nmap-services') ? 0.006 : 0) + (o.osscan ? 0.045 + Math.random() * 0.02 : 0), macRead = false;
  let sentPk = 0, sentB = 0, rcvdPk = 0, rcvdB = 0, ipsScanned = 0, hostsUp = 0, anyTarget = false;
  // fatal 的時候 XML 的 runstats 用的是當時的數字
  Object.defineProperties(stats, { scanned: { get: () => ipsScanned }, up: { get: () => hostsUp }, now: { get: () => now } });
  const P = { level: o.level, minRtt: o.minRtt, maxRtt: o.maxRtt, initialRtt: o.initialRtt, maxRetries: o.maxRetries, scanDelay: o.scanDelay, maxTcpDelay: o.maxTcpDelay, maxUdpDelay: o.maxUdpDelay, maxSctpDelay: o.maxSctpDelay, minPar: o.minPar, maxPar: o.maxPar, minRate: o.minRate, maxRate: o.maxRate };
  const reasonStr = (r) => (r ? `${r.id}${r.from != null ? ` from ${ipStr(r.from)}` : ''}${r.ttl ? ` ttl ${r.ttl}` : ''}` : 'no-response');
  const nameIP = (h) => (h.typed ? `${h.typed} (${h.ipS})` : h.rdns ? `${h.rdns} (${h.ipS})` : h.ipS);

  // ScanProgressMeter::printStats：put(文字)、xml(taskprogress 的屬性)；少於 1% 不估計（回傳 null），其他的回傳估計的結束時間（last_est）
  const statsLine = (name, start, t, pd, put, xml) => {
    const sec = (v) => Math.floor(ctx.msAt(v) / 1000), pct = (pd * 100).toFixed(2);
    if (pd < 0.01) {
      put(`${name} Timing: About ${pct}% done`);
      xml([['task', name], ['time', secOf(t)], ['percent', pct]]);
      return null;
    }
    const used2 = sec(t) - sec(start), tl = used2 / pd - used2 + 0.5, etc = ctx.msAt(t) + Math.trunc(tl) * 1000;
    put(`${name} Timing: About ${pct}% done; ETC: ${ctx.strftime('%H:%M', etc)} (${Math.floor(tl / 3600)}:${String(Math.floor((tl / 60) % 60)).padStart(2, '0')}:${String(Math.floor(tl % 60)).padStart(2, '0')} remaining)`);
    xml([['task', name], ['time', secOf(t)], ['percent', pct], ['remaining', Math.round(tl)], ['etc', secOf(t) + Math.trunc(tl)]]);
    return { at: t + Math.trunc(tl), printed: t };
  };
  // ScanProgressMeter（timing.cc）：-v 才有。螢幕的 Initiating / Timing: About / Completed，XML 的 taskbegin / taskprogress / taskend
  const secOf = (t) => Math.trunc(ctx.msAt(t) / 1000);
  // Target 的 StartTime() / EndTime()：時鐘從來沒走過（這台主機沒有掃任何埠）是 0
  const hostSec = (t) => (t == null ? 0 : secOf(t));
  const taskXml = (tag, name, t, extra) => { X.open(tag); X.attr('task', name); X.attr('time', secOf(t)); if (extra != null) X.attr('extrainfo', extra); X.closeEmpty(); X.nl(); };
  const spm = (name, start) => {
    if (o.verbose) { out(`Initiating ${name} at ${hm(start)}`); taskXml('taskbegin', name, start); }
    let lastPrint = null, lastTest = start, lastEst = null;
    const sec = (v) => Math.floor(ctx.msAt(v) / 1000);
    return {
      // printStatsIfNecessary：開始 30 秒後、最多每 30 秒一次；剩下不到 30 秒、估計沒什麼變就不印
      maybe(t, frac) {
        if (!o.verbose) return;
        const may = lastPrint == null ? sec(t) - sec(start) > 30 : sec(t) - sec(lastTest) >= 3 && sec(t) - sec(lastPrint) >= 30;
        if (!may) return;
        lastTest = t;
        const pd = typeof frac === 'function' ? frac() : frac;
        if (!(pd > 0.003)) return;
        const used2 = sec(t) - sec(start), left = used2 / pd - used2;
        const chg = lastEst ? Math.abs((lastEst.at - lastEst.printed) - left) : 0;
        const changed = lastEst == null || t > lastEst.at || o.debugging || (chg > 15 && chg > 0.05 * (lastEst.at - start));
        if (left < 30 || !changed) return;
        this.print(t, pd);
      },
      // printStats：不管 -v，印這一刻的比例與估計（少於 1% 不估計）
      print(t, pd) {
        lastPrint = t;
        const e = statsLine(name, start, t, pd, out, (a) => { X.empty('taskprogress', a); X.nl(); });
        if (e) lastEst = e;
      },
      end(t, info) {
        if (!o.verbose) return;
        out(`Completed ${name} at ${hm(t)}, ${(t - start).toFixed(2)}s elapsed${info != null ? ` (${info})` : ''}`);
        taskXml('taskend', name, t, info);
      },
    };
  };
  // ── 執行中按鍵與 --stats-every（nmap_tty.cc 的 keyWasPressed）：tty 有鍵就讀一個、把其他的丟掉（tcflush），v / V、d / D、p / P、? 改設定或印說明（不算要印進度），
  // 其他鍵印 Stats（output.cc 的 printStatusMessage），呼叫的地方接著印這個階段的 Timing。沒有讀到「其他鍵」的話再看 --stats-every：
  // 從程式開始算，每隔一段時間印一次 Stats。
  // 時間過了下一次還在過去（中間沒有檢查，例如 OS 偵測）的話改成現在加半秒。--noninteractive 就不檢查 ——
  // o.numhosts_scanned（做完的）、numhosts_up、numhosts_scanning（這一組有幾台）、current_scantype（scantype2str）
  let statsAt = null, scanning = 0, curType = 'Unknown Scan Type';
  const statsDue = (t) => !o.noninteractive && ((!!o.statsInterval && t > (statsAt ?? T0 + o.statsInterval)) || !!(tty && tty.ready(t)));
  const statusMessage = (t, put) => {
    const s = Math.trunc(t - T0 + 1e-9);
    put(`Stats: ${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')} elapsed; ${ipsScanned} hosts completed (${hostsUp} up), ${scanning} undergoing ${curType}`);
  };
  const keyWasPressed = (t, put = out) => {
    if (o.noninteractive) return false;
    const c = tty ? tty.getchar(t) : -1;
    if (c >= 0) {
      tty.flush(t);
      if (c === 0x76) { if (o.verbose < 10) o.verbose++; put(`Verbosity Increased to ${o.verbose}.`); }
      else if (c === 0x56) { if (o.verbose > 0) o.verbose--; put(`Verbosity Decreased to ${o.verbose}.`); }
      else if (c === 0x64) { if (o.debugging < 10) o.debugging++; put(`Debugging Increased to ${o.debugging}.`); }
      else if (c === 0x44) { if (o.debugging > 0) o.debugging--; put(`Debugging Decreased to ${o.debugging}.`); }
      else if (c === 0x70) { o.pTrace = true; put('Packet Tracing enabled.'); }
      else if (c === 0x50) { o.pTrace = false; put('Packet Tracing disabled.'); }
      else if (c === 0x3f) KEY_HELP.forEach(put);
      else { statusMessage(t, put); return true; }
    }
    if (!o.statsInterval) return false;
    if (statsAt == null) statsAt = T0 + o.statsInterval;
    if (!(t > statsAt)) return false;
    statsAt += o.statsInterval;
    if (t > statsAt) statsAt = t + 0.5;
    statusMessage(t, put);
    return true;
  };
  // nmap_adjust_loglevel（output.cc）：nsock 的紀錄等級是全域的，服務偵測開始與印 Stats 的時候重設 —— -d2 以上，或 --version-trace / --packet-trace 是 INFO
  // （-d4 以上的 DEBUG 也包含 INFO；這個模擬只印 INFO 的紀錄）
  let nsockInfo = false;
  const adjustLog = (trace) => { nsockInfo = o.debugging >= 2 || !!trace; };
  // RateMeter（timing.cc）：「現在」的速率是最近 5 秒的移動平均（開始不到 5 秒的話從開始算）；update 是加上這一筆，0 就是把速率降到現在
  const rateMeter = (start, hist = 5) => {
    let last = null, cur = 0, total = 0;
    const update = (amount, t) => {
      total += amount;
      if (last == null) last = start;
      let diff = t - last;
      if (diff < -hist) return;
      if (diff < 0) { t = last; diff = 0; }
      const interval = t > start + hist ? Math.max(hist, diff) : t - start;
      if (interval === 0) return; // 開始的那一刻記的：算不出速率
      cur = ((interval - diff) * cur + amount) / interval;
      last = t;
    };
    // getOverallRate：從開始算的平均（elapsedTime 是 0 的時候是 0）
    return { update, current: (t, upd = true) => { if (upd) update(0, t); return cur; }, total: () => total, overall: (t) => (t - start > 0 ? total / (t - start) : 0) };
  };
  // UltraScanInfo::log_current_rates、log_overall_rates：位元組的那一段只有送過位元組才印（connect() 算 0）
  const curRates = (t, upd = true) => `Current sending rates: ${meter.p.current(t, upd).toFixed(2)} packets / s${meter.b.total() > 0 ? `, ${meter.b.current(t).toFixed(2)} bytes / s` : ''}.`;
  const allRates = (t) => `Overall sending rates: ${meter.p.overall(t).toFixed(2)} packets / s${meter.b.total() > 0 ? `, ${meter.b.overall(t).toFixed(2)} bytes / s` : ''}.`;
  // probeSent：送之前就記（sendto 失敗的也算）
  let meter = null;
  const noteSent = (len, t) => { if (meter) { meter.p.update(1, t); meter.b.update(len, t); } };
  // nsock 的紀錄（NSOCK INFO，stderr）：時間從程式啟動算
  const nsockLine = (t, fn, msg) => err(`NSOCK INFO [${(Math.floor((t - T0) * 1000 + 1e-6) / 1000).toFixed(4)}s] ${fn}(): ${msg}`);
  // 服務偵測與 NSE 的產生器：照它給的時間睡（模擬時鐘），醒來再處理那一刻的事件
  const sleepTo = async (t) => { if (t > (st().clock || 0)) { const w = await ctx.sleepUntil(t); if (w && w.aborted) throw new Aborted(); } };
  const drive = async (gen) => {
    await sleepTo(now);
    for (let n = 0; ; n++) {
      const x = gen.next();
      if (x.done) return x.value;
      await sleepTo(x.value);
      if (n % 300 === 299) await ctx.yieldUI();
    }
  };
  // --host-timeout（Target.cc）：主機的時鐘只有真的在掃它的時候走 —— ultra_scan 送出第一個新探測（主機探索不算）、服務偵測開始送它的探測、
  // NSE 的執行緒要跑的時候開始，那一段結束（removeCompletedHosts、handleHostIfDone、最後一個執行緒 close）停下來；用掉的毫秒累計起來比。
  // 第一次開始是 StartTime、最後一次停下是 EndTime（-vv 的 Scanned at、XML 的 starttime / endtime）
  const msUsed = (h, t) => (h.toUsed || 0) + (h.toRun ? Math.floor((t - h.toStart) * 1000 + 1e-6) : 0);
  const timedOutAt = (h, t) => {
    if (!h.timedOutScan && o.hostTimeout && msUsed(h, t) > o.hostTimeout) h.timedOutScan = true;
    return !!h.timedOutScan;
  };
  const clk = {
    start(h, t) { if (h.toRun || timedOutAt(h, t)) return; h.toRun = true; h.toStart = t; if (h.t0 == null) h.t0 = t; },
    stop(h, t) { if (!h.toRun) return; h.toUsed = msUsed(h, t); h.toRun = false; h.t1 = t; },
    timedOut: timedOutAt,
    deadline: (h) => (o.hostTimeout && h.toRun ? h.toStart + (o.hostTimeout + 1 - (h.toUsed || 0)) / 1000 : Infinity),
  };

  // open_nse（nse_main.lua 的主程式）：-sV 是 o.scriptversion（規則多一條 version）；-sC、--script、-A 是 o.script（沒給規則就是 default）；
  // --script-updatedb 重新產生 script.db。錯誤是 fatal：Lua 的錯誤訊息與 traceback，最後 QUITTING!
  let nse = null;
  if (o.servicescan || o.script || o.scriptUpdatedb) {
    const MAIN = '/usr/bin/../share/nmap/nse_main.lua';
    const luaFail = (msg, frames) => fatal(`NSE: failed to initialize the script engine:\n${msg}\nstack traceback:\n${[...frames, '[C]: in ?'].map((f) => '\t' + f).join('\n')}\n`);
    if (o.debugging >= 1) out('NSE: Using Lua 5.4.');
    // nmap.registry.args：--script-args-file 的內容（去掉結尾的逗號）與 --script-args 用逗號接起來
    const parts = [];
    if (o.scriptArgsFile != null) {
      const f = ctx.readFile(o.scriptArgsFile);
      if (f.text == null) luaFail(`${f.errno === 'EISDIR' ? o.scriptArgsFile : 'nil'} is not a file`, ["[C]: in function 'assert'", `${MAIN}:1251: in main chunk`]);
      if (o.debugging >= 1) out(`NSE: Loading script-args from file \`${o.scriptArgsFile}'`);
      parts.push(f.text.replace(/,*$/, ''));
    }
    if (o.scriptArgs != null) { if (o.debugging >= 1) out(`NSE: Arguments from CLI: ${o.scriptArgs}`); parts.push(o.scriptArgs); }
    if (A.dl.scriptTimeout > 0 && o.debugging >= 1) out(`NSE: Set script-timeout as: ${A.dl.scriptTimeout} seconds`);
    let args = null;
    const joined = parts.join(',');
    if (joined.length) {
      if (o.debugging >= 1) out(`NSE: Arguments parsed: ${joined}`);
      args = parseArgs(joined);
      if (!args) { out(`NSE: args = ${joined}`); luaFail(`${MAIN}:1294: arguments did not parse!`, ["[C]: in function 'error'", `${MAIN}:1294: in main chunk`]); }
      if (o.debugging >= 2) { const rank = {}; out('NSE: ' + prettyArgs(args, (ks) => [...ks].sort((a, b) => (rank[a] ??= Math.random()) - (rank[b] ??= Math.random())))); }
    }
    // script.db：重新產生要讀每一個腳本（root 才寫得進 /usr/share/nmap/scripts）
    if (o.scriptUpdatedb) {
      out('NSE: Updating rule database.');
      now += 1.6 + Math.random() * 0.4;
      if (!ctx.root) luaFail(`${MAIN}:1359: Could not save script.db: /usr/bin/../share/nmap/scripts/script.db: Permission denied`, ["[C]: in function 'error'", `${MAIN}:1359: in main chunk`]);
      out('NSE: Script Database updated successfully.');
    }
    const ch = chooseScripts(o.scriptRules || [], { dflt: o.script, version: o.servicescan });
    if (o.debugging >= 2) for (const l of ch.debug) out('NSE: ' + l);
    if (ch.error) luaFail(`${MAIN}:${ch.error.line}: ${ch.error.msg}`, ["[C]: in function 'error'", `${MAIN}:${ch.error.line}: in local 'get_chosen_scripts'`, `${MAIN}:1364: in main chunk`]);
    if (o.verbose >= 1 || o.debugging > 0) out(`NSE: Loaded ${ch.scripts.length} scripts for scanning.`);
    if (o.debugging >= 2) for (const x of ch.scripts) out(`NSE: Loaded '${x.filename}'.`);
    // Lua 5.4、nselib 與每個腳本編譯一次
    now += 0.1 + ch.scripts.length * 0.0025 + Math.random() * 0.05;
    nse = { scripts: ch.scripts, args };
  }

  // ── 目標（HostGroupState / TargetGroup） ──
  const specs = o.input ? hostTokens(o.input.stdin ? ctx.stdin || '' : o.input.text) : rest;
  let si = 0, cur = null;
  const seen = new Set();
  const nextExpr = () => {
    for (;;) {
      if (si >= specs.length) return null;
      const expr = specs[si++];
      const t = parseTargetExpr(expr, o.af, err);
      if (!t) continue;
      if (t.kind === 'ranges') return { addrs: expand4(t.oct), typed: null };
      if (t.kind === 'v6') continue;
      // 名稱：問 DNS（/etc/hosts、systemd-resolved）
      const r = withClock(st(), now, () => ctx.resolve(t.name));
      const v4 = r.addrs.filter((a) => a.v === 4);
      if (!r.addrs.length) { error(`Failed to resolve "${t.name}".`); if (t.name === '-') error("Bare '-': did you put a space between '--'?"); continue; }
      if (!v4.length) { error(`Warning: Hostname ${t.name} resolves, but not to any IPv4 address. Try scanning with -6`); error(`Failed to resolve "${t.name}".`); continue; }
      const fmtA = (a) => (a.v === 4 ? ipStr(a.n) : fmtAddr6(a.n));
      if (o.verbose > 1 && r.addrs.length > 1) error(`Warning: Hostname ${t.name} resolves to ${r.addrs.length} IPs. Using ${fmtA(v4[0])}.`);
      const targets = o.resolveAll ? v4 : [v4[0]];
      const others = r.addrs.filter((a) => !targets.includes(a)).map(fmtA);
      const mine = new Set(targets.map((a) => a.n >>> 0));
      const gen = function* () {
        for (const a of targets) {
          if (t.bits >= 0 && t.bits < 32) { const oct = applyMask4([0, 1, 2, 3].map((k) => new Set([(a.n >>> (24 - 8 * k)) & 255])), t.bits); yield* expand4(oct); } else yield a.n >>> 0;
        }
      };
      return { addrs: gen(), typed: t.name, mine, others };
    }
  };
  const nextAddr = () => {
    for (;;) {
      if (!cur) { cur = nextExpr(); if (!cur) return null; }
      const x = cur.addrs.next();
      if (x.done) { cur = null; continue; }
      const ip = x.value >>> 0;
      if (excluded(ip)) continue;
      if (o.unique) { if (seen.has(ip)) continue; seen.add(ip); }
      const named = cur.typed && cur.mine.has(ip);
      return { ip, ipS: ipStr(ip), typed: named ? cur.typed : null, others: named ? cur.others : [] };
    }
  };
  // 先數一下有多少位址：這個模擬一次最多 4096 個
  {
    let n = 0;
    for (const s of specs) { const t = /^[\d.,*-]+(\/\d+)?$/.test(s) ? parseTargetExpr(s, o.af, () => {}) : null; if (t && t.kind === 'ranges') n += count4(t.oct); else n++; if (n > 4096) break; }
    if (n > 4096) { ctx.hint('這個模擬的 nmap 一次最多掃 4096 個位址（真的 nmap 會一批一批地掃下去）：請把範圍縮小，例如 /20 以內'); return 1; }
  }

  // ── setup_target：raw 掃描要知道從哪張網卡、哪個來源位址、是不是直接連著 ──
  const setup = (h) => {
    h.to = newTo(o.initialRtt);
    h.ports = new Map();
    h.flags = null;
    if (!RawScan(o)) return true;
    const d = dev();
    if (isOwn(d, h.ip)) { h.loop = true; h.ifname = 'lo'; h.src = (h.ip >>> 24) === 127 ? h.ip : h.ip; h.direct = true; return true; }
    const r = lookupRoute(d, h.ip);
    if (!r || r.null0 || !r.iface || !r.iface.rt || r.iface.rt.ip == null) { error(`setup_target: failed to determine route to ${nameIP(h)}`); return false; }
    h.ifname = r.iface.id; h.src = r.iface.rt.ip >>> 0; h.direct = r.via == null; h.eth = !!r.iface.rt.mac; h.srcMac = r.iface.rt.mac || null;
    return true;
  };
  const sameGroup = (a, b) => !(o.root && RawScan(o)) || (a.ifname === b.ifname && a.src === b.src && !!a.direct === !!b.direct && a.ip !== b.ip);

  // ── --packet-trace：PacketTrace::trace、traceArp、traceConnect（時間從程式啟動算；-d2 以上印得更詳細） ──
  const det = () => (o.debugging >= 3 ? HIGH : o.debugging === 2 ? MEDIUM : LOW);
  const tsec = (t) => (t - T0).toFixed(4);
  const traceConn = (t, h, port, msg) => { if (o.packetTrace) tro(`CONN (${tsec(t)}s) TCP localhost > ${h.ipS}:${port} => ${msg}`); };
  // 送出去的探測（和 tcpdump、pcap 匯出的是同一個封包；訊框的 len 是整個乙太網路訊框，IP 封包加 14）
  const sentFrame = (h, pr, o2, r, len, t) => {
    if (o2.q) return { ...osProbeFrame(o2.q, srcFor(dev(), h.ip), h.ip), clk: t }; // -sF / -sN / -sX：照組好的 TCP 標頭
    const k = pr.k, icmp = k === 'echo' || k === 'timestamp';
    return { proto: k === 'udp' ? 'udp' : icmp ? 'icmp' : 'tcp', src: srcFor(dev(), h.ip), dst: h.ip, sport: o2.sport || 0, dport: icmp ? 0 : pr.port,
      ttl: o2.ttl, reply: false, nm: o2.ipid != null || o2.nmx ? { ...NMF, ...(o2.ipid != null ? { ipid: o2.ipid } : {}), ...o2.nmx } : NMF, len: len + 14, clk: t, ...(k === 'ack' ? { ack: true, lone: true } : {}), ...(k === 'timestamp' ? { icmp: 'timestamp' } : {}),
      ...(k === 'udp' ? { data: { kind: 'raw', b: o2.payload || '' } } : {}) };
  };
  // 收到的回應（ICMP 錯誤引用原本的探測：Linux 整個、網路設備 IP 標頭加 8 個位元組）
  const quoteAll = (h, r) => { const by = r.by != null ? st().devices[r.by] : null; return by ? osOf(by) !== 'net' : isOwn(dev(), h.ip) || r.from == null || r.from >>> 0 === h.ip; };
  const replyFrame = (h, pr, r, t) => {
    if (r.osq) { const f = osReplyFrame(r.osq, r.osr, srcFor(dev(), h.ip), h.ip, quoteAll(h, r)); return f ? { ...f, clk: t } : null; }
    const x = r.tr;
    if (!x) return null;
    const base = { dst: x.src, ttl: r.ttl || 64, nm: x.nmx ? { ...NMF, ...x.nmx } : NMF, clk: t };
    const tcp = { ...base, proto: 'tcp', src: h.ip, sport: x.dport, dport: x.sport, reply: true };
    switch (r.got) {
      case 'synack': return tcp;
      case 'rst': return { ...tcp, rst: true, ...(pr.k === 'ack' ? { rstOnly: true } : {}) };
      case 'echo': return { ...base, proto: 'icmp', src: h.ip, sport: 0, dport: x.sport, reply: true, len: 42 };
      case 'tsreply': return { ...base, proto: 'icmp', icmp: 'timestamp', src: h.ip, sport: 0, dport: x.sport, reply: true, len: 54 };
      // UDP 的回應：真的內容（從別的埠回來的 rsport，例如 tftpd 的子程序）
      case 'udp': return { ...base, proto: 'udp', src: r.rfrom != null ? r.rfrom >>> 0 : h.ip, sport: r.rsport ?? x.dport, dport: x.sport, reply: true, len: 28 + (r.data || '').length + 14, data: { kind: 'raw', b: r.data || '' } };
      case 'unreach': case 'timex':
        return { ...base, proto: 'icmp', icmpErr: r.got, code: r.got === 'timex' ? 0 : r.code || 0, src: r.from != null ? r.from >>> 0 : h.ip, sport: 0, dport: 0, reply: false,
          len: (quoteAll(h, r) ? Math.min(576, 28 + x.len) : 56) + 14, inner: { proto: x.proto, src: x.src, dst: h.ip, sport: x.sport, dport: x.dport, ttl: x.ttl, len: x.len, nm: x.nmx ? { ...NMF, ...x.nmx } : x.ipid != null ? { ...NMF, ipid: x.ipid } : NMF, ...(pr.k === 'ack' ? { ack: true } : {}), ...(x.data ? { data: x.data } : {}) } };
      default: return null;
    }
  };
  // 收到的封包算在 Rcvd 裡的大小（IP 封包）：ICMP 錯誤引用原來的封包（Linux 整個、最多 576 位元組；IOS 這類的網路設備只引用 IP 標頭加 8 個位元組）
  const rcvdLen = (h, r, len) => (r.got === 'unreach' || r.got === 'timex' ? (quoteAll(h, r) ? Math.min(576, 28 + len) : 56) : r.got === 'udp' ? 28 + (r.data || '').length : PKT[r.got] || 40);
  // 不拿來比對的封包：-sU 一個埠送了好幾個內容，第一個回應決定這個埠、探測就結束了，其他的回應（還有從別的埠回來的 UDP）擷取還是收到 ——
  // nmap 下一次讀封包的時候讀到（RCVD、算在 Rcvd 裡），只是不比對。掃描結束時還沒讀到的就不讀了
  const strays = [];
  const flushStrays = (t) => {
    if (!strays.length) return;
    strays.sort((a, b) => a.at - b.at);
    while (strays.length && strays[0].at <= t + 1e-12) {
      const x = strays.shift();
      rcvdPk++; rcvdB += x.bytes;
      if (o.packetTrace) { const fr = replyFrame(x.h, x.pr, x.r, x.at); if (fr) tro(`RCVD (${tsec(x.at)}s) ${hdrInfo(ipBytes(fr), det())}`); }
      if (x.odd != null && o.debugging) error(`Received scan response with unexpected TCP flags: ${x.odd}`);
    }
  };
  const traceRcvd = (h, pr, r, t) => {
    flushStrays(t);
    if (!r || r.eperm) return;
    if (pr.k === 'connect') { const e = connectErrno(r); if (e !== null) traceConn(t, h, pr.port, e === 0 ? 'Connected' : STRERR[e] || e); return; }
    if (!o.packetTrace) return;
    if (pr.k === 'arp') { if (r.got === 'arp') tro(`RCVD (${tsec(t)}s) ARP ${arpInfo(false, h.ipS, null, r.mac)}`); return; }
    const fr = replyFrame(h, pr, r, t);
    if (fr) tro(`RCVD (${tsec(t)}s) ${hdrInfo(ipBytes(fr), det())}`);
  };

  // ── 送一個探測（engine/nmapscan.js），記下封包數 ──
  let sendErrors = 0;
  // raw socket 的 sendto() 被自己的 iptables 擋下：libnetutil 的 Sendto 印出來（最多 10 次），探測當作送出去了，等到逾時（沒送出去：不算在 Raw packets sent、也沒有 SENT 行）
  const sendFail = (h, pr, o2, r, len, t) => {
    if (++sendErrors <= 10 || o.debugging > 1) {
      err(`sendto in send_ip_packet_sd: sendto(5, packet, ${len}, 0, ${h.ipS}, 16) => Operation not permitted`);
      err(`Offending packet: ${hdrInfo(ipBytes(sentFrame(h, pr, o2, r, len, t)), LOW)}`);
      if (sendErrors === 10 && o.debugging < 2) err('Omitting future Sendto error messages now that 10 have been shown.  Use -d2 if you really want to see them.');
    }
  };
  const probeOnce = (h, pr, tryno, t, base, isPing = false, sc = null) => {
    flushStrays(t);
    const d = dev();
    const kind = pr.k, raw = kind !== 'connect' && kind !== 'arp';
    const o2 = { port: pr.port, t, user: ctx.user };
    if (raw) o2.ttl = o.ttl !== -1 ? o.ttl : 37 + Math.floor(Math.random() * 23);
    // sendIPScanProbe：tryno_t 的 opaque 是最低位「計時用的 ping」加上 7 位的序號（第幾次重送；ping 是 nextPingSeq，每台主機從 2 開始、到 127 繞回 0）。
    // TCP 與 UDP 的來源埠是 base_port 加上它（sport_encode）；TCP 的序號是 seq32_encode（鏡射到上下兩半再 XOR 這次掃描的 seqmask），探測有 ACK 旗標的放在確認號
    let op = (tryno << 1) & 255;
    const enc = sc && (kind === 'syn' || kind === 'ack' || kind === 'udp' || FLAG_SCAN[kind] != null);
    if (enc && isPing) { const n = ((sc.pseq.get(h) ?? 1) + 1) % 0x80; sc.pseq.set(h, n); op = (n << 1) | 1; }
    const seq32 = enc ? (((op << 16) + op) ^ sc.seqmask) >>> 0 : 0;
    if (kind === 'syn' || kind === 'ack' || kind === 'udp') o2.sport = o.magicPort != null ? o.magicPort : enc ? (base + op) & 0xffff : base + tryno;
    if (enc && kind === 'syn') o2.nmx = { cisn: seq32 };
    if (enc && kind === 'ack') o2.nmx = { aack: seq32 };
    // ICMP 的識別碼：每個探測一個亂數（1–65535，有些主機不回識別碼是 0 的 Echo）；序號 0
    if (kind === 'echo' || kind === 'timestamp') o2.sport = 1 + Math.floor(Math.random() * 65535);
    // Linux 上的 nmap 預設用 raw IP socket 送（NmapOps::ValidateOptions：不是 Windows 就是 PACKET_SEND_IP_WEAK），會過自己的 iptables OUTPUT；
    // --send-eth 才從 packet socket 送組好的乙太網路訊框（ARP ping 一定是訊框）
    if (raw && h.eth && !h.loop && o.sendpref === 'eth') o2.rawEth = true;
    if (kind === 'udp') {
      // sendIPScanProbe：這個埠在 nmap-service-probes 裡有幾個 UDP 內容就送幾個（同一個來源埠、同一個 IP ID；沒有指定 --ttl 的話 TTL 每個封包各自隨機），沒有的送一個空的。
      // 回應照到達的順序：第一個（UDP 或 ICMP 錯誤）決定這個埠，其他的之後才讀到（不再比對）
      o2.icmpGate = icmpLimiter(st(), srcFor(d, h.ip));
      const pays = udpPayloads(pr.port), ipid = Math.floor(Math.random() * 65536), got = [];
      let sent = 0;
      (pays.length ? pays : [null]).forEach((p, i) => {
        const ti = t + i * 0.000004, oi = { ...o2, t: ti, payload: p ? p.q : '', ipid, ...(i && o.ttl === -1 ? { ttl: 37 + Math.floor(Math.random() * 23) } : {}) };
        const r = nmapProbe(st(), devId, 'udp', h.ip, oi), len = PKT.udp + oi.payload.length;
        noteSent(len, ti);
        if (r.got === 'eperm') { sendFail(h, pr, oi, r, len, ti); return; }
        sent++; sentPk++; sentB += len;
        if (o.packetTrace) tro(`SENT (${tsec(ti)}s) ${hdrInfo(ipBytes(sentFrame(h, pr, oi, r, len, ti)), det())}`);
        const tr = { proto: 'udp', src: srcFor(d, h.ip), sport: oi.sport, dport: pr.port, ttl: oi.ttl, len, data: { kind: 'raw', b: oi.payload }, ipid };
        if (r.stray) strays.push({ at: ti + Math.max(0.00002, (r.strayRtt || 0.05) / 1000), h, pr, r: { got: 'udp', ttl: r.stray.ttl, data: r.stray.d, rsport: r.stray.sport, rfrom: r.stray.src, tr }, bytes: 28 + r.stray.d.length });
        else if (r.got) got.push({ at: ti + Math.max(0.00002, (r.rtt || 0.05) / 1000), r: { ...r, tr } });
      });
      if (!sent || !got.length) return null;
      got.sort((a, b) => a.at - b.at);
      for (const g of got.slice(1)) strays.push({ at: g.at, h, pr, r: g.r, bytes: rcvdLen(h, g.r, g.r.tr.len) });
      rcvdPk++; rcvdB += rcvdLen(h, got[0].r, got[0].r.tr.len);
      return { ...got[0].r, rtt: got[0].at - t };
    }
    if (FLAG_SCAN[kind] != null) {
      // -sF / -sN / -sX：照上面的 opaque 組好整個 TCP 標頭（沒有 ACK 也沒有選項），回應照對方的 TCP 堆疊
      const q = { proto: 'tcp', sport: o.magicPort != null ? o.magicPort : (base + op) & 0xffff, dport: pr.port, ttl: o2.ttl, ipid: Math.floor(Math.random() * 65536),
        th: { seq: seq32, ack: 0, flags: FLAG_SCAN[kind], win: 1024, urp: 0, x2: 0, opts: [] } };
      o2.q = q; o2.sport = q.sport;
      const r0 = osProbe(st(), devId, h.ip, q, { t, user: ctx.user, ...(o2.rawEth ? { rawEth: true } : {}) });
      noteSent(40, t);
      if (r0.got === 'eperm') { sendFail(h, pr, o2, r0, 40, t); return null; }
      sentPk++; sentB += 40;
      if (o.packetTrace) tro(`SENT (${tsec(t)}s) ${hdrInfo(ipBytes(sentFrame(h, pr, o2, r0, 40, t)), det())}`);
      if (!r0.got) return null;
      const by = { osq: q, osr: r0, from: r0.from, by: r0.by }, fr = replyFrame(h, pr, by, t);
      if (!fr) return null;
      const at = t + Math.max(0.00002, (r0.rtt || 0.05) / 1000), bytes = fr.len - 14;
      if (r0.got === 'tcp' && !(r0.os.th.flags & TH.RST)) {
        // get_pcap_result：SYN-ACK 只對得上 SYN 的探測（tcp_probe_match）；其他不是 RST 的回應對上了也不算（-d：unexpected TCP flags）。封包還是讀到了（RCVD、Rcvd）
        const f = r0.os.th.flags;
        strays.push({ at, h, pr, r: by, bytes, ...((f & (TH.SYN | TH.ACK)) === (TH.SYN | TH.ACK) ? {} : { odd: f }) });
        return null;
      }
      rcvdPk++; rcvdB += bytes;
      if (r0.got === 'tcp') return { ...by, got: 'rst', ttl: r0.ttl, rtt: at - t };
      return { ...by, got: (r0.type ?? 3) === 11 ? 'timex' : 'unreach', code: r0.code || 0, ttl: r0.ttl, rtt: at - t };
    }
    let r = nmapProbe(st(), devId, kind, h.ip, o2);
    const len = PKT[kind] || 40;
    noteSent(kind === 'connect' ? 0 : kind === 'arp' ? 42 : len, t); // connect() 不記位元組；ARP 是整個訊框
    // connect()：同一個網段沒有人回 ARP，核心大約 3 秒後讓 connect() 失敗（EHOSTUNREACH）
    if (kind === 'connect' && !r.got && r.res && r.res.failDev === devId && r.res.failCode === 'H') r = { got: 'unreach', code: 1, from: srcFor(d, h.ip), rtt: 3000 + Math.random() * 20, local: true, res: r.res };
    if (r.got === 'eperm') {
      // connect() 馬上失敗：handleConnectResult 照 errno 處理（CONN 行只有這一行）
      if (kind === 'connect') { traceConn(t, h, pr.port, STRERR.EPERM); return { eperm: true, rtt: 0.00002 }; }
      sendFail(h, pr, o2, r, len, t);
      return null;
    }
    if (kind === 'connect') traceConn(t, h, pr.port, 'Operation now in progress');
    else {
      sentPk++; sentB += len;
      if (o.packetTrace) tro(kind === 'arp' ? `SENT (${tsec(t)}s) ARP ${arpInfo(true, h.ipS, ipStr(srcFor(d, h.ip)))}` : `SENT (${tsec(t)}s) ${hdrInfo(ipBytes(sentFrame(h, pr, o2, r, len, t)), det())}`);
    }
    if (!r.got) return null;
    if (kind !== 'connect') { rcvdPk++; rcvdB += rcvdLen(h, r, len); }
    const tr = kind === 'connect' || kind === 'arp' ? null : (({ proto, src, sport, dport, ttl }) => ({ proto, src, sport, dport, ttl, len, ...(o2.nmx ? { nmx: o2.nmx } : {}) }))(sentFrame(h, pr, o2, r, len, t)); // len：IP 封包
    return { ...r, rtt: Math.max(0.00002, (r.rtt || 0.05) / 1000), tr };
  };

  // ── 一個掃描階段（ultra_scan） ──
  // begin_sniffer（scan_engine_raw.cc）的 BPF：ARP 看回覆裡的目標 MAC（有的系統把回覆送到廣播位址）；其他的是送給自己的 ICMP，加上掃描用的協定 ——
  // 20 台以內列出每一台的位址（doIndividual）
  const pcapFilter = (kind, hosts, probes) => {
    if (kind === 'arp') { const m = String(hosts[0].srcMac || '').replace(/[^0-9a-f]/gi, '').toUpperCase().padStart(12, '0'); return `arp and arp[18:4] = 0x${m.slice(0, 8)} and arp[22:2] = 0x${m.slice(8, 12)}`; }
    const ind = hosts.length <= 20, tcp = kind === 'syn' || kind === 'ack' || FLAG_SCAN[kind] != null || (kind === 'ping' && probes.some((p) => p.k === 'syn' || p.k === 'ack')), udp = kind === 'udp' || (kind === 'ping' && probes.some((p) => p.k === 'udp'));
    let f = `dst host ${fmtIp(hosts[0].src >>> 0)} and (icmp or icmp6`, first = false;
    if (ind) { f += ' or ('; first = true; }
    for (const [on, nm] of [[tcp, 'tcp'], [udp, 'udp']]) { if (!on) continue; f += !first ? ' or ' : ind ? '(' : ''; f += nm; first = false; }
    if (ind) { if (!first) f += ') and ('; f += hosts.map((h) => `src host ${h.ipS}`).join(' or '); if (!first) f += ')'; f += ')'; }
    return f + ')';
  };
  const runScan = async (kind, hosts, probesOf, onReply, onFinish, extra = {}) => {
    const name = SCAN_NAME[kind], start = now;
    const nprobes = hosts.length ? probesOf(hosts[0]).length : 0;
    // UltraScanInfo::Init：current_scantype、send_rate_meter（每送一個探測記一筆：IP 封包的大小，ARP 是整個乙太網路訊框，connect() 是 0）
    curType = name;
    meter = { p: rateMeter(start), b: rateMeter(start) };
    const sp = spm(name, start);
    // UltraScanInfo 建好之後（Initiating … 已經印了）：raw 的 UDP 掃描先載入 UDP 的內容（init_payloads）
    if (extra.init) extra.init();
    if (o.verbose) out(`Scanning ${hosts.length === 1 ? nameIP(hosts[0]) : `${hosts.length} hosts`} [${nprobes} port${nprobes === 1 ? '' : 's'}${hosts.length > 1 ? '/host' : ''}]`);
    // begin_sniffer：raw 的掃描（connect() 不用）開 pcap，-d 印過濾條件；這一階段過濾條件收到的封包從這裡開始算（pcap_stats 的 ps_recv）
    const pcap = hosts.length && kind !== 'connect' && !(kind === 'ping' && !o.root), rcvd0 = rcvdPk;
    if (o.debugging && pcap) plain(`Packet capture filter (device ${hosts[0].ifname}): ${pcapFilter(kind, hosts, probesOf(hosts[0]))}`);
    const base = nextBase(), sc = { seqmask: Math.floor(Math.random() * 2 ** 32) >>> 0, pseq: new Map() };
    let sends = 0, timedOutHosts = 0;
    const U = {
      kind: kind === 'arp' ? 'arp' : kind === 'ping' ? 'ping' : kind === 'udp' ? 'udp' : kind === 'connect' ? 'connect' : 'tcp',
      hosts, P: extra.P || P, start: now, cost: kind === 'connect' || (kind === 'ping' && !o.root) ? 0.00008 : 0.00003, initialMs: extra.initialMs, gto: extra.gto,
      probes: probesOf,
      send: (h, pr, tryno, t, isPing) => { sends++; return probeOnce(h, pr, tryno, t, base, isPing, sc); },
      reply: (h, pr, resp, t, tryno) => onReply(h, pr, resp, t, tryno),
      rcvd: traceRcvd,
      pingOk: extra.pingOk, pingScore: extra.pingScore,
      pingChanged: (h, pr) => { if (o.debugging > 1) plain(`Changing ping technique for ${h.ipS} to ${specAscii(pr)}`); },
      // printAnyStats：-d3 每一圈印整組（Groupstats），-d4 再印每台還沒完成的主機；接著是現在與整體的送出速率（LOG_PLAIN）
      anyStats: o.debugging > 2 ? (t, x) => {
        plain(`**TIMING STATS** (${(t - T0).toFixed(4)}s): IP, probes active/freshportsleft/retry_stack/outstanding/retranwait/onbench, cwnd/ssthresh/delay, timeout/srtt/rttvar/`);
        plain(`   Groupstats (${x.incomplete}/${x.initial} incomplete): ${x.active}/*/*/*/*/* ${x.cwnd.toFixed(2)}/${Math.trunc(x.ssthresh)}/* ${Math.trunc(x.to.timeout)}/${Math.trunc(x.to.srtt)}/${Math.trunc(x.to.rttvar)}`);
        if (o.debugging > 3) for (const y of x.hosts) plain(`   ${y.h.ipS}: ${y.active}/${y.fresh}/${y.retry}/${y.out}/${y.waiting}/${y.bench} ${y.cwnd.toFixed(2)}/${Math.trunc(y.ssthresh)}/${y.delay} ${y.timeout}/${Math.trunc(y.srtt)}/${Math.trunc(y.rttvar)}`);
        plain(curRates(t));
        plain(allRates(t));
      } : null,
      finish: (h, pending, t) => { if (h.timedOutScan) timedOutHosts++; onFinish(h, pending, t); },
      log: (t, text, isPlain) => (isPlain ? plain(text) : out(text)),
      // keyWasPressed（迴圈的最後）：printStats，-d 再印 log_current_rates（封包的速率不先降到現在，位元組的會：getCurrentByteRate 用預設的 update）
      key: (t) => {
        if (!keyWasPressed(t)) return;
        sp.print(t, U.frac ? U.frac() : 0);
        if (o.debugging) out(curRates(t, false));
      },
      get verbose() { return o.verbose; }, ipStr: (h) => h.ipS, clock: clk,
    };
    const gen = ultraScan(U);
    let res;
    for (;;) {
      const x = gen.next();
      if (x.done) { res = x.value; break; }
      const t = x.value;
      if (U.frac) sp.maybe(t, U.frac);
      if (t > (st().clock || 0)) { const w = await ctx.sleepUntil(t); if (w && w.aborted) throw new Aborted(); }
      if (sends > 1500) { sends = 0; await ctx.yieldUI(); }
    }
    flushStrays(res.end); // 等最後的回應時讀到的
    strays.length = 0;
    now = Math.max(now, res.end);
    const info = kind === 'arp' || kind === 'ping' ? `${hosts.length} total hosts` : `${hosts.length * nprobes} total ports`;
    sp.end(now, `${info}${timedOutHosts ? `, ${timedOutHosts} host${timedOutHosts === 1 ? '' : 's'} timed out` : ''}`);
    if (o.debugging) out(allRates(res.end));
    // ultra_scan 的最後：-d3 再印 pcap_print_stats（LOG_PLAIN）。遊戲沒有別的流量，過濾條件收到的就是這一階段讀到的回應（掃描結束時還沒讀的不算）；核心不會丟
    if (o.debugging > 2 && pcap) plain(`pcap stats: ${rcvdPk - rcvd0} packets received by filter, 0 dropped by kernel.`);
  };

  // ── 主機探索 ──
  // ultrascan_host_pspec_update：要掃連接埠的時候（-sn 以外），主機探索一發現主機開著就先寫一個 <hosthint>。
  // ARP 回應的原因與 MAC 位址在這之前就記下了；IP 層的 ping 與 connect() 是之後才記，所以這時候寫的還是原來的原因（通常是 unknown-response）、也還沒有 MAC
  const markUp = (h, reason, arp) => {
    const was = h.flags;
    if (arp) h.reason = reason;
    h.flags = 'up';
    if (was !== 'up' && !o.noportscan) { X.start('hosthint'); xmlHostInfo(h, 'up', arp, true); X.end(); X.nl(); LG.flush(); }
    h.reason = reason;
  };
  const arpPing = async (batch) => {
    for (const h of batch) h.to.timeout = Math.max(o.minRtt, Math.min(o.initialRtt, 200)) * 1000;
    await runScan('arp', batch, () => [{ k: 'arp' }], (h, pr, r) => {
      if (r.got !== 'arp') return 'final';
      h.mac = r.mac;
      markUp(h, { id: 'arp-response' }, true);
      return 'up';
    }, (h) => { if (h.flags !== 'up') { h.flags = 'down'; h.reason = { id: 'no-response' }; } }, { P: { ...P, initialRtt: Math.max(o.minRtt, Math.min(o.initialRtt, 200)) }, pingOk: (pr, r) => r.got === 'arp', pingScore: (pr) => pingScoreOf(pr, null) });
  };
  const pingGto = newTo(o.initialRtt);
  const massPing = async (batch) => {
    const list = [];
    if (o.root) {
      if (o.pingtype & PG.ICMP_PING) list.push({ k: 'echo' });
      if (o.pingtype & PG.SYN) for (const p of o.ping.syn) list.push({ k: 'syn', port: p });
      if (o.pingtype & PG.ACK) for (const p of o.ping.ack) list.push({ k: 'ack', port: p });
      if (o.pingtype & PG.ICMP_TS) list.push({ k: 'timestamp' });
      if (o.pingtype & PG.UDP) for (const p of o.ping.udp) list.push({ k: 'udp', port: p });
    } else if (o.pingtype & PG.TCP) for (const p of o.ping.syn) list.push({ k: 'connect', port: p, connect: true });
    if (!list.length) { for (const h of batch) { h.flags = 'down'; h.reason = { id: 'no-response' }; } return; }
    await runScan('ping', batch, () => list, (h, pr, r) => {
      const ttl = r.ttl || 0, from = r.from != null && r.from >>> 0 !== h.ip ? r.from >>> 0 : null;
      if (pr.k === 'connect') {
        const e = connectErrno(r);
        if (e === null) return 'unknown';
        if (e === 0) { markUp(h, { id: 'syn-ack' }); return 'up'; }
        const c = CONNECT_RESULT[e];
        if (c.strange) { error(`Strange read error from ${h.ipS} (${c.strange})`); return 'final-nt'; }
        if (e === 'ECONNREFUSED' && o.ignoreRst) return 'final-nt';
        if (c.host === 'up') { markUp(h, { id: c.reason }); return 'up'; }
        h.flags = 'down'; h.reason = { id: c.reason }; return 'down';
      }
      if (r.got === 'echo') { markUp(h, { id: 'echo-reply', ttl }); return 'up'; }
      if (r.got === 'tsreply') { markUp(h, { id: 'timestamp-reply', ttl }); return 'up'; }
      if (r.got === 'synack') { markUp(h, { id: 'syn-ack', ttl }); return 'up'; }
      if (r.got === 'rst') { if (o.ignoreRst) return 'final'; markUp(h, { id: 'reset', ttl }); return 'up'; }
      if (r.got === 'udp') { markUp(h, { id: 'udp-response', ttl }); return 'up'; }
      if (r.got === 'unreach') { if ((r.code === 2 || r.code === 3) && from == null) { markUp(h, { id: UNREACH_REASON[r.code], ttl }); return 'up'; } return 'unknown'; }
      if (r.got === 'timex') { h.flags = 'down'; h.reason = { id: 'time-exceeded', ttl, from }; return 'down-nt'; }
      return 'unknown';
    }, (h) => { if (h.flags !== 'up' && h.flags !== 'down') { h.flags = 'down'; h.reason = { id: 'no-response' }; } }, {
      gto: pingGto, init: o.root && list.some((x) => x.k === 'udp') ? readProbes : null,
      pingOk: (pr, r) => !!r && !r.eperm && (pr.k !== 'connect' || connectErrno(r) !== null), pingScore: (pr) => pingScoreOf(pr, null),
    });
  };
  // ── 反查（nmap_dns.cc）：nmap 自己的 DNS 用戶端 ──
  // 第一次用到的時候讀 /etc/resolv.conf（或 --dns-servers；add_dns_server 是 push_front，所以最後一台排第一個）與 /etc/hosts（放進快取，不問 DNS）
  let dnsSt = null, dnsId = Math.floor(Math.random() * 65536);
  const dnsInit = () => {
    if (dnsSt) return dnsSt;
    const servs = [], cache = new Map();
    if (!o.systemDns) {
      const add = (list) => {
        for (const hn of list.split(/[ ,]+/).filter(Boolean)) {
          let ip = parseIp(hn);
          if (ip == null && !hn.includes(':')) { const r = withClock(st(), now, () => ctx.resolve(hn)); const a = (r.addrs || []).find((x) => x.v === 4); ip = a ? a.n : null; }
          if (ip == null || servs.some((s) => s.ip === ip >>> 0)) continue; // IPv6 的伺服器：見 docs/limits.md
          servs.unshift({ ip: ip >>> 0, name: hn });
          if (o.debugging) out(`mass_rdns: Using DNS server ${hn}`);
        }
      };
      if (o.dnsServers != null) add(o.dnsServers);
      else {
        const f = ctx.readFile('/etc/resolv.conf');
        if (f.errno) err(`mass_dns: warning: Unable to open /etc/resolv.conf. Try using --system-dns or specify valid servers with --dns-servers: ${String(f.errno).replace(/ \(\d+\)$/, '')}`);
        else for (const raw of f.text.split('\n')) { const m = raw.replace(/[#\r].*$/, '').replace(/^[ \t]+/, '').match(/^nameserver\s*(\S{1,46})/); if (m) add(m[1]); }
      }
      if (!servs.length) error('mass_dns: warning: Unable to determine any DNS servers. Reverse DNS is disabled. Try using --system-dns or specify valid servers with --dns-servers');
      const hf = ctx.readFile('/etc/hosts');
      if (!hf.errno) for (const raw of hf.text.split('\n')) { const m = raw.replace(/#.*$/, '').match(/^\s*(\S{1,45})\s+(\S{1,255})/); const ip = m && parseIp(m[1]); if (ip != null && !cache.has(ip >>> 0)) cache.set(ip >>> 0, m[2]); }
    }
    return (dnsSt = { servs, cache });
  };
  // nsock：事件編號是 (序號 << 3) | 種類（CONNECT 0、READ 2、WRITE 3），一個 pool 從 1 起算；IOD 也從 1 起算
  // 每台伺服器：一次一個寫入、線上最多 capacity 個（10 起，答一個加 2，逾時乘 0.9，換伺服器再乘 0.7）；逾時照 read_timeouts（一台 4、4、5 秒；兩台 2.5、4；三台以上 2.5、3）
  // NXDOMAIN、有 PTR：結束；SERVFAIL：當作逾時馬上重送；沒有答案（NOERROR）與 REFUSED：nmap 處理不了，等逾時；連接埠不通（ICMP）：nsock 讀到錯誤，也等逾時
  const massRdns = async (ask, D) => {
    const SRV = D.servs, TO = SRV.length === 1 ? [4, 4, 5] : SRV.length === 2 ? [2.5, 4] : [2.5, 3], CB = 'nsock_trace_handler_callback';
    // nmap_adjust_loglevel(o.packetTrace())：建立 nsock pool 的時候與每一圈（「Because this can change with runtime interaction」）
    let trace = o.packetTrace || o.debugging >= 2;
    const start = now, lines = [];
    const stat = { ok: 0, nx: 0, dr: 0, sf: 0, tr: 0 };
    let serial = 1, t = now, total = ask.length, closed = false;
    const ev = (type) => (serial++ << 3) | type;
    const L = (fn, msg) => { if (trace) lines.push([t, `NSOCK INFO [${(Math.floor((t - T0) * 1000 + 1e-6) / 1000).toFixed(4)}s] ${fn}(): ${msg}`, err]); };
    const O = (text) => lines.push([t, text, out]);
    const clamp = (sv) => { sv.cap = Math.min(200, Math.max(10, sv.cap)); if (o.debugging >= 4) O(`CAPACITY <${sv.name}> = ${sv.cap}`); };
    const summary = () => { const tp = stat.ok + stat.nx + stat.dr; if (o.debugging && tp % 50 === 0) O(`mass_rdns: ${(t - start).toFixed(2)}s ${tp}/${ask.length} [#: ${SRV.length}, OK: ${stat.ok}, NX: ${stat.nx}, DR: ${stat.dr}, SF: ${stat.sf}, TR: ${stat.tr}]`); };
    const S = SRV.map((s, k) => ({ ...s, iod: k + 1, adr: `${fmtIp(s.ip)}:53`, cap: 10, wire: 0, busy: null, toProc: [], inProc: [], conn: false }));
    for (const sv of S) {
      L('nsock_iod_new2', `nsock_iod_new (IOD #${sv.iod})`);
      sv.cE = ev(0); L('nsock_connect_udp', `UDP connection requested to ${sv.adr} (IOD #${sv.iod}) EID ${sv.cE}`);
      sv.rE = ev(2); L('nsock_read', `Read request from IOD #${sv.iod} [${sv.adr}] (timeout: -1ms) EID ${sv.rE}`);
    }
    const name = `Parallel DNS resolution of ${ask.length} host${ask.length === 1 ? '' : 's'}.`;
    if (o.verbose) { O(`Initiating ${name} at ${hm(start)}`); lines.push([t, null, () => taskXml('taskbegin', name, start)]); }
    const reqs = ask.map((h) => ({ h, tries: 0, tried: 0 }));
    const close = () => { closed = true; for (const sv of S) { L('nsock_iod_delete', `nsock_iod_delete (IOD #${sv.iod})`); L('nevent_delete', `nevent_delete on event #${sv.rE} (type READ)`); } };
    const doWrites = () => {
      for (const sv of S) {
        if (sv.busy || sv.wire >= sv.cap) continue;
        let q = sv.toProc.shift();
        if (!q && reqs.length) { q = reqs.shift(); q.first = q.cur = sv; }
        if (!q) continue;
        if (o.debugging >= 4) O(`mass_rdns: TRANSMITTING for <${q.h.ipS}> (server <${sv.name}>)`);
        stat.tr++;
        q.id = dnsId; dnsId = (dnsId + 1) & 0xffff;
        sv.wire++; q.timeoutAt = t + TO[q.tries]; q.tries++; q.arr = null;
        const e = ev(3);
        L('nsock_write', `Write request for ${dnsQueryLen(q.h.ip)} bytes to IOD #${sv.iod} EID ${e} [${sv.adr}]`);
        sv.busy = { q, e, done: t + 0.00002 };
      }
    };
    // deal_with_timedout_reads 一開始先看要不要印進度（做完的：OK、NX、丟掉的）
    const keyAt = () => { if (keyWasPressed(t, O)) { const te = t; statsLine(name, start, t, (stat.ok + stat.nx + stat.dr) / ask.length, O, (a) => lines.push([te, null, () => { X.empty('taskprogress', a); X.nl(); }])); } };
    // deal_with_timedout_reads
    const expire = () => {
      for (const sv of S) {
        for (const q of [...sv.inProc]) {
          if (q.timeoutAt > t + 1e-9) continue;
          sv.cap = Math.trunc(sv.cap * 0.9); clamp(sv);
          sv.inProc.splice(sv.inProc.indexOf(q), 1); sv.wire--; q.arr = null;
          if (TO[q.tries] != null) { sv.toProc.push(q); continue; }
          sv.cap = Math.trunc(sv.cap * 0.7); clamp(sv);
          q.cur = S[(S.indexOf(sv) + 1) % S.length]; q.tries = 0; q.tried++;
          if (q.cur === q.first || q.tried === 3) {
            if (o.debugging >= 4) O(`mass_rdns: *DR*OPPING <${q.h.ipS}>`);
            summary(); stat.dr++; total--;
          } else q.cur.toProc.push(q);
        }
      }
    };
    // process_result 之後：還有要寫的就寫；全部做完了就關掉 socket（之後才印 Completed）
    const after = () => { doWrites(); if (total === 0) close(); };
    const onRead = (sv, q) => {
      const r = q.r;
      if (r.refused) {
        L(CB, `Callback: READ ERROR [Connection refused (111)] for EID ${sv.rE} [${sv.adr}]`);
        if (total >= 1) { sv.rE = ev(2); L('nsock_read', `Read request from IOD #${sv.iod} [${sv.adr}] (timeout: -1ms) EID ${sv.rE}`); }
        if (o.debugging) O('mass_dns: warning: got a READ:ERROR in read_evt_handler()');
        q.arr = null;
        return;
      }
      const b = dnsPayload({ dns: r.q || { name: ptrQ(q.h.ip), qtype: 'PTR', ans: null, ns: null, rcode: r.rcode, aa: false }, reply: true, sport: 53, dport: 0 });
      b[0] = q.id >> 8; b[1] = q.id & 255;
      L(CB, `Callback: READ SUCCESS for EID ${sv.rE} [${sv.adr}] (${b.length} bytes)${b.length < 80 ? ': ' + b.map((x) => (x >= 0x20 && x < 0x7f ? String.fromCharCode(x) : '.')).join('') : ''}`);
      if (total >= 1) { sv.rE = ev(2); L('nsock_read', `Read request from IOD #${sv.iod} [${sv.adr}] (timeout: -1ms) EID ${sv.rE}`); }
      const fin = () => { sv.cap += 2; clamp(sv); sv.inProc.splice(sv.inProc.indexOf(q), 1); sv.wire--; total--; };
      if (r.rcode === 3) { fin(); after(); if (o.debugging >= 4) O(`mass_rdns: NXDOMAIN <id = ${q.id}>`); summary(); stat.nx++; }
      else if (r.rcode === 2) { q.timeoutAt = t; keyAt(); expire(); after(); if (o.debugging >= 4) O(`mass_rdns: SERVFAIL <id = ${q.id}>`); stat.sf++; }
      else if (r.name) { fin(); q.h.rdns = r.name; D.cache.set(q.h.ip >>> 0, r.name); after(); if (o.debugging >= 4) O(`mass_rdns: OK MATCHED <${q.h.ipS}> to <${r.name}>`); summary(); stat.ok++; }
      else { q.arr = null; if (o.debugging >= 4) O('mass_rdns: Unable to process the response'); }
    };
    const onWrite = (sv) => {
      const { q, e } = sv.busy;
      sv.busy = null;
      L(CB, `Callback: WRITE SUCCESS for EID ${e} [${sv.adr}]`);
      // 這一刻真的送出去：問那台伺服器（擷取裡看得到這個查詢與它的回應）
      q.r = withClock(st(), t, () => ctx.rdns(q.h.ip, sv.ip));
      if (!q.r.fail) q.arr = t + Math.max(0.0001, (q.r.ms || 1) / 1000);
      sv.inProc.unshift(q);
      doWrites();
    };
    // 每一圈的 nmap_adjust_loglevel 在 do_possible_writes 之後、nsock_loop 之前：這一圈讀鍵（adjAt）之後送的查詢還是舊的等級，之後的事件才是新的
    let adjAt = null;
    const adjust = () => { trace = o.packetTrace || o.debugging >= 2; adjAt = null; };
    // nmap_mass_rdns_core 的每一圈：deal_with_timedout_reads（先看要不要印進度），nsock_loop 跑滿它回傳的時間才回來 ——
    // 遊戲照事件走（逾時就在那一刻處理），進度只照那幾個時刻看
    let iterAt = null;
    const iterate = () => {
      keyAt();
      adjAt = t;
      let mt = 500;
      for (const sv of S) for (const q of sv.inProc) { const tp = Math.trunc((q.timeoutAt - t) * 1000 + 1e-6); if (tp > 0 && tp < mt) mt = tp; }
      iterAt = t + mt / 1000;
    };
    // 印出到 tt 為止的行（照時間），等到那一刻：之後才讀鍵、問 DNS
    const sync = async (tt) => {
      while (lines.length && lines[0][0] <= tt + 1e-9) {
        const [lt, text, f] = lines.shift();
        if (lt > (st().clock || 0)) { const w = await ctx.sleepUntil(lt); if (w && w.aborted) throw new Aborted(); }
        f(text);
      }
      if (tt > (st().clock || 0)) { const w = await ctx.sleepUntil(tt); if (w && w.aborted) throw new Aborted(); }
    };
    while (total > 0 && !closed) {
      if (iterAt == null) iterate();
      expire();
      doWrites();
      if (adjAt != null) adjust();
      if (total <= 0) break;
      let tn = Infinity;
      for (const sv of S) { if (sv.busy) tn = Math.min(tn, sv.busy.done); for (const q of sv.inProc) tn = Math.min(tn, q.arr ?? Infinity, q.timeoutAt); }
      if (!isFinite(tn)) break;
      while (iterAt <= tn + 1e-9) { t = Math.max(t, iterAt); await sync(t); iterate(); }
      t = Math.max(t, tn);
      await sync(t);
      if (adjAt != null && t > adjAt + 1e-9) adjust();
      for (const sv of S) {
        if (!sv.conn) { sv.conn = true; L(CB, `Callback: CONNECT SUCCESS for EID ${sv.cE} [${sv.adr}]`); }
        const q = sv.inProc.filter((x) => x.arr != null && x.arr <= t + 1e-9).sort((x, y) => x.arr - y.arr)[0];
        if (q) onRead(sv, q);
        if (closed) break;
        if (sv.busy && sv.busy.done <= t + 1e-9) onWrite(sv);
      }
    }
    if (o.verbose) { O(`Completed ${name} at ${hm(t)}, ${(t - start).toFixed(2)}s elapsed`); const te = t; lines.push([t, null, () => taskXml('taskend', name, te)]); }
    if (!closed) close();
    if (o.debugging || o.verbose >= 3) O(`DNS resolution of ${ask.length} IPs took ${(t - start).toFixed(2)}s. Mode: Async [#: ${SRV.length}, OK: ${stat.ok}, NX: ${stat.nx}, DR: ${stat.dr}, SF: ${stat.sf}, TR: ${stat.tr}, CN: 0]`);
    for (const [tt, text, f] of lines) {
      if (tt > (st().clock || 0)) { const w = await ctx.sleepUntil(tt); if (w && w.aborted) throw new Aborted(); }
      f(text);
    }
    now = Math.max(now, t);
  };
  // --system-dns：一個一個用 getnameinfo 問（glibc 的解析器：一台伺服器沒回應的話 5 秒、試兩次）
  const systemRdns = async (want, batch = want) => {
    if (!want.length) return;
    const name = `System DNS resolution of ${want.length} host${want.length === 1 ? '' : 's'}.`, start = now;
    if (o.verbose) { out(`Initiating ${name} at ${hm(start)}`); taskXml('taskbegin', name, start); }
    let ok = 0;
    const asked = new Set(want);
    for (const [i, h] of batch.entries()) {
      // nmap_system_rdns_core：每一個之前 keyWasPressed（tty 開著就先等到這一刻，才知道之前按了什麼）
      if (tty || statsDue(now)) {
        if (now > (st().clock || 0)) { const w = await ctx.sleepUntil(now); if (w && w.aborted) throw new Aborted(); }
        if (keyWasPressed(now)) statsLine(name, start, now, i / want.length, out, (a) => { X.empty('taskprogress', a); X.nl(); });
      }
      if (!asked.has(h)) continue;
      const r = withClock(st(), now, () => ctx.sysRdns(h.ip));
      now += r.fail === 'dead' ? r.wait || 10 : Math.max(0.0001, (r.ms || 1) / 1000);
      if (r.name) { h.rdns = r.name; ok++; }
    }
    if (now > (st().clock || 0)) { const w = await ctx.sleepUntil(now); if (w && w.aborted) throw new Aborted(); }
    if (o.verbose) { out(`Completed ${name} at ${hm(now)}, ${(now - start).toFixed(2)}s elapsed`); taskXml('taskend', name, now); }
    if (o.debugging || o.verbose >= 3) out(`DNS resolution of ${want.length} IPs took ${(now - start).toFixed(2)}s. Mode: System [OK: ${ok}, ??: ${want.length - ok}]`);
  };
  const rdnsBatch = async (batch) => {
    if (o.noresolve) return;
    const D = dnsInit();
    const want = batch.filter((h) => h.flags === 'up' || o.alwaysResolve || o.listscan);
    if (o.systemDns) return systemRdns(want, batch);
    const ask = [];
    for (const h of want) { if (D.cache.has(h.ip >>> 0)) h.rdns = D.cache.get(h.ip >>> 0); else ask.push(h); }
    if (!ask.length) return;
    // 有要問的、卻沒有伺服器：nmap 照樣算進統計（-d 的那一行），然後就不做了
    if (!D.servs.length) { if (o.debugging || o.verbose >= 3) out(`DNS resolution of ${ask.length} IPs took 0.00s. Mode: Async [#: 0, OK: 0, NX: 0, DR: 0, SF: 0, TR: 0, CN: 0]`); return; }
    await massRdns(ask, D);
  };
  /** refresh_hostbatch：一批（最多 ping_group_sz 個、要能放在同一組）一起做主機探索 */
  let deferred = [], pending = null;
  const batchQueue = [];
  const refreshBatch = async () => {
    const batch = [];
    const und = deferred; deferred = [];
    const take = (h) => { if (batch.length && !sameGroup(batch[0], h)) { deferred.push(h); return deferred.length < 64; } batch.push(h); return true; };
    for (const h of und) if (batch.length < o.pingGroup) take(h); else deferred.push(h);
    while (batch.length < o.pingGroup) {
      const a = nextAddr();
      if (!a) break;
      anyTarget = true;
      const h = { ...a };
      if (!setup(h)) continue;
      if (!take(h)) break;
    }
    if (!batch.length) return null;
    if (o.randomizeHosts) shortfry(batch);
    const b0 = batch[0];
    let arpDone = false;
    if (o.root && RawScan(o) && b0.eth && !b0.loop && b0.direct && o.sendpref !== 'ip' && o.implicitArp) { await arpPing(batch); arpDone = true; used.add('nmap-mac-prefixes'); }
    if ((o.pingtype === PG.NONE && !arpDone) || b0.loop) {
      for (const h of batch) if (h.flags !== 'down') { h.flags = 'up'; h.to = newTo(o.initialRtt); h.reason = { id: o.pingtype === PG.NONE && !arpDone ? 'user-set' : 'localhost-response' }; }
    } else if (!arpDone) await massPing(batch);
    await rdnsBatch(batch);
    return batch;
  };
  const nexthost = async () => {
    if (pending) { const h = pending; pending = null; return h; }
    if (!batchQueue.length) { const b = await refreshBatch(); if (!b) return null; batchQueue.push(...b); }
    return batchQueue.shift();
  };

  // ── 輸出（output.cc） ──
  // MAC 位址與廠商（第一次要印出來的時候讀 nmap-mac-prefixes，算一點時間；主機探索時的 hosthint 不算）
  const macOf = (h, hint) => {
    if (!h.mac || h.loop) return null;
    const m = h.mac.toUpperCase().replace(/[^0-9A-F]/g, '');
    used.add('nmap-mac-prefixes');
    if (!macRead && !hint) { macRead = true; now += 0.008; }
    return { text: m.match(/../g).join(':'), vendor: MAC_VENDOR.get(m.slice(0, 6)) || null };
  };
  const hostName = (h) => h.rdns || '';
  // write_xml_initial_hostinfo：<status>、<address>（有 MAC 的話再一個）、<hostnames>（有名字或主機開著）
  const xmlHostInfo = (h, status, withMac = true, hint = false) => {
    const r = h.reason;
    X.open('status'); X.attr('state', status); X.attr('reason', r ? r.id : 'unknown-response'); X.attr('reason_ttl', (r && r.ttl) || 0); X.closeEmpty(); X.nl();
    X.empty('address', [['addr', h.ipS], ['addrtype', 'ipv4']]); X.nl();
    const mac = withMac ? macOf(h, hint) : null;
    if (mac) { X.open('address'); X.attr('addr', mac.text); X.attr('addrtype', 'mac'); if (mac.vendor) X.attr('vendor', mac.vendor); X.closeEmpty(); X.nl(); }
    if (h.typed || hostName(h) || status === 'up') {
      X.start('hostnames'); X.nl();
      if (h.typed) { X.empty('hostname', [['name', h.typed], ['type', 'user']]); X.nl(); }
      if (hostName(h)) { X.empty('hostname', [['name', hostName(h)], ['type', 'PTR']]); X.nl(); }
      X.end(); X.nl();
    }
    LG.flush();
  };
  // write_host_header 與 write_host_status
  const hostHeader = (h) => {
    const up = h.flags === 'up';
    if (up || o.listscan) plain(`Nmap scan report for ${nameIP(h)}`);
    else if (h.flags === 'down' && (o.verbose || o.alwaysResolve)) plain(`Nmap scan report for ${nameIP(h)} [host down${o.reason ? `, received ${h.reason ? h.reason.id : 'no-response'}` : ''}]`);
    if (o.listscan) { mach(`Host: ${h.ipS} (${hostName(h)})\tStatus: Unknown\n`); xmlHostInfo(h, 'unknown'); }
    else {
      xmlHostInfo(h, up ? 'up' : 'down');
      if (up) {
        const lat = h.to && h.to.srtt !== -1 ? ` (${sigDigits(h.to.srtt / 1e6, 2)}s latency)` : '';
        plain(`Host is up${o.reason ? `, received ${h.reason ? h.reason.id : 'unknown-response'}` : ''}${o.reason && h.reason && h.reason.ttl ? ` ttl ${h.reason.ttl}` : ''}${lat}.`);
        mach(`Host: ${h.ipS} (${hostName(h)})\tStatus: Up\n`);
      } else if (h.flags === 'down') mach(`Host: ${h.ipS} (${hostName(h)})\tStatus: Down\n`);
    }
    if (h.typed && h.others && h.others.length) plain(`Other addresses for ${h.typed} (not scanned): ${h.others.join(' ')}`);
    if (h.typed && h.rdns && h.rdns !== h.typed) plain(`rDNS record for ${h.ipS}: ${h.rdns}`);
  };
  const macInfo = (h) => { const m = macOf(h); if (m) plain(`MAC Address: ${m.text} (${m.vendor || 'Unknown'})`); };
  // printtimes：-d 的「Final times for host」（只在螢幕上）與 XML 的 <times>
  const printTimes = (h) => {
    const to = h.to;
    if (!to || (to.srtt === -1 && to.rttvar === -1)) return;
    const [a, b, c] = [to.srtt, to.rttvar, to.timeout].map(Math.trunc);
    if (o.debugging) out(`Final times for host: srtt: ${a} rttvar: ${b}  to: ${c}`);
    X.empty('times', [['srtt', a], ['rttvar', b], ['to', c]]); X.nl();
  };
  const portOutput = (h) => {
    const all = [...h.ports.values()];
    if (o.noportscan || !all.length) return;
    X.start('ports');
    mach(`Host: ${h.ipS} (${hostName(h)})`);
    if ((o.verbose > 1 || o.debugging) && h.t0 != null) plain(`Scanned at ${ctx.strftime('%Y-%m-%d %H:%M:%S %Z', ctx.msAt(h.t0))} for ${Math.trunc(ctx.msAt(h.t1) / 1000) - Math.trunc(ctx.msAt(h.t0) / 1000)}s`);
    const count = {};
    for (const p of all) count[p.state] = (count[p.state] || 0) + 1;
    const max = 25 * ((o.verbose + 1) + 20 * o.debugging);
    const ignored = (s) => {
      if (s === 'open') return false;
      if (s === 'open|filtered' && (o.verbose > 2 || o.debugging > 2)) return false;
      if (o.debugging > 2) return false;
      if (o.openOnly && s !== 'open|filtered' && s !== 'unfiltered' && count[s] > 0) return true;
      return count[s] > max;
    };
    const states = Object.keys(count).filter(ignored).sort((a, b) => count[b] - count[a] || ST[a] - ST[b]);
    const shown = all.filter((p) => !states.includes(p.state));
    let line = '';
    states.forEach((s, si) => {
      X.open('extraports'); X.attr('state', s); X.attr('count', count[s]); X.closeStart(); X.nl();
      if (si === 0) {
        if (!shown.length) {
          plain(`All ${all.length} scanned ports on ${nameIP(h)} are in ignored states.`);
          // -oG 只寫得下一種被略過的狀態
          mach('\tPorts: ');
          if (states.length === 1) mach(`\tIgnored State: ${s} (${count[s]})`);
        }
        line += 'Not shown: ';
      } else line += ', ';
      // 每一種（原因、協定）一段，多的在前；一樣多的時候後面建的在前（portreasons.cc 的合併排序）
      const groups = [];
      for (const p of all.filter((x) => x.state === s).sort((a, b) => a.port - b.port)) {
        const rid = p.reason ? p.reason.id : 'no-response';
        let g = groups.find((x) => x.rid === rid && x.proto === p.proto);
        if (!g) groups.push((g = { rid, proto: p.proto, n: 0, ports: [] }));
        g.n++; g.ports.push(p.port);
      }
      const sorted = groups.map((g, i) => ({ ...g, i })).sort((a, b) => b.n - a.n || b.i - a.i);
      sorted.forEach((g, gi) => {
        X.open('extrareasons'); X.attr('reason', g.rid); X.attr('count', g.n); X.attr('proto', g.proto); X.raw(` ports="${rangeList(g.ports)}"`); X.closeEmpty(); X.nl();
        line += `${gi ? ', ' : ''}${g.n} ${s} ${g.proto} port${count[s] === 1 ? '' : 's'} (${g.rid})`;
      });
      X.end(); X.nl();
    });
    plain(line);
    if (!shown.length) { X.end(); X.nl(); LG.flush(); return; }
    used.add('nmap-services');
    // PORT STATE SERVICE [REASON] [VERSION]
    const rows = [['PORT', 'STATE', 'SERVICE', ...(o.reason ? ['REASON'] : []), ...(o.servicescan ? ['VERSION'] : [])]];
    const order = { tcp: 0, udp: 1, sctp: 2 };
    const fps = [];
    mach('\tPorts: ');
    shown.sort((a, b) => order[a.proto] - order[b.proto] || a.port - b.port).forEach((p, i) => {
      const sd = sdOf(p);
      // 認不出來、卻有回應的服務：指紋留著印在表格後面（最多 9 個）
      if (sd.fp && fps.length <= 8) fps.push(sd.fp);
      const name = serviceName(sd, p.state === 'open', o.servicescan, null), ver = fullVersion(sd);
      rows.push([`${p.port}/${p.proto}`, p.state, name, ...(o.reason ? [reasonStr(p.reason)] : []), ...(o.servicescan ? [ver] : [])]);
      // -oG：服務名稱與版本裡的 / 換成 |；沒有名稱（nmap-services 裡沒有、也沒偵測到）的是空的
      const has = !!(sd.name || sd.fp || sd.tunnel !== 'none');
      mach(`${i ? ', ' : ''}${p.port}/${p.state}/${p.proto}//${has ? name.replace(/\//g, '|') : ''}//${ver.replace(/\//g, '|')}/`);
      X.open('port'); X.attr('protocol', p.proto); X.attr('portid', p.port); X.closeStart();
      X.open('state'); X.attr('state', p.state); X.attr('reason', p.reason ? p.reason.id : 'no-response'); X.attr('reason_ttl', (p.reason && p.reason.ttl) || 0);
      if (p.reason && p.reason.from != null) X.attr('reason_ip', ipStr(p.reason.from));
      X.closeEmpty();
      if (has) xmlService(sd);
      // 這個埠的腳本結果（-sC / --script 才印；-sV 的 version 腳本只拿來補版本）
      if (o.script) for (const r of p.scripts || []) { xmlScript(r); const l = scriptLines(r); if (l != null) rows.push({ full: l }); }
      X.end(); X.nl();
    });
    if (states.length === 1 && count[states[0]] > 0) mach(`\tIgnored State: ${states[0]} (${count[states[0]]})`);
    X.end(); X.nl();
    if (o.defeatRst && TCPScan(o) && count.filtered > 0) plain('Some closed ports may be reported as filtered due to --defeat-rst-ratelimit');
    LG.lw(LOG_PLAIN, printableTable(rows));
    if (fps.length) {
      const n = fps.length;
      plain(`${n} service${n > 1 ? 's' : ''} unrecognized despite returning data. If you know the service/version, please submit the following fingerprint${n > 1 ? 's' : ''} at https://nmap.org/cgi-bin/submit.cgi?new-service :`);
      for (const f of fps) { if (n > 1) plain('==============NEXT SERVICE FINGERPRINT (SUBMIT INDIVIDUALLY)=============='); plain(f); }
    }
    LG.flush();
  };
  // printserviceinfooutput：開著的埠偵測到的主機名稱、作業系統、設備、CPE
  const svcInfoOut = (h) => {
    if (!o.servicescan) return;
    const order = { tcp: 0, udp: 1, sctp: 2 };
    const sds = [...h.ports.values()].filter((p) => p.state === 'open').sort((a, b) => order[a.proto] - order[b.proto] || a.port - b.port).map(sdOf);
    const line = serviceInfo(sds, hostName(h));
    if (line) plain(line);
  };

  // ── 連接埠掃描 ──
  const setPort = (h, proto, port, state, reason, noRespOpen) => {
    const k = proto + '/' + port, c = h.ports.get(k);
    if (!c) { h.ports.set(k, { proto, port, state, reason }); return; }
    let ns = c.state;
    switch (c.state) {
      case 'open': if (state !== 'open' && noRespOpen) ns = state; break;
      case 'closed': if (state !== 'closed' && !noRespOpen && state !== 'filtered') ns = state; break;
      case 'filtered': if (state !== 'filtered' && (!noRespOpen || state !== 'open')) ns = state; break;
      case 'unfiltered': if (state === 'open' || state === 'closed') ns = state; break;
      case 'open|filtered': ns = state; break;
    }
    c.state = ns; c.reason = reason;
  };
  // AllProbes::service_scan_init：第一次用到才讀 nmap-service-probes、編譯所有的規則（-sV；raw 的 UDP 掃描的 init_payloads 也是從這裡拿 UDP 的內容）
  let probesRead = false;
  const readProbes = () => { if (probesRead) return; probesRead = true; used.add('nmap-service-probes'); now += 0.09 + Math.random() * 0.03; };
  // pingprobe_score（scan_engine.cc）：拿哪一種有回應的探測當計時用的 ping —— 不是 SYN 打到開著的埠的 TCP 最好，再來是 ICMP 的查詢、ARP、SYN 打到開著的埠、
  // UDP（同一個埠的內容越多越不確定是哪一個回的）與 ICMP 錯誤、connect()。r 是 null：主機探索（埠的狀態當作 PORT_UNKNOWN）
  const pingScoreOf = (pr, r) => {
    const unk = !r, st2 = unk ? 'unknown' : r.got === 'unreach' || r.got === 'timex' ? 'filtered' : r.got === 'synack' ? 'open' : 'closed';
    switch (pr.k) {
      case 'syn': case 'ack': case 'fin': case 'null': case 'xmas': return st2 === 'filtered' ? 20 : pr.k === 'syn' && (st2 === 'open' || st2 === 'unknown') ? 30 : [25, 113, 135, 139, 445].includes(pr.port) ? 50 : 60;
      case 'udp': { const n = 20 - udpPayloads(pr.port).length; return n === 19 ? 20 : n; }
      case 'echo': case 'timestamp': return 50;
      case 'arp': return 40;
      case 'connect': return 10;
      default: return 0;
    }
  };
  // probespec2ascii（-d2 的 Changing ping technique）
  const specAscii = (pr) => (TCP_FL[pr.k] != null ? `tcp to port ${pr.port}; flags: ${flagStr(TCP_FL[pr.k])}` : pr.k === 'udp' ? `udp to port ${pr.port}` : pr.k === 'echo' ? 'icmp type 8 code 0'
    : pr.k === 'timestamp' ? 'icmp type 13 code 0' : pr.k === 'arp' ? 'ARP' : `connect to port ${pr.port}`);
  const portScan = async (kind, group) => {
    const list = kind === 'udp' ? ports.udp : ports.tcp;
    if (!list.length) return;
    const probes = list.map((p) => ({ k: kind, port: p, connect: kind === 'connect' }));
    const proto = kind === 'udp' ? 'udp' : 'tcp', noRespOpen = kind === 'udp' || FLAG_SCAN[kind] != null;
    const deflt = kind === 'udp' ? (o.defeatIcmp ? 'closed|filtered' : 'open|filtered') : FLAG_SCAN[kind] != null ? 'open|filtered' : 'filtered';
    await runScan(kind, group, () => probes, (h, pr, r, t) => {
      const ttl = kind === 'connect' ? 0 : r.ttl || 0, from = r.from != null && r.from >>> 0 !== h.ip ? r.from >>> 0 : null;
      let state, reason;
      if (kind === 'connect') {
        const e = connectErrno(r);
        if (e === null) return 'unknown';
        if (e === 0) { state = 'open'; reason = { id: 'syn-ack' }; } else {
          const c = CONNECT_RESULT[e];
          // 探測直接丟掉（destroyOutstandingProbe）：不重送，埠沒有更新，報告裡是預設的狀態
          if (c.strange) { error(`Strange read error from ${h.ipS} (${c.strange})`); if (!h.ports.has(proto + '/' + pr.port)) h.ports.set(proto + '/' + pr.port, { proto, port: pr.port, state: deflt, reason: { id: 'no-response' } }); return 'final-nt'; }
          state = c.state; reason = { id: c.reason };
        }
      } else if (r.got === 'synack') { if (kind !== 'syn') return 'final'; state = 'open'; reason = { id: 'syn-ack', ttl }; }
      else if (r.got === 'rst') { state = kind === 'ack' ? 'unfiltered' : 'closed'; reason = { id: 'reset', ttl }; }
      else if (r.got === 'udp') {
        state = 'open'; reason = { id: 'udp-response', ttl };
        // EarlySvcResponse：回應的內容留給服務偵測（-sV 先拿它比對 nmap-service-probes）
        if (r.data) (h.early ||= new Map()).set(pr.port, r.data);
      }
      else if (r.got === 'unreach') {
        const c = r.code;
        if (c === 3 && kind === 'udp' && from == null) state = 'closed';
        else if (UNREACH_REASON[c]) state = 'filtered';
        else { error(`Unexpected ICMP type/code 3/${c} unreachable packet:`); return 'unknown'; }
        reason = { id: UNREACH_REASON[c] || 'dest-unreach', ttl, ...(from != null ? { from } : {}) };
      } else if (r.got === 'timex') { state = 'filtered'; reason = { id: 'time-exceeded', ttl, ...(from != null ? { from } : {}) }; }
      else return 'unknown';
      setPort(h, proto, pr.port, state, reason, noRespOpen);
      if (state === 'open' && (o.verbose || o.debugging > 1)) out(`Discovered open port ${pr.port}/${proto} on ${h.ipS}`);
      else if (o.debugging > 1) out(`Discovered ${state} port ${pr.port}/${proto} on ${h.ipS}`);
      return 'final';
    }, (h, pend, t) => {
      for (const pr of pend) if (!h.ports.has(proto + '/' + pr.port)) h.ports.set(proto + '/' + pr.port, { proto, port: pr.port, state: deflt, reason: { id: 'no-response' } });
    }, {
      init: kind === 'udp' ? readProbes : null,
      pingOk: (pr, r) => !!r && !r.eperm,
      pingScore: (pr, r) => pingScoreOf(pr, r),
    });
  };

  // ── 服務偵測（service_scan.cc）──
  // nmap-services 的名稱（沒有是 null）；getServiceDeductions：沒有偵測結果的埠就用它（信心 3）
  const tableName = (port, proto) => { const n = svcName(proto, port); return n === 'unknown' ? null : n; };
  const sdOf = (p) => p.sd || { name: tableName(p.port, p.proto), conf: 3, method: 'table', tunnel: 'none', product: null, version: null, extrainfo: null, hostname: null, ostype: null, devicetype: null, cpe: [], fp: null };
  // print_xml_service
  const xmlService = (sd) => {
    X.open('service'); X.attr('name', sd.name || 'unknown');
    for (const k of ['product', 'version', 'extrainfo', 'hostname', 'ostype', 'devicetype']) if (sd[k]) X.attr(k, sd[k]);
    if (sd.fp) X.attr('servicefp', fpForXml(sd.fp));
    if (sd.tunnel === 'ssl') X.attr('tunnel', 'ssl');
    X.attr('method', sd.method); X.attr('conf', sd.conf);
    if (!sd.cpe.length) { X.closeEmpty(); return; }
    X.closeStart();
    for (const c of sd.cpe) { X.start('cpe'); X.raw(xmlEsc(c)); X.end(); }
    X.end();
  };
  const versionScan = async (group) => {
    curType = 'Service Scan';
    const db = svDbOf();
    // AllProbes::service_scan_init：第一次讀 nmap-service-probes、編譯所有的規則
    readProbes();
    await sleepTo(now);
    const start = now, sp = spm('Service scan', start);
    const order = { tcp: 0, udp: 1, sctp: 2 };
    // ServiceGroup：每台主機開著的埠（TCP、UDP 由小到大），再來是 open|filtered 的；逾時的主機不做
    let preTimedOut = 0;
    const svcs = [];
    for (const h of group) {
      if (timedOutAt(h, now)) { preTimedOut++; continue; }
      const ps = [...h.ports.values()].sort((a, b) => order[a.proto] - order[b.proto] || a.port - b.port);
      for (const s of ['open', 'open|filtered']) for (const p of ps) if (p.state === s) svcs.push({ host: h, ip: h.ipS, port: p.port, proto: p.proto, p });
    }
    // Exclude T:9100-9107（印表機收到什麼都會印出來）；--allports 才掃。排除的埠最後和沒做一樣（processResults 用的是一開始的狀態）
    let run = svcs;
    if (o.allports) { if (o.debugging || o.verbose) plain('Overriding exclude ports option! Some undesirable ports may be version scanned!'); }
    else {
      run = [];
      for (const s of svcs) {
        if (!db.excluded(s.port, s.proto)) { run.push(s); continue; }
        if (o.debugging) plain(`EXCLUDING ${s.port}/${s.proto}`);
        s.p.sd = deduction({ ...s, state: SVPS.INITIAL, matched: null, tunnel: 'none', P: {}, fp: '' }, { intensity: o.versionIntensity }, tableName);
      }
    }
    if (!run.length) return;
    if (o.verbose) out(`Scanning ${run.length} ${run.length === 1 ? 'service' : 'services'} on ${group.length === 1 ? nameIP(group[0]) : `${group.length} hosts`}`);
    // 同時幾個：-T3 是 20、-T4 30、-T5 40，其他 1；再照 --min-parallelism / --max-parallelism
    const desired = o.level === 3 ? 20 : o.level === 4 ? 30 : o.level >= 5 ? 40 : 1;
    const minP = o.minPar, maxP = Math.max(minP, o.maxPar ? o.maxPar : 100);
    const left = new Map();
    for (const s of run) left.set(s.host, (left.get(s.host) || 0) + 1);
    const S = {
      db, svcs: run, start: now, intensity: o.versionIntensity, par: Math.max(minP, Math.min(maxP, desired)),
      get versionTrace() { return o.versionTrace || o.packetTrace; }, get debugging() { return o.debugging; }, get verbose() { return o.verbose; },
      net: gameNet(st, devId, ctx.msAt),
      plain: (t, s) => plain(s), err: (t, s) => error(s), out: (t, s) => out(s),
      // adjustPortStateIfNecessary：收到回應就表示 open|filtered 其實是開著的
      adjust(svc, t) {
        const p = svc.p;
        if (p.state === 'open') return;
        const old = p.state;
        p.state = 'open'; p.reason = { id: svc.proto === 'udp' ? 'udp-response' : 'tcp-response' };
        if (o.verbose || o.debugging > 1) out(`Discovered ${old} port ${svc.port}/${svc.proto} on ${nameIP(svc.host)} is actually open`);
      },
      early: (h) => [...(h.early || new Map())],
      progress: (pd, t) => sp.maybe(t, pd),
      // servicescan_write_handler 與 considerPrintingStats（cps：end_svcprobe）的 keyWasPressed；considerPrintingStats 印之前先重設 nsock 的紀錄等級
      key: (t, pd, cps) => { if (keyWasPressed(t)) { if (cps) adjustLog(o.versionTrace || o.packetTrace); sp.print(t, pd); } },
      // handleHostIfDone：這台主機的服務都做完了，時鐘停下來
      done: (svc, t) => { const n = left.get(svc.host) - 1; left.set(svc.host, n); if (n === 0) clk.stop(svc.host, t); },
      timedOut: (h, t) => timedOutAt(h, t),
      started: (h, t) => clk.start(h, t),
      epoch: (t) => ctx.msAt(t) / 1000,
      monthDay: (t) => ctx.strftime('%m %d', ctx.msAt(t)).split(' ').map(Number).join('/'),
      get nsock() { return nsockInfo ? nsockLine : null; },
    };
    adjustLog(o.versionTrace || o.packetTrace); // service_scan 一開始
    const r = await drive(serviceScan(S));
    now = Math.max(now, r.end);
    const nTo = preTimedOut + [...left.keys()].filter((h) => h.timedOutScan).length;
    sp.end(now, nTo ? `${nTo} ${nTo === 1 ? 'host' : 'hosts'} timed out` : `${svcs.length} ${svcs.length === 1 ? 'service' : 'services'} on ${group.length} ${group.length === 1 ? 'host' : 'hosts'}`);
    // processResults
    for (const s of run) s.p.sd = deduction(s, S, tableName);
  };
  // ── NSE（ui/nmap-nse.js）：SCRIPT_PRE_SCAN、每組主機的 SCRIPT_SCAN、SCRIPT_POST_SCAN ──
  // nmap.registry 整次執行共用；腳本的參數還沒做的提示
  // http.lua 的快取與 identify_404 的 options（模組層級的表格，整次執行共用）
  const nseMissing = [], nseRegistry = {}, nseHints = new Set(), nseHttpCache = new Map(), nseHttp404 = { redirect_ok: false };
  const scriptScan = async (group, phase = 'scan') => {
    curType = phase === 'pre' ? 'Script Pre-Scan' : phase === 'post' ? 'Script Post-Scan' : 'Script Scan';
    const order = { tcp: 0, udp: 1, sctp: 2 };
    const hosts = [];
    for (const h of group) {
      if (timedOutAt(h, now)) continue;
      const ps = [...h.ports.values()].sort((a, b) => order[a.proto] - order[b.proto] || a.port - b.port), ports = [];
      for (const s of ['open', 'open|filtered', 'unfiltered']) {
        for (const p of ps) {
          if (p.state !== s) continue;
          p.sd = sdOf(p); p.scripts = p.scripts || [];
          // nmap.set_port_state：改成 open / closed，原因是 script-set
          ports.push({ number: p.port, protocol: p.proto, state: p.state, sd: p.sd, scripts: p.scripts, setState: (s2) => { p.state = s2; p.reason = { id: 'script-set' }; } });
        }
      }
      hosts.push({ h, ip: h.ipS, targetname: h.typed || '', name: h.rdns || '', toSec: h.to.timeout / 1e6, registry: {}, ports, live: 0, iface: h.ifname, src: fmtIp(h.src >>> 0), scripts: (h.hostScripts ||= []) });
    }
    let sp = null;
    const S = {
      net: gameNet(st, devId, ctx.msAt), start: now, intensity: o.versionIntensity, get verbose() { return o.verbose; }, get debugging() { return o.debugging; }, hosts, phase,
      scripts: nse.scripts, args: nse.args, registry: nseRegistry, httpCache: nseHttpCache, http404opts: nseHttp404,
      // nmap.is_privileged（--privileged 也算）；真的不是 root 綁不到保留埠（nsock 的 NSOCK ERROR 一定印）
      privileged: !!o.root, realRoot: !!ctx.root,
      // nmap.timing_level()（-T；預設 3）
      timing: o.level ?? 3,
      nsockErr: (t, fn, msg) => err(`NSOCK ERROR [${(Math.floor((t - T0) * 1000 + 1e-6) / 1000).toFixed(4)}s] ${fn}(): ${msg}`),
      // nmap.port_is_excluded：-d 的話每問一次印一次 EXCLUDING
      excluded: (port, proto) => {
        if (!o.servicescan || o.allports) return false;
        const ex = svDbOf().excluded(port, proto);
        if (ex && o.debugging) plain(`EXCLUDING ${port}/${proto}`);
        return ex;
      },
      out: (t, s) => out(s),
      begin: (t) => { sp = spm('NSE', t); },
      progress: (pd, t) => sp.maybe(t, pd),
      // cnse.key_was_pressed：-v（或 -d）印幾個執行緒、幾個在等，接著是 NSE 的 Timing（還沒結束的占 total 多少；total 也算工作執行緒）；
      // 剛好 -d1 的話再印每個腳本幾個在跑、幾個在等（pairs 的順序；超過 5 個腳本就不印）
      keyDue: (t) => !!tty || statsDue(t),
      key: (t, counts) => {
        if (!keyWasPressed(t)) return;
        const { nr, nw, total, names } = counts();
        if (o.verbose >= 1 || o.debugging > 0) out(`NSE: Active NSE Script Threads: ${nr + nw} (${nw} waiting)`);
        sp.print(t, 1 - (nr + nw) / total);
        if (o.debugging === 1 && names.size <= 5) for (const n of luaOrder(names.keys())) out(`NSE: Script ${n}: ${names.get(n)[0]} threads running, ${names.get(n)[1]} threads waiting`);
      },
      finish: (t) => sp.end(t, null),
      epoch: (t) => ctx.msAt(t) / 1000,
      // nmap.resolve：resolve_all 用 getaddrinfo（系統的 DNS，和目標的名稱一樣）；inet 只要 IPv4、inet6 只要 IPv6
      resolve: (t, name, fam) => {
        const ip = parseIp(String(name));
        const addrs = ip != null ? [{ v: 4, n: ip >>> 0 }] : (withClock(st(), t, () => ctx.resolve(String(name))).addrs || []);
        const list = addrs.filter((a) => fam === 'unspec' || (fam === 'inet') === (a.v === 4)).map((a) => (a.v === 4 ? fmtIp(a.n >>> 0) : fmtAddr6(a.n)));
        return list.length ? list : null;
      },
      // NSE 的 nsock：每一圈 nsock_loop 都重設紀錄等級（nmap_adjust_loglevel(o.scriptTrace())），-d2 以上或 --script-trace / --packet-trace；
      // 腳本的 socket（NSE: TCP … | …）：--script-trace 或 --packet-trace
      get nsock() { return o.debugging >= 2 || o.packetTrace || o.scriptTrace ? nsockLine : null; },
      get scriptTrace() { return !!(o.packetTrace || o.scriptTrace); },
      timedOut: (H, t) => timedOutAt(H.h, t),
      hostStart: (H, t) => clk.start(H.h, t),
      hostDone: (H, t) => clk.stop(H.h, t),
    };
    const r = await drive(nseScan(S));
    now = Math.max(now, r.end);
    if (S.missing) nseMissing.push(...S.missing);
    if (S.hints) for (const h of S.hints) nseHints.add(h);
    return S.results || [];
  };
  // ScriptResult::write_xml：<script id output>，有表格的話裡面是 <table key> / <elem key>（format_xml）。
  // stdnse.output_table（Map）照放進去的順序；一般的 Lua table（物件）照 pairs 的雜湊順序（這次執行固定一個）
  const luaRank = {}, luaOrder = (ks) => [...ks].sort((a, b) => (luaRank[a] ??= Math.random()) - (luaRank[b] ??= Math.random()));
  const xmlScript = (r) => {
    X.open('script'); X.attr('id', r.id); X.attr('output', protectXml(scriptStr(r)));
    if (r.tab == null) { X.closeEmpty(); return; }
    X.closeStart();
    const elem = (v, k) => {
      const tbl = v != null && typeof v === 'object';
      X.open(tbl ? 'table' : 'elem'); if (k != null) X.attr('key', protectXml(String(k))); X.closeStart();
      if (tbl) X.nl();
      fmt(v);
      X.end(); X.nl();
    };
    const fmt = (v) => {
      if (v instanceof Tostr) fmt(v.tab);
      else if (v == null || typeof v !== 'object') X.raw(xmlEsc(protectXml(String(v))));
      else if (Array.isArray(v)) { v.forEach((x) => elem(x)); for (const k of luaOrder(Object.keys(v).filter((k) => !/^\d+$/.test(k) && v[k] != null))) elem(v[k], k); }
      else if (v instanceof Map) for (const [k, x] of v) elem(x, k);
      else for (const k of luaOrder(Object.keys(v).filter((k) => v[k] != null))) elem(v[k], k);
    };
    fmt(r.tab);
    X.end();
  };
  // printscriptresults：Pre-scan / Post-scan script results（XML 是 <prescript> / <postscript>）
  const scriptResultsOut = (list, kind) => {
    if (!list.length) return;
    X.start(kind === 'pre' ? 'prescript' : 'postscript');
    plain(kind === 'pre' ? 'Pre-scan script results:' : 'Post-scan script results:');
    for (const r of list) { xmlScript(r); const l = scriptLines(r); if (l != null) plain(l); }
    X.end();
  };
  // printhostscriptresults：hostrule 腳本的結果
  const hostScriptOut = (h) => {
    const list = h.hostScripts || [];
    if (!list.length) return;
    X.start('hostscript');
    plain('\nHost script results:');
    for (const r of list) { xmlScript(r); const l = scriptLines(r); if (l != null) plain(l); }
    X.end();
  };

  // ── OS 偵測（OSScan::os_scan；src/ui/nmap-os.js） ──
  // initScanStats：開著的 TCP 埠找第一個（-sV 認出是 tcpwrapped 的跳過）；關著的找第一個 closed、沒有的話 unfiltered、再沒有就隨便挑一個 30000–44780；UDP 一樣。
  // SCAN 那一行的 OT / CT / CU 只記「從掃描結果找到的」（隨便挑的不算；U1 有回應的話那個 UDP 埠才算）
  const osMagic = o.magicPort != null ? o.magicPort : 33000 + Math.floor(Math.random() * 31000);
  const osWhen = (t) => { const [mon, d] = ctx.strftime('%m %d', ctx.msAt(t)).split(' ').map(Number); return { md: `${mon}/${d}`, tm: Math.floor(ctx.msAt(t) / 1000) }; };
  const osScanGroup = async (group) => {
    const sorted = (h, proto, state) => [...h.ports.values()].filter((p) => p.proto === proto && p.state === state).map((p) => p.port).sort((a, b) => a - b);
    const first = (list) => (!list.length ? -1 : list[0] === 0 && list.length > 1 ? list[1] : list[0]);
    const wrapped = (h, port) => { const p = h.ports.get('tcp/' + port); return !!(p && p.sd && p.sd.name === 'tcpwrapped'); };
    const hosts = group.filter((h) => !h.timedOutScan).map((h) => {
      const open = sorted(h, 'tcp', 'open'), closed = sorted(h, 'tcp', 'closed'), unf = sorted(h, 'tcp', 'unfiltered'), cu = sorted(h, 'udp', 'closed'), uu = sorted(h, 'udp', 'unfiltered');
      let ot = first(open);
      if (o.servicescan && ot > 0 && wrapped(h, ot)) {
        if (o.debugging) LG.lw(LOG_STDOUT, `First choice open TCP port ${ot} is tcpwrapped. `);
        for (const p of open.slice(open.indexOf(ot) + 1)) { ot = p; if (!wrapped(h, p)) break; }
        if (o.debugging) LG.lw(LOG_STDOUT, wrapped(h, ot) ? `All open TCP ports are found to be tcpwrapped. Using ${ot} for OS detection, but results might not be accurate.\n` : `Using non-tcpwrapped port ${ot} for OS detection.\n`);
      }
      const ct = first(closed), cuf = first(cu);
      return {
        h, key: h.ipS, ip: h.ip >>> 0, ipS: h.ipS, name: nameIP(h), src: srcFor(dev(), h.ip), to: h.to, local: !!h.loop, mac: h.mac && !h.loop ? h.mac : null,
        open: ot, closed: ct !== -1 ? ct : first(unf) !== -1 ? first(unf) : 30000 + Math.floor(Math.random() * 14781),
        closedUdp: cuf !== -1 ? cuf : first(uu) !== -1 ? first(uu) : 30000 + Math.floor(Math.random() * 14781),
        ot, ct, cu: cuf, unrel: !open.length || (!closed.length && !unf.length),
      };
    });
    if (!hosts.length) return;
    const E = {
      hosts, start: now, P, initialRtt: o.initialRtt, scanDelay: o.scanDelay, level: o.level, udpscan: !!o.udpscan, maxTries: o.maxOsTries, ttl: o.ttl, osscanLimit: o.osscanLimit,
      get verbose() { return o.verbose; }, get debugging() { return o.debugging; }, magic: osMagic, magicSet: o.magicPort != null, version: NMAP_VERSION, platform: 'x86_64-pc-linux-gnu',
      out, plain, err, noxlt: (s) => LG.lw(LOG_NORMAL | LOG_SKID | LOG_NOXLT | LOG_STDOUT, s), epoch: (t) => ctx.msAt(t) / 1000, when: osWhen,
      timedOut: (hs, t) => timedOutAt(hs.h, t), clockStart: (hs, t) => clk.start(hs.h, t), clockStop: (hs, t) => clk.stop(hs.h, t),
      sniffer: `Packet capture filter (device ${group[0].ifname}): dst host ${fmtIp(group[0].src >>> 0)} and (icmp or ${hosts.length <= 20 ? `(tcp and (${hosts.map((x) => `src host ${x.ipS}`).join(' or ')})))` : 'tcp)'}`,
      send: (hs, q, t) => {
        const d = dev(), h = hs.h, fr = osProbeFrame(q, hs.src, hs.ip), len = fr.len - 14;
        const r = osProbe(st(), devId, hs.ip, q, { t, user: ctx.user, ...(q.proto === 'udp' ? { icmpGate: icmpLimiter(st(), srcFor(d, hs.ip)) } : {}), ...(h.eth && !h.loop && o.sendpref === 'eth' ? { rawEth: true } : {}) });
        if (r.got === 'eperm') {
          if (++sendErrors <= 10 || o.debugging > 1) {
            err(`sendto in send_ip_packet_sd: sendto(5, packet, ${len}, 0, ${hs.ipS}, 16) => Operation not permitted`);
            err(`Offending packet: ${hdrInfo(ipBytes(fr), LOW)}`);
            if (sendErrors === 10 && o.debugging < 2) err('Omitting future Sendto error messages now that 10 have been shown.  Use -d2 if you really want to see them.');
          }
          return null;
        }
        sentPk++; sentB += len;
        if (o.packetTrace) tro(`SENT (${tsec(t)}s) ${hdrInfo(ipBytes(fr), det())}`);
        if (!r.got) return null;
        const rf = osReplyFrame(q, r, hs.src, hs.ip, quoteAll(h, r));
        return rf ? { at: t + Math.max(0.00002, (r.rtt || 0.05) / 1000), frame: rf } : null;
      },
      rcvd: (hs, frame, t) => { rcvdPk++; rcvdB += frame.len - 14; if (o.packetTrace) tro(`RCVD (${tsec(t)}s) ${hdrInfo(ipBytes(frame), det())}`); },
    };
    const r = await drive(osScan(E));
    now = Math.max(now, r.end);
    for (const hs of r.hosts) hs.h.os = hs;
  };
  // ── --traceroute（ui/nmap-route.js）：lo 不做、直接連著的不送封包，其他的一起追；hop cache 整個執行期間共用 ──
  const RG = routeState();
  const rnd8 = () => Math.floor(Math.random() * 256), rnd16 = () => Math.floor(Math.random() * 65536), rnd32 = () => Math.floor(Math.random() * 4294967296) >>> 0;
  const traceGroup = async (group) => {
    const remote = [];
    for (const h of group) { if (h.loop) continue; if (h.direct) traceDirect(h); else remote.push(h); }
    if (!remote.length) return;
    const src = remote[0].src >>> 0;
    let sp = null;
    const sendFail = (h, fr) => {
      if (++sendErrors <= 10 || o.debugging > 1) {
        err(`sendto in send_ip_packet_sd: sendto(5, packet, ${fr.len - 14}, 0, ${h.ipS}, 16) => Operation not permitted`);
        err(`Offending packet: ${hdrInfo(ipBytes(fr), LOW)}`);
        if (sendErrors === 10 && o.debugging < 2) err('Omitting future Sendto error messages now that 10 have been shown.  Use -d2 if you really want to see them.');
      }
      return null;
    };
    const E = {
      G: RG, start: now, scanDelay: (o.scanDelay || 0) / 1000, maxRetries: o.maxRetries, get debugging() { return o.debugging; }, dev: remote[0].ifname, srcS: fmtIp(src), rand16: rnd16,
      hosts: remote.map((h) => ({ h, ip: h.ip >>> 0, ipS: h.ipS, distance: h.os && h.os.F ? h.os.F.distance : -1, pingprobe: h.pingprobe ? h.pingprobe.pr : null })),
      stdout: (s) => LG.lw(LOG_STDOUT, s), begin: (t) => { sp = spm('Traceroute', t); curType = 'Traceroute'; }, end: (t) => sp.end(t),
      tick: (t, f) => { if (keyWasPressed(t)) sp.print(t, f); },
      adjust: (T, sent, rcvd) => adjustTo(T.h.to, (rcvd - sent) * 1e6, P),
      // 送一個探測（Probe::send）：TCP、UDP 的來源埠是 token ^ global_id；ICMP 的識別碼是 global_id、序號是 token、IP ID 交給核心填
      send: (T, p, t) => {
        const h = T.h, ps = p.ps, sport = (p.token ^ p.gid) & 0xffff, d = dev(), eth = h.eth && o.sendpref === 'eth' ? { rawEth: true } : {};
        let fr, r, back = null;
        if (ps.type === 'udp' || (ps.type === 'icmp' && ps.icmpType === 13)) {
          const udp = ps.type === 'udp', pay = udp ? (udpPayloads(ps.dport)[0] || { q: '' }).q : ''; // get_udp_payload(dport, …, 0)
          const ipid = udp ? rnd16() : withClock(st(), t, () => kernelIpid(st(), d, h.ip >>> 0, 1)), tos = udp ? rnd8() : 0;
          fr = udp ? { proto: 'udp', src, dst: h.ip, sport, dport: ps.dport, ttl: p.ttl, reply: false, nm: { ...NMF, ipid }, ipid, tos, data: { kind: 'raw', b: pay }, len: 14 + 28 + pay.length, clk: t }
            : { proto: 'icmp', icmp: 'timestamp', src, dst: h.ip, sport: p.gid, dport: 0, ttl: p.ttl, reply: false, nm: { ...NMF, ipid: 0 }, ipid: 0, len: 14 + 40, clk: t };
          r = nmapProbe(st(), devId, udp ? 'udp' : 'timestamp', h.ip, { port: ps.dport, sport: udp ? sport : p.gid, ttl: p.ttl, payload: pay, ...(udp ? { ipid, tos, icmpGate: icmpLimiter(st(), src) } : { ipid }), t, user: ctx.user, ...eth });
          if (r.got === 'eperm') return sendFail(h, fr);
          if (r.stray && r.stray.src >>> 0 === h.ip >>> 0) r = { got: 'udp', ttl: r.stray.ttl, rtt: r.strayRtt, data: r.stray.d, rsport: r.stray.sport, res: r.res };
          const base = { dst: src, ttl: r.ttl || 64, nm: NMF, clk: t };
          if (r.got === 'udp') back = { type: 'udp', from: h.ip >>> 0, frame: { ...base, proto: 'udp', src: h.ip, sport: r.rsport ?? ps.dport, dport: sport, reply: true, len: 14 + 28 + (r.data || '').length, data: { kind: 'raw', b: r.data || '' } } };
          else if (r.got === 'tsreply') back = { type: 'tsreply', from: h.ip >>> 0, frame: { ...base, proto: 'icmp', icmp: 'timestamp', src: h.ip, sport: 0, dport: p.gid, reply: true, len: 54 } };
          else if (r.got === 'unreach' || r.got === 'timex') {
            const from = r.from != null ? r.from >>> 0 : h.ip >>> 0;
            back = { type: r.got, from, frame: { ...base, proto: 'icmp', icmpErr: r.got, code: r.got === 'timex' ? 0 : r.code || 0, src: from, sport: 0, dport: 0, reply: false,
              len: (quoteAll(h, r) ? Math.min(576, fr.len - 14 + 28) : 56) + 14, inner: { ...fr, ttl: r.got === 'timex' ? 1 : fr.ttl, len: fr.len - 14 } } };
          }
        } else {
          let q;
          if (ps.type === 'tcp') {
            const syn = ps.flags & TH.SYN;
            q = { proto: 'tcp', sport, dport: ps.dport, ttl: p.ttl, ipid: rnd16(), tos: rnd8(), th: { seq: rnd32(), ack: !syn && ps.flags & TH.ACK ? rnd32() : 0, flags: ps.flags, win: rnd16(), urp: 0, x2: 0, opts: syn ? [2, 4, 5, 0xb4] : [] } };
            fr = { ...osProbeFrame(q, src, h.ip), tos: q.tos, clk: t };
          } else {
            q = { proto: 'icmp', ttl: p.ttl, ipid: withClock(st(), t, () => kernelIpid(st(), d, h.ip >>> 0, 1)), ih: { code: 0, id: p.gid, seq: p.token, dlen: 0, tos: 0 } };
            fr = { ...osProbeFrame(q, src, h.ip), ipid: 0, nm: { ...NMF, ipid: 0 }, clk: t };
          }
          r = osProbe(st(), devId, h.ip, q, { t, user: ctx.user, ...eth });
          if (r.got === 'eperm') return sendFail(h, fr);
          const rf = r.got ? osReplyFrame(q, r, src, h.ip, quoteAll(h, r)) : null;
          if (rf) back = { type: r.got === 'icmperr' ? (r.type === 11 ? 'timex' : 'unreach') : r.got === 'unreach' ? 'unreach' : r.got, from: r.got === 'tcp' || r.got === 'echo' ? h.ip >>> 0 : (r.from ?? h.ip) >>> 0, frame: { ...rf, clk: t } };
        }
        sentPk++; sentB += fr.len - 14;
        if (o.packetTrace) tro(`SENT (${tsec(t)}s) ${hdrInfo(ipBytes(fr), det())}`);
        if (!back) return null;
        const ms = ispHopMs(r.rtt || 0.05, r.res);
        return { ...back, ttl: back.frame.ttl, at: t + Math.max(0.00002, ms / 1000) };
      },
      rcvd: (T, x, t) => { rcvdPk++; rcvdB += x.frame.len - 14; if (o.packetTrace) tro(`RCVD (${tsec(t)}s) ${hdrInfo(ipBytes({ ...x.frame, clk: t }), det())}`); },
    };
    const r = await drive(traceRemote(E));
    now = Math.max(now, r.end);
    // resolve_hops：每一站（連目標自己）一起反查；問得到的才放進快取，所以目標問不到的話又問一次
    let names = null;
    if (!o.noresolve && r.addrs.length) {
      const ask = r.addrs.map((ip) => ({ ip, ipS: fmtIp(ip), flags: 'up' }));
      await rdnsBatch(ask);
      names = new Map(ask.filter((x) => x.rdns).map((x) => [x.ip, x.rdns]));
    }
    r.finish(names);
    for (const h of remote) if (h.os && h.traceDist) h.os.tdist = h.traceDist;
  };
  const traceOut = (h) => traceOutput(h, { plain: (s) => LG.lw(LOG_PLAIN, s), X, debugging: o.debugging });
  const osOut = (h) => osOutput(h.os, {
    plain: (s) => LG.lw(LOG_PLAIN, s), mach, out: (s) => LG.lw(LOG_NORMAL | LOG_SKID | LOG_NOXLT | LOG_STDOUT, s), X, verbose: o.verbose, debugging: o.debugging, guess: o.osscanGuess,
    nowEpoch: Math.floor(ctx.msAt(now) / 1000), ctime: (sec) => ctx.strftime('%a %b %e %H:%M:%S %Y', sec * 1000), when: osWhen(now),
    version: NMAP_VERSION, platform: 'x86_64-pc-linux-gnu', scanDelay: o.scanDelay, level: o.level, udpscan: !!o.udpscan,
  });

  // ── NSE 的 Pre-scanning（-sC / --script） ──
  if (o.script) scriptResultsOut(await scriptScan([], 'pre'), 'pre');

  // ── 主迴圈（nmap_main） ──
  const ideal = (scanned) => {
    let g = 16;
    if (UDPScan(o)) g = 128;
    else if (TCPScan(o)) {
      g = Math.max(Math.trunc(1024 / (ports.tcp.length || 1)), 64);
      if (ports.tcp.length > 1000 && o.level <= 4) { const q = o.level === 4 ? 8 : 4; if (scanned === 0) g = q; else if (scanned === q && g > q * 2) g -= q; }
    }
    return Math.max(o.minHostGroup, Math.min(o.maxHostGroup, g));
  };
  for (;;) {
    const group = [];
    const want = ideal(ipsScanned);
    while (group.length < want) {
      curType = 'Host Discovery';
      const h = await nexthost();
      if (!h) break;
      if (h.flags === 'up' && !o.listscan) hostsUp++;
      if ((o.noportscan && !o.traceroute && !o.script) || o.listscan) {
        if (h.flags === 'up' || o.listscan || (o.verbose && !o.openOnly)) { X.start('host'); hostHeader(h); if (h.flags === 'up') macInfo(h); printTimes(h); X.end(); X.nl(); LG.flush(); }
        ipsScanned++;
        continue;
      }
      if (h.flags !== 'up') { if (o.verbose && !o.openOnly) { X.start('host'); hostHeader(h); X.end(); X.nl(); } ipsScanned++; continue; }
      if (group.length && !sameGroup(group[0], h)) { pending = h; hostsUp--; break; }
      group.push(h);
    }
    if (!group.length) break;
    scanning = group.length;
    if (!o.noportscan) {
      if (o.synscan) await portScan('syn', group);
      if (o.ackscan) await portScan('ack', group);
      if (o.finscan) await portScan('fin', group);
      if (o.xmasscan) await portScan('xmas', group);
      if (o.nullscan) await portScan('null', group);
      if (o.udpscan) await portScan('udp', group);
      if (o.connectscan) await portScan('connect', group);
      if (o.servicescan) await versionScan(group);
    }
    if (o.osscan) await osScanGroup(group);
    if (o.traceroute) await traceGroup(group);
    // -sC / --script，或 -sV 的 version 腳本（o.scriptversion）
    if (o.servicescan || o.script) await scriptScan(group);
    for (const h of group) {
      if (h.timedOutScan) {
        X.open('host'); X.attr('starttime', hostSec(h.t0)); X.attr('endtime', hostSec(h.t1)); X.attr('timedout', 'true'); X.closeStart();
        hostHeader(h); printTimes(h);
        X.end(); X.nl();
        plain(`Skipping host ${nameIP(h)} due to host timeout`);
        mach(`Host: ${h.ipS} (${hostName(h)})\tStatus: Timeout\n`);
        continue;
      }
      if (o.openOnly && ![...h.ports.values()].some((p) => p.state === 'open')) continue;
      X.open('host'); X.attr('starttime', hostSec(h.t0)); X.attr('endtime', hostSec(h.t1)); X.closeStart();
      hostHeader(h);
      portOutput(h);
      macInfo(h);
      if (h.os) osOut(h);
      svcInfoOut(h);
      if (o.script) hostScriptOut(h);
      if (o.traceroute) traceOut(h);
      printTimes(h);
      LG.lw(LOG_PLAIN | LOG_MACHINE, '\n');
      X.end(); X.nl();
    }
    LG.flush();
    ipsScanned += group.length;
    scanning = 0;
  }

  // ── NSE 的 Post-scanning ──
  if (o.script) scriptResultsOut(await scriptScan([], 'post'), 'post');

  // ── printdatafilepaths、printfinaloutput ──
  const files = [...used].sort();
  if (files.length && o.verbose && !o.debugging) plain('Read data files from: /usr/bin/../share/nmap');
  else if (files.length && o.debugging) plain(`Read from /usr/bin/../share/nmap: ${files.join(' ')}.`);
  else if (!files.length && o.debugging) plain('No data files read.');
  // printfinaloutput：--script-updatedb 的話不警告
  if ((!anyTarget || ipsScanned === 0) && !o.scriptUpdatedb) error('WARNING: No targets were specified, so 0 hosts scanned.');
  else if (ipsScanned === 1 && hostsUp === 0 && !o.listscan && o.pingtype !== PG.NONE) out('Note: Host seems down. If it is really up, but blocking our ping probes, try -Pn');
  else if (hostsUp) {
    if (o.osscan && o.servicescan) plain('OS and Service detection performed. Please report any incorrect results at https://nmap.org/submit/ .');
    else if (o.osscan) plain('OS detection performed. Please report any incorrect results at https://nmap.org/submit/ .');
    else if (o.servicescan) plain('Service detection performed. Please report any incorrect results at https://nmap.org/submit/ .');
    else if (o.udpscan && o.defeatIcmp) plain('WARNING: Some ports marked closed|filtered may actually be open. For more accurate results, do not use --defeat-icmp-ratelimit .');
  }
  const secs = now - T0, sk = (l) => LG.lw(LOG_STDOUT | LOG_SKID, l + '\n');
  const summary = `${ipsScanned} IP address${ipsScanned === 1 ? '' : 'es'} (${hostsUp} host${hostsUp === 1 ? '' : 's'} up) scanned in ${secs.toFixed(2)} seconds`;
  sk(`Nmap done: ${summary}`);
  if (o.verbose && o.root && RawScan(o) && !o.connectscan) sk(`           Raw packets sent: ${sentPk} (${fmtBytes(sentB)}) | Rcvd: ${rcvdPk} (${fmtBytes(rcvdB)})`);
  runstats('success');
  LG.lw(LOG_NORMAL | LOG_MACHINE, `# Nmap done at ${ctx.strftime('%a %b %e %H:%M:%S %Y', ctx.msAt(now))} -- ${summary}\n`);
  X.end(); X.nl();
  LG.flush();
  // 選到了、遊戲裡卻還沒有做的腳本，對到了某台主機或某個埠：沒有假裝跑過，說明一下
  if (nseMissing.length) {
    const by = new Map();
    for (const m of nseMissing) { if (!by.has(m.id)) by.set(m.id, []); const w = m.ip ? m.ip + (m.port ? ':' + m.port : '') : ''; if (w && !by.get(m.id).includes(w)) by.get(m.id).push(w); }
    ctx.hint(`這個模擬的 nmap 還沒有做這些 NSE 腳本，對得上的主機或埠沒有跑：${[...by].map(([id, w]) => (w.length ? `${id}（${w.slice(0, 3).join('、')}${w.length > 3 ? '…' : ''}）` : id)).join('、')}`);
  }
  for (const h of nseHints) ctx.hint(h);
  if (now > (st().clock || 0)) await ctx.sleepUntil(now);
  return 0;
}
/**
 * NmapOutputTable::printableTable：每一欄的寬度是那一欄最長的（整行的不算），格子之間一個空白；
 * 空的格子不算，一行裡最後一個有東西的格子後面不補空白；整行的（{ full }）原樣印
 */
function printableTable(rows) {
  const ncol = Math.max(...rows.filter(Array.isArray).map((r) => r.length));
  const w = new Array(ncol).fill(0);
  for (const r of rows) if (Array.isArray(r)) r.forEach((c, i) => { if (c && c.length > w[i]) w[i] = c.length; });
  let s = '';
  for (const r of rows) {
    if (!Array.isArray(r)) { if (r.full) s += r.full + '\n'; continue; }
    const items = r.filter(Boolean).length;
    if (!items) continue;
    let valid = 0;
    for (let c = 0; c < ncol; c++) {
      const cell = r[c] || '';
      if (cell) { s += cell; valid++; }
      if (valid < items) s += ' '.repeat(w[c] - cell.length + 1);
    }
    s += '\n';
  }
  return s;
}
/** 時鐘暫時撥到 t（DNS 查詢之類的，擷取裡是那一刻） */
function withClock(state, t, fn) {
  const now = state.clock || 0;
  if (!(t < now - 1e-9 || t > now + 1e-9)) return fn();
  const keep = state.dyn.replay;
  state.clock = t; state.dyn.replay = {};
  try { return fn(); } finally { state.clock = now; if (keep) state.dyn.replay = keep; else delete state.dyn.replay; }
}

export { getopt, getptsAux, tblLists, parseTargetExpr, ipv4Ranges, applyMask4, expand4, count4, wildtest, strtod, tval2msecs, tvalUnit, atoi, Fatal, Exit, PT, PU, PS, PP, USAGE, VERSION_LINES, LONG, SHORT, NMAP_URL, TOP_TCP, TOP_UDP, SVC_COUNT, fmtIp, parseIp };
