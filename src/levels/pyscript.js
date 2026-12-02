// 第十五章補充：看懂、修好同事的 Python 腳本 —— requests 呼叫 RESTCONF、讀 Traceback、dict 與 list、HTTP 狀態碼
import { makeDevice as D, makeState } from '../engine/model.js';
import { iosSession } from '../engine/ios.js';
import { runPyFile } from '../engine/python.js';
import { recompute } from '../engine/sim.js';
import { dev } from './util.js';

const RC = { user: 'netauto', pass: 'Aut0mate!26' };
const FILE = 'check_links.py';
const BRS = [['br1', 'BR-1', '10.20.0.1'], ['br2', 'BR-2', '10.20.0.2'], ['br3', 'BR-3', '10.20.0.3']];

export const SCRIPT = `#!/usr/bin/env python3
"""每天早上的介面稽核：找出「有開、卻沒有通」的介面，說明改成 CHECK-LINK-DOWN

用 RESTCONF 讀三台分公司路由器的介面狀態（ietf-interfaces），
有問題的介面用 PATCH 改說明，值班的人 show interfaces description 一眼就看得到。
"""
import requests
import urllib3

urllib3.disable_warnings()  # 設備的 HTTPS 用的是自己簽的憑證

USER = "${RC.user}"
PASSWORD = "${RC.pass}"
HEADERS = {
    "Accept": "application/yang-data+json",
    "Content-Type": "application/json",
}

routers = [
    {"name": "BR-1", "ip": "10.20.0.1"},
    {"name": "BR-2", "ip": "10.20.0.2"},
    {"name": "BR-3", "host": "10.20.0.3"},
]


def get_interfaces(ip):
    """讀出一台設備每個介面的狀態"""
    url = f"https://{ip}/restconf/data/ietf-interfaces:interfaces-state"
    r = requests.get(url, auth=(USER, PASSWORD), headers=HEADERS, verify=False)
    r.raise_for_status()
    return r.json()["ietf-interfaces:interfaces-state"]["interface"]


def mark(ip, name):
    """把介面的說明改成 CHECK-LINK-DOWN"""
    url = f"https://{ip}/restconf/data/ietf-interfaces:interfaces/interface={name}"
    body = {"ietf-interfaces:interface": {"name": name, "description": "CHECK-LINK-DOWN"}}
    r = requests.patch(url, auth=(USER, PASSWORD), headers=HEADERS, json=body, verify=False)
    print(f"  {name}: PATCH {r.status_code}")


found = 0
for router in routers:
    print(f"== {router['name']} ==")
    for intf in get_interfaces(router["ip"]):
        if intf["admin-status"] == "up" and intf["oper-status"] == "down":
            found += 1
            mark(router["ip"], intf["name"])

print(f"共 {found} 個介面有開卻沒有通")
`;

/** 三個錯都修好的版本（solve 用） */
const fixed = (src) => src
  .replace('"Content-Type": "application/json"', '"Content-Type": "application/yang-data+json"')
  .replace('{"name": "BR-3", "host": "10.20.0.3"}', '{"name": "BR-3", "ip": "10.20.0.3"}')
  .replace('interfaces/interface={name}"', 'interfaces/interface={name.replace(\'/\', \'%2F\')}"');

const typeIn = (s, id, lines) => { const S = iosSession(() => s.devices[id], () => s); for (const l of lines) S.exec(l); };
/** 某台路由器的介面：有開、卻沒有通（和腳本用 RESTCONF 看到的一樣） */
const downUp = (d, i) => !i.shut && !(i.rt && i.rt.link);

export const LEVELS116 = [
  {
    id: 'l223', chapter: 15, title: '交接下來的 Python 腳本', subtitle: 'Python：requests 與 RESTCONF、dict 與 list、讀懂 Traceback、HTTP 狀態碼',
    tags: ['Python', 'requests', 'RESTCONF', 'JSON', 'Traceback'],
    brief: `離職的同事留下一支 ${FILE}：每天早上用 RESTCONF 檢查三台分公司路由器，把「有開、卻沒有通」的介面說明改成 CHECK-LINK-DOWN，值班的人一看就知道哪條線要去看。交接單上寫「應該可以跑」，可是今天早上執行就噴了一大段錯誤。請讓它從頭跑到尾、把該標的介面都標上，而且不能標錯。`,
    given: [
      ['自動化工作站', `10.20.0.50 ·「Python」分頁可以編輯與執行 ${FILE}（終端機的 python3 ${FILE} 也一樣）`],
      ['分公司路由器', 'BR-1 10.20.0.1 · BR-2 10.20.0.2 · BR-3 10.20.0.3（ISR 4331，IOS XE）· Gi0/0/0 是管理網段'],
      ['RESTCONF 帳號', `${RC.user} / ${RC.pass}（privilege 15）`],
      ['規範', '說明要由腳本用 RESTCONF 改（不是登入設備手動下 description）；被關掉 (shutdown) 的介面不算問題，不要標'],
    ],
    learn: [
      { t: '一支腳本的零件', d: 'import 載入別人寫好的模組（requests 呼叫 HTTP API）；大寫的 USER、HEADERS 是設定值；routers 是一個 list（[ ]），裡面每一項是一個 dict（{ "鍵": 值 }）；def 定義函式，return 把結果交回去；for 一項一項處理，if 判斷要不要做。Python 用縮排表示區塊：冒號後面縮排的那幾行屬於它。' },
      { t: 'Traceback 從最後一行讀起', d: '最後一行是例外的種類與訊息，往上是一層一層的呼叫：最下面的 File … line N 是真正出錯的那一行，上面是呼叫它的地方。KeyError：dict 裡沒有這個鍵；NameError：名稱打錯或還沒定義；TypeError：型態不對（例如字串加數字）；HTTPError：設備回了 4xx / 5xx；ConnectionError：根本沒連上。SyntaxError、IndentationError 是執行之前就發現的，一行都還沒跑。' },
      { t: 'JSON 到了 Python', d: 'r.json() 把回應的 JSON 轉成 Python 的資料：物件變 dict、陣列變 list、true 變 True、null 變 None。取值一層一層走：外層是 dict 用 ["鍵"]，是 list 用 [索引] 或 for。鍵不存在會 KeyError；不確定有沒有的鍵可以用 .get("鍵")，沒有就回傳 None。' },
      { t: 'HTTP 狀態碼與 raise_for_status', d: '200 有資料、201 建立了、204 改好了（沒有內容）；401 帳號密碼、404 網址不存在、415 Content-Type 不對。requests 不會因為 4xx 就停下來：要呼叫 r.raise_for_status() 才會丟出 HTTPError；沒有呼叫的請求，要自己看 r.status_code。RESTCONF 寫入要 Content-Type: application/yang-data+json（不是 application/json）。' },
      { t: '網址裡的 /', d: 'RESTCONF 的網址就是資料的路徑，「/」是一層一層的分隔。介面名稱 GigabitEthernet0/0/2 裡的「/」要寫成 %2F，不然設備會以為是更深一層的路徑：name.replace("/", "%2F")，或 urllib.parse.quote(name, safe="")。' },
    ],
    setup() {
      const br = (id, name, ip, pos, init) => D('isr4331', id, {
        name, host: name, pos,
        init(d) {
          Object.assign(d.ifaces[0], { ip, mask: '255.255.255.0' });
          Object.assign(d.mgmt, { user: RC.user, pass: RC.pass, http: false, https: true, restconf: true });
          init(d);
        },
      });
      const s = makeState([
        D('laptop', 'auto', { name: '自動化工作站', host: 'netops-ws', pos: [-8, 4], ip: '10.20.0.50', gw: '' }),
        D('sw8', 'sw', { name: 'MGMT Switch', pos: [0, 0] }),
        br('br1', 'BR-1', '10.20.0.1', [-7, -6], (d) => {
          Object.assign(d.ifaces[1], { ip: '172.16.1.1', mask: '255.255.255.252', desc: 'WAN-MPLS' });
          Object.assign(d.ifaces[2], { ip: '172.16.11.1', mask: '255.255.255.252', desc: 'WAN-LTE' }); // 線被拔掉了，但介面是開著的
        }),
        br('br2', 'BR-2', '10.20.0.2', [0, -8], (d) => {
          Object.assign(d.ifaces[1], { ip: '172.16.2.1', mask: '255.255.255.252', desc: 'WAN-MPLS' });
          Object.assign(d.ifaces[2], { shut: true, desc: 'SPARE' }); // 沒有用的介面：關掉的，不算問題
          d.mgmt.restconf = false; // 換過主機板，RESTCONF 沒有設回來
        }),
        br('br3', 'BR-3', '10.20.0.3', [7, -6], (d) => {
          Object.assign(d.ifaces[1], { ip: '172.16.3.1', mask: '255.255.255.252', desc: 'WAN-MPLS' }); // 線被拔掉了
          Object.assign(d.ifaces[2], { ip: '172.16.13.1', mask: '255.255.255.252', desc: 'WAN-LTE' });
        }),
        D('sw8', 'mpls', { name: 'WAN 交接', pos: [0, -13] }),
      ], [['auto:eth0', 'sw:1'], ['br1:Gi0/0/0', 'sw:2'], ['br2:Gi0/0/0', 'sw:3'], ['br3:Gi0/0/0', 'sw:4'],
        ['br1:Gi0/0/1', 'mpls:1'], ['br2:Gi0/0/1', 'mpls:2'], ['br3:Gi0/0/2', 'mpls:3'], ['br2:Gi0/0/2', 'mpls:4']]);
      s.devices.auto.py = { main: FILE, files: { [FILE]: SCRIPT }, orig: { [FILE]: SCRIPT } };
      return s;
    },
    objectives: [
      {
        type: 'ask', id: 'http404', label: `第一次執行 ${FILE}，Traceback 的最後一行是 requests.exceptions.HTTPError: 404 Client Error: Not Found for url: https://10.20.0.2/restconf/data/…。這代表什麼？`,
        tip: '先在 Python 分頁按「執行」看看完整的輸出：BR-1 有處理到嗎？錯誤是在哪一行、哪一台發生的？',
        options: [
          { v: 'net', t: '腳本連不到 BR-2（網路不通）', why: '連不上的話是 requests.exceptions.ConnectionError，根本不會有 HTTP 狀態碼。404 是 BR-2 回答的，代表網路是通的。' },
          { v: 'path', t: 'BR-2 回答了，但它說沒有這個網址：在 BR-2 上找不到這個 RESTCONF 路徑' },
          { v: 'auth', t: '帳號或密碼錯了', why: '帳號密碼錯是 401 Unauthorized，不是 404。' },
          { v: 'syntax', t: '腳本有語法錯誤', why: '語法錯誤（SyntaxError）在執行之前就會被發現，一行都不會跑；這裡 BR-1 已經處理完了，錯誤發生在執行到 BR-2 的時候。' },
        ],
        answer: 'path',
        explain: 'HTTPError 是 raise_for_status() 丟出來的：設備有回應，只是狀態碼是 4xx / 5xx。404 = 網址不存在：BR-2 沒有啟用 RESTCONF 的話，/restconf 底下的路徑都不存在。',
      },
      {
        type: 'ask', id: 'types', label: 'get_interfaces() 回傳的是什麼？「for intf in get_interfaces(…)」的 intf 又是什麼？',
        tip: '看 get_interfaces 最後一行：r.json() 之後先取 ["ietf-interfaces:interfaces-state"]，再取 ["interface"]。也可以在腳本裡加一行 print(type(intf), intf) 跑跑看。',
        options: [
          { v: 'str', t: '一個 JSON 字串；intf 是其中的一個字元', why: 'r.json() 已經把 JSON 轉成 Python 的 dict / list 了，後面才能用 ["鍵"] 取值。' },
          { v: 'list', t: '一個 list；每一個 intf 是一個介面的 dict（name、admin-status、oper-status…）' },
          { v: 'dict', t: '一個 dict；intf 是它的鍵（介面名稱）', why: '["interface"] 取出來的是 YANG 的 list，在 JSON 是陣列，到了 Python 就是 list；所以後面可以寫 intf["admin-status"]。' },
          { v: 'resp', t: 'requests 的 Response 物件', why: 'Response 是 r 本身；r.json() 之後再用 [ ] 取值，拿到的已經是資料了。' },
        ],
        answer: 'list',
        explain: 'JSON 的陣列到了 Python 是 list，物件是 dict。interfaces-state 的 interface 是一個介面一項的 list，for 每次拿到一個介面的 dict，所以 intf["admin-status"] 取得到值。',
      },
      {
        type: 'check', label: 'BR-2 的 RESTCONF 啟用了（只走 HTTPS，不開未加密的 ip http server）',
        test(s) { const m = dev(s, 'br2').mgmt; return m.http ? 'BR-2 開了未加密的 ip http server：RESTCONF 只要 HTTPS（no ip http server）' : !m.https ? 'BR-2 沒有 HTTPS（ip http secure-server）' : m.restconf || 'BR-2 還沒有啟用 RESTCONF（configure terminal → restconf）'; },
      },
      {
        type: 'check', label: `${FILE} 從頭跑到尾：最後一次執行的結束代碼是 0，三台都檢查到了`,
        test(s) {
          const L = (dev(s, 'auto').py || {}).last;
          if (!L || L.file !== FILE) return `還沒有執行過 ${FILE}（Python 分頁的「執行」，或終端機的 python3 ${FILE}）`;
          if (L.rc !== 0) return `最後一次執行停在 ${L.exc || '錯誤'}（結束代碼 ${L.rc}）：看 Traceback 的最後一行`;
          const miss = BRS.filter(([, n]) => !L.out.includes(`== ${n} ==`)).map(([, n]) => n);
          return miss.length ? `輸出裡沒有 ${miss.join('、')}：腳本要檢查三台` : true;
        },
      },
      {
        type: 'check', label: '有開卻沒有通的介面都由腳本標上了 CHECK-LINK-DOWN（RESTCONF 的 PATCH 成功是 204）',
        test(s) {
          const L = (dev(s, 'auto').py || {}).last;
          for (const [id, name] of BRS) {
            const d = dev(s, id);
            for (const i of d.ifaces.filter((x) => x.bind.t === 'port')) {
              if (!downUp(d, i) || i.desc === 'CHECK-LINK-DOWN') continue;
              const full = i.label.replace(/^Gi/, 'GigabitEthernet');
              const last = L && L.calls.filter((c) => c.method === 'PATCH' && c.dev === id).pop();
              const path = last ? last.url.replace(/^https:\/\/[^/]+/, '') : '';
              const why = !last ? '腳本還沒有對它送出 PATCH'
                : last.status === 404 && /interface=[^/]*\//.test(path) ? `腳本的 PATCH 回了 404 Not Found：網址是 ${path}，介面名稱裡的「/」在網址裡是路徑的分隔，要寫成 %2F`
                  : last.status === 415 ? '腳本的 PATCH 回了 415 Unsupported Media Type：RESTCONF 寫入要 Content-Type: application/yang-data+json（不是 application/json）'
                    : `腳本的 PATCH 回了 ${last.status}`;
              return `${name} 的 ${full} 有開卻沒有通，說明還不是 CHECK-LINK-DOWN：${why}`;
            }
          }
          const api = (s.dyn && s.dyn.api) || [];
          const byApi = ['br1', 'br3'].every((id) => api.some((x) => x.from === 'auto' && x.dev === id && x.method === 'PATCH' && x.status === 204));
          const marked = BRS.some(([id]) => dev(s, id).ifaces.some((i) => i.desc === 'CHECK-LINK-DOWN'));
          if (!marked) return '還沒有任何介面被標上 CHECK-LINK-DOWN';
          return byApi || '說明要由腳本用 RESTCONF 的 PATCH 改（不是登入設備手動下 description）';
        },
      },
      {
        type: 'check', label: '沒有標錯：被關掉的介面、通的介面，說明都沒有被改成 CHECK-LINK-DOWN',
        test(s) {
          for (const [id, name] of BRS) {
            const d = dev(s, id);
            const bad = d.ifaces.find((i) => i.bind.t === 'port' && i.desc === 'CHECK-LINK-DOWN' && !downUp(d, i));
            if (bad) return `${name} 的 ${bad.label.replace(/^Gi/, 'GigabitEthernet')} ${bad.shut ? '是關掉的（admin-status down）' : '是通的'}，卻被標上了 CHECK-LINK-DOWN：if 的條件要同時看 admin-status 與 oper-status`;
          }
          return true;
        },
      },
    ],
    hints: [
      `Python 分頁按「執行」。Traceback 從最後一行讀：HTTPError 404 是 BR-2 回答「沒有這個網址」—— BR-2 沒有啟用 RESTCONF。BR-2 的 CLI：configure terminal → restconf。`,
      '再執行一次：KeyError: \'ip\' 發生在 router["ip"]，而 routers 裡 BR-3 那一個 dict 的鍵寫成了 "host"。改成 "ip"。',
      '跑完了，可是 PATCH 都回 415 Unsupported Media Type：HEADERS 的 Content-Type 要改成 application/yang-data+json。再跑一次變成 404：網址裡介面名稱的「/」要寫成 %2F（interface={name.replace("/", "%2F")}）。成功的 PATCH 是 204。',
    ],
    solve(s) {
      s.answers = { http404: 'path', types: 'list' };
      typeIn(s, 'br2', ['enable', 'configure terminal', 'restconf', 'end']);
      const p = s.devices.auto.py;
      p.files[FILE] = fixed(p.files[FILE]);
      recompute(s);
      runPyFile(s, 'auto', FILE);
    },
    recap: [
      'Traceback 從最後一行讀：例外的種類說明是哪一類問題（KeyError：資料裡沒有這個鍵、HTTPError：設備回了 4xx / 5xx、ConnectionError：沒連上、SyntaxError：還沒開始執行），最下面的 File … line N 是出錯的那一行。',
      'r.json() 之後就是 Python 的 dict 與 list；requests 只有 raise_for_status() 才會因為 4xx 停下來，其他時候要自己看 status_code。RESTCONF 寫入要 Content-Type: application/yang-data+json，名稱裡的 / 要寫成 %2F。',
    ],
  },
];
