// 維運相關的頁面：伺服器角色（TFTP / FTP / Syslog / NTP / 網管）、檔案、SNMP 網管、背景流量、SSH 設定
import { h, button, toast } from './dom.js';
import { inp, sel, toggle, field, note, kv, del, cardHead, grid2, bind, isIp, isNum } from './form.js';
import { fmtIp, parseIp } from '../engine/ip.js';
import { fmtDur } from '../engine/sim.js';
import { isTftp, isFtp, isScp, fmtBytes, isCiscoOs } from '../engine/files.js';
import { pcapBytes } from '../engine/pcap.js';
import { SIM_EPOCH } from '../engine/ops.js';
import { saveBinary } from './save.js';
import { nmsOf, pollOne } from '../engine/snmp.js';
import { nfTop } from '../engine/netflow.js';
import { genKey, vtyMode, hostKey } from '../engine/remote.js';
import { isNexus } from '../engine/mtu.js';
import { parsePub, keyLabel, fpSha256 } from '../engine/sshkeys.js';

const SERVER_MODELS = new Set(['tower', 'rack1u', 'nas', 'gpusrv', 'gpusrv8', 'stornode']);
export const isServer = (d) => SERVER_MODELS.has(d.model);

// ───────────────────────── 伺服器角色 ─────────────────────────

const ROLES = [
  ['dns', 'DNS 伺服器', 'udp', 53, '把名稱翻譯成 IP 位址（A / CNAME / MX / PTR）'],
  ['tftp', 'TFTP 伺服器', 'udp', 69, '備份設定、放韌體。不用帳號密碼，任何人都能讀寫'],
  ['ftp', 'FTP 伺服器', 'tcp', 21, '要帳號密碼，但帳號密碼和檔案內容都是明文'],
  ['scp', 'SCP / SFTP 伺服器', 'tcp', 22, '走 SSH：帳號密碼與檔案內容都加密。帳號和 FTP 共用'],
  ['syslog', 'Syslog 伺服器', 'udp', 514, '收集各設備送來的紀錄'],
  ['ntp', 'NTP 伺服器', 'udp', 123, '替其他設備報時'],
  ['nms', 'SNMP 網管 (NMS)', 'udp', 162, '定時向設備查詢流量與狀態，也接收設備送來的 Trap'],
];
const hasRole = (d, proto, port) => (d.services || []).some((s) => s.proto === proto && s.port === port);

export function serverRolesCard(ctx) {
  const { dev } = ctx;
  return h('div', { class: 'card' }, cardHead('伺服器角色'),
    h('p', { class: 'tip', text: '這台伺服器上跑哪些服務。開啟之後，其他設備才連得到對應的連接埠。' }),
    h('div', { class: 'toggles' }, ROLES.map(([id, label, proto, port, hint]) => toggle(ctx, () => hasRole(dev, proto, port), (on) => {
      dev.services = (dev.services || []).filter((s) => !(s.proto === proto && s.port === port));
      if (on) dev.services.push({ proto, port, name: label.replace(/ 伺服器| \(NMS\)/, '') });
      if (id === 'tftp' || id === 'ftp' || id === 'scp') dev.files ||= {};
      if ((id === 'ftp' || id === 'scp') && on) dev.ftpUsers ||= [{ user: 'backup', pass: 'Backup#2026' }];
      if (id === 'nms') { if (on) dev.nms ||= { targets: [] }; else delete dev.nms; }
      if (id === 'dns') {
        dev.services = dev.services.filter((x) => !(x.proto === 'tcp' && x.port === 53));
        if (on) { dev.services.push({ proto: 'tcp', port: 53, name: 'DNS（區域轉送）' }); dev.dnsZone ||= { records: [] }; } else { delete dev.dnsZone; delete dev.dnsRecords; }
      }
    }, `${label}（${proto.toUpperCase()} ${port}）`, { rerender: true, title: hint })),
    toggle(ctx, () => !!dev.cucm, (on) => {
      // CUCM 同時提供 TFTP（電話的設定檔）與 SIP（註冊、撥號）
      if (on) {
        dev.cucm ||= { autoReg: true, first: 2001, phones: [] };
        for (const [proto, port, name] of [['udp', 69, 'TFTP'], ['udp', 5060, 'SIP']]) if (!hasRole(dev, proto, port)) (dev.services ||= []).push({ proto, port, name });
        dev.files ||= {};
      } else {
        delete dev.cucm;
        dev.services = (dev.services || []).filter((x) => !(x.proto === 'udp' && x.port === 5060));
      }
    }, 'Cisco Unified CM（IP 電話的通話伺服器：TFTP 69 + SIP 5060）', { rerender: true, title: '電話從這裡下載設定檔並註冊' })));
}

// ───────────────────────── 檔案 ─────────────────────────

export function filesTab(ctx, body) {
  const { dev, state } = ctx;
  const files = (dev.files ||= {});
  body.append(h('p', { class: 'tip', text: '網路設備用 TFTP / FTP 把設定備份到這裡，也從這裡下載設定與韌體。設備端的指令：copy running-config tftp:、copy tftp: flash:（Cisco），execute backup config tftp …（FortiGate）。電腦的終端機也可以來拿：tftp <IP> -c get <檔名>；開了 SCP / SFTP 的話是 scp <帳號>@<IP>:<檔名> . 與 sftp <帳號>@<IP>。' }));
  const card = h('div', { class: 'card' }, cardHead(`檔案（${Object.keys(files).length}）`));
  const names = Object.keys(files).sort(), made = dev.fileDirs || {};
  if (!names.length && !Object.keys(made).length) card.append(note('muted', '還沒有任何檔案。'));
  // 用 sftp 的 mkdir、scp -r、ftp 的 mkdir 做出來的目錄（裡面的檔案照路徑列在下面）；刪目錄連同裡面的東西一起刪
  for (const p of Object.keys(made).sort()) {
    const pre = p + '/', n = names.filter((k) => k.startsWith(pre)).length;
    card.append(h('div', { class: 'line' }, h('b', { class: 'mono', text: pre }),
      h('span', { class: 'mono muted', style: { marginLeft: 'auto' }, text: `目錄 · ${n ? `${n} 個檔案` : '空的'}` }),
      del(() => {
        for (const k of Object.keys(files)) if (k.startsWith(pre)) delete files[k];
        for (const k of Object.keys(made)) if (k === p || k.startsWith(pre)) delete made[k];
        if (!Object.keys(made).length) delete dev.fileDirs;
        ctx.commit(true);
      })));
  }
  for (const n of names) {
    const f = files[n];
    card.append(h('div', { class: 'line' }, h('b', { class: 'mono', text: n }),
      h('span', { class: 'mono muted', style: { marginLeft: 'auto' }, text: `${fmtBytes(f.size)} · ${f.kind === 'config' ? '設定檔' : f.kind === 'image' ? '韌體' : f.kind === 'pcap' ? '封包擷取' : f.kind === 'backup' ? 'UCS 備份' : '其他'}${f.t >= 0 ? ` · ${fmtDur(state.clock - f.t)}前` : ''}` }),
      del(() => { delete files[n]; ctx.commit(true); })));
    if (f.kind === 'image') card.append(h('div', { class: 'mono muted', style: { fontSize: '11px', paddingLeft: '4px' }, text: `MD5 ${f.md5}` }));
    if (f.kind === 'pcap' && (f.frames || []).length) card.append(h('div', { class: 'addrow' }, button(`下載 ${n}（${f.frames.length} 個封包，用 Wireshark 打開）`, { small: true, ic: 'download', onclick: () => saveBinary(n, pcapBytes(f.frames, Math.floor(SIM_EPOCH / 1000) + (f.t0 || 0), f.snap), 'application/vnd.tcpdump.pcap', `已下載 ${n}`) })));
  }
  body.append(card);
  if (isFtp(dev) || isScp(dev)) {
    const users = (dev.ftpUsers ||= []);
    const c2 = h('div', { class: 'card' }, cardHead(isScp(dev) && !isFtp(dev) ? 'SCP 帳號' : isScp(dev) ? 'FTP / SCP 帳號' : 'FTP 帳號'), h('div', { class: 'thead c-user' }, h('span', { text: '帳號' }), h('span', { text: '密碼' }), h('span')));
    users.forEach((u, n) => {
      c2.append(h('div', { class: 'trow c-user' }, inp(ctx, ...bind(u, 'user'), { ph: '帳號', mono: false }), inp(ctx, ...bind(u, 'pass'), { ph: '密碼' }), del(() => { users.splice(n, 1); ctx.commit(true); })));
      // 這個帳號的 ~/.ssh/authorized_keys：電腦用 ssh-copy-id 裝上來的公鑰（有對應私鑰的人登入不用密碼）
      if (isScp(dev)) (u.keys || []).forEach((line, k) => {
        const p = parsePub(line);
        c2.append(h('div', { class: 'line', style: { paddingLeft: '10px' } }, h('span', { class: 'mono muted', style: { fontSize: '11px', overflowWrap: 'anywhere' }, text: p ? `authorized_keys：${keyLabel(p.type)} ${fpSha256(p.blob)}${p.comment ? ' ' + p.comment : ''}` : `authorized_keys：${line}` }),
          h('span', { style: { marginLeft: 'auto' } }, del(() => { u.keys.splice(k, 1); if (!u.keys.length) delete u.keys; ctx.commit(true); }))));
      });
    });
    // 只開 SCP（或只開 FTP）的伺服器只有其中一段說明：false 不能直接放進去（畫面上會變成「false」）
    c2.append(h('div', { class: 'addrow' }, button('新增帳號', { ic: 'plus', small: true, onclick: () => { users.push({ user: '', pass: '' }); ctx.commit(true); } })),
      ...[isFtp(dev) && note('warn', 'FTP 的帳號密碼和 Telnet 一樣是明文：在線路上側錄就看得到。'),
        isScp(dev) && note('muted', 'SCP / SFTP 走 SSH：電腦上用 ssh-keygen 做一把金鑰，再用 ssh-copy-id <帳號>@<IP> 把公鑰裝上來，之後登入就不用打密碼。')].filter(Boolean));
    body.append(c2);
  }
  void isTftp;
}

// ───────────────────────── SNMP 網管 ─────────────────────────

const pct = (x) => (x == null ? '—' : x < 0.1 && x > 0 ? '<0.1%' : `${x.toFixed(x < 10 ? 1 : 0)}%`);
function bar(v) {
  const w = Math.max(0, Math.min(100, v || 0));
  return h('span', { class: 'ubar' + (w >= 80 ? ' hot' : w >= 50 ? ' warm' : '') }, h('i', { style: { width: w + '%' } }));
}
function spark(hist, key) {
  if (!hist || hist.length < 2) return null;
  const W = 120, H = 22, n = hist.length;
  const pts = hist.map((x, k) => `${((k / (n - 1)) * W).toFixed(1)},${(H - (Math.min(100, x[key]) / 100) * H).toFixed(1)}`).join(' ');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('class', 'spark');
  const pl = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
  pl.setAttribute('points', pts);
  svg.append(pl);
  return svg;
}
const TRAP_TEXT = { linkDown: '介面斷線', linkUp: '介面上線', coldStart: '設備重新開機', authenticationFailure: '有人用錯誤的 community 查詢' };

export function nmsTab(ctx, body) {
  const { dev, state, app } = ctx;
  const cfg = (dev.nms ||= { targets: [] });
  body.append(h('p', { class: 'tip', text: '網管伺服器每 60 秒用 SNMP 問一次每台設備：各個介面收送了多少位元組、有沒有錯誤。兩次之間的差就是使用率。設備那一端要先開啟 SNMP，而且帳號 / community 要對得上。' }));
  const card = h('div', { class: 'card' }, cardHead('監控的設備'));
  cfg.targets.forEach((t, n) => {
    card.append(h('div', { class: 'sub' },
      grid2(
        field('設備 IP', inp(ctx, ...bind(t, 'ip'), { ph: '例如 10.0.99.2', check: isIp })),
        field('版本', sel(ctx, () => t.ver || 'v2c', (v) => { t.ver = v; }, [['v2c', 'v2c（community）'], ['v3', 'v3（帳號 + 認證 + 加密）']], { rerender: true })),
        (t.ver || 'v2c') === 'v2c' && field('Community', inp(ctx, ...bind(t, 'community'), { ph: '例如 public' })),
        t.ver === 'v3' && field('使用者', inp(ctx, ...bind(t, 'user'), { ph: '例如 nms', mono: false })),
        t.ver === 'v3' && field('認證密碼 (SHA)', inp(ctx, ...bind(t, 'auth'), { ph: '至少 8 個字元' })),
        t.ver === 'v3' && field('加密密碼 (AES)', inp(ctx, ...bind(t, 'priv'), { ph: '至少 8 個字元' }))),
      h('div', { class: 'addrow' }, del(() => { cfg.targets.splice(n, 1); ctx.commit(true); }, '不再監控這台'))));
  });
  card.append(h('div', { class: 'addrow' },
    button('新增監控的設備', { ic: 'plus', small: true, onclick: () => { cfg.targets.push({ ip: '', ver: 'v2c', community: '' }); ctx.commit(true); } }),
    button('立刻輪詢一次', { small: true, onclick: () => { for (const t of cfg.targets) if (t.ip) pollOne(state, dev, t); app.refreshLive(); toast('已經向每台設備查詢一次（使用率要有兩次輪詢才算得出來）'); } })));
  body.append(card);
  body.append(ctx.live(() => {
    const r = nmsOf(state, dev.id);
    return cfg.targets.filter((t) => t.ip).map((t) => {
      const x = r.targets[t.ip];
      if (!x) return h('div', { class: 'card' }, cardHead(t.ip), note('muted', '還沒有輪詢過（每 60 秒一次）。'));
      if (!x.ok) return h('div', { class: 'card' }, cardHead(t.ip), note('warn', `沒有回應：${x.why}`), note('muted', `上次查詢 ${fmtDur(state.clock - x.t)}前`));
      const ifs = Object.entries(x.ifs).filter(([, i]) => i.up);
      return h('div', { class: 'card' }, cardHead(`${x.sys.name}（${t.ip}）`),
        h('div', { class: 'kv ok' }, kv('開機時間', fmtDur(x.sys.uptime)), kv('版本', x.sys.descr), x.sys.location && kv('位置', x.sys.location), kv('上次查詢', `${fmtDur(state.clock - x.t)}前`)),
        ifs.length ? h('div', { class: 'nms-ifs' }, ifs.map(([pid, i]) => h('div', { class: 'nms-if' + (i.errD > 0 ? ' bad' : '') },
          h('b', { class: 'mono', text: i.name }), h('span', { class: 'mono muted', text: i.speed >= 1000 ? i.speed / 1000 + 'G' : i.speed + 'M' }),
          h('span', { class: 'mono', text: '收' }), bar(i.util && i.util.in), h('span', { class: 'mono', text: pct(i.util && i.util.in) }),
          h('span', { class: 'mono', text: '送' }), bar(i.util && i.util.out), h('span', { class: 'mono', text: pct(i.util && i.util.out) }),
          spark(x.hist[pid], i.util && i.util.in > i.util.out ? 'in' : 'out'),
          i.errD > 0 && h('em', { text: `這段時間多了 ${i.errD} 個錯誤` })))) : note('muted', '沒有任何介面在線上。'),
        ifs.some(([, i]) => !i.util) && note('muted', '使用率要等第二次輪詢才算得出來。'));
    });
  }));
  // NetFlow 收集器：開著 UDP 2055（或其他埠）就收得到路由器匯出的流量紀錄
  const nfPort = (dev.services || []).find((x) => x.proto === 'udp' && /NetFlow/.test(x.name || ''));
  body.append(h('div', { class: 'card' }, cardHead('NetFlow（流量大戶）'),
    h('div', { class: 'toggles' }, toggle(ctx, () => !!nfPort, (on) => {
      dev.services = (dev.services || []).filter((x) => !(x.proto === 'udp' && /NetFlow/.test(x.name || '')));
      if (on) dev.services.push({ proto: 'udp', port: 2055, name: 'NetFlow 收集器' });
    }, '當 NetFlow 收集器（接收 UDP 2055）', { rerender: true })),
    ctx.live(() => {
      const top = nfTop(state, dev);
      if (!top.length) return note('muted', nfPort ? `還沒有收到 NetFlow。路由器要在流量進來的介面收集（ip flow ingress 或 ip flow monitor … input），再匯出到這台的 UDP ${nfPort.port}（ip flow-export destination 或 flow exporter）。` : '打開上面的開關，這台就會接收路由器匯出的 NetFlow。');
      const sum = top.reduce((a, r) => a + r.bytes, 0) || 1;
      return top.slice(0, 10).map((r) => h('div', { class: 'line' }, h('b', { class: 'mono', text: fmtIp(r.src) }),
        h('span', { class: 'mono', text: `${fmtBytes(r.bytes)}（${Math.round((r.bytes / sum) * 100)}%）` }),
        h('span', { class: 'muted', style: { marginLeft: 'auto' }, text: `→ ${[...r.dsts].slice(0, 2).join('、')}${r.dsts.size > 2 ? ' …' : ''}` })));
    })));
  body.append(h('div', { class: 'card' }, cardHead('收到的 Trap'), ctx.live(() => {
    const tr = nmsOf(state, dev.id).traps;
    if (!tr.length) return note('muted', '還沒有收到任何 Trap。設備要設定 Trap 的接收端（snmp-server host）並開啟 snmp-server enable traps，發生事件時才會主動通知。');
    return tr.slice(-20).reverse().map((x) => h('div', { class: 'line' }, h('b', { class: 'mono', text: x.from }),
      h('span', { text: `${x.info && x.info.admin ? '介面被關閉 (shutdown)' : TRAP_TEXT[x.kind] || x.kind}${x.info && x.info.ifName ? '：' + x.info.ifName : ''}` }), h('span', { class: 'muted', style: { marginLeft: 'auto' }, text: `${fmtDur(state.clock - x.t)}前` })));
  })));
}

// ───────────────────────── 背景流量 ─────────────────────────

export function flowsCard(ctx) {
  const { dev, state } = ctx;
  const all = (state.flows ||= []);
  const mine = all.filter((f) => f.from === dev.id);
  const card = h('div', { class: 'card' }, cardHead('持續傳輸（背景流量）'),
    h('p', { class: 'tip', text: '讓這台主機一直送資料到另一個位址（像是備份或影音串流）。共用同一條線的其他連線會被分走頻寬。' }));
  for (const f of mine) {
    card.append(h('div', { class: 'sub' },
      grid2(
        field('名稱', inp(ctx, ...bind(f, 'label'), { ph: '例如 夜間備份', mono: false })),
        field('目的 IP', inp(ctx, ...bind(f, 'ip'), { ph: '例如 10.0.10.20', check: isIp })),
        field('想要的速率 (Mbps)', inp(ctx, () => String(f.mbps ?? ''), (v) => { f.mbps = +v || 0; }, { ph: '例如 400', check: isNum(1, 100000) }))),
      h('div', { class: 'toggles' }, toggle(ctx, () => f.on !== false, (v) => { f.on = v; }, '傳輸中')),
      ctx.live(() => {
        const r = f.rt;
        if (f.on === false) return note('muted', '已暫停。');
        if (!r) return null;
        if (r.why) return note('warn', `送不出去：${r.why}`);
        const satDev = r.sat && state.devices[r.sat.dev];
        return note(r.full || r.sat ? 'warn' : 'ok', `目前 ${r.mbps} Mbps${r.full ? `，想要 ${f.mbps}：瓶頸在 ${r.where}` : ''}${r.sat && !r.full && satDev ? `。但它經過的 ${satDev.name} 的 ${r.sat.port} 已經塞滿（${r.sat.n} 條流量在搶）：佇列一直是滿的，封包會被丟掉、重送，回應時間變長` : ''}`);
      }),
      h('div', { class: 'addrow' }, del(() => { state.flows = all.filter((x) => x !== f); ctx.commit(true); }, '刪除這個傳輸'))));
  }
  card.append(h('div', { class: 'addrow' }, button('新增持續傳輸', { ic: 'plus', small: true, onclick: () => { all.push({ id: 'f' + Date.now().toString(36), from: dev.id, ip: '', mbps: 100, label: '', on: true }); ctx.commit(true); } })));
  return card;
}

// ───────────────────────── SSH ─────────────────────────

export function sshCard(ctx) {
  const { dev, state } = ctx;
  if (!isCiscoOs(dev)) return null;
  const m = dev.mgmt;
  return h('div', { class: 'card' }, cardHead('SSH 與遠端登入'),
    grid2(
      field('網域名稱 (ip domain name)', inp(ctx, ...bind(m, 'domain'), { ph: '例如 corp.local' })),
      field('SSH 版本', sel(ctx, () => (m.sshVer === 2 ? '2' : '1.99'), (v) => { if (v === '2') m.sshVer = 2; else delete m.sshVer; }, [['1.99', '1.99（相容 1 與 2）'], ['2', '只用 2（建議）']])),
      field('vty 的登入方式', sel(ctx, () => vtyMode(dev), (v) => { m.vtyLogin = v; }, [['local', 'login local（本機帳號）'], ['line', 'login（線路密碼）'], ['none', 'no login（不驗證）']], { rerender: true })),
      vtyMode(dev) === 'line' && field('線路密碼 (password)', inp(ctx, () => m.vtyPass || '', (v) => { if (v) m.vtyPass = v; else delete m.vtyPass; }, { ph: '沒有設定就不能 Telnet 進來' }))),
    // IOS 的 SCP 伺服器：電腦上的 scp -O 靠它抓設定檔、傳韌體（NX-OS 是 feature scp-server / sftp-server，用 CLI 開）
    !isNexus(dev) && h('div', { class: 'toggles' }, toggle(ctx, () => !!m.scpServer, (on) => { if (on) m.scpServer = true; else delete m.scpServer; }, 'SCP 伺服器（ip scp server enable）')),
    // SSH 的公開金鑰驗證：IOS 是 ip ssh pubkey-chain（只存 MD5 指紋），NX-OS 是 username <帳號> sshkey（整把公鑰）。公鑰用 CLI 貼進來，這裡看得到、刪得掉
    ctx.live(() => {
      const pk = m.pubkeys || {}, rows = Object.entries(pk).flatMap(([u, list]) => list.map((e, k) => ({ u, e, k })));
      if (!rows.length) return null;
      return h('div', {}, h('div', { class: 'muted', style: { fontSize: '12px', margin: '6px 0 2px' }, text: isNexus(dev) ? 'SSH 公鑰（username … sshkey）' : 'SSH 公鑰（ip ssh pubkey-chain）' }),
        ...rows.map(({ u, e, k }) => h('div', { class: 'line' }, h('b', { class: 'mono', text: u }),
          h('span', { class: 'mono muted', style: { fontSize: '11px', marginLeft: '8px', overflowWrap: 'anywhere' }, text: e.blob ? `${keyLabel(e.type)} ${fpSha256(e.blob)}${e.comment ? ' ' + e.comment : ''}` : `key-hash ssh-rsa ${e.hash}${e.comment ? ' ' + e.comment : ''}` }),
          h('span', { style: { marginLeft: 'auto' } }, del(() => { pk[u].splice(k, 1); if (!pk[u].length) delete pk[u]; if (!Object.keys(pk).length) delete m.pubkeys; ctx.commit(true); })))));
    }),
    !isNexus(dev) && ctx.live(() => (Object.keys(m.pubkeys || {}).length || m.sshNoPass || m.sshNoKbd || m.sshNoPub ? h('div', { class: 'toggles' },
      toggle(ctx, () => !m.sshNoPub, (on) => { if (on) delete m.sshNoPub; else if (!(m.sshNoPass && m.sshNoKbd)) m.sshNoPub = true; }, 'SSH 收公開金鑰（ip ssh server authenticate user publickey）'),
      toggle(ctx, () => !(m.sshNoPass && m.sshNoKbd), (on) => { if (on) { delete m.sshNoPass; delete m.sshNoKbd; } else if (!m.sshNoPub) { m.sshNoPass = true; m.sshNoKbd = true; } }, 'SSH 收密碼（… authenticate user password / keyboard）')) : null)),
    ctx.live(() => {
      const k = m.sshKey;
      return h('div', { class: 'kv ' + (k && k.bits >= 768 ? 'ok' : '') },
        kv('RSA 金鑰', k ? `${k.bits} 位元` : '沒有（SSH 沒有啟用）'), k && kv('指紋', hostKey(dev)));
    }),
    h('div', { class: 'addrow' }, button(m.sshKey ? '重新產生 RSA 金鑰' : '產生 RSA 金鑰（2048 位元）', {
      small: true, kind: m.sshKey ? '' : 'primary',
      onclick: () => {
        const e = genKey(state, dev, 2048);
        if (e) toast(e.replace(/^% /, '').replace('Please define a hostname other than', '請先把主機名稱改掉，不能是').replace('Please define a domain-name first.', '請先設定網域名稱。'), 'bad', 4000);
        else toast(`已產生 2048 位元的 RSA 金鑰${m.sshKey.gen > 1 ? '。連過這台設備的電腦會發現指紋變了' : ''}`, 'ok');
        ctx.commit(true);
      },
    })),
    ctx.live(() => {
      const w = [];
      if (vtyMode(dev) === 'none') w.push('no login：任何人連進來都不用帳號密碼就能下指令。');
      if (vtyMode(dev) !== 'local' && m.ssh) w.push('SSH 要用本機帳號登入：登入方式請選 login local。');
      if (!m.sshKey) w.push(/^(Router|Switch)$/i.test(dev.name) ? '產生金鑰之前，要先把主機名稱改掉（不能是原廠的 Router / Switch），也要設定網域名稱。' : '產生金鑰之前要先設定網域名稱。');
      if (m.sshNoPass && m.sshNoKbd && !Object.keys(m.pubkeys || {}).length) w.push('SSH 的密碼驗證關掉了，可是 ip ssh pubkey-chain 裡沒有任何公鑰：沒有人能用 SSH 登入。');
      return w.map((x) => note('warn', x));
    }));
}

// ───────────────────────── SNMP（設備端）─────────────────────────

/**
 * NTP 的進階設定：其他的伺服器、對稱金鑰驗證。和 CLI 改的是同一份設定（mgmt.ntpMore、ntpKeys、ntpTrusted、ntpAuth）；
 * 這裡只管一把金鑰，要好幾把（每台伺服器不同把）請用 CLI
 */
export function ntpExtra(ctx) {
  const d = ctx.dev, m = d.mgmt;
  if (!m || d.kind === 'firewall') return null;
  const ids = Object.keys(m.ntpKeys || {}), id = ids[0] || '';
  const all = () => [m.ntp ? { get: () => m.ntpKey, set: (k) => { if (k) m.ntpKey = k; else delete m.ntpKey; } } : null,
    ...(m.ntpMore || []).map((x) => ({ get: () => x.key, set: (k) => { if (k) x.key = k; else delete x.key; } }))].filter(Boolean);
  const setKey = (nid, secret) => {
    const n = +nid;
    if (!secret || !(n >= 1)) { // 編號或密碼清空：這把金鑰拿掉，用到它的地方一起拿掉
      if (id) { delete m.ntpKeys[id]; for (const s of all()) if (+s.get() === +id) s.set(0); m.ntpTrusted = (m.ntpTrusted || []).filter((k) => +k !== +id); }
    } else {
      const keys = (m.ntpKeys ||= {});
      if (id && +id !== n) { delete keys[id]; for (const s of all()) if (+s.get() === +id) s.set(n); m.ntpTrusted = (m.ntpTrusted || []).map((k) => (+k === +id ? n : +k)); }
      keys[n] = secret;
    }
    if (m.ntpKeys && !Object.keys(m.ntpKeys).length) delete m.ntpKeys;
    if (m.ntpTrusted && !m.ntpTrusted.length) delete m.ntpTrusted;
  };
  const required = () => !!id && !!m.ntpAuth && all().length > 0 && all().every((s) => +s.get() === +id);
  const open = !!((m.ntpMore || []).length || ids.length || m.ntpAuth);
  return h('details', { class: 'api-tpl ntp-more', open }, h('summary', { text: 'NTP：多台伺服器、金鑰驗證' }),
    field('其他的 NTP 伺服器', inp(ctx, () => (m.ntpMore || []).map((x) => x.ip).join(', '), (v) => {
      const old = m.ntpMore || [];
      const list = v.split(/[,\s]+/).filter((x) => parseIp(x) != null && parseIp(x) !== parseIp(m.ntp || '')).map((ip) => old.find((x) => x.ip === ip) || { ip, ...(required() ? { key: +id } : {}) });
      if (list.length) m.ntpMore = list; else delete m.ntpMore;
    }, { ph: '例如 10.0.99.21, 10.0.99.22', check: (v) => v.split(/[,\s]+/).filter(Boolean).every((x) => parseIp(x) != null), rerender: true }),
    '用逗號分開。兩台報的時間不一樣時分不出誰對，兩台都不採信：要嘛一台，要嘛三台以上'),
    grid2(
      field('金鑰編號', inp(ctx, () => id, (v) => setKey(v, id ? m.ntpKeys[id] : ''), { ph: '例如 1', check: isNum(1, 65535), rerender: true })),
      field('金鑰密碼 (MD5)', inp(ctx, () => (id ? m.ntpKeys[id] : ''), (v) => setKey(id || '1', v), { ph: '伺服器要有同一把', rerender: true }))),
    h('div', { class: 'toggles' }, toggle(ctx, required, (v) => {
      for (const s of all()) s.set(v ? +id : 0);
      if (v) { m.ntpAuth = true; m.ntpTrusted = [...new Set([...(m.ntpTrusted || []).map(Number), +id])]; } else delete m.ntpAuth;
    }, '只採信用這把金鑰簽過的回應（ntp authenticate、ntp trusted-key、ntp server … key）', { rerender: true })),
    !id && note('muted', '替別人報時的那一台（ntp master）只要有同一個編號、同一個密碼的金鑰就夠了，不用開驗證。'));
}

export function snmpExtra(ctx) {
  const m = ctx.dev.mgmt, fw = ctx.dev.kind === 'firewall';
  const ver = m.snmp || 'off';
  if (ver === 'off') return null;
  const u = (m.snmpUser ||= { user: '', auth: '', priv: '' });
  return h('div', { class: 'sub' },
    fw && h('div', { class: 'toggles' }, toggle(ctx, ...bind(m, 'snmpAgent'), 'SNMP 代理（config system snmp sysinfo 的 status）')),
    ver === 'v3' && grid2(
      field('SNMPv3 使用者', inp(ctx, ...bind(u, 'user'), { ph: '例如 nms', mono: false })),
      field('認證密碼 (SHA)', inp(ctx, ...bind(u, 'auth'), { ph: '至少 8 個字元' })),
      field('加密密碼 (AES)', inp(ctx, ...bind(u, 'priv'), { ph: '至少 8 個字元' }))),
    !fw && grid2(
      field('Trap 接收端', inp(ctx, () => ((m.trapHosts || [])[0] || {}).ip || '', (v) => {
        m.trapHosts = v && parseIp(v) != null ? [{ ip: v, ver, name: ver === 'v3' ? u.user : m.community || '' }] : [];
      }, { ph: '例如 10.0.99.20', check: isIp })),
      h('div', { class: 'toggles' }, toggle(ctx, ...bind(m, 'traps'), '送出 Trap（snmp-server enable traps）'))),
    fw && field('允許查詢的網管位址 (hosts)', inp(ctx, () => (m.snmpHosts || []).join(', '), (v) => { m.snmpHosts = v.split(/[,\s]+/).filter(Boolean).map((x) => (x.includes('/') ? x : x + '/32')); }, { ph: '例如 10.0.99.20' })),
    fw && note('muted', 'FortiGate 還要在接收查詢的介面上開放 snmp（介面分頁的「允許的管理協定」）。'),
    void fmtIp);
}
