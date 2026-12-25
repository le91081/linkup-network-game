# LinkUp — 從一條網路線到資料中心

親手接線、親手設定，讓封包抵達目的地的網路工程解謎遊戲。
three.js 負責 3D 場景，設定頁面是 HTML，底層是一套自己寫的網路模擬引擎。

## 執行

```bash
npm install
npm run dev      # http://localhost:5173
npm test         # 引擎測試：每一關的參考解法、負面案例、題庫與知識庫的資料
npm run lint     # ESLint
npm run test:e2e # Playwright：在真的瀏覽器裡操作一輪（約 14 分鐘，用電腦上已安裝的 Chrome）
npm run build    # 輸出到 dist/
```

視窗寬度至少要 900 像素（版面以 1024×768 以上為準）。進度存在瀏覽器裡，網址加上 `?profile=名稱` 是另一份進度。

## 怎麼玩

- 每一關是一個還沒完成、或被改壞的網路：在設備之間拖曳接線，點設備打開設定頁面（圖形介面，或和真實設備同樣語法的命令列），再按「執行測試」。
- 測試沒過會說出卡在哪一台設備、哪一層、為什麼；下方的封包追蹤一站一站列出封包走到哪裡、在哪裡被丟掉。
- 每一關有學習筆記、二到六個提示（大多是三個；看一個少一顆星）與參考解法；Ctrl + Z / Y 復原與重做，按 ? 看快捷鍵。
- 模擬有時鐘：STP 的收斂、OSPF 的 Dead timer、DHCP 的租約、VPN 的協商都要等，可以加速。

## 內容

22 章 238 關，從家裡的第一條網路線到 GPU 叢集。每一章在教什麼見 [docs/levels.md](docs/levels.md)。

| 章 | 關數 | 主題 |
| --- | --- | --- |
| 1 家用網路 | 5 | 接線與 IP、交換器、DHCP、PPPoE / NAT / DNS、連接埠轉發與兩層 NAT |
| 2 小型辦公室 | 6 | 固定 IP、VLAN、Trunk、跨 VLAN 路由、IOS 與 RouterOS 的撥接與 NAT |
| 3 企業網路 | 7 | 防火牆政策與 DMZ、靜態路由、靜態 NAT 與位址池、hairpin、郵件、DNS 轉送器 |
| 4 資料中心 | 14 | ToR 與 SVI、Spine-Leaf、光纖與收發器、Jumbo Frame、電力與 UPS、breakout、負載平衡器、vPC、Fibre Channel、UCS 與 Intersight、韌體升級與備份 |
| 5 無線網路 | 7 | SSID 與加密、PoE 與頻道、訪客網路、頻道寬度與 DFS、6 GHz、入口網頁、mesh |
| 6 網路安全 | 27 | DHCP Snooping、Port Security、ACL、DAI、802.1X、VLAN hopping、Private VLAN、ZBF、NGFW、DoS、DNSSEC、DoH 與沙箱、郵件過濾、Flowspec、MACsec 與 TrustSec |
| 7 VPN 與廣域備援 | 20 | IPsec、SSL-VPN、雙線路備援、GRE / VTI / DMVPN、NAT-T、SD-WAN、MPLS L3VPN、Metro Ethernet、Cisco SD-WAN |
| 8 高可用與進階路由 | 17 | STP、EtherChannel、HSRP / VRRP / GLBP、DHCP Relay、OSPF、VLSM、BFD、防火牆 HA、MST、堆疊、UDLD、GLBP 的權重、FortiGate Active-Active |
| 9 IPv6 | 12 | 位址與 SLAAC、雙協定、DHCPv6、OSPFv3、EIGRP for IPv6、RIPng、IPv6 ACL、RA Guard、Prefix Delegation、NAT64 |
| 10 故障排除 | 17 | 網路已經設定好但被改壞了：IP 衝突、Trunk、路由與 NAT、雙工、OSPF 鄰居、STP、VPN、DNS、廣播風暴、VTP（版本 3、pruning）、Junos、AOS-CX、Wi-Fi |
| 11 維運與管理 | 18 | 備份與韌體、SSH、SNMP、設定封存、憑證、NetFlow、NTP 與 Syslog、AAA、帶外管理、Linux、DNS 的區域轉送 |
| 12 語音與 QoS | 5 | IP 電話、語音 VLAN、LLQ 與整形、PoE 預算、網路攝影機 |
| 13 進階路由 | 15 | OSPF 多區域與 stub / NSSA、網路類型（point-to-multipoint）、eBGP 與 iBGP、重分配、政策路由、VRF、EIGRP（stub、named mode、stuck in active）、RIP、PIM |
| 14 無線控制器與無線環境 | 7 | CAPWAP、牆面衰減、漫遊、控制器備援、FlexConnect、Wi-Fi 7 |
| 15 網路自動化 | 8 | RESTCONF、Ansible、Catalyst Center、NETCONF、範本、用 Git 管理設定、Python、SD-Access |
| 16 雲端網路 | 5 | VPC、安全群組與網路 ACL、負載平衡器、peering 與 Transit Gateway、Terraform |
| 17 虛擬化 | 6 | vSwitch、VRF、Docker、NIC teaming、vMotion |
| 18 封包實驗室 | 5 | 觀察題：封裝、MAC 學習、廣播網域、TCP 交握、NAT |
| 19 進階實作 | 9 | CCNP 等級：route reflector、BGP 流量工程、MPLS extranet、EIGRP、雙向重分配、RSPAN、CoPP、EEM |
| 20 專家情境 | 2 | 多張工單的總驗收：企業骨幹、服務供應商骨幹 |
| 21 大型資料中心 | 10 | eBGP underlay、超額訂閱、不中斷的維護、VXLAN、BGP EVPN、Ansible 範本、ESI 多重歸屬、Nexus Dashboard、multi-site、ACI |
| 22 AI 資料中心 | 9 | rail 的接法、四張網路、無損乙太網路、ECMP 雜湊、400G 的線、電力、儲存網路、多租戶、三相 PDU |

## 學習工具

- **知識庫**（K 鍵）：214 則觀念與技術的說明，分 12 類；關卡文字裡的名詞可以直接點開，每一關列出會用到的觀念。
- **題庫**：353 題觀念題（含複選題）加上隨機的子網路計算題；答錯的進錯題本，照間隔重複排程。
- **證照地圖**：CCNA、Network+、Security+、CCNP ENCOR / ENARSI、CCIE Enterprise Infrastructure、CCNP Data Center (DCCOR) 的條目對應到關卡，看得到進度與缺口。
- **學習路線**：九條依目的排好順序的路線（新手入門、CCNA 重點、故障排除實戰、資料中心與雲端…）。
- **模擬考與故障演練**：限時的 CCNA / Network+ 模擬考；故障演練把做好的網路隨機改壞，讓你找出原因。
- **自由模式**：自己擺設備、接線、設定，可以存成自訂關卡、匯出與匯入。

## 模擬的設備

Cisco IOS / IOS XE（Catalyst、ISR）、NX-OS（Nexus）、MDS（Fibre Channel）、UCS 與 Intersight、ACI、Cisco SD-WAN、Nexus Dashboard、FortiGate、Juniper Junos、Aruba AOS-CX、MikroTik RouterOS、無線控制器與基地台、F5 BIG-IP、Linux 主機與伺服器、ESXi 與 Docker、雲端的 VPC、GPU 伺服器。
行為、預設值、計時器、錯誤訊息與指令語法以真實設備為準；不得不簡化的地方列在 [docs/limits.md](docs/limits.md)。

## 文件

| 文件 | 內容 |
| --- | --- |
| [PLAN.md](PLAN.md) | 還要做的：正在做的、排好要做的、等決定的、暫時不做的 |
| [docs/status.md](docs/status.md) | 功能總表：每一項功能做了什麼、在哪幾關練得到 |
| [docs/history.md](docs/history.md) | 實作紀錄：每個階段做了什麼、為什麼做 |
| [docs/design.md](docs/design.md) | 大型資料中心、AI 資料中心、SD-Access、ACI、Intersight 的設計與查證過的語法 |
| [docs/features.md](docs/features.md) | 功能細節：操作方式、設備的行為、計時與數字 |
| [docs/cli.md](docs/cli.md) | 各種設備支援的指令 |
| [docs/levels.md](docs/levels.md) | 每一章在教什麼、每一關的清單、證照的對照 |
| [docs/limits.md](docs/limits.md) | 模擬的範圍與簡化 |
| [docs/development.md](docs/development.md) | 瀏覽器端測試、發佈（Artifact、GitHub Pages）、存檔格式、程式結構 |

## 程式結構

```
src/engine/   模擬引擎：不依賴瀏覽器，可以直接用 Node 測試
src/levels/   關卡：設備、初始設定、任務目標、提示、參考解法
src/data/     題庫、證照對照表、學習路線、知識庫
src/scene/    three.js 場景：設備模型、網路線、封包動畫
src/ui/       設定面板、終端機與 CLI、任務面板、知識庫、測驗
test/         引擎測試：每一關套用參考解法，加上負面案例
e2e/          Playwright 瀏覽器端測試
```

新增關卡：在 `src/levels/` 加一筆（`setup()`、`objectives`、`hints`、`solve()`），在 `src/data/certs.js` 補上對應的考試條目，執行 `npm run levels:manifest`（瀏覽器依章節延遲載入用的關卡清單），跑 `npm test`。補進既有章節的關卡要排在那一章的最後，前面的編號才不會變。
