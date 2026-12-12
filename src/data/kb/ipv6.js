// 知識庫：IPv6
export const IPV6 = [
  {
    id: 'ipv6-addr', t: 'IPv6 位址', en: 'IPv6 addressing', cat: 'ipv6', keys: ['IPv6', 'IPv6 位址', 'link-local', 'Link-local', 'fe80', '全域單播', 'GUA'], tags: ['IPv6', 'IPv6-only', 'IPv6 靜態路由', 'ipv6'],
    sum: '128 位元，寫成 8 組十六進位（2001:db8:1::10）；每個介面通常同時有一個 link-local（fe80::，只在本地）和一個或幾個全域位址。',
    body: [
      '連續的 0 可以縮寫成 ::（一個位址只能用一次），每組前面的 0 可以省略。網段幾乎都是 /64：前 64 位元是網段、後 64 位元是介面 ID。',
      'link-local 只在同一條線上有效，路由協定的鄰居與預設閘道都用它；路由器要開 ipv6 unicast-routing 才會轉送 IPv6 與送 RA。IPv6 沒有廣播，改用多點傳送（ff02::1 所有節點、ff02::2 所有路由器）。',
    ],
    fig: { type: 'table', head: ['開頭', '類型', '用途'], rows: [['2000::/3', '全域單播（GUA）', '網際網路上唯一'], ['fe80::/10', 'link-local', '同一條線，每個介面都有'], ['fc00::/7（fd..）', 'ULA', '內部用，像私有位址'], ['ff00::/8', '多點傳送', '取代廣播'], ['::1', '本機迴路', '像 127.0.0.1']] },
    cmd: [{ v: 'Cisco IOS', c: ['ipv6 unicast-routing', 'interface Gi0/0/1', ' ipv6 address 2001:db8:1::1/64', ' ipv6 enable', 'show ipv6 interface brief'] }, { v: 'Linux', c: ['ip -6 addr', 'ip -6 route', 'ping -6 2001:db8:1::10'] }],
    see: ['slaac', 'ndp', 'dual-stack'],
  },
  {
    id: 'slaac', t: 'SLAAC 與 RA', en: 'SLAAC / Router Advertisement', cat: 'ipv6', keys: ['SLAAC', 'RA', 'Router Advertisement', 'M 旗標', 'O 旗標'], tags: ['SLAAC', 'Router Advertisement'],
    sum: '路由器定期送 RA 宣告網段（/64）與自己是閘道；電腦用這個網段加上自己產生的介面 ID 組出位址，不需要 DHCP 伺服器。',
    body: ['RA 的旗標告訴用戶端怎麼拿位址：A = 自己用 SLAAC 組；M = 位址找 DHCPv6（有狀態）；O = 位址自己組，但 DNS 這些其他設定找 DHCPv6（無狀態）。路由器沒開 ipv6 unicast-routing 就不會送 RA，電腦只有 link-local。',
      '後 64 位元（介面 ID）怎麼來：路由器、伺服器、印表機這類設備多半用 EUI-64（MAC 中間插入 ff:fe、第七個位元反相），看位址就知道是哪一張網卡。現在的桌機、筆電與手機改用穩定隱私識別碼（RFC 7217：在同一個網路永遠一樣，換了網路就完全不同），另外再配一個大約每天更換的暫時位址（ip -6 addr 裡的 temporary）當往外連線的來源。所以 ACL 與防火牆政策要寫整個 /64，或是改用 DHCPv6 發位址，不要寫電腦某一天用的位址。'],
    see: ['ipv6-addr', 'dhcpv6', 'ra-guard'],
  },
  {
    id: 'dhcpv6', t: 'DHCPv6 與 Prefix Delegation', en: 'DHCPv6 / PD', cat: 'ipv6', keys: ['DHCPv6', 'DHCPv6-PD', 'Prefix Delegation', '一般前綴'], tags: ['DHCPv6', 'DHCPv6-PD', '一般前綴', 'ISP'],
    sum: 'DHCPv6 發位址或 DNS 等設定（閘道仍然靠 RA）；Prefix Delegation 讓 ISP 發一整段前綴（例如 /56）給客戶的路由器，路由器再切成好幾個 /64 給內部的網段用。',
    body: ['ISP 換了發給你的前綴時，用「一般前綴」（general prefix）寫的介面位址會自動跟著改，不用一個一個改。'],
    see: ['slaac', 'ipv6-addr'],
  },
  {
    id: 'ndp', t: 'NDP', en: 'Neighbor Discovery Protocol', cat: 'ipv6', keys: ['NDP', 'Neighbor Discovery', 'Neighbor Solicitation', 'DAD'], tags: [],
    sum: 'IPv6 用 ICMPv6 取代 ARP 與很多零碎的功能：問鄰居的 MAC（NS / NA）、找路由器（RS / RA）、檢查位址有沒有重複（DAD）、Redirect。',
    body: ['因為 NDP 都是 ICMPv6：IPv6 的 ACL 隱含的 permit icmp nd-na / nd-ns 被自己寫的 deny ipv6 any any 蓋掉時，鄰居會找不到彼此。',
      'NS 不是廣播：送到「被請求節點的多點傳送位址」ff02::1:ff 加上目標位址的最後 24 個位元（MAC 是 33:33:ff 加那 24 個位元），只有位址尾巴一樣的設備才要處理。NA 單點傳送回來，Hop Limit 都是 255（經過路由器的假封包會被丟掉）。',
      '問到的 MAC 記在鄰居快取（show ipv6 neighbors、ip -6 neigh）。每一筆有狀態：REACHABLE（30 秒內確認過）→ STALE（沒再確認，還是可以用）→ 用到就變 DELAY → 5 秒後用單點傳送的 NS 確認 (PROBE)，沒回就刪掉。看到一堆 STALE 是正常的，不代表有問題；INCMP / FAILED 才是問了沒人回。'],
    see: ['arp', 'slaac', 'ra-guard'],
  },
  {
    id: 'dual-stack', t: '雙協定', en: 'Dual stack / Happy Eyeballs', cat: 'ipv6', keys: ['雙協定', 'Dual Stack', 'dual-stack', 'Happy Eyeballs', 'AAAA'], tags: ['Dual Stack', '雙協定', 'Happy Eyeballs', 'AAAA', '過渡機制'],
    sum: '設備同時有 IPv4 和 IPv6：DNS 同時查 A 與 AAAA，作業系統優先用 IPv6；Happy Eyeballs 讓 IPv6 一下子連不上時很快改用 IPv4，使用者感覺不到。',
    body: ['IPv6 的路壞了但沒有完全不通（例如防火牆擋了 IPv6）：沒有 Happy Eyeballs 的程式會先卡在 IPv6 等很久才放棄。只有 IPv4 的防火牆政策也要記得補上 IPv6 的。', '名稱有 AAAA 也有 A 的時候，程式拿到的是一張位址清單（getaddrinfo 依 RFC 6724 排好：電腦有全域的 IPv6 位址就 IPv6 在前），一個 connect 不上就換下一個。被擋的方式決定要等多久：路由器回了 ICMPv6 的錯誤（例如 ACL 的 administratively prohibited，Linux 說 Permission denied）就馬上換；什麼都沒回的話要等核心重送 SYN 到放棄（127 秒）。curl 與瀏覽器的 Happy Eyeballs 只等兩百多毫秒。用 ssh -v 看得到 debug1: connect to address …，wget 與 ftp 直接印出每一個失敗的位址。', '安全設定也要做兩份：IPv4 的 ACL、vty 的 access-class、FortiGate 介面的 allowaccess 都管不到 IPv6 —— 封了 IPv4 的 SSH，從 IPv6 照樣連得進來。IOS 要另外 ipv6 traffic-filter 與 line vty 的 ipv6 access-class，FortiGate 要 IPv6 的政策與 config ipv6 底下的 ip6-allowaccess。'],
    see: ['ipv6-addr', 'dns', 'nat64', 'hardening'],
  },
  {
    id: 'nat64', t: 'NAT64 與 DNS64', en: 'NAT64 / DNS64', cat: 'ipv6', keys: ['NAT64', 'DNS64', '64:ff9b::'], tags: ['NAT64', 'DNS64', 'IPv6-only'],
    sum: '只有 IPv6 的用戶端要連只有 IPv4 的網站：DNS64 把 A 記錄合成成 64:ff9b::/96 的 AAAA，NAT64 把這些位址的流量轉換成 IPv4 送出去。',
    body: ['只有 NAT64 沒有 DNS64：用戶端查不到 AAAA，根本不會送封包。寫死 IPv4 位址的程式（不查 DNS）在純 IPv6 的網路上也會失敗。'],
    see: ['dual-stack', 'nat'],
  },
  {
    id: 'ra-guard', t: 'RA Guard', en: 'IPv6 RA Guard', cat: 'ipv6', keys: ['RA Guard'], tags: ['RA Guard'],
    sum: '交換器只讓接路由器的埠送出 RA：有人（或中毒的電腦）送假的 RA，宣稱自己是閘道，整個網段的 IPv6 流量就會被騙過去。',
    body: ['就像 IPv4 的 DHCP Snooping：存取埠套用 device-role host 的政策，擋掉 RA；往真正路由器的埠設成 router。'],
    see: ['slaac', 'dhcp-snooping'],
  },
];
