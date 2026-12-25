// 第六章補充：不能黑洞的時候 —— 業者的 Flowspec 與清洗中心；SYN flood 塞滿防火牆的連線表，連員工上網都受影響
import { makeDevice as D, makeState } from '../engine/model.js';
import { fortiSession } from '../engine/fortios.js';
import { recompute } from '../engine/sim.js';
import { parseIp } from '../engine/ip.js';
import { anomalyOf } from '../engine/dos.js';
import { dev } from './util.js';

const AMP_MBPS = 3000, SYN_PPS = 80000;
const allow = (name, srcIf, dstIf, o = {}) => ({ name, srcIf, dstIf, src: 'any', dst: 'any', service: 'ALL', action: 'accept', nat: false, ...o });
const typeFg = (s, id, lines) => { const F = fortiSession(() => s.devices[id], () => s); for (const l of lines) F.exec(l); };

export const LEVELS109 = [
  {
    id: 'l216', chapter: 6, title: '這次被打的是不能停的 API', subtitle: 'DDoS：業者的 Flowspec 與清洗中心；SYN flood 塞滿防火牆的連線表', tags: ['DDoS', 'Flowspec', '清洗中心', 'DoS 政策', 'FortiGate', 'BGP'],
    kbAdd: ['dos'],
    brief: `上次的舊活動網站黑洞之後就沒事了。這次攻擊者瞄準的是對外的 API 伺服器 192.0.2.20：大量的 DNS 反射放大流量（來源埠 53 的 UDP，約 ${AMP_MBPS / 1000} Gbps）把 1 Gbps 的專線灌滿，同時還有每秒 ${SYN_PPS.toLocaleString('en-US')} 個 SYN 打它的 443。API 是公司的營收來源，這次不能黑洞。更奇怪的是，辦公室連「新開一個網頁」都不行，已經開著的連線卻還好好的。業者有 DDoS 防護服務：可以在入口網站送 Flowspec 規則，也有清洗中心可以開。`,
    given: [
      ['專線', '1 Gbps：R1 的 Gi0/0/0（203.0.113.2）↔ 業者（203.0.113.1，AS 64500）· 公司是 AS 65010，用 BGP 發布 192.0.2.0/24'],
      ['FortiGate 60F', 'wan1 192.0.2.130/30（R1 是 192.0.2.129）· dmz 192.0.2.1/25：API 伺服器 192.0.2.20（HTTPS）· internal 192.168.1.0/24，員工上網 NAT 成 wan1 的位址；連線表最多 700,000 筆'],
      ['攻擊', `DNS 反射放大 → 192.0.2.20（UDP 來源埠 53，約 ${AMP_MBPS / 1000} Gbps）· SYN flood → 192.0.2.20:443（每秒 ${SYN_PPS.toLocaleString('en-US')} 個）`],
      ['業者的 DDoS 防護', '「業者與網際網路」→「DDoS 防護」分頁：Flowspec 規則（目的位址要是你自己發布的網段）、清洗中心'],
      ['平常的流量', 'API 尖峰時每秒大約 300 個新連線'],
      ['驗收', '外面連得上 API；辦公室能開新的網頁、下載要有 300 Mbps 以上'],
    ],
    learn: [
      { t: '黑洞、Flowspec、清洗', d: '黑洞（RTBH）丟掉往那個位址的「全部」流量：最便宜也最快，但等於替攻擊者把那台打掛。Flowspec（RFC 8955）把規則送到業者的邊界路由器：比對目的位址、協定、來源 / 目的埠（還能比對 TCP 旗標、封包長度），符合的丟掉或限速 —— 只丟長得像攻擊的那一種。清洗中心把整個網段的流量繞進去，逐一分辨好壞，只把乾淨的送回來：最準確，但要付費、延遲變長。' },
      { t: 'Flowspec 適合什麼', d: '反射放大的特徵很明顯：DNS 放大是來源埠 53 的 UDP、NTP 是 123、memcached 是 11211，而一台 API 伺服器平常根本不會收到這種封包。規則寫「目的 192.0.2.20/32、UDP、來源埠 53、丟棄」就好。不要寫太寬：「192.0.2.0/24 的來源埠 53」會連員工自己查 DNS 的回應一起丟掉。業者只接受目的位址在你自己發布的網段裡的規則。' },
      { t: 'SYN flood 擋不住的地方', d: '打 443 的 SYN 和正常客人的 SYN 長得一模一樣：Flowspec 比對 TCP 443 + SYN 只會把客人一起丟掉。要嘛在業者的清洗中心分辨（SYN 驗證），要嘛在自己的防火牆用 DoS 政策在 SYN 進來的介面就丟掉超量的部分 —— 只要線路沒有被 SYN 本身灌滿，在自己這邊處理也來得及。' },
      { t: '連線表滿了', d: 'FortiGate 對每一個經過的 SYN 都在連線表裡建一筆（半開連線，保留 10 秒）。每秒 8 萬個 SYN 就是 80 萬筆，超過 60F 的 70 萬筆上限：表滿了之後，經過它的所有新連線都建立不起來 —— 員工上網、外面連 API 都一樣，已經建立的連線則照常。diagnose sys session stat 看 session_count。DoS 政策在建立連線之前就把超量的 SYN 丟掉，連線表才不會被佔住。' },
    ],
    setup() {
      const s = makeState([
        D('internet', 'inet', {
          name: '業者與網際網路', pos: [0, -9],
          init(d) {
            Object.assign(d.ifaces[0], { ip: '203.0.113.1', mask: '255.255.255.252' });
            d.inet.client = '93.184.216.10';
            d.inet.hosts.push({ ip: '93.184.216.10', name: '外部使用者', services: [] }, { ip: '93.184.216.50', name: '下載站', services: [{ proto: 'tcp', port: 443, name: 'HTTPS' }, { proto: 'tcp', port: 5201, name: 'iperf3' }] });
            d.inet.bgp = { asn: 64500, neighbors: [{ ip: '203.0.113.2', remoteAs: 65010, role: 'customer', defOrig: true }], networks: [{ net: parseIp('8.8.8.0'), bits: 24 }, { net: parseIp('93.184.216.0'), bits: 24 }] };
            d.inet.ddos = { flowspec: [], scrub: { on: false, prefix: '192.0.2.0/24' } };
          },
        }),
        D('isr4331', 'r1', {
          name: 'R1', pos: [0, -4],
          init(d) {
            const g = (id) => d.ifaces.find((i) => i.id === id);
            Object.assign(g('Gi0/0/0'), { ip: '203.0.113.2', mask: '255.255.255.252' });
            Object.assign(g('Gi0/0/1'), { ip: '192.0.2.129', mask: '255.255.255.252' });
            d.routes.push({ dst: '192.0.2.0', mask: '255.255.255.128', via: '192.0.2.130' }, { dst: '192.0.2.0', mask: '255.255.255.0', via: '', outIf: 'Null0' });
            d.bgp = { asn: 65010, neighbors: [{ ip: '203.0.113.1', remoteAs: 64500, desc: 'ISP' }], networks: [{ net: parseIp('192.0.2.0'), bits: 24 }] };
          },
        }),
        D('fg60f', 'fw', {
          name: 'FortiGate', pos: [0, 0.5],
          init(d) {
            const g = (x) => d.ifaces.find((i) => i.id === x);
            Object.assign(g('wan1'), { ip: '192.0.2.130', mask: '255.255.255.252', gateway: '192.0.2.129' });
            Object.assign(g('dmz'), { ip: '192.0.2.1', mask: '255.255.255.128' });
            Object.assign(g('internal'), { ip: '192.168.1.1', mask: '255.255.255.0' });
            d.policies.push(allow('員工上網', 'internal', 'wan1', { nat: true }), allow('API', 'wan1', 'dmz', { dst: '192.0.2.20', service: 'HTTPS' }));
          },
        }),
        D('tower', 'api', { name: 'API 伺服器', host: 'api', pos: [-5, 5], ip: '192.0.2.20', gw: '192.0.2.1', services: [{ proto: 'tcp', port: 443, name: 'HTTPS API' }] }),
        D('pc', 'pc', { name: '辦公室的電腦', pos: [5, 5], ip: '192.168.1.50', gw: '192.168.1.1', dns: '8.8.8.8' }),
      ], [['inet:line1', 'r1:Gi0/0/0'], ['r1:Gi0/0/1', 'fw:wan1'], ['api:eth0', 'fw:dmz'], ['pc:eth0', 'fw:1']]);
      s.attacks = [
        { id: 'amp', from: 'inet', ip: '192.0.2.20', port: 33434, sport: 53, kind: 'udp', pps: Math.round((AMP_MBPS * 1e6) / 8 / 1400), mbps: AMP_MBPS, on: true, label: 'DNS 反射放大' },
        { id: 'syn', from: 'inet', ip: '192.0.2.20', port: 443, kind: 'syn', pps: SYN_PPS, on: true, label: 'SYN flood' },
      ];
      s.notes = [{ at: 'inet', text: `攻擊：DNS 反射放大 → 192.0.2.20（UDP 來源埠 53，約 ${AMP_MBPS / 1000} Gbps）；SYN flood → 192.0.2.20:443（每秒 ${SYN_PPS.toLocaleString('en-US')} 個）` }];
      recompute(s);
      return s;
    },
    objectives: [
      {
        type: 'ask', id: 'table', label: '還沒動手之前：攻擊只打 API 伺服器，為什麼辦公室連新開一個網頁都不行，已經開著的連線卻沒事？',
        tip: 'FortiGate 的 CLI：diagnose sys session stat。',
        options: [
          { v: 'line', t: '專線被灌滿了，什麼都送不進來', why: '專線滿了會很慢，但不會「新的完全不行、舊的照常」。看 session_count：已經到上限了。' },
          { v: 'table', t: 'SYN flood 的半開連線把 FortiGate 的連線表塞滿了：新的連線建不起來，已經建立的照常' },
          { v: 'nat', t: 'NAT 的埠用完了', why: '員工上網用的是 wan1 的位址，埠還很多；而且外面連 API（不用 NAT）也一樣失敗。' },
          { v: 'cpu', t: 'API 伺服器的 CPU 滿了', why: '辦公室上網根本不經過 API 伺服器。' },
        ],
        answer: 'table',
        explain: '每一個經過的 SYN 都在 FortiGate 的連線表佔一筆、保留 10 秒：每秒 8 萬個就是 80 萬筆，超過 60F 的 70 萬筆。表滿了，新的連線一律建立不起來，不管是誰的。',
      },
      { type: 'tcp', from: 'inet', ip: '192.0.2.20', port: 443, label: '外面連得上 API 伺服器（https://192.0.2.20），即使攻擊還在打' },
      { type: 'https', from: 'pc', name: 'www.example.com', label: '辦公室能開新的網頁（https://www.example.com）' },
      { type: 'speed', from: 'pc', ip: '93.184.216.50', min: 300, bulk: 'down', label: '辦公室的電腦從網際網路下載跑得到 300 Mbps 以上' },
      {
        type: 'check', label: 'API 沒有被黑洞（RTBH）',
        test(s) {
          const r = ((dev(s, 'inet').rt || {}).routes || []).find((x) => x.rtbh);
          return !r || `業者把 ${(r.net >>> 24)}.${(r.net >>> 16) & 255}.${(r.net >>> 8) & 255}.${r.net & 255}/${r.bits} 黑洞了：這次被打的是 API 本身，黑洞等於幫攻擊者把它打掛`;
        },
      },
      {
        type: 'check', label: 'DoS 政策的門檻沒有低到連正常的客人也丟（有用 DoS 政策的話）',
        test(s) {
          for (const p of dev(s, 'fw').dos || []) {
            const a = anomalyOf(p, 'tcp_syn_flood');
            if (p.on !== false && a.on && a.action === 'block' && +a.threshold < 500) return `DoS 政策 ${p.id} 的 tcp_syn_flood 門檻是每秒 ${a.threshold} 個：API 尖峰時每秒就有 300 個新連線，正常的客人也會被丟掉`;
          }
          return true;
        },
      },
      {
        type: 'ask', id: 'why', label: '為什麼 DNS 反射放大可以用 Flowspec 擋，SYN flood 卻不行？',
        tip: '想一下規則能比對什麼，以及正常的客人送來的是什麼。',
        options: [
          { v: 'feat', t: '反射放大有明顯的特徵（來源埠 53 的 UDP，API 平常根本不會收到）；SYN flood 和正常客人的 SYN 一模一樣（TCP 443）' },
          { v: 'size', t: 'Flowspec 只能處理大流量，SYN flood 的流量太小', why: 'Flowspec 和流量大小無關：它比對封包的欄位，符合的就處理。' },
          { v: 'tcp', t: 'Flowspec 不能比對 TCP', why: '可以：協定、埠、TCP 旗標都能比對。問題是比對出來的會連正常的客人一起丟掉。' },
          { v: 'own', t: '業者不接受 SYN 的規則', why: '業者只檢查目的位址是不是你的網段，規則的內容由你決定。' },
        ],
        answer: 'feat',
        explain: 'Flowspec 分不出好壞，只看欄位：欄位能把攻擊和正常流量分開，它就好用。SYN flood 要靠會「驗證」的東西（清洗中心的 SYN 驗證、伺服器的 SYN cookie），或在防火牆用 DoS 政策把超量的部分丟掉。',
      },
    ],
    hints: [
      'FortiGate 的 CLI：diagnose sys session stat 的 session_count 已經到 70 萬：SYN flood 的半開連線把連線表塞滿了。R1 的 show interfaces GigabitEthernet0/0/0：input rate 貼著 1 Gbps。',
      '「業者與網際網路」→「DDoS 防護」→ 新增 Flowspec 規則：目的 192.0.2.20/32、UDP、來源埠 53、traffic-rate 0（丟棄）。目的位址不要寫整個 /24：員工查 DNS 的回應也是來源埠 53。',
      'FortiGate → 安全設定檔 → 新增 DoS 政策：介面 wan1、tcp_syn_flood 啟用、動作 block（門檻 2000）。SYN 在進來的介面就被丟掉，不再佔連線表。',
      '另一條路：「DDoS 防護」打開清洗中心（192.0.2.0/24），兩種攻擊都在業者那裡濾掉 —— 要另外付費。',
    ],
    solve(s) {
      dev(s, 'inet').inet.ddos.flowspec.push({ id: 1, dst: '192.0.2.20/32', proto: 'udp', sport: 53, rate: 0 });
      typeFg(s, 'fw', ['config firewall DoS-policy', 'edit 1', 'set name "wan-syn"', 'set interface "wan1"', 'config anomaly', 'edit "tcp_syn_flood"', 'set status enable', 'set action block', 'set threshold 2000', 'next', 'end', 'next', 'end']);
      s.answers = { table: 'table', why: 'feat' };
      recompute(s);
    },
    recap: [
      '黑洞最便宜，但丟掉全部；Flowspec 只丟符合特徵的（反射放大），規則要寫得夠窄；清洗中心分得出好壞，但要錢、多繞一段。',
      'SYN flood 會塞滿防火牆的連線表：表滿了，經過它的每一個新連線都建立不起來。DoS 政策在 SYN 進來的介面就丟掉，連線表才保得住。',
    ],
  },
];
