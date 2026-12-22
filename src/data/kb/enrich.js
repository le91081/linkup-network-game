// 知識庫：替原本只有一兩段的文章補上內容（網路基礎、IP 服務、交換、路由、網路安全）。另一半在 enrich2.js。
// 以文章的 id 為鍵，index.js 把這裡的 body / pit / cmd / see 接在原本的後面；steps、fig 是原本沒有才補上。
// 文章本身（標題、摘要、關鍵字、標籤）還是在各分類的檔案裡。
export const ENRICH_A = {
  // ── 網路基礎 ──
  osi: {
    body: ['TCP/IP 模型把上面三層合成「應用層」、下面兩層合成「網路存取層」，所以只有四層；實務上講的「第二層交換器、第三層路由、第七層負載平衡」用的都是 OSI 的編號。每一層的資料單位有自己的名字：第四層叫區段 (segment)、第三層叫封包 (packet)、第二層叫訊框 (frame)，往下每經過一層就多包一個標頭。'],
    pit: ['背得出七層的名稱卻不會用：重點是「這個症狀是哪一層的問題」，以及每種設備看到哪一層。'],
    see: ['encapsulation', 'troubleshooting', 'tcp-udp'],
  },
  gateway: {
    body: ['電腦怎麼知道閘道是誰：手動設定，或由 DHCP 的 option 3 給。閘道只有一個位址，那台路由器壞了整個網段就出不去，所以重要的網段用 HSRP / VRRP 讓兩台路由器共用一個虛擬的位址，電腦填的是虛擬的那一個。'],
    cmd: [{ v: 'Linux', c: ['ip route', 'ip neigh'] }, { v: 'Cisco IOS（L2 交換器）', c: ['ip default-gateway 10.0.99.1'] }],
    see: ['fhrp', 'static-route', 'arp', 'dhcp'],
  },
  'private-ip': {
    body: ['私有位址可以重複用，也就代表兩個各自規劃的網路接在一起時可能撞在一起：公司合併、VPN 連到客戶、家裡的 192.168.1.0/24 和辦公室的一樣。位址重疊時路由分不出哪一邊，只能重新編址或兩邊都做 NAT，所以規劃時避開最常見的 192.168.0.0/24、192.168.1.0/24。'],
    fig: { type: 'table', head: ['範圍', '大小', '常見的用途'], rows: [['10.0.0.0/8', '約 1677 萬個', '大型企業、資料中心、雲端的 VPC'], ['172.16.0.0/12（172.16 – 172.31）', '約 104 萬個', '中型網路、Docker 的預設網段'], ['192.168.0.0/16', '約 6.5 萬個', '家用與小型辦公室'], ['100.64.0.0/10', '約 419 萬個', '電信業者的 CGNAT（不是給用戶自己用的）'], ['169.254.0.0/16', '—', 'IPv4 link-local（Windows、macOS 在 DHCP 失敗時自己編的 APIPA）']] },
    pit: ['把私有位址寫進公開的 DNS：外面的人解析得到，卻永遠連不到。', '以為用私有位址就是安全的：NAT 只是剛好擋住從外面主動連進來的，不是防火牆。'],
    see: ['nat', 'home-router', 'ip-address', 'apipa'],
  },
  apipa: {
    body: ['Windows 與 macOS 預設都有這個行為（標準的名字是 IPv4 link-local，RFC 3927）：等 DHCP 等不到，就在 169.254.1.0 到 169.254.254.255 之間隨機挑一個，先用 ARP 確認沒有人用。這種位址沒有閘道，路由器也不會轉送，所以只能在同一個網段裡用。', 'Linux 看是誰在要位址：Ubuntu 24.04 的 NetworkManager 的 ipv4.link-local 預設只有 ipv4.method 設成 link-local 才用，DHCP 要不到就是沒有 IPv4 位址（這個遊戲的電腦就是這樣）；Ubuntu Server 的 netplan / systemd-networkd 預設也不用；自己跑的 dhcpcd 預設會。', '拿到 169.254（或沒有位址）的電腦還是會每隔一陣子重試 DHCP：伺服器修好之後不必重開機，等一下（或手動重新取得）就會拿到正常的位址。'],
    pit: ['看到電腦「有 IP」就以為 DHCP 沒問題：要看是不是 169.254 開頭。', 'Ubuntu 的電腦 ip addr 只有 inet6、沒有 inet：一樣是 DHCP 失敗，不是網卡壞了。', '兩台都是 169.254 的電腦互相 ping 得到，就以為網路是好的：它們只是剛好都失敗了。', '把 169.254.x.x 手動設成固定位址來用。'],
    cmd: [{ v: 'Linux', c: ['ip addr', 'nmcli device show eth0'] }, { v: 'Cisco IOS（DHCP 伺服器這一端）', c: ['show ip dhcp pool', 'show ip dhcp binding', 'show ip dhcp conflict'] }],
    see: ['dhcp', 'dhcp-relay', 'ip-conflict', 'private-ip'],
  },
  mac: {
    body: ['第一個位元組的最低位元是 1 的是群播位址（廣播也算），所以正常網卡的 MAC 第一個位元組一定是偶數；次低位元是 1 代表「本機管理」的位址，不是廠商燒進去的：虛擬機器、HSRP 的虛擬 MAC、手機連 Wi-Fi 用的隨機 MAC 都是這一類。', '同一個 MAC 各家的寫法不一樣：Cisco 是 001a.2b3c.4d5e，Linux 是 00:1a:2b:3c:4d:5e，Windows 是 00-1A-2B-3C-4D-5E。'],
    pit: ['用 MAC 位址當成身分驗證：它可以隨便改，Port Security 與 MAC 過濾只能擋無心的人。', '手機的隨機 MAC 讓 DHCP 保留、MAC 過濾與入口網頁的記錄失效：公司的 SSID 要請使用者關掉這個功能，或改用 802.1X。', '以為換了 IP 位址 MAC 會跟著變。'],
    cmd: [{ v: 'Linux', c: ['ip link', 'ip neigh'] }, { v: 'Cisco IOS', c: ['show mac address-table', 'show ip arp'] }],
    see: ['arp', 'mac-table', 'encapsulation', 'port-security'],
  },
  'broadcast-domain': {
    body: ['設備怎麼切：Hub 不切任何東西；交換器的每個埠切開碰撞網域，但廣播照樣送到整個 VLAN；VLAN 把一台交換器切成好幾個廣播網域；路由器（或 L3 交換器的每個 SVI）是廣播網域的邊界。所以「有幾個廣播網域」數的是 VLAN 與路由器的介面，不是交換器有幾台。', '一個廣播網域放多少台沒有硬性的數字，一般的建議是幾百台以內（一個 /24）。Wi-Fi 更要小：廣播在無線上要用最低的速率送給每一台。'],
    pit: ['以為多加一台交換器就多一個廣播網域：沒有切 VLAN，接再多台都是同一個。', '碰撞網域和廣播網域搞混：全雙工的交換器埠已經沒有碰撞，但廣播的問題還在。', '為了省事把整棟樓放在一個 /16 裡。'],
    see: ['vlan', 'hub-switch', 'storm-control', 'arp', 'svi'],
  },
  'hub-switch': {
    body: ['選設備看它工作在哪一層：只是要多幾個孔，用交換器；要把不同的網段接起來、連上網際網路，要路由器；網段之間要照規則過濾、看連線狀態，要防火牆。家用路由器是把路由器、交換器、基地台、防火牆做在同一個盒子裡。'],
    pit: ['把非網管的小交換器接在 Trunk 上：它看不懂標籤，行為依機型而定，多半是不通。', '以為交換器不用設定就一定不會出事：兩台之間多接一條線就是迴圈，不跑 STP 的小交換器會讓整個網段癱瘓。', '現在還在用 Hub：整台半雙工、共用頻寬，而且每個人都看得到別人的流量。'],
    see: ['mac-table', 'broadcast-domain', 'duplex', 'svi', 'home-router'],
  },
  ports: {
    body: ['號碼分三段：0 – 1023 是知名連接埠（伺服器用的，Linux 上要管理者權限才能開）；1024 – 49151 是註冊的；49152 – 65535 是用戶端臨時挑的來源埠（Linux 實際用 32768 – 60999）。TCP 與 UDP 的號碼各自獨立：TCP 53 和 UDP 53 是兩個不同的埠。', '伺服器「聽」在某個埠上，用戶端連過去。埠沒有人在聽時，TCP 會回一個 RST（連線被拒絕），馬上就知道；中間被防火牆丟掉則是完全沒有回應，要等到逾時。兩種症狀指向不同的地方。'],
    pit: ['ACL 寫 eq 53 卻只放行了 TCP：DNS 的查詢主要走 UDP。', '把來源埠寫死在 ACL 或防火牆政策裡：用戶端的來源埠是隨機的。', '以為換了埠號就安全了（把 SSH 改到 2222）：掃描一下就找到了。'],
    cmd: [{ v: 'Linux', c: ['ss -ltn', 'ss -lun'] }],
    see: ['tcp-udp', 'nat', 'acl', 'stateful-fw'],
  },
  // ── IP 服務 ──
  'dhcp-relay': {
    body: ['為什麼需要：用戶端要位址時連自己的 IP 都還沒有，只能送廣播，而路由器不轉送廣播。每個網段各放一台 DHCP 伺服器太難管，所以讓閘道代為轉交。同一個介面可以寫好幾個 helper-address（兩台伺服器互為備援）。', 'ip helper-address 不只轉 DHCP：預設還會轉 TFTP、DNS、時間服務、NetBIOS 等幾種 UDP 廣播，不需要的可以用 no ip forward-protocol udp 關掉。'],
    steps: { t: '跨網段拿到位址的過程', items: ['用戶端在自己的 VLAN 廣播 DHCP Discover。', '閘道（SVI 或子介面）收到，把自己這個介面的位址填進 giaddr，改成單點傳送送給 helper-address。', '伺服器看 giaddr 屬於哪個網段，從那個範圍挑一個位址，把 Offer 送回 giaddr。', '閘道再把回應送回那個 VLAN 給用戶端。Request 與 Ack 走同樣的路。'] },
    see: ['dhcp', 'svi', 'subif', 'apipa'],
  },
  'port-forward': {
    body: ['三種寫法要分清楚：連接埠轉發只把某一個埠（公用位址的 TCP 443）轉給內部的主機，其他的埠還是路由器自己的；一對一的靜態 NAT 是整個公用位址對到一台主機，所有的埠都轉（所以更要靠防火牆政策只開需要的）；DMZ 主機是家用路由器的說法，把「沒有其他規則符合的」全部丟給一台內部主機。', '對外的埠和內部的埠可以不一樣（外面 8443 → 裡面 443）。同一個公用位址的同一個埠只能轉給一台；要讓好幾台都用 443，得有好幾個公用位址，或在前面放一台反向代理依網址分流。'],
    see: ['nat', 'dmz', 'stateful-fw', 'home-router', 'dns', 'proxy'],
  },
  smtp: {
    body: ['寄信與收信是不同的協定：寄件的程式把信交給自己的郵件伺服器（Submission，TCP 587，要帳號驗證、用 STARTTLS 加密），伺服器之間互送用 TCP 25；收信的人用 IMAP（993）或 POP3（995）把信從伺服器拿下來。一般家用線路往外的 TCP 25 常被業者擋掉，就是為了防止中毒的電腦直接發垃圾信。', 'MX 記錄指向的是「名稱」（不是 IP），數字是優先順序，小的先試；那個名稱要另外有 A 記錄。對方的伺服器還會檢查你是不是冒牌的：SPF 記錄列出哪些 IP 可以替這個網域寄信，反解（PTR）要對得上，沒設好的信會被當成垃圾信或直接退回。'],
    pit: ['只開了進來的 TCP 25，忘了郵件伺服器自己也要連出去（TCP 25）與查 DNS。', 'MX 直接寫 IP 位址，或指向一個 CNAME。', '把整台郵件伺服器一對一 NAT 出去、所有的埠都開。', '沒有設 SPF 與反解：信寄得出去，對方卻收不到（進了垃圾信匣）。'],
    cmd: [{ v: 'Linux', c: ['nslookup -type=mx example.com', 'dig example.com MX', 'dig -x 203.0.113.25'] }],
    see: ['dns', 'dmz', 'port-forward', 'stateful-fw', 'tcp-udp'],
  },
  // ── 交換與 VLAN ──
  'mac-table': {
    body: ['找一台設備接在哪裡的標準做法：先用 IP 查 ARP 表得到 MAC，再用 show mac address-table address 查它從哪個埠學到；那個埠如果接的是另一台交換器，就到那一台再查一次，一路追到接終端設備的存取埠。'],
    pit: ['看到 MAC 出現在上行的 Trunk 埠就以為設備接在那裡：那只代表「往那個方向走」，要到下一台交換器繼續查。', '同一個 MAC 在兩個埠之間跳來跳去（MAC flapping）：通常是迴圈，或伺服器的網卡綁定和交換器這端沒有對上。', '靜態的 MAC 項目寫了之後設備換了埠：訊框還是被送到舊的埠。'],
    see: ['mac', 'arp', 'l2-attacks', 'port-security', 'net-docs'],
  },
  'native-vlan': {
    pit: ['兩端的 Native VLAN 不一樣：兩個 VLAN 的流量混在一起，而且不會有任何埠 down，只有 CDP 的警告。', '把使用者的 VLAN 當 Native VLAN：雙重標籤的攻擊就是從這裡跳進別的 VLAN。', '改了 Native VLAN 卻沒有把它加進 Trunk 允許的清單。', '基地台的管理流量通常不帶標籤：接基地台的 Trunk，Native VLAN 要設成它的管理 VLAN。'],
    cmd: [{ v: 'Cisco IOS', c: ['interface GigabitEthernet0/24', ' switchport trunk native vlan 999', 'vlan dot1q tag native', 'show interfaces trunk', 'show interfaces GigabitEthernet0/24 switchport'] }],
    see: ['trunk', 'l2-attacks', 'dtp', 'cdp-lldp', 'multi-vendor'],
  },
  dtp: {
    body: ['四種模式：access（永遠不當 Trunk）、trunk（永遠是 Trunk，但還是會送 DTP）、dynamic desirable（主動邀請）、dynamic auto（等別人邀請）。新的 Catalyst 預設是 dynamic auto：兩台新交換器直接對接，兩邊都在等，結果是 access。switchport nonegotiate 是連 DTP 的訊框都不送，只能用在已經寫死 access 或 trunk 的埠。'],
    pit: ['兩端都留預設值（auto + auto）：線是通的，但只有 VLAN 1 過得去。', '只下了 switchport mode trunk、沒有 nonegotiate：埠還是會回應 DTP。', '對面是伺服器、防火牆或別家的交換器，還在等它協商。', '兩台的 VTP 網域名稱不同時也談不成。'],
    cmd: [{ v: 'Cisco IOS', c: ['interface GigabitEthernet0/1', ' switchport mode access', ' switchport nonegotiate', 'show dtp interface GigabitEthernet0/1', 'show interfaces GigabitEthernet0/1 switchport'] }],
    see: ['trunk', 'l2-attacks', 'vtp', 'multi-vendor'],
  },
  vtp: {
    body: ['四種模式：server（可以改 VLAN、會通告）、client（不能改、照收到的同步）、transparent（自己的 VLAN 自己管、不同步，但會轉送別人的通告）、off（連轉送都不做）。版本 1 / 2 只同步 VLAN 1 – 1005；延伸範圍的 VLAN（1006 以上）要用 transparent 才建得起來。通告只經由 Trunk 傳。', '現在很多公司的做法是全部設成 transparent 或 off、每台自己建 VLAN（或用自動化工具推）：少一個「一接上去就全毀」的風險。'],
    pit: ['以為 client 不會蓋掉別人：client 的 revision 比較大時，它的通告一樣會被採用。', '網域名稱的大小寫打錯（它分大小寫）：不會同步，也沒有錯誤訊息。', '密碼只設了一部分的交換器。'],
    see: ['vlan', 'trunk', 'dtp', 'config-mgmt'],
  },
  udld: {
    body: ['為什麼光纖特別容易發生：一條光纖是兩芯，一芯送、一芯收，各自獨立。其中一芯斷了、收發器的發射端壞了，或跳線接錯（A 的發射接到 C 的接收），都可能讓一邊覺得「我收得到光」而維持 up。銅纜的自動協商本身就會發現單向的問題，所以 UDLD 主要用在光纖。'],
    pit: ['只開了一端：兩端都開才有用。', '以為 Loop Guard 可以取代：Loop Guard 只保護 STP（收不到 BPDU 就不轉送），UDLD 是實體層的檢查，兩個一起用。', '埠被關掉之後只重新開啟、不查原因：線還是單向的，過一下又被關。'],
    see: ['stp-guards', 'stp', 'cabling', 'transceiver', 'portfast'],
  },
  'cdp-lldp': {
    body: ['鄰居資訊有保存期限（CDP 180 秒、LLDP 120 秒）：線拔掉之後，鄰居還會在表裡留一陣子。這兩個協定只送給直接相連的那一台、不會被轉送；但隔著一台非網管的小交換器時，CDP 的訊框會被當成一般的多點傳送轉過去（LLDP 用的是規定不轉送的位址，多半會被擋下），看到的是小交換器後面的設備，容易誤判接線。'],
    pit: ['Catalyst 接別家的設備卻看不到鄰居：LLDP 預設是關的，要 lldp run。', '在接使用者或對外的埠開著 CDP：等於把型號、版本、管理位址告訴任何接上來的人。', '為了安全把所有埠的 CDP 都關掉，結果 IP 電話拿不到語音 VLAN、基地台協商不到足夠的電力。', '拔線之後馬上看 show cdp neighbors，以為線還接著。'],
    see: ['voice-vlan', 'poe', 'net-docs', 'hardening', 'multi-vendor'],
  },
  poe: {
    body: ['供電之前交換器先偵測：對面是不是需要電的設備（有特定的電阻），再依等級決定保留多少瓦，不會把電送進一般的電腦。線路有損耗：802.3af 送出 15.4 W，設備端保證拿到 12.95 W；802.3at 送 30 W，設備拿到 25.5 W；802.3bt 最高 90 W。', '算預算要用「交換器整台能供多少」而不是埠數：一台 24 埠、預算 370 W 的交換器，可以同時供 24 台 15.4 W 的設備，但只供得起 12 台 30 W 的。預算用完時，編號小的埠（或設成高優先的埠）先保住。'],
    pit: ['新的基地台接在只有 802.3af 的舊交換器上：開得了機，但關掉部分天線、速率打折，或根本不開無線電。', '只數埠、不算瓦數：前面的都亮了，後面插上去的沒有電。', '交換器自己的電源供應器壞了一顆，預算少一半。', '超過 100 公尺或用很細的線：電壓掉太多，設備一直重開機。'],
    see: ['cdp-lldp', 'voice-vlan', 'ip-camera', 'cabling', 'ups'],
  },
  'voice-vlan': {
    body: ['為什麼要分開：語音要低延遲，放在自己的 VLAN 才方便給優先權、套不同的安全規則，也不會被電腦的廣播影響。交換器的埠其實還是存取埠，只是多允許一個帶標籤的語音 VLAN；話機裡面是一台三個埠的小交換器（對上、對電腦、自己）。'],
    pit: ['語音 VLAN 的 DHCP 範圍沒有 option 150：話機有位址卻找不到設定檔伺服器。', '關掉了 CDP 與 LLDP：話機不知道語音 VLAN 是哪一個，跑到資料 VLAN 去。', '埠上開了 Port Security 只允許一個 MAC：話機加電腦至少要兩個。', '信任了電腦送來的 DSCP：任何人都可以把自己的流量標成語音。'],
    see: ['voip', 'qos', 'poe', 'cdp-lldp', 'dhcp', 'port-security'],
  },
  'igmp-snooping': {
    body: ['多點傳送的位址是 224.0.0.0 – 239.255.255.255：224.0.0.x 是同一個網段裡的協定自己用的（OSPF 的 224.0.0.5、HSRP 的 224.0.0.2），不會被路由；239.0.0.0/8 是機構內部自己規劃的，IPTV、數位看板多半用這一段。來源只管送，不知道有誰在收；想收的人自己用 IGMP 報名。'],
    pit: ['有 snooping 卻沒有 querier：一開始會通，幾分鐘後表項過期，串流又被送往整個 VLAN（或全部收不到）。', '把 snooping 關掉來「解決」收不到的問題：變成整個 VLAN 都收到。', '串流經過 Wi-Fi：無線上要用最低的速率送，一道高畫質的串流就能佔滿基地台。', '接收端在別的網段：snooping 幫不上忙，要路由器跑 PIM。'],
    see: ['pim', 'vlan', 'storm-control', 'wifi-slow', 'ip-camera'],
  },
  stack: {
    body: ['誰當 active：優先權（1 – 15，預設 1）大的優先，一樣就比 MAC 位址小的；已經在運作的 active 不會被後來加入的搶走，要等下次整組重開機才重選。所以要指定誰當 active，除了設優先權，還要注意開機的順序。成員的型號系列與軟體版本要相容，版本不同的成員會停在 version mismatch。', '堆疊對外是「一台」：一個管理位址、一個 STP 的橋接器、一份路由表。這讓跨成員的 EtherChannel 成為可能，但也代表升級軟體時整組一起重開機（除非機型支援不中斷的升級）。'],
    pit: ['下游的兩條上行都接在同一台成員上：那台壞了就全斷，堆疊等於白做。', '堆疊線只接成一串、沒有接成環：中間斷一條，堆疊裂成兩組，兩組都用同一個管理位址。', '把一台設定過的交換器直接加進堆疊：它可能帶著比較高的優先權搶走 active，用自己的設定蓋掉整組。'],
    see: ['etherchannel', 'vpc', 'redundancy', 'firmware', 'stp'],
  },
  vpc: {
    body: ['和堆疊的差別：堆疊是把兩台變成一台（一個控制平面、一份設定）；vPC 的兩台還是各自獨立的交換器，各有自己的設定與管理位址，可以一台一台升級，只是在「對下游的那一組埠」上假裝成同一台。代價是兩台的相關設定要靠人（或工具）保持一致。'],
    steps: { t: '設定的順序', items: ['兩台都 feature vpc 與 feature lacp。', '建立 vPC domain，指定 peer-keepalive 的來源與目的位址（通常走 mgmt0）。', '把兩台之間的 Port-channel 設成 vpc peer-link（Trunk，放行所有會用到的 VLAN）。', '對下游的 Port-channel 在兩台上各建一個，寫同一個 vpc 編號。', 'show vpc 確認對端的狀態、consistency 與每一組都是 up。'] },
    pit: ['peer-keepalive 走 peer-link：peer-link 一斷，keepalive 也跟著斷，兩台都以為對方死了。', '兩台的 vpc 編號、VLAN、模式不一致：consistency check 不過，那一組被停用。', '只接到其中一台的設備（orphan port）：peer-link 斷掉時會被孤立。'],
    see: ['etherchannel', 'stack', 'nx-os', 'redundancy', 'evpn'],
  },
  'storm-control': {
    body: ['門檻可以用百分比（佔埠的頻寬）、bps 或 pps，廣播、多點傳送、未知的單點傳送各自設定。超過時預設的動作是把超過的部分丟掉；也可以設成 shutdown（埠進 err-disabled）或 trap（只發通知）。門檻太低會把正常的廣播（ARP、DHCP）也丟掉，要先看平常的量。'],
    pit: ['把它當成防迴圈的機制：它只限制量，迴圈還在，被限制的廣播照樣在繞。', '門檻設在上行的 Trunk 上而且很低：整棟樓正常的廣播加起來就超過了。', '動作設成 shutdown 卻沒有設 errdisable recovery：要人去手動開。'],
    see: ['stp', 'broadcast-domain', 'portfast', 'crc', 'dos'],
  },
  // ── 路由 ──
  'static-route': {
    body: ['下一站寫 IP 還是寫介面：寫 IP 時路由器要再查一次怎麼到那個 IP（遞迴查詢）；乙太網路上只寫出口介面的話，路由器會對每一個目的地都送 ARP（靠對面的 proxy ARP 才會通），所以乙太網路上要寫下一站的 IP，點對點的介面（Tunnel、Dialer）才只寫介面。同一個目的地有好幾條路由時，先比前綴長度，最長的優先；預設路由（/0）永遠是最後才用到的。'],
    see: ['routing-table', 'ad', 'ip-sla', 'gateway', 'dynamic-routing', 'redundancy'],
  },
  rip: {
    body: ['RIPv1 是有類別的：更新裡不帶遮罩、用廣播送；RIPv2 帶遮罩、用多點傳送（224.0.0.9）、可以驗證。計時器：每 30 秒更新一次，180 秒沒聽到就標成到不了（metric 16），240 秒才從路由表移除。16 跳就是「到不了」，所以網路的直徑不能超過 15 台路由器。'],
    pit: ['network 敘述寫了子網路（network 10.1.1.0）：它只認有類別的網段，會自動變成 10.0.0.0。', '兩端版本不同：沒有設 version 時是送 v1、兩種都收；一邊寫了 version 2 就不收對方的 v1。', '面向使用者的介面沒有設 passive-interface：把整張路由表廣播給每一台電腦。', '以為跳數少的路比較好：RIP 會選一條 64 kbps、只要一跳的線，不選三跳的 1 Gbps。'],
    see: ['dynamic-routing', 'ad', 'routing-auth', 'redistribution', 'eigrp'],
  },
  ecmp: {
    body: ['「成本一樣」是指同一個協定算出來的 metric 完全相同（OSPF 的 cost 加起來一樣、BGP 的各項屬性都一樣）。分配是照「流」而不是照封包：同一條連線的封包雜湊結果相同，固定走同一條路，封包才不會亂序。副作用是流量不一定平均：一條很大的連線就只能擠在一條路上，兩條一樣大的連線也可能剛好被分到同一條。', 'EIGRP 還可以做不等成本的分擔（variance），其他的協定不行。'],
    pit: ['加了第二條線卻只用到一條：兩條的 cost 不一樣（速率不同、參考頻寬沒調），OSPF 只選便宜的那條。', '以為兩條 1 Gbps 就有 2 Gbps：單一條連線最多還是 1 Gbps。', '用 ping 測負載分擔：同樣的來源與目的，每次都走同一條。', 'BGP 預設只選一條最佳路徑，要 maximum-paths 才會用好幾條。'],
    cmd: [{ v: 'Cisco IOS', c: ['router ospf 1', ' maximum-paths 4', ' auto-cost reference-bandwidth 100000', 'show ip route 10.2.0.0'] }],
    see: ['ecmp-hash', 'ospf', 'etherchannel', 'clos-fabric', 'dc-bgp', 'redundancy'],
  },
  // ── 網路安全 ──
  'stateful-fw': {
    body: ['和 ACL 的差別：ACL 每個封包各看各的，回程要自己寫規則；有狀態的防火牆記得「這條連線是誰先開始的」，只需要寫發起的方向。介面通常分成不同信任程度的區域（inside、outside、DMZ），政策寫的是區域到區域。UDP 與 ICMP 沒有連線的觀念，防火牆用「同一組位址與埠、一段時間內」當成一條假的連線來追蹤。'],
    see: ['acl', 'zbf', 'ngfw', 'dmz', 'nat', 'threats'],
  },
  dmz: {
    body: ['為什麼要多這一塊：對外的伺服器遲早會被打，問題是被攻破之後攻擊者還能碰到什麼。伺服器如果放在內網，他下一步就是檔案伺服器與網域控制站；放在 DMZ，他面前還有一道防火牆政策。所以 DMZ 的價值全看「DMZ → internal」這條政策寫得多緊。', '規模大一點會分成好幾個 DMZ（對外的網站、郵件、合作廠商各一個），彼此也不互通；雲端上對應的做法是公有子網路只放負載平衡器、伺服器全部放私有子網路。'],
    pit: ['DMZ → internal 開了 any：DMZ 形同虛設。', '把資料庫和網站放在同一個 DMZ：網站被攻破，資料庫就在隔壁。', '管理 DMZ 的伺服器用的是內網的管理員帳號：帳號被偷，內網也跟著淪陷。', '家用路由器的「DMZ 主機」不是這個意思：那是把所有的埠都轉給一台內部的電腦。'],
    see: ['stateful-fw', 'port-forward', 'zbf', 'zero-trust', 'threats', 'aws-vpc'],
  },
  ngfw: {
    body: ['為什麼傳統的防火牆不夠：現在幾乎所有的東西都走 TCP 443，只看位址與埠的話，公司的系統、影音網站、惡意程式的回報全都長得一樣。NGFW 往上看到應用程式與內容：應用程式控管認的是行為特徵而不是埠號（換了埠的 P2P 照樣認得出來）；IPS 比對已知攻擊的特徵，把對有漏洞的服務的攻擊擋在外面，替還沒修補的系統爭取時間。', '代價是效能：開了深度檢查之後，同一台設備的吞吐量可能只剩帳面數字的幾分之一，選型要看「功能全開」的那個數字。特徵要一直更新，授權過期之後這些功能就等於沒開。'],
    pit: ['設定檔建好了，卻沒有掛到政策上。', '只做 certificate inspection 就以為看得到內容：防毒與 IPS 掃不到加密的流量。', '做 deep inspection 卻沒有把防火牆的 CA 派到電腦上：每個網站都跳憑證警告，使用者學會按「繼續」。', '對網路銀行、醫療這類網站也解密：有隱私與法規的問題，要設例外。', 'IPS 只開在對外的政策上：內部的電腦互相攻擊時看不到。'],
    see: ['stateful-fw', 'pki', 'threats', 'dos', 'proxy', 'dns-security'],
  },
  'l2-attacks': {
    body: ['共同點是「交換器預設相信接上來的設備」：相信它送的 MAC、相信它說自己是交換器、相信它回的 ARP 與 DHCP。所以第二層的防護幾乎都是把這些預設的信任收回來，而且全部做在存取埠上。攻擊者要先接得進網路（實體的網路孔或 Wi-Fi），所以沒在用的埠要關掉，會議室與大廳的網路孔要特別注意。'],
    fig: { type: 'table', head: ['攻擊', '怎麼做', '對策'], rows: [['MAC flooding', '送出大量假的來源 MAC，把表塞滿', 'Port Security（限制每個埠的 MAC 數量）'], ['VLAN hopping（DTP）', '假裝成交換器，和存取埠談成 Trunk', 'switchport mode access、nonegotiate'], ['VLAN hopping（雙重標籤）', '外層標籤是 Native VLAN，內層是目標的 VLAN', 'Native VLAN 不放使用者、vlan dot1q tag native'], ['ARP 欺騙', '回假的 ARP，冒充閘道', 'DAI（要先有 DHCP Snooping）'], ['冒牌 DHCP', '搶先回 Offer，發假的閘道與 DNS', 'DHCP Snooping'], ['搶根橋', '送優先權更小的 BPDU', 'BPDU Guard、Root Guard']] },
    pit: ['只在核心交換器上做防護：攻擊者接的是存取交換器，在那裡就要擋。', '雙重標籤是單向的（回應回不來）就覺得無害：一個 UDP 封包就足以攻擊某些服務。', '沒用的埠只是沒接線，沒有 shutdown。'],
    see: ['port-security', 'dtp', 'native-vlan', 'dai', 'dhcp-snooping', 'portfast', 'stp-guards', 'threats'],
  },
  cia: {
    pit: ['只想到機密性：很多事故其實是可用性（斷線、勒索軟體）或完整性（設定被偷改）的問題。', '為了一項犧牲另一項卻沒有意識到：層層的加密與驗證提高了機密性，也可能讓系統在故障時更難救回來。', '把「有備份」當成可用性的全部：還要看多久救得回來（RTO）、會丟掉多少資料（RPO）。'],
    see: ['threats', 'sec-program', 'dr', 'redundancy'],
  },
};
