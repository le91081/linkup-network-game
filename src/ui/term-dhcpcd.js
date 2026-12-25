// dhcpcd 10.0.6（Ubuntu 24.04 的 dhcpcd-base 1:10.0.6-1ubuntu3.2）：Ubuntu 24.04 沒有裝 ISC 的 dhclient，手動要位址用的是它。
// 照它的原始碼（dhcpcd.c 的 main / usage / dhcpcd_handleargs / dhcpcd_signal_cb、if-options.c、dhcp.c、ipv4ll.c、
// dhcp6.c、ipv6nd.c、route.c、script.c、control.c）：
//   - 選項照 getopt_long（GNU 的排列：介面寫在選項前後都可以，長選項可以只寫開頭）；--help / --version 只看第一個參數
//   - 訊息寫到 stderr（沒有日期與 pid），同時寫進 syslog（journal 裡是 dhcpcd[pid]）。INFO 以上才印，-q 只留警告與錯誤
//   - launcher 先 fork 出 manager（setsid），等到第一個能用的位址（WAITIP：一張網卡、沒有 -b）才回到提示字元；
//     manager 之後的訊息只進 journal。拿不到位址：30 秒（-t）timed out
//   - 只有一張網卡時 pidfile 是 /run/dhcpcd/eth0.pid（-4 是 eth0-4.pid）、控制 socket 是 eth0.sock 與 eth0.unpriv.sock（給 -U）；
//     沒有寫網卡（或寫了好幾張）是 manager：/run/dhcpcd/pid、sock
//   - -n / -N / -k / -x 先照 pidfile 送訊號（sending signal），找不到再走控制 socket（sending commands to dhcpcd process）
//   - 租約存在 /var/lib/dhcpcd/<網卡>.lease：下次執行還沒過期的話先 INIT-REBOOT（dhcp_start1 → dhcp_reboot）
// 模擬：位址、租約與路由都是 NetworkManager 那一份（engine 只有一份租約）；debug 訊息（-d）沒有模擬
import { fmtIp, netOf, fmtMask, bcastOf } from '../engine/ip.js';
import { fmtIp6, net6 } from '../engine/ip6.js';

export const DHCPCD_VERSION = ['dhcpcd 10.0.6', 'Copyright (c) 2006-2023 Roy Marples', 'Compiled in features: INET ARP ARPing IPv4LL INET6 DHCPv6 AUTH PRIVSEP'];

/** dhcpcd.c 的 usage()：printf 到 stdout（--inform6 那一段在原始碼裡就是接在換行後面、前面一個空白） */
export const DHCPCD_USAGE = [
  'usage: dhcpcd\t[-146ABbDdEGgHJKLMNPpqTV]',
  '\t\t[-C, --nohook hook] [-c, --script script]',
  '\t\t[-e, --env value] [-F, --fqdn FQDN] [-f, --config file]',
  '\t\t[-h, --hostname hostname] [-I, --clientid clientid]',
  '\t\t[-i, --vendorclassid vendorclassid] [-j, --logfile logfile]',
  '\t\t[-l, --leasetime seconds] [-m, --metric metric]',
  '\t\t[-O, --nooption option] [-o, --option option]',
  '\t\t[-Q, --require option] [-r, --request address]',
  '\t\t[-S, --static value]',
  '\t\t[-s, --inform address[/cidr[/broadcast_address]]]',
  ' [--inform6]\t\t[-t, --timeout seconds] [-u, --userclass class]',
  '\t\t[-v, --vendor code, value] [-W, --whitelist address[/cidr]] [-w]',
  '\t\t[--waitip [4 | 6]] [-y, --reboot seconds]',
  '\t\t[-X, --blacklist address[/cidr]] [-Z, --denyinterfaces pattern]',
  '\t\t[-z, --allowinterfaces pattern] [--inactive] [interface] [...]',
  '       dhcpcd\t-n, --rebind [interface]',
  '       dhcpcd\t-k, --release [interface]',
  '       dhcpcd\t-U, --dumplease interface',
  '       dhcpcd\t--version',
  '       dhcpcd\t-x, --exit [interface]',
];

// if-options.h 的 IF_OPTS：後面有冒號的要參數
const IF_OPTS = '146bc:de:f:gh:i:j:kl:m:no:pqr:s:t:u:v:wxy:z:ABC:DEF:GHI:JKLMNO:PQ:S:TUVW:X:Z:';
const SHORT = (() => { const m = {}; for (let k = 0; k < IF_OPTS.length; k++) { const c = IF_OPTS[k]; if (c === ':') continue; m[c] = IF_OPTS[k + 1] === ':' ? 1 : 0; } return m; })();
// if-options.c 的 cf_options（長選項 → 短選項；2 是可有可無的參數）
const LONG = {
  background: ['b', 0], script: ['c', 1], debug: ['d', 0], env: ['e', 1], config: ['f', 1], reconfigure: ['g', 0], hostname: ['h', 2],
  vendorclassid: ['i', 2], logfile: ['j', 1], release: ['k', 0], leasetime: ['l', 1], metric: ['m', 1], rebind: ['n', 0], option: ['o', 1],
  persistent: ['p', 0], quiet: ['q', 0], request: ['r', 2], inform: ['s', 2], inform6: ['inform6', 2], timeout: ['t', 1], userclass: ['u', 1],
  vendor: ['v', 1], waitip: ['w', 2], exit: ['x', 0], reboot: ['y', 1], allowinterfaces: ['z', 1], noarp: ['A', 0], nobackground: ['B', 0],
  nohook: ['C', 1], duid: ['D', 2], lastlease: ['E', 0], fqdn: ['F', 2], nogateway: ['G', 0], xidhwaddr: ['H', 0], clientid: ['I', 2],
  broadcast: ['J', 0], nolink: ['K', 0], noipv4ll: ['L', 0], manager: ['M', 0], master: ['M', 0], renew: ['N', 0], nooption: ['O', 1],
  printpidfile: ['P', 0], require: ['Q', 1], static: ['S', 1], test: ['T', 0], dumplease: ['U', 0], variables: ['V', 0], whitelist: ['W', 1],
  blacklist: ['X', 1], denyinterfaces: ['Z', 1], oneshot: ['1', 0], ipv4only: ['4', 0], ipv6only: ['6', 0], ipv4: ['ipv4', 0], ipv6: ['ipv6', 0],
  inactive: ['inactive', 0],
};
// 模擬裡會照著做的選項；其他的接受（參數照樣要給），但沒有作用
const DOES = new Set('146bBdkntxNUwqLAGKPy1Tp'.split('').concat(['ipv4', 'ipv6']));

/**
 * 照 glibc 的 getopt_long 拆參數。回傳 { err（glibc 印的那一行）, o（選項）, ifs（網卡）, unsup（沒有模擬的選項） }
 */
export function dhcpcdParse(argv) {
  const o = { t: 30, reboot: 5 }, ifs = [], unsup = [];
  const set = (c, arg, name) => {
    if (c === '4') { o.v4only = true; o.v6only = false; }
    else if (c === '6') { o.v6only = true; o.v4only = false; }
    else if (c === 'b') o.bg = true;
    else if (c === 'B') o.nobg = true;
    else if (c === 'd') o.debug = true;
    else if (c === 'q') o.quiet = true;
    else if (c === 'k') o.sig = 'ALRM';
    else if (c === 'n') o.sig = 'HUP';
    else if (c === 'x') o.sig = 'TERM';
    else if (c === 'N') o.sig = 'USR1';
    else if (c === 'U') o.dump = true;
    else if (c === 'P') o.pidfile = true;
    else if (c === 'w') { o.wait = arg === '4' ? 4 : arg === '6' ? 6 : 1; }
    else if (c === '1') o.oneshot = true;
    else if (c === 'L') o.noll = true;
    else if (c === 'A') { o.noarp = true; o.noll = true; } // noarp 連 IPv4LL 一起關掉（IPv4LL 要 ARP）
    else if (c === 'G') o.nogw = true;
    else if (c === 'K') o.nolink = true;
    else if (c === 'T') o.test = true;
    else if (c === 'p') o.persistent = true;
    else if (c === 't' || c === 'y') {
      const n = /^\d+$/.test(arg) ? +arg : NaN;
      if (!(n >= 0 && n <= 2147483647)) return `failed to convert ${c === 't' ? 'timeout' : 'reboot'} ${arg}`;
      if (c === 't') o.t = n; else o.reboot = n;
    }
    if (!DOES.has(c) && !unsup.includes(name)) unsup.push(name);
    return '';
  };
  for (let k = 0; k < argv.length; k++) {
    const a = argv[k];
    if (a === '--') { ifs.push(...argv.slice(k + 1)); break; }
    if (a.startsWith('--')) {
      const eq = a.indexOf('='), name = a.slice(2, eq < 0 ? undefined : eq), val = eq < 0 ? null : a.slice(eq + 1);
      let key = LONG[name] ? name : null;
      if (!key) {
        const cand = Object.keys(LONG).filter((x) => x.startsWith(name));
        const uniq = [...new Set(cand.map((x) => LONG[x][0]))];
        if (!cand.length || !name) return { err: `dhcpcd: unrecognized option '${a.slice(0, eq < 0 ? undefined : eq)}'`, o, ifs, unsup };
        if (uniq.length > 1) return { err: `dhcpcd: option '--${name}' is ambiguous; possibilities:${cand.map((x) => ` '--${x}'`).join('')}`, o, ifs, unsup };
        key = cand[0];
      }
      const [c, has] = LONG[key];
      let arg = null;
      if (has === 0 && val != null) return { err: `dhcpcd: option '--${key}' doesn't allow an argument`, o, ifs, unsup };
      if (has === 1) { if (val != null) arg = val; else if (k + 1 < argv.length) arg = argv[++k]; else return { err: `dhcpcd: option '--${key}' requires an argument`, o, ifs, unsup }; }
      if (has === 2) arg = val;
      const bad = set(c, arg, '--' + key);
      if (bad) return { bad, o, ifs, unsup };
      continue;
    }
    if (a.startsWith('-') && a.length > 1) {
      for (let j = 1; j < a.length; j++) {
        const c = a[j];
        if (!(c in SHORT)) return { err: `dhcpcd: invalid option -- '${c}'`, o, ifs, unsup };
        let arg = null;
        if (SHORT[c]) {
          if (j + 1 < a.length) arg = a.slice(j + 1);
          else if (k + 1 < argv.length) arg = argv[++k];
          else return { err: `dhcpcd: option requires an argument -- '${c}'`, o, ifs, unsup };
          const bad = set(c, arg, '-' + c);
          if (bad) return { bad, o, ifs, unsup };
          break;
        }
        const bad = set(c, arg, '-' + c);
        if (bad) return { bad, o, ifs, unsup };
      }
      continue;
    }
    ifs.push(a);
  }
  return { o, ifs, unsup };
}

const fnv = (s) => { let h = 0x811c9dc5; for (let k = 0; k < s.length; k++) { h ^= s.charCodeAt(k); h = Math.imul(h, 0x01000193) >>> 0; } return h >>> 0; };
const hx = (n) => n.toString(16).padStart(2, '0');
/** 0 到 1 之間（同一台、同一刻、同一個用途一樣） */
const rnd = (seed) => fnv(seed) / 4294967296;

/** DUID-LLT（duid.c 的 duid_make：類型 1、硬體類型 1、2000-01-01 起算的秒數、MAC），第一次執行時產生，存在 /var/lib/dhcpcd/duid */
export function duidLlt(t, mac) {
  const b = [0, 1, 0, 1, (t >>> 24) & 255, (t >>> 16) & 255, (t >>> 8) & 255, t & 255];
  return [...b.map(hx), ...String(mac || '00:00:00:00:00:00').toLowerCase().split(':')].join(':');
}
/** IAID：MAC 的最後 4 個位元組 */
export const iaidOf = (mac) => String(mac || '00:00:00:00:00:00').toLowerCase().split(':').slice(-4).join(':');

/** pidfile 與控制 socket 的名字（defs.h 的 PIDFILE / CONTROLSOCKET）：只寫一張網卡才是那張網卡的，-4 / -6 再加上 -4 / -6 */
export const keyOf = (o, ifs) => (ifs.length === 1 ? ifs[0] + (o.v4only ? '-4' : o.v6only ? '-6' : '') : '');
export const pidPath = (key) => `/run/dhcpcd/${key ? key + '.' : ''}pid`;

/** 租約檔的名字（dhcp-common.c 的 dhcp_set_leasefile，在 /var/lib/dhcpcd/ 底下，後面接 .lease）：Wi-Fi 的後面再接 -<SSID> */
export const leaseName = (i) => i.id + (i.bind && i.bind.t === 'wlan' && i.wifi && i.wifi.ssid ? '-' + i.wifi.ssid : '');
/**
 * 租約檔到 until 為止的樣子。file[名字] = { ip, bits, gw, dns, srv, len, t（寫入的時刻） }；
 * rec.fops：排好的寫入與刪除 [{ t, k（名字）, v（null 是刪除） }]；rec.fkey[網卡]：名字。
 * renews(網卡, 檔案)：這張網卡還在正常續約 —— 每過租期的一半（T1）續約一次、重寫一次
 */
export function leaseSync(file, rec, until, renews) {
  const put = (x) => { if (x.v) file[x.k] = { ...x.v, t: x.t }; else delete file[x.k]; };
  const fops = rec.fops || [];
  fops.filter((x) => x.t <= until).forEach(put);
  rec.fops = fops.filter((x) => x.t > until);
  for (const [n, k] of Object.entries(rec.fkey || {})) {
    const f = file[k], half = f ? Math.floor(f.len / 2) : 0;
    if (half > 0 && until > f.t && renews(n, f)) f.t += half * Math.floor((until - f.t) / half);
  }
}
/** 還可以拿來 INIT-REBOOT 的舊租約：檔案還在、還沒過期（dhcp_start1 拿檔案的修改時間比；開始之前最多等 1 秒） */
export const leaseLive = (file, k, now) => (file[k] && file[k].t + file[k].len > now + 1.01 ? file[k] : null);

/**
 * IPv4 的過程（dhcp.c），從 ts 開始。E(時刻, 訊息, 優先度, 其他)：
 *   bind：綁定的理由（-U 的 reason），那一刻寫租約檔；lost：刪掉租約檔；drop：網卡上的位址也拿掉；ready4：有能用的位址了
 * v = { ok, ip, bits, gw, srv, len, had（網卡上原本的位址）, ll（IPv4LL 位址）, old（還沒過期的舊租約）, running（已經在跑，-n）, llOn（正在用 IPv4LL） }
 */
export function dhcpcdV4(E, n, v, o, seed, ts) {
  const R = (k) => rnd(`${seed}|${n}|${k}`), old = o.reboot > 0 ? v.old : null;
  const routes = (t, l, verb = 'adding route to', def = 'adding default route via') => {
    E(t, `${n}: ${verb} ${fmtIp(netOf(l.ip, l.bits))}/${l.bits}`);
    if (l.gw != null && !o.nogw) E(t, `${n}: ${def} ${fmtIp(l.gw)}`);
  };
  const unroute = (t) => { if (v.running && old) routes(t, old, 'deleting route to', 'deleting default route via'); };
  // ACK 到了：網卡上已經有這個位址（NetworkManager 放的）就沒辦法做 ARP 的重複位址偵測，馬上 bind（dhcp_arp_address）
  const bind = (t, why) => {
    const on = v.had === v.ip;
    let tl = t;
    if (!on && !o.noarp) {
      E(tl, `${n}: probing address ${fmtIp(v.ip)}/${v.bits}`);
      // RFC 5227：PROBE_WAIT 0 – 1 秒，三個探測之間 1 – 2 秒，最後 ANNOUNCE_WAIT 2 秒
      tl += R('p0') + (1 + R('p1')) + (1 + R('p2')) + 2;
    }
    // 探測過的，state 變成 DHS_PROBE，理由就不是 REBOOT 了
    E(tl, `${n}: leased ${fmtIp(v.ip)} for ${v.len} seconds`, 6, { ready4: true, bind: on || o.noarp ? why : 'BOUND' });
    if (!(v.running && old && old.ip === v.ip)) routes(tl, v);
  };
  const ipv4ll = (tp) => {
    if (v.ll == null || o.noll || v.llOn) return;
    // 照 RFC 3927 / 5227 探測過才用
    E(tp, `${n}: probing for an IPv4LL address`);
    const tu = tp + R('l0') + (1 + R('l1')) + (1 + R('l2')) + 2;
    E(tu, `${n}: using IPv4LL address ${fmtIp(v.ll)}`, 6, { ready4: true, ll: true });
    E(tu, `${n}: adding route to 169.254.0.0/16`);
    if (!o.nogw) E(tu, `${n}: adding default route`);
  };
  const discover = (t, first = true) => {
    E(t, `${n}: soliciting a DHCP lease`);
    if (v.ok) {
      const to = t + 0.004 + R('off') * 0.01;
      E(to, `${n}: offered ${fmtIp(v.ip)} from ${fmtIp(v.srv)}`);
      bind(to + 0.012, 'BOUND');
    } else if (first) ipv4ll(t + o.reboot); // DISCOVER 沒有回應：ifo->reboot（預設 5 秒）之後開始 IPv4LL
  };
  if (!old) { discover(ts); return; }
  // INIT-REBOOT：有還沒過期的舊租約，直接送 DHCPREQUEST
  E(ts, `${n}: rebinding lease of ${fmtIp(old.ip)}`);
  const tr = ts + 0.004 + R('off') * 0.01;
  if (v.ok && v.ip === old.ip) bind(tr, v.running ? 'RENEW' : 'REBOOT');
  else if (v.ok) {
    E(tr, `${n}: NAK: from ${fmtIp(v.srv)}`, 4, { lost: true });
    unroute(tr);
    discover(tr + 0.001);
  } else {
    // 沒有回應：同一刻排了 ipv4ll_start 與 dhcp_expire，先排的先做；之後的 dhcp_discover 再排一次 IPv4LL，但已經在跑了
    const te = ts + o.reboot;
    ipv4ll(te);
    E(te + 0.0002, `${n}: DHCP lease expired`, 3, { lost: true, drop: true });
    unroute(te + 0.0002);
    discover(te + 0.0004, false);
  }
}

/**
 * 要位址的過程（相對秒數的事件）：
 * x = { ifaces: [{ id, mac, link, v4: dhcpcdV4 的 v | null, v6: { ll, ra, routers, slaac, prefixes, dhcp } | null }], o, seed }
 * 回傳 { ev: [{ t, m, p（6 info、4 warning、3 err）, mgr（manager 寫的）, n（哪張網卡的 IPv4）, ready4, ready6, bind, lost, drop }] }
 */
export function dhcpcdPlan(x) {
  const { o, seed } = x, ev = [];
  const E = (t, m, p = 6, more = {}) => ev.push({ t, m, p, mgr: true, ...more });
  ev.push({ t: 0, m: 'dhcpcd-10.0.6 starting', p: 6, mgr: false });
  E(0.004, 'dev: loaded udev');
  let duid = false;
  for (const i of x.ifaces) {
    const n = i.id;
    if (!i.link && !o.nolink) { E(0.006, `${n}: waiting for carrier`); continue; }
    if (!duid) { E(0.006, `DUID ${i.duid}`); duid = true; }
    E(0.006, `${n}: IAID ${iaidOf(i.mac)}`);
    const R = (k) => rnd(`${seed}|${n}|${k}`);
    // IPv4：DHCPCD_INITIAL_DELAY 先等 0 – 1 秒，再 DISCOVER
    if (!o.v6only && i.v4) {
      dhcpcdV4((t, m, p, more) => E(t, m, p, { n, ...more }), n, i.v4, o, seed, 0.01 + R('d4'));
    }
    // IPv6：Router Solicitation 先等 0 – 1 秒（MAX_RTR_SOLICITATION_DELAY），之後每 4 秒一次，第四次之後放棄
    if (!o.v4only && i.v6) {
      const v = i.v6, tr = 0.01 + R('d6');
      E(tr, `${n}: soliciting an IPv6 router`);
      if (!v.ra) E(tr + 12, `${n}: no IPv6 Routers available`, 4);
      else {
        let t = tr + 0.05 + R('ra') * 0.45; // 路由器收到 RS：0 – 0.5 秒之內回 RA（MAX_RA_DELAY_TIME）
        for (const r of v.routers) { E(t, `${n}: Router Advertisement from ${r}`); t += 0.002; }
        // 位址已經在網卡上（NetworkManager 的 SLAAC），不是 tentative：加上去就算能用
        for (const a of v.slaac) E(t, `${n}: adding address ${a}`, 6, { ready6: true });
        for (const p of v.prefixes) E(t, `${n}: adding route to ${p}`);
        if (!o.nogw) for (const r of v.routers) E(t, `${n}: adding default route via ${r}`);
        const d = v.dhcp;
        if (d && d.stateful) {
          E(t + 0.003, `${n}: soliciting a DHCPv6 lease`);
          if (d.ok) {
            E(t + 0.012, `${n}: ADV ${d.addr} from ${d.from}`);
            E(t + 0.022, `${n}: REPLY6 received from ${d.from}`);
            E(t + 0.022, `${n}: adding address ${d.addr}/128`, 6, { ready6: true });
            E(t + 0.022, `${n}: renew in ${d.t1}, rebind in ${d.t2}, expire in ${d.valid} seconds`);
          }
        } else if (d) {
          E(t + 0.003, `${n}: requesting DHCPv6 information`);
          if (d.ok) { E(t + 0.012, `${n}: REPLY6 received from ${d.from}`); E(t + 0.012, `${n}: refresh in 86400 seconds`); }
        }
      }
    }
  }
  ev.sort((a, b) => a.t - b.t);
  return { ev };
}

/**
 * 什麼時候回到提示字元（dhcpcd_daemonise）：-b 馬上、-B 永遠不會；
 * 其他的等到第一個能用的位址（-4 只算 IPv4、-6 只算 IPv6、--waitip=4 / 6 指定一種），都沒有的話 -t 秒（0 是一直等）
 * 回傳 { at, why: 'ip' | 'bg' | 'timeout' | 'carrier' | 'never' }
 */
export function dhcpcdWhen(ev, o, manager, anyLink) {
  if (o.bg) return { at: 0, why: 'bg' };
  if (o.nobg) return { at: Infinity, why: 'never' };
  if (manager && !anyLink && !o.wait) return { at: 0.008, why: 'carrier' };
  const want = o.wait === 4 || o.v4only ? 4 : o.wait === 6 || o.v6only ? 6 : 0;
  const hit = ev.find((e) => (want !== 6 && e.ready4) || (want !== 4 && e.ready6));
  if (hit) return { at: hit.t, why: 'ip' };
  return o.t > 0 ? { at: o.t, why: 'timeout' } : { at: Infinity, why: 'never' };
}

/** dhcpcd -U：script.c 的 script_dump（make_env 的 reason / interface / protocol，dhcp_env 拿掉 new_ 的變數，選項照編號） */
export function dhcpcdDump(l) {
  const out = [`reason=${l.reason}`, `interface=${l.iface}`, 'protocol=dhcp', `ip_address=${fmtIp(l.ip)}`, `subnet_cidr=${l.bits}`];
  out.push(`broadcast_address=${fmtIp(bcastOf(l.ip, l.bits))}`, `network_number=${fmtIp(netOf(l.ip, l.bits))}`, `subnet_mask=${fmtMask(l.bits)}`);
  if (l.gw != null) out.push(`routers=${fmtIp(l.gw)}`);
  if (l.dns && l.dns.length) out.push(`domain_name_servers=${l.dns.map(fmtIp).join(' ')}`);
  out.push(`dhcp_lease_time=${l.len}`, 'dhcp_message_type=5', `dhcp_server_identifier=${fmtIp(l.srv)}`, `dhcp_renewal_time=${Math.floor(l.len / 2)}`, `dhcp_rebinding_time=${Math.floor((l.len * 7) / 8)}`);
  return out;
}

/** 網卡的 IPv6 狀態給 dhcpcdPlan 用（engine 的 i.rt.v6；關卡沒有開 IPv6 的時候核心一樣有 link-local，只是收不到 RA） */
export function v6Facts(i, pref, valid) {
  const v = i.rt.v6;
  if (!v) return { ra: null };
  if (v.ll == null) return null;
  if (!v.ra) return { ra: null };
  const routers = (v.routers && v.routers.length ? v.routers.map((r) => r.ll) : [fmtIp6(v.gw)]).filter(Boolean);
  const slaac = v.addrs.filter((a) => a.src === 'slaac').map((a) => `${fmtIp6(a.ip)}/${a.bits}`);
  const pfx = new Set(v.addrs.filter((a) => a.src === 'slaac').map((a) => `${fmtIp6(net6(a.ip, 64))}/64`));
  if (v.ra.prefix != null && v.ra.bits && !v.ra.noPfx) pfx.add(`${fmtIp6(net6(v.ra.prefix, v.ra.bits))}/${v.ra.bits}`);
  let dhcp = null;
  if (v.ra.M || v.ra.O) {
    const by = v.dhcp && (v.dhcp.relay || v.dhcp.server), r = (v.routers || []).find((x) => x.dev === by);
    const a = v.addrs.find((x) => x.src === 'dhcp6');
    dhcp = { stateful: !!v.ra.M, ok: !!(v.dhcp && v.dhcp.ok && (!v.ra.M || a)), from: r ? r.ll : routers[0], addr: a ? fmtIp6(a.ip) : '', t1: Math.floor(pref / 2), t2: Math.floor(pref * 0.8), valid };
  }
  return { ra: true, routers, slaac, prefixes: [...pfx], dhcp };
}
