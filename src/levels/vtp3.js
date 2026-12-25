// 第十章補充：VTP 版本 3（primary server）與 VTP pruning
import { makeDevice as D, makeState, newIface, cloneState, addCable } from '../engine/model.js';
import { iosSession } from '../engine/ios.js';
import { recompute, settle, transact } from '../engine/sim.js';
import { vtpOf, vtpPrimary, vtpSig } from '../engine/vtp.js';
import { parseIp } from '../engine/ip.js';
import { dev } from './util.js';

const typeIn = (s, id, lines) => { const S = iosSession(() => s.devices[id], () => s); for (const l of lines) S.exec(l); };
const BLDG = [[10, 'SALES'], [20, 'RD'], [40, 'WAREHOUSE'], [60, 'BAS'], [100, 'SERVERS']];
const PASS = 'Bldg-VTP-7';
const SW = ['core', 'acc1', 'acc2', 'wh'];
const vl = (pairs) => pairs.map(([id, name]) => ({ id, name }));

export const LEVELS103 = [
  {
    id: 'l210', chapter: 10, title: '升級到 VTP 版本 3，順便把倉庫的上行救回來', subtitle: 'VTP 版本 3 的 primary server、VTP pruning', tags: ['VTP', 'VLAN', 'Trunk', 'pruning', '廣播'],
    brief: `上次實驗室的交換器蓋掉整棟樓的 VLAN 之後，主管決定把 VTP 升級到版本 3：只有一台 primary server 能改 VLAN，其他交換器 revision 再大也蓋不過來。這次順便處理倉庫的抱怨：倉庫的交換器 WH-SW 接在一條只跑得到 100 Mbps 的舊線上，每天早上掃描器從伺服器下載撿貨資料都很慢。一樓的大樓自控系統（BACnet/IP，VLAN 60）本來就靠廣播找設備，平常就有 40 Mbps 左右的廣播，而且這些廣播被送到大樓的每一條 Trunk 上 — 包括倉庫那條，雖然倉庫根本沒有 VLAN 60 的設備。另外，監視器要用新的 VLAN 70（名稱 CAMERA），每台交換器都要有。`,
    given: [
      ['VTP 網域', `CORP · 版本 2 · 密碼 ${PASS} · Core 是 server，ACC1、ACC2、WH-SW 是 client`],
      ['大樓的 VLAN', '10 SALES · 20 RD · 40 WAREHOUSE · 60 BAS · 100 SERVERS（Core 上有 SVI 路由）'],
      ['倉庫', 'WH-SW 接 Core 的 Gi1/0/3：舊的 Cat5 線，兩端都寫死 speed 100 · 掃描器 10.10.40.21（VLAN 40）'],
      ['自控系統', 'ACC1 的 Gi0/2：BACnet 控制器（VLAN 60），平常就有約 40 Mbps 的廣播；Gi0/3 是空調主機'],
      ['伺服器', '10.10.100.10（VLAN 100，接在 Core）'],
      ['規定', 'Trunk 的 allowed 清單不要手動改（以後新增 VLAN 一定會忘記加）；自控系統的埠不要設 storm-control（廣播是 BACnet 正常運作的一部分）'],
    ],
    learn: [
      { t: 'VTP 版本 3 的 primary server', d: '版本 3 的 server 預設都是 secondary：不能改 VLAN（% VTP VLAN configuration not allowed when device is not the primary server）。要改的那一台在特權模式（不是設定模式）下 vtp primary vlan，做一次 takeover：整個網域記住它是這個 VLAN 資料庫的 primary (Primary ID)。之後只接受同一個 primary 送出的更新 — 從實驗室拿回來、自己當 primary 的交換器，revision 再大也蓋不過來（primary server conflict）。' },
      { t: '升級的步驟', d: '每一台先確認網域名稱（沒有網域名稱不能切到版本 3），再 vtp version 3；模式與密碼照舊。全部切好之後，在要當 primary 的那一台 vtp primary vlan（會問你要不要繼續，Enter 就是 yes）。版本 3 也同步擴充範圍的 VLAN（1006 – 4094）。show vtp status 看得到 Primary ID 與 Primary Description。' },
      { t: '廣播會流到每一條 Trunk', d: 'Trunk 預設允許所有 VLAN：一個 VLAN 的廣播、未知的單播、沒有 IGMP snooping 的多點傳送，會沿著每一條允許它的 Trunk 送到每一台交換器，就算那台交換器上根本沒有這個 VLAN 的埠。慢的上行就這樣被不相干的 VLAN 佔掉。' },
      { t: 'VTP pruning', d: '每台交換器告訴鄰居自己（和自己後面）有哪些 VLAN 的埠在用，鄰居就不把其他 VLAN 送過去（VLAN 1 與 1006 以上的不能 prune）。版本 1 / 2 在 server 上 vtp pruning，整個網域一起開；版本 3 不會帶過去，每一台都要自己 vtp pruning：只開一台的話，鄰居沒有告訴它需要哪些 VLAN，照樣全部送過去。和手動改 allowed 清單不一樣，新增 VLAN、搬埠的時候會自己跟著變。show interfaces trunk 的最後一段是 Vlans in spanning tree forwarding state and not pruned。' },
    ],
    setup() {
      const svi = (d, v, ip) => d.ifaces.push(newIface('vlan' + v, 'Vlan' + v, { t: 'svi', vlan: v }, { ip, mask: '255.255.255.0' }));
      const vtp = (d, mode) => { d.sw.vtp = { mode, domain: 'CORP', pass: PASS, ver: 2, rev: 31 }; };
      const s = makeState([
        D('c9300', 'core', {
          name: 'Core', pos: [0, -5],
          init(d) {
            d.sw.vlans.push(...vl(BLDG)); vtp(d, 'server');
            for (const p of ['Gi1/0/1', 'Gi1/0/2', 'Gi1/0/3']) Object.assign(d.sw.ports[p], { mode: 'trunk', allowed: 'all' });
            Object.assign(d.sw.ports['Gi1/0/10'], { mode: 'access', vlan: 100 });
            for (const [v] of BLDG) svi(d, v, `10.10.${v}.1`);
          },
        }),
        ...[['acc1', 'ACC1', [-8, 0]], ['acc2', 'ACC2', [0, 1]], ['wh', 'WH-SW', [8, 0]]].map(([id, name, pos]) => D('c2960', id, {
          name, pos,
          init(d) { d.sw.vlans.push(...vl(BLDG)); vtp(d, 'client'); Object.assign(d.sw.ports['Gi0/9'], { mode: 'trunk', allowed: 'all' }); },
        })),
        D('tower', 'srv', { name: '檔案伺服器', pos: [-4, -9], ip: '10.10.100.10', gw: '10.10.100.1', services: [{ proto: 'tcp', port: 445, name: 'SMB' }] }),
        D('pc', 'pcs', { name: '業務 PC', pos: [-11, 5], ip: '10.10.10.21', gw: '10.10.10.1' }),
        D('tower', 'bas', { name: 'BACnet 控制器', pos: [-7, 5.5], ip: '10.10.60.10', gw: '10.10.60.1', locked: true, init(d) { d.bcastFlood = 40; } }),
        D('tower', 'hvac', { name: '空調主機', pos: [-3.5, 5.5], ip: '10.10.60.20', gw: '10.10.60.1', services: [{ proto: 'udp', port: 47808, name: 'BACnet/IP' }] }),
        D('pc', 'pcr', { name: '研發 PC', pos: [1.5, 6], ip: '10.10.20.21', gw: '10.10.20.1' }),
        D('pc', 'scan', { name: '倉庫的掃描器', pos: [9, 5.5], ip: '10.10.40.21', gw: '10.10.40.1' }),
      ], [['core:Gi1/0/1', 'acc1:Gi0/9'], ['core:Gi1/0/2', 'acc2:Gi0/9'], ['core:Gi1/0/3', 'wh:Gi0/9'], ['srv:eth0', 'core:Gi1/0/10'],
        ['pcs:eth0', 'acc1:Gi0/1'], ['bas:eth0', 'acc1:Gi0/2'], ['hvac:eth0', 'acc1:Gi0/3'], ['pcr:eth0', 'acc2:Gi0/1'], ['scan:eth0', 'wh:Gi0/1']]);
      for (const [id, p, v] of [['acc1', 'Gi0/1', 10], ['acc1', 'Gi0/2', 60], ['acc1', 'Gi0/3', 60], ['acc2', 'Gi0/1', 20], ['wh', 'Gi0/1', 40]]) Object.assign(s.devices[id].sw.ports[p], { mode: 'access', vlan: v });
      recompute(s);
      typeIn(s, 'core', ['configure terminal', 'interface Gi1/0/3', 'speed 100', 'duplex full', 'end', 'write memory']);
      typeIn(s, 'wh', ['configure terminal', 'interface Gi0/9', 'speed 100', 'duplex full', 'end', 'write memory']);
      for (const id of SW) s.devices[id].sw.vtp.sig = vtpSig(s.devices[id]);
      delete s.dyn; delete s.rt; s.clock = 0;
      for (const d of Object.values(s.devices)) delete d.rt;
      return s;
    },
    objectives: [
      { type: 'ping', from: 'pcs', to: 'srv', label: '業務 PC（VLAN 10）連得到檔案伺服器' },
      { type: 'udp', from: 'bas', to: 'hvac', port: 47808, label: '自控系統照常運作：BACnet 控制器連得到空調主機' },
      { type: 'speed', from: 'scan', to: 'srv', port: 445, bulk: 'down', min: 80, label: '倉庫的掃描器從伺服器下載撿貨資料跑得到 80 Mbps 以上' },
      {
        type: 'check', label: '四台交換器都是 VTP 版本 3（網域 CORP、密碼不變），Core 是 primary server',
        test(s) {
          for (const id of SW) {
            const d = dev(s, id), v = vtpOf(d);
            if (+v.ver !== 3) return `${d.name} 還是 VTP 版本 ${v.ver}`;
            if (v.domain !== 'CORP' || v.pass !== PASS) return `${d.name} 的網域或密碼變了（${v.domain} / ${v.pass ? '有密碼' : '沒有密碼'}）`;
          }
          if (!vtpPrimary(dev(s, 'core'))) return 'Core 還不是 primary server：在 Core 的特權模式 vtp primary vlan';
          const lost = SW.filter((id) => vtpOf(dev(s, id)).pid !== 'core');
          return lost.length ? `${lost.map((id) => dev(s, id).name).join('、')} 的 Primary ID 不是 Core（show vtp status）` : true;
        },
      },
      {
        type: 'check', label: '每台交換器都有 VLAN 70 CAMERA',
        test(s) {
          for (const id of SW) { const x = dev(s, id).sw.vlans.find((v) => v.id === 70); if (!x) return `${dev(s, id).name} 沒有 VLAN 70`; if (x.name !== 'CAMERA') return `${dev(s, id).name} 的 VLAN 70 名稱是 ${x.name}`; }
          return true;
        },
      },
      {
        type: 'check', label: '實驗室再接上一台網域、密碼、VTP 版本都和大樓一樣，revision 999 的交換器（版本 3 的話它自己也是 primary），大樓的 VLAN 也不會被蓋掉',
        test(s) {
          const t = cloneState(s);
          settle(t);
          if (!t.devices.lab) {
            const x = D('c2960', 'lab', { name: 'SW-LAB', pos: [12, 4] });
            x.sw.vlans = [{ id: 1, name: 'default' }, { id: 99, name: 'LAB' }];
            Object.assign(x.sw.ports['Gi0/9'], { mode: 'trunk', allowed: 'all' });
            t.devices.lab = x;
            addCable(t, 'acc2', 'Gi0/2', 'lab', 'Gi0/9');
            // 和大樓說同一個版本：版本 1 / 2 就是一台 revision 999 的 server；版本 3 的話它自己也是（另一個）primary
            const ver = +vtpOf(t.devices.core).ver;
            x.sw.vtp = { mode: 'server', domain: 'CORP', pass: PASS, ver, rev: 999, ...(ver === 3 ? { pid: 'lab', prim: true } : {}) };
            x.sw.vtp.sig = vtpSig(x);
          }
          settle(t);
          const c = t.devices.core;
          if (!c.sw.vlans.some((v) => v.id === 10)) return `Core 的 VLAN 被 SW-LAB 的資料庫蓋掉了（Core 現在的 revision ${vtpOf(c).rev}）：網域要先升級到版本 3、讓 Core 當 primary server`;
          const r = transact(t, 'pcs', { proto: 'icmp', dst: parseIp('10.10.100.10'), quiet: true });
          return r.ok || `業務 PC 連不到伺服器：${r.reason}`;
        },
      },
      {
        type: 'check', label: 'Trunk 的 allowed 清單沒有手動改、自控系統的埠沒有 storm-control',
        test(s) {
          for (const id of SW) for (const [pid, pc] of Object.entries(dev(s, id).sw.ports)) if ((pc.mode === 'trunk' || pc.allowed) && pc.allowed && pc.allowed !== 'all') return `${dev(s, id).name} 的 ${pid} 手動改了 allowed 清單（${pc.allowed}）：以後新增 VLAN 會忘記加，用 VTP pruning 讓交換器自己處理`;
          const pc = dev(s, 'acc1').sw.ports['Gi0/2'];
          return pc.storm ? 'ACC1 的 Gi0/2（BACnet 控制器）設了 storm-control：BACnet 靠廣播運作，限制它會讓自控系統找不到設備' : true;
        },
      },
      {
        type: 'check', label: '四台交換器都開了 VTP pruning（以後哪一條 Trunk 都不會再送對面用不到的 VLAN）',
        test(s) {
          const off = SW.filter((id) => !(dev(s, id).rt.vtp || {}).pruning);
          return off.length ? `${off.map((id) => dev(s, id).name).join('、')} 沒有開 pruning（show vtp status 的 VTP Pruning Mode）${+vtpOf(dev(s, 'core')).ver === 3 ? '：版本 3 不會從 server 帶過去，每一台都要自己 vtp pruning' : ''}` : true;
        },
      },
    ],
    hints: [
      'WH-SW：show interfaces trunk 的最後一段，VLAN 60 也在倉庫的上行上；掃描器傳檔時用流量熱圖看，100 Mbps 的線被 VLAN 60 的廣播佔掉四成。',
      `四台交換器都 configure terminal → vtp version 3（網域與密碼不用動）。Core 回到特權模式：vtp primary vlan，按 Enter 確認。show vtp status：Operating Mode 是 Primary Server，其他台的 Primary ID 是 Core。`,
      'Core（primary）：vlan 70 → name CAMERA。在 ACC1 上試著建 VLAN 會被拒絕（不是 primary）。',
      '四台都要 configure terminal → vtp pruning（版本 3 每一台各自開，client 也可以下；版本 1 / 2 才是 server 開了整個網域一起開）。WH-SW 與 ACC2 沒有 VLAN 60 的埠：Core 不再把 VLAN 60 送過去，show interfaces trunk 的最後一段看得到。',
    ],
    solve(s) {
      for (const id of SW) typeIn(s, id, ['configure terminal', 'vtp version 3', 'end']);
      recompute(s);
      typeIn(s, 'core', ['vtp primary vlan', '', 'configure terminal', 'vlan 70', 'name CAMERA', 'exit', 'end']);
      for (const id of SW) typeIn(s, id, ['configure terminal', 'vtp pruning', 'end']);
      recompute(s);
    },
    recap: [
      'VTP 版本 3：只有 primary server 能改 VLAN（vtp primary vlan 是特權模式的指令），整個網域只接受同一個 primary 的更新，revision 再大的陌生交換器也蓋不過來；擴充範圍的 VLAN 也會同步。',
      '一個 VLAN 的廣播會沿著每一條允許它的 Trunk 送到每一台交換器。VTP pruning 讓沒有人用到那個 VLAN 的 Trunk 不送它，不必手動維護 allowed 清單；版本 3 要每一台各自開。',
    ],
  },
];
