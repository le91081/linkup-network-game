// 第十四章補充：Wi-Fi 7（320 MHz、MLO）、上行的速度、band steering、airtime fairness、OFDMA
import { makeDevice as D, makeState, newSsid } from '../engine/model.js';
import { recompute, runObjective, airOf, wifiEff } from '../engine/sim.js';
import { dev } from './util.js';

const PASS = 'Corp#Wifi7-2026';
const wl = (d, ip) => Object.assign(d.ifaces.find((x) => x.bind.t === 'wlan'), { mode: 'static', ip, mask: '255.255.255.0' });
const assocOf = (s, id) => (dev(s, id).ifaces.find((x) => x.bind.t === 'wlan') || { rt: {} }).rt.assoc || null;
const SPEED7 = { type: 'speed', from: 'nb7', to: 'nas', port: 445, bulk: 'down', min: 2000 };

export const LEVELS106 = [
  {
    id: 'l213', chapter: 14, title: '換了 Wi-Fi 7 的基地台，速度跟以前一樣', subtitle: 'Wi-Fi 7 的 320 MHz 與 MLO、上行的速度、band steering、airtime fairness、OFDMA', tags: ['Wi-Fi 7', 'MLO', 'OFDMA', 'airtime fairness', 'band steering'],
    brief: `設計部門的辦公室剛把基地台換成 Wi-Fi 7（UniFi U7 Pro），也買了一台 Wi-Fi 7 的筆電要從 NAS 抓設計檔，結果速度和以前差不多，連 1 Gbps 都不到。其他的抱怨也一起來了：一台舊筆電明明坐在基地台旁邊，卻總是連在 2.4 GHz；倉庫的溫濕度閘道一直斷斷續續；每週一的全員會議，會議室裡四十支手機一起連上來，整個 5 GHz 都慢下來。請把這台基地台調好。舊的手持掃描器還要繼續用（明年才換）。`,
    given: [
      ['基地台', 'UniFi U7 Pro：2.4 / 5 / 6 GHz，6 GHz 最寬 320 MHz，2.5GbE 上行；現在接在舊的 PoE 交換器（Catalyst 2960，1GbE）上'],
      ['交換器', '舊的 Catalyst 2960-CX（8 埠 1GbE PoE+）· 新買的 TP-Link TL-SG3210XHP-M2（8 埠 2.5GbE PoE+，NAS 接在它的 2 號埠）'],
      ['SSID', `Corp（WPA2 / WPA3 混合，密碼 ${PASS}）`],
      ['用戶端', 'Wi-Fi 7 筆電（MLO）· 舊筆電（Wi-Fi 5 雙頻，只會 WPA2）· 溫濕度閘道（只有 2.4 GHz）· 手持掃描器（2.4 GHz 的 802.11b/g，離基地台很遠，一直在上傳庫存）· 會議室的 40 支手機（Wi-Fi 6）'],
      ['NAS', '10.0.0.20（SMB）'],
    ],
    learn: [
      { t: 'Wi-Fi 7 快在哪裡', d: '6 GHz 的頻道可以綁到 320 MHz（Wi-Fi 6E 最寬 160），加上 4096-QAM，兩條串流的連線速率接近 5.8 Gbps；但基地台預設常常還是 160 MHz，要自己打開。速度再快，也不能超過基地台的上行：Wi-Fi 7 的基地台多半是 2.5GbE 或 10GbE 的埠，接在 1GbE 的交換器上就只剩 1 Gbps。' },
      { t: 'MLO（多鏈路）', d: 'Wi-Fi 7 的用戶端可以同時連 6 GHz 與 5 GHz，兩條一起傳（速度相加），其中一條被干擾時另一條照樣通。條件：基地台打開 MLO、用戶端支援，而且 SSID 要是純 WPA3 — WPA2 / WPA3 的混合模式不做 MLO。舊設備只會 WPA2 的話，另外留一個 WPA2 的 SSID 給它們。' },
      { t: 'Band steering', d: '雙頻的用戶端自己挑頻段，很多舊設備只看訊號強度：2.4 GHz 傳得遠、穿牆好，訊號永遠比較強，所以坐在基地台旁邊也連 2.4 GHz。Band steering 讓基地台先不回應 2.4 GHz 的 probe，5 GHz 夠好的用戶端就被推到 5 GHz。' },
      { t: 'Airtime fairness', d: '同一個頻道大家輪流用。預設是每台輪到的「機會」一樣：慢的設備送同樣的資料要花很多倍的時間，整個頻道被它拖住（performance anomaly）。打開 airtime fairness，每台分到的是一樣的「時間」：慢的設備只能用它那一份，其他設備不再被拖累。把最低資料速率調高也能趕走慢的設備，但它就連不上了。' },
      { t: 'OFDMA', d: 'Wi-Fi 6 之前，每台用戶端各自搶頻道：人一多，退避、碰撞、每個封包的前導碼吃掉大部分的時間。OFDMA 把一次傳輸切成很多個資源單位 (RU)，同時給好幾台用戶端，手機這種小封包的設備不必各自搶。基地台與用戶端都要支援 Wi-Fi 6，而且基地台要打開。' },
    ],
    setup() {
      const s = makeState([
        D('c2960p', 'old', { name: '舊的 PoE 交換器', pos: [-4, -7] }),
        D('sw8mg', 'mg', { name: '2.5G PoE 交換器', pos: [4, -7] }),
        D('nas', 'nas', { name: 'NAS', pos: [8, -9.5], ip: '10.0.0.20', services: [{ proto: 'tcp', port: 445, name: '檔案分享 (SMB)' }] }),
        D('ap7', 'ap', {
          name: 'U7 Pro', pos: [0, -2], ip: '10.0.0.2',
          init(d) { d.wifi.ssids = [newSsid({ name: 'Corp', sec: 'wpa2wpa3', pass: PASS })]; d.wifi.ch5 = 36; d.wifi.ch24 = 6; d.wifi.ch6 = 37; },
        }),
        D('laptop7', 'nb7', { name: 'Wi-Fi 7 筆電', pos: [1.2, -1], wifi: { ssid: 'Corp', pass: PASS }, init(d) { wl(d, '10.0.0.71'); } }),
        D('laptopold', 'nbold', { name: '舊筆電', pos: [-2.4, 0], wifi: { ssid: 'Corp', pass: PASS }, init(d) { wl(d, '10.0.0.72'); } }),
        D('iot24', 'iot', { name: '溫濕度閘道', pos: [-5, -1], wifi: { ssid: 'Corp', pass: PASS }, init(d) { wl(d, '10.0.0.73'); } }),
        D('scanner24', 'scan', { name: '手持掃描器', pos: [7.9, 1], wifi: { ssid: 'Corp', pass: PASS }, init(d) { wl(d, '10.0.0.74'); } }),
      ], [['old:Gi0/1', 'ap:eth0'], ['old:Gi0/9', 'mg:8'], ['mg:2', 'nas:eth0']]);
      // NAS 是 10GBASE-T 的網路卡：接在 2.5G 的埠上跑 2.5G
      s.devices.nas.ports[0].speed = 10000;
      s.wifiCrowd = [{ id: 'conf', ap: 'ap', band: '5GHz', n: 40, ax: true, label: '會議室的 40 支手機（Wi-Fi 6）' }];
      s.flows = [{ id: 'scan-up', from: 'scan', ip: '10.0.0.20', port: 445, mbps: 2.5, label: '手持掃描器上傳庫存', on: true }];
      return s;
    },
    objectives: [
      { ...SPEED7, label: 'Wi-Fi 7 筆電從 NAS 下載跑得到 2 Gbps 以上' },
      {
        type: 'check', label: 'Wi-Fi 7 筆電用 MLO（同時連 6 GHz 與 5 GHz）',
        test(s) {
          const a = assocOf(s, 'nb7');
          if (!a) return 'Wi-Fi 7 筆電沒有連上 Wi-Fi';
          return a.mlo ? true : `Wi-Fi 7 筆電只連了一條（${a.band}）：${a.noMlo || '沒有 MLO'}`;
        },
      },
      {
        type: 'check', label: '舊筆電連 5 GHz，從 NAS 下載跑得到 200 Mbps 以上',
        test(s) {
          const a = assocOf(s, 'nbold');
          if (!a) return '舊筆電沒有連上 Wi-Fi（它只會 WPA2）';
          if (a.band !== '5GHz') return `舊筆電連在 ${a.band}（5 GHz 的訊號是 ${a.rssi5} dBm，夠好，但它只看訊號強度挑頻段）`;
          const r = runObjective(s, { type: 'speed', from: 'nbold', to: 'nas', port: 445, bulk: 'down', min: 200 });
          return r.pass || r.reason;
        },
      },
      { type: 'speed', from: 'iot', to: 'nas', port: 445, min: 5, label: '溫濕度閘道（2.4 GHz）上傳跑得到 5 Mbps 以上' },
      {
        type: 'check', label: '手持掃描器還連得上（明年才換）',
        test(s) {
          const d = dev(s, 'scan'), a = assocOf(s, 'scan'), f = (s.flows || []).find((x) => x.id === 'scan-up');
          if (Math.hypot(d.pos[0] - 7.9, d.pos[1] - 1) > 1.5) return '手持掃描器是在倉庫裡用的：不能搬到基地台旁邊';
          if (!a) return `手持掃描器連不上：${(d.ifaces.find((x) => x.bind.t === 'wlan') || { rt: {} }).rt.note || ''}`;
          if (!f || f.on === false) return '手持掃描器的庫存上傳停掉了：倉庫每天都要用';
          return f.rt && f.rt.mbps > 0 ? true : `手持掃描器的上傳送不出去：${(f.rt && f.rt.why) || ''}`;
        },
      },
      {
        type: 'check', label: '會議室的 40 支手機一起連上來，每支還有 8 Mbps 以上',
        test(s) {
          const ap = dev(s, 'ap'), E = wifiEff(s, ap, '5GHz'), A = airOf(s, ap, '5GHz');
          const per = Math.round((866 * 0.5 * E.eff * (1 - A.used)) / 40 * 10) / 10;
          return per >= 8 || `40 支手機搶同一個頻道，只剩 ${Math.round(E.eff * 100)}% 的時間在傳資料，每支大約 ${per} Mbps${E.ofdma ? '' : '（沒有開 OFDMA）'}`;
        },
      },
    ],
    hints: [
      'Wi-Fi 7 筆電的終端機跑 iperf3 -c 10.0.0.20 -R，看最慢的一段：從 NAS 到基地台要經過舊的 PoE 交換器，那一段只有 1 Gbps。把基地台的網路線改插到 2.5G PoE 交換器（例如 1 號埠，一樣有 PoE+）。',
      '基地台的「無線電」分頁：6GHz 頻道寬度改成 320 MHz、打開 MLO。MLO 要純 WPA3 的 SSID：新增一個 WPA3 的 SSID（例如 Corp-7）讓 Wi-Fi 7 筆電連，Corp 留著給只會 WPA2 的舊設備。',
      '同一頁打開 band steering（舊筆電被推到 5 GHz）、airtime fairness（掃描器只能用它那一份空中時間，溫濕度閘道不再被拖累）、OFDMA（會議室的手機一起傳）。不要把最低資料速率調高：掃描器會連不上。',
    ],
    solve(s) {
      const ap = dev(s, 'ap');
      s.cables = s.cables.filter((c) => !(c.a.dev === 'ap' || c.b.dev === 'ap'));
      s.cables.push({ id: 'c-ap-mg', a: { dev: 'mg', port: '1' }, b: { dev: 'ap', port: 'eth0' } });
      Object.assign(ap.wifi, { width6: 320, mlo: true, bandSteer: true, atf: true, ofdma: true });
      ap.wifi.ssids.push(newSsid({ name: 'Corp-7', sec: 'wpa3', pass: PASS }));
      dev(s, 'nb7').ifaces.find((x) => x.bind.t === 'wlan').wifi.ssid = 'Corp-7';
      recompute(s);
    },
    recap: [
      'Wi-Fi 7 的 320 MHz 要自己打開；再快也跑不贏基地台的上行 — 2.5G / 10G 的基地台要接在一樣快的交換器埠上。',
      'MLO 同時用 6 GHz 與 5 GHz：基地台打開、用戶端支援、SSID 是純 WPA3。舊設備另外給一個 WPA2 的 SSID。',
      '偏好 2.4 GHz 的雙頻設備用 band steering 推到 5 GHz；慢的設備用 airtime fairness 限制它的空中時間（調高最低速率會直接趕走它）；人多的地方靠 OFDMA。',
    ],
  },
];
