// 第十一章補充：DNS 的次要伺服器與區域轉送（SOA serial、allow-transfer、TCP 53、NOTIFY）
import { makeDevice as D, makeState, setLine, cloneState } from '../engine/model.js';
import { iosSession } from '../engine/ios.js';
import { recompute, settle, advance, dnsXferTick } from '../engine/sim.js';
import { serverAnswer, zoneSerial } from '../engine/dns.js';
import { fmtIp } from '../engine/ip.js';
import { dev } from './util.js';

const typeIn = (s, id, lines) => { const S = iosSession(() => s.devices[id], () => s); for (const l of lines) S.exec(l); };
const ZONE = 'corp.example', NEW = '203.0.113.52', OLD = '203.0.113.51', NS1 = '203.0.113.53', NS2 = '198.51.100.53';
const allow = (name, srcIf, dstIf, o = {}) => ({ name, srcIf, dstIf, src: 'any', dst: 'any', service: 'ALL', action: 'accept', nat: false, ...o });
const WEB = [{ proto: 'tcp', port: 443, name: 'HTTPS' }];
const DNS = [{ proto: 'udp', port: 53, name: 'DNS' }, { proto: 'tcp', port: 53, name: 'DNS（區域轉送）' }];
const rec = (name, type, value, ttl = 300) => ({ name, type, value, ttl });
const wwwOf = (d) => { const a = serverAnswer(d, 'www.' + ZONE); return a.nx ? null : a.ip; };

export const LEVELS104 = [
  {
    id: 'l211', chapter: 11, title: '網站搬家三天了，還有客人連到舊的那一台', subtitle: 'DNS 的次要伺服器與區域轉送：SOA serial、allow-transfer、TCP 53、NOTIFY', tags: ['DNS', '區域轉送', 'SOA', 'serial'],
    brief: `公司自己架 ${ZONE} 的權威 DNS：主要伺服器 NS1 在總部的 DMZ，次要伺服器 NS2 在分公司（另一家 ISP），兩台都登記在註冊商那邊。三天前官網從舊主機（${OLD}）搬到新主機（${NEW}），同事在 NS1 上把 www 改好就下班了。到今天還有客人連到舊主機、看到上個月的價目表 — 客人的 resolver 有一半會去問 NS2。請讓兩台回答一樣的內容，而且以後 NS1 一改，NS2 幾秒內就跟上。`,
    given: [
      ['區域', `${ZONE} · NS1 ${NS1}（總部 FortiGate 的 VIP → DMZ 的 192.168.20.53）· NS2 ${NS2}（分公司路由器的靜態 NAT → 192.168.60.53）`],
      ['官網', `新的 ${NEW}（192.168.20.80）· 舊的 ${OLD}（192.168.20.70，還開著，下個月才關）`],
      ['NS1', `主要伺服器，SOA serial 2025112801 · allow-transfer 是分公司以前的位址 198.51.100.35（分公司上個月換了 ISP）`],
      ['NS2', '次要伺服器 · 主要伺服器 203.0.113.53 · refresh 1 小時、retry 10 分鐘'],
      ['規定', 'allow-transfer 只能給 NS2，不可以寫 any（區域轉送會把整個區域的名稱都交出去）'],
    ],
    learn: [
      { t: '主要與次要伺服器', d: '一個網域至少要有兩台權威伺服器，最好在不同的網路。記錄只在主要伺服器 (primary) 上改；次要伺服器 (secondary) 從主要伺服器整份拿過來（區域轉送）。resolver 問的時候隨便挑一台，所以兩台的內容不一樣，就會有「一半的人看到舊的」。' },
      { t: 'SOA 的 serial', d: 'SOA 記錄裡的 serial 是這份區域的版本號。次要伺服器每過 refresh 秒來問一次 SOA：serial 比自己的大才轉送，一樣就不動 — 改了記錄卻忘記把 serial 加一，次要伺服器永遠是舊的。常見的寫法是日期加序號 (2025112802)。retry 是失敗之後多久再試，expire 是一直失敗多久之後次要伺服器乾脆不回答。' },
      { t: '區域轉送 (AXFR)', d: 'SOA 的查詢走 UDP 53，區域轉送走 TCP 53：防火牆或 VIP 只開了 UDP 53，查詢會通、轉送不會通。主要伺服器上的 allow-transfer 要列出次要伺服器的位址 — 中間有 NAT 的話，是主要伺服器看到的那個位址。不要寫 any：誰都能把你整個區域的名稱拿走。' },
      { t: 'NOTIFY', d: '主要伺服器開了 notify，serial 一變就通知次要伺服器（UDP 53），次要伺服器馬上來問 SOA、做轉送，不用等 refresh。排查時：dig @NS1 與 dig @NS2 各問一次 soa 比 serial；在 NS2 上 dig axfr corp.example @203.0.113.53 看轉送會不會被拒絕；sudo rndc zonestatus 看上一次的結果，sudo rndc retransfer 立刻再拿一次。' },
    ],
    setup() {
      const inet = D('internet', 'inet', { name: '網際網路', pos: [0, -10], ports: [{ id: 'line1', label: '線路 1', media: 'rj45' }, { id: 'line2', label: '線路 2', media: 'rj45' }] });
      setLine(inet, 'line1', { type: 'static', gw: '203.0.113.49', mask: '255.255.255.248', assign: '203.0.113.50' });
      setLine(inet, 'line2', { type: 'static', gw: '198.51.100.49', mask: '255.255.255.248', assign: '198.51.100.50' });
      inet.inet.zones = { [ZONE]: { ns: [NS1, NS2], ds: null } };
      const s = makeState([
        inet,
        D('fg60f', 'fg', {
          name: '總部 FortiGate', pos: [-6, -5.5],
          init(d) {
            const g = (x) => d.ifaces.find((i) => i.id === x);
            Object.assign(g('wan1'), { ip: '203.0.113.50', mask: '255.255.255.248', gateway: '203.0.113.49' });
            Object.assign(g('internal'), { ip: '192.168.10.1', mask: '255.255.255.0' });
            Object.assign(g('dmz'), { ip: '192.168.20.1', mask: '255.255.255.0' });
            d.policies.push(allow('上網', 'internal', 'wan1', { nat: true }), allow('DMZ 對外', 'dmz', 'wan1', { nat: true }), allow('DNS', 'wan1', 'dmz', { dst: '192.168.20.53', service: 'DNS' }),
              allow('官網', 'wan1', 'dmz', { service: 'HTTPS' }), allow('管理 DMZ', 'internal', 'dmz'));
            d.portForwards.push({ name: 'NS1-DNS', proto: 'udp', port: 53, toIp: '192.168.20.53', toPort: 53, extIp: NS1 },
              { name: 'WEB-NEW', proto: 'tcp', port: 443, toIp: '192.168.20.80', toPort: 443, extIp: NEW },
              { name: 'WEB-OLD', proto: 'tcp', port: 443, toIp: '192.168.20.70', toPort: 443, extIp: OLD });
          },
        }),
        D('sw8', 'dmzsw', { name: 'DMZ 交換器', pos: [-6, -1] }),
        D('tower', 'ns1', {
          name: 'NS1（主要）', pos: [-10.5, 3], ip: '192.168.20.53', gw: '192.168.20.1', dns: '8.8.8.8', services: DNS,
          init(d) {
            d.dnsZone = { origin: ZONE, serial: 2025112801, xfer: ['198.51.100.35'], records: [rec('www.' + ZONE, 'A', NEW), rec(ZONE, 'A', NEW), rec('mail.' + ZONE, 'A', '203.0.113.55'), rec(ZONE, 'MX', 'mail.' + ZONE)] };
            d.dnsZone.records[3].pref = 10;
          },
        }),
        D('tower', 'webnew', { name: '新官網', pos: [-6, 3.5], ip: '192.168.20.80', gw: '192.168.20.1', services: WEB }),
        D('tower', 'webold', { name: '舊官網（下個月關）', pos: [-2, 3.5], ip: '192.168.20.70', gw: '192.168.20.1', services: WEB }),
        D('pc', 'adm', { name: '管理員的電腦', pos: [-12, -2], ip: '192.168.10.20', gw: '192.168.10.1', dns: '8.8.8.8' }),
        D('isr4321', 'br', { name: '分公司路由器', pos: [7, -5] }),
        D('tower', 'ns2', {
          name: 'NS2（次要）', pos: [7, 0], ip: '192.168.60.53', gw: '192.168.60.1', dns: '8.8.8.8', services: DNS,
          init(d) {
            d.dnsSecondary = { origin: ZONE, master: NS1, zone: { serial: 2025112801, at: -2000, refresh: 3600, retry: 600, expire: 1209600,
              records: [rec('www.' + ZONE, 'A', OLD), rec(ZONE, 'A', OLD), rec('mail.' + ZONE, 'A', '203.0.113.55'), { ...rec(ZONE, 'MX', 'mail.' + ZONE), pref: 10 }] } };
          },
        }),
      ], [['inet:line1', 'fg:wan1'], ['inet:line2', 'br:Gi0/0/0'], ['fg:dmz', 'dmzsw:1'], ['fg:1', 'adm:eth0'], ['dmzsw:2', 'ns1:eth0'], ['dmzsw:3', 'webnew:eth0'], ['dmzsw:4', 'webold:eth0'], ['br:Gi0/0/1', 'ns2:eth0']]);
      recompute(s);
      typeIn(s, 'br', ['configure terminal', 'interface Gi0/0/0', 'ip address 198.51.100.50 255.255.255.248', 'ip nat outside', 'no shutdown', 'interface Gi0/0/1', 'ip address 192.168.60.1 255.255.255.0', 'ip nat inside', 'no shutdown', 'exit',
        'ip route 0.0.0.0 0.0.0.0 198.51.100.49', `ip nat inside source static 192.168.60.53 ${NS2}`, 'end', 'write memory']);
      delete s.dyn; delete s.rt; s.clock = 0;
      for (const d of Object.values(s.devices)) delete d.rt;
      return s;
    },
    objectives: [
      { type: 'tcp', from: 'inet', ip: NEW, port: 443, label: `新官網從外面連得到（${NEW}:443）` },
      {
        type: 'check', label: `NS1 與 NS2 回答的 www.${ZONE} 都是新的位址（${NEW}）`,
        test(s) {
          const x = (s.dyn.dnsX || {}).ns2 || {};
          for (const id of ['ns1', 'ns2']) {
            const ip = wwwOf(dev(s, id));
            if (ip == null || fmtIp(ip) !== NEW) return `${dev(s, id).name} 回答的 www 是 ${ip == null ? '（沒有這筆）' : fmtIp(ip)}${id === 'ns2' ? `（NS2 的 serial ${zoneSerial(dev(s, 'ns2'))}、NS1 的 ${zoneSerial(dev(s, 'ns1'))}${x.err ? '；上一次和 NS1 交換：' + x.err : ''}）` : ''}`;
          }
          return true;
        },
      },
      {
        type: 'check', label: '以後 NS1 改一筆記錄（serial 加一），10 秒內 NS2 就有了',
        test(s) {
          const t = cloneState(s);
          settle(t);
          const z = t.devices.ns1.dnsZone;
          z.records.push(rec('shop.' + ZONE, 'A', NEW));
          z.serial = zoneSerial(t.devices.ns1) + 1;
          recompute(t);
          advance(t, 10);
          if (!t.devices.ns2.dnsSecondary) return 'NS2 不是次要伺服器了：兩台各改各的，以後 NS1 改了記錄 NS2 不會知道';
          const has = ((t.devices.ns2.dnsSecondary.zone || {}).records || []).some((r) => r.name === 'shop.' + ZONE);
          const x = (t.dyn.dnsX || {}).ns2 || {};
          return has || `NS1 加了 shop.${ZONE}、serial 加一，10 秒後 NS2 還沒有：${!z.notify ? 'NS1 沒有開 notify，NS2 要等 refresh（一小時）才會來問' : x.err || '（NS2 沒有收到 NOTIFY）'}`;
        },
      },
      {
        type: 'check', label: 'NS1 的 allow-transfer 只給 NS2（沒有 any）',
        test(s) {
          const l = dev(s, 'ns1').dnsZone.xfer || [];
          if (l.includes('any')) return 'allow-transfer 寫了 any：任何人都能用 dig axfr 把整個區域拿走（內部主機的名稱、測試機…）';
          const at = l.map((x) => String(x).trim().replace(/\/32$/, ''));
          if (!at.length) return 'allow-transfer 是空的：NS2 也拿不到';
          if (!at.includes(NS2)) return `allow-transfer 裡沒有 NS2 的位址 ${NS2}（NS1 看到的是分公司路由器 NAT 之後的位址）`;
          const more = at.filter((x) => x !== NS2 && x !== '192.168.60.53');
          return !more.length || `allow-transfer 還留著 ${more.join('、')}：那已經不是我們的位址，現在用它的人拿得走整個區域，要刪掉`;
        },
      },
    ],
    hints: [
      `管理員的電腦：dig @${NS1} ${ZONE} soa 與 dig @${NS2} ${ZONE} soa — 兩台的 serial 一樣（2025112801），可是 dig @${NS2} www.${ZONE} 回答的是 ${OLD}：NS1 改了記錄，serial 沒有加。`,
      'NS1 的「DNS」分頁：serial 按 +1。NS2 的終端機：sudo rndc retransfer corp.example → AXFR 失敗（TCP 53）：總部 FortiGate 的 VIP 只轉了 UDP 53，再加一條 TCP 53 的 VIP（外部 203.0.113.53 → 192.168.20.53）。',
      `再拿一次 → 被拒絕：NS1 看到的來源是 ${NS2}（分公司路由器的靜態 NAT），allow-transfer 還是以前的 198.51.100.35。改成 ${NS2}，再 sudo rndc retransfer corp.example。`,
      'NS1 的「DNS」分頁打開 notify：以後 serial 一變，NS2 幾秒內就來拿。',
    ],
    solve(s) {
      const z = dev(s, 'ns1').dnsZone;
      z.serial = 2026010501; z.xfer = [NS2]; z.notify = true;
      dev(s, 'fg').portForwards.push({ name: 'NS1-AXFR', proto: 'tcp', port: 53, toIp: '192.168.20.53', toPort: 53, extIp: NS1 });
      recompute(s);
      dnsXferTick(s, { force: 'ns2', axfr: true });
      recompute(s);
    },
    recap: [
      '同一個網域的每一台權威伺服器要回答一樣的內容：resolver 隨便挑一台問。',
      '次要伺服器只看 SOA 的 serial：改了記錄一定要把 serial 加一。',
      'SOA 查詢走 UDP 53，區域轉送走 TCP 53；allow-transfer 寫的是主要伺服器「看到」的次要伺服器位址（NAT 之後），而且不要寫 any。',
      '開 notify，次要伺服器幾秒內就跟上，不用等 refresh。',
    ],
  },
];
