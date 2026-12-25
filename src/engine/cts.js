// MACsec（802.1AE，交換器之間用 MKA 的預先共用金鑰）與 Cisco TrustSec（SGT 分類、inline tagging、SGACL）
//
// MACsec：
//   key chain <名稱> macsec → key <CKN（十六進位）> → cryptographic-algorithm aes-128-cmac | aes-256-cmac → key-string <CAK>
//     d.macsecKc = { 名稱: [{ ckn, alg, cak }] }
//   mka policy <名稱> → macsec-cipher-suite gcm-aes-128 | gcm-aes-256、key-server priority <n>    d.mkaPol = { 名稱: { cipher, prio } }
//   介面：macsec network-link、mka policy <名稱>、mka pre-shared-key key-chain <名稱>              pc.macsec = { on, pol, kc }
//   兩端的 key chain 要有同一個 CKN、一樣的 CAK 與演算法，加密套件要一樣，MKA 才會 Secured；
//   開了 MACsec 的那一端預設是 must-secure：MKA 沒有 Secured 之前，資料一律丟掉（燈號是亮的，可是什麼都不通）
// TrustSec：
//   分類：cts role-based sgt-map <IP/長度> sgt <n>、cts role-based sgt-map vlan-list <VLAN> sgt <n>      d.cts = { ipMap: [{ net, bits, sgt }], vlanMap: { vlan: sgt }, enforce, perms: [{ from, to, acls }] }
//   傳遞（inline tagging）：Trunk 兩端都 cts manual（propagate sgt 預設開著）、policy static sgt <n> trusted：訊框帶著來源的 SGT 過去
//   執行：ip access-list role-based <名稱>（permit / deny <協定> [dst eq <埠>]）、cts role-based permissions from <s> to <d> <ACL>、
//         cts role-based enforcement。在目的地那一台（出去的地方）比對「來源 SGT → 目的 SGT」；來源的 SGT 不知道（0，Unknown）就不會比對到
import { parseCidr, sameNet, fmtIp } from './ip.js';

export const CTS_PROMPT = { kcmac: '(config-keychain)#', kcmackey: '(config-keychain-key)#', mkapol: '(config-mka-policy)#', ctsm: '(config-if-cts-manual)#', rbacl: '(config-rb-acl)#' };
export const CTS_HELP = {
  kcmac: ['key <CKN：1 – 64 個十六進位字元，例如 01>'],
  kcmackey: ['cryptographic-algorithm aes-128-cmac | aes-256-cmac', 'key-string <CAK：128 位元是 32 個、256 位元是 64 個十六進位字元>'],
  mkapol: ['macsec-cipher-suite gcm-aes-128 | gcm-aes-256', 'key-server priority <0-255>'],
  ctsm: ['policy static sgt <2-65519> [trusted]（trusted：相信對面送來的 SGT）', 'propagate sgt（預設就開著：送出去的訊框帶著 SGT）'],
  rbacl: ['permit | deny ip', 'permit | deny tcp | udp [dst eq <埠>]', 'permit | deny icmp'],
};
export const CTS_UP = { kcmackey: ['kcmac', (c) => c.kc], ctsm: ['if', (c) => c.ifs] };
const CIPHERS = ['gcm-aes-128', 'gcm-aes-256'];
const HEX = /^[0-9a-f]+$/i;
const vlanList = (s) => {
  const out = [];
  for (const part of String(s).split(',')) {
    const m = part.trim().match(/^(\d+)(?:-(\d+))?$/);
    if (!m) return null;
    for (let v = +m[1]; v <= +(m[2] || m[1]); v++) out.push(v);
  }
  return out;
};
const sgtOk = (n) => /^\d+$/.test(String(n)) && +n >= 2 && +n <= 65519;

/** 指令表（ios.js 合併進去）：config（全域）、ifc（介面）、sub（子模式） */
export function ctsCommands(h) {
  const { dev, err, enter, S, each } = h;
  const cts = () => (dev().cts ||= { ipMap: [], vlanMap: {}, enforce: false, perms: [] });
  const tidy = () => { const c = dev().cts; if (c && !c.ipMap.length && !Object.keys(c.vlanMap).length && !c.enforce && !c.perms.length && !Object.keys(dev().rbacl || {}).length) delete dev().cts; };
  const swPort = (fn) => each((t) => (t.pc ? fn(t.pc, t) : err(`% ${t.name}：MACsec 與 cts manual 這裡只做在交換器的埠上`)));
  const config = [
    ['key chain <name> macsec', ([n]) => { ((dev().macsecKc ||= {})[n] ||= []); enter('kcmac', n); return undefined; }],
    ['no key chain <name> macsec', ([n]) => { const k = dev().macsecKc || {}; if (!k[n]) return err(`% key chain ${n} 不存在`); delete k[n]; if (!Object.keys(k).length) delete dev().macsecKc; return undefined; }],
    ['mka policy <name>', ([n]) => { ((dev().mkaPol ||= {})[n] ||= { cipher: 'gcm-aes-128', prio: 0 }); enter('mkapol', n); return undefined; }],
    ['no mka policy <name>', ([n]) => { const p = dev().mkaPol || {}; delete p[n]; if (!Object.keys(p).length) delete dev().mkaPol; return undefined; }],
    ['cts role-based enforcement', () => { cts().enforce = true; return undefined; }],
    ['no cts role-based enforcement', () => { if (dev().cts) { dev().cts.enforce = false; tidy(); } return undefined; }],
    ['cts role-based sgt-map vlan-list <list> sgt <n>', ([l, n]) => {
      const vs = vlanList(l);
      if (!vs || !sgtOk(n)) return err('用法：cts role-based sgt-map vlan-list <VLAN，例如 30 或 30,40> sgt <2-65519>');
      for (const v of vs) cts().vlanMap[v] = +n;
      return undefined;
    }],
    ['no cts role-based sgt-map vlan-list <list> [...]', ([l]) => { const vs = vlanList(l) || []; if (dev().cts) { for (const v of vs) delete dev().cts.vlanMap[v]; tidy(); } return undefined; }],
    ['cts role-based sgt-map <pfx> sgt <n>', ([p, n]) => {
      const c = parseCidr(p);
      if (!c || !sgtOk(n)) return err('用法：cts role-based sgt-map <IP 或 IP/長度> sgt <2-65519>');
      const m = cts().ipMap.filter((x) => !(x.net === c.net && x.bits === c.bits));
      m.push({ net: c.net, bits: c.bits, sgt: +n });
      cts().ipMap = m;
      return undefined;
    }],
    ['no cts role-based sgt-map <pfx> [...]', ([p]) => { const c = parseCidr(p); if (c && dev().cts) { dev().cts.ipMap = dev().cts.ipMap.filter((x) => !(x.net === c.net && x.bits === c.bits)); tidy(); } return undefined; }],
    ['ip access-list role-based <name>', ([n]) => { ((dev().rbacl ||= {})[n] ||= []); enter('rbacl', n); return undefined; }],
    ['no ip access-list role-based <name>', ([n]) => { const r = dev().rbacl || {}; delete r[n]; if (!Object.keys(r).length) delete dev().rbacl; tidy(); return undefined; }],
    ['cts role-based permissions from <s> to <d> <...>', ([s, d, acls]) => {
      if (!sgtOk(s) || !sgtOk(d)) return err('用法：cts role-based permissions from <來源 SGT> to <目的 SGT> <role-based ACL 的名稱…>');
      const names = String(acls).trim().split(/\s+/);
      const bad = names.find((x) => !(dev().rbacl || {})[x]);
      if (bad) return err(`% Role-based ACL ${bad} does not exist：先用 ip access-list role-based ${bad} 建立`);
      cts().perms = cts().perms.filter((p) => !(p.from === +s && p.to === +d));
      cts().perms.push({ from: +s, to: +d, acls: names });
      return undefined;
    }],
    ['no cts role-based permissions from <s> to <d> [...]', ([s, d]) => { if (dev().cts) { dev().cts.perms = dev().cts.perms.filter((p) => !(p.from === +s && p.to === +d)); tidy(); } return undefined; }],
  ];
  const ifc = [
    ['macsec network-link', () => swPort((pc) => { pc.macsec = { ...(pc.macsec || {}), on: true }; })],
    ['no macsec network-link', () => swPort((pc) => { if (pc.macsec) { delete pc.macsec.on; if (!Object.keys(pc.macsec).length) delete pc.macsec; } })],
    ['mka policy <name>', ([n]) => (!(dev().mkaPol || {})[n] ? err(`% MKA policy ${n} does not exist：先用 mka policy ${n} 建立`) : swPort((pc) => { pc.macsec = { ...(pc.macsec || {}), pol: n }; }))],
    ['no mka policy [...]', () => swPort((pc) => { if (pc.macsec) delete pc.macsec.pol; })],
    ['mka pre-shared-key key-chain <name>', ([n]) => (!(dev().macsecKc || {})[n] ? err(`% key chain ${n} 不是 MACsec 的 key chain：用 key chain ${n} macsec 建立`) : swPort((pc) => { pc.macsec = { ...(pc.macsec || {}), kc: n }; }))],
    ['no mka pre-shared-key [...]', () => swPort((pc) => { if (pc.macsec) delete pc.macsec.kc; })],
    ['cts manual', () => { const r = swPort((pc) => { pc.cts ||= { propagate: true }; }); if (r) return r; enter('ctsm', { ifs: S.cur }); return undefined; }],
    ['no cts manual', () => swPort((pc) => { delete pc.cts; })],
  ];
  const ports = () => S.cur.ifs.filter((t) => t.pc).map((t) => t.pc);
  const sub = {
    kcmac: [
      ['key <ckn>', ([c]) => {
        if (!HEX.test(c) || c.length > 64 || c.length % 2) return err('% MACsec 的 key 是 CKN：偶數個十六進位字元（最多 64 個），例如 01');
        const l = dev().macsecKc[S.cur];
        if (!l.some((k) => k.ckn === c.toLowerCase())) l.push({ ckn: c.toLowerCase(), alg: '', cak: '' });
        enter('kcmackey', { kc: S.cur, ckn: c.toLowerCase() });
        return undefined;
      }],
      ['no key <ckn>', ([c]) => { const kc = dev().macsecKc; kc[S.cur] = kc[S.cur].filter((k) => k.ckn !== String(c).toLowerCase()); return undefined; }],
    ],
    kcmackey: [
      ['cryptographic-algorithm <alg>', ([a]) => {
        const v = String(a).toLowerCase();
        if (!['aes-128-cmac', 'aes-256-cmac'].includes(v)) return err('% cryptographic-algorithm：aes-128-cmac 或 aes-256-cmac');
        dev().macsecKc[S.cur.kc].find((k) => k.ckn === S.cur.ckn).alg = v;
        return undefined;
      }],
      ['key-string <...>', ([s]) => {
        const k = dev().macsecKc[S.cur.kc].find((x) => x.ckn === S.cur.ckn), v = String(s).trim().replace(/^0\s+/, '').toLowerCase();
        const need = k.alg === 'aes-256-cmac' ? 64 : 32;
        if (!k.alg) return err('% 先設定 cryptographic-algorithm（aes-128-cmac 或 aes-256-cmac），才知道 CAK 要多長');
        if (!HEX.test(v) || v.length !== need) return err(`% ${k.alg} 的 CAK 要剛好 ${need} 個十六進位字元（現在是 ${v.length} 個）`);
        k.cak = v;
        return undefined;
      }],
    ],
    mkapol: [
      ['macsec-cipher-suite <c>', ([c]) => { const v = String(c).toLowerCase(); if (!CIPHERS.includes(v)) return err(`% macsec-cipher-suite：${CIPHERS.join('、')}`); dev().mkaPol[S.cur].cipher = v; return undefined; }],
      ['key-server priority <n>', ([n]) => { if (!/^\d+$/.test(n) || +n > 255) return err('% key-server priority 是 0 – 255'); dev().mkaPol[S.cur].prio = +n; return undefined; }],
    ],
    ctsm: [
      ['policy static sgt <n> [...]', ([n, rest]) => {
        if (!sgtOk(n)) return err('% SGT 是 2 – 65519');
        const trusted = /^trusted$/i.test(String(rest || '').trim());
        for (const pc of ports()) pc.cts = { ...(pc.cts || { propagate: true }), sgt: +n, trusted };
        return undefined;
      }],
      ['no policy static sgt [...]', () => { for (const pc of ports()) { delete pc.cts.sgt; delete pc.cts.trusted; } return undefined; }],
      ['propagate sgt', () => { for (const pc of ports()) pc.cts.propagate = true; return undefined; }],
      ['no propagate sgt', () => { for (const pc of ports()) pc.cts.propagate = false; return undefined; }],
    ],
    rbacl: ['permit', 'deny'].map((act) => [`${act} <proto> [...]`, ([p, rest]) => {
        const proto = String(p).toLowerCase();
        if (!['ip', 'tcp', 'udp', 'icmp'].includes(proto)) return err('% 協定：ip、tcp、udp、icmp');
        const m = String(rest || '').trim().match(/^dst eq (\d+)$/i);
        if (rest && String(rest).trim() && !m) return err('% 這個模擬只認得 dst eq <埠>');
        if (m && !['tcp', 'udp'].includes(proto)) return err('% 只有 tcp / udp 可以指定埠');
        dev().rbacl[S.cur].push({ act, proto, ...(m ? { port: +m[1] } : {}) });
        return undefined;
      }]),
  };
  return { config, ifc, sub };
}

/** running-config：全域的部分 */
export function ctsLines(d) {
  const o = [];
  for (const [n, keys] of Object.entries(d.macsecKc || {})) {
    o.push(`key chain ${n} macsec`);
    for (const k of keys) o.push(` key ${k.ckn}`, ...(k.alg ? [`  cryptographic-algorithm ${k.alg}`] : []), ...(k.cak ? [`  key-string ${k.cak}`] : []));
    o.push('!');
  }
  for (const [n, p] of Object.entries(d.mkaPol || {})) o.push(`mka policy ${n}`, ...(p.prio ? [` key-server priority ${p.prio}`] : []), ` macsec-cipher-suite ${p.cipher || 'gcm-aes-128'}`, '!');
  // role-based ACL 先印：permissions 會用到它們
  for (const [n, aces] of Object.entries(d.rbacl || {})) o.push(`ip access-list role-based ${n}`, ...aces.map((a) => ` ${a.act} ${a.proto}${a.port ? ` dst eq ${a.port}` : ''}`), '!');
  const c = d.cts;
  if (c) {
    if (c.enforce) o.push('cts role-based enforcement');
    for (const m of c.ipMap) o.push(`cts role-based sgt-map ${fmtIp(m.net)}${m.bits === 32 ? '' : '/' + m.bits} sgt ${m.sgt}`);
    for (const [v, s] of Object.entries(c.vlanMap)) o.push(`cts role-based sgt-map vlan-list ${v} sgt ${s}`);
    for (const p of c.perms) o.push(`cts role-based permissions from ${p.from} to ${p.to} ${p.acls.join(' ')}`);
    o.push('!');
  }
  return o;
}
/** running-config：交換埠底下的部分 */
export function ctsPortLines(pc) {
  const o = [];
  if (pc.cts) o.push(' cts manual', ...(pc.cts.sgt ? [`  policy static sgt ${pc.cts.sgt}${pc.cts.trusted ? ' trusted' : ''}`] : []), ...(pc.cts.propagate === false ? ['  no propagate sgt'] : []));
  if (pc.macsec) o.push(...(pc.macsec.on ? [' macsec network-link'] : []), ...(pc.macsec.pol ? [` mka policy ${pc.macsec.pol}`] : []), ...(pc.macsec.kc ? [` mka pre-shared-key key-chain ${pc.macsec.kc}`] : []));
  return o;
}

// ───────────── MACsec：每條線兩端的 MKA ─────────────
function mkaEnd(d, pid) {
  const pc = d.sw && d.sw.ports[pid], m = pc && pc.macsec;
  if (!m || !m.on) return null;
  const kc = m.kc && (d.macsecKc || {})[m.kc];
  const pol = (m.pol && (d.mkaPol || {})[m.pol]) || { cipher: 'gcm-aes-128', prio: 0, dflt: !m.pol };
  return { d, pid, m, kc, pol };
}
/** 每個開了 MACsec 的埠：{ secured, why, peer, ckn, cipher, ks }；沒有 Secured 的 → d.rt.macsecDrop[埠]（must-secure：資料丟掉） */
export function prepMacsec(state) {
  const links = state.rt.links || {}, out = (state.rt.macsec = {});
  for (const d of Object.values(state.devices)) {
    if (!d.sw || !d.sw.ports) continue;
    for (const pid of Object.keys(d.sw.ports)) {
      const me = mkaEnd(d, pid);
      if (!me) continue;
      const l = links[d.id + ':' + pid], peerDev = l && state.devices[l.dev];
      let why = '', ckn = '';
      if (!l) why = '線沒有接';
      else if (!me.kc) why = me.m.kc ? `key chain ${me.m.kc} 不存在` : '沒有 mka pre-shared-key key-chain：沒有金鑰可以用';
      else {
        const peer = peerDev && mkaEnd(peerDev, l.port);
        if (!peer) why = `對面（${peerDev ? peerDev.name : '?'} 的 ${l.port}）沒有開 MACsec：收不到 MKA 的封包（EAPoL-MKA），這一端是 must-secure，資料一律丟掉`;
        else if (!peer.kc) why = `對面（${peerDev.name} 的 ${l.port}）沒有 MKA 的預先共用金鑰`;
        else {
          const k = me.kc.find((x) => x.cak && peer.kc.some((y) => y.ckn === x.ckn));
          const same = k && peer.kc.find((y) => y.ckn === k.ckn);
          if (!k) why = `兩端的 key chain 沒有相同的 CKN（這一端 ${me.kc.map((x) => x.ckn).join('、') || '沒有'}，對面 ${peer.kc.map((x) => x.ckn).join('、') || '沒有'}）`;
          else if (same.alg !== k.alg || same.cak !== k.cak) why = `CKN ${k.ckn} 兩端的 CAK${same.alg !== k.alg ? '（演算法也不同）' : ''}不一樣：MKA 的 ICV 驗證不過，對面的封包一律丟掉`;
          else if ((me.pol.cipher || 'gcm-aes-128') !== (peer.pol.cipher || 'gcm-aes-128')) why = `加密套件不同（這一端 ${me.pol.cipher}，對面 ${peer.pol.cipher}）：key server 選的套件對面不接受`;
          else ckn = k.ckn;
          if (ckn) {
            const ks = (me.pol.prio || 0) < (peer.pol.prio || 0) || ((me.pol.prio || 0) === (peer.pol.prio || 0) && d.id < peerDev.id);
            out[d.id + ':' + pid] = { secured: true, peer: { dev: peerDev.id, port: l.port }, ckn, cipher: me.pol.cipher || 'gcm-aes-128', ks, pol: me.m.pol || '*DEFAULT POLICY*' };
            continue;
          }
        }
      }
      out[d.id + ':' + pid] = { secured: false, why, peer: l ? { dev: l.dev, port: l.port } : null, cipher: me.pol.cipher || 'gcm-aes-128', pol: me.m.pol || '*DEFAULT POLICY*' };
      (d.rt.macsecDrop ||= {})[pid] = `${d.name} 的 ${pid} 開了 MACsec，可是 MKA 沒有建立（${why}）`;
    }
  }
}

// ───────────── TrustSec：SGT 從哪裡來、SGACL 怎麼比 ─────────────
const ipSgt = (d, ip) => {
  const m = ((d.cts && d.cts.ipMap) || []).filter((x) => sameNet(ip, x.net, x.bits)).sort((a, b) => b.bits - a.bits)[0];
  return m ? m.sgt : null;
};
const vlanSgt = (d, v) => (d.cts && d.cts.vlanMap && d.cts.vlanMap[v] != null ? d.cts.vlanMap[v] : null);
/** 這台交換器替這個來源分類出的 SGT（本機的 IP 對應，或訊框進來的 VLAN） */
export const classify = (d, ip, vlan) => ipSgt(d, ip) ?? (vlan != null ? vlanSgt(d, vlan) : null);
/**
 * 封包到了執行的那一台 E 時，來源的 SGT：E 自己有這個來源的 IP 對應就用它；
 * 不然看訊框是從哪個埠進來的：兩端都 cts manual（對面 propagate、這一端 trusted），訊框帶著對面分類出的 SGT；
 * 這一端沒有 trusted 就換成 policy static sgt。都沒有就是 0（Unknown）。reply：這是回覆的封包，只看回程走過的那幾段
 */
export function srcSgt(state, E, hops, src, reply = false) {
  const same = (h) => !!h.reply === !!reply;
  const own = ipSgt(E, src);
  if (own != null) return { sgt: own, how: `${E.name} 自己的 IP 對應` };
  const last = [...hops].reverse().find((h) => h.to === E.id && h.cable && same(h));
  if (!last) return { sgt: 0, how: '' };
  // 主機直接接在 E 的 access 埠上：照那個埠的 VLAN 分類（cts role-based sgt-map vlan-list）
  const host = state.devices[last.from], av = host && host.kind === 'host' ? accessVlan(E, last.toPort) : null;
  if (av != null && vlanSgt(E, av) != null) return { sgt: vlanSgt(E, av), how: `${E.name} 依 VLAN ${av} 分類` };
  const P = state.devices[last.from], mine = E.sw && E.sw.ports[last.toPort], theirs = P && P.sw && P.sw.ports[last.fromPort];
  if (!(mine && mine.cts)) return { sgt: 0, how: `${E.name} 的 ${last.toPort} 沒有 cts manual：訊框裡就算有 SGT 也不收` };
  if (!mine.cts.trusted && mine.cts.sgt) return { sgt: mine.cts.sgt, how: `${E.name} 的 ${last.toPort} 不信任對面，一律當成 SGT ${mine.cts.sgt}` };
  if (!(theirs && theirs.cts && theirs.cts.propagate !== false)) return { sgt: 0, how: `${P ? P.name : '對面'} 的 ${last.fromPort} 沒有 cts manual（或 no propagate sgt）：送過來的訊框沒有帶 SGT` };
  // 對面替來源分類（它自己的 IP 對應，或來源進到它的那個 VLAN）
  const firstIn = hops.find((h) => h.to === P.id && h.cable && same(h));
  const sg = classify(P, src, firstIn ? firstIn.tag ?? accessVlan(P, firstIn.toPort) : null);
  return sg != null ? { sgt: sg, how: `${P.name} 分類成 SGT ${sg}，用 inline tagging 帶過來` } : { sgt: 0, how: `${P.name} 沒有替這個來源分類` };
}
const accessVlan = (d, pid) => { const pc = d.sw && d.sw.ports[pid]; return pc && pc.mode !== 'trunk' ? +pc.vlan || 1 : null; };
/** SGACL：在 E 上，從 src 送往 dst（dst 在 E 的 VLAN outVlan 上）。沒有連線的狀態：回覆的封包也照「回覆方的 SGT → 收的人的 SGT」比對。回傳 { drop, note } */
export function sgaclCheck(state, E, hops, pkt, outVlan, given) {
  const c = E.cts;
  if (!c || !c.enforce) return {};
  const s = given || srcSgt(state, E, hops, pkt.src, pkt.reply), dSgt = classify(E, pkt.dst, outVlan) ?? 0;
  const perm = c.perms.find((p) => p.from === s.sgt && p.to === dSgt);
  const cnt = ((state.dyn ||= {}).ctsCnt ||= {}), key = `${E.id}|${s.sgt}|${dSgt}`;
  if (!perm) { (cnt[key] ||= { permit: 0, deny: 0 }).permit++; return { note: `TrustSec：來源 SGT ${s.sgt || '0 (Unknown)'}${s.how ? `（${s.how}）` : ''} → 目的 SGT ${dSgt || '0 (Unknown)'}：沒有對應的 SGACL，照預設放行` }; }
  for (const name of perm.acls) {
    for (const a of (E.rbacl || {})[name] || []) {
      const hit = (a.proto === 'ip' || a.proto === pkt.proto) && (a.port == null || a.port === pkt.dport);
      if (!hit) continue;
      const c2 = (cnt[key] ||= { permit: 0, deny: 0 });
      if (a.act === 'deny') { c2.deny++; return { drop: `${E.name} 的 TrustSec：來源 SGT ${s.sgt}（${s.how}）→ 目的 SGT ${dSgt}，SGACL ${name} 的「deny ${a.proto}${a.port ? ' dst eq ' + a.port : ''}」擋下${pkt.reply ? '了回覆的封包（SGACL 沒有連線的狀態：去程放行，回覆還是要照這一格再比對一次）' : ''}` }; }
      c2.permit++;
      return { note: `TrustSec：SGT ${s.sgt} → ${dSgt}，SGACL ${name} 的「permit ${a.proto}${a.port ? ' dst eq ' + a.port : ''}」放行` };
    }
  }
  (cnt[key] ||= { permit: 0, deny: 0 }).permit++;
  return { note: `TrustSec：SGT ${s.sgt} → ${dSgt}，SGACL ${perm.acls.join(' ')} 沒有符合的項目，照預設放行` };
}

// ───────────── show 指令 ─────────────
export function macsecSummaryLines(state, d) {
  const rows = Object.entries(state.rt.macsec || {}).filter(([k]) => k.startsWith(d.id + ':'));
  if (!rows.length) return ['（沒有任何介面開了 MACsec）'];
  return ['Interface                     Transmit SC         Receive SC', ...rows.map(([k, m]) => `${k.split(':')[1].padEnd(30)}${m.secured ? '1' : '0'}                   ${m.secured ? '1' : '0'}`)];
}
export function mkaSessionLines(state, d) {
  const rows = Object.entries(state.rt.macsec || {}).filter(([k]) => k.startsWith(d.id + ':'));
  if (!rows.length) return ['（沒有 MKA 的 session）'];
  const o = ['Total MKA Sessions....... ' + rows.length, '      Secured Sessions... ' + rows.filter(([, m]) => m.secured).length, '      Pending Sessions... ' + rows.filter(([, m]) => !m.secured).length, '',
    'Interface      Local-TxSCI         Policy-Name      Inherited         Key-Server', 'Port-ID        Peer-RxSCI          MACsec-Peers     Status            CKN', '-'.repeat(95)];
  for (const [k, m] of rows) {
    const pid = k.split(':')[1];
    o.push(`${pid.padEnd(15)}${(d.ifaces[0] && d.ifaces[0].rt && d.ifaces[0].rt.mac ? d.ifaces[0].rt.mac.replace(/:/g, '').replace(/(.{4})(?!$)/g, '$1.') + '/0001' : '-').padEnd(20)}${m.pol.padEnd(17)}${'NO'.padEnd(18)}${m.secured ? (m.ks ? 'YES' : 'NO') : 'YES'}`);
    o.push(`${'1'.padEnd(15)}${(m.secured ? 'peer/0001' : 'unknown').padEnd(20)}${(m.secured ? '1' : '0').padEnd(17)}${(m.secured ? 'Secured' : 'Pending').padEnd(18)}${m.ckn || '-'}`);
    if (!m.secured) o.push(`  ↳ ${m.why}`);
  }
  return o;
}
export function sgtMapLines(d) {
  const c = d.cts;
  if (!c || (!c.ipMap.length && !Object.keys(c.vlanMap).length)) return ['（沒有任何 IP-SGT 的對應）'];
  return ['Active IPv4-SGT Bindings Information', '', 'IP Address              SGT     Source', '============================================',
    ...c.ipMap.map((m) => `${(fmtIp(m.net) + (m.bits === 32 ? '' : '/' + m.bits)).padEnd(24)}${String(m.sgt).padEnd(8)}CLI`),
    ...Object.entries(c.vlanMap).map(([v, s]) => `${('VLAN ' + v).padEnd(24)}${String(s).padEnd(8)}VLAN`),
    '', `IP-SGT Active Bindings Summary`, `Total number of CLI      bindings = ${c.ipMap.length}`, `Total number of VLAN     bindings = ${Object.keys(c.vlanMap).length}`];
}
export function permLines(d) {
  const c = d.cts;
  if (!c || !c.perms.length) return ['（沒有 role-based permissions）'];
  const o = [];
  for (const p of c.perms) o.push(`IPv4 Role-based permissions from group ${p.from} to group ${p.to}:`, ...p.acls.map((a) => `        ${a}`));
  o.push(`RBACL Monitor All for Dynamic Policies : FALSE`, `RBACL Monitor All for Configured Policies : FALSE`);
  if (!c.enforce) o.push('（注意：沒有 cts role-based enforcement，這些政策不會執行）');
  return o;
}
export function counterLines(state, d) {
  const cnt = (state.dyn && state.dyn.ctsCnt) || {};
  const rows = Object.entries(cnt).filter(([k]) => k.startsWith(d.id + '|'));
  return ['Role-based IP traffic permissions from group to group', 'From    To      SW-Denied  HW-Denied  SW-Permitt HW-Permitt',
    ...(rows.length ? rows.map(([k, v]) => { const [, s, t] = k.split('|'); return `${s.padEnd(8)}${t.padEnd(8)}${'0'.padEnd(11)}${String(v.deny).padEnd(11)}${'0'.padEnd(11)}${v.permit}`; }) : ['*       *       0          0          0          0'])];
}
export const ctsUsed = (d) => !!(d.cts || d.macsecKc || d.mkaPol || d.rbacl || Object.values((d.sw && d.sw.ports) || {}).some((pc) => pc.macsec || pc.cts));
