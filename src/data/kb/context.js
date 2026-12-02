// 名詞連結的上下文規則：同一個詞在不同的地方是不同的意思。
//
// 知識庫靠關鍵字把文字裡的名詞連到文章（滑鼠移上去看摘要、點一下看全文）。只看字面會連錯：
// 「VLAN 10 SALES、20 RD」的 RD 是部門名稱，不是 MPLS 的 route distinguisher；「依權重分配」不是路由重分配；
// 光功率的 dBm 和 Wi-Fi 的訊號強度是兩回事。這裡列出容易誤判的關鍵字，比對時看它前後各十幾個字（match.js 的 WINDOW）。
//
// 每個關鍵字一串規則，由上往下，第一條有結論的生效：
//   { not: /…/ }            前後出現這些字：這裡不是那個意思，不連
//   { when: /…/, to: id }   前後出現這些字：改連到另一則
//   { need: /…/ }           前後一定要出現這些字才連（太常被順口提到的詞：SSH、HTTPS、TFTP）
//   { tag: /…/, to: id }    這段文字所在的關卡（標籤、標題）或文章在講這個主題：改連到另一則。前後的字分不出來時才用
// 都沒有結論，就連到關鍵字原本的那一則。
// 新增關卡或文章之後，test/levels.test.mjs 的「名詞連結」那一段會檢查這裡指到的 id 都存在。
export const KB_CONTEXT = {
  // ── 縮寫撞名
  RD: [{ not: /\d\s*RD|RD\s*[、，,]\s*\d|name RD|名稱 RD|研發/ }, { when: /FD|Reported|feasible|successor|EIGRP|回報的距離|報出/, to: 'eigrp' }, { tag: /EIGRP/, to: 'eigrp' }], // VLAN 的名稱 RD（研發部）；EIGRP 的 Reported Distance
  CE: [{ when: /CE-VLAN/, to: 'metro-e' }, { when: /擁塞|ECN|標成|Kmax|CNP/, to: 'ecn-dcqcn' }], // Metro Ethernet 的 CE-VLAN ID；ECN 的 Congestion Experienced
  RP: [{ not: /反應點|Reaction|送端的網路卡/ }], // DCQCN 的 reaction point，不是 PIM 的 rendezvous point
  CA: [{ not: /CSMA/ }], // CSMA/CA 是避免碰撞，不是憑證的簽發者
  SPF: [{ when: /DKIM|DMARC|郵件|寄件|TXT/, to: 'mail-security' }],
  DF: [{ need: /ESI|ethernet-segment|designated|多重歸屬|ES 的|同一個 ES/ }], // EVPN 的 designated forwarder，不是 IP 的 Don't Fragment // 郵件的 Sender Policy Framework，不是 OSPF 的最短路徑演算法
  VIP: [{ when: /BGW|Border Gateway|multisite|multi-site|站點|loopback100/, to: 'evpn' }, { when: /負載平衡|virtual server|BIG-IP|pool|健康檢查/, to: 'lb' }], // multi-site 的 BGW 共用的位址；負載平衡器的虛擬位址；都不是 FortiGate 的 VIP（連接埠轉發）
  'Border Gateway': [{ not: /Protocol/ }], // multi-site 的 Border Gateway，不是 BGP 的全名
  'SD-WAN': [{ when: /Cisco|Catalyst|vBond|vSmart|vManage|Validator|OMP|TLOC|WAN Edge|system-ip/, to: 'cisco-sdwan' }, { tag: /Cisco SD-WAN/, to: 'cisco-sdwan' }], // Cisco 的 SD-WAN（控制器、OMP），不是 FortiGate 的 SD-WAN 成員與 SLA
  dBm: [{ when: /光功率|收發器|光纖|Rx|Tx|靈敏度/, to: 'transceiver' }], // 光功率的單位，不是 Wi-Fi 的訊號強度
  // ── 剛好是另一個詞的一部分
  重分配: [{ not: /權重分配/ }], // GLBP 的 weighted：依權重分配
  熱圖: [{ not: /流量熱圖/ }, { need: /訊號|Wi-Fi|基地台|AP|牆|涵蓋|dBm|勘測/ }], // 2D 拓撲圖的流量熱圖（「熱圖上兩台 Spine 都有流量」），不是 Wi-Fi 的訊號熱圖
  跳線: [{ when: /MPO|極性|Type-A|Type-B|纖芯/, to: 'dc-optics' }], // 光纖的 MPO 跳線，不是配線架上的銅纜跳線
  容器: [{ not: /<容器>|容器>|YANG|清單>/ }], // YANG 的 container，不是 Docker
  光纖: [{ not: /光纖數據機|業者的光纖|光世代|光纖到府|光纖網路|光纖業者|光纖主線|光纖專線|光纖轉成|光纖被挖斷/ }], // 電信業者拉到家裡的光纖（ONT），不是機房裡多模 / 單模的選擇
  // ── 同一個詞，不同的技術
  位址池: [{ when: /DHCPv6|ipv6 dhcp/, to: 'dhcpv6' }, { when: /DHCP|dhcp|租約|固定 IP|發放|保留位址/, to: 'dhcp' }, { when: /VPN/, to: 'ssl-vpn' }, { when: /NAT|公用位址|公用 IP|轉換/, to: 'nat' }, { tag: /NAT pool|NAT 位址池|動態 NAT/, to: 'nat' }], // NAT 的位址池，不是 DHCP 的
  泛洪: [{ when: /多點傳送|串流|dense|修剪|IGMP|PIM|頻道/, to: 'igmp-snooping' }], // 多點傳送的泛洪，不是交換器查不到 MAC
  '虛擬 IP': [{ when: /VPN|遠端|坐在辦公室/, to: 'ssl-vpn' }, { when: /負載平衡|virtual server/, to: 'lb' }, { when: /「虛擬 IP」|虛擬 IP：|外部 TCP|對外/, to: 'port-forward' }], // SSL-VPN 發給用戶端的位址、負載平衡器的 VIP、FortiGate 的「虛擬 IP」分頁（連接埠轉發）；其他才是 FHRP 的
  預先共用金鑰: [{ when: /WLAN|Wi-Fi|SSID|WPA|無線|基地台/, to: 'wifi-security' }], // Wi-Fi 的 PSK，不是 IPsec 的
  PSK: [{ when: /WLAN|Wi-Fi|SSID|WPA|無線|基地台/, to: 'wifi-security' }],
  連線表: [{ when: /NAT 轉換|轉換表/, to: 'nat' }], // 家用路由器「狀態」分頁的「連線表（NAT 轉換）」
  Null0: [{ when: /RTBH|黑洞|community|tag 666|業者/, to: 'dos' }, { tag: /RTBH|DDoS/, to: 'dos' }], // 請業者丟掉被打的位址（RTBH），不是彙總的丟棄路由
  負載平衡: [{ when: /ESXi|IP hash|虛擬埠|網卡|teaming|vSwitch|上行/, to: 'nic-teaming' }, { when: /不等成本|variance/, to: 'eigrp' }, { when: /ECMP|等價|雜湊|maximum-paths|動態負載平衡|flowlet|Spine/, to: 'ecmp' }],
  健康檢查: [{ not: /電腦通過|802\.1X|合規|posture/ }], // 802.1X 的電腦健康狀態，不是負載平衡器探測伺服器
  維護模式: [{ when: /NX-OS|GIR|isolate|system mode|Spine|BGP|引流|maint-mode|Maintenance|快照|snapshots/, to: 'ops-scale' }, { tag: /GIR|isolate/, to: 'ops-scale' }, { need: /ESXi|虛擬機|主機進入|vMotion|遷移/ }], // 網路設備的維護模式（NX-OS 的 GIR）不是 ESXi 的
  埠號: [{ not: /Bridge ID|比埠號|埠的編號/ }],
  主備: [{ need: /防火牆|FortiGate|HA|heartbeat|次要機/ }], // 兩條線路、兩台 hub 的主備不是防火牆 HA
  流量控制: [{ not: /PFC|優先權|pause|暫停|802\.3x/ }], // 鏈路層的流量控制（PFC、pause）不是 TCP 的視窗 // STP 比的是埠的編號，不是 TCP / UDP 的連接埠號碼
  控制平面: [{ when: /CoPP|CPU|洪水|control-plane/, to: 'copp' }, { need: /控制器|SDN|集中|資料平面|northbound|southbound/ }], // 堆疊、vPC 裡說的控制平面不是在講控制器式網路
  虛擬交換器: [{ not: /「虛擬交換器」|切成好幾台/ }, { when: /Docker|docker0|容器/, to: 'docker' }], // 解釋 VLAN 的比喻、Docker 的橋接器
  距離向量: [{ when: /EIGRP|進階距離向量/, to: 'eigrp' }],
  隱含拒絕: [{ when: /政策/, to: 'stateful-fw' }], // 防火牆政策最後的隱含拒絕，不是 ACL 的
  重送: [{ when: /RDMA|RoCE|go-back-N/, to: 'rdma-roce' }], // RDMA 的整段重送，不是 TCP 的
  儲存網路: [{ not: /iSCSI|NFS/ }], // 一般機房的儲存網路，不是 AI 叢集的那一張
  封包擷取: [{ not: /分頁|終端機|擷取看|「封包擷取」/ }], // 電腦上的封包擷取分頁，不是交換器的 SPAN
  'Hub-and-Spoke': [{ need: /DMVPN|NHRP|mGRE|spoke 之間/ }], // 一般的 IPsec 星狀拓撲不是 DMVPN
  第一階段: [{ need: /IKE|isakmp|ipsec|IPsec|crypto|提案|通道|VPN|金鑰/ }],
  第二階段: [{ need: /IKE|isakmp|ipsec|IPsec|crypto|提案|通道|VPN|金鑰|保護的範圍/ }],
  // ── 太常被順口提到：前後在講這件事才連
  SSH: [{ not: /控制主機|控制器|南向|agentless|NETCONF|unreachable/ }, { need: /管理|登入|Telnet|vty|金鑰|加固|帳號|第 2 版|鎖在/ }], // 「網頁、檔案、SSH、資料庫」這種列舉不連到設備加固
  TFTP: [{ not: /電話|option 150|CUCM|註冊/ }, { need: /備份|還原|設定|映像|韌體|copy|running|TFTP 伺服器|512|很慢|特性|UDP 69/ }],
  HTTPS: [{ not: /RESTCONF|API/ }, { need: /憑證|TLS|SSL|加密|解密|信任|私人連線/ }],
  遙測: [{ need: /串流|streaming|gNMI|資料中心|計數器|microburst/ }],
};
