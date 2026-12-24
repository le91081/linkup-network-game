// dig +trace（dig 9.18 的 dighost.c：start_lookup、followup_lookup）：先向自己的 DNS 伺服器要根的 NS，
// 之後每一層都不請對方遞迴 (RD=0)，直接問權威伺服器，照它回的委派往下走，拿到答案或 SOA 就停。
// NS 的名稱用系統的 DNS（getaddrinfo）換成位址，所以這台既要問得到自己的 DNS，也要自己出得去每一台權威伺服器的 53。
// 真的 dig 每一層從那幾台裡隨便挑一台；這裡照名稱固定挑。真的還會試 IPv6 的位址，這裡只有 IPv4
import { resolveName, eaiAgain } from '../engine/sim.js';
import { fmtIp } from '../engine/ip.js';
import { printMessage } from './dig-out.js';

const MAX = 20; // 真的 dig 沒有限制，正常的委派不會超過這麼多層
const pick = (s) => { let h = 0x811c9dc5; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0; return h; };
const zoneTxt = (z) => (z === '' || z === '.' ? '根' : z);

/** ctx：ui/term-dns.js 給的查詢與印法；回傳 'fatal' 是整個 dig 就這樣結束了 */
export function digTrace(st, dev, o, L, { ask, reply, msg, confServer, commErr, trace, head, dead, print, hint, why, filtered }) {
  const { name } = L, path = [];
  /** 印一個回答；+short 只印 ANSWER，每一筆寫明是誰回的 */
  const show = (l, r, q, ip, named) => {
    const p = reply(l, r, q, ip);
    if (o.short) { if (L.answer) for (const x of p.rows) print(`${x.type} ${x.data} from server ${fmtIp(ip)} in ${p.ms} ms.`, x.cls); } else printMessage(print, L, msg(l, r, q, p));
    return () => { if (!o.short) { print(`;; Received ${p.size} bytes from ${fmtIp(ip)}#53(${named}) in ${p.ms} ms`, 'dim'); print(''); } };
  };

  // 第一步：根的 NS，問 resolv.conf 的伺服器（或 @指定的）
  const root = { ...L, name: '.', type: 'NS', recurse: true };
  let r, q, ip, named;
  for (const s of L.servers.length ? L.servers : [null]) {
    ({ r, q } = ask(root, s && s.ip));
    ip = s ? s.ip : r.serverIp ?? confServer(dev); named = s ? s.named : ip != null ? fmtIp(ip) : '';
    if (!r.dead) break;
    if (ip != null) print(commErr(L, '.', fmtIp(ip), named, r), 'bad');
  }
  if (r.dead) { trace(r); dead(!L.tcp || !!r.noServer); hint(`${why(r)}。+trace 的第一步是向自己的 DNS 伺服器要根伺服器的清單`); return null; }
  if (o.cmd) head();
  let done = show(root, r, q, ip, named), cut = '';
  let ns = (q.ans || []).filter((x) => x.type === 'NS');
  if (!ns.length) { done(); trace(r); hint(`${r.reason || '沒有拿到根的 NS'}。+trace 的第一步是向自己的 DNS 伺服器要根伺服器的清單（. 的 NS），拿不到就走不下去：改問會遞迴的，dig +trace ${name} @8.8.8.8`); return null; }

  for (let step = 0; step < MAX; step++) {
    // NS 的名稱換成位址（系統的 DNS，有快取）
    const addrs = [];
    let bad = null, badWhy = '';
    for (const x of ns) {
      const a = resolveName(st, dev.id, x.value);
      if (a.ok && a.ip != null) addrs.push({ ip: a.ip, name: x.value });
      else { print(`couldn't get address for '${x.value}': ${eaiAgain(a) ? 'failure' : 'not found'}`, 'bad stderr'); bad ||= x.value; badWhy ||= a.reason; }
    }
    if (!addrs.length) { trace(r); print(`dig: couldn't get address for '${bad}': no more`, 'bad stderr'); hint(`${cut || '根'} 的 NS 是 ${ns.slice(0, 2).map((x) => x.value).join('、')}${ns.length > 2 ? ' 等' : ''}，可是自己的 DNS 一個都查不到位址，不知道下一步要問誰：${badWhy}`); return 'fatal'; }
    done();
    addrs.sort((a, b) => pick(a.name + '|' + name) - pick(b.name + '|' + name));
    const l = { ...L, recurse: false };
    let hit = null, first = null;
    for (const a of addrs) {
      ({ r, q } = ask(l, a.ip));
      if (!r.dead) { hit = a; break; }
      first ||= r;
      print(commErr(L, name, fmtIp(a.ip), a.name, r), 'bad');
    }
    if (!hit) {
      trace(first); dead(false);
      hint(step === 0 ? `${why(first)}。根伺服器一台都問不到，不是名稱的問題：平常查得到，是內部的 DNS 伺服器替這台去問；+trace 是 ${dev.name} 自己一層一層去問，防火牆只讓 DNS 伺服器出去的話就會停在這裡`
        : `${why(first)}。上一層（${zoneTxt(path.at(-1) || '')}）說 ${zoneTxt(cut)} 要問這 ${addrs.length} 台，可是一台都沒有回答：斷在 ${zoneTxt(cut)} 自己的權威伺服器這一層`);
      return null;
    }
    path.push(cut);
    done = show(l, r, q, hit.ip, hit.name);
    const au = q.ns || [];
    ns = (q.ans || []).length || au.some((x) => x.type === 'SOA') ? [] : au.filter((x) => x.type === 'NS');
    if (!ns.length) { done(); break; }
    cut = ns[0].name;
  }
  trace(r);
  if (o.many) return null;
  const way = path.map(zoneTxt).join(' → '), tld = name.split('.').pop();
  if (r.filtered) hint(filtered(r));
  else if (r.cnameOnly) hint(`${way}：${name} 是 ${r.cnameOnly} 的別名 (CNAME)，dig +trace 拿到別名就停了。要看最後的位址，再 dig +trace ${r.cnameOnly}`);
  else if (r.ok) hint(`${way}：前面每一層都只回委派（下一層的 NS），最後由 ${zoneTxt(path.at(-1))} 自己的權威伺服器回答。+trace 不看 DNS 伺服器的快取，看到的是權威伺服器現在的記錄；跟平常查到的不一樣，就是快取還沒過期`);
  else if (r.nx && path.length === 1) hint(`根伺服器說沒有 .${tld} 這個 TLD：這種名稱只有公司內部的 DNS 伺服器知道，+trace 從根開始問，一定查不到。直接問內部的伺服器就好`);
  else if (r.refused) hint(`${way}：${r.reason}。上一層把 ${zoneTxt(cut)} 委派給它，它卻不認得這個區域（lame delegation）`);
  else if (r.servfail) hint(`${way}：${r.reason}`);
  else hint(`${way}：${r.reason}${(q.ns || []).some((x) => x.value && x.value.mname === 'prisoner.iana.org') ? '。私有位址的反查在網際網路上委派給 IANA 的黑洞伺服器（AS112），一律回沒有：內部的反查要問內部的 DNS 伺服器' : ''}`);
  return null;
}
