// DNS 伺服器的記錄（A / CNAME / MX / PTR 與 TTL）
import { h, button } from './dom.js';
import { inp, sel, toggle, field, note, cardHead, del, isNum, isCidr6, isIp, grid2, kv, seg } from './form.js';
import { DNS_TYPES, DNS_TTL, zoneRecords, isSecondary, soaOf, zoneSerial, sigOf, secExpired, SIG_LIFE } from '../engine/dns.js';
import { dnsXferTick } from '../engine/sim.js';
import { parseIp } from '../engine/ip.js';

const HINT = {
  A: '名稱 → IPv4 位址', AAAA: '名稱 → IPv6 位址（有全域 IPv6 的電腦會優先用它）', CNAME: '別名 → 另一個名稱（例如 www → web01）', MX: '這個網域的郵件伺服器（數字小的優先）', PTR: '反查：IP 位址 → 名稱',
};

/** 主要伺服器：SOA（區域、serial、計時）、區域轉送（allow-transfer、notify）與 DNSSEC */
function soaCard(ctx, body, z) {
  const { dev, state } = ctx, soa = soaOf(dev), sec = Object.values(state.devices).filter((d) => isSecondary(d) && dev.ifaces.some((i) => i.rt && i.rt.ip != null && i.rt.ip === parseIp(d.dnsSecondary.master || '')));
  const c = h('div', { class: 'card' }, cardHead(`SOA 與區域轉送${z.origin ? ' · ' + z.origin : ''}`),
    grid2(
      field('區域 (zone)', inp(ctx, () => z.origin || '', (v) => { if (v.trim()) z.origin = v.trim().toLowerCase().replace(/\.$/, ''); else delete z.origin; }, { ph: 'corp.example', rerender: true })),
      field('serial', h('div', { class: 'addrow' }, inp(ctx, () => String(zoneSerial(dev)), (v) => { if (+v > 0) z.serial = Math.floor(+v); }, { check: isNum(1, 4294967295), w: '9em' }),
        button('+1', { small: true, onclick: () => { z.serial = zoneSerial(dev) + 1; ctx.commit(true); } })), '改了記錄一定要把 serial 加一：次要伺服器只看 serial 決定要不要重新轉送')),
    grid2(
      field('refresh（秒）', inp(ctx, () => String(soa.refresh), (v) => { z.refresh = +v || undefined; }, { check: isNum(60, 2147483647) }), '次要伺服器多久來問一次 serial'),
      field('expire（秒）', inp(ctx, () => String(soa.expire), (v) => { z.expire = +v || undefined; }, { check: isNum(600, 2147483647) }), '次要伺服器一直問不到，多久之後不再回答')),
    field('允許區域轉送的位址 (allow-transfer)', inp(ctx, () => (z.xfer || []).join(', '), (v) => { const l = v.split(/[,\s]+/).filter(Boolean); if (l.length) z.xfer = l; else delete z.xfer; }, { ph: '次要伺服器的 IP，或 any', rerender: true }), '空白：全部拒絕；any：誰來要都給'),
    toggle(ctx, () => !!z.notify, (v) => { if (v) z.notify = true; else delete z.notify; }, '改了 serial 就送 NOTIFY 給次要伺服器（不用等 refresh）'));
  for (const S of sec) {
    const x = ((state.dyn && state.dyn.dnsX) || {})[S.id] || {};
    c.append(note(zoneSerial(S) === zoneSerial(dev) && !x.err ? 'ok' : 'warn', `次要伺服器 ${S.name}：serial ${zoneSerial(S) || '（還沒有）'}${zoneSerial(S) !== zoneSerial(dev) ? `，和這台的 ${zoneSerial(dev)} 不一樣` : '，和這台一樣'}${x.err ? '；' + x.err : ''}`));
  }
  // DNSSEC
  const d = z.dnssec, sig = sigOf(state, dev);
  const dc = h('div', { class: 'card' }, cardHead('DNSSEC 簽章'),
    toggle(ctx, () => !!(d && d.on), (v) => {
      if (v) z.dnssec = { on: true, ksk: (d && d.ksk) || 20000 + (dev.id.length * 977) % 40000, zsk: (d && d.zsk) || 10000 + (dev.id.length * 331) % 9000, alg: 13, until: (state.clock || 0) + SIG_LIFE, auto: true };
      else delete z.dnssec;
      z.serial = zoneSerial(dev) + 1;
    }, '簽署這個區域（ECDSA P-256：KSK + ZSK）', { rerender: true }));
  if (d && d.on) {
    const exp = (state.clock || 0) > sig.until;
    dc.append(grid2(kv('KSK 的 key tag', String(d.ksk)), kv('ZSK 的 key tag', String(d.zsk))),
      kv('簽章有效到', exp ? `已經過期（${Math.floor(((state.clock || 0) - sig.until) / 86400)} 天前）` : `還有 ${Math.floor((sig.until - (state.clock || 0)) / 86400)} 天`),
      toggle(ctx, () => !!d.auto, (v) => { d.auto = v; if (v) { d.until = (state.clock || 0) + SIG_LIFE; z.serial = zoneSerial(dev) + 1; } }, '自動重新簽章 (dnssec-policy)：快到期前自己重簽、serial 加一', { rerender: true }),
      h('div', { class: 'addrow' }, button('現在重新簽章（rndc sign）', { small: true, onclick: () => { d.until = (state.clock || 0) + SIG_LIFE; z.serial = zoneSerial(dev) + 1; ctx.commit(true); } })),
      note(exp ? 'warn' : 'muted', exp ? '簽章過期了：會做 DNSSEC 驗證的 resolver（Google、Cloudflare）對這個網域一律回 SERVFAIL，不驗證的 resolver 照常回答。' : '父網域（註冊商）上的 DS 記錄要對到這裡的 KSK；簽章 (RRSIG) 有到期日，沒有自動重簽就一定會過期。'));
  }
  body.append(c, dc);
}
/** 次要伺服器：區域、主要伺服器的位址、轉送的狀態與紀錄 */
function secondaryCard(ctx, body) {
  const { dev, state } = ctx, c = dev.dnsSecondary, z = c.zone, x = ((state.dyn && state.dyn.dnsX) || {})[dev.id] || {};
  const card = h('div', { class: 'card' }, cardHead(`次要伺服器${c.origin ? ' · ' + c.origin : ''}`),
    grid2(
      field('區域 (zone)', inp(ctx, () => c.origin || '', (v) => { c.origin = v.trim().toLowerCase().replace(/\.$/, ''); }, { ph: 'corp.example', rerender: true })),
      field('主要伺服器 (primaries)', inp(ctx, () => c.master || '', (v) => { c.master = v.trim(); }, { ph: '203.0.113.53', check: isIp, rerender: true }))),
    kv('目前的 serial', z ? String(z.serial) : '還沒有轉送過'),
    kv('上一次轉送成功', z ? `${Math.max(0, Math.round(((state.clock || 0) - z.at) / 60))} 分鐘前` : '—'),
    h('div', { class: 'addrow' }, button('立刻向主要伺服器拿（rndc retransfer）', { small: true, onclick: () => { dnsXferTick(state, { force: dev.id, axfr: true }); ctx.commit(true); } })));
  if (secExpired(state, dev)) card.append(note('warn', '超過 expire 都沒有轉送成功：這台不再回答這個區域（SERVFAIL）。'));
  if (x.err) card.append(note('warn', x.err));
  for (const l of (x.log || []).slice(-4)) card.append(note('muted', l.text));
  body.append(card);
  if (z) body.append(h('div', { class: 'card' }, cardHead(`轉送來的記錄（${z.records.length}，唯讀）`),
    z.records.map((r) => h('div', { class: 'kv-row' }, h('span', { class: 'mono', text: `${r.name} ${r.type}` }), h('b', { class: 'mono', text: r.value })))));
}

export function dnsTab(ctx, body) {
  const { dev } = ctx;
  // 舊的「名稱 → IP」對照表轉成一般的記錄
  if (dev.dnsRecords && !dev.dnsZone) {
    dev.dnsZone = { records: zoneRecords(dev).map((r) => ({ ...r })) };
    delete dev.dnsRecords;
  }
  body.append(h('div', { class: 'card' }, cardHead('這台的角色'),
    seg(ctx, () => (isSecondary(dev) ? 'sec' : 'pri'), (v) => {
      if (v === 'sec') dev.dnsSecondary = { origin: (dev.dnsZone || {}).origin || '', master: '' };
      else delete dev.dnsSecondary;
    }, [['pri', '主要伺服器 (primary)'], ['sec', '次要伺服器 (secondary)']]),
    note('muted', '主要伺服器自己管記錄，次要伺服器從主要伺服器轉送。同一個網域通常有兩台以上的權威伺服器：記錄只在主要伺服器上改，次要伺服器照 SOA 的 refresh 時間（或收到 NOTIFY）去問 serial，比較大就用 TCP 53 做區域轉送 (AXFR) 整份拿過來。')));
  if (isSecondary(dev)) { secondaryCard(ctx, body); return; }
  const z = (dev.dnsZone ||= { records: [] });
  soaCard(ctx, body, z);
  body.append(h('div', { class: 'card' }, cardHead(`DNS 記錄（${z.records.length}）`),
    note('muted', '名稱寫完整的網域名稱（例如 www.corp.local）。TTL 是用戶端可以把答案記在快取裡多久：改記錄之前先把 TTL 調短，大家才會很快看到新的位址。'),
    h('div', { class: 'thead c-dns' }, h('span', { text: '名稱' }), h('span', { text: '類型' }), h('span', { text: '值' }), h('span', { text: 'TTL（秒）' }), h('span')),
    z.records.map((r, n) => h('div', { class: 'trow c-dns', title: HINT[r.type] || '' },
      inp(ctx, () => r.name, (v) => { r.name = v.trim().toLowerCase(); }, { ph: 'www.corp.local' }),
      sel(ctx, () => r.type, (v) => { r.type = v; }, DNS_TYPES.map((t) => [t, t])),
      inp(ctx, () => (r.type === 'MX' && r.pref != null ? `${r.pref} ${r.value}` : r.value), (v) => {
        const m = r.type === 'MX' && v.trim().match(/^(\d+)\s+(\S+)$/);
        if (m) { r.pref = +m[1]; r.value = m[2]; } else r.value = v.trim();
      }, { ph: r.type === 'A' ? '10.0.0.10' : r.type === 'AAAA' ? '2001:db8::10' : r.type === 'MX' ? '10 mail.corp.local' : r.type === 'PTR' ? 'web01.corp.local' : 'web01.corp.local' }),
      inp(ctx, () => String(r.ttl ?? DNS_TTL), (v) => { r.ttl = +v || DNS_TTL; }, { ph: String(DNS_TTL), check: isNum(0, 2147483647) }),
      del(() => { z.records.splice(n, 1); ctx.commit(true); }))),
    h('div', { class: 'addrow' }, button('新增記錄', { ic: 'plus', small: true, onclick: () => { z.records.push({ name: '', type: 'A', value: '', ttl: DNS_TTL }); ctx.commit(true); } }))));
  // 遞迴查詢與 DNS64：自己的記錄裡沒有的名稱，轉送給這台設定的 DNS（例如 8.8.8.8）
  const is96 = (v) => isCidr6(v) && v.endsWith('/96');
  body.append(h('div', { class: 'card' }, cardHead('轉送與 DNS64'),
    toggle(ctx, () => dev.dnsForward, (v) => { if (v) dev.dnsForward = true; else delete dev.dnsForward; }, '轉送查不到的名稱 (forwarder)', { title: '記錄裡沒有的名稱，改問這台電腦設定的 DNS 伺服器，再把答案回給用戶端' }),
    field('DNS64 前綴', inp(ctx, () => dev.dns64 || '', (v) => { if (v) dev.dns64 = v; else delete dev.dns64; }, { ph: '64:ff9b::/96（空白＝不使用）', check: is96, rerender: true }),
      '名稱只有 A 記錄時，用「前綴 + IPv4 位址」合成 AAAA 給 IPv6-only 的用戶端；前綴要和路由器上的 NAT64 一樣，長度 /96'),
    dev.dns64 && !is96(dev.dns64) ? note('warn', `${dev.dns64} 不是 /96 的 IPv6 前綴，DNS64 不會合成位址`) : null));
  body.append(note('muted', '用戶端查到之後會照 TTL 記在快取裡（resolvectl show-cache 看得到），到期之前不會再來問。nslookup 例外：它直接問伺服器，所以「nslookup 已經是新的，瀏覽器卻還連到舊的」通常就是快取還沒到期，resolvectl flush-caches 可以立刻清掉。'));
}
