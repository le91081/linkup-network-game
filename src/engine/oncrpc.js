// ONC RPC（RFC 5531）：Ubuntu 24.04 主機上的 rpcbind 1.2.6（1.2.6-7ubuntu2）、rpc.mountd 與 rpc.statd（nfs-utils 2.6.4）、核心的 nfsd 與 lockd
// 怎麼登記、聽哪些埠、怎麼回一個呼叫。主機的 rpcinfo / showmount 與 nmap 的 rpcinfo / rpc-grind 都問這裡。
//
// 誰跑 rpcbind：NFS 伺服器（nfs-kernel-server），與 NFS 用戶端（nfs-common 相依 rpcbind；rpcbind.socket 開機就聽 0.0.0.0:111 與 [::]:111）。
//
// rpcbind 的兩份清單（照 rpcbind.c 的 init_transport 與 rpcb_svc_com.c 的 map_set）：
//   rbl（版本 3 / 4 的 DUMP、GETADDR）：rpcbind 照 /etc/netconfig 的順序（local，之後 udp、tcp、udp6、tcp6）登記自己，每一筆插在最前面
//     （udp / tcp 多一筆版本 2）；之後別的程式登記的接在最後面。
//   pml（版本 2 的 DUMP、GETPORT）：rpcbind 自己的 udp 2 / 3 / 4、tcp 2 / 3 / 4 也是插在最前面（所以印出來是 tcp 4、3、2，udp 4、3、2），
//     別的程式登記的只收 netid 是 udp / tcp 的（add_pmaplist），接在後面。
// NFS 伺服器開機時登記的順序：rpc.statd 與 rpc.mountd（nfs-server.service 一起拉起來，誰先登記看開機，這裡照主機的雜湊），
//   rpc.nfsd 寫 portlist 的時候核心登記 nfs 3、4 與 nfs_acl 3（先 tcp6 再 tcp：getaddrinfo 的被動位址 IPv6 在前），
//   寫 threads 的時候 lockd 起來登記 nlockmgr 1、3、4（udp、tcp、udp6、tcp6）。
//   nfs.conf 的預設：nfsd 只開 TCP、版本 3 與 4（NFSv2 關著，所以沒有 nfs 2、nfs_acl 2）；mountd 照 rpcmisc.c 的預設 UDP 與 TCP 都開、
//   版本 1、2、3 都登記（它的 nfs_version 預設三個都有）。
// 埠：rpc.mountd 每個版本 × 每個 netconfig 各綁一個隨機的埠（svc_create_nconf_rand_port：bind 埠 0，ip_local_port_range 32768–60999），
//   rpc.statd 四個，lockd 四個（核心挑的）；rpc.statd 另外有一個送 SM_NOTIFY 用的 UDP 保留埠（statd_get_socket 的 bindresvport：600 + pid % 424）。
// owner（rpcinfo 的最後一欄）：root 的程式與核心是 superuser；rpc.statd 降了權限才登記，所以是 statd 帳號的 UID。
import { hash } from './sim/core.js';
import { daemonsOf, uidTable, bootOf } from './procs.js';

const C = String.fromCharCode;
export const be32 = (n) => C((n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
export const u32 = (b, i) => (i + 4 > b.length ? -1 : (((b.charCodeAt(i) & 255) << 24) | ((b.charCodeAt(i + 1) & 255) << 16) | ((b.charCodeAt(i + 2) & 255) << 8) | (b.charCodeAt(i + 3) & 255)) >>> 0);
/** XDR 的字串 / opaque：長度、內容、補到 4 的倍數 */
export const xstr = (s) => be32(s.length) + s + '\0'.repeat((4 - (s.length % 4)) % 4);
/** XDR 的讀取：讀過頭是 null（svc_getargs 失敗：GARBAGE_ARGS） */
export function xdrReader(b, p = 0) {
  const r = {
    p,
    u32() { if (r.p + 4 > b.length) throw RangeError('xdr'); const v = u32(b, r.p); r.p += 4; return v; },
    str(max = 1024) { const n = r.u32(); if (n > max || r.p + n > b.length) throw RangeError('xdr'); const s = b.slice(r.p, r.p + n); r.p += n + ((4 - (n % 4)) % 4); if (r.p > b.length) throw RangeError('xdr'); return s; },
    left: () => b.length - r.p,
  };
  return r;
}

export const PROG = { PMAP: 100000, NFS: 100003, MOUNT: 100005, NLM: 100021, STATUS: 100024, NFS_ACL: 100227 };
/** /etc/rpc（netbase 6.4）：rpcinfo 的 getrpcbynumber / getrpcbyname */
const ETC_RPC_TEXT = `portmapper 100000 portmap sunrpc rpcbind
rstatd 100001 rstat rstat_svc rup perfmeter
rusersd 100002 rusers
nfs 100003 nfsprog
ypserv 100004 ypprog
mountd 100005 mount showmount
ypbind 100007
walld 100008 rwall shutdown
yppasswdd 100009 yppasswd
etherstatd 100010 etherstat
rquotad 100011 rquotaprog quota rquota
sprayd 100012 spray
3270_mapper 100013
rje_mapper 100014
selection_svc 100015 selnsvc
database_svc 100016
rexd 100017 rex
alis 100018
sched 100019
llockmgr 100020
nlockmgr 100021
x25.inr 100022
statmon 100023
status 100024
bootparam 100026
ypupdated 100028 ypupdate
keyserv 100029 keyserver
tfsd 100037
nsed 100038
nsemntd 100039
ypxfrd 100069
nfs_acl 100227
pcnfsd 150001
amd 300019 amq
sgi_fam 391002
ugidd 545580417
fypxfrd 600100069 freebsd-ypxfrd
bwnfsd 788585389`;
export const ETC_RPC = ETC_RPC_TEXT.split('\n').map((l) => { const [name, n, ...al] = l.split(' '); return { name, n: +n, al }; });
export const rpcByNumber = (n) => ETC_RPC.find((e) => e.n === n) || null;
export const rpcByName = (s) => ETC_RPC.find((e) => e.name === s || e.al.includes(s)) || null;

const NETCONFIG = ['udp', 'tcp', 'udp6', 'tcp6'];
/** 全域位址（universal address）：0.0.0.0.p1.p2、::.p1.p2；local 是 rpcbind 的 unix socket */
export const uaddrOf = (netid, port, ip = null) => (netid === 'local' ? '/run/rpcbind.sock' : `${ip != null ? ip : netid.endsWith('6') ? '::' : '0.0.0.0'}.${port >> 8}.${port & 255}`);
/** 全域位址的埠；看不懂是 -1 */
export function uaddrPort(ua) {
  const m = String(ua).match(/\.(\d+)\.(\d+)$/);
  return m && +m[1] < 256 && +m[2] < 256 ? (+m[1] << 8) | +m[2] : -1;
}

/** 這台主機有沒有跑 rpcbind：NFS 伺服器，或掛了 NFS 的用戶端（nfs-common 帶著 rpcbind） */
export const hasRpcbind = (dev) => !!dev && dev.kind === 'host' && daemonsOf(dev).includes('rpcbind');

/**
 * 這台主機上 RPC 服務的 socket（沒有 rpcbind 是 null）：
 * { nfs, mountd: [{ vers, netid, port }], statd: [{ netid, port }], notify（statd 的保留埠）, lockd: [{ netid, port }] }
 */
export function rpcSocks(dev) {
  if (!hasRpcbind(dev)) return null;
  const nfs = daemonsOf(dev).includes('nfsd');
  if (!nfs) return { nfs: false, mountd: [], statd: [], notify: null, lockd: [] };
  const used = new Set([111, 2049]);
  const eph = (tag) => {
    let p = 32768 + (hash(`${dev.id}:rpc:${tag}`) % 28232);
    while (used.has(p)) p = p >= 60999 ? 32768 : p + 1;
    used.add(p);
    return p;
  };
  const mountd = [1, 2, 3].flatMap((vers) => NETCONFIG.map((netid) => ({ vers, netid, port: eph(`mountd${vers}${netid}`) })));
  const statd = NETCONFIG.map((netid) => ({ netid, port: eph(`statd${netid}`) }));
  const lockd = NETCONFIG.map((netid) => ({ netid, port: eph(`lockd${netid}`) }));
  // bindresvport：從 600 + pid % 424 開始找沒人用的（這裡用主機的雜湊代替 pid）
  return { nfs, mountd, statd, notify: 600 + (hash(`${dev.id}:statd-resv`) % 424), lockd };
}

/**
 * rpcbind 的兩份清單：rbl = [{ prog, vers, netid, addr, owner }]（版本 3 / 4 的 DUMP 照這個順序）、pml = [{ prog, vers, prot, port }]（版本 2）。
 * state 有給的話，扣掉之後被 UNSET 拿掉的（state.dyn.rpcbUnset[設備]：rpcinfo -d）。Ubuntu 的 rpcbind 帶著 -w（warm start）：
 * 重新啟動時把當時的清單存進 /run/rpcbind 再讀回來，拿掉的不會回來；/run 是 tmpfs，主機重新開機才恢復
 */
export function rpcbLists(dev, state = null) {
  const L = bootLists(dev);
  if (!L) return null;
  const b = bootOf(state, dev.id), gone = ((state && state.dyn && state.dyn.rpcbUnset && state.dyn.rpcbUnset[dev.id]) || []).filter((u) => u.b === b);
  if (!gone.length) return L;
  const hit = (e, u) => e.prog === u.prog && e.vers === u.vers;
  // map_unset：同一個程式與版本、netid 一樣（netid 是空的就是全部）；del_pmaplist：netid 是 udp / tcp 的拿掉那個協定的，空的全部拿掉
  const rbl = L.rbl.filter((e) => !gone.some((u) => hit(e, u) && (!u.netid || u.netid.toLowerCase() === e.netid.toLowerCase())));
  const pml = L.pml.filter((e) => !gone.some((u) => hit(e, u) && (!u.netid || (u.netid === 'udp' && e.prot === 17) || (u.netid === 'tcp' && e.prot === 6))));
  return { ...L, rbl, pml };
}
/**
 * RPCBPROC_UNSET（map_unset）：拿掉這個程式與版本的登記（netid 是空的就是每一個 transport）。
 * 只有 superuser 或登記的那個 owner 可以拿；碰到別人的回 false。一筆都沒有也算成功（rpcbind 的註解：not there or able to unset）
 */
export function rpcbUnset(state, dev, prog, vers, netid, owner) {
  const L = rpcbLists(dev, state);
  if (!L || !owner) return false;
  const mine = L.rbl.filter((e) => e.prog === prog && e.vers === vers && (!netid || netid.toLowerCase() === e.netid.toLowerCase()));
  if (owner !== 'superuser' && mine.some((e) => e.owner !== owner)) return false;
  if (mine.length) ((state.dyn.rpcbUnset ||= {})[dev.id] ||= []).push({ prog, vers, netid: netid || '', b: bootOf(state, dev.id) });
  return true;
}
function bootLists(dev) {
  const s = rpcSocks(dev);
  if (!s) return null;
  let rbl = [], pml = [];
  const head = (e) => { rbl = [e, ...rbl]; };
  // rpcbind 自己：local、udp、tcp、udp6、tcp6；每一筆插在最前面
  for (const netid of ['local', ...NETCONFIG]) {
    const addr = uaddrOf(netid, 111);
    if (netid === 'udp' || netid === 'tcp') {
      const prot = netid === 'udp' ? 17 : 6;
      pml = [{ prog: PROG.PMAP, vers: 4, prot, port: 111 }, { prog: PROG.PMAP, vers: 3, prot, port: 111 }, { prog: PROG.PMAP, vers: 2, prot, port: 111 }, ...pml];
      head({ prog: PROG.PMAP, vers: 2, netid, addr, owner: 'superuser' });
    }
    head({ prog: PROG.PMAP, vers: 3, netid, addr, owner: 'superuser' });
    head({ prog: PROG.PMAP, vers: 4, netid, addr, owner: 'superuser' });
  }
  // 別的程式：map_set 接在最後面；udp / tcp 的也放進 pml
  const set = (prog, vers, netid, port, owner) => {
    rbl.push({ prog, vers, netid, addr: uaddrOf(netid, port), owner });
    if (netid === 'udp' || netid === 'tcp') pml.push({ prog, vers, prot: netid === 'udp' ? 17 : 6, port });
  };
  if (s.nfs) {
    const statdUid = String(uidTable(dev).statd ?? 0);
    const statd = () => { for (const x of s.statd) set(PROG.STATUS, 1, x.netid, x.port, statdUid); };
    const mountd = () => { for (const x of s.mountd) set(PROG.MOUNT, x.vers, x.netid, x.port, 'superuser'); };
    if (hash(`${dev.id}:boot-order`) & 1) { statd(); mountd(); } else { mountd(); statd(); }
    for (const netid of ['tcp6', 'tcp']) { set(PROG.NFS, 3, netid, 2049, 'superuser'); set(PROG.NFS, 4, netid, 2049, 'superuser'); set(PROG.NFS_ACL, 3, netid, 2049, 'superuser'); }
    for (const x of s.lockd) for (const vers of [1, 3, 4]) set(PROG.NLM, vers, x.netid, x.port, 'superuser');
  }
  return { rbl, pml, socks: s };
}

/** 這個埠（netid 是收到的 transport）上是哪一個 RPC 程式在聽：'rpcbind'、'mountd'、'statd'、'notify'、'lockd'、'nfsd' 或 null */
export function rpcDaemonAt(dev, proto, port, v6 = false) {
  const s = rpcSocks(dev);
  if (!s) return null;
  if (port === 111) return 'rpcbind';
  const netid = proto + (v6 ? '6' : '');
  if (s.nfs && port === 2049 && proto === 'tcp') return 'nfsd';
  if (s.mountd.some((x) => x.netid === netid && x.port === port)) return 'mountd';
  if (s.statd.some((x) => x.netid === netid && x.port === port)) return 'statd';
  if (!v6 && proto === 'udp' && port === s.notify) return 'notify';
  if (s.lockd.some((x) => x.netid === netid && x.port === port)) return 'lockd';
  return null;
}

// ───────────────────────── 回一個呼叫 ─────────────────────────
// 每個程式服務的程式與版本（libtirpc 的 svc_getreq_common / 核心的 svc_process_common：程式在、版本不對回 PROG_MISMATCH 與最低、最高版本）
const SERVES = {
  rpcbind: { [PROG.PMAP]: [2, 3, 4] },
  mountd: { [PROG.MOUNT]: [1, 2, 3] },
  statd: { [PROG.STATUS]: [1] },
  lockd: { [PROG.NLM]: [1, 3, 4] },
  nfsd: { [PROG.NFS]: [3, 4], [PROG.NFS_ACL]: [3] },
};
const KERNEL = new Set(['lockd', 'nfsd']);
// 核心的 nfsd 對關掉的版本（NFSv2）也回 PROG_MISMATCH，最低、最高版本照開著的算（nfsd_init_request）
const reply = (xid) => xid + be32(1);
const accepted = (xid, stat, rest = '') => reply(xid) + be32(0) + be32(0) + be32(0) + be32(stat) + rest; // MSG_ACCEPTED、verifier AUTH_NULL
const denied = (xid, rest) => reply(xid) + be32(1) + rest;
export const ACCEPT = { SUCCESS: 0, PROG_UNAVAIL: 1, PROG_MISMATCH: 2, PROC_UNAVAIL: 3, GARBAGE_ARGS: 4, SYSTEM_ERR: 5 };
export const AUTH = { BADCRED: 1, REJECTEDCRED: 2, TOOWEAK: 5 };

/** 解開一個呼叫的標頭：{ xid, rpcvers, prog, vers, proc, flavor, args（參數開始的位置） }；不是呼叫是 null */
export function rpcCall(q) {
  if (q.length < 24 || u32(q, 4) !== 0) return null;
  const r = xdrReader(q, 8);
  try {
    const rpcvers = r.u32(), prog = r.u32(), vers = r.u32(), proc = r.u32();
    const flavor = r.u32(), cred = r.str(400), vf = r.u32(), verf = r.str(400);
    return { xid: q.slice(0, 4), rpcvers, prog, vers, proc, flavor, cred, vflavor: vf, verf, args: r.p };
  } catch { return { xid: q.slice(0, 4), bad: true }; }
}
/** 一個呼叫（不含 TCP 的 record marking）的位元組 */
export function rpcCallBytes(xid, prog, vers, proc, args = '', cred = null) {
  const c = cred ? be32(1) + xstr(cred) : be32(0) + be32(0);
  return be32(xid) + be32(0) + be32(2) + be32(prog) + be32(vers) + be32(proc) + c + be32(0) + be32(0) + args;
}
/** AUTH_SYS 的認證：stamp、機器名稱、uid、gid、補充群組 */
export const authSys = (stamp, machine, uid, gid, gids = []) => be32(stamp) + xstr(machine) + be32(uid) + be32(gid) + be32(gids.length) + gids.map(be32).join('');

/**
 * 解開一個回應：{ xid, ok（SUCCESS）, stat（accept_stat）, low, high（PROG_MISMATCH）, denied: 'rpc' | 'auth', auth, body（結果開始的位置） }
 */
export function rpcReply(b) {
  if (b.length < 12 || u32(b, 4) !== 1) return null;
  const xid = u32(b, 0), rs = u32(b, 8);
  if (rs === 1) {
    const why = u32(b, 12);
    return why === 0 ? { xid, denied: 'rpc', low: u32(b, 16), high: u32(b, 20) } : { xid, denied: 'auth', auth: u32(b, 16) };
  }
  const vlen = u32(b, 16), p = 20 + vlen + ((4 - (vlen % 4)) % 4), stat = u32(b, p);
  return { xid, ok: stat === 0, stat, ...(stat === 2 ? { low: u32(b, p + 4), high: u32(b, p + 8) } : {}), body: p + 4 };
}

/**
 * 主機上的 RPC 程式收到一個呼叫（q 不含 record marking），回應的位元組；null 是不回（不是呼叫、CALLIT 沒開 remote calls、送通知的 socket）。
 * who：rpcDaemonAt 的結果；x = { dev, state, netid（收到的 transport：udp / tcp / udp6 / tcp6）, src（呼叫的位址，數字）, sport, dst（被呼叫的位址）, nowMs }
 */
export function rpcAnswer(who, q, x) {
  if (!who || who === 'notify') return null;
  const c = rpcCall(q);
  if (!c || c.bad) return null; // 不是呼叫、標頭解不開（svc_recv 失敗）：不回
  // RPC 的版本不是 2：libtirpc 的 xdr_callmsg 直接失敗（不回，TCP 的連線關掉）；核心的 svc_process 回 RPC_MISMATCH 2–2
  if (c.rpcvers !== 2) return KERNEL.has(who) ? denied(c.xid, be32(0) + be32(2) + be32(2)) : null;
  // 認證：AUTH_NULL、AUTH_SYS 收；其他的 libtirpc 是 AUTH_REJECTEDCRED、核心是 AUTH_BADCRED
  if (c.flavor !== 0 && c.flavor !== 1) return denied(c.xid, be32(1) + be32(KERNEL.has(who) ? AUTH.BADCRED : AUTH.REJECTEDCRED));
  const progs = SERVES[who], vs = progs[c.prog];
  if (!vs) return accepted(c.xid, ACCEPT.PROG_UNAVAIL);
  if (!vs.includes(c.vers)) return accepted(c.xid, ACCEPT.PROG_MISMATCH, be32(Math.min(...vs)) + be32(Math.max(...vs)));
  if (c.proc === 0) return accepted(c.xid, ACCEPT.SUCCESS);
  const r = xdrReader(q, c.args);
  const ok = (body) => accepted(c.xid, ACCEPT.SUCCESS, body);
  try {
    if (who === 'rpcbind') return rpcbindProc(c, r, x, ok);
    if (who === 'mountd') return mountdProc(c, r, x, ok);
    if (who === 'statd') return c.proc <= 6 ? ok(be32(1) + be32(statdState(x.dev))) : accepted(c.xid, ACCEPT.PROC_UNAVAIL); // 不是本機的呼叫：STAT_FAIL
  } catch { return accepted(c.xid, ACCEPT.GARBAGE_ARGS); }
  // 核心的 lockd / nfsd：這個模擬只做到 NULL；其他程序的參數照實際的格式解不開（GARBAGE_ARGS）
  return accepted(c.xid, ACCEPT.GARBAGE_ARGS);
}

/** rpc.statd 的 NSM 狀態號碼（/var/lib/nfs/state）：每次開機加 2，奇數表示在跑 */
const statdState = (dev) => 2 * (3 + (hash(`${dev.id}:nsm`) % 40)) + 1;

const PMAP_LIST = (pml) => pml.map((e) => be32(1) + be32(e.prog) + be32(e.vers) + be32(e.prot) + be32(e.port)).join('') + be32(0);
const RPCB_LIST = (rbl) => rbl.map((e) => be32(1) + be32(e.prog) + be32(e.vers) + xstr(e.netid) + xstr(e.addr) + xstr(e.owner)).join('') + be32(0);
const ipStr = (n) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
/**
 * addrmerge（rpcbind 的 util.c）：用戶端在 r_addr 帶了它用的伺服器位址就照那個（是這台的位址的話），
 * 否則找跟用戶端同一個網段的介面，都沒有就第一個不是 loopback 的介面
 */
function mergeAddr(x, regAddr, hint) {
  const port = uaddrPort(regAddr);
  if (x.netid.endsWith('6')) return regAddr; // IPv6：這裡沒有細算，照登記的
  const ifs = (x.dev.ifaces || []).filter((i) => i.rt && i.rt.ip != null && i.state !== 'down');
  const h = String(hint || '').match(/^(\d+\.\d+\.\d+\.\d+)\.\d+\.\d+$/);
  const hip = h ? h[1].split('.').reduce((a, n) => ((a << 8) | +n) >>> 0, 0) : x.src >>> 0;
  if ((hip >>> 24) === 127) return uaddrOf('udp', port, '127.0.0.1');
  const mask = (bits) => (bits ? (0xffffffff << (32 - bits)) >>> 0 : 0);
  const exact = ifs.find((i) => i.rt.ip >>> 0 === hip);
  const same = exact || ifs.find((i) => ((i.rt.ip ^ hip) & mask(i.rt.bits)) >>> 0 === 0) || ifs[0];
  return same ? uaddrOf('udp', port, ipStr(same.rt.ip >>> 0)) : regAddr;
}
function rpcbindProc(c, r, x, ok) {
  const L = rpcbLists(x.dev, x.state);
  const remote = (x.src >>> 24) !== 127;
  const weak = () => denied(c.xid, be32(1) + be32(AUTH.TOOWEAK));
  if (c.vers === 2) {
    switch (c.proc) {
      case 1: case 2: r.u32(); r.u32(); r.u32(); r.u32(); return remote ? weak() : ok(be32(0)); // PMAPPROC_SET / UNSET：只有本機
      case 3: { // GETPORT：找同一個程式與協定；版本不對就給那個程式的埠（讓用戶端自己去碰 PROG_MISMATCH）
        const prog = r.u32(), vers = r.u32(), prot = r.u32();
        r.u32();
        let hit = null;
        for (const e of L.pml) { if (e.prog !== prog || e.prot !== prot) continue; hit = e; if (e.vers === vers) break; }
        return ok(be32(hit ? hit.port : 0));
      }
      case 4: return ok(PMAP_LIST(L.pml)); // DUMP
      case 5: return null; // CALLIT：Ubuntu 的 rpcbind 沒有開 remote calls（-r），不回
      default: return accepted(c.xid, ACCEPT.PROC_UNAVAIL);
    }
  }
  // 版本 3 / 4：rpcb 的參數是 { prog, vers, netid, addr, owner }
  const rpcb = () => ({ prog: r.u32(), vers: r.u32(), netid: r.str(), addr: r.str(), owner: r.str() });
  const find = (prog, vers, netid) => {
    let hit = null;
    for (const e of L.rbl) { if (e.prog !== prog || e.netid.toLowerCase() !== netid.toLowerCase()) continue; hit = e; if (e.vers === vers) break; }
    return hit;
  };
  switch (c.proc) {
    case 1: case 2: rpcb(); return remote ? weak() : ok(be32(1)); // SET / UNSET
    case 3: case 9: { // GETADDR（任何版本都行）/ GETVERSADDR（版本 4，要同一個版本）；找的是收到這個要求的 transport
      const a = rpcb(), hit = find(a.prog, a.vers, x.netid);
      if (c.proc === 9 && c.vers !== 4) return accepted(c.xid, ACCEPT.PROC_UNAVAIL);
      if (!hit || (c.proc === 9 && hit.vers !== a.vers)) return ok(xstr(''));
      return ok(xstr(mergeAddr(x, hit.addr, a.addr || null)));
    }
    case 4: return ok(RPCB_LIST(L.rbl)); // DUMP
    case 5: case 10: return null; // CALLIT / BCAST / INDIRECT：沒有開 remote calls
    case 6: return ok(be32(Math.floor((x.nowMs || 0) / 1000))); // GETTIME
    case 7: case 8: return accepted(c.xid, ACCEPT.GARBAGE_ARGS); // UADDR2TADDR / TADDR2UADDR：只給本機的核心用，這裡沒做
    case 11: { // GETADDRLIST（版本 4）：這個程式在這個 transport 家族的每一個位址
      if (c.vers !== 4) return accepted(c.xid, ACCEPT.PROC_UNAVAIL);
      const a = rpcb(), fam = x.netid.endsWith('6') ? 'inet6' : 'inet';
      const list = L.rbl.filter((e) => e.prog === a.prog && e.vers === a.vers && e.netid !== 'local' && (e.netid.endsWith('6') ? 'inet6' : 'inet') === fam);
      return ok(list.map((e) => be32(1) + xstr(mergeAddr({ ...x, netid: e.netid }, e.addr, a.addr || null)) + xstr(e.netid) + be32(e.netid.startsWith('tcp') ? 3 : 1) + xstr(fam) + xstr(e.netid.startsWith('tcp') ? 'tcp' : 'udp')).join('') + be32(0));
    }
    case 12: return c.vers === 4 ? null : accepted(c.xid, ACCEPT.PROC_UNAVAIL); // GETSTAT：這個模擬沒有記 rpcbind 的統計，不回
    default: return accepted(c.xid, ACCEPT.PROC_UNAVAIL);
  }
}

/** /etc/exports 的每一筆：路徑與可以掛的用戶端（這些關卡都是 *） */
export const exportsOf = (dev) => (dev.exports || []).map((e) => ({ path: e.path, groups: ['*'] }));
function mountdProc(c, r, x, ok) {
  switch (c.proc) {
    case 1: { // MNT：路徑有匯出、而且來源埠是保留埠（沒有 insecure）才給 file handle
      const path = r.str(1024), ex = exportsOf(x.dev).find((e) => e.path === path.replace(/\/+$/, '') || e.path === path);
      const err = !ex || (x.sport || 0) >= 1024 ? 13 : 0; // MNT3ERR_ACCES
      if (err) return ok(be32(err));
      const fh = Array.from({ length: c.vers === 3 ? 28 : 32 }, (_, k) => C(hash(`${x.dev.id}:fh:${path}:${k}`) & 255)).join('');
      return ok(be32(0) + (c.vers === 3 ? xstr(fh) + be32(1) + be32(1) : fh)); // v3：fhandle3 與 auth_flavors [AUTH_SYS]
    }
    case 2: return ok(be32(0)); // DUMP：rmtab 是空的（這些用戶端都用 NFSv4 掛，不經過 mountd）
    case 3: r.str(1024); return ok('');
    case 4: return ok('');
    case 5: case 6: { // EXPORT（v1–v3）/ EXPORTALL（v1、v2）
      if (c.proc === 6 && c.vers === 3) return accepted(c.xid, ACCEPT.PROC_UNAVAIL);
      return ok(exportsOf(x.dev).map((e) => be32(1) + xstr(e.path) + e.groups.map((g) => be32(1) + xstr(g)).join('') + be32(0)).join('') + be32(0));
    }
    default: return accepted(c.xid, ACCEPT.PROC_UNAVAIL);
  }
}

/**
 * TCP 上收到一個 record，連線該不該關：libtirpc（rpcbind、rpc.mountd、rpc.statd）的 svc_vc_recv 解不開呼叫的標頭（不是呼叫、RPC 版本不是 2）
 * 就把連線標成 XPRT_DIED；核心的 nfsd / lockd 收到不是呼叫的也關掉
 */
export function rpcTcpKills(who, m) {
  const c = rpcCall(m);
  if (!c || c.bad) return true;
  return c.rpcvers !== 2 && !KERNEL.has(who);
}
/** TCP 的 record marking：最後一個片段的旗標加上長度 */
export const recMark = (m) => be32((0x80000000 | m.length) >>> 0) + m;
/**
 * 一條 TCP 連線上的 RPC 伺服器（nmap -sV 的 srvAt 用）：收齊一個 record 就回一個。資料不像 RPC（record 太大）就關掉連線
 */
export function rpcTcpSession(who, x) {
  let buf = '', frags = '';
  return {
    open: () => [],
    data(b) {
      buf += b;
      const out = [];
      while (buf.length >= 4) {
        const h = u32(buf, 0), n = h & 0x7fffffff;
        if (n > 0x100000) return [...out, { close: 'fin' }];
        if (buf.length < 4 + n) break;
        frags += buf.slice(4, 4 + n);
        buf = buf.slice(4 + n);
        if (!(h & 0x80000000)) continue;
        const m = frags;
        frags = '';
        if (rpcTcpKills(who, m)) return [...out, { close: 'fin' }];
        const rsp = rpcAnswer(who, m, x);
        if (rsp != null) out.push({ d: recMark(rsp) });
      }
      return out;
    },
  };
}
