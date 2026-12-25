# 設計紀錄

[← README](../README.md)　｜　做好的功能：[功能總表](status.md)　｜　還要做的：[PLAN.md](../PLAN.md)

做好的大型功能當初的設計，以及查證過的語法與輸出格式；之後改這些地方時先看這裡。每一項是哪個階段做的在 [history.md](history.md)。

## 1. 大型資料中心與 AI 資料中心的設計

當初第 4 章的資料中心停在「一對 Spine、幾台 Leaf、OSPF」。這一節把它往兩個方向延伸：**規模**（幾百台交換器的 Clos 架構怎麼設計、怎麼自動化、怎麼維護）與 **AI / GPU 叢集**（為了 RDMA 而生的無損乙太網路、rail 的接法、400G 的線、一櫃幾十 kW 的電）。這兩塊是現在資料中心網路變化最快、也最缺人的地方。

這裡設計的 18 關（21-1 – 21-9、22-1 – 22-9）、知識庫的十六篇文章與下面列的引擎功能都已經完成（第 27 到 37 階段）；21-10 的 ACI 是後來加的，設計見第 2 節。這一節留作設計的依據，以及查證過的語法與輸出格式的紀錄。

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
| 21-7 拿掉 peer-link 之後，伺服器只剩一條線 | 新的規範不用 vPC：機櫃交換器雙歸到兩台 Leaf，Port-channel 只綁得起一條（兩台各報自己的 LACP 身分，另一條 suspended） | ESI 多重歸屬：同一個 ethernet-segment 與 system-mac；DF 與 split horizon；和 vPC 的比較 | ESI 的 LACP 身分、DF 與 split horizon、`show nve ethernet-segment` |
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
| VXLAN（flood-and-learn） | VLAN ↔ VNI（`vn-segment`）、`interface nve1`（source-interface、member vni、靜態的 ingress replication）；路由算好之後替每個對端探一次 underlay（`d.rt.nve`），第二層的泛洪到了對應 VNI 的 VLAN 就接上 underlay 的那幾段、從對端的 VLAN 繼續；MAC 學在 `nve1(對端)`；MTU 檢查在 underlay 的每一段加 50；`show nve peers / vni / interface`、`show vxlan`；封包追蹤與封包檢視標出外層。沒有多點傳送的 underlay 與 vPC 的 anycast VTEP（EVPN、L3VNI 見下面兩列） |
| BGP EVPN 與 anycast gateway | `nv overlay evpn`、`address-family l2vpn evpn`（全域與 neighbor 底下）、`evpn` → `vni <N> l2` → rd / route-target、`host-reachability protocol bgp`、`ingress-replication protocol bgp`、`suppress-arp`、`fabric forwarding anycast-gateway-mac` 與 `fabric forwarding mode anycast-gateway`。BGP 的鄰居關係算好之後（`state.rt.bgpSess`），每台 VTEP 的每個 L2VNI 當成一個來源沿著 l2vpn evpn 的鄰居傳一次（AS path、peer-AS check、下一站、extended community、retain、route-target），記下每台收到的路徑與有沒有匯入（`d.rt.evpn`）；匯入的 Type-3 的下一站就是 VNI 的對端，Type-2 的內容用到時再從來源那台的 MAC 位址表與 ARP 表讀。BGP 本身多了兩件事：neighbor 底下只有 l2vpn evpn 就不交換 IPv4；往鄰居的路是 BGP 自己學到的（loopback 之間的 eBGP multihop）時，先交換一輪再重試。anycast gateway 的介面用共用的虛擬 MAC、不收從 NVE 進來的訊框。沒有 rewrite-evpn-rt-asn（L3VNI 與 Type-5 見下一列；ESI 多重歸屬見 [features.md](features.md) 的「EVPN 的 ESI 多重歸屬」） |
| 租戶的路由（VRF 與 L3VNI） | `vrf context` 的 `vni` / `rd` / `route-target … evpn`、L3VNI 的 VLAN 介面（`ip forward`）、`member vni … associate-vrf`、`router bgp` → `vrf` → `redistribute direct route-map`。每個有 L3VNI 的 VRF 也是 EVPN 的一個來源（帶 VRF 的 route-target、內容是 Type-5），和 L2VNI 走同一套傳遞；匯入它的 VRF 在路由都算好之後把網段放進自己的路由表（`route.vx3`：下一站的 VTEP、封裝用的 VNI、對面的 VRF）。轉送時像 MPLS VPN 那樣包一層外層封包（UDP 4789）走全域的路由表到那台 VTEP，再用對面的 VRF 繼續查。VNI 用發布者的，所以不同 VNI 的 VRF 之間（共用服務）也能匯入。主機路由：VRF 裡有 L2VNI 的網段（拉到好幾台 Leaf、anycast gateway），接在本地埠上的主機另外以 Type-2 的 MAC-IP 帶著 VRF 的 route-target 發布，別台的 VRF 放一筆 /32，直接送到主機所在的 VTEP；主機換機櫃，/32 跟著換。沒有同一台上的 VRF 互相匯入、import / export map |
| ECMP 的雜湊與 DLB | Nexus 照 `ip load-sharing address …` 指定的欄位與每台自己的 universal-id 算雜湊（預設連第四層的埠一起算；IOS 維持只看位址）；`show ip load-sharing`、`show routing hash`。RoCE 的每個 QP 有自己的 UDP 來源埠（照兩端的 QP 編號算，和 Linux 核心同一個算法），各自被雜湊；主機上 `NCCL_IB_QPS_PER_CONNECTION` 決定一條連線開幾個、`rdma res show qp` 看得到。`hardware profile dlb`（Nexus 9364C-GX，要重新開機）：flowlet 把流放到最不忙的出口，per-packet 平均分散但 RDMA 會亂序。訓練流量算進流量熱圖與介面的計數器。沒有模擬真正的雜湊演算法、flowlet 的時間、static-pinning（engine/ecmp.js、engine/nxecmp.js、engine/roce.js） |
| 每一路電的容量 | 機櫃自己的 A、B 兩路 PDU（三相 415 V，16 / 32 / 63 A）：負載超過額定斷路器就跳脫並記住，要人去復歸；跳了之後負載壓到另一路，可能連鎖。GPU 伺服器四個電源供應器（有電的要夠供應整台）、閒置 1.6 kW / 訓練中 5.2 kW；斷電過的設備電回來要重新開機，開機時只用閒置的電。機櫃立面圖顯示每一路的負載、跳脫與復歸，檢查「一路斷電時另一路要扛多少」；`ipmitool`。斷路器是超過就立刻跳，沒有模擬啟動突波；每一相各自算電流（見 features.md 的「三相 PDU 與八卡 GPU 節點」）（engine/power.js、engine/rack.js） |

### 查證過的語法與輸出

實作時對照過原廠文件或實際輸出的部分，之後改這些指令時先看這裡。實作的先後見 [history.md](history.md)。

- **ECMP 的雜湊與每條流的頻寬**（22-4、21-2）：21-2 的規模照畫得出來的做：六台 25G 的伺服器配兩條 25G 的上行就是 3:1，48 個埠接滿的算法放在觀察題。查證過的語法：NX-OS 10.5 的 Unicast Routing Configuration Guide —— `ip load-sharing address { destination port destination | source-destination [ port source-destination ] | source } [ universal-id ] [ rotate ] [ concatenation ]`、`show ip load-sharing`、`show routing hash <來源> <目的> [<來源埠> <目的埠>] [vrf]`（範例輸出只到 for route: 那一行，底下的路由是照 NX-OS 的 show ip route 格式補的）、`hardware profile dlb` 與底下的 `dlb-interface`、`mode flowlet | per-packet`、`flowlet-aging`、`dre-thresholds`、`mac-address`（CloudScale 的 9300-FX3 / GX / GX2 / H1 / H2R，要重新開機）。`show hardware profile dlb` 文件只說有哪四個欄位（Configured / Applied 的介面清單與模式），沒有範例輸出：畫面的排版是自己排的
- **400G 與電力的容量**（22-5、22-6）：NX-OS 的 `fec ?` 選項（auto、fc-fec、off、rs-cons16、rs-fec、rs-ieee）與 `show interface fec` 的欄位（Name / Ifindex / Admin-fec / Oper-fec / Status / Speed / Type）查過 Interfaces Configuration Guide 10.5 與社群的輸出；每一欄的寬度與 Oper-fec 的大小寫是照社群貼出來的輸出排的
- **不中斷的維護**（21-3）：NX-OS 10.5 的 System Management Configuration Guide（Graceful Insertion and Removal）—— `system mode maintenance [dont-generate-profile | timeout | shutdown | on-reload reset-reason]`、提示 `Do you want to continue (y/n)? [no]`、`Generating a snapshot before going into maintenance mode`、`Applying : …`、`Maintenance mode operation successful.`、`The after_maintenance snapshot will be generated in 120 seconds`、`show system mode` 的 `System Mode: Maintenance`、`(maint-mode)` 提示、「想讓維護模式跨過重開機要 copy running-config startup-config」、BGP 的 isolate 預設只收回學來的路由（自己的網段 MED 調到最大），`include-local` 才全部收回；`show snapshots` 的三欄與 `compare … summary` 的 basic summary / interfaces 兩段照文件的範例。文件範例裡省略的列（ipv4 paths）與 system-internal-snapshot 這個說明文字是照記憶補的，沒有逐字查到
- **儲存網路**（22-7）：Linux 指令的輸出照實際的格式：`mount` 的選項串（vers=4.2、rsize / wsize 1048576、clientaddr=、addr=）、`df -h` 的欄位、`showmount -e` 的 Export list、`mount.nfs` 的錯誤訊息（access denied by server while mounting、Connection refused、No route to host、is busy or already mounted）、`dd` 結尾的統計行。這些是照記憶寫的，沒有另外找文件逐字核對
- **範本與 NX-OS 的自動化**（21-6）：Ansible 的輸出照實際的格式（PLAY / TASK 的標題、`FAILED - RETRYING: [主機]: 名稱 (n retries left).`、`fatal: … UNREACHABLE!`、PLAY RECAP 的欄位），Jinja 的錯誤訊息（`Unexpected end of template. Jinja was looking for the following tags: 'endfor'.`、`Encountered unknown tag`、`'x' is undefined`、`can only concatenate str (not "int") to str`）是照記憶寫的，沒有另外找文件逐字核對；until 一直不成立時的訊息（Retries exhausted…）與「network os … is not supported by <模組>」是這個模擬自己的寫法
- **VXLAN**（21-4）：NX-OS 的 VXLAN Configuration Guide（10.5 與 7.x 的 Configuring VXLAN）—— `feature nv overlay`、`feature vn-segment-vlan-based`、`vlan` 底下的 `vn-segment`、`interface nve1` 的 `source-interface loopback`、`member vni`、`ingress-replication protocol static`、`peer-ip`，提示字元 `config-if-nve` / `config-if-nve-vni`；`show nve peers` 的欄位（Interface / Peer-IP / State / LearnType / Uptime / Router-Mac）、`show nve vni` 的 Codes 與欄位、`show nve vni ingress-replication`、`show nve interface nve1 detail` 的第一行、MAC 位址表的 `nve1(位址)`、UDP 4789、外層 50 位元組。`config-if-nve-vni-ingr-rep` 這個提示字元、`show vxlan` 的兩欄與 `show interface nve1` 是照記憶寫的；flood-and-learn 時 `show nve peers` 是不是設定完就列出對端（這裡是 underlay 到得了就列）沒有查到明確的說法
- **EVPN**（21-5）：NX-OS 的 VXLAN Configuration Guide 10.5(x) 的 Configuring VXLAN BGP EVPN —— `nv overlay evpn`、`host-reachability protocol bgp`、`ingress-replication protocol bgp`、`suppress-arp`（CloudScale 的機種不必另外切 TCAM）、`evpn` / `vni <N> l2` / `rd auto` / `route-target both {auto | rt}`（rd auto 與 route-target auto 沒有另外指定時自動帶上；auto 只適用 iBGP，eBGP 要手動指定）、RD 的 auto 是 Router ID:(VLAN + 32767)、RT 的 auto 是 AS:VNI、`fabric forwarding anycast-gateway-mac` 與 `fabric forwarding mode anycast-gateway`（每台 VTEP 要用同一個虛擬 MAC）、eBGP 的範例（Spine 的 `retain route-target all`、`set ip next-hop unchanged` 的 route-map、`send-community extended`、`disable-peer-as-check`、`allowas-in`、loopback 之間的 `ebgp-multihop 3`）、`show bgp l2vpn evpn summary` 的第一行、`show l2route evpn mac all` 與 `mac-ip all` 的欄位、`show nve peers` 的 CP、`show nve vni` 的 CP 與 SA、`show ip arp suppression-cache detail` 的欄位。照記憶寫的：路由鍵值的寫法（`[2]:[0]:[0]:[48]:[MAC]:[0]:[0.0.0.0]/216`、`[3]:[0]:[32]:[VTEP]/88`，文件的範例是舊的格式）、`show bgp l2vpn evpn` 的表頭與 `(L2VNI n)`、`show nve vni ingress-replication` 的 Source 欄（BGP-IMET）、提示字元 `config-evpn` / `config-evpn-evi`。`rewrite-evpn-rt-asn` 在 10.5 的那一頁只有連結、沒有說明，所以沒有做（打了會說明改用手動的 route-target）；`feature fabric forwarding` 文件沒有列，這裡可以打但不要求；一般的（非 anycast）VLAN 介面的 MAC 會不會當成 Type-2 發布沒有查到明確的說法，這裡會發布（不然往閘道的訊框在別台是不認識的目的地）
- **多租戶（VRF、L3VNI、symmetric IRB、Type-5）**（22-8）：同一份 10.5(x) 的 Configure VXLAN BGP EVPN —— `vrf context` 底下的 `vni <n>`、`rd auto`、`address-family ipv4 unicast`、`route-target both {auto | rt}` 與 `route-target both {auto | rt} evpn`（auto 只適用 iBGP；eBGP 與 VNI 不一樣的 VRF 之間要手動指定）、L3VNI 用的 VLAN（`vn-segment`）與 VLAN 介面（`vrf member`、`ip forward`、`no ip redirects`）、`member vni <n> associate-vrf`、新的寫法 `vni <n> l3`（10.2(3)F 之後，不需要 VLAN 與 VLAN 介面）、leaf 範例的 `router bgp` → `vrf` → `address-family ipv4 unicast` → `redistribute direct route-map HOST-SVI`、`advertise l2vpn evpn`；`show nve vni` 的 `L3 [vrf]` 那一列、`show ip route` 的 `segid: … tunnelid: … encap: VXLAN` 與 `(Asymmetric)`；downstream VNI（9.3(5) 之後，9300-FX 支援；靠手動的 route-target 匯入，只有 auto 不會產生）與共用服務 VRF 的例子（`route-target both 99:99 evpn`）。照記憶寫的：`route-target import <rt> evpn` 這種單方向的寫法（文件的範例都是 both）、Type-5 的鍵值 `[5]:[0]:[0]:[24]:[網段]/224` 與 `(L3VNI n)`（文件沒有 Type-5 的輸出範例）、`show nve vrf` 的欄位、提示字元 `config-vrf-af-ipv4` / `config-router-vrf` / `config-router-vrf-af`、IP-VRF 的 RD auto 是 Router ID:VRF 編號。Cisco 的範例用 `match tag` 的 route-map 挑要發布的直連網段，這裡的 route-map 沒有 tag：不帶 match（或用 prefix-list）的 route-map 才會放行

## 2. SD-Access、ACI、Intersight 與延遲載入的設計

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

## 3. DCCOR 缺口與總驗收的設計

第 70 階段做的七關：DCCOR 沒有對應關卡的六條（3.3、4.1.b、4.1.c、4.1.e、5.2、5.3）各自有會壞、會修好的網路；第 20 章的三關只用既有的功能，把前面各章學到的放在同一張拓撲。

### 關卡

| 關卡 | 情境 | 學到什麼 | 引擎功能 |
| --- | --- | --- | --- |
| 21-11 每天凌晨兩點的備份 | Leaf 換了主機板要還原設定時，才發現備份伺服器上根本沒有檔案：排程有設，沒有人看過它有沒有成功；BGP 的檢查腳本在一台上會當掉 | 排程不互動（要寫 vrf）、bootflash 滿了、失敗要有地方看；`clid()` 只有一筆時是 dict | nxsched.js、nxshell.js、nxjson.js、python.js |
| 4-15 儲存交換器也要升級 | 安全公告要求兩台 MDS 升級，儲存網路不能停，變更單只寫了「install all」三個字 | 升級路徑、`show install all impact`、不相容的功能、一次做一個 fabric | mdsfw.js |
| 4-16 誰可以接上儲存網路 | 稽核發現報廢的主機還登入著、實驗室的交換器自己加入了正式的 fabric | port security、fabric binding 與 zoning 各管哪一段；auto-learn 會學到不該在的；角色的規則 | fcsec.js |
| 4-17 不要再共用 admin | 五個人共用 admin，有人改到別人的服務設定檔，紀錄上只看得到「admin」；改成用各自的 AD 帳號登入 | 群組對應到角色、locale 限制組織、沒有對應到的人不准登入、console 留在 Local | ucsaaa.js、ldap.js |
| 20-3、20-4、20-5 | 園區網路、資安、資料中心各一次上線前的總驗收 | 工單互相獨立，另外有一個「不能違反 / 不能弄壞」的目標 | — |

### 總驗收關卡的原則

1. **每一張工單各自獨立**：單獨修好一張只有它自己過，少修一張只有它不過（寫關卡時逐一試過）；會互相遮住的（例如 MTU 擋住別張的 TCP）就換一種測法。
2. **限制也要驗**：最後一個目標檢查「不能這樣修」與「原本正常的不能弄壞」，不是只看會不會通。

### 查證過的語法與輸出

- **NX-OS 的 scheduler、Bash、guest shell、Python**：Nexus 9000 NX-OS 10.x 的 System Management 與 Programmability Guide。工作裡會停下來問問題的指令不會執行；工作定義好之後不能改內容；`clid()` 的值多半是字串，只有一筆時 ROW_x 是 dict。
- **MDS 的 ISSU**：MDS 9000 的 Software Upgrade and Downgrade Guide 9.x。單一 supervisor 的機型控制平面重新啟動大約 80 秒，資料照樣轉送；到 9.4(1a) 可以從 9.4(1)、9.3(x)、9.2(x)、8.5(1)、8.4(2c) – 8.4(2f) 直接升，更舊的先到 8.4(2c) – 8.4(2f)。
- **port security 與 fabric binding**：MDS 9000 的 Security Configuration Guide 9.x。activate 會打開 auto-learn，把現在登入中的全部學進去；fabric binding 要每一台自己設，不會自動學。
- **UCS Manager 的使用者**：UCS Manager 的 Administration Management Guide 4.2。locale 不能配給有 admin、aaa、operations 角色的人；Role Policy for Remote Users 決定沒有對應到角色的人拿 read-only 還是不准登入。
