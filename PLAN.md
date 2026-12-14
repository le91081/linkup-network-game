# LinkUp 功能規劃

最後更新：2026-12-14

README 說明怎麼跑、怎麼玩；這份文件說明整體要做到什麼、做到哪裡、還差什麼。每一項功能的行為細節、指令與簡化的地方在 [docs/](docs/)。
每完成或新增一項功能，請同時更新這裡。

## 現況

| 項目 | 現況 |
| --- | --- |
| 階段 | 第 19 節的前 63 個階段全部完成，第 64 階段（模擬更接近真的設備）還在一項一項加；第 20、21 節的設計全部做完 |
| 內容 | 22 章 231 關、知識庫 208 則（12 類）、題庫 297 題、證照對照表 7 種 |
| 測試 | 引擎測試、ESLint、970 個瀏覽器端測試全部通過 |
| 還沒做的 | 集中在「還可以做的」：第 64 階段接下來要做的主機指令、遊戲系統暫停的部分（⏸）；不得不簡化的地方在 [docs/limits.md](docs/limits.md) |

## 目標與原則

讓玩家用和真實設備相同的操作（接線、圖形介面、命令列）把網路架起來、把壞掉的網路修好，學到的東西可以直接用在工作和證照考試上。

1. **貼近真實**：行為、預設值、計時器、錯誤訊息與指令語法都以真實設備為準。不得不簡化的地方要寫進 [docs/limits.md](docs/limits.md)，不能默默省略。
2. **一份設定、多種操作方式**：圖形介面、CLI、關卡的參考解法改的都是同一份設定，結果必須一致。
3. **失敗要說得出原因**：測試沒過時，要指出卡在哪一台設備、哪一層、為什麼。
4. **引擎不依賴瀏覽器**：`src/engine/` 的每一項行為都要能用 Node 測試，新功能要附測試。
5. **對照證照大綱**：關卡與題庫對應到 CCNA、Network+、Security+ 的條目，缺口要看得見。

## 這份文件的寫法

1. 功能表（第 1 – 16 節）的欄位固定是「功能｜狀態｜說明｜關卡」。
2. 「說明」只寫做了什麼：重點之間用「；」分開，句尾不加句號，不寫「已完成」（狀態欄已經表示）。
3. 關卡編號只寫在「關卡」欄（例如 10-16、7-7 – 7-11）；沒有對應的關卡寫「—」。
4. 還沒做的部分不寫在各節裡，集中在「還可以做的」。
5. 空的格子寫「—」；指令與設定用 `等寬字`，表格裡的直線寫成 `\|`。
6. 新的階段加在第 19 節的最後一列；第 17 節的關卡清單由資料產生（一關一個「編號 標題」），照遊戲裡的順序。

## 狀態圖例

| 標記 | 意思 |
| --- | --- |
| ✅ | 已完成，有測試涵蓋 |
| 🟡 | 部分完成，缺的部分寫在「還可以做的」 |
| ⬜ | 尚未開始 |
| ⏸ | 暫時不做（依使用者的決定，之後再評估） |

## 總覽

數字是各節表格的列數，只代表項目的多寡，不代表工作量（「BGP」和「音效」都算一列）。

| 領域 | ✅ | 🟡 | ⬜ | ⏸ |
| --- | --- | --- | --- | --- |
| 1. 實體層與接線 | 15 | 0 | 0 | 0 |
| 2. 第二層：交換 | 17 | 0 | 0 | 0 |
| 3. 第三層：路由 | 22 | 0 | 0 | 0 |
| 4. IP 服務 | 61 | 0 | 0 | 0 |
| 5. 網路安全 | 22 | 0 | 0 | 0 |
| 6. VPN 與廣域網路 | 14 | 0 | 0 | 0 |
| 7. 無線網路 | 12 | 0 | 0 | 0 |
| 8. IPv6 | 10 | 0 | 0 | 0 |
| 9. 高可用 | 16 | 0 | 0 | 0 |
| 10. 時間、效能與流量 | 12 | 0 | 0 | 0 |
| 11. 設備管理與維運 | 19 | 0 | 0 | 0 |
| 12. 自動化、雲端與虛擬化 | 9 | 0 | 0 | 0 |
| 13. 設備型錄 | 14 | 0 | 0 | 0 |
| 14. 遊戲系統 | 19 | 0 | 0 | 5 |
| 15. 介面與體驗 | 18 | 0 | 0 | 0 |
| 16. 工程品質 | 9 | 0 | 0 | 0 |
| **合計** | **289** | **0** | **0** | **5** |

範圍的調整（2026-11-22）：第 14 節遊戲系統還沒做完的項目暫時不做（⏸）；手機與平板、多語系、無障礙、淺色主題不在規劃內。

## 還可以做的

各節的表格只寫做了什麼；還沒做的集中在這裡。

| 領域 | 項目 | 備註 |
| --- | --- | --- |
| 主機的終端機（第 64 階段） | 接著照順序：`ss`、`ps` / `uptime` / `free` / `who` / `w`、`lsb_release` / `hostnamectl`、`journalctl`、`iptables` / `nft` / `ufw`、`lsof`、`nmap` | 照 Ubuntu 24.04 的版本與原始碼；做完一項就搬到第 4 節的表格、補第 19 節第 64 列 |
| 遊戲系統（⏸） | 成就、預算與採購、帳號與雲端存檔、多人、關卡編輯器補齊（學習卡、已知資訊、設定檢查目標） | 依使用者的決定暫時不做 |

---

## 1. 實體層與接線

| 功能 | 狀態 | 說明 | 關卡 |
| --- | --- | --- | --- |
| 線材種類與距離上限 | ✅ | Cat6 銅纜、DAC、多模光纖 (OM4 + SR)、單模光纖 (OS2 + LR)；超過距離就沒有燈號 | 4-3 |
| 連接埠型式 | ✅ | RJ45、SFP+ / SFP28、QSFP28，線材要和連接埠相符 | 4-1、4-3 |
| 速率與雙工協商 | ✅ | 自動協商、寫死 `speed` / `duplex`、duplex mismatch、兩端速率寫死成不同值時連線建立不起來 | 10-4 |
| PoE 供電 | ✅ | 只有 PoE 埠能供電；依等級保留瓦數、Cisco 的電話與 AP 用 CDP（AP 也可以用 LLDP）協商實際用量、`%ILPOWER` 的供電與拒絕紀錄、交換器的總預算、`power inline never`、`show power inline`；受電設備插電後才開機，交換器重開它們也跟著重開；802.3bt（Class 5 – 6）：Catalyst 9300-24U 的 UPOE 埠每埠 60 W，出廠是 802.3at 模式（只認得到 Class 4，Class 6 的基地台降級成 30 W、用低功率模式開機、關掉 6 GHz），`hw-module switch 1 upoe-plus`（先問、確認後斷電重開）切到 802.3bt 模式 | 5-2、12-1、12-3 |
| 設備電源、介面 shutdown | ✅ | 任何設備可以關機，介面可以停用，錯誤訊息會指出是哪一台 | 10-2 |
| 連線狀態與原因 | ✅ | 點網路線可以看線材、距離、協商結果與斷線原因 | 1-1、10-2 |
| 線路故障 | ✅ | 故障演練會切斷指定的線路；線對斷掉的網路線會自動降到 100 Mbps（寫死 1000 時連不起來）；光纖的接頭髒了會讓收到的光太弱：燈還亮著，但有 CRC 錯誤、會掉封包；網路線接觸不良：每分鐘斷幾秒（%LINK-3-UPDOWN 的 flapping）、連著的時候有 CRC 錯誤，背景流量也會讓 CRC 一直增加 | 4-5、10-11 |
| 介面計數器 | ✅ | 由真正跑過的訊框累積：封包數、位元組、廣播 / 多點傳送、CRC、runt、碰撞、late collision；背景有 BPDU、CDP、OSPF Hello、VRRP；`show interfaces`、`clear counters`、`netstat -e`、FortiGate 的 `diagnose hardware deviceinfo nic` | 4-5、10-9、10-11 |
| 收發器不相容 | ✅ | 每條光纖的兩端各有一顆收發器（GLC-SX / LH、SFP-10G-SR / LR、SFP-25G-SR、QSFP-100G-SR4 / LR4 與第三方的料號），預設依線材與兩端都支援的速率挑；波長不同、收發器和光纖不配、速率不同、超過距離都連不起來；光功率預算（發射功率、每公里衰減、接頭損耗、髒污）算出 Rx，低於靈敏度有 CRC 錯誤、再低就 LOS；Cisco 交換器插第三方的收發器 → %PHY-4-UNSUPPORTED_TRANSCEIVER、err-disabled (gbic-invalid)，`service unsupported-transceiver`；`show interfaces transceiver`、`show inventory`、`show interfaces status` 的 Type；光纖的選單可以換收發器、清潔接頭 | 4-5 |
| 分歧線 (breakout) | ✅ | Nexus 的 QSFP28 埠 `interface breakout module 1 port <n> map 25g-4x \| 10g-4x`：原本的埠消失、變成 /1 – /4 子埠（各自的速率與設定），有線接著不能拆；SFP28 接 QSFP28 的錯誤訊息提示 breakout；連接埠分頁的 breakout 卡片 | 4-7、22-5 |
| Console 線與帶外管理 | ✅ | Console 線：只能遠端管理的設備（在機房裡）、筆電的「Console」分頁接 Console 線、速率不對是亂碼（9600 8N1）、接上之後就是那台的命令列；access-class 依名稱參照標準 ACL、`no permit`。帶外管理埠：Catalyst 9300 的 Gi0/0 出廠就在 Mgmt-vrf（不是交換埠、不能換 VRF），`ip route vrf Mgmt-vrf`、`ping vrf Mgmt-vrf`；設備自己的管理流量要指定 `ip tftp \| ftp source-interface`、`logging host <IP> vrf`、`ntp server vrf`，不然照全域的路由表走；設備送出的回應照來源位址所在介面的 VRF 查路由。Nexus 的 mgmt0：在 vrf management（`vrf context management` → `ip route 0.0.0.0/0 …`、`interface mgmt0` → `vrf member management` → `ip address a.b.c.d/len`）、`logging server <IP> 6 use-vrf management`、`ntp server <IP> use-vrf management`，running-config 是 NX-OS 的寫法；`line con 0` 的 `password`、`login`、`login local`、`exec-timeout`、`privilege level`（登出、逾時、重新開機之後從 Press RETURN 與使用者模式開始）；開機的前 60 秒按 BREAK 進 ROMMON 做密碼復原（`confreg 0x2142` → `reset`，交換器是按住 Mode 按鈕與 `flash_init`） | 11-11、11-12、11-15 |
| MTU 與 Jumbo Frame | ✅ | 主機網卡的 MTU（`sudo ip link set eth0 mtu 9000`、網路設定分頁）、路由器的 `mtu` / `ip mtu`、Catalyst 2960 的 `system mtu jumbo`（存檔、重新開機才生效）、Catalyst 9300 的 `system mtu`、Nexus 每個埠的 `mtu`、ESXi 的 vSwitch 與 vmk MTU；交換器收到太大的訊框當成 giant 丟掉（計數器、不回 ICMP）；`show system mtu`、`show interfaces` 的 MTU 與 giants；Jumbo Frame 讓傳輸速率從 94% 提高到 98%；FortiGate 介面的 `mtu-override` 與 `mtu`、`tcp-mss`，政策的 `tcp-mss-sender` / `tcp-mss-receiver` | 4-4、7-6、22-1 |
| err-disabled 自動復原 | ✅ | `errdisable recovery cause` / `interval`，見第 5 節 | 6-2、6-6 |
| 機櫃與配線架視圖 | ✅ | 配線架（24 埠 Cat6）：被動元件，前後同一孔直接相通、對網路是透明的（交換器直接連到另一面的設備）、只接一面沒有燈號、整條通道（跳線 + 水平佈線）超過 100 公尺不通；「配線」分頁貼標籤、看前後各接到哪裡。機櫃立面圖（頂端列的「實體配置」）：42U、U1 在最下面，點設備再點空格裝上去、搬動、下架，自動上架（配線架與交換器在上、UPS 在最下面），桌上型設備放層板；檢查 UPS 的位置（太重要放下面）、每個機櫃佔 16 A PDU 的幾 %、跨機櫃的線。樓層平面圖：牆依材質上色、設備、線路依線材上色、機櫃的位置、5 GHz / 2.4 GHz 的訊號熱圖（含穿牆衰減），滑鼠移上去量那一點的訊號 | 10-14、22-6 |
| Fibre Channel（儲存網路） | ✅ | 獨立於乙太網路的模型（engine/fc.js）：FC 的埠（32G、光纖）、MDS 交換器（VSAN、F / E / NP 埠、shutdown 預設）、主機的 HBA 與陣列的目標埠登入 (FLOGI)、FCID、同一個 VSAN 的 fabric 與 FCNS、ISL 兩端 VSAN 不同就 isolated；NPV（邊緣交換器把登入用 FDISC 轉給核心，核心要 feature npiv）；zoning（zone、zoneset、zoneset activate、default-zone permit、device-alias）；陣列的 LUN masking（igroup）；主機的 `multipath -ll`、`lsblk`、`/sys/class/fc_host`；MDS 的 CLI（`show flogi database`、`show fcns database`、`show zoneset active`、`show npv status` 等）、「Fibre Channel」分頁、主機的 HBA 卡片、陣列的 LUN 分頁 | 4-11 |

## 2. 第二層：交換

| 功能 | 狀態 | 說明 | 關卡 |
| --- | --- | --- | --- |
| Hub 與非網管交換器 | ✅ | Hub 泛洪到每一個埠、半雙工；非網管交換器形成迴圈會判定為廣播風暴 | 1-1、1-2、18-3 |
| VLAN、Access / Trunk | ✅ | Native VLAN、Allowed VLAN、`interface range` | 2-2、2-3、10-2 |
| VLAN 設定錯誤偵測 | ✅ | Trunk 對 Access、Native VLAN 不一致、兩端 Access VLAN 不同 | 10-2 |
| STP | ✅ | 每個 VLAN 一棵樹（近似 Rapid PVST+）、根橋優先權、阻擋埠 | 8-1、10-6 |
| STP 計時 | ✅ | 邊緣埠 listening + learning 共 30 秒、PortFast、交換器之間 2 秒；傳統的 PVST+（`spanning-tree mode pvst`，圖形介面的模式選單）：交換器之間的線、備援的埠接手都要 listening、learning，直接的故障 30 秒、間接的故障先等 max age 共 50 秒，`show spanning-tree` 的 `protocol ieee`、Altn BLK → LSN → LRN → FWD；Rapid PVST+ 接到傳統的鄰居（P2p Peer(STP)）Designated 埠退回用計時器；每個 VLAN 的 `hello-time`、`forward-time`、`max-age`（根橋的值才有用）；UplinkFast、BackboneFast；`show spanning-tree root`、`bridge`、`uplinkfast`、`backbonefast` | 8-1、10-11 |
| BPDU Guard、Root Guard | ✅ | 違規的埠會被擋下並說明原因 | 6-6、10-6 |
| EtherChannel | ✅ | LACP active / passive、on；兩端模式不相容、成員接到不同對端都會偵測 | 8-2、19-4 |
| ARP | ✅ | 廣播詢問、快取、逐筆逾時、介面斷線時清除、`clear arp` | 1-1、6-5、18-1 |
| MAC 位址表 | ✅ | 從實際的流量學習、300 秒過期（可調整）、斷線與生成樹拓撲改變時清除、不認得的目的 MAC 會泛洪；`show mac address-table`、`clear mac address-table dynamic`；表真的決定訊框送到哪裡：靜態項目指到別的埠、同一個 VLAN 兩張網卡用同一個 MAC（主機的 `sudo ip link set dev eth0 address`、`ethtool -P`）時送錯地方，`%SW_MATM-4-MACFLAP_NOTIF`；HSRP / VRRP 的虛擬 MAC 由 Active 的 Hello 更新 | 11-9、18-2 |
| 靜態 MAC 項目 | ✅ | `mac address-table static <MAC> vlan <V> interface <埠> \| drop`：不會老化、不會被動態學習蓋掉（MAC 偽造搬不走它），drop 丟掉那個 MAC 的訊框；MAC 位址表有容量（2960 8,192 筆、9300 32K、Nexus 92K），`show mac address-table count \| static \| interface` | 6-10 |
| CDP 與 LLDP | ✅ | 依計時器通告、鄰居表與 holdtime、LLDP 的 shutdown 通告、經過 Hub / 非網管交換器的行為、全域與每個埠的開關、`show cdp / lldp neighbors [detail]`、traffic、`clear`；Native VLAN 與雙工不一致的訊息靠 CDP；LLDP-MED 給電話語音 VLAN | 10-15、11-9、12-3 |
| DTP | ✅ | Catalyst 出廠 `dynamic auto`、`dynamic desirable`、`nonegotiate`、運作中的模式與原因、`show interfaces switchport`、`show dtp`；攻擊工具偽裝成交換器 (VLAN hopping)；Nexus 沒有 DTP | 6-8、10-13 |
| VTP | ✅ | 版本 1 / 2：server / client / transparent / off、網域名稱（NULL 的交換器加入收到的第一個網域）、密碼（不同就不同步）、configuration revision（server 每改一次加一，revision 比較大的通告整份取代 VLAN 資料庫、client 的通告也算；改網域名稱或切 transparent 歸零）；只同步 2 – 1001，通告經由 Trunk（transparent 轉送、off 不轉送）；client 不能建 VLAN；版本 3：要先有網域名稱、特權模式的 `vtp primary vlan` 做 takeover（只有 primary 能改 VLAN，secondary server 會被拒絕）、只接受同一個 Primary ID 的更新（revision 再大的陌生 primary 蓋不過來，primary server conflict）、擴充範圍的 VLAN 也同步；pruning：server 的 `vtp pruning` 整個網域一起開，Trunk 不送對面（與後面）沒有人用的 VLAN（廣播、未知單播、多點傳送都不過去、流量熱圖看得到），VLAN 1 不 prune，`switchport trunk pruning vlan`；`show vtp status`（版本 3 的 Primary ID / Description）、`show vtp password`、`show interfaces trunk` 的 not pruned；VLAN 分頁的 VTP 卡片（版本 3、primary 按鈕、pruning 開關） | 10-10、10-17 |
| Voice VLAN | ✅ | `switchport voice vlan`：資料不帶標籤、語音帶標籤；電話從 CDP 或 LLDP-MED 學到，也可以手動設定 | 12-1 |
| Private VLAN、Storm Control | ✅ | Private VLAN（Catalyst 9300、Nexus）：primary / isolated / community、host 與 promiscuous 埠、SVI 的 `private-vlan mapping`、DHCP 照樣通、`show vlan private-vlan`；2960 只有 `switchport protected`。Storm Control：`storm-control broadcast level`（頻寬的百分比）與 `action shutdown \| trap`，狂送的廣播佔掉整個 VLAN 每一段線路的頻寬並算進 broadcasts 計數器，`show storm-control`、`%STORM_CONTROL-3-FILTERED / SHUTDOWN`、err-disabled 原因 storm-control | 6-12、10-9 |
| STP 進階 | ✅ | 每個 VLAN 各自的優先權（PVST+ 的負載分擔、root primary 巨集）、MST（mode mst、區域的 name / revision / instance 對應、instance 的優先權、區域不一致時退回 CIST）、show spanning-tree mst [configuration]；BPDU Filter（介面上的 `bpdufilter enable` 等於那個埠沒有 STP，接到交換器就形成迴圈；`portfast bpdufilter default` 只套在 PortFast 的埠）、Loop Guard（`guard loop` 與 `loopguard default`：原本是 Root / Alternate 的埠收不到 BPDU 就進入 loop-inconsistent，BPDU 回來自動解除）、`portfast bpduguard default`、`show spanning-tree inconsistentports` / `summary`、`%SPANTREE-2-LOOPGUARD_BLOCK`；拓撲變更 (TC)：非 Edge 的埠開始轉送、或埠的生成樹狀態改變時，TC 傳遍那個 VLAN，每台交換器把那個 VLAN 的 MAC 清掉重學（PortFast 的埠不發 TC），`show spanning-tree [vlan <n>] detail` 有次數、多久以前、從哪個埠，以及每個埠的 BPDU 收送；UDLD：單向的光纖（一芯斷了，兩端燈號都亮）讓收不到 BPDU 的一端打開轉送造成迴圈；`udld enable`（光纖埠）/ `udld aggressive` / `udld port [aggressive \| disable]`，兩端都開才偵測得到，偵測到兩端 err-disable（原因 udld）、`udld reset`、`show udld [neighbors]`；Loop Guard 在收不到的那一端也擋得住。交換器不是直接相連：不跑 STP 的交換器 / Hub 照樣轉送 BPDU，接在同一團上的 STP 埠彼此是鄰居（另一台交換器：照常選 Designated / Alternate；同一台的兩個埠：收到自己的 BPDU，編號大的當 Backup 擋下來）、BPDU Guard 經過小交換器也會觸發、介面的 BPDU Filter 讓這種迴圈變成廣播風暴 | 8-11、8-12、8-14、8-15 |
| SPAN（連接埠鏡像） | ✅ | `monitor session` 與圖形介面；目的埠不轉送一般流量；搭配主機的封包擷取 | 19-7 |

## 3. 第三層：路由

| 功能 | 狀態 | 說明 | 關卡 |
| --- | --- | --- | --- |
| 直連、靜態、預設路由 | ✅ | 最長遮罩比對；下一站不在直連網段時會標示無效；`show ip route` 和真的 IOS 一樣依主網段分組、列出 L 路由、Gateway of last resort 與動態路由的存在時間，可以篩選協定或查單一網段 | 1-4、3-2 |
| 管理距離與浮動靜態路由 | ✅ | 同一個目的地有好幾個來源時，管理距離小的進路由表；AD 比較大的靜態路由平常不用，主線的介面斷了才接手 | 7-3、19-6 |
| 回程路由檢查 | ✅ | 去程通、回程不通時會分開說明 | 3-2、10-3 |
| 跨 VLAN 路由 | ✅ | 子介面 (router-on-a-stick)、SVI、routed port (`no switchport`) | 2-4、4-1 |
| OSPF 單一區域 | ✅ | `network` 敘述或介面上的 `ip ospf … area`、cost、`default-information originate`；鄰居建立（乙太網路要等 40 秒的 Wait timer、點對點約 4 秒）、Dead timer 40 秒 | 4-2、8-5 |
| TTL 與路徑追蹤 | ✅ | TTL 逐站遞減，起始值依作業系統（Linux 64、Cisco / FortiGate 255），ping 顯示回應真正剩下的值；主機有 `traceroute`，網際網路上的目的地在業者的閘道之後還有幾站；TTL 在路上用完的那一站回 ICMP Time Exceeded（真的封包），`ping -t <TTL>`；路由迴圈時 TTL 真的一圈一圈減到 0，`ping` 印 `Time to live exceeded`（IOS 是 `&`） | 10-3、18-1 |
| OSPF 進階 | ✅ | DR / BDR 選舉（priority、Router ID、不搶位、BDR 升上來、`clear ip ospf process`）、Router ID 在程序啟動時決定（Loopback）、Router ID 重複、`passive-interface [default]`、Hello / Dead 可調、network type（broadcast、point-to-point、point-to-multipoint：不選 DR、每個鄰居一條點對點、只通告自己的 /32、Hello / Dead 30 / 120；部分互通的網段（E-Tree、Private VLAN）上 broadcast 的 DR 選到聽不到的那一台、下一站是到不了的鄰居）、明文與 MD5 驗證、MTU 不一致卡在 EXSTART、參考頻寬、多區域與 ABR、`area range` 彙總、O IA 與 O*E2；stub / totally stubby / NSSA / totally NSSA（Hello 的選項位元要一致、ABR 送預設的 Summary LSA、`default-cost`、Type-7 的 O N1 / N2、Router ID 最大的 NSSA ABR 轉成 Type-5 並帶 forwarding address、`default-information-originate`、`no-redistribution`）；`show ip ospf` / `neighbor` / `interface` / `database` | 13-1 – 13-3、13-7、13-8、13-15 |
| ECMP（等價多路徑） | ✅ | cost 一樣的路最多 `maximum-paths` 條（預設 4）一起放進路由表；依來源與目的位址雜湊（CEF 的 per-destination），同一對位址永遠走同一條 | 13-2、21-1、22-4 |
| ICMP 細節 | ✅ | 分段與 DF、ICMP「需要分段」與 PMTUD（被 ACL 擋掉就是黑洞）、IPsec 的額外負擔（通道裡 1427）、PPPoE 1492、TCP 的 MSS 與 `ip tcp adjust-mss`、家用路由器自動調整 MSS、ACL 的 ICMP 類型（`packet-too-big`、`unreachable`、`echo`…）、`ping … size … df-bit source …`、`ping -M do -s`；Destination Unreachable 的類型：路由器的 ACL 擋掉回 administratively prohibited、沒有路由回 network unreachable、找不到主機回 host unreachable（IOS ping 的 U.U.U、traceroute 的 !A / !N / !H、Linux 的 `From <路由器> … Destination Net Unreachable`），交換器默默丟掉、FortiGate 擋掉、回程斷掉只會逾時；ICMP Redirect：路由器從同一個介面進出、下一站和來源在同一個網段時照樣轉送，同時告訴主機直接送給下一站（主機的目的地快取記 10 分鐘，`ip route get` 標 `<redirected>`），`no ip redirects` 就不送，`debug ip icmp` 印出 redirect sent；Destination Unreachable（沒有路由 / ARP 問不到 / 被 ACL 擋掉）是真的封包：照路由器的路由表送回來源（回程被 ACL 擋掉就只看到逾時），擷取得到（篩選 `icmp.type == 3`）、pcap 帶著原本封包的標頭，`debug ip icmp` 印 `host unreachable sent to …`；Time Exceeded（type 11）與 Port Unreachable（type 3 code 3）也是真的封包，ACL 的 `time-exceeded` / `port-unreachable` 對得到它們；UDP 打到沒開的埠，`dig` / `nslookup` 馬上得到 connection refused | 7-6、18-4 |
| IOS 的 `traceroute` | ✅ | 每一站三個真的 UDP 探測封包（TTL 從 1 開始加、目的埠 33434 起），靠每一站回的 Time Exceeded 與目的地的 Port Unreachable 得到結果；`source`、`probe`、`ttl <最小> <最大>`、`port`、`vrf`，IPv6 也可以；`!N` / `!H` / `!A`，unreachable 的速率限制是 `*`；ECMP 時跟著雜湊走；路由迴圈看得到同樣的幾站輪流出現；FortiGate 的 `execute traceroute` / `tracert6` 也是真的探測封包 | 10-3 |
| 主機的 `tracepath` 與 `mtr` | ✅ | `tracepath`（iputils，不用 root）：不准分段的 UDP 探測封包（目的埠 44444 起），一開始送 65535 位元組，本機回報 `[LOCALHOST] pmtu 1500`，路上回「需要分段」/ Packet Too Big 的那一站標 `pmtu N`，最後 `Resume: pmtu N hops H back B`；回程的站數從回答剩下的 TTL 回推，去回不同路標 `asymm N`；`no reply`、`!N` / `!H` / `!A`、`send failed`、`Too many hops`，`-n` / `-b` / `-l` / `-m` / `-p`、`tracepath6`。`mtr -r`（0.95 的報表）：每一站幾輪的 Loss% / Snt / Last / Avg / Best / Wrst / StDev，不回應的站是 `???`，`-c`、`-n`、`-b`、`-w`、`-u`、`-T -P`、`-f` / `-m`。ICMP 錯誤訊息回來時剩下的 TTL 照回答的設備（Cisco / FortiGate 255、Linux 與 ICMPv6 64）；擷取的細節有 Total Length 與 DF；ACI 同一個 BD 橋接不算一站；骨幹路由器（100.64.0.0/10）的回答經過另一家業者也回得來 | 1-4、7-6、9-2、19-1 |
| TCP 連不上的原因 | ✅ | 埠沒開時對方回的 RST 是真的封包（IPv4 與 IPv6）：沿著回程的路走回來，路上的 ACL（`established` 比對得到）、NAT、防火牆的連線表照樣算；擷取（`[RST, ACK] Seq=1 Ack=1 Win=0 Len=0`，篩選 `tcp.flags.reset == 1`）、pcap、封包檢視、FortiGate 的 debug flow 都看得到；RST 回不來（回程被 ACL 擋掉、沒有回程的路由）就是逾時，`traceroute -T` 的那一站是 `* * *`。會回 RST 的情況：沒有程式在聽的埠、BGP 沒有把對方設成鄰居、SSH 沒有 RSA 金鑰、NETCONF 沒開、vty 的 `access-class` 不允許、BIG-IP 沒有對應的 virtual server / self IP 的 Port Lockdown、Docker 沒有發佈的埠；FortiGate 不回。收到 RST 的連線在 NAT / 連線表裡很快清掉（IOS 60 秒、FortiGate 5 秒、家用路由器 10 秒）。主機的 `telnet` / `nc` / `curl` / `ssh` / `iperf3`（Ansible、git、Terraform、RESTCONF、檔案傳輸也是）照 Linux 的 errno：Connection refused（收到 RST）、Network is unreachable、No route to host（host unreachable、被 IOS 的 ACL 擋掉）、Permission denied（IPv6 被 ACL 擋掉）、Connection reset by peer、Connection timed out（什麼都沒收到）。IOS 介面的 `no ip unreachables` / `no ipv6 unreachables`：不回 Destination Unreachable（被 ACL 擋掉變成逾時、traceroute 的最後一站 `* * *`），IPv4 連「需要分段」也不回（PMTUD 黑洞）；`show ip interface` / `show ipv6 interface` 的 ICMP redirects、unreachables 跟著設定變 | 18-4 |
| Null0 與 NX-OS 的 ICMP unreachable | ✅ | 往 Null0 的封包（`ip route … Null0`、EIGRP / OSPF 彙總自動產生的丟棄路由）：IOS 丟掉之後回 ICMP host unreachable（真的封包：`ping` 的 `Destination Host Unreachable`、`traceroute` 的 `!H`、TCP 的 No route to host、`debug ip icmp`），`interface Null0` 這個設定模式底下只有 `[no] ip unreachables`（`no` 之後默默丟掉；看的是 Null0 自己的設定，running-config 多一段 `interface Null0`），`show interfaces Null0` / `show ip interface Null0`。Nexus（NX-OS）的介面預設不回 Destination Unreachable：沒有路由、被 ACL 擋掉都是逾時，「需要分段」也不回（PMTUD 黑洞、`tracepath` 量不到），設了 `ip unreachables` 才回；Port Unreachable 由另一個指令 `ip port-unreachable` 管（預設開著），Time Exceeded 不受影響；NX-OS 往 Null0 的不回 ICMP。Nexus 的 `show ip interface <介面>` 改成 NX-OS 的格式（`IP icmp unreachables (except port)`、`IP icmp port-unreachable`）。追蹤紀錄與終端機的提示會說是哪一種（IOS 設了 `no ip unreachables`、NX-OS 沒有設 `ip unreachables`、Null0 的設定）；知識庫的 Null0、DoS（RTBH 要配 `interface Null0` 的 `no ip unreachables`）、TCP 連不上的原因跟著補上 | — |
| TCP 連線的結束與重設 | ✅ | 做完的連線用 FIN, ACK → FIN, ACK → ACK 關掉，三個都是真的封包（IPv4 / IPv6）：擷取（`tcp.flags.fin == 1`，序號接在資料後面）、pcap（旗標 0x11）、計數器、ACL 的命中次數都算，動畫不播、追蹤紀錄一行；NAT 與防火牆的連線紀錄要看到 FIN 才變成關閉中（FIN 過不去就等閒置逾時）；SSH / Telnet 登出時也送 FIN。pcap 的序號分方向（用戶端 1000、伺服器 2000）。BIG-IP 沒有可用的成員：先完成三向交握再回 RST（真的封包），`nc -zv` 說 succeeded、`telnet` 連上就被關掉、`curl` 是 (56) Connection reset by peer；回程被擋掉就是逾時。Docker 發佈的埠對到容器裡沒在聽的埠：從別台連是 Connection refused（DNAT 進容器、容器回 RST），主機自己連 localhost 是 Connection reset by peer（docker-proxy） | 18-4、4-8、17-3 |
| SYN 的重送（連線卡住） | ✅ | SYN 沒有回答時主機的 `nc` / `telnet` / `curl` / `ssh` / `iperf3` 停在那裡：第 1、3、7、15、31、63 秒重送 SYN（真的封包、同一個來源埠），第 127 秒才印 Connection timed out；Ctrl+C 中斷（`&&` 後面的不做），選別台設備照樣在跑。擷取裡是 `[TCP Retransmission]`（`tcp.analysis.retransmission`），pcap 的序號一樣，ACL 命中次數照算，防火牆 / NAT 的連線表不多一筆；SYN-ACK 回不來的時候伺服器也重送 SYN-ACK。等的時候修好，下一次重送就連上（或被拒絕）。安全設定檔（網頁過濾等）擋下的不算卡住。快轉時補送，擷取照該送的時間排。`nc -w`、`curl --connect-timeout` / `-m`、`ssh -o ConnectTimeout`、`iperf3 --connect-timeout`；訊息照 Ubuntu 24.04（curl 8.5 的 `after … ms: Couldn't connect to server` 與 `-v` 的 errno、nc 的服務名稱、iperf3 3.16） | 18-4 |
| BGP（eBGP） | ✅ | TCP 179 的鄰居狀態（Idle / Active / OpenSent / Established）、remote-as 寫錯 (Bad Peer AS)、hold time 180 秒、路徑向量與迴圈偵測、最佳路徑（weight、local-preference、AS path、origin、MED）、route-map / prefix-list / as-path ACL、`default-originate`；雙 ISP 的轉運站問題 | 13-4、19-2、21-1 |
| iBGP 與 BGP 進階 | ✅ | iBGP（AD 200、可以隔多台路由器、Loopback 與 `update-source`，一個方向對得上就能建立）、下一站不變與 `next-hop-self`、inaccessible 的路不能當最佳路徑、遞迴查下一站、iBGP split horizon 與 BGP 黑洞、route reflector（Originator、Cluster list）、最佳路徑補上 eBGP 優先與 IGP metric、MED 只比同一個鄰居 AS、`network` 的 MED 是 IGP metric、RIB-failure、`ebgp-multihop`（真的看 TTL）與 `disable-connected-check`、community（`set community … additive`、`ip community-list standard`、`match community`、`send-community`、no-export / no-advertise、`ip bgp-community new-format`）、`redistribute bgp` 不含 iBGP 的路（`bgp redistribute-internal`）、`show ip bgp <網段>`；`allowas-in`（AS_PATH 裡可以有自己的 AS）、`as-override`（PE 把客戶的 AS 換掉） | 7-14、13-9、19-1 |
| EIGRP、RIP | ✅ | EIGRP（傳統模式 `router eigrp <AS>` 與 named mode `router eigrp <名稱>`）：`network` 與萬用遮罩、passive-interface、鄰居條件（AS、K 值、同一個子網路、MD5 驗證與 key chain；Hello / Hold 不用一致）、介面斷線立刻拆鄰居、隔著交換器要等 Hold time；metric（最小頻寬 + 延遲總和，`bandwidth` / `delay`）、DUAL 的 successor 與 feasible successor、`variance` 不等價分擔、`maximum-paths`、split horizon、`ip summary-address eigrp`、`redistribute static \| connected \| ospf`（D EX、種子 metric 與 `default-metric`）；`show ip eigrp neighbors \| topology [all-links] \| interfaces`、`show ip protocols`、DUAL-5-NBRCHANGE 紀錄；stub（`eigrp stub` 的 connected / static / summary / redistributed / receive-only：只宣告自己的路、不轉告學來的路，鄰居不送 Query，`show ip eigrp neighbors detail` 的 Suppressing queries）；Active 與 Query：successor 斷了又沒有 feasible successor 就把路拿出路由表、問所有不是 stub 的鄰居，已經不在、Hold time 還沒到的鄰居不會回（Hold time 由對方的設定決定），90 秒送 SIA-Query、3 分鐘 stuck in active 重設那個鄰居（`%DUAL-3-SIA`、`show ip eigrp topology active` 的 Remaining replies）；named mode：`address-family ipv4 \| ipv6 unicast autonomous-system`、`af-interface`（passive、Hello、Hold、MD5 與 HMAC-SHA-256 驗證、彙總、split-horizon、shutdown）、`topology base`（variance、maximum-paths、distance、redistribute）、64 位元的 wide metric（超過 1G 的介面延遲是 10¹³ ÷ 頻寬、路由表除以 rib-scale 128）、`show eigrp address-family …`；路由分頁的 EIGRP 卡片（stub、Active 的路）。RIP：v1 / v2（沒有設 version 送 v1、收兩種；介面的 send / receive version）、有類別的 `network`、auto-summary 與不連續的網段、RIPv1 不帶遮罩、跳數上限 15、split horizon、invalid / holddown / flush 計時（隔著交換器失聯要 240 秒才改走別條路）、text / MD5 驗證、`default-information originate`、重分配（進 RIP 用跳數，`redistribute rip` 進 OSPF）、`show ip rip database`、`debug ip rip`、RIP 卡片 | 13-11、13-12、13-14、19-5 |
| VRF（VRF-Lite） | ✅ | `vrf definition`（`rd`、`address-family ipv4`）與舊式的 `ip vrf`；介面的 `vrf forwarding` 會清掉原本的 IP；同一個路由表裡網段重疊會被拒絕（`% … overlaps with …`），不同 VRF 可以重疊；`ip route vrf`、`show vrf`、`show ip route vrf`、`ping vrf`；圖形介面的 VRF 卡片與介面的 VRF 選單；每個 VRF 自己的 OSPF 程序（`router ospf <pid> vrf <名稱>`，每個（路由器, VRF）是各自的節點，和 CE 的全域程序成為鄰居）；用靜態路由洩漏（`ip route vrf X … global`、出口介面在另一個 VRF）；業者骨幹的 MPLS L3VPN（RD、route-target、MP-BGP 的 VPNv4）見第 6 節 | 13-10、17-2 |
| 路由重分配、PBR | ✅ | `redistribute static \| connected \| bgp <AS>` 進 OSPF（ASBR、Type-5 LSA、O E2 固定 metric 與 O E1 加上內部 cost、種子 metric 20 / 1、預設路由不會跟著出去、IOS XE 自動補 subnets、`metric` / `metric-type` / `tag` / `route-map`）；`redistribute static \| connected \| ospf` 進 BGP（origin ?、MED 是原本的 cost、跑 OSPF 的直連網段也算）；route-map 的 `match ip address prefix-list \| <ACL>`、`match tag`、`set metric \| metric-type \| tag`；政策路由 `ip policy route-map`、`ip local policy route-map`、`set ip next-hop`（不通就照路由表）、`set ip default next-hop`；`show route-map`（Policy routing matches）、`show ip policy`、`show ip ospf database` 的 Type-5；路由分頁的重分配卡片與政策路由卡片。OSPF ↔ EIGRP 的雙向重分配（`redistribute eigrp <AS>` 連同跑 EIGRP 的直連網段、`redistribute ospf <程序> metric …`，重分配卡片也可以設定）；RIP 重分配進 OSPF（`redistribute rip`），靜態、直連、OSPF、EIGRP 重分配進 RIP（`metric <跳數>`，OSPF / EIGRP 沒有給就是 16）；兩個交界雙向重分配時管理距離造成的迴圈，用路由標籤與 distance 擋下；FortiGate 的政策路由（`config router policy`：來源介面、來源與目的位址、協定與埠、`gateway` 與 `output-device`，路由分頁的卡片） | 13-5、13-6、19-6 |
| IP SLA 與物件追蹤 | ✅ | 見第 9 節 | 7-5、8-7、19-9 |
| 多播 | ✅ | 第二層的多點傳送：來源送固定速率的串流（不會讓路的 UDP），電腦用 IGMP 加入群組（主機的「多點傳送」分頁、`ip maddr`）；交換器沒有 snooping 就像廣播一樣泛洪，有 IGMP snooping 而且 VLAN 裡有 querier（`ip igmp snooping querier`）才只送往有人加入的埠；`show ip igmp snooping [groups \| querier]`、流量熱圖看得到被串流佔掉的線路；送到基地台的串流在無線上用最低的基本速率送（5 GHz 6 Mbps、2.4 GHz 1 Mbps），空中時間被佔掉，同一台基地台的用戶端都變慢；基地台可以開「多點傳送轉單點傳送」。跨網段：`ip multicast-routing`、介面的 `ip pim sparse-mode \| dense-mode \| sparse-dense-mode`（開了 PIM 的介面也是那個網段的 IGMP querier）、`ip pim rp-address`；接收端的閘道照往來源的單點傳送路由一站一站加入（RPF：那個介面要有 PIM、要是 PIM 鄰居、sparse-mode 的 RP 要一致），串流沿著這條路送下來、只送一份；`show ip mroute`、`show ip pim neighbor \| interface \| rp mapping`、`show ip igmp groups` | 10-12、13-13 |

## 4. IP 服務

| 功能 | 狀態 | 說明 | 關卡 |
| --- | --- | --- | --- |
| DHCP 伺服器 | ✅ | 位址池、排除位址、閘道、DNS、保留位址（依 MAC） | 1-3、8-4 |
| DHCP 四步驟與 Relay | ✅ | Discover → Offer → Request → Ack 的動畫，經由 Relay 會顯示轉送 | 1-3、8-4 |
| DHCP 租約 | ✅ | 租約長度、過半續約、`sudo dhclient -r` / `sudo dhclient -v`、到期、伺服器失聯時沿用舊租約 | 1-3、10-1 |
| 衝突偵測 | ✅ | 伺服器發放前先 ping；IP 位址衝突會標示出來 | 10-1 |
| APIPA | ✅ | 拿不到租約時退回 169.254.x.x | 1-3 |
| DNS 查詢 | ✅ | 自己架的 DNS 伺服器（A / CNAME / MX / PTR、每筆的 TTL）、用戶端依 TTL 快取（`resolvectl show-cache` / `flush-caches`）、`nslookup` 直接問伺服器不看快取、`-type=mx` 與反查、家用路由器的 DNS 代理；AAAA、轉送器、遞迴查詢 | 3-7、9-7、10-8 |
| DNS 的次要伺服器與 DNSSEC | ✅ | 主要 / 次要伺服器：SOA（serial、refresh、retry、expire）、次要伺服器照 refresh 用 UDP 53 問 serial、比較大才用 TCP 53 做 AXFR（改了記錄沒加 serial 就永遠是舊的），allow-transfer 比對主要伺服器看到的來源（NAT 之後），NOTIFY，retry，超過 expire 回 SERVFAIL；公共 resolver 遞迴查詢委派出去的區域（問不到或驗證失敗換下一台權威伺服器）；DNSSEC：簽章的有效期間、自動重新簽章、KSK 與父網域 DS 的對應，會驗證的 resolver（Google、Cloudflare）bogus 就回 SERVFAIL 加 EDE，不驗證的照常回答；`dig @伺服器`、`soa`、`axfr`、`dnskey`、`+dnssec`（RRSIG、ad）、`+cd`、`delv`；BIND 的 `rndc zonestatus \| refresh \| retransfer \| notify \| sign \| signing -list`；DNS 分頁的 SOA、區域轉送、DNSSEC 與次要伺服器的卡片 | 11-18、6-23 |
| NAT | ✅ | PAT、一對一靜態 NAT、連接埠轉發、用 ACL 指定範圍、NAT 例外；可以查看轉換表 | 1-4、2-1、18-5 |
| NAT 進階 | ✅ | 轉換表的閒置逾時（依協定不同，可以用 `ip nat translation` 調整）；位址池（`ip nat pool`、`ip nat inside source list … pool … [overload]`、一對一的動態 NAT 借光了就丟封包、閒置到 `ip nat translation timeout` 才釋放、`show ip nat statistics` 的 allocated / misses、規則還有轉換在用時不能改）；NAT hairpin：傳統的 inside / outside NAT 只轉換從 outside 進來的封包，內部連公用位址會失敗（用 split DNS 解決），沒有 outside 介面時靜態 NAT 不生效；NVI：介面上 `ip nat enable`、`ip nat source static`、`ip nat source list … interface … overload`，不分 inside / outside，進出 NVI 介面的都轉換，所以 hairpin 也通（伺服器看到的來源是路由器的公用位址）、`show ip nat nvi translations`；FortiGate 的 VIP：`set extintf`（只轉換從那個介面進來的，any 才處理內部連公用位址的 hairpin），伺服器和用戶端在同一個介面時 internal → internal 的政策要開 NAT（來源換成防火牆的位址）；用戶端收到「不是剛才連的那個位址」的回應會丟掉（只轉了一個方向的 hairpin 因此失敗） | 3-3、3-4、3-5 |
| PPPoE | ✅ | 帳號密碼驗證與撥接（家用路由器、圖形介面）；IOS 的 Dialer 介面：實體介面的 `pppoe enable group global`、`pppoe-client dial-pool-number`，Dialer 的 `ip address negotiated`、`encapsulation ppp`、`dialer pool`、`ppp chap hostname / password`（或 `ppp pap sent-username`）、`mtu 1492`、`ip nat outside`、`ip tcp adjust-mss`，`ip nat inside source list … interface Dialer1 overload`、`ip route 0.0.0.0 0.0.0.0 Dialer1`，`show ip interface brief` 的位址在 Dialer（IPCP） | 1-4、1-5、2-5 |
| NTP | ✅ | 每台設備有自己的時鐘；每 64 秒輪詢，IOS 約四分鐘後才採信；`ntp master`、`clock set`、`clock timezone`；伺服器失聯八次輪詢後失去同步；`service timestamps log \| debug`（datetime / msec / localtime / show-timezone / year、uptime，預設和 IOS 15 一樣用 UTC）；好幾台伺服器（`prefer`、過半數一致才採信、falseticker）、金鑰驗證（`ntp authenticate`、`ntp authentication-key`、`ntp trusted-key`、`ntp server … key`，FortiGate 的 `ntpserver` 也可以）、沒對時的時鐘會漂移 | 6-18、11-8 |
| Syslog | ✅ | 設備記下介面、OSPF、VRRP、VPN、err-disabled 等事件，用 UDP 514 送到伺服器；`logging trap` 設定門檻；伺服器有收件畫面 | 6-4、11-5、11-8 |
| SNMP | ✅ | v2c community（RO / RW、綁標準 ACL）、v3 的 group / user（SHA + AES）、Trap（linkUp / linkDown / coldStart / authenticationFailure）；網管伺服器每 60 秒輪詢、依計數器差值算使用率；FortiGate 的 sysinfo / community / hosts / user 與 allowaccess snmp；主機的 `snmpget`、`snmpwalk`、`snmpset`（system 與介面表；RW 的 community 可以改 sysName、把介面關掉） | 11-4、11-7 |
| TFTP / FTP / SCP | ✅ | TFTP（UDP 69，512 位元組區塊，速度看來回時間）與 FTP（帳號密碼、明文）：設定備份與還原、映像檔下載、伺服器的檔案分頁；SCP（`copy … scp://帳號@伺服器/檔名`，走 SSH TCP 22，密碼另外問、內容加密，伺服器的「SCP / SFTP 伺服器」角色，帳號和 FTP 共用） | 11-1、11-2 |
| 主機的 scp / sftp / tftp | ✅ | 主機終端機的檔案傳輸用戶端（照 Ubuntu 24.04：OpenSSH 9.6、tftp-hpa 5.2）與家目錄（`ls -l`、`cat`、`md5sum`、`cp`、`mv`、`rm`、`dd`）。`scp` / `sftp` 整段走同一條 SSH 連線（三向交握、主機金鑰、密碼、資料、FIN 都是真的封包；SYN 沒有回答就停著重送）：OpenSSH 的進度列，速率取線路 / SSH 加解密 / flash 寫入裡最慢的，PMTUD 黑洞時卡在 `- stalled -`；對象是檔案伺服器（SCP / SFTP 角色）、Cisco IOS（`ip scp server enable`、「管理」分頁的開關；只會舊協定，要 `scp -O`，否則 `subsystem request failed`；`running-config` / `startup-config` / `flash:`；權限等級 15）、NX-OS（`feature scp-server` / `feature sftp-server`）、FortiGate（`set admin-scp enable`、「管理」分頁的開關；沒開是 `501-Permission Denied`，只會舊協定；`sys_config` 下載設定、`fgt-restore-config` 還原後重新開機、`fgt-image` 上傳韌體）。`sftp` 的互動模式（`ls`、`get`、`put`、`rm`、`pwd`…）。`tftp`（`-c get | put` 或互動的 `tftp>`）：成功不印東西、`Error code 1: File not found`、不看 ICMP，每 5 秒重送要求、第 25 秒 `Transfer timed out.`，等的時候修好就接上；Ctrl+C 中斷 | 11-1、11-2、11-13 |
| 主機的 ftp 與設備的 FTP 用戶端 | ✅ | 主機終端機的 `ftp`（照 Ubuntu 24.04 的 tnftp，對面是 vsftpd）：控制連線（TCP 21）是一條真的連線，每個指令與回應都是擷取得到的明文封包（`PASS` 看得到密碼），閒置 300 秒 `421 Timeout.`；每次列目錄 / 傳檔案另外開資料連線 —— 被動（`EPSV` / `PASV`，`passive auto` 不通就退回主動）或主動（`EPRT` / `PORT`，伺服器從 20 埠連回來，連不上 60 秒後 425），擷取裡是 `FTP-DATA`；`ls`、`get`、`put`、`delete`、`rename`、`size`、`status`…可以縮寫，tnftp 的進度列。路上的設備：無狀態 ACL 只放行 21 埠時登入成功卻傳不了；FortiGate 的 session helper、ZBF 的 `match protocol ftp` 自動開洞；NAT 的 FTP ALG 改寫 `PORT` / `227` 裡的位址（家用路由器可以關：`500 Illegal PORT command.`）；PMTUD 黑洞卡在 `- stalled -`。IOS / NX-OS 的 `copy ftp://` 與 FortiGate 的 `execute backup | restore … ftp` 改走同一套封包（`USER`、`PASS`、`TYPE I`、`PASV`、`SIZE`、`RETR` / `STOR`、`QUIT`）：`[no] ip ftp passive`、`debug ip ftp`，資料連線被擋是 `(Timed out)`（SYN 重送與放棄的時間擷取得到） | 11-1、11-2、11-13 |
| SSH 的金鑰登入 | ✅ | 主機終端機的 `ssh-keygen`（Ed25519 / RSA / ECDSA，互動的問答、通關密語、指紋與 randomart，`-l` / `-y` / `-p` / `-R`）在 `~/.ssh/` 做出私鑰與公鑰；`ssh` / `scp` / `sftp` 先把手上的金鑰一把一把拿出來問，對方收才用它登入，都不收才問密碼（`-i`、`-v` 的 debug1、`-o PubkeyAuthentication` / `PasswordAuthentication` / `BatchMode` / `StrictHostKeyChecking`）；主機金鑰的提示改成現在的 `(yes/no/[fingerprint])?`。公鑰裝到對方：Linux 伺服器用 `ssh-copy-id`（authorized_keys，「檔案」分頁看得到），Cisco IOS 用 `ip ssh pubkey-chain` 的 `key-string` / `key-hash`（只收 RSA、一行 254 個字的限制、`no ip ssh server authenticate user password` 關掉密碼驗證、被拒絕的金鑰算進 authentication-retries），NX-OS 用 `username … sshkey`，FortiGate 用 `set ssh-public-key1`（拿錯金鑰記 `ssh_key_invalid`）；配上 SCP 伺服器，抓設定檔不用密碼 | 11-1、11-13 |
| 家目錄與伺服器上的子目錄 | ✅ | 主機的家目錄可以自己建子目錄：`mkdir [-p]`、`rmdir`、`cd`（`..`、`-`、`~`），提示字元顯示現在所在的目錄（`user@pc:~/lab/r1$`），`ls -R` / `-d`、`cp -r`、`rm -r`，路徑與萬用字元照 bash 展開，`ls -l` 的欄寬照最寬的那一個；`scp -r` 傳整個目錄、好幾個來源、遠端的萬用字元（錯誤訊息照 OpenSSH 9.6 的原始碼：`not a regular file`、`Not a directory`、`realpath …: No such file`）；檔案伺服器的 `/home/<帳號>` 底下有子目錄，sftp 有 `mkdir` / `rmdir` / `rename` / `cd`、`get -R` / `put -R`、`mget` / `mput`、`lcd` / `lmkdir`，ftp 有 `cd` / `cdup`、`mkdir` / `rmdir`（vsftpd 的 `257 "…" created`）、`rename` 搬目錄、`mget` / `mput` 一個一個問（`[anpqy?]`）與 `prompt`、`lcd` / `lpwd`；伺服器的「檔案」分頁列出目錄；檔案的權限看是誰收的（vsftpd 600、sshd / tftpd 644）；設備往伺服器放 `backup/r1-confg`，那個目錄要先存在 | 11-13 |
| 檔案傳輸與遠端登入走 IPv6 | ✅ | 引擎的 IPv6 有了保持著的 TCP 連線（交握之後不關，資料、FIN 都是真的封包；SSH 加密的封包、FTP 的指令與回應、FTP-DATA、TFTP 的要求在擷取裡都認得）：主機的 `ssh admin@2001:db8::1`（不加中括號）、`scp f u@[2001:db8::10]:`、`sftp u@[2001:db8::10]`（照 OpenSSH 的 colon()：沒加中括號的話主機變成 `2001`）、`ftp [-4 \| -6] 2001:db8::10`（tnftp 在 IPv6 上只用 EPSV 與 `EPRT \|2\|位址\|埠\|`，`epsv6 off` 改送 LPSV / LPRT，vsftpd 回 `500 Unknown command.`；EPSV 的回應照 vsftpd 原文改成 `(\|\|\|埠\|).`）、`tftp [-4 \| -6] 2001:db8::10`；路上的 IPv6 ACL 不記連線（只放行 TCP 21 的話資料連線過不去），FortiGate 的 session helper 照放行控制連線的 IPv6 政策放行資料連線；IOS 的 `access-class` 只管 IPv4（追蹤紀錄提醒），新增 `line vty` 的 `ipv6 access-class`；FortiGate 介面新增 `config ipv6` 的 `ip6-allowaccess`（IPv4 的 allowaccess 不管 IPv6） | 9-1、9-5、9-10 |
| Nexus 的 copy 與 vrf | ✅ | NX-OS 的 `copy … [vrf <名稱> \| source-interface <介面>]`：沒寫就問 Enter vrf（直接按 Enter 是 default），網址缺什麼照 NX-OS 的順序問（來源、目的檔名、vrf、伺服器、帳號），密碼連上之後才問；`scp://` / `sftp://` 確認主機金鑰、密碼三次、路徑從根目錄算起；TFTP / FTP / SCP / SFTP 各自的 NX-OS 輸出（FTP 登入失敗照樣送 TYPE / PASV / RETR，vsftpd 回 530；vsftpd 登入前的 TYPE 也是 530）；`ip tftp \| ftp \| ssh source-interface <介面> [vrf <名稱>]`；Nexus 的 `ping` / `traceroute <IP> vrf <名稱>` 是 NX-OS 的輸出，`copy running-config startup-config` 是進度條與 Copy complete；回答問題時封包追蹤的標題用原本的指令（不會露出密碼） | 11-15 |
| 設備連到別台與 copy 的 IPv6 | ✅ | IOS 的 `ssh -l … [-vrf]` / `telnet … [/vrf] [/source-interface]`、NX-OS 的 `ssh` / `ssh6` / `telnet` / `telnet6 … [vrf]`（IPv4 與 IPv6）：連上之後打的每一行在對方執行（sess.hop），可以一層一層往下連；IOS 不問主機金鑰、`% Authentication failed.`、`[Connection to … closed by foreign host]`，NX-OS 是 OpenSSH 的問法；連不上的訊息照各自的用戶端；`ip ssh \| telnet source-interface`（IPv6 也看它）；IOS `copy` 的 `tftp://[IPv6]/`、`scp://`、`ftp://`（FTP 送 EPSV / EPRT），沒加中括號是 `%Error parsing`；NX-OS 的 `username … role network-admin`（完整權限）與 `password 5` 的 running-config；IOS `show users` 的 IPv6 是大寫 | 11-12、11-15、9-1、9-4 |
| ZBF 管 IPv6 | ✅ | 同一套 zone、zone-pair、policy-map 管 IPv6（轉送與給路由器自己的 self zone）：沒有 zone-pair 不通、class-default 丟掉；`match protocol` 兩種都比對、`match access-group` 只比對 `ipv6 access-list`（只有 IPv4 的 ACL 時提示）；inspect 的 IPv6 連線表（state.dyn.zbf6，照 parameter-map 的預設值計時，過期後的封包被丟掉），相關的 ICMPv6 錯誤跟著放行；pass 的回程比對不到 match protocol 時提示；`show policy-map type inspect zone-pair sessions` 印 IPv6 的連線與 SIS_OPENING / SIS_CLOSING，協定欄印比對到的協定（IPv4 也是） | 6-14 |
| FortiGate 連到別台 | ✅ | `execute ssh <帳號>@<IP> [<埠>]`、`execute ssh6`、`execute telnet <IP> [<埠>]`（sess.hop，和 IOS / NX-OS 共用 ui/ioshop.js）：不問主機金鑰（Warning: Permanently added）、OpenSSH 的密碼與錯誤訊息、ssh 只走 IPv4 / ssh6 只走 IPv6、telnet 沒有 Escape 那一行、telnet 到自己被拒絕、`Failed to connect to specified unit.`；`execute ssh-options | ssh6-options | telnet-options interface | source | view-settings | reset`（不是自己的位址：bind 失敗）；FortiGate 的 CLI 分頁在問密碼時隱藏輸入、封包追蹤的標題用原本的指令；fortiSession 的 hop / pending / depth | 7-6 |
| 公開的 FTP 伺服器 | ✅ | 網際網路上的 ftp.example.org（engine/pubftp.js，inet.hosts 裡的一筆，hostftp.js 的 srvOf 找到它）：anonymous_enable=YES、local_enable=NO（530 This FTP server is anonymous only.）、chroot、hide_ids、dirmessage（250-）、只能下載（550 Permission denied.）、/upload 只能寫（226 Transfer done (but failed to open directory).、O_EXCL、一小時清掉）；`ftp -a`、`preserve`（抓回來的檔案保留伺服器上的時間）、vsftpd 與 GNU ls 半年以前寫年份；IPv6 的 AAAA；被動模式的資料連線連得到網際網路上的主機；IOS copy 沒寫帳號是 anonymous、預設檔名是網址最後那一段 | 1-4 |
| ftp 直接抓檔 | ✅ | tnftp 的 auto-fetch（照 fetch.c）：`ftp ftp://[帳號[:密碼]@]主機/路徑[;type=a|i]` 與 `ftp [帳號@]主機:路徑`；每個網址重新連線、沒寫帳號用 anonymous（anonymous@）、只寫帳號問 Password:、TYPE I、一段一段 CWD（// 是空的 CWD、%2F 是 /，主機:路徑 整段一次）、get、221 回到 shell；網址最後是 / 停在 ftp>；一個失敗就停；-o 只給第一個、-o - 與 get 檔案 - 印在螢幕上；Unknown port、Invalid IPv6 address、Invalid URL、;type=d 不支援 | 1-4 |
| curl / wget 的 ftp:// | ✅ | ui/term-ftpget.js，伺服器是同一套（hostftp.js）。curl 8.5.0：anonymous / ftp@example.com、PWD 記下 entry path、multicwd（singlecwd / nocwd）、EPSV 再 PASV、TYPE I、SIZE、RETR（列目錄 TYPE A + LIST，-l 是 NLST；-T 是 STOR）；沒有 -o / -O 印在螢幕上、二進位檔先警告；-O / -o 存檔、-R 用 MDTM 的時間；進度表照 lib/progress.c（max5data、--:--:--）；-v 的 > / < 與 * 那幾行；錯誤 (6) (7) (9) (25) (26) (67) (78)。wget 1.21.4：anonymous / -wget@、--日期--、=> ‘檔名’、Resolving、Connecting to …|IP|:21... connected.、Logging in as … Logged in!、==> SYST / PWD / TYPE I / CWD (1) 絕對路徑 / SIZE / PASV（IPv6 是 EPSV）/ RETR、Length (1.0M) (unauthoritative)、進度列、saved [N]；-O、-O -（written to stdout）、-q（連錯誤都不印）、--user / --password；同名存成 .1；目錄是 .listing → Removed → index.html；No such directory / No such file / Login incorrect | 1-4 |
| 名稱有好幾個位址 | ✅ | engine/sim/resolve.js 的 resolveAll（getaddrinfo 的 AF_UNSPEC：A 與 AAAA、RFC 6724 的順序、-4 / -6、nodata / EAI_AGAIN）與 ui/term-addrs.js；ftp（Trying [v6]:21 ...、Can't connect to … 之後換下一個）、wget（Resolving 列出所有位址、每個失敗的 failed: …）、curl ftp://（Happy Eyeballs 200 毫秒）、ssh / scp / sftp（-v 的 debug1: Connecting to / connect to address / Connection established.，錯誤寫名稱）、telnet（telnet: connect to address …）、tftp（只用第一個）、nc -zv（每個失敗的位址一行 nc: connect to <名稱> (<位址>) port … failed、-4 / -6）；curl -u 帳號 先問 Enter host password for user（ui/term-xfer.js 的 ask：密碼欄、Ctrl+C 結束）；名稱查不到分 Name or service not known / No address associated with hostname / Temporary failure in name resolution | 9-9 |
| SYN 重送的次數 | ✅ | net.ipv4.tcp_syn_retries（engine/dos.js 的 SYSCTL_KEYS，1 – 127）：connjob.js 的 synSchedule 照 tcp_model_timeout 算（間隔從 1 秒加倍、最多 120 秒：6 次 127 秒、2 次 7 秒、7 次 247 秒），connStart 用這台主機的 sysctl；卡住的說明與放棄的訊息寫出時間表與設定值；sysctl / cat /proc/sys 看得到，sudo sysctl -w 改，超出範圍是 Invalid argument | 18-4 |
| ssh 帶著指令 | ✅ | `ssh 帳號@設備 <指令>`（SSH 的 exec，不開互動的命令列）：登入之後對方只執行這一條，印出結果就結束連線、回到本機（沒有 banner、沒有提示字元；`-t` 結束時印 `Connection to … closed.`、`-v` 印 `debug1: Sending command:`；選項可以寫在主機前後，`-l` 照樣是帳號）。ui/term-addrs.js 的 sshRemote 先照本機 bash 處理：引號裡的是同一段（`"show running-config \| include aaa"` 在設備上過濾），引號外面的 `\|` 是本機的管線（`include: command not found`，輸出看不到，提示改加引號），`> 檔名` / `>> 檔名` 存成家目錄裡的檔案（bash 先開檔：`Permission denied`、`No such file or directory`、`Is a directory` 的時候 ssh 不會跑；`show running-config` 存下來的是設定檔，可以 scp 放回設備）；要回答問題或進設定模式的指令有提示；TACACS+ 的指令授權照樣管；IOS 與 FortiOS 都可以 | 11-10 |
| iperf3 的報表 | ✅ | engine/iperf.js 照 iperf3 3.16 的 iperf_locale.c 與 units.c：每秒一行（這台送的時候帶 Retr 與 Cwnd，`-R` 時這台收、只有傳輸量與速率）、分隔線、sender / receiver 的總結（收的那一端的時間多了來回時間與結束的控制訊息）、空一行、`iperf Done.`；傳輸量 1024 進位（`1.10 GBytes`）、速率 1000 進位（`941 Mbits/sec`、`1.20 Mbits/sec`、`72.0 Mbits/sec`）；Cwnd 照頻寬 × 延遲與送出緩衝區估算，有重送的那一秒縮成 0.7 倍。`-c` 可以是 IPv6 位址或名稱（A 與 AAAA 都問、`-4` / `-6` 只問一種），但照 net.c 的 netdial 只連第一個位址、失敗不換（提示改加 -4 / -6）；`-t`（最多 86400 秒，超過 300 秒每秒的報表只留前後各 5 行）、`-p`（伺服器只聽 5201）、`-s` 的說明；`parameter error` 的訊息（must either be a client (-c) or server (-s)、test duration too long、port number must be between 1 and 65535 inclusive）；名稱查不到是 IECONNECT 後面接 gai_strerror | 9-9 |
| ssh-copy-id 走 IPv6 與名稱 | ✅ | ssh-copy-id 是交給 ssh 連線的 shell script：名稱的 AAAA 與 A 照 RFC 6724 一個一個試（連不上的那個位址有提示，最後一個也連不上才印 `/usr/bin/ssh-copy-id: ERROR: ssh: connect to host …`），IPv6 的位址直接寫；安裝公鑰的第二條連線用第一條連得上的那個位址；名稱查不到是 gai_strerror 的文字。ssh-copy-id 沒有 -4 / -6：`-o AddressFamily=inet | inet6 | any`（ui/term-sshkey.js 的 sshAuthOpts，第一個寫的算數），位址和它對不上是 `Could not resolve hostname …: Address family for hostname not supported`；`ssh`、`scp`、`sftp` 也認得 AddressFamily（-4 / -6 有寫的話照 -4 / -6） | 9-1 |
| 名稱查不到的錯誤是哪一種 | ✅ | engine/sim/resolve.js 的 eaiAgain：getaddrinfo 回 EAI_AGAIN（`Temporary failure in name resolution`）的情況 —— 沒有 DNS 伺服器（glibc 改問 127.0.0.1，問不到）、伺服器問不到或拒絕、回了 SERVFAIL（轉送 / 代理的伺服器問不到上游時回給用戶端的就是 SERVFAIL）；NXDOMAIN 才是 EAI_NONAME（`Name or service not known`），名稱存在但沒有 AAAA 是 `No address associated with hostname`。`ping`、`traceroute`、`tracepath`、`mtr`、`nc`、`ftp`、`ssh`、`scp`、`sftp`、`ssh-copy-id`、`telnet`、`wget`、`iperf3` 都照這個判斷（以前用原因的文字猜，沒有 DNS 伺服器的時候印成 Name or service not known）；`ping -6` / `traceroute -6` 也分得出三種。只有 IPv6 位址、沒有 DNS 伺服器的電腦以前被說成「還沒有 IP 位址」：現在是沒有設定 DNS 伺服器，並說明 RA 的 RDNSS 或 DHCPv6 要給。`ssh u@[位址]` 的中括號那一整串照樣去問 DNS | 9-1 |
| bash 的管線與重新導向 | ✅ | ui/term-pipe.js：引號外面的 `|` 切成好幾段、每一段的 `>` `>>` `<` `2>` `2>/dev/null` `2>&1` `&>` 拿出來（bash 先開檔案，打不開整條不執行；`>` 後面沒有檔名是 syntax error near unexpected token `newline'`）；管線後面的 `grep`（BRE / ERE、`-i -v -c -n -o -w -x -q -m -A -B -C`，錯誤訊息照 grep 3.11）、`head`、`tail`、`wc`（從管線讀的寬度照 compute_number_width）、`sort`（`-n -r -u -k -t -V -h`）、`uniq`、`cut`、`awk '{print $N}'`、`tee`、`cat -n`，單獨用的時候讀檔案；`echo`、`history`、`$HOME` 這類變數。左邊的程式印的東西進管線，stderr（錯誤訊息、traceroute 的標頭、`nc -v`、`wget`）照樣上畫面；遊戲的說明不經過管線、行尾標的設備名稱拿掉。ping 接在管線左邊：`grep` 一行一行印、`tail` / `sort` / `wc` 等它結束、`head` 收夠了 ping 收到 SIGPIPE 就結束；Ctrl+C 中斷整條管線。`ssh … show run | grep x` 在本機過濾（以前一律說 command not found），密碼錯到斷線時 `wc -l` 印 0。`ls` 接在管線後面一行一個。知識庫新增「Linux 的管線與重新導向」 | 9-2 |
| known_hosts 記的是打的名稱 | ✅ | 照 OpenSSH 9.6：known_hosts 記連線時打的名稱（小寫；`ssh admin@SW1.corp.lan` 記 `sw1.corp.lan`），CheckHostIP 預設是 no 不另外記 IP —— 同一台改用 IP 連會再問一次，並列出 `This host key is known by the following other names/addresses:` 與 `~/.ssh/known_hosts:1: [hashed name]`（最多 8 個）；Warning: Permanently added、REMOTE HOST IDENTIFICATION HAS CHANGED 的 Offending 行與 Ubuntu 的 remove with、`<帳號>@<名稱>'s password:` 都用打的名稱。`ssh-keygen -F` 照名稱找，找到印 `# Host … found: line N ` 和雜湊過的那一行（`-l` 印「名稱 種類 指紋」），找不到什麼都不印；`-R` 不查 DNS，用 IP 刪不到用名稱記的紀錄時提示是哪個名稱。ssh 在問 yes/no、密碼、通關密語的時候 Ctrl+C 是本機的 SIGINT：ssh 直接結束回到 bash（yes/no 那行印 ^C），接在管線裡的話整條結束 | 11-10 |
| bash 的指令串與結束狀態 | ✅ | ui/term-pipe.js 的 splitList：引號外面的 `;`、`&&`、`||` 切開（不用空白隔開也認得），`;;`、開頭的 `;`、連著兩個是 bash 的語法錯誤、整行一個都不做，最後是 `&&` / `||` 說明實機會等你打完。每個指令留下結束狀態（`echo $?`、`true` / `false`）：程式失敗時印的那一行決定（exitOf：curl 的 `(N)`、command not found 127、語法錯誤 2、ssh 255、ping 的錯誤 2、wget 4 / 8、dig 9、`RTNETLINK answers` 2、「程式: …」1），grep 與管線用程式自己的結果（`grep -q`、沒找到 1、選項不對 2），ping 照 iputils（沒有回應 1）。後面還有指令時等 ping、scp / sftp 的互動、ssh 的登入結束才做下一個；Ctrl+C 殺掉的（130）後面不做，ping 自己接住 Ctrl+C 正常結束、後面照做；另外打了指令就不等了。`grep -l / -L / -Z / -s / -a`（-l 讀管線找到就結束，前面的 ping 收到 SIGPIPE），`curl -s` 不印錯誤訊息（`-S` 才印），提示藏起來的是哪一句 | 9-2 |
| coreutils 的 sleep | ✅ | ui/term-pipe.js 的 parseSleep：秒數可以有小數、`1e2`、`inf`，後面接 `s` / `m` / `h` / `d`，好幾個加起來；`missing operand`、每個錯的參數一行 `invalid time interval ‘x’` 再接 `Try …`（結束狀態 1），getopt 在哪裡都認選項（`sleep -1` 是 `invalid option -- '1'`），`--help` / `--version`。照模擬時鐘數（時間暫停的時候不會往下數），數完才做指令串的下一個；Ctrl+C 是 130 | 18-4 |
| ping 問不到鄰居與統計照 iputils | ✅ | engine/pingjob.js：自己在同一個網段上問不到對方（ARP、NDP 都是每秒問一次、問三次）的封包先排隊，3 秒後一起回報 `From 自己的位址 icmp_seq=1 Destination Host Unreachable`（IPv6 是 `Destination unreachable: Address unreachable`），放棄之後的下一個封包重新開始問 —— 錯誤三個三個一起出來；問到一半對方出現了，排隊的封包一起送出去，回覆的時間把等的秒數算進去（`time=2001 ms`、`1001 ms`）。結束的條件照 main_loop：`-c` 要等每一個都有結果（收到的加上錯誤的）、有 `-w` 的時候收到錯誤馬上結束。統計照 finish()：`+N errors`、packet loss 是 `%g`（`33.3333%`）、第二行是 `rtt …`、`pipe N`（同時在路上的封包超過一個，照 acknowledge() 算），兩個都沒有是一行空白 | 1-4 9-7 |
| connect() 等 ARP / NDP | ✅ | engine/sim/transact.js 的 neighHangs、ui/terminal.js 的 waitConn：主機的 TCP 工具（nc、telnet、curl、wget、ssh、scp / sftp、ftp、iperf3）連到同一個網段上問不到的位址（或問不到閘道），SYN 在核心裡排隊、每秒再問一次，3 秒後才是 `No route to host`（EHOSTUNREACH；curl 是 `after 3001 ms`，wget 不再試）；等的時候對方開機了，第 1、2 秒再問的那一次有了回答，排隊的 SYN 這時才送出去；自己設的期限比 3 秒短（`curl --connect-timeout 1`）是逾時 | 1-4 |
| ip neigh 的 INCOMPLETE / FAILED | ✅ | engine/sim/forward.js 記下主機問不到的位址（state.dyn.arpFail）、engine/sim/l2.js 的 arpFailRows、ui/terminal.js 的 ip neigh：開始問的 3 秒內是 `192.168.50.99 dev eth0 INCOMPLETE`，問了三次都沒有回答是 `FAILED`（沒有 lladdr），項目一直留著；再送一次重新開始問，問到了換成有 MAC 的 `REACHABLE`；`ip neigh del`、`ip neigh flush all` 一起清掉 | 1-4 |
| ping 的選項與什麼時候結束照 iputils | ✅ | ui/term-ping.js（照 iputils 20240117 的 getopt：`-c4`、`-qc3`、寫在目的地後面、`--`；`invalid option -- 'z'` 加 usage（stderr，結束狀態 2）、`invalid argument: '0': out of range: 1 <= value <= 9223372036854775807`（1）、`-W 2s` 只警告 `option argument contains garbage`、`usage error: Destination address required`、`-V`、`-n`、`-M` 寫錯、一般使用者 `-i` 最小 2 ms、`-t 0` 是 `cannot set unicast time-to-live`）、engine/pingjob.js（-c 送完了一個回覆都沒有就再等 `-W`（預設 10 秒，0 是一直等），收過回覆就等兩倍最慢的時間、至少一個間隔；`-w` 與 `-c` 一起的時候 -c 是要收到幾個回覆、沒收到就一直送到期限；`-w 5` 送 5 個） | 1-5 |
| ping -D / -O 與 time= 的位數 | ✅ | engine/pingjob.js：`-D` 在回覆與 `From …` 的錯誤前面印 `[秒.微秒]`（印出來那一刻這台電腦的時鐘：回覆是送出加上往返時間，問不到鄰居的是放棄的那一刻）；`-O` 送下一個之前上一個還沒有回覆就印 `no answer yet for icmp_seq=N`（錯誤訊息不算回覆，-q 也照印）；engine/latency.js 的 linuxMs 照 iputils 用整數微秒決定位數（99.97 ms 是 `100`、9.996 ms 是 `10.0`） | 1-4、1-5 |
| date 照 GNU coreutils 9.4 | ✅ | ui/term-date.js（純函式，單元測試直接測）：+FORMAT 是 gnulib 的 strftime（C locale；旗標 `-` `_` `0` `^` `#`、欄寬、`%:z` / `%::z` / `%:::z`、`%N`、`%q`、ISO 週，認不得的照原樣印）；`-u`、`-R`、`-I[FMT]`、`--rfc-3339=FMT`（XARGMATCH：開頭不會搞混就好，打錯列出可以用的值）；`-d` 是 parse_datetime 常用的寫法（`@秒數`、`3 days ago`、星期幾與 `next` / `last`、`tomorrow 8am`、ISO 8601 的 `T` 與 `Z`；`+1 month` 照 mktime 進位）；`-r`（家目錄檔案最後修改的時間，和 `ls -l` 同一個）、`-f`（一行一個，看不懂的照順序寫到 stderr）；`-s` 與 `MMDDhhmm[[CC]YY][.ss]` 不是 root 印 `cannot set date: Operation not permitted`、照樣印出那個時間（結束狀態 1），`sudo` 而且自動校時關著才改得動這台電腦的時鐘；getopt_long 的錯誤照 glibc（`is ambiguous; possibilities:` 只列先找到的與作用不一樣的）；`--help` / `--version` 照原文。`%N` 是這一秒已經過了多少（main.js 的 `app.subSec()`，暫停的時候不動）；輸出標了 stdout，`date --help \| head -2` 的 `Usage:` 才不會被當成錯誤訊息 |
| bash 的變數與時區 | ✅ | ui/term-env.js：每台電腦一個 shell（`app.shEnv`），登入就有的環境變數（GPU 伺服器多了 CUDA）、`X=1`（沒有 export 的 shell 變數）、`export` / `unset` / `env` / `printenv` 照 bash 5.2 與 coreutils，`X=1 指令` 照 bash 的順序（先展開參數才放進那個指令的環境）、`env X=1 指令`、`sudo X=1 指令`；`shellWords` 照 bash 把引號外面的 `$X` 照空白切開、空的不算一個字（`noSplit` 給變數設定用）；NCCL 的變數照舊（ui/term-roce.js）。engine/tz.js：tzdata 2024a 常用的區域、Link 與 2026 年還有效的夏令時間規則（US、EU、AN、NZ、Egypt），glibc 的 TZ 解讀（空的是 UTC、`:`、POSIX 的 `std offset dst[offset][,start,end]`、不認得的縮寫取開頭的字母）；主機的系統時區（`dev.tz`，engine/ops.js 的 `hostZone`）與 `timedatectl set-timezone`（systemd 255：先檢查名稱、一樣的不用權限、要 root）、`list-timezones`、`Universal time` / `RTC time`；ui/term-date.js 的區域物件：當地時間換成 UTC 的時候跳過的那一段是 invalid date，年月日加在日曆上、時分秒加在真的時間上 |
| curl --retry 照 curl 8.5.0 | ✅ | ui/term-curl.js：`retryWhy` 照 post_per_transfer 判斷暫時性的錯誤（28 / 6 / 5 / 12 逾時、`--retry-connrefused` 只認 ECONNREFUSED、HTTP 408 / 429 / 500 / 502 / 503 / 504 與 `-f` 的 22、FTP 4xx、`--retry-all-errors`）、`voutf` 照 tool_msgs.c 折行（79 - 前綴長度，往回找空白，每行都有前綴）、RETRY_SLEEP_DEFAULT / MAX（tool_main.h）、`--retry` / `--retry-delay` / `--retry-max-time` 只收整數；ui/terminal.js 的 webCurl：每一次失敗都印 `curl: (N)` 再印 Warning，1 秒起加倍到 10 分鐘（`--retry-delay` 不加倍、`Retry-After` 優先、超過 `--retry-max-time` 就說一聲不再試），照模擬時鐘等、Ctrl+C 中斷；進度表標頭只印一次（PGRS_HEADERS_OUT）、`-w` 只在最後印（ourWriteOut 在 noretry 後面）、`-v` 的 `Note: Throwing away N bytes`、後面幾次的說明（↳）不重複、結束狀態是最後一次的 |
| bash 的迴圈、if、test 與指令替換 | ✅ | ui/term-loop.js：大括號展開（brace_expand：前面 + 選項 + 後面遞迴、數列補 0 與間隔、`${…}` 與 `$( )` 裡面不看）、`shTokens` / `splitTop`（指令串照 ; && \|\| 切開，複合指令整個是一段）、`parseLoop`（for / while / until / if 的語法與 bash 抱怨的 token、還沒打完、done 後面接東西）、`loopCtl`（break.def）、`subEnd` / `substSpans`（指令替換的位置，term-pipe.js 的管線與重新導向也跳過它）；ui/term-test.js：test.c 的 posixtest 與 expr；ui/terminal.js：`runList` 先展開大括號、整行檢查語法，`runSeq` / `runLoop` / `runIf` 執行（Ctrl+C 停整個迴圈、ping 接住 Ctrl+C 就做下一圈、模擬時間沒前進轉 1000 圈就停、一樣的說明只印一次），`substAll` 把 `$( )` 的輸出放進暫時的變數（`${__csN}`：照變數的規則切字），裡面的指令經過 runPipe 的收集段（不算管線裡的程式，結束狀態照前面的）；有 `$` 的指令整行照 bash 展開之後再組回去（所有的指令都看得到變數）；ui/term-xfer.js 的 `statKind` |
| seq 與 tr 照 coreutils 9.4 | ✅ | ui/term-text.js：`getoptLong`（glibc 的 getopt_long，`+` 遇到運算元就停）、`cfmt`（glibc printf 的 %f %e %g %a：BigInt 算精確的十進位、四捨六入五成雙，%a 是 x86 long double 的寫法）、`seqCmd`（scan_arg 的寬度與精確度、get_default_format、long_double_format、print_numbers 的最後一個數、seq_fast 用 BigInt）、`trParse` / `trLines`（unquote、build_spec_list、validate、string2_extend、補集、刪除、壓縮，照位元組處理）；ui/term-pipe.js：`logPush`（沒有換行的那一行接上下一個輸出，所有寫入終端機紀錄的地方都用它，3000 行的上限也在這裡）、wc 不算沒有換行的那一行；ui/terminal.js：seq、echo -n 與 curl -w 標成沒有換行、`seq inf \| head` 不印上限的說明 |
| bash 的算術照 expr.c | ✅ | ui/term-arith.js：expr.c 的遞迴下降（readtok 的記號、`noeval` 讓 `&&` `\|\|` `?:` 沒算的那一邊不出錯、變數的值再算一次、遞迴 1024 層）、BigInt 的 64 位元繞回、strlong 的底數、evalerror 的訊息；`arithExpand`（雙引號的規則）、`isArithSub`（`$( (a) )` 不是算術）、`arithFor`（make_arith_for_command 的三段）；ui/term-loop.js 的 `((…))` 記號與 `for (( ))`；ui/terminal.js：`$(( ))` 失敗放棄整行、`(( ))`、`let`、`$RANDOM`、有算術展開的一行 `$X` 照順序取值（`varRefs`）、迴圈的空轉檢查把變數的改變算成進展（另外最多轉 3 秒） |
| printf 與 echo -e 照 printf.def | ✅ | ui/term-printf.js：printf.def 的格式迴圈（格式重複用、`%b` `%q` `%Q` `%(…)T` `%n`、`-v`）、tescape / bexpand / ansicstr 的跳脫、strtoimax / strtoumax / strtold（x86 long double 的 64 位元尾數，用 term-text.js 改成吃 `{m, e}` 的 cfmtV 精確地印）、sh_invalidnum 的訊息、stdout 的行緩衝與 stderr 的順序；echo.def 的選項；`ttyLine` 讓直接印在終端機上的 `\r` `\b` 與 SGR 顏色照終端機顯示 |
| /tmp 與 touch 照 coreutils 9.4 | ✅ | engine/hostxfer.js：`/tmp` 底下用絕對路徑當鍵（`walkKey`、`homeMkdir`、`homeTree` 不把它算進家目錄）；ui/term-touch.js：touch.c 的選項（getopt_long 的縮寫與排列、argmatch 的 `--time`）、posixtime 的 `-t`、`-d` / `-r` 的組合與錯誤訊息；term-xfer.js：`/tmp` 的提示字元、`ls -l` 的 `drwxrwxrwt root root` 與 `..`、rmdir / rm -r / mv `/tmp` 的 Permission denied、家目錄以外的路徑（讀的說沒有模擬、寫的 Permission denied）；`[ -k ]`；coreutils `--help` 的 translation bugs 那一行 |
| ls 照 coreutils 9.4 | ✅ | ui/term-ls.js（純函式，給它一個檔案系統的介面）：ls.c 的 decode_switches（getopt_long、`LS_OPTIONS` 以外的環境變數 `COLUMNS` / `TIME_STYLE` / `QUOTING_STYLE` / `BLOCK_SIZE` / `LS_BLOCK_SIZE`、argmatch 的錯誤與 ARGMATCH_DIE 的結束狀態 1）、gnulib 的 quotearg（shell-escape 等九種樣式，終端機上預設 shell-escape、進管線是 literal；有引號的時候其他檔名前面補一個空白對齊）、calculate_columns 的分欄（直的 `-C`、橫的 `-x`、`-m`、`-1`、`-w0`，欄位之間照 tabsize 8 用 tab）、print_long_format（total 照 1K 區塊、human.c 的 `-h` / `--si` / `--block-size`、半年以前印年份、`--time-style` 與 `--full-time` 的奈秒）、排序（filevercmp 的 `-v`、`-X`、`-S`、`-t` / `-u` / `-c` / `--time=birth`，一樣的照名稱）、`-R`、`-d`、`-I` / `--hide`、`-F` / `-p`、`-i` / `-s` / `-n` / `-g` / `-o` / `-G` / `-Z`、`--dired`、`--zero`、`--help` / `--version` 的原文；term-xfer.js：家目錄與 `/tmp` 的檔案系統（inode 照路徑固定、目錄的連結數、檔案的存取 / 狀態改變 / 建立時間）；bash 切字時記下沒有加引號的萬用字元與 `~`；touch 的 `-a` / `-m` 各改各的時間、`-r` 連存取時間一起照抄 |
| 終端機的顏色、dircolors 與別名 | ✅ | ui/term-ansi.js：終端機畫面照 xterm / VTE 的方式顯示控制序列（ECMA-48 的 SGR：粗體、底線、反白、16 / 256 / 24 位元色；\r、\b、\e[K、游標左右移；OSC 不顯示），顏色的狀態跨行保留，色盤是 GNOME Terminal 的 Tango（粗體用亮色）；提示字元照 Ubuntu 的 PS1 上色；printf / echo 的顏色碼不再是整行一個顏色。ui/term-dircolors.js：dircolors.c（內建資料庫照 dcgen、TERM / COLORTERM 的區段、`-b` / `-c` / `-p` / `--print-ls-colors`、讀檔案的錯誤與選項互斥）與 ls.c 讀 LS_COLORS 的部分（get_funky_string 的跳脫、unrecognized prefix / unparsable value、副檔名的大小寫規則、get_color_indicator）；ls 的 `--color` / `--hyperlink`（put_indicator 第一次先重設、名稱後面重設、可能跨行時 `\e[K`、有顏色不用 tab、OSC 8 的 file:// 網址）。ui/term-env.js：登入時 ~/.bashrc 做的事（export LS_COLORS、ls / grep / fgrep / egrep / ll / la / l / alert 的別名）、alias / unalias 照 alias.def、別名照 bash 在讀進一行時展開（簡單指令的第一個字、遞迴但不重複、值以空白結尾的話下一個字也展開、`\ls` 不展開） |
| grep 的顏色照 grep 3.11 | ✅ | ui/term-grep.js：grep.c 的 `--color`（值不分大小寫，認不得的印出 `--help`；auto 照 main 與 gnulib 的 should_colorize：輸出是終端機、TERM 不是 dumb）、GREP_COLORS 照 parse_grep_colors（mt / ms / mc / fn / ln / bn / se / sl / cx / rv / ne）、舊的 GREP_COLOR 的警告；prline、print_line_head、print_line_middle（空的比對）、print_line_tail 的輸出（`\e[01;31m\e[K…\e[m\e[K`），-v 的前後文用 mc。管線最後一段、單獨用的才算輸出到終端機（`… \| grep x \| head`、`> 檔名`、`$( )` 不上色）；管線後面那幾段前面的 `X=1` 放進那一個程式的環境。也補上：`--help`（usage 全文）、`-V`、`-e` 好幾次 / `-f 檔案` / 樣式裡的換行、`--group-separator` / `--no-group-separator`、`--label`、`--no-ignore-case`、`-u` 的警告；`-o -v` 不印、`-cH` 讀管線印 `(standard input):N`、同一個檔案給兩次分開算。less 沒有 `-R` / `-r` 的話控制字元印成反白的 `ESC`、`^A` |
| grep -P 照 PCRE2 10.42 | ✅ | ui/term-pcre.js：Ubuntu 24.04 的 grep 用 PCRE2 10.42，樣式轉成 JavaScript 的 RegExp（u 旗標）。照 grep 3.11 的 Pcompile：DOLLAR_ENDONLY、-i、-w 包成 `(?<!\w)(?:…)(?!\w)`、-x；10.42 沒有 PCRE2_EXTRA_ASCII_BSD 所以沒有 UCP，`\d` `\w` `\s` 只認 ASCII（`\h` `\v` `\R` 照 UTF）。原子群組與佔有量詞用 `(?=(?<名>…))\k<名>` 做出來、`\K` 用空的具名群組記位置（d 旗標）、回頭參照最後換成具名的（輔助群組不會打亂編號）、`(?i)` 這種只改一部分的自己把字母寫成 `[aA]`、`(?x)` `(?U)` `(?n)` `(?s)`、`\Q…\E`、`\x{…}` `\o{…}` `\cX`、`\p{…}`、POSIX 類別（含 `[:^digit:]`）。往回看的長度照 PCRE2 檢查（最上層的選項可以不一樣長）；錯誤訊息照 pcre2_error.c。grep.c 的 setmatcher：-E / -F / -G / -P 混用是 conflicting matchers specified，-P 只能一個樣式；樣式開頭的 `\-`；一定選不到（-m 0、-v 加空的樣式、-f 空的檔案）的時候不讀輸入就結束 |
| ip 照 iproute2 6.1 | ✅ | ui/term-ip.js：ip.c 的 main() 照順序比對物件前面的選項（lib/utils.c 的 matches()：-s、-br、-c、-o、-h 是 -human、-b 是 -batch、--x 當成 -x、-- 之後不是選項），不認得的是 `Option "-x" is unknown`（255）；cmds[] 的順序比對物件（ip a / r / n / l / m / ru、ip x 是 xfrm）、do_ipaddr / do_iproute / do_ipneigh / do_iplink / do_iprule 的順序比對子指令（ip link s 是 set）；ip -V、ip help 與各物件的 help（照原始碼的 usage()）、Object / Command / Device 的錯誤與結束狀態。-c 照 lib/color.c（淺色背景那一組，COLORFGBG 換深色那一組；auto 只有終端機）、print_linkinfo / print_addrinfo / print_route / print_neigh 哪幾段上色；-o 用 \ 接成一行（ip -o a 只印位址）；-4 / -6 不印 link/ether、沒有那種位址的網卡不列（ipaddr_filter）；ip link 有 mode DEFAULT；ip -s a 的計數器在位址後面；show 的 dev / scope / to / label / 旗標篩選；路由照核心的順序、table local / all、proto、scope、cache；ip rule；每一段後面的空白（行尾也有）；::1 的 noprefixroute、docker0 沒有容器是 NO-CARRIER、veth 的 link-netnsid |
| type / which / command / hash | ✅ | ui/term-type.js：bash 5.2 的 type.def（describe_command 的順序：別名、保留字、內建、hash 表、PATH；-a -t -p -P、舊的 --type）、command.def（-v 印得出來就能再用的樣子、-V、-p 用 /bin:/usr/bin、沒有選項是跳過別名直接執行）、hash.def（hits 與路徑、-l -t -d -r -p；hashlib.c 的 FNV-1 與 256 個桶子決定順序）；執行過的程式記進表（管線與 $( ) 裡的是子程序記的、PATH=… cmd 不記），PATH 一設定就清掉（sv_path）；internal_getopt 的錯誤與 --help（help.def 的 show_longdoc）、help type。Debian 的 which（sh 腳本：$ELEMENT/$PROGRAM、dash 的 Illegal option、Usage 的 $0）。Ubuntu 24.04 的 merged /usr（which -a ls 兩行、ip 四行）、每個程式由哪個套件裝在哪裡。PATH 裡找不到的程式：command-not-found 的 advise()（在哪些目錄、PATH 少了哪些、sbin 的權限說明），PATH 是空的是 No such file or directory |
| uname / id / groups / whoami | ✅ | ui/term-id.js：coreutils 的 uname.c（欄位固定的順序 -s -n -r -v -m -p -i -o、Ubuntu 的 -p -i 是 x86_64、6.8.0-45-generic 真的那一版的建置時間）、id.c（uid=…(名稱) gid=… groups=…、-u -g -G -n -r -z 與 main() 的檢查、指定帳號、no such user、沒有 SELinux 的 -Z）、groups.c 與 group-list.c（「名稱 : 」）、whoami.c；getopt_long 的長選項縮寫、ambiguous、--help / --version；使用者與群組照 base-passwd 的固定編號，登入的帳號是 1000、在 adm cdrom sudo dip plugdev lxd（24.04 的安裝程式加的；Docker 主機加 docker） |
| hostname / getent / /etc 的系統檔 | ✅ | ui/term-id.js：hostname 3.23（-s -f -d -i 照 /etc/hosts 與 getaddrinfo、-I 是網路卡上的位址、-A 反查、-a、-y、-F、-b、check_name、一般使用者 you must be root、usage 的結束狀態 255，dnsdomainname / domainname / nisdomainname 是同一支程式）；sudo hostname 改的是核心的名稱（uname -n 跟著變），/etc/hosts 沒有新名稱的話每次 sudo 都印 unable to resolve host；glibc 的 getent（passwd、group、hosts、ahosts*、initgroups、shadow 一般使用者讀不到、Enumeration not supported、argp 的錯誤、-s）；/etc/hosts 是 subiquity 寫的、/etc/passwd 與 /etc/group 照 base-passwd、/etc/os-release 完整、/etc/resolv.conf 是 systemd-resolved 的 uplink 版本，cat / head / grep / cut 都讀得到 |
| tcpdump 照 tcpdump 4.99.4 與 libpcap 1.10.4 | ✅ | ui/term-tcpdump.js、ui/term-bpf.js：選項照 tcpdump.c 的 getopt_long（SHORTOPTS、longopts，錯誤與 Usage）；要 root（pcap_statustostr 的 You don't have permission）；`-D` 照 pcap_findalldevs 的排序與旗標、`-L`、`-i any` 是 LINUX_SLL2；擷取到的訊框先組成真正的位元組（engine/pcap.js 的 frameBytes），照各個 print-*.c 解碼（ARP、IPv4 / IPv6、ICMP / ICMPv6、TCP 的旗標 / 相對序號 / options、UDP、DNS、DHCP、NTP、SNMP、OSPF、VRRP、STP、LLDP、CDP，HTTP / FTP / SMTP 照 txtproto_print 與 print_txt_line）；`-n` 以外反查名稱（反查的 PTR 查詢自己也被抓到）、`-v` 的 checksum（本機送出的是 offload 的 incorrect）、`-e`、`-q`、`-t` 到 `-ttttt`、`-#`、`-x` / `-X` / `-A`、`-s`、`-c`、`-S`；過濾式照 libpcap 的 grammar.y 與 gencode.c（基本單元、位元組比對、錯誤訊息）；Ctrl+C 的統計、`-w` 存成 pcap 檔、`-r` 讀回來、讀不是 pcap 的檔是 AppArmor 的 Permission denied。tcpdump 的工作在每個時間片段的最後才讀，同一刻別台送的封包也抓得到 |
| curl / wget 的 HTTP 是真的封包 | ✅ | sim/transact.js 的 httpConv（IPv4 與 IPv6 共用）：三向交握（transact 的 keep）之後送出真的要求，回應照 MSS 切成區段（timestamp option 12 位元組：1448 / 1428）、PSH 只在最後一個、用戶端每兩個區段一個 ACK、FIN 接在資料後面，`Connection: close` 伺服器先關；第一個裝滿的區段走 bulkSend（DF、PMTUD 黑洞：小的回應過得去）；wget 的要求照 http.c 的 gethttp（Accept-Encoding: identity、Connection: Keep-Alive、--header 換掉同名的），轉址到同一台主機用同一條連線、序號接著算；Wireshark 的 Info（要求列、`HTTP/1.1 200 OK  (text/html)`、`[TCP segment of a reassembled PDU]`）與乘過視窗縮放的 Win |
| curl 的 HTTP 照 curl 8.5 | ✅ | ui/term-curl.js：預設只印網頁本身（路徑照網址：沒有的是 404、靜態網站收到 POST 是 405），`-i` 加上狀態列與標頭、`-I` 送 HEAD 只要標頭、`-v` 的 `*` `>` `<` 三種行都在 stderr（Host 有非預設的埠才寫埠、`User-Agent: curl/8.5.0`、憑證的日期照 OpenSSL 的格式、名稱比對不到先印憑證再關掉）；`-o 檔名` / `-O` 存檔時 stderr 印進度表（`-s` 不印、`-#` 是進度條，失敗時留下 0 的那一行），`-O` 網址以 / 結尾是 (23)；`-f` 遇到 4xx / 5xx 是 (22)、`-L` 跟著轉址（相對的 Location 補成完整的網址，`-IL` 每一站的標頭都印，最多 50 次）；`-w` 的變數（`%{http_code}` 沒有回應是 000、時間六位小數、`%{header{名稱}}`、`%{stderr}`、`%{onerror}`，不認得的變數印警告）；參數照 bash 的引號切。自己連自己：localhost 先試 ::1 再 127.0.0.1，docker-proxy 只聽 IPv4；主機自己的服務也接得到（憑證上沒有 localhost 就是名稱不符）。Docker 容器裡的程式各回各的：nginx 1.27 的預設首頁（615 位元組）、httpd 的 It works!、Grafana 先 302 到 /login（/api/health 不用登入）、Portainer 的 9443 是自己簽的 HTTPS、MySQL / Redis 回的不是 HTTP（(1) Received HTTP/0.9）、PostgreSQL 直接關掉（(52)）；從別台連發佈的埠也是容器回答。BIG-IP 的 Round Robin 序號跟著 virtual server 走，重新計算路由不會歸零：curl 三次就是三台輪一遍 | 1-4 4-8 11-6 17-3 |
| wget 的 HTTP 照 Wget 1.21.4 | ✅ | ui/term-wget.js：選項照 getopt_long（`-qO-` 合在一起、`--header=…` 或分開寫、`-nv`，錯誤訊息與 Usage、結束狀態 2；`-r`、`-k` 這類認得但不做），沒寫 scheme 是 http://。`--日期--  網址`、`Resolving 主機 (主機)... 位址`（getaddrinfo 的順序，localhost 是 ::1, 127.0.0.1）、`Connecting to 主機 (主機)\|位址\|:埠... connected.` / `failed: Connection refused.` 換下一個位址、`HTTP request sent, awaiting response... 200 OK`、`Length: 338 [text/html]`（沒有長度是 unspecified）、`Saving to: ‘index.html’`、進度列、`saved [338/338]`；同名的存成 .1、`-O -` 的內容是 stdout（進得了管線，其他訊息在 stderr）、`-nv` 只印一行、`-S` 印伺服器的標頭、`--spider` 送 HEAD。轉址印 `Location: … [following]`，第二站不再 Resolving，同一台同一個埠是 `Reusing existing connection`（最多 20 次）；4xx / 5xx 是 `ERROR 404: Not Found.`（8）、連不上與讀不到回應是 4、憑證驗證不過是 5（`cannot verify …'s certificate, issued by ‘CN=…’:` 加上 openssl.c 的那一句，`--no-check-certificate` 變成 WARNING 照樣抓）；MySQL / Redis 當成 HTTP/0.9 照存。再試照 http_loop：連線逾時、讀不到回應印 `Retrying.`，第 n 次之前照模擬時鐘等 n−1 秒（最多 `--waitretry`，預設 10）、`--日期--  (try: 2)  網址`，試滿 `--tries`（預設 20、0 是一直試）印 `Giving up.`；被拒絕、沒有路由不再試（`--retry-connrefused` 才會）；connect() 卡住時 `Connecting to …... ` 先印出來，有了結果接在同一行。好幾個網址的結束狀態照 exits.c（有錯的蓋過成功的，1 之外數字小的優先）。回答的內容和 curl 同一套（ui/term-curl.js 的 serverFor / replyFor / loopServe） | 1-4 11-6 17-3 18-4 |
| HTTP(S) 服務內容與憑證 | ✅ | 網站伺服器的「網站」分頁（標題、HTTP 301 轉到 HTTPS、目前的憑證、產生 CSR 交給 CA 簽發）；`curl` 會驗證憑證並給出和真的 curl 一樣的錯誤（`(60)` 過期 / 尚未生效 / 名稱不符 / 自簽 / 不信任的簽發者、`(35)` 沒有憑證），`-k`、`-v`、`-I`、`-L`；任務目標 `https`。網路設備的管理網頁出廠是自簽憑證 | 11-6、11-14、11-17 |
| 負載平衡（地端） | ✅ | F5 BIG-IP i2800：self IP 與預設閘道；virtual server（VIP:埠、pool、SNAT None / Auto Map、source_addr persistence、Enabled / Disabled）；pool（Round Robin、Least Connections，成員 Enabled / Disabled / Forced Offline）；健康檢查（內建 tcp、http、https、gateway_icmp，自訂 http monitor 的 Send / Receive String：Receive String 空的時候 500 也算活著）；BIG-IP 替 VIP 回應 ARP、不屬於 virtual server 的流量預設拒絕、self IP 的 Port Lockdown；沒有 SNAT 時伺服器直接回給用戶端（非對稱路由）；網站伺服器的 HTTP 狀態碼（curl、`http` 任務目標的 `tries`） | 4-8 |

## 5. 網路安全

| 功能 | 狀態 | 說明 | 關卡 |
| --- | --- | --- | --- |
| ACL | ✅ | 標準、延伸、具名與編號；套用在介面的進 / 出方向；埠的條件 `eq`（好幾個埠）/ `neq` / `gt` / `lt` / `range`，來源埠與目的埠都可以寫；`show access-lists [<名稱>]`（沒掛的與標準的也列出來，同一份只列一次）、`clear access-list counters`、`no <整條規則>`；顯示命中次數 | 6-3、6-9 |
| 防火牆政策 | ✅ | 介面、位址物件與群組、服務、動作、NAT、順序調整、命中次數、隱含拒絕 | 3-1、3-7 |
| 狀態檢查 | ✅ | TCP 三向交握、連線紀錄，後續封包不重新比對政策 | 3-1、6-19 |
| DMZ 與 VIP | ✅ | DMZ 是獨立的介面與區域，照政策和內網、外網互通；FortiGate 的 VIP 把公用位址的連接埠轉給內部的主機 | 3-1、3-6 |
| 防火牆紀錄 | ✅ | 每條新連線被哪一條政策放行或拒絕 | — |
| 管理介面加固 | ✅ | 多個本機帳號（一人一個，`username` / `no username`）、SSH 取代 Telnet（要先有主機名稱、網域名稱、RSA 金鑰與 `login local`）、vty `access-class`、`exec-timeout`、`login block-for`、`banner motd`、FortiGate 各介面的 allowaccess 與 `admintimeout`、密碼以雜湊顯示；權限等級：`username … privilege <0-15>`（沒寫就是 1）、使用者模式 (>) 與 `enable` / `enable secret` / `disable`、line vty 的 `privilege level`；遠端登入沒有 enable secret 會 % No password set；可逆的密碼與雜湊：`enable password` 與 `enable secret`、`username … password` 與 `secret`、line con / vty 的 `password`，沒有 `service password-encryption` 就是明文、有的話是 type 7（關掉之後已經加密的不會變回明文），`security passwords min-length`（% Password too short） | 6-4、6-20、11-3 |
| DHCP Snooping、DAI | ✅ | 信任埠與「IP ↔ MAC ↔ 埠」的綁定表：非信任埠進來的 DHCP 伺服器回應被丟掉；DAI 用綁定表核對 ARP，冒牌的閘道被擋下 | 6-1、6-5 |
| Port Security | ✅ | maximum、靜態 / sticky / 動態的安全位址（照 IOS 的順序學，打開 sticky 會把已經學到的轉成 sticky）、protect / restrict / shutdown（預設）、違規次數與 `%PORT_SECURITY-2-PSECURE_VIOLATION`、斷線時動態的安全位址清掉；`show port-security [interface \| address]` | 6-2、6-10 |
| err-disabled | ✅ | BPDU Guard 與 Port Security 關掉的埠會一直維持，原因排除也不會自己恢復：`shutdown` → `no shutdown`、重新開機，或 `errdisable recovery cause` / `interval`（原因還在就馬上再被關）；`show interfaces status err-disabled`、`show errdisable recovery` | 6-2、6-6 |
| 802.1X / RADIUS | ✅ | 有線埠與 WPA2-Enterprise 的帳號密碼驗證 (PEAP)；EAP-TLS：用戶端檢查 RADIUS 伺服器的憑證、伺服器檢查電腦憑證（信任的 CA、用各自的時鐘看有效期間），NPS 的伺服器憑證可以重新申請 | 6-7、6-13 |
| Wi-Fi 加密 | ✅ | 開放、WEP、WPA2、WPA2 / WPA3 混合、WPA3 | 5-1、5-5 |
| 攻擊情境 | ✅ | 冒牌 DHCP、ARP 欺騙、搶根橋、未授權設備、密碼暴力嘗試（`login block-for`）、側錄 Telnet 明文密碼、DTP 偽裝成交換器的 VLAN hopping；MAC flooding（macof 把每一台走得到的交換器的表塞滿，unknown unicast 泛洪給攻擊者，擋住之後要等老化或 clear）；雙重標籤（Access 埠收自己 VLAN 的標籤、Native VLAN 的 Trunk 不加標籤，封包單向跳進別的 VLAN、繞過 ACL；`vlan dot1q tag native` 或改 Native VLAN）；冒牌的 IPv6 RA；狂送廣播的設備；SYN flood與灌滿線路的洪水 | 6-1、6-5、6-8、6-10、6-11、6-21、6-22 |
| TACACS+ 與 AAA | ✅ | `aaa new-model`、`tacacs server`（address、key）、`ip tacacs source-interface`；`aaa authentication login` 方法清單（伺服器連不到或沒回應才換下一個，FAIL 直接拒絕）、`login authentication`；`aaa authorization exec`（權限由伺服器或本機帳號決定，沒設定一律 1 級）、`aaa authorization commands 15`（Command authorization failed.）、`aaa accounting commands 15`；TACACS+ 伺服器（ISE）的分頁：共用密鑰、登記的網路設備、帳號的權限與指令範圍、指令記錄 | 11-10 |
| IOS 進階過濾 | ✅ | Zone-Based Firewall：zone security、zone-member security、class-map type inspect（match protocol、match access-group）、policy-map type inspect（inspect 有狀態、pass 單向、drop、class-default）、zone-pair 與 self zone、有 zone 和沒 zone 的介面不通；`show zone security`、`show zone-pair security`、`show policy-map type inspect zone-pair sessions`；ACL 分頁的簡化編輯器。時間型 ACL（`time-range` 的 periodic、規則後面的 `time-range`、`show time-range`、(active) / (inactive)，照設備的時鐘與時區）；`established`（只比對有 ACK / RST 的 TCP）與 Reflexive ACL（具名 ACL 的 `permit … reflect <名稱> [timeout <秒>]` 記下反過來的暫時規則、`evaluate <名稱>` 比對，TCP / UDP / ICMP 都適用，閒置 300 秒消失、`ip reflexive-list timeout`，`show access-lists` 列出暫時規則與剩下的秒數） | 6-14、6-18、6-19 |
| NGFW / UTM | ✅ | 網頁過濾：FortiGuard 類別（設定檔、`config webfilter profile` 的 ftgd-wf filters）、政策的 utm-status / webfilter-profile / ssl-ssh-profile、SSL 檢查（no-inspection 看不到 HTTPS、certificate-inspection 看 SNI、deep-inspection 用 Fortinet_CA_SSL 重新簽憑證，電腦要信任）、HTTP 的封鎖頁面、「安全設定檔」分頁；應用程式控管（`config application list`，依類別封鎖 P2P / Proxy…）、IPS 感測器（`config ips sensor`，依嚴重程度封鎖 Log4Shell 這類攻擊）、政策的 application-list / ips-sensor。DNS 過濾（`config dnsfilter profile` 的 ftgd-dns filters、政策的 dnsfilter-profile，擋下的名稱回 208.91.112.55，不用解密）、防毒（`config antivirus profile` 的 http / ftp av-scan、政策的 av-profile，EICAR 測試檔，HTTPS 要 deep-inspection 才掃得到）、「安全設定檔」分頁的兩種設定檔 | 6-15、6-16、6-17 |
| DoH 與沙箱 | ✅ | 瀏覽器的 DNS over HTTPS（主機的 `doh`：Firefox 用 HTTPS 問 DoH 伺服器，DNS 過濾看不到；連不上就退回系統的 DNS，strict 的除外；dig、nslookup 用系統的 DNS）；應用程式控管指定單一應用程式（`set application 47816` DNS.Over.HTTPS，certificate-inspection 看 SNI）；deep-inspection 的政策上 DNS 過濾解得開 DoH；FortiSandbox 1000F（OFTP、TCP 514）：`config system fortisandbox`（status、server、inline-scan）、防毒設定檔的 `fortisandbox-mode`（inline 等結果出來才放行；analytics 先放行、五分鐘後結果進資料庫才擋得住之後的下載）；「安全設定檔」分頁的應用程式 ID、FortiSandbox 卡片、主機的「瀏覽器的 DNS」卡片 | 6-24 |
| 郵件過濾 | ✅ | `config emailfilter profile`：spam-filtering、options（spamfsip 寄件 IP 信譽、spamfsurl / spamfsphish 信裡的連結、spamrbl DNSBL、spambal 自己的清單）、SMTP 的 action（tag 在主旨加上標記照樣送達、discard 讓信消失而寄件人以為送到了、pass）；`config emailfilter block-allow-list`（寄件者樣式，clear / spam / reject）；政策的 emailfilter-profile；郵件伺服器的信箱列出最近的信、被標記的主旨與原因 | 6-25 |
| DoS 防護 | ✅ | SYN flood：關卡放進來的攻擊流量（`state.attacks`），每次重算時照轉送規則看它打不打得到、路上的 FortiGate 有沒有擋；沒擋下來，目的主機那個埠的新連線全部排不進去。FortiGate 的 DoS 政策（`config firewall DoS-policy`、圖形介面）：看進來的介面、每一種異常的開關 / pass 或 block / 門檻，`diagnose ips anomaly list`、異常紀錄、連線表被佔了幾筆；場景上攻擊走過的線閃紅色。灌滿線路的洪水（攻擊的 `mbps`）：沿路每一段線路被佔掉多少，走到被丟掉的那一台為止，算進線路的負載與傳輸速率；業者照 BGP 的 community 65535:666 在上游丟掉（RTBH）；主機的 SYN cookie（`sysctl`、`dmesg`、`nstat`）。FortiGate 的 udp_flood / icmp_flood 門檻對洪水有效（丟在防火牆，前面的線還是滿的） | 6-21、6-22、19-8 |
| DDoS 的上游處理與連線表 | ✅ | 業者的 DDoS 防護入口（「業者與網際網路」的分頁）：Flowspec 規則（目的位址、協定、來源 / 目的埠，traffic-rate 0 丟棄、大於 0 限速；業者只接受目的位址在客戶 BGP 網段裡的規則；比對得到的不分好壞，連回應也一樣）、清洗中心（整個網段的攻擊流量在業者那邊濾掉）、業者看到的攻擊清單；FortiGate 的連線表上限（60F 70 萬、100F 150 萬）：SYN flood 的半開連線塞滿之後，經過它的新連線一律建立不起來，已經建立的照常；`diagnose sys session stat` | 6-26 |
| MACsec 與 TrustSec | ✅ | Catalyst 9300：`key chain … macsec`（CKN、cryptographic-algorithm、CAK）、`mka policy`（加密套件、key server 優先權）、交換埠的 `macsec network-link` / `mka policy` / `mka pre-shared-key`；兩端一致 MKA 才 Secured，must-secure 的那一端沒建立就丟掉所有資料（ARP、DHCP 的說明寫出原因）；TrustSec 的 SGT 分類（VLAN / IP 的靜態對應）、Trunk 的 inline tagging（`cts manual`、`policy static sgt … trusted`、`propagate sgt`）、role-based ACL、`cts role-based permissions` 與 `enforcement`（在路由出去的 VLAN 介面比對來源 SGT → 目的 SGT）；`show mka sessions`、`show macsec summary`、`show cts role-based sgt-map all \| permissions \| counters`；「安全」分頁的狀態卡片 | 6-27 |
| IPv6 安全 | ✅ | IPv6 ACL（見第 8 節）；冒牌的 Router Advertisement（主機用每一個 RA 的前綴各產生一個位址、預設閘道選 Router Preference 最高的）與 RA Guard（`ipv6 nd raguard policy` / `device-role host \| router` / `attach-policy`、`show ipv6 nd raguard policy`） | 9-5、9-6 |
| 憑證與 PKI | ✅ | 公開 CA 與公司內部的 CA（公開 CA 不簽 .local、效期上限）、用戶端的信任清單（加入網域的電腦自動有公司的根憑證，`update-ca-certificates` 匯入）、有效期間用用戶端自己的時鐘判斷（`timedatectl`、自動設定時間）、SAN 與萬用字元；中繼 CA（公司的 Corp Issuing CA、公開 CA 的中繼）：網站要送出完整的憑證鏈，瀏覽器會照 AIA 自己補、OpenSSL（curl、程式）不會；憑證撤銷（瀏覽器查 CRL / OCSP 會擋下，Linux 的 curl 預設不查）、ACME（Let's Encrypt R11 → ISRG Root X1，`sudo certbot certificates`、`sudo certbot renew [--dry-run]`：HTTP-01 驗證真的從網際網路連 TCP 80，失敗時是 certbot 的錯誤訊息，成功換成 90 天的新憑證），用在 802.1X 的 EAP-TLS與 IOS 的 IKEv2 rsa-sig（trustpoint、SCEP、revocation-check） | 6-13、7-12、11-6、11-14、11-17 |

## 6. VPN 與廣域網路

| 功能 | 狀態 | 說明 | 關卡 |
| --- | --- | --- | --- |
| 站對站 IPsec | ✅ | IKEv1 與 IKEv2、預先共用金鑰；第一、第二階段分開協商，哪個階段不一致會分別指出；PFS | 7-1、10-7 |
| 跨廠牌 | ✅ | FortiGate 對 FortiGate、Cisco IOS (crypto map) 對 FortiGate | 7-1 |
| 先 NAT 再加密 | ✅ | 沒有設 NAT 例外時通道是 Up 的但流量進不去 | 7-4、10-7 |
| 遠端存取 SSL-VPN | ✅ | 使用者、群組、入口、連接埠；分割通道與全通道（`set split-tunneling disable`、面板的「分割通道」開關）：全通道時用戶端的流量全部進 VPN（自己的區域網路除外，問家用路由器的 DNS 照樣直接走），上網要有「遠端使用者 VPN → wan1」的政策並開 NAT。引擎裡加密的流量還是當成一層封裝處理（外層看得到位址與連接埠，看不到內容） | 7-2、7-15、7-19 |
| ISP 線路型態 | ✅ | DHCP、固定 IP、PPPoE | 1-4、2-1 |
| 雙線路備援 | ✅ | 浮動靜態路由 | 7-3、7-5 |
| IKEv2 與憑證驗證 | ✅ | IKEv2：版本不一致、非對稱的預先共用金鑰、PFS 不一致要到第一次重新協商才失敗、IOS 的 proposal / policy / keyring / profile、FortiOS 的 `ike-version` 與 `psksecret-remote`、`show crypto ikev2 sa`。PKI：trustpoint、SCEP 的 `crypto pki authenticate` / `enroll`、`rsa-sig`、用自己的時鐘判斷有效期間、`revocation-check crl` 要拿得到 CRL、`identity local fqdn` 與 `match identity remote fqdn domain`、`%PKI-3-…` 紀錄、running-config 的 certificate chain | 7-4、7-12 |
| SA 的時間面 | ✅ | 協商 2 秒、兩個階段的金鑰壽命（兩端取較短的）與自動重新協商、DPD；IOS 沒設 keepalive 時要等金鑰到期才發現對端失聯 | — |
| NAT-T | ✅ | NAT-D 從 IKE 的來源位址偵測 NAT，兩端都開著時 IKE 與 ESP 改走 UDP 4500（NAT 設備保留轉換，總公司主動連過去也通）；關掉 NAT-T 時 ESP 被 PAT 丟掉；對端要指向 NAT 之後的位址；ACL 要放 UDP 4500 | 7-11 |
| GRE、IOS VTI、DMVPN | ✅ | Tunnel 介面（`tunnel source / destination / mode / key`、keepalive）、line protocol 看外層的路由、recursive routing 的暫停與 flapping、OSPF 的 cost 1000 與 point-to-point；`tunnel protection ipsec profile`（GRE over IPsec、VTI 的 line protocol 跟著 SA）；DMVPN 的 NHRP 註冊、multicast 複製、phase 2 的解析與 spoke 之間的動態 IPsec、phase 3 的 redirect / shortcut（H 路由） | 7-7 – 7-10、9-8 |
| 多站台 | ✅ | Hub-and-Spoke：分公司之間在總公司解密再加密、VPN → VPN 政策、加密範圍與 NAT 例外；DMVPN 的 spoke 之間動態建立通道 | 7-4、7-10 |
| Cisco SD-WAN | ✅ | 控制器（Validator、Controller、Manager）與 controller mode 的 Catalyst 8300：`system`（system-ip、site-id、organization-name、vbond）、`sdwan` → WAN 介面的 `tunnel-interface`（encapsulation ipsec、color [restrict]、allow-service）、`omp`；控制連線真的用 DTLS（UDP 12346）連 Validator，驗證 organization-name 與 Manager 清單裡的序號（valid / staging / invalid），失敗用真的錯誤碼（DCONFAIL、CTORGNMMIS、CRTREJSER、SYSIPCHNG）；TLOC 之間的 BFD；OMP 只發布服務 VPN（VRF）的網段，路由表是 code m、AD 251，封包包進 IPsec 走 VPN 0 到對面的 TLOC；`show sdwan control connections / connection-history / local-properties`、`show sdwan bfd sessions`、`show sdwan omp routes`；Manager 的 WAN Edge 清單與控制連線的狀態 | 7-20 |
| SD-WAN | ✅ | FortiGate：成員與 virtual-wan-link 區域（被政策使用中的介面不能加入、政策的目的介面要寫 virtual-wan-link）、效能 SLA（從 ISP 線路的延遲、抖動、遺失量測，線路斷了判定 dead）、SD-WAN 規則（手動、SLA、最佳品質；沒有符合的依來源分散）；圖形介面的「SD-WAN」分頁、`config system sdwan`（含巢狀的 sla）、`diagnose sys sdwan health-check / service`；ISP 線路的品質也算進語音的 MOS | 7-13 |
| 專線、MPLS、Metro Ethernet | ✅ | MPLS L3VPN 的觀念關卡：業者的 PE 與客戶的 CE 跑 eBGP，每個據點同一個 AS 被當成 AS_PATH 迴圈，`allowas-in` / `as-override`；Metro Ethernet 的 E-Line（業者的設備，「專線資訊」：EPL 整個埠透通 / EVPL 依 CE-VLAN 對應 EVC、MTU 1522；EVPL 不帶標籤的訊框丟掉，路由器用 dot1Q 子介面）；E-LAN（EP-LAN，多點；業者預設丟掉客戶的 BPDU，客戶自己的備援線變成 STP 看不見的迴圈；「專線資訊」向業者申請 L2PT 之後 BPDU 透通，STP 擋下一條）；業者的骨幹：PE 的 VRF 與 RD、`route-target import / export / both`、骨幹的 `mpls ip`（LDP 鄰居要兩端都開）、PE 之間的 MP-BGP（`address-family vpnv4`、`activate` 自動帶 extended community，拿掉的話 RT 不見、收到也不匯入）、`address-family ipv4 vrf` 的 `redistribute connected / static`；VPN 封包貼兩層標籤走骨幹，少一段 LDP 就在那一站被丟掉（控制平面全都正常）；RT 匯入錯了，兩家用同一組位址的客戶就混在一起；`show mpls ldp neighbor`、`show mpls interfaces`、`show mpls forwarding-table`、`show bgp vpnv4 unicast all [summary]`、`show vrf detail` | 7-14、7-16、7-17、7-18 |

## 7. 無線網路

| 功能 | 狀態 | 說明 | 關卡 |
| --- | --- | --- | --- |
| SSID 與多 SSID | ✅ | 每個 SSID 可以對應到不同的 VLAN | 5-1、5-3 |
| 頻段與頻道 | ✅ | 2.4 GHz / 5 GHz、頻道規劃、頻道重疊時速率減半 | 5-2、5-4 |
| 訊號模型 | ✅ | 依距離、發射功率與沿路穿過的牆估算 RSSI（材質不同、5 GHz 穿牆更差），決定頻段與速率；基地台之間的干擾也考慮牆 | 14-2 |
| 涵蓋範圍顯示 | ✅ | 場景裡畫出每台基地台的涵蓋範圍，功率與牆面改了跟著變 | 5-2、14-2 |
| 多台 AP | ✅ | 漫遊：sticky client（-75 dBm 以上不換）、802.11k/v 的 BSS Transition、換 VLAN 會換 IP、「走過去」的任務測試；漫遊時間：掃描（有 802.11k 的鄰近清單 20 ms、沒有 120 ms）＋ 重新關聯 ＋ 金鑰（四向交握 25 ms、WPA3 SAE 60 ms、WPA2-Enterprise 重做 802.1X 420 ms，802.11r 沿用金鑰只要 5 ms），用戶端的「無線網路」分頁顯示最近一次漫遊、任務可以要求中斷時間的上限 | 14-3、14-6 |
| 無線控制器 | ✅ | Catalyst 9800 + 9120：CAPWAP 加入（手動指定的主要 / 次要控制器、option 43、同網段廣播）、N+1（heartbeat 逾時約 30 秒才加入下一台、主要的回來自動切回）、Local 與 FlexConnect（standalone）、RRM 自動分頻道、WLAN 的 VLAN / 用戶端隔離 / 802.11k/v/r、`show ap summary` 等；只能用圖形介面設定 | 14-1、14-4、14-5 |
| 頻道寬度與新標準 | ✅ | 5 GHz 的 20 / 40 / 80 / 160 MHz（綁在一起的整塊頻譜重疊就干擾，自動模式像 DBS 一樣縮窄，速率跟著寬度）、DFS 頻道（關卡劇本的雷達：換頻道、用戶端斷 15 秒、30 分鐘不能回來）；6 GHz（三頻 AP 與 6E 用戶端、160 MHz、只廣播 WPA3 / 混合模式的 SSID） | 5-4、5-5 |
| 空中時間與最低資料速率 | ✅ | 基地台的最低資料速率（1 / 6 / 12 / 24 Mbps）：信標用它送（每個 SSID 每秒十次，1 Mbps 時一個 SSID 佔 2.6%，同頻道鄰居的 SSID 也算），撐不到的用戶端連不上來；固定速率的流量依「流量 ÷ 連線速率的一半」佔掉空中時間，其他用戶端只拿得到剩下的（`iperf3` 與速率目標的說明寫出誰佔了多少）；基地台「無線電」分頁列出每個頻段的信標與各台用戶端的佔比；舊型的無線攝影機（只有 2.4 GHz、訊號弱時退到 2 Mbps、有線優先） | 10-16 |
| Wi-Fi 7 與效率設定 | ✅ | Wi-Fi 7 的三頻基地台（2.5GbE 上行）與筆電：6 GHz 320 MHz（約 5.8 Gbps）、MLO（6 GHz + 5 GHz 同時傳、速度相加；基地台要打開、SSID 要純 WPA3，混合模式只連一條）；band steering（只看訊號挑頻段的雙頻設備，5 GHz 夠好就推過去）；airtime fairness（一直在送的設備最多用平均分的空中時間）；一大群用戶端（`state.wifiCrowd`）各自搶頻道時效率下降，OFDMA 讓 Wi-Fi 6 的用戶端一起傳；只有 2.4 GHz 的 IoT；無線電分頁的 320 MHz、MLO、band steering、ATF、OFDMA 與效率說明；`iw dev wlan0 link`（HT / VHT / HE / EHT 的 MCS、MLO 的每一條） | 14-7 |
| 訪客功能 | ✅ | 用戶端隔離、Captive Portal（入口網頁、pre-auth ACL、DNS 偵測、8 小時 session）；隱藏 SSID（掃描清單看不到、手動輸入名稱照樣連得上）、MAC 過濾（只允許 / 封鎖清單，基地台不讓它關聯）；訪客碼（入口網頁要輸入櫃台產生的 6 位數字，碼有時效，過期就要重新登入） | 5-3、5-6 |
| Mesh 與無線橋接 | ✅ | 基地台的 mesh 角色（Root：有線上行；Mesh：從 5 GHz 接到 root 或另一台已經連上的 mesh 基地台，多跳）、mesh 金鑰；回程看兩個方向裡比較弱的訊號（-75 dBm 以上），頻道寬度每減半多 3 dB；回程速率依訊號與寬度，和用戶端共用同一個 5 GHz 無線電；回程沒連上的 mesh 基地台不廣播 SSID；mesh 基地台的 LAN 埠接有線設備（無線橋接，回程像一條看不見的 Trunk）；PoE 電源供應器 (injector)；場景裡的紫色虛線、封包動畫走回程；測速顯示回程是最慢的一段 | 5-7 |
| 現場勘測 | ✅ | 有牆的關卡顯示訊號熱力圖；訊號量測：上方的按鈕打開之後，滑鼠在地板上移動就顯示那個位置收到每台基地台的 5 / 2.4 GHz 訊號（含牆的衰減、穿過幾道牆，回程沒連上的 mesh 基地台量不到）；自由模式可以畫牆（選材質、在地板上拖曳，對齊 0.5 格；清除所有的牆），有牆就畫熱力圖（預測） | 14-2 |

## 8. IPv6

| 功能 | 狀態 | 說明 | 關卡 |
| --- | --- | --- | --- |
| 位址與鄰居探索 | ✅ | Link-local、SLAAC、NDP；桌機、筆電、手機的 SLAAC 用穩定隱私識別碼（RFC 7217）加暫時位址（RFC 8981），伺服器與網路設備用 EUI-64；`ip -6 addr` 的 `mngtmpaddr`、`temporary` 與壽命；鄰居快取：NS 送到被請求節點的多點傳送位址、NA 單點傳送回來，REACHABLE → STALE → DELAY → 單點傳送的確認（TCP 連線成功由上層確認），RA 帶來的路由器項目，`show ipv6 neighbors`、`clear ipv6 neighbors`、主機的 `ip -6 neigh`、狀態分頁的卡片；ICMPv6 的 Destination Unreachable（no route / administratively prohibited / address unreachable）是真的封包，照路由器的路由表送回來源：主機的 `ping`（`From … Destination unreachable: …`）、`traceroute`（`!N` / `!X` / `!H`）、`curl` / `telnet` 的錯誤，IOS 的 `ping` / `traceroute` IPv6 位址（`U` / `A` / `H`、`source`），FortiGate 的 `execute ping6` / `tracert6`；IPv6 的 MTU：路由器不分段、回 Packet Too Big，來源記下路徑 MTU（10 分鐘）之後自己分段，`ipv6 mtu`（RA 的 MTU 選項跟著它，主機照著用）、`show ipv6 mtu`、`ping ipv6 … size`（`B.!!!`）、主機的 `ping -s` / `-M do`、`ip -6 route get` / `show cache`；TCP 的三向交握、MSS（MTU − 60）、資料區段的 PMTUD 與黑洞（Packet Too Big 被 ACL 擋掉）、`ipv6 tcp adjust-mss`；OSPFv3 兩端 `ipv6 mtu` 不一樣卡在 EXSTART（`ipv6 ospf mtu-ignore`） | 9-1 |
| 靜態路由與雙協定 | ✅ | `ping` 支援 IPv6；`show ipv6 route`、`show ipv6 interface brief` | 9-2 |
| DHCPv6 | ✅ | RA 的 M / O / A 旗標、Stateless 與 Stateful、Relay、binding、DUID / IAID；收不到 RA 時自己試 DHCPv6（Windows 的行為）；Prefix Delegation：ISP 的線路委派 /56，IOS 的 `ipv6 dhcp client pd`、一般前綴 `ipv6 address <名稱> ::1:0:0:0:1/64`、`ipv6 address autoconfig [default]`、`show ipv6 general-prefix`、`show ipv6 dhcp interface`；網際網路有 IPv6 的主機與 AAAA、委派出去的前綴路由指回客戶，別的前綴沒有回程 | 9-3、9-9 |
| OSPFv3 | ✅ | 和 OSPFv2 共用同一套計算（DR / BDR、計時、多區域、ECMP、E2 預設路由）；link-local 鄰居與下一站、Router ID 仍是 32 位元（NORTRID）、被動介面、`show ipv6 ospf …` | 9-4、9-8 |
| IPv6 的 ACL 與防火牆政策 | ✅ | IOS 的 IPv6 ACL（`ipv6 traffic-filter`、序號、隱含的 ND 允許規則、命中次數；埠的條件 `eq` / `neq` / `gt` / `lt` / `range`；ICMP 類型含 `time-exceeded`、`port-unreachable`、`no-route`、`no-admin`；`show ipv6 access-list [<名稱>]`、`clear ipv6 access-list`）；FortiGate 的 IPv6：介面的 `config ipv6`（static、dhcp 與前綴委派、delegated 子網路、送 RA）、政策的 srcaddr6 / dstaddr6（只寫 IPv4 位址的政策不放行 IPv6，隱含拒絕會指出是哪一條）、圖形介面的 IPv6 欄位 | 9-5、9-10 |
| DNS 的 AAAA 記錄 | ✅ | AAAA（CNAME 一樣追下去）、快取、`nslookup -type=aaaa`；有全域 IPv6 的電腦優先用 AAAA（RFC 6724），`ping -4 / -6`，瀏覽器與 curl 的 Happy Eyeballs。DNS 查詢走 IPv4 | 9-7 |
| 過渡機制 | ✅ | IPv6 經過 IPv4 的 Tunnel（GRE、`tunnel mode ipv6ip`，OSPFv3 在 Tunnel 上）；IOS XE 的 stateful NAT64（`nat64 prefix stateful`、`nat64 v6v4 list … overload`、介面的 `nat64 enable`、`show nat64 translations / statistics`）與 DNS 伺服器的 DNS64（只有 A 記錄時用前綴合成 AAAA）、DNS 伺服器的轉送 (forwarder)、IPv6-only 的主機用 IPv6 查 DNS | 9-11 |
| EIGRP for IPv6 | ✅ | 傳統模式（`ipv6 router eigrp <AS>`、介面上 `ipv6 eigrp <AS>`、Hello / Hold / 彙總 / 驗證 / split-horizon、`shutdown`）與 named mode（`address-family ipv6`，所有 IPv6 介面自動加入、`af-interface` 底下 `shutdown` 排除）；和 IPv4 同一套 DUAL、stub、Active 與 SIA；鄰居與下一站是 link-local；Router ID 仍是 32 位元，純 IPv6 的路由器選不出來就不啟動；`redistribute connected \| static \| rip <名稱>`；`show ipv6 eigrp neighbors \| topology \| interfaces`、`show ipv6 route eigrp`、`show ipv6 protocols`；路由分頁的 EIGRP for IPv6 卡片 | 9-12 |
| RIPng | ✅ | `ipv6 router rip <名稱>`、介面上 `ipv6 rip <名稱> enable`（名稱只在本機有意義）、UDP 521 / FF02::9、link-local 的下一站；IOS 的 metric（送出 1、收到再加 metric-offset，隔一台是 [120/2]）、16 到不了；30 秒更新、180 秒 expire、holddown 0；split horizon、poison reverse；`default-information originate \| only`；`redistribute connected \| static \| eigrp \| ospf [metric]`，EIGRP 也能重分配 RIPng；`show ipv6 rip [database \| next-hops]`、`show ipv6 route rip` | 9-12 |
| IPv6 over VPN | ✅ | GRE over IPsec 載 IPv6；`tunnel mode ipsec ipv4` 的 VTI 只載 IPv4，OSPFv3 的 Hello 過不去 | 9-8 |

## 9. 高可用

| 功能 | 狀態 | 說明 | 關卡 |
| --- | --- | --- | --- |
| 故障演練 | ✅ | 任務目標可以指定讓某台設備或某條線路故障，再驗證連線 | 7-3、8-3 |
| STP 備援路徑 | ✅ | 轉送中的線路或根橋故障時，被封鎖的埠經過 listening、learning 之後接手 | 8-1 |
| EtherChannel 成員故障 | ✅ | 一條成員線路斷了，流量留在剩下的成員上，Port-channel 不中斷 | 8-2 |
| VRRP / HSRP | ✅ | 兩種協定分開：群組號碼、preempt 的預設值（VRRP 會搶、HSRP 不會）、接手時間（VRRP 約 3 秒、HSRP holdtime 10 秒）；協定或群組不一致時兩台都當 Active；`show standby [brief]`、`show vrrp brief`；驗證（明文、MD5 的 key-string 或 key-chain）與計時器（`timers`、VRRP 的 `timers advertise` 與 `timers learn`）：不一樣就互相聽不到、兩台都當 Active（`%HSRP-4-BADAUTH`），介面卡片的「驗證與計時器」 | 8-3、8-7、19-4 |
| 雙 WAN、Spine-Leaf | ✅ | 兩條對外線路一主一備；Spine-Leaf 任何一台 Spine 故障，Leaf 還有別條路 | 4-2、7-3 |
| 物件追蹤與 IP SLA | ✅ | `track` 物件（介面的線路協定、IP SLA 的可達性）；`standby` / `vrrp … track … decrement`；靜態路由的 `track`；IP SLA icmp-echo（source-interface、frequency，依探測的節拍才發現變化，沒有 `start-time now` 會停在 pending）；`show track`、`show ip sla statistics`；網際網路設備可以模擬「業者骨幹故障」 | 7-5、8-7 |
| BFD | ✅ | `bfd interval … min_rx … multiplier …`、OSPF 的 `bfd all-interfaces` / `ip ospf bfd`、BGP 的 `fall-over bfd`；兩端都要設；中間隔著交換器時一秒內發現鄰居失聯；`show bfd neighbors`。另有 OSPF fast hello（`dead-interval minimal hello-multiplier`） | 8-8 |
| 堆疊、MLAG / vPC | ✅ | Catalyst 9300 的堆疊（StackWise-480）：兩台成員是一台交換器（埠名稱 Gi2/0/1、一份設定、一個 STP bridge），Active / Standby / Removed 的角色、優先權（`switch N priority`，特權模式、不在 running-config）、選 Active（優先權 → MAC，不搶回，整個堆疊重新開機才重選）、成員故障時它的埠全部斷線、Standby 接手 (SSO)、堆疊線（Full / Half ring）、跨成員的 EtherChannel；`show switch [detail \| stack-ports]`、`show redundancy`、`show inventory`、running-config 的 `switch N provision`；「堆疊」分頁、故障演練的 `member`。Nexus 的 vPC：`feature vpc`、`vpc domain`（`peer-keepalive destination … source … vrf …`、`role priority`、`peer-gateway`、`auto-recovery`）、`interface port-channel N` → `vpc N` / `vpc peer-link`；兩台報出同一個 LACP 身分，下面的 Port-channel 跨兩台；vPC 編號與成員埠設定的一致性檢查（secondary 暫停）；peer-link 斷線時 keepalive 通 → secondary 暫停 vPC、不通 → dual-active；從 peer-link 收到的不送往兩邊都在用的 vPC；`show vpc [brief \| peer-keepalive]`、`show port-channel summary`、running-config | 4-9、8-13 |
| EVPN multi-site | ✅ | `evpn multisite border-gateway <站點>`、nve1 的 `multisite border-gateway interface loopback<N>`（VIP）、`member vni` 底下的 `multisite ingress-replication`、介面的 `evpn multisite fabric-tracking` / `dci-tracking`、鄰居的 `peer-type fabric-external`。BGW 跨站點轉送 EVPN 路由時下一站換成自己的 VIP，Leaf 看不到其他站點的 VTEP；BUM 在 BGW 從 fabric 轉往 DCI（或反過來），同一邊不送回去；沒有 tracking 的介面或全部斷了就是隔離（不轉送跨站點的路由）；`show nve interface nve1 detail`（bgw-if 與原因）、`show nve multisite dci-links / fabric-links`、`show nve vni` 的 MS-IR。一個站點一台 BGW | 21-9 |
| EVPN 的 ESI 多重歸屬 | ✅ | `evpn esi multihoming`、`interface port-channel N` → `ethernet-segment <編號>` → `system-mac <MAC>`：同一個 ES 的 Leaf 報出同一個 LACP 身分，下面的交換器兩條都綁起來，不需要 peer-link；DF（VTEP 位址最小的成員）才把 VXLAN 收到的廣播送進 ES，從同一個 ES 的另一台收到的不再送回去（split horizon）；`show nve ethernet-segment`（ESI、DF、Active VTEPs） | 21-7 |
| 防火牆 HA | ✅ | FortiGate 的 FGCP Active-Passive：heartbeat 介面直接對接、群組名稱 / ID / 密碼與型號、版本要一致；選主要機依監控的介面 → HA uptime → priority → 序號（override enable 時 priority 在 uptime 前面）；主要機同步設定（priority、override、名稱除外）、主要機的介面用虛擬 MAC、次要機的資料介面不運作；session-pickup 同步連線表；heartbeat 斷了兩台都當主要機 (split brain)；`config system ha`、`get system ha status`、圖形介面的 HA 分頁 | 8-10 |
| GLBP | ✅ | AVG 選舉（同 HSRP，preempt 預設關）、最多四台 AVF 各一個虛擬 MAC（0007.b400.XXYY）、round-robin / host-dependent、AVF 失聯 10 秒後由其他 AVF 接手；`show glbp brief` | 8-9 |
| GLBP 的權重 | ✅ | `glbp <群組> load-balancing weighted`（AVG 依權重比例發虛擬 MAC）、`glbp <群組> weighting <最大值> [lower <n>] [upper <n>]`、`glbp <群組> weighting track <物件> [decrement <n>]`：權重掉到 lower 以下就不再轉送自己的虛擬 MAC、立刻交給別的 AVF，回到 upper 以上才拿回來（lower 預設 1）；`show glbp`（Weighting、thresholds、每個 Forwarder 由誰轉送）；介面卡片的權重、門檻與權重的追蹤 | 8-16 |
| 防火牆 HA 進階 | ✅ | heartbeat 經過交換器（兩台的埠要在同一個廣播網域）；保留的管理介面（`ha-mgmt-status`、`config ha-mgmt-interfaces`：不同步、每台自己的位址，次要機也能直接管理）；Active-Active（`set mode a-a`、`load-balance-all`）：主要機把要做安全檢查的連線依雜湊分給兩台，開了 IPS / 防毒 / 應用程式控管的流量受每台的 Threat Protection 規格限制（60F 700 Mbps、100F 1 Gbps；背景流量與 iperf3 都算），單一連線不會變快；HA 分頁的模式、load-balance-all 與管理介面 | 8-17 |
| 電力備援 | ✅ | 兩個電源槽的設備（FG-100F、Catalyst 9300、Nexus、9800、機架伺服器）：每個 PSU 裝了沒、接 A 路或 B 路；全部沒電的設備關機、斷線的原因寫出是哪一路斷電；故障演練可以讓某一路斷電；`show environment power`（Catalyst 與 Nexus 的格式）、「電源」分頁；UPS 的負載、過載與電池時間；機櫃每一路 PDU 的容量與斷路器 | 4-6、4-10、22-6 |
| 三相 PDU 的每一相與插座 | ✅ | 機櫃 PDU 的插座照相位分組（1 – 8 L1、9 – 16 L2、17 – 24 L3，對中性線 230 V），電源供應器可以指定插在第幾個插座（「電源」分頁）；每一相各自算電流，任何一相超過每相的額定就跳脫（總負載可能才三成），原因寫出三相各多少；機櫃立面圖顯示每一相的電流；「一路單獨扛」的檢查也看每一相；Dell XE9680（八張 GPU、八張 400G 後端網路卡、六個 2800 W 電源供應器 3 + 3、6U） | 22-9 |

## 10. 時間、效能與流量

| 功能 | 狀態 | 說明 | 關卡 |
| --- | --- | --- | --- |
| 模擬時鐘 | ✅ | 暫停、1× / 10× / 60×、前進 30 秒、快轉到收斂 | — |
| 協定計時器 | ✅ | STP、OSPF、VRRP、DHCP 租約、ARP 快取 | 8-1、8-8 |
| 頻寬模型 | ✅ | 找出路徑上最慢的一段；全雙工、半雙工、duplex mismatch、Wi-Fi、IPsec 各有折扣 | 10-4、13-2 |
| `iperf3` 與速率目標 | ✅ | 主機的 `iperf3` 量兩點之間的吞吐量；任務可以要求最低的傳輸速率，沒過時指出最慢的那一段與原因 | 10-4、10-16 |
| 延遲 | ✅ | 通話依每個出口佇列算出延遲、抖動與遺失（再換算成 MOS）；`ping`、`traceroute` 的時間一段一段加起來：每台設備的轉送時間、封包大小 ÷ 線路速率、距離、Wi-Fi（訊號弱或干擾多更慢）、雙工不一致、線路忙的時候的排隊，再加上回應的那台設備的 CPU；ISP 的網際網路約 9 ms | 7-13、12-2 |
| 其他逾時 | ✅ | MAC 位址表、NAT 轉換表、防火牆連線、IPsec SA 都會過期；SSH / Telnet 是長時間保持的連線，閒置太久會被設備登出、或被路上的防火牆忘掉 | — |
| 開機時間 | ✅ | 依機型 2 秒到 4 分鐘；按下電源或 `reload` / `execute reboot` 之後，這段時間和關機一樣 | — |
| 流量互相擠壓 | ✅ | 背景流量依路徑上剩下的頻寬分配（小的先滿足、其餘平分，近似 TCP 公平分享）；`iperf3` 與檔案傳輸會和它們搶頻寬 | 11-7、21-2 |
| QoS | ✅ | MQC：class-map、policy-map（priority / LLQ、bandwidth、fair-queue、queue-limit、set dscp、police、shape 加子政策）、service-policy；Catalyst 2960 的 `mls qos`、trust 與 CoS→DSCP 對照表、AutoQoS；營運商的 CIR 管制；`show policy-map interface` | 12-2、12-4 |
| 無損乙太網路（RoCEv2） | ✅ | 訓練工作的 RDMA 流量（`state.rdma`）照 max-min 分配；塞住的出口往回逐跳檢查分類（NX-OS 的 type qos）、no-drop（network-qos 的 `pause pfc-cos`）、PFC（交換器的埠與伺服器的網路卡，auto 靠 DCBX）、ECN（queuing 的 `random-detect … ecn` 與兩端的 DCQCN）：掉封包只剩四分之一、只靠 PFC 會連帶暫停同一個優先權的其他流 (head-of-line blocking)、ECN 加 PFC 才是無損又不互相拖累；PFC storm 一路回堵，PFC watchdog 關掉卡住的佇列；`show interface priority-flow-control`、`show queuing interface`、`show queuing pfc-queue`、`show policy-map system`；伺服器的 `mlnx_qos`、`cma_roce_tos`、`rdma statistic`、`ib_write_bw`；`rdma` 任務目標與 storm 的故障演練 | 22-3 |
| 排程事件 | ✅ | 關卡劇本 `s.script`：時間到了切斷 / 修好線路、開關背景流量，跳出通知，線路的說明寫出原因；快轉到收斂不會特地跳過去 | 12-4 |
| 流量產生器與流量圖 | ✅ | 主機可以新增持續傳輸；網管畫面有每條線路的使用率與趨勢；2D 拓撲圖的「流量熱圖」：每條線依比較忙的方向著色（綠、黃、橘、紅）、越忙越粗，中間標出 Mbps 與使用率 | 11-4、21-2 |

## 11. 設備管理與維運

| 功能 | 狀態 | 說明 | 關卡 |
| --- | --- | --- | --- |
| 圖形介面 | ✅ | 每一種設備都有對應的設定頁面與即時狀態 | — |
| IOS CLI | ✅ | 模式切換（巢狀的子模式 `exit` 一次回一層，不認得的指令先往上一層找）、縮寫、`no`、Tab 補齊、`?` 說明、`do show`、管線過濾（include / exclude / begin / section / count）、一次貼上多行 | — |
| IOS 的查看指令 | ✅ | 四十多個 `show` 指令，包含 MAC 位址表、NAT 轉換表、IPsec SA、時鐘、NTP、紀錄、介面計數器、SPAN、登入的使用者、flash、開機設定、SSH、SNMP | 10-2 |
| 設定可以整份貼回 | ✅ | 測試對 216 台 Cisco 設備、10 台 FortiGate 逐一驗證 | — |
| running / startup-config | ✅ | `write memory`、`reload`、未存檔的提示、斷電後回到上一次存檔 | 11-1 |
| FortiOS CLI | ✅ | `config` / `edit` / `set` / `next` / `end`、`show`、`get`、`diagnose`、`execute ping` | — |
| 主機終端機 | ✅ | Linux 的 bash：`ip addr / route / neigh / -s link / maddr`、`ethtool`、`nmcli`、`dhclient`、`ping`、`traceroute`、`nslookup` / `dig` / `host`、`resolvectl`、`curl`、`nc`、`timedatectl`、`update-ca-certificates`、`iperf3`；Windows 的指令會提示 Linux 上對應的寫法；`ping` 一秒一個、一直送到 Ctrl+C（`-c`、`-i`、`-w`），每個封包用當下的網路真的走一次、最後印統計；`snmpget` / `snmpwalk` / `snmpset`；`sudo ip link set dev eth0 address <MAC>`、`ethtool -P`；`traceroute` 送真的探測封包（預設 UDP、`-I` ICMP Echo、`sudo traceroute -T -p <埠>` TCP SYN，`-n` / `-q` / `-m` / `-f`），`ping -t <TTL>` | 11-16 |
| 封包追蹤 | ✅ | 每一段的 MAC、IP、TTL、埠號、TCP 旗標都可以打開看 | 18-1 |
| 封包擷取 | ✅ | 主機上的 Wireshark：顯示篩選、逐層標頭；FortiGate 的 `diagnose sniffer packet`；匯出 .pcap（真正的封包位元組與檢查碼，用 Wireshark 打得開）；IOS XE 的 Embedded Packet Capture（`monitor capture <名稱> interface … both \| in \| out`、`match any \| ipv4 [protocol] <來源> <目的>`、`start` / `stop`、`show monitor capture [<名稱>] [buffer brief \| detailed]`、`export flash:<檔名>.pcap` 再 `copy` 到 TFTP 伺服器，伺服器的檔案分頁可以下載）；背景的控制訊框也擷取得到（同一個 VLAN 的 OSPF / EIGRP / RIP / HSRP / VRRP / GLBP / PIM 的 Hello 與 IGMP，線上的 LACP、UDLD、VTP，依模式的設定 BPDU / RST BPDU / MST BPDU），依時間排序，匯出的位元組帶著驗證與計時器的欄位；IPv6 的封包（ICMPv6 Echo、NS / NA、定期的 Router Advertisement、TCP / UDP），篩選 `ipv6`、`icmpv6`、`ipv6.addr`，追蹤紀錄的「封包檢視」也有 IPv6 的標頭；來源分段的 IPv6 封包是好幾片（Fragment 標頭，`ipv6.fraghdr`，pcap 可以重組）、Packet Too Big（`icmpv6.type == 2`）、TCP 的 MSS 與資料區段；traceroute 的探測封包與每一站回的 Time Exceeded、目的地回的 Port Unreachable（`icmp.type == 11`、`ip.ttl == 1`、`udp.dstport == 33434`、`ipv6.hlim == 1`）；TCP 的旗標（`tcp.flags.reset == 1`、`tcp.flags.syn == 1`、`tcp.flags.fin == 1`…），連線結束的 FIN 也擷取得到 | 6-9、19-7 |
| FortiGate 的 debug flow | ✅ | `diagnose debug flow`：收到封包、找路由、符合哪一條政策、SNAT / DNAT、進 VPN、沒有符合的連線 | — |
| 遠端登入 | ✅ | 主機 `ssh` / `telnet` 進 IOS 與 FortiGate 的命令列；金鑰指紋、密碼錯誤次數、閒置登出、`terminal monitor`；RSA 金鑰的產生與重建、vty 的 `login` / `login local` / 線路密碼 | 11-3、11-11 |
| IOS 的診斷指令 | ✅ | `traceroute`、`show interfaces`、`show ip protocols`、`show ip ospf interface brief`；`debug ip packet` / `icmp`、`debug ip ospf adj` / `hello`（區域、計時器、遮罩、驗證、MTU 的 IOS 15 訊息）、`debug ip dhcp server packet` / `events`（DORA、續約）、`debug crypto isakmp` / `ikev2` / `ipsec`（重送、金鑰、提案、proxy ID）；Router ID 重複記 `%OSPF-4-DUP_RTRID_NBR` | 10-3、10-5 |
| 設定備份與還原 | ✅ | `copy running-config tftp:` / `ftp:`、`copy tftp: running-config`（合併）與 `startup-config`（取代）；FortiGate 的 `execute backup` / `restore config` | 11-1、11-5 |
| 韌體與開機 | ✅ | flash / bootflash 的檔案與空間、`verify /md5`、`boot system`、開機時跳過不存在 / 損毀 / 平台不符的映像檔、ROMMON；FortiGate 的 `execute restore image` 與升級路徑 | 11-2、11-13 |
| 設定管理進階 | ✅ | `archive`（path、maximum、write-memory 自動封存）、`show archive`、`show archive config differences`（Contextual Config Diffs）、`configure replace`（list、force）、`archive log config`（誰、從哪條線、打了什麼；notify syslog、hidekeys）；`time-period` 定時封存；IOS XE 的 install 模式（Catalyst 9300 出廠就是 INSTALL：從 packages.conf 開機）：`install add file … [activate commit]`、`install activate` / `commit`、`install remove inactive`（連還沒 add 的 .bin 也會刪）、`show install summary` 的 I / U / C、`show version` 的 INSTALL / BUNDLE；解開的套件要有空間，activate 會重新開機（沒存檔的設定會不見） | 11-5、11-13 |
| 監控 | ✅ | Syslog 伺服器、SNMP 網管（輪詢、使用率、Trap）；NetFlow（傳統與 Flexible NetFlow、快取、匯出到收集器、Top Talkers） | 11-4、11-7 |
| Streaming telemetry 與 Nexus Dashboard | ✅ | NX-OS 的 model-driven telemetry（dial-out：destination-group、sensor-group、subscription、`use-vrf`），每一條連線真的用 TCP 從指定的 VRF 連到收集器；`show telemetry transport [detail]`。Nexus Dashboard Insights：站點的交換器與遙測狀態、異常清單（Interface down、MTU mismatch、BGP、NVE），只看得到有送資料的交換器 | 21-8 |
| 其他廠牌的 CLI | ✅ | Juniper EX2300 的 Junos：operational / 設定模式、set / delete 改候選設定、`commit`（`commit check` 的錯誤：未定義的 VLAN、access 模式多個 VLAN、native-vlan-id 沒放進 members）、`show \| compare`、`rollback`、離開時提醒沒 commit 的設定；`show vlans`、`show interfaces terse`、`show ethernet-switching table`、`show configuration`、`show system commit`；不送 DTP、trunk 預設沒有 native VLAN。Linux 的 `nmcli`：`device status`、`connection show [名稱]`、`connection modify`（ipv4.method / addresses / gateway / dns；沒寫 /長度是 /32；要 sudo）只改設定檔、`connection up` 才套用。MikroTik hEX 的 RouterOS：選單路徑（/ip address、/ip dhcp-client、/ip route、/ip firewall nat、/ip dns、/interface、/system identity，可以先切換選單再下指令）、print / add / remove / set、名稱=值的參數、改了立刻生效、/export、/ping。Aruba CX 6100 的 AOS-CX：`vlan access`、`vlan trunk native` / `allowed`（VLAN 要先建）、介面範圍 1/1/1-1/1/4、`show vlan`、`show interface brief`、`show running-config`、`show lldp neighbor-info`；只講 LLDP，Catalyst 要 `lldp run` | 2-6、10-13、10-15、11-16 |
| 文件產出 | ✅ | 2D 拓撲圖匯出成 SVG（樣式寫進檔案、裁到內容範圍、加上關卡名稱）與 PNG；IP 位址規劃表（設備、介面、位址、網段、來源、閘道、VLAN、VRF、說明，網段摘要），複製到試算表或下載 CSV；Artifact 版改成顯示內容讓人複製 | 11-9 |

## 12. 自動化、雲端與虛擬化

| 功能 | 狀態 | 說明 | 關卡 |
| --- | --- | --- | --- |
| REST API / RESTCONF / NETCONF | ✅ | IOS XE 的 RESTCONF（介面、主機名稱、VLAN、靜態路由）、Basic 驗證、JSON / XML、狀態碼、自簽憑證；NETCONF（`netconf-yang`、SSH 的 830 埠要有 RSA 金鑰、<hello> 的 capabilities、running 的 <get-config> / <edit-config>、<rpc-error>）；主機的 API 分頁、curl 與 netconf-console2 | 15-1、15-4 |
| 設定檔與批次部署 | ✅ | Ansible：inventory、YAML、network_cli、cisco.ios 資源模組、ios_config / ios_command、--check、冪等。Terraform：main.tf（HCL，aws_security_group 的 inline 規則）、init / validate / plan / apply（要回答 yes）、組態漂移 (drift)、import、apply -refresh-only、terraform.tfstate | 15-2、15-6、16-5、21-6 |
| Python 腳本 | ✅ | 自動化工作站的「Python」分頁與 `python3`：Python 3 的子集（資料型態、流程、函式、例外、f-string、推導式），Traceback 照 Python 的格式；`requests` 真的走網路到 RESTCONF（SSLError、InsecureRequestWarning、XML 與 `.json()`、`raise_for_status()`、ConnectionError），`netmiko` 用 SSH 登入 IOS 下指令；`json`、`urllib.parse`、`re` | 15-7 |
| 控制器式網路 | ✅ | Catalyst Center：Token 驗證的北向 API、SNMP / SSH 輪詢的設備清單、AI 驅動的問題清單；範本（Velocity 變數、草稿與提交的版本、用 SSH 部署到選取的設備、每台的 SUCCESS / FAILURE 與失敗的那一行；部署成功的設備存進 startup-config，失敗的不存）；API 只能讀取，範本只能在圖形介面部署 | 15-3、15-5 |
| SD-Access | ✅ | Catalyst 9300 的 `router lisp`（locator-set、`service ipv4`、instance-id 與 `eid-table vrf`、dynamic-eid、CP 的 site 與 eid-record）、anycast gateway（VLAN 介面的 `mac-address 0000.0c9f.f341` 與 `lisp mobility`）；edge 用 device-tracking 學到端點，經過 TCP 4342 的 session 向 control plane 註冊（金鑰不對是 Authentication failure、範圍外是 Not valid site eid prefix）；map-cache：查到是 complete、查不到先送 border（PETR）、Negative Map-Reply 是不重疊的最大區塊；VXLAN（UDP 4789，VNI 是 instance-id）帶著 SGT，在出口的 edge 照 `cts role-based permissions` 執行；border 的 IP pool 是 LISP 的 Null0 路由，交接 VLAN 接 fusion router；edge 的 `show lisp instance-id … map-cache` 列出自己的 dynamic-EID 網段（`via dynamic-EID, send-map-request`），項目照 EID 排；Catalyst Center 的「SD-Access」分頁：Fabric 的角色與狀態、重新佈建（SSH 推整份設定，成功就 `write memory`；送到一半失敗的不存檔）、Host Onboarding、Group-Based Access Control 的矩陣 | 15-8 |
| Cisco ACI | ✅ | APIC 的物件模型：Fabric Membership（LLDP 探索、Nodes Pending Registration、Node ID 與名稱、TEP）、Access Policies（VLAN pool → physical domain → AAEP → interface policy group → interface profile → switch profile）、Tenant（VRF 的 enforced / unenforced、BD 與 pervasive gateway、Application Profile、EPG 的 domain 與 static port、contract 的 subject 與 filter）；static port 整條解析，F0467 的 invalid-vlan、invalid-path、encap-already-in-use 照原文；Leaf 學端點（埠 + encap → EPG、只學 BD subnet 裡的位址）、跨 Leaf 經過 Spine 的 iVXLAN（同一個 BD 橋接：ARP 不泛洪、BD 的 VNID、TTL 不變；不同的 BD 在入口的 Leaf 路由、VRF 的 VNID）、一台 Spine 斷線改走另一台；zoning rule（pcTag、fully_qual(7)、implicit deny 的 any_any_any(21)、packet-log deny）。ACI 模式的 Leaf / Spine 只能 show（`show lldp neighbors`、`show discoveryissues`、`show isis dteps vrf overlay-1`、`show vlan extended`、`show endpoint`、`show zoning-rule`、`show ip route vrf`、`show logging ip access-list internal packet-log deny`），APIC 的 CLI 有 `acidiag fnvread`、`moquery -c fvCEp`、`moquery -c faultInst` | 21-10 |
| 雲端 | ✅ | AWS 的 VPC：子網路與路由表、IGW 與彈性 IP、NAT 閘道、安全群組、網路 ACL、VGW 與站對站 VPN（路由傳播、下載設定檔）、應用程式負載平衡器（接聽器、目標群組、健康檢查要過目標的安全群組與網路 ACL、沒有健康的目標回 503）、多個 VPC：VPC peering（要對方接受、網段不能重疊、不能轉送）與 Transit Gateway（attachment、路由傳播、靜態路由） | 16-1 – 16-4 |
| 虛擬化 | ✅ | VMware ESXi 主機：虛擬交換器、連接埠群組與 VLAN 標籤 (VST)、vmk0 管理介面、虛擬機器（虛擬網卡只能接主機的虛擬埠）、不送 DTP / BPDU；NIC teaming：vmnic0、vmnic1 兩張上行（依虛擬埠輪流分配、斷線自動改走另一張、Active / Standby、上行之間不轉送、從上行收到的廣播只交給固定走那張的 VM）；路由器的 VRF 見第 3 節；vMotion：其他的 VMkernel 介面卡（vmk1…：連接埠群組、IP、啟用 vMotion）、相容性檢查（兩台主機的 vMotion 介面卡用 TCP 8000 真的連一次、目的主機要有同名的連接埠群組與空的虛擬埠；只比對名稱、不比對 VLAN）、遷移時虛擬網卡接到目的主機同名的群組 →「虛擬機器」分頁；IP hash 的 teaming：vSwitch 的上行綁成一條靜態的 EtherChannel（標準 vSwitch 不會 LACP，交換器要 mode on），「上行」卡片選負載平衡；Distributed Switch 的 LACP LAG 沒有另外做 | 17-1、17-4、17-5、17-6 |
| 容器 (Docker) | ✅ | Linux 主機上的 Docker：預設的 bridge 網路（docker0、veth、172.17.0.0/16）、`-p [位址:]主機埠:容器埠` 發佈（埠對錯會被重設、只綁 127.0.0.1 別台連不到、同一個埠不能發佈兩次）、改連接埠要重建容器；`docker ps / run / stop / start / rm / port / logs / inspect / images / network ls`、`ip addr` 看得到 docker0 與 veth；主機的「Docker」分頁 | 17-3 |

## 13. 設備型錄

| 功能 | 狀態 | 說明 | 關卡 |
| --- | --- | --- | --- |
| 用戶端 | ✅ | Dell OptiPlex 7010、Lenovo ThinkPad T14、ThinkPad X1 Carbon Gen 13（Wi-Fi 7）、Acer Aspire 5（舊的 Wi-Fi 5 筆電）、Apple iPhone 15、Zebra MC3200（舊型手持掃描器）、Advantech WISE-4250（2.4 GHz 的 IoT 閘道）、HP LaserJet Pro M404dn / M404dw | — |
| 伺服器與儲存 | ✅ | Dell PowerEdge T150、PowerEdge R650、R760（兩張 FC HBA）、Synology DS224+、NetApp AFF A400（FC 陣列）；FC 交換器 Cisco MDS 9148T、9132T | 22-7 |
| Cisco UCS | ✅ | UCS 6454 Fabric Interconnect（一對，end-host mode、FC 上行是 NPV）、B200 M6 刀鋒；UCS Manager：服務設定檔（關聯、vNIC / vHBA、SAN 開機）、LAN cloud 的 VLAN、vNIC 範本與 native VLAN、VSAN、MAC / WWPN 集區；Intersight Managed Mode 的 FI、X210c M7 compute node、C220 M7（VIC 1457）：Device Connector 與 claim、domain profile（VLAN policy、port policy 的埠角色）、伺服器的發現、server profile（LAN connectivity、Ethernet Network Group、MAC pool）、Veth 與 ENM pinning、vNIC 的 fabric failover；UCS Manager 的維運：備份（Full state、All configuration、System、Logical，Password Encryption Key，SCP 到備份伺服器）、Auto Install（subordinate 先重開、primary 等 Pending Activities 確認、primary 換手）、vNIC 範本的 fabric failover、主機韌體套件與維護政策（Immediate、User Ack、Timer Automatic）、升級期間的監看 | 4-12、4-13、4-14 |
| Hub 與非網管交換器 | ✅ | NETGEAR EN104TP、TP-Link TL-SG105 / TL-SG108 | 1-1、8-15 |
| 家用路由器與 AP | ✅ | ASUS RT-AX58U、Ubiquiti UniFi U6 Lite、U6 Enterprise（Wi-Fi 6E）、U7 Pro（Wi-Fi 7，2.5GbE） | 1-3、5-1 |
| 路由器 | ✅ | Ubiquiti EdgeRouter X、Cisco ISR 4321 / 4331 | 2-5、2-6 |
| 網管交換器 | ✅ | Cisco Catalyst 2960-CX-8TC-L、2960-CX-8PC-L (PoE)、TP-Link TL-SG3210XHP-M2（2.5GbE PoE+） | 2-2、10-15 |
| 第三層交換器 | ✅ | Cisco Catalyst 9300-24T、Nexus 93180YC-FX、Nexus 9332C；ACI 模式的 Nexus 93180YC-FX（Leaf）、9332C（Spine）與 APIC（APIC-SERVER-M3） | 4-1 |
| 防火牆 | ✅ | Fortinet FortiGate 60F、100F；FortiSandbox 1000F（沙箱） | 3-1、6-24 |
| 網際網路 | ✅ | ISP、公用 DNS、外部網站與外部使用者 | 1-4 |
| 語音與監控 | ✅ | Cisco IP Phone 8841、Yealink SIP-T54W（只有 LLDP-MED）；PoE 網路攝影機（Hikvision DS-2CD2043G2-I，Class 3）與 NVR（DS-7608NXI-K2，8 路）：攝影機送固定位元率的影像（H.264 / H.265、1080p 到 4K），NVR 的錄影分頁看每一路順不順 | 12-1、12-5 |
| 無線控制器 | ✅ | Cisco Catalyst 9800-L（WLC）、Catalyst 9120AXI（輕量型 AP，802.3at PoE） | 14-1 |
| 伺服器角色 | ✅ | 已有 RADIUS、DHCP、DNS、Syslog、NTP、TFTP、FTP、SNMP 網管、CUCM、網站（HTTPS 憑證）、Docker 主機；TFTP / FTP / 網管 / CUCM 可以自己啟用；Active Directory（網域控制站的使用者、群組、停用，LDAP 389 / LDAPS 636）與 FortiGate 的 `config user ldap`（服務帳號 bind、cnid、dn、secure ldaps）、使用者群組的 `config match` 對應 AD 的群組，SSL-VPN 用 AD 的帳號登入；郵件伺服器（網域、信箱、寄不出去的佇列與原因）：員工用 587 交給公司的伺服器，伺服器查 MX、用 TCP 25 交給對方，網際網路上也有別的公司的郵件伺服器與 MX 記錄；防火牆的服務多了 SMTP、SMTPS、IMAPS，VIP 的對外位址會回應 ARP | 3-6、7-15 |
| 其他 | ✅ | 負載平衡器（F5 BIG-IP，見第 4 節）、光纖數據機（ZTE F670L：出廠是路由模式，自己撥 PPPoE、NAT、LAN 發 192.168.1.x；橋接模式只把光纖轉成乙太網路，後面的路由器穿過它撥 PPPoE；兩層 NAT 時從外面連進來會被數據機擋下）、UPS（APC Smart-UPS 1500：供應 A 或 B 路、外接電池組；市電中斷時有 UPS 的那一路靠電池撐、沒有的那一路馬上斷電；負載依每台設備的耗電平均分給還有電的電源供應器；過載直接停止輸出、電池時間 = Wh × 0.9 ÷ 負載；「UPS」分頁、電源分頁的兩路狀態、故障演練的 `utility` 與 `wait`）；Juniper EX2300（Junos，見第 11 節的其他廠牌 CLI）也；MikroTik hEX（RouterOS）、Aruba CX 6100（AOS-CX）也 | 1-5、4-8、4-10 |

## 14. 遊戲系統

還沒做完的項目暫時不做（⏸），之後再評估；已經完成的照常維護。

| 功能 | 狀態 | 說明 | 關卡 |
| --- | --- | --- | --- |
| 關卡 | ✅ | 22 章 231 關（清單見第 17 節） | — |
| 任務目標 | ✅ | ping、TCP、UDP、DHCP、設定檢查、故障演練、IPv6 ping、傳輸速率、遠端登入（SSH / Telnet 帳號密碼）、IP 電話註冊、通話品質 (MOS)、HTTPS（連得上之後還要通過憑證驗證）、路徑（一定要經過 / 不能經過某台設備）；TCP 的目標交握完還會送一個裝滿的資料區段（設了 DF），MTU 的問題才看得出來 | — |
| 觀察題 | ✅ | 任務目標的一種（`type: 'ask'`，engine/ask.js）：玩家觀察之後作答，不是把網路弄通。單選、複選、填空（MAC、IP、埠名、數字，比對前先正規化）；正確答案由關卡給的函式從目前的網路算出來（換了接線、VLAN，答案跟著變）；每個錯的選項有自己的說明，填空題可以針對常見的錯誤答案給回饋；答案存在 `state.answers`（存檔、復原、參考解法都看得到）。作答馬上判定，不影響其他目標的結果 | 18-1 – 18-5 |
| 提示與星等 | ✅ | 每關 3 個提示，看一個少一顆星 | — |
| 學習卡 | ✅ | 每關 2 到 4 張觀念說明 | — |
| 題庫 | ✅ | 297 題觀念題（含 CCNA 5.2 安全計畫的要素、封裝、TCP 的可靠傳輸、DNS 轉送器、DoS、零信任、VXLAN、RPO / RTO）、隨機產生的子網路計算題、過關後的小考 | — |
| 證照地圖 | ✅ | 七種考試的條目與關卡對照、完成進度：CCNA、Network+、Security+，加上 CCNP ENCOR（350-401 v1.2）、CCNP ENARSI（300-410 v1.1）、CCIE Enterprise Infrastructure（v1.1 實作，整理到第二層）、CCNP Data Center DCCOR（350-601） | — |
| 學習路線 | ✅ | 九條依目的排好順序的路線（src/data/paths.js）：新手入門、CCNA 重點、故障排除實戰、網路安全、廣域網路與 VPN、資料中心與雲端、無線網路、維運與自動化、CCNP / CCIE 進階；每條分階段、有進度與「接著做」，共用到 194 關 | — |
| 故障排除章 | ✅ | 網路已經設定好但被改壞，要自己找出原因 | 10-1 – 10-17 |
| 自由模式 | ✅ | 自己擺設備、接線、設定；可以存目標、匯出與匯入 | — |
| 復原與重做 | ✅ | 設定與接線的每一步都可以復原、重做（Ctrl + Z / Ctrl + Y） | — |
| 進度保存 | ✅ | 自動存檔、`?profile=` 多份進度 | — |
| 操作說明 | ✅ | 說明與圖例；第一次進第一關有互動導覽（六個步驟，依遊戲真正的狀態自動前進，可以跳過，說明裡可以重看） | 1-1 |
| 參考解法 | ✅ | 提示看完之後可以看參考解法改了哪些地方（Cisco 設備是 running-config 的差異，其他設備列出改了哪些欄位、接了哪些線），也可以讓它示範一次（重置、套用、自動跑測試，不計星） | — |
| 關卡編輯 | ⏸ | 自由模式的「關卡設計」：名稱、任務說明、提示、鎖定設備，試玩、存成自訂關卡、匯出與匯入關卡檔 | — |
| 評分 | ✅ | 實際作答時間（對照依目標數估計的標準時間）、提示、完整測試次數 → S / A / B / C；設定變更次數只供參考 | — |
| 成就 | ⏸ | — | — |
| 隨機故障 | ✅ | 故障演練：從做好的網路隨機改壞 1 – 3 個地方（20 種故障，在副本上驗證會讓目標失敗）、可以限時、揭曉答案 | — |
| 模擬考模式 | ✅ | CCNA / Network+，限時、依領域比重抽題、交卷後依領域計分與逐題解說；實作題用限時的故障演練練習 | — |
| 題庫進階 | ✅ | 錯題本：測驗、小考、模擬考答錯的題目照間隔重複排程（1 → 3 → 7 → 14 → 30 天，答錯回到第一盒），頂端列顯示到期題數 | — |
| 預算與採購 | ⏸ | 依需求挑設備，有成本限制 | — |
| 名詞表 | ✅ | 知識庫（左側面板的第二個分頁、K 鍵）：208 則觀念 / 技術 / 演算法，12 類（其中 83 則有「深入了解」：原理細節、設定範例、驗證指令、常見考點，閱讀視窗有每一篇的小節目錄），每則有摘要、說明、流程或演算法步驟、圖（欄位、訊息往來、表格、子網路位元）、常見錯誤、指令、相關觀念與練習的關卡；搜尋；這一關會用到的觀念；關卡說明、學習筆記與提示裡的名詞連結（滑鼠移上去看摘要、點一下開文章）。名詞連結看上下文（`src/data/kb/context.js`：同一個詞不同意思時不連或改連，連字號接起來的名稱裡的縮寫不連），「這一關用到的觀念」要標籤、學習卡標題或多段內文對得上才列，有歧義的標籤要內文佐證；測試裡有 38 個連錯過的例子與 25 個關卡的對照 | — |
| 帳號與雲端存檔 | ⏸ | — | — |
| 多人 | ⏸ | 協作，或紅隊藍隊對抗 | — |

## 15. 介面與體驗

不在規劃內（不做）：手機與平板、多語系、無障礙、主題（淺色）。

| 功能 | 狀態 | 說明 | 關卡 |
| --- | --- | --- | --- |
| 3D 場景 | ✅ | 設備模型、網路線、封包動畫、ARP 與 DHCP 的廣播擴散、無線涵蓋範圍；環境光（金屬機殼有反射）；封包的每一段標出協定、埠號與三向交握的步驟；選取或指到設備時，線上標出兩端的埠名（先放在線的中間；中間會蓋住設備的名稱、被選取的名稱蓋住、和別的埠名疊在一起或跑到面板底下，就沿著線、線的兩側與下面找沒有壓到東西的位置，都壓到就挑壓得最少的）；名稱標籤前面是設備種類的圖示；擠在一起的名稱標籤分兩級縮小（完整的樣子會互相蓋住就只留名稱，還是蓋住就連圖示也收起來），位址在選取或滑鼠指到時才顯示；鏡頭對焦把標籤算進去，面板之間很窄（小螢幕、面板拉寬）時四周少留空間、鏡頭可以拉得更遠，設備與標籤盡量留在面板之間；整張圖還是放不下（設定面板加寬到場景只剩一條窄邊）時，鏡頭只移到正在設定的那台設備與它的名稱看得到為止；失敗原因的泡泡留在可視範圍裡 | — |
| 視角操作 | ✅ | 平移、縮放、旋轉 | — |
| 狀態顯示 | ✅ | 每個連接埠的燈號跟著實際的連線狀態（綠色、琥珀色、不亮）；被 STP 封鎖的線、還在等待的線（閃橘色） | — |
| 網路線接在連接埠上 | ✅ | 每條線從它接的那個孔出發，插頭大小跟著孔走，對方在機身後面時會從側邊繞過去；主機上有看得見的網路孔 | — |
| 桌面版面 | ✅ | 視窗寬度 1024 以上；兩側面板的寬度跟著視窗（1024 → 280 / 350，1440 → 338 / 425，1920 以上 → 400 / 500），場景至少留 300px；小螢幕上方列的按鈕靠緊、重置與說明只留圖示，關卡名稱不會被擠掉 | — |
| 面板寬度可以調整 | ✅ | 面板與場景之間的把手可以拖曳（鍵盤 ← →，Shift 加大步距），點兩下回到預設；寬度記在進度裡；調整完鏡頭重新對焦，時鐘、封包追蹤與 2D 圖跟著排 | — |
| 任務面板 | ✅ | 說明與已知資訊是可以收合的小節；最下面固定著每一項目標的圓點（顏色是通過與否，點一下跳到那一項）與執行測試；拉到 600px 以上，說明與目標分成左右兩欄、各自捲動；可以收成一條窄邊（B），留著進度、圓點與執行測試，記在進度裡 | — |
| 設定面板加寬 | ✅ | 標頭的按鈕或 W：加到視窗的 56%（640 – 920px），700px 以上分頁改成左邊的直排選單、學習筆記排成兩欄；放不下時先把任務面板收起來，還原時一起展開；記在進度裡 | — |
| 欄位寬度跟著內容 | ✅ | `ui/fit.js` 用 canvas 量字：兩欄的表單裡，提示文字、目前的值或最長的選項在半欄放不下的欄位佔滿整列；一列好幾個輸入框的各自以內容為基本寬度，放不下就換行；表格（DNS 記錄、靜態路由、負載平衡的成員、AD 帳號、配線架、連接埠群組、IPv6 路由）有任何一格在自己那一欄放不下，整張表改成一格一格帶標籤，連半列也放不下的那一格佔滿整列；整列也放不下的：目前的值只差一點點就把字縮小一級，差很多的（很長的選項說明）滑鼠移上去看得到完整內容；API 用戶端的網址是會換行、跟著內容長高的輸入框 | — |
| 面板排版 | ✅ | 逐關、逐台設備、逐個分頁量過（1024 × 768）再整理：設備標頭改成兩列（種類與按鈕在上、名稱與型號佔滿整列）；卡片標題放不下時按鈕換到下一行（不再截成「封…」）；名稱與值放不下時值整個換到下一行，不從中間斷開；路由表的位址不斷開、窄的時候下一站換到第二行；DNS 記錄、靜態路由、負載平衡的成員、AD 帳號、配線架這些欄位多的表格，欄位放不下的時候每一格自己帶標籤、兩格一行（ui/tables.js 從表頭複製標籤，ui/fit.js 量過內容決定排法）；已知資訊改成名稱在上、值在下；太長的設備說明改短；第 63 階段再逐關量過三種寬度（1440 預設、1024、加寬），窄的面板 ACL 的埠號與位址各自換行、路由表的下一站與出口在第二行、QoS 套用介面與追蹤物件分兩行、終端機的提示字元太長時輸入框換到下一行、選項按鈕的字在按鈕裡換行、已知資訊的長網址可以斷開；修完再量一輪，補上卡片標題與終端機的快速指令放不下就換行（指令一個參數一個參數換）、OSPFv3 鄰居的 link-local 位址自己一行、VRF 靜態路由的路由表與出口各佔一行、任務目標裡的長網址可以斷開、封包擷取的篩選提示改短；設備的面板圖（連接埠）跟著面板的寬度縮小、一排放不下的群組換到下一排（以前要往右捲才看得到上行埠與管理埠，卻看不出來可以捲），「選擇連接埠」的視窗加寬到放得下 24 埠 + 上行埠 + 管理埠；負載平衡器的 Send String 與 API 的網址一樣會換行；快捷鍵清單的說明對齊；下拉選單目前的選項連整列都放不下時，完整的文字寫在選單下面（不用靠滑鼠移上去；表格裡的寫在那一列的下面），IPv6 ACL 的協定選單在最窄的面板也看得到全部、OSPF 區域種類的選項改短；上方列的關卡名稱一行放不下就排成兩行、故障演練的名稱不再重複三次、「測驗」的到期題數掛在按鈕的角上不蓋住字；測驗的主題清單一頁放得下；樓層平面圖放在正中間、跟著視窗的高度縮放；有視窗開著時通知移到最上面，不蓋住視窗的標題與分頁 | — |
| 鍵盤操作 | ✅ | Esc、空白鍵、Ctrl + Z / Y；? 顯示快捷鍵清單、Ctrl + Enter 執行測試、[ ] 選上一台 / 下一台設備、1 – 9 切換分頁、/ 跳到終端機或 CLI、T 切換 2D 拓撲圖、W 加寬設定面板、B 收起任務面板、H 提示、L 關卡清單、M 音效。接線還是要用滑鼠 | — |
| 邏輯拓撲圖 | ✅ | 2D 檢視：每台設備用網路圖的符號加上位址、線上兩端的埠與 VLAN（Access / Trunk）、Access 埠的線照 VLAN 上色與圖例（可以關掉）、Trunk 畫粗、平行的線錯開、線路狀態（通、斷、STP 封鎖）、無線與虛擬連線、建立好的 VPN 通道、最近一次測試走過的路徑；執行測試時封包動畫與到站的閃光也畫在 2D 圖上；滾輪縮放、拖曳平移，空間小的時候自動改成精簡的方塊；工具列放不下會換行 | — |
| 關卡選單 | ✅ | 左邊是章節（或學習路線）的導覽與進度，右邊是卡片；搜尋、只看未完成 /、「接著做」的捷徑、每關估計的時間；打開時捲到目前這一章 | — |
| 收合學習筆記 | ✅ | 右邊的學習筆記可以收成一條窄邊（記在進度裡），場景與封包追蹤變寬、鏡頭重新對焦；點設備時設定頁面照樣展開 | — |
| 標註 | ✅ | 設備面板的鉛筆：註解（設備右上方的便利貼）與群組框（同一群組的設備用虛線框起來，左上角寫名稱、自動配色），3D 場景與 2D 拓撲圖都畫；存在狀態裡，可以復原、跟著存檔與匯出 | — |
| 音效 | ✅ | Web Audio 即時合成的短音（不需要音檔）：目標通過、沒過、接上網路線、過關；音量很小，M 鍵開關（記在進度裡）；使用者操作過頁面之後才會發聲 | — |
| 離線使用 | ✅ | PWA：manifest 與 service worker（`public/sw.js`），正式建置才註冊；頁面先問網路、打包的檔案快取優先，開過一次之後離線也能玩 | — |
| 延遲載入 | ✅ | 一開始只載入關卡清單（`src/levels/manifest.js`）與要打開的那一章；關卡一章一個分塊，打開時才載入，畫面閒下來之後在背景載入其他章節（第一次打開少下載大約 1 MB，壓縮後大約 0.5 MB）。清單由 `scripts/levels-manifest.mjs` 產生，過期時引擎測試會失敗 | — |

## 16. 工程品質

| 功能 | 狀態 | 說明 | 關卡 |
| --- | --- | --- | --- |
| 引擎測試 | ✅ | 關卡重播、負面案例、故障情境、CLI 來回驗證、時鐘、頻寬、資料檢查 | — |
| 建置 | ✅ | `vite build` | — |
| 瀏覽器端測試 | ✅ | Playwright（用電腦上已裝的 Chrome，不下載瀏覽器）：每一關每台設備的每個分頁、解完到過關視窗、真的點擊與打字、各種模式，1440×900 與 1024×768，共 970 個測試。測的是打包好的版本（`vite build --mode e2e` → `dist-e2e/`，附 source map）：開發伺服器每頁要抓 280 多個檔、又是單一執行緒，平行數開再多都卡在它；平行數跟著 CPU（邏輯核心數的一半，最多 8 個），trace 只在重試時錄，重跑才過的測試一樣算失敗。8 核心 16 執行緒的電腦上整套從 27 分鐘（3 個平行、開發伺服器、每個測試都錄 trace）降到 8 分鐘（當時 687 個測試；現在 827 個約 11 分鐘）。`PW_DEV=1` 改用開發伺服器、`PW_WORKERS` 指定平行數。測試要呼叫引擎或介面的函式時走 `window.linkup.engine` / `window.linkup.hud`，不在頁面裡 import 原始檔 | — |
| 靜態檢查 | ✅ | ESLint 9（`npm run lint`）：`eslint.config.js` 用 recommended 的規則，瀏覽器、Node、Service Worker 各自的全域變數；沒用到的參數不算（面板函式的介面一致），中文的全形空白與比對命令列輸出的多個空白是故意的。第一次跑抓到的真正問題：Linux 終端機的 `sudo ip link set … mtu` 與 `sudo ip route flush cache` 用到另一個函式裡的 `sudo`（一執行就 ReferenceError）、`show cdp neighbors` 定義了兩次（前面那個舊的從來沒有用到）、return 之後到不了的程式、六十幾個沒用到的 import 與變數，都已經修好 | — |
| 模組拆分 | ✅ | `sim.js` 原本 3200 行，依層級拆成 `engine/sim/` 底下 12 個模組（core、phys、l2、wifi、l3、tunnels、auth、forward、transact、resolve、objectives、bandwidth），各 60 – 660 行；`sim.js` 只留重新計算與模擬時鐘（約 270 行），並匯出和拆開之前一模一樣的 71 個公開名稱，其他程式不用改 | — |
| 打包體積 | ✅ | 分成 three.js、引擎、關卡與題庫、介面四個檔案（各 220 – 520 KB），改關卡時不用重新下載 three.js 與引擎 | — |
| 大型拓撲效能 | ✅ | 量過：核心 + 47 台存取交換器 + 329 台 PC（377 台、固定 IP）每次重算約 40 ms（原本 340 ms：IP 衝突檢查只對重複的 IP 走第二層，不再每個介面都走一遍；npm run bench 可以重量）。DHCP 的 PC（npm run bench -- dhcp）：每次重算約 85 ms（原本 526 ms）：接在 Access 埠的主機，同一台交換器、同一個 VLAN 共用一次泛洪的結果（Port Security、靜態丟棄的 MAC、protected / PVLAN、vPC、迴圈這些依來源而不同的情況照舊每台自己走）、租約表的使用計數不再每台掃一遍、廣播的 MAC 學習同一段只學一次、廣播網域的佇列不用 shift；所有 PC 同時要位址（DORA）的那一次約 290 ms。繪製（同一個 377 台的拓撲，瀏覽器裡量）：3D 場景每一幀 173 ms → 24 ms（繪製次數 2825 → 1575）：設備裡不會變的零件依粗糙度與金屬感合成一個用頂點顏色的 mesh（燈號、螢幕、面板貼圖、會轉的地球保持獨立）、發光材質依顏色共用、所有插頭依種類合成一個 mesh、埠的小燈號不投影；2D 拓撲圖的精簡版面 287 ms → 80 ms（超過 60 台時用格子找重疊的方塊，不再每輪比 n² 對；60 台以下照舊）。點選設備、更新面板約 5–60 ms。載入 377 台的場景約 1.7 秒（只在切換關卡時） | — |
| 存檔格式遷移 | ✅ | `src/engine/migrate.js`：存檔、匯出的拓撲檔與關卡檔都記著版本 (`ver`)，載入時一步一步升級（第一步：DNS 舊的 dnsRecords 改成 dnsZone）；比較新的版本存的不動它（那一關當作沒有存檔、匯入時提示更新） | — |
| 部署 | ✅ | `npm run build:artifact` 產生可以發佈成 Claude Artifact 的頁面（three.js 從 jsDelivr 載入、匯出改成複製、窄螢幕提示）；`.github/workflows/pages.yml` 用相對路徑建置，main 分支推上 GitHub 就發佈到 GitHub Pages | — |

---

## 17. 關卡

22 章 231 關。這張表由 `src/levels/` 的資料產生；每一章在教什麼見 [docs/levels.md](docs/levels.md)。

| 章 | 關數 | 關卡 |
| --- | --- | --- |
| 1 家用網路 | 5 | 1-1 第一條網路線、1-2 換上交換器、1-3 自動發 IP、1-4 連上網際網路、1-5 連接埠轉發設好了，外面還是連不進來 |
| 2 小型辦公室 | 6 | 2-1 辦公室開張、2-2 部門隔離、2-3 跨樓層、2-4 跨 VLAN 路由、2-5 換成光世代，路由器要自己撥接、2-6 路由器上得了網，電腦卻不行 |
| 3 企業網路 | 7 | 3-1 守門員、3-2 總公司與分公司、3-3 對外伺服器群、3-4 十點以後進公司的人都上不了網、3-5 在公司裡打不開自己的網站，用手機 4G 卻可以、3-6 公司自己架了郵件伺服器，信卻寄不出也收不到、3-7 內部網站打得開，外面的全部打不開 |
| 4 資料中心 | 14 | 4-1 機櫃上線、4-2 Spine-Leaf、4-3 跨棟連線、4-4 一開 Jumbo Frame，備份就卡住、4-5 光纖接好了，燈還是不亮、4-6 A 路的電一跳，機房就全黑了、4-7 新的 GPU 伺服器接不上、4-8 三台伺服器，有時候會壞掉、4-9 兩台 Nexus，一條線在睡覺、4-10 停電了，UPS 撐不到發電機、4-11 新的資料庫伺服器看不到儲存、4-12 刀鋒壞了一片，資料庫要回來、4-13 新的 X 系列機箱交給 Intersight 管、4-14 維護時段：先備份，再升級 UCS |
| 5 無線網路 | 7 | 5-1 家裡的 Wi-Fi、5-2 辦公室基地台、5-3 訪客 Wi-Fi、5-4 下午的視訊會議一直斷、5-5 新筆電明明支援 Wi-Fi 6E、5-6 訪客連上 Wi-Fi，卻沒有跳出登入頁面、5-7 倉庫拉不到線 |
| 6 網路安全 | 27 | 6-1 誰在發 IP？、6-2 不速之客、6-3 存取控制清單、6-4 管理介面加固、6-5 冒牌閘道、6-6 搶走根橋、6-7 你是誰？、6-8 偽裝成交換器、6-9 只開了 TCP、6-10 交換器變成了 Hub、6-11 跳進伺服器 VLAN 的封包、6-12 飯店的房間網路、6-13 星期一早上，有線網路全部登不進去、6-14 分公司只有一台路由器，也要當防火牆、6-15 上班時間有人在玩線上博弈、6-16 防火牆擋得住位址，擋不住應用程式、6-17 同事點了釣魚信的連結，還下載了「發票」、6-18 午休才開放的影音網站，晚上八點才打得開、6-19 網頁打得開，名稱卻查不到、6-20 稽核報告：設定檔裡的密碼看得一清二楚、6-21 網站沒有壞，卻沒有人連得上、6-22 線路被灌滿了、6-23 用 Google DNS 的客人打不開官網、6-24 DNS 過濾與防毒都開了，還是有漏網之魚、6-25 垃圾信過濾開了，釣魚信照樣進來、廠商的請款單卻不見了、6-26 這次被打的是不能停的 API、6-27 兩棟樓之間的光纖，經過別人的機房 |
| 7 VPN 與廣域備援 | 20 | 7-1 站對站 VPN、7-2 在家上班、7-3 雙線路備援、7-4 三個據點，一個中心、7-5 線路燈還亮著、7-6 小檔案可以，大檔案卡住、7-7 兩個分公司的連線一下通一下斷、7-8 稽核報告：ERP 的內容在網路上看得到、7-9 每加一個網段就要改兩邊的 ACL、7-10 門市之間的監視器畫面、7-11 新分公司在共享辦公室裡、7-12 換了主機板電池，VPN 就起不來了、7-13 下午一塞車，電話就斷斷續續、7-14 換成 MPLS 專線之後，分公司和總公司互相看不到、7-15 離職的同事還連得上 VPN、7-16 專線拉好了，兩邊卻不通、7-17 多拉一條備援，兩邊一起停擺、7-18 兩家客戶，同一組位址、7-19 連上 VPN 就不能上網、7-20 新分公司的 SD-WAN Edge 上不了線 |
| 8 高可用與進階路由 | 17 | 8-1 迴圈與生成樹、8-2 EtherChannel、8-3 閘道備援、8-4 集中式 DHCP、8-5 OSPF 路徑選擇、8-6 切蛋糕、8-7 閘道還活著，但出不去、8-8 主線斷了，電話斷了四十秒、8-9 兩台閘道，只有一台在做事、8-10 防火牆一壞，全公司就斷網、8-11 兩台核心說好分擔，結果全擠在 Core-1、8-12 備援線一接上，整棟樓斷網、8-13 兩台疊成一台，壞一台全公司斷線、8-14 燈都亮著，網路卻一直風暴、8-15 會議室的小交換器、8-16 一條快、一條慢，GLBP 卻平均分、8-17 防火牆叢集搬進新機房之後 |
| 9 IPv6 | 12 | 9-1 IPv6 初體驗、9-2 雙協定、9-3 位址從哪裡來？、9-4 IPv6 也要動態路由、9-5 封了 IPv4，忘了 IPv6、9-6 IPv6 的預設閘道被搶走了、9-7 內部網站加了 IPv6 之後、9-8 IPv6 過不了 VPN、9-9 換了 ISP，IPv6 就上不了網、9-10 防火牆開了 IPv6，網站卻都打不開、9-11 新大樓只有 IPv6，網站卻大多只有 IPv4、9-12 新大樓只有 IPv6，舊工廠還在跑 RIPng |
| 10 故障排除 | 17 | 10-1 誰搶了我的 IP、10-2 樓層之間又斷了、10-3 分公司的求救電話、10-4 明明連得上，為什麼這麼慢、10-5 分公司的 OSPF 鄰居起不來、10-6 流量為什麼繞去實驗室、10-7 VPN 通了，資料卻過不去、10-8 DNS 改了，為什麼還連到舊的、10-9 整層樓都慢了、10-10 新交換器一插上去，整棟樓的 VLAN 都不見了、10-11 會議室的電腦每隔一分鐘就斷一次、10-12 大廳的電視一開，倉庫就傳不動檔案、10-13 換成 Juniper 之後，什麼都不通、10-14 3F-12 的網路孔沒有網路、10-15 新的交換器是 Aruba、10-16 Wi-Fi 很慢、10-17 升級到 VTP 版本 3，順便把倉庫的上行救回來 |
| 11 維運與管理 | 18 | 11-1 還好有備份、11-2 韌體升級、11-3 讓 SSH 能用、11-4 網路怎麼變慢了、11-5 是誰動了設定？、11-6 你的連線不是私人連線、11-7 專線被塞滿了，是誰？、11-8 事件的先後兜不起來、11-9 機櫃裡的線全部沒有標籤、11-10 外包工程師要能看設定，但不能改、11-11 SSH 被自己鎖在門外、11-12 核心交換器一出事，網管就連不進去、11-13 核心交換器要升級，flash 卻滿了、11-14 瀏覽器打得開，程式卻說憑證有問題、11-15 Leaf 的管理介面，只有隔壁連得到、11-16 伺服器的 IP 每天都不一樣、11-17 網站的憑證過期了，自動續約明明有開、11-18 網站搬家三天了，還有客人連到舊的那一台 |
| 12 語音與 QoS | 5 | 12-1 電話接上了，然後呢？、12-2 語音斷斷續續、12-3 新的 AP 怎麼插都不亮、12-4 專線一斷，電話就聽不清楚、12-5 監視器的錄影一卡一卡 |
| 13 進階路由 | 15 | 13-1 誰當 DR？、13-2 10G 和 1G 一樣快？、13-3 分公司自成一區、13-4 兩家 ISP 都要用、13-5 併購的工廠只會靜態路由、13-6 備份走另一條線、13-7 分公司的路由表太大了、13-8 工廠接了一條供應商專線、13-9 兩個出口，同一個 AS、13-10 共用服務放在全域的路由表、13-11 分公司的 EIGRP 鄰居起不來，訊務都擠在 4G、13-12 舊工廠的 RIP：一半的機台連不到、13-13 總部的 IPTV，分公司看不到、13-14 分公司停電之後，總部到機房斷了三分鐘、13-15 換成 E-Tree 之後，分公司之間就不通了 |
| 14 無線控制器與無線環境 | 7 | 14-1 AP 找不到控制器、14-2 牆後面收不到、14-3 走到另一頭就斷線、14-4 控制器重開機，整棟的 Wi-Fi 斷了六分鐘、14-5 分公司的專線一斷，Wi-Fi 也跟著斷、14-6 一走進會議室，Teams 就斷一下、14-7 換了 Wi-Fi 7 的基地台，速度跟以前一樣 |
| 15 網路自動化 | 8 | 15-1 用 API 管理路由器、15-2 一次設定四台交換器、15-3 控制器說哪裡有問題、15-4 資安說 HTTPS 管理要關掉，自動化要改用 NETCONF、15-5 三台新交換器，用控制器的範本一次設好、15-6 昨晚有人改了 Core，今天倉儲全斷了、15-7 交接下來的 Python 腳本、15-8 新大樓上了 SD-Access |
| 16 雲端網路 | 5 | 16-1 把網站搬上雲端、16-2 私有子網路與混合雲、16-3 加了負載平衡器，網站反而打不開、16-4 兩條 peering 接好了，開發環境還是連不到正式環境、16-5 昨晚有人在主控台改了安全群組 |
| 17 虛擬化 | 6 | 17-1 一台主機，三個網段、17-2 兩家公司，同一個網段、17-3 容器跑起來了，網頁卻打不開、17-4 同一個 VLAN，一台通一台不通、17-5 主機要維護，虛擬機器搬家、17-6 想要兩倍頻寬，結果整台斷線 |
| 18 封包實驗室 | 5 | 18-1 信封換了幾次？、18-2 交換器怎麼知道往哪送？、18-3 廣播會傳到哪裡？、18-4 敲門的三個步驟、18-5 外面看到的你是誰？ |
| 19 進階實作 | 9 | 19-1 多一台路由器，要多打五條 neighbor、19-2 備援線路比主線還忙、19-3 一台更新伺服器，兩家客戶都要用、19-4 兩台核心各做各的、19-5 兩條專線，只有慢的那條在跑、19-6 兩個路由協定、兩個交界、19-7 鏡像埠上，要看的封包一個都沒有、19-8 核心一被掃，SSH 就進不去、19-9 4G 備援照流量計費，平常要關著 |
| 20 專家情境 | 2 | 20-1 接手的第一天：六張工單、20-2 業者的夜班：骨幹上的四張工單 |
| 21 大型資料中心 | 10 | 21-1 只用到一台 Spine、21-2 機櫃塞滿之後、21-3 維護一台 Spine，一條連線都不能斷、21-4 兩個機櫃要同一個網段、21-5 閘道跟著虛擬機走、21-6 一次上線八台 Leaf、21-7 拿掉 peer-link 之後，伺服器只剩一條線、21-8 Nexus Dashboard 說一切正常、21-9 兩個機房，同一個網段、21-10 新的應用上了 ACI |
| 22 AI 資料中心 | 9 | 22-1 Rail 接錯了、22-2 一台 GPU 伺服器，四張網路、22-3 訓練一跑就掉速、22-4 八條大象流，擠在兩條線上、22-5 400G 的線，三公尺就到頂、22-6 一櫃四十千瓦、22-7 檢查點一寫，訓練就停住、22-8 兩個團隊共用一個叢集、22-9 八卡機上線，PDU 才用三成就跳了 |

目前沒有規劃中的關卡。要加新關卡時，引擎得先有對應的功能（方向見「還可以做的」）；補進既有章節的關卡要排在那一章的最後（`src/levels/index.js` 最後才放進清單），前面的編號才不會變；加好之後執行 `npm run levels:manifest` 重新產生關卡清單。

## 18. 證照涵蓋

條目與關卡的對照在 `src/data/certs.js`，遊戲裡的「證照」按鈕看得到每一條對應的關卡與進度。

| 考試 | 有關卡的條目 | 還沒有關卡的條目 |
| --- | --- | --- |
| Cisco CCNA 200-301 v1.1 | 53 條中的 52 條 | 5.2 安全計畫的要素（題庫有三題、知識庫有文章） |
| CompTIA Network+ N10-009 | 25 條全部 | — |
| CompTIA Security+ SY0-701 | 網路相關的 12 條全部（加上 1.4 密碼學與 PKI） | — |
| Cisco CCNP ENCOR 350-401 v1.2 | 42 條全部 | — |
| Cisco CCNP ENARSI 300-410 v1.1 | 25 條全部 | — |
| Cisco CCIE Enterprise Infrastructure v1.1（實作） | 第二層的 23 條全部 | — |
| Cisco CCNP Data Center Core 350-601 v1.2 | 38 條中的 32 條 | 3.3 儲存交換器的軟體更新；4.1.b scheduler；4.1.c Bash 與 guest shell；4.1.e 設備上的 Python；5.2、5.3 運算與儲存的安全 |

還沒有關卡的條目，知識庫都有文章。第 21、22 章同時對應到 CCNP / CCIE Enterprise 與 CCNP Data Center (DCCOR) 的條目；UCS Manager 的刀鋒在 4-12、Intersight 與 X / C 系列在 4-13、韌體升級與備份在 4-14、ACI 在 21-10。

## 19. 實作紀錄

64 個階段全部完成。當初依「對真實度的幫助」與「相依關係」排列，前面的做完後面才做得起來；留在這裡，是每一項功能什麼時候、為了什麼做的紀錄。「關卡」欄是那個階段新增的關卡。

| 階段 | 內容 | 關卡 | 理由 |
| --- | --- | --- | --- |
| 1 | MAC 位址表的學習與逾時、NAT 與連線紀錄逾時、IPsec 協商時間與 SA 生命週期、NTP 對時、Syslog 伺服器 | — | 時鐘已經有了，這些原本都假裝「瞬間完成、永不過期」 |
| 2 | 從主機 SSH 進設備（長時間保持的連線，連線逾時才有作用）、開機時間、IOS 的 `traceroute` / `debug` / `show interfaces`、介面計數器、封包擷取與 SPAN、FortiGate 的 sniffer 與 debug flow | — | 排除故障的工具補齊，故障排除章才能做得更深 |
| 3 | TFTP / FTP 備份與還原、韌體升級與 ROMMON、SSH 的前置條件、SNMP 監控與 Trap、背景流量 | 第 11 章 | 補上 CCNA 4.9、Network+ 3.1 |
| 4 | CDP / LLDP 的計時與鄰居表、DTP、IP 電話（PoE、語音 VLAN、option 150、CUCM）、QoS（信任邊界、LLQ、整形、營運商管制、通話品質） | 第 12 章、6-8 | 補上 CCNA 2.3、4.7 |
| 5 | OSPF 進階（DR / BDR、Router ID、passive、驗證、MTU、多區域與彙總）、ECMP、eBGP 與路由政策、真實格式的 `show ip route` | 第 13 章 | 補強 CCNA 3.1、3.2、3.4，Network+ 2.1 |
| 6 | IPv6 補齊（DHCPv6、OSPFv3、ACL）、IKEv2 與 Hub-and-Spoke | 9-3 – 9-5、7-4 | 補強 CCNA 1.8、1.9、4.3、5.5、5.6 |
| 7 | 無線控制器、牆面衰減與熱力圖、漫遊 | 第 14 章 | 補上 CCNA 2.6 |
| 8 | RESTCONF、Ansible、Catalyst Center、AWS 的 VPC | 第 15 章、第 16 章 | 補上 CCNA 第 6 領域、Network+ 1.3 |
| 9 | 故障演練、模擬考、評分、關卡編輯器 | — | 引擎功能齊全之後，重玩價值才撐得起來 |
| 10 | Playwright 瀏覽器端測試；err-disabled 維持與 errdisable recovery、HSRP / VRRP 分開與物件追蹤、IP SLA、設定封存與變更紀錄、多個本機帳號；MTU、Jumbo Frame 與 PMTUD；第 7、8、10、11 章的補充關卡 | 4-4、7-6 | 讓「故障排除」與「維運」更接近真實工作 |
| 11 | 虛擬化章節：vSwitch、連接埠群組、VM；VRF-Lite；Docker 的橋接網路與連接埠發佈。DNS 伺服器角色（A / CNAME / MX / PTR、TTL 與用戶端快取）。HTTP(S) 內容與憑證：信任、有效期間（用戶端的時鐘）、SAN、內部 CA | 17-1、17-2、17-3、10-8、11-6 | 補上 CCNA 1.12（伺服器虛擬化、容器、VRF 都有關卡）、Security+ 1.4 |
| 12 | 第一次遊玩的導覽、參考解法示範、錯題本、2D 邏輯拓撲圖 | — | 新手體驗 |
| 13 | 拆開 `sim.js`；路由重分配（靜態、直連、BGP ↔ OSPF）與政策路由 | 13-5、13-6 | 第 3 節最後幾個常見的企業路由功能 |
| 14 | OSPF 的 stub / totally stubby / NSSA；iBGP（`update-source`、`next-hop-self`、route reflector、多跳 eBGP、community）；VRF 裡跑 OSPF 與 VRF 之間的路由洩漏 | 13-7 – 13-10 | 接著第 13 階段與 VRF-Lite，補完企業與 ISP 邊界最常見的路由設計 |
| 15 | 第二層安全：靜態 MAC、MAC flooding（CAM 表滿了變成泛洪）、雙重標籤、Storm Control、Private VLAN、RA Guard | 6-10 – 6-12、9-6、10-9 | 引擎已經有 MAC 表與 Native VLAN，攻擊情境可以真的跑出來；補 Security+ |
| 16 | GRE 與 recursive routing、GRE over IPsec、IOS VTI、DMVPN（phase 2 / 3）、NAT-T；命名 ACL 的序號照 IOS 保留、ACL 可以寫 esp / gre。IKEv2 的憑證驗證移到第 19 階段 | 7-7 – 7-11 | 第 6 節最大的缺口，也是 CCNA 5.5 / Network+ 的常考題 |
| 17 | AAAA 與雙協定（RFC 6724、Happy Eyeballs）、IPv6 經過 IPv4 的 Tunnel（GRE、6in4）與 IPv6 over VPN。DHCPv6 Prefix Delegation、FortiGate 的 IPv6 政策、NAT64 / DNS64 要先有 IPv6 的網際網路與防火牆，移到第 22 階段 | 9-7、9-8 | 第 8 節剩下的項目 |
| 18 | BFD（OSPF、BGP）與 OSPF fast hello；GLBP；HSRP / VRRP 改用各自正確的虛擬 MAC。FortiGate HA、堆疊 / vPC、電力備援要先有兩台設備合成一台的模型，移到第 22 階段 | 8-8、8-9 | 第 9 節剩下的項目 |
| 19 | 維運與語音補充：NetFlow 與 QoS 的 police、OSPF / DHCP / crypto 的 `debug`、NTP + Syslog 對時與 `service timestamps`、PoE 預算與 Cisco AP 的 CDP / LLDP 電力協商、IKEv2 的憑證驗證（PKI、時鐘不對讓憑證「尚未生效」）、802.1X 的 EAP-TLS（伺服器憑證、電腦憑證、用戶端的時鐘）、看不到接線的關卡模式與用 CDP / LLDP 畫拓撲、雙 WAN 的 QoS 與排程事件 → 第 11、12 章補充關卡 | 11-7、11-8、12-3、7-12、6-13、11-9、12-4 | 讓故障排除的工具與劇本更完整 |
| 20 | 無線補充：頻道寬度與 DFS、6 GHz、控制器 N+1、FlexConnect 分公司、訪客入口 (Captive Portal) | 5-4、5-5、14-4、14-5、5-6 | 第 7 節剩下的項目 |
| 21 | 自動化與雲端補充：負載平衡器、VPC peering 與 Transit Gateway、NETCONF、Terraform、Catalyst Center 範本、用 Git 管理設定 | 16-3、16-4、15-4、16-5、15-5、15-6 | 第 12 節的延伸 |
| 22 | FortiGate HA、堆疊 / vPC、電力備援；IPv6 的網際網路與 DHCPv6-PD、FortiGate 的 IPv6 政策、NAT64 / DNS64；實體層與其他：收發器不相容、breakout、Console 與帶外管理（Console 線）、STP 進階（MST、BPDU Filter 與 Loop Guard）、VTP、EIGRP / RIP、多播（IGMP snooping 與 querier、PIM）、TACACS+ 與權限等級、ZBF、NGFW（網頁過濾與 SSL 檢查、應用程式控管與 IPS、DNS 過濾與防毒）、SD-WAN、MPLS L3VPN 觀念、NAT 位址池與 hairpin、其他設備與廠牌（負載平衡器、光纖數據機、UPS、配線架、Juniper、MikroTik、Aruba） | 8-10、8-13、4-9、4-6、9-9、9-10、9-11、4-5、4-7、11-11、8-11、8-12、10-10、13-11、13-12、10-12、13-13、11-10、6-14、6-15、6-16、6-17、7-13、7-14、3-4、3-5、4-8、1-5、4-10、10-14、10-13、2-6、10-15 | 剩下的引擎項目 |
| 23 | 介面與體驗（第 15 節：鍵盤操作、標註、音效、離線使用）；工程品質（第 16 節：存檔格式遷移、大型拓撲效能（377 台：DHCP 每次重算約 85 ms、3D 場景每一幀約 24 ms、2D 拓撲圖約 80 ms）、ESLint） | — | 引擎穩定之後再整理介面與工程 |
| 24 | 補完各節最後幾個部分完成的項目：NIC teaming、vMotion、Wi-Fi mesh、Nexus 的 mgmt0 與 vrf management、Linux 的 nmcli、ACME 自動續約與憑證撤銷、UDLD、STP 穿過非網管交換器、Metro Ethernet 的 E-Line 與 E-LAN / L2PT、業者的 MPLS 骨幹：VRF、route-target、VPNv4、LDP、SSL-VPN 的全通道；機櫃立面圖與樓層平面圖（訊號熱圖） | 17-4、17-6、17-5、5-7、11-15、11-16、11-17、8-14、8-15、7-16、7-17、7-18、7-19 | 狀態表裡的 🟡 只剩第 16 節的三項 |
| 25 | 學習體驗：關卡選單重做（章節導覽、搜尋、學習路線）、觀察題與第 18 章封包實驗室（封裝、MAC 學習、廣播網域、TCP、NAT）、DNS 轉送器、SYN flood 與 FortiGate 的 DoS 政策、2D 拓撲圖的設備符號 / VLAN 配色 / 封包動畫、3D 的埠名標示與協定標籤、收合學習筆記；知識庫補 12 則、題庫補 21 題（含 CCNA 5.2） | 3-7、6-21 | 關卡多到找不到下一步；基礎觀念原本只有文字，沒有動手觀察的關卡 |
| 26 | 進階內容：第 19 章進階實作（6 關）與第 20 章專家情境（2 關，多張工單）；知識庫 141 → 154 則，66 則加上「深入了解」與小節目錄；證照地圖加上 CCNP ENCOR / ENARSI 與 CCIE EI。引擎補上：Null0 丟棄路由（靜態、EIGRP 彙總、OSPF area range）、EIGRP 的 traffic share 與依比例分流、路由標籤與 redistribute … route-map、distance（OSPF / EIGRP）、OSPF 的 distribute-list … in、default-information originate 的 always / metric / metric-type、VPNv4 的 route reflector、同一台 PE 上 VRF 之間的 RT 匯入、track 可以追蹤交換器的埠；主機的終端機全部改成 Linux（iproute2、dig、ss…） | — | 想練 CCNP / CCIE 等級的題目；知識庫原本每則只有簡短說明 |
| 27 | 第 19 章補上 SPAN / RSPAN、CoPP、EEM 三關與引擎；第 21 章大型資料中心、第 22 章 AI 資料中心各一關（設計與後續的關卡見第 20 節）；知識庫新增「資料中心與 AI 網路」十六篇（154 → 170 則）。引擎補上：RSPAN、control-plane 的限速與 CPU 模型、EEM applet、BGP 多路徑、L3 交換器與 Nexus 的 BGP（NX-OS 的巢狀語法）、GPU 伺服器（多張後端網路卡、送 LLDP） | — | 想練大型機房與 GPU 叢集；CCNP / CCIE 還缺的三個條目 |
| 28 | 第 22 章補上兩關：22-2 一台 GPU 伺服器，四張網路；22-3 訓練一跑就掉速。引擎補上無損乙太網路（engine/roce.js：訓練流量的 max-min 分配、分類 → no-drop → PFC → ECN 的逐跳檢查、PFC 連帶暫停、PFC storm 與 watchdog、依時間累加的計數器）、NX-OS 的三種 QoS 政策與 system qos（engine/nxqos.js，CLI 與圖形介面同一份設定）、伺服器的 RDMA 網路卡與工具（mlnx_qos、cma_roce_tos、rdma、ib_write_bw）、`rdma` 任務目標（含 PFC storm 的故障演練）；GPU 伺服器多了兩個儲存的埠；NX-OS 的 `interface ethernet 1/1-3` 與 `spanning-tree port type edge` | 22-2、22-3、1-3 | 第 20 節實作順序的第 3、4 步 |
| 29 | 第 22 章補上 22-4 八條大象流，擠在兩條線上。引擎：ECMP 的雜湊改成 Nexus 每台各算各的、連第四層的埠一起算（engine/ecmp.js，`ip load-sharing`、`show ip load-sharing`、`show routing hash`）；RoCE 的每個 QP 各有 UDP 來源埠、各自雜湊（`NCCL_IB_QPS_PER_CONNECTION`、`rdma res show qp`）；動態負載平衡（`hardware profile dlb`，新機型 Nexus 9364C-GX，要重新開機才生效）；訓練流量算進流量熱圖與介面計數器，熱圖的數字自動錯開；多張網路卡的主機綁定出口、`ip route` 列出靜態路由。第 21 章補上 21-2 機櫃塞滿之後：背景流量標出「經過塞滿的線路」，兩台交換器之間多條線各自的 BGP 鄰居關係都算一條路（原本只留一個） | 22-4、21-2 | 補強資料中心與 AI 網路的負載分擔 |
| 30 | 第 22 章補上 22-6 一櫃四十千瓦。引擎：機櫃的 PDU 與斷路器（跳脫、復歸、連鎖）、GPU 伺服器的四個電源供應器與閒置 / 滿載的耗電、斷電過的設備電回來要重新開機；機櫃立面圖顯示每一路 PDU 的負載與「一路斷電時另一路要扛多少」；`ipmitool` | 22-6 | 補強資料中心的電力與容量規劃 |
| 31 | 第 22 章補上 22-5 400G 的線，三公尺就到頂。引擎：QSFP-DD 的埠與 Nexus 9332D-GX2B、線材的距離上限照速率（DAC / AEC / AOC）、400G 的光模組與 MPO 極性、FEC（兩端要一致）、400G 拆成 4 × 100G、有 CRC 的線路拖慢 RDMA；線材選單可以換線材與極性；`fec`、`show interface fec`、`ethtool --show-fec` | 22-5 | 補強資料中心的實體層 |
| 32 | 第 21 章補上 21-3 維護一台 Spine，一條連線都不能斷。引擎：BGP 的 isolate、NX-OS 的維護模式（system mode maintenance、show system mode、show maintenance profile、快照與 show snapshots compare）、背景流量有沒有被切斷的偵測、reload 時提醒還有流量經過。順手修的：關卡自己存過檔的設備，前任管理員留下的預設設定也算在存檔裡（一開場 reload 不再問要不要存檔）；Spine 把 Leaf 送回來的路當成迴圈丟掉是正常的，show ip bgp summary 不再提 | 21-3 | 維運：有備援不代表可以隨時拔 |
| 33 | 第 22 章補上 22-7 檢查點一寫，訓練就停住。引擎：儲存節點的型號、NFS 掛載、checkpoint 的寫入流量與寫一次要多久；主機終端機的 mount / umount / df / showmount / nfsstat / dd；「儲存」分頁（節點看掛載與寫入速率，儲存節點看每個資料埠有誰在寫）。順手修的：GPU 伺服器的前端埠照規格是 25G（原本當成 10G）；Nexus 進來的埠收得下、出去的埠 MTU 太小時，訊息與 giants 計數指到出去的那個埠 | 22-7 | 補齊 AI 資料中心的第三張網路 |
| 34 | 第 21 章補上 21-6 一次上線八台 Leaf。引擎：Jinja2 範本與階層式設定的比對（engine/jinja.js）、cisco.nxos 的 nxos_config / nxos_command / nxos_facts、變數檔、until / retries / delay、--diff、控制主機上多個檔案與第二個 playbook、執行紀錄。順手修的：Nexus 的 running-config 用 `ip address <位址>/<長度>`（原本印成遮罩）；`save_when: modified` 在設定沒變但還沒存檔時也會存；Ansible 一邊下指令一邊產生新介面（interface Vlan10）時不再當掉 | 21-6 | 補齊大型資料中心的「怎麼管幾百台」 |
| 35 | 第 21 章補上 21-4 兩個機櫃要同一個網段。引擎：VXLAN 的 VTEP、VNI、靜態的 ingress replication（engine/vxlan.js），第二層的泛洪跨過 NVE，MTU 檢查加上外層的 50 位元組；NX-OS 的 nve 指令與 show nve；封包追蹤與封包檢視標出外層 | 21-4 | overlay 的第一步：之後的 EVPN 與多租戶都建在它上面 |
| 36 | 第 21 章補上 21-5 閘道跟著虛擬機走。引擎：BGP EVPN 的第二層部分（engine/evpn.js：Type-2 / Type-3 沿著 l2vpn evpn 的鄰居傳、route-target 匯入、對端自動產生、沒進來的原因）、BGP 的鄰居可以建在 BGP 學到的路上（loopback 之間的 eBGP multihop）、只有 l2vpn evpn 的鄰居不交換 IPv4、anycast gateway、ARP suppression；NX-OS 的 EVPN 指令與 show bgp l2vpn evpn / show l2route | 21-5 | VXLAN 的控制層：之後的多租戶（L3VNI、symmetric IRB）建在它上面 |
| 37 | 第 22 章補上 22-8 兩個團隊共用一個叢集。引擎：租戶的 VRF 與 L3VNI（Type-5、route-target 匯入、symmetric IRB 的封裝轉送、downstream VNI）、VRF 裡沒有路的原因；NX-OS 的 vrf context / nve / router bgp vrf 指令與 show nve vrf；封包檢視的外層 | 22-8 | 第 20 節規劃的關卡全部做完 |
| 38 | 第 6 章補上 6-22 線路被灌滿了。引擎：灌滿線路的洪水（每一段線路被佔掉多少、TCP 只拿得到剩下的、ACK 的方向被灌滿也會拖慢）、業者的黑洞（BGP community 65535:666）、靜態路由的 tag 與重分配的 set community、主機的 SYN cookie；主機的 sysctl / dmesg / nstat / ss、iperf3 -R | 6-22 | 「防火牆擋不住流量型攻擊」從一句話變成可以動手的關卡 |
| 39 | 第 10 章補上 10-16 Wi-Fi 很慢。引擎：空中時間（信標依 SSID 的數量與最低資料速率、固定速率的流量依連線速率）、基地台的最低資料速率（撐不到的用戶端被拒絕）、舊型的無線攝影機（2.4 GHz 的 802.11b/g/n、有線優先）；基地台「無線電」分頁的空中時間說明、`iperf3` 的說明寫出誰佔了多少 | 10-16 | 「訊號滿格卻很慢」從一篇文章變成可以量、可以修的關卡 |
| 40 | 知識庫與觀念連結的整理。逐關檢查每一關算出來的觀念清單與內文的名詞連結，修正連錯的：MST 的 revision 連到 VTP、EVPN 的 route-target 連到 MPLS、RTBH 的 Null0 連到路由彙總、政策路由的 route-map 連到重分配、FortiGate 的「虛擬 IP」分頁連到 FHRP、流量的熱圖連到 Wi-Fi、Wi-Fi 的 PSK 連到 IPsec；「故障排除」的標籤改連到排查的方法。關卡可以用 kbAdd / kbDrop 自己修正算出來的結果；每一個標籤都要對得到文章（測試會檢查，不是技術名詞的 4 個除外）。知識庫 170 → 193 則：補上關卡用得到、原本沒有文章的 23 篇（NX-OS、不同廠牌的命令列、OSPFv3、路由協定的驗證、route-map 與路由過濾、動態路由協定怎麼選、備援與單點故障、頻寬與吞吐量、IP 位址衝突、家用路由器、WAN 線路的種類、VoIP、網路攝影機、TFTP / FTP / SCP、DNSSEC、LDAP、威脅與弱點、多因素驗證、Wi-Fi 的世代、網路文件、變更管理、雲端的模型、AI 與維運）；原本只有一兩段的 72 篇補上說明、常見的錯誤、指令與對照表 | — | 關卡都做完之後，回頭確認「這一關會用到的觀念」每一則都是對的、每一篇都夠用 |
| 41 | EIGRP 的 stub、named mode 與 wide metric、Active 與 stuck in active；EIGRP for IPv6、RIPng；CCNP Data Center (DCCOR 350-601 v1.2) 的對照表；GitHub Pages 的部署確認 | 13-14、9-12 | 「還可以做的」第三層的 EIGRP / RIPng 項目；DCCOR 的對照表讓第 21、22 章的資料中心關卡也對得到證照 |
| 42 | OSPF 的 point-to-multipoint（IPv4 與 IPv6）；部分互通的 broadcast 網段（E-Tree、Private VLAN）上的 DR 與轉送網路的下一站 | 13-15 | 「還可以做的」第三層的最後一項；E-Tree 讓「同一個網段但不是每台都互相聽得到」能動手觀察 |
| 43 | VTP 版本 3（primary server、takeover、primary server conflict、擴充範圍的 VLAN）與 VTP pruning | 10-17 | 「還可以做的」第二層的項目；10-10 說「升級到版本 3 就不會被蓋掉」，現在可以真的升級、真的試 |
| 44 | DNS 的次要伺服器與區域轉送（SOA serial、TCP 53、allow-transfer、NOTIFY、expire）；DNSSEC（簽章過期、會驗證與不驗證的 resolver、自動重新簽章、EDE）；`dig @` 與 `delv`、BIND 的 `rndc` | 11-18、6-23 | 「還可以做的」IP 服務的兩項；「一半的人看到舊的」與「只有某些客人打不開」是實務上最常見、也最難一眼看出來的 DNS 問題 |
| 45 | Wi-Fi 7：6 GHz 320 MHz、MLO（純 WPA3 的 SSID）、2.5GbE 上行；band steering、airtime fairness、一大群用戶端與 OFDMA；`iw dev wlan0 link` | 14-7 | 「還可以做的」無線網路的一項；把「換了新設備卻沒變快」拆成上行、頻寬、MLO 的條件與頻道上的其他人，每一個都要量得到、修得到 |
| 46 | NGFW：瀏覽器的 DoH 繞過 DNS 過濾、應用程式控管的應用程式 ID、FortiSandbox（inline 與事後分析）；郵件過濾（IP 信譽、釣魚網址、DNSBL、允許清單、tag 與 discard） | 6-24、6-25 | 「還可以做的」網路安全的 NGFW 項目；兩個都是「功能開了卻還是出事」：差在設定的細節（指定應用程式而不是類別、inline、tag） |
| 47 | DDoS：業者的 Flowspec 與清洗中心（RTBH 之外的兩條路）、FortiGate 的連線表被 SYN flood 塞滿（新的連線全部失敗、舊的照常）、`diagnose sys session stat` | 6-26 | 「還可以做的」網路安全的 DoS 項目；接在 6-22 的黑洞之後：被打的服務不能犧牲時怎麼辦 |
| 48 | MACsec（MKA 的預先共用金鑰、must-secure）與 TrustSec（SGT 分類、inline tagging、SGACL） | 6-27 | 「還可以做的」網路安全的最後一項；補上 ENCOR 5.4.d 與 DCCOR 5.1.e |
| 49 | GLBP 的權重（weighted、weighting track、lower / upper 門檻）；FortiGate 叢集：heartbeat 經過交換器、保留的管理介面、Active-Active 與 Threat Protection 的上限 | 8-16、8-17 | 「還可以做的」高可用的前兩項；兩關都是「備援設好了，壞的時候卻沒照預期」 |
| 50 | 三相 PDU 的每一相電流與插座、八卡 GPU 節點（Dell XE9680，八條 rail、六個電源供應器） | 22-9 | 「還可以做的」高可用的最後一項（逐個插座的電流）與資料中心的八卡機型 |
| 51 | EVPN 的 ESI 多重歸屬（ethernet-segment、system-mac、DF、split horizon、`show nve ethernet-segment`） | 21-7 | 「還可以做的」資料中心的第一項；vPC 之外的另一種雙歸，DCCOR 與實務上的新設計都用得到 |
| 52 | Fibre Channel：VSAN、FLOGI / FCNS、zoning（zoneset activate）、NPV 與 NPIV、LUN masking；MDS 9148T / 9132T、FC HBA 的伺服器、NetApp AFF A400 | 4-11 | 「還可以做的」資料中心的 Fibre Channel；DCCOR 3.1 |
| 53 | EVPN 帶 L3VNI 的主機路由（Type-2 的 MAC-IP 進 VRF 成為 /32，主機換機櫃跟著換）；Python 腳本：直譯器、`requests` 對 RESTCONF、`netmiko`、Traceback | 15-7 | 「還可以做的」資料中心的主機路由與自動化的 Python 關卡；ENCOR 6.1 |
| 54 | Nexus Dashboard Insights 與 NX-OS 的 streaming telemetry（dial-out、`use-vrf management`、異常清單） | 21-8 | 「還可以做的」資料中心的 Nexus Dashboard；DCCOR 1.10、1.11 |
| 55 | VXLAN EVPN multi-site：Border Gateway、VIP、跨站點的下一站、BUM 的轉送、tracking 與隔離 | 21-9 | 「還可以做的」資料中心的 EVPN multi-site |
| 56 | Cisco UCS：Fabric Interconnect、UCS Manager、服務設定檔、集區、vNIC 範本與 native VLAN、vHBA 經過 FI 的 NPV、SAN 開機 | 4-12 | 「還可以做的」資料中心的 UCS；DCCOR 2.2 |
| 57 | Cisco SD-WAN：Validator、Controller、Manager，WAN Edge 的控制連線與錯誤碼、TLOC 與 BFD、OMP、服務 VPN 的 IPsec overlay | 7-20 | 「還可以做的」VPN 與廣域網路的 Cisco SD-WAN；CCIE 2.2 |
| 58 | Cisco SD-Access：LISP 的 control plane 與註冊、map-cache 與 PETR、VXLAN 帶 SGT、anycast gateway、border 的 Null0 與交接；Catalyst Center 的 Fabric、重新佈建、Host Onboarding、Group-Based Access Control | 15-8 | 「還可以做的」自動化的 SD-Access；ENCOR 1.3、CCIE 2.1 |
| 59 | Cisco ACI：APIC 的 Fabric Membership（探索與註冊）、Access Policies 與 F0467、Tenant / VRF / BD / EPG、contract 與 zoning rule、iVXLAN（同一個 BD 橋接、不同的 BD 路由）；ACI 模式的 Leaf / Spine 與 APIC 的 CLI | 21-10 | 「還可以做的」資料中心的 ACI；DCCOR 1.4、5.1.b |
| 60 | Cisco Intersight Managed Mode：FI 的 Device Connector（Device ID、Claim Code、連不到 Intersight 的原因）與 claim、domain profile（VLAN policy、port policy 的埠角色、保留的 VLAN、Inconsistent 要重新 Deploy）、X210c 與 C220 的發現（VIC 1457 要接埠 1 與 3）、server profile（LAN connectivity、Ethernet Network Group、MAC pool）、Veth 的 ENM Source Pin Fail 與 fabric failover；FI 的唯讀 CLI（`connect nxos`、`connect local-mgmt`） | 4-13 | 「還可以做的」資料中心的 Intersight 與 UCS X 系列、機架式伺服器；DCCOR 2.1、2.3 |
| 61 | UCS 的維運：Full state 與 All configuration 備份（Password Encryption Key、SCP、失敗的 End Point Timed Out）、Auto Install（subordinate 自己重開、primary 在 Pending Activities 確認、primary 換手）、vNIC 的 fabric failover（另一台 FI 的上行要帶得到同樣的 VLAN）、主機韌體套件與維護政策、升級期間監看服務設定檔的位址；FI 的 mgmt0、本機開機 | 4-14 | 「還可以做的」資料中心的 UCS 韌體與備份；DCCOR 2.4、2.5 |
| 62 | 依章節延遲載入：關卡清單（`npm run levels:manifest` 產生，選單、搜尋、學習路線、證照地圖、知識庫、故障演練都只看它）、一章一個分塊、打開時才載入（載入中、失敗時說明要重新整理）、背景一次一章載入其他章節；第 1 – 4 章最早的十二關搬到 basics.js | — | 「還可以做的」工程品質的依章節延遲載入 |
| 63 | 版面 2.0 與逐關巡檢：兩側面板的寬度跟著視窗、可以拖曳；任務面板的小節收合、目標圓點、兩欄、收成窄邊；設定面板加寬（直排選單）；欄位寬度跟著內容（`ui/fit.js`）、表格放不下才改成帶標籤的格子；擠在一起的設備標籤分兩級縮小、小螢幕的鏡頭對焦；每一關每台設備每個分頁在 1440、1024、1920、加寬、最窄、任務面板兩欄六種情況量過，修掉截斷、重疊與超出面板的地方，修完再量一輪（1440、1920 預設寬度與最窄的面板都是 0 項；1024 從 93 項降到 15 項，剩下的是場景只剩三百多像素時同一排的設備標籤互相碰到）；關卡清單、測驗、證照、機櫃、平面圖、故障演練、模擬考、參考解法的視窗在兩種螢幕也逐一看過；面板圖不用往右捲；選取設備時線上的埠名不再蓋住設備名稱（1440：2900 個埠名裡有遮擋的從 1751 個降到 29 個；1024：2508 → 375 個）；加寬時正在設定的設備留在畫面裡；SD-Access 的 map-cache 列出 dynamic-EID、Catalyst Center 佈建與範本部署之後存進 startup-config | — | 設定與任務說明擠在窄面板裡，困難的關卡讀起來吃力；「還可以做的」SD-Access 的細節 |
| 64 | 模擬更接近真的設備（沒有新關卡，每一項都有單元測試）：主機的 ping 一直送到 Ctrl+C、`snmpget` / `snmpwalk` / `snmpset`、SFTP；SLAAC 的穩定隱私識別碼與暫時位址；NTP 的多台伺服器、金鑰驗證與時鐘漂移；PoE 的 802.3bt、UPOE 的模式與降級供電；`line con 0` 的登入與逾時、BREAK 進 ROMMON 的密碼復原；時間型 ACL 的 `absolute`，圖形介面可以編輯 established、reflect / evaluate 與 time-range；FortiGate 介面的 MTU 與 tcp-mss、政策的 tcp-mss、政策路由；封包擷取看得到背景的控制訊框（依時間排序、匯出成真的位元組）；FHRP 的驗證與計時器；MAC 位址表真的決定訊框送到哪裡（靜態項目指錯埠、冒用 MAC、MAC flapping）；傳統的 PVST+（listening / learning、max age、根橋的計時器、UplinkFast、BackboneFast、依模式的 BPDU）；IPv6 的鄰居快取（NS / NA、REACHABLE / STALE / DELAY）與擷取得到 IPv6 的封包（含定期的 RA）；ICMPv6 的 Destination Unreachable 與 IOS / FortiGate 的 IPv6 ping、traceroute；IPv4 的 Destination Unreachable 也是真的封包；IPv6 的 Packet Too Big、來源分段與路徑 MTU；traceroute 是真的探測封包（Time Exceeded、Port Unreachable，UDP / ICMP / TCP 三種探測，路由迴圈時 TTL 真的減到 0），`dig` 打到沒開的埠是 connection refused；ACL 的埠條件（`eq` 好幾個埠 / `neq` / `gt` / `lt` / `range`）與 `show access-lists <名稱>`、`clear access-list counters`，IPv6 ACL 的 ICMP 類型，IPv6 的 traceroute 也有業者骨幹那幾站；主機終端機的指令照 Ubuntu 24.04 的原始碼（`ip`、`grep`、`type`、`uname` / `id`、`hostname` / `getent`、`tcpdump`），curl / wget 的 HTTP 要求與回應是真的封包 | — | 很多行為原本是「一次算好、馬上完成」，和真的設備上看到的過程、訊息、封包對不起來；使用者要求能做的都盡量做到最真實 |

## 20. 大型資料中心與 AI 資料中心的設計

第 4 章的資料中心停在「一對 Spine、幾台 Leaf、OSPF」。這一節把它往兩個方向延伸：**規模**（幾百台交換器的 Clos 架構怎麼設計、怎麼自動化、怎麼維護）與 **AI / GPU 叢集**（為了 RDMA 而生的無損乙太網路、rail 的接法、400G 的線、一櫃幾十 kW 的電）。這兩塊是現在資料中心網路變化最快、也最缺人的地方。

這裡設計的 18 關（21-1 – 21-9、22-1 – 22-9）、知識庫的十六篇文章與下面列的引擎功能都已經完成（第 27 到 37 階段）；21-10 的 ACI 是後來加的，設計見第 21 節。這一節留作設計的依據，以及查證過的語法與輸出格式的紀錄。

### 設計原則

1. **先有症狀，再有名詞**：和其他章一樣，每一關從「訓練跑到一半變慢」「只用到一台 Spine」這種看得到的問題開始，不從名詞解釋開始。
2. **流量的樣子不一樣**：一般資料中心是很多條小連線（雜湊分得很均勻）；AI 訓練是少數幾條、很大、同時起落的流量（雜湊分不均、一掉封包就全部重傳）。關卡要讓玩家實際看到這個差別。
3. **四張網路分開看**：前端（使用者與服務）、後端（GPU 之間的 RDMA）、儲存、帶外管理，各有各的設計目標。一台 GPU 伺服器同時接在這四張網路上。
4. **數字要對**：超額訂閱比、每櫃的瓦數、DAC 的長度、PFC 的 headroom 這些都用實際設備的量級，不用整數湊。
5. **引擎先行**：下面每一關都列出需要的引擎功能；功能還沒有的時候先寫知識庫與觀察題，不做「只有文字」的關卡。

### 第 21 章：大型資料中心

| 關卡 | 情境 | 學到什麼 | 引擎功能 |
| --- | --- | --- | --- |
| 21-1 只用到一台 Spine | 新的機房用 eBGP 當 underlay（每台 Leaf 一個 AS、Spine 共用一個 AS）。上線後流量全部擠在 Spine-1，Spine-2 的埠幾乎是空的；另外有兩台 Leaf 互相看不到對方的網段 | RFC 7938 的編號方式、`maximum-paths`、AS path 不一樣長時不算等價（`bestpath as-path multipath-relax`）、兩台 Leaf 用了同一個 AS 會被迴圈偵測丟掉 | BGP 的多路徑（maximum-paths、multipath-relax） |
| 21-2 機櫃塞滿之後 | 機櫃裡六台 25G 的伺服器，Leaf-1 的上行卻只有上線時暫時接的兩條 25G（3:1）。夜間備份一開始（四台同時全速送到另一個機櫃），兩條上行都塞滿，線上服務的流量經過塞滿的線路。100G 的線已經到了 | 超額訂閱比怎麼算（3:1；48 個 25G 配兩條 100G 是 6:1）、平常靠「不會同時用」、塞住時小流量也跟著被丟、加上行還是限速、ECMP 不看頻寬（25G 與 100G 混用時慢的先滿）、故障時剩多少。只限速過不了（備份跑不完） | 背景流量標出經過塞滿的出口；兩台之間多條線各一個 BGP 鄰居關係都算一條路；Nexus 上 TCP 流量照埠雜湊 |
| 21-3 維護一台 Spine，一條連線都不能斷 | Spine-2 要重新開機一次。四條交易連線有兩條正走 Spine-2（來回同一台）：直接 reload，那兩條就被切斷 | 先把流量引走再動手：`system mode maintenance`（BGP isolate：鄰居還連著，但收到 0 筆路由），用流量熱圖與 Leaf 的路由表確認沒有流量才 reload；沒存檔開機回來是正常模式，存檔的話回來還在維護模式，檢查過再 `no system mode maintenance` 並存檔。兩題觀察題（Leaf 看到的鄰居狀態、沒存檔開機回來的模式） | BGP 的 isolate、NX-OS 的維護模式與快照（engine/nxgir.js）、背景流量「被切斷」的偵測（state.dyn.outages）、開機次數（clk.boots） |
| 21-4 兩個機櫃要同一個網段 | 資料庫叢集的 DB-1、DB-2 要在同一個網段，但在不同的 Leaf 底下。Leaf-1 的 VXLAN 已經設好；Leaf-2 什麼都還沒有，而且它的 loopback0 沒有發布進 BGP；fabric 的線都是 MTU 1500 | 照 Leaf-1 把 Leaf-2 設起來（feature、vn-segment、interface nve1、member vni、peer-ip）；show nve peers 說出對端為什麼沒起來；Leaf 的 loopback 要發布進 underlay；封裝多 50 位元組，fabric 四台都要開 mtu 9216（小封包會通、大封包被丟）。兩題觀察題（Spine 看到的目的位址、underlay 的 MTU 至少多少） | VXLAN 的 VTEP 與對端（engine/vxlan.js）、第二層的泛洪跨過 NVE、MTU 檢查加上外層的 50、NX-OS 的 nve 指令與 show nve、封包檢視的外層 |
| 21-5 閘道跟著虛擬機走 | fabric 已經跑 BGP EVPN。Web-VM 上週從一號機櫃搬到二號機櫃，閘道（Vlan10、Vlan20）還只在 Leaf-1 上：它到同一台 Leaf 底下的 DB-1 要繞到 Leaf-1 再回來。新上線的 Leaf-3 的 route-target 還是 auto（65103:<VNI>），鄰居是 Established、路由是 0 | EVPN 的控制層（Type-3 是「我有這個 VNI」、Type-2 是「這個 MAC 在我後面」）、overlay 的 BGP 建在 loopback 之間、Spine 要 retain route-target all 與 next-hop unchanged、route-target 決定誰匯入誰（每台 Leaf 一個 AS 時 auto 對不上）；閘道只有一台時流量繞路、anycast gateway 讓每台 Leaf 用同一個 IP 與虛擬 MAC 就地當閘道；Leaf-1 停掉時別的機櫃照樣通。兩題觀察題（開場封包怎麼走、主機看到的閘道 MAC 是哪一個）。symmetric IRB 與 Type-5 留給 22-8 | BGP EVPN（engine/evpn.js、nxevpn.js）、BGP 的鄰居可以建在 BGP 學到的路上、anycast gateway、ARP suppression、show bgp l2vpn evpn 與 show l2route |
| 21-6 一次上線八台 Leaf | 新的一排機櫃到貨：八台 Leaf 只有 ZTP 給的管理位址。控制主機上有同事寫好、但沒跑過的 Ansible：inventory 裡 leaf7 的位址打錯、範本少了 maximum-paths（在遊戲裡排在 21-6） | 設定由資料與範本產生（能算出來的值不要手打第二次）；--check / --diff 先看會改什麼；第一次只套一台（金絲雀），validate.yml 用 show 的輸出自動驗證；範本的錯會出現在每一台；再跑一次應該 changed=0。兩題觀察題（--check 之後設備改了嗎、範本的錯和手動的錯差在哪） | Jinja2 範本（engine/jinja.js）、階層式設定的比對、cisco.nxos 的 nxos_config / nxos_command / nxos_facts、變數檔、until / retries、控制主機上多個檔案、執行紀錄（有沒有先 --check、第一次套用幾台） |
| 21-7 拿掉 peer-link 之後，伺服器只剩一條線 | 新的規範不用 vPC：機櫃交換器雙歸到兩台 Leaf，Port-channel 起不來（兩台各報自己的 LACP 身分） | ESI 多重歸屬：同一個 ethernet-segment 與 system-mac；DF 與 split horizon；和 vPC 的比較 | ESI 的 LACP 身分、DF 與 split horizon、`show nve ethernet-segment` |
| 21-8 Nexus Dashboard 說一切正常 | Insights 一片綠色，Leaf-2 卻沒有送遙測資料；應用組說大一點的封包會不見 | streaming telemetry 的三塊設定、use-vrf management；Insights 只看得到有送資料的；VXLAN 的 MTU | NX-OS 的 telemetry（dial-out、真的連到收集器）、Nexus Dashboard 的交換器狀態與異常清單 |
| 21-9 兩個機房，同一個網段 | 新竹的第二個機房是另一個 fabric，兩邊只用 Border Gateway 相連；VLAN 10 要延伸過去卻不通 | multi-site：BGW 把下一站換成自己的 VIP、Leaf 看不到其他站點的 VTEP；dci / fabric-tracking；multisite ingress-replication | BGW 的 VIP 與隔離判斷、EVPN 路由跨站點時改下一站、BUM 在 BGW 從一邊轉到另一邊 |

### 第 22 章：AI 資料中心（GPU 叢集）

| 關卡 | 情境 | 學到什麼 | 引擎功能 |
| --- | --- | --- | --- |
| 22-1 Rail 接錯了 | 每台節點四張 GPU，後端的埠應該各接一台 Leaf（一條 rail 一台）。有一台節點的兩條線插反了：燈都亮，但那兩張 GPU 碰不到其他節點；另外有一個埠沒有開 Jumbo Frame | 後端網路為什麼獨立、rail 的接法為什麼讓同編號的 GPU 一跳就到、用 LLDP 逐埠對線、MTU 要整條路一致 | GPU 伺服器的型號（四個後端埠、送 LLDP）、Nexus 每個介面的 MTU |
| 22-2 一台 GPU 伺服器，四張網路 | 新的 GPU 節點上架。它有前端、後端（每張 GPU 一張網路卡）、儲存、BMC 四種網路卡，接錯一條訓練就起不來 | 前端 / 後端 / 儲存 / 帶外管理各自的用途與設計目標；用 LLDP 對線；後端為什麼要獨立一張網路 | GPU 伺服器的型號（多張網路卡）、觀察題 |
| 22-3 訓練一跑就掉速 | RoCEv2 的訓練流量時快時慢。交換器的計數器顯示有封包被丟掉，RDMA 一掉封包就整段重傳 | 無損乙太網路：PFC 只開在 RDMA 的那個優先權、ECN 的門檻（先標記、再暫停）、DSCP 要一路信任到底、兩端的設定要一致；PFC storm 與 watchdog | PFC、ECN 標記、無損佇列的逐跳檢查（roce.js）、rdma 目標 |
| 22-4 八條大象流，擠在兩條線上 | 三個機櫃、一櫃一台 Leaf（Nexus 9364C-GX）、四台 Spine，帳面上 1:1。GPU-1 的四張網路卡各送兩條連線（往 GPU-2、GPU-3），八條全部擠在 Leaf-1 的兩條上行，每條只有一半的速率。Leaf 的範本把負載分擔寫成 `address source-destination`（不看埠） | ECMP 是照流分、不是照量分；雜湊要有東西可以分（UDP 來源埠 = QP）而且要算進去；只改雜湊或只加 QP 都不夠；DLB 的 flowlet 與 per-packet；用 rail 避開。三題觀察題（幾條上行在用、第一個 QP 的來源埠、不看埠時 QP 怎麼走） | ECMP 的雜湊（engine/ecmp.js）、每個 QP 各自雜湊（roce.js）、DLB（要重新開機） |
| 22-5 400G 的線，三公尺就到頂 | 兩台 Leaf、三台 Spine 都是 Nexus 9332D-GX2B，節點用 400G 拆成四條的分歧線接上。機櫃 A 的三條上行：往隔壁機櫃的被動銅纜 3.5 公尺（燈亮、一直 CRC）、往網路那一排的被動銅纜 15 公尺（沒有燈）、單模光纖加 DR4 但 MPO 跳線是 Type-A（沒有燈）；GPU-2 的網路卡把 FEC 關掉了 | 速率越高銅纜越短；超過一點比完全不通更難查；AEC 與 AOC；光模組的種類與耗電；MPO 的極性；FEC 兩端要一致（把交換器那一端也關掉是錯的修法）；400G 拆成 4 × 100G。兩題觀察題（哪些線拉得到 15 公尺、32 顆光模組多少瓦） | QSFP-DD 的埠與 9332D-GX2B、線材的距離上限、400G 的光模組與 MPO 極性、FEC（engine/fec.js）、CRC 的線路拖慢 RDMA |
| 22-6 一櫃四十千瓦 | 六台 GPU 節點裝在一個機櫃，A、B 兩路 PDU 各是三相 415 V / 32 A（23 kW）。每台四條電源線有三條插在 A 路：訓練一啟動 A 路 23.6 kW，斷路器跳脫，剩下的一個電源供應器撐不起整台，全部黑掉。平均分之後平常各 15.8 kW，但一路斷電時另一路要扛 31.5 kW、跟著跳 | 一櫃的耗電用滿載算（不是額定、不是閒置）、A / B 各自要撐得住全部、電源線平均分、斷路器的 80%、跳脫要先排除原因再復歸、分櫃（3 + 3）、為什麼到這個密度要水冷。兩題觀察題 | 機櫃的 PDU 與斷路器、GPU 伺服器的四個電源供應器與閒置 / 滿載的耗電、斷電之後重新開機（engine/power.js） |
| 22-7 檢查點一寫，訓練就停住 | 四台節點每小時同時寫 400 GB 的 checkpoint，那十分鐘 GPU 的使用率是零，登入節點也變卡。/ckpt 掛的是儲存節點在前端網路的位址（25G）；儲存節點的第二個資料埠在 ST-Leaf 上漏了 mtu 9216 | 掛載的位址決定流量走哪一張網路（df、mount 的 clientaddr）；寫入的頻寬 = 大小 ÷ 時間 × 節點數（四台、120 秒要 107 Gbps）；全部掛同一個資料埠不夠，要分散到兩個；路上有一個埠是 1500：掛得上、寫大檔卡住。兩題觀察題（流量從哪張網路卡出去、要多少頻寬） | 儲存節點的型號、NFS 掛載與 checkpoint 的寫入流量（engine/ckpt.js）、主機的 mount / df / showmount / dd、「儲存」分頁；Nexus 出去的埠 MTU 太小時訊息指到那個埠 |
| 22-8 兩個團隊共用一個叢集 | A、B 兩個團隊各一個 VRF（TENANT-A / TENANT-B，L3VNI 50001 / 50002），共用儲存在第三台 Leaf 的 VRF SHARED（50999）。Leaf-2 上 B-GPU-2 的閘道 Vlan22 被放進 TENANT-A（它連得到 A 的節點、連不到 B-GPU-1），TENANT-B 的 L3VNI 沒有掛到 nve1；SHARED 沒有匯入任何租戶的 route-target（封包到得了、回不來） | 隔離做在哪一層（VLAN 與 ACL、VRF、主機上的 DPU）；VRF 在 fabric 上靠 L3VNI，兩邊各查一次路由（symmetric IRB），網段用 Type-5 發布；主機在哪個租戶看閘道介面的 vrf member（改它會清掉 IP）；route-target 的匯入決定誰看得到誰；共用服務放另一個 VRF、兩個方向都要匯入，匯入的路由不會再轉送所以不是後門；去程與回程的 VNI 不一樣（downstream VNI）。三題觀察題 | 租戶的路由（engine/evpn.js 的 L3 來源與 Type-5、nxl3vni.js）、VRF 的路由用 L3VNI 封裝轉送（sim/forward.js）、VRF 裡沒有路的原因、show nve vrf、封包檢視的外層 |
| 22-9 八卡機上線，PDU 才用三成就跳了 | 兩台 XE9680（八張 GPU、八條 rail）裝在一個機櫃，電源線三個接 A、三個接 B，可是全部插在 L1 的插座：訓練一啟動 A 路的 L1 相超過 32 A 跳脫，B 路接著扛全部也跳 | 三相 PDU 的額定是三相加起來的；插座要平均分到三相；備援看一路單獨扛時的每一相 | 每一相的電流與跳脫、插座的指定、八卡的機型 |

### 知識庫：「資料中心與 AI 網路」這一類

每一篇都有「深入了解」。

| 文章 | 內容 |
| --- | --- |
| Clos 架構與超額訂閱 | 三層與五層的 Clos、pod 與 superspine、超額訂閱比怎麼算、為什麼 AI 的後端要 1:1 |
| 資料中心裡的 BGP | 為什麼大型機房用 eBGP 不用 OSPF、AS 怎麼編、multipath-relax、unnumbered、收斂與故障範圍 |
| ECMP 與雜湊 | 五元組雜湊、照流分而不是照量分、雜湊極化、大象流、flowlet 與動態負載平衡、封包層級的分散 |
| EVPN | VXLAN 的控制層：路由類型、anycast gateway、ARP suppression、symmetric IRB、多重歸屬 (ESI) |
| AI 叢集的四張網路 | 前端、後端、儲存、帶外管理；訓練與推論的流量差在哪；工作完成時間 (JCT) 為什麼看最慢的那一條 |
| RDMA 與 RoCEv2 | 繞過核心、零複製；RoCEv2 是 UDP 4791；為什麼一掉封包就很慘 (go-back-N) |
| PFC | 802.1Qbb：照優先權暫停、headroom 怎麼算、PFC storm 與死結、watchdog |
| ECN 與 DCQCN | 佇列到門檻先標記、接收端回 CNP、送端降速；和 PFC 怎麼搭配（ECN 先、PFC 墊底） |
| Rail-optimized 設計 | 每張 GPU 的網路卡一條 rail、同 rail 一跳到、Leaf 與 Spine 的埠怎麼配 |
| InfiniBand 與乙太網路 | subnet manager、以 credit 為基礎的流量控制、兩者在 AI 後端的取捨、Ultra Ethernet 想解決什麼 |
| 400G / 800G 的線材與光模組 | QSFP-DD 與 OSFP、DAC / ACC / AEC / AOC、DR4 / FR4、breakout、FEC、LPO 與 CPO |
| AI 機櫃的電力與散熱 | 每櫃的千瓦數、A / B 饋線與斷路器、氣冷的極限、冷板式水冷與 CDU、PUE |
| DPU 與 SmartNIC | 把網路、儲存、安全的工作從 CPU 搬到網路卡；裸機多租戶的隔離 |
| 資料中心的遙測 | SNMP 輪詢為什麼不夠、streaming telemetry 與 gNMI、microburst、要盯哪些計數器（PFC、ECN、丟棄） |
| AI 的儲存網路 | 資料集、checkpoint 與它們的流量型態；NVMe-oF、平行檔案系統；為什麼要獨立一張網路 |
| 大規模的維運 | 單一事實來源、ZTP、漸進式部署、先引流再維護 (drain)、故障範圍 (blast radius) |

### 引擎補上的功能

| 功能 | 做法 |
| --- | --- |
| BGP 多路徑 | `maximum-paths <n>`（eBGP）、`maximum-paths ibgp <n>`、`bgp bestpath as-path multipath-relax`：最佳路徑之外，條件一樣好的路也放進路由表。L3 交換器也能跑 BGP，Nexus 用 NX-OS 的巢狀語法（`feature bgp`） |
| GPU 伺服器 | 新型號（四張 GPU 的機型）：2 個前端埠、4 個後端埠（每張 GPU 一個）、2 個儲存埠、BMC；每個埠各自的位址，伺服器會送 LLDP；後端與儲存的埠是 RDMA 的網路卡（mlx5_0 – mlx5_5） |
| 無損乙太網路 | NX-OS 的 type qos / network-qos / queuing 三種政策與 system qos、埠上的 `priority-flow-control mode on \| off \| auto`（auto 靠 DCBX）、PFC watchdog；伺服器網路卡的 trust、PFC、ToS、ECN；訓練流量照 max-min 分配，塞住的出口往回逐跳檢查分類、no-drop、PFC，再看 ECN：掉封包、只靠 PFC（連帶暫停）、只有 ECN、兩個都有四種結果；計數器隨時間累加（engine/roce.js、engine/nxqos.js）。沒有模擬緩衝區的大小與 PFC 死結 |
| 400G 的交換器與線材 | Nexus 9332D-GX2B（32 × 400G QSFP-DD，QSFP28 的線插得進去）；線材的距離照速率（DAC 400G 是 3 公尺、AEC 7、AOC 30），400G 的被動銅纜超過兩成以內是燈亮但有 CRC；400G-SR8 / DR4 / FR4 與 100G-DR 的光模組，兩端的種類要一樣，平行光纖看 MPO 的極性；400G 拆成 4 × 100G；FEC 分 RS / FC / 關閉三個家族，兩端不一致連線起不來（NX-OS 的 `fec`、`show interface fec`，主機的 `ethtool --show-fec` / `--set-fec`）；線材選單可以直接換線材、光模組與極性。沒有 OSFP、800G、FEC 的計數器 |
| 不中斷的維護 | NX-OS 的 `system mode maintenance`（GIR）：BGP 的 `isolate`（鄰居留著、學來的路由收回去、自己的網段 MED 調到最大；`include-local` 全部收回）、`(maint-mode)` 提示、`show system mode` / `show maintenance profile`、進出維護模式的快照與 `show snapshots compare`；背景流量原本走的線路斷了（重開機、關機、shutdown、拔線）或整條不通，就記一筆「被切斷」，`reload` 時提醒。沒有自訂 profile、shutdown 模式、timeout、OSPF 的 isolate |
| 儲存節點與 checkpoint | Dell PowerScale F710（2 × 100G 資料埠、2 × 25G 前端埠，預設開 NFS、匯出目錄）；主機的 NFS 掛載（`d.mounts`，掛載的位址決定走哪張網路卡）；訓練工作的 checkpoint（`state.ckpt`）是每台節點一條寫入的 TCP 流量，和其他背景流量平分頻寬，`state.rt.ckpt` 給出每台的速率、寫一次要幾秒與瓶頸；終端機的 `df`、`mount`、`umount`、`showmount -e`、`nfsstat -m`、`cat /etc/fstab`、`dd`；「儲存」分頁。沒有 NFS 的選項、pNFS、儲存節點磁碟的上限、讀資料集的流量 |
| Ansible 的範本與 NX-OS 模組 | Jinja2 範本（`{{ }}`、for、if、註解，運算式有加減乘與 `~`）；`nxos_config` 的 `src:` 先把範本算成設定，再和 running-config 逐行連同上層比對（`--diff` 照階層列出來）；`nxos_command`、`nxos_facts`、`ansible_network_os=cisco.nxos.nxos`；`group_vars/`、`host_vars/`、`vars_files`；task 的 `until` / `retries` / `delay`（模擬的時間真的往前走）；控制主機上可以有變數檔、範本與第二個 playbook（分頁與終端機都看得到）；`state.dyn.ansible` 記下跑過 --check 沒有、第一次真的套用時是幾台。沒有 macro / include、資源模組、vault、roles；ZTP 只在說明裡 |
| VXLAN（flood-and-learn） | VLAN ↔ VNI（`vn-segment`）、`interface nve1`（source-interface、member vni、靜態的 ingress replication）；路由算好之後替每個對端探一次 underlay（`d.rt.nve`），第二層的泛洪到了對應 VNI 的 VLAN 就接上 underlay 的那幾段、從對端的 VLAN 繼續；MAC 學在 `nve1(對端)`；MTU 檢查在 underlay 的每一段加 50；`show nve peers / vni / interface`、`show vxlan`；封包追蹤與封包檢視標出外層。沒有多點傳送的 underlay、EVPN、L3VNI、anycast VTEP |
| BGP EVPN 與 anycast gateway | `nv overlay evpn`、`address-family l2vpn evpn`（全域與 neighbor 底下）、`evpn` → `vni <N> l2` → rd / route-target、`host-reachability protocol bgp`、`ingress-replication protocol bgp`、`suppress-arp`、`fabric forwarding anycast-gateway-mac` 與 `fabric forwarding mode anycast-gateway`。BGP 的鄰居關係算好之後（`state.rt.bgpSess`），每台 VTEP 的每個 L2VNI 當成一個來源沿著 l2vpn evpn 的鄰居傳一次（AS path、peer-AS check、下一站、extended community、retain、route-target），記下每台收到的路徑與有沒有匯入（`d.rt.evpn`）；匯入的 Type-3 的下一站就是 VNI 的對端，Type-2 的內容用到時再從來源那台的 MAC 位址表與 ARP 表讀。BGP 本身多了兩件事：neighbor 底下只有 l2vpn evpn 就不交換 IPv4；往鄰居的路是 BGP 自己學到的（loopback 之間的 eBGP multihop）時，先交換一輪再重試。anycast gateway 的介面用共用的虛擬 MAC、不收從 NVE 進來的訊框。沒有 L3VNI、Type-5、ESI、rewrite-evpn-rt-asn |
| 租戶的路由（VRF 與 L3VNI） | `vrf context` 的 `vni` / `rd` / `route-target … evpn`、L3VNI 的 VLAN 介面（`ip forward`）、`member vni … associate-vrf`、`router bgp` → `vrf` → `redistribute direct route-map`。每個有 L3VNI 的 VRF 也是 EVPN 的一個來源（帶 VRF 的 route-target、內容是 Type-5），和 L2VNI 走同一套傳遞；匯入它的 VRF 在路由都算好之後把網段放進自己的路由表（`route.vx3`：下一站的 VTEP、封裝用的 VNI、對面的 VRF）。轉送時像 MPLS VPN 那樣包一層外層封包（UDP 4789）走全域的路由表到那台 VTEP，再用對面的 VRF 繼續查。VNI 用發布者的，所以不同 VNI 的 VRF 之間（共用服務）也能匯入。主機路由：VRF 裡有 L2VNI 的網段（拉到好幾台 Leaf、anycast gateway），接在本地埠上的主機另外以 Type-2 的 MAC-IP 帶著 VRF 的 route-target 發布，別台的 VRF 放一筆 /32，直接送到主機所在的 VTEP；主機換機櫃，/32 跟著換。沒有同一台上的 VRF 互相匯入、import / export map |
| ECMP 的雜湊與 DLB | Nexus 照 `ip load-sharing address …` 指定的欄位與每台自己的 universal-id 算雜湊（預設連第四層的埠一起算；IOS 維持只看位址）；`show ip load-sharing`、`show routing hash`。RoCE 的每個 QP 有自己的 UDP 來源埠（照兩端的 QP 編號算，和 Linux 核心同一個算法），各自被雜湊；主機上 `NCCL_IB_QPS_PER_CONNECTION` 決定一條連線開幾個、`rdma res show qp` 看得到。`hardware profile dlb`（Nexus 9364C-GX，要重新開機）：flowlet 把流放到最不忙的出口，per-packet 平均分散但 RDMA 會亂序。訓練流量算進流量熱圖與介面的計數器。沒有模擬真正的雜湊演算法、flowlet 的時間、static-pinning（engine/ecmp.js、engine/nxecmp.js、engine/roce.js） |
| 每一路電的容量 | 機櫃自己的 A、B 兩路 PDU（三相 415 V，16 / 32 / 63 A）：負載超過額定斷路器就跳脫並記住，要人去復歸；跳了之後負載壓到另一路，可能連鎖。GPU 伺服器四個電源供應器（有電的要夠供應整台）、閒置 1.6 kW / 訓練中 5.2 kW；斷電過的設備電回來要重新開機，開機時只用閒置的電。機櫃立面圖顯示每一路的負載、跳脫與復歸，檢查「一路斷電時另一路要扛多少」；`ipmitool`。斷路器是超過就立刻跳，沒有模擬啟動突波與三相不平衡（engine/power.js、engine/rack.js） |

### 查證過的語法與輸出

實作時對照過原廠文件或實際輸出的部分，之後改這些指令時先看這裡。實作的先後見第 19 節。

- **ECMP 的雜湊與每條流的頻寬**（22-4、21-2）：21-2 的規模照畫得出來的做：六台 25G 的伺服器配兩條 25G 的上行就是 3:1，48 個埠接滿的算法放在觀察題。查證過的語法：NX-OS 10.5 的 Unicast Routing Configuration Guide —— `ip load-sharing address { destination port destination | source-destination [ port source-destination ] | source } [ universal-id ] [ rotate ] [ concatenation ]`、`show ip load-sharing`、`show routing hash <來源> <目的> [<來源埠> <目的埠>] [vrf]`（範例輸出只到 for route: 那一行，底下的路由是照 NX-OS 的 show ip route 格式補的）、`hardware profile dlb` 與底下的 `dlb-interface`、`mode flowlet | per-packet`、`flowlet-aging`、`dre-thresholds`、`mac-address`（CloudScale 的 9300-FX3 / GX / GX2 / H1 / H2R，要重新開機）。`show hardware profile dlb` 文件只說有哪四個欄位（Configured / Applied 的介面清單與模式），沒有範例輸出：畫面的排版是自己排的
- **400G 與電力的容量**（22-5、22-6）：NX-OS 的 `fec ?` 選項（auto、fc-fec、off、rs-cons16、rs-fec、rs-ieee）與 `show interface fec` 的欄位（Name / Ifindex / Admin-fec / Oper-fec / Status / Speed / Type）查過 Interfaces Configuration Guide 10.5 與社群的輸出；每一欄的寬度與 Oper-fec 的大小寫是照社群貼出來的輸出排的
- **不中斷的維護**（21-3）：NX-OS 10.5 的 System Management Configuration Guide（Graceful Insertion and Removal）—— `system mode maintenance [dont-generate-profile | timeout | shutdown | on-reload reset-reason]`、提示 `Do you want to continue (y/n)? [no]`、`Generating a snapshot before going into maintenance mode`、`Applying : …`、`Maintenance mode operation successful.`、`The after_maintenance snapshot will be generated in 120 seconds`、`show system mode` 的 `System Mode: Maintenance`、`(maint-mode)` 提示、「想讓維護模式跨過重開機要 copy running-config startup-config」、BGP 的 isolate 預設只收回學來的路由（自己的網段 MED 調到最大），`include-local` 才全部收回；`show snapshots` 的三欄與 `compare … summary` 的 basic summary / interfaces 兩段照文件的範例。文件範例裡省略的列（ipv4 paths）與 system-internal-snapshot 這個說明文字是照記憶補的，沒有逐字查到
- **儲存網路**（22-7）：Linux 指令的輸出照實際的格式：`mount` 的選項串（vers=4.2、rsize / wsize 1048576、clientaddr=、addr=）、`df -h` 的欄位、`showmount -e` 的 Export list、`mount.nfs` 的錯誤訊息（access denied by server while mounting、Connection refused、No route to host、is busy or already mounted）、`dd` 結尾的統計行。這些是照記憶寫的，沒有另外找文件逐字核對
- **範本與 NX-OS 的自動化**（21-6）：Ansible 的輸出照實際的格式（PLAY / TASK 的標題、`FAILED - RETRYING: [主機]: 名稱 (n retries left).`、`fatal: … UNREACHABLE!`、PLAY RECAP 的欄位），Jinja 的錯誤訊息（`Unexpected end of template. Jinja was looking for the following tags: 'endfor'.`、`Encountered unknown tag`、`'x' is undefined`、`can only concatenate str (not "int") to str`）是照記憶寫的，沒有另外找文件逐字核對；until 一直不成立時的訊息（Retries exhausted…）與「network os … is not supported by <模組>」是這個模擬自己的寫法
- **VXLAN**（21-4）：NX-OS 的 VXLAN Configuration Guide（10.5 與 7.x 的 Configuring VXLAN）—— `feature nv overlay`、`feature vn-segment-vlan-based`、`vlan` 底下的 `vn-segment`、`interface nve1` 的 `source-interface loopback`、`member vni`、`ingress-replication protocol static`、`peer-ip`，提示字元 `config-if-nve` / `config-if-nve-vni`；`show nve peers` 的欄位（Interface / Peer-IP / State / LearnType / Uptime / Router-Mac）、`show nve vni` 的 Codes 與欄位、`show nve vni ingress-replication`、`show nve interface nve1 detail` 的第一行、MAC 位址表的 `nve1(位址)`、UDP 4789、外層 50 位元組。`config-if-nve-vni-ingr-rep` 這個提示字元、`show vxlan` 的兩欄與 `show interface nve1` 是照記憶寫的；flood-and-learn 時 `show nve peers` 是不是設定完就列出對端（這裡是 underlay 到得了就列）沒有查到明確的說法
- **EVPN**（21-5）：NX-OS 的 VXLAN Configuration Guide 10.5(x) 的 Configuring VXLAN BGP EVPN —— `nv overlay evpn`、`host-reachability protocol bgp`、`ingress-replication protocol bgp`、`suppress-arp`（CloudScale 的機種不必另外切 TCAM）、`evpn` / `vni <N> l2` / `rd auto` / `route-target both {auto | rt}`（rd auto 與 route-target auto 沒有另外指定時自動帶上；auto 只適用 iBGP，eBGP 要手動指定）、RD 的 auto 是 Router ID:(VLAN + 32767)、RT 的 auto 是 AS:VNI、`fabric forwarding anycast-gateway-mac` 與 `fabric forwarding mode anycast-gateway`（每台 VTEP 要用同一個虛擬 MAC）、eBGP 的範例（Spine 的 `retain route-target all`、`set ip next-hop unchanged` 的 route-map、`send-community extended`、`disable-peer-as-check`、`allowas-in`、loopback 之間的 `ebgp-multihop 3`）、`show bgp l2vpn evpn summary` 的第一行、`show l2route evpn mac all` 與 `mac-ip all` 的欄位、`show nve peers` 的 CP、`show nve vni` 的 CP 與 SA、`show ip arp suppression-cache detail` 的欄位。照記憶寫的：路由鍵值的寫法（`[2]:[0]:[0]:[48]:[MAC]:[0]:[0.0.0.0]/216`、`[3]:[0]:[32]:[VTEP]/88`，文件的範例是舊的格式）、`show bgp l2vpn evpn` 的表頭與 `(L2VNI n)`、`show nve vni ingress-replication` 的 Source 欄（BGP-IMET）、提示字元 `config-evpn` / `config-evpn-evi`。`rewrite-evpn-rt-asn` 在 10.5 的那一頁只有連結、沒有說明，所以沒有做（打了會說明改用手動的 route-target）；`feature fabric forwarding` 文件沒有列，這裡可以打但不要求；一般的（非 anycast）VLAN 介面的 MAC 會不會當成 Type-2 發布沒有查到明確的說法，這裡會發布（不然往閘道的訊框在別台是不認識的目的地）
- **多租戶（VRF、L3VNI、symmetric IRB、Type-5）**（22-8）：同一份 10.5(x) 的 Configure VXLAN BGP EVPN —— `vrf context` 底下的 `vni <n>`、`rd auto`、`address-family ipv4 unicast`、`route-target both {auto | rt}` 與 `route-target both {auto | rt} evpn`（auto 只適用 iBGP；eBGP 與 VNI 不一樣的 VRF 之間要手動指定）、L3VNI 用的 VLAN（`vn-segment`）與 VLAN 介面（`vrf member`、`ip forward`、`no ip redirects`）、`member vni <n> associate-vrf`、新的寫法 `vni <n> l3`（10.2(3)F 之後，不需要 VLAN 與 VLAN 介面）、leaf 範例的 `router bgp` → `vrf` → `address-family ipv4 unicast` → `redistribute direct route-map HOST-SVI`、`advertise l2vpn evpn`；`show nve vni` 的 `L3 [vrf]` 那一列、`show ip route` 的 `segid: … tunnelid: … encap: VXLAN` 與 `(Asymmetric)`；downstream VNI（9.3(5) 之後，9300-FX 支援；靠手動的 route-target 匯入，只有 auto 不會產生）與共用服務 VRF 的例子（`route-target both 99:99 evpn`）。照記憶寫的：`route-target import <rt> evpn` 這種單方向的寫法（文件的範例都是 both）、Type-5 的鍵值 `[5]:[0]:[0]:[24]:[網段]/224` 與 `(L3VNI n)`（文件沒有 Type-5 的輸出範例）、`show nve vrf` 的欄位、提示字元 `config-vrf-af-ipv4` / `config-router-vrf` / `config-router-vrf-af`、IP-VRF 的 RD auto 是 Router ID:VRF 編號。Cisco 的範例用 `match tag` 的 route-map 挑要發布的直連網段，這裡的 route-map 沒有 tag：不帶 match（或用 prefix-list）的 route-map 才會放行

## 21. SD-Access、ACI、Intersight 與延遲載入的設計

原本「還可以做的」剩下的四項：園區的 SD-Access、資料中心的 ACI、UCS 的 Intersight 與 X 系列（加上機架式伺服器、韌體、備份），以及依章節延遲載入。前三項各自是一套控制層：設定不是一台一台下 CLI，而是在控制器上描述「要什麼」，由控制器推到設備上。

四項都已經完成（第 58 – 62 階段，2026-12-03 又逐項檢查修正過一次）。這一節留作設計的依據，以及查證過的語法與輸出格式的紀錄。

### 設計原則

1. **控制器與設備兩邊都要看得到**：真的工作是在控制器（Catalyst Center、APIC、Intersight）上設定，出了問題卻要到設備上看（`show lisp site`、`show zoning-rule`、`connect nxos`）。關卡兩邊都要能操作，設定是同一份。
2. **錯誤訊息照原廠**：APIC 的 F0467（`invalid-vlan`、`invalid-path`、`encap-already-in-use`）、LISP 的 `never no --` 與 Negative Map-Reply、Intersight 的 `ENM Source Pin Fail`、UCSM 的 F0466 都照真的字串；查不到原文的地方寫進 docs/limits.md。
3. **沿用現有的引擎**：資料層的 VXLAN（UDP 4789）、SGT 與 SGACL（cts.js）、VRF 與 BGP、UCS 的 FI 與服務設定檔（ucs.js）、Catalyst Center 的面板（dnac.js）都已經有，新的部分只做控制層與它們之間的對應。
4. **不做只有文字的關卡**：每一關都要有實際會壞、會修好的網路；觀念題只用來確認玩家知道為什麼。

### SD-Access（第 15 章）

| 關卡 | 情境 | 學到什麼 | 引擎功能 |
| --- | --- | --- | --- |
| 15-8 新大樓上了 SD-Access（✅ 第 58 階段） | 新大樓用 Catalyst Center 建了 fabric（一台 control plane + border、兩台 edge）。Edge-2 換機之後貼上舊的備份，底下的電腦連不到別台 edge 的人、也查不到 DNS；新來的外包座位沒有指定 pool；資安要求外包連不到員工的電腦 | control plane（LISP MS/MR）與 edge（ITR/ETR、anycast gateway）的分工；註冊（map-register 的金鑰要和 site 的 authentication-key 一樣）；map-cache 查不到時先送 border（PETR）同時問 MR，查到是 complete、查無是 Negative Map-Reply；VN 是 VRF、instance-id 是 VNI；SGT 在 ingress 分類、放在 VXLAN-GPO 裡帶著走、在 egress 的 edge 照 SGACL 執行；border 每個 VN 一個交接 VLAN 接到 fusion router（共用服務；實作用靜態路由，見 docs/limits.md） | `router lisp` 的子集（locator-set、service ipv4 / ethernet、`etr map-server … key`、`itr map-resolver`、`use-petr`、instance-id 與 `eid-table vrf`、dynamic-eid、CP 的 site 與 eid-record）；LISP 的 TCP 4342 session 與註冊、map-cache；VXLAN 的資料層（edge 之間、edge 到 border）；edge 替遠端的 EID 回 ARP；Catalyst Center 的 Fabric（站點、角色、VN、IP pool、Host Onboarding、Group-Based Access Control 的矩陣）；`show lisp session`、`show lisp site`、`show lisp instance-id <iid> ipv4 map-cache` / `database`、`show device-tracking database`、`show cts role-based permissions` / `counters` |

### ACI（第 21 章）

| 關卡 | 情境 | 學到什麼 | 引擎功能 |
| --- | --- | --- | --- |
| 21-10 新的應用上了 ACI（✅ 第 59 階段） | 資料中心的新 pod 是 ACI：APIC、Spine 兩台、Leaf 兩台。網購的 Web 與 App 上線：新上架的 Leaf-102 還沒有註冊（它下面的伺服器全部不通），EPG App 的 encap 不在 VLAN pool 裡（F0467），App 沒有 provide contract（Web 呼叫不到 API） | 物件模型（Tenant → VRF → BD → AP → EPG）、BD 的 subnet 是每台 Leaf 都有的 pervasive gateway；Leaf 要先在 Fabric Membership 註冊（Node ID、名稱）才會上線；EPG 的 static path 要整條 access policy 都對（VLAN pool → physical domain → AAEP → interface policy group → interface profile → switch profile），哪一段斷了 F0467 說得出來；VRF 預設 enforced，EPG 之間沒有 contract 就是 implicit deny | APIC（Fabric Membership、Tenants、Access Policies、Faults 的畫面）；ACI 模式的 Leaf 與 Spine（不能設定，只有查看的指令）；fabric 的探索（LLDP、infra VLAN、TEP）與註冊；static path 的解析與 F0467 的三種原因；端點學習（Leaf 的埠 + encap → EPG）；跨 Leaf 的轉送（iVXLAN 經過 Spine）；zoning rule（pcTag、contract 的 filter、implicit deny 的 `any_any_any(21)`）；`acidiag fnvread`、`show vlan extended`、`show endpoint`、`show zoning-rule`、`show isis dteps`、`moquery -c fvCEp` |

### Intersight 與 UCS 的其他條目（第 4 章）

| 關卡 | 情境 | 學到什麼 | 引擎功能 |
| --- | --- | --- | --- |
| 4-13 新的 X 系列機箱交給 Intersight 管（✅ 第 60 階段） | 新到的 X9508 機箱（兩片 X210c）與一台 C220 機架式伺服器，接到一對 Intersight Managed Mode 的 FI。FI 還沒有 claim、domain profile 部署了卻有一台沒有被發現、伺服器的 vNIC 一直是 down | 雲端管理：FI 的 Device Connector 提供 Device ID 與 Claim Code，在 Intersight claim；Domain Profile（VLAN、VSAN、Port Policy：埠的角色要是 Server）；Server Profile（LAN Connectivity 的 vNIC 與 Ethernet Network Group、SAN Connectivity、Boot Order）；VLAN 沒有在 VLAN policy 裡 → vNIC 的 Veth 是 `ENM Source Pin Fail`，改 VLAN policy 之後 domain profile 與 server profile 都要重新 deploy；VIC 1457 要接埠 1 與 3 | Intersight（雲端服務，FI 用 HTTPS 連得到才能 claim）；domain profile 與 server profile 的部署狀態（Not Deployed、OK、Failed、Inconsistent）；X9508 與 X210c、C220 M7；FI 的埠角色（Unconfigured、Server、Ethernet Uplink、FC Uplink）與伺服器的發現；沿用 ucs.js 的 FI 行為；`connect nxos` 的 `show interface brief`、`show pinning border-interfaces` |
| 4-14 維護時段：先備份，再升級 UCS（✅ 第 61 階段） | 要把 UCS 網域升級到新的韌體。上次升級時資料庫斷了十分鐘，這次要求不中斷，而且升級前要有備份 | 備份的種類（Full state 是災難復原用、All configuration 可以匯入，加上 Password Encryption Key）；Auto Install 的順序：subordinate FI 自己重開，primary 等使用者在 Pending Activities 確認；確認之前先看另一邊的路徑（vNIC 的 fabric failover、兩個 fabric 都有 vNIC）；主機韌體套件與維護政策（Immediate、User Ack、Timer Automatic、On Next Boot），伺服器的韌體一定要重開機才生效 | UCSM 的備份（匯出到 SCP / TFTP 伺服器，真的走網路）；Auto Install（FI 重開機期間那一個 fabric 不通、計時）；vNIC 的 fabric failover；維護政策與 Pending Activities；伺服器重開機期間沒有網路；UCSM 的故障碼（F0466 MAC pool is empty 等） |

### 依章節延遲載入（✅ 第 62 階段）

| 項目 | 做法 |
| --- | --- |
| 關卡清單 | 建置前產生 `src/levels/manifest.js`（`npm run levels:manifest`，`npm run build` 之前自動執行）：每一關的編號、章節、標題、副標題、標籤、目標數（選單估計的時間）、在哪一個檔案、可不可以拿來演練、知識庫的哪些觀念用到它，以及每個檔案屬於哪一章的分塊。選單、搜尋、學習路線、證照地圖、知識庫的「在這些關卡練習」、故障演練的清單都只看清單。寫成 JS 模組而不是 JSON：引擎測試在 Node 裡也會載入題庫與演練的模組，Node 載入 JSON 要另外加 import attributes |
| 載入 | 打開一關時才載入它所在的檔案（Vite 的動態 import，一章一個分塊；一個檔案有好幾章的關卡時，跟著關卡最多的那一章）；載入之後內容補進清單裡的同一個物件，選單按鈕與 `app.level` 拿著的參照照樣有效。超過 0.3 秒顯示「載入中」，失敗時（離線而且快取裡沒有）說明要重新整理（瀏覽器會記住載入失敗的模組）。畫面閒下來之後在背景一次一章把其他章節也載入，有一章失敗其他照樣載入 |
| 相容 | 引擎測試照樣用 `src/levels/index.js` 拿到全部的關卡（第 1 – 4 章最早的十二關搬到 `basics.js`，index.js 只負責接起來）；清單和關卡的資料對不上時，引擎測試會失敗並說要重新產生；瀏覽器用的 `catalog.js` 在 Node 裡照它的做法載入一次，補進來的內容要和 index.js 的是同一份 |
| 瀏覽器端測試 | 開始之前等背景載入完成（`app.ready`），所以既有的測試照樣可以直接打開任何一關 |

### 查證過的語法與輸出

實作時對照的原廠文件、Cisco Live 的投影片與實際輸出的紀錄（2026-12 查證）。

- **SD-Access**：instance-id 4097 是 INFRA_VN，使用者的 VN 從 4099 開始；VN 的名稱就是 VRF 的名稱；IP pool 各一個 L2 instance-id（從 8188 開始），VLAN 從 1021 開始；VXLAN 的 VNI 就是 instance-id，SGT 放在 VXLAN-GPO。Catalyst Center 推到 edge 的設定：`interface Vlan1026` 有 `mac-address 0000.0c9f.f341`、`vrf forwarding`、`lisp mobility <名稱>`；`router lisp` 底下 `locator-set`（`IPv4-interface Loopback0 priority 10 weight 10`）、`service ipv4` 的 `encapsulation vxlan`、`itr map-resolver`、`etr map-server <CP> key 7 …`、`use-petr <border>`、`instance-id 4099` → `dynamic-eid` → `database-mapping`、`service ipv4` → `eid-table vrf <VN>`、`map-cache 0.0.0.0/0 map-request`。CP 的 `site` 底下 `authentication-key` 與 `eid-record instance-id 4099 <網段> accept-more-specifics`。`show lisp site` 的表頭（Site Name / Last Register / Up / Who Last Registered / Inst ID / EID Prefix，沒註冊的是 `never no --`）、`show lisp instance-id 4099 ipv4 map-cache` 的 `send-map-request + Encapsulating to proxy ETR`、`complete`、Negative cache entry、`show lisp session` 的 `Sessions for VRF default, total: 2, established: 2`、`show device-tracking database` 的欄位、`show cts role-based counters` 的表頭都照實際的輸出
- **ACI**：F0467（`fltFvNwIssuesConfig-failed`，minor）的三種訊息原文：`Invalid VLAN Configuration, debug message: invalid-vlan: vlan-421 :Either the EpG is not associated with a domain or the domain does not have this vlan assigned to it;`、`Invalid Path Configuration, debug message: invalid-path:Either the EpG/L3Out is not associated with a domain or the domain does not have this interface assigned to it;`、`Encap Already Used in Another EPG, debug message: encap-already-in-use: Encap (vlan-420) is already in use by …`，在 EPG 底下顯示成 `Fault delegate: …`；VRF 預設 enforced；pcTag 16385 – 65535 是 VRF 內的；zoning rule 的優先權 `fully_qual(7)`、`any_any_filter(17)`（implarp）、`any_any_any(21)`（implicit deny,log）；fabric 的探索（LLDP → infra VLAN 3967 → DHCP 拿 TEP → 下載設定）、Fabric Membership 的狀態（Undiscovered、Discovering、Active…）；`acidiag fnvread`、`show vlan encap-id … extended`、`show endpoint` 的圖例與欄位、`show zoning-rule` 的欄位、`show isis dteps`、`moquery -c fvCEp`
- **Intersight 與 UCS**：FI 初始設定的提示（`Enter the management mode [ucsm/intersight]?`）、claim 用 Device ID 與 Claim Code、Domain Profile 的步驟（VLAN & VSAN Configuration → Ports Configuration → UCS Domain Configuration → Deploy）、Port Policy 的埠角色（Unconfigured、Server、Ethernet Uplink、FC Uplink）、VLAN 2 – 4093（3915 – 4042 等保留）、Server Profile 的 LAN Connectivity（vNIC 的 Switch ID、Ethernet Network Group 的 VLAN 與 Native VLAN、Failover）、Boot Order 的 SAN 開機（Interface Name 是 vHBA、Target WWPN、LUN）、部署狀態（Not Assigned、OK、In Progress、Failed、Inconsistent）；VLAN 不在上行時 Veth 是 `ENM Source Pin Fail`；C220 的 VIC 1457 要接埠 1 與 3；Auto Install 的順序（subordinate FI 先自動重開，primary 等 Pending Activities 的確認）、維護政策（Immediate、User Ack、Timer Automatic、On Next Boot）；備份的四種（Full state、All configuration、System configuration、Logical configuration）、匯入的 Merge / Replace 與 Preserve Identities、4.2(3d) 之後要 Password Encryption Key；UCSM 的故障碼 F0327、F0466
