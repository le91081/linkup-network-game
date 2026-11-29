// Linux 主機上和 NFS 有關的指令：mount、umount、df、showmount、nfsstat -m、cat /etc/fstab、dd（寫入測試）
// 掛載存在 dev.mounts（格式見 engine/ckpt.js）；儲存節點匯出的目錄在它的 dev.exports。
import { fmtIp, parseIp } from '../engine/ip.js';
import { transact } from '../engine/sim.js';
import { NFS_PORT, parseNfsSrc, nfsTarget, mountOf, fmtSecs } from '../engine/ckpt.js';

export const NFS_CMDS = new Set(['mount', 'umount', 'df', 'showmount', 'nfsstat', 'dd']);
/** 這一行是不是歸這裡處理（cat /etc/fstab 也是） */
export const isNfsLine = (c, args) => NFS_CMDS.has(c) || (c === 'cat' && (args[0] === '/etc/fstab' || args[0] === '/etc/exports'));
export const NFS_HELP = [
  '  df -h / mount           掛了哪些檔案系統（NFS 的來源、clientaddr 是自己用哪個位址去連）；cat /etc/fstab',
  '  showmount -e <IP>       那台儲存節點匯出了哪些目錄',
  '  sudo umount /ckpt、sudo mount -t nfs <IP>:/export/ckpt /ckpt   換一個來源掛載',
  '  dd if=/dev/zero of=/ckpt/test bs=1M count=10000 oflag=direct   量寫入的速率',
];
const ROOT = { fs: '/dev/nvme0n1p2', size: '1.8T', used: '212G', avail: '1.5T', pct: '13%' };
const DIRS = new Set(['/ckpt', '/mnt', '/data', '/datasets']);
const tb = (n) => (n >= 10 ? Math.round(n) : Math.round(n * 10) / 10) + 'T';
/** 測一次到伺服器的 NFS（tcp/2049）：回傳 { ok, srcIp, reason } */
const probe = (app, dev, ip) => transact(app.state, dev.id, { proto: 'tcp', dst: ip, dport: NFS_PORT, quiet: true, bulk: false });
const optsOf = (client, ip) => `rw,relatime,vers=4.2,rsize=1048576,wsize=1048576,namlen=255,hard,proto=tcp,timeo=600,retrans=2,sec=sys${client != null ? ',clientaddr=' + fmtIp(client) : ''},local_lock=none,addr=${fmtIp(ip)}`;
const live = (dev) => (dev.mounts || []).filter((m) => !m.off);

export function nfsCmd(app, dev, c, args, sudo, line, print, commit) {
  const st = app.state, hint = (t) => print('  ↳ ' + t, 'hint');
  if (c === 'cat' && args[0] === '/etc/fstab') {
    print('# <file system>  <mount point>  <type>  <options>  <dump>  <pass>', 'dim');
    print('UUID=3f1c9a52-7d0e-4b6a-9c1f-2a8e5d7b4c10  /  ext4  defaults  0  1', 'pre');
    for (const m of dev.mounts || []) print(`${m.src}  ${m.path}  nfs  defaults,_netdev  0  0`, 'pre');
    return true;
  }
  if (c === 'cat' && args[0] === '/etc/exports') {
    if (!(dev.exports || []).length) { print('cat: /etc/exports: No such file or directory', 'bad'); return true; }
    for (const e of dev.exports) print(`${e.path}  *(rw,sync,no_subtree_check,no_root_squash)`, 'pre');
    return true;
  }
  if (c === 'df') {
    const path = args.find((a) => a.startsWith('/'));
    const rows = [[ROOT.fs, ROOT.size, ROOT.used, ROOT.avail, ROOT.pct, '/']];
    for (const m of live(dev)) {
      const t = nfsTarget(st, m.src), e = t.exp || { tb: 80, used: 31 };
      rows.push([m.src, tb(e.tb), tb(e.used), tb(e.tb - e.used), Math.round((e.used / e.tb) * 100) + '%', m.path]);
    }
    const pick = path ? rows.filter((r) => r[5] === (live(dev).some((m) => path === m.path || path.startsWith(m.path + '/')) ? live(dev).find((m) => path === m.path || path.startsWith(m.path + '/')).path : '/')) : rows;
    const w = Math.max(10, ...pick.map((r) => r[0].length));
    print('Filesystem'.padEnd(w) + '  Size  Used Avail Use% Mounted on', 'pre');
    for (const r of pick) print(r[0].padEnd(w) + '  ' + r[1].padStart(4) + ' ' + r[2].padStart(5) + ' ' + r[3].padStart(5) + ' ' + r[4].padStart(4) + ' ' + r[5], 'pre');
    return true;
  }
  if (c === 'nfsstat') {
    if (!live(dev).length) return true;
    for (const m of live(dev)) {
      const p = parseNfsSrc(m.src), r = p ? probe(app, dev, p.ip) : null;
      print(`${m.path} from ${m.src}`, 'pre');
      print(` Flags:\t${p ? optsOf(r && r.ok ? r.srcIp : null, p.ip) : ''}`, 'pre');
      print('');
    }
    return true;
  }
  if (c === 'showmount') {
    const ip = parseIp(args.find((a) => !a.startsWith('-')) || '');
    if (!args.includes('-e') || ip == null) { print('用法：showmount -e <儲存節點的 IP>', 'warn'); return true; }
    const r = probe(app, dev, ip), srv = r.ok ? st.devices[r.responder] : null;
    if (!r.ok) { print('clnt_create: RPC: Unable to receive', 'bad'); hint(r.reason || `${fmtIp(ip)} 連不到`); return true; }
    print(`Export list for ${fmtIp(ip)}:`);
    for (const e of (srv && srv.exports) || []) print(`${e.path} *`, 'pre');
    return true;
  }
  if (c === 'mount') {
    const pos = args.filter((a, k) => !a.startsWith('-') && args[k - 1] !== '-t' && args[k - 1] !== '-o');
    if (!pos.length && !args.includes('-a')) {
      print(`${ROOT.fs} on / type ext4 (rw,relatime)`, 'pre');
      for (const m of live(dev)) {
        const p = parseNfsSrc(m.src), r = p ? probe(app, dev, p.ip) : null;
        print(`${m.src} on ${m.path} type nfs4 (${p ? optsOf(r && r.ok ? r.srcIp : null, p.ip) : 'rw'})`, 'pre');
        if (p && r && !r.ok) hint(`伺服器現在連不到（${r.reason}）：這個掛載卡住了，讀寫都會停在那裡`);
        else if (p && r) { const i = dev.ifaces.find((x) => x.rt && x.rt.ip === r.srcIp); hint(`clientaddr 是自己用哪一個位址去連：${fmtIp(r.srcIp)} 是 ${i ? i.id : '?'} 的位址，讀寫 ${m.path} 的流量就從那張網路卡出去`); }
      }
      return true;
    }
    if (!sudo) { print(`mount: ${pos[pos.length - 1] || '/'}: must be superuser to use mount.`, 'bad'); hint('掛載要 root 權限：前面加 sudo'); return true; }
    // mount -a、mount <掛載點>：照 /etc/fstab 掛
    const fromFstab = args.includes('-a') ? (dev.mounts || []).filter((m) => m.off) : pos.length === 1 ? [mountOf(dev, pos[0])] : null;
    const jobs = fromFstab ? fromFstab.map((m, k) => (m ? { src: m.src, path: m.path, entry: m } : { path: pos[k] })) : [{ src: pos[0], path: pos[1] }];
    let changed = false;
    for (const j of jobs) {
      if (!j.src) { print(`mount: ${j.path}: can't find in /etc/fstab.`, 'bad'); continue; }
      if (!DIRS.has(j.path) && !mountOf(dev, j.path)) { print(`mount: ${j.path}: mount point does not exist.`, 'bad'); hint('這台有的目錄：/ckpt、/datasets、/data、/mnt'); continue; }
      const cur = mountOf(dev, j.path);
      if (cur && !cur.off) { print(`mount.nfs: ${j.path} is busy or already mounted`, 'bad'); hint(`${j.path} 現在掛的是 ${cur.src}：要換來源先 sudo umount ${j.path}`); continue; }
      const t = nfsTarget(st, j.src);
      if (t.err) { print(t.err, 'bad'); hint(t.why); continue; }
      const r = probe(app, dev, t.p.ip);
      if (!r.ok) { print('mount.nfs: Connection timed out', 'bad'); hint(`連不到 ${fmtIp(t.p.ip)} 的 NFS（tcp/${NFS_PORT}）：${r.reason}`); continue; }
      if (cur) { cur.src = j.src; delete cur.off; } else (dev.mounts ||= []).push({ path: j.path, src: j.src });
      changed = true;
      const i = dev.ifaces.find((x) => x.rt && x.rt.ip === r.srcIp);
      hint(`掛上了：從 ${i ? i.id : '?'}（${fmtIp(r.srcIp)}）連到 ${t.server.name}。這裡把它一起寫進 /etc/fstab，重新開機之後還是掛這個來源`);
    }
    if (changed) commit();
    return true;
  }
  if (c === 'umount') {
    const path = args.find((a) => a.startsWith('/'));
    if (!path) { print('用法：sudo umount <掛載點>', 'warn'); return true; }
    if (!sudo) { print(`umount: ${path}: must be superuser to unmount.`, 'bad'); hint('前面加 sudo'); return true; }
    const m = mountOf(dev, path);
    if (!m || m.off) { print(`umount: ${path}: not mounted.`, 'bad'); return true; }
    m.off = true;
    commit();
    return true;
  }
  if (c === 'dd') {
    const kv = Object.fromEntries(args.filter((a) => a.includes('=')).map((a) => a.split('=')));
    const of = kv.of || '', m = live(dev).find((x) => of === x.path || of.startsWith(x.path + '/'));
    const unit = { k: 1e3, K: 1024, M: 1024 ** 2, G: 1024 ** 3 }, bsM = String(kv.bs || '512').match(/^(\d+)([kKMG]?)B?$/);
    const bytes = bsM ? +bsM[1] * (unit[bsM[2]] || 1) * (+kv.count || 0) : 0;
    if (!of || !bytes) { print('用法：dd if=/dev/zero of=/ckpt/test bs=1M count=10000 oflag=direct', 'warn'); return true; }
    if (!m) { print(`dd: failed to open '${of}': No such file or directory`, 'bad'); hint('寫到 NFS 掛載點底下才量得到儲存網路的速率，例如 of=/ckpt/test（df -h 看掛在哪裡）'); return true; }
    const ck = ((st.rt && st.rt.ckpt) || {})[dev.id], p = parseNfsSrc(m.src);
    // 正在寫 checkpoint 的節點：這個測試和它搶同一條路，量到的就是 checkpoint 現在的速率
    let mbps = ck && ck.src === m.src ? ck.mbps : null, why = ck && ck.src === m.src ? ck.why : null;
    if (mbps == null) { const r = p ? transact(st, dev.id, { proto: 'tcp', dst: p.ip, dport: NFS_PORT, quiet: true, bulk: 'up' }) : { ok: false, reason: '來源看不懂' }; if (!r.ok) why = r.reason; else mbps = 9400; }
    if (why || !(mbps > 0)) { print('（卡住不動。按 Ctrl+C 中斷）', 'warn'); print('^C', 'dim'); hint(`寫不進去：${why || '沒有頻寬'}`); return true; }
    const n = Math.round(bytes / (kv.bs && bsM ? +bsM[1] * (unit[bsM[2]] || 1) : 512)), secs = (bytes * 8) / (mbps * 1e6), gb = bytes / 1e9, gib = bytes / 1024 ** 3;
    const rate = mbps / 8; // MB/s
    print(`${n}+0 records in`); print(`${n}+0 records out`);
    print(`${bytes} bytes (${gb >= 10 ? Math.round(gb) : Math.round(gb * 10) / 10} GB, ${Math.round(gib * 10) / 10} GiB) copied, ${secs.toFixed(4)} s, ${rate >= 1000 ? (rate / 1000).toFixed(1) + ' GB/s' : Math.round(rate) + ' MB/s'}`);
    hint(`${rate >= 1000 ? (rate / 1000).toFixed(1) + ' GB/s' : Math.round(rate) + ' MB/s'} 大約是 ${(mbps / 1000).toFixed(1)} Gbps${ck && st.ckpt ? `：${st.ckpt.gb} GB 的 checkpoint 要 ${fmtSecs(ck.secs)}` : ''}`);
    return true;
  }
  return false;
}
