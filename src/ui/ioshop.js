// 網路設備自己連到別台：IOS 的 ssh -l <帳號> <位址> / telnet <位址>，NX-OS 的 ssh / ssh6 / telnet / telnet6。IPv4 與 IPv6 都可以。
//
// 連上之後，這一個工作階段 (sess.hop) 打的每一行都送到對方的命令列；對方再連下一台也一樣（一層一層疊起來），
// 最裡面那一層打 exit 才回到上一台。CLI 分頁與從主機 SSH 進來的畫面都走 iosRun，所以兩邊都能用。
//
// IOS（照 IOS 15 / IOS XE 的用戶端）：
//   ssh [-l <帳號>] [-vrf <名稱>] [-p <埠>] [-v 2] [-c <加密>] [-m <HMAC>] <位址>
//     不問主機金鑰（ip ssh stricthostkeycheck 預設關著），直接問 Password:，錯了再問，三次之後 % Authentication failed.
//   telnet <位址> [<埠>] [/vrf <名稱>] [/source-interface <介面>]：Trying 10.0.0.2 ... Open，接著是對方的 Username: / Password:
//   連不上：% Connection refused by remote host、% Destination unreachable; gateway or host down、% Connection timed out; remote host not responding
//   結束：[Connection to 10.0.0.2 closed by foreign host]
//   ip ssh source-interface / ip telnet source-interface 決定來源位址（與 VRF）
// NX-OS（用戶端是 OpenSSH）：
//   ssh [<帳號>@]<位址> [vrf <名稱>] [source-interface <介面>]、ssh6 …（IPv6）；沒寫 vrf 是 default（mgmt0 在 management）
//   第一次連要確認主機金鑰（和 copy scp:// 記在同一個地方），<帳號>@<位址>'s password:，Permission denied, please try again.
//   telnet / telnet6 <位址> [<埠>] [vrf <名稱>]：Trying …… / Connected to …… / Escape character is '^]'.
// FortiGate（execute 底下，用戶端也是 OpenSSH）：
//   execute ssh <帳號>@<位址> [<埠>]、execute ssh6 …（IPv6）、execute telnet <位址> [<埠>]（沒有 telnet6）
//   不問主機金鑰：第一次連直接 Warning: Permanently added '<位址>' (RSA) to the list of known hosts.，接著 <帳號>@<位址>'s password:
//   結束：Connection to <位址> closed.；telnet：Trying …… / Connected to ……（沒有 Escape character 那一行），Connection closed by foreign host.
//   execute ssh-options | ssh6-options | telnet-options interface <埠> | source <位址> | view-settings | reset 決定來源（不寫進設定）
//   telnet 到自己：Telnet to local telnet server is not allowed
import { parseIp, fmtIp } from '../engine/ip.js';
import { parseIp6, fmtIp6 } from '../engine/ip6.js';
import { remoteOpen, remoteLogin, remoteSend, remoteClose, sshMethods } from '../engine/remote.js';
import { iosSession } from '../engine/ios.js';
import { fortiSession } from '../engine/fortios.js';
import { isNexus } from '../engine/mtu.js';
import { connErrno } from '../engine/sim.js';
import { hostKey } from '../engine/sshkeys.js';
import { mgmtSpec, mgmtSrc6 } from '../engine/mgmtsrc.js';
// 這兩個是 function 宣告：互相 import 也不會在初始化之前被用到（ui/cli.js、ui/forticli.js 也 import 這個檔案）
import { iosRun } from './cli.js';
import { fortiRun } from './forticli.js';

const IOS_ERR = {
  refused: '% Connection refused by remote host',
  reset: '% Connection refused by remote host',
  netunreach: '% Destination unreachable; gateway or host down',
  hostunreach: '% Destination unreachable; gateway or host down',
  denied: '% Destination unreachable; gateway or host down',
  timeout: '% Connection timed out; remote host not responding',
};
const NX_ERR = { refused: 'Connection refused', reset: 'Connection reset by peer', netunreach: 'No route to host', hostunreach: 'No route to host', denied: 'No route to host', timeout: 'Connection timed out' };

/** 這一行是不是要連到別台的指令（ssh、telnet；NX-OS 還有 ssh6、telnet6） */
export const isHopCmd = (d, line) => {
  const w = String(line).trim().split(/\s+/)[0].toLowerCase();
  if (isNexus(d)) return ['ssh', 'ssh6', 'telnet', 'telnet6'].includes(w);
  return w === 'ssh' || (w.length >= 3 && 'telnet'.startsWith(w));
};

/** FortiGate 的 execute ssh / ssh6 / telnet 與它們的 -options */
export const isFortiHop = (line) => /^(execute|exec|exe)\s+(ssh6?|telnet)(-options)?(\s|$)/i.test(String(line).trim());

/** 介面名稱（Gi0/0、GigabitEthernet0/0、Loopback0、mgmt0）→ 介面 */
const ifaceOf = (d, name) => {
  const n = String(name || '').toLowerCase().replace(/\s+/g, '');
  const short = (s) => s.toLowerCase().replace(/^gigabitethernet/, 'gi').replace(/^fastethernet/, 'fa').replace(/^tengigabitethernet/, 'te').replace(/^ethernet/, 'eth').replace(/^loopback/, 'lo').replace(/^vlan/, 'vlan');
  return d.ifaces.find((i) => i.label.toLowerCase() === n || i.id.toLowerCase() === n || short(i.label) === short(n));
};

/**
 * 解析 ssh / telnet 這一行。回傳 { err } 或 { proto, user, host, ip（數字或 BigInt）, v6, vrf, src, port }
 */
function parseHop(st, d, line, sessUser) {
  if (d.kind === 'firewall') return parseFg(st, d, line, sessUser);
  const w = String(line).trim().split(/\s+/), c = w[0].toLowerCase(), nx = isNexus(d);
  const proto = c.startsWith('ssh') ? 'ssh' : 'telnet';
  let user = '', host = '', vrf, src, port, bad = null;
  if (!nx && proto === 'ssh') {
    for (let i = 1; i < w.length; i++) {
      const k = w[i];
      if (k === '-l') user = w[++i] || '';
      else if (k === '-vrf') vrf = w[++i];
      else if (k === '-p') port = +w[++i];
      else if (['-v', '-c', '-m', '-o'].includes(k)) i += k === '-o' ? 2 : 1;
      else if (k.startsWith('-')) bad = k;
      else if (!host) host = k;
      else break; // 後面的是要在對方執行的指令：這裡不支援
    }
  } else if (!nx) {
    host = w[1] || '';
    for (let i = 2; i < w.length; i++) {
      const k = w[i].toLowerCase();
      if (/^\d+$/.test(k) && port == null) port = +k;
      else if (k === '/vrf') vrf = w[++i];
      else if (k === '/source-interface') src = w[++i];
      else if (k.startsWith('/')) i++;
      else bad = w[i];
    }
  } else {
    host = w[1] || '';
    for (let i = 2; i < w.length; i++) {
      const k = w[i].toLowerCase();
      if (k === 'vrf') vrf = w[++i];
      else if (k === 'source-interface') src = w[++i];
      else if (/^\d+$/.test(k) && proto === 'telnet' && port == null) port = +k;
      else bad = w[i];
    }
    if (host.includes('@')) [user, host] = [host.slice(0, host.lastIndexOf('@')), host.slice(host.lastIndexOf('@') + 1)];
  }
  if (bad) return { err: nx ? "% Invalid command at '^' marker." : '% Invalid input detected at \'^\' marker.' };
  if (!host) return { err: nx ? '% Incomplete command' : '% Incomplete command.' };
  const ip4 = parseIp(host), ip6 = ip4 == null ? parseIp6(host) : null;
  if (ip4 == null && ip6 == null) return { err: nx ? `ssh: Could not resolve hostname ${host}: Name or service not known` : `% Unknown command or computer name, or unable to find computer address`, hint: '這個模擬的設備不查 DNS：請寫 IP 位址' };
  if (nx && ip6 != null && !c.endsWith('6')) return { err: `% Invalid host/interface ${host}`, hint: `NX-OS 連 IPv6 的位址要用 ${proto}6：${proto}6 ${user ? user + '@' : ''}${host}${vrf ? ' vrf ' + vrf : ''}` };
  if (nx && ip4 != null && c.endsWith('6')) return { err: `% Invalid host/interface ${host}`, hint: `${c} 只接 IPv6 的位址：IPv4 用 ${proto}` };
  if (port != null && port !== (proto === 'ssh' ? 22 : 23)) return { err: nx ? `${proto === 'ssh' ? `ssh: connect to host ${host} port ${port}` : 'telnet: Unable to connect to remote host'}: Connection refused` : IOS_ERR.refused, hint: '這個模擬的設備只在標準的埠（SSH 22、Telnet 23）上聽' };
  if (proto === 'ssh' && !user) user = sessUser || (nx ? 'admin' : '');
  if (proto === 'ssh' && !user) return { err: '% No user specified nor available for SSH client', hint: 'console 上沒有登入的帳號，IOS 不知道要用哪一個：用 ssh -l <帳號> <位址> 指定' };
  if (vrf && vrf !== 'default' && !(d.vrfs || {})[vrf] && !d.ifaces.some((i) => (i.vrf || '') === vrf)) return { err: nx ? `% VRF ${vrf} not found` : `% VRF ${vrf} does not have a usable source address` };
  return { proto, user, host, ip: ip4 != null ? ip4 : ip6, v6: ip6 != null, vrf: vrf === 'default' ? '' : vrf, src, port };
}

/** 這台設備自己的位址（IPv4 是數字、IPv6 是 BigInt） */
const ownsAddr = (d, ip) => d.ifaces.some((i) => i.rt && (typeof ip === 'bigint' ? ((i.rt.v6 && i.rt.v6.addrs) || []).some((a) => a.ip === ip) : i.rt.ip === ip));
/** FortiGate：execute ssh <帳號>@<位址> [<埠>]、execute ssh6 …、execute telnet <位址> [<埠>]。錯誤和 FortiOS 其他指令一樣是 command parse error */
function parseFg(st, d, line, sessUser) {
  const w = String(line).trim().split(/\s+/), sub = (w[1] || '').toLowerCase(), proto = sub.startsWith('ssh') ? 'ssh' : 'telnet', six = sub === 'ssh6';
  const perr = (x) => ({ err: `command parse error before '${x}'`, more: 'Command fail. Return code -61' });
  let host = w[2] || '', user = '';
  if (!host) return perr(w[1]);
  if (w[3] != null && !/^\d+$/.test(w[3])) return perr(w[3]);
  if (w.length > 4) return perr(w[4]);
  const port = w[3] != null ? +w[3] : undefined;
  if (proto === 'ssh' && host.includes('@')) [user, host] = [host.slice(0, host.lastIndexOf('@')), host.slice(host.lastIndexOf('@') + 1)];
  const ip4 = parseIp(host), ip6 = ip4 == null ? parseIp6(host) : null;
  if (ip4 == null && ip6 == null) return { err: proto === 'ssh' ? `ssh: Could not resolve hostname ${host}: Name or service not known` : `${host}: Unknown host`, hint: '這個模擬的設備不查 DNS：請寫 IP 位址' };
  // ssh 只走 IPv4、ssh6 只走 IPv6（OpenSSH 的 -4 / -6）
  if (proto === 'ssh' && (six ? ip4 != null : ip6 != null)) return { err: `ssh: Could not resolve hostname ${host}: Address family for hostname not supported`, hint: six ? 'execute ssh6 只接 IPv6 的位址：IPv4 用 execute ssh' : `IPv6 的位址要用 execute ssh6：execute ssh6 ${user || 'admin'}@${host}` };
  if (proto === 'telnet' && ownsAddr(d, ip4 != null ? ip4 : ip6)) return { err: 'Telnet to local telnet server is not allowed', more: 'Command fail. Return code -61' };
  if (port != null && port !== (proto === 'ssh' ? 22 : 23)) return { err: proto === 'ssh' ? `ssh: connect to host ${host} port ${port}: Connection refused` : 'Failed to connect to specified unit.', hint: '這個模擬的設備只在標準的埠（SSH 22、Telnet 23）上聽' };
  if (proto === 'ssh' && !user) user = sessUser || 'admin';
  return { proto, user, host, ip: ip4 != null ? ip4 : ip6, v6: ip6 != null, six, port, vrf: undefined };
}

/** FortiGate 的 execute ssh-options | ssh6-options | telnet-options：之後的連線從哪個介面、哪個位址出去（只存在這次開機，不寫進設定） */
export function fgOptions(app, devId, line, print) {
  const st = app.state, d = st.devices[devId], w = String(line).trim().split(/\s+/), kind = w[1].toLowerCase().replace(/-options$/, ''), sub = (w[2] || '').toLowerCase(), arg = w[3];
  const all = (((st.dyn ||= {}).fgOpt ||= {})[devId] ||= {}), o = (all[kind] ||= { intf: '', src: '' });
  const perr = (x) => { print(`command parse error before '${x}'`, 'warn'); print('Command fail. Return code -61', 'warn'); return {}; };
  if (sub === 'interface') {
    if (!arg) return perr(w[2]);
    if (arg.toLowerCase() === 'auto') o.intf = '';
    else { const i = ifaceOf(d, arg); if (!i) return perr(arg); o.intf = i.label; }
    return { changed: true };
  }
  if (sub === 'source') {
    if (!arg) return perr(w[2]);
    if (arg.toLowerCase() === 'auto') { o.src = ''; return { changed: true }; }
    const ip = kind === 'ssh6' ? parseIp6(arg) : parseIp(arg);
    if (ip == null) return perr(arg);
    if (!ownsAddr(d, ip)) print(`  ↳ ${arg} 不是 ${d.name} 自己的位址：連線會送不出去（來源要寫這台設備介面上的位址）`, 'hint');
    o.src = arg;
    return { changed: true };
  }
  if (sub === 'view-settings') { print(`interface: ${o.intf || 'auto'}`); print(`source: ${o.src || 'auto'}`); return {}; }
  if (sub === 'reset') { delete all[kind]; return { changed: true }; }
  return perr(w[2] || w[1]);
}

/**
 * ssh / telnet 指令：開始連線。sess 是這台設備的工作階段（engine/ios.js 的 iosSession）。
 * 回傳和 iosRun 一樣的結果 { changed, wait, xfer }
 */
export function hopStart(app, devId, sess, line, print) {
  const st = app.state, d = st.devices[devId], fg = d.kind === 'firewall', nx = isNexus(d) || fg; // nx：用戶端是 OpenSSH（NX-OS、FortiOS）
  if (fg && /-options$/i.test(String(line).trim().split(/\s+/)[1] || '')) return fgOptions(app, devId, line, print);
  const p = parseHop(st, d, line, sess.user);
  if (p.err) { print(p.err, 'warn'); if (p.more) print(p.more, 'warn'); if (p.hint) print('  ↳ ' + p.hint, 'hint'); return {}; }
  // 來源：寫了 source-interface 就用它；IOS 的 ip ssh | telnet source-interface；NX-OS 的 ip ssh source-interface [vrf]
  const extra = {};
  if (p.src) {
    const i = ifaceOf(d, p.src), a6 = i && i.rt && i.rt.v6 && (i.rt.v6.addrs || [])[0];
    if (!i || !i.rt || (p.v6 ? !a6 : i.rt.ip == null)) { print(nx ? "% Invalid command at '^' marker." : `% ${p.src} 沒有 ${p.v6 ? 'IPv6 ' : ''}位址，不能當來源`, 'warn'); return {}; }
    if (p.v6) extra.src = a6.ip; else { extra.srcIp = i.rt.ip; extra.vrf = i.vrf || ''; }
  } else if (fg) {
    // execute ssh-options | ssh6-options | telnet-options 設的來源
    const opt = ((((st.dyn || {}).fgOpt || {})[devId] || {})[p.six ? 'ssh6' : p.proto]) || {}, i = opt.intf && ifaceOf(d, opt.intf);
    if (opt.src) {
      const a = p.v6 ? parseIp6(opt.src) : parseIp(opt.src);
      // 不是自己的位址：OpenSSH 的 -b 綁不上去，馬上失敗
      if (a != null && !ownsAddr(d, a)) {
        print(`bind ${opt.src}: Cannot assign requested address`, 'bad');
        print(p.proto === 'ssh' ? `ssh: connect to host ${p.host} port 22: Cannot assign requested address` : 'Failed to connect to specified unit.', 'bad');
        print(`  ↳ execute ${p.six ? 'ssh6' : p.proto}-options source 設的 ${opt.src} 不是 ${d.name} 自己的位址（execute ${p.six ? 'ssh6' : p.proto}-options reset 改回自動）`, 'hint');
        return {};
      }
      if (a != null) extra[p.v6 ? 'src' : 'srcIp'] = a;
    }
    else if (i && i.rt) { const a6 = i.rt.v6 && (i.rt.v6.addrs || [])[0]; if (p.v6 && a6) extra.src = a6.ip; else if (!p.v6 && i.rt.ip != null) extra.srcIp = i.rt.ip; }
  } else if (p.v6) Object.assign(extra, mgmtSrc6(d, p.proto));
  else if (!nx) {
    const m = mgmtSpec(d, p.proto);
    if (p.vrf != null) extra.vrf = p.vrf; else Object.assign(extra, m);
    if (m.srcIp != null && (m.vrf || '') === (extra.vrf || '')) extra.srcIp = m.srcIp;
  } else if (!p.v6) {
    extra.vrf = p.vrf || '';
    const k = p.proto === 'ssh' ? 'ssh' : 'telnet', id = extra.vrf ? ((d.srcIfVrf || {})[extra.vrf] || {})[k] : (d.srcIf || {})[k];
    const i = id && d.ifaces.find((x) => x.id === id);
    if (i && (i.vrf || '') === extra.vrf && i.rt && i.rt.ip != null) extra.srcIp = i.rt.ip;
  }
  const at = p.v6 ? (nx ? fmtIp6(p.ip) : p.host.toUpperCase()) : fmtIp(p.ip);
  const o = remoteOpen(st, devId, p.proto, p.ip, p.user, extra);
  const res = { changed: true, xfer: o.res };
  if (p.proto === 'telnet') print(nx ? `Trying ${at}...` : `Trying ${at} ... ${o.ok || o.noPass ? 'Open' : ''}`.trimEnd());
  const connected = () => { print(`Connected to ${at}.`); if (!fg) print("Escape character is '^]'."); };
  if (o.noPass) {
    if (nx) connected();
    print('');
    print('Password required, but none set', 'bad');
    print(nx ? 'Connection closed by foreign host.' : '');
    if (!nx) print(`[Connection to ${p.host} closed by foreign host]`, 'dim');
    print('  ↳ ' + o.reason, 'hint');
    return res;
  }
  if (!o.ok) {
    const e = o.refused ? 'refused' : connErrno(o.res, devId, p.v6) || 'timeout';
    if (fg && p.proto === 'telnet') print('Failed to connect to specified unit.', 'bad');
    else if (nx) print(p.proto === 'ssh' ? `ssh: connect to host ${at} port 22: ${NX_ERR[e]}` : `telnet: Unable to connect to remote host: ${NX_ERR[e]}`, 'bad');
    else print(IOS_ERR[e], 'bad');
    // 沒寫 vrf：查的是預設的路由表（管理埠在自己的 VRF 裡）
    const mg = d.ifaces.find((i) => (i.vrf || '') !== '' && /^(mgmt|gi0\/0$)/i.test(i.label) && i.rt && i.rt.ip != null);
    if ((e === 'netunreach' || e === 'hostunreach') && !extra.vrf && mg && !p.v6 && !fg) print(`  ↳ 沒有指定 VRF，查的是全域的路由表。伺服器在管理網路的話：${nx ? `${p.proto} … vrf ${mg.vrf}` : p.proto === 'ssh' ? `ssh -vrf ${mg.vrf} -l ${p.user} ${p.host}` : `telnet ${p.host} /vrf ${mg.vrf}`}`, 'hint');
    print('  ↳ ' + (o.reason || o.res.reason || '對方沒有回應'), 'hint');
    return { ...res, changed: false, wait: e === 'timeout' ? 30 : 0 };
  }
  // kt：對方主機金鑰的種類（這個模擬裡網路設備的主機金鑰都是 RSA，和主機終端機的 ssh 一樣）
  const hop = { conn: o.conn, kind: o.kind, host: p.host, at, nx, fg, proto: p.proto, auth: o.auth, stage: null, sess: null, tries: 0, user: p.user, kt: 'RSA' };
  sess.hop = hop;
  // 這一段的問題與畫面上的提示（FortiGate 的命令列直接把打的字接在提示後面：提示要自己帶一個空白）
  const inner = () => (hop.stage === 'shell' ? (hop.kind === 'forti' ? hop.sess.prompt().trimEnd() : hop.sess.prompt()) : hop.ask || '');
  hop.prompt = () => { const s = inner(); return fg && s && !/\s$/.test(s) ? s + ' ' : s; };
  Object.defineProperty(hop, 'pending', { get: () => (hop.stage === 'shell' ? hop.sess.pending : { prompt: hop.ask, ...(hop.secret ? { secret: true } : {}) }) });
  if (o.open) {
    if (p.proto === 'telnet' && nx) connected();
    banner(st, hop, print);
    shell(app, hop);
    print('（對方的 line vty 是 no login：連進來不用帳號密碼）', 'hint');
    return res;
  }
  if (p.proto === 'ssh') {
    if (nx) {
      // NX-OS 的用戶端是 OpenSSH：第一次連要確認主機金鑰（和 copy scp:// 記在同一個地方）
      const known = (((st.dyn ||= {}).nxKnown ||= {})[devId] ||= {}), fp = hostKey(st.devices[o.conn.to]);
      if (known[at] && known[at] !== fp) {
        ['@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@', '@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @', '@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@', `Host key for ${at} has changed and you have requested strict checking.`, 'Host key verification failed.'].forEach((l) => print(l, 'bad'));
        remoteClose(st, o.conn);
        sess.hop = null;
        return res;
      }
      if (!known[at] && fg) {
        // FortiOS 不問：直接記下來
        known[at] = fp;
        print(`Warning: Permanently added '${at}' (${hop.kt}) to the list of known hosts.`);
      } else if (!known[at]) {
        print(`The authenticity of host '${at} (${at})' can't be established.`);
        print(`${hop.kt} key fingerprint is ${fp}.`);
        print('This key is not known by any other names.');
        hop.fp = fp;
        hop.stage = 'key';
        hop.ask = 'Are you sure you want to continue connecting (yes/no/[fingerprint])?';
        return res;
      }
    }
    askPass(hop, print);
    return res;
  }
  // Telnet：對方印 User Access Verification，接著問帳號（line 的話只問密碼）
  if (nx) connected();
  print('');
  banner(st, hop, print);
  print('User Access Verification');
  print('');
  if (o.auth === 'line') { hop.stage = 'pass'; hop.ask = 'Password:'; hop.secret = true; print('Password:'); } else { hop.stage = 'user'; hop.ask = 'Username:'; hop.secret = false; }
  return res;
}

const banner = (st, hop, print) => { const b = (st.devices[hop.conn.to].mgmt || {}).banner; if (b) { print(''); print(b); print(''); } };
const askPass = (hop, print) => {
  hop.stage = 'pass';
  hop.secret = true;
  hop.ask = hop.nx ? `${hop.user}@${hop.at}'s password:` : 'Password:';
  print(hop.ask);
};
/** 登入了：之後打的每一行交給對方的工作階段 */
function shell(app, hop) {
  const st = app.state, c = hop.conn;
  hop.stage = 'shell';
  hop.ask = '';
  hop.secret = false;
  const line = 'vty' + Math.max(0, ((st.dyn.vty || {})[c.to] || []).findIndex((v) => v.cid === c.cid));
  hop.sess = hop.kind === 'ios' ? iosSession(() => app.state.devices[c.to], () => app.state, { user: c.user || '(line)', line, ip: c.seen, priv: c.priv ?? 15 }) : fortiSession(() => app.state.devices[c.to], () => app.state);
}
/** 結束這一段，回到自己的命令列 */
function end(sess, hop, print, how, hint) {
  if (hop.nx) print(how === 'closed' ? (hop.proto === 'ssh' ? `Connection to ${hop.at} closed.` : 'Connection closed by foreign host.') : how, how === 'closed' ? 'dim' : 'bad');
  else if (how === 'closed') { print(''); print(`[Connection to ${hop.host} closed by foreign host]`, 'dim'); } else print(how, 'bad');
  if (hint) print('  ↳ ' + hint, 'hint');
  sess.hop = null;
}

/**
 * 連線中（sess.hop）：這一行是回答對方的問題，或送到對方的命令列
 */
export function hopInput(app, devId, sess, line, print) {
  const st = app.state, hop = sess.hop, c = hop.conn;
  if (hop.stage === 'key') {
    const a = line.trim();
    if (/^yes$/i.test(a) || a === hop.fp) {
      ((st.dyn.nxKnown ||= {})[devId] ||= {})[hop.at] = hop.fp;
      print(`Warning: Permanently added '${hop.at}' (${hop.kt}) to the list of known hosts.`);
      askPass(hop, print);
    } else if (/^no$/i.test(a)) { remoteClose(st, c); print('Host key verification failed.', 'bad'); sess.hop = null; } else hop.ask = "Please type 'yes', 'no' or the fingerprint:";
    return { changed: true };
  }
  if (hop.stage === 'user') { c.user = line.trim(); hop.stage = 'pass'; hop.ask = 'Password:'; hop.secret = true; print('Password:'); return {}; }
  if (hop.stage === 'pass') {
    const a = remoteLogin(st, c, line);
    if (a.ok) {
      if (hop.proto === 'ssh') banner(st, hop, print);
      if (a.aaa) print(`（AAA：${a.aaa.trail.join(' → ')}；權限等級 ${a.priv}）`, 'dim');
      shell(app, hop);
      return { changed: true };
    }
    const why = a.reason || (a.aaa ? 'AAA：' + a.aaa.trail.join(' → ') : a.hint) || '';
    if (a.closed) {
      if (hop.proto === 'ssh') {
        if (hop.nx) { print(`${c.user}@${hop.at}: Permission denied (${sshMethods(st.devices[c.to]).join(',')}).`, 'bad'); if (why) print('  ↳ ' + why, 'hint'); sess.hop = null; }
        else end(sess, hop, print, '% Authentication failed.', why);
      } else {
        print(hop.auth === 'line' ? '% Bad passwords' : '% Login invalid', 'bad');
        end(sess, hop, print, 'closed', why);
      }
      return { changed: true };
    }
    if (hop.proto === 'ssh') {
      if (hop.nx) print('Permission denied, please try again.', 'bad');
      if (why) print('  ↳ ' + why, 'hint');
      askPass(hop, print);
    } else if (hop.auth === 'line') { print('% Login invalid', 'bad'); print(''); print('Password:'); } else { print('% Login invalid', 'bad'); print(''); hop.stage = 'user'; hop.ask = 'Username:'; hop.secret = false; }
    return { changed: true };
  }
  // 已經登入：先看是不是要結束這一段（對方在最外層、沒有在問問題、自己也沒有再連到下一台）
  const r = hop.sess, ios = hop.kind === 'ios', low = line.trim().toLowerCase();
  const atTop = ios ? r.mode === 'exec' && !r.pending : !r.depth;
  if (atTop && ['exit', 'logout', 'quit'].includes(low)) {
    remoteClose(st, c);
    end(sess, hop, print, 'closed');
    return { changed: true };
  }
  const sent = remoteSend(st, c, line);
  if (!sent.ok) {
    if (sent.by === 'net') { remoteClose(st, c); end(sess, hop, print, hop.nx ? `packet_write_wait: Connection to ${hop.at} port ${hop.proto === 'ssh' ? 22 : 23}: Broken pipe` : '% Connection timed out; remote host not responding', '這一行沒有送到對方：' + sent.reason); }
    else end(sess, hop, print, 'closed', `${st.devices[c.to] ? st.devices[c.to].name : '對方'} 把這條登入連線結束了（閒置太久被登出，或設備重新開機了）`);
    return { changed: true };
  }
  const out = ios ? iosRun(app, c.to, r, line, print) : fortiRun(app, c.to, r, line, print);
  if (out.reloaded) end(sess, hop, print, 'closed', '對方重新開機了：所有登入的連線都會中斷');
  return { clear: out.clear, changed: true, wait: out.wait || 0, xfer: out.xfer || null };
}
