// 第七章補充：Cisco Catalyst SD-WAN —— 控制器（Validator、Controller、Manager）、WAN Edge 的上線、TLOC 與 BFD、OMP、服務 VPN
import { makeDevice as D, makeState } from '../engine/model.js';
import { iosSession } from '../engine/ios.js';
import { recompute } from '../engine/sim.js';
import { serialOf } from '../engine/csdwan.js';
import { fmtIp } from '../engine/ip.js';
import { dev } from './util.js';

const typeIn = (s, id, lines) => { const S = iosSession(() => s.devices[id], () => s); for (const l of lines) S.exec(l); };
const cfg = (s, id, lines) => typeIn(s, id, ['enable', 'configure terminal', ...lines, 'end', 'write memory']);
const ORG = 'LinkUp-Lab', VBOND = '100.64.10.10';
const E = { hq: { sys: '10.255.255.1', site: 1, wan: '203.0.113.2', gw: '203.0.113.1', lan: '10.1.0.1' }, b1: { sys: '10.255.255.11', site: 11, wan: '198.51.100.2', gw: '198.51.100.1', lan: '10.11.0.1' }, b3: { sys: '10.255.255.13', site: 13, wan: '192.0.2.2', gw: '192.0.2.1', lan: '10.13.0.1' } };
const edgeOf = (s, id) => ((s.rt.sdw || {}).edges || {})[id] || { up: false, control: [], why: '還沒有算' };

export const LEVELS120 = [
  {
    id: 'l227', chapter: 7, title: '新分公司的 SD-WAN Edge 上不了線', subtitle: 'Cisco SD-WAN：Validator、Controller、Manager；organization-name 與序號的驗證、TLOC 與 BFD、OMP、服務 VPN',
    tags: ['Cisco SD-WAN', 'OMP', 'TLOC', 'BFD', 'VRF'],
    brief: '公司用 Cisco SD-WAN 串起總部與分公司：控制器在雲端，每個據點一台 Catalyst 8300 當 WAN Edge，只要一條網際網路線。新開的分公司 Branch-3 由廠商照範本設好了，可是 SD-WAN Manager 上看不到它上線，分公司的電腦也連不到總部的檔案伺服器。請讓 Branch-3 加入 overlay，分公司的電腦（10.13.0.10）連得到總部的伺服器（10.1.0.10）。',
    given: [
      ['控制器', `Validator（vBond）${VBOND} · Controller（vSmart）100.64.10.11 · Manager（vManage）100.64.10.12 · organization-name「${ORG}」`],
      ['WAN Edge', `HQ-Edge（site 1，system-ip ${E.hq.sys}）· Branch-1（site 11）· Branch-3（site 13，system-ip ${E.b3.sys}）· Gi0/0/0 是網際網路（VPN 0），Gi0/0/1 是 LAN（服務 VPN 10）`],
      ['服務 VPN 10', '總部 10.1.0.0/24（檔案伺服器 10.1.0.10）· Branch-1 10.11.0.0/24 · Branch-3 10.13.0.0/24（電腦 10.13.0.10）'],
      ['可以對照', 'HQ-Edge 與 Branch-1 已經上線（show sdwan control connections、show sdwan bfd sessions、show running-config）'],
      ['規範', '分公司的 LAN 不可以直接走網際網路（要在 VPN 10，經過 overlay）'],
    ],
    learn: [
      { t: '三種控制器', d: 'Validator（vBond）：WAN Edge 上線時第一個連的，驗證身分（憑證的 organization-name、序號在不在 Manager 的清單裡），再告訴它其他控制器在哪裡。Controller（vSmart）：OMP 的中心，收每台 Edge 的路由與 TLOC，再發給其他 Edge，集中式的政策也在這裡。Manager（vManage）：圖形介面、WAN Edge 的清單、範本、監控。三種都是 DTLS（UDP 12346）的控制連線。' },
      { t: 'WAN Edge 上線要的東西', d: 'system 區塊：system-ip（overlay 裡的身分，每台不一樣）、site-id、organization-name（和控制器一模一樣，大小寫也算）、vbond（Validator 的位址）。sdwan 區塊：WAN 介面底下 tunnel-interface → encapsulation ipsec、color。序號要在 Manager 的 WAN Edge 清單裡，而且是 valid。show sdwan control connections 看連上了誰，show sdwan control connection-history 看失敗的錯誤碼。' },
      { t: 'TLOC、BFD 與 OMP', d: 'TLOC（transport locator）是一個 Edge 在一種線路上的端點：system-ip + color + encapsulation。Edge 之間每一對 TLOC 用 BFD 檢查通不通、建 IPsec 通道。OMP 是 SD-WAN 的路由協定：每台 Edge 把服務 VPN 的網段送給 Controller，Controller 再發給其他 Edge；路由表裡是 code m（OMP），下一站是對面的 system-ip。' },
      { t: 'VPN 0 與服務 VPN', d: 'VPN 0 是傳輸（網際網路、MPLS 的 WAN 介面），VPN 512 是管理，其他的是服務 VPN（在 IOS XE 上就是 vrf definition 10）。只有服務 VPN 的網段會用 OMP 發布：LAN 介面留在 VPN 0，別的據點永遠學不到它。' },
    ],
    setup() {
      const ctl = (model, id, name, ip, role, sysIp, init) => D(model, id, { name, host: id, pos: ctlPos[id], ip, gw: '100.64.10.1', init(d) { d.sdwc = { role, org: ORG, sysIp, site: 100 }; if (init) init(d); } });
      const ctlPos = { val: [-6, -14], vsm: [0, -14], mgr: [6, -14] };
      const s = makeState([
        D('c9300', 'isp', { name: 'ISP 骨幹', host: 'ISP', pos: [0, -6] }),
        D('sw8', 'cloud', { name: '雲端', pos: [0, -10] }),
        ctl('sdwval', 'val', 'Validator', VBOND, 'validator', '10.255.255.103'),
        ctl('sdwctl', 'vsm', 'Controller', '100.64.10.11', 'controller', '10.255.255.102'),
        ctl('sdwmgr', 'mgr', 'Manager', '100.64.10.12', 'manager', '10.255.255.101'),
        D('c8300', 'hq', { name: 'HQ-Edge', host: 'HQ-Edge', pos: [-10, 0] }),
        D('c8300', 'b1', { name: 'Branch-1', host: 'Branch-1', pos: [0, 0] }),
        D('c8300', 'b3', { name: 'Branch-3', host: 'Branch-3', pos: [10, 0] }),
        D('tower', 'srv', { name: '檔案伺服器', host: 'files', pos: [-10, 6], ip: '10.1.0.10', gw: E.hq.lan }),
        D('pc', 'pc1', { name: 'Branch-1 PC', pos: [0, 6], ip: '10.11.0.10', gw: E.b1.lan }),
        D('pc', 'pc3', { name: 'Branch-3 PC', pos: [10, 6], ip: '10.13.0.10', gw: E.b3.lan }),
      ], [
        ['isp:Gi1/0/1', 'hq:Gi0/0/0'], ['isp:Gi1/0/2', 'b1:Gi0/0/0'], ['isp:Gi1/0/3', 'b3:Gi0/0/0'], ['isp:Gi1/0/4', 'cloud:1'],
        ['cloud:2', 'val:eth0'], ['cloud:3', 'vsm:eth0'], ['cloud:4', 'mgr:eth0'],
        ['hq:Gi0/0/1', 'srv:eth0'], ['b1:Gi0/0/1', 'pc1:eth0'], ['b3:Gi0/0/1', 'pc3:eth0'],
      ]);
      recompute(s);
      cfg(s, 'isp', ['ip routing', ...[[1, '203.0.113.1 255.255.255.252'], [2, '198.51.100.1 255.255.255.252'], [3, '192.0.2.1 255.255.255.252'], [4, '100.64.10.1 255.255.255.0']].flatMap(([n, a]) => [`interface GigabitEthernet1/0/${n}`, 'no switchport', `ip address ${a}`, 'no shutdown', 'exit'])]);
      // Branch-3：organization-name 打成 Linkup-Lab；LAN 介面留在 VPN 0（廠商的範本漏了 vrf forwarding 10）
      for (const id of ['hq', 'b1', 'b3']) {
        const e = E[id], b3 = id === 'b3';
        cfg(s, id, ['vrf definition 10', 'rd 1:10', 'address-family ipv4', 'exit-address-family', 'exit',
          'interface GigabitEthernet0/0/0', `ip address ${e.wan} 255.255.255.252`, 'no shutdown', 'exit',
          'interface GigabitEthernet0/0/1', ...(b3 ? [] : ['vrf forwarding 10']), `ip address ${e.lan} 255.255.255.0`, 'no shutdown', 'exit',
          `ip route 0.0.0.0 0.0.0.0 ${e.gw}`,
          'system', `system-ip ${e.sys}`, `site-id ${e.site}`, `organization-name ${b3 ? 'Linkup-Lab' : ORG}`, `vbond ${VBOND}`, 'exit',
          'sdwan', 'interface GigabitEthernet0/0/0', 'tunnel-interface', 'encapsulation ipsec', 'color biz-internet', 'allow-service all', 'exit', 'exit', 'omp', 'no shutdown', 'exit', 'exit']);
      }
      // Manager 的 WAN Edge 清單：Branch-3 的序號上傳了，但還在 staging（還沒有改成 valid）
      s.devices.mgr.sdwc.edges = [['hq', 'valid'], ['b1', 'valid'], ['b3', 'staging']].map(([id, st]) => ({ serial: serialOf(s.devices[id]), model: 'C8300-1N1S-4T2X', state: st }));
      recompute(s);
      return s;
    },
    objectives: [
      {
        type: 'ask', id: 'first', label: 'WAN Edge 上線時，第一個建立控制連線的是哪一台控制器？',
        tip: 'Branch-3 的 system 區塊只有一個控制器的位址。它怎麼知道其他控制器在哪裡？',
        options: [
          { v: 'val', t: 'Validator（vBond）：先驗證身分，再告訴 Edge 其他控制器在哪裡' },
          { v: 'ctl', t: 'Controller（vSmart）：要先拿到 OMP 的路由才能上線', why: 'Edge 一開始只知道 vbond 的位址；Controller 的位址是 Validator 驗證過之後才告訴它的。' },
          { v: 'mgr', t: 'Manager（vManage）：要先下載範本', why: '範本是控制連線建立之後才推下來的；第一步是 Validator 的驗證。' },
          { v: 'none', t: '不用控制器：Edge 之間直接建 IPsec', why: 'SD-WAN 的 Edge 之間的通道、路由都由控制器協調，沒有控制連線就沒有 overlay。' },
        ],
        answer: 'val',
        explain: 'Validator 是門口的守衛：檢查憑證的 organization-name 與序號（要在 Manager 的清單裡、而且是 valid），通過了才告訴 Edge 其他控制器（Controller、Manager）的位址，也協助 NAT 穿越。',
      },
      {
        type: 'check', label: 'Branch-3 和三種控制器的控制連線都起來了（show sdwan control connections）',
        test(s) {
          const e = edgeOf(s, 'b3');
          if (!e.up) return `Branch-3 的控制連線沒有起來：${e.why}`;
          const miss = ['vbond', 'vsmart', 'vmanage'].filter((t) => !e.control.some((x) => x.type === t && x.state === 'up'));
          return !miss.length || `還沒有和 ${miss.join('、')} 建立控制連線`;
        },
      },
      {
        type: 'check', label: 'Branch-3 和 HQ-Edge、Branch-1 的 BFD 都是 up（show sdwan bfd sessions）',
        test(s) {
          const list = ((s.rt.sdw || {}).bfd || []).filter((x) => x.a === 'b3' || x.b === 'b3');
          for (const id of ['hq', 'b1']) if (!list.some((x) => x.up && (x.a === id || x.b === id))) return `Branch-3 和 ${dev(s, id).name} 沒有 up 的 BFD session`;
          return true;
        },
      },
      { type: 'ping', from: 'pc3', ip: '10.1.0.10', label: 'Branch-3 的電腦連得到總部的檔案伺服器（10.1.0.10），走 SD-WAN 的 overlay' },
      {
        type: 'check', label: 'Branch-3 的 LAN 在服務 VPN 10（不是 VPN 0），總部的路由表學得到 10.13.0.0/24（code m）',
        test(s) {
          const i = dev(s, 'b3').ifaces.find((x) => x.bind.t === 'port' && x.bind.port === 'Gi0/0/1');
          if ((i.vrf || '') !== '10') return 'Branch-3 的 Gi0/0/1 還在 VPN 0（全域的路由表）：interface GigabitEthernet0/0/1 → vrf forwarding 10，再設一次位址';
          const r = (dev(s, 'hq').rt.routes || []).find((x) => x.sdw && x.vrf === '10' && x.bits === 24 && fmtIp(x.net) === '10.13.0.0');
          return !!r || 'HQ-Edge 的 VPN 10 還沒有 10.13.0.0/24 的 OMP 路由';
        },
      },
    ],
    hints: [
      'Branch-3：show sdwan control connection-history，錯誤碼 CTORGNMMIS 是憑證的 organization-name 對不上。system → organization-name LinkUp-Lab（大小寫要一樣）。',
      '再看一次是 CRTREJSER：Validator 拒絕了這個序號。點 Manager →「WAN Edge 清單」，把 Branch-3 的序號從 staging 改成 valid。',
      '控制連線與 BFD 都起來了，可是總部學不到 10.13.0.0/24：Branch-3 的 LAN 還在 VPN 0。interface GigabitEthernet0/0/1 → vrf forwarding 10 → ip address 10.13.0.1 255.255.255.0（改 VRF 會清掉位址）。',
    ],
    solve(s) {
      s.answers = { first: 'val' };
      cfg(s, 'b3', ['system', `organization-name ${ORG}`, 'exit', 'interface GigabitEthernet0/0/1', 'vrf forwarding 10', 'ip address 10.13.0.1 255.255.255.0', 'exit']);
      s.devices.mgr.sdwc.edges.find((x) => x.serial === serialOf(s.devices.b3)).state = 'valid';
      recompute(s);
    },
    recap: [
      'WAN Edge 上線的順序：Validator（organization-name、序號在 Manager 的清單而且是 valid）→ Controller 與 Manager。錯誤碼在 show sdwan control connection-history。',
      'TLOC 之間用 BFD 建 IPsec 通道；OMP 只發布服務 VPN 的網段（code m，下一站是對面的 system-ip）。LAN 留在 VPN 0，別的據點永遠學不到。',
    ],
  },
];
