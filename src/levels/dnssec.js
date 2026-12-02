// 第六章補充：DNSSEC（簽章過期、驗證的 resolver 回 SERVFAIL、自動重新簽章）
import { makeDevice as D, makeState, setLine, cloneState } from '../engine/model.js';
import { recompute, settle, advance, resolveName } from '../engine/sim.js';
import { sigOf, zoneSerial } from '../engine/dns.js';
import { dev } from './util.js';

const ZONE = 'corp.example', WEBIP = '203.0.113.52', NS1 = '203.0.113.53', NS2 = '203.0.113.54';
const allow = (name, srcIf, dstIf, o = {}) => ({ name, srcIf, dstIf, src: 'any', dst: 'any', service: 'ALL', action: 'accept', nat: false, ...o });
const DNS = [{ proto: 'udp', port: 53, name: 'DNS' }, { proto: 'tcp', port: 53, name: 'DNS（區域轉送）' }];
const rec = (name, type, value, ttl = 300) => ({ name, type, value, ttl });
const DAY = 86400;
/** 用某個客人的電腦、照它自己的 DNS 設定查官網 */
const look = (s, id) => resolveName(s, id, 'www.' + ZONE, 0, { nocache: true });

export const LEVELS105 = [
  {
    id: 'l212', chapter: 6, title: '用 Google DNS 的客人打不開官網', subtitle: 'DNSSEC：簽章 (RRSIG) 過期、會驗證的 resolver 回 SERVFAIL、自動重新簽章', tags: ['DNSSEC', 'DNS', 'RRSIG', 'SERVFAIL'],
    brief: `${ZONE} 去年就簽了 DNSSEC，註冊商那邊也登記了 DS 記錄。上個月把主要 DNS 伺服器 NS1 搬到新的虛擬機：區域檔和金鑰都複製過去了，服務也正常。從昨天開始，有客人說官網「找不到」：用 HiNet DNS 的客人沒問題，用 Google DNS（8.8.8.8）的客人一直打不開。請讓兩種客人都打得開，而且一個月之後也不會再發生。`,
    given: [
      ['區域', `${ZONE} · NS1 ${NS1}（主要）· NS2 ${NS2}（次要）· 都在總部 DMZ，FortiGate 用 VIP 對外`],
      ['DNSSEC', 'ECDSA P-256 · KSK 的 key tag 31877（註冊商的 DS 指向它）· ZSK 50123'],
      ['官網', `www.${ZONE} → ${WEBIP}`],
      ['客人', '兩台在家裡的電腦：一台的 DNS 是 8.8.8.8（Google），一台是 168.95.1.1（HiNet）'],
      ['不要做', '不要叫客人改 DNS、不要拿掉註冊商的 DS（那等於關掉 DNSSEC）'],
    ],
    learn: [
      { t: 'DNSSEC 簽的是什麼', d: '區域裡的每一組記錄都有一個簽章 (RRSIG)，用區域的 ZSK 簽；ZSK 由 KSK 簽 (DNSKEY)；KSK 的指紋 (DS) 登記在父網域（註冊商）。resolver 從根一路驗證到你的記錄，中間任何一環對不上，就當作被竄改。DNSSEC 保護的是「答案沒有被改過」，不是加密。' },
      { t: '簽章有到期日', d: '每個 RRSIG 都有生效與到期的時間（dig +dnssec 看得到兩個時間戳記）。簽章不會自己更新：BIND 要有 dnssec-policy（或舊的 auto-dnssec maintain）才會在快到期前自己重簽，每重簽一次 serial 加一，次要伺服器跟著轉送。搬機器時漏了這個設定，三十天後整個網域就失效。' },
      { t: '為什麼只有一半的客人', d: 'Google Public DNS、Cloudflare 這類 resolver 會驗證 DNSSEC：簽章過期就是 bogus，回 SERVFAIL（dig 看得到 EDE 7: Signature Expired），客人看到「找不到網站」。不驗證的 resolver（例如有些 ISP 的）照常回答。所以是「某些客人」，不是全部 — 很容易被誤判成對方網路的問題。' },
      { t: '怎麼查', d: 'dig www.corp.example 是 SERVFAIL、加上 +cd（叫 resolver 不要驗證）卻拿得到答案：問題就在 DNSSEC，不是名稱不存在。dig @NS1 www.corp.example +dnssec 直接看 RRSIG 的到期時間；delv 會說 RRSIG has expired。NS1 上 sudo rndc signing -list、sudo rndc zonestatus 看有沒有自動重簽。' },
    ],
    setup() {
      const inet = D('internet', 'inet', { name: '網際網路', pos: [0, -10], ports: [{ id: 'line1', label: '線路 1', media: 'rj45' }, { id: 'line2', label: '線路 2', media: 'rj45' }] });
      setLine(inet, 'line1', { type: 'static', gw: '203.0.113.49', mask: '255.255.255.248', assign: '203.0.113.50' });
      setLine(inet, 'line2', { type: 'dhcp', gw: '198.51.100.1', assign: '198.51.100.80' });
      inet.inet.zones = { [ZONE]: { ns: [NS1, NS2], ds: { tag: 31877, alg: 13 } } };
      const sig = { on: true, ksk: 31877, zsk: 50123, alg: 13, until: -DAY, auto: false };
      const records = [rec('www.' + ZONE, 'A', WEBIP), rec(ZONE, 'A', WEBIP), rec('mail.' + ZONE, 'A', '203.0.113.55')];
      const s = makeState([
        inet,
        D('fg60f', 'fg', {
          name: '總部 FortiGate', pos: [-4, -5.5],
          init(d) {
            const g = (x) => d.ifaces.find((i) => i.id === x);
            Object.assign(g('wan1'), { ip: '203.0.113.50', mask: '255.255.255.248', gateway: '203.0.113.49' });
            Object.assign(g('internal'), { ip: '192.168.10.1', mask: '255.255.255.0' });
            Object.assign(g('dmz'), { ip: '192.168.20.1', mask: '255.255.255.0' });
            d.policies.push(allow('上網', 'internal', 'wan1', { nat: true }), allow('DMZ 對外', 'dmz', 'wan1', { nat: true }), allow('DNS', 'wan1', 'dmz', { service: 'DNS' }),
              allow('官網', 'wan1', 'dmz', { service: 'HTTPS' }), allow('管理 DMZ', 'internal', 'dmz'));
            for (const [ext, to] of [[NS1, '192.168.20.53'], [NS2, '192.168.20.54']]) for (const proto of ['udp', 'tcp']) d.portForwards.push({ name: `DNS-${to.split('.').pop()}-${proto}`, proto, port: 53, toIp: to, toPort: 53, extIp: ext });
            d.portForwards.push({ name: 'WEB', proto: 'tcp', port: 443, toIp: '192.168.20.80', toPort: 443, extIp: WEBIP });
          },
        }),
        D('sw8', 'dmzsw', { name: 'DMZ 交換器', pos: [-4, -1] }),
        D('tower', 'ns1', { name: 'NS1（主要）', pos: [-9, 3], ip: '192.168.20.53', gw: '192.168.20.1', dns: '8.8.8.8', services: DNS,
          init(d) { d.dnsZone = { origin: ZONE, serial: 2026110301, xfer: ['192.168.20.54'], notify: true, records: JSON.parse(JSON.stringify(records)), dnssec: { ...sig } }; } }),
        D('tower', 'ns2', { name: 'NS2（次要）', pos: [-4, 3.5], ip: '192.168.20.54', gw: '192.168.20.1', dns: '8.8.8.8', services: DNS,
          init(d) { d.dnsSecondary = { origin: ZONE, master: '192.168.20.53', zone: { serial: 2026110301, at: -600, refresh: 3600, retry: 600, expire: 1209600, records: JSON.parse(JSON.stringify(records)), dnssec: { on: true, ksk: 31877, zsk: 50123, alg: 13, until: -DAY } } }; } }),
        D('tower', 'web', { name: '官網', pos: [0.5, 3], ip: '192.168.20.80', gw: '192.168.20.1', services: [{ proto: 'tcp', port: 443, name: 'HTTPS' }] }),
        D('pc', 'adm', { name: '管理員的電腦', pos: [-10.5, -2], ip: '192.168.10.20', gw: '192.168.10.1', dns: '8.8.8.8' }),
        D('homerouter', 'home', { name: '客人家裡的路由器', pos: [7, -5] }),
        D('pc', 'cg', { name: '客人 A（Google DNS）', pos: [5, 0], ip: '192.168.50.21', gw: '192.168.50.1', dns: '8.8.8.8' }),
        D('pc', 'ch', { name: '客人 B（HiNet DNS）', pos: [9.5, 0], ip: '192.168.50.22', gw: '192.168.50.1', dns: '168.95.1.1' }),
      ], [['inet:line1', 'fg:wan1'], ['inet:line2', 'home:wan'], ['fg:dmz', 'dmzsw:1'], ['fg:1', 'adm:eth0'], ['dmzsw:2', 'ns1:eth0'], ['dmzsw:3', 'ns2:eth0'], ['dmzsw:4', 'web:eth0'], ['home:lan1', 'cg:eth0'], ['home:lan2', 'ch:eth0']]);
      recompute(s);
      delete s.dyn; delete s.rt; s.clock = 0;
      for (const d of Object.values(s.devices)) delete d.rt;
      return s;
    },
    objectives: [
      { type: 'tcp', from: 'ch', name: 'www.' + ZONE, port: 443, label: '客人 B（HiNet DNS）打得開官網' },
      { type: 'tcp', from: 'cg', name: 'www.' + ZONE, port: 443, label: '客人 A（Google DNS，會驗證 DNSSEC）打得開官網' },
      {
        type: 'check', label: 'NS1 和 NS2 回答的簽章都還沒過期（直接問哪一台都驗得過）',
        test(s) {
          for (const id of ['ns1', 'ns2']) {
            const g = sigOf(s, dev(s, id));
            if (!g) return `${dev(s, id).name} 的回答沒有簽章`;
            if (s.clock > g.until) return `${dev(s, id).name} 的簽章已經過期（serial ${zoneSerial(dev(s, id))}）${id === 'ns2' ? '：NS2 的簽章是從 NS1 轉送來的，NS1 重簽之後 serial 要加一、NS2 才會重新拿' : ''}`;
          }
          return true;
        },
      },
      {
        type: 'check', label: '31 天後，用 Google DNS 的客人還是打得開（簽章會自己更新）',
        test(s) {
          const t = cloneState(s);
          settle(t);
          advance(t, 31 * DAY);
          const r = look(t, 'cg');
          return r.ok || `31 天後：${r.reason}${!(dev(t, 'ns1').dnsZone.dnssec || {}).auto ? '（NS1 沒有自動重新簽章：手動簽一次只撐 30 天）' : ''}`;
        },
      },
      {
        type: 'check', label: '還是有 DNSSEC：註冊商的 DS 留著、區域照樣簽章',
        test(s) {
          const z = s.devices.inet.inet.zones[ZONE];
          if (!z.ds) return '父網域的 DS 被拿掉了：等於關掉 DNSSEC，回答被竄改也沒有人發現';
          return (dev(s, 'ns1').dnsZone.dnssec || {}).on ? true : 'NS1 的區域不簽章了：父網域還有 DS，驗證的 resolver 一律 SERVFAIL';
        },
      },
    ],
    hints: [
      `客人 A 的終端機：dig www.${ZONE} → status: SERVFAIL、EDE: 7 (Signature Expired)；dig www.${ZONE} +cd 卻有答案。不是名稱的問題，是 DNSSEC 驗證失敗。`,
      `管理員的電腦：dig @${NS1} www.${ZONE} +dnssec — RRSIG 的第一個時間（到期）是昨天。NS1 的終端機：sudo rndc zonestatus ${ZONE} → next resign: none (no dnssec-policy)。`,
      'NS1 的「DNS」分頁 → DNSSEC 簽章：打開「自動重新簽章」（會立刻重簽一次、serial 加一，NS2 收到 NOTIFY 跟著轉送）。只按「現在重新簽章」也會恢復，但 30 天後又會過期。',
    ],
    solve(s) {
      const z = dev(s, 'ns1').dnsZone;
      z.dnssec.auto = true; z.dnssec.until = (s.clock || 0) + 30 * DAY;
      z.serial = zoneSerial(dev(s, 'ns1')) + 1;
      recompute(s);
    },
    recap: [
      'DNSSEC 的簽章 (RRSIG) 有到期日，要有自動重新簽章（BIND 的 dnssec-policy）；搬機器、換軟體時最容易漏掉。',
      '簽章過期：會驗證的 resolver（Google、Cloudflare）回 SERVFAIL，不驗證的照常回答 — 所以只有「一部分客人」打不開。',
      'dig +cd 拿得到答案、dig 是 SERVFAIL：問題在 DNSSEC。dig +dnssec 看 RRSIG 的時間，delv 說出驗證失敗的原因。',
    ],
  },
];
