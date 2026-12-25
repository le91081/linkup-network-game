// 第二十章（續）：三個綜合情境 —— 園區網路、資安、資料中心。每一關六張互相獨立的工單，用前面章節學過的功能。
import { makeDevice as D, makeState, setLine, cloneState } from '../engine/model.js';
import { fmtIp, parseIp } from '../engine/ip.js';
import { iosSession } from '../engine/ios.js';
import { fortiSession } from '../engine/fortios.js';
import { mdsSession, pwwnOf } from '../engine/fc.js';
import { vpnLogin } from '../engine/ldap.js';
import { evpnMissing } from '../engine/evpn.js';
import { dhcpSnoopOn, recompute, settle, transact } from '../engine/sim.js';
import { dev, WEB } from './util.js';

const typeIn = (s, id, lines) => { const S = iosSession(() => s.devices[id], () => s); for (const l of lines) S.exec(l); };
const cfg = (s, id, lines) => typeIn(s, id, ['enable', 'configure terminal', ...lines, 'end', 'write memory']);
const nx = (s, id, lines) => typeIn(s, id, ['enable', 'configure terminal', ...lines, 'end', 'copy running-config startup-config']);
const forti = (s, id, lines) => { const F = fortiSession(() => s.devices[id], () => s); for (const l of lines) F.exec(l); };
const typeMds = (s, id, lines) => { const M = mdsSession(() => s.devices[id], () => s); for (const l of ['configure terminal', ...lines, 'end']) if (M.exec(l).changed) recompute(s); recompute(s); };
const ifIp = (name, ip, mask = '255.255.255.252', more = []) => [`interface ${name}`, `ip address ${ip} ${mask}`, ...more, 'exit'];
/** 前任的設定都打完之後，執行期的狀態（租約、紀錄）重新開始 */
/** 在副本上試連：port 0 是 ping */
const probe = (s, from, ip, port, proto = 'tcp') => { const c = cloneState(s); recompute(c); return transact(c, from, port ? { proto, dst: parseIp(ip), dport: port } : { proto: 'icmp', dst: parseIp(ip) }); };
/** 這些埠要通、那些埠要不通：true 或原因 */
const only = (s, from, ip, yes, no, what) => {
  for (const p of no) if (probe(s, from, ip, p).ok) return `從${dev(s, from).name}連得到${what}（${ip}）的 TCP ${p}`;
  for (const p of yes) { const r = probe(s, from, ip, p); if (!r.ok) return `從${dev(s, from).name}連不到${what}（${ip}）的 TCP ${p}：${r.reason}`; }
  return true;
};
const fresh = (s) => { delete s.dyn; delete s.rt; s.clock = 0; recompute(s); settle(s); return s; };
const statics = (s, id) => (dev(s, id).routes || []).length;

// ───────────────────────── 園區網路 ─────────────────────────
const VL = [[10, 'USERS'], [20, 'RD'], [30, 'ROOMS']];
const DHCP = '10.50.0.5';

// ───────────────────────── 資安 ─────────────────────────
const allow = (name, srcIf, dstIf, o = {}) => ({ name, srcIf, dstIf, src: 'any', dst: 'any', service: 'ALL', action: 'accept', nat: false, ...o });
const PUB = '203.0.113.18', WEBPUB = '203.0.113.19', PSK = 'Tw!S2S#2026', SVC = 'svc-fortigate', SVCPW = 'Ldap#Bind2026', SIEM = '10.1.0.6';
const VPNG = 'CN=VPN-Users,OU=Groups,DC=corp,DC=local';
const lineList = (n) => Array.from({ length: n }, (_, k) => ({ id: 'line' + (k + 1), label: '線路 ' + (k + 1), media: 'rj45' }));

// ───────────────────────── 資料中心 ─────────────────────────
const VN = [[10, 10010, 'WEB'], [20, 10020, 'DB']];
const GWMAC = '0000.2222.3333';

export const LEVELS129 = [
  {
    id: 'l236', chapter: 20, title: '開學前一天：園區網路的六張工單', subtitle: '園區網路總驗收：Trunk、DHCP snooping、冒牌 DHCP、STP 與 HSRP 對齊、BPDU Guard、EtherChannel',
    tags: ['STP', 'HSRP', 'EtherChannel', 'DHCP Snooping', 'BPDU Guard', 'Trunk', '故障排除', '工單'],
    brief: '你接手一所學校的網路，明天開學。兩台核心 DSW-1、DSW-2，兩台樓層交換器 ASW-1、ASW-2，DHCP 與校務系統在機房。暑假的廠商做完「優化」就離開了，值班同事把這幾天的抱怨整理成六張工單。每一張的原因都不一樣，修好一張不會順便修好另一張。',
    given: [
      ['設計', 'VLAN 10 的閘道與 STP 根橋在 DSW-1，VLAN 20 在 DSW-2，VLAN 30 在 DSW-1；另一台是備援 · 閘道的虛擬 IP 都是 .1（DSW-1 是 .2，DSW-2 是 .3）'],
      ['接線', 'ASW-1、ASW-2 的 Gi0/9 → DSW-1、Gi0/10 → DSW-2 · 核心之間 Gi1/0/21、Gi1/0/22 是 Port-channel 1 · 上行 Gi1/0/24 → DC-RT'],
      ['機房', `DHCP 伺服器 ${DHCP}（三個 VLAN 的範圍都是 .100 – .199）· 校務系統 10.50.0.10（HTTPS）`],
      ['工單一、二', '① 2 樓會議室的投影機（VLAN 30，10.10.30.20）從哪裡都連不到 · ② 1 樓的電腦（VLAN 10）全部拿不到 IP'],
      ['工單三、四', '③ 2 樓研發的電腦（VLAN 20）拿到 192.168 開頭的位址 · ④ 門禁主機（VLAN 20，10.10.20.30）的流量每次都先繞去 DSW-1'],
      ['工單五、六', '⑤ 上次 DSW-1 維護，1 樓整層斷線（刷卡機 10.10.10.30 也是）· ⑥ 核心之間的兩條線，只有一條在用'],
      ['限制', '不能新增靜態路由；ASW-1 的 DHCP snooping 不能關；ASW-1 Gi0/1、Gi0/2 接使用者的 BPDU Guard 要留著；教室鎖著，拔不到線'],
    ],
    learn: [
      { t: '先分層，再分工單', d: '六張工單不要照順序悶頭做。先在每一台看 show interfaces trunk、show interfaces status err-disabled、show spanning-tree、show standby brief、show etherchannel summary，把「和設計不一樣」的地方列出來，再對回工單。' },
      { t: 'DHCP snooping 的信任埠', d: '打開 snooping 之後，只有信任的埠可以送出 DHCP 伺服器的回應 (OFFER、ACK)。伺服器在核心後面，樓層交換器往核心的每一條上行都要 ip dhcp snooping trust，不然整層都拿不到 IP。反過來，接使用者的埠不信任，插上去的家用路由器就發不了 IP。' },
      { t: 'STP 與 HSRP 要在同一台', d: 'STP 決定第二層走哪條線，HSRP 決定誰是閘道。根橋和閘道不在同一台的話，封包先送到根橋、再經過核心之間的線送到閘道，多走一段。每個 VLAN 各有一棵樹，要一個一個對。' },
      { t: '備援鏈路也會壞', d: '平常被 STP 擋著、或只在備援時才用的線，壞了不會有任何症狀。BPDU Guard 是給接終端設備的埠用的：下在往另一台交換器的上行，一收到 BPDU 就會把埠停用 (err-disabled)。要先拿掉設定，再 shutdown、no shutdown 才會回來。' },
      { t: 'Port-channel 的成員', d: '每一條成員線各自協商 LACP：active 會主動送，passive 只等對方先開口。一條線的兩端都是 passive，就誰也不開口，那一條加不進去，show etherchannel summary 看到的是 (s) 而不是 (P)；另一條照樣在用，所以不會有人發現，只是頻寬少一半、也少了一條備援。至少有一端要是 active。' },
      { t: '修完要回頭驗', d: '每修一張就把其他幾張再看一次；備援的部分用「把 DSW-1 整台關掉」真的測過才算。' },
    ],
    setup() {
      const s = makeState([
        D('isr4331', 'dc', { name: 'DC-RT', pos: [0, -10] }),
        D('sw5', 'ssw', { name: '機房交換器', pos: [7, -11] }),
        D('tower', 'dhcp', { name: 'DHCP 伺服器', pos: [11, -13], ip: DHCP, gw: '10.50.0.1', init(d) { d.dhcpScopes = VL.map(([v]) => ({ start: `10.10.${v}.100`, end: `10.10.${v}.199`, gw: `10.10.${v}.1`, dns: '8.8.8.8' })); } }),
        D('tower', 'erp', { name: '校務系統', pos: [11, -9], ip: '10.50.0.10', gw: '10.50.0.1', services: WEB }),
        D('c9300', 'dsw1', { name: 'DSW-1', pos: [-6, -4] }),
        D('c9300', 'dsw2', { name: 'DSW-2', pos: [6, -4] }),
        D('c2960', 'asw1', { name: 'ASW-1（1 樓）', host: 'ASW-1', pos: [-6, 2] }),
        D('c2960', 'asw2', { name: 'ASW-2（2 樓）', host: 'ASW-2', pos: [6, 2] }),
        D('pc', 'pc10', { name: '1 樓的電腦', pos: [-9, 7], dhcp: true }),
        D('printer', 'cam', { name: '1 樓的刷卡機', pos: [-4, 7], ip: '10.10.10.30', gw: '10.10.10.1' }),
        D('pc', 'pc20', { name: '2 樓研發的電腦', pos: [2, 7], dhcp: true }),
        D('tower', 'door', { name: '門禁主機', pos: [6, 7.5], ip: '10.10.20.30', gw: '10.10.20.1' }),
        D('printer', 'proj', { name: '會議室的投影機', pos: [10, 7], ip: '10.10.30.20', gw: '10.10.30.1' }),
        D('homerouter', 'rogue', { name: '不明的家用路由器', pos: [13.5, 4], locked: true, note: '在鎖著的研究室裡：不能動它的設定，也拔不到線', init(d) { Object.assign(d.ifaces[1].dhcp, { on: true, start: '192.168.50.100', end: '192.168.50.200' }); } }),
      ], [
        ['dc:Gi0/0/0', 'dsw1:Gi1/0/24'], ['dc:Gi0/0/1', 'dsw2:Gi1/0/24'], ['dc:Gi0/0/2', 'ssw:1'], ['ssw:2', 'dhcp:eth0'], ['ssw:3', 'erp:eth0'],
        ['dsw1:Gi1/0/21', 'dsw2:Gi1/0/21'], ['dsw1:Gi1/0/22', 'dsw2:Gi1/0/22'],
        ['dsw1:Gi1/0/1', 'asw1:Gi0/9'], ['dsw2:Gi1/0/1', 'asw1:Gi0/10'], ['dsw1:Gi1/0/2', 'asw2:Gi0/9'], ['dsw2:Gi1/0/2', 'asw2:Gi0/10'],
        ['asw1:Gi0/1', 'pc10:eth0'], ['asw1:Gi0/2', 'cam:eth0'], ['asw2:Gi0/1', 'pc20:eth0'], ['asw2:Gi0/2', 'door:eth0'], ['asw2:Gi0/3', 'proj:eth0'], ['asw2:Gi0/5', 'rogue:lan1'],
      ]);
      recompute(s);
      cfg(s, 'dc', [...ifIp('Gi0/0/0', '10.0.1.1'), ...ifIp('Gi0/0/1', '10.0.2.1'), ...ifIp('Gi0/0/2', '10.50.0.1', '255.255.255.0'),
        'router ospf 1', 'network 10.0.0.0 0.255.255.255 area 0', 'passive-interface Gi0/0/2', 'exit']);
      const vlans = VL.flatMap(([v, n]) => [`vlan ${v}`, `name ${n}`, 'exit']);
      const trunk = (p, list = '10,20,30') => [`interface ${p}`, 'switchport mode trunk', `switchport trunk allowed vlan ${list}`, 'exit'];
      // act：這台是哪幾個 VLAN 的閘道（HSRP 110）；OSPF 的 cost 讓回程走同一台
      const dsw = (id, n, up, act, stp) => cfg(s, id, ['ip routing', ...vlans, ...stp,
        'interface range Gi1/0/21 - 22', 'switchport mode trunk', 'switchport trunk allowed vlan 10,20,30', 'channel-group 1 mode active', 'exit',
        'interface Gi1/0/22', 'channel-group 1 mode passive', 'exit',                                                                              // 工單六：第二條兩端都是 passive
        ...trunk('Gi1/0/1'), ...trunk('Gi1/0/2', '10,20'),                                                                                       // 工單一：往 ASW-2 的 trunk 沒有 VLAN 30
        'interface Gi1/0/24', 'no switchport', `ip address ${up} 255.255.255.252`, 'exit',
        ...VL.flatMap(([v]) => [`interface Vlan${v}`, `ip address 10.10.${v}.${n} 255.255.255.0`, `ip helper-address ${DHCP}`, `ip ospf cost ${act.includes(v) ? 10 : 100}`, `standby ${v} ip 10.10.${v}.1`, `standby ${v} priority ${act.includes(v) ? 110 : 100}`, `standby ${v} preempt`, 'exit']),
        'router ospf 1', 'network 10.0.0.0 0.255.255.255 area 0', ...VL.map(([v]) => `passive-interface Vlan${v}`), 'exit']);
      dsw('dsw1', 2, '10.0.1.2', [10, 30], ['spanning-tree vlan 10,20,30 priority 4096']);                    // 工單四：VLAN 20 的根橋也在 DSW-1
      dsw('dsw2', 3, '10.0.2.2', [20], ['spanning-tree vlan 10,20,30 priority 8192']);
      const acc = (p, v, more = []) => [`interface ${p}`, 'switchport mode access', `switchport access vlan ${v}`, ...more, 'exit'];
      const G = ['spanning-tree portfast', 'spanning-tree bpduguard enable'];
      cfg(s, 'asw1', [...vlans, 'ip dhcp snooping', 'ip dhcp snooping vlan 10,20,30',                         // 工單二：上行沒有 trust
        ...trunk('Gi0/9'), ...trunk('Gi0/10'), ...acc('Gi0/1', 10, G), ...acc('Gi0/2', 10, G),
        'interface Gi0/10', 'spanning-tree bpduguard enable', 'exit']);                                       // 工單五：BPDU Guard 下在上行
      cfg(s, 'asw2', [...vlans, ...trunk('Gi0/9'), ...trunk('Gi0/10'), ...acc('Gi0/1', 20), ...acc('Gi0/2', 20), ...acc('Gi0/3', 30), ...acc('Gi0/5', 20)]); // 工單三：沒有 DHCP snooping
      return fresh(s);
    },
    objectives: [
      { type: 'ping', from: 'erp', ip: '10.10.30.20', label: '工單一：校務系統連得到會議室的投影機（VLAN 30）' },
      { type: 'dhcp', dev: 'pc10', subnet: '10.10.10.0/24', server: 'dhcp', range: ['10.10.10.100', '10.10.10.199'], label: '工單二：1 樓的電腦從 DHCP 伺服器拿到 10.10.10.100 – .199' },
      { type: 'dhcp', dev: 'pc20', subnet: '10.10.20.0/24', server: 'dhcp', range: ['10.10.20.100', '10.10.20.199'], label: '工單三：2 樓研發的電腦從 DHCP 伺服器拿到 10.10.20.100 – .199' },
      { type: 'tcp', from: 'door', to: 'erp', port: 443, avoid: 'dsw1', label: '工單四：門禁主機（VLAN 20）直接從 DSW-2 出去，不繞經 DSW-1' },
      { type: 'failover', down: ['dsw1'], label: '工單五：DSW-1 整台維護，1 樓的刷卡機照樣連得到校務系統', test: { type: 'tcp', from: 'cam', to: 'erp', port: 443 } },
      {
        type: 'check', label: '工單六：核心之間的 Port-channel 1 兩條成員都在用',
        test(s) {
          for (const id of ['dsw1', 'dsw2']) {
            const lag = Object.values(dev(s, id).rt.lag || {}), bad = lag.find((l) => l.state !== 'bundled');
            if (bad) return `${dev(s, id).name} 的 Port-channel 有成員沒有加進去：${bad.why || bad.state}（show etherchannel summary）`;
            if (lag.length !== 2) return `${dev(s, id).name} 的 Port-channel 1 沒有 2 條成員`;
          }
          return true;
        },
      },
      {
        type: 'check', label: '限制：沒有靜態路由；兩台樓層交換器都有 DHCP snooping，接使用者的埠都不是信任埠；使用者埠的 BPDU Guard 還在',
        test(s) {
          for (const id of ['dc', 'dsw1', 'dsw2']) if (statics(s, id)) return `${dev(s, id).name} 多了靜態路由`;
          for (const [id, v, ps] of [['asw1', 10, ['Gi0/1', 'Gi0/2']], ['asw2', 20, ['Gi0/1', 'Gi0/2', 'Gi0/5']]]) {
            const d = dev(s, id);
            if (!dhcpSnoopOn(d, v)) return `${d.name} 的 VLAN ${v} 沒有 DHCP snooping：下一個人再插一台家用路由器，同樣的事會再發生`;
            const t = ps.find((p) => d.sw.ports[p].trust);
            if (t) return `${d.name} 的 ${t} 是接使用者的埠，不能設成 DHCP snooping 的信任埠`;
          }
          const g = ['Gi0/1', 'Gi0/2'].find((p) => !dev(s, 'asw1').sw.ports[p].bpduguard);
          return !g || `ASW-1 的 ${g} 接使用者，BPDU Guard 要留著`;
        },
      },
    ],
    hints: [
      '工單一。ASW-2 有 VLAN 30，Gi0/3 也對；看兩台核心的 show interfaces trunk：Gi1/0/2 允許的 VLAN 只有 10,20。兩台都要：interface Gi1/0/2 → switchport trunk allowed vlan add 30。',
      '工單二。ASW-1：show ip dhcp snooping，沒有任何信任的介面，伺服器的回應在上行就被丟掉。interface range Gi0/9 - 10 → ip dhcp snooping trust（兩條上行都要）。',
      '工單三。2 樓的電腦拿到的是那台家用路由器發的 IP。ASW-2：ip dhcp snooping、ip dhcp snooping vlan 10,20,30，兩條上行 ip dhcp snooping trust。電腦要重新取得 IP（dhclient，或按「套用」）。',
      '工單四。show standby brief：VLAN 20 的 Active 是 DSW-2；show spanning-tree vlan 20：根橋是 DSW-1。DSW-2：spanning-tree vlan 20 priority 4096，DSW-1：spanning-tree vlan 20 priority 8192（VLAN 10、30 不要動）。',
      '工單五。ASW-1：show interfaces status err-disabled，Gi0/10（往 DSW-2）被 bpduguard 停用了。interface Gi0/10 → no spanning-tree bpduguard enable → shutdown → no shutdown。',
      '工單六。show etherchannel summary：Gi1/0/22 是 (s)。兩台的 show running-config interface Gi1/0/22 都是 channel-group 1 mode passive，誰也不先開口。其中一台：interface Gi1/0/22 → channel-group 1 mode active。',
    ],
    solve(s) {
      for (const id of ['dsw1', 'dsw2']) cfg(s, id, ['interface Gi1/0/2', 'switchport trunk allowed vlan add 30', 'exit', `spanning-tree vlan 20 priority ${id === 'dsw1' ? 8192 : 4096}`]);
      cfg(s, 'dsw2', ['interface Gi1/0/22', 'channel-group 1 mode active', 'exit']);
      cfg(s, 'asw1', ['interface range Gi0/9 - 10', 'ip dhcp snooping trust', 'exit', 'interface Gi0/10', 'no spanning-tree bpduguard enable', 'shutdown', 'no shutdown', 'exit']);
      cfg(s, 'asw2', ['ip dhcp snooping', 'ip dhcp snooping vlan 10,20,30', 'interface range Gi0/9 - 10', 'ip dhcp snooping trust', 'exit']);
      settle(s);
    },
    recap: ['先把每一台「和設計不一樣」的地方列出來，再對回工單：Trunk 允許的 VLAN、snooping 的信任埠、根橋與閘道、停用的埠、Port-channel 的成員。', '平常用不到的那條線壞了不會有症狀：備援一定要真的把主線關掉測過。'],
  },
  {
    id: 'l237', kbAdd: ['hardening'], chapter: 20, title: '資安健檢報告：六個項目', subtitle: '資安總驗收：IPsec 的網段、VIP 開了什麼埠、WAN 的管理介面、DMZ 到內網、VPN 的 AD 群組、紀錄送去哪裡',
    tags: ['FortiGate', 'IPsec', 'VIP', 'DMZ', 'SSL-VPN', 'LDAP', 'Syslog', '最小權限', '工單'],
    brief: '外部的資安公司做完健檢，交回一份六個項目的報告；同一天，分公司的 VPN 也斷了。你是唯一的網管。每一項的原因都在防火牆的設定裡，彼此沒有關係。修的時候要守住一件事：該通的不能斷，不該通的一個都不能留。',
    given: [
      ['總公司', `HQ-FW：wan1 ${PUB}、dmz 172.16.1.1、internal 10.1.0.1 · 內網 10.1.0.0/24：AD 10.1.0.5、SIEM ${SIEM}、ERP 10.1.0.10、管理者 PC 10.1.0.50`],
      ['DMZ', `官網 172.16.1.10，對外是 VIP ${WEBPUB}`],
      ['分公司', `Branch-FW 198.51.100.34 · 內網 10.2.0.0/24 · IPsec：PSK ${PSK}，AES256 / SHA256 / DH 14，PFS 關閉`],
      ['項目一、二', '① 分公司連不到 ERP，通道沒有起來 · ② 官網的 SSH 在網際網路上連得到。對外只該有 HTTPS'],
      ['項目三、四', `③ 防火牆的管理網頁和 SSH 在網際網路上打得開（${PUB}）· ④ 官網主機可以連到內網的任何機器。它只需要呼叫 ERP 的 HTTPS`],
      ['項目五、六', `⑤ 不在 VPN-Users 群組的業務 Bob 也連得上 SSL-VPN（群組的 DN：${VPNG}）· ⑥ SIEM（${SIEM}）上完全沒有防火牆的紀錄`],
      ['不能弄壞', '官網對外的 HTTPS、Amy 在家用 VPN 連 ERP、管理者 PC 用 SSH 維護官網、從內網管理防火牆、大家上網'],
    ],
    learn: [
      { t: '通道沒起來，先比兩端', d: 'IPsec 的第一階段比 PSK 與加密提案，第二階段比兩端的網段：我的本地要等於對方的遠端，連遮罩都要一樣。diagnose vpn ike gateway list 看第一階段，diagnose vpn tunnel list 看第二階段的網段。' },
      { t: 'VIP 不等於只開一個埠', d: '沒有設 port forwarding 的 VIP 是整個 IP 一對一對應，開了哪些埠由政策的 service 決定。政策寫 ALL，伺服器上有什麼服務就全部露出去。' },
      { t: '管理介面', d: '介面的 allowaccess 決定可以從那一面用什麼方式管理防火牆。網際網路那一面不該有 https、ssh：防火牆自己的登入頁面是最常被掃描、也最常出漏洞的地方。' },
      { t: 'DMZ 的意思', d: '會被外面連進來的主機放在 DMZ，就是假設它有一天會被攻破。那個時候，它能連到哪裡，攻擊者就能連到哪裡。DMZ 往內網的政策要寫到「哪一台、哪一個服務」。' },
      { t: '群組要指對', d: 'SSL-VPN 用 AD 驗證時，config match 的 group-name 決定哪個群組的人可以用。寫成 Domain Users，就是公司的每一個人。' },
      { t: '沒有紀錄就沒有下一次', d: '出事之後要查，靠的是事前就在送的紀錄。SIEM 上「沒有東西」不代表沒事，要先確認設備真的有在送、而且送到對的地方。' },
    ],
    setup() {
      const inet = D('internet', 'inet', { name: '網際網路', pos: [0, -10], ports: lineList(3) });
      setLine(inet, 'line1', { type: 'static', gw: '203.0.113.17', mask: '255.255.255.248', assign: PUB });
      setLine(inet, 'line2', { type: 'static', gw: '198.51.100.33', mask: '255.255.255.252', assign: '198.51.100.34' });
      setLine(inet, 'line3', { type: 'dhcp', gw: '192.0.2.1', assign: '192.0.2.120' });
      const fw = (id, name, pos, init) => D('fg60f', id, { name, pos, init(d) { const g = (x) => d.ifaces.find((i) => i.id === x); init(d, g); } });
      const vpnOn = (user, pass) => (d) => { d.vpnClient = { on: true, server: PUB, user, pass }; };
      const vpn = (o) => ({ psk: PSK, enc: 'aes256', hash: 'sha256', dh: '14', ...o });
      const SSH = { proto: 'tcp', port: 22, name: 'SSH' };
      const s = makeState([
        inet,
        fw('hq', 'HQ-FW', [-5, -5], (d, g) => {
          Object.assign(g('wan1'), { ip: PUB, mask: '255.255.255.248', gateway: '203.0.113.17' });
          Object.assign(g('dmz'), { ip: '172.16.1.1', mask: '255.255.255.0' });
          Object.assign(g('internal'), { ip: '10.1.0.1', mask: '255.255.255.0' });
          d.vpns.push(vpn({ name: 'Branch', peer: '198.51.100.34', local: '10.1.0.0/24', remote: '10.2.0.0/24' }));
          d.policies.push(allow('內網上網', 'internal', 'wan1', { nat: true }), allow('內網到 DMZ', 'internal', 'dmz'), allow('往分公司', 'internal', 'vpn:Branch'), allow('分公司進來', 'vpn:Branch', 'internal'), allow('VPN 到 ERP', 'vpn:remote', 'internal', { dst: '10.1.0.10', service: 'HTTPS' }),
            allow('DMZ 到內網', 'dmz', 'internal'));                                                            // 項目四
          Object.assign(d.vpnServer, { on: true, start: '10.99.0.10', end: '10.99.0.50', subnets: '10.1.0.0/24', users: [] });
        }),
        fw('br', 'Branch-FW', [8, -5], (d, g) => {
          Object.assign(g('wan1'), { ip: '198.51.100.34', mask: '255.255.255.252', gateway: '198.51.100.33' });
          Object.assign(g('internal'), { ip: '10.2.0.1', mask: '255.255.255.0' });
          d.vpns.push(vpn({ name: 'HQ', peer: PUB, local: '10.2.0.0/16', remote: '10.1.0.0/24' }));              // 項目一：第二階段的網段寫成 /16
          d.policies.push(allow('上網', 'internal', 'wan1', { nat: true }), allow('往總公司', 'internal', 'vpn:HQ'), allow('總公司進來', 'vpn:HQ', 'internal'));
        }),
        D('sw8', 'sw', { name: 'HQ-Switch', pos: [-8, 0] }),
        D('tower', 'dc', {
          name: 'AD 網域控制站', pos: [-13, 4], ip: '10.1.0.5', gw: '10.1.0.1', services: [{ proto: 'tcp', port: 389, name: 'LDAP' }, { proto: 'tcp', port: 636, name: 'LDAPS' }],
          init(d) {
            d.ad = { domain: 'corp.local', base: 'DC=corp,DC=local', ldaps: true, users: [
              { user: SVC, name: 'FortiGate LDAP', pass: SVCPW, groups: ['Service Accounts'] },
              { user: 'amy', name: 'Amy Lin', pass: 'Amy#AD2026', groups: ['Domain Users', 'VPN-Users'] },
              { user: 'bob', name: 'Bob Wang', pass: 'Bob#AD2026', groups: ['Domain Users', 'Sales'] },
            ] };
          },
        }),
        D('tower', 'siem', { name: 'SIEM', pos: [-10, 5.5], ip: SIEM, gw: '10.1.0.1', services: [{ proto: 'udp', port: 514, name: 'Syslog' }] }),
        D('tower', 'erp', { name: 'ERP', pos: [-7, 5.5], ip: '10.1.0.10', gw: '10.1.0.1', services: [...WEB, SSH] }),
        D('pc', 'adm', { name: '管理者 PC', pos: [-4, 4], ip: '10.1.0.50', gw: '10.1.0.1', dns: '8.8.8.8' }),
        D('tower', 'web', { name: '官網（DMZ）', pos: [0, -1], ip: '172.16.1.10', gw: '172.16.1.1', services: [...WEB, SSH] }),
        D('pc', 'brpc', { name: '分公司 PC', pos: [8, 2], ip: '10.2.0.50', gw: '10.2.0.1', dns: '8.8.8.8' }),
        D('homerouter', 'home', { name: '家用路由器', pos: [14, -6], init(d) { Object.assign(d.ifaces[1].dhcp, { on: true, start: '192.168.50.100', end: '192.168.50.200' }); } }),
        D('laptop', 'amy', { name: 'Amy 的筆電', pos: [12, 0], dhcp: true, init: vpnOn('amy', 'Amy#AD2026') }),
        D('laptop', 'bob', { name: 'Bob 的筆電', pos: [16, 0], dhcp: true, init: vpnOn('bob', 'Bob#AD2026') }),
      ], [['inet:line1', 'hq:wan1'], ['inet:line2', 'br:wan1'], ['inet:line3', 'home:wan'], ['hq:1', 'sw:1'], ['dc:eth0', 'sw:2'], ['siem:eth0', 'sw:3'], ['erp:eth0', 'sw:4'], ['adm:eth0', 'sw:5'], ['hq:dmz', 'web:eth0'], ['br:1', 'brpc:eth0'], ['home:lan1', 'amy:eth0'], ['home:lan2', 'bob:eth0']]);
      recompute(s);
      forti(s, 'hq', ['config system interface', 'edit "wan1"', 'set allowaccess ping https ssh', 'next', 'edit "internal"', 'set allowaccess ping https ssh', 'next', 'end',        // 項目三
        'config firewall vip', 'edit "VIP-WEB"', `set extip ${WEBPUB}`, 'set mappedip "172.16.1.10"', 'set extintf "wan1"', 'next', 'end',
        'config firewall policy', 'edit 0', 'set name "官網對外"', 'set srcintf "wan1"', 'set dstintf "dmz"', 'set srcaddr "all"', 'set dstaddr "VIP-WEB"', 'set action accept', 'set schedule "always"', 'set service "ALL"', 'next', 'end', // 項目二
        'config user ldap', 'edit "AD"', 'set server "10.1.0.5"', 'set cnid "sAMAccountName"', 'set dn "DC=corp,DC=local"', 'set type regular', `set username "${SVC}@corp.local"`, `set password ${SVCPW}`, 'next', 'end',
        'config user group', 'edit "vpn-users"', 'set member "AD"', 'config match', 'edit 1', 'set server-name "AD"', 'set group-name "CN=Domain Users,OU=Groups,DC=corp,DC=local"', 'next', 'end', 'next', 'end',   // 項目五
        'config log syslogd setting', 'set status enable', 'set server "10.1.0.60"', 'end']);                                                                                         // 項目六
      return fresh(s);
    },
    objectives: [
      { type: 'tcp', from: 'brpc', to: 'erp', port: 443, label: '項目一：分公司經由 VPN 打得開 ERP' },
      { type: 'check', label: '項目二：官網從網際網路只開得了 HTTPS，SSH 與 HTTP 都連不到', test: (s) => only(s, 'inet', WEBPUB, [443], [22, 80], '官網') },
      { type: 'check', label: '項目三：從網際網路連不到 HQ-FW 的管理網頁與 SSH，從內網照樣可以', test: (s) => { const a = only(s, 'inet', PUB, [], [443, 80, 22, 23], 'HQ-FW'); return a === true ? only(s, 'adm', '10.1.0.1', [443], [], 'HQ-FW 的管理網頁') : a; } },
      { type: 'check', label: '項目四：官網主機在內網只連得到 ERP 的 HTTPS', test: (s) => { for (const [n, ip, ports] of [['AD', '10.1.0.5', [389, 636]], ['ERP', '10.1.0.10', [22, 80]]]) { const a = only(s, 'web', ip, [], ports, n); if (a !== true) return a; } const p = probe(s, 'web', '10.1.0.50', 0); return p.ok ? '官網主機還 ping 得到管理者 PC：政策要限定到 ERP 這一台' : only(s, 'web', '10.1.0.10', [443], [], 'ERP'); } },
      {
        type: 'check', label: '項目五：Bob 登入不了 SSL-VPN；Amy 照樣用 VPN 打得開 ERP',
        test(s) {
          if (vpnLogin(s, dev(s, 'hq'), 'bob', 'Bob#AD2026').ok) return 'Bob 還登入得了 SSL-VPN：群組的 match 對應到了整個公司的群組';
          const a = vpnLogin(s, dev(s, 'hq'), 'amy', 'Amy#AD2026');
          return a.ok ? only(s, 'amy', '10.1.0.10', [443], [], 'ERP') : `Amy 也登入不了：${a.why}`;
        },
      },
      { type: 'check', label: '項目六：HQ-FW 的紀錄送得到 SIEM', test: (s) => { const v = dev(s, 'hq').mgmt.syslog; if (v !== SIEM) return v ? `HQ-FW 把紀錄送去 ${v}，SIEM 是 ${SIEM}` : 'HQ-FW 沒有開 syslog'; const r = probe(s, 'hq', SIEM, 514, 'udp'); return r.ok || r.reason; } },
      { type: 'check', label: '沒有弄壞：管理者可以 SSH 維護官網，總公司與分公司照常上網', test: (s) => { const a = only(s, 'adm', '172.16.1.10', [22], [], '官網'); if (a !== true) return a; for (const id of ['adm', 'brpc']) { const r = probe(s, id, '8.8.8.8', 0); if (!r.ok) return `${dev(s, id).name} 上不了網：${r.reason}`; } return true; } },
    ],
    hints: [
      '項目一。Branch-FW：diagnose vpn tunnel list，第二階段的本地網段是 10.2.0.0/16，HQ-FW 那邊的遠端是 10.2.0.0/24。config vpn ipsec phase2-interface → edit 那一條 → set src-subnet 10.2.0.0 255.255.255.0（或在 VPN 分頁改本地網段）。',
      '項目二。HQ-FW 的政策「官網對外」服務是 ALL，改成 HTTPS：config firewall policy → edit <編號> → set service "HTTPS"。VIP 不用動。',
      '項目三。config system interface → edit wan1 → set allowaccess ping（或 unset allowaccess）。internal 的不要動。',
      '項目四。政策「DMZ 到內網」：set dstaddr 只留 ERP 的 10.1.0.10、set service "HTTPS"。目的地可以先建位址物件：config firewall address → edit "ERP" → set subnet 10.1.0.10 255.255.255.255。',
      `項目五。config user group → edit "vpn-users" → config match → edit 1 → set group-name "${VPNG}"。`,
      `項目六。get log syslogd setting（或 show log syslogd setting）：server 是 10.1.0.60。config log syslogd setting → set server "${SIEM}"。`,
    ],
    solve(s) {
      const hq = dev(s, 'hq'), id = (n) => hq.policies.findIndex((p) => p.name === n);
      dev(s, 'br').vpns[0].local = '10.2.0.0/24';
      hq.policies[id('官網對外')].service = 'HTTPS';
      Object.assign(hq.policies[id('DMZ 到內網')], { dst: '10.1.0.10', service: 'HTTPS' });
      forti(s, 'hq', ['config system interface', 'edit "wan1"', 'set allowaccess ping', 'next', 'end',
        'config user group', 'edit "vpn-users"', 'config match', 'edit 1', `set group-name "${VPNG}"`, 'next', 'end', 'next', 'end',
        'config log syslogd setting', `set server "${SIEM}"`, 'end']);
      recompute(s);
    },
    recap: ['該通的寫清楚，其他的都不要通：VIP 的政策寫到服務，DMZ 往內網的政策寫到哪一台、哪一個服務。', '管理介面不放在網際網路那一面；VPN 的群組指到真正需要的那一群人；紀錄要確認真的送到了。'],
  },
  {
    id: 'l238', kbDrop: ['pki'], chapter: 20, title: '新機房上線前的驗收：六張工單', subtitle: '資料中心總驗收：VXLAN EVPN 的 VNI、fabric 的 MTU、Spine 的備援、anycast gateway、ECMP、SAN 的第二條路',
    tags: ['VXLAN', 'EVPN', 'BGP', 'ECMP', 'MTU', 'anycast gateway', 'Fibre Channel', 'Nexus', 'MDS', '工單'],
    brief: '新機房下星期上線：兩台 Spine、三台 Leaf 的 VXLAN EVPN fabric，加上兩個獨立的 SAN fabric。整合商說「都測過了」，驗收那天你帶著一份測試清單，六項沒有過。上線前要全部修好，而且任何一台 Spine 停機都不能影響服務。',
    given: [
      ['underlay', 'eBGP：Spine 是 AS 65000，Leaf-1 / 2 / 3 是 65101 / 65102 / 65103 · loopback0：Spine 10.255.0.1、10.255.0.2，Leaf 10.255.1.1 – 10.255.1.3 · 每台 Leaf 的 maximum-paths 是 4，fabric 的線全部 mtu 9216'],
      ['overlay', 'VLAN 10（WEB）↔ VNI 10010，閘道 10.10.0.1 · VLAN 20（DB）↔ VNI 10020，閘道 10.20.0.1 · route-target 65000:<VNI> · 每台 Leaf 都是兩個網段的 anycast gateway，虛擬 MAC 0000.2222.3333'],
      ['主機', 'App-1（Leaf-1）10.10.0.11 · DB-1（Leaf-2）10.20.0.11 · ORA-01（Leaf-3）10.20.0.12 · Web-2（Leaf-3）10.10.0.12'],
      ['SAN', 'ORA-01 的 HBA 0 → MDS-A（VSAN 10）、HBA 1 → MDS-B（VSAN 20）· 陣列 0g → MDS-A、0h → MDS-B · 兩邊的 default-zone 都是 deny'],
      ['工單一、二、三', '① Web-2 連不到同一個 VLAN 的 App-1 · ② DB-1 備份到 ORA-01，小檔案沒問題，大檔案一傳就卡住 · ③ Spine-1 停機測試時，機櫃之間全斷，可是 Spine-2 是好的'],
      ['工單四、五、六', '④ DB-1 完全 ping 不到 App-1 · ⑤ Leaf-1 往別的機櫃只用一台 Spine，另一條上行沒有流量 · ⑥ ORA-01 的 multipath -ll 只有 Fabric A 的路徑'],
    ],
    learn: [
      { t: '一層一層往上', d: '由下往上：線與 MTU → underlay 的 BGP（loopback 互相到得了、有幾條路）→ overlay 的 EVPN 鄰居與路由 → VNI 與 VLAN 的對應 → 閘道。SAN 是另一張網路，分開查。' },
      { t: '同一個 VLAN 不通', d: '主機在同一個 VLAN、卻只有某個機櫃不通：看那台 Leaf 的 VLAN 對應到哪個 VNI（show vlan id 10 vn-segment、show nve vni）。號碼打錯不會有錯誤訊息，因為 VNI 本來就可以隨便取。' },
      { t: '小封包通、大封包不通', d: 'VXLAN 多包 50 位元組。fabric 只要有一條線還是 MTU 1500，裝滿的封包就會不見，ping 和登入卻都正常。用 ping -M do -s 1472 測。' },
      { t: 'Spine 在 EVPN 裡做什麼', d: 'Spine 不是 VTEP，沒有任何 VNI。預設它會把「沒有人要匯入」的 EVPN 路由丟掉，要 retain route-target all 才會留下來轉給其他 Leaf。少了這行，鄰居照樣是 Established，但什麼都轉不出去；另一台 Spine 正常的時候看不出來。' },
      { t: '每台 Leaf 都要有每個網段的閘道', d: '這種設計（在進來的那台 Leaf 換網段）要求每台 Leaf 都有每一個 Vlan 介面，就算底下沒有那個網段的主機。少一個，那台 Leaf 底下的主機就到不了那個網段。' },
      { t: 'SAN 的 zone 寫的是 pWWN', d: '兩張 HBA 各有一個 pWWN。從 Fabric A 複製設定到 Fabric B 時，最容易忘了把成員換成 HBA 1 的 pWWN：設定看起來一模一樣、也生效了，主機就是看不到磁碟。對照 show flogi database 的 pWWN。' },
    ],
    setup() {
      const srv = (id, name, ip, pos, model = 'rack1u', more = {}) => D(model, id, { name, host: name.toLowerCase(), pos, ip, gw: ip.replace(/\d+$/, '1'), ...more });
      const s = makeState([
        D('n9332', 's1', { name: 'Spine-1', pos: [-5, -9] }), D('n9332', 's2', { name: 'Spine-2', pos: [5, -9] }),
        D('n93180', 'l1', { name: 'Leaf-1', pos: [-11, -2] }), D('n93180', 'l2', { name: 'Leaf-2', pos: [0, -2] }), D('n93180', 'l3', { name: 'Leaf-3', pos: [11, -2] }),
        srv('app1', 'App-1', '10.10.0.11', [-11, 5], 'rack1u', { services: WEB }), srv('db1', 'DB-1', '10.20.0.11', [0, 5]),
        srv('ora', 'ORA-01', '10.20.0.12', [8.5, 5], 'fcsrv', { services: [{ proto: 'tcp', port: 1521, name: 'oracle' }] }), srv('web2', 'Web-2', '10.10.0.12', [14, 5], 'rack1u', { services: WEB }),
        D('mds9148t', 'ma', { name: 'MDS-A', host: 'MDS-A', pos: [5, 10] }), D('mds9148t', 'mb', { name: 'MDS-B', host: 'MDS-B', pos: [12, 10] }),
        D('fcarray', 'st', { name: 'AFF A400', pos: [8.5, 15], init(d) { d.luns = [{ id: 0, name: 'ORADATA', gb: 2048, igroup: [] }]; } }),
      ], [
        ...[1, 2, 3].flatMap((n) => [[`s1:Eth1/${n}`, `l${n}:Eth1/49`], [`s2:Eth1/${n}`, `l${n}:Eth1/50`]]),
        ['l1:Eth1/1', 'app1:eth0'], ['l2:Eth1/1', 'db1:eth0'], ['l3:Eth1/1', 'ora:eth0'], ['l3:Eth1/2', 'web2:eth0'],
        ['ora:hba0', 'ma:fc1/1'], ['ora:hba1', 'mb:fc1/1'], ['st:0g', 'ma:fc1/5'], ['st:0h', 'mb:fc1/5'],
      ]);
      recompute(s);
      const up = (port, ip, mtu = 9216) => [`interface ${port}`, 'no switchport', ...(mtu ? [`mtu ${mtu}`] : []), `ip address ${ip}`, 'no shutdown', 'exit'];
      const nbr = (ip, as) => [`neighbor ${ip}`, `remote-as ${as}`, 'address-family ipv4 unicast', 'exit', 'exit'];
      const ov = (ip, as, spine) => [`neighbor ${ip}`, `remote-as ${as}`, 'update-source loopback0', 'ebgp-multihop 3', 'address-family l2vpn evpn', 'send-community extended', ...(spine ? ['route-map NH-UNCHANGED out'] : []), 'exit', 'exit'];
      const access = { 1: [['1/1', 10]], 2: [['1/1', 20]], 3: [['1/1', 20], ['1/2', 10]] };
      for (const n of [1, 2, 3]) {
        const mtu = n === 2 ? 0 : 9216; // 工單二：Leaf-2 的兩條上行還是 1500
        nx(s, 'l' + n, ['nv overlay evpn', 'feature bgp', 'feature interface-vlan', 'feature vn-segment-vlan-based', 'feature nv overlay',
          ...VN.flatMap(([vl, vni, name]) => [`vlan ${vl}`, `name ${name}`, `vn-segment ${n === 3 && vl === 10 ? 10100 : vni}`, 'exit']), // 工單一：Leaf-3 的 VLAN 10 對應到 10100
          ...access[n].flatMap(([p, vl]) => [`interface ethernet ${p}`, `switchport access vlan ${vl}`, 'spanning-tree port type edge', 'exit']),
          'interface loopback0', `ip address 10.255.1.${n}/32`, 'exit',
          ...up('Ethernet1/49', `10.0.1.${n * 2 - 1}/31`, mtu), ...up('Ethernet1/50', `10.0.2.${n * 2 - 1}/31`, mtu),
          `router bgp ${65100 + n}`, `router-id 10.255.1.${n}`, 'address-family ipv4 unicast', `network 10.255.1.${n}/32`, ...(n === 1 ? [] : ['maximum-paths 4']), 'exit', // 工單五
          ...nbr(`10.0.1.${n * 2 - 2}`, 65000), ...nbr(`10.0.2.${n * 2 - 2}`, 65000), ...ov('10.255.0.1', 65000), ...ov('10.255.0.2', 65000), 'exit',
          'interface nve1', 'no shutdown', 'host-reachability protocol bgp', 'source-interface loopback0', ...VN.flatMap(([, vni]) => [`member vni ${vni}`, 'ingress-replication protocol bgp', 'exit']), 'exit',
          'evpn', ...VN.flatMap(([, vni]) => [`vni ${vni} l2`, 'rd auto', `route-target import 65000:${vni}`, `route-target export 65000:${vni}`, 'exit']), 'exit',
          `fabric forwarding anycast-gateway-mac ${GWMAC}`,
          ...VN.filter(([vl]) => !(n === 2 && vl === 10)).flatMap(([vl]) => [`interface vlan ${vl}`, 'no shutdown', `ip address 10.${vl}.0.1/24`, 'fabric forwarding mode anycast-gateway', 'exit'])]); // 工單四：Leaf-2 沒有 Vlan10
      }
      for (const k of [1, 2]) {
        nx(s, 's' + k, ['nv overlay evpn', 'feature bgp', ...[1, 2, 3].flatMap((n) => up(`Ethernet1/${n}`, `10.0.${k}.${n * 2 - 2}/31`)),
          'interface loopback0', `ip address 10.255.0.${k}/32`, 'exit', 'route-map NH-UNCHANGED permit 10', 'set ip next-hop unchanged', 'exit',
          'router bgp 65000', `router-id 10.255.0.${k}`, 'address-family ipv4 unicast', `network 10.255.0.${k}/32`, 'exit',
          ...(k === 1 ? ['address-family l2vpn evpn', 'retain route-target all', 'exit'] : []),                                                   // 工單三：Spine-2 沒有 retain
          ...[1, 2, 3].flatMap((n) => [...nbr(`10.0.${k}.${n * 2 - 1}`, 65100 + n), ...ov(`10.255.1.${n}`, 65100 + n, true)])]);
      }
      const W = (d, p) => pwwnOf(s.devices[d], p);
      s.devices.st.luns[0].igroup = [W('ora', 'hba0'), W('ora', 'hba1')];
      const fab = (id, v, t, n) => typeMds(s, id, ['vsan database', `vsan ${v} name FABRIC-${n}`, `vsan ${v} interface fc1/1`, `vsan ${v} interface fc1/5`, 'exit', 'interface fc1/1', 'no shutdown', 'exit', 'interface fc1/5', 'no shutdown', 'exit',
        `zone name ORA01_${n} vsan ${v}`, `member pwwn ${W('ora', 'hba0')}`, `member pwwn ${W('st', t)}`, 'exit', // 工單六：MDS-B 的 zone 寫的也是 HBA 0
        `zoneset name ZS_${n} vsan ${v}`, `member ORA01_${n}`, 'exit', `zoneset activate name ZS_${n} vsan ${v}`]);
      fab('ma', 10, '0g', 'A'); fab('mb', 20, '0h', 'B');
      return fresh(s);
    },
    objectives: [
      { type: 'tcp', from: 'web2', to: 'app1', port: 443, label: '工單一：Web-2（Leaf-3）連得到同一個 VLAN 的 App-1（Leaf-1）' },
      { type: 'ping', from: 'db1', ip: '10.20.0.12', size: 1472, df: true, label: '工單二：裝滿的封包也過得去：DB-1 送 1500 位元組給 ORA-01（ping -M do -s 1472 10.20.0.12）' },
      { type: 'failover', down: ['s1'], label: '工單三：Spine-1 停機，DB-1 照樣 ping 得到 ORA-01', test: { type: 'ping', from: 'db1', ip: '10.20.0.12' } },
      { type: 'ping', from: 'db1', ip: '10.10.0.11', label: '工單四：DB-1（VLAN 20）ping 得到 App-1（VLAN 10）' },
      {
        type: 'check', label: '工單五：每台 Leaf 往另外兩台 Leaf 都用兩台 Spine（各兩條 BGP 路由）',
        test(s) {
          for (const n of [1, 2, 3]) for (const m of [1, 2, 3]) {
            if (n === m) continue;
            const k = ((dev(s, 'l' + n).rt || {}).routes || []).filter((r) => !r.bad && r.type === 'B' && r.net === parseIp(`10.255.1.${m}`) && r.bits === 32).length;
            if (k < 2) return `Leaf-${n} 往 Leaf-${m}（10.255.1.${m}/32）只有 ${k} 條路（show ip route 10.255.1.${m}）`;
          }
          return true;
        },
      },
      {
        type: 'check', label: '工單六：ORA-01 在 Fabric A 與 Fabric B 都有路徑，而且兩邊的 default-zone 都還是 deny',
        test(s) {
          for (const id of ['ma', 'mb']) if (Object.values(dev(s, id).fc.zoning || {}).some((z) => z.permit)) return `${dev(s, id).name} 的 default-zone 變成 permit 了：那是把整個 VSAN 打開，不是把 zone 寫對`;
          const p = ((s.rt.fc || {}).paths || {}).ora || [];
          for (const [h, f] of [['hba0', 'Fabric A'], ['hba1', 'Fabric B']]) if (!p.some((x) => x.hba === h)) return `ORA-01 在 ${f} 沒有路徑（ORA-01 的終端機 multipath -ll）`;
          return true;
        },
      },
      {
        type: 'check', label: '規範：三台 Leaf 的兩個 VNI 互相都看得到（用 BGP 找對端），都是 anycast gateway，fabric 的線都是 mtu 9216，沒有靜態路由',
        test(s) {
          for (const id of ['l1', 'l2', 'l3']) {
            const d = dev(s, id), n = d.rt.nve;
            if (statics(s, id)) return `${d.name} 多了靜態路由`;
            if (!n || !n.up) return `${d.name} 的 nve1 沒有起來`;
            for (const [vl, vni] of VN) {
              const e = n.vnis.find((x) => x.vni === vni), i = d.ifaces.find((x) => x.bind.t === 'svi' && x.bind.vlan === vl);
              if (!e || !e.up) return `${d.name} 的 VNI ${vni} 沒有起來${e && e.why ? '：' + e.why : ''}`;
              if (e.mode !== 'bgp') return `${d.name} 的 VNI ${vni} 沒有用 BGP 找對端`;
              if (e.peers.filter((p) => p.up).length < 2) { const m = evpnMissing(s, d, vni)[0]; return `${d.name} 的 VNI ${vni} 看不到兩台對端${m ? '：' + m.why : ''}`; }
              if (!i || !i.rt || i.rt.ip == null || fmtIp(i.rt.ip) !== `10.${vl}.0.1` || !i.anycast) return `${d.name} 的 Vlan${vl} 不是 10.${vl}.0.1 的 anycast gateway`;
            }
            const bad = ['Eth1/49', 'Eth1/50'].find((p) => (+((d.sw.ports[p] || {}).mtu) || 1500) !== 9216);
            if (bad) return `${d.name} 的 ${bad} 不是 mtu 9216`;
          }
          return true;
        },
      },
    ],
    hints: [
      '工單一。Leaf-3：show nve vni，10010 沒有對應的 VLAN；show running-config | section vlan：VLAN 10 的 vn-segment 是 10100。vlan 10 → no vn-segment → vn-segment 10010。',
      '工單二。DB-1：ping -M do -s 1472 10.20.0.12 不通，一般的 ping 會通。Leaf-2：show interface ethernet 1/49 的 MTU 是 1500。interface ethernet 1/49-50 → mtu 9216。',
      '工單三。Spine-2：show bgp l2vpn evpn summary 的鄰居都是 Established，可是 show bgp l2vpn evpn 是空的。router bgp 65000 → address-family l2vpn evpn → retain route-target all。',
      '工單四。Leaf-2：show ip interface brief 只有 Vlan20。interface vlan 10 → no shutdown → ip address 10.10.0.1/24 → fabric forwarding mode anycast-gateway。',
      '工單五。Leaf-1：show ip route 10.255.1.2 只有一個下一站。router bgp 65101 → address-family ipv4 unicast → maximum-paths 4。',
      '工單六。MDS-B：show flogi database 裡 fc1/1 的 pWWN，和 show zoneset active 裡的成員不一樣（那是 HBA 0 的）。zone name ORA01_B vsan 20 → no member pwwn <HBA 0> → member pwwn <HBA 1> → exit → zoneset activate name ZS_B vsan 20。',
    ],
    solve(s) {
      nx(s, 'l3', ['vlan 10', 'no vn-segment', 'vn-segment 10010', 'exit']);
      nx(s, 'l2', ['interface ethernet 1/49-50', 'mtu 9216', 'exit', 'interface vlan 10', 'no shutdown', 'ip address 10.10.0.1/24', 'fabric forwarding mode anycast-gateway', 'exit']);
      nx(s, 's2', ['router bgp 65000', 'address-family l2vpn evpn', 'retain route-target all', 'exit', 'exit']);
      nx(s, 'l1', ['router bgp 65101', 'address-family ipv4 unicast', 'maximum-paths 4', 'exit', 'exit']);
      typeMds(s, 'mb', ['zone name ORA01_B vsan 20', `no member pwwn ${pwwnOf(s.devices.ora, 'hba0')}`, `member pwwn ${pwwnOf(s.devices.ora, 'hba1')}`, 'exit', 'zoneset activate name ZS_B vsan 20']);
      settle(s);
    },
    recap: ['由下往上：MTU 與線 → underlay 有幾條路 → EVPN 的路由有沒有轉出去 → VLAN 對應的 VNI → 閘道。', '備援的那一台平常看不出毛病：每一台 Spine 都要真的停機測過，SAN 的兩個 fabric 也要各自確認路徑。'],
  },
];
