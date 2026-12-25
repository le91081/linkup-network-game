// NX-OS（Nexus 9000）的 copy 和遠端伺服器之間傳檔：問法、VRF 與輸出都和 IOS 不一樣，照 NX-OS 9.3 / 10.x 實機的原文。
//
//   copy <來源> <目的> [vrf <名稱> | source-interface <介面>]
//   - 兩個都沒寫的話一定會問「Enter vrf (If no input, current vrf 'default' is considered):」：直接按 Enter 是 default（正式網路的路由表）。
//     帶外管理埠 mgmt0 在 vrf management 裡，伺服器只接在管理網路時要寫 vrf management（或在這一題回答 management）
//   - source-interface <介面>：VRF 跟著那個介面走、來源位址是它的位址，不會問 vrf
//   - ip tftp | ftp | ssh source-interface <介面> [vrf <名稱>]：每個 VRF 各自的來源介面（沒寫 vrf 的是 default 的）；它不會替 copy 選 VRF
//   - 問題的順序：Enter source filename → Enter destination filename: [<主機名稱>-running-config] → Enter vrf
//     → Enter hostname for the <協定> server → Enter username（scp / sftp / ftp）→ FTP 的 Password:
//   - scp / sftp：先連線（連不上就是 ssh: connect to host … port 22: …），再確認主機金鑰、問 <帳號>@<IP>'s password:
//     （網址裡寫的密碼不會用，錯了可以再打，三次為止）。網址的路徑從根目錄算起：scp://u@h/a.cfg 是 /a.cfg，家目錄裡的檔案要寫 /home/u/a.cfg
//   - 輸出：TFTP 是 Trying to connect to tftp server...... / Connection to Server Established. / TFTP put operation was successful；
//     SCP 是 OpenSSH 的進度列；SFTP 是一段 sftp> 批次（progress、get / put、exit）；FTP 是 ***** Transfer of file Completed Successfully *****；
//     最後 Copy complete, now saving to disk (please wait)... 與 Copy complete.
import { parseIp, fmtIp } from './ip.js';
import { transact, connErrno } from './sim.js';
import { vrfOf } from './sim/core.js';
import { configFile, ensureFlash, flashFree, flashPath } from './files.js';
import { hostKey } from './sshkeys.js';
import { meterLine } from './meter.js';

export const NX_VRF_PROMPT = "Enter vrf (If no input, current vrf 'default' is considered):";
const BAD = "% Invalid command at '^' marker.";
const FLAGS = ['compact', 'use-kstack', 'echo-commands', 'stop-at-first-failure'];
const DONE = ['Copy complete, now saving to disk (please wait)...', 'Copy complete.'];
const KEY = { tftp: 'tftp', ftp: 'ftp', scp: 'ssh', sftp: 'ssh' };
const isRemote = (l) => !!l && ['tftp', 'ftp', 'scp', 'sftp'].includes(l.kind);
const overSsh = (l) => l.kind === 'scp' || l.kind === 'sftp';
const baseName = (p) => String(p || '').split('/').filter(Boolean).pop() || '';
/** NX-OS 印介面名稱的樣子：mgmt0、loopback0、Ethernet1/1、Vlan10 */
const nxIf = (label) => String(label).replace(/^Lo(?:opback)?(?=\d)/i, 'loopback').replace(/^Eth(?:ernet)?(?=\d)/i, 'Ethernet').replace(/^mgmt\s*/i, 'mgmt');
/** 連不上的原因（Linux 的 errno）：NX-OS 查不到路由也是 No route to host */
const why = (e) => (e === 'refused' ? 'Connection refused' : e === 'netunreach' || e === 'hostunreach' ? 'No route to host' : 'Connection timed out');
/** 等了多久才知道：沒有路由馬上知道、問不到 MAC 要 3 秒、SYN 沒有回答是 Linux 的 tcp_syn_retries（6 次，127 秒） */
const waited = (e) => (e === 'refused' || e === 'netunreach' ? 0 : e === 'hostunreach' ? 3 : 127);

/**
 * NX-OS 的 copy。x 是 IOS 工作階段給的工具：{ S, dev, st, loc, iface(名稱) → 介面 | null, transfer, runLines, startLines, setStartup(行) → 套不上的行, merge(行) → 失敗的行 }。
 * 兩邊都是本機（running-config → startup-config、bootflash 之間）而且沒有多餘的參數時回傳 null，交給 IOS 那一套
 */
export function nxCopy(x, text, out) {
  const w = String(text).trim().split(/\s+/);
  const src = x.loc(w[1]), dst = x.loc(w[2]);
  if (!src || !dst) return null;
  let vrf = null, sif = null, bad = false;
  for (let i = 3; i < w.length && !bad;) {
    const k = w[i].toLowerCase();
    if (k === 'vrf' && w[i + 1] && vrf == null && !sif) { vrf = w[i + 1]; i += 2; } else if (k.length >= 3 && 'source-interface'.startsWith(k) && w[i + 1] && vrf == null && !sif) {
      let name = w[i + 1];
      i += 2;
      if (/^[a-z-]+$/i.test(name) && /^\d/.test(w[i] || '')) name += w[i++]; // mgmt 0、ethernet 1/1
      sif = name;
    } else if (FLAGS.includes(k)) i++;
    else bad = true;
  }
  const one = isRemote(src) !== isRemote(dst);
  if (!one && !bad && vrf == null && !sif) return dst.kind === 'flash' && !isRemote(src) ? toFlash(x, src, dst, out) : null;
  // vrf 與 source-interface 只有一邊是遠端的時候才有（兩個不能一起寫）
  if (!one || bad) { out.push(BAD); return { out, changed: false }; }
  let si = null;
  if (sif) {
    si = x.iface(sif);
    if (!si) { out.push(BAD); return { out, changed: false }; }
    if (!si.rt || si.rt.ip == null) { out.push(`% ${nxIf(si.label)} 沒有 IP 位址：不能當 copy 的來源介面`); return { out, changed: false }; }
  }
  const job = { src, dst, rem: isRemote(src) ? src : dst, get: isRemote(src), vrf, si, tries: 0 };
  return step(x, job, out);
}

/** 本機 → bootflash：copy running-config bootflash:<檔名>、bootflash: 之間。檔案已經有了會先問（terminal dont-ask 之後不問） */
function toFlash(x, src, dst, out) {
  const st = x.st(), d = x.dev(), res = (changed) => ({ out, changed });
  ensureFlash(d);
  if (src.kind === 'flash' && !d.flash.files[src.file]) { out.push(`Copy failed: bootflash:${src.file || ''}: No such file or directory`); return res(false); }
  if (!dst.file) {
    const def = src.kind === 'flash' ? baseName(src.file) : `${x.host()}-${src.kind === 'run' ? 'running' : 'startup'}-config`;
    x.S.pending = { prompt: `Enter destination filename: [${def}]`, fn: (ans, o) => { x.S.pending = null; return toFlash(x, src, { ...dst, file: ans.trim() || def }, o); } };
    return res(false);
  }
  const f = src.kind === 'flash' ? { ...JSON.parse(JSON.stringify(d.flash.files[src.file])), t: st.clock } : configFile(src.kind === 'run' ? x.runLines() : x.startLines(), st.clock);
  const put = (o) => {
    if (f.size > flashFree(d) + ((d.flash.files[dst.file] || {}).size || 0)) { o.push('Copy failed: No space left on device'); return { out: o, changed: false }; }
    d.flash.files[dst.file] = f;
    o.push(...DONE);
    return { out: o, changed: true };
  };
  if (!d.flash.files[dst.file] || x.S.dontAsk) return put(out);
  x.S.pending = { prompt: 'Warning: There is already a file existing with this name. Do you want to overwrite (y/n)?[n]', fn: (ans, o) => { x.S.pending = null; return /^y/i.test(ans.trim()) ? put(o) : { out: o, changed: false }; } };
  return res(false);
}

/** 問一題：提示就是輸入列本身（回答接在同一行），secret 的話不顯示打的字 */
function ask(x, out, prompt, set, job, secret = false) {
  if (secret) out.push(prompt);
  x.S.pending = { prompt, ...(secret ? { secret: true } : {}), fn: (ans, o) => { x.S.pending = null; const r = set(secret ? ans : ans.trim(), o); return r || step(x, job, o); } };
  return { out, changed: false };
}

/** 缺什麼就問什麼，問完就開始傳 */
function step(x, job, out) {
  const d = x.dev(), { src, dst, rem } = job, host = x.host();
  if (isRemote(src) && !src.file) return ask(x, out, 'Enter source filename:', (v) => { if (v) src.file = v; }, job);
  if (src.kind === 'flash' && !src.file) return ask(x, out, 'Enter source filename:', (v) => { if (v) src.file = flashPath(v); }, job);
  if (!job.get && (!dst.file || dst.file.endsWith('/'))) {
    if (src.kind === 'flash') dst.file = (dst.file || '') + src.file;
    else {
      const def = `${host}-${src.kind === 'start' ? 'startup' : 'running'}-config`;
      return ask(x, out, `Enter destination filename: [${def}]`, (v) => { dst.file = (dst.file || '') + (v || def); }, job);
    }
  }
  if (job.get && dst.kind === 'flash' && !dst.file) dst.file = baseName(src.file);
  if (job.vrf == null && !job.si) return ask(x, out, NX_VRF_PROMPT, (v) => { job.vrf = v || 'default'; }, job);
  if (!rem.host) return ask(x, out, `Enter hostname for the ${rem.kind} server:`, (v) => { if (v) rem.host = v; }, job);
  if ((overSsh(rem) || rem.kind === 'ftp') && !rem.user) return ask(x, out, 'Enter username:', (v) => { if (v) rem.user = v; }, job);
  if (rem.kind === 'ftp' && rem.pass == null) return ask(x, out, 'Password:', (v) => { rem.pass = v; }, job, true);
  if (dst.kind === 'start' && !job.okStart) {
    out.push('Warning: this command is going to overwrite your current startup-config: ');
    return ask(x, out, 'Do you wish to continue? {y/n} [y]', (v, o) => {
      if (v && !/^y/i.test(v)) return { out: o, changed: false };
      job.okStart = true;
      return undefined;
    }, job);
  }
  if (job.get && dst.kind === 'flash' && !job.okOver) {
    ensureFlash(d);
    if (d.flash && d.flash.files[dst.file]) {
      return ask(x, out, 'Warning: There is already a file existing with this name. Do you want to overwrite (y/n)?[n]', (v, o) => {
        if (!/^y/i.test(v)) { o.push('（沒有覆蓋：copy 取消了）'); return { out: o, changed: false }; }
        job.okOver = true;
        return undefined;
      }, job);
    }
  }
  return run(x, job, out);
}

/** 這一趟走哪個 VRF、用哪個來源位址 */
function netOf(d, job) {
  if (job.si) return { name: vrfOf(job.si) || 'default', vrf: vrfOf(job.si), srcIp: job.si.rt.ip, label: job.si.label };
  const name = job.vrf, vrf = name === 'default' ? '' : name, k = KEY[job.rem.kind];
  const id = name === 'default' ? (d.srcIf || {})[k] : ((d.srcIfVrf || {})[name] || {})[k];
  const i = id && d.ifaces.find((y) => y.id === id);
  if (i && vrfOf(i) === vrf && i.rt && i.rt.ip != null) return { name, vrf, srcIp: i.rt.ip, label: i.label };
  return { name, vrf, ...(i ? { skipped: i.label, key: k } : {}) };
}
/** 送不到的時候的說明：多半是 VRF 選錯了 */
function vrfHint(d, net, ip) {
  const known = net.vrf === '' || d.ifaces.some((i) => vrfOf(i) === net.vrf) || !!(d.vrfs || {})[net.vrf];
  if (!known) return `（這台沒有叫 ${net.name} 的 VRF：show vrf 看有哪些，mgmt0 在 management 裡）`;
  const mg = d.ifaces.find((i) => vrfOf(i) === 'management' && i.rt && i.rt.ip != null);
  const skip = net.skipped ? `ip ${net.key} source-interface ${nxIf(net.skipped)} 設的介面不在 ${net.name} 這個 VRF，沒有用上（它不會替 copy 選 VRF）；` : '';
  if (net.vrf === '' && mg) return `（${skip}copy 查的是 default 的路由表，裡面沒有往 ${fmtIp(ip)} 的路。伺服器在管理網路（mgmt0）的話：在指令後面加 vrf management，或在 Enter vrf 這一題回答 management）`;
  return `（${skip}${net.name} 這個 VRF 的路由表沒有往 ${fmtIp(ip)} 的路：show ip route vrf ${net.name}）`;
}

function run(x, job, out) {
  const st = x.st(), d = x.dev(), { src, rem } = job;
  const ip = parseIp(rem.host);
  if (ip == null) {
    if (overSsh(rem)) out.push(`ssh: Could not resolve hostname ${rem.host}: Name or service not known`, ...(rem.kind === 'sftp' ? ['Connection closed'] : []));
    else if (rem.kind === 'ftp') out.push(`ftp: ${rem.host}: Name or service not known`, '***** Transfer of file aborted *****');
    else out.push(`Could not connect to tftp server:Name or service not known`);
    out.push('（這個模擬的設備不查 DNS：伺服器請寫 IP 位址）');
    return { out, changed: false };
  }
  const net = netOf(d, job), spec = { vrf: net.vrf, ...(net.srcIp != null ? { srcIp: net.srcIp } : {}) };
  // 要傳上去的內容
  let put = null;
  if (!job.get) {
    if (src.kind === 'run') put = configFile(x.runLines(), st.clock);
    else if (src.kind === 'start') {
      const s = x.startLines();
      if (!s) { out.push('copy: cannot access file \'/bootflash/startup-config\'', '（還沒有存過設定：先 copy running-config startup-config）'); return { out, changed: false }; }
      put = configFile(s, st.clock);
    } else {
      ensureFlash(d);
      put = d.flash && d.flash.files[src.file];
      if (!put || put.kind === 'dir') { out.push(`copy: cannot access file '/bootflash/${src.file}'`); return { out, changed: false }; }
    }
  }
  if (rem.kind === 'tftp') return tftp(x, job, net, spec, ip, put, out);
  if (rem.kind === 'ftp') return ftp(x, job, net, spec, ip, put, out);
  return ssh(x, job, net, spec, ip, put, out);
}

// ───────────────────────── TFTP ─────────────────────────
function tftp(x, job, net, spec, ip, put, out) {
  const st = x.st(), d = x.dev(), { rem } = job, dir = job.get ? 'get' : 'put';
  out.push('Trying to connect to tftp server......');
  if (net.label) out.push(`Using IP address of interface ${nxIf(net.label)}`);
  const r = x.transfer(st, d.id, { proto: 'tftp', server: ip, file: rem.file, dir, ...(put ? { bytes: put.size, put } : {}), blksize: d.tftpBlk, spec });
  if (!r.ok) {
    const e = connErrno(r.res, d.id);
    if (e === 'netunreach' || e === 'hostunreach') {
      out.push('Could not connect to tftp server:No route to host', vrfHint(d, net, ip));
      return { out, changed: false, wait: waited(e), xfer: r.res };
    }
    const nf = r.err === 'No such file or directory';
    // UDP 沒有連線：送得出去就印 Connection to Server Established.，伺服器有沒有在聽要等回應才知道
    out.push('Connection to Server Established.', `TFTP ${dir} operation failed:${nf ? 'File not found' : 'Connection timed out'}`);
    if (r.reason) out.push(`（${r.reason}）`);
    return { out, changed: false, wait: nf ? 1 : r.secs, xfer: r.res };
  }
  if (job.get && !fits(d, job, r)) { out.push('Connection to Server Established.', 'TFTP get operation failed:Disk full or allocation exceeded', spaceHint(d, r)); return { out, changed: false, wait: r.secs, xfer: r.res }; }
  out.push('Connection to Server Established.', `TFTP ${dir} operation was successful`);
  return finish(x, job, r, out);
}

// ───────────────────────── FTP ─────────────────────────
function ftp(x, job, net, spec, ip, put, out) {
  const st = x.st(), d = x.dev(), { rem } = job, dir = job.get ? 'get' : 'put';
  const r = x.transfer(st, d.id, { proto: 'ftp', server: ip, file: rem.file, dir, ...(put ? { bytes: put.size, put } : {}), user: rem.user, pass: rem.pass || '', spec, nx: true });
  const abort = '***** Transfer of file aborted *****';
  // NX-OS 的 FTP 用戶端只印伺服器回應的文字（沒有代碼）
  const said = (re) => (r.talk || []).filter((l) => re.test(l)).map((l) => l.replace(/^\d{3}[ -]/, ''));
  if (!r.ok) {
    if (r.stage === 'connect') {
      const e = connErrno(r.res, d.id);
      out.push(`ftp: connect: ${why(e)}`, abort);
      if (e === 'netunreach' || e === 'hostunreach') out.push(vrfHint(d, net, ip));
      else if (r.reason) out.push(`（${r.reason}）`);
      return { out, changed: false, wait: e === 'refused' || e === 'netunreach' ? 0 : r.secs, xfer: r.res };
    }
    if (r.stage === 'login') {
      const no = said(/^530 /);
      out.push(no[0] || 'Login incorrect.', 'Login failed.', ...no.slice(1), '***** Transfer of file aborted, Login failed*****', abort);
      if (r.reason) out.push(`（${r.reason}）`);
      return { out, changed: false, wait: r.secs, xfer: r.res };
    }
    if (r.stage === 'file') {
      out.push(said(/^55\d /).pop() || (job.get ? 'Failed to open file.' : 'Could not create file.'), abort);
      if (r.reason) out.push(`（${r.reason}）`);
      return { out, changed: false, wait: r.secs, xfer: r.res };
    }
    out.push(`ftp: connect: ${why(connErrno(r.res, d.id))}`, abort);
    if (r.reason) out.push(`（${r.reason}）`);
    return { out, changed: false, wait: r.secs, xfer: r.res };
  }
  if (job.get && !fits(d, job, r)) { out.push(`${job.dst.file}: No space left on device`, abort, spaceHint(d, r)); return { out, changed: false, wait: r.secs, xfer: r.res }; }
  out.push('***** Transfer of file Completed Successfully *****');
  return finish(x, job, r, out);
}

// ───────────────────────── SCP / SFTP（SSH） ─────────────────────────
function ssh(x, job, net, spec, ip, put, out) {
  const st = x.st(), d = x.dev(), { rem } = job, sftp = rem.kind === 'sftp', at = fmtIp(ip);
  const closed = () => (sftp ? ['Connection closed'] : []);
  // 先連線（TCP 22）
  const probe = transact(st, d.id, { proto: 'tcp', dst: ip, dport: 22, quiet: true, ...spec });
  if (!probe.ok) {
    const shown = transact(st, d.id, { proto: 'tcp', dst: ip, dport: 22, ...spec }), e = connErrno(shown, d.id);
    out.push(`ssh: connect to host ${at} port 22: ${why(e)}`, ...closed());
    out.push(e === 'netunreach' || e === 'hostunreach' ? vrfHint(d, net, ip) : `（${shown.reason || '伺服器沒有回應'}）`);
    return { out, changed: false, wait: waited(e), xfer: shown };
  }
  const srv = st.devices[probe.responder], files = !!srv.files && !srv.mgmt && (srv.kind === 'host' || srv.kind === 'server');
  if (!files) {
    out.push(sftp ? 'Connection closed' : 'lost connection', `（${srv.name} 有 SSH，但這個模擬裡設備的 copy 只能和檔案伺服器傳檔）`);
    return { out, changed: false, xfer: probe };
  }
  job.srv = srv;
  return hostKeyStep(x, job, ip, put, spec, out);
}

/** 第一次連這台：確認主機金鑰（NX-OS 10.x 帶的是 OpenSSH 9.1） */
function hostKeyStep(x, job, ip, put, spec, out) {
  const st = x.st(), d = x.dev(), at = fmtIp(ip), fp = hostKey(job.srv), ktype = 'ED25519';
  const known = (((st.dyn ||= {}).nxKnown ||= {})[d.id] ||= {});
  const go = (o) => passStep(x, job, ip, put, spec, o);
  if (known[at] === fp) return go(out);
  if (known[at]) {
    out.push('@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@', '@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @', '@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@',
      `Host key for ${at} has changed and you have requested strict checking.`, 'Host key verification failed.');
    return { out, changed: false };
  }
  out.push(`The authenticity of host '${at} (${at})' can't be established.`, `${ktype} key fingerprint is ${fp}.`, 'This key is not known by any other names.');
  const q = (prompt, o) => {
    x.S.pending = { prompt, fn: (ans, o2) => {
      x.S.pending = null;
      const a = ans.trim();
      if (/^yes$/i.test(a) || a === fp) { known[at] = fp; o2.push(`Warning: Permanently added '${at}' (${ktype}) to the list of known hosts.`); return go(o2); }
      if (/^no$/i.test(a)) { o2.push('Host key verification failed.', ...(job.rem.kind === 'sftp' ? ['Connection closed'] : ['lost connection'])); return { out: o2, changed: false }; }
      return q("Please type 'yes', 'no' or the fingerprint:", o2);
    } };
    return { out: o, changed: false };
  };
  return q('Are you sure you want to continue connecting (yes/no/[fingerprint])?', out);
}

/** <帳號>@<IP>'s password:（網址裡的密碼不算），錯了可以再打，三次為止 */
function passStep(x, job, ip, put, spec, out) {
  const { rem, srv } = job, at = fmtIp(ip), prompt = `${rem.user}@${at}'s password:`;
  return ask(x, out, prompt, (pass, o) => {
    if (!(srv.ftpUsers || []).some((u) => u.user === rem.user && u.pass === pass)) {
      if (++job.tries < 3) { o.push('Permission denied, please try again.'); return passStep(x, job, ip, put, spec, o); }
      o.push(`${rem.user}@${at}: Permission denied (publickey,password).`, rem.kind === 'sftp' ? 'Connection closed' : 'lost connection', `（${srv.name} 的帳號或密碼不對：帳號在它的「檔案」分頁）`);
      return { out: o, changed: false };
    }
    return xfer(x, job, ip, put, spec, pass, o);
  }, job, true);
}

function xfer(x, job, ip, put, spec, pass, out) {
  const st = x.st(), d = x.dev(), { dst, rem } = job, sftp = rem.kind === 'sftp', host = x.host();
  // 網址的路徑從根目錄算起；這個模擬的伺服器只有 /home/<帳號> 底下有東西
  const abs = ('/' + (rem.file || '')).replace(/\/+/g, '/'), home = `/home/${rem.user}/`, rel = abs.startsWith(home) ? abs.slice(home.length) : null;
  const local = job.get ? `/bootflash/${dst.file}` : job.src.kind === 'flash' ? `/bootflash/${job.src.file}` : `/tmp/${host}-${job.src.kind === 'start' ? 'startup' : 'running'}-config`;
  const batch = [...(sftp ? ['sftp> progress', 'Progress meter enabled', job.get ? `sftp> get   ${abs} ${local}` : `sftp> put   ${local} ${abs}`] : [])];
  const pathHint = `（NX-OS 的 ${rem.kind}:// 網址路徑從根目錄算起：${srv(job)} 上 ${rem.user} 的檔案在 ${home.slice(0, -1)} 底下，要寫 ${rem.kind}://${rem.user}@${fmtIp(ip)}${home}${baseName(abs) || '<檔名>'}）`;
  const miss = (perm) => {
    out.push(...batch);
    if (sftp) out.push(job.get ? `File "${abs}" not found.` : `dest open "${abs}": ${perm ? 'Permission denied' : 'No such file'}`, ...(job.get ? [] : ['sftp> exit']));
    else out.push(`scp: ${abs}: ${perm ? 'Permission denied' : 'No such file or directory'}`);
    return out;
  };
  if (rel == null || !rel) { miss(!job.get); out.push(pathHint); return { out, changed: false }; }
  const r = x.transfer(st, d.id, { proto: rem.kind, server: ip, file: rel, dir: job.get ? 'get' : 'put', ...(put ? { bytes: put.size, put } : {}), user: rem.user, pass, spec });
  if (!r.ok) {
    miss(r.err === 'Permission denied');
    if (r.reason) out.push(`（${r.reason}）`);
    return { out, changed: false, wait: r.secs, xfer: r.res };
  }
  if (job.get && !fits(d, job, r)) {
    out.push(...batch, sftp ? `Couldn't write to "${local}": No space left on device` : `scp: ${local}: No space left on device`, spaceHint(d, r));
    return { out, changed: false, wait: r.secs, xfer: r.res };
  }
  const name = sftp ? (job.get ? abs : local) : job.get ? baseName(abs) : baseName(local);
  out.push(...batch, ...(sftp ? [job.get ? `Fetching ${abs} to ${local}` : `Uploading ${local} to ${abs}`] : []), meterLine(name, r.bytes, r.rate, r.secs, 80), ...(sftp ? ['sftp> exit'] : []));
  return finish(x, job, r, out);
}
const srv = (job) => (job.srv ? job.srv.name : '伺服器');

// ───────────────────────── 收到之後 ─────────────────────────
const fits = (d, job, r) => {
  if (job.dst.kind !== 'flash') return true;
  ensureFlash(d);
  const had = d.flash && d.flash.files[job.dst.file];
  return !d.flash || r.bytes - (had ? had.size : 0) <= flashFree(d);
};
const spaceHint = (d, r) => `（bootflash: 只剩 ${flashFree(d)} 位元組，這個檔案要 ${r.bytes} 位元組：dir bootflash: 看看，把用不到的舊映像檔 delete 掉）`;

function finish(x, job, r, out) {
  const st = x.st(), d = x.dev(), { dst } = job, wait = r.secs, xfer = r.res;
  if (!job.get) { out.push(...DONE); return { out, changed: false, wait, xfer }; }
  if (dst.kind === 'flash') {
    d.flash.files[dst.file] = { ...JSON.parse(JSON.stringify(r.file)), t: st.clock };
    out.push(...DONE);
    return { out, changed: true, wait, xfer };
  }
  if (r.file.kind !== 'config') { out.push(`（${job.rem.file} 不是設定檔：沒有套用）`); return { out, changed: false, wait, xfer }; }
  if (dst.kind === 'start') {
    const bad = x.setStartup(r.file.lines);
    out.push(...DONE);
    if (bad.length) out.push(`（有 ${bad.length} 行沒有辦法套用，例如：${bad[0]}）`);
    out.push('（startup-config 已經換成這份檔案：reload 之後才會生效）');
    return { out, changed: true, wait, xfer };
  }
  // running-config：和把每一行貼進設定模式一樣（檔案裡沒寫到的設定不會被拿掉）
  const failed = x.merge(r.file.lines);
  out.push(...failed, 'Copy complete.');
  return { out, changed: true, wait, xfer };
}
