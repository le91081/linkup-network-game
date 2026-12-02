// 第六章補充：兩棟樓之間的光纖加密（MACsec、MKA 的預先共用金鑰）與 TrustSec（SGT 在 B 棟分類、inline tagging 帶到 A 棟、SGACL）
import { makeDevice as D, makeState } from '../engine/model.js';
import { iosSession } from '../engine/ios.js';
import { recompute } from '../engine/sim.js';
import { parseIp } from '../engine/ip.js';
import { dev } from './util.js';

const CAK = '9f3c1a7e5b2d4c6f8a0e1b3d5f7a9c2e';
const typeIos = (s, id, lines) => { const S = iosSession(() => s.devices[id], () => s); for (const l of ['enable', 'configure terminal', ...lines, 'end']) S.exec(l); };
const MACSEC_A = ['key chain BLDG-KC macsec', 'key 01', 'cryptographic-algorithm aes-128-cmac', `key-string ${CAK}`, 'exit', 'exit', 'mka policy BLDG-MKA', 'macsec-cipher-suite gcm-aes-128', 'exit'];
const LINK_MACSEC = ['interface Te1/1/1', 'macsec network-link', 'mka policy BLDG-MKA', 'mka pre-shared-key key-chain BLDG-KC', 'exit'];
const TAG = ['interface Te1/1/1', 'cts manual', 'policy static sgt 2 trusted', 'exit', 'exit'];
const ms = (s, k) => (s.rt.macsec || {})[k];

export const LEVELS110 = [
  {
    id: 'l217', chapter: 6, title: '兩棟樓之間的光纖，經過別人的機房', subtitle: 'MACsec（MKA 的預先共用金鑰）與 TrustSec（SGT、inline tagging、SGACL）', tags: ['MACsec', 'MKA', 'TrustSec', 'SGT', 'SGACL'],
    brief: `A 棟（核心）和 B 棟之間的光纖要經過大樓管委會的公共機房，稽核要求這一段要加密。昨天同事在 A 棟的核心交換器 Te1/1/1 開了 MACsec，還沒來得及設 B 棟，B 棟就整個斷線了（燈號是亮的）。另外，資安也要求用 TrustSec 做分區：B 棟的攝影機（VLAN 30）不能連 A 棟的人資伺服器，員工（VLAN 40）只能用 HTTPS 連；SGT 由 B 棟的存取交換器分類，A 棟的 SGACL 已經寫好了 —— 可是攝影機現在照樣連得到人資伺服器。`,
    given: [
      ['A 棟核心（Catalyst 9300）', 'VLAN 10 人資 10.10.10.0/24（人資伺服器 .10，HTTPS 與 SSH）、VLAN 20 監控 10.10.20.0/24（NVR .20）、VLAN 30 / 40 的閘道；Te1/1/1 → B 棟'],
      ['B 棟（Catalyst 9300）', 'VLAN 30 攝影機 10.10.30.0/24（.31）、VLAN 40 員工 10.10.40.0/24（.41）；Te1/1/1 → A 棟（Trunk）'],
      ['MACsec 的金鑰', `key chain BLDG-KC macsec：CKN 01、aes-128-cmac、CAK ${CAK}；mka policy BLDG-MKA：gcm-aes-128`],
      ['SGT', '人資 10、監控 20、攝影機 30、員工 40；A 棟：from 30 to 10 → DENY-ALL、from 40 to 10 → HR-WEB（只放 HTTPS）'],
    ],
    learn: [
      { t: 'MACsec', d: 'IEEE 802.1AE：在乙太網路這一層、一段一段（hop-by-hop）加密，每個訊框加上 SecTAG 與完整性檢查碼（多 32 位元組）。經過別人的機房、配線架、光纖的被動分光器（TAP）的那一段，被側錄也只看到亂碼。交換器之間用 MKA（MACsec Key Agreement）協商：兩端用一樣的 CKN（金鑰的名稱）與 CAK（預先共用的金鑰），選出 key server 發放真正加密用的金鑰。' },
      { t: 'must-secure', d: '開了 MACsec 的埠，MKA 沒有 Secured 之前預設不讓資料通過（must-secure）：燈號是亮的、對面的 CDP 也許還看得到，可是資料全部被丟。只開一端、CKN 或 CAK 打錯、加密套件不同，結果都是「整條線斷了」。所以要兩端一起設，show mka sessions 看到 Secured 才算好。' },
      { t: 'TrustSec 的三個步驟', d: '分類：在使用者進來的地方（存取交換器）給流量一個 SGT（依 VLAN、IP、或 802.1X 時 ISE 給的）。傳遞：用 inline tagging 把 SGT 放進訊框（Cisco Meta Data），兩端的 Trunk 都要 cts manual，接收端 trusted 才相信對面的標籤；不支援的設備用 SXP 把「IP ↔ SGT」的對應告訴執行的那一台。執行：在目的地那一台（出去的地方）依「來源 SGT → 目的 SGT」的 SGACL 放行或丟棄。' },
      { t: '為什麼 SGACL 沒作用', d: '執行的那一台不知道來源的 SGT，就當成 0（Unknown），從 30 到 10 的規則根本比對不到。show cts role-based counters 看得到流量都落在 0 → 10。SGT 是在 B 棟分類的，Trunk 沒有 inline tagging，訊框到 A 棟時已經沒有標籤了。' },
    ],
    setup() {
      const s = makeState([
        D('c9300', 'a', { name: 'A 棟核心', pos: [-5, -5] }),
        D('c9300', 'b', { name: 'B 棟', pos: [5, -5] }),
        D('tower', 'hr', { name: '人資伺服器', pos: [-8, 1], ip: '10.10.10.10', gw: '10.10.10.1', services: [{ proto: 'tcp', port: 443, name: 'HTTPS' }, { proto: 'tcp', port: 22, name: 'SSH' }] }),
        D('nvr', 'nvr', { name: 'NVR', pos: [-3, 2], ip: '10.10.20.20', gw: '10.10.20.1' }),
        D('wificam', 'cam', { name: '攝影機', pos: [3, 2], ip: '10.10.30.31', gw: '10.10.30.1' }),
        D('pc', 'pc', { name: '員工的電腦', pos: [8, 1], ip: '10.10.40.41', gw: '10.10.40.1' }),
      ], [['a:Te1/1/1', 'b:Te1/1/1'], ['hr:eth0', 'a:Gi1/0/1'], ['nvr:eth0', 'a:Gi1/0/2'], ['cam:eth0', 'b:Gi1/0/1'], ['pc:eth0', 'b:Gi1/0/2']]);
      const vlans = ['vlan 10', 'name HR', 'vlan 20', 'name CCTV', 'vlan 30', 'name CAMERA', 'vlan 40', 'name STAFF', 'exit'];
      typeIos(s, 'a', [...vlans, 'ip routing',
        'interface Gi1/0/1', 'switchport mode access', 'switchport access vlan 10', 'exit', 'interface Gi1/0/2', 'switchport mode access', 'switchport access vlan 20', 'exit',
        'interface Te1/1/1', 'switchport mode trunk', 'exit',
        ...[10, 20, 30, 40].flatMap((v) => [`interface vlan ${v}`, `ip address 10.10.${v}.1 255.255.255.0`, 'no shutdown', 'exit']),
        ...MACSEC_A, ...LINK_MACSEC,
        'cts role-based sgt-map vlan-list 10 sgt 10', 'cts role-based sgt-map vlan-list 20 sgt 20',
        'ip access-list role-based DENY-ALL', 'deny ip', 'exit', 'ip access-list role-based HR-WEB', 'permit tcp dst eq 443', 'deny ip', 'exit',
        'cts role-based permissions from 30 to 10 DENY-ALL', 'cts role-based permissions from 40 to 10 HR-WEB', 'cts role-based enforcement']);
      typeIos(s, 'b', [...vlans,
        'interface Gi1/0/1', 'switchport mode access', 'switchport access vlan 30', 'exit', 'interface Gi1/0/2', 'switchport mode access', 'switchport access vlan 40', 'exit',
        'interface Te1/1/1', 'switchport mode trunk', 'exit',
        'cts role-based sgt-map vlan-list 30 sgt 30', 'cts role-based sgt-map vlan-list 40 sgt 40']);
      recompute(s);
      return s;
    },
    objectives: [
      {
        type: 'check', label: 'A 棟與 B 棟之間的 Te1/1/1 用 MACsec 加密：兩端的 MKA 都是 Secured',
        test(s) {
          const a = ms(s, 'a:Te1/1/1'), b = ms(s, 'b:Te1/1/1');
          if (!a || !b) return `${!a ? 'A 棟' : 'B 棟'}的 Te1/1/1 沒有開 MACsec（macsec network-link）`;
          if (!a.secured) return `A 棟的 MKA 沒有 Secured：${a.why}`;
          if (!b.secured) return `B 棟的 MKA 沒有 Secured：${b.why}`;
          return true;
        },
      },
      { type: 'tcp', from: 'pc', ip: '10.10.10.10', port: 443, label: '員工可以用 HTTPS 連人資伺服器' },
      { type: 'tcp', from: 'cam', ip: '10.10.20.20', port: 554, label: '攝影機的影像送得到 NVR（RTSP 554）' },
      { type: 'tcp', from: 'cam', ip: '10.10.10.10', port: 443, expect: false, label: '攝影機連不到人資伺服器（SGACL DENY-ALL）' },
      { type: 'tcp', from: 'pc', ip: '10.10.10.10', port: 22, expect: false, label: '員工不能用 SSH 連人資伺服器（HR-WEB 只放 HTTPS）' },
      {
        type: 'check', label: 'SGT 由 B 棟分類、用 inline tagging 帶到 A 棟（A 棟不寫死 VLAN 30 / 40 的 IP 對應）',
        test(s) {
          const c = dev(s, 'a').cts || { ipMap: [], vlanMap: {} };
          const cheat = c.ipMap.find((m) => [30, 40].some((v) => (m.net >>> 0) === (parseIp(`10.10.${v}.0`) >>> 0) || (m.bits === 32 && (m.net >>> 8) === (parseIp(`10.10.${v}.0`) >>> 8))));
          if (cheat) return 'A 棟自己寫了攝影機 / 員工網段的 IP-SGT 對應：每多一個網段、每搬一台設備都要回來改。分類交給 B 棟，用 inline tagging（或 SXP）帶過來';
          const pa = dev(s, 'a').sw.ports['Te1/1/1'].cts, pb = dev(s, 'b').sw.ports['Te1/1/1'].cts;
          if (!pb) return 'B 棟的 Te1/1/1 沒有 cts manual：送出去的訊框不帶 SGT';
          if (!pa) return 'A 棟的 Te1/1/1 沒有 cts manual：收到的 SGT 不會用';
          if (!pa.trusted) return 'A 棟的 Te1/1/1 沒有 trusted（policy static sgt 2 trusted）：不相信 B 棟送來的 SGT';
          return true;
        },
      },
    ],
    hints: [
      'B 棟：show mka sessions 什麼都沒有；A 棟：show mka sessions 是 Pending，原因是對面沒有開 MACsec。B 棟照 A 棟的設定做一次：key chain BLDG-KC macsec → key 01 → cryptographic-algorithm aes-128-cmac → key-string（CAK）；mka policy BLDG-MKA → macsec-cipher-suite gcm-aes-128；interface Te1/1/1 → macsec network-link、mka policy BLDG-MKA、mka pre-shared-key key-chain BLDG-KC。',
      '線通了之後，攝影機照樣連得到人資伺服器：A 棟的 show cts role-based counters 看得到流量是從 SGT 0（Unknown）來的。兩棟的 Te1/1/1 都要 cts manual → policy static sgt 2 trusted，B 棟分類好的 SGT 才帶得過去。',
      '設好之後，A 棟的 show cts role-based permissions 與 counters：30 → 10 被 DENY-ALL 擋下、40 → 10 只放 TCP 443。',
    ],
    solve(s) {
      typeIos(s, 'b', [...MACSEC_A, ...LINK_MACSEC.slice(0, -1), 'cts manual', 'policy static sgt 2 trusted', 'exit', 'exit']);
      typeIos(s, 'a', TAG);
      recompute(s);
    },
    recap: [
      'MACsec 在第二層一段一段加密：兩端的 CKN、CAK、加密套件都要一樣；開了的那一端是 must-secure，只開一端整條線就斷了。',
      'TrustSec：在進來的地方分類（SGT）、用 inline tagging 或 SXP 傳過去、在出去的地方用 SGACL 執行。執行的那一台不知道來源的 SGT，規則就比對不到。',
    ],
  },
];
