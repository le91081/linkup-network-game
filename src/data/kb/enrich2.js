// 知識庫：替原本只有一兩段的文章補上內容（VPN、無線、IPv6、實體層、維運、雲端與虛擬化）。說明見 enrich.js
export const ENRICH_B = {
  // ── VPN 與廣域網路 ──
  'ssl-vpn': {
    body: ['分割通道與全通道的取捨：分割通道只把公司的網段送進 VPN，使用者上網走自己家裡的線路，省公司的頻寬，但那台電腦同時接著網際網路與公司，公司的網頁過濾也管不到它；全通道把所有流量都送回公司，可以檢查與記錄，代價是頻寬與延遲。遠端的使用者應該只碰得到工作需要的服務，不是「連上 VPN 就等於坐在辦公室」。'],
    pit: ['帳號只存在防火牆本機：同事離職時忘了刪，他還連得進來。改接公司的目錄，並加上多因素驗證。', 'VPN 的入口用出廠的憑證：使用者每次都看到警告，也分不出是不是假的入口。', '只驗證帳號密碼：密碼被釣走就等於大門鑰匙被偷。'],
    see: ['ldap', 'mfa', 'zero-trust', 'ipsec', 'stateful-fw', 'pki'],
  },
  // ── 無線網路 ──
  'wifi-basics': {
    body: ['基地台每隔約 100 毫秒送一次信標，裡面有 SSID、支援的速率與加密方式；用戶端掃描各個頻道聽信標（或主動送 probe 問），挑一台訊號好的關聯上去。決定連哪一台、什麼時候換的是用戶端，不是基地台。隱藏 SSID 只是信標裡不寫名稱：用戶端連線時名稱還是明文送出去，稱不上安全措施。'],
    see: ['wifi-standards', 'wifi-slow', 'channel-width', 'rssi', 'wifi-security', 'roaming'],
  },
  'wifi-security': {
    body: ['歷史順序：WEP（早就破解了）→ WPA（TKIP，過渡用）→ WPA2（AES-CCMP）→ WPA3（SAE，PMF 必開）。現在不該再出現 WEP 與 TKIP：除了不安全，標準還規定用它們的連線不能使用 802.11n 以上的速率。開放的網路可以用 OWE（Enhanced Open），在沒有密碼的情況下替每個人的流量加密。', 'Personal 的問題是「大家共用一組密碼」：有人離職或密碼外流，就要全部重設。公司的網路用 Enterprise（802.1X）：每個人用自己的帳號或憑證，可以單獨停用，還能依身分放進不同的 VLAN。'],
    pit: ['員工的 SSID 用共用密碼，而且好幾年沒換。', '混合模式開著就以為是 WPA3：舊設備還是用 WPA2 連，那一半仍然可以被離線猜密碼。', '訪客網路沒開用戶端隔離，也沒有和內網隔開。', '密碼太短：WPA2-Personal 的強度完全看密碼，八個字的常見單字很快就猜到。'],
    see: ['dot1x', 'wifi-standards', 'captive-portal', 'mfa', 'pki'],
  },
  'channel-width': {
    body: ['5 GHz 大約有二十幾個 20 MHz 的頻道：全部用 20 MHz 可以錯開二十幾台基地台，用 40 MHz 剩一半，80 MHz 只剩五、六個，160 MHz 只有一兩個（而且一定會用到 DFS）。頻道越寬，同樣的發射功率攤在越寬的頻譜上，收進來的雜訊也跟著加倍，所以每寬一倍訊噪比少 3 dB，有效的距離變短。6 GHz 有 1200 MHz 的頻譜，80 與 160 MHz 才真正實用。'],
    pit: ['為了讓測速的數字好看全部開 80 MHz：一個人的時候很快，人多的時候互相干擾，反而慢。', '基地台用了 DFS 頻道，旁邊就是機場或氣象站：每隔一陣子全部的人斷線。', '2.4 GHz 開 40 MHz：整個頻段只有 60 MHz 可以用，一台就佔掉三分之二。', '寬度設成自動就不管了：要看它實際選了什麼。'],
    see: ['wifi-basics', 'wifi-standards', 'wifi-slow', 'rssi', 'mesh'],
  },
  rssi: {
    body: ['反過來算：發射功率每加 3 dB 是兩倍、加 10 dB 是十倍；距離每加倍，訊號大約少 6 dB。所以把功率從 17 dBm 調到 20 dBm（兩倍），換到的距離其實很有限，位置擺對比較有效。'],
    pit: ['訊號不好就把功率開到最大：基地台喊得很大聲，手機回的聲音它卻聽不到（上下行不對稱），還干擾更多鄰居。', '只看訊號格數：格數是廠商自己定的，要看 dBm 與 SNR。', '把基地台放在金屬的輕鋼架上面，或鎖在機櫃裡。', '只在沒人的時候勘測：人體、家具、開關的門都會吸收訊號，要留 5 – 10 dB 的餘裕。'],
    see: ['wifi-basics', 'channel-width', 'roaming', 'mesh', 'wifi-slow'],
  },
  roaming: {
    body: ['漫遊要「無感」有兩個條件：兩台基地台是同一個 SSID、同樣的加密，而且對應到同一個 VLAN（不然換了基地台位址就得重拿，連線全斷）；相鄰基地台的涵蓋範圍要重疊一些（大約 15 – 20%），用戶端在舊的訊號掉到太差之前就聽得到新的。', '換的過程：掃描找到候選 → 向新的基地台重新關聯 → 重新建立加密的金鑰。WPA2-Personal 只要四向交握（幾十毫秒）；WPA2-Enterprise 要重做整個 802.1X，可能四、五百毫秒，講電話聽得出來。802.11r 讓金鑰在重新關聯時一起帶過去，縮到幾毫秒。'],
    pit: ['每台基地台用不同的 SSID（Office-1F、Office-2F）：使用者要自己手動切。', '相鄰的基地台功率太大、重疊太多：用戶端一直黏在遠的那一台。', '開了 802.11r，結果一些舊的設備連不上：先測試，或用混合模式。', '以為基地台可以「叫」用戶端換：802.11v 只是建議，聽不聽是用戶端的事。'],
    see: ['rssi', 'dot1x', 'wlc', 'voip', 'wifi-basics'],
  },
  wlc: {
    body: ['為什麼要控制器：基地台一多，逐台設定 SSID、頻道與功率不可行，也沒有人看得到整體。控制器集中推設定、自動分配頻道與功率（RRM）、協助漫遊、集中驗證。自主型 (autonomous) 的基地台每台自己有完整的設定，只適合很少幾台；雲端管理型則是把控制器放在廠商的雲端。'],
    pit: ['基地台拿到了位址卻加入不了：option 43 的格式不對（Cisco 是 f1、長度、控制器位址的十六進位），或 UDP 5246 / 5247 被擋。', 'Local 模式下，用戶的 VLAN 只建在基地台那一端的交換器：流量是從控制器出來的，VLAN 要在控制器的 Trunk 上。', 'FlexConnect 接基地台的埠還是存取埠：就地交換需要 Trunk。', '備援的控制器上沒有建一樣的 WLAN 與 VLAN：切換過去之後 SSID 不見了。', '基地台與控制器的時間差太多：憑證驗證失敗，加入不了。'],
    see: ['captive-portal', 'roaming', 'dot1x', 'dhcp', 'trunk', 'redundancy', 'sdn'],
  },
  'captive-portal': {
    body: ['運作的方式：訪客連上之後拿到位址，作業系統會先試著連一個固定的測試網址；控制器（或防火牆）攔下這個 HTTP 請求，回一個轉址，把人帶到入口網頁。通過之後，控制器把這個用戶端的 MAC 記成已驗證，一段時間內（例如 8 小時）不必再登入。', '入口網頁不是加密：開放的訪客 SSID 上，其他人還是聽得到沒有加密的流量。它的用途是讓訪客同意條款、留下紀錄，或輸入櫃台給的訪客碼；要加密得用 WPA2 / WPA3 的密碼，或 OWE。'],
    pit: ['入口網頁在外部的伺服器上，卻沒有把它的位址加進認證前允許的清單。', '入口網頁用的是自己簽的憑證：手機跳出警告，或乾脆不顯示登入頁面。', '訪客一開始就輸入加密的網址：被攔截的連線憑證對不上，瀏覽器只顯示錯誤。靠的是作業系統自己的偵測。', '手機的隨機 MAC 每次不一樣：每天都要重新登入。'],
    see: ['wifi-security', 'wlc', 'dns', 'acl', 'pki', 'mac'],
  },
  mesh: {
    body: ['每一跳為什麼減半：同一個無線電要先收、再轉送出去，同一段資料佔了兩次空中時間。有三個無線電的基地台可以拿一個專門做回程（最好在 5 GHz 的高頻段或 6 GHz），就沒有這個問題。跳數越少越好，一般建議不超過兩到三跳。', '無線橋接是同一件事的另一種用法：兩棟樓之間拉不了線，各放一台對準彼此的基地台，把兩邊的有線網路接起來；mesh 基地台的 LAN 埠後面可以再接交換器。回程像一條看不見的 Trunk，上面可以帶好幾個 VLAN。'],
    pit: ['把 mesh 當成「不用拉線」的常態做法：能拉線的地方就該拉線，mesh 是最後的手段。', '回程用了 DFS 頻道：一偵測到雷達，後面整串基地台一起斷線。', '回程的訊號只有 -78 dBm 還硬連：速率很低，底下所有的用戶端都跟著慢。', '只調高一台的功率：回程是雙向的，看的是比較弱的那個方向。'],
    see: ['rssi', 'channel-width', 'wifi-slow', 'poe', 'wifi-basics'],
  },
  // ── IPv6 ──
  'ipv6-addr': {
    body: ['位址的種類：全域單播（2000::/3，等於 IPv4 的公用位址）、link-local（fe80::/10，每個介面一定有）、unique local（fc00::/7，實際用的是 fd00::/8，等於私有位址）、多點傳送（ff00::/8）、迴路（::1）。介面 ID 可以手動給、用 EUI-64 從 MAC 算出來（中間插入 fffe、第七個位元反相），或隨機產生（保護隱私，現在的作業系統預設這樣）。'],
    pit: ['ping link-local 位址沒有指定出口介面：fe80:: 在每個介面上都有，系統不知道要從哪裡送（要寫成 fe80::1%eth0）。', '把 IPv4 的習慣帶過來，切 /120、/126 的小網段給使用者：SLAAC 一定要 /64。', '以為沒有 NAT 就沒有防護：每台設備都是全域位址，要靠防火牆政策擋，不是靠位址藏起來。', '只關了 IPv4 的管理存取，忘了 IPv6 那一份。'],
    see: ['slaac', 'ndp', 'dual-stack', 'dhcpv6', 'ospfv3'],
  },
  slaac: {
    body: ['和 DHCP 最大的不同：沒有伺服器記得誰拿了哪個位址。好處是不用維護，壞處是要查「這個位址是誰」得另外想辦法（看鄰居表、用 DHCPv6、或 802.1X 的記錄）。'],
    steps: { t: '電腦接上網路之後', items: ['替自己產生 link-local 位址（fe80::…），先做 DAD 確認沒有人用。', '送 RS（Router Solicitation）到 ff02::2：有沒有路由器？', '路由器回 RA：這個網段的前綴（/64）、旗標、有效時間。', '用前綴加上自己產生的介面 ID 組出全域位址，再做一次 DAD。', '預設閘道設成送 RA 的那台路由器的 link-local 位址。DNS 從 RA 的 RDNSS 選項或 DHCPv6 得到。'] },
    pit: ['網段不是 /64：SLAAC 不會運作。', '以為 DHCPv6 可以給閘道：IPv6 的閘道只能從 RA 學到，沒有 RA 就沒有閘道。', 'RA 的旗標和實際的環境不符：M 旗標開著卻沒有 DHCPv6 伺服器，有些設備就拿不到位址。', '網段裡有別台設備也在送 RA（分享網路的電腦、設錯的路由器）：大家學到錯的閘道，要靠 RA Guard 擋。'],
    cmd: [{ v: 'Cisco IOS', c: ['ipv6 unicast-routing', 'interface GigabitEthernet0/0/1', ' ipv6 address 2001:db8:1:10::1/64', ' ipv6 nd other-config-flag', 'show ipv6 interface GigabitEthernet0/0/1'] }, { v: 'Linux', c: ['ip -6 addr', 'ip -6 route'] }],
    see: ['ipv6-addr', 'ndp', 'dhcpv6', 'ra-guard'],
  },
  dhcpv6: {
    body: ['三種做法：SLAAC 加上無狀態的 DHCPv6（位址自己組，DNS 等設定問伺服器，RA 的 O 旗標）；有狀態的 DHCPv6（位址由伺服器發並記錄，M 旗標）；以及給路由器用的 Prefix Delegation。用戶端用多點傳送 ff02::1:2 找伺服器（UDP 546 / 547），用 DUID 而不是 MAC 識別自己。跨網段一樣需要轉送（ipv6 dhcp relay destination）。', 'Prefix Delegation 的典型情境：電信業者給家用或分公司的路由器一段 /56，路由器把它切成 256 個 /64，每個內部的 VLAN 用一個，再各自送 RA 給用戶端。前綴是業者決定的，換了業者就會變。'],
    pit: ['只架了 DHCPv6 卻沒有 RA：Linux 的 NetworkManager 等不到 RA 根本不會去問 DHCPv6；Windows 會自己試、拿到位址，但沒有閘道。', '以為每種設備都會用 DHCPv6 拿位址：Android 只用 SLAAC。', '保留位址綁的是 MAC：DHCPv6 認的是 DUID，重灌之後會變。', '把業者給的前綴寫死在介面上：業者一換前綴就全斷，要用一般前綴。'],
    cmd: [{ v: 'Cisco IOS', c: ['interface GigabitEthernet0/0/0', ' ipv6 address autoconfig default', ' ipv6 dhcp client pd ISP-PREFIX', 'interface GigabitEthernet0/0/1', ' ipv6 address ISP-PREFIX ::10:0:0:0:1/64', 'show ipv6 dhcp interface', 'show ipv6 general-prefix'] }],
    see: ['slaac', 'ipv6-addr', 'dhcp', 'dhcp-relay', 'ipv6-fhs'],
  },
  ndp: {
    body: ['五種訊息：RS / RA（找路由器、路由器宣告前綴與閘道）、NS / NA（問某個位址的 MAC、回答）、Redirect。問 MAC 時不是廣播，而是送到一個由目標位址算出來的多點傳送位址（ff02::1:ffXX:XXXX），只有少數幾台需要處理。DAD 是對自己要用的位址送一次 NS：有人回答就代表撞到了，這個位址不能用。', '鄰居表（相當於 ARP 表）裡每一筆有狀態：REACHABLE 是最近確認過，STALE 是過期了但還可以先用，用的時候會再確認一次。'],
    pit: ['把 ICMPv6 整個擋掉：IPv4 擋 ICMP 頂多 ping 不到，IPv6 擋 ICMPv6 是連鄰居、閘道、PMTUD 全部壞掉。', '它和 ARP 一樣沒有驗證：有人可以回假的 NA 或送假的 RA，要靠 RA Guard 與 ND inspection。'],
    cmd: [{ v: 'Linux', c: ['ip -6 neigh'] }, { v: 'Cisco IOS', c: ['show ipv6 neighbors', 'show ipv6 interface brief', 'show ipv6 routers'] }],
    see: ['ipv6-addr', 'slaac', 'ra-guard', 'ipv6-fhs', 'arp', 'acl'],
  },
  'dual-stack': {
    body: ['雙協定是過渡期最單純的做法：兩個協定各走各的，互不轉換。代價是所有的東西都要做兩份：位址規劃、路由、防火牆政策、ACL、監控。最常見的事故就是只做了一份：IPv4 的管理介面鎖得很緊，IPv6 的卻全開；或 IPv6 的路其實不通，使用者只覺得「有些網站很慢」。', '其他的過渡方式：Tunnel（把 IPv6 包在 IPv4 裡送過還不支援的網路）與轉換（NAT64 / DNS64，讓只有 IPv6 的用戶端連到只有 IPv4 的服務）。'],
    pit: ['DNS 回了 AAAA，但伺服器的 IPv6 其實沒有設好：用戶端先試 IPv6，失敗才退回 IPv4。', '只測 IPv4：ping 用哪一個協定依作業系統而定，要明確指定（ping -4、ping -6）。', '防火牆、IPS、紀錄只看 IPv4：IPv6 的流量從旁邊繞過所有的檢查。', '以為沒有設定 IPv6 就等於沒有 IPv6：每台電腦都有 link-local，隨便一台送 RA 就會有全域位址。'],
    see: ['ipv6-addr', 'nat64', 'dns', 'gre', 'acl', 'ra-guard'],
  },
  nat64: {
    body: ['為什麼會有只有 IPv6 的網路：IPv4 位址不夠，行動網路與新的機房乾脆只發 IPv6，剩下還沒支援 IPv6 的網站靠轉換連過去。64:ff9b::/96 是公認的前綴：後面 32 位元直接放 IPv4 位址，例如 192.0.2.10 變成 64:ff9b::c000:20a。NAT64 的設備本身要同時有 IPv4 與 IPv6，對 IPv4 那一邊就像一般的 PAT。'],
    steps: { t: '只有 IPv6 的電腦連一個只有 IPv4 的網站', items: ['電腦向 DNS64 查 AAAA。', 'DNS64 查到這個名稱只有 A 記錄（192.0.2.10），就合成一筆 AAAA：64:ff9b::c000:20a。', '電腦把封包送往 64:ff9b::c000:20a；路由把 64:ff9b::/96 指向 NAT64 的設備。', 'NAT64 取出後 32 位元當成 IPv4 的目的位址，來源換成自己的 IPv4 位址，送出去。', '回應回到 NAT64，照連線的紀錄換回 IPv6 交給電腦。'] },
    pit: ['用戶端指定了外面的 DNS 而不是公司的 DNS64：查不到合成的 AAAA。', '會驗證 DNSSEC 的用戶端發現 AAAA 是合成的而拒絕。', '網站本來就有 AAAA：DNS64 不會合成，流量直接走 IPv6，不經過 NAT64。', '路由沒有把 64:ff9b::/96 指到 NAT64 的設備。'],
    see: ['dual-stack', 'nat', 'dns', 'ipv6-addr', 'dns-security'],
  },
  'ra-guard': {
    body: ['假的 RA 為什麼這麼有效：IPv6 的用戶端預設相信收到的每一個 RA，而且幾乎每台電腦都開著 IPv6。就算公司「沒有在用 IPv6」，有人送一個 RA，大家就多了一個 IPv6 的預設閘道；作業系統又優先用 IPv6，流量就被引過去了。很多時候不是攻擊，而是有人開了網路分享，或接了一台自己的路由器。'],
    pit: ['只做了 DHCP Snooping，以為冒牌的閘道已經防住了：那只管 IPv4。', '把往真正路由器的上行埠也套了 host 的政策：正牌的 RA 被擋掉，整個網段沒有閘道。', '把 RA 藏在分段的封包或延伸標頭後面可以繞過比較舊的實作：要用較新的軟體版本。', '只擋 RA：假的 DHCPv6 伺服器與假的 NA 要另外用 DHCPv6 Guard 與 ND inspection。'],
    cmd: [{ v: 'Cisco IOS', c: ['ipv6 nd raguard policy HOSTS', ' device-role host', 'ipv6 nd raguard policy ROUTER', ' device-role router', 'interface range GigabitEthernet0/1 - 20', ' ipv6 nd raguard attach-policy HOSTS', 'interface GigabitEthernet0/24', ' ipv6 nd raguard attach-policy ROUTER', 'show ipv6 nd raguard policy'] }],
    see: ['slaac', 'ipv6-fhs', 'dhcp-snooping', 'ndp', 'l2-attacks'],
  },
  // ── 實體層與機房 ──
  cabling: {
    body: ['銅纜的等級：Cat5e 跑 1 Gbps；Cat6 跑 1 Gbps，10 Gbps 只到 55 公尺；Cat6A 才是 10 Gbps 跑滿 100 公尺。1000BASE-T 四對線全部都用，所以有一對斷了會降到 100 Mbps。光纖看芯徑：多模（OM3 / OM4，水藍色或紫色的外皮）芯比較粗、用便宜的光源，適合機房內；單模（OS2，黃色）芯很細、用雷射，可以拉很遠。接頭常見的是 LC（小、成對），高速的平行光纖用 MPO。'],
    pit: ['光纖的收與送接反了：一端的發射要對到另一端的接收，兩芯要交叉。', '多模的收發器接單模的光纖（或反過來）：有時候燈會亮，但錯誤很多、距離很短。', '把銅纜和電源線綁在一起走很長一段：干擾造成 CRC。', '彎得太急：光纖有最小的彎曲半徑，折到了光就漏掉。', 'DAC 超過它標示的長度，或用在不認它的設備上。'],
    see: ['transceiver', 'patch-panel', 'crc', 'duplex', 'dc-optics', 'poe'],
  },
  transceiver: {
    body: ['名稱看得出規格：SFP 是 1G、SFP+ 是 10G、SFP28 是 25G、QSFP+ 是 40G（4 × 10G）、QSFP28 是 100G（4 × 25G）、QSFP-DD 是 400G。SR 是短距離的多模（850 nm），LR 是 10 公里的單模（1310 nm），ER 是 40 公里。收發器有數位診斷 (DOM)：溫度、發射與接收的光功率都讀得到，這是判斷光纖問題最直接的數字。'],
    pit: ['兩端的種類不一樣（一端 SR、一端 LR）：波長不同，沒有燈。', '速率不一樣：10G 的埠插了 1G 的收發器，要手動設定速率，或根本不支援。', '光太強也不行：長距離的收發器直接對接幾公尺的光纖，接收端會飽和，要加衰減器。', '沒蓋防塵蓋：端面沾了灰塵，功率掉好幾 dB。清潔要用專用的工具。', '以為燈亮就沒問題：要看 show interfaces transceiver 的收光功率是不是在範圍內。'],
    see: ['cabling', 'crc', 'dc-optics', 'udld', 'portfast'],
  },
  duplex: {
    body: ['為什麼會退回半雙工：自動協商是兩端互相通告自己的能力。一端寫死之後不再通告，自動的那一端只能從訊號猜出速率，雙工猜不出來，標準規定這時要用半雙工。於是一端全雙工（想送就送）、一端半雙工（聽到對方在送就以為碰撞、退避重送）。1 Gbps 以上的銅纜一定要協商，所以這個問題主要出現在 100 Mbps 與舊設備。'],
    pit: ['為了「穩定」把速率與雙工寫死，卻只寫了一端。', '換了交換器之後沿用舊的設定檔，裡面留著 speed 100 / duplex full。', '看到埠是 up、速率也對，就排除了實體層：雙工不一致時這兩樣都正常。', '接 Hub 或很舊的設備：它只會半雙工，交換器這端要讓它自動協商。'],
    see: ['crc', 'cabling', 'perf-test', 'hub-switch', 'troubleshooting'],
  },
  crc: {
    body: ['輸入與輸出的錯誤分開看：input errors（CRC、runts、giants）是「收到壞的」，問題在這條線或對面；output drops 是「送不出去」，通常是出口塞車（頻寬不夠、對方慢），不是線壞了。collisions 只會出現在半雙工，全雙工的埠看到 collision 就代表雙工設錯了。'],
    fig: { type: 'table', head: ['計數器', '意思', '常見的原因'], rows: [['CRC、input errors', '收到的訊框檢查碼不對', '線材、接頭、干擾、髒的光纖、雙工不一致'], ['runts', '小於 64 位元組的訊框', '碰撞、雙工不一致、壞掉的網卡'], ['giants', '超過 MTU 的訊框', '對方開了 Jumbo Frame，這一端沒開'], ['late collisions', '送出 64 位元組之後才發生的碰撞', '雙工不一致、線太長'], ['output drops', '出口的佇列滿了、丟掉', '塞車：頻寬不夠或突發的流量'], ['input queue drops', '設備自己來不及處理', '大量要它自己處理的流量（廣播、攻擊）']] },
    pit: ['看到計數器不是 0 就換線：那可能是三個月前的事，要看有沒有在增加。', '在出問題的那一端找原因：CRC 是「收」的錯誤，壞的可能是對面的發射端或中間的線。', '把 output drops 當成線路故障。'],
    see: ['duplex', 'cabling', 'transceiver', 'mtu', 'perf-test', 'storm-control'],
  },
  'patch-panel': {
    body: ['結構化佈線把線路分成幾段：工作區（電腦到牆上的資訊插座）、水平佈線（牆裡、天花板上，固定不動的實心線，最長 90 公尺）、電信室（配線架與交換器）、主幹（樓層之間、棟與棟之間，多半是光纖）。兩端的跳線加起來最多 10 公尺。牆裡的線打在配線架背面之後就不再動，要改接只動正面的跳線。線對的排列有 T568A 與 T568B 兩種，同一條線的兩端要用同一種。'],
    pit: ['跳線插錯孔：設備跑到別的 VLAN，或根本沒接到交換器。', '配線架的標籤和牆上的插座對不起來，或根本沒有標。', '水平佈線就已經 95 公尺，再加兩端的跳線就超過了。', '自己壓的接頭線序錯了，或兩端一邊 A 一邊 B：1 Gbps 連不上，或降成 100 Mbps。', '把跳線留得很長、纏成一團：下次出事沒有人找得到是哪一條。'],
    see: ['cabling', 'net-docs', 'rack', 'crc', 'duplex'],
  },
  rack: {
    body: ['設備的深度與導軌要先量：伺服器與大型交換器很深，淺的機櫃裝不下。交換器的進氣方向有兩種（前進後出、後進前出），放在機櫃後面的 ToR 交換器要選和伺服器同一個方向的，不然它吸的是伺服器排出來的熱風。沒有裝設備的空位要用擋板封起來，冷風才不會從那裡漏掉。', '電要算實際的耗電，不是電源供應器的額定瓦數。PDU 的額定電流要打八折用（32 A 的迴路平常不超過 25.6 A）；雙電源的設備平常兩路各分擔一半，一路斷電時另一路要扛全部，所以每一路平常只能用到四成。'],
    pit: ['兩顆電源都插在同一條 PDU 上。', '把最重的設備裝在最上面。', '只看平常的負載：開機的瞬間、滿載的時候才是上限。', '線從設備前面橫過去，擋住旁邊設備的模組與風扇。'],
    see: ['ups', 'dc-power-cooling', 'patch-panel', 'net-docs', 'redundancy'],
  },
  ups: {
    body: ['種類：離線式（平常市電直通，斷電才切到電池，有幾毫秒的中斷）、線上互動式（多了穩壓）、在線式（一直經過電池與逆變器，切換時間是零，機房用這種）。容量有兩個數字：VA 與瓦，瓦 = VA × 功率因數，要用瓦數去比設備的耗電。電池會老化：三到五年後實際撐的時間可能只剩一半。', 'UPS 的工作不是撐很久，而是撐到下一步：發電機啟動並穩定（通常幾十秒到幾分鐘），或讓伺服器收到通知之後自動正常關機。所以它要接上網路或訊號線，讓系統知道「現在是用電池」。'],
    pit: ['照 VA 的數字買，接上去才發現瓦數不夠。', '從來沒有做過停電演練：電池早就不行了，第一次發現是真的停電那天。', 'UPS 自己成了單點故障：只有一台、沒有旁路。', '把雷射印表機、冷氣這種大電流的設備也接在上面。', '兩路電都有 UPS，但兩台接的是同一個上游的斷路器。'],
    see: ['rack', 'redundancy', 'dc-power-cooling', 'dr', 'poe'],
  },
  // ── 高可用與維運 ──
  troubleshooting: {
    body: ['三種切入的方式：由下往上（從實體層開始，適合「完全不通」）；由上往下（從應用程式開始，適合「只有某個服務不行」）；對半切（從中間的一點測，例如 ping 閘道，通了問題在外面、不通問題在裡面）。另外一招是比較：同一個網段裡有一台是好的，就比兩台的設定與路徑差在哪裡。'],
    pit: ['一次改好幾個地方：好了不知道是哪一個改好的，壞了不知道是哪一個改壞的。', '只測去程：ping 不通有一半是回程的問題（對方沒有閘道、沒有回程路由、回程被 ACL 擋）。', '沒有先問「以前是好的嗎、什麼時候開始的」：最近的變更通常就是原因。', '修好了沒有確認原本的症狀真的消失，也沒有記錄原因。', '把重開機當成解法：症狀暫時消失，原因還在。'],
    cmd: [{ v: 'Linux', c: ['ip addr', 'ip route', 'ping -c 4 192.168.1.1', 'traceroute 8.8.8.8', 'nslookup www.example.com', 'ip neigh'] }, { v: 'Cisco IOS', c: ['show ip interface brief', 'show interfaces status', 'show vlan brief', 'show interfaces trunk', 'show ip route', 'show access-lists', 'show logging'] }],
    see: ['osi', 'icmp', 'crc', 'perf-test', 'net-docs', 'change-mgmt', 'lab-strategy'],
  },
  oob: {
    body: ['帶內與帶外：帶內管理是從正式的網路連進設備（SSH 到某個 VLAN 的位址），設備還在轉送、路由沒壞才連得到；帶外是另外一張只給管理用的網路，接每台設備的管理埠。伺服器的帶外是 BMC（iDRAC、iLO，用 IPMI 或 Redfish）：主機當機、關機了，還是可以看畫面、開關電源、重灌。遠端的機房通常再放一台 Console 伺服器，把每台設備的 Console 埠接上去，從網路（或 4G）連進來就等於人在現場。'],
    pit: ['管理網路和正式網路共用同一台核心交換器：核心一出事，兩邊一起斷。', '在遠端改 vty 的 ACL 或登入驗證的設定，沒有先確認 Console 進得去。', '設備自己送的 Syslog、NTP、TFTP 沒有指定管理 VRF：走全域的路由表，找不到伺服器。', 'BMC 用出廠的密碼，還接在一般使用者連得到的網段。', 'Console 沒有設逾時與登入驗證：線留在機櫃裡，誰接上去都是上一個人的權限。'],
    see: ['vrf', 'hardening', 'nx-os', 'change-mgmt', 'firmware', 'aaa'],
  },
  'config-mgmt': {
    body: ['設定檔裡的密碼：enable secret 與 username … secret 存的是雜湊，回不去明文；service password-encryption 的 type 7 只是簡單的編碼，網路上的工具一秒就解開；SNMP community 與 VPN 的金鑰常常是明文。所以備份的設定檔要當成機密來保管，傳輸用 SCP，不用 TFTP。'],
    pit: ['備份放在同一台設備的 flash 裡：設備壞了，備份也沒了。', '備份了卻沒試過還原：copy 進 running-config 是「合併」，原本多出來的設定還在；要整份換回去得用 configure replace。', '把含有密碼的設定檔放在大家都讀得到的共用資料夾。', '好幾個人各自改、各自存：沒有人知道現在的設定是哪一版。'],
    see: ['ftp-tftp', 'change-mgmt', 'firmware', 'hardening', 'ansible', 'net-docs'],
  },
  firmware: {
    body: ['bundle 模式是整個 .bin 檔開機時解開到記憶體；install 模式先把 .bin 解成一個個套件 (.pkg)，開機時照 packages.conf 載入，開機比較快，也才能做不中斷的升級與修補。新的 Catalyst 出廠就是 install 模式。'],
    steps: { t: '升級的步驟', items: ['看原廠的版本說明：硬體支不支援、要不要先升到中間的版本、有沒有已知的問題。', '備份設定，確認 Console 連得進去。', 'dir flash: 看剩餘空間，把新的映像檔傳進去。', 'verify /md5 比對原廠公布的雜湊值。', 'boot system 指到新的檔案（install 模式用 install add / activate / commit），write memory。', '排在維護時段重新開機，回來之後 show version 確認版本，跑一遍事前記錄的檢查。'] },
    pit: ['flash 空間不夠，把舊的映像檔刪了才傳新的，結果新的傳到一半失敗：沒有東西可以開機。', '沒有驗證雜湊值就重開機。', 'boot system 寫了新的，卻沒有存檔。', '跳過中間的版本直接升到最新的。', '堆疊或成對的設備只升了一台：版本不一致，加入不了。'],
    see: ['config-mgmt', 'ftp-tftp', 'change-mgmt', 'oob', 'stack'],
  },
  'ha-fw': {
    body: ['誰當主要機：FortiGate 預設依序比「監控的介面有幾個是好的 → 運作時間 → 優先權 → 序號」，所以剛修好的那台不會自動搶回來（除非開 override）。切換的觸發條件是主要機整台不見（heartbeat 沒了），或它監控的介面斷了：只接了 heartbeat 而沒有設定要監控哪些介面的話，主要機的對外線路斷了也不會換手。', 'heartbeat 斷了、兩台卻都還活著時，兩台都會當主要機（split brain）：同一組位址與 MAC 出現兩次，網路時通時斷。所以 heartbeat 要有兩條、走不同的路。'],
    pit: ['兩台接到同一台交換器、同一條電源：防火牆有備援，旁邊的東西沒有。', '沒有開 session-pickup：切換時所有的連線都斷，使用者要重連。', '兩台的韌體版本或授權不同：組不起來，或功能不一致。', '從來沒有測過切換。'],
    cmd: [{ v: 'FortiGate', c: ['config system ha', ' set group-name "HQ-HA"', ' set mode a-p', ' set password <密碼>', ' set hbdev "port3" 50', ' set monitor "wan1" "internal"', ' set session-pickup enable', ' set priority 200', 'end', 'get system ha status'] }],
    see: ['redundancy', 'stateful-fw', 'fhrp', 'stack', 'dr'],
  },
  // ── 自動化、雲端與虛擬化 ──
  restconf: {
    body: ['REST 的幾個原則：每一樣東西有自己的網址（資源）、用 HTTP 的動詞表示動作、伺服器不記得上一個請求（每次都要帶驗證）、同一個 PUT 做幾次結果都一樣（冪等）。請求要帶標頭說明格式：Accept 與 Content-Type 設成 application/yang-data+json。IOS XE 上要先開 restconf 與 ip http secure-server，帳號要有 15 級的權限。'],
    pit: ['用 PUT 改一個欄位：PUT 是整個取代，沒寫到的欄位會被清掉。只改一部分要用 PATCH。', '少了 Content-Type：設備回 415 或 400。', '把 401（帳號密碼錯）、403（權限不夠）、404（路徑打錯）混在一起查。', '設備的憑證是自己簽的就把驗證整個關掉：測試可以，正式環境要裝正式的憑證。', '把帳號密碼寫在腳本裡、放進 Git。'],
    cmd: [{ v: 'Cisco IOS XE', c: ['restconf', 'ip http secure-server', 'username api privilege 15 secret <密碼>'] }, { v: 'Linux', c: ['curl -k -u api:<密碼> -H "Accept: application/yang-data+json" https://10.0.99.1/restconf/data/ietf-interfaces:interfaces'] }],
    see: ['data-formats', 'netconf', 'pki', 'python-net', 'ansible', 'sdn'],
  },
  netconf: {
    body: ['三個資料庫：running（正在用的）、candidate（候選，改好之後 commit 才生效）、startup（開機用的）。操作有 get（狀態）、get-config（設定）、edit-config、copy-config、lock / unlock、commit、validate。連線一開始雙方交換 hello，列出自己支援的能力與 YANG 模型。IOS XE 上用 netconf-yang 開啟。'],
    fig: { type: 'table', head: ['比較', 'NETCONF', 'RESTCONF'], rows: [['傳輸', 'SSH（TCP 830）', 'HTTPS（TCP 443）'], ['資料格式', 'XML', 'JSON 或 XML'], ['操作', 'get-config、edit-config、commit…', 'GET、POST、PUT、PATCH、DELETE'], ['候選設定與交易', '有', '沒有（每個請求各自生效）'], ['適合', '一次改很多、要一起成功的變更', '簡單的查詢與單一項目的修改']] },
    pit: ['連的是 SSH 的 22 埠：NETCONF 是 830，而且要指定 netconf 這個子系統。', '改了 candidate 卻沒有 commit。', '防火牆只開了 22 與 443。', '以為它和 RESTCONF 的資料不一樣：兩者讀寫的是同一套 YANG 模型，只是包裝不同。'],
    cmd: [{ v: 'Cisco IOS XE', c: ['netconf-yang', 'show netconf-yang sessions'] }, { v: 'Linux', c: ['ssh -p 830 admin@10.0.99.1 -s netconf'] }],
    see: ['restconf', 'data-formats', 'ansible', 'python-net', 'hardening'],
  },
  terraform: {
    body: ['宣告式的意思是「描述最後要長什麼樣子」，不是「一步一步怎麼做」：你寫要有一個 VPC、兩個子網路，Terraform 自己算出順序。它用狀態檔 (state) 記住自己建過哪些資源、對應到雲端上的哪個 ID；plan 就是比較「程式碼、狀態檔、實際的資源」三者。provider 是對接各家平台的外掛（AWS、Azure，也有 Cisco ACI、FortiOS）。'],
    steps: { t: '日常的流程', items: ['terraform init：下載 provider、設定狀態檔放在哪裡。', '改程式碼，送出審查（就像一般的程式）。', 'terraform plan：列出會新增、修改、刪除哪些資源，仔細看。', 'terraform apply：真的執行。', '有人手動改了資源：下一次 plan 會顯示差異，決定是把程式碼改成新的樣子，還是讓 apply 改回去。'] },
    fig: { type: 'table', head: ['比較', 'Terraform', 'Ansible'], rows: [['主要用途', '建立與刪除資源（VPC、虛擬機、負載平衡器）', '設定已經存在的設備與主機'], ['寫法', '宣告式：描述結果', '以工作清單為主（模組本身多半是冪等的）'], ['狀態', '有狀態檔', '沒有，每次去問設備'], ['代理程式', '不用，呼叫各平台的 API', '不用，走 SSH 或 API']] },
    pit: ['沒看 plan 就 apply：有些屬性一改就是「先刪掉再重建」，資料庫或位址就這樣沒了。', '狀態檔放在自己的筆電上：別人不知道現在的狀態，兩個人同時 apply 就亂了。要放在共用、會鎖定的地方。', '狀態檔裡有明文的密碼，卻被放進 Git。', '緊急時在主控台手動改了，事後沒有補回程式碼：下次 apply 把修好的東西改回去。'],
    see: ['ansible', 'aws-vpc', 'cloud-models', 'config-mgmt', 'change-mgmt', 'data-formats'],
  },
  sdn: {
    body: ['三個平面：資料平面（照表轉送封包）、控制平面（算出那張表：路由協定、STP、ARP）、管理平面（人怎麼設定與監看：SSH、SNMP、API）。傳統的網路每台設備自己有完整的三個平面；控制器式的網路把管理平面（有時連控制平面）集中起來。北向介面是控制器給人與程式用的（REST API、網頁），南向介面是控制器管設備用的（NETCONF、RESTCONF、SSH、SNMP、OpenFlow）。', '常見的產品：Catalyst Center 管園區（搭配 SD-Access）、ACI 的 APIC 管資料中心、SD-WAN 的 vManage 管廣域網路、Meraki 是放在雲端的控制器。意圖式網路 (intent-based) 是再往上一層：你說「訪客不能碰內網」，控制器翻成每台設備上的設定，並持續檢查實際的狀況有沒有符合。'],
    pit: ['以為有了控制器就不用懂底層：出事的時候還是要回到路由表與 MAC 表。', '控制器只有一台：它掛了設備通常還會繼續轉送，但不能改設定、看不到狀態。', '一部分的設備還有人直接用命令列改：控制器記的和實際的不一樣。', '北向與南向搞反：北向對著人與應用程式，南向對著設備。'],
    see: ['restconf', 'netconf', 'ai-netops', 'sd-access', 'sdwan', 'wlc', 'ansible'],
  },
  'aws-vpc': {
    body: ['和地端對照：VPC 像一棟自己的機房，子網路像 VLAN（但每個子網路固定在一個可用區），路由表掛在子網路上，網際網路閘道像對外的路由器。不一樣的地方：沒有廣播可以用、每個子網路的前四個與最後一個位址被平台保留、兩台主機之間通不通主要看安全群組而不是「在不在同一個網段」。要高可用就把主機分散在兩個以上的可用區，每一區各有子網路。'],
    fig: { type: 'table', head: ['雲端', '地端對應的東西'], rows: [['VPC', '自己的機房網路（一段私有位址）'], ['子網路', 'VLAN 與它的網段'], ['路由表', '路由器上的路由'], ['網際網路閘道 (IGW)', '對外的路由器'], ['NAT 閘道', '做 PAT 的防火牆或路由器'], ['安全群組', '主機前面的有狀態防火牆'], ['網路 ACL', '路由器介面上的 ACL（無狀態）'], ['虛擬私人閘道、Transit Gateway', 'VPN 設備、核心路由器']] },
    pit: ['主機在公有子網路，卻沒有公用位址（或反過來：有公用位址，但子網路的路由表沒有指向網際網路閘道）。', 'NAT 閘道放在私有子網路裡：它自己就出不去。', 'VPC 的網段和公司內部的重疊：之後要接 VPN 或專線時才發現不能用。', '所有的主機都放在同一個可用區。', '把資料庫放在公有子網路，安全群組的來源還開成 0.0.0.0/0。'],
    see: ['cloud-models', 'sg-nacl', 'vpc-peering', 'nat', 'ipsec', 'terraform', 'lb'],
  },
  'sg-nacl': {
    body: ['安全群組的來源可以寫「另一個安全群組」而不是位址：資料庫的群組只允許來自「網站群組」的 3306，之後網站的主機增加或換位址都不用改規則。安全群組沒有順序，所有規則是聯集；預設是進來全擋、出去全開。網路 ACL 預設全開，規則照編號由小到大比對，第一條符合的生效。'],
    fig: { type: 'table', head: ['比較', '安全群組', '網路 ACL'], rows: [['套用在', '主機的網卡', '子網路的邊界'], ['狀態', '有狀態（回程自動放行）', '無狀態（進出都要寫）'], ['規則', '只有允許', '允許與拒絕'], ['順序', '沒有，全部一起看', '照編號，第一條符合的生效'], ['預設', '進來全擋、出去全開', '全開'], ['常見的用途', '主要的存取控制', '整個子網路的額外防線、封鎖特定的來源']] },
    pit: ['為了除錯把來源開成 0.0.0.0/0，之後忘了關。', '網路 ACL 只放行了進來的埠，沒有放行回程的高埠號。', '兩台在同一個安全群組就以為互通：同一個群組的成員預設也不互通，要有一條來源是自己的規則。', '用網路 ACL 做細部的控制：規則一多，進出兩邊很難維護，交給安全群組。'],
    see: ['aws-vpc', 'acl', 'stateful-fw', 'zero-trust', 'terraform'],
  },
  'vpc-peering': {
    body: ['很多 VPC 兩兩 peering 是全網狀：十個 VPC 要四十五條連線，每條兩邊都要寫路由。Transit Gateway 像雲端上的一台核心路由器：每個 VPC 只接它一次，VPN 與專線也接在上面，用它自己的路由表決定誰可以到誰（正式環境與開發環境都能到共用服務，但彼此不通）。'],
    pit: ['建立了 peering 卻沒有在兩邊的路由表加路。', '想經過一個 VPC 借道到另一個 VPC、到地端或到網際網路：peering 不轉送別人的流量。', '兩個 VPC 的網段重疊：建立不了。', '路由加了，安全群組還是只允許自己 VPC 的網段。', 'Transit Gateway 的路由表全部互通：原本想隔開的環境變成通的。'],
    see: ['aws-vpc', 'sg-nacl', 'routing-table', 'vrf', 'cloud-models'],
  },
  lb: {
    body: ['分配的演算法：輪流 (round robin)、最少連線、依權重、依來源位址雜湊。需要同一個使用者一直連到同一台時（購物車存在那台的記憶體裡），要開連線持續性 (persistence)，用 cookie 或來源位址記住。第四層的只看位址與埠，快；第七層的看得懂 HTTP，可以依網址或主機名稱分流、替後端做 TLS 的加解密（憑證只要裝在它上面）。'],
    pit: ['後端看到的來源全是負載平衡器的位址：紀錄裡分不出使用者。第七層可以用 X-Forwarded-For 標頭把原本的位址帶過去。', '負載平衡器自己只有一台。', '健康檢查的頁面不經過資料庫：資料庫掛了，檢查還是通過。', '後端的安全群組或防火牆只允許使用者的網段，沒有允許負載平衡器。', '持續性設得太久：某一台後端一直比別台忙。'],
    see: ['proxy', 'nat', 'aws-vpc', 'sg-nacl', 'redundancy', 'pki'],
  },
  vswitch: {
    body: ['標準的虛擬交換器每台主機各自設定，連接埠群組的名稱與 VLAN 要每台一模一樣；分散式的 (distributed) 由管理中心統一設定再推到每台主機。它和實體的交換器不一樣：不用學 MAC（它本來就知道每台虛擬機器的 MAC）、不跑 STP，也不會把從一張上行收到的訊框從另一張上行送出去，所以不會自己形成迴圈。連接埠群組的 VLAN 填 0 是不加標籤，填 4095 是把所有的標籤原封不動交給虛擬機器。'],
    pit: ['實體交換器接主機的埠還是存取埠：只有一個 VLAN 的虛擬機器會通。', '連接埠群組的 VLAN 編號打錯，或 Trunk 上沒有放行那個 VLAN。', '管理、vMotion、儲存與虛擬機器的流量全部擠在同一張網卡、同一個 VLAN。', '實體交換器的埠沒有設成邊緣埠（spanning-tree portfast trunk）：主機重開機之後要等 STP 三十秒。'],
    see: ['trunk', 'vlan', 'nic-teaming', 'vmotion', 'portfast', 'docker'],
  },
  'nic-teaming': {
    fig: { type: 'table', head: ['主機的分配方式', '實體交換器要怎麼設', '特性'], rows: [['依虛擬埠（預設）', '兩個獨立的埠，可以接兩台不同的交換器', '每台虛擬機器固定走一張網卡；最簡單'], ['依來源 MAC', '同上', '和上面類似'], ['IP hash', '靜態的 EtherChannel（mode on），兩張要接同一台，或同一組堆疊、vPC', '一台虛擬機器的不同連線可以走不同的網卡'], ['LACP（分散式交換器）', 'LACP 的 EtherChannel', '有協商，接錯線會被發現'], ['明確的主備', '兩個獨立的埠', '平常只用一張']] },
    pit: ['用依虛擬埠的方式，交換器那端卻綁了 EtherChannel：交換器把回程送到另一張網卡，主機丟掉。', '標準的虛擬交換器用 IP hash 配 LACP：它只支援靜態的 EtherChannel。', '兩張上行接在同一台實體交換器上：交換器一壞就全斷。', '只靠連線狀態判斷上行好不好：上一層的線斷了，這張網卡還是 up。'],
    see: ['etherchannel', 'vswitch', 'vpc', 'stack', 'redundancy'],
  },
  vmotion: {
    body: ['為什麼網路不會斷：搬完的那一刻，新的主機替這台虛擬機器送出一個通告（RARP），實體交換器的 MAC 位址表立刻改成指向新的埠，其他人照原本的 IP 與 MAC 繼續送。前提是兩台主機接的是同一個第二層的網段：這也是資料中心需要「跨機櫃的同一個 VLAN」（VXLAN）的主要原因。vMotion 複製的是整台機器的記憶體，流量很大，要有自己的 VLAN 與足夠的頻寬（10 Gbps 以上）。'],
    pit: ['兩台主機的連接埠群組名稱差一個字：搬不過去。', '目的主機那邊的 Trunk 沒有放行那個 VLAN：搬過去之後網路不通。', 'vMotion 的網路 MTU 不一致（一邊 9000、一邊 1500）：小的虛擬機器搬得動，大的失敗。', '把 vMotion 和管理、儲存放在同一張 1 Gbps 的網卡上。'],
    see: ['vswitch', 'nic-teaming', 'vxlan', 'mtu', 'mac-table', 'trunk'],
  },
  docker: {
    body: ['預設的 bridge 網路是主機裡的一台虛擬交換器（docker0）：每個容器有一對虛擬的網卡，一端在容器裡、一端接在 docker0 上。容器出去時主機替它做 NAT（來源換成主機的位址），進來則靠發佈連接埠。其他的網路模式：host（容器直接用主機的網路，沒有隔離）、none、自己建立的 bridge（同一個網路裡的容器可以用名稱互相找到）、macvlan（容器直接拿實體網段的位址）。'],
    pit: ['容器之間用 IP 位址互連：容器重建之後位址會變，要放在同一個自訂的網路、用名稱連。', '發佈了埠，主機的防火牆卻沒開；或以為主機的防火牆擋得住，其實 Docker 自己加的規則排在前面。', '預設的 172.17.0.0/16 和公司內部的網段重疊：主機連不到那個網段。', '為了省事全部用 host 模式。'],
    cmd: [{ v: 'Linux', c: ['docker run -d --name web -p 8080:80 nginx', 'docker ps', 'docker network ls', 'docker network inspect bridge', 'docker port web', 'ss -ltn'] }],
    see: ['nat', 'port-forward', 'vswitch', 'linux-net', 'private-ip'],
  },
  'linux-net': {
    body: ['常用的對照：ip addr（位址）、ip link（介面的狀態與 MAC）、ip route（路由表）、ip neigh（ARP 與鄰居表）、ss -ltn（哪些埠在聽）、resolvectl status（用的是哪一台 DNS）。舊的 ifconfig、route、netstat、arp 已經被這一組取代。名稱解析的順序是 /etc/hosts 先、再問 DNS。', '「改了卻沒生效」多半是分不清暫時與永久：ip 指令改的是核心裡現在的狀態，重開機或介面重啟就不見；永久的設定要寫進設定檔（NetworkManager 的連線設定、Ubuntu 的 netplan），再重新套用。'],
    pit: ['用 ip addr add 設好了位址就交差：重開機之後不見。', '設了位址沒設閘道，或 DNS 沒設：ping IP 會通、ping 名稱不通。', '同一個介面有兩份連線設定（一份自動取得、一份手動）：啟用的是哪一份要看清楚。', '主機自己的防火牆（firewalld、ufw）擋掉了，卻一直查網路設備。'],
    see: ['troubleshooting', 'gateway', 'dns', 'docker', 'ports', 'ip-address'],
  },
};
