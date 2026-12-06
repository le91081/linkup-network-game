# 功能細節

[← README](../README.md)　｜　功能做到哪裡、還可以做什麼：[PLAN.md](../PLAN.md)

每一項功能在遊戲裡怎麼運作：操作方式、設備的行為、計時與數字。支援的指令在 [cli.md](cli.md)，和真實設備不一樣的地方在 [limits.md](limits.md)。

## 玩法

| 操作 | 效果 |
| --- | --- |
| 在設備上按住拖曳到另一台設備 | 接上網路線（需要時會讓你選連接埠與線材） |
| 點設備 | 開啟它的管理頁面 |
| 點網路線 | 查看線材、距離與協商出來的速率，或拔除 |
| 點追蹤紀錄裡標著「封包」的那一行 | 檢視那一段訊框的 MAC、IP、TTL 與埠號 |
| 點設備（或滑鼠移到設備、網路線上） | 它的每一條線上標出兩端的埠名（自己這一端在前面），不用一條一條點開；埠名會避開設備的名稱與別的埠名，線太短就放到線的旁邊 |
| 任務清單裡標著「觀察題」的目標 | 點一下作答（選擇、複選或填空）。答案存在關卡的狀態裡，可以復原；選錯會說明為什麼不是這一個 |
| 學習筆記右上角的箭頭 | 把右邊的學習筆記收成一條窄邊，場景多出一大塊空間；點設備時設定頁面照樣展開 |
| 面板與場景之間的把手 | 拖曳調整任務面板、設定面板的寬度（點兩下回到預設；鍵盤 ← →，Shift 加大步距），寬度會記住。任務面板拉到夠寬，說明與目標分成左右兩欄 |
| 設備的面板圖（連接埠分頁最上面） | 每一個埠都看得到：面板窄的時候埠縮小，一排放不下的群組（上行埠、管理埠）換到下一排；點埠可以把它加入清單預先設定 |
| 很長的選項（下拉選單收起來時放不下） | 完整的文字寫在選單下面（表格裡的寫在那一列的下面）；面板拉寬、放得下就自動收掉 |
| 設定面板右上角的「加寬」（W） | 把設定頁面加寬到大約半個視窗：分頁變成左邊的直排選單，表格與 CLI 不再擠；螢幕放不下時任務面板先收到左邊，還原時一起展開 |
| 任務面板右上角的箭頭（B） | 把任務面板收成一條窄邊，留著目標的進度圓點與執行測試；點圓點會展開並跳到那一項 |
| 任務面板裡的小節標題 | 任務說明、已知資訊可以各自收合；最下面的圓點是每一項目標通過了沒，點一下跳到那一項 |
| Ctrl + Z / Ctrl + Y | 復原 / 重做上一個設定或接線變更 |
| 設備面板右上角的電源鈕 | 把設備關機或開機，模擬故障來驗證備援 |
| 設備面板右上角的鉛筆 | 標註：寫一段註解（顯示在場景裡設備的旁邊）、把設備加進群組（同一群組用虛線框起來）；可以復原，跟著存檔與匯出 |
| Cisco 設備面板右上角的磁片 | 有尚未儲存的設定時會亮起，點一下等於 `write memory` |
| 拖曳空白處 / 滾輪 / 右鍵拖曳 | 平移 / 縮放 / 旋轉 |
| 執行測試 | 播放封包動畫並檢查任務目標，空白鍵快轉 |
| 場景上方的時鐘 | 暫停 / 繼續模擬時間、切換 1× / 10× / 60×、直接前進 30 秒；出現「收斂中」時點一下會快轉到網路穩定為止 |
| Shift + 拖曳設備（自由模式） | 移動設備 |
| ? | 鍵盤快捷鍵清單：Ctrl + Enter 執行測試、[ ] 切換設備、1 – 9 切換分頁、/ 跳到終端機的輸入列、T 切換 2D 拓撲圖、W 加寬設定面板、B 收起任務面板、H 提示、L 關卡清單、M 開關音效 |

- 電腦與伺服器有「終端機」分頁，都是 Linux 的 bash（提示字元 `user@pc-1:~$`）：`ip addr`（`-br` 簡短、`-6` 只看 IPv6）、`ip route`、`ip route get <位址>`、`ip neigh`（ARP 快取；`sudo ip neigh flush all` 清掉）、`ip -s link`（收送與錯誤的計數器）、`sudo ip link set eth0 mtu 9000`、`ip maddr`、`ethtool eth0`（速率、雙工；`-S` 看計數器）、`nmcli device show`（位址、閘道、DNS、DHCP 的選項一次看完）、`sudo dhclient -v eth0`（印出 DISCOVER / OFFER / REQUEST / ACK；`-r` 歸還、`-6` 是 DHCPv6）、`ping`（iputils 的格式，支援 IPv6、`-c`、`-M do -s <大小>` 設 DF 找出路徑上的 MTU、`-t <TTL>`）、`traceroute`（預設送 UDP；`-I` 改送 ICMP Echo、`sudo traceroute -T -p <埠>` 送 TCP SYN，`-n`、`-q`、`-m`、`-f`）、`tracepath`（不用 root，一站一站走並量出路徑的 MTU）、`mtr -r`（每一站的掉包率與來回時間）、`nslookup` / `dig` / `host`、`resolvectl status | query | show-cache | flush-caches`、`curl`（HTTPS 會驗證憑證，錯誤訊息和真的 curl 一樣；`-k` 略過、`-v` 看憑證、`-I` 只看標頭、`-L` 跟著轉址）、`nc -zv <IP 或 IPv6 位址> <埠>`、`date`、`timedatectl`（`sudo timedatectl set-ntp true`）、`sudo cp corp-root-ca.crt /usr/local/share/ca-certificates/ && sudo update-ca-certificates`（安裝根憑證）、`iperf3 -c <IP>`（量實際傳輸速率，會讓時間前進 10 秒），以及 `ssh 帳號@IP`、`telnet IP` 登入網路設備的命令列（見下方「遠端登入」）。指令可以用 `&&` 串起來。打 Windows 的指令（`ipconfig`、`tracert`、`netsh`…）會得到 `command not found` 與 Linux 上對應的指令；`ifconfig`、`arp`、`netstat`、`route` 這些舊的 net-tools 和新的 Ubuntu 一樣預設沒有裝，會提示改用 `ip`。Docker 主機還有 `docker`。
- 電腦與伺服器還有「封包擷取」分頁：像 Wireshark 一樣記下網路卡收送的訊框，可以用 `ip.addr == …`、`tcp.port == …`、`udp.dstport == …`、`ip.ttl == …`、`icmp.type == …`、`arp`、`telnet` 之類的條件篩選，點一下看每一層的標頭。
- **背景的控制封包也擷取得到**：時間前進時，同一個 VLAN 的電腦會收到閘道定期送的 OSPF / EIGRP Hello、RIP 更新、HSRP / VRRP / GLBP 通告、PIM Hello 與 IGMP 查詢（交換器把多點傳送泛洪到整個 VLAN），還有交換器自己的 BPDU、CDP、LLDP、DTP。點開看得到 Router ID、區域、DR / BDR、HSRP 的群組與優先權、明文的驗證字串，以及每一種為什麼不該讓使用者看到（passive-interface、驗證、nonegotiate）。訊框照時間排序，同一台送的間隔固定；SPAN 的目的埠也收得到這些 Hello 的複本。篩選多了 `ospf`、`eigrp`、`rip`、`hsrp`、`vrrp`、`glbp`、`pim`、`igmp`、`lldp`、`dtp`、`lacp`。
- 擷取到的訊框可以「匯出 .pcap」，用真的 Wireshark 打開：每個訊框都組成真正的位元組（Ethernet / 802.1Q、ARP、IPv4、ICMP、TCP、UDP、DNS 的查詢名稱、DHCP、STP、CDP、LLDP、DTP、LACP、UDLD、VTP，以及 OSPF、EIGRP、RIP、HSRP、VRRP、GLBP、PIM、IGMP 的 Hello），檢查碼都算好；Telnet、FTP、HTTP 放的是明文（Follow TCP Stream 看得到帳號密碼），SSH、TLS、ESP 是亂數。
- **路由器與交換器上的封包擷取 (EPC)**：特權模式的 `monitor capture CAP interface Gi0/0/0 both`、`monitor capture CAP match ipv4 protocol icmp any host 10.1.0.10`（也可以 `match any`）、`monitor capture CAP start` / `stop`（印出擷取的統計）、`show monitor capture CAP buffer brief | detailed`、`show monitor capture CAP`、`monitor capture CAP export flash:cap.pcap`，再 `copy flash:cap.pcap tftp://<伺服器>/cap.pcap` 傳到 TFTP 伺服器，伺服器的「檔案」分頁可以下載成 .pcap；`no monitor capture CAP` 刪掉。
- **ICMP 無法到達**：中途的路由器丟掉封包時會回 ICMP Destination Unreachable：被 ACL 擋掉是 administratively prohibited、沒有路由是 network unreachable、目的網段找不到主機是 host unreachable。IOS 的 ping 顯示 `U.U.U`（中間的 `.` 是 ICMP 錯誤訊息的速率限制）、traceroute 顯示 `!A` / `!N` / `!H`，Linux 的 ping 顯示 `From <路由器> … Destination Net Unreachable`（或 `Destination Host Unreachable`、`Packet filtered`）、traceroute 顯示 `!N` / `!H` / `!X`；被交換器默默丟掉、FortiGate 擋掉、回程斷掉的只會逾時（`.....`、100% packet loss）。
- **SCP**：`copy running-config scp://backup@10.1.0.10/r1.cfg`（或 `copy scp://… flash:`）走 SSH（TCP 22）：帳號寫在網址裡、密碼另外問，不會出現在設定與紀錄裡，擷取到的也只是加密的內容。伺服器要開「SCP / SFTP 伺服器」的角色，帳號和 FTP 共用；帳號密碼錯是 Permission denied。
- **隱藏 SSID 與 MAC 過濾**：基地台的 SSID 可以不廣播名稱（掃描清單看不到，電腦的無線網路設定可以手動輸入名稱連線），也可以只允許或封鎖清單裡的 MAC 位址（不在清單裡的關聯不上，原因寫在網卡的狀態）。兩者都不是安全機制：名稱在 probe 裡照樣看得到、MAC 可以偽造。
- **訪客碼**：訪客入口可以要求輸入訪客碼：在基地台的 SSID 設定按「產生訪客碼」（6 位數字，8 小時有效），訪客在電腦的無線網路設定輸入它才能上網；碼過期之後連線會被導回入口網頁。
- **網路攝影機與 NVR**：攝影機（PoE Class 3）的「攝影機」分頁設定 NVR 的位址與畫質（1080p / 4MP / 4K，H.264 / H.265 的位元率），影像是固定位元率的背景流量，會和其他流量搶頻寬；NVR 的「錄影」分頁列出每一支攝影機實際收到多少、順不順（最多 8 路）。自由模式的設備清單多了「監控」。
- **STP 的優先權與 MST**：`spanning-tree vlan <清單> priority <n>` 與 `root primary | secondary` 是每個 VLAN 各自設定（root primary 會設成比現在的根橋再小 4096）；`show spanning-tree` 的優先權加上 sys-id-ext。`spanning-tree mode mst`、`spanning-tree mst configuration`（`name`、`revision`、`instance <id> vlan <清單>`）、`spanning-tree mst <id> priority | root`、`show spanning-tree mst [configuration]`；所有交換器的區域設定完全一樣，各 instance 才照自己的優先權選根橋。
- **傳統的 PVST+ 與 STP 的計時器**：`spanning-tree mode pvst`（圖形介面在「安全 / STP」的模式選單）改用傳統的 802.1D：交換器之間的線剛連上、原本擋下來當備援的埠要接手，都要先 listening、learning（各一個 forward delay，預設 15 秒）才轉送。自己的 Root Port 那條線斷了（直接的故障）30 秒；別的地方斷了（間接的故障）要先等原本記著的 BPDU 過期（max age 20 秒），一共 50 秒；`show spanning-tree` 看得到 `Altn BLK` → `LSN` → `LRN` → `FWD`，`protocol ieee`，連不上的時候封包追蹤會寫出是哪個埠還在等、還要幾秒。換模式會讓那台的每個埠重新走一次 STP。Rapid PVST+ 的交換器接到傳統的鄰居，那個埠顯示 `P2p Peer(STP)`：新的 Root Port 照樣馬上轉送，Designated 埠等不到對面的 agreement，退回用計時器。`spanning-tree vlan <清單> hello-time | forward-time | max-age <秒>`：只有根橋的值有用（BPDU 帶著，整棵樹都照它的，`show spanning-tree` 的 Root ID 那一段是實際在用的、Bridge ID 那一段是自己設定的），沒有 PortFast 的埠等的也是 2 × 根橋的 forward delay。`spanning-tree uplinkfast`（Root Port 斷線時備援的上行埠直接轉送，優先權變成 49152）、`spanning-tree backbonefast`（每一台都開，間接的故障不用等 max age）只有傳統模式用得到，Rapid PVST+ 設了會顯示 enabled but inactive；`show spanning-tree uplinkfast | backbonefast`。封包擷取裡的 BPDU 跟著模式變：設定 BPDU（版本 0）、RST BPDU（版本 2）、MST BPDU（版本 3），每個 hello time 一個，帶著根橋的優先權與計時器，拓撲變更之後一段時間有 TC 旗標。
- **BPDU Filter、Loop Guard 與 BPDU Guard 的預設**：介面上的 `spanning-tree bpdufilter enable | disable`（不送也不收 BPDU，等於那個埠沒有 STP）、全域的 `spanning-tree portfast bpdufilter default` 與 `portfast bpduguard default`（只套在 PortFast 的埠上）、`spanning-tree guard root | loop | none` 與全域的 `spanning-tree loopguard default`（原本是 Root / Alternate 的埠收不到 BPDU 時進入 loop-inconsistent、BPDU 回來自動解除，`%SPANTREE-2-LOOPGUARD_BLOCK / UNBLOCK`）；`show spanning-tree` 標出 `BKN*` 與 `*LOOP_Inc` / `*ROOT_Inc`，另有 `show spanning-tree inconsistentports` 與 `show spanning-tree summary`。連接埠的進階設定與交換器的「安全 / STP」分頁也有這幾個開關。
- **拓撲變更 (Topology Change)**：交換器之間的線或沒有 PortFast 的埠開始轉送、或某個埠被擋下 / 解除時，發現的交換器把 TC 傳遍那個 VLAN，每一台都把那個 VLAN 學到的 MAC 清掉重學（接下來會短暫地泛洪）；PortFast 的埠不發 TC，這也是接電腦的埠要開 PortFast 的原因之一。`show spanning-tree detail` 與 `show spanning-tree vlan <n> [detail]` 看得到拓撲變更的次數、多久以前、從哪個埠收到，以及每個埠的角色、路徑成本、Edge / Loop Guard / BPDU Filter 與 BPDU 的收送數。
- **ICMP Redirect**：路由器收到的封包又要從同一個介面送出去、下一站和來源在同一個網段（例如電腦的預設閘道是 R1，但往研發網段要經過同一個 LAN 上的 R2）：照樣轉送，同時送 ICMP Redirect 告訴電腦以後直接送給 R2。電腦的目的地快取記 10 分鐘（`ip route get <位址>` 標 `<redirected>`、`sudo ip route flush cache`），之後的封包不再經過 R1。介面上 `no ip redirects` 就不送；`debug ip icmp` 印出 `ICMP: redirect sent to …`。
- **漫遊的時間**：用戶端換基地台要掃描（有 802.11k 的鄰近清單 20 ms、沒有就逐一掃描 120 ms）、重新關聯、再建立金鑰（WPA2-Personal 的四向交握 25 ms、WPA3 的 SAE 60 ms、WPA2-Enterprise 重做整個 802.1X 420 ms；開了 802.11r 只要 5 ms）。筆電的「無線網路」分頁顯示最近一次漫遊花了多久、每一段是什麼，超過 150 ms 會提醒通話會斷音；任務可以要求漫遊的中斷在多少毫秒以內。
- **時間型 ACL**：`time-range <名稱>` → `periodic daily | weekdays | weekend | <星期幾…> <hh:mm> to <hh:mm>`，ACL 規則後面加 `time-range <名稱>`；時段外的規則當作不存在（`show access-lists` 標 (inactive)），`show time-range` 看現在是否生效。時間照設備自己的時鐘與時區（`clock timezone`），時段一到自動重算。`absolute [start <hh:mm> <日> <月份> <年>] [end …]` 是一段固定的日期時間（一個時段最多一條，再下一次是換掉；`no absolute` 拿掉）；absolute 和 periodic 都有的時候，periodic 只在 absolute 的期間裡才算。ACL 分頁最下面的「時段 (time-range)」卡片可以新增、刪除時段與裡面的每一行，並顯示現在是否生效與設備自己的時間。
- **ACL 的埠條件**：延伸 ACL 與 IPv6 ACL 的埠除了 `eq`（後面可以寫好幾個埠，最多 10 個），還有 `neq`、`gt`、`lt`、`range <小> <大>`，來源埠與目的埠都可以寫（`permit tcp any gt 1023 any eq 22 443`、`deny udp any any range 33434 33534`），埠可以寫名稱（`www`、`domain`、`bgp`…）。圖形介面的「埠」欄位用同樣的條件：`443`、`80,443`、`1024-65535`、`>1023`、`<1024`、`!23`，寫得比較長時欄位會換到第二行放寬；來源埠在每一條規則的「進階」裡。NAT、政策路由、QoS 的分類、Zone-Based Firewall 用到的 ACL 也是同一套比對。`show access-lists [<名稱或編號>]`（`show ip access-lists` 也可以）列出每一份 ACL —— 掛在介面上的、還沒掛的、編號的與標準的（`Standard IP access list`，網段寫成 `wildcard bits`）；同一份掛在好幾個介面上只列一次，命中次數是加起來的。`clear access-list counters [<名稱>]`、`clear ipv6 access-list [<名稱>]` 把命中次數歸零；ACL 模式裡 `no <序號>` 之外也可以 `no permit … / no deny …` 用內容刪掉那一條。IPv6 ACL 的 ICMP 類型多了 `time-exceeded`（`hop-limit`）、`port-unreachable`、`no-route`、`no-admin`：擋在回程的介面上，traceroute 那一站就變成 `* * *`、或到了也不知道。
- **established 與 Reflexive ACL**：`permit tcp any any established` 只比對有 ACK / RST 的 TCP（連線的回應，不含主動連線的 SYN）。具名的延伸 ACL 可以寫 `permit <協定> … reflect <名稱> [timeout <秒>]`：封包離開時記下一筆位址與連接埠反過來的暫時規則；另一個方向的 ACL 寫 `evaluate <名稱>` 比對，只有自己先送出去的連線（TCP、UDP、ICMP）的回應進得來。暫時規則閒置 300 秒消失（`ip reflexive-list timeout <秒>` 改預設值），`show access-lists` 的 `Reflexive IP access list` 列出每一筆與剩下的秒數。ACL 分頁每一條規則的「進階」可以設 established（只有 tcp）、reflect 的名稱與 timeout（只有 permit）、time-range；有 reflect 之後，每個方向多一個「evaluate」按鈕，evaluate 那一列會列出目前的暫時規則與剩下的秒數。和 CLI 寫的是同一份設定。
- **NAT Virtual Interface (NVI)**：介面上 `ip nat enable`（取代 inside / outside），規則寫成 `ip nat source static <內部> <公用>` 與 `ip nat source list <ACL> interface <介面> overload`。進出兩個 NVI 介面的封包都照規則轉換，所以內部的人連公用位址（NAT hairpin）也通：目的換成內部位址、來源換成路由器的公用位址，伺服器的回應才會回到路由器。兩邊都要 `ip nat enable` 才會轉換；`show ip nat nvi translations` 看轉換表。
- **FortiGate 的 VIP 與 hairpin**：`config firewall vip` 的 `set extintf <介面> | any`：指定介面時只轉換從那個介面進來的封包，內部的人連公用位址不會轉換；any 才會（還要一條 internal → dmz 的政策放行）。伺服器和用戶端在同一個介面時，internal → internal 的政策要開 NAT，來源換成防火牆的位址，伺服器的回應才會回到防火牆。用戶端收到的回應如果不是來自剛才連的位址（伺服器直接回給用戶端），會被當成不認得的封包丟掉。
- **帶外管理埠與 Mgmt-vrf**：Catalyst 9300 多了管理埠 Gi0/0，出廠就在 Mgmt-vrf 裡（不是交換埠、不能換到別的 VRF）。它有自己的路由表：`ip route vrf Mgmt-vrf 0.0.0.0 0.0.0.0 <閘道>`、`ping vrf Mgmt-vrf <IP>`；交換器送出的回應照來源位址所在介面的 VRF 查路由。交換器自己的管理流量預設照全域的路由表走，伺服器在管理網路時要指定 `ip tftp source-interface GigabitEthernet0/0`（`ip ftp source-interface` 同理）、`logging host <IP> vrf Mgmt-vrf`、`ntp server vrf Mgmt-vrf <IP>`。
- **IOS XE 的 install 模式**：Catalyst 9300 出廠就是 INSTALL 模式，從 `bootflash:packages.conf` 開機（`dir bootflash:` 看得到一個個 .pkg）。`install add file bootflash:<bin>` 把映像檔解開成套件（狀態 I）、`install activate` 改寫 packages.conf 並重新開機（U：還沒確認、auto abort 計時器在跑）、`install commit` 確認（C），也可以一行 `install add file … activate commit`。解開的套件和 .bin 差不多大，空間不夠會失敗；`install remove inactive` 刪掉沒在用的套件、.bin 與舊的 packages.conf。`show install summary`、`show version` 最後的 INSTALL / BUNDLE。
- **多點傳送與 IGMP snooping**：主機可以送出多點傳送的串流（IPTV、數位看板：固定速率的 UDP，不會因為塞車而讓路），電腦在「多點傳送」分頁加入群組（IGMP Report，`ip maddr` 看得到）。非網管型的交換器、或關掉 snooping 的交換器把它當廣播送往整個 VLAN；Catalyst 的 IGMP snooping 出廠就開著，但 VLAN 裡要有 querier 定期詢問（`ip igmp snooping querier`，交換器在那個 VLAN 要有 IP），表項才不會過期。`show ip igmp snooping`、`show ip igmp snooping groups`、`show ip igmp snooping querier`；被串流佔掉的頻寬算進每一段線路，iperf 與背景流量只拿得到剩下的，流量熱圖也看得到。
- **多點傳送與 Wi-Fi**：串流送到基地台時，無線上要用最低的基本速率送給每一台（5 GHz 6 Mbps、2.4 GHz 1 Mbps），一道 8 Mbps 的串流就能佔掉整台基地台的空中時間，所有用戶端都變得很慢（iperf 的說明會寫出來，基地台的「無線電」分頁也有提醒）。上游用 IGMP snooping 擋掉沒人看的串流，或在基地台打開「多點傳送轉單點傳送」：只送給有加入的用戶端、用它們各自的速率。
- **Wi-Fi 的空中時間與最低資料速率**：無線是大家輪流用的，容量是「時間」。基地台的「無線電」分頁多了「最低資料速率」（1 / 6 / 12 / 24 Mbps；沒設的時候 2.4 GHz 是 1 Mbps、5 GHz 是 6 Mbps）。信標用最低資料速率送，每個 SSID 每秒十次：1 Mbps 時一個 SSID 佔掉 2.6% 的空中時間、12 Mbps 時只有 0.4%，同頻道的鄰居基地台的 SSID 也算在內。固定速率的流量（攝影機的影像）佔掉的時間是「流量 ÷ 實際吞吐量」，實際吞吐量大約是連線速率的一半：連線速率 2 Mbps 的設備要送 2 Mbps 的影像，自己送不完，也把整台基地台的時間用光。其他用戶端的 `iperf3`、傳檔與速率的目標只拿得到剩下的時間，說明會寫出誰佔了多少；「無線電」分頁列出每個頻段的信標與各台用戶端的佔比。撐不到最低資料速率的用戶端連不上來（它的網路設定分頁會寫原因）。型錄多了舊型的無線攝影機：只有 2.4 GHz 的 802.11b/g/n，訊號弱的時候連線速率退到 2 Mbps；它也有網路孔，接了線就以有線優先、Wi-Fi 自動關閉。
- **PIM（跨網段的多點傳送）**：`ip multicast-routing [distributed]`、介面上的 `ip pim sparse-mode | dense-mode | sparse-dense-mode`、`ip pim rp-address <IP>`。接收端在別的網段時，它的閘道照「往來源的單點傳送路由」一站一站往回加入 (RPF)：每一台都要開 multicast-routing、經過的介面都要有 PIM（兩端才是 PIM 鄰居），sparse-mode 的每一台要設定同一個 RP；任何一站不對，接收端的「多點傳送」分頁會寫出卡在哪裡。開了 PIM 的介面也是那個網段的 IGMP querier（交換器的 snooping 因此有效）。`show ip mroute`、`show ip pim neighbor`、`show ip pim interface`、`show ip pim rp mapping`、`show ip igmp groups`。
- **Active Directory 與 LDAP**：伺服器可以當網域控制站（「Active Directory」分頁：使用者、群組、停用、LDAPS 憑證）。FortiGate 的 `config user ldap`（server、port、cnid、dn、type、username / password 是 bind 用的服務帳號、secure ldaps）與 `config user group` 的 `set member "<LDAP 伺服器>"` + `config match`（server-name、group-name 對應 AD 的群組）。SSL-VPN 登入時：連得到 389 / 636 → 服務帳號 bind → 在 dn 底下用 cnid 找使用者 → 沒有停用 → 密碼 → 群組，任何一步失敗，用戶端的 VPN 分頁會寫出原因。FortiGate 本機的帳號優先，不在群組成員裡的本機帳號不能登入。
- **郵件 (SMTP)**：伺服器可以當郵件伺服器（「郵件伺服器」分頁：網域、信箱、寄不出去的佇列與原因），員工的電腦有「郵件」分頁設定寄件伺服器、寄測試信。信的路徑：員工用 TCP 587 交給公司的伺服器 → 收件人在自己的網域就放進信箱，否則查收件人網域的 MX、用 TCP 25 交給對方；外面寄進來的信從網際網路上別家公司的郵件伺服器連到我們 MX 的公用位址。退信的原因照 SMTP 寫：550 User unknown、Relaying denied。任務可以檢查「這封信寄不寄得到」。
- **中繼 CA 與憑證鏈**：網站的憑證可以由中繼 CA 簽發（公司的 Corp Issuing CA，根是 Corp Root CA；公開 CA 的 DigiCert 中繼）。網站的「網站」分頁有「一起送出中繼憑證（完整的憑證鏈 fullchain）」：沒有送的話，瀏覽器會照 AIA 自己去下載中繼憑證所以正常，OpenSSL（終端機的 curl、伺服器上的程式）會失敗；任務可以要求用戶端不自己下載 (strict)。
- **設定檔裡的密碼**：`enable password` 與 `enable secret`（兩個都有時 secret 優先）、`username … password` 與 `username … secret`、line con 0 / vty 的 `password`。可逆的密碼在沒有 `service password-encryption` 時以明文出現在 running-config，有的話是 type 7（只是遮住）；關掉 service password-encryption 之後，已經是 type 7 的不會變回明文。`security passwords min-length <n>`：之後設定的明文密碼太短就拒絕（% Password too short）。
- **IOS 的 PPPoE（Dialer）**：實體介面 `pppoe enable group global`、`pppoe-client dial-pool-number <n>`；`interface Dialer<n>` 底下 `ip address negotiated`、`encapsulation ppp`、`dialer pool <n>`、`ppp chap hostname` / `ppp chap password`（或 `ppp pap sent-username … password …`）、`mtu 1492`、`ip nat outside`、`ip tcp adjust-mss 1452`；`ip nat inside source list … interface Dialer1 overload`、`ip route 0.0.0.0 0.0.0.0 Dialer1`（點對點，不用下一站）。`show ip interface brief` 的位址顯示在 Dialer（IPCP），實體介面是 unassigned。圖形介面設定的 PPPoE，running-config 也會寫成 Dialer1。
- **ESXi 的 NIC teaming**：vSwitch 有 vmnic0、vmnic1 兩張上行，預設依虛擬埠輪流分配（Route based on originating virtual port），每台 VM 與 vmk0 固定走一張；那張斷線就改走另一張，也可以把一張設成備用 (standby)。vSwitch 不在上行之間轉送（不用 STP、不用 LACP），從上行收到的廣播只交給固定走那張的 VM。「虛擬交換器」分頁的「上行」卡片看得到每張上行的連線與哪些 VM 走它；負載平衡也可以改成 IP hash：兩張上行綁成一條靜態的 EtherChannel，交換器那一端要 channel-group … mode on（標準 vSwitch 不會 LACP）。
- **負載平衡器（F5 BIG-IP）**：每個埠一個 self IP，預設閘道在「路由」分頁。Virtual Servers（VIP:埠 → pool、SNAT None / Auto Map、source_addr persistence）、Pools（Round Robin、Least Connections，成員 Enabled / Disabled / Forced Offline，每個成員的狀態與原因）、Monitors（內建 tcp、http、https、gateway_icmp，自訂 http monitor 的 Send / Receive String）。BIG-IP 替 VIP 回應 ARP，不屬於任何 virtual server 的流量預設拒絕；沒有可用的成員就重設連線。網站伺服器可以設定 HTTP 狀態碼（壞掉的應用程式回 500），curl 看得到；任務目標 `http` / `https` 會檢查狀態碼，`tries` 可以連續測好幾次（每次可能分到不同的伺服器）。 「tmsh」分頁：`show ltm virtual | pool [members]`、`list ltm virtual | pool | monitor`、`modify ltm virtual … source-address-translation { type automap }`、`modify ltm pool … monitor …`、`create ltm monitor http … recv "200 OK"`。
- **交換器堆疊（Catalyst 9300 StackWise）**：兩台成員是一台交換器（Gi1/0/x、Gi2/0/x，一份設定、一個 STP bridge）。Active / Standby 的角色、優先權（`switch N priority`）、成員故障時它的埠全部斷線、Standby 接手；跨成員的 EtherChannel。`show switch [detail | stack-ports]`、`show redundancy`；「堆疊」分頁可以模擬拔掉某台成員的電源、堆疊線鬆脫。
- **Wi-Fi 7 與基地台的效率設定**：型錄多了 Wi-Fi 7 的三頻基地台（UniFi U7 Pro，2.5GbE 上行）、2.5GbE PoE+ 交換器（TP-Link TL-SG3210XHP-M2）、Wi-Fi 7 筆電、只看訊號挑頻段的舊筆電、只有 2.4 GHz 的 IoT 閘道與舊型手持掃描器。Wi-Fi 7 的基地台「無線電」分頁可以把 6 GHz 開到 320 MHz（連線速率約 5.8 Gbps）、打開 MLO（用戶端同時連 6 GHz 與 5 GHz，速度相加；SSID 要是純 WPA3）；每台基地台都有 band steering（只看訊號挑頻段的雙頻設備，5 GHz 夠好就推過去）、airtime fairness（一直在送的設備最多用平均分的那一份空中時間，其他人用不完的才給它）、OFDMA（關卡放進來的一大群用戶端，例如會議室的 40 支手機，各自搶頻道時效率很低；打開之後 Wi-Fi 6 的手機一起傳）。「無線電」分頁寫出每個頻段幾台用戶端在搶、剩多少時間在傳資料，空中時間的說明多了 airtime fairness 的上限。速度再快也看上行：從 NAS 到基地台的路上任何一段是 1 Gbps 就只剩 1 Gbps。
- **Cisco SD-WAN**：型錄多了 controller mode 的 Catalyst 8300 與三種控制器（Validator、Controller、Manager）。控制器的「SD-WAN」分頁：Manager 的 WAN Edge 清單（每個序號的 valid / staging / invalid 可以改），每台 Edge 的控制連線與 BFD 的狀態。控制連線、BFD 與 IPsec 都真的走網際網路（UDP 12346），OMP 的路由放進服務 VPN，封包追蹤看得到外層從 TLOC 到 TLOC。
- **Cisco SD-Access**：Catalyst 9300 跑 `router lisp`，Catalyst Center 多了「SD-Access」分頁：Fabric（每台節點的角色、LISP session、註冊了幾個端點、重新佈建）、Host Onboarding（edge 的埠指定給 IP pool）、Group-Based Access Control（來源群組 → 目的群組的矩陣，部署到每台 edge）、Virtual Network 與 IP pool。佈建是控制器真的用 SSH 把整份設定推下去。Edge 向 control plane 註冊端點（TCP 4342，金鑰要對），查不到的目的地先送 border（PETR），封包用 VXLAN 帶著 SGT 送到對方 edge，在出口的 edge 照群組政策放行或丟掉；border 的 IP pool 是 LISP 的 Null0 路由，經過交接 VLAN 接 fusion router 的共用服務。
- **Cisco ACI**：型錄多了 ACI 模式的 Nexus 93180YC-FX（Leaf）、9332C（Spine）與 APIC。APIC 的「APIC」分頁：Fabric（Fabric Membership、Nodes Pending Registration 填 Node ID 與名稱註冊、Leaf ↔ Spine 的線）、Tenants（VRF 的 enforced / unenforced、Bridge Domain 與 subnet、EPG 的 domain、static port（部署了沒有、為什麼沒有）、provided / consumed contract，contract 的 subject 與 filter、filter 的 entry）、Access Policies（VLAN pool 的 encap block、physical domain、AAEP、policy group、interface profile 的 port selector、switch profile）、Faults（F0467 的原文與怎麼修）；「CLI」分頁是 APIC 的 bash。Leaf / Spine 的「CLI (ACI)」只能 show。轉送真的經過 Spine 的 iVXLAN，EPG 之間照 contract 編出來的 zoning rule 放行；同一個 BD 裡橋接到別台 Leaf 的封包不算一站（TTL 不變，`traceroute` 一站就到）。
- **Cisco UCS**：型錄多了 UCS 6454 Fabric Interconnect（一對 FI-A、FI-B）與 B200 M6 刀鋒。FI 的「UCS Manager」分頁：設備（每片刀鋒的狀態：OK、Unassociated、Config Failure、沒有電）、服務設定檔（關聯到哪一片刀鋒、vNIC 的 fabric / VLAN / MAC、vHBA 的 VSAN / WWPN、SAN 開機的目標與結果）、LAN（LAN cloud 的 VLAN、vNIC 範本的 VLAN 與 native）、SAN（每個 fabric 的 VSAN、vHBA 範本、MAC 與 WWPN 集區的用量）。FI 是 end-host mode：伺服器埠依 vNIC 帶 VLAN，上行之間不轉送、不跑 STP；FC 上行是 NPV，刀鋒的 vHBA 用 FDISC 登入 MDS。刀鋒從 SAN（或本機的磁碟）開機成功，作業系統的位址才會出現。vNIC 範本可以開 fabric failover：那台 FI 重新開機或上行全斷時，vNIC 帶著同一個 MAC 改走另一台 FI（要另一台的上行帶得到同樣的 VLAN）。UCS Manager 還有「韌體」與「備份」：兩台 FI 的角色（primary / subordinate）與版本、Install Infrastructure Firmware（Auto Install：subordinate 先自己重開，大約十分鐘，primary 的重新開機在 Pending Activities 按 Reboot Now 才開始，primary 換到另一台）、主機韌體套件與 default 維護政策（Immediate 立刻重開伺服器、User Ack 放進 Pending Activities）、升級期間監看主機對每個服務設定檔的 ping 紀錄；Password Encryption Key、Backup Configuration（Full state、All configuration、System、Logical，從 FI 的 mgmt0 用 SCP 傳到備份伺服器，失敗時是 End Point Timed Out）與 Backup Operations。
- **Cisco Intersight Managed Mode**：型錄多了 IMM 的 UCS 6454 FI、X210c M7 compute node 與 C220 M7（VIC 1457 四個埠）。FI 的「Device Console」：Device Connector 的狀態（連不到時說原因）、Device ID 與 Claim Code（可以複製）、兩台 FI 的序號與角色；FI 的 CLI 是唯讀的（`connect nxos`、`connect local-mgmt`）。網際網路上有 Intersight（svc.intersight.com），維運筆電的「Intersight」分頁：Targets（claim）、Servers（發現的伺服器與 Discovery failed 的原因、每台 FI 的埠角色與對面接的設備）、Profiles（domain profile 與 server profile：指定、部署、狀態 OK / Not Deployed / Inconsistent / Failed，每個 vNIC 的 MAC 與 Veth 的狀態）、Policies（VLAN policy、port policy 的埠角色、Ethernet Network Group、LAN connectivity 的 Switch ID 與 failover）、Pools（MAC pool 的分配）。部署了的 profile 才會決定 FI 的 VLAN 與埠、伺服器的 vNIC；vNIC 的 VLAN 不在上行是 ENM Source Pin Fail，開了 failover 的 vNIC 在主要的 FI 不通時改走另一台。X 系列與 C 系列伺服器的「網路設定」上方有說明卡（Intersight 裡的名稱、每個 vNIC 的狀態、作業系統的位址）。
- **Fibre Channel 的儲存網路**：型錄多了 Cisco MDS 9148T / 9132T（FC 交換器）、有兩張 FC HBA 的 Dell R760、NetApp AFF A400（FC 陣列）。FC 的埠接光纖、沒有 IP，是獨立的模型：登入（FLOGI，NPV 交換器用 FDISC 轉給核心）、VSAN、fabric 與名單（FCNS）、zoning（生效中的 zoneset）、陣列的 LUN masking，決定主機的每一張 HBA 看得到幾條路徑。MDS 用 CLI 設定，「Fibre Channel」分頁看埠的角色與登入；主機的「網路設定」有 HBA 卡片（pWWN 與為什麼沒有路徑），陣列有「LUN」分頁可以改 igroup。
- **EVPN 的 ESI 多重歸屬**：兩台 Nexus 的同一個 Port-channel 設一樣的 ethernet-segment 與 system-mac，下面的交換器就把兩條線綁成一個 Port-channel（不需要 peer-link）；同一個 ES 的成員選出 DF 負責把 VXLAN 收到的廣播送進 ES，從同一個 ES 的另一台收到的不再送回去。
- **三相 PDU 與八卡 GPU 節點**：機櫃的 PDU 是三相，插座照相位分組（1 – 8 L1、9 – 16 L2、17 – 24 L3）。設備的「電源」分頁可以指定每個電源供應器插在第幾個插座，旁邊顯示這個插座的電流；每一相各自算電流，任何一相超過每相的額定（例如 32 A）斷路器就跳，即使總負載只有三成。機櫃立面圖顯示每一相的電流。型錄多了 Dell XE9680：八張 GPU、八張 400G 的後端網路卡、六個 2800 W 電源供應器（三個就供得起，3 + 3）、6U。
- **GLBP 的權重與 FortiGate 叢集進階**：GLBP 可以依權重分配主機（weighted），weighting track 扣權重，掉到 lower 門檻以下的 AVF 不再轉送、立刻交給別台（介面卡片顯示權重與門檻）。FortiGate 的 heartbeat 可以經過交換器（兩台的埠要在同一個 VLAN）；保留的管理介面讓次要機也能直接管理；Active-Active 把要做安全檢查的連線分給兩台處理。開了 IPS、防毒或應用程式控管的流量受 FortiGate 的 Threat Protection 規格限制（60F 約 700 Mbps、100F 約 1 Gbps），iperf3 與背景流量的說明會寫出來。
- **MACsec 與 TrustSec**：交換器之間的線可以用 MACsec 加密（兩端的 key chain 要有一樣的 CKN 與 CAK、加密套件一樣，MKA 才會 Secured）；開了的那一端是 must-secure，MKA 沒有建立之前資料一律丟掉（燈號亮著，ARP 與 DHCP 的說明會寫出原因）。TrustSec：存取交換器依 VLAN 或 IP 分類 SGT，Trunk 兩端 cts manual（接收端 trusted）才把 SGT 帶過去，目的地那一台依「來源 SGT → 目的 SGT」的 SGACL 放行或丟掉；不知道來源 SGT 就是 0（Unknown），規則比對不到。交換器「安全」分頁的「MACsec 與 TrustSec」卡片列出每個埠的 MKA 狀態與 TrustSec 的設定（設定用 CLI）。
- **業者的 DDoS 防護與連線表**：關卡可以在「業者與網際網路」打開「DDoS 防護」分頁（業者給客戶的入口）：Flowspec 規則（目的位址、協定、來源 / 目的埠、traffic-rate：0 丟棄、其他限速），業者只接受目的位址在客戶用 BGP 發布的網段裡的規則；比對得到的不分好壞（寫成整個 /24 連員工查 DNS 的回應都會被丟）；清洗中心把整個網段的攻擊流量濾掉；下面列出業者看到的每一道攻擊在哪裡被處理。FortiGate 的連線表有上限（60F 70 萬筆、100F 150 萬筆）：SYN flood 的半開連線把它塞滿之後，經過它的所有新連線都建立不起來（已經建立的照常）。
- **NGFW 的 DoH、沙箱與郵件過濾**：電腦可以設定瀏覽器的 DNS over HTTPS（主機「網路設定」分頁的「瀏覽器的 DNS」卡片，只能看）：網頁的名稱改用 HTTPS 問 DoH 伺服器，FortiGate 的 DNS 過濾看不到；終端機的 dig、nslookup 照樣用系統的 DNS。應用程式控管可以指定單一應用程式（DNS.Over.HTTPS），擋掉之後瀏覽器退回系統的 DNS；政策開了 deep-inspection 的話，DNS 過濾也解得開 DoH。防毒設定檔可以把病毒碼裡沒有的檔案送到 FortiSandbox（型錄的 FortiSandbox 1000F，FortiGate 用 TCP 514 送）：inline 等結果出來才放行，事後分析先放行、五分鐘後結果出來才擋得住之後的下載。郵件過濾（「安全設定檔」分頁，場景裡有郵件伺服器才出現）：FortiGuard 的 IP 信譽、垃圾信與釣魚網址、DNSBL、自己的允許 / 封鎖清單，動作 tag / discard / pass；郵件伺服器的信箱列出最近的信與被標記的原因。
- **Wi-Fi mesh 與無線橋接**：基地台可以設成 Root（有線上行）或 Mesh（從 5 GHz 接到 root 或另一台 mesh 基地台，多跳），同一個 mesh 網路的金鑰要一樣。回程看兩個方向裡比較弱的訊號，頻道寬度改窄訊噪比比較好；回程沒連上的 mesh 基地台不廣播 SSID。mesh 基地台的 LAN 埠可以接有線設備（無線橋接）。可以用 PoE 電源供應器供電。場景裡的紫色虛線是回程，測速會顯示回程的瓶頸。
- **Nexus 的 vPC**：`feature vpc`、`vpc domain`（peer-keepalive、role priority）、`interface port-channel N` → `vpc N` / `vpc peer-link`。兩台 Nexus 對下面報出同一個 LACP 身分，跨兩台的 Port-channel 兩條都在用；vPC 編號、成員埠設定要一致；peer-link 斷線時 keepalive 通的話 secondary 暫停 vPC（避免 split brain）。`show vpc`、`show vpc peer-keepalive`、`show port-channel summary`。
- **光纖數據機 (ONT)**：出廠是路由模式（自己撥 PPPoE、做 NAT、LAN 發 192.168.1.x），後面再接路由器就是兩層 NAT；「運作模式」改成橋接，數據機沒有自己的 IP，後面的路由器穿過它撥 PPPoE。從外面連進來、沒有連接埠轉發的連線，會說明是在哪一層 NAT 被擋下。
- **UPS**：APC Smart-UPS 1500 供應 A 或 B 路（可以加外接電池組）。「UPS」分頁看負載、停電時撐多久，也可以模擬市電中斷：有 UPS 的那一路靠電池撐，沒有的那一路馬上斷電；負載超過額定就過載停止輸出，電池用完設備就關機。設備的「電源」分頁看得到兩路電的狀態。
- **機櫃的 PDU 與斷路器**：機櫃可以有自己的 A、B 兩路 PDU（三相 415 V，16 / 32 / 63 A：11.5 / 23 / 45.3 kW）。裝在這個機櫃的設備，電源線接 A 路就是接這個機櫃 A 路的 PDU；負載超過額定，斷路器就跳脫，接在上面的電源供應器全部沒電、負載壓到另一路（另一路可能跟著跳）。跳脫之後要先把負載降下來，再到「機櫃立面圖」把它推回去（復歸）；原因沒排除就推回去，設備開機、工作一起來又會跳，畫面會跳通知。機櫃立面圖顯示每一路現在的負載與額定，下方的檢查會算「一路斷電時另一路要扛多少」。
- **400G 與線材的距離**：Nexus 9332D-GX2B 有 32 個 400G 的 QSFP-DD 埠（QSFP28 的線與模組也插得進去，跑 100G）。線材照速率有距離上限：被動銅纜 DAC 在 400G 是 3 公尺（100G 以下 5 公尺）、主動式銅纜 AEC 7 公尺、主動式光纜 AOC 30 公尺；400G 的被動銅纜只超過兩成以內時燈會亮，但一直有 CRC 錯誤。光模組多了 400G-SR8（多模 100 公尺）、400G-DR4（單模 500 公尺，平行光纖）、400G-FR4（單模 2 公里，一對光纖）與 100G-DR；兩端的種類要一樣，平行光纖的 MPO 跳線要用 Type-B。點場景裡的線可以換線材、換光模組、換 MPO 的極性。400G 的埠可以拆成 4 × 100G（`interface breakout module 1 port <n> map 100g-4x`，或「連接埠」分頁的 breakout 卡片）。
- **FEC**：25G 以上的線路兩端要用同一種 FEC，不一致就是線是好的、燈卻不亮。400G 一定是 RS-FEC（關不掉）、100G 預設 RS-FEC、25G 預設 FC-FEC。Nexus：介面底下的 `fec auto | fc-fec | off | rs-cons16 | rs-fec | rs-ieee`、`show interface fec`（設定的與實際在用的）；伺服器：`ethtool --show-fec <網路卡>`、`sudo ethtool --set-fec <網路卡> encoding auto | off | rs | baser`。訓練流量經過有 CRC 錯誤的線路會掉到四分之一（PFC 與 ECN 救不了線路本身的錯誤）。
- **儲存節點、NFS 掛載與 checkpoint**：儲存節點（Dell PowerScale F710：兩個 100G 的資料埠、兩個 25G 的前端埠）匯出目錄，主機把它掛在某個路徑。掛載的位址決定流量從哪一張網路卡出去。訓練工作的 checkpoint 是每台節點一條「能跑多快就跑多快」的寫入流量，和其他流量平分沿路的頻寬；寫一次要幾秒 = 大小 ÷ 速率，寫完之前訓練是停住的。主機的終端機：`df -h`、`mount`（`clientaddr=` 是自己用哪個位址去連）、`cat /etc/fstab`、`nfsstat -m`、`showmount -e <IP>`、`sudo umount <路徑>`、`sudo mount -t nfs <IP>:/目錄 <路徑>`、`dd if=/dev/zero of=/ckpt/test bs=1M count=10000 oflag=direct`（量寫入的速率）。「儲存」分頁：節點看掛載的來源與狀態、這台的 checkpoint 寫多快；儲存節點看匯出的目錄，以及每個資料埠現在有誰在寫。
- **GPU 伺服器的電**：四個 2800 W 的電源供應器（2 + 2），有電的要夠供應整台才會運作；閒置約 1.6 kW、有訓練工作在跑約 5.2 kW。斷電過的設備電回來要重新開機，開機期間只用閒置的電。節點的終端機：`sudo ipmitool dcmi power reading`（BMC 量到的瓦數）、`sudo ipmitool sdr type "Power Supply"`（每個電源供應器的狀態與備援）。
- **vMotion**：虛擬化主機可以新增 VMkernel 介面卡（vmk1…）並啟用 vMotion。「虛擬機器」分頁選目的主機、按「遷移 (vMotion)」：先做相容性檢查（兩台的 vMotion 介面卡真的連一次 TCP 8000、目的主機要有同名的連接埠群組與空的虛擬埠），通過就把虛擬機器搬過去。和 vCenter 一樣只比對群組的名稱，不比對 VLAN。
- **Nexus 的 mgmt0**：Nexus 有帶外管理埠 mgmt0，在 vrf management 裡。NX-OS 的寫法：`vrf context management` → `ip route 0.0.0.0/0 <閘道>`、`interface mgmt0` → `vrf member management` → `ip address <IP>/<長度>`、`logging server <IP> 6 use-vrf management`、`ntp server <IP> use-vrf management`；running-config 也照 NX-OS 的格式。
- **Nexus Dashboard**：ND 的「Nexus Dashboard」分頁列出站點裡的每台交換器（管理位址連不連得到、有沒有在送遙測資料、沒有的話為什麼）與 Insights 的異常清單（Critical / Major / Minor / Warning 的數量，每一筆有種類、影響的設備、內容與建議）。異常只來自有在送遙測資料的交換器：Interface down、Interface MTU mismatch（一條線兩端都要有資料）、BGP 鄰居沒有建立、NVE / VNI / 對端沒有起來。
- **Juniper EX2300（Junos）**：設定都在「CLI (Junos)」分頁。`configure` 進入設定模式，`set` / `delete` 改的是候選設定，`commit` 才生效（`commit check`、`show | compare`、`rollback`、沒 commit 就離開會先問）；`show vlans`、`show interfaces terse`、`show ethernet-switching table`、`show configuration`。Junos 不送 DTP，trunk 預設沒有 native VLAN（`native-vlan-id`，那個 VLAN 也要在 `vlan members` 裡）。
- **nmcli**：Linux 主機的終端機有 NetworkManager 的 `nmcli device status`、`nmcli connection show [eth0]`、`sudo nmcli connection modify eth0 ipv4.method manual ipv4.addresses <IP/長度> ipv4.gateway <閘道> ipv4.dns <DNS>`（只改設定檔；沒寫 /長度是 /32）、`sudo nmcli connection up eth0`（套用到網卡）。
- **MikroTik RouterOS**：hEX 的「Terminal (RouterOS)」分頁：/ip address、/ip dhcp-client、/ip route、/ip firewall nat、/ip dns、/interface、/system identity 加上 print / add / remove / set（名稱=值），可以先切換到選單再下指令；改了立刻生效，/export 看整份設定，/ping 從路由器自己 ping。
- **業者的 MPLS 骨幹**：PE 的 `vrf definition` → `rd`、`address-family ipv4` → `route-target import | export | both`；骨幹介面 `mpls ip`（LDP，兩端都要）；`router bgp` → `address-family vpnv4` → `neighbor <PE 的 Loopback> activate`（自動 send-community extended）、`address-family ipv4 vrf <名稱>` → `redistribute connected | static`。VPN 的封包在骨幹貼兩層標籤，少一段 LDP 就在那一站被丟掉；RT 決定路進哪個 VRF。`show mpls ldp neighbor`、`show mpls interfaces`、`show mpls forwarding-table`、`show bgp vpnv4 unicast all [summary]`、`show vrf detail`、`show ip route vrf`、`ping vrf`。
- **Aruba AOS-CX**：CX 6100 的「CLI (AOS-CX)」分頁：介面是 1/1/1 的寫法（可以用 1/1/1-1/1/4 一次設好幾個埠），`vlan access`、`vlan trunk native`、`vlan trunk allowed`；VLAN 不會自動建（沒建就是 VLAN N does not exist）；`show vlan`、`show interface brief`、`show running-config`、`show lldp neighbor-info`、`show mac-address-table`、`write memory`。Aruba 與 Juniper 只講 LLDP。
- **Metro Ethernet 專線**：電信業者的設備只能看「專線資訊」（EPL / EVPL、對應的 CE-VLAN、MTU、兩端 UNI 的燈號）。EVPL 依 802.1Q 標籤決定送到哪一條 EVC，不帶標籤的訊框丟掉。E-LAN（多點）預設丟掉客戶的 BPDU，可以在「專線資訊」向業者申請 L2PT。
- **配線架**：24 埠 Cat6 配線架是被動元件，前面第 n 孔和後面第 n 孔直接相通：交換器經過它直接連到另一面的設備（燈號、鄰居都是那台）；只接一面就沒有燈號；整條通道超過 100 公尺不通。「配線」分頁替每一孔貼標籤（牆上網路孔的編號）。
- **訊號量測**：上方的閃電按鈕打開量測模式，滑鼠移到地板上就顯示那個位置收到每台基地台的 5 GHz / 2.4 GHz 訊號強度（含牆的衰減），像現場勘測的 App。
- **實體配置**：上方的機櫃按鈕。「機櫃立面圖」是每個 42U 機櫃的前視圖（U1 在最下面）：點還沒上架的設備、再點空的那一格裝上去，點已經裝好的設備可以搬動或下架；「自動上架」把配線架與交換器放上面、伺服器在中間、UPS 放最下面。檢查重的 UPS 有沒有放在下方、每個機櫃的用電佔 16 A PDU 的幾 %、哪些線跨機櫃。桌上型的設備（hEX、FortiGate 60F、NAS）放在層板上。「樓層平面圖」從正上方看整層樓：牆依材質上色、設備、線路（依線材上色）、機櫃的位置，以及 5 GHz / 2.4 GHz 的訊號熱圖（穿牆的衰減照牆的材質算），滑鼠移上去看那一點收到每台基地台的訊號。
- **自由模式畫牆**：左側的「牆與訊號」選一種材質（石膏板、玻璃、磚牆、混凝土、金屬…），在地板上拖曳就畫出一道牆；有牆的時候基地台的訊號畫成熱力圖。
- **Let's Encrypt 與憑證撤銷**：Linux 伺服器的終端機有 `sudo certbot certificates`、`sudo certbot renew [--dry-run]`：HTTP-01 驗證真的從網際網路連到這台的 TCP 80，失敗時顯示 certbot 的錯誤訊息。被撤銷的憑證：瀏覽器查 CRL / OCSP 會擋下，curl 預設不查。
- **UDLD**：`udld enable` / `udld aggressive`（所有光纖埠）、介面 `udld port [aggressive | disable]`；單向的連線（一芯斷了）兩端都開 UDLD 才偵測得到，偵測到就 err-disable（原因 udld），`udld reset`、`show udld [neighbors]`。沒開 UDLD 的話，收不到 BPDU 的那一端會打開轉送造成迴圈（Loop Guard 擋得住）。
- **經過不跑 STP 的交換器**：小交換器、Hub 照樣轉送 BPDU，所以隔著它們的 STP 埠彼此是鄰居：同一台交換器的兩個埠接到同一台小交換器，會收到自己的 BPDU 而擋下一個（Backup）；BPDU Guard 經過小交換器也會觸發；介面上的 `spanning-tree bpdufilter enable` 會讓這種迴圈變成廣播風暴。
- **定時封存**：`archive` 底下的 `time-period <分鐘>` 每隔一段時間自動封存一份 running-config 到 path。
- Cisco 的路由器與交換器有「CLI」分頁：IOS 風格的命令列。`show running-config`、`show startup-config`、`show ip route`、`show vlan brief`、`show interfaces trunk`、`show arp` 等四十多個 `show` 指令用來查看狀態；輸入 `configure terminal` 之後可以直接用指令設定（見下方「CLI 設定指令」），改的和圖形介面是同一份設定。
- FortiGate 防火牆也有「CLI」分頁，用的是 FortiOS 的階層式語法（`config firewall policy` → `edit 1` → `set …` → `next` → `end`）。
- **FortiGate 的 MTU、TCP MSS 與政策路由**：`config system interface` 的 `set mtu-override enable` + `set mtu <68–9216>`、`set tcp-mss <值>`（介面分頁的「MTU 與 TCP MSS」），`diagnose hardware deviceinfo nic <埠>` 看得到 Mtu；政策的 `set tcp-mss-sender` / `set tcp-mss-receiver`（政策分頁的「TCP MSS」）。`config router policy`（路由分頁的「政策路由」卡片）：`input-device`、`src`、`dst`、`protocol`、`start-port` / `end-port`、`gateway`、`output-device`、`action deny`（Stop Policy Routing）、`status`、`move`；比路由表與 SD-WAN 規則都先看，但路由表裡要有經過那個介面、到得了目的地的路才算數（備援線路 distance 比較大時不會生效）；沒有寫 `input-device` 的，FortiGate 自己送的封包也會比對。`diagnose firewall proute list` 列出每一條、命中次數與「現在不算數」的原因。
- 伺服器的「網路設定」分頁可以開啟伺服器角色：TFTP、FTP、SNMP 網管 (NMS)。有 TFTP / FTP 的伺服器多一個「檔案」分頁（備份上來的設定、放在上面的韌體），網管伺服器多一個「網管」分頁（輪詢結果、每條線路的使用率、收到的 Trap）。
- 網站伺服器有「網站」分頁：目前的憑證（CN、SAN、簽發者、有效期間、還有幾天到期），以及產生 CSR 交給 CA 簽發；有內部網站的關卡，電腦的「網路設定」分頁多一張「憑證與時間」（信任的根憑證、自動設定時間）。Docker 主機有「Docker」分頁：容器清單、啟動 / 停止 / 刪除、建立新的容器（映像檔、綁定位址、發佈的連接埠）。路由器的「路由」分頁有 VRF 卡片，介面上可以選 VRF。
- 「路由」分頁的 OSPF 卡片可以切換程序（全域的 `router ospf 1` 與每個 VRF 的程序）、在 VRF 裡建立 OSPF 程序、設定每個區域的種類（一般、stub、totally stubby、NSSA、totally NSSA，以及 default-cost、NSSA 的預設路由與 no-redistribution）；VRF 的介面勾選 OSPF 時，沒有程序會自動建立一個。有 VRF 的路由器，每條靜態路由上面多一列：放進哪個路由表、從哪裡出去（自動、下一站在全域的路由表、或另一個 VRF 的介面：路由洩漏）。BGP 卡片可以加 iBGP 鄰居（同一個 AS），每個鄰居有來源介面 (update-source)、eBGP 的 ebgp-multihop、iBGP 的 next-hop-self 與 route-reflector-client、send-community；下一站查不到的路會列出來提醒。
- 「路由」分頁的 EIGRP 卡片：輸入 AS 啟用、每個介面一個「跑 EIGRP」開關（加一條只涵蓋它的 `network … 0.0.0.0`）與 passive、variance、Router ID，列出鄰居（失聯、還在 Hold time 裡的會標出來，stub 的鄰居標出「不會問它」）與每個介面建不起鄰居的原因（AS、K 值、子網路、驗證）；stub 的下拉選單（connected summary、connected static、receive-only…），named mode 的路由器標出名稱與 wide metric；有路在 Active 時列出它在等哪幾台回覆。「路由」分頁的 IPv6 底下另有 EIGRP for IPv6 的卡片：啟用（AS）、Router ID、程序 shutdown、每個 IPv6 介面一個「跑 EIGRP」開關（named mode 只顯示狀態），列出 link-local 的鄰居與選不出 Router ID 的原因。重分配卡片多了「重分配進 EIGRP」（static / OSPF 自動帶上種子 metric）與 OSPF 收進 EIGRP 的路。
- DNS 伺服器的「DNS」分頁：角色（主要 / 次要）；主要伺服器的 SOA 與區域轉送（區域、serial 與 +1 按鈕、refresh、expire、allow-transfer、notify，列出每台次要伺服器的 serial 跟不跟得上）與 DNSSEC 簽章（KSK / ZSK 的 key tag、簽章還有幾天、自動重新簽章、現在重新簽章）；次要伺服器的區域、主要伺服器的位址、目前的 serial、上一次轉送、立刻重新轉送的按鈕、最近的轉送紀錄與轉送來的記錄（唯讀）。
- 「VLAN」分頁的 VTP 卡片：版本 1 / 2 / 3（沒有網域名稱不能選 3）、版本 3 的 primary server 是誰、「讓這台當 primary server」按鈕（等於 `vtp primary vlan`）、server 上的 VTP pruning 開關、每條 Trunk 被 prune 掉哪些 VLAN；版本 3 的 secondary server 和 client 一樣，VLAN 資料庫只能看、不能新增。
- 「路由」分頁的 RIP 卡片：一鍵啟用 RIPv2、版本（沒有設定 / 1 / 2）、auto-summary、每個主網段一個「跑 RIP」開關（RIP 的 network 只能寫主網段）、passive、送出預設路由，列出學到的路（幾跳、經過誰、還在等 invalid 的）、possibly down 的網段，以及收不到更新的原因（版本、驗證、子網路）。
- IP 電話有「電話」分頁：螢幕上看得到它卡在哪一步（沒電、開機、拿位址、下載設定、註冊），可以撥分機試打、或保持通話，看到 MOS、延遲、抖動、遺失，以及語音沿路經過的每一個佇列。伺服器開啟 CUCM 角色之後多一個「CUCM」分頁（自動註冊、分機）。
- 路由器與 L3 交換器有「QoS」分頁：class-map、policy-map（priority、bandwidth、fair-queue、set dscp、shape 加子政策）、套用在介面，以及一鍵建立「語音優先 + 整形」。
- 電腦與伺服器可以「新增持續傳輸」：一條一直在跑的背景流量（例如每天下午的大量存檔），會和其他連線搶同一條線路的頻寬。
- 網址加上 `?profile=名稱` 會使用另一份獨立的進度，適合多人共用一台電腦。
- 防火牆有「紀錄」分頁，家用路由器與路由器的「狀態」分頁有連線紀錄與 NAT 轉換表；政策與 ACL 規則會顯示命中次數。
- 頂端列的「測驗」是觀念題與子網路速算，「證照」是考試大綱與關卡的對照表。
- 關卡選單最上方的「自由模式」是沙盒：自己擺設備、接線、設定。可以把測試存成「應該要通 / 應該不通」的目標一鍵重跑，也可以把整個拓撲匯出成 JSON 檔再匯入。
- **故障演練**：挑一個關卡（或隨機），從「已經做好」的網路開始，系統隨機改壞 1 – 3 個地方——閘道或遮罩打錯、埠被放錯 VLAN 或被 shutdown、Trunk 少了 VLAN 或變成 access、VLAN 被刪、介面被關或 IP 打錯、靜態路由被刪或下一站打錯、NAT 被關、多了一條只放 ICMP 的 ACL、DHCP / Relay / OSPF 被停用、防火牆政策被停用、Wi-Fi 密碼被改、雲端的路由 / 安全群組 / 彈性 IP 被拿掉。每個故障都先在副本上試過「真的會讓目標失敗」才算數，一台設備最多壞一個地方。可以限時 10 或 20 分鐘，修好之後揭曉被改壞的地方；提示會依序指出是哪台設備。
- **模擬考**：CCNA 或 Network+，20 題 25 分鐘或 40 題 50 分鐘，依考試領域的比重抽題（Network+ 沒有直接標註的題目用 CCNA 的領域對照），部分是隨機產生的子網路計算題。可以標記稍後檢查、跳題；交卷後換算成 1000 / 900 分制，依領域顯示答對率與比較弱的領域，再逐題看解說。
- **評分**：過關時依實際作答時間（畫面在前景、沒有開對話框才算；標準時間是 3 分鐘加上每個目標 1.5 分鐘）、看了幾個提示、跑了幾次完整測試給 S / A / B / C 與分數，關卡選單上顯示最佳等級。設定變更的次數只列出來參考。
- **關卡編輯器**：自由模式的「關卡設計」可以寫關卡名稱、任務說明、提示，指定哪些設備鎖定（玩家看得到、不能設定），然後試玩、存成自訂關卡、或匯出成關卡檔分享；關卡選單的「自訂關卡」可以遊玩、匯出、刪除與匯入。

## 學習輔助

- **知識庫**：按 K（或任務面板上的「知識庫」）打開寬的閱讀視窗：左邊是這一關會用到的觀念與 12 個分類的文章清單，右邊是內文，旁邊列出相關的觀念與「在這幾關會用到」，有搜尋、上一則與同分類的上下篇。想邊看邊做可以按「釘在左側」變回側邊欄（「放大閱讀」再回到視窗），釘不釘會記住。206 則觀念、技術與演算法的說明，分成 12 類（網路基礎、IP 服務、交換與 VLAN、路由、網路安全、VPN 與廣域網路、無線、IPv6、實體層與機房、高可用與維運、自動化雲端與虛擬化、資料中心與 AI 網路）。每一則有一句話的摘要、說明、運作流程或演算法的步驟（STP 選根橋、OSPF 的 SPF、EIGRP 的 DUAL、BGP 挑路、traceroute、最長前綴比對…）、圖（封包欄位、訊息往來、對照表、子網路的 32 個位元）、常見的錯誤、各家設備的指令、相關的觀念與「在這些關卡練習」。最上面是這一關會用到的觀念，也可以搜尋（中文、英文縮寫、關鍵字都可以）。其中 82 則另外有「深入了解」：原理的細節、設計上的取捨、設定範例、驗證用的 show 指令與常見的考點（標題旁有「深入」的標記），閱讀視窗左邊列出這一篇的小節目錄，點一下跳過去；CCNP / CCIE 的主題（BGP community、彙總、CEF、CoPP、uRPF、IPv6 First Hop Security、MACsec、SD-Access、EEM、資料格式、Python、實作考試的策略）各有一篇；「資料中心與 AI 網路」這一類有二十篇：Clos 架構與超額訂閱、資料中心裡的 BGP、ECMP 與雜湊、EVPN、AI 叢集的四張網路、RDMA 與 RoCEv2、PFC、ECN 與 DCQCN、rail 的設計、InfiniBand 與乙太網路、400G / 800G 的線材與光模組、AI 機櫃的電力與散熱、DPU、遙測、儲存網路、大規模的維運、Fibre Channel 的儲存網路、Cisco UCS 與服務設定檔、Nexus Dashboard、NX-OS 和 IOS 哪裡不一樣。 名詞連結會看上下文：同一個詞在別的意思下出現時不連、或連到對的那一則（「VLAN 20 RD」的 RD 是部門名稱不是 MPLS 的 route distinguisher、NAT 那一關的「位址池」是 NAT 的不是 DHCP 的、光功率的 dBm 連到收發器、用連字號接起來的設備名稱與政策名稱裡的縮寫不算名詞），規則在 `src/data/kb/context.js`。「這一關用到的觀念」只列真的相關的：關卡的標籤對得上、學習卡的標題提到、或內文好幾段都提到；一個標籤對到好幾則觀念時（AI、TTL、community、MTU、revision、route-target）要內文也提到才算。每一關的清單都逐一看過：算出來的結果不對時，關卡可以自己修正 —— `kbAdd`（這一關確實在用、但標籤和文字都對不上的觀念）與 `kbDrop`（文字裡提到好幾次、但只是劇情的一部分）；關卡的每一個標籤都要對得到文章，測試會檢查。關卡用得到、原本沒有文章的主題另外補了 23 篇（NX-OS 和 IOS 哪裡不一樣、不同廠牌的命令列、OSPFv3、路由協定的驗證、route-map 與路由過濾、動態路由協定怎麼選、備援與單點故障、頻寬延遲與吞吐量、IP 位址衝突、家用路由器與雙重 NAT、WAN 線路的種類、VoIP、網路攝影機與 NVR、TFTP / FTP / SCP、DNSSEC / DoH / DoT、LDAP 與 Active Directory、威脅與弱點、密碼政策與多因素驗證、Wi-Fi 的世代、網路文件、變更管理、雲端的服務與部署模型、AI 與機器學習在網路維運）；早期只有一兩段的 72 篇補上了說明、常見的錯誤、指令與對照表，現在每一篇都有「常見的錯誤」與相關的觀念。
- **名詞連結**：關卡說明、學習筆記與提示裡提到的觀念有點狀底線，滑鼠移上去看一句話的摘要，點一下在知識庫打開完整的說明（提示視窗會自動關掉）。右側的學習筆記下面另外列出這一關用到的觀念。
- **新手導覽**：第一次進第 1-1 關會一步一步帶著做（接線 → 點設備 → 設定 IP → 執行測試），每一步看遊戲真正的狀態自動前進；「說明」裡可以重看。
- **關卡選單**：左邊是 22 章的導覽與每一章的進度（點一下跳到那一章，捲動時標出目前的位置），上面可以搜尋（關卡名稱、主題、標籤，符合的標籤排到卡片最前面）、只看未完成或已完成；左上角的「接著做」直接進下一個還沒完成的關卡。每張卡片標出依目標數估計的時間。
- **學習路線**：關卡選單左邊切到「學習路線」。九條依目的排好順序的路：新手入門、CCNA 重點（照考試大綱的六個領域）、故障排除實戰、網路安全、廣域網路與 VPN、資料中心與雲端、無線網路、維運與自動化、CCNP / CCIE 進階（OSPF 多區域 → EIGRP 與重分配 → BGP → 通道與 DMVPN → MPLS L3VPN → 園區高可用 → 側錄、CoPP 與 EEM → 多張工單的總驗收）。「資料中心與雲端」那一條多了大型機房與 GPU 叢集的階段。每條分成幾個階段，標出進度與「接著做」的那一關；同一關可以出現在好幾條路線裡，進度共用。
- **觀察題**：任務目標除了「連得通」，還可以是「看懂了沒」。點目標作答：單選、複選，或填 MAC 位址、IP、埠名、數字（MAC 不管分隔符號與大小寫，`GigabitEthernet0/6`、`gi 0/6` 都算同一個埠）。正確答案是從目前的網路算出來的；每個錯的選項有自己的說明，填空題會認出常見的錯誤答案（例如填了第一段的 MAC）。第 18 章「封包實驗室」整章都是這種關卡。
- **2D 邏輯拓撲圖**：頂端列的按鈕切換（T 鍵）。每台設備用網路圖慣用的符號（路由器、交換器、L3 交換器、防火牆、基地台、伺服器…）加上位址；線上兩端的埠與 VLAN；Access 埠的線照 VLAN 上色（左下角的圖例列出每個 VLAN 的顏色與名稱，可以關掉）、Trunk 畫粗；同一對設備之間的好幾條線會錯開。線路狀態、無線與虛擬連線、VPN 通道，以及最近一次測試走過的路徑。執行測試時封包也在 2D 圖上跑，旁邊標著協定（ARP 廣播、ICMP 請求、TCP 443 · SYN…），到站的設備閃一下。滾輪縮放、拖曳平移、雙擊回到全圖，點設備開啟設定。
- **3D 場景的標示**：設備的名稱標籤前面是設備種類的圖示（顏色代表狀態）；封包動畫的每一段都標出協定、埠號與三向交握的步驟；失敗原因的說明泡泡不會跑到兩側面板底下；設備擠在一起、完整的標籤會互相蓋住時只留名稱，還是蓋住就連圖示也收起來；位址在選取或滑鼠指到時顯示。小螢幕或面板拉得很寬時，鏡頭會拉遠到設備與標籤都在兩側面板之間（滾輪可以再拉近）。
- **文件產出**：2D 拓撲圖上方的「匯出圖片」把目前的拓撲圖（含位址、標註與關卡名稱）存成 SVG（向量，可以用 draw.io、Visio、Inkscape 再修改）或兩倍解析度的 PNG；「IP 位址表」列出每台設備每個介面的位址、網段、來源（固定 / DHCP）、預設閘道、VLAN、VRF 與說明，另有網段摘要，可以複製後直接貼到試算表或下載 CSV（Excel 打得開的 UTF-8）。
- **流量熱圖**：2D 拓撲圖上方的「流量熱圖」把每條線照目前的使用率上色（綠 < 40%、黃 < 70%、橘 < 90%、紅），越忙畫得越粗，線的中間標出 Mbps 與百分比；背景流量、攝影機的影像、iperf 都算在內，一眼就看得到瓶頸在哪一段。 RDMA 的訓練流量也算在內。線很多的時候（例如 Leaf 與 Spine 之間的全網狀）只標使用率，數字會自動錯開，流量看滑鼠停在線上的說明。 使用率是照線路的標稱速率算的：TCP 把一條線跑滿大約是 94%。
- **連線有沒有被切斷**：背景流量原本走的某一段線路斷了（設備關機、重新開機、介面被關掉、線被拔掉），或整條不通了，就記一筆「被切斷」；先把流量引走（路由改走別條，原本的線路都還在）不算。`reload` 的時候如果還有流量經過這台，CLI 會列出被切斷的是哪幾條；關卡用它檢查「維護之前有沒有先引流」。
- **參考解法**：提示都看完之後可以看參考解法改了哪些地方（Cisco 設備是 running-config 的差異），或讓它示範一次：重置、套用、自動跑一次測試，示範不計星。
- **錯題本**：測驗、過關小考、模擬考答錯的題目照間隔重複排程（1 → 3 → 7 → 14 → 30 天），頂端列的「測驗」會顯示到期的題數。

## 模擬時間

所有設備共用一個時鐘（場景上方的 `T+00:00:00`），以下這些事情都要「等」，等待期間測試會失敗並說明還在等什麼：

| 項目 | 時間 | 說明 |
| --- | --- | --- |
| STP 邊緣埠 | 30 秒 | 連線後先 listening 15 秒、learning 15 秒才轉送（2 × 根橋的 forward delay）；開了 PortFast 的埠立刻轉送。等待中的網路線會閃橘色 |
| 交換器之間的連線 | 2 秒 | 兩端都跑 Rapid STP，用提議 / 同意快速收斂；有一端是傳統的 PVST+ 就要 30 秒 |
| 傳統 PVST+ 的備援埠接手 | 30 / 50 秒 | 直接的故障 2 × forward delay；間接的故障先等 max age（20 秒）。Rapid PVST+ 馬上接手 |
| OSPF 鄰居建立 | 點對點約 4 秒；乙太網路 40 秒 | 乙太網路上第一次要等 DR 選舉 (Wait timer) 才會交換路由；網段上已經有 DR 時，新加入的路由器約 6 秒就 FULL。MTU 不一致會卡在 EXSTART。point-to-multipoint 不選 DR，和點對點一樣幾秒就 FULL（Hello / Dead 是 30 / 120） |
| OSPF 鄰居失聯 | 40 秒 | 隔著交換器、自己的介面沒有斷的時候，要等 Dead timer 才發現；這段時間封包照舊送往已經不在的鄰居 |
| EIGRP 鄰居建立 | 立刻 | 收到對方的 Hello 就建立，馬上交換路由 |
| EIGRP 鄰居失聯 | Hold time 15 秒 | 介面斷線立刻知道；隔著交換器時要等 Hold time（Hello 5 秒的 3 倍）到期才拆掉，這段時間封包照舊送往已經不在的鄰居 |
| EIGRP 的 Active | 收齊所有鄰居的回覆為止 | successor 斷了又沒有 feasible successor：路拿出路由表，問所有不是 stub 的鄰居；已經停電、Hold time 還沒到的鄰居不會回，要等它的 Hold time 到期，或 3 分鐘後 stuck in active 把它重設（90 秒時先送 SIA-Query） |
| DNS 的次要伺服器 | refresh 1 小時、retry 10 分鐘、expire 一週（照主要伺服器的 SOA） | serial 比自己的大才轉送；主要伺服器開了 notify 的話幾秒內就來拿；一直拿不到超過 expire 就回 SERVFAIL |
| DNSSEC 的簽章 | 30 天 | 沒有自動重新簽章的話，30 天後會驗證的 resolver 一律 SERVFAIL |
| RIPng 鄰居失聯 | expire 180 秒 | 介面斷線立刻知道；隔著交換器、或對方不再送更新時，180 秒後才放棄它報的路（holddown 是 0，馬上接受別條路） |
| RIP 學到新的路 | 立刻 | 設定改了就送 triggered update（真的設備上，沒有變化時每 30 秒才送一次） |
| RIP 鄰居失聯 | invalid 180 秒、flush 240 秒 | 介面斷線立刻知道；隔著交換器時路還指向對方，180 秒後標成 possibly down（holddown，不接受同樣或更差的路），240 秒才清掉、改走別條路 |
| BGP 鄰居建立 | 約 10 秒 | TCP 179 連上之後交換 OPEN 與 KEEPALIVE（Active → OpenSent → Established）；remote-as 寫錯停在 Idle |
| BGP 鄰居失聯 | hold time 180 秒 | 介面斷線立刻知道；線路沒斷、只是 TCP 179 被 ACL 擋住時，要等 hold time 過了才斷，這段時間還顯示 Established |
| VRRP 接手 | 3 秒（三個通告間隔） | Backup 連續沒聽到通告才成為 Master；原本的 Master 回來時立刻搶回。`vrrp <g> timers advertise <秒>` 改間隔，兩台要一樣（或 Backup 設 `timers learn`） |
| HSRP / GLBP 接手 | holdtime 10 秒 | Hello 3 秒、Hold 10 秒；`standby <g> timers 1 3`（或 `msec 200 msec 700`）只要設在 Active，其他台照它的 Hello 用 |
| DHCP 租約 | 預設 1 天 | 過一半時間自動續約；伺服器連不到時，到期前繼續使用，到期後退回 169.254.x.x |
| ARP 快取 | 主機 2 分鐘、防火牆與家用路由器 5 分鐘、Cisco 4 小時 | 逐筆計時，用到就更新；介面斷線時清掉 |
| MAC 位址表 | 300 秒 | 交換器收到訊框才學到來源 MAC，太久沒看到就忘記；斷線或生成樹拓撲改變時清掉。不認得目的 MAC 時會把訊框送往整個 VLAN。HSRP / VRRP 的虛擬 MAC 由 Active 的 Hello 持續更新，換手之後馬上指到新的那一台 |
| NAT 轉換與連線表 | ICMP 60 秒、UDP 3 – 5 分鐘、TCP 關閉後 1 – 2 分鐘 | 依設備種類不同（IOS、FortiGate、家用路由器），可以調整 |
| IPsec 協商 | 2 秒 | 兩端設定好之後要先完成 IKE 才會 Up |
| IPsec 金鑰壽命 | 第一階段 1 天；第二階段 IOS 1 小時、FortiGate 12 小時 | 兩端不同時取較短的，到期自動重新協商，流量不中斷 |
| VPN 對端失聯 | FortiGate 60 秒；IOS 要等金鑰到期 | 這段時間通道還顯示 Up，封包照樣加密送出去然後被丟掉。IOS 設了 `crypto isakmp keepalive` 才會主動探測 |
| NTP 對時 | IOS 約 4 分鐘、FortiGate 立刻 | 每 64 秒輪詢一次；IOS 要連續幾次都正常才採信。伺服器失聯八次輪詢之後失去同步 |
| AP 加入無線控制器 | 約 25 秒 | 輕量型 AP 拿到 IP、找到控制器之後走 CAPWAP Discovery → Join → 下載設定，這段時間不放送 SSID |
| 開機 | Hub 2 秒、家用路由器與 AP 1 分鐘、Cisco 9120 AP 2.5 分鐘、FortiGate 70 – 90 秒、Catalyst 2960 2 分鐘、ISR 3 分鐘、Catalyst 9300 / Nexus 4 分鐘、9800 無線控制器 6 分鐘 | 按下電源或 `reload` 之後，這段時間和關機沒有兩樣 |
| 遠端登入閒置 | IOS 10 分鐘、FortiGate 5 分鐘 | `exec-timeout`、`admintimeout` 可以調整 |
| 檔案傳輸 | 依檔案大小與線路 | TFTP 每送一個 512 位元組的區塊就要等一次確認，速度取決於來回時間，700 MB 的映像檔要二、三十分鐘；FTP 走 TCP，同一條線只要幾十秒。傳輸期間時鐘跟著前進 |
| CDP 與 LLDP | CDP 每 60 秒、holdtime 180 秒；LLDP 每 30 秒、holdtime 120 秒 | 接線的那一刻兩端會立刻通告一次。對面把 CDP 關掉，這一端要等 holdtime 過了才忘記它；LLDP 關掉時會先送一個 TTL = 0 的通告，對方立刻刪除 |
| IP 電話 | 開機約 90 秒，註冊約 8 秒 | 交換器開始供電 (PoE) 才開機；交換器重新開機，電話也跟著斷電重開。已經註冊的電話每 120 秒確認一次 CUCM，連不到才顯示未註冊 |
| SNMP 輪詢 | 60 秒 | 網管伺服器每 60 秒問一次每台設備；使用率是兩次輪詢之間計數器的差值，所以至少要兩次輪詢才看得到 |

關卡裡的交換器已經預先開好 `spanning-tree portfast default`，不用每接一條線就等 30 秒；自由模式的設備是原廠預設值，要自己開。
時間只在遊戲分頁開著、沒有對話框的時候前進。復原 / 重做不會把時鐘倒轉。

有些關卡看不到接線（11-9：線藏在天花板裡，場景與 2D 拓撲圖都不畫線，連接埠只說有插線），要用 CDP / LLDP 與 MAC 位址表自己找出來。

有些關卡有劇本：時間走到某一刻會真的發生事情（例如 12-4「三分鐘後施工挖斷主線、十分鐘後修好」），畫面會跳出通知，網路線的說明也會寫出原因。劇本只跟著時間走，「快轉到收斂」不會為了它特地往前跳；任務裡的故障演練則是在複本上測，隨時都可以按。

## 設備的時鐘與紀錄

- 每台設備有自己的時鐘。Catalyst 2960 沒有硬體時鐘，沒對時的話時間從 1993 年 3 月 1 日算起；路由器與防火牆有硬體時鐘，但會快或慢幾分鐘。`show clock` 前面的 `*` 代表這個時間不可信。
- 對時對的是上游那一台的時間：把一台時間設錯的路由器當成 `ntp master`，下游全部跟著錯。
- 設備會記下發生的事：介面上線與斷線、err-disabled、OSPF 鄰居、VRRP 換手、VPN 通道、IP 衝突、duplex mismatch、有人改過設定、重新開機。紀錄放在記憶體裡（`show logging`），重開機就沒了。
- 設定了 Syslog 伺服器，訊息會用 UDP 514 送過去；伺服器連不到，那一筆就掉了。伺服器（有 Syslog 服務的主機）有一個「Syslog」分頁可以看收到的訊息。
- 紀錄上的時間是設備自己的時間，所以沒對時的設備，紀錄會和別人對不起來。

## 遠端登入

- 從電腦輸入 `ssh admin@10.0.99.2` 或 `telnet 10.0.99.2`，就會登入那台設備的命令列；之後打的每一行都送到對方，`exit` 登出。第一次 SSH 到一台設備要確認它的金鑰指紋，同一個 IP 換了一台設備，用戶端會拒絕連線。
- 這是一條一直開著的 TCP 連線：每打一行指令，封包都要真的走一趟。登入之後閒置太久，設備會自動登出（IOS 預設 10 分鐘、FortiGate 5 分鐘）；如果路上有防火牆，它的連線表可能更早就把這條連線忘了，下一行指令就送不過去。
- 密碼錯三次連線就斷了。設了 `login block-for`（FortiGate 預設就有），短時間內失敗太多次，設備會暫時拒絕所有登入。
- 用 SSH 登入時，紀錄與 debug 的訊息預設不會出現在畫面上，要先輸入 `terminal monitor`。CLI 分頁則相當於接著 console 線，訊息會直接跳出來。

## 維運：備份、韌體與監控

- **設定備份**：`copy running-config tftp:` 把設定存到 TFTP 伺服器（預設檔名是「主機名稱-confg」）。`copy tftp: running-config` 是把檔案的每一行貼進設定模式，等於**合併**：檔案裡沒寫到的設定（例如後來才加的 `shutdown`）不會被拿掉。要整份取代，複製到 `startup-config` 再 `reload`。
- **韌體**：每台 Cisco 設備有 flash（ISR 4000、Catalyst 9300、Nexus 叫 bootflash），裡面放著映像檔、設定與 core dump，空間不夠就複製不進去。下載完用 `verify /md5` 對照原廠公布的值；`boot system` 指定開機的映像檔，存檔再 `reload` 才會換版本。開機時會依序試 `boot system` 列出的檔案：檔案不存在、MD5 不對、平台不符（例如 ISR 4400 的映像檔放在 ISR 4300 上）就跳過，改用 flash 裡第一個能開機的映像檔；一個都沒有就停在 ROMMON，網路完全不通，要在 console 用 `boot` 手動指定。
- **FortiGate 升級**：`execute restore image` 會檢查機型與 MD5，並且要照升級路徑走（例如 7.0 不能直接跳到 7.4）；成功之後自動重新開機。
- **SSH 的前置條件**：要先有不是原廠預設的主機名稱、`ip domain name`，才能產生 RSA 金鑰（至少 768 位元才支援 SSH v2）；SSH 需要帳號，所以 `line vty` 要用 `login local`。原廠的交換器 vty 只有 `login` 而沒有密碼，Telnet 連上之後會立刻被關掉（Password required, but none set）。重新產生金鑰之後，用戶端會發現主機金鑰變了。
- **SNMP**：v2c 用 community 字串（明文），可以綁一個標準 ACL 限制誰能查；v3 有帳號、SHA 認證與 AES 加密，密碼不對就解不開回應。網管伺服器顯示每台設備的名稱、開機時間、版本，以及每個介面的速率、收送使用率與錯誤數的變化。設定了 `snmp-server host` 與 `enable traps` 的設備，在介面斷線 / 上線、重新開機、有人用錯 community 查詢時會主動送 Trap（UDP 162，沒有確認，送不到就掉了）。
- **背景流量**：關卡或玩家可以設定一直在跑的傳輸，它們依路徑上剩下的頻寬分配（小的先滿足，其餘平分，近似 TCP 的公平分享），算進介面計數器；`iperf3`、檔案傳輸會和它們搶同一條線。

## 自動化與雲端

- **RESTCONF**：IOS XE 的設備（ISR 4321 / 4331、Catalyst 9300、9800）用 `ip http secure-server`、`ip http authentication local`、`restconf` 啟用；Catalyst 2960 是 IOS 15、Nexus 是 NX-API，沒有 RESTCONF。主機的「API」分頁像 Postman：方法、網址、Basic 驗證、Accept / Content-Type、JSON 內容（有語法檢查），回應顯示狀態碼與內容，旁邊列出等效的 curl 指令。終端機也可以直接打 `curl -k -u 帳號:密碼 -H "Accept: application/yang-data+json" https://…/restconf/data/…`（`-X`、`-d`、`-i`、`-v`）。請求真的走一趟 TCP 443，路上的 ACL、防火牆都會檢查；改設定時設備的紀錄寫下 `%DMI-5-CONFIG_I`。
- **Ansible**：控制主機（Linux 的提示字元）有「Ansible」分頁：編輯 `inventory.ini` 與 playbook，`--check`、`-v`、`--limit`，也可以在終端機打 `ansible-playbook -i inventory.ini site.yml`。模組有 `cisco.ios.ios_vlans`、`ios_l2_interfaces`、`ios_interfaces`、`ios_l3_interfaces`、`ios_config`、`ios_command`、`ios_facts`、`debug`、`assert`；task 可以用 `register`、`loop`、`when`、`ignore_errors`。每台設備真的用 SSH 登入（帳號密碼、line vty、路由都要對），YAML 的錯誤訊息和真的一樣指出第幾行。
- **Python**：自動化工作站有「Python」分頁（有行號的編輯框、存檔前先檢查語法、「執行」、輸出與結束代碼），終端機也可以 `python3 <檔名>`、`pip list`、`ls`、`cat`。直譯器是 Python 3 的子集：int / float / str / bool / None、list、tuple、dict、f-string（3.12 的巢狀引號）與 `format`、`%`、if / for / while、def（預設值、關鍵字參數）、try / except / finally、with、推導式、呼叫時的 `*` 與 `**`；錯誤照 Python 的格式印 Traceback（每一層的檔名、行號、函式與那一行，最後是例外的種類與訊息），語法錯誤在執行之前就停下來。模組：`json`、`requests`（真的走網路到 IOS XE 的 RESTCONF：自簽憑證的 SSLError、verify=False 的 InsecureRequestWarning、沒有 Accept 標頭回 XML、`raise_for_status()` 的 HTTPError、連不上的 ConnectionError）、`urllib3`、`urllib.parse`、`netmiko`（`ConnectHandler(**裝置)` 用 SSH 登入 IOS，`send_command`、`send_config_set`、`save_config`，帳密錯是 NetmikoAuthenticationException）、`re`、`sys`、`time`。腳本跑完的結果（結束代碼、輸出、送出的請求）關卡檢查得到。
- **Catalyst Center**：控制器的北向 API 用 Token 驗證（先 `POST /dna/system/api/v1/auth/token`，之後每個請求帶 `X-Auth-Token`，一小時過期）；`/dna/intent/api/v1/network-device` 的設備清單是控制器真的用 SNMP 與 SSH 輪詢的結果，`/dna/intent/api/v1/issues` 依網路的實際狀態列出問題（設備連不到、某個 VLAN 的 DHCP 失敗率偏離基準、雙工不一致、速率降級）。API 分頁有對應的範本，拿到的 Token 會自動帶到後面的請求。
- **雲端**：AWS 的 VPC 用主控台設定（VPC、子網路、路由表、EC2、安全群組、網路 ACL、NAT 閘道、VPN）。EC2 分頁的 Instance Connect 可以從執行個體 ping / curl 測試；VPN 的「下載設定檔」產生 Cisco ISR 或 FortiGate 的設定，可以直接貼進公司的設備。

## 鄰居探索與 DTP

- **CDP 與 LLDP**：鄰居表是從真的收到的通告學來的，每一筆都有剩下的 holdtime。Catalyst 與 ISR 出廠時 CDP 開、LLDP 關；Nexus 兩個都開；IP 電話兩個都講（Yealink 只講 LLDP-MED）；UniFi 基地台只講 LLDP。中間隔著 Hub 或非網管交換器時，CDP 會被泛洪過去（一個埠上看到好幾個鄰居），LLDP 的目的位址是 802.1D 保留給「最近的橋接器」的，交換器不會轉送。
- **靠 CDP 才知道的事**：雙工不一致 (`%CDP-4-DUPLEX_MISMATCH`)、Native VLAN 不一致 (`%CDP-4-NATIVE_VLAN_MISMATCH`) 都要收到對方的 CDP 才會出現，每分鐘抱怨一次。電話的語音 VLAN 與 PoE 協商也是：Cisco 的電話與 AP 用 CDP（AP 也可以用 LLDP）告訴交換器實際要多少瓦，沒有的話交換器依 IEEE 等級保留上限（AP 是 Class 4 的 30 W）。供電、拒絕、拔掉會記 `%ILPOWER-5-POWER_GRANTED`、`%ILPOWER-5-ILPOWER_POWER_DENY`、`%ILPOWER-5-IEEE_DISCONNECT`。
- **DTP**：Catalyst 的埠出廠是 `dynamic auto`。對面是 `trunk` 或 `desirable` 就協商成 Trunk；兩端都是 auto 維持 Access；設了 `nonegotiate` 的一端不送 DTP，對面的 dynamic 埠永遠等不到要求。電腦、路由器、Nexus 都不講 DTP；攻擊工具（例如 Yersinia）可以假裝成交換器，把使用者的埠協商成 Trunk（VLAN hopping）。

## IP 電話與 QoS

- **電話的開機流程**：PoE 供電 → 開機 → 從交換器的 CDP（Cisco）或 LLDP-MED（其他廠牌）學到語音 VLAN → 在語音 VLAN 用 DHCP 拿位址（option 150 / 66 告訴它 TFTP 伺服器）→ 下載設定檔（Cisco 是 SEP + MAC.cnf.xml）→ 向 CUCM 註冊。哪一步卡住，電話的螢幕上就停在那裡。也可以在電話上手動設定語音 VLAN 與備用 TFTP 伺服器。
- **語音 VLAN**：電話裡有一台小交換器。電腦的流量不帶標籤，屬於交換器埠的 Access VLAN；電話的語音帶著語音 VLAN 的標籤 (CoS 5、DSCP EF)。電話沒電時，接在它後面的電腦也一起斷線。
- **PoE**：只有標示 PoE 的埠能供電，交換器有總預算（2960-CX-8PC-L 是 124 W）。依 PoE 等級先保留上限（Class 2 是 7 W、Class 0 / 3 是 15.4 W），Cisco 電話開機後用 CDP 協商出實際用量 (6.3 W)。
- **通話品質**：每一通電話依沿路每一個出口佇列算出延遲、抖動與遺失，再用 ITU-T G.107 的 E-model 換算成 MOS（G.711，含抖動緩衝與封包遺失補償）。4.0 以上是「好」，3.6 以下就聽得到斷斷續續。
- **壅塞與佇列**：持續的 TCP 流量會把瓶頸的佇列塞滿（預設 64 個封包），同一個佇列裡的語音要排隊，佇列滿了就被丟。`priority`（LLQ）讓語音不用排隊；`fair-queue` 讓每條流量各排各的；`bandwidth` 保證某一類的頻寬。佇列只在出口、而且只有真的塞車時才有作用。
- **營運商的合約頻寬**：網路線上可以標示營運商的 CIR（例如 Metro Ethernet 實體 1 Gbps、合約 20 Mbps）。超過的量在營運商那端被管制丟掉，不分語音還是資料，TCP 也只跑得到合約的八成多；在自己這端 `shape average` 到合約以內，佇列才會在自己手上，子政策的 LLQ 才有作用。
- **信任邊界**：交換器沒開 `mls qos` 時標記原樣通過；開了之後，沒設 `trust` 的埠會把 DSCP 與 CoS 歸零。`trust cos` 會依 CoS→DSCP 對照表換算，預設把 CoS 5 變成 40 而不是 EF；`trust device cisco-phone` 只有在 CDP 認出對面是 Cisco 電話時才信任。`auto qos voip cisco-phone` 會一次設好。

## RDMA 與無損乙太網路（RoCEv2）

- **為什麼要無損**：GPU 之間的資料用 RDMA 傳（RoCEv2，包在 UDP 4791 裡）。它的重傳是 go-back-N：掉一個封包就從那一個開始整段重送，所以後端網路要做成「佇列滿了就請上游暫停，不丟」。
- **訓練工作的流量**：關卡可以放進一組一直在跑的大流量（`state.rdma`，每一條都是能送多快就送多快）。先照 max-min 公平分配算出每一條理想的速率，再看交換器哪個出口進來的比送得出去的多（三台同時送給一台、上行不夠）。
- **塞住的地方看四件事**，從那個出口一跳一跳往回檢查到送端的網路卡：分類（封包在這台交換器被放進哪一個 qos-group）、no-drop（那個 qos-group 有沒有 `pause pfc-cos`）、PFC（進來的埠有沒有運作、上游那一端會不會照 pause 停下來）、ECN（那個佇列有沒有 `random-detect … ecn`，兩端的網路卡有沒有開）。
- **四種結果**：少了任何一環就丟封包（速率只剩四分之一）；全程無損但沒有 ECN，封包不丟，但 PFC 暫停的是整個優先權，同一段線路上沒塞車的流一起被拖慢 (head-of-line blocking)；有 ECN 沒有 PFC，平常沒事、突然擠進來時還是掉；兩個都有，只有擠在一起的流自己降速 (DCQCN)，PFC 幾乎不觸發。測試結果會說是哪一台、哪一個埠、少了哪一環。
- **PFC storm 與 watchdog**：故障的網路卡一直送 pause，交換器往它的佇列永遠送不出去，再一路往回暫停上游，同一個優先權的流量全部停住。`priority-flow-control watch-dog-interval on` 之後，卡住的佇列會被關掉（往那一台的封包直接丟掉，紀錄裡有 `PFCWD_QUEUE_SHUTDOWN`），其他節點不受影響。任務目標可以做這個故障演練（`rdma` 目標的 `storm`）。
- **Nexus**：NX-OS 的三種政策 —— `type qos`（分類，套在進來的埠或 system qos）、`type network-qos`（哪個 qos-group 不丟，只能套在 `system qos`）、`type queuing`（出口的佇列與 ECN）。埠上的 `priority-flow-control mode on | off | auto`：auto 靠 DCBX 和對面協商，對面是另一台有 no-drop 類別的 Nexus 才會打開，接伺服器的埠要寫 on。Nexus 的「QoS」分頁有「無損乙太網路」的卡片（no-drop 的優先權、RoCE 的 DSCP、ECN 的門檻、watchdog、每個埠的 PFC 與分類），改的是同一份設定，下面列出目前的三種政策。
- **伺服器的網路卡**（GPU 伺服器後端的 rdma1 – rdma4 與儲存的 stor1、stor2，Mellanox / NVIDIA 的工具）：`mlnx_qos -i rdma1`（trust 是 pcp 還是 dscp、哪個優先權開了 PFC；`sudo mlnx_qos -i rdma1 --trust dscp --pfc 0,0,0,1,0,0,0,0`）、`cma_roce_tos -d mlx5_0 -t 106`（RoCE 的 ToS：DSCP 26 加 ECT）、ECN 的開關在 `/sys/class/net/rdma1/ecn/roce_rp/enable/3`。出廠是 trust pcp、PFC 全關、ToS 0、ECN 開著。「網路設定」分頁每張網路卡底下也有這幾個欄位。
- **計數器**：隨模擬時間累加。交換器：`show interface priority-flow-control`（RxPPP / TxPPP）、`show queuing interface ethernet 1/4`（每個 qos-group 送了多少、Tail Drop、watchdog 丟掉的）；伺服器：`rdma statistic show`（out_of_sequence、np_cnp_sent、rp_cnp_handled）、`ethtool -S rdma1`（rx_prio3_pause）。`ib_write_bw -d mlx5_0 <IP> --report_gbits` 量一條 RDMA 的速率，和正在跑的訓練流量一起分。

## 排除故障的工具

| 工具 | 看得到什麼 |
| --- | --- |
| 介面計數器 | 每個埠收送了多少封包與位元組、廣播與多點傳送、CRC 錯誤、runt、碰撞、late collision。交換器每 2 秒送一個 STP BPDU、Cisco 設備每 60 秒送一次 CDP，所以沒人在用計數器也會增加。雙工不一致時，全雙工那端的 CRC 與半雙工那端的 late collision 會一直長 |
| 封包擷取 | 電腦的網路卡收送的訊框。接在交換器上只看得到廣播與給自己的；接在 Hub 上，或交換器用 SPAN 把別的埠鏡像過來，才看得到別人的流量。Telnet 的帳號密碼在這裡是明文，SSH 只看得到加密的封包 |
| SPAN | 把來源埠進出的訊框複製到目的埠。目的埠只送出複製的訊框，接在上面的設備不能再用它上網（和真的交換器一樣） |
| `ping` / `traceroute` 的時間 | 往返時間是一段一段算出來的：交換器轉送幾微秒、路由器數十微秒、防火牆約 0.1 ms，加上封包大小 ÷ 線路速率、線的長度、Wi-Fi（訊號弱、干擾多會更慢更不穩）、雙工不一致的重送，線路忙的時候再加上排隊；回應 ping 與 TTL exceeded 的是設備的 CPU，所以 ping 交換器本身比 ping 它後面的電腦還慢。Linux 的 ping 最後有 `rtt min/avg/max/mdev`；經過 ISP 到網際網路約 9 ms |
| `debug ip packet` / `debug ip icmp` | 只看得到給路由器自己、它自己送出的、以及它丟掉的封包；經過它轉送的封包由 CEF 處理，不會出現（真的路由器也是這樣） |
| `debug ip ospf adj` / `hello` | 鄰居建不起來時，每個 Hello 間隔印一次原因，格式和 IOS 15 一樣：`Mismatched hello parameters`（Dead / Hello / Mask 的 R 收到的、C 自己設定的）、`mismatched area … in the header`、`Mismatched Authentication type` / `Key`、Stub 選項位元、MTU 不一致時 `Nbr … has larger interface MTU` 與 DBD 重送。Router ID 重複不用開 debug，本來就會記 `%OSPF-4-DUP_RTRID_NBR` |
| `debug ip dhcp server packet` / `events` | 路由器發出租約時的 DISCOVER、OFFER、REQUEST、ACK（用戶端識別碼是 01 加上 MAC），續約只有 REQUEST / ACK 而且是 unicast |
| `debug ip rip` | 每個更新週期（30 秒）印一次：`received v2 update from … on …` 與每一筆路的跳數、`sending v2 update to 224.0.0.9 via …`（v1 送到 255.255.255.255，寫成 network / subnet），被丟掉的更新寫出原因：`illegal version`、`invalid authentication`、`bad source` |
| `debug crypto isakmp` / `ikev2` / `ipsec` | 通道建不起來的原因：對端沒回應時的 `retransmitting phase 1 MM_NO_STATE`、`No pre-shared key with …!`、金鑰不一致的 `IKMP_BAD_MESSAGE`、`phase 1 SA policy not acceptable!`、IKEv2 的 `NOTIFY(AUTHENTICATION_FAILED)` / `NO_PROPOSAL_CHOSEN` / `TS_UNACCEPTABLE`、第二階段的 `IPSec policy invalidated proposal with error 256`（加密提案）與 `32`（proxy ID）。IKEv1 看 isakmp、IKEv2 看 ikev2 |
| FortiGate 的 sniffer 與 debug flow | 封包從哪個介面進來、從哪個介面出去；在防火牆裡被哪一條政策放行或拒絕、有沒有 NAT |

## 頻寬與傳輸速率

`iperf3 -c <IP>` 或「傳輸速率」目標會沿著實際路徑找出最慢的一段：

- 全雙工連線約為標稱速率的 94%（扣掉訊框與 TCP 標頭）。
- 半雙工（接到 Hub）約 40%。
- Duplex mismatch 只剩標稱速率的 1%（上限 2 Mbps），並出現大量重送：ping 會通，傳檔卻慢得不能用。
- Wi-Fi 約為連線速率的一半；IPsec 通道再扣 10%。
- 有背景流量在跑的線路，只分得到剩下的頻寬（至少和其他連線平分），結果會註明是和背景流量共用。
- 網路線有線對斷掉時，兩端的 Gigabit 埠會自動降到 100 Mbps (speed downshift)，燈號照樣是亮的；寫死 `speed 1000` 的話則連不起來。
- 網路線接觸不良（水晶頭鬆了）：每分鐘斷幾秒（介面 flapping，`show logging` 一直出現 %LINK-3-UPDOWN），連著的時候也有 CRC 錯誤；沒有 PortFast 的存取埠每斷一次就多等 30 秒。換一條新的線才會好。背景流量經過有 CRC 錯誤的線路（接觸不良、光纖的光太弱）時，計數器也會跟著增加。

## 貼近真實網路的行為

- **網路線插在真正的連接埠上**：每條線都從它接的那個孔出發；連接埠的燈號跟著實際的連線狀態（綠色是連上，琥珀色是被 STP 封鎖或還在等待）。
- **ARP**：第一次要送封包給某個 IP 之前，會先廣播詢問它的 MAC（橘色光點擴散到整個廣播網域），問到之後記在 ARP 快取裡，下一個封包就不再詢問。
- **Hub 泛洪**：經過 Hub 的訊框會被複製到其他每一個埠；接到 Hub 的連線是 10 Mbps 半雙工。
- **DHCP 四步驟**：Discover（廣播）→ Offer → Request（廣播）→ Ack，經由 Relay 時會顯示轉送；DHCP 伺服器可以設定保留位址（依 MAC 固定發同一個 IP）。
- **封包標頭**：追蹤紀錄的每一段都可以打開，看到來源 / 目的 MAC 每過一台路由器就換一次，IP 只有經過 NAT 才會變，TTL 逐站遞減。
- **MAC 位址的廠商碼**：每台設備的 MAC 前三個位元組是那家廠商真的登記的 OUI（Cisco、Fortinet、Juniper、MikroTik、Dell、Synology、Hikvision…，筆電的無線網卡是 Intel），同一台設備的各個埠是連號的（基底位址 + 第幾個埠）；手機用的是隨機的私人位址，雲端的虛擬網卡是本機管理位址。舊存檔裡輸入過的 MAC（Port Security、DHCP 保留、MAC 過濾）會自動換成新的。
- **TTL 與來源埠**：Linux 主機送出的封包 TTL 是 64，Cisco、FortiGate、BIG-IP 是 255；`ping` 顯示的是回應到達時真正剩下的值，所以看得出對方是什麼系統、中間隔了幾台路由器。路由器回的 ICMP 錯誤訊息（Time Exceeded、Destination Unreachable）也是：Cisco / FortiGate 從 255 開始、Linux 與所有的 ICMPv6 從 64 開始，回到來源時剩下多少就看得出回程走了幾站。用戶端的來源埠落在 Linux 的暫時埠範圍（32768–60999）。
- **網際網路不是一站就到**：`traceroute 8.8.8.8` 在業者的閘道之後還有幾站骨幹的路由器（100.64.0.0/10 的位址，有的不回應、顯示 `* * *`），最後一站才是目的地；ping 回來的 TTL 也照樣少了這幾站，TTL 不夠的封包（`ping -t 3 8.8.8.8`）死在骨幹裡的那一站，由它回 Time Exceeded。IPv6 也一樣：`traceroute -6`、IOS 的 `traceroute ipv6`、FortiGate 的 `execute tracert6` 過了業者的閘道之後還有幾站骨幹的路由器（位址在 3fff::/20，RFC 9637 保留給文件用的範圍），它們回的 ICMPv6 Time Exceeded 是真的封包，擷取得到。骨幹路由器回答的來源位址是 100.64.0.0/10：回程經過另一家業者（雙 ISP、去回走不同的線）也回得來 —— 一般來源是私有位址的封包，業者照樣丟掉。
- **主機名稱與 VLAN 名稱**：畫面上的名稱可以是中文，命令列上的 hostname 是另外的英數名稱（`hostname` 指令照 IOS 的規則檢查）；VLAN 名稱只收 1 – 32 個 ASCII 字元、不能有空白，沒填的話是 `VLAN0010`。
- **連線紀錄**：防火牆記錄每一條新連線是被哪一條政策放行或拒絕，以及來源 / 目的位址的轉換。
- **偵測常見的設定錯誤**：IP 位址衝突、Trunk 與 Access 對接、Native VLAN 不一致、兩端 Access VLAN 不同。
- **無線訊號**：依距離與發射功率估算 RSSI，近的用 5GHz、遠的退回 2.4GHz，頻道重疊時速率減半。
- **Root Guard**：啟用的埠如果收到更優先的根橋 BPDU 就進入 root-inconsistent 而被擋下；開在朝向根橋的埠上（錯誤設定）一樣會被擋。
- **TCP 三向交握**：TCP 連線會走完 SYN → SYN-ACK → ACK；防火牆與 NAT 設備用連線紀錄比對後續的封包，不會重新比對政策。
- **DHCP 發放前先確認**：伺服器發出新位址前會先 ping，已經有人在用就跳過並記成衝突；但設備離線期間發出去的租約不會重新檢查，回來之後照樣衝突。
- **5 GHz 的頻道寬度與 DFS**：基地台的「無線電」可以選 20 / 40 / 80 / 160 MHz（或自動）。綁在一起的整塊頻譜（例如 80 MHz 的 36 – 48）和別台重疊就互相干擾、速率減半；自動模式像 Cisco 的 DBS，附近有人用到同一塊就縮窄。52 – 144 是 DFS 頻道：關卡劇本的雷達一來就換到非 DFS 頻道，5 GHz 的用戶端斷 15 秒、30 分鐘內不能回去。
- **6 GHz (Wi-Fi 6E)**：三頻基地台（UniFi U6 Enterprise）與支援 6E 的筆電之間可以用 6 GHz（160 MHz，傳得比 5 GHz 近）。6 GHz 只廣播 WPA3 或 WPA2 / WPA3 混合的 SSID（混合模式在 6 GHz 那一邊只用 WPA3），WPA2 的 SSID 只出現在 2.4 / 5 GHz。
- **訪客入口 (Captive Portal)**：基地台的 SSID 與 WLC 的 WLAN 可以開訪客入口，設定入口網頁伺服器與認證前允許的位址 (pre-auth ACL)。同意之前只連得到這些位址，網頁被導向入口 (302)；電腦與手機的「網路設定」有「打開瀏覽器、在入口網頁按同意」：要先查得到 DNS 才會跳出登入頁面，同意之後 8 小時內可以上網。
- **802.1X 的 EAP-TLS**：主機的 802.1X 可以選 PEAP（帳號密碼）或 EAP-TLS（電腦憑證，加入網域的電腦自動申請）。用戶端先檢查 RADIUS 伺服器的憑證（PEAP 也是），EAP-TLS 再由伺服器檢查用戶端的憑證；兩邊各用自己的時鐘判斷有效期間。RADIUS 伺服器的分頁可以看伺服器憑證的到期日、向公司的 CA 重新申請、開關 EAP-TLS。
- **憑證驗證**：IKEv2 的 `rsa-sig` 由驗證的那一端用 trustpoint 裡 CA 的根憑證檢查對方的憑證，有效期間看的是「自己的時鐘」：時鐘錯了就是 `%PKI-3-CERTIFICATE_INVALID_NOT_YET_VALID` 或 `EXPIRED`。trustpoint 預設 `revocation-check crl`，要連得到 CA 拿 CRL（CA 在 VPN 另一邊時改成 `crl none`）；對方的 profile 要找得到符合的身分（`identity local fqdn` 對上 `match identity remote fqdn domain`）。換過主機板電池的路由器，時鐘回到 2002 年、而且重開機也一樣。
- **IKEv2**：IKE_SA_INIT 與 IKE_AUTH 四個訊息就建好 IKE SA 和第一個 CHILD_SA（IKEv1 要 Main Mode 加 Quick Mode）。兩端版本不一致時協商失敗；預先共用金鑰可以兩個方向不同（A 用來簽的要等於 B 用來驗證的）。第一個 CHILD_SA 不做 PFS 的 DH，所以 PFS 不一致時一開始照樣通，到第一次重新協商才斷 — 任務裡有「一小時後再測一次」。
- **Hub-and-Spoke**：分公司只和總公司建通道，分公司之間的流量在總公司解密、比對政策（VPN → VPN）、再加密送出去；兩條通道的加密範圍、總公司的政策、Cisco 分公司的 NAT 例外都要包含另一個分公司。
- **IPsec 兩階段**：第一階段 (IKE) 與第二階段 (IPsec SA、PFS) 分開協商，哪一個階段不一致會分別指出。IOS 的 ISAKMP 政策整台共用。
- **GRE 與 Tunnel 介面**：GRE 在外面再包一層 IP + GRE 標頭（多 24 位元組，Tunnel 的 MTU 是 1476），traceroute 只看到 Tunnel 對面一站，封包擷取看得到 GRE 裡面的明文。Tunnel 的 line protocol 看外層的路由：tunnel source 是 up、有路到 destination 就是 up/up，對面有沒有設定都不管，要偵測對面就加 keepalive（period × retries 秒沒回應才 down）。Tunnel 預設頻寬 100 Kbit/sec（OSPF cost 1000）、OSPF 網路類型 point-to-point。通往 destination 的最佳路由變成走 Tunnel 自己（Tunnel 上的 OSPF 學到了 WAN 的網段）時，Tunnel 被暫停 30 秒（`%TUN-5-RECURDOWN`），之後再起來、又被關掉，一直 flapping。tunnel key 不一致的 GRE 封包被默默丟掉。
- **GRE over IPsec 與 VTI**：`tunnel protection` 讓 GRE 封包再包進 ESP（proxy ID 是 gre host 本端 host 對端，Tunnel 的 MTU 扣掉兩層剩 1403）；VTI 不包 GRE、直接 ESP（1427），line protocol 跟著 IPsec SA，transform-set 或金鑰不一致時是 up/down，不能設 keepalive。一端 VTI、一端 GRE 時 proxy ID 對不起來。
- **DMVPN**：spoke 向 NHS 註冊（network-id、驗證字串、tunnel key、同一個網段都要對），hub 記下 Tunnel 位址 ↔ NBMA 位址；multicast 只送給 `map multicast` 的對象，hub 少了 `map multicast dynamic` 時 OSPF 只有單向的 Hello。OSPF broadcast 的 DMVPN 上，spoke 往另一個 spoke 內網的下一站是對方的 Tunnel 位址（phase 2）：第一個封包先經過 hub、同時送出 NHRP Resolution，spoke 之間的 IPsec 建好之後就直接走；spoke 搶到 DR 時其他 spoke 聽不到 DR；Tunnel 預設的 point-to-point 在 hub 上一個介面聽到好幾個鄰居，會一直被重設。Phase 3：hub 的 `ip nhrp redirect` 在流量繞回同一個 Tunnel 時通知 spoke，spoke 有 `ip nhrp shortcut` 才會解析整個網段、在路由表裝一筆 H（NHRP）的捷徑。spoke 之間的 IPsec 要靠萬用金鑰（`address 0.0.0.0`）。
- **NAT-T**：IKE 的來源位址在對端看來不一樣（NAT-D）就知道中間有 NAT，兩端都開著 NAT-T 時 IKE 與 ESP 改走 UDP 4500，NAT 設備替這個轉換保留對應，總公司主動連過去也通；關掉 NAT-T 的話 IKE 照樣建得起來，ESP 卻被 PAT 丟掉（沒有連接埠號碼），家用路由器有 IPsec passthrough。對端的設定要指向 NAT 之後的位址，ACL 要放行 UDP 4500。
- **先 NAT 再加密**：路由器會先做 NAT 才比對 crypto map，站對站 VPN 沒有設 NAT 例外的話，通道是 Up 的但流量進不去。
- **running-config 與 startup-config**：IOS 設備改的是 running-config，沒有 `write memory` 就 `reload` 或斷電，設定會回到上一次存檔的樣子。
- **速率與雙工**：一端寫死、另一端自動協商時，自動的那一端會退回半雙工，形成 duplex mismatch；兩端速率寫死成不同的值則連線建立不起來。
- **OSPF 的 network 敘述**：持續生效，之後才設定 IP 的介面只要位址符合就自動加入。
- **DR / BDR**：priority 最高的當 DR（一樣就比 Router ID），priority 0 永遠不參加。DR 選出來之後不會被搶走：後來加入、條件更好的路由器只能當 DROTHER，要等 DR 不在了（BDR 先升上來）或 `clear ip ospf process` 才會重選。DROTHER 之間停在 2WAY 是正常的。
- **Router ID**：OSPF 程序啟動時決定（`router-id` > 最大的 Loopback > 最大的實體介面），之後改了位址或 router-id 都不會變，IOS 會提示要 `clear ip ospf process`。兩台 Router ID 一樣時鄰居建立不起來。
- **cost 與等價多路徑**：cost = 參考頻寬 ÷ 介面頻寬（預設參考頻寬 100 Mbps，所以 1G 和 10G 都是 1）；cost 一樣的路最多 4 條一起放進路由表，依來源與目的位址雜湊分散，同一條連線永遠走同一條路。
- **多區域**：ABR 把一個區域的網段用 Summary LSA 送進骨幹（`area range` 可以彙總成一筆），所有非骨幹區域都要接到 area 0；區域之間的路由是 O IA。`default-information originate` 送出的預設路由是 O*E2。
- **stub 與 NSSA**：stub 區域收不到 Type-5，ABR 改送一筆 O*IA 預設路由（cost 是 `area … default-cost`，預設 1）；ABR 加 `no-summary` 連區域間的路也不送。stub 區域裡重分配了也送不出去，要改成 NSSA：區域裡的 ASBR 送 Type-7（O N1 / N2），同一個網域裡 Router ID 最大的 NSSA ABR 轉成 Type-5，其他路由器往 forwarding address（原本的 ASBR）走。NSSA 不會自動送預設路由（`no-summary` 或 `default-information-originate`）。區域的種類寫在 Hello 裡，同一個區域每一台都要一樣，不然不會成為鄰居；骨幹不能是 stub / NSSA。
- **VRF 裡的 OSPF**：每個 VRF 要自己的程序（`router ospf 2 vrf A`），全域的 `router ospf 1` 不會涵蓋 VRF 的介面；VRF 的名稱只在那台路由器上有意義，PE 的 VRF 程序照樣和 CE 的全域程序成為鄰居，兩個 VRF 用一模一樣的網段也互不干擾。VRF 之間預設完全隔離，要洩漏就兩個方向各補一條靜態路由（`ip route vrf A … <下一站> global`、`ip route … <另一個 VRF 的介面> <下一站>`），再重分配給客戶。
- **EIGRP**：同一個 AS、K 值一樣、在同一個子網路、驗證一致才會成為鄰居（Hello / Hold time 不用一樣）。metric = 256 ×（10⁷ ÷ 路徑上最小的頻寬 kbps ＋ 延遲總和 ÷ 10 µs），`bandwidth` 與 `delay` 只影響計算、不會真的限速；延遲依介面的實體速率（GE 10 µs、FE 100 µs、Loopback 5000 µs）。FD 最小的是 successor，RD 比 FD 小的是 feasible successor；`variance` 讓 feasible successor 一起分擔。split horizon 預設開著，`ip summary-address eigrp` 在那個介面改送一筆彙總。內部路由 AD 90、重分配進來的 D EX 是 170。沒有 feasible successor 的路要先 Query 所有不是 stub 的鄰居（Active），收齊回覆才換路；`eigrp stub` 讓分公司只宣告自己的路、不被詢問。named mode（`router eigrp <名稱>` → `address-family`、`af-interface`、`topology base`）用 64 位元的 wide metric（65536 × 10⁷ ÷ 頻寬 ＋ 延遲 (ps) × 65536 ÷ 10⁶，路由表除以 128；1G 的直連網段是 1310720 / 10240）。EIGRP for IPv6 用同一套算法，鄰居與下一站是 link-local，Router ID 是 32 位元。
- **RIPng**：`ipv6 router rip <名稱>` 加上介面的 `ipv6 rip <名稱> enable`（名稱只在本機有意義），UDP 521 送到 FF02::9；IOS 送出直連網段是 metric 1、收到再加 1，隔一台是 [120/2]；30 秒更新、180 秒 expire、holddown 0；`default-information originate | only` 從那個介面送 ::/0。
- **RIP**：metric 是跳數（直連的網段送出去是 1，最多 15，16 是到不了），AD 120。`network` 只能寫有類別的主網段；沒有設 version 的 IOS 送 v1、收 v1 和 v2，`version 2` 只收 v2（介面上的 `ip rip send / receive version` 可以個別改）。RIPv1 不帶遮罩：同一個主網段只送和出去介面一樣遮罩的子網路，到別的主網段一律是有類別的網段；RIPv2 的 auto-summary 預設也開著，網段不連續時兩邊都會送同一筆有類別的網段。split horizon 不會把從某個介面學到的路（以及那個介面自己的網段）送回去。驗證只有 v2（text 或 MD5，用 key chain）。
- **無線控制器**：輕量型 AP 自己沒有設定，拿到 IP 之後依序用手動指定、DHCP option 43、同一個網段的廣播找控制器，CAPWAP（UDP 5246）通了約 25 秒後加入，SSID 由控制器下發。Local 模式的用戶端流量包在 CAPWAP 裡回到控制器才放進 VLAN（交換器在接控制器的埠學到用戶端的 MAC），所以員工 VLAN 要在控制器的 Trunk 上；FlexConnect 在 AP 的埠就地放進 VLAN，控制器斷線時本地交換的 WLAN 照樣服務 (standalone)。加入同一台控制器的 AP 由 RRM 自動錯開頻道。
- **牆面衰減**：每穿過一道牆就扣掉固定的 dB（石膏板 3 / 4、玻璃 2 / 3、磚 8 / 10、混凝土 12 / 15、金屬 25 / 30，前面是 2.4 GHz、後面是 5 GHz），5 GHz 穿牆更差。有牆的關卡把涵蓋圓圈換成訊號熱力圖；用戶端的面板會說明隔著哪些牆、少了幾 dB。
- **漫遊**：用戶端在目前的訊號還有 -75 dBm 以上時不會自己換基地台 (sticky client)；SSID 開了 802.11k/v，基地台會在別台好 8 dB 以上時建議它換過去。兩台基地台把同一個 SSID 放進不同的 VLAN，換基地台就換網段、IP 跟著變。任務裡有「拿著筆電走過去」的測試。
- **RA 的旗標與 DHCPv6**：前綴的 A 旗標允許 SLAAC、M 旗標要主機向 DHCPv6 要位址、O 旗標只要 DNS；M 與 A 同時開著，電腦會兩種位址各拿一個。DHCPv6 從來不給預設閘道，閘道一定來自 RA；主機收不到任何 RA 時還是會試 stateful DHCPv6（這是 Windows 的行為；一般的 Linux 要手動跑 `dhclient -6`），結果有位址卻出不了網段。路由器上 `show ipv6 dhcp binding` 查得到每台電腦的 DUID 與位址，電腦上 `nmcli device show eth0` 看得到 DUID 與 IAID。
- **OSPFv3**：直接在介面上啟用；鄰居用 link-local 位址認識彼此（兩端的全域前綴不一樣也能 FULL），路由的下一站也是 FE80:: 位址。Router ID 仍然是 32 位元：路由器上沒有任何 IPv4 位址時程序起不來（`%OSPFv3-4-NORTRID`），要手動設定。
- **NetFlow 與 police**：有開 NetFlow 的路由器把經過的背景流量（來源、目的、埠、進出介面、位元組）記進快取，15 秒沒有新封包就拿掉；匯出要真的送得到收集器的 UDP 埠。policy-map 的 `police cir <bps>` 會真的限制那一類流量（進來的 `service-policy input` 或出去的 `output`）：超過的丟掉，TCP 自己慢下來，背景流量的速率與瓶頸說明都看得到。
- **BFD 與 fast hello**：兩台路由器中間隔著交換器時，對面斷掉這一端的介面還是 up，OSPF 要等 Dead timer（40 秒）、BGP 要等 hold time（180 秒）。兩端都開 BFD、路由協定也指定用它，一秒內就把鄰居拿掉（偵測時間 = interval × multiplier，引擎的時鐘以秒為單位，最快算 1 秒）；只有一端開 BFD 時 session 起不來。`ip ospf dead-interval minimal hello-multiplier <n>` 讓 Dead timer 變成 1 秒。
- **主機的 ping 與 SNMP 工具**：`ping` 和 Linux 一樣一秒送一個、一直送到按 Ctrl+C（`-c` 次數、`-i` 間隔、`-w` 幾秒後結束）；每一個封包都用當下的網路真的走一次，所以拔線、改設定、備援切換的那幾秒掉了哪幾個，看序號就知道，最後印統計。`snmpget` / `snmpwalk` / `snmpset`（v2c 的 community 或 v3 的帳號、SHA、AES）直接問設備的 system 與介面表；RW 的 community 被猜到，對方不用登入就能改主機名稱、把介面關掉。`copy … sftp://帳號@伺服器/檔名` 和 SCP 一樣走 SSH。
- **IPv6 的鄰居快取與擷取**：IPv6 沒有 ARP。第一次要送封包給同一個網段的位址，先把 Neighbor Solicitation 送到「被請求節點的多點傳送位址」（ff02::1:ff 加上位址的最後 24 個位元，MAC 是 33:33:ff…），對方用 Neighbor Advertisement 單點傳送回來；動畫、追蹤紀錄與封包擷取都看得到。問到的記在鄰居快取裡：30 秒內確認過是 REACHABLE，之後變 STALE（項目還在、照樣能用），用到 STALE 的項目是 DELAY，5 秒後用單點傳送的 NS 確認一次（TCP 連線成功的話上層順便確認，不用再問）；被問的那一方從 NS 記下發問者，收 RA 的主機還沒送過封包就已經有路由器的 link-local。`show ipv6 neighbors` / `clear ipv6 neighbors`（IOS、NX-OS）、主機的 `ip -6 neigh`、路由器狀態分頁的「IPv6 鄰居快取」卡片。封包擷取現在有 IPv6：ICMPv6 的 Echo、NS / NA、路由器每 200 秒送的 Router Advertisement（前綴、M / O 旗標、優先權；冒牌的 RA 也看得到，被 RA Guard 擋下來的看不到），TCP / UDP over IPv6；顯示篩選 `ipv6`、`icmpv6`、`ipv6.addr == …`，匯出的 pcap 是真的 IPv6 位元組（檢查碼含假標頭）。交換器從 IPv6 的訊框學 MAC，介面的計數器也算進去。
- **ICMPv6 的錯誤訊息**：路由器丟掉轉送中的 IPv6 封包時，回一個 Destination Unreachable 給來源：沒有路由是 code 0（no route to destination）、被 ACL 擋掉是 code 1（administratively prohibited）、在自己的網段上問不到那個位址是 code 3（address unreachable）。這個錯誤訊息是真的封包：照那台路由器自己的路由表送回去，路上的 ACL 與鄰居探索照樣算，送不回去的話來源只看到逾時；動畫、追蹤紀錄、封包擷取（裡面帶著原本那個封包，篩選 `icmpv6.type == 1`）與匯出的 pcap 都看得到。FortiGate 的政策拒絕是默默丟掉，不回。主機的 `ping` 因此印 `From <路由器> icmp_seq=1 Destination unreachable: No route`（或 `Administratively prohibited`、`Address unreachable`；同一個網段上問不到的話 From 是自己的位址，自己沒有路由是 `ping: connect: Network is unreachable`），`traceroute` 在那一站標 `!N` / `!X` / `!H`，`curl` / `telnet` 連 IPv6 位址時馬上得到 `Network is unreachable`、`No route to host`、`Permission denied` 或 `Connection refused`，不用等到逾時。IOS 也能 `ping` / `traceroute` IPv6 位址（`ping ipv6 … source <介面>`）：`U` 是沒有路由、`A` 是被擋掉、`H` 是問不到位址，自己沒有路由是 `% No valid route for destination`；FortiGate 有 `execute ping6` / `execute tracert6`。
- **IPv6 的 MTU 與 Packet Too Big**：IPv6 的路由器不會分段。封包比出口的 MTU 大（介面的 `ipv6 mtu`、Tunnel 扣掉封裝的標頭、PPPoE 的 1492）就丟掉，回一個 ICMPv6 Packet Too Big（type 2）告訴來源那一段的 MTU；來源把它記成往那個位址的路徑 MTU（10 分鐘過期），之後自己先切成幾片再送 —— 每一片都帶著 Fragment 標頭，擷取畫面上第一片只看得到 `IPv6 fragment (off=0 more=y …)`，最後一片到了才拼得回來，匯出的 pcap 在 Wireshark 裡可以重組。主機的 `ping -s 1400 <IPv6>` 因此是第一個 `From <路由器> … Packet too big: mtu=1400`、之後才通（回程也太大的話，第二個還會再掉一次：Packet Too Big 是回給對方的）；`ping -M do` 在本機就是 `local error: message too long, mtu: 1400`；`ip -6 route get <位址>` 與 `ip -6 route show cache` 看得到 `expires … mtu 1400`。IOS 的 `ping ipv6 … size 1450` 印 `B.!!!`，`show ipv6 mtu` 列出記下來的路徑 MTU。路由器介面的 `ipv6 mtu` 也寫進 RA 的 MTU 選項：那個網段的主機送 IPv6 封包時就照它（`sysctl net.ipv6.conf.eth0.mtu`），IPv4 不受影響。TCP 連 IPv6 位址也走完整的三向交握（SYN、SYN-ACK 帶著各自的 MSS：MTU − 60），接著送一個裝滿的資料區段：太大就靠 Packet Too Big 改小再送（Path MTU Discovery）；`ipv6 tcp adjust-mss` 可以在 SYN 經過時把 MSS 改小。Packet Too Big 被 ACL 擋掉就是 PMTUD 黑洞 —— `ping` 會通、連線建立得起來，`curl` 卻等到逾時（`Operation timed out … with 0 bytes received`），而且 Happy Eyeballs 不會因此改用 IPv4。OSPFv3 的鄰居兩端 `ipv6 mtu` 不一樣會卡在 EXSTART（`ipv6 ospf mtu-ignore` 可以不比）。
- **ICMP 的錯誤訊息（IPv4）**：路由器丟掉轉送中的封包時回的 Destination Unreachable 也是真的封包 —— 沒有路由（code 0）、ARP 問不到那台主機（code 1）、被 ACL 擋掉（code 13，administratively prohibited）。它照那台路由器的路由表送回來源，路上的 ACL、NAT（還原成內部的位址）、防火牆照樣算：送得回來，`ping` 才會印 `From <路由器> … Destination Host Unreachable`（IOS 是 `U.U.U`）、`traceroute` 才有 `!H` / `!N` / `!X`；回程的 ACL 把 ICMP 擋掉的話，來源只看到逾時。封包擷取看得到這個封包（Info 欄 `Destination unreachable (Host unreachable)`，細節裡有原本那個封包的位址；篩選 `icmp.type == 3`），匯出的 pcap 帶著原本封包的 IP 標頭與前 8 個位元組；路由器上 `debug ip icmp` 印 `ICMP: dst (…) host unreachable sent to …`。
- **traceroute 是真的探測封包**：每一站送三個 TTL（IPv6 是 Hop Limit）一樣的探測封包，從 1 開始一站一站加。路上負責轉送的設備（路由器、第三層交換器、FortiGate、業者的閘道）把 TTL 減到 0 就丟掉，回 ICMP Time Exceeded（type 11；ICMPv6 是 type 3），來源位址是它收到封包的那個介面 —— 這就是畫面上那一站的位址；到了目的地，UDP 的探測封包（目的埠從 33434 開始，每送一個加 1）打到沒有程式在聽的埠，目的地回 Port Unreachable（type 3 code 3；ICMPv6 是 type 1 code 4），traceroute 才知道到了。每一個探測封包都真的走一次：路上的 ACL、防火牆政策、NAT、政策路由照樣算，動畫、追蹤紀錄與封包擷取都看得到（篩選 `icmp.type == 11`、`ip.ttl == 1`、`udp.dstport == 33434`、`ipv6.hlim == 1`），匯出的 pcap 帶著原本那個探測封包。主機的 `traceroute` 預設送 UDP，`-I` 改送 ICMP Echo、`sudo traceroute -T -p 443` 送 TCP SYN（要 root），`-n` 不反查名稱、`-q` 每一站幾個、`-m` 最多幾站、`-f` 從第幾站開始；IOS 的 `traceroute <位址> [source …] [probe <n>] [ttl <最小> <最大>] [port <埠>]` 與 FortiGate 的 `execute traceroute` / `execute tracert6` 也是 UDP。所以「ping 得到、traceroute 卻走不完」真的會發生：路上的 ACL 只放行 ICMP，那一站回 administratively prohibited（Linux 印 `!X`、IOS 印 `!A`），改用 `-I` 就走得完；回程的 ACL 擋掉 `time-exceeded`，那一站是 `* * *`、後面的照樣出現；擋掉 `port-unreachable`，就是到了也不知道。IOS 對自己回的 Destination Unreachable 有速率限制，最後一站是路由器時三個探測封包中間那個沒有回答（`1 msec *  1 msec`、`!H  *  !H`），Time Exceeded 不受限。檢查的順序照 IOS：進來的 ACL → 查路由（沒有路由的那一站只出現一次，直接是 `!N`）→ TTL → 出去的 ACL、防火牆政策與 ARP（問不到主機的那一站會出現兩次：先是 Time Exceeded，下一列才是 `!H`）。路由迴圈時 TTL 真的在那幾台之間一圈一圈減到 0：traceroute 看到同樣的兩站輪流出現到第 30 站，主機的 `ping` 印 `From <路由器> icmp_seq=1 Time to live exceeded`，IOS 的 `ping` 印 `&&&&&`；`ping -t <TTL>` 可以自己指定 TTL。UDP 打到沒開的埠不只 traceroute 用得到：`dig` / `nslookup` / `host` 問一台沒有在跑 DNS 的主機或路由器，馬上得到 `communications error … connection refused`；Port Unreachable 被回程的 ACL 擋掉、或那個位址根本沒有人，才是 `timed out`。
- **tracepath：一站一站量出路徑的 MTU**：主機的 `tracepath`（iputils）不用 root。它送 UDP（目的埠 44444 起）、不准分段的探測封包，一開始故意送 65535 位元組（IPv6 是 128000），核心馬上回報出口的 MTU（`[LOCALHOST] pmtu 1500`）；封包的大小一變，那一站就重新探測一次，所以第 1 站會出現兩次。路上哪一站往下一段放不下，那一站就丟掉並回 ICMP「需要分段」（IPv6 是 Packet Too Big）—— 那一行是它的位址加 `pmtu 1400`，之後改用 1400 位元組繼續。走到目的地（它回 Port Unreachable）印 `reached`，最後一行 `Resume: pmtu 1400 hops 3 back 3` 是整條路徑的 MTU、去幾站、回幾站。回的站數是從回答剩下的 TTL 回推的（猜對方一開始是 64、128 或 255）：和去的站數不一樣的那一站標 `asymm N`，表示去和回走的不是同一條路（例如雙 ISP）。`no reply`（那一站不回答）、`!N` / `!H` / `!A`、自己就沒有路由的 `send failed`、`Too many hops` 都照 iputils 的樣子，`-n`、`-b`、`-l <一開始的大小>`、`-m`、`-p`、`tracepath6` 也有。PPPoE 的線路量得到 1492、IPsec 通道裡 1427；探測封包是真的，擷取得到（篩選 `udp.dstport == 44444`；IPv4 封包的細節多了 Total Length 與 `Flags: 0x2, Don't fragment`）。tracepath 只會送 UDP：路上只放行 ICMP 的話它走不完，會提示改用 `traceroute -I`。
- **mtr：traceroute 加 ping**：`mtr -r <目的>` 每一站送 10 輪（`-c` 可以改），報表列出每一站的 Loss%、Snt、Last / Avg / Best / Wrst / StDev（格式照 mtr 0.95：`Start:` 是 ISO 的時間、`HOST:` 那一行、每一站 `  1.|-- 名稱`）。不回應的那一站是 `???`、Loss 100.0 —— 後面的站照樣有回答就表示封包有過去，判斷掉包要看最後一站。預設送 ICMP Echo，`-u` 是 UDP、`-T -P <埠>` 是 TCP SYN，`-n` 不查名稱、`-b` 名稱和位址都印、`-w` 不截斷長的名稱、`-f` / `-m` 從第幾站到第幾站、`-4` / `-6`。mtr 一輪只送一個探測封包，所以不會像 traceroute 連送三個那樣撞到 IOS 的 ICMP unreachable 速率限制。打 Windows 的 `pathping` 會提示這台是 Linux、改用 `mtr -r`。
- **SLAAC 的位址怎麼來**：桌機、筆電、手機用穩定隱私識別碼（RFC 7217，同一個網段每次都一樣、換了網段就不一樣，從位址看不出 MAC）再加一個暫時位址（RFC 8981，往外連線優先用它，過期就換新的）；伺服器、路由器與嵌入式設備用 EUI-64（從 MAC 算出來）。`ip -6 addr` 看得到 `mngtmpaddr`、`temporary` 與各自的壽命。
- **NTP 不只一台**：`ntp server` 可以寫好幾台（`prefer`），報的時間互相對得上而且過半數的那一群才採信，其他的標成 falseticker（`show ntp associations` 的 `x`）；只有兩台又互相矛盾就誰也不信。`ntp authenticate`、`ntp authentication-key <n> md5 <金鑰>`、`ntp trusted-key`、`ntp server … key <n>`：伺服器沒有那把金鑰、金鑰不一樣、沒有列在 trusted-key 都不採信。沒有對時的時鐘會慢慢漂移（每台快慢不一樣），兩台的記錄檔時間就對不起來。FortiGate 的 `ntpserver` 也可以寫好幾台、用金鑰驗證。
- **PoE 的 802.3bt 與降級供電**：Catalyst 9300-24U 的 UPOE 埠每埠 60 W，但出廠是 802.3at 模式，只認得到 Class 4：Class 6 的 Wi-Fi 6E / 7 基地台只拿到 30 W，用低功率模式開機、關掉 6 GHz。`hw-module switch 1 upoe-plus`（會警告交換器要斷電重開，回答 y 才做）切到 802.3bt 模式之後照實際的等級保留電力；`show power inline` 看每個埠認成哪個等級、保留與實際用了多少，預算不夠的埠被拒絕供電。
- **FHRP 的驗證與計時器**：`standby / vrrp / glbp <g> authentication [text] <字串>`、`… authentication md5 key-string <金鑰>`、`… md5 key-chain <名稱>`，以及 `timers`。同一組的驗證不一樣，彼此的 Hello 就被丟掉：兩台各自都當 Active、都回應虛擬 IP，記錄檔印 `%HSRP-4-BADAUTH`（VRRP、GLBP 也有），`show standby` / `show vrrp` / `show glbp` 與介面卡片會直接說是誰的驗證對不上。HSRP 沒有設定時用的是明文的 `cisco`；明文的字串在擷取到的 Hello 裡看得到，MD5 只有摘要。計時器照設定送 Hello、照 holdtime 接手（`standby 10 timers 1 3` → 3 秒接手），Standby 沒有自己設定就照 Active 的；VRRP 兩台的通告間隔不一樣也會各自當 Master。介面卡片的「驗證與計時器」可以用點的設定。
- **GLBP**：AVG（優先權最高、和 HSRP 一樣選）回答虛擬 IP 的 ARP，依 round-robin 把不同 AVF 的虛擬 MAC 交給來問的主機（host-dependent 固定同一個）；每台 AVF 轉送送到自己虛擬 MAC 的封包。AVF 失聯時，它的虛擬 MAC 在 holdtime（10 秒）內沒有人轉送，之後由其他 AVF 接手，主機的 ARP 快取不用改。
- **AAAA 與雙協定**：有全域 IPv6 位址的電腦依 RFC 6724 優先用 AAAA；`ping` 不會改用 IPv4（AAAA 寫錯或 IPv6 不通就逾時），瀏覽器與 `curl` 用 Happy Eyeballs，IPv6 沒有回應就改用 IPv4（會通，但慢一點）。只有 IPv4 的電腦根本不問 AAAA。AAAA 也會進 DNS 快取（`resolvectl show-cache` 的 `IN AAAA`）。
- **IPv6 經過只有 IPv4 的網路**：GRE（協定 47）可以同時載 IPv4 與 IPv6；`tunnel mode ipv6ip`（6in4，協定 41，MTU 1480）只載 IPv6；`tunnel mode ipsec ipv4` 的 VTI 只載 IPv4（OSPFv3 的 Hello 也過不去）。OSPFv3 在 Tunnel 上用 link-local 建鄰居，預設 point-to-point、cost 1000。
- **IPv6 ACL**：和 IPv4 的 ACL 是兩套，IPv4 的 ACL 管不到 IPv6。結尾隱含 `permit icmp any any nd-na`、`nd-ns` 再 `deny ipv6 any any`；自己在最後寫了 `deny ipv6 any any`，鄰居探索就被擋掉，整個網段的 IPv6 都會斷。
- **BGP 的最佳路徑**：weight → local-preference → 自己發出的 → AS path 長短 → origin → MED（同一個鄰居 AS 才比）→ eBGP 比 iBGP 好 → 往下一站的 IGP metric → Router ID。下一站查不到 (inaccessible) 的路不能當最佳路徑。
- **iBGP**：可以隔好幾台路由器，通常用 Loopback 建立：沒有 `update-source` 時 TCP 179 從出口介面的位址送出，對方設定的鄰居對不上就停在 Active（只要一個方向對得上就起得來）。送給 iBGP 鄰居時 AS path 與下一站都不變，邊界路由器要 `next-hop-self`；從 iBGP 學到的路不轉送給其他 iBGP 鄰居，中間沒有 BGP 的路由器會變成黑洞，要全網狀或 route reflector（反射的路帶 Originator 與 Cluster list）。iBGP 的管理距離 200，比 OSPF 大；`redistribute bgp` 預設不包含 iBGP 的路。eBGP 的 TTL 是 1，用 Loopback 建立要 `ebgp-multihop`。community 要 `send-community` 才會送出去，`no-export` 不出 AS、`no-advertise` 不送任何人；沒有 `ip bgp-community new-format` 時 IOS 印成十進位。同時接兩家 ISP 時，從 ISP-A 學到的路如果沒有過濾就送給 ISP-B，ISP-B 會把往 ISP-A 的流量丟給你（ISP 偏好客戶給的路），公司就成了兩家 ISP 之間的轉運站。
- **Port Security**：maximum 預設 1，安全位址依序是設定的（靜態、sticky）、再來是先看到的 MAC；超過就是違規：protect 默默丟掉、restrict 丟掉並記紀錄與計次數、shutdown（預設）把埠關成 err-disabled。先打開 switchport port-security 再設 maximum，預設的 shutdown 可能已經把埠關掉了。
- **MAC 位址表決定訊框送到哪裡**：靜態項目（`mac address-table static <MAC> vlan <n> interface <埠>`）指到別的埠時，要給那個 MAC 的訊框只送往它寫的埠（接在那裡的設備收得到，封包擷取看得到），真正的主人收不到，連單點傳送的 ARP 回覆也回不來。主機可以改網卡的 MAC（`sudo ip link set dev eth0 address <MAC>`，`ethtool -P eth0` 看燒在網卡上的那一個）：同一個 VLAN 裡兩張網卡用同一個 MAC 時，交換器只記得最後送出訊框的那一張，訊框就送給它（冒用的那一台看得到別人的流量，真的那一台收不到；誰送訊框表就指回誰）。交換器的記錄檔印 `%SW_MATM-4-MACFLAP_NOTIF: Host … is flapping between port … and port …`。同一組 HSRP / VRRP 有兩台都當 Active 時，夾在中間的交換器也會看到虛擬 MAC 在兩個埠之間跳。Port Security 指定了那個埠原本的 MAC，冒用的訊框一進來就違規。
- **MAC 位址表的容量**：表滿了新的 MAC 學不進來，目的地不在表裡的訊框泛洪到整個 VLAN；MAC flooding 的攻擊工具送得到的每一台交換器都會被塞滿。擋住之後亂造的項目要等老化（300 秒）或 clear；學到它們的埠斷線時會立刻清掉。靜態的 MAC 不受影響。
- **雙重標籤**：Access 埠照收標籤剛好是自己 VLAN 的訊框；Trunk 送出 Native VLAN 時不加標籤，所以外層被拿掉後，裡面那層就被對面當真。只能單向（回覆回不去）。
- **管理存取**：FortiGate 每個介面各自決定開放 ping / HTTPS / SSH / SNMP / HTTP / Telnet。
- **故障模擬**：任何設備都可以關機，路由器的介面與交換器的連接埠可以 `shutdown`；錯誤訊息會指出是哪一台關機或哪個介面被停用。

## ECMP 的雜湊與動態負載平衡

- **每台交換器各算各的**：好幾條一樣好的路，Nexus 照 `ip load-sharing` 指定的欄位（預設是來源與目的位址加上第四層的來源與目的埠）和自己的種子（Universal-id，每一台都不一樣）算雜湊，同一條流永遠走同一條。只寫 `address source-destination` 就不看埠：同一對位址之間開再多連線都走同一條。IOS 的設備維持 CEF 的 per-destination（只看位址）。ICMP 沒有埠，同一對位址永遠同一條；TCP / UDP 的每一條連線來源埠不同，可能走不同的路（背景流量的來源埠整條連線固定）。
- **RoCE 的熵在 UDP 來源埠**：RoCEv2 的目的埠固定是 4791，來源埠是核心照兩端的 QP 編號算出來的（和 Linux 的 `rdma_get_udp_sport` 同一個算法，落在 49152 – 65535）。訓練工作的每條連線預設只開一個 QP；GPU 伺服器上 `export NCCL_IB_QPS_PER_CONNECTION=4`（或「網路設定」裡「訓練工作」的 QP 數，1 – 16）讓每條連線開好幾個，每個 QP 各自被雜湊。`rdma res show qp` 列出每個 QP 與它的來源埠，拿去 Nexus 上 `show routing hash <來源> <目的> <來源埠> 4791` 就知道它被分到哪一條上行。
- **照流分、不是照量分**：流很少又很大的時候，幾條流撞在同一條上行是常態。測試結果會說哪一台把這條流分到哪個埠、上面擠了幾條、哪幾條是空的；雜湊沒看埠而連線開了好幾個 QP 也會指出來。訓練流量算進每一段線路的負載（流量熱圖）與介面的計數器（`show interface` 的 output rate）。
- **動態負載平衡 (DLB)**：Nexus 9364C-GX 的 `hardware profile dlb`，把幾條第三層的上行交給 DLB，要存檔再重新開機才生效（`show hardware profile dlb` 的 Configured 與 Applied）。flowlet 模式：每條流放到當下最不忙的出口，不再看雜湊。per-packet 模式：每個封包各自挑出口，流量最平均，但封包會亂序 —— RoCE 的 RC QP 把亂序當成掉封包、整段重傳，速率只剩三成，網路卡的 out_of_sequence 會一直增加。
- **塞滿的線路**：背景流量（伺服器設定頁的「持續傳輸」）除了目前的速率與瓶頸，還會標出「要的量拿到了，但經過的那個交換器出口已經塞滿、好幾條流在搶」：佇列一直是滿的，封包會被丟掉、重送。關卡可以拿它當目標（線上服務不能經過塞滿的線路）。
- **兩台交換器之間好幾條線**：每條線各建一個 BGP 鄰居關係，`maximum-paths` 夠大的話每一條都是一個下一站。等價路徑不看頻寬：25G 與 100G 的線一起用，流量照條數分，慢的那條先滿。
- **多張網路卡的主機**：RDMA 的裝置綁在某一張網路卡上，從哪一張的位址送出去就從哪一張出去（好幾張網路卡都有路到同一個目的地時不會走錯）；主機的靜態路由在 `ip route` 看得到。
