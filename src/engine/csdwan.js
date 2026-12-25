// Cisco Catalyst SD-WAN（以前的 Viptela）：控制器與 WAN Edge。
//
// 控制器有三種（各是一台主機，d.sdwc = { role, org, sysIp, site }）：
//   Validator（vBond）    WAN Edge 上線時第一個連的：驗證身分（憑證的 organization-name、序號在不在 Manager 的清單裡），再告訴它其他控制器在哪
//   Controller（vSmart）  OMP 的中心：收每台 Edge 的路由與 TLOC，再發給其他 Edge（集中式的政策也在這裡）
//   Manager（vManage）    圖形介面：WAN Edge 的清單（序號與狀態 valid / staging / invalid）、範本、監控（d.sdwc.edges）
// WAN Edge（controller mode 的 IOS XE，設定見下面的指令表），d.sdw：
//   system → system-ip、site-id、organization-name、vbond <IP>
//   sdwan → interface <WAN 介面> → tunnel-interface → encapsulation ipsec、color <顏色> [restrict]、allow-service …
//   sdwan → omp → address-family ipv4 → advertise connected | static（預設兩個都有）
//   服務的 VPN 就是 VRF（vrf definition 10、interface … vrf forwarding 10）；VPN 0 是傳輸（全域的路由表），不會用 OMP 發布
//
// 執行期（computeSdwan，路由算好之後）：state.rt.sdw = { edges: { id: { up, why, control: [...], tlocs: [...] } }, bfd: [...] }
//   1. 控制連線：從 WAN 介面用 DTLS（UDP 12346）真的連到 Validator，驗證過了再連 Controller 與 Manager；失敗的原因用真的錯誤碼（DCONFAIL、CTORGNMMIS、CRTREJSER）
//   2. BFD：控制連線起來的 Edge 之間，每一對 TLOC 用 UDP 12346 真的連一次（color restrict 的只和同色的連）
//   3. OMP：每台 Edge 把服務 VPN 的直連 / 靜態網段送給 Controller，其他 Edge 收到之後放進同一個 VPN 的路由表（code m，AD 251），
//      下一站是那台 Edge 的 TLOC；轉送時封包包進 IPsec（UDP 12346）走 underlay 到對面的 TLOC，在那裡拆開、用同一個 VPN 繼續查（sim/forward.js）
// 沒有做的：集中式與本地的政策（control / data / app-route policy）、範本與設定的推送、NAT 穿越、TLOC extension、多個 Controller 的負載分擔、憑證的有效期限與時鐘。
import { parseIp, fmtIp, netOf } from './ip.js';
import { transact } from './sim.js';
import { CATALOG } from './model.js';
import { longIf } from './ops.js';
import { hash } from './sim/core.js';

export const isEdge = (d) => !!(d && (CATALOG[d.model] || {}).sdwan);
export const isCtl = (d) => !!(d && d.sdwc);
export const COLORS = ['default', 'biz-internet', 'public-internet', 'mpls', 'metro-ethernet', 'lte', '3g', 'private1', 'private2', 'private3', 'private4', 'private5', 'private6', 'blue', 'bronze', 'custom1', 'custom2', 'custom3', 'gold', 'green', 'red', 'silver'];
/** 設備的序號（WAN Edge 的 chassis number，Manager 的清單用它比對） */
export const serialOf = (d) => 'FGL' + String(2500 + (hash('sn/' + d.id) % 400)) + ((hash('sn2/' + d.id) % 46656) >>> 0).toString(36).toUpperCase().padStart(3, '0') + 'K';

export const SDW_PROMPT = {
  sdwsys: '(config-system)#', sdw: '(config-sdwan)#', sdwif: (pid) => `(config-interface-${longIf(pid)})#`, sdwtun: '(config-tunnel-interface)#', sdwomp: '(config-omp)#', sdwompaf: '(config-omp-af)#',
};
export const SDW_HELP = {
  sdwsys: ['system-ip <IP>（這台 Edge 在 overlay 裡的身分，每台都不一樣）', 'site-id <編號>', 'organization-name <名稱>（要和控制器的一模一樣，大小寫也算）', 'vbond <Validator 的 IP>', 'exit'],
  sdw: ['interface <WAN 介面>', 'omp', 'exit'],
  sdwif: ['tunnel-interface（這個介面是 TLOC：可以建控制連線與 IPsec 通道）', 'exit'],
  sdwtun: ['encapsulation ipsec', 'color <顏色> [restrict]', 'allow-service all | sshd | netconf | ntp …', 'exit'],
  sdwomp: ['no shutdown', 'address-family ipv4', 'exit'],
  sdwompaf: ['advertise connected | static', 'no advertise connected | static', 'exit'],
};
export const SDW_UP = { sdwif: ['sdw', () => null], sdwtun: ['sdwif', (c) => c], sdwomp: ['sdw', () => null], sdwompaf: ['sdwomp', () => null] };
const NOT = '% Invalid input detected：這是 SD-WAN（controller mode）的設定，只有 Catalyst 8000 這類的 WAN Edge 才有';

const sdw = (d) => (d.sdw ||= { sysIp: '', site: '', org: '', vbond: '', ifs: {}, omp: { shut: false, adv: ['connected', 'static'] } });

/** 介面名稱（GigabitEthernet0/0/0、gi0/0/0）→ 埠 */
const portOf = (d, t) => { const s = String(t).toLowerCase().replace(/\s+/g, ''); const p = d.ports.find((x) => longIf(x.label).toLowerCase() === s || x.label.toLowerCase() === s || x.id.toLowerCase() === s); return p ? p.id : null; };

export function sdwCommands({ dev, err, enter, S }) {
  const tun = () => sdw(dev()).ifs[S.cur];
  return {
    config: [
      ['system', () => { if (!isEdge(dev())) return err(NOT); sdw(dev()); enter('sdwsys', null); return undefined; }],
      ['sdwan', () => { if (!isEdge(dev())) return err(NOT); sdw(dev()); enter('sdw', null); return undefined; }],
    ],
    sub: {
      sdwsys: [
        ['system-ip <ip>', ([ip]) => { if (parseIp(ip) == null) return err('用法：system-ip <IP 位址>（只是身分，不必是介面上的位址）'); sdw(dev()).sysIp = ip; return undefined; }],
        ['no system-ip [...]', () => { sdw(dev()).sysIp = ''; }],
        ['site-id <n>', ([n]) => { if (!/^\d+$/.test(n) || +n < 1 || +n > 4294967295) return err('用法：site-id <1-4294967295>'); sdw(dev()).site = +n; return undefined; }],
        ['no site-id [...]', () => { sdw(dev()).site = ''; }],
        ['organization-name <...>', ([t]) => { sdw(dev()).org = String(t).trim().replace(/^"(.*)"$/, '$1'); return undefined; }],
        ['no organization-name [...]', () => { sdw(dev()).org = ''; }],
        ['vbond <...>', ([t]) => { const ip = String(t).trim().split(/\s+/)[0]; if (parseIp(ip) == null) return err('用法：vbond <Validator 的 IP> [port 12346]（這個模擬不查 DNS：請寫位址）'); sdw(dev()).vbond = ip; return undefined; }],
        ['no vbond [...]', () => { sdw(dev()).vbond = ''; }],
      ],
      sdw: [
        ['interface <...>', ([t]) => { const pid = portOf(dev(), String(t).trim()); if (!pid) return err(`% Invalid interface ${t}`); sdw(dev()).ifs[pid] ||= { tun: false, encap: '', color: 'default', restrict: false, allow: [] }; enter('sdwif', pid); return undefined; }],
        ['no interface <...>', ([t]) => { const pid = portOf(dev(), String(t).trim()); if (pid) delete sdw(dev()).ifs[pid]; }],
        ['omp', () => { enter('sdwomp', null); return undefined; }],
      ],
      sdwif: [
        ['tunnel-interface', () => { tun().tun = true; enter('sdwtun', S.cur); return undefined; }],
        ['no tunnel-interface', () => { Object.assign(tun(), { tun: false }); }],
      ],
      sdwtun: [
        ['encapsulation <e>', ([e]) => { const v = String(e).toLowerCase(); if (!['ipsec', 'gre'].includes(v)) return err('用法：encapsulation ipsec | gre'); tun().encap = v; return undefined; }],
        ['no encapsulation [...]', () => { tun().encap = ''; }],
        ['color <c> [...]', ([c, rest]) => { const v = String(c).toLowerCase(); if (!COLORS.includes(v)) return err(`% Invalid color：${COLORS.join(' | ')}`); Object.assign(tun(), { color: v, restrict: /restrict/i.test(rest || '') }); return undefined; }],
        ['no color [...]', () => { Object.assign(tun(), { color: 'default', restrict: false }); }],
        ['allow-service <s>', ([s]) => { const a = tun().allow; if (!a.includes(s)) a.push(s); }],
        ['no allow-service <s>', ([s]) => { tun().allow = tun().allow.filter((x) => x !== s); }],
      ],
      sdwomp: [
        ['no shutdown', () => { sdw(dev()).omp.shut = false; }],
        ['shutdown', () => { sdw(dev()).omp.shut = true; }],
        ['graceful-restart', () => undefined],
        ['address-family ipv4 [...]', () => { enter('sdwompaf', null); return undefined; }],
      ],
      sdwompaf: [
        ['advertise <what>', ([w]) => { const v = String(w).toLowerCase(); if (!['connected', 'static'].includes(v)) return err('用法：advertise connected | static'); const a = sdw(dev()).omp.adv; if (!a.includes(v)) a.push(v); return undefined; }],
        ['no advertise <what>', ([w]) => { const o = sdw(dev()).omp; o.adv = o.adv.filter((x) => x !== String(w).toLowerCase()); }],
      ],
    },
  };
}

/** running-config 的 system 區塊（放在最前面） */
export function sdwSystemLines(d) {
  const c = d.sdw;
  if (!isEdge(d) || !c) return [];
  return ['system', ...(c.sysIp ? [` system-ip ${c.sysIp}`] : []), ...(c.site ? [` site-id ${c.site}`] : []), ...(c.org ? [` organization-name ${c.org}`] : []), ...(c.vbond ? [` vbond ${c.vbond} port 12346`] : []), '!'];
}
/** running-config 的 sdwan 區塊（放在最後面） */
export function sdwLines(d) {
  const c = d.sdw;
  if (!isEdge(d) || !c) return [];
  const o = ['sdwan'];
  for (const [pid, t] of Object.entries(c.ifs)) {
    o.push(` interface ${longIf(pid)}`);
    if (t.tun) o.push('  tunnel-interface', ...(t.encap ? [`   encapsulation ${t.encap}`] : []), ...(t.color !== 'default' || t.restrict ? [`   color ${t.color}${t.restrict ? ' restrict' : ''}`] : []), ...t.allow.map((s) => `   allow-service ${s}`), '  exit');
    o.push(' exit');
  }
  o.push(' omp', c.omp.shut ? '  shutdown' : '  no shutdown', '  address-family ipv4', ...['connected', 'static'].filter((x) => !c.omp.adv.includes(x)).map((x) => `   no advertise ${x}`), '  exit', ' exit');
  return [...o, '!'];
}

const alive = (state, d) => !(state.down || {})[d.id] && !(state.rt.off || {})[d.id];
const portIface = (d, pid) => d.ifaces.find((i) => i.bind.t === 'port' && i.bind.port === pid);

/** 這台 Edge 的 TLOC（設了 tunnel-interface 的 WAN 介面） */
export function tlocsOf(d) {
  const out = [];
  for (const [pid, t] of Object.entries((d.sdw || {}).ifs || {})) {
    if (!t.tun) continue;
    const i = portIface(d, pid);
    out.push({ pid, color: t.color || 'default', restrict: !!t.restrict, encap: t.encap || '', ip: i && i.rt ? i.rt.ip : null, up: !!(i && i.rt && i.rt.link && i.rt.ip != null && !(i.vrf || '')) && t.encap === 'ipsec' });
  }
  return out;
}

/** 服務 VPN 要用 OMP 發布的網段：[{ vrf, net, bits }] */
export function ompPrefixes(d) {
  const c = d.sdw, out = [];
  if (!c || c.omp.shut) return out;
  const add = (vrf, net, bits) => { if (!out.some((x) => x.vrf === vrf && x.net === net && x.bits === bits)) out.push({ vrf, net, bits }); };
  if (c.omp.adv.includes('connected')) for (const i of d.ifaces) if ((i.vrf || '') && i.rt && i.rt.ip != null && i.rt.link) add(i.vrf, netOf(i.rt.ip, i.rt.bits), i.rt.bits);
  if (c.omp.adv.includes('static')) for (const r of d.rt.routes || []) if (r.type === 'S' && (r.vrf || '') && !r.bad) add(r.vrf, r.net, r.bits);
  return out;
}

/** 控制連線、BFD、OMP 的路由（路由算好之後） */
export function computeSdwan(state) {
  const out = (state.rt.sdw = { edges: {}, bfd: [] });
  const devs = Object.values(state.devices);
  const edges = devs.filter((d) => isEdge(d) && d.sdw && alive(state, d));
  if (!edges.length) return;
  const ctrls = devs.filter((d) => isCtl(d) && alive(state, d));
  const mgr = ctrls.find((d) => d.sdwc.role === 'manager');
  const list = (mgr && mgr.sdwc.edges) || [];
  for (const E of edges) {
    const c = E.sdw, e = (out.edges[E.id] = { up: false, why: '', control: [], tlocs: tlocsOf(E), history: [] });
    const t = e.tlocs.find((x) => x.up);
    if (!c.sysIp) { e.why = 'system 底下沒有 system-ip：這台 Edge 在 overlay 裡沒有身分'; continue; }
    if (!c.site) { e.why = 'system 底下沒有 site-id'; continue; }
    if (!c.org) { e.why = 'system 底下沒有 organization-name'; continue; }
    if (!c.vbond) { e.why = 'system 底下沒有 vbond：不知道要先連哪一台控制器'; continue; }
    if (!t) { e.why = e.tlocs.length ? `TLOC 沒有起來：WAN 介面要有位址、在 VPN 0（不能放進 VRF）、encapsulation ipsec` : 'sdwan 底下沒有任何 interface 設了 tunnel-interface：沒有 TLOC，控制連線送不出去'; continue; }
    const conn = (peer) => {
      const r = transact(state, E.id, { proto: 'udp', dst: parseIp(peer), dport: 12346, quiet: true });
      const who = r.ok ? state.devices[r.responder] : null;
      return { r, who };
    };
    // 1. Validator
    const v = conn(c.vbond);
    const vrec = { type: 'vbond', ip: c.vbond, sysIp: '0.0.0.0', site: 0, color: t.color, state: 'connect', err: '', why: '' };
    e.control.push(vrec);
    if (!v.r.ok) { Object.assign(vrec, { err: 'DCONFAIL', why: `DTLS 連不到 ${c.vbond}:12346：${v.r.reason}` }); e.why = vrec.why; continue; }
    if (!v.who || !v.who.sdwc || v.who.sdwc.role !== 'validator') { Object.assign(vrec, { err: 'DCONFAIL', why: `${c.vbond} 有回應，但 ${v.who ? v.who.name : '它'} 不是 Validator（vbond 要寫 Validator 的位址）` }); e.why = vrec.why; continue; }
    const V = v.who;
    if (c.org !== V.sdwc.org) { Object.assign(vrec, { state: 'tear_down', err: 'CTORGNMMIS', why: `憑證的 organization-name 對不上：這台是「${c.org}」，控制器是「${V.sdwc.org}」（大小寫也要一樣）` }); e.history.push(vrec); e.why = vrec.why; continue; }
    const sn = serialOf(E), ent = list.find((x) => x.serial === sn);
    if (!ent) { Object.assign(vrec, { state: 'tear_down', err: 'CRTREJSER', why: `序號 ${sn} 不在 SD-WAN Manager 的 WAN Edge 清單裡：Validator 拒絕了這台` }); e.history.push(vrec); e.why = vrec.why; continue; }
    if (ent.state === 'invalid') { Object.assign(vrec, { state: 'tear_down', err: 'CRTREJSER', why: `序號 ${sn} 在 SD-WAN Manager 的清單裡是 invalid，不是 valid：Validator 拒絕了這台` }); e.history.push(vrec); e.why = vrec.why; continue; }
    const dup = edges.find((x) => x !== E && x.sdw.sysIp === c.sysIp);
    if (dup) { Object.assign(vrec, { state: 'tear_down', err: 'SYSIPCHNG', why: `system-ip ${c.sysIp} 和 ${dup.name} 重複：每台 Edge 的 system-ip 要不一樣` }); e.history.push(vrec); e.why = vrec.why; continue; }
    Object.assign(vrec, { state: 'up', sysIp: V.sdwc.sysIp || '0.0.0.0' });
    // 2. Controller 與 Manager（Validator 告訴它在哪裡）
    for (const C of ctrls.filter((x) => x.sdwc.role === 'controller' || x.sdwc.role === 'manager')) {
      const ip = (C.ifaces.find((i) => i.rt && i.rt.ip != null) || { rt: {} }).rt.ip;
      const rec = { type: C.sdwc.role === 'controller' ? 'vsmart' : 'vmanage', ip: ip != null ? fmtIp(ip) : '-', sysIp: C.sdwc.sysIp || '-', site: C.sdwc.site || 0, color: t.color, state: 'connect', err: '', why: '', dev: C.id };
      e.control.push(rec);
      const x = ip != null ? conn(fmtIp(ip)) : { r: { ok: false, reason: '沒有位址' } };
      if (!x.r.ok) Object.assign(rec, { err: 'DCONFAIL', why: `DTLS 連不到 ${C.name}：${x.r.reason}` });
      else rec.state = 'up';
    }
    const vs = e.control.filter((x) => x.type === 'vsmart');
    e.up = vs.some((x) => x.state === 'up');
    if (!e.up) e.why = vs.length ? vs[0].why : '沒有 Controller（vSmart）';
    // staging：控制連線照樣建立（可以先推設定、升級），但不加入資料平面：沒有 BFD、沒有 OMP 的路由
    else if (ent.state === 'staging') { e.staging = true; e.why = `序號 ${sn} 在 SD-WAN Manager 的清單裡是 staging：控制連線可以建立，但還沒有加入資料平面（沒有 BFD 與 OMP 的路由），要改成 valid`; }
  }
  // 3. BFD：控制連線起來的 Edge 之間，每一對 TLOC
  const live = edges.filter((E) => out.edges[E.id].up && !out.edges[E.id].staging);
  for (let a = 0; a < live.length; a++) {
    for (let b = a + 1; b < live.length; b++) {
      const A = live[a], B = live[b];
      for (const la of out.edges[A.id].tlocs.filter((x) => x.up)) {
        for (const lb of out.edges[B.id].tlocs.filter((x) => x.up)) {
          if ((la.restrict || lb.restrict) && la.color !== lb.color) continue;
          const r = transact(state, A.id, { proto: 'udp', dst: lb.ip, dport: 12346, quiet: true });
          const back = r.ok ? transact(state, B.id, { proto: 'udp', dst: la.ip, dport: 12346, quiet: true }) : r;
          out.bfd.push({ a: A.id, b: B.id, la, lb, up: !!(r.ok && back.ok && r.responder === B.id), why: r.ok ? (back.ok ? '' : back.reason) : r.reason });
        }
      }
    }
  }
  // 4. OMP：別台 Edge 的服務 VPN 網段放進同一個 VPN 的路由表，下一站是 BFD 通的那一個 TLOC
  for (const A of live) {
    for (const B of live) {
      if (A === B) continue;
      const s = out.bfd.find((x) => x.up && ((x.a === A.id && x.b === B.id) || (x.a === B.id && x.b === A.id)));
      for (const p of ompPrefixes(B)) {
        if (!(A.vrfs || {})[p.vrf]) continue;
        if (!s) continue;
        const mine = s.a === A.id ? s.la : s.lb, far = s.a === A.id ? s.lb : s.la, wan = portIface(A, mine.pid);
        A.rt.routes.push({ net: p.net, bits: p.bits, via: parseIp(B.sdw.sysIp), iface: wan, type: 'm', ad: 251, metric: 0, vrf: p.vrf, sdw: { dev: B.id, tloc: far.ip, src: mine.ip, color: far.color, sysIp: B.sdw.sysIp } });
      }
    }
  }
}

// ───────────────────────── show sdwan … ─────────────────────────

const pad = (s, n) => String(s).padEnd(n);
const NOT_EDGE = ['% Invalid input detected（show sdwan 是 SD-WAN 的 WAN Edge 才有的指令）'];
export function sdwShow(state, d, what) {
  if (!isEdge(d)) return NOT_EDGE;
  const c = d.sdw || { ifs: {}, omp: { adv: [] } }, R = ((state.rt.sdw || {}).edges || {})[d.id] || { control: [], tlocs: tlocsOf(d), history: [], why: '還沒有 system 的設定' };
  if (what === 'control local-properties') {
    return ['personality                       vedge', 'sp-organization-name              ' + (c.org || ''), 'organization-name                 ' + (c.org || ''), 'root-ca-chain-status              Installed', '',
      'certificate-status                Installed', `chassis-num/unique-id             C8300-1N1S-4T2X-${serialOf(d)}`, `serial-num                        ${serialOf(d)}`, '', `system-ip                         ${c.sysIp || '0.0.0.0'}`,
      `site-id                           ${c.site || 0}`, 'domain-id                         1', 'protocol                          dtls', `number-active-wan-interfaces      ${R.tlocs.filter((x) => x.up).length}`, '',
      'INTERFACE                     IP              PORT   COLOR            STATE  RESTRICT', ...R.tlocs.map((x) => pad(longIf(x.pid), 30) + pad(x.ip != null ? fmtIp(x.ip) : '-', 16) + pad('12346', 7) + pad(x.color, 17) + pad(x.up ? 'up' : 'down', 7) + (x.restrict ? 'yes' : 'no')),
      ...(R.why && !R.up ? ['', `（控制連線沒有起來：${R.why}）`] : [])];
  }
  if (what === 'control connections') {
    const up = R.control.filter((x) => x.state === 'up');
    const o = ['PEER     PEER  PEER             SITE  PEER                          LOCAL', 'TYPE     PROT  SYSTEM IP        ID    PUBLIC IP       PORT          COLOR            STATE    UPTIME', '-'.repeat(100),
      ...up.map((x) => pad(x.type, 9) + pad('dtls', 6) + pad(x.sysIp, 17) + pad(x.site, 6) + pad(x.ip, 16) + pad('12346', 14) + pad(x.color, 17) + pad('up', 9) + '0:00:12:41')];
    const bad = R.control.filter((x) => x.state !== 'up');
    if (bad.length) o.push('', ...bad.map((x) => `（${x.type} ${x.ip}：${x.state}，${x.err} —— ${x.why}；show sdwan control connection-history）`));
    else if (!R.control.length) o.push('', `（沒有任何控制連線：${R.why}）`);
    return o;
  }
  if (what === 'control connection-history') {
    const h = R.control.filter((x) => x.err);
    return ['Legend for Errors', '  CRTREJSER - Challenge response rejected by peer.   CTORGNMMIS - Certificate org name mismatch.', '  DCONFAIL  - DTLS connection failure.               SYSIPCHNG  - System-IP changed / duplicate.', '',
      'PEER     PEER  PEER             PEER                          LOCAL            LOCAL      REMOTE', 'TYPE     PROT  SYSTEM IP        PUBLIC IP       PORT          COLOR            STATE      ERROR      ERROR', '-'.repeat(100),
      ...h.map((x) => pad(x.type, 9) + pad('dtls', 6) + pad(x.sysIp, 17) + pad(x.ip, 16) + pad('12346', 14) + pad(x.color, 17) + pad(x.state, 11) + pad(x.err === 'DCONFAIL' ? x.err : 'NOERR', 11) + (x.err === 'DCONFAIL' ? 'NOERR' : x.err)),
      ...(h.length ? ['', ...h.map((x) => `（${x.err}：${x.why}）`)] : ['', '（沒有失敗的紀錄）'])];
  }
  if (what === 'bfd sessions') {
    const list = ((state.rt.sdw || {}).bfd || []).filter((x) => x.a === d.id || x.b === d.id);
    const o = ['                                      SOURCE TLOC      REMOTE TLOC                                       DST PUBLIC', 'SYSTEM IP        SITE ID  STATE       COLOR            COLOR            SOURCE IP       DST PUBLIC IP   PORT     ENCAP', '-'.repeat(118)];
    for (const x of list) {
      const me = x.a === d.id, o2 = state.devices[me ? x.b : x.a], mine = me ? x.la : x.lb, far = me ? x.lb : x.la;
      o.push(pad(o2.sdw.sysIp, 17) + pad(o2.sdw.site, 9) + pad(x.up ? 'up' : 'down', 12) + pad(mine.color, 17) + pad(far.color, 17) + pad(fmtIp(mine.ip), 16) + pad(fmtIp(far.ip), 16) + pad('12346', 9) + 'ipsec');
    }
    if (!list.length) o.push('', R.up ? '（沒有任何 BFD session：別台 Edge 的控制連線沒有起來，或 TLOC 的 color restrict 對不上）' : `（控制連線沒有起來，不會建 BFD：${R.why}）`);
    else for (const x of list.filter((y) => !y.up)) o.push(`（${state.devices[x.a === d.id ? x.b : x.a].name} 的 BFD 沒有起來：${x.why}）`);
    return o;
  }
  if (what === 'omp routes') {
    const o = ['Code:', 'C   -> chosen', 'I   -> installed', 'R   -> resolved', '', 'VPN    PREFIX              FROM PEER        STATUS   ATTRIBUTE TYPE  TLOC IP          COLOR            ENCAP', '-'.repeat(104)];
    for (const p of ompPrefixes(d)) o.push(pad(p.vrf, 7) + pad(`${fmtIp(p.net)}/${p.bits}`, 20) + pad('0.0.0.0', 17) + pad('C,Red,R', 9) + pad('installed', 16) + pad(c.sysIp || '-', 17) + pad((R.tlocs.find((x) => x.up) || { color: '-' }).color, 17) + 'ipsec');
    for (const r of (d.rt.routes || []).filter((x) => x.sdw)) o.push(pad(r.vrf, 7) + pad(`${fmtIp(r.net)}/${r.bits}`, 20) + pad(((state.devices[r.sdw.dev] || {}).sdw || {}).sysIp || '-', 17) + pad('C,I,R', 9) + pad('installed', 16) + pad(r.sdw.sysIp, 17) + pad(r.sdw.color, 17) + 'ipsec');
    if (!R.up) o.push('', `（控制連線沒有起來：收不到也送不出 OMP 的路由。${R.why}）`);
    return o;
  }
  return ['% Invalid input（這個模擬認得：show sdwan control connections | connection-history | local-properties、show sdwan bfd sessions、show sdwan omp routes）'];
}
