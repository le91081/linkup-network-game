/**
 * ping 的選項，照 iputils 20240117（Ubuntu 24.04 的 ping）：
 *   glibc 的 getopt —— 選項可以寫在目的地後面（ping 8.8.8.8 -c 3）、連在一起（-qc3）、值直接接在後面（-c4），-- 之後都是目的地；
 *   數字用 strtol_or_err（-c、-w、-s、-t：寫錯是 invalid argument，結束狀態 1）、ping_strtod（-i、-W：可以有小數，後面多了字只警告）；
 *   不認得的選項、-h：印 usage 到 stderr，結束狀態 2；沒有目的地：usage error: Destination address required（1）
 * 回傳 { o（選項）, target, ops（全部的目的地）, warn（警告的行）, fail: { lines, code }（直接結束）, version（-V）}
 */

/** getopt 的 optstring（ping/ping.c） */
const OPTSTRING = 'h?4bRT:6F:N:aABc:CdDe:fHi:I:l:Lm:M:nOp:qQ:rs:S:t:UvVw:W:';
const OPTS = new Set(), TAKES = new Set();
for (let k = 0; k < OPTSTRING.length; k++) {
  const ch = OPTSTRING[k];
  if (ch === ':') continue;
  OPTS.add(ch);
  if (OPTSTRING[k + 1] === ':') TAKES.add(ch);
}

/** 有模擬的選項；其他認得的選項照樣接受，只是沒有效果（說一次） */
const MODELLED = new Set(['c', 'w', 'W', 'i', 'q', '4', '6', 's', 't', 'M', 'I', 'V', 'h', '?', 'f', 'n', 'D', 'O']);

const LONG_MIN = -9223372036854775808n, LONG_MAX = 9223372036854775807n, INT_MAX = 2147483647;

/** usage()（ping/ping_common.c）：寫到 stderr，exit(2) */
export const PING_USAGE = [
  '',
  'Usage',
  '  ping [options] <destination>',
  '',
  'Options:',
  '  <destination>      DNS name or IP address',
  '  -a                 use audible ping',
  '  -A                 use adaptive ping',
  '  -B                 sticky source address',
  '  -c <count>         stop after <count> replies',
  '  -C                 call connect() syscall on socket creation',
  '  -D                 print timestamps',
  '  -d                 use SO_DEBUG socket option',
  '  -e <identifier>    define identifier for ping session, default is random for',
  '                     SOCK_RAW and kernel defined for SOCK_DGRAM',
  '                     Imply using SOCK_RAW (for IPv4 only for identifier 0)',
  '  -f                 flood ping',
  '  -h                 print help and exit',
  '  -H                 force reverse DNS name resolution (useful for numeric',
  '                     destinations or for -f), override -n',
  '  -I <interface>     either interface name or address',
  '  -i <interval>      seconds between sending each packet',
  '  -L                 suppress loopback of multicast packets',
  '  -l <preload>       send <preload> number of packages while waiting replies',
  '  -m <mark>          tag the packets going out',
  '  -M <pmtud opt>     define path MTU discovery, can be one of <do|dont|want|probe>',
  '  -n                 no reverse DNS name resolution, override -H',
  '  -O                 report outstanding replies',
  '  -p <pattern>       contents of padding byte',
  '  -q                 quiet output',
  '  -Q <tclass>        use quality of service <tclass> bits',
  '  -s <size>          use <size> as number of data bytes to be sent',
  '  -S <size>          use <size> as SO_SNDBUF socket option value',
  '  -t <ttl>           define time to live',
  '  -U                 print user-to-user latency',
  '  -v                 verbose output',
  '  -V                 print version and exit',
  '  -w <deadline>      reply wait <deadline> in seconds',
  '  -W <timeout>       time to wait for response',
  '',
  'IPv4 options:',
  '  -4                 use IPv4',
  '  -b                 allow pinging broadcast',
  '  -R                 record route',
  '  -T <timestamp>     define timestamp, can be one of <tsonly|tsandaddr|tsprespec>',
  '',
  'IPv6 options:',
  '  -6                 use IPv6',
  '  -F <flowlabel>     define flow label, default is random',
  '  -N <nodeinfo opt>  use IPv6 node info query, try <help> as argument',
  '',
  'For more details see ping(8).',
];

/** ping -V：IPUTILS_VERSION 與 print_config()（Ubuntu 的套件每一項都有編進去） */
export const PING_VERSION = ['ping from iputils 20240117', 'libcap: yes, IDN: yes, NLS: yes, error.h: yes, getrandom(): yes, __fpending(): yes'];

/**
 * strtol_or_err（iputils_common.c）：十進位整數（前面可以有空白與正負號），後面不能多任何字；
 * 寫錯是 "invalid argument: 'x'"，超出範圍是 "…: out of range: min <= value <= max"，都是 exit(EXIT_FAILURE)
 */
export function strtolOrErr(str, min, max) {
  const s = str ?? '';
  const m = /^[ \t\n\v\f\r]*([+-]?\d+)$/.exec(s);
  if (!m) return { err: `ping: invalid argument: '${s}'` };
  const v = BigInt(m[1]);
  if (v > LONG_MAX || v < LONG_MIN) return { err: `ping: invalid argument: '${s}': Numerical result out of range` };
  if (v < BigInt(min) || v > BigInt(max)) return { err: `ping: invalid argument: '${s}': out of range: ${min} <= value <= ${max}` };
  return { v: Number(v) };
}

/**
 * ping_strtod（ping/ping.c）：C locale 的 strtod（小數點是 .、可以寫 1e-1）。後面多了字只是警告、照樣用前面的數字
 * （abc 是 0）；空字串、inf、nan、溢位是錯誤（exit 2）。回傳 { v, warn } 或 { err }
 */
export function pingStrtod(str, msg) {
  const s = str ?? '';
  if (!s) return { err: `ping: ${msg}: ` };
  const m = /^[ \t\n\v\f\r]*([+-]?(?:(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|inf(?:inity)?|nan))/i.exec(s);
  const num = m ? (/inf/i.test(m[1]) ? (m[1].startsWith('-') ? -Infinity : Infinity) : /nan/i.test(m[1]) ? NaN : Number(m[1])) : 0;
  const end = m ? s.slice(m[0].length) : s;
  const range = m && !/inf|nan/i.test(m[1]) && (!Number.isFinite(num) || (num !== 0 && Math.abs(num) < 2.2250738585072014e-308)); // 溢位、太小：strtod 設 ERANGE
  const warn = range || !m || end ? [`ping: option argument contains garbage: ${end}`, 'ping: this will become fatal error in the future'] : [];
  if (!Number.isFinite(num) || (num !== 0 && Math.abs(num) < 2.2250738585072014e-308)) return { err: `ping: ${msg}: ${s}: Numerical result out of range`, warn };
  return { v: num, warn };
}

export function parsePing(args) {
  const o = { count: null, deadline: 0, linger: 10, every: 1, quiet: false, numeric: false, fam: 0, size: null, sizeArg: null, pmtu: null, ttl: null, flood: false, iface: null };
  const ops = [], warn = [], ignored = [];
  const fail = (lines, code) => ({ fail: { lines, code }, warn });
  const usage = (first) => fail([...(first ? [first] : []), ...PING_USAGE], 2);
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (a === '--') { ops.push(...args.slice(k + 1)); break; }
    if (!a.startsWith('-') || a === '-') { ops.push(a); continue; }
    for (let j = 1; j < a.length; j++) {
      const ch = a[j];
      if (!OPTS.has(ch)) return usage(`ping: invalid option -- '${ch}'`);
      let val = null;
      if (TAKES.has(ch)) {
        if (j + 1 < a.length) val = a.slice(j + 1);
        else if (k + 1 < args.length) val = args[++k];
        else return usage(`ping: option requires an argument -- '${ch}'`);
        j = a.length;
      }
      if (ch === 'h' || ch === '?') return usage();
      if (ch === 'V') return { version: true, warn };
      if (ch === 'c' || ch === 'w' || ch === 's' || ch === 't') {
        const r = strtolOrErr(val, ch === 'c' ? 1 : 0, ch === 'c' ? LONG_MAX : ch === 't' ? 255 : INT_MAX);
        if (r.err) return fail([r.err], 1);
        if (ch === 'c') o.count = r.v;
        else if (ch === 'w') o.deadline = r.v;
        else if (ch === 's') { o.size = r.v; o.sizeArg = val; }
        else o.ttl = r.v;
      } else if (ch === 'i' || ch === 'W') {
        const msg = ch === 'i' ? 'bad timing interval' : 'bad linger time', r = pingStrtod(val, msg);
        warn.push(...(r.warn || []));
        if (r.err) return fail([r.err], 2);
        if (r.v < 0 || r.v > INT_MAX / 1000) return fail([`ping: ${msg}: ${val}`], 2);
        const ms = Math.trunc(r.v * 1000); // 存成毫秒的整數
        if (ch === 'i') { o.everyMs = ms; o.every = ms / 1000; } else o.linger = ms / 1000;
      } else if (ch === 'M') {
        if (!['do', 'dont', 'want', 'probe'].includes(val)) return fail([`ping: invalid -M argument: ${val}`], 2);
        o.pmtu = val;
      } else if (ch === 'q') o.quiet = true;
      else if (ch === '4' || ch === '6') o.fam = +ch;
      else if (ch === 'f') o.flood = true;
      else if (ch === 'n') o.numeric = true;
      else if (ch === 'D') o.timestamps = true;
      else if (ch === 'O') o.outstanding = true;
      else if (ch === 'I') o.iface = val;
      if (!MODELLED.has(ch) && !ignored.includes(ch)) ignored.push(ch);
    }
  }
  return { o, ops, target: ops.length ? ops[ops.length - 1] : '', warn, ignored };
}
