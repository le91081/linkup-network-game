# 實作紀錄

[← README](../README.md)　｜　做好的功能：[功能總表](status.md)　｜　還要做的：[PLAN.md](../PLAN.md)


每個階段做了什麼、為了什麼做的。當初依「對真實度的幫助」與「相依關係」排列，前面的做完後面才做得起來。「關卡」欄是那個階段新增的關卡；「功能總表第 N 節」指 [status.md](status.md) 的各節，「設計紀錄」是 [design.md](design.md)。

第 1 – 63 階段做完了。第 64 階段還在做：表格那一列是之前做好的部分，主機終端機的 `lsof` 與 `nmap` 做好的寫在表格下面，還沒做的在 [PLAN.md](../PLAN.md)。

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
| 13 | 拆開 `sim.js`；路由重分配（靜態、直連、BGP ↔ OSPF）與政策路由 | 13-5、13-6 | 功能總表第 3 節最後幾個常見的企業路由功能 |
| 14 | OSPF 的 stub / totally stubby / NSSA；iBGP（`update-source`、`next-hop-self`、route reflector、多跳 eBGP、community）；VRF 裡跑 OSPF 與 VRF 之間的路由洩漏 | 13-7 – 13-10 | 接著第 13 階段與 VRF-Lite，補完企業與 ISP 邊界最常見的路由設計 |
| 15 | 第二層安全：靜態 MAC、MAC flooding（CAM 表滿了變成泛洪）、雙重標籤、Storm Control、Private VLAN、RA Guard | 6-10 – 6-12、9-6、10-9 | 引擎已經有 MAC 表與 Native VLAN，攻擊情境可以真的跑出來；補 Security+ |
| 16 | GRE 與 recursive routing、GRE over IPsec、IOS VTI、DMVPN（phase 2 / 3）、NAT-T；命名 ACL 的序號照 IOS 保留、ACL 可以寫 esp / gre。IKEv2 的憑證驗證移到第 19 階段 | 7-7 – 7-11 | 功能總表第 6 節最大的缺口，也是 CCNA 5.5 / Network+ 的常考題 |
| 17 | AAAA 與雙協定（RFC 6724、Happy Eyeballs）、IPv6 經過 IPv4 的 Tunnel（GRE、6in4）與 IPv6 over VPN。DHCPv6 Prefix Delegation、FortiGate 的 IPv6 政策、NAT64 / DNS64 要先有 IPv6 的網際網路與防火牆，移到第 22 階段 | 9-7、9-8 | 功能總表第 8 節剩下的項目 |
| 18 | BFD（OSPF、BGP）與 OSPF fast hello；GLBP；HSRP / VRRP 改用各自正確的虛擬 MAC。FortiGate HA、堆疊 / vPC、電力備援要先有兩台設備合成一台的模型，移到第 22 階段 | 8-8、8-9 | 功能總表第 9 節剩下的項目 |
| 19 | 維運與語音補充：NetFlow 與 QoS 的 police、OSPF / DHCP / crypto 的 `debug`、NTP + Syslog 對時與 `service timestamps`、PoE 預算與 Cisco AP 的 CDP / LLDP 電力協商、IKEv2 的憑證驗證（PKI、時鐘不對讓憑證「尚未生效」）、802.1X 的 EAP-TLS（伺服器憑證、電腦憑證、用戶端的時鐘）、看不到接線的關卡模式與用 CDP / LLDP 畫拓撲、雙 WAN 的 QoS 與排程事件 → 第 11、12 章補充關卡 | 11-7、11-8、12-3、7-12、6-13、11-9、12-4 | 讓故障排除的工具與劇本更完整 |
| 20 | 無線補充：頻道寬度與 DFS、6 GHz、控制器 N+1、FlexConnect 分公司、訪客入口 (Captive Portal) | 5-4、5-5、14-4、14-5、5-6 | 功能總表第 7 節剩下的項目 |
| 21 | 自動化與雲端補充：負載平衡器、VPC peering 與 Transit Gateway、NETCONF、Terraform、Catalyst Center 範本、用 Git 管理設定 | 16-3、16-4、15-4、16-5、15-5、15-6 | 功能總表第 12 節的延伸 |
| 22 | FortiGate HA、堆疊 / vPC、電力備援；IPv6 的網際網路與 DHCPv6-PD、FortiGate 的 IPv6 政策、NAT64 / DNS64；實體層與其他：收發器不相容、breakout、Console 與帶外管理（Console 線）、STP 進階（MST、BPDU Filter 與 Loop Guard）、VTP、EIGRP / RIP、多播（IGMP snooping 與 querier、PIM）、TACACS+ 與權限等級、ZBF、NGFW（網頁過濾與 SSL 檢查、應用程式控管與 IPS、DNS 過濾與防毒）、SD-WAN、MPLS L3VPN 觀念、NAT 位址池與 hairpin、其他設備與廠牌（負載平衡器、光纖數據機、UPS、配線架、Juniper、MikroTik、Aruba） | 8-10、8-13、4-9、4-6、9-9、9-10、9-11、4-5、4-7、11-11、8-11、8-12、10-10、13-11、13-12、10-12、13-13、11-10、6-14、6-15、6-16、6-17、7-13、7-14、3-4、3-5、4-8、1-5、4-10、10-14、10-13、2-6、10-15 | 剩下的引擎項目 |
| 23 | 介面與體驗（功能總表第 15 節：鍵盤操作、標註、音效、離線使用）；工程品質（功能總表第 16 節：存檔格式遷移、大型拓撲效能（377 台：DHCP 每次重算約 85 ms、3D 場景每一幀約 24 ms、2D 拓撲圖約 80 ms）、ESLint） | — | 引擎穩定之後再整理介面與工程 |
| 24 | 補完各節最後幾個部分完成的項目：NIC teaming、vMotion、Wi-Fi mesh、Nexus 的 mgmt0 與 vrf management、Linux 的 nmcli、ACME 自動續約與憑證撤銷、UDLD、STP 穿過非網管交換器、Metro Ethernet 的 E-Line 與 E-LAN / L2PT、業者的 MPLS 骨幹：VRF、route-target、VPNv4、LDP、SSL-VPN 的全通道；機櫃立面圖與樓層平面圖（訊號熱圖） | 17-4、17-6、17-5、5-7、11-15、11-16、11-17、8-14、8-15、7-16、7-17、7-18、7-19 | 狀態表裡的 🟡 只剩功能總表第 16 節的三項 |
| 25 | 學習體驗：關卡選單重做（章節導覽、搜尋、學習路線）、觀察題與第 18 章封包實驗室（封裝、MAC 學習、廣播網域、TCP、NAT）、DNS 轉送器、SYN flood 與 FortiGate 的 DoS 政策、2D 拓撲圖的設備符號 / VLAN 配色 / 封包動畫、3D 的埠名標示與協定標籤、收合學習筆記；知識庫補 12 則、題庫補 21 題（含 CCNA 5.2） | 3-7、6-21 | 關卡多到找不到下一步；基礎觀念原本只有文字，沒有動手觀察的關卡 |
| 26 | 進階內容：第 19 章進階實作（6 關）與第 20 章專家情境（2 關，多張工單）；知識庫 141 → 154 則，66 則加上「深入了解」與小節目錄；證照地圖加上 CCNP ENCOR / ENARSI 與 CCIE EI。引擎補上：Null0 丟棄路由（靜態、EIGRP 彙總、OSPF area range）、EIGRP 的 traffic share 與依比例分流、路由標籤與 redistribute … route-map、distance（OSPF / EIGRP）、OSPF 的 distribute-list … in、default-information originate 的 always / metric / metric-type、VPNv4 的 route reflector、同一台 PE 上 VRF 之間的 RT 匯入、track 可以追蹤交換器的埠；主機的終端機全部改成 Linux（iproute2、dig、ss…） | — | 想練 CCNP / CCIE 等級的題目；知識庫原本每則只有簡短說明 |
| 27 | 第 19 章補上 SPAN / RSPAN、CoPP、EEM 三關與引擎；第 21 章大型資料中心、第 22 章 AI 資料中心各一關（設計與後續的關卡見設計紀錄功能總表第 1 節）；知識庫新增「資料中心與 AI 網路」十六篇（154 → 170 則）。引擎補上：RSPAN、control-plane 的限速與 CPU 模型、EEM applet、BGP 多路徑、L3 交換器與 Nexus 的 BGP（NX-OS 的巢狀語法）、GPU 伺服器（多張後端網路卡、送 LLDP） | — | 想練大型機房與 GPU 叢集；CCNP / CCIE 還缺的三個條目 |
| 28 | 第 22 章補上兩關：22-2 一台 GPU 伺服器，四張網路；22-3 訓練一跑就掉速。引擎補上無損乙太網路（engine/roce.js：訓練流量的 max-min 分配、分類 → no-drop → PFC → ECN 的逐跳檢查、PFC 連帶暫停、PFC storm 與 watchdog、依時間累加的計數器）、NX-OS 的三種 QoS 政策與 system qos（engine/nxqos.js，CLI 與圖形介面同一份設定）、伺服器的 RDMA 網路卡與工具（mlnx_qos、cma_roce_tos、rdma、ib_write_bw）、`rdma` 任務目標（含 PFC storm 的故障演練）；GPU 伺服器多了兩個儲存的埠；NX-OS 的 `interface ethernet 1/1-3` 與 `spanning-tree port type edge` | 22-2、22-3、1-3 | 設計紀錄功能總表第 1 節實作順序的第 3、4 步 |
| 29 | 第 22 章補上 22-4 八條大象流，擠在兩條線上。引擎：ECMP 的雜湊改成 Nexus 每台各算各的、連第四層的埠一起算（engine/ecmp.js，`ip load-sharing`、`show ip load-sharing`、`show routing hash`）；RoCE 的每個 QP 各有 UDP 來源埠、各自雜湊（`NCCL_IB_QPS_PER_CONNECTION`、`rdma res show qp`）；動態負載平衡（`hardware profile dlb`，新機型 Nexus 9364C-GX，要重新開機才生效）；訓練流量算進流量熱圖與介面計數器，熱圖的數字自動錯開；多張網路卡的主機綁定出口、`ip route` 列出靜態路由。第 21 章補上 21-2 機櫃塞滿之後：背景流量標出「經過塞滿的線路」，兩台交換器之間多條線各自的 BGP 鄰居關係都算一條路（原本只留一個） | 22-4、21-2 | 補強資料中心與 AI 網路的負載分擔 |
| 30 | 第 22 章補上 22-6 一櫃四十千瓦。引擎：機櫃的 PDU 與斷路器（跳脫、復歸、連鎖）、GPU 伺服器的四個電源供應器與閒置 / 滿載的耗電、斷電過的設備電回來要重新開機；機櫃立面圖顯示每一路 PDU 的負載與「一路斷電時另一路要扛多少」；`ipmitool` | 22-6 | 補強資料中心的電力與容量規劃 |
| 31 | 第 22 章補上 22-5 400G 的線，三公尺就到頂。引擎：QSFP-DD 的埠與 Nexus 9332D-GX2B、線材的距離上限照速率（DAC / AEC / AOC）、400G 的光模組與 MPO 極性、FEC（兩端要一致）、400G 拆成 4 × 100G、有 CRC 的線路拖慢 RDMA；線材選單可以換線材與極性；`fec`、`show interface fec`、`ethtool --show-fec` | 22-5 | 補強資料中心的實體層 |
| 32 | 第 21 章補上 21-3 維護一台 Spine，一條連線都不能斷。引擎：BGP 的 isolate、NX-OS 的維護模式（system mode maintenance、show system mode、show maintenance profile、快照與 show snapshots compare）、背景流量有沒有被切斷的偵測、reload 時提醒還有流量經過。順手修的：關卡自己存過檔的設備，前任管理員留下的預設設定也算在存檔裡（一開場 reload 不再問要不要存檔）；Spine 把 Leaf 送回來的路當成迴圈丟掉是正常的，show ip bgp summary 不再提 | 21-3 | 維運：有備援不代表可以隨時拔 |
| 33 | 第 22 章補上 22-7 檢查點一寫，訓練就停住。引擎：儲存節點的型號、NFS 掛載、checkpoint 的寫入流量與寫一次要多久；主機終端機的 mount / umount / df / showmount / nfsstat / dd；「儲存」分頁（節點看掛載與寫入速率，儲存節點看每個資料埠有誰在寫）。順手修的：GPU 伺服器的前端埠照規格是 25G（原本當成 10G）；Nexus 進來的埠收得下、出去的埠 MTU 太小時，訊息與 giants 計數指到出去的那個埠 | 22-7 | 補齊 AI 資料中心的第三張網路 |
| 34 | 第 21 章補上 21-6 一次上線八台 Leaf。引擎：Jinja2 範本與階層式設定的比對（engine/jinja.js）、cisco.nxos 的 nxos_config / nxos_command / nxos_facts、變數檔、until / retries / delay、--diff、控制主機上多個檔案與第二個 playbook、執行紀錄。順手修的：Nexus 的 running-config 用 `ip address <位址>/<長度>`（原本印成遮罩）；`save_when: modified` 在設定沒變但還沒存檔時也會存；Ansible 一邊下指令一邊產生新介面（interface Vlan10）時不再當掉 | 21-6 | 補齊大型資料中心的「怎麼管幾百台」 |
| 35 | 第 21 章補上 21-4 兩個機櫃要同一個網段。引擎：VXLAN 的 VTEP、VNI、靜態的 ingress replication（engine/vxlan.js），第二層的泛洪跨過 NVE，MTU 檢查加上外層的 50 位元組；NX-OS 的 nve 指令與 show nve；封包追蹤與封包檢視標出外層 | 21-4 | overlay 的第一步：之後的 EVPN 與多租戶都建在它上面 |
| 36 | 第 21 章補上 21-5 閘道跟著虛擬機走。引擎：BGP EVPN 的第二層部分（engine/evpn.js：Type-2 / Type-3 沿著 l2vpn evpn 的鄰居傳、route-target 匯入、對端自動產生、沒進來的原因）、BGP 的鄰居可以建在 BGP 學到的路上（loopback 之間的 eBGP multihop）、只有 l2vpn evpn 的鄰居不交換 IPv4、anycast gateway、ARP suppression；NX-OS 的 EVPN 指令與 show bgp l2vpn evpn / show l2route | 21-5 | VXLAN 的控制層：之後的多租戶（L3VNI、symmetric IRB）建在它上面 |
| 37 | 第 22 章補上 22-8 兩個團隊共用一個叢集。引擎：租戶的 VRF 與 L3VNI（Type-5、route-target 匯入、symmetric IRB 的封裝轉送、downstream VNI）、VRF 裡沒有路的原因；NX-OS 的 vrf context / nve / router bgp vrf 指令與 show nve vrf；封包檢視的外層 | 22-8 | 設計紀錄功能總表第 1 節規劃的關卡全部做完 |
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
| 64 | 模擬更接近真的設備（沒有新關卡，每一項都有單元測試）：主機的 ping 一直送到 Ctrl+C、`snmpget` / `snmpwalk` / `snmpset`、SFTP；SLAAC 的穩定隱私識別碼與暫時位址；NTP 的多台伺服器、金鑰驗證與時鐘漂移；PoE 的 802.3bt、UPOE 的模式與降級供電；`line con 0` 的登入與逾時、BREAK 進 ROMMON 的密碼復原；時間型 ACL 的 `absolute`，圖形介面可以編輯 established、reflect / evaluate 與 time-range；FortiGate 介面的 MTU 與 tcp-mss、政策的 tcp-mss、政策路由；封包擷取看得到背景的控制訊框（依時間排序、匯出成真的位元組）；FHRP 的驗證與計時器；MAC 位址表真的決定訊框送到哪裡（靜態項目指錯埠、冒用 MAC、MAC flapping）；傳統的 PVST+（listening / learning、max age、根橋的計時器、UplinkFast、BackboneFast、依模式的 BPDU）；IPv6 的鄰居快取（NS / NA、REACHABLE / STALE / DELAY）與擷取得到 IPv6 的封包（含定期的 RA）；ICMPv6 的 Destination Unreachable 與 IOS / FortiGate 的 IPv6 ping、traceroute；IPv4 的 Destination Unreachable 也是真的封包；IPv6 的 Packet Too Big、來源分段與路徑 MTU；traceroute 是真的探測封包（Time Exceeded、Port Unreachable，UDP / ICMP / TCP 三種探測，路由迴圈時 TTL 真的減到 0），`dig` 打到沒開的埠是 connection refused；ACL 的埠條件（`eq` 好幾個埠 / `neq` / `gt` / `lt` / `range`）與 `show access-lists <名稱>`、`clear access-list counters`，IPv6 ACL 的 ICMP 類型，IPv6 的 traceroute 也有業者骨幹那幾站；主機終端機的指令照 Ubuntu 24.04 的原始碼（`ip`、`grep`、`type`、`uname` / `id`、`hostname` / `getent`、`tcpdump`、`ss`、`ps` / `uptime` / `free` / `w` / `who`、`lsb_release` / `hostnamectl`、`journalctl`），主機的防火牆（核心的 netfilter：封包真的經過 iptables 的鏈；`iptables` / `ip6tables` / `iptables-save` / `iptables-restore`、`nft`、`ufw` 改的是同一份規則，`dmesg` 看得到 LOG），curl / wget 的 HTTP 要求與回應是真的封包 | — | 很多行為原本是「一次算好、馬上完成」，和真的設備上看到的過程、訊息、封包對不起來；使用者要求能做的都盡量做到最真實 |

## 文件整理（2026-12-18）

- PLAN.md 只留還沒做的事；做好的功能搬到 [status.md](status.md)（功能總表）、階段紀錄與第 64 階段做好的步驟搬到這裡、設計搬到 [design.md](design.md)、每一關的清單與證照表搬到 [levels.md](levels.md)。
- README 與 docs/ 每一篇對照現在的程式：數字（知識庫 210 則、深入了解 83 則、故障演練 23 種、瀏覽器端測試 990 個、貼回設定驗證 490 台 Cisco 與 32 台 FortiGate、兩百八十多個 `show` 指令、每關的提示與學習卡）、設備型錄與伺服器角色、線材與收發器、快捷鍵；[limits.md](limits.md) 裡寫成「沒有」但已經做了的（萬用字元、`$((…))`、會讀的環境變數、`ls` 的 TZ、`less`、系統檔、`type` / `which`、`df`、IPv6 的 `ssh-copy-id` / `iperf3`、wget、nmap 的真封包、TIME-WAIT、ICMP 的 code、PMTUD、FortiGate 的政策路由與 HA、PDU、EIGRP 的 route-map）；[cli.md](cli.md) 的 MPLS 骨幹、FortiGate 的 HA / SD-WAN / LDAP / 安全設定檔，放錯標題底下的段落搬回去。只改文件，遊戲的行為不動。
- 對照時查到、你決定先改的四項（2026-12-19）：證照地圖上 DCCOR 的說明照現在的關卡改寫（UCS、Intersight、Fibre Channel、ACI、Nexus Dashboard 都有關卡了，只列還沒有關卡的六條）；主機打 `netstat` 改成提示 `ss`；照 NetworkManager 的原始碼（`ipv6.method auto` 只在 RA 帶 M 或 O 旗標時才啟動 DHCPv6），收不到 RA 的主機不再自己試 DHCPv6、只剩 link-local，第 9 章「位址從哪裡來？」的說明、學習卡、提示與失敗原因跟著改；三個檔案過時的註解。

## 主機的 DHCP 用戶端改成 dhcpcd（2026-12-19）

照 Ubuntu 24.04：Desktop 的套件清單沒有 isc-dhcp-client（在 universe，ISC 2022 年停止維護），預設裝的是 dhcpcd-base 10.0.6。照你的決定（「照 Ubuntu 24.04」那一個選項）改成：

- (h1) `dhclient` 沒有裝：照 command-not-found 建議 `sudo apt install isc-dhcp-client`（`sudo dhclient` 是 `sudo: dhclient: command not found`），說明改用 `sudo dhcpcd -n eth0` 或 `nmcli connection up`；`ipconfig /renew` 的提示、`help`、`type` / `which`、知識庫與路由器 `debug ip dhcp server packet` 的說明都改成 dhcpcd
- (h2) 選項與控制（ui/term-dhcpcd.js）：if-options.c 的短選項與長選項，getopt_long 的錯誤訊息照 glibc（只寫開頭的長選項、ambiguous）、usage 與 `--version` 照原始碼；pidfile（`/run/dhcpcd/eth0.pid`、`-4` 是 `eth0-4.pid`、manager 是 `/run/dhcpcd/pid`）與控制 socket：已經在跑時 `sending commands to dhcpcd process`，`-n` / `-N` / `-k` / `-x` 送 HUP / USR1 / ALRM / TERM（`sending signal … to pid …`、`waiting for pid … to exit`），沒有 root 是 `kill: Operation not permitted`，沒在跑是 `dhcpcd is not running`；沒有 root 啟動時 mkdir / pidfile_lock 的錯誤；`-P` 印 pidfile 的位置；`-U` 照 script.c 的 script_dump 印租約的變數（照選項的編號，沒有選項 28 時自己算 broadcast_address）
- (h3) 要位址的過程照模擬時間一行一行印，訊息也寫進 journal（`journalctl -t dhcpcd`，背景的 dhcpcd 之後才寫的到了那一刻才看得到）：DUID-LLT、IAID；DHCP 的 0 – 1 秒延遲、`offered … from …`、ARP 探測（網卡上已經有那個位址時照 dhcp_arp_address 不探測）、`leased … for … seconds`、路由；DHCP 沒有回應 5 秒之後 IPv4LL；RS 每 4 秒一次、四次之後 `no IPv6 Routers available`；RA、SLAAC 的位址與路由，M / O 旗標的 DHCPv6（ADV、REPLY6、renew / rebind / expire、refresh）；拿到第一個能用的位址就回到提示字元（WAITIP，`--waitip=4/6`），`-t` 秒數到了 `timed out`；沒接線 `waiting for carrier`；Ctrl+C 時 dhcpcd 接住 SIGINT，停掉網卡才結束（`$?` 是 1）；`-k` 只歸還指定的網卡（engine 的 dhcpRelease 多一個參數）
- (h4) 單元測試、瀏覽器端測試；features.md、status.md、cli.md 與 limits.md（和 NetworkManager 共用同一份租約、沒有模擬的部分）
- 做的時候順手修正：nmap `-O` 的單元測試大約 5% 的時候失敗（ISN 是亂數，有時只符合 Linux 5.0 - 5.5、兩個都符合、或五次都沒有完全符合，真的 nmap 也會這樣），這一段測試改用固定的亂數種子，每次跑的結果都一樣；遊戲的行為沒變
- 做的時候查到、寫進 PLAN 等你決定的三項：歸還之後 NetworkManager 不會再要位址（`nmcli connection up`、重新接線、重新開機都一樣）；dhcpcd 第二次執行先試存起來的舊租約；完整的瀏覽器端測試裡自由模式的那一個有一次重跑才過（關卡名稱沒存到）
- 之後修正（2026-12-19，你同意的）：dhcpcd 的瀏覽器端測試偶爾失敗，因為它沒有暫停模擬，真的時間跑得慢的機器上，檢查「還沒拿到租約」之前位址已經拿到了；改成打 `sudo dhcpcd eth0` 之前先暫停、之後全部用 tick 推時間，只改測試

## 第 64 階段：主機的 lsof 與 nmap（還在做）

做好的步驟寫在這裡（編號和 PLAN 一樣）；還沒做的 (f4b) – (g) 與收尾在 [PLAN.md](../PLAN.md)。每一步都有單元測試；瀏覽器端測試、[features.md](features.md) 與 [limits.md](limits.md) 的說明留到收尾一起補。

### `lsof`（2026-12-16）

照 Ubuntu 24.04 的 lsof 4.95.0-1build3；程式、socket 與檔案用 ps / ss 已經有的那一份。

- `lsof`、`-i`（`:埠`、`tcp`、`@位址`、`-sTCP:LISTEN`）、`-p` / `-u` / `-c` / `-t` / `-n` / `-P` / `-a`、`+D` 與檔名、`-F`；一般帳號只看得到自己的程式（其他的是 Permission denied）
- 每個程式開著的檔案：cwd、txt、照 /proc/PID/maps 順序的函式庫、fd、socket，fd 號碼與 ss 對得起來；bash 補上 `$$`、`$PPID`

### `nmap`

照 Ubuntu 24.04 的 nmap 7.94（7.94+git20230807）的原始碼與 nmap-services。

- 主機探索與連接埠掃描（2026-12-16）：選項（照 parse_options 全部的長短選項與錯誤訊息）、掃描引擎（ultra_scan 的壅塞視窗、往返時間、重送、送出延遲）、ARP / ICMP / TCP / connect 的主機探索、`-sS` / `-sT` / `-sA` / `-sU`、`--reason`、`--open`、`-v` 的進度；探測是真的封包（tcpdump 抓得到、ufw / iptables 的 DROP 是 filtered、REJECT 照原因；擷取裡的長度、選項、視窗和真的一樣）；引擎的板凳與重送堆疊照 processData；單元測試
- (a) `--packet-trace`（SENT / RCVD / CONN、ARP、DNS 的 NSOCK）：反查改成照 /etc/resolv.conf 直接問上游、/etc/hosts 先進快取，加上 `--dns-servers`
- (b) `-oN` / `-oG` / `-oX` / `-oS` / `-oA`、`--append-output`、`-` 寫到螢幕：照 output.cc 的 log_write 分流、xml.cc 寫 XML，hosthint、fatal 的 runstats、`--stylesheet` / `--webxml` / `--no-stylesheet`；-d 加上 Final times for host、逾時的主機先印標頭
- (c) `-sV`：
  - (c1) TCP 的服務偵測：照 service_scan.cc 的探測順序、強度與等待時間；nmap-service-probes 的規則用自己照 PCRE2 10.42 寫的比對，連 match limit 都有；主機上的程式照 Ubuntu 24.04 的版本回應；VERSION 欄、Service Info、指紋、-oX / -oG 的版本欄、`--version-trace`、`--allports` 與 Exclude 的印表機埠、NSE 的兩個 runlevel 與用得到的 8 個 version 腳本；`--host-timeout` 改成照 Target.cc 只在掃那台主機時走的累計時鐘
  - (c2) UDP 的服務偵測（2026-12-17）：
    - (c2a) UDP 伺服器真的回應位元組（BIND、dnsmasq、公共 DNS、chrony / IOS / Google 的 NTP、net-snmp、Cisco 與 APC 網路管理卡的 SNMP、Asterisk 的 SIP、Samba 的 NetBIOS 名稱、rpcbind、SD-WAN 控制器的 DTLS；tftpd-hpa 從別的埠回、syslog 等不回；TCP 的 BIND / Asterisk 改用同一份回應）
    - (c2b) `-sU` 照 payload.cc 送 nmap-service-probes 的 UDP 內容（同一個埠的每個內容一起送、同一個 IP ID、TTL 各自亂數），從別的埠回來的封包記成 RCVD，主機探索的探測照 pingprobe_score 換，擷取畫面照 Wireshark 解讀 DNS / NTP / SNMP / TFTP / NBNS / RPC / SIP / DTLS / ISAKMP
    - (c2c) `-sV` 對 UDP：掃描時收到的回應先比對（EarlySvcResponse）、nsock 的 UDP 連線、讀到 ICMP 錯誤換下一個探測、open\|filtered 收到回應變 open、DTLS 的交握（控制器要用戶端憑證，回 handshake failure）、`snmp-info` 與 `tftp-version`（pcap 收另一個埠回的封包）、探測資料庫重新產生（多 12 條 UDP 規則）（瀏覽器測試留到收尾）
  - (c3a) ONC RPC：
    - (c3a1) 登記與伺服器：rpcbind 也聽 TCP 111（NFS 用戶端也有）、GETPORT / DUMP / GETADDR（版本 2 – 4）、mountd / statd / nlockmgr 在 rpcbind 登記的埠、Wireshark 解 Portmap / MOUNT
    - (c3a2) 主機的 `rpcinfo`、`showmount` 改成照 nfs-utils 先問 rpcbind 再問 mountd：libtirpc 的用戶端、rpcinfo 的 -p / -s / -t / -u / -T / -l / -a / -d、showmount 的 -e / -a / -d，沒裝的主機是 command-not-found
    - (c3a3) nmap 的 `rpcinfo` 與 `rpc-grind`（`rpcbind 2-4 (RPC #100000)`、`nfs 3-4 (RPC #100003)`）：rpc.lua 的 Comm：有 root 綁保留埠、DUMP v4 → v3 → v2、registry 與 mutex；Lua 5.4 table 的整數鍵順序決定 2049 是 nfs_acl；rpc-grind 的四個工作執行緒；Wireshark 認得的 RPC 程式補齊、TCP 上跨區段的 RPC 記錄組回來，主機的 rpcinfo 大的回應也照 MSS 分段
    - (c3a4) IPv4 分段：比 MTU 大的 UDP（UDP 上的 DUMP 回應）與 `ping -s` 在線路上切成好幾片，擷取、tcpdump、pcap 匯出照實際的樣子：路由器再切、識別碼不變，IPsec 先分段再加密是好幾個 ESP；Wireshark 的 Reassembled in 與拼回來的那一片、ip.flags.mf / ip.frag_offset 篩選；ICMP 錯誤引用的標頭照原本封包的識別碼與長度
    - (c3a5) Linux 的 IPv4 路徑 MTU：ping 與 UDP 預設 IP_PMTUDISC_WANT：放得下就設 DF，路上回「需要分段」時 ping 印 Frag needed and DF set、核心記住路徑 MTU 600 秒，之後自己照它切；-M do 在本機就是 local error: message too long、-M dont 讓路由器切、tracepath 照 PROBE；比 552 小的照 552 記而且鎖住；`ip route get` / `ip route show cache` 的 cache expires … mtu、`ip route flush cache`；UDP 伺服器的回應也照 WANT（DNS 不設 DF）；TCP 的 PMTUD 記在同一個地方；關卡目標的檢查不記也不看這個快取
  - (c3b) 各家設備的 banner：找得到來源的照做，FortiGate 的 FortiSSH 亂數識別字串、遮掉的 Server 標頭、SSL-VPN；MikroTik 的 ROSSSH、Telnet、WebFig；C9800、業者鎖住的 Cisco 路由器、NETCONF 830 用 IOS-XE 的 Cisco SSH；nmap 的比對規則重新產生成 46 條。Juniper、EdgeRouter、ACI、UCS 找不到可靠的 banner，寫進 docs/limits.md；印表機、攝影機、電話是主機上的服務，之前就有；ESXi 的 443 還是一般的網頁伺服器，沒有照 rhttpproxy
  - (c3c) `ike-version`：ike.lua 的四個要求：120 個轉換、4.8 KB，從 500 埠送、核心切成 IPv4 分段；IKE 的回應改成挑提案：FortiGate 回 Main Mode 第二個訊息帶 DPD / FORTIGATE / FRAGMENTATION 的 Vendor ID，nmap 認成 Fortinet FortiGate v5；IOS 第二個訊息沒有 Vendor ID，nmap 自己的腳本出錯，-d 印 Lua 的 traceback；過關的提案是 AES256 / SHA256 / DH 14，nmap 提的都不接受
- (d) `-O`：
  - (d1) 探測與各家設備的回應（SEQ 六個 SYN、兩個 ICMP echo、ECN、T2–T7、U1；Ubuntu 24.04 的 Linux 6.8、IOS-XE、FortiOS…的 TCP/IP 堆疊）：engine/osstack.js；擷取、tcpdump、pcap 匯出看得到每一個探測與回應
  - (d2) 指紋與比對（2026-12-17）：ui/nmap-os.js 照 osscan2.cc 的排程：cwnd、逾時、沒有回應的送四次、最多五輪（指紋不能提交的兩輪），照收到的位元組算 SEQ / OPS / WIN / ECN / T1–T7 / U1 / IE，osscan.cc 的 MatchPoints 與 expr_match（連 C 寫法的怪處都照做）；nmap-os-db 只帶會影響輸出的那幾筆，用到 -O 才載入；固定的設備的初始序號照 nmap-os-db 那一筆的 SP / ISR 範圍挑分佈；Nexus、FortiGate、HP 印表機、APC、JUNOS、ONTAP 的 TCP 與 ICMP 起始 TTL 分開；順手修好：掃 127.0.0.1 原本埠都是 filtered、lo 的 MSS 改成 65495
  - (d3) 輸出：Device type、Running（JUST GUESSING）、OS CPE、OS details、Aggressive OS guesses、No exact OS matches 與 OS: 指紋、Too many fingerprints、不可靠的警告、OS fingerprint not ideal because；-v 的 Initiating / Retrying OS detection、Uptime guess、TCP Sequence Prediction、IP ID Sequence Generation，-d2 的 Send probe / Got a valid response、timingRatio；-oX 的 portused / osmatch / osclass / cpe / uptime / distance / tcpsequence…，-oG 的 OS / Seq Index / IP ID Seq；`--osscan-limit`、`--osscan-guess`、`--max-os-tries`
  - (d4) 順手修正：Linux 上的 nmap 預設用 raw IP socket 送，會經過自己的 iptables OUTPUT，`--send-eth` 才從 packet socket 送乙太網路訊框；HP 印表機、ONTAP、BIG-IP 的初始序號改成每個連線各自亂數（Linux 的是照四元組雜湊，重試一樣），HP 不再偶爾比對不到；nmap-os-db 的子集合補上 BIG-IP 的 VIP、ESXi、JUNOS、Apple 手機，同名的 OS 照 match_fingerprint 合併後才算 TOOMANY
- (e) `--traceroute`（2026-12-17）：ui/nmap-route.js 照 traceroute.cc：用主機探索與埠掃描裡最好的探測（TCP 的來源埠、ICMP 的序號是 token ^ global_id），從距離往下數到 1 再往上數，同時最多 10 個、1 秒逾時、重送兩次，碰到目標照回應的 TTL 跳到估計的距離；hop cache 與起始 TTL 跨組沿用（Hops 1-N are the same as for …）、直接連著的不送封包、lo 不做；每一站反查；-O 的 Network Distance 與指紋的 DC=T 改用量到的距離；-v 的 Initiating / Completed Traceroute、-d / -d2 的 Set hop、cache hit、Merging、timed out；--packet-trace、Raw packets 的計數、-oX 的 <trace> / <hop>；探測的 IP ID、TOS、序號、視窗照它亂數，ICMP 的 IP ID 交給核心填，擷取看得到；順手補上每個階段 -d 的 Packet capture filter
- (f) `-sC`、`--script` 與 `-A` 的腳本：
  - (f1) 腳本的選擇與流程（script.db 的分類、`--script` 的名稱 / 分類 / 萬用字元 / and or not、`--script-args`、Pre-scanning / Host script results / Post-scanning，遊戲裡沒有的腳本對得上服務時印提示，`--script-trace`、`-oX` 的 `<script>`）
  - (f2) SSH 的 ssh-hostkey、sshv1、ssh2-enum-algos（各家設備真的 KEXINIT 與金鑰交換，指紋和 `ssh` 第一次連線看到的一致）：OpenSSH 9.6、IOS 15.2、IOS XE 17、FortiOS 7.4、RouterOS 7 各自的演算法清單；sshd 的 log 照 OpenSSH 的原始碼留下 Unable to negotiate、Protocol major versions differ；IOS 的 `show ip ssh` 也列出同一份演算法；Possible duplicate hosts 的 postrule
  - (f3) HTTP 的 http-title、http-methods、http-robots.txt、http-favicon、http-auth、http-generator、http-webdav-scan、xmlrpc-methods，hadoop / hbase / flume 這些對到別的埠上的 HTTP 的，jdwp-info 等（每個腳本的要求都真的送到伺服器）：http.lua 照原始碼重寫：快取整次執行共用、轉址的規則、chunked；http-title、http-methods、http-robots.txt、http-favicon、http-auth、http-generator、http-git、http-cookie-flags、http-cors、http-webdav-scan、xmlrpc-methods、http-ls、http-ntlm-info、http-svn-info / svn-enum、http-open-proxy、http-cisco-anyconnect（規則裡真的用 ClientHello 探 SSL）、hadoop / hbase / flume 七個、jdwp-info；CUPS 與 Grafana 補上 robots.txt
  - (f4a) TLS 的憑證（2026-12-18）：每台伺服器的憑證做成真的 DER，TLS 的 Certificate 訊息送的就是它，ssl-cert、ssl-known-key 與 curl -v 的 subject / issuer 用同一份
    - engine/x509.js 產生真的 DER 與 PEM（主旨、簽發者、公鑰、延伸欄位、效期），engine/hash.js 是真的 MD5 / SHA-1，用 Node 內建的 OpenSSL 讀回來驗過
    - 伺服器的 TLS 送真的憑證鏈，Certificate 訊息與 nsock 交握各段的大小照真的 DER 算（CertificateVerify 照金鑰大小），--packet-trace / -sV 看到的位元組數跟著變；postfix 的 465、slapd 的 636、mosquitto 的 8883 沒有另外設定憑證，用 Ubuntu 的 snakeoil（Ubuntu 的 postfix 預設就是它）；FortiGate 的 SSL-VPN 埠和管理網頁用同一張
    - nmap 用名稱指定目標時連線帶 SNI（nsock 與 NSE 都是），伺服器照 SNI 挑憑證
    - NSE 的 socket:get_ssl_certificate 與 sslcert.getCertificate（host.registry 的快取與 mutex）；sslcert 最後那一步自己交握要的 TLSv1.2 ClientHello 與紀錄的讀法照 tls.lua 做了，(f4b) 直接用
    - ssl-cert（一般、-v、-vv 的 PEM、-oX 的表）與 ssl-known-key（真的指紋資料庫沒有帶進來，遊戲裡的憑證都不會中，只會真的算 SHA-1 去比）
    - curl -v 的 subject / issuer 改用同一份憑證的名稱（中繼 CA 簽的 issuer 從「CN=Let's Encrypt R11」變成「C=US; O=Let's Encrypt; CN=R11」），Portainer 那幾行也改用固定的那張（日期不再跟著現在的時間跑）
    - 25 / 587 這類要先 STARTTLS 的埠沒做：ssl-cert 對到的時候提示一行「還沒做」（要不要做寫在 PLAN）
    - 會改到現有行為、你同意做的四項：① 有網站設定、開著 443 卻沒裝憑證的主機出示 Ubuntu 的 snakeoil 自簽憑證（curl 從「TLS 交握失敗」變成「自簽憑證」；目前的關卡沒有這種主機，只有憑證被拿掉才會遇到）；② FortiGate 憑證的 SAN 改成各介面的 IP（FortiOS 7.2.1 之後的 Fortinet_GUI_Server），curl -v 用 IP 連的時候照 curl 的原始碼印「matched cert's IP address!」；③ RouterOS 的憑證不再借用 IOS 的名稱；④ IOS 自簽憑證的編號每台不同（原本 id 一樣長的設備同號），2960（IOS 15）用 RSA 1024 / SHA-1、IOS XE 用 2048 / SHA-256
    - 沒有網站設定、開著 443 的主機（134 台，例如 l05、l09 的 web）照你的決定：給主機名稱的公開 CA 憑證，和 curl 一樣，curl 與關卡都不受影響；帶 SNI 的連線就是 SNI 的那個名稱，用 IP 連（沒有 SNI）的是伺服器預設的那張：關卡的 DNS 裡指到它的第一個名稱，沒有就是 hostname（網際網路上的主機沒有 hostname，就是 IP 的憑證）
    - 做的時候查到、你決定照真的改的兩項：腳本的 socket:connect 與 socket:receive 失敗時一律回 nsock 的狀態（ERROR、TIMEOUT、EOF；nse_nsock.cc 的 status() 用的是 nse_status2str），rpc 的連線與 UDP 的接收、jdwp-info 的連線與接收、其他腳本印出來的接收錯誤都跟著變，nsock 自己的除錯行（`Callback: CONNECT ERROR [Connection refused (111)]`）照樣印 errno；連上就馬上被重設的連線（BIG-IP 的 virtual server 沒有可用的成員、docker-proxy 連不到容器）做 SSL 連線時照真的失敗（nsock 的 SSL-CONNECT ERROR，ssl-cert 的 -d 印 SSL connect error: ERROR）
  - (f4b) TLS 的交握（2026-12-19）：
    - (f4b1) NSE 的 tls.lua：client_hello 的選項（protocol、record_protocol、ciphers、compressors、extensions）與自動加上的 supported_versions、signature_algorithms、空的 key_share、elliptic_curves；record_read 拆 ServerHello（版本、時間、亂數、加密套件、延伸欄位、HelloRetryRequest、TLSv1.3）與 alert；sslcert 自己交握的 TLSv1.2 hello 改走同一個 client_hello（位元組不變）
    - (f4b2) 伺服器挑版本、加密套件與群組，每個伺服器程式一組設定：OpenSSL 3.0.13 的 nginx 1.24、Apache 2.4.58、Postfix 3.8、Mosquitto 2.0.18，GnuTLS 3.8.3 的 slapd，Go 1.23 的 Portainer 照原始碼；IOS 15.2、IOS XE 17.9、FortiOS 7.4 的管理網頁與 SSL-VPN、RouterOS 7.16 照文件與掃描紀錄（查不到的寫在 [limits.md](limits.md)）
      - supported_versions 有 TLS 1.3 就挑 1.3（Go 照用戶端的順序，tls.lua 把 1.2 排第一）；key_share 是空的回 HelloRetryRequest 挑群組：OpenSSL 同一次寫接著 ChangeCipherSpec，Go 與 GnuTLS 分兩次，GnuTLS 的延伸欄位順序每次打亂
      - TLS 1.2 照用戶端或自己的順序挑用得上的套件（憑證的金鑰、有沒有 DH 參數、ECDHE 的群組），沒有共同的回 handshake_failure，版本不對回 protocol_version（slapd 不送 alert 直接關）；DHE 的 ServerKeyExchange 用 RFC 3526 的 2048 位元質數
      - ServerHello 只回用戶端送過的延伸欄位、照各家的順序（renegotiation_info 只在用戶端送了 SCSV 或它的時候回）；亂數每次都是新的，支援 TLS 1.3 的伺服器協商成 1.2 時最後 8 個位元組是 DOWNGRD，IOS 與 RouterOS 的前 4 個位元組是設備自己的時鐘（沒對時的 2960 是 1993 年）
      - -sV 跟著變：Portainer、FortiGate、IOS XE 對 TLSSessionReq 回 handshake_failure，Mosquitto 多一個 ServerKeyExchange，`--packet-trace` 的位元組數不同；slapd 對 SSLSessionReq 不回，TLSSessionReq 才認出 ssl，nmap-service-probes 的子集合重新產生成 47 條（多了 TLSSessionReq 的 ssl）
    - (f4b3) ALPN 與 NPN：nginx 照自己的順序（http/1.1、http/1.0、http/0.9），對不到回 no_application_protocol；Apache 對不到也回 http/1.1；Portainer 只有 http/1.1，先檢查 ALPN 再挑套件；IOS XE 的網頁只有 http/1.1；Postfix、slapd、Mosquitto 沒有 ALPN；現在的版本都沒有 NPN
    - (f4b4) ssl-date、tls-alpn、tls-nextprotoneg、sslv2 照原始碼：ssl-date 差超過 90 分鐘再取樣、沒變就等 1.1 秒再一次，`TLS randomness does not represent time`，可信的才把時差記給 clock-skew，日期與 format_difftime 的寫法；tls-alpn 選到的拿掉再問，直到對不到；tls-nextprotoneg 送空的 NPN；sslv2 送 SSLv2 的 CLIENT-HELLO（現在的伺服器都不回 SERVER-HELLO）；-d 的除錯行與 -oX 的表；要先 STARTTLS 的埠給提示
  - (f4c) ip-https-discover 與 sstp-discover（2026-12-21）：規則是真的 shortport.http 加 shortport.ssl（沒有 -sV 的埠真的連上去送 ClientHello 探）；comm.tryssl 照 comm.lua（opts.timeout、送出之後只收一次、失敗時 -d 印 oops 的錯誤堆疊）；ip-https-discover 的 Host 用 targetname、憑證的 commonName、反查的名稱。伺服器收到 Content-Length 2^64 - 1：nginx 1.24（ngx_http_process_request_header）、Apache 2.4.58（ap_read_request）、Go（readTransfer）讀完標頭就回 400 關掉，照各自的原始碼；遊戲裡沒有 Windows 的 http.sys 與 RRAS，這兩個腳本不會有輸出
  - (f4d1) STARTTLS 的用戶端（2026-12-21）：sslcert.lua 的 StartTLS 照原始碼送：ftp（AUTH TLS，ftp.lua 的 read_reply）、smtp 與 lmtp（smtp.get_domain 的 EHLO、STARTTLS，失敗送 QUIT）、ldap（31 個位元組的 ExtendedRequest）、mysql（收歡迎訊息、32 個位元組的 SSL request）、postgres（SSLRequest，回 S 才繼續），以及遊戲裡沒有伺服器的 imap、pop3、nntp、xmpp、vnc（VeNCrypt）、tds（prelogin）
    - 連線用 comm.opencon（逾時、recv_before 與 lines / bytes）；NSE 的 socket:reconnect_ssl（nsock 的 SSL reconnection requested、`--script-trace` 的 SSL RECONNECT，讀到的不是 TLS 是 OpenSSL 的 wrong version number）；nmap.new_try 的例外照 nse_main 結束執行緒（`-d` 的 Finished … Reason）
    - host.registry.starttls 記下每個埠第一次的結果與 mutex；getCertificate 照順序試 TDS 包起來的、STARTTLS 之後 reconnect_ssl、nsock 的 SSL 連線、自己交握；拿掉 ssl-cert 在這些埠上的「還沒做」提示
    - 遊戲裡的伺服器還不會答應 STARTTLS（Postfix 回 502、vsftpd 回 530、slapd 不認得、MySQL 回錯誤、PostgreSQL 回 S 卻不交握），ssl-cert 照原始碼失敗，伺服器的部分是 (f4d2)
  - (f4d2) STARTTLS 的伺服器（2026-12-21）：伺服器答應了之後等交握，nsock 的 reconnect_ssl 照這個程式的 TLS 設定交握（之後的資料是加密的），腳本自己送的 ClientHello 照各家的 TLS 回，送明文就關
    - Postfix 的 25 與 587（main.cf.tls）：`220 2.0.0 Ready to start TLS`、有參數 501、同一次收到的明文丟掉；交握之後 EHLO 不列 STARTTLS，再 STARTTLS 是 554。vsftpd 照預設（ssl_enable = NO）本來就回 530
    - slapd：開著 636 的有設 TLS，389 的 StartTLS 成功（14 個位元組）再用 GnuTLS 交握；交握之後或 636 上再要是 `TLS already started`，帶 requestValue 是 `no request data expected`；沒有設 TLS 的回 `unsupported extended operation`
    - MySQL：SSL request 之後交握；mysqld 自己產生的 CA 與伺服器憑證（CN 帶版本、序號 1 與 2、十年、只有 basicConstraints，憑證鏈帶著 CA；容器從第一次啟動算）；8.0、8.4、9.x 各自的加密套件，群組只有 P-256 / P-384 / P-521，DH 固定 ffdhe2048（9.x 自動），一定要求用戶端憑證
    - PostgreSQL 16：SSLRequest 回 S 再交握（snakeoil、TLS 1.2 起、伺服器的順序、只有 secp256r1、RFC 3526 的 DH、沒有 ticket 與 session cache），交握之後再送 SSLRequest 是不支援的協定；Docker 的映像檔回 N
    - nsock 的交握：伺服器的群組沒有 X25519 先 HelloRetryRequest（多一趟來回），要求用戶端憑證的多一個 CertificateRequest、用戶端回空的 Certificate；TLS 1.2 的整批也有 CertificateRequest
  - (f6a) smb2-security-mode、smb2-time（2026-12-21）：nmap 這邊照 smb.lua 的 start（pid 抽亂數；「Netbios lookup mutex」裡用 netbios.do_nbstat 問 udp/137 的伺服器名稱，記在 nmap.registry.netbios 與 host.registry；445 直接連，139 先送 NetBIOS 的 Session Request，名稱照順序試；smbauth.init_account）、stop，smb2.lua 的 negotiate_v2（五個方言、3.1.1 的兩個 negotiate context，PREAUTH 的資料前面多接了 ENCRYPTION 的資料，照原始碼）與 smb2_read（收不到的時候錯誤訊息被當成標頭）。smb2-time 不看 smb.start 的結果也不呼叫 smb.stop，連不上的時候在 smb2.lua:155 出錯；時間差記到 datetime_skew。Samba 4.19 的 smbd 原本只回 SMB1 的 Negotiate，加上 SMB2 的 NEGOTIATE（照 smb2_negprot.c 與 smb2_server.c：方言照伺服器的順序挑、SecurityMode 只有 signing enabled、ServerGuid 是小寫的 NetBIOS 名稱、Capabilities 是 DFS、LEASING、LARGE_MTU（139 埠沒有，上限也變成 64 KiB）、三個上限 8 MiB、ServerStartTime 是 0、gensec 的 SPNEGO 只有 NTLMSSP、PREAUTH 的 context；標頭照抄要求的 MessageId 與簽章、給 1 個 credit；對不上的方言是 NOT_SUPPORTED）
  - (f5h) snmp-sysdescr（2026-12-21）：照 snmp.lua：buildGetRequest（request-id 28428，varbind 的值 false 編成 NULL）、Helper（逾時 5 秒；community 從 creds 的 PARAM 來，--script-args creds.snmp、creds.global，沒有是 public；snmp.version 選 v1 或 v2c）、snmp.decode（asn1 的解碼器：TimeTicks 照有號整數解、NULL 是 false、沒有解碼器的標籤是 nil 並印 no decoder for etype）、fetchResponseValues；先問 sysDescr、有回應就把埠改成 open，再問 sysUpTime，印成 datetime.format_time(…, 100)（秒是 %02.2f，從第一個 1 – 9 開始印，所以 0.50s 變成 50s）。IOS、net-snmp、APC 的網路管理卡的代理原本就有；community 不對、只開 v3 的不回，沒有輸出
  - (f5g) sip-methods（2026-12-21）：照 sip.lua：Session（socket 的逾時 5 秒、CSeq 1234、Expires 300）、Request 的 __tostring（Via 與 Contact 是 socket:get_info 的本機位址與埠，Call-ID、branch、From 的 tag 照抽亂數的順序）、Response:getHeader（名稱不分大小寫，第一個對上「(.-): (.*)$」的）；有回應就把埠改成 open，有 Allow 才輸出（逗號切開）。Asterisk 回 Allow，雲端總機業者的 SBC 沒有 Allow 就沒有輸出。查證時發現真的 Asterisk 對認不出 endpoint 的 OPTIONS 回 401，記成 PLAN 的 ❓
  - (f5f) rtsp-methods（2026-12-21）：照 rtsp.lua：OPTIONS（路徑預設 *，CSeq 1），socket 的逾時 10 秒，收不到就關掉重連再送，最多三次；Response:new 解標頭，Public 用「,%s*」切開（-oX 是每一個方法）。查證 gortsplib 與 MediaMTX 的原始碼：Public 依序是 DESCRIBE、ANNOUNCE、SETUP、PLAY、RECORD、PAUSE、GET_PARAMETER、TEARDOWN（MediaMTX 沒有 OnSetParameter），標頭照名稱排序，遊戲裡原本的回應不用改。回應沒有 Public、只有一行、標頭不是「名稱: 值」的，跟真的一樣是 Lua 的錯誤（ntp-info 的 string.unpack 也改成同樣的錯誤訊息）
  - (f5e) ntp-info（2026-12-21）：照腳本的原始碼：NTPv2 mode 3 的時間要求（receive timestamp 的小數照原始碼除以 0x10000000，會多 0 到 16 秒）、mode 6 的 READVAR（只看第一個片段，kvmatch 解 key=value）；comm.exchange 的逾時 5 秒（收的時候 5 + 5 秒）；datetime.record_skew 記到 host.registry（clock-skew 用）；#output > 0 才輸出，把埠改成 open，version 是 ntpd 的、有 system 的改服務資訊（hardmatched）；verbosity 0（-sC 選到的）只印 version、processor、system、refid、stratum
    - chronyd 4.5（ntp_core.c：mode 6、7 直接丟掉，回答的版本照抄要求的）、time.google.com（Google 的說明文件：不回 mode 6、7）都只回 mode 3：輸出只有 receive time stamp，-sC 的時候只剩一行空的
  - (f5d) dns-nsid、dns-recursion（2026-12-21）：照 dns.lua 的 query（ID 1、RD；NSID 的 OPT 是 4096 加 DO；UDP 送兩次、每次等 get_default_timeout，-T3 是 4 秒；TCP 前面加長度、一直收到逾時）、processResponse（gotAnswer、getAuthDns、findNiceAnswer）與兩個腳本的原始碼
    - BIND 9.18 的 _bind view（builtin.c、config.c）：version.bind、hostname.bind、id.server 是內建的區域；id.server 的 server-id 預設 none：NODATA、authority 是 SOA（id.server. hostmaster.id.server. 0 28800 7200 604800 86400，TTL 86400），dns-nsid 只輸出 bind.version；minimal-responses 預設 no-auth-recursive：RD 的查詢不放 authority 的 NS（-sV 的 DNSVersionBindReq 也一樣）；查詢有 EDNS 就回 OPT（1232、DO 照抄）
    - dnsmasq：2.89（家用路由器）的 *.bind、*.server CHAOS 查詢自己回 NOTIMP；2.80（光纖數據機）沒有這一段，轉給上游、回的照轉；自己回答的加 OPT（4096）
    - 公共 DNS：Cloudflare 的 id.server 回資料中心的機場代碼（TPE）、OPT 1232；Google 的 OPT 512、要 NSID 的話回 gpdns-tpe
    - IN 類別的查詢（dns-recursion 的 www.wikipedia.org）照遊戲的名稱解析在伺服器上查（engine/sim/resolve.js 的 opts.at）：named 自己區域裡的 AA、有設轉送的帶 RA；dnsmasq、公共 DNS 都帶 RA。TCP 的 named 一樣
  - (f5c) mysql-info（2026-12-21）：照 mysql.lua 的 receiveGreeting 與腳本的原始碼：Protocol、Version、Thread ID、Capabilities flags、Some Capabilities（mysql.lua 的兩個表格用 pairs 走，每次執行的順序不一樣，延伸的三個排在後面）、Status（2 是 Autocommit）、Salt、Auth Plugin Name；-oX 的 Some Capabilities 是 table
    - 伺服器的 salt 照 generate_user_salt（crypt_genhash_impl.cc）：20 個位元組，每個 & 0x7f、0 變 1、$ 變 %，有控制字元（nmap 印成 \xHH）；以前的模型只用可以印的字元
    - 錯誤封包（Host … is not allowed）照原始碼：-d 印 MySQL error，-vv 以上才輸出 MySQL Error；-sV 的 extrainfo 有 unauthorized、too many connection 的埠不跑（遊戲裡的 MySQL 沒有帳號的模型，不會送這個封包）
  - (f5a1)、(f5a2)、(f5b) ftp-anon、ftp-syst、smtp-commands（2026-12-21）：照 ftp.lua、smtp.lua 與腳本的原始碼，拿掉「還沒做」的提示；nmap 的 vsftpd 模型照 3.0.5 的原始碼（prelogin.c、postlogin.c、privops.c、features.c、tunables.c、standalone.c）重寫
    - 登入前只認 USER、PASS、QUIT、FEAT、OPTS：SYST、STAT、HELP、AUTH TLS（ssl_enable=NO）這些都是 `530 Please login with USER and PASS.`，錯第 11 次只回 `500 Too many errors.` 就關；GET 這類 HTTP 的指令 500 關掉；空行不回；PASS 失敗等 1 秒才回 530 Login incorrect.，第 3 次回完就關；帳號照伺服器「檔案」分頁的 FTP 帳號（跟終端機的 ftp 一樣）
    - 區網的 Ubuntu（anonymous_enable=NO）：ftp-anon、ftp-syst 都登不進去，沒有輸出；網際網路上的 ftp.example.org（anonymous_enable=YES、local_enable=NO）：anonymous 登入 230，別的帳號 USER 就是 530 This FTP server is anonymous only.
    - 登入之後：SYST、STAT（`Connected to ::ffff:位址`、`Logged in as ftp`、TYPE、`At session startup, client count was N`：這台 vsftpd 在 accept 的時候有幾條連線，含自己）、PASV / EPSV（埠在 5001–65535，EPSV 沒有句點）、LIST、TYPE、PWD、NOOP、HELP、FEAT、OPTS、QUIT
    - ftp-anon 的列目錄：PASV 之後 nmap 另外開一條真的 TCP 連到伺服器臨時開的埠（路上的 ACL、防火牆、NAT 照算），送 LIST，伺服器先回 150、從資料連線送目錄（hide_ids：擁有者是 ftp）、關掉、再回 226；/upload 標成 `[NSE: writeable]`；ftp-anon.maxlist、「Only N shown」照原始碼；資料連線不是從控制連線那個位址來的回 425 Security: Bad IP connecting.；LIST 的時候資料連線還沒來就等 60 秒
    - smtp-commands：EHLO 的回應整理成一行（拿掉 250-，換行變「, 」）；Postfix 不認得 HELP（502），只有 EHLO 那一段；smtp-commands.domain 照原始碼
  - (f4d3) 用 STARTTLS 的腳本（2026-12-21）：ssl-date、tls-alpn、tls-nextprotoneg、sslv2 在要先 STARTTLS 的埠上照原始碼先用 sslcert.getPrepareTLSWithoutReconnect（不 reconnect_ssl，明文送自己的 ClientHello），拿掉「還沒做」的提示
    - 先看 host.registry：同一個埠第一個拿到鎖的去試，失敗了之後的腳本印 `Previous STARTTLS attempt failed`（tls-alpn、tls-nextprotoneg 是 Connection to server failed，sslv2 是 Can't connect using STARTTLS，ssl-date 不印）
    - ssl-date 的 TLS 1.3 ClientHello 帶著空的 key_share，伺服器回 HelloRetryRequest（亂數固定）：Postfix、MySQL、PostgreSQL、slapd 都是 `TLS randomness does not represent time`；-d 的除錯行與 -oX 照原始碼
