# 模擬的範圍與簡化

[← README](../README.md)　｜　功能做到哪裡、還可以做什麼：[PLAN.md](../PLAN.md)

遊戲的原則是行為以真實設備為準；不得不簡化的地方都列在這裡，不默默省略。

- ECMP 的雜湊不是 Nexus 晶片裡真正的演算法：同樣的位址與埠，在真的設備上會被分到哪一條和這裡不會一樣（`show routing hash` 的結果和這個模擬的轉送是一致的）。rotate 與 concatenation 只當成雜湊的另一個輸入；沒有做 exclude-l3-proto 與特定機型的 lb-keyshift。DLB 的 flowlet 是「放流量的時候挑最不忙的出口」，沒有模擬 flowlet-aging 的時間與 DRE 的七個等級（設定收得進去、不影響結果）；per-packet 固定剩下三成；沒有做 static-pinning 與 Silicon One 的 policy-driven 模式。一條連線最多算 16 個 QP（NCCL 本身的上限是 128）。

- 無損乙太網路是「算結果」的模型，不是一個一個封包排隊：丟封包的流固定剩下理想速率的 25%、只有 ECN 沒有 PFC 是 70%、ECN 與 PFC 都有是 98%；只靠 PFC 時，被拖慢的流降到和塞住的那一條一樣快。pause 的次數、丟棄與 ECN 標記的數量是依超出的流量估的，用來看「有沒有、在哪裡」，不是實際設備會出現的數字。沒有模擬緩衝區的大小（headroom、xoff 的門檻）、PFC 的死結、DCQCN 的參數、CNP 走哪一個佇列；PFC watchdog 沒有自動恢復的計時。Nexus 之間的 DCBX 只看兩邊有沒有 no-drop 的類別；伺服器一律不跑 DCBX。
- GPU 伺服器的 BMC 在模擬裡是主機的一張網路卡（真的 BMC 是主機板上獨立的一台小電腦，有自己的作業系統與路由表）。
- MAC 位址表會學習、過期與泛洪，但實際的轉送路徑仍然由拓撲算出，所以不會出現「表裡的項目指到錯的埠」這種狀況。
- 電腦與伺服器一律是 Linux（Ubuntu 風格的 bash、iproute2、NetworkManager、systemd-resolved），沒有 Windows 與 macOS 的主機。DHCP 要不到位址時主機會自己編一個 169.254.x.x（IPv4 link-local，Windows 叫 APIPA；一般的 Linux 要開 `ipv4.link-local` 才會這樣做）。`ping` 預設送 4 個就停（真的要按 Ctrl-C）。`nslookup`、`dig` 直接問伺服器（相當於 `/etc/resolv.conf` 指向真正的伺服器，而不是 127.0.0.53 的 stub）。
- 網際網路裡的那幾站（traceroute 的 100.64.x.x 與 `* * *`）是依目的位址固定算出來的，只是讓「不是一站就到」看得出來，不是真的路由；網際網路上的主機一律當成 TTL 從 64 開始。
- 只有 SSH / Telnet 是長時間保持的連線；ping、curl、iperf3 建立之後就結束了。
- 封包擷取記錄的是模擬裡真的跑過的訊框（測試、終端機指令、檔案傳輸、SNMP、背景的 BPDU、CDP、LLDP 與 DTP）；持續傳輸的背景流量、OSPF Hello、VRRP 通告只算進計數器，不會出現在擷取畫面上。檔案傳輸只記下開頭幾個封包，不會把 70 萬個 TFTP 區塊一個一個列出來。
- FortiGate 的 sniffer 與 debug flow 是在背景執行，輸入任何指令就會停止（相當於 Ctrl-C）。IOS 的 `debug` 做了 `ip packet`、`ip icmp`、`ip ospf adj / hello`、`ip dhcp server packet / events`、`crypto isakmp / ikev2 / ipsec`；OSPF 與 crypto 的 debug 只印「卡住的原因」與協商的關鍵步驟，不會把正常運作時的每一個 Hello、每一個 IKE 封包都列出來。
- 全域的 OSPF 程序固定是 `ospf 1`，每個 VRF 再各有一個程序；網路類型有 broadcast、point-to-point、point-to-multipoint，沒有 non-broadcast（NBMA 與 `neighbor` 指令）與 `point-to-multipoint non-broadcast`；部分互通的 broadcast 網段（E-Tree、Private VLAN、DMVPN）的 DR 選舉是整個網段一起算，不是每台照自己聽到的 Hello 各選各的；沒有虛擬連結 (virtual link)、Type-4 ASBR summary 的顯示與 NSSA 的 P-bit 選項；OSPFv3 沒有 stub / NSSA；`show ip ospf database` 是依計算結果整理的摘要，不是逐筆 LSA 的洪泛。
- BGP 只跑在全域的路由表（沒有 `address-family ipv4 vrf`、MP-BGP 與 route-target），community 只有 standard（沒有 expanded 與 extended），沒有 confederation、cluster-id、peer-group、BGP 的 `network` 對 IGP 路由沿用原本的下一站；網際網路的核心簡化成一個 AS 64999，ISP 對客戶路由的偏好簡化成 local-preference 200。
- 維護模式只做了預設的 isolate：沒有自訂的 maintenance profile、`shutdown` 模式、timeout、on-reload reset-reason 與 snapshot-delay，OSPF 與 PIM 的 isolate 也沒有。快照只記介面與路由的數量，`show snapshots compare` 不加 summary 時印的是同一張表。「連線被切斷」只看背景的 TCP 流量（RDMA 的訓練流量只在 reload 時提醒）；BGP 鄰居關係被手動關掉造成的短暫掉包不算。
- NFS 與 checkpoint：只有「掛得上、寫多快」。沒有 NFS 的版本與選項（nconnect、rsize / wsize）、pNFS 與平行檔案系統把一個檔案分散到好幾台、儲存節點本身磁碟的寫入上限、匯出目錄的用戶端限制、讀資料集的流量；用 mount 掛上去的來源同時寫進 /etc/fstab（真的系統要自己改）；checkpoint 一直在寫（把時間停在寫入的那幾分鐘），不會每小時來一次。
- Ansible 的範本：沒有 macro、include / extends、set、filter 區塊、`{%-` 的空白控制、字典的 `.items()`、括號的運算；只有區塊標籤的那一行整行拿掉（等於 trim_blocks 加 lstrip_blocks）。`nxos_config` 只會加、不會刪（沒有 `replace: block`、沒有 `no` 開頭的行的特別處理）；NX-OS 的資源模組（nxos_bgp_global、nxos_l3_interfaces…）沒有做。變數的優先順序只分 inventory 的群組變數 → group_vars → inventory 的主機變數 → host_vars → play 的 vars → vars_files。沒有 ansible-vault、roles、handlers、tags。ZTP（POAP）只在說明裡，新的 Leaf 開場就已經有管理位址。
- VXLAN：沒有多點傳送的 underlay（`mcast-group` 記得住，但沒有 PIM，VNI 是 Down）、vPC 的 anycast VTEP、VXLAN 的路由（L3VNI）。同一對 VTEP 之間的流量都畫在同一條 underlay 的路上（沒有外層 UDP 來源埠的熵）；DHCP、OSPF 的鄰居這些在路由算好之前就需要第二層的東西不會跨過 VXLAN；只有單邊列了對端時，另一邊連已經學到 MAC 的單點傳送也送不回去（真的設備可以）。
- BGP EVPN：沒有 `rewrite-evpn-rt-asn`、ESI 多重歸屬、MAC mobility 的序號與重複 MAC 偵測、4-byte AS 的 route-target、IPv6 的 address-family。一個「來源」（一台 VTEP 的一個 VNI）的 Type-2 與 Type-3 當成走同一條路；套在 l2vpn evpn 鄰居上的 route-map 只看有沒有 `match`（有 match 的那一條當作不符合）。`suppress-arp` 不需要另外切 TCAM（93180YC-FX 是 CloudScale 的機種）；Leaf 自己要找遠端主機時還是會發 ARP。`show mac address-table` 沿用原本的格式，BGP 告知的項目一樣顯示成 DYNAMIC（實機前面是 C）。`feature fabric forwarding` 可以打但不是必要的（照 10.5 的文件）。
- 租戶的路由（L3VNI）：只有 Type-5（VRF 發布的網段），沒有帶 L3VNI 的主機路由（Type-2 的 MAC-IP 進 VRF）—— VRF 裡跨機櫃的同一個網段靠 L2VNI 橋接；同一台設備上的兩個 VRF 不會照 route-target 互相匯入（要互通的服務放在另一台 Leaf）；沒有 `import map` / `export map`、`import vrf default`（集中式的 route leaking）、VRF 裡的 BGP 鄰居（接外部路由器）、`aggregate-address`、Type-5 的 gateway IP 與 router MAC 的檢查。`redistribute direct` 的 route-map 支援 prefix-list 與 ACL 的 match；Cisco 範例裡的 `match tag`（搭配 `ip address … tag`）沒有做。`show ip route vrf` 沿用 IOS 的格式，只在 EVPN 的路後面加上 NX-OS 的 VXLAN 欄位。
- NTP 只有一台伺服器、沒有驗證；設備的時鐘不會慢慢漂移（沒對時的誤差是固定的）。
- 背景流量之間用 max-min 公平分配近似 TCP 的行為，沒有模擬壅塞控制本身。佇列的延遲與遺失用「TCP 會把佇列塞滿」的穩態估計（平均約七成滿、遺失率隨流量條數增加），不是逐封包的模擬；營運商的管制 (policing) 也是用估計的遺失率。Hub 的碰撞只反映在速率打折上。
- QoS 只模擬路由器的 MQC 與 Catalyst 2960 的 `mls qos` 信任邊界；交換器自己的出口佇列（`srr-queue`）、WRED、NBAR 的完整協定庫、FortiGate 的流量整形都沒有做。Wi-Fi 的 WMM 也沒有。
- FortiGate 的安全設定檔只有網頁過濾（FortiGuard 類別，網站的類別是關卡設定的；沒有 URL 清單、評等覆寫、警告 / 驗證動作）與三種內建的 SSL 檢查（no-inspection、certificate-inspection、deep-inspection；沒有豁免清單與自訂設定檔）；應用程式控管依埠號或網址的主機名稱辨識少數幾個應用程式（BitTorrent、Tor、Facebook、YouTube、Steam），IPS 只有幾個代表性的攻擊特徵（Log4Shell、SQL injection、Shellshock）與依嚴重程度封鎖；DNS 過濾依 FortiGuard 類別把名稱換成 208.91.112.55（沒有 DoH 的偵測、安全搜尋與自訂網域清單），防毒只比對關卡放在網站上的病毒（EICAR 測試檔），沒有沙箱、郵件與檔案類型過濾。
- IOS 的 Zone-Based Firewall 只在路由器上（match protocol 認得常用的協定，用埠號判斷、沒有深層檢查）；沒有 parameter-map（逾時、半開連線上限）、沒有 L7 的 inspect 政策、沒有 zone 內的政策；GUI 只編輯「一個協定清單 + inspect / pass」的簡化政策。時間型 ACL、Reflexive ACL 還沒有。
- Console 線不畫在 3D 場景上，接上之後就是那台設備的命令列（沒有 line con 0 的密碼與 exec-timeout、沒有斷線的 BREAK 與密碼復原）；只有標成「在機房裡」的設備不能從面板直接設定，其他設備的 CLI 分頁也當成 Console。
- breakout 只有 Nexus 的 QSFP 埠（25g-4x、10g-4x）與 QSFP-DD 埠（100g-4x）：分歧線在場景裡畫成四條獨立的線；沒有 40G 的 QSFP+、8 × 50G 與 Catalyst 的 breakout。
- 線材與 FEC：FEC 只分成 RS、FC、關閉三個家族比對（RS-FEC 的幾種變體當成相容），沒有修正前的錯誤率與 FEC 的計數器；被動銅纜「超過一點點」固定是兩成以內、只有 400G 才有這個灰色地帶；AEC、AOC 的耗電只有數字，沒有算進設備的用電；沒有 OSFP 與 800G。
- 電源：每個 PSU 接哪一路、機櫃的 PDU 與斷路器（只有三相 415 V 的三種規格）。沒有 PDU 的插座數、三相之間平不平衡、啟動的突波，斷路器是「超過額定就立刻跳」（真的斷路器看超過多少、持續多久）；耗電只有 GPU 伺服器分閒置與滿載，其他設備是固定的數字。只有防火牆 FG-100F、Catalyst 9300、Nexus、9800、機架伺服器有兩個電源槽，GPU 伺服器有四個。散熱（氣冷、水冷）只在知識庫與觀察題裡。
- VTP：同步是立即的；版本 1 / 2 的設定和 server 的 VLAN 為了方便貼回而印在 running-config（真的 IOS 存在 vlan.dat，server / client 模式的 VLAN 不會出現在 running-config），版本 3 的 VLAN 照 IOS 不印。版本 3 只有 VLAN 這個功能（沒有 MST 與 UNKNOWN 的同步、沒有 `vtp primary mst`）；primary server 的身分存在設備上（重新開機還在），`vtp password … hidden | secret` 沒有做；版本 3 與 1 / 2 的交換器不互相同步（真的設備在版本 2 的鄰居前面會退回版本 2 的通告）。pruning 不分版本都由 server 開、整個網域跟著開；Trunk 對面是 transparent、off 或不跑 VTP 的設備時不做 pruning（全部照送）；判斷「誰需要這個 VLAN」看的是有連線的 access 埠、語音 VLAN、Private VLAN、VLAN 介面與接到其他設備的 Trunk，不看 STP 的拓撲。
- FortiGate 的 HA 只有兩台一組的 Active-Passive：heartbeat 要兩台直接對接（不能經過交換器）、換手是立即的（沒有 hello 計時與 GARP 的時間差）、沒有 Active-Active、虛擬叢集、管理介面 (ha-mgmt-interface) 與 `execute ha manage`；HA uptime 簡化成「本來就是主要機的那台」。
- SD-WAN 只有 FortiGate、一組效能 SLA（用 ping 量測）：線路品質是 ISP 線路的固定設定（不會隨時段變化），只影響效能 SLA 與語音的 MOS，不影響傳輸速率；規則只比對目的位址、協定與埠（沒有應用程式辨識與 Internet Service Database），也沒有依頻寬比例分配與 ADVPN。
- IP 電話只有 G.711；CUCM 只做註冊與分機（沒有撥號規則、語音信箱、會議）。通話的訊令（SIP）只用來判斷註冊，媒體 (RTP) 才走實際的路徑算品質。
- DTP 不模擬 VTP 網域不同造成的協商失敗，也不模擬經過非網管交換器的 DTP。雙重標籤 (double tagging) 的 VLAN hopping 只在觀念題出現。
- 遠端存取的 SSL-VPN 沒有連線建立的時間。
- STP 以每個 VLAN 各算一棵樹的方式近似 Rapid PVST+，只處理交換器直接相連的情況；非網管交換器形成迴圈會被判定為廣播風暴。Loop Guard 用「BPDU 正常的話這個埠應該是什麼角色」判斷，沒有模擬 BPDU 逐漸消失的過程（max age）。邊緣埠用的是傳統的 30 秒計時（和 Cisco 預設的 PVST+ 一樣）。
- DNS 查詢優先經由 IPv4 送到 DNS 伺服器（只有 IPv6 的主機改用 DHCPv6 告知的 IPv6 DNS 伺服器）；網際網路（ISP）的 IPv6 只在關卡設定的線路上有（鏈路的 RA 與 DHCPv6 Prefix Delegation，沒有 IA_NA 與 DHCPv6 的 DNS 選項）；IOS 的 PD 立刻拿到前綴（沒有 Solicit / Advertise 的計時與續約）；NAT64 只有 IOS XE 的 stateful 加 overload（沒有 stateless、靜態對應、v4v6 方向、FortiGate 的 NAT64 / NAT46、主機上的 464XLAT），DNS64 在 DNS 伺服器的分頁開（沒有 exclude 清單與 RA 的 PREF64 選項）。IPsec 有 IKEv1 與 IKEv2；IKEv1 只用預先共用金鑰，IKEv2 可以用預先共用金鑰或 IOS 之間的憑證 (rsa-sig)，沒有 EAP、ECDSA、FortiGate 的憑證與 `match certificate`；CA 自動核發（沒有人工核准、撤銷與 OCSP）；IOS 的 IKEv2 smart defaults 簡化成 AES-CBC-128/256、SHA-1/256、DH 2/5/14/19 的組合。Tunnel 介面只有 IOS 路由器有（沒有 FortiGate 的 IPsec 介面模式、L3 交換器的 Tunnel、GRE over IPv6、tunnel vrf）；OSPF 沒有 point-to-multipoint；NHRP 的註冊與解析是即時的（沒有計時重送），NHRP 項目到 holdtime 才過期；DMVPN 不能放在 NAT 後面、沒有 IPv6 的 NHRP；NAT-T 的 NAT 對應一直保留（不模擬 NAT keepalive 與轉換逾時）。圖形介面建立的 FortiGate 通道會自動帶出通往對端的路由（相當於用精靈建立）。SSL-VPN 的加密流量在引擎內部仍然當成一層封裝來處理。
- Wi-Fi 的訊號依距離估算再扣掉沿路穿過的牆，沒有反射、多路徑與樓層；牆只能由關卡預先放好，自由模式還不能畫牆。漫遊中斷的時間是估計值（有沒有開 802.11r 差很多），不是逐封包量出來的。無線控制器沒有 DNS 探索、DTLS、映像檔下載、AP group / tag 與跨控制器漫遊 (Mobility Group)，只能用圖形介面設定。
- 802.1X 有帳號密碼與電腦憑證（EAP-TLS）兩種；憑證只檢查由誰簽發與有效期間。
- 路由重分配有 OSPF、EIGRP、BGP 之間，以及靜態與直連；重分配進 EIGRP 不能套 route-map 與 tag，兩個地方雙向重分配造成的路由迴圈沒有模擬（每次重算都會收斂成同一個結果）；IPv4 的 EIGRP 還不能重分配 RIP 的路（EIGRP for IPv6 可以重分配 RIPng）。
- RIP 沒有 `offset-list`、`distribute-list`、`neighbor`（單點傳送更新）與 `validate-update-source` 的開關；設定改了路馬上學到（沒有 30 秒週期造成的等待），只有失聯要等 invalid / flush。
- 傳統的 inside / outside NAT 不處理 hairpin（內部連靜態 NAT 的公用位址不通），要改用 NVI（`ip nat enable`）或 split DNS；FortiGate 的 VIP 也還不能套用在內部介面上做 hairpin。
- EIGRP（IPv4 與 IPv6、傳統模式與 named mode）：一台只跑一個程序（named mode 一個名稱底下各一個 address-family）、只在全域的路由表（沒有 `address-family … vrf`），沒有 `distribute-list`、`offset-list`、stub 的 `leak-map`；可靠度與負載固定是 255 與 1。DUAL 的 Query / Reply：還活著的鄰居當作立刻回覆（不模擬 Query 在鄰居之間一層一層擴散的時間），只有「已經不在、Hold time 還沒到」的鄰居不會回；SIA-Query 只在 90 秒時記一次狀態（沒有 SIA-Reply 讓 Active timer 重新計算），3 分鐘到了直接重設。wide metric 的預設延遲照 Cisco 的規則推算（1 Gbps 以下和傳統模式一樣，超過 1 Gbps 是 10¹³ ÷ 頻寬），沒有找到每種介面的官方輸出逐一核對；named mode 沒有 `metric version 32bit`、`metric rib-scale` 的調整。EIGRP for IPv6 的重分配只有 connected、static、RIPng（沒有 OSPFv3）；純 IPv6 路由器選不出 Router ID 時的訊息是這個模擬的說明文字，不是 IOS 的原文。RIPng 的計時固定（30 / 180 / 0 / 120，沒有 `timers` 指令），沒有 `distribute-list`、`summary-prefix` 與 IPsec 驗證；更新改了馬上學到（沒有 30 秒週期的等待）。政策路由只有 `set ip next-hop` 與 `set ip default next-hop`（沒有 `set interface`、`verify-availability` 搭配 track），FortiGate 的政策路由還沒有做。
- MTU：TCP 用一個裝滿的資料區段代表一次大量傳輸，PMTUD 的結果不會被記住（每次連線都重新發現）；IPsec 的額外負擔固定算 73 位元組（實際依加密演算法與填充大約 50 – 73），SSL-VPN 與雲端的 VPN 沒有算；FortiGate 的介面 MTU 與 `tcp-mss` 還不能改。
- HTTPS 只模擬憑證驗證的結果（信任的 CA、中繼憑證鏈、有效期間、SAN、撤銷）與 Let's Encrypt 的續約：沒有 TLS 版本與加密套件的協商；「瀏覽器」只存在於任務的目標裡（它會自己補中繼憑證、查撤銷），終端機只有 curl。網頁內容只有標題。
- VRF 只有 VRF-Lite：介面、直連與靜態路由、每個 VRF 自己的 OSPF 程序、用靜態路由的路由洩漏、`show`、`ping vrf`；BGP 還不分 VRF，沒有 route-target 的匯入匯出、`route-replicate` 與 MPLS VPN。
- Docker 只有預設的 bridge 網路與 `-p` 發佈：沒有自訂網路與容器之間用名稱互連、host / macvlan 網路、Compose、volume；映像檔只有幾個常見的（nginx、httpd、grafana、mysql、postgres、redis、portainer），`docker run` 的 `-e`、`-v`、`--restart` 會接受但沒有作用。
- IPv6 有 SLAAC、DHCPv6（stateless / stateful、relay、Prefix Delegation 的用戶端）、靜態路由、OSPFv3（沒有 IPsec 驗證與 area range）、IOS 的 IPv6 ACL、FortiGate 的 IPv6 政策與前綴委派（介面只有 static、dhcp、delegated 三種模式；沒有 IPv6 的位址物件，政策直接寫 all 或網段；IPv6 不做 NAT）、IOS XE 的 stateful NAT64 與 DNS64。主機的 SLAAC 位址用 EUI-64（現在的 Linux 與 Windows 預設其實是穩定的隨機介面識別碼，再加上暫時位址）。
- 兩種 CLI 都只涵蓋這個遊戲有模擬的功能。
- Nexus 也用 IOS 風格的 CLI 操作。FortiOS 的升級路徑簡化成「同一個主版本、次版本一次最多跳兩版」。
- 檔案傳輸有 TFTP、FTP 與 SCP，沒有 SFTP。
- RESTCONF 只有介面、主機名稱、VLAN 與靜態路由幾個 YANG 路徑，內容只接受 JSON；NETCONF 只有 running 資料庫，沒有 gNMI；Catalyst Center 的 API 只能讀取（設備清單、問題清單），範本只能在圖形介面部署（Velocity 只有變數，沒有 #if / #foreach），沒有 SD-Access。Ansible 沒有 roles、handlers、host_vars 檔案與 Vault，Jinja 只有變數與幾個常用的 filter。雲端沒有 Direct Connect，VPN 只有一條通道（AWS 實際上給兩條），EC2 由關卡建立；Terraform 只支援 aws_security_group（inline 規則），沒有變數、模組、遠端 backend 與 state lock。
- 故障演練的故障只從固定的種類裡挑（沒有 IPv6、無線控制器與 BGP 的故障），只有 IPv6 的關卡挑不到故障。模擬考的題目來自題庫，題型只有單選；Network+ 的領域是依 CCNA 條目對照的近似。評分的標準時間是依目標數估計的，不是每一關各自訂的。
- SNMP 只回答系統資訊與介面表（名稱、速率、狀態、位元組與錯誤計數器），沒有 MIB 瀏覽器、`snmpwalk` 與 SET；Trap 只有 linkUp、linkDown、coldStart、authenticationFailure。

- **DoS**：SYN flood 讓目的主機那個埠的新連線全部排不進去（真實的情況是大部分逾時、偶爾連得上）；主機開著 SYN cookie 就完全不受影響（真實的情況是連線少了一些 TCP 選項、CPU 會升高）。DoS 政策超過門檻、動作是 block 時，攻擊流量整個被丟掉、正常的連線不受影響（真實的 FortiGate 丟的是超過門檻的那一部分，也可能丟到正常的 SYN，所以另外有 proxy 的動作；這裡把 proxy 當成 block）。防火牆的連線表只顯示被佔了幾筆，滿了也不會影響其他流量。灌滿線路的洪水只影響傳輸速率（iperf3、速率的目標、背景流量），ping 與單一的 TCP 連線照樣會通（真實的情況是大量掉包）；被灌滿的線只剩 2%、ACK 的方向被灌滿剩三成，都是估計值。業者的黑洞只認 65535:666，任何鄰居送來的都照辦（真實的業者只收客戶自己網段裡的 /32，而且各家約定的 community 不一樣）；沒有清洗服務、Flowspec、uRPF 形式的來源黑洞。`sysctl -w` 的設定不會因為重新開機消失，也沒有 /etc/sysctl.d。
- **Wi-Fi 的空中時間**：只算信標與固定速率的流量（攝影機的影像、多點傳送）；一般的 TCP 流量之間還是照線路的頻寬分，不另外算各自佔了多少時間。實際吞吐量一律估成連線速率的一半；信標的大小固定（約 300 位元組），沒有 probe response 與其他管理訊框的開銷。最低資料速率是整台基地台一個值（真實的設備可以分頻段、分 SSID，還分成 basic 與 supported 兩種速率）；調高之後涵蓋範圍不會跟著縮小，只是撐不到的用戶端連不上來。沒有 airtime fairness、band steering、OFDMA。舊型無線攝影機的連線速率只有四階（54 / 11 / 5.5 / 2 Mbps）。
