// 第六章補充：SYN flood 與 FortiGate 的 DoS 政策（進來的介面、pass 與 block、門檻）
import { makeDevice as D, makeState, setLine } from '../engine/model.js';
import { anomalyOf } from '../engine/dos.js';
import { iosSession } from '../engine/ios.js';
import { fmtIp, parseIp } from '../engine/ip.js';
import { dev, WEB } from './util.js';

const PPS = 12000, PEAK = 300;
// 6-22：灌滿線路的 UDP 洪水（Mbps）與打在 API 伺服器上的 SYN flood（每秒幾個）
const FLOOD_MBPS = 4000, SYN_PPS = 15000;
const synOf = (s) => (dev(s, 'fw').dos || []).map((p) => ({ p, a: anomalyOf(p, 'tcp_syn_flood') }));

export const LEVELS95 = [
  {
    id: 'l179', chapter: 6, title: '網站沒有壞，卻沒有人連得上', subtitle: 'SYN flood 與 FortiGate 的 DoS 政策', tags: ['DoS', 'SYN flood', 'DoS 政策', 'FortiGate', 'DMZ'],
    brief: '週年慶第一天，對外網站突然打不開。伺服器的 CPU 不高、網站程式沒有當掉，可是公司內外都連不上。防火牆上有一條前任留下的 DoS 政策，看起來沒有發揮作用。請讓網站恢復服務，而且不能把正常的客人一起擋掉。',
    given: [
      ['對外網站', 'https://203.0.113.18 → DMZ 的 172.16.1.10'], ['WAN1', '203.0.113.18/29'], ['正常的尖峰', `每秒大約 ${PEAK} 個新連線`],
      ['現有的 DoS 政策', '編號 1（protect-web）'], ['看現況', 'CLI：diagnose ips anomaly list'],
    ],
    learn: [
      { t: 'SYN flood', d: '攻擊者送出大量 SYN 卻不完成三向交握。伺服器替每一個半開的連線保留一格佇列，等一個永遠不會來的 ACK；佇列滿了，正常的 SYN 就排不進去。網站本身沒有壞，只是「敲門的人太多」。' },
      { t: 'DoS 政策看的是進來的介面', d: 'FortiGate 的 DoS 政策在一般的防火牆政策之前檢查，條件是「從哪個介面進來」。要擋網際網路來的洪水，就要掛在 wan1；掛在伺服器所在的 dmz 介面，量到的是伺服器往外送的流量。' },
      { t: 'pass 與 block', d: '每一種異常（tcp_syn_flood、udp_flood、icmp_flood…）各自有開關、門檻與動作。動作的預設值是 pass：超過門檻只記錄、不丟封包，常被誤以為已經在防護。要改成 block 才會丟掉。' },
      { t: '門檻', d: '每秒送往同一個目的位址的封包數。設得比正常的尖峰高、比攻擊的量低：太低會把活動當天的客人擋在外面，太高等於沒設。先用 pass 觀察幾天再改成 block 是常見的做法。' },
    ],
    setup() {
      const s = makeState([
        setLine(D('internet', 'inet', { name: '網際網路', pos: [0, -9] }), 'line1', { type: 'static', gw: '203.0.113.17', mask: '255.255.255.248', assign: '203.0.113.18' }),
        D('fg60f', 'fw', {
          name: 'Firewall', pos: [0, -4.4],
          init(d) {
            const g = (id) => d.ifaces.find((i) => i.id === id);
            Object.assign(g('wan1'), { ip: '203.0.113.18', mask: '255.255.255.248', gateway: '203.0.113.17', ping: false });
            Object.assign(g('wan2'), { ping: false });
            Object.assign(g('dmz'), { ip: '172.16.1.1', mask: '255.255.255.0' });
            Object.assign(g('internal'), { ip: '192.168.1.1', mask: '255.255.255.0' });
            Object.assign(g('internal').dhcp, { on: true, start: '192.168.1.100', end: '192.168.1.199', dns: '8.8.8.8' });
            d.policies.push(
              { name: 'LAN 上網', srcIf: 'internal', dstIf: 'wan1', src: 'any', dst: 'any', service: 'ALL', action: 'accept', nat: true },
              { name: 'LAN 到 DMZ', srcIf: 'internal', dstIf: 'dmz', src: 'any', dst: 'any', service: 'HTTPS', action: 'accept', nat: false },
              { name: '對外網站', srcIf: 'wan1', dstIf: 'dmz', src: 'any', dst: '172.16.1.10', service: 'HTTPS', action: 'accept', nat: false },
            );
            d.portForwards.push({ proto: 'tcp', port: 443, toIp: '172.16.1.10', toPort: 443 });
            // 前任留下的：掛錯介面（dmz），動作也是預設的 pass
            d.dos = [{ id: 1, name: 'protect-web', iface: 'dmz', on: true, anomaly: { tcp_syn_flood: { on: true, action: 'pass', threshold: 2000 } } }];
          },
        }),
        D('sw8', 'sw', { name: 'LAN Switch', pos: [-5.5, 0] }),
        D('pc', 'pc-1', { name: 'PC-1', pos: [-8.5, 4.4], dhcp: true }),
        D('pc', 'pc-2', { name: 'PC-2', pos: [-3, 4.8], dhcp: true }),
        D('tower', 'web', { name: 'Web 伺服器', pos: [6, 0.6], ip: '172.16.1.10', gw: '172.16.1.1', dns: '8.8.8.8', services: WEB, init(d) { d.sysctl = { 'net.ipv4.tcp_syncookies': 0 }; } }),
      ], [['inet:line1', 'fw:wan1'], ['fw:1', 'sw:1'], ['pc-1:eth0', 'sw:2'], ['pc-2:eth0', 'sw:3'], ['fw:dmz', 'web:eth0']]);
      s.attacks = [{ id: 'botnet', from: 'inet', ip: '203.0.113.18', port: 443, kind: 'syn', pps: PPS, on: true, label: '殭屍網路' }];
      s.notes = [{ at: 'inet', text: `殭屍網路：SYN flood → 203.0.113.18:443，每秒 ${PPS.toLocaleString('en-US')} 個` }];
      return s;
    },
    objectives: [
      { type: 'tcp', from: 'inet', ip: '203.0.113.18', port: 443, label: '外面的客人可以打開 https://203.0.113.18' },
      { type: 'tcp', from: 'pc-1', to: 'web', port: 443, label: '公司裡也連得到網站（PC-1 → Web 伺服器）' },
      {
        type: 'check', label: 'SYN flood 一進 wan1 就被 DoS 政策丟掉',
        test(s) {
          const e = ((s.rt.dos || {}).list || [])[0];
          if (!e) return '攻擊還沒有被偵測到';
          if (e.stop && e.stop.dev === 'fw') return true;
          const at = e.seen.filter((x) => x.dev === 'fw' && x.policy);
          if (!at.length) return '攻擊從 wan1 進來，但是 wan1 上沒有 DoS 政策（DoS 政策看的是進來的介面）';
          const x = at[0];
          if (!x.on) return `DoS 政策 ${x.policy} 的 tcp_syn_flood 沒有啟用（status disable）`;
          if (!x.over) return `DoS 政策 ${x.policy} 的門檻是 ${x.threshold}，比攻擊的量（每秒 ${e.pps}）還高，不會觸發`;
          return `DoS 政策 ${x.policy} 偵測到了 SYN flood，但動作是 pass：只記錄，封包照樣放行`;
        },
      },
      {
        type: 'check', label: `門檻比正常的尖峰（每秒 ${PEAK}）高，不會誤擋客人`,
        test(s) {
          const on = synOf(s).filter((x) => x.p.on !== false && x.p.iface === 'wan1' && x.a.on && x.a.action === 'block');
          const low = on.find((x) => +x.a.threshold <= PEAK);
          return low ? `DoS 政策 ${low.p.id} 的門檻只有 ${low.a.threshold}：比正常的尖峰還低，活動一開始就會把客人擋在外面` : true;
        },
      },
    ],
    hints: [
      '點防火牆 →「CLI」輸入 diagnose ips anomaly list：DoS 政策 1 量到的 pps 是 0。再看「安全設定檔」分頁最下面的 DoS 政策：它掛在 dmz 介面，可是攻擊是從 wan1 進來的。',
      '把 DoS 政策的介面改成 wan1。「紀錄」分頁會出現 anomaly: tcp_syn_flood … detected，但網站還是不通：動作是 pass，只記錄不丟。',
      'tcp_syn_flood 的動作改成 block。門檻維持 2000：比正常的尖峰 300 高、比攻擊的 12000 低。',
    ],
    solve(s) {
      const p = dev(s, 'fw').dos[0];
      p.iface = 'wan1';
      p.anomaly.tcp_syn_flood = { on: true, action: 'block', threshold: 2000 };
    },
    recap: ['DoS 政策掛在攻擊進來的介面，動作要是 block 才會丟封包；門檻設在正常尖峰與攻擊量之間。', '防火牆擋得住耗盡連線的攻擊，擋不住把線路灌滿的流量：那要靠電信業者或清洗服務在上游處理。'],
  },
  {
    id: 'l205', chapter: 6, title: '線路被灌滿了', subtitle: '流量型的 DDoS：在自己的設備上丟已經太晚，要請業者在上游丟（RTBH）；SYN cookie 讓伺服器自己撐過 SYN flood',
    tags: ['DDoS', 'RTBH', 'BGP community', 'SYN cookie', 'DoS', 'Null0', 'BGP'],
    brief: '早上九點開始，辦公室上網慢到不能用，對外的 API 也連不上。監控顯示專線「進來」的方向一直是滿的：有人對公司一個早就沒人維護的舊活動網站（192.0.2.10）送了大約 4 Gbps 的 UDP 流量，而專線只有 1 Gbps。同一時間還有一波 SYN flood 打在 API 伺服器上。請讓辦公室與 API 恢復正常。',
    given: [
      ['專線', '1 Gbps：R1 的 Gi0/0/0（203.0.113.2）↔ 業者（203.0.113.1，AS 64500）· 公司是 AS 65010，用 BGP 發布 192.0.2.0/24'],
      ['公司的位址', '舊活動網站 192.0.2.10 · API 伺服器 192.0.2.20（HTTPS）· 辦公室的電腦 192.0.2.50'],
      ['攻擊', `UDP 洪水 → 192.0.2.10，約 ${FLOOD_MBPS / 1000} Gbps · SYN flood → 192.0.2.20:443，每秒 ${SYN_PPS.toLocaleString('en-US')} 個`],
      ['業者的黑洞服務', '客戶用 BGP 發布某個位址的 /32、帶著 community 65535:666，業者就在自己的網路裡把往那個位址的流量丟掉（RTBH）'],
      ['可以犧牲的', '舊活動網站（192.0.2.10）已經沒有業務在用，先保住其他的'],
      ['驗收', '辦公室的電腦從網際網路下載要有 300 Mbps 以上；外面連得上 API'],
    ],
    learn: [
      { t: '兩種不一樣的 DoS', d: '上一關的 SYN flood 是「耗盡資源」：封包不多，但每一個都佔住伺服器的一格佇列。這一關的 UDP 洪水是「灌滿線路」：攻擊者根本不在乎封包有沒有人收，只要送的量比你的線路大，正常的封包就擠不進來。兩種的解法完全不同。' },
      { t: '在自己的設備上丟，已經太晚', d: '專線是 1 Gbps，送過來的是 4 Gbps：業者那一端的路由器在把封包放上你的線路之前，就已經丟掉四分之三了，丟的時候不分好壞。你在自己的路由器或防火牆上再怎麼過濾，那條線還是滿的。流量型的攻擊只能在「線路之前」處理，也就是業者或清洗服務那一端。' },
      { t: '黑洞（RTBH）', d: '最快的辦法是請業者把往「被打的那個位址」的流量全部丟掉。做法是用 BGP 告訴它：把那個位址的 /32 指到 Null0（ip route … Null0 tag 666），用 route-map 把帶這個 tag 的靜態路由加上業者約定的 community（65535:666 是 RFC 7999 定的 BLACKHOLE），redistribute static 進 BGP，並且記得 neighbor … send-community。業者收到之後，在它的網路裡就丟掉了。' },
      { t: '黑洞的代價', d: '被打的那個位址從此連不到：等於替攻擊者把那一台打掛，但換來其他所有的服務都活著。所以只黑洞被打的 /32，不要黑洞整個網段。那個位址上的服務如果不能犧牲，就要換到清洗服務或 CDN 後面：流量先到它們那邊（頻寬大得多），洗乾淨的才送回來。' },
      { t: 'SYN cookie', d: '伺服器的作業系統自己就有對付 SYN flood 的機制：半開連線的佇列滿了之後，不再替新的 SYN 留位置，而是把必要的資訊編進 SYN-ACK 的序號裡（cookie）。對方真的回了 ACK，伺服器從 ACK 的號碼把資訊解回來，才建立連線；只送 SYN 的攻擊者什麼都佔不到。Linux 預設是開的（net.ipv4.tcp_syncookies = 1），但常被舊的「效能調校」文章教人關掉。' },
      { t: '怎麼看出來', d: '路由器上 show interfaces 的 input rate 貼著線路的上限，就是被灌滿了。伺服器上 sudo dmesg（Ubuntu 不讓一般帳號讀核心的訊息）會有 Possible SYN flooding on port 0.0.0.0:443，後面寫的是佇列第一次滿的那一刻 Sending cookies 還是 Dropping request（每個在聽的 socket 只警告一次）；nstat 的 TcpExtSyncookiesSent 與 TcpExtListenDrops 看得出 SYN 是被回了 cookie 還是丟掉。' },
    ],
    setup() {
      const net = (c) => { const [ip, b] = c.split('/'); return { net: parseIp(ip), bits: +b }; };
      const s = makeState([
        D('internet', 'inet', {
          name: '業者與網際網路', pos: [0, -9],
          init(d) {
            Object.assign(d.ifaces[0], { ip: '203.0.113.1', mask: '255.255.255.252' });
            d.inet.client = '93.184.216.10';
            d.inet.hosts.push({ ip: '93.184.216.10', name: '外部使用者', services: [] }, { ip: '93.184.216.50', name: '下載站', services: [{ proto: 'tcp', port: 443, name: 'HTTPS' }, { proto: 'tcp', port: 5201, name: 'iperf3' }] });
            d.inet.bgp = { asn: 64500, neighbors: [{ ip: '203.0.113.2', remoteAs: 65010, role: 'customer', defOrig: true }], networks: ['8.8.8.0/24', '93.184.216.0/24'].map(net) };
          },
        }),
        D('isr4331', 'r1', {
          name: 'R1', pos: [0, -3.5],
          init(d) {
            const g = (id) => d.ifaces.find((i) => i.id === id);
            Object.assign(g('Gi0/0/0'), { ip: '203.0.113.2', mask: '255.255.255.252' });
            Object.assign(g('Gi0/0/1'), { ip: '192.0.2.1', mask: '255.255.255.0' });
            d.bgp = { asn: 65010, neighbors: [{ ip: '203.0.113.1', remoteAs: 64500, desc: 'ISP' }], networks: [net('192.0.2.0/24')] };
          },
        }),
        D('c9300', 'sw', { name: 'SW', pos: [0, 1.5] }),
        D('rack1u', 'web', { name: '舊活動網站', host: 'promo', pos: [-8, 6], ip: '192.0.2.10', gw: '192.0.2.1', services: WEB }),
        // API 伺服器：以前有人照「效能調校」的文章把 SYN cookie 關掉了
        D('rack1u', 'api', { name: 'API 伺服器', host: 'api', pos: [0, 6.5], ip: '192.0.2.20', gw: '192.0.2.1', services: [{ proto: 'tcp', port: 443, name: 'HTTPS API' }], init(d) { d.sysctl = { 'net.ipv4.tcp_syncookies': 0 }; } }),
        D('pc', 'pc', { name: '辦公室的電腦', pos: [8, 6], ip: '192.0.2.50', gw: '192.0.2.1', dns: '8.8.8.8' }),
      ], [['inet:line1', 'r1:Gi0/0/0'], ['r1:Gi0/0/1', 'sw:Gi1/0/1'], ['web:eth0', 'sw:Te1/1/1'], ['api:eth0', 'sw:Te1/1/2'], ['pc:eth0', 'sw:Gi1/0/2']]);
      s.attacks = [
        { id: 'udp', from: 'inet', ip: '192.0.2.10', port: 4500, kind: 'udp', pps: Math.round((FLOOD_MBPS * 1e6) / 8 / 1400), mbps: FLOOD_MBPS, on: true, label: 'UDP 洪水（反射放大）' },
        { id: 'syn', from: 'inet', ip: '192.0.2.20', port: 443, kind: 'syn', pps: SYN_PPS, on: true, label: 'SYN flood' },
      ];
      s.notes = [{ at: 'inet', text: `攻擊流量：UDP 洪水 → 192.0.2.10（約 ${FLOOD_MBPS / 1000} Gbps）；SYN flood → 192.0.2.20:443（每秒 ${SYN_PPS.toLocaleString('en-US')} 個）` }];
      return s;
    },
    objectives: [
      {
        type: 'ask', id: 'acl', label: '還沒動手之前：如果在 R1 的 Gi0/0/0 進來的方向加一條 ACL，把往 192.0.2.10 的 UDP 全部丟掉，辦公室上網會恢復嗎？',
        tip: '想一下那 4 Gbps 是在哪裡被丟掉的：專線只有 1 Gbps。R1 的 show interfaces GigabitEthernet0/0/0 看 input rate。',
        options: [
          { v: 'yes', t: '會：攻擊流量被丟掉，就不佔頻寬了', why: 'ACL 丟的是「已經送到 R1」的封包。它們要先經過那條 1 Gbps 的線才到得了 R1，線還是滿的。' },
          { v: 'no', t: '不會：封包到 R1 之前，那條 1 Gbps 的線就已經被塞滿了' },
          { v: 'half', t: '會恢復一半：ACL 一次只能處理一部分的封包', why: '和 ACL 處理多快無關。問題是線路的容量：業者那一端要把 4 Gbps 塞進 1 Gbps，正常的封包在那裡就被丟了。' },
          { v: 'out', t: '會，但要改成套在出去的方向', why: '攻擊流量是進來的方向。套在出去的方向連封包都比不到。' },
        ],
        answer: 'no',
        explain: '4 Gbps 要進一條 1 Gbps 的線，業者那一端只能丟掉四分之三，而且不分好壞。在自己這一端做什麼都改變不了這件事：要在線路之前（業者的網路裡）把攻擊流量丟掉。',
      },
      {
        type: 'check', label: '業者在它的網路裡把往 192.0.2.10 的流量丟掉了（RTBH：用 BGP 發布 192.0.2.10/32，帶著 community 65535:666），而且只黑洞這一個位址',
        test(s) {
          const R = dev(s, 'r1'), I = dev(s, 'inet'), ip = parseIp('192.0.2.10');
          const got = (I.rt.routes || []).find((r) => r.type === 'B' && r.bits === 32 && r.net === ip);
          const wide = (I.rt.routes || []).find((r) => r.type === 'B' && r.rtbh && !(r.bits === 32 && r.net === ip));
          if (wide) return `業者把 ${fmtIp(wide.net)}/${wide.bits} 也當成黑洞了：這個範圍裡的服務從外面全部連不到。只發布被打的 192.0.2.10/32（route-map 用 match tag 只挑那一條靜態路由）`;
          if (got && got.rtbh) return (I.rt.routes || []).some((r) => r.type === 'B' && r.bits === 24 && r.net === parseIp('192.0.2.0')) ? true : '業者那邊沒有 192.0.2.0/24 的路由了：公司的位址從外面都連不到（R1 的 router bgp 65010 底下 network 192.0.2.0 mask 255.255.255.0 還在嗎？）';
          const mine = (((R.rt || {}).bgp || {}).table || []).find((r) => r.local && r.bits === 32 && r.net === ip);
          if (!mine) {
            const st = (R.rt.routes || []).find((r) => r.type === 'S' && r.bits === 32 && r.net === ip);
            if (!st) return 'R1 還沒有 192.0.2.10/32 這條路：先加一條指到 Null0 的靜態路由（ip route 192.0.2.10 255.255.255.255 Null0 tag 666），再把它發布進 BGP';
            return 'R1 有 192.0.2.10/32 → Null0 的靜態路由，但沒有進 BGP：router bgp 65010 → redistribute static route-map <名稱>（route-map 用 match tag 666 只挑這一條，並且 set community 65535:666）';
          }
          if (!(mine.comm || []).includes(0xffff029a)) return 'R1 把 192.0.2.10/32 發布進 BGP 了，但沒有帶 community 65535:666：route-map 裡要有 set community 65535:666（show route-map、show ip bgp 192.0.2.10 看得到）';
          if (!got) return '業者沒有收到 192.0.2.10/32（BGP 鄰居是不是 Established？show ip bgp summary）';
          return '業者收到了 192.0.2.10/32，但上面沒有 community：BGP 預設不把 community 送給鄰居，要 neighbor 203.0.113.1 send-community';
        },
      },
      { type: 'speed', from: 'pc', ip: '93.184.216.50', min: 300, bulk: 'down', label: '辦公室的電腦從網際網路下載跑得到 300 Mbps 以上' },
      { type: 'tcp', from: 'inet', ip: '192.0.2.20', port: 443, label: '外面連得上 API 伺服器（https://192.0.2.20），即使 SYN flood 還在打' },
      {
        type: 'ask', id: 'cost', label: '黑洞生效之後，舊活動網站（192.0.2.10）從外面還連得到嗎？',
        tip: '從「業者與網際網路」測一次，或想一下業者現在怎麼處理往這個位址的封包。',
        options: [
          { v: 'yes', t: '連得到：業者只丟攻擊的封包，正常的客人照常', why: '黑洞不看內容：往這個位址的封包全部丟。要分辨好壞的是清洗服務，那是另一種（比較貴的）做法。' },
          { v: 'no', t: '連不到：往這個位址的封包不分好壞全部被丟掉' },
          { v: 'slow', t: '連得到，只是比較慢', why: '不是慢，是完全不通：業者的路由表裡這個 /32 指向丟棄。' },
          { v: 'in', t: '外面連不到，但攻擊流量還是會進到公司', why: '攻擊流量在業者的網路裡就被丟了，不會再佔專線：這正是黑洞的目的。' },
        ],
        answer: 'no',
        explain: '黑洞等於替攻擊者把那個位址打掛，換來專線上其他所有的流量都恢復。所以只用在可以犧牲的位址上，而且只發布 /32。不能犧牲的服務要放到清洗服務或 CDN 後面。',
      },
      {
        type: 'ask', id: 'cookie', label: 'API 伺服器把 SYN cookie 打開之後，SYN flood 還在打，它為什麼接得了正常的連線？',
        tip: 'API 伺服器的終端機：sudo dmesg、nstat。',
        options: [
          { v: 'drop', t: '它把來源位址可疑的 SYN 丟掉了', why: 'SYN cookie 不判斷誰可疑：每一個 SYN 都照樣回 SYN-ACK。' },
          { v: 'big', t: '半開連線的佇列變大了，裝得下所有的 SYN', why: '佇列大小沒有變（那是 tcp_max_syn_backlog）。再大的佇列，每秒一萬多個 SYN 也會塞滿。' },
          { v: 'state', t: '佇列滿了之後不再替 SYN 留位置：把資訊編進 SYN-ACK 的序號，對方回了 ACK 才建立連線' },
          { v: 'fw', t: '核心會通知路由器把攻擊來源擋掉', why: '伺服器不會去設定路由器。SYN cookie 完全是伺服器自己的 TCP 堆疊裡的機制。' },
        ],
        answer: 'state',
        explain: '只送 SYN、不回 ACK 的攻擊者佔不到任何資源；真的客人回了 ACK，伺服器從 ACK 的號碼驗證並還原連線的資訊。代價是用 cookie 建立的連線少了一些 TCP 選項（沒有 timestamp 時就沒有 window scaling 與 SACK），所以只在佇列滿了的時候才用。',
      },
    ],
    hints: [
      'R1 的 CLI：show interfaces GigabitEthernet0/0/0，input rate 貼著 1 Gbps；工具列的流量熱圖也看得到專線是滿的。在 R1 上加 ACL 沒有用（第一題）：要請業者在它那一端丟。',
      'R1：configure terminal → ip route 192.0.2.10 255.255.255.255 Null0 tag 666 → route-map RTBH permit 10 → match tag 666 → set community 65535:666 → exit → router bgp 65010 → redistribute static route-map RTBH → neighbor 203.0.113.1 send-community。show ip bgp 192.0.2.10 的 Community 是 4294902426，就是 65535:666（IOS 預設印成一個十進位的數字，ip bgp-community new-format 之後才是 AA:NN）。幾秒之後專線就空了。',
      'API 伺服器的終端機：sudo dmesg 有 Possible SYN flooding on port 0.0.0.0:443. Dropping request；sysctl net.ipv4.tcp_syncookies 是 0。sudo sysctl -w net.ipv4.tcp_syncookies=1，nstat 的 TcpExtSyncookiesSent 開始增加，外面就連得上了（核心的警告只在佇列第一次滿的時候印，不會再印一次 Sending cookies）。',
      '只黑洞 192.0.2.10/32。如果把整個 192.0.2.0/24 指到 Null0 再發布出去，API 與辦公室也會跟著從網際網路上消失。',
    ],
    solve(s) {
      const S = iosSession(() => s.devices.r1, () => s);
      for (const l of ['enable', 'configure terminal', 'ip route 192.0.2.10 255.255.255.255 Null0 tag 666', 'route-map RTBH permit 10', 'match tag 666', 'set community 65535:666', 'exit',
        'router bgp 65010', 'redistribute static route-map RTBH', 'neighbor 203.0.113.1 send-community', 'end', 'copy running-config startup-config']) S.exec(l);
      dev(s, 'api').sysctl = { 'net.ipv4.tcp_syncookies': 1 };
      s.answers = { acl: 'no', cost: 'no', cookie: 'state' };
    },
    recap: ['灌滿線路的攻擊，在自己的設備上丟已經太晚：要在線路之前處理。最快的是請業者黑洞被打的那個位址（BGP 發布 /32 加上 65535:666），代價是那個位址連不到。', 'SYN flood 這種耗盡資源的攻擊，伺服器自己的 SYN cookie 就擋得住：佇列滿了改用 cookie 回應，不替只送 SYN 的人留位置。'],
  },
];
