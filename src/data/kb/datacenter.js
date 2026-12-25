// 知識庫：資料中心與 AI 網路。大型機房的 Clos 架構、EVPN，以及 GPU 叢集的無損乙太網路、rail、400G、電力與散熱。
// 格式和其他分類的檔案一樣，每一則都帶「深入了解」(deep)。

export const DATACENTER = [
  {
    id: 'clos-fabric', t: 'Clos 架構與超額訂閱', en: 'Clos Fabric & Oversubscription', cat: 'dc',
    keys: ['Clos', '超額訂閱', 'oversubscription', 'superspine', '無阻塞'], tags: ['Clos', 'Spine-Leaf', '超額訂閱', 'pod', 'superspine'],
    sum: '用很多台一樣的小交換器，照固定的規則接成兩層或三層，取代少數幾台又大又貴的核心。要擴充就加一台，壞一台只少一份頻寬。超額訂閱比（下行總頻寬 ÷ 上行總頻寬）決定尖峰時會不會塞。',
    body: [
      'Spine-Leaf 就是三級的 Clos：每一台 Leaf 接到每一台 Spine，Leaf 之間、Spine 之間不互接。任兩台伺服器之間最多三跳（Leaf → Spine → Leaf），路徑的數量等於 Spine 的數量，全部等價，用 ECMP 一起分擔。',
      '一台 Leaf 的規模由它的埠決定：下行接伺服器，上行接 Spine。Leaf 的數量上限是 Spine 的埠數；再大就把這樣的一組當成一個 pod，上面再加一層 superspine，變成五級的 Clos。',
    ],
    fig: { type: 'table', head: ['超額訂閱比', '怎麼來的', '用在哪'], rows: [['3 : 1', '48×25G 下行（1200G）÷ 4×100G 上行（400G）', '一般的企業伺服器：不會同時跑滿'], ['2 : 1', '48×25G ÷ 6×100G', '虛擬化、儲存流量比較多的機櫃'], ['1 : 1（無阻塞）', '32×400G 下行 ÷ 32×400G 上行', 'AI 的後端網路：GPU 會同時跑滿']] },
    pit: ['只看平均使用率：超額訂閱塞的是尖峰（備份、搬移、訓練的同步），五分鐘平均 30% 的線照樣會掉封包。', 'Spine 壞一台不是「沒事」：頻寬少了 1/N，原本 2:1 的機櫃變成 3:1 以上。兩台 Spine 的架構壞一台就少一半。', 'Leaf 之間互接、或把伺服器接到 Spine：破壞了「每條路都等長」的前提，ECMP 與故障排除都會變得不可預測。'],
    see: ['dc-bgp', 'ecmp-hash', 'net-design', 'rail-design'],
    deep: [
      {
        h: '規模怎麼算',
        p: ['假設 Leaf 有 48 個下行埠與 8 個上行埠，Spine 有 32 個埠。每台 Leaf 接 8 台 Spine（每台一條），所以要 8 台 Spine；每台 Spine 有 32 個埠，所以最多 32 台 Leaf。伺服器的上限是 32 × 48 = 1536 台。'],
        list: ['再大：把這 32 台 Leaf + 8 台 Spine 當成一個 pod，Spine 留一半的埠往上接 superspine。pod 之間多兩跳，但 pod 內的設計完全不變。', '想要更低的超額訂閱比：增加上行（同時要增加 Spine 的數量或每台的埠數），或減少每台 Leaf 接的伺服器。', '線的數量是 Leaf 數 × Spine 數：規模大了之後，佈線與光模組的成本會超過交換器本身。'],
      },
      {
        h: '為什麼不用兩台大的核心',
        table: { head: ['', '兩台大核心', 'Clos'], rows: [['擴充', '機箱的插槽用完就要換整台', '加一台 Leaf 或 Spine'], ['壞一台', '少一半的頻寬', '少 1/N'], ['升級', '風險集中在兩台', '一次一台，其他的照常分擔'], ['每個埠的成本', '機箱式設備比較貴', '固定埠的設備便宜、型號單純'], ['第二層', '常常要靠 STP、vPC', '全部第三層，沒有 STP']] },
      },
      {
        h: '實務與考試的重點',
        list: ['設計題先問：伺服器幾台、每台幾個埠、可以接受多少超額訂閱、未來三年要長到多大。', '上行的數量最好是 2 的次方（2、4、8、16）：ECMP 的雜湊分得比較均勻。', '所有的 Leaf 用同一個型號、同一份範本：機房的可維護性來自「每一台都一樣」。'],
        note: '超額訂閱比是設計時就決定的，上線之後只能靠加線改善。AI 後端網路之所以堅持 1:1，是因為訓練時所有 GPU 會在同一個瞬間一起送資料，沒有「不會同時用」這回事。',
      },
    ],
  },
  {
    id: 'dc-bgp', t: '資料中心裡的 BGP', en: 'BGP in the Data Center (RFC 7938)', cat: 'dc',
    keys: ['RFC 7938', 'multipath-relax', 'BGP unnumbered', 'eBGP underlay', 'underlay 的 BGP'], tags: ['eBGP', 'maximum-paths', 'multipath-relax', 'unnumbered', 'underlay'],
    sum: '大型機房的 underlay 幾乎都用 eBGP：每台 Leaf 一個私有 AS、同一層的 Spine 共用一個 AS，鄰居就是直連的那一台。設定單純、故障的影響範圍小，還能直接拿來載 EVPN。',
    body: [
      'OSPF 在幾百台設備的 Clos 裡會遇到洪泛的問題：一條線上下，整個區域的每一台都要重算。BGP 只把「受影響的前綴」告訴鄰居，而且每一跳都可以套政策。RFC 7938 把這套做法整理成標準的設計。',
      '因為每一段都是 eBGP，AS path 自然提供了迴圈偵測；Leaf 到另一台 Leaf 有好幾條一樣長的路（經過不同的 Spine），打開 maximum-paths 就能全部用上。',
    ],
    fig: { type: 'table', head: ['角色', 'AS 怎麼編', '為什麼'], rows: [['Spine（同一個 pod）', '共用一個，例如 65000', 'Leaf 收到經過「另一台 Spine」繞回來的路時，AS path 裡有 65000 兩次，直接被丟掉：不會繞路'], ['Leaf', '每台一個，例如 65101、65102…', '任兩台 Leaf 的路徑都不會被迴圈偵測誤殺'], ['Superspine', '再共用一個', '同樣的道理往上套一層']] },
    pit: ['忘了 maximum-paths：BGP 預設只把一條最佳路徑放進路由表，其餘的 Spine 完全沒有流量。', '兩台 Leaf 用了同一個 AS：對方的路由帶著自己的 AS，被迴圈偵測丟掉，兩個機櫃互相看不到（硬要共用就得 allowas-in）。', 'AS path 一樣長但內容不同（經過不同 AS 的 Spine）：預設不算等價，要 bestpath as-path multipath-relax。', '用 Loopback 建 eBGP 鄰居：underlay 應該用直連的位址，線一斷鄰居立刻斷，不必等計時器。'],
    cmd: [{ v: 'Cisco IOS / NX-OS', c: ['router bgp 65101', ' bgp router-id 10.255.1.1', ' bgp bestpath as-path multipath-relax', ' neighbor 10.0.1.0 remote-as 65000', ' neighbor 10.0.2.0 remote-as 65000', ' maximum-paths 4', ' network 10.1.1.0 mask 255.255.255.0', 'show ip bgp', 'show ip route bgp'] }],
    see: ['bgp', 'clos-fabric', 'ecmp-hash', 'evpn', 'bfd'],
    deep: [
      {
        h: '為什麼是 eBGP，不是 OSPF 或 iBGP',
        table: { head: ['', 'OSPF', 'iBGP', 'eBGP（RFC 7938）'], rows: [['一條線上下', '整個區域洪泛、重算 SPF', '要 route reflector，反射器只送最佳的一條', '只通知鄰居、只影響那個前綴'], ['多路徑', '自動', '要 add-path 或每台都當反射器', 'maximum-paths 就好'], ['政策', '幾乎沒有', '有', '每一跳都能過濾、改屬性'], ['額外的協定', '—', '底下還要一個 IGP', '不需要 IGP']] },
        p: ['代價是 BGP 的預設值是為網際網路設計的：計時器很慢（keepalive 60 秒、hold 180 秒）、預設不做多路徑。機房裡要搭配 BFD（或靠直連介面斷線立即反應）與 maximum-paths。'],
      },
      {
        h: 'unnumbered：不用替每一條線配位址',
        p: ['幾千條點對點的線各配一個 /31，光是位址表就很難維護。BGP unnumbered 用介面上自動產生的 IPv6 link-local 位址建鄰居，並透過 RFC 8950（舊的 RFC 5549）讓 IPv4 的路由用 IPv6 的下一站。設定變成「這個介面上的那一台就是鄰居」，每一台 Leaf 的設定幾乎一模一樣。'],
        list: ['好處：範本裡沒有逐條線的位址，接錯線也只是鄰居的名字不對。', '要注意：traceroute 看到的是 Loopback 的位址，排錯時習慣要改。', '不是每個平台、每個功能都支援，選型時要確認。'],
      },
      {
        h: '收斂與維護',
        list: ['線斷了：直連的 eBGP 鄰居立刻斷，受影響的前綴從 ECMP 的清單裡拿掉，其餘的路不變。', '要維護一台 Spine：先讓它送出比較差的路（加長 AS path，或帶上 graceful shutdown 的 community 65535:0，對面把 local-preference 降到 0），等流量走光再動手。', '彙總要小心：Leaf 彙總之後，底下某一條線斷了別人不知道，流量照樣送過來被丟掉。underlay 通常只送 Loopback 與伺服器的網段，不做彙總。'],
        note: '面試與設計題最常問的三件事：AS 怎麼編、為什麼要 multipath-relax、Spine 共用 AS 是為了什麼。',
      },
    ],
  },
  {
    id: 'ecmp-hash', t: 'ECMP 與雜湊', en: 'ECMP Hashing', cat: 'dc',
    keys: ['雜湊極化', 'polarization', '大象流', 'elephant flow', 'flowlet', '封包層級的分散'], tags: ['ECMP', '雜湊', '大象流', 'flowlet', '負載平衡', 'DLB'],
    sum: 'ECMP 不是把「流量」平均分，而是把「連線」平均分：同一條連線的封包算出同一個雜湊值、永遠走同一條路。連線很多、每條都不大時很均勻；只有幾條很大的連線時，撞在一起就塞車。',
    body: [
      '交換器拿封包的五個欄位（來源與目的位址、協定、來源與目的埠）算雜湊，除以路徑的數量取餘數，決定走哪一條。這樣同一條連線的封包不會亂序，TCP 才不會誤以為掉了封包。',
      '問題出在「流的大小差很多」。一萬條網頁連線分到四條線上，每條大約兩千五百條，很均勻；八條各 50G 的 RDMA 流分到四條 100G 的線上，只要有三條被分到同一條線就超過了，其他線卻是空的。',
    ],
    fig: { type: 'table', head: ['做法', '怎麼分', '代價'], rows: [['靜態雜湊（預設）', '五元組算一次，永遠走同一條', '大象流會撞在一起'], ['flowlet / 動態負載平衡', '同一條流只要中間停頓夠久，下一段可以換一條比較空的路', '要交換器支援，停頓太短就換不了'], ['封包層級的分散 (spraying)', '每個封包各走各的', '會亂序：兩端要能處理（新的傳輸層才行）'], ['加權 ECMP', '頻寬不一樣的路照比例分', '設定與維護比較複雜']] },
    pit: ['每一層都用同一個雜湊函數：第一層已經把某些流分到「第一條」，下一層算出來的還是「第一條」，一半的路永遠沒有流量（雜湊極化）。每一層的種子要不一樣。', '雜湊只看第三層：兩台主機之間不管開幾條連線都走同一條路。要把第四層的埠算進去。', '以為加線就能解決大象流：線變多，撞在一起的機率下降，但只要流的數量不比線多很多，還是會撞。'],
    cmd: [
      { v: 'Cisco NX-OS', c: ['ip load-sharing address source-destination port source-destination', 'show ip load-sharing', 'show routing hash 10.1.1.10 10.2.1.20 49152 4791', 'hardware profile dlb', ' dlb-interface Eth1/49,Eth1/50,Eth1/51,Eth1/52', ' mode flowlet', 'show hardware profile dlb'] },
      { v: 'Linux（RoCE 的節點）', c: ['rdma res show qp', 'export NCCL_IB_QPS_PER_CONNECTION=4'] },
    ],
    see: ['clos-fabric', 'dc-bgp', 'rdma-roce', 'rail-design', 'etherchannel'],
    deep: [
      {
        h: '熵：雜湊分得開的前提',
        p: ['雜湊要分得均勻，輸入就要夠「不一樣」。RoCEv2 的目的埠固定是 4791、協定固定是 UDP，如果來源埠也固定，兩台主機之間的所有流量雜湊值都一樣。所以 RoCE 的網路卡會照連線（queue pair）產生不同的 UDP 來源埠，交換器的雜湊也一定要把第四層算進去。'],
        list: ['VXLAN 也是同樣的做法：外層的 UDP 來源埠是內層封包雜湊出來的，underlay 才分得開。', '就算熵夠了，流只有十幾條時，分布還是會很不均勻 —— 這是機率問題，不是設定問題。'],
      },
      {
        h: 'AI 訓練為什麼特別怕',
        list: ['流很少、很大、很久：一次訓練可能只有幾十條流，每條都想吃滿 400G。', '同時起落：每一步結束時所有 GPU 一起交換資料，沒有錯開。', '看的是最慢的那一條：一條流被擠到，整個訓練步驟都要等它。', '所以 AI 的後端網路用三種方式處理：rail 的接法讓大部分流量根本不經過 Spine；交換器用動態負載平衡看每條路的即時負載；新的傳輸層（Ultra Ethernet）乾脆允許封包分散走。'],
      },
      {
        h: '怎麼查',
        list: ['每一條上行的使用率差很多（一條 90%、一條 5%）：先懷疑雜湊。', '交換器通常有指令可以問「這條流會走哪一條」（NX-OS：show routing hash <來源> <目的> <來源埠> <目的埠>），用它確認，不要猜。', 'RoCE 的來源埠是照兩端的 QP 編號算出來的：節點上 rdma res show qp 看有幾個 QP。一條連線只有一個 QP 就只有一個來源埠；NCCL_IB_QPS_PER_CONNECTION 可以讓每條連線多開幾個。', 'NX-OS 的動態負載平衡是 hardware profile dlb（特定機型，改了要重新開機）：flowlet 模式照負載挑路，per-packet 模式會讓封包亂序。', '同一台設備的 port-channel 與 ECMP 是兩次雜湊：兩邊都要看。'],
        note: 'ECMP 分的是「流的數量」不是「位元數」。這一句話可以解釋機房裡大部分「明明有四條線，為什麼只有一條在塞」的問題。',
      },
    ],
  },
  {
    id: 'evpn', t: 'EVPN 控制層', en: 'Ethernet VPN control plane', cat: 'dc',
    keys: ['BGP EVPN', 'anycast gateway', 'ARP suppression', 'symmetric IRB', 'L3VNI', 'ESI', 'ethernet-segment', 'DF', 'multi-site', 'Border Gateway'], tags: ['EVPN', 'VXLAN', 'anycast gateway', 'VNI', 'VTEP', 'route-target', 'ESI', 'multi-site', 'Border Gateway'],
    sum: 'VXLAN 負責把第二層的訊框包起來送過第三層的網路；EVPN 是它的控制層，用 BGP 告訴每一台 VTEP「哪個 MAC、哪個 IP 在誰後面」。不必再靠泛洪學習，閘道也可以每一台 Leaf 都有。',
    body: [
      '只有 VXLAN、沒有控制層時，VTEP 只能把不認識的目的地送給所有的對端（flood and learn），和一台很大的交換器一樣會有廣播的問題。EVPN 讓 Leaf 一學到主機的 MAC 與 IP 就用 BGP 通告出去，其他的 Leaf 直接知道要封裝給誰。',
      '每個網段對應一個 VNI（第二層的 L2VNI）。跨網段的路由則是每個租戶（VRF）另外一個 L3VNI：封包在進來的 Leaf 就查好路由，用 L3VNI 送到對面的 Leaf，再送進目的的網段。',
      '雙歸的另一種做法是 ESI 多重歸屬：兩台（最多四台）Leaf 的同一個 Port-channel 設一樣的 ethernet-segment 與 system-mac，下面的設備把它們當成同一個 LACP 對端。它們不需要 peer-link，用 Type-4 互相知道在同一個 ES 上、選出 DF 負責送廣播進 ES，用 Type-1 讓遠端知道這個 ES 從每一台都到得了（aliasing），一台壞了就整批撤回（mass withdrawal）。',
    ],
    fig: { type: 'table', head: ['路由類型', '內容', '用途'], rows: [['Type 2', 'MAC（可以帶 IP）', '主機在哪一台 VTEP 後面；ARP suppression 靠它'], ['Type 3', '這台 VTEP 參加了哪個 VNI', '廣播、不明單點、多播 (BUM) 要送給哪些 VTEP'], ['Type 5', 'IP 前綴', '外部的路由、彙總、沒有主機路由的網段'], ['Type 1 / 4', '乙太網段 (ESI) 的資訊', '一台伺服器接兩台 Leaf 的多重歸屬']] },
    pit: ['MTU：VXLAN 多了 50 bytes 的外層標頭，underlay 的 MTU 至少要 1550（通常直接開 9216）。少了它，大封包會靜靜地被丟掉。', 'L2VNI 通了、跨網段不通：L3VNI、VRF 的 route-target 或 anycast gateway 的 MAC 沒有每一台都一樣。', '閘道的 Vlan 介面放錯 VRF（vrf member）：整個網段進了別的租戶的路由表。', '共用服務的 VRF 只匯入了一個方向：封包到得了、回不來。', '兩台 Leaf 的 VLAN 對到不同的 VNI：各自看起來都正常，就是不通。', '只在一台 Leaf 上設閘道：其他機櫃的流量都要繞到那一台（這正是 anycast gateway 要解決的）。',
      'BGP 的鄰居是 Established、收到的路由卻是 0：route-target 對不上。auto 是「自己的 AS:VNI」，每台 Leaf 一個 AS 時各說各話，要手動指定同一個值。',
      '鄰居底下少了 send-community extended：route-target 是 extended community，沒送出去，收到的人不知道要匯入哪裡。',
      'Spine 轉送 EVPN 的路由時把下一站改成自己（eBGP 的預設）：VXLAN 的封包被送到不是 VTEP 的 Spine。要用 route-map 設 set ip next-hop unchanged；Spine 自己沒有 VNI，還要 retain route-target all 才會把路由留著。',
      '有一台 Leaf 忘了 fabric forwarding mode anycast-gateway：它是一般的介面，會搶著回答別的機櫃的 ARP，變成真的位址衝突。'],
    cmd: [
      { v: 'Cisco NX-OS（Leaf）', c: ['nv overlay evpn', 'interface nve1', ' host-reachability protocol bgp', ' member vni 10010', '  ingress-replication protocol bgp', 'router bgp 65101', ' neighbor 10.255.0.1', '  remote-as 65000', '  update-source loopback0', '  ebgp-multihop 3', '  address-family l2vpn evpn', '   send-community extended', 'evpn', ' vni 10010 l2', '  rd auto', '  route-target both 65000:10010'] },
      { v: 'Cisco NX-OS（Spine）', c: ['nv overlay evpn', 'route-map NH-UNCHANGED permit 10', ' set ip next-hop unchanged', 'router bgp 65000', ' address-family l2vpn evpn', '  retain route-target all', ' neighbor 10.255.1.1', '  remote-as 65101', '  update-source loopback0', '  ebgp-multihop 3', '  address-family l2vpn evpn', '   send-community extended', '   route-map NH-UNCHANGED out'] },
      { v: 'Cisco NX-OS（anycast gateway，每台 Leaf 都一樣）', c: ['fabric forwarding anycast-gateway-mac 0000.2222.3333', 'interface Vlan10', ' no shutdown', ' ip address 10.10.0.1/24', ' fabric forwarding mode anycast-gateway'] },
      { v: 'Cisco NX-OS（租戶的 VRF 與 L3VNI）', c: ['vlan 2501', ' vn-segment 50001', 'vrf context TENANT-A', ' vni 50001', ' rd auto', ' address-family ipv4 unicast', '  route-target both 65000:50001 evpn', '  route-target import 65000:50999 evpn', 'interface Vlan2501', ' no shutdown', ' vrf member TENANT-A', ' ip forward', 'interface nve1', ' member vni 50001 associate-vrf', 'router bgp 65101', ' vrf TENANT-A', '  address-family ipv4 unicast', '   redistribute direct route-map ALL-DIRECT'] },
      { v: 'Cisco NX-OS（查看）', c: ['show bgp l2vpn evpn summary', 'show bgp l2vpn evpn', 'show nve peers', 'show nve vni', 'show nve vrf', 'show ip route vrf TENANT-A', 'show l2route evpn mac all', 'show l2route evpn mac-ip all', 'show ip arp suppression-cache detail'] },
    ],
    see: ['vxlan', 'dc-bgp', 'vpc', 'vrf', 'mtu'],
    deep: [
      {
        h: '多租戶與共用的服務',
        p: ['每個租戶一個 VRF、每個 VRF 一個 L3VNI 與自己的 route-target。VRF 只匯入自己的 route-target，別的租戶的網段就不在它的路由表裡：封包在第一台 Leaf 就沒有路，不需要任何 ACL。'],
        list: ['共用的服務（儲存、DNS、授權伺服器）放在另一個 VRF：租戶匯入它的 route-target，它匯入每個租戶的。兩個方向都要有。', '匯入的路由不會再帶著自己的 route-target 發布出去，所以共用的 VRF 不會把租戶 A 的路由轉給租戶 B。', '封裝用的 VNI 是發布那條路由的 VRF 的 L3VNI：租戶往共用服務用共用 VRF 的 VNI，回程用租戶的。兩邊的 VNI 不一樣叫 downstream VNI，route-target 要手動指定。', '主機屬於哪個租戶，看的是它的閘道介面在哪個 VRF（vrf member）。'],
      },
      {
        h: 'anycast gateway 與 symmetric IRB',
        p: ['每一台 Leaf 的同一個 SVI 都設同一個 IP 與同一個虛擬 MAC。主機的預設閘道永遠是「直接接著的那一台 Leaf」，虛擬機搬到另一個機櫃，ARP 快取都不用更新。'],
        list: ['asymmetric IRB：進來的 Leaf 路由完，直接用目的網段的 L2VNI 送出去。每一台 Leaf 都要有所有的網段。', 'symmetric IRB：進來的 Leaf 路由到 L3VNI，對面的 Leaf 再路由一次送進目的網段。Leaf 只需要有自己底下的網段，規模大的時候用這個。', 'ARP suppression：Leaf 已經從 Type 2 知道答案，主機的 ARP 請求直接由本地的 Leaf 代答，不必泛洪到整個 VNI。'],
      },
      {
        h: '一台伺服器接兩台 Leaf',
        table: { head: ['', 'MLAG / vPC', 'EVPN 多重歸屬 (ESI)'], rows: [['兩台 Leaf 之間', '要 peer-link 與狀態同步', '不用專線，靠 BGP 的 Type 1 / Type 4'], ['廠牌', '兩台要同一家、同一系列', '標準，可以不同廠牌'], ['超過兩台', '不行', '可以'], ['成熟度', '很成熟，除錯工具多', '各家支援的程度不一樣']] },
      },
      {
        h: '好幾個機房：multi-site',
        p: ['把每個機房的 Leaf 都接成一個大 fabric，任何一個廣播、任何一次路由震盪都會傳遍每一個機房。multi-site 讓每個站點各自是一個 fabric，站點之間只由 Border Gateway (BGW) 相連：BGW 把 EVPN 路由轉給其他站點、或從其他站點轉進來的時候，下一站一律換成自己的 VIP，所以 Leaf 只要到得了自己的 BGW；廣播跨站點時也只複製一份給對面的 BGW。'],
        list: ['evpn multisite border-gateway <站點編號>；interface nve1 → multisite border-gateway interface loopback100（VIP，同一個站點的 BGW 共用）。', '往自己 fabric 的介面 evpn multisite fabric-tracking、往 DCI 的 evpn multisite dci-tracking：BGW 靠它們判斷自己有沒有被隔離。', '往其他站點 BGW 的鄰居 peer-type fabric-external；要延伸的 VNI 在 member vni 底下 multisite ingress-replication。', 'show nve interface nve1 detail（Multisite bgw-if 的狀態與原因）、show nve multisite dci-links / fabric-links、show nve vni 的 MS-IR。'],
      },
      {
        h: '驗證的順序',
        list: ['underlay：每一台 VTEP 的 Loopback 互相 ping 得到，MTU 夠大。', 'BGP 的 l2vpn evpn 鄰居是 Established，收得到 Type 2 與 Type 3。', 'show nve peers / show nve vni：對端與 VNI 都是 Up。', '主機的 MAC 出現在遠端 Leaf 的 MAC 表裡，下一站是對方的 VTEP。', '跨網段：VRF 的路由表裡有對方的主機路由或前綴，下一站一樣是 VTEP。同一個網段拉到好幾台 Leaf 時，主機所在的那台會另外發布 /32（Type-2 的 MAC-IP 帶著 L3VNI），別台直接送到它，不必先到另一台再橋接。'],
        note: '由下往上查：underlay 的可達性與 MTU → BGP EVPN 的鄰居與路由 → VNI 與 VLAN 的對應 → 主機。大部分的問題在前兩步就找得到。',
      },
    ],
  },
  {
    id: 'ai-fabric', t: 'AI 叢集的四張網路', en: 'AI Cluster Networks', cat: 'dc',
    keys: ['AI 叢集', 'GPU 叢集', '後端網路', '前端網路', 'JCT', '工作完成時間'], tags: ['AI', 'GPU', '後端網路', '前端網路', '訓練', '推論'],
    sum: '一台 GPU 伺服器同時接在四張網路上：前端（使用者、排程、一般服務）、後端（GPU 之間交換資料）、儲存、帶外管理。四張的流量型態完全不同，所以分開設計、分開接線。',
    body: [
      '後端網路是 AI 資料中心和一般機房最不一樣的地方：它只跑 GPU 之間的 RDMA 流量，要求不掉封包、延遲穩定、超額訂閱比 1:1，速率是 400G 甚至 800G。每一張 GPU 通常配一張專用的網路卡。',
      '前端網路和一般的資料中心一樣（Spine-Leaf、EVPN、25G 到 100G），負責把工作送進來、把結果送出去。儲存可以自己一張網路，也可以和前端共用；帶外管理接每台設備的 BMC 與管理埠，1G 就夠。',
    ],
    fig: { type: 'table', head: ['網路', '流量', '設計重點', '常見的速率'], rows: [['後端 (back-end)', 'GPU ↔ GPU 的 RDMA', '無損、1:1、路徑越短越好', '400G / 800G'], ['前端 (front-end)', '使用者、排程、推論的請求', '多租戶、安全、對外的連線', '25G – 100G'], ['儲存', '讀資料集、寫 checkpoint', '吞吐量、MTU 9000', '100G – 200G'], ['帶外管理', 'BMC、交換器的管理埠', '獨立於其他三張，出事時還連得到', '1G']] },
    pit: ['把後端的流量放到前端的網路上：RDMA 遇到超額訂閱與一般流量的競爭，訓練的時間變成好幾倍。', '後端的網路卡接錯交換器：位址設得上、ping 得通，但流量繞遠路，效能掉一截卻找不到原因。', '沒有帶外管理：後端網路設定錯了，連進去修的路也跟著斷。', '用一般機房的經驗估頻寬：GPU 伺服器的後端頻寬（8×400G）比它的前端大一個數量級。'],
    see: ['rdma-roce', 'rail-design', 'clos-fabric', 'storage-fabric', 'oob', 'dc-power-cooling'],
    deep: [
      {
        h: '訓練的流量長什麼樣子',
        list: ['同步：每一個訓練步驟結束，所有 GPU 同時把梯度或參數送給其他 GPU。流量是一陣一陣的，每一陣都想把線吃滿。', '流很少、很大：不是幾萬條小連線，而是幾十到幾百條長時間的大流量。', '東西向：幾乎全部是叢集內部 GPU 對 GPU，不出機房。', '看最慢的：一個步驟要等所有 GPU 都收到資料才算完。九成九的流很快沒有用，最慢的那一條決定工作完成時間 (JCT)。'],
        p: ['所以 AI 後端網路的指標不是平均延遲或平均使用率，而是尾端延遲與有沒有掉封包。'],
      },
      {
        h: '訓練與推論',
        table: { head: ['', '訓練', '推論'], rows: [['流量方向', 'GPU ↔ GPU（後端）', '使用者 ↔ 服務（前端）'], ['型態', '少數的大流量，同步起落', '很多的小請求，比較像網頁服務'], ['在意的事', '工作完成時間、不掉封包', '每個請求的回應時間、可用性'], ['規模', '幾百到幾萬張 GPU 當成一台機器用', '可以分散在很多小叢集']] },
      },
      {
        h: '規劃時要回答的問題',
        list: ['幾張 GPU、每台伺服器幾張、每張 GPU 的網路卡多快：這決定後端要幾個埠。', '後端用乙太網路 (RoCEv2) 還是 InfiniBand。', '儲存要多少吞吐量：資料集多大、checkpoint 多久寫一次、要在幾分鐘內寫完。', '每櫃多少千瓦、用氣冷還是水冷：這常常比網路更早變成瓶頸。'],
        note: '先畫四張網路各自的拓撲，再把一台伺服器的每一個埠對到其中一張。這張對照表是之後所有接線與排錯的依據。',
      },
    ],
  },
  {
    id: 'rdma-roce', t: 'RDMA 與 RoCEv2', en: 'RDMA over Converged Ethernet', cat: 'dc',
    keys: ['RDMA', 'RoCE', 'RoCEv2', 'UDP 4791', 'go-back-N', 'queue pair'], tags: ['RDMA', 'RoCEv2', '無損', 'GPU', '後端網路'],
    sum: 'RDMA 讓一台機器的應用程式直接讀寫另一台機器的記憶體，不經過作業系統的核心、不複製資料。RoCEv2 把它放在 UDP（埠 4791）裡，可以走一般的第三層乙太網路 —— 但它預期網路不會掉封包。',
    body: [
      '一般的 TCP 連線，資料要在應用程式、核心、網路卡之間複製好幾次，每個封包都要 CPU 處理。400G 的速率下 CPU 根本來不及。RDMA 把傳輸的工作交給網路卡，延遲降到幾微秒，CPU 幾乎不用參與。',
      'RoCEv2 的傳輸層很簡單：掉了一個封包，傳統的做法是從那個封包開始全部重傳 (go-back-N)。掉封包率只要千分之一，有效的吞吐量就會掉一大截。所以要用 PFC 與 ECN 把網路做成「幾乎不掉封包」。',
    ],
    fig: { type: 'table', head: ['', 'TCP', 'RoCEv2'], rows: [['誰處理', '作業系統的核心', '網路卡'], ['資料複製', '好幾次', '零複製'], ['延遲', '幾十到幾百微秒', '個位數微秒'], ['掉封包時', '只重傳掉的（SACK）', '傳統上從掉的那個開始全部重傳'], ['對網路的要求', '盡力而為就可以', '無損（PFC、ECN）']] },
    pit: ['RoCE 的流量沒有分到無損的佇列：和一般流量一起排隊、一起被丟。交換器要信任 DSCP，並把 RoCE 的 DSCP 對到開了 PFC 的那個優先權。', '兩端的 MTU 不一樣，或路上有一段比較小：RDMA 不會像 TCP 那樣協商，連線建得起來，大的訊息卻傳不過去。', '只測 ping 與 iperf：兩個都不是 RDMA。要用 RDMA 的工具（例如 ib_write_bw）測，並看網路卡的重傳計數器。'],
    cmd: [{ v: 'Linux（Mellanox / NVIDIA 網路卡）', c: ['rdma link show', 'ibv_devinfo', 'mlnx_qos -i eth2', 'mlnx_qos -i eth2 --trust dscp --pfc 0,0,0,1,0,0,0,0', 'ib_write_bw -d mlx5_0 --report_gbits 10.10.1.20', 'ethtool -S eth2 | grep -E "pause|discard|out_of_sequence"'] }],
    see: ['pfc', 'ecn-dcqcn', 'ai-fabric', 'ecmp-hash', 'infiniband', 'mtu'],
    deep: [
      {
        h: '封包長什麼樣子',
        list: ['外面是一般的乙太網路 + IP + UDP，目的埠 4791，來源埠由網路卡照連線產生（給 ECMP 的雜湊用）。', '裡面是 InfiniBand 的傳輸層標頭（BTH）：目的 queue pair、封包序號、操作碼。', 'DSCP 通常用 26（對應優先權 3）；擁塞通知封包 (CNP) 用 48（對應優先權 6），而且放在嚴格優先的佇列。這些數字是慣例，重點是整張網路要一致。', 'RoCEv1 沒有 IP 標頭，只能在同一個第二層網段裡用，現在幾乎都用 v2。'],
      },
      {
        h: '為什麼掉一個封包這麼嚴重',
        p: ['接收端發現序號跳號，就回 NAK 要求從那個序號重傳，之後已經收到的封包全部丟掉。一個封包的遺失，在高速下等於浪費了整個視窗的資料；更糟的是重傳又塞進已經擁塞的網路。'],
        list: ['比較新的網路卡支援選擇性重傳（只重傳掉的），耐受度好很多，但兩端都要支援。', '就算有選擇性重傳，AI 訓練在意的是尾端延遲：一次逾時就是幾毫秒，足以拖慢整個步驟。', 'Ultra Ethernet 的傳輸層從一開始就假設封包會亂序、會掉，目標是不再依賴 PFC。'],
      },
      {
        h: '驗證',
        list: ['網路卡：RoCE 的模式是 v2、信任 DSCP、PFC 開在正確的優先權。', '交換器：RoCE 的佇列沒有丟棄計數，PFC 的 pause 有在動但不是一直在送，ECN 有標記。', '主機的計數器：out_of_sequence、packet_seq_err、重傳逾時應該是零或接近零。'],
        note: '排查 RoCE 效能的第一步永遠是看計數器：有沒有丟棄、有沒有 pause、有沒有 ECN 標記。三個都沒有卻還是慢，問題多半在主機或雜湊，不在無損的設定。',
      },
    ],
  },
  {
    id: 'pfc', t: 'PFC（優先權流量控制）', en: 'Priority Flow Control (802.1Qbb)', cat: 'dc',
    keys: ['PFC', '802.1Qbb', 'pause frame', 'headroom', 'PFC storm', 'PFC watchdog', '無損乙太網路'], tags: ['PFC', '無損', 'pause', 'headroom', 'watchdog'],
    sum: '接收端的緩衝區快滿時，送一個 pause 訊框請上游「這個優先權先停一下」。乙太網路原本的 pause 是整條線一起停，PFC 可以只停八個優先權裡的某一個 —— RoCE 用的那一個不丟封包，其他的照常。',
    body: [
      'PFC 是一跳一跳的：交換器的某個入口佇列超過門檻 (XOFF)，就對那個埠的上游送 pause；降到另一個門檻 (XON) 以下再放行。上游因此開始堆積，必要時再往它的上游送 pause。壓力就這樣一路傳回送端。',
      'pause 送出去到對方真的停下來之間，線上還有封包在飛，對方手上正在送的那一個也要送完。這些都要有地方放，這塊預留的緩衝區叫 headroom，線越長、速率越高、MTU 越大，就要留越多。',
    ],
    fig: { type: 'table', head: ['問題', '怎麼發生', '怎麼處理'], rows: [['隊頭阻塞', '一個埠被暫停，要去別處的封包也排在後面出不去', '靠 ECN 讓送端先降速，PFC 盡量不要被觸發'], ['擁塞擴散', 'pause 一路往上游傳，沒有擁塞的流量也被拖慢', '同上；拓撲越淺越好'], ['PFC storm', '壞掉的網路卡一直送 pause，整條路被卡死', 'PFC watchdog：某個佇列被暫停太久就丟掉封包並忽略 pause'], ['死結', '緩衝區互相等待形成一個圈（常見於故障時的繞路）', '避免繞路（Clos 裡往上走了就不再往上）、watchdog']] },
    pit: ['PFC 整個埠全開：一般流量也變成「不丟」，一擁塞就把整張網路暫停。只開 RoCE 用的那個優先權。', '兩端不一致：一端開了 PFC、另一端沒開，或兩邊認定的優先權不一樣，pause 送了沒人理。', '第三層的網路沒有 VLAN 標籤裡的優先權：要用 DSCP 對應到優先權（信任 DSCP），不然交換器不知道這個封包屬於哪一個佇列。', 'headroom 留太少：pause 送出去了還是溢出，一樣掉封包；留太多：能開的無損佇列變少。'],
    cmd: [{ v: 'Cisco NX-OS', c: ['policy-map type network-qos RoCE-NQ', ' class type network-qos c-8q-nq3', '  pause pfc-cos 3', '  mtu 9216', 'system qos', ' service-policy type network-qos RoCE-NQ', 'interface Ethernet1/1', ' priority-flow-control mode on', ' priority-flow-control watch-dog-interval on', 'show interface priority-flow-control', 'show queuing interface ethernet 1/1'] }],
    see: ['ecn-dcqcn', 'rdma-roce', 'qos', 'ai-fabric'],
    deep: [
      {
        h: 'headroom 是怎麼算的',
        p: ['從決定送 pause 到上游真的停下來，還會進來的資料 ≈ 線上來回的傳播延遲 × 速率 ＋ 雙方各一個最大的封包 ＋ 對方反應的時間 × 速率。'],
        list: ['100 公尺的光纖，單程約 0.5 微秒；400G 下來回 1 微秒就是 50 KB。', '再加上兩個 9216 bytes 的封包與介面的處理延遲，一個埠的一個優先權大約要留一百多 KB。', '所以無損的優先權通常只開一個：每多開一個，每個埠都要多留一份 headroom。'],
      },
      {
        h: 'PFC 應該很少被觸發',
        p: ['設計正確的網路裡，ECN 的門檻比 PFC 的低：佇列一開始長，交換器先標記 ECN，送端收到通知就降速，佇列在碰到 PFC 的門檻之前就消下去了。PFC 是最後一道保險，不是日常的流量控制。'],
        list: ['pause 計數器持續快速增加：ECN 沒有生效（沒標記、送端沒反應）、門檻設反了，或這一段真的頻寬不夠。', '只有某一台伺服器的埠一直在送 pause：先懷疑那台的網路卡或主機（收不動），再開 watchdog 保護其他人。'],
      },
      {
        h: '驗證',
        list: ['每一段線的兩端：PFC 的模式、無損的優先權、DSCP 的對應都一樣。', 'show interface priority-flow-control：RxPPP / TxPPP 有數字但增加得不快。', 'RoCE 的佇列沒有丟棄；watchdog 沒有被觸發。'],
        note: '口訣：ECN 先、PFC 墊底、watchdog 保命。三個要一起設計，只開 PFC 的網路平常看起來沒事，一出事就是整片。',
      },
    ],
  },
  {
    id: 'ecn-dcqcn', t: 'ECN 與 DCQCN', en: 'Explicit Congestion Notification & DCQCN', cat: 'dc',
    keys: ['DCQCN', 'CNP', '擁塞通知', 'WRED ECN', 'Kmin', 'Kmax'], tags: ['ECN', 'DCQCN', 'CNP', '擁塞控制', 'RoCE'],
    sum: '交換器的佇列開始變長時，不丟封包，而是在封包的 IP 標頭上做個記號（ECN）。接收端看到記號，回一個擁塞通知 (CNP) 給送端，送端就降速。DCQCN 是 RoCEv2 用的這一整套機制。',
    body: [
      'IP 標頭裡有兩個 bit 給 ECN：送端標示「我支援」，路上的交換器在佇列超過門檻時把它改成「遇到擁塞了」(CE)。封包照常送到，只是帶著這個記號。',
      '標記的機率由兩個門檻決定：佇列長度低於 Kmin 不標，高於 Kmax 全部標，中間照比例。RoCE 的接收端收到帶記號的封包就回 CNP，送端每收到一個 CNP 就降一次速率，沒再收到就慢慢加回來。',
    ],
    fig: { type: 'table', head: ['佇列長度', '交換器的動作'], rows: [['低於 Kmin', '照常轉送'], ['Kmin – Kmax', '照比例把封包標成 CE'], ['高於 Kmax', '全部標成 CE'], ['碰到 PFC 的門檻', '對上游送 pause（最後手段）'], ['緩衝區真的滿了', '丟封包（無損的佇列不應該走到這一步）']] },
    pit: ['ECN 的門檻比 PFC 的高：還沒標記就先暫停，送端永遠不知道要降速。ECN 一定要先觸發。', 'CNP 被當成一般流量排隊：通知晚到，降速就來不及。CNP 要有自己的高優先權。', '只在 Leaf 上開：擁塞發生在 Spine 的時候沒有人標記。每一台交換器的 RoCE 佇列都要開。', '門檻設得太低：一點點突發就標記，速率一直被壓著，線永遠用不滿。'],
    cmd: [{ v: 'Cisco NX-OS', c: ['policy-map type queuing RoCE-Q', ' class type queuing c-out-8q-q3', '  bandwidth remaining percent 60', '  random-detect minimum-threshold 150 kbytes maximum-threshold 3000 kbytes drop-probability 7 weight 0 ecn', 'show queuing interface ethernet 1/1', 'show policy-map interface ethernet 1/1 type queuing'] }],
    see: ['pfc', 'rdma-roce', 'qos', 'dc-telemetry'],
    deep: [
      {
        h: 'DCQCN 的三個角色',
        list: ['擁塞點 (CP)：交換器。照 Kmin / Kmax 把封包標成 CE。', '通知點 (NP)：接收端的網路卡。看到 CE，對那條流的送端回 CNP（同一條流在一小段時間內最多回一個）。', '反應點 (RP)：送端的網路卡。收到 CNP 就把速率乘上一個小於一的係數；一段時間沒有收到，先快速回到原本的一半差距，再一點一點加，最後大步加。'],
        p: ['整個迴路的反應時間是幾十到幾百微秒，比 TCP 的擁塞控制快得多，但還是比不上 PFC 的一跳 —— 所以兩個要搭配。'],
      },
      {
        h: '門檻怎麼抓',
        list: ['Kmin 要高於正常突發時的佇列長度，不然沒有擁塞也在降速。', 'Kmax 與 PFC 的 XOFF 之間要留空間：ECN 生效需要時間，這段時間佇列還會繼續長。', '速率越高，同樣時間進來的資料越多，門檻要跟著放大。廠商的參考設計會給起始值，再看計數器微調。', '比較新的做法（例如依延遲的擁塞控制、交換器端的動態門檻）是讓這些數字不必手調。'],
      },
      {
        h: '怎麼看有沒有生效',
        list: ['交換器：RoCE 的佇列有 ECN 標記的計數，pause 很少，丟棄是零。', '主機：送端收到 CNP 的計數有在動（np_cnp_sent / rp_cnp_handled 這類的計數器）。', '流量圖：擁塞時幾條流的速率一起往下、再一起往上，像鋸齒，而不是有的滿載、有的歸零。'],
        note: '擁塞時最先出現的應該是 ECN 標記。看到的順序如果是「pause 很多、ECN 很少」，就是門檻設反或 ECN 沒有全程打開。',
      },
    ],
  },
  {
    id: 'rail-design', t: 'Rail-optimized 設計', en: 'Rail-Optimized Topology', cat: 'dc',
    keys: ['rail', 'rail-optimized', '後端的接線', 'scalable unit'], tags: ['rail', 'GPU', '後端網路', 'Leaf', '接線'],
    sum: '每台 GPU 伺服器有八張後端的網路卡（每張 GPU 一張）。把所有伺服器的「第 N 張」都接到同一台 Leaf，這一組叫一條 rail。同一條 rail 上的 GPU 彼此只隔一台交換器。',
    body: [
      '訓練框架通常讓「每台伺服器的第 N 張 GPU」互相交換資料。照 rail 接線之後，這些流量在 Leaf 上一跳就到，完全不經過 Spine：延遲最短，也不會遇到 ECMP 把大象流雜湊到同一條線的問題。',
      '跨 rail 的流量（第 1 張 GPU 要找別台的第 5 張）才往上經過 Spine；同一台伺服器裡的 GPU 之間則走主機板上的互連，不出網路。',
    ],
    fig: { type: 'table', head: ['', '照機櫃接（一般的 ToR）', '照 rail 接'], rows: [['一台伺服器的八個埠', '全部接到同一台 Leaf', '各接一台，共八台 Leaf'], ['同編號 GPU 之間', '不同機櫃的要經過 Spine（三跳）', '同一台 Leaf（一跳）'], ['一台 Leaf 故障', '整台伺服器的後端全斷', '每台伺服器少一張 GPU 的網路'], ['線的長度', '短（機櫃內）', '比較長（要拉到別的機櫃）']] },
    pit: ['兩條線插反：第 3 張接到 rail 4、第 4 張接到 rail 3。位址照樣設得上、ping 得通，但同 rail 的流量變成要繞 Spine，效能掉了卻沒有任何告警。上線前要用 LLDP 逐埠核對。', '位址沒有照 rail 規劃：每條 rail 一個網段，從位址就能看出它應該接在哪一台 Leaf。', 'Leaf 的下行與上行不是 1:1：跨 rail 的流量一多就塞。'],
    see: ['ai-fabric', 'clos-fabric', 'ecmp-hash', 'cdp-lldp', 'dc-optics'],
    deep: [
      {
        h: '一個單位怎麼組',
        p: ['以八張 GPU 的伺服器為例：八條 rail 就是八台 Leaf。Leaf 有 64 個 400G 的埠時，32 個往下接 32 台伺服器（每台一個埠），32 個往上接 Spine，剛好 1:1。這 32 台伺服器（256 張 GPU）加八台 Leaf 是一個可以重複的單位，要更大就複製這個單位，共用上面的 Spine。'],
        list: ['Spine 的數量由 Leaf 的上行決定：32 條上行分給 4 台 Spine（每台 8 條）或 8 台（每台 4 條）都可以，後者壞一台的影響比較小。', '規模再大就加一層，變成三層；每多一層，跨單位的流量多兩跳。', '用 800G 的埠拆成 2×400G，可以讓同樣大小的交換器接兩倍的 GPU。'],
      },
      {
        h: '上線前怎麼驗',
        list: ['每台 Leaf 的 show lldp neighbors：下行的每個埠看到的應該都是「同一個編號的網路卡」。', '每台伺服器：第 N 個後端埠的位址落在 rail N 的網段，LLDP 看到的對端是 Leaf N。', '同一條 rail 上兩台伺服器互相 traceroute：中間只有零或一跳（看 Leaf 是第二層還是第三層）。', '用 RDMA 的工具同時壓所有 rail，看每台 Leaf 的每個埠流量是不是差不多。'],
      },
      {
        h: '什麼時候不適用',
        list: ['推論、或每個工作只用少數幾張 GPU 的叢集：流量沒有固定的 rail 模式，一般的 Clos 加上好的負載平衡就夠。', '多租戶把 GPU 切得很碎：同一個工作的 GPU 不一定是同編號。', '交換器支援封包層級的分散或很好的動態負載平衡時，rail 的效益比較小，但仍然能減少經過 Spine 的流量。'],
        note: 'rail 的本質是「讓拓撲配合流量的型態」：先知道誰常常和誰講話，再讓它們離得最近。',
      },
    ],
  },
  {
    id: 'infiniband', t: 'InfiniBand 與乙太網路', en: 'InfiniBand vs Ethernet', cat: 'dc',
    keys: ['InfiniBand', 'subnet manager', 'Ultra Ethernet', 'UEC', 'credit-based'], tags: ['InfiniBand', 'RoCE', 'Ultra Ethernet', '後端網路'],
    sum: 'AI 後端網路的兩個選擇。InfiniBand 天生無損、延遲低，是高效能運算的老牌技術；乙太網路（RoCEv2）靠 PFC 與 ECN 做到接近的效果，好處是多家供應、維運的人好找。Ultra Ethernet 想讓乙太網路不靠 PFC 也做得到。',
    body: [
      'InfiniBand 的流量控制是以 credit 為基礎：接收端先告訴送端「我還有多少空間」，送端沒有 credit 就不送，所以緩衝區不可能溢出。路由由一台集中的 subnet manager 算好、寫進每一台交換器。',
      '乙太網路本來是盡力而為，要另外加上 PFC、ECN、DCQCN 才適合 RDMA，調校的工作比較多。但它和機房其他的網路是同一套技術、同一批工具，設備也有好幾家可以選。',
    ],
    fig: { type: 'table', head: ['', 'InfiniBand', '乙太網路 (RoCEv2)'], rows: [['不掉封包', '鏈路層的 credit，天生如此', '靠 PFC + ECN，要正確設定'], ['路由', 'subnet manager 集中計算', 'BGP 等分散式的協定'], ['位址', 'LID（子網路內）、GID', 'IP'], ['隔離', 'PKey（類似 VLAN）', 'VLAN、VRF、VXLAN'], ['供應商', '幾乎只有一家', '很多家'], ['維運', '另一套工具與技能', '和其他網路一樣']] },
    pit: ['把選擇當成信仰：兩者在正確設計下效能很接近，真正的差別是供應、成本、維運團隊熟不熟。', 'InfiniBand 的 subnet manager 沒有備援：它一停，新的連線與路徑變更都做不了。', '以為乙太網路「插上就會動」：RoCE 的無損設定沒做對，效能會比 InfiniBand 差一大截，而且不會有錯誤訊息。'],
    see: ['rdma-roce', 'pfc', 'ecn-dcqcn', 'ai-fabric', 'ecmp-hash'],
    deep: [
      {
        h: 'InfiniBand 的幾個觀念',
        list: ['subnet manager (SM)：探索拓撲、分配 LID、計算每一台交換器的轉送表。通常跑在交換器或專用的主機上，要有主備。', 'LID：子網路裡的 16 位元位址，交換器只看它轉送；跨子網路才用到 GID（類似 IPv6）。', 'PKey：分割區的金鑰，同一個 PKey 的埠才能互通，用來做多租戶的隔離。', '自適應路由：交換器可以照每條路的即時負載換路，這是它處理大象流的方式。'],
      },
      {
        h: 'Ultra Ethernet 想解決什麼',
        p: ['Ultra Ethernet Consortium 在 2025 年發布了 1.0 版的規格，目標是替 AI 與高效能運算重新設計乙太網路上的傳輸層，而不是繼續替 RoCE 補洞。'],
        list: ['封包可以分散走不同的路：不再受「同一條流走同一條路」的限制，大象流的雜湊問題從根本消失。', '允許亂序到達：接收端直接把資料放到記憶體裡正確的位置。', '擁塞控制內建在傳輸層，目標是不必依賴 PFC。', '相容既有的乙太網路交換器，進階的功能（例如鏈路層的重傳）是選配。'],
      },
      {
        h: '怎麼選',
        list: ['團隊只熟乙太網路、要多家供應、叢集要和既有的機房整合：RoCEv2。', '追求最成熟的大規模訓練參考架構、願意綁一家供應商：InfiniBand。', '新的大型建置很多已經選乙太網路，並保留之後換成 Ultra Ethernet 的空間。'],
        note: '考試或面試問「為什麼 AI 後端不用一般的乙太網路」，答案的核心是：RDMA 需要不掉封包與穩定的延遲，一般的乙太網路是盡力而為。InfiniBand 天生做到，乙太網路要靠 PFC / ECN 或新的傳輸層。',
      },
    ],
  },
  {
    id: 'dc-optics', t: '400G / 800G 的線材與光模組', en: '400G / 800G Cabling & Optics', cat: 'dc',
    keys: ['400G', '800G', 'QSFP-DD', 'OSFP', 'AEC', 'DR4', 'FR4', 'LPO', 'CPO', 'PAM4'], tags: ['400G', '800G', 'QSFP-DD', 'OSFP', 'DAC', 'AOC', 'FEC', 'MPO'],
    sum: '速率到了 400G 以上，「用哪一種線」變成設計的一部分：被動銅纜只剩兩三公尺，再遠就要主動式的銅纜或光纖；一個 400G 的埠可以拆成四個 100G；兩端的 FEC 一定要一樣。',
    body: [
      '400G 是八條各 50G、或四條各 100G 的通道合起來的，每一條用 PAM4 編碼（一個符號帶兩個 bit）。PAM4 對雜訊很敏感，所以一定要開 FEC，銅纜能拉的距離也比 25G 的時代短很多。',
      '兩種主流的外型是 QSFP-DD 與 OSFP：前者和舊的 QSFP 相容，後者比較大、散熱比較好。兩者不能互插，交換器與網路卡要先確認是哪一種。',
    ],
    fig: { type: 'table', head: ['種類', '距離（400G 的量級）', '特性'], rows: [['DAC（被動銅纜）', '約 3 公尺以內', '最便宜、不耗電、延遲最低；又粗又硬'], ['ACC / AEC（主動銅纜）', '約 5 – 7 公尺', '線比較細；AEC 有重定時的晶片，比較貴'], ['AOC（主動光纜）', '幾十公尺', '兩端的模組和光纖做在一起，不能分開換'], ['SR8 / SR4（多模）', '約 100 公尺', '機房內；用 MPO 接頭'], ['DR4（單模，四芯並行）', '500 公尺', '可以拆成 4×100G；MPO 接頭'], ['FR4（單模，一對光纖）', '2 公里', '四個波長合在一對光纖裡；LC 接頭']] },
    pit: ['FEC 不一致：一端 RS-FEC、一端關掉，或種類不同，線路不會起來（或一直有錯誤）。拆成 4×100G 時特別容易發生。', '把 QSFP-DD 的模組硬塞進 OSFP 的埠（或反過來）：外型不一樣，插不進去。', 'DAC 買太長：超過規格的長度，燈可能會亮，但錯誤率很高。', 'MPO 的極性與芯數（MPO-12、MPO-16）、端面的研磨角度（APC / UPC）弄錯：燈不亮。', '沒有算光模組的耗電與散熱：一個 400G 的模組十瓦上下，32 個埠就是三百多瓦。'],
    cmd: [
      { v: 'Cisco NX-OS', c: ['interface breakout module 1 port 1 map 100g-4x', 'interface ethernet 1/1/1', ' fec rs-fec', 'show interface fec', 'show interface status'] },
      { v: 'Linux（節點的網路卡）', c: ['ethtool --show-fec rdma1', 'sudo ethtool --set-fec rdma1 encoding rs', 'ethtool -S rdma1'] },
    ],
    see: ['transceiver', 'cabling', 'crc', 'rail-design', 'dc-power-cooling'],
    deep: [
      {
        h: '拆線 (breakout)',
        list: ['400G-DR4 → 4×100G-DR：一個 400G 的埠接四台 100G 的設備，最常見。', '800G → 2×400G：讓一台 800G 的交換器接兩倍的 400G 網路卡。', '拆開之後是四個獨立的介面，各自有各自的設定、燈號與計數器。', '兩端的速率、FEC、通道的對應都要對得起來；交換器上通常要先下 breakout 的指令。'],
      },
      {
        h: 'FEC 與錯誤率',
        p: ['PAM4 的鏈路原始的錯誤率本來就不低，靠 FEC 修正到幾乎沒有錯誤。所以判斷線的品質不是看「有沒有錯」，而是看修正前的錯誤率 (pre-FEC BER) 離門檻還有多遠。'],
        list: ['50G 以上每通道的 PAM4 鏈路用 RS(544,514)，俗稱 KP4；25G 每通道的 NRZ（100G = 4×25G）用 RS(528,514)，俗稱 KR4。兩種不相容。', '修正後還有錯誤（uncorrectable）：線、接頭或模組有問題，要換。', 'pre-FEC BER 慢慢變差：接頭髒了或模組在老化，可以在出事之前就安排更換。'],
      },
      {
        h: '省電的新做法',
        list: ['LPO（線性可插拔光模組）：拿掉模組裡的數位訊號處理器，靠交換器晶片直接驅動。省電、延遲低，但對主機板的訊號品質要求高。', 'CPO（共同封裝光學）：把光的元件直接做在交換器晶片旁邊，省掉面板到晶片之間那段高速的電路。', '機櫃內盡量用銅纜：不耗電、最便宜，所以 AI 機櫃常把交換器放在中間，讓線都在三公尺以內。'],
        note: '規劃時先畫出每一條線的長度，再決定種類：三公尺以內 DAC、同一排機櫃 AEC 或 AOC、跨排用 DR4 或 FR4。順序反過來（先買線再排機櫃）幾乎一定會有線不夠長。',
      },
    ],
  },
  {
    id: 'dc-power-cooling', t: 'AI 機櫃的電力與散熱', en: 'Power & Cooling for AI Racks', cat: 'dc',
    keys: ['每櫃千瓦', '水冷', 'liquid cooling', 'CDU', 'PUE', '冷板', '斷路器', '三相電', '相位平衡'], tags: ['電力', '散熱', '水冷', 'PDU', 'PUE', 'GPU', 'A / B 饋線', '三相電'],
    sum: '一般的伺服器機櫃是五到十千瓦，GPU 機櫃是三四十千瓦，最新的整櫃式系統超過一百千瓦。電要怎麼送進來、熱要怎麼帶走，常常比網路更早成為瓶頸。',
    body: [
      '一台八張 GPU 的伺服器滿載大約十千瓦，一櫃放四台就是四十千瓦。A、B 兩路電各自都要撐得住全部的負載（一路斷了另一路要能接手），而且斷路器在持續負載下只能用到額定的八成。',
      '三相 PDU 的額定（例如 415 V / 32 A 約 23 kW）是三相平均的時候加起來的：每一相對中性線 240 V（415 ÷ √3），各有自己的 32 A。插座照相位分組，同一路的電源線要平均分到 L1、L2、L3；全部插在同一相的插座上，那一相先超過，斷路器照樣跳 —— 總負載可能才三成。帶電流計的 PDU 可以看每一相、甚至每個插座的電流。',
      '氣冷靠冷空氣吹過散熱片，單櫃到二三十千瓦已經很吃力。再高就要讓液體直接流過貼在晶片上的冷板，把熱帶到機櫃外面的冷卻分配單元 (CDU)，再交給大樓的冷卻水。',
    ],
    fig: { type: 'table', head: ['散熱方式', '大約能處理的密度', '說明'], rows: [['一般氣冷（冷熱通道）', '10 kW / 櫃上下', '傳統機房'], ['氣冷 + 通道封閉、後門熱交換器', '20 – 40 kW', '改造既有機房的常見做法'], ['冷板式水冷 (direct-to-chip)', '40 – 130 kW 以上', 'GPU 與 CPU 用液體，其他元件仍用風扇'], ['浸沒式', '更高', '整台泡在不導電的液體裡，維護方式完全不同']] },
    pit: ['只算額定功率的總和，沒有留斷路器的八成：平常沒事，全部 GPU 一起滿載時跳電。', 'A、B 兩路平常各分一半，就以為各配一半的容量：一路斷電時另一路瞬間變成兩倍，跟著跳。', '兩個電源供應器都接到同一路：看起來有備援，那一路一斷整櫃全黑。', '只規劃了電沒有規劃熱：電送得進來，熱帶不走，設備過熱降頻或關機。'],
    see: ['rack', 'ups', 'ai-fabric', 'dc-optics', 'dr'],
    deep: [
      {
        h: '一櫃要多少電',
        list: ['把每台設備「實際滿載」的耗電加起來（不是電源供應器的額定值，也不是待機的數字），GPU 伺服器滿載與閒置差很多。', '每一路都要能單獨供應這個總和：這是 2N 的意思。', '單相 230 V、32 A 的迴路大約 7 kW，扣掉八成只剩不到 6 kW，一櫃四十千瓦根本不夠 —— 所以高密度機櫃用三相、更高的電壓，或直接用匯流排槽 (busway)。', '交換器與光模組也要算：一台 64 埠 400G 的交換器加上模組可以超過兩千瓦。'],
      },
      {
        h: '水冷帶來的新東西',
        list: ['CDU：把機櫃內的冷卻液和大樓的冷卻水隔開，控制流量、溫度與壓力。它壞了，整排機櫃幾分鐘內就要降載，所以也要備援、也要接上監控。', '歧管與快速接頭：每台伺服器的進出水。漏水偵測變成機櫃的標準配備。', '不是全部都水冷：通常 GPU 與 CPU 走冷板，記憶體、電源、網路卡還是靠風扇，機房仍然需要一部分的空調。', '網路設備的進風方向、線材不要擋住水管與風道，這些都要在排機櫃時一起決定。'],
      },
      {
        h: '網路工程師要知道的',
        list: ['PUE = 整個機房的耗電 ÷ 資訊設備的耗電。越接近 1 越好，水冷可以把它壓得很低。', '機櫃的位置由電與冷卻決定，網路的線長因此被決定：先拿到機櫃配置圖再選線材。', '帶外管理要接上 PDU、CDU、溫度與漏水的感測器：這些告警和網路的告警一樣重要。', '重開機與上電要分批：幾十千瓦的機櫃同時啟動，湧浪電流會讓斷路器跳脫。'],
        note: '設計題裡只要出現「GPU」「每櫃幾十千瓦」，就要主動提到三件事：兩路電各自的容量、散熱的方式、線材的長度。',
      },
    ],
  },
  {
    id: 'dpu-smartnic', t: 'DPU 與 SmartNIC', en: 'Data Processing Unit & SmartNIC', cat: 'dc',
    keys: ['DPU', 'SmartNIC', 'IPU', 'BlueField', '網路卡卸載'], tags: ['DPU', 'SmartNIC', '卸載', '多租戶', '裸機'],
    sum: '在網路卡上放一顆自己的處理器與加速晶片，把原本由伺服器 CPU 做的事（虛擬交換、加密、儲存、防火牆）搬到網路卡上。CPU 全部留給應用程式，而且基礎架構和租戶的工作負載在硬體上就分開了。',
    body: [
      '一般的網路卡只收送封包。SmartNIC 能把某些固定的工作（例如虛擬交換器的轉送表）下放到硬體。DPU 再進一步：卡上有完整的處理器與作業系統，雲端業者的控制軟體跑在卡上，主機的作業系統碰不到。',
      '這對把整台實體機器租出去的服務特別重要：租戶拿到的是裸機，沒有虛擬化層可以放安全政策，於是把政策放在 DPU —— 它在主機的外面，租戶就算拿到主機的最高權限也改不了。',
    ],
    fig: { type: 'table', head: ['', '一般網路卡', 'SmartNIC', 'DPU'], rows: [['封包收送', '有', '有', '有'], ['硬體卸載（虛擬交換、加解密）', '很少', '有', '有'], ['卡上有獨立的處理器與作業系統', '沒有', '通常沒有', '有'], ['主機被入侵時還能維持隔離', '不行', '有限', '可以']] },
    pit: ['當成比較快的網路卡來用：DPU 的價值在隔離與卸載，沒有對應的軟體（虛擬交換、儲存、安全）就只是一張很貴的網路卡。', 'DPU 自己也要管理：它有自己的作業系統、韌體與管理網路，是另一批要維運的設備。', '卸載的規則有上限：超過的流量回到比較慢的路徑，效能會突然掉。'],
    see: ['vswitch', 'ai-fabric', 'zero-trust', 'storage-fabric'],
    deep: [
      {
        h: '卸載了什麼',
        list: ['虛擬交換：VXLAN 的封裝、ACL、流量統計，原本吃掉好幾個 CPU 核心。', '加解密：IPsec、TLS、儲存的加密，在網路卡上做。', '儲存：把遠端的 NVMe-oF 磁碟模擬成本機的 NVMe 裝置，主機不必裝任何驅動。', '遙測：每一條流的統計直接從網路卡送出去，不必經過主機。'],
      },
      {
        h: '在 AI 叢集裡的角色',
        list: ['多租戶的 GPU 雲：每個租戶的網路隔離做在 DPU，租戶拿到整台機器也碰不到別人的流量。', '前端與儲存的網路常用 DPU；後端的 RDMA 網路為了延遲，通常直接用高速的網路卡。', '把 GPU 伺服器昂貴的 CPU 時間留給資料前處理，而不是拿去轉送封包。'],
      },
      {
        h: '維運上的改變',
        list: ['網路的邊界從機櫃頂端的交換器移到伺服器裡面：政策在卡上執行，交換器只負責轉送。', '網路團隊與系統團隊的分工要重新談：卡在伺服器裡，政策卻是網路的。', '韌體升級與故障更換都要把主機停下來，要納入維護的流程。'],
        note: '一句話：DPU 讓「基礎架構」和「工作負載」在同一台伺服器裡變成兩台彼此不信任的電腦。',
      },
    ],
  },
  {
    id: 'dc-telemetry', t: '資料中心的遙測', en: 'Data Center Telemetry', cat: 'dc',
    keys: ['streaming telemetry', 'gNMI', 'microburst', 'INT', 'OpenConfig', '遙測'], tags: ['遙測', 'gNMI', 'microburst', '計數器', '監控'],
    sum: '每五分鐘用 SNMP 問一次，看到的是五分鐘的平均。機房裡的擁塞常常只有幾毫秒（microburst），平均值完全看不出來。streaming telemetry 讓設備自己用很短的間隔、或在數值改變時把資料推出來。',
    body: [
      'SNMP 是「網管去問、設備回答」，問得太密設備的 CPU 受不了，而且每次都要走一遍資料樹。streaming telemetry 反過來：網管訂閱想要的資料，設備照訂閱的間隔（可以到次秒級）或在數值變動時主動送，格式是有結構的（YANG / OpenConfig），傳輸用 gRPC（gNMI）。',
      '對 AI 的後端網路，要看的不是「介面的使用率」而是每個佇列的狀態：有沒有 ECN 標記、PFC 的 pause 送了多少、緩衝區用到多高、有沒有丟棄。',
    ],
    fig: { type: 'table', head: ['', 'SNMP 輪詢', 'streaming telemetry'], rows: [['方向', '網管問、設備答 (pull)', '設備主動送 (push)'], ['間隔', '通常 1 – 5 分鐘', '次秒到數秒，或數值一變就送'], ['資料格式', 'MIB / OID', 'YANG 模型（OpenConfig、原廠）'], ['傳輸', 'UDP 161', 'gRPC（gNMI）'], ['看得到 microburst', '看不到', '配合緩衝區的最高水位可以']] },
    pit: ['只監控介面的進出流量：無損網路的問題出在佇列，介面的使用率正常不代表沒事。', '什麼都訂閱、間隔都設最短：收集端先被資料淹沒。先決定要回答什麼問題，再選要收的資料。', '只看交換器不看主機：RDMA 的重傳、CNP 的計數在網路卡上，兩邊要對在同一條時間軸上看。', '收集器在帶外管理網路，交換器卻照 default 的路由表送：NX-OS 要 use-vrf management，不然連線一直是 Transient Failure。'],
    cmd: [{ v: 'NX-OS（dial-out，gRPC）', c: ['feature telemetry', 'telemetry', '  destination-profile', '    use-vrf management', '  destination-group 1', '    ip address 10.99.0.50 port 57500 protocol gRPC encoding GPB', '  sensor-group 1', '    data-source DME', '    path sys/intf depth unbounded', '  subscription 1', '    dst-grp 1', '    snsr-grp 1 sample-interval 30000', '', 'show telemetry transport', 'show telemetry transport 0 detail', 'show running-config telemetry'] }],
    see: ['snmp', 'netflow', 'ecn-dcqcn', 'pfc', 'restconf', 'ops-scale', 'nexus-dashboard'],
    deep: [
      {
        h: 'AI 後端網路要盯的計數器',
        table: { head: ['計數器', '正常的樣子', '異常代表什麼'], rows: [['無損佇列的丟棄', '零', '無損的設定有洞（headroom 不夠、PFC 沒開）'], ['PFC pause（送 / 收）', '偶爾增加', '持續快速增加：ECN 沒生效或頻寬不夠；單一埠一直送：那台主機有問題'], ['ECN 標記', '擁塞時增加', '完全沒有：ECN 沒開；一直很高：門檻太低或長期擁塞'], ['緩衝區的最高水位', '遠低於上限', '逼近上限：快要掉封包了'], ['FEC 修正前的錯誤率', '穩定、離門檻遠', '逐漸變差：線材或模組在劣化'], ['每條上行的流量', '差不多', '差很多：雜湊不均']] },
      },
      {
        h: '還有哪些工具',
        list: ['INT（帶內遙測）：封包經過每一台交換器時把時間戳記與佇列長度寫進去，終點就知道這個封包在哪一跳等了多久。', '封包鏡像加上丟棄原因：交換器把被丟掉的封包（的前幾個位元組）連同原因送給收集器。', 'sFlow / IPFIX：取樣的流量統計，用來看誰是大象流。', '主機端：網路卡的 RDMA 計數器、每個工作的完成時間。把工作的時間軸和網路的時間軸疊在一起，才知道哪一次變慢是網路造成的。'],
      },
      {
        h: '從資料到行動',
        list: ['基準線：先知道「正常」是多少，才判斷得出異常。', '告警對症狀不對原因：先告訴你「有工作變慢了」，再讓你往下看是哪一段。', '對時：所有設備與主機的時間要準到毫秒以下（PTP），不然跨設備的事件排不出先後。', '保留原始資料一段時間：很多問題是事後才被回報的。'],
        note: '平均值會騙人。機房的問題要看最大值、尾端的分布與「有沒有發生過」，這正是輪詢做不到、遙測做得到的地方。',
      },
    ],
  },
  {
    id: 'ucs', t: 'Cisco UCS 與服務設定檔', en: 'Cisco UCS / Service Profiles', cat: 'dc',
    keys: ['UCS', 'Fabric Interconnect', 'UCS Manager', 'service profile', '服務設定檔', 'SAN 開機', 'stateless computing'], tags: ['UCS', '服務設定檔', 'SAN 開機', '刀鋒伺服器'],
    sum: 'Cisco 的伺服器平台：一對 Fabric Interconnect 管理底下的刀鋒與機架式伺服器。伺服器的身分（MAC、WWPN、VLAN、VSAN、開機順序）寫在服務設定檔裡，不在硬體上，換一片刀鋒把設定檔移過去就好。',
    body: [
      '一個 UCS 網域是一對 Fabric Interconnect（FI-A、FI-B）：機箱裡的刀鋒經過 IOM 接到兩台 FI，機架式伺服器（C 系列）也可以接上來；FI 再往上接資料中心的交換器與 SAN。UCS Manager 跑在 FI 上，伺服器、網路、儲存的設定都在這裡。新一代的 X 系列多半用雲端的 Intersight 管理（Intersight Managed Mode），觀念一樣。',
      '服務設定檔 (service profile) 是一台伺服器的完整身分：vNIC（MAC、fabric、VLAN）、vHBA（WWPN、VSAN）、開機政策（本機、SAN、PXE）、BIOS 與韌體政策。設定檔從範本產生，範本引用 vNIC / vHBA 範本與位址集區。關聯 (associate) 到哪一片刀鋒，那一片就變成那台伺服器 —— 這叫 stateless computing。',
    ],
    fig: { type: 'table', head: ['', '一般的伺服器', 'UCS 的刀鋒'], rows: [['MAC、WWPN', '燒在網卡與 HBA 上', '服務設定檔從集區分配'], ['換一台硬體', '交換器、zoning、igroup 都要改', '把設定檔移過去，什麼都不用改'], ['VLAN', '交換器的埠設定', 'vNIC 範本 + LAN cloud 的 VLAN'], ['開機', '本機的磁碟', '常用 SAN 開機：作業系統在 LUN 上，跟著設定檔走']] },
    steps: { t: 'FI 的 end-host mode', items: ['伺服器的流量釘在某一條上行，上行之間不互相轉送，不跑 STP。', '上行與伺服器埠只帶 LAN cloud 裡有定義的 VLAN：VLAN 先在 UCS Manager 建立，vNIC 範本才選得到。', '實體機的作業系統送出去的封包不加標籤：要用的那個 VLAN 在 vNIC 上設成 native。', 'FC 那一邊 FI 是 NPV：vHBA 經過 FI 的 FC 上行用 FDISC 登入上游的 MDS（要 feature npiv），zoning 與 igroup 寫的是設定檔的 WWPN。'] },
    pit: ['刀鋒壞了之後重新做一個服務設定檔：新的 WWPN 要重做 zoning 與 igroup，作業系統也找不到原本的開機 LUN。應該把原本的設定檔移過去。', 'VLAN 只加在上游交換器的 trunk 上，忘了 UCS Manager 的 LAN cloud 與 vNIC 範本。', 'vNIC 上沒有 native VLAN：實體機的作業系統不加標籤，封包進了 FI 沒有 VLAN 可以放。', '韌體升級的影響：FI 與 IOM 一台一台升級（另一台照常轉送），刀鋒的韌體套件改了要重新開機，排在維護時段。'],
    cmd: [{ v: 'UCS Manager CLI', c: ['scope org /', 'scope service-profile DB-01', 'associate server 1/4', 'commit-buffer', 'show service-profile status', 'connect nxos a', 'show npv flogi-table'] }],
    see: ['intersight', 'ucs-ops', 'fc-san', 'vlan', 'nexus-dashboard'],
  },
  {
    id: 'intersight', t: 'Cisco Intersight 與 Intersight Managed Mode', en: 'Cisco Intersight / IMM', cat: 'dc',
    keys: ['Intersight', 'Intersight Managed Mode', 'IMM', 'Device Connector', 'claim', 'domain profile', 'server profile', 'port policy', 'ENM Source Pin Fail', 'UCS X 系列'], tags: ['Intersight', 'IMM', 'server profile', 'domain profile'],
    sum: 'Cisco 的雲端（SaaS）伺服器管理平台。Fabric Interconnect 初始化成 Intersight Managed Mode 之後，設定不在 FI 上，而是 Intersight 的 policy 組成 profile 再部署；X 系列只能這樣管。',
    body: [
      'FI 的 Device Connector 從 mgmt0 主動用 HTTPS（TCP 443）連到 svc.intersight.com，不需要開任何從外面進來的埠；防火牆要讓 FI 的管理網段出去，DNS 也要解得到。連上之後，在 Intersight 的 Targets 用 Device ID（兩台 FI 的序號用 & 連起來）與 Claim Code（每隔一段時間換一組）把這一對 FI claim 進帳號。',
      '設定都是可以重複使用的 policy：domain profile 由 VLAN policy、兩台 FI 各一個 port policy（每個埠的角色：Server、Ethernet Uplink、FC Uplink，沒設定的是 Unconfigured）等組成；server profile 由 LAN connectivity policy（vNIC：Switch ID、failover、Ethernet Network Group 的 VLAN 與 native）、BIOS、boot order 等 policy 與 MAC pool 組成。profile 部署 (Deploy) 之後才會推到 FI 與伺服器；policy 改了，profile 變成 Inconsistent，要重新 Deploy。',
    ],
    fig: { type: 'table', head: ['', 'UCS Manager（UCSM）', 'Intersight Managed Mode（IMM）'], rows: [['設定在哪裡', 'FI 上的 UCS Manager', '雲端的 Intersight（或 Intersight 的 on-prem 版本）'], ['伺服器的身分', 'service profile（從範本產生）', 'server profile（由 policy 組成）'], ['網路', 'LAN cloud 的 VLAN、vNIC 範本', 'domain profile 的 VLAN policy、LAN connectivity 與 Ethernet Network Group'], ['支援的伺服器', 'B 系列、C 系列', 'X 系列、B 系列（M5 以後）、C 系列'], ['FI 本機的 CLI', '可以設定（scope、commit-buffer）', '只能看（connect nxos、connect local-mgmt）']] },
    steps: { t: '把一套新的 UCS 上線', items: ['FI 初始化時選 Intersight 模式，設好 mgmt0 的位址、閘道與 DNS。', 'Device Console 確認 Device Connector 是 Connected，複製 Device ID 與 Claim Code，到 Intersight 的 Targets claim。', 'domain profile：VLAN policy 放進伺服器要用的 VLAN，port policy 把接伺服器的埠設成 Server、往上游的設成 Ethernet Uplink，指定給這個 UCS domain 再 Deploy。', '伺服器被發現之後，把 server profile Assign 給它、Deploy；看每個 vNIC（FI 上的 Veth）是不是 up。'] },
    pit: ['防火牆只開了管理員的電腦上網：FI 的 Device Connector 連不出去，Claim Code 根本不會出現。', 'port policy 漏了某個埠：沒有 Server 角色的埠不會發現伺服器，只有一邊的 fabric 有，伺服器也只剩一條路。', 'C 系列直接接 FI：VIC 1457 的埠 1、2 是同一組、埠 3、4 是另一組，兩台 FI 要接埠 1 與埠 3；接成埠 1、埠 2 會 Discovery failed。', 'vNIC 的 VLAN 不在 domain profile 的 VLAN policy 裡：上行沒有這個 VLAN，Veth 停在 ENM Source Pin Fail。改了 VLAN policy 之後忘了重新 Deploy domain profile。'],
    cmd: [{ v: 'FI 的 CLI（IMM，唯讀）', c: ['connect nxos', 'show interface brief', 'show pinning server-interfaces', 'show pinning border-interfaces', 'exit', 'connect local-mgmt', 'show cluster state'] }],
    see: ['ucs', 'vlan', 'stateful-fw'],
  },
  {
    id: 'ucs-ops', t: 'UCS 的韌體升級、備份與維護政策', en: 'UCS Firmware, Backup and Maintenance Policies', cat: 'dc',
    keys: ['Auto Install', 'Install Infrastructure Firmware', 'Pending Activities', 'Full state', 'All configuration', 'Password Encryption Key', '維護政策', 'maintenance policy', 'fabric failover', '主機韌體套件', 'host firmware package'], tags: ['備份', 'fabric failover', '維護政策'],
    sum: 'UCS 的日常維運：升級前先做 Full state 與 All configuration 兩種備份；基礎架構韌體用 Auto Install 讓兩台 FI 輪流重開；伺服器的韌體一定要重新開機，什麼時候重開由維護政策決定。',
    body: [
      'UCS Manager 有四種備份：Full state（整個系統的加密快照，災難復原用：新的 FI 在初始設定選 restore）、All configuration（XML，系統加上邏輯的設定，不含本機帳號的密碼，用 Import 匯入到在運作的網域，可以選 Merge 或 Replace）、System configuration（帳號、角色、locale）、Logical configuration（服務設定檔、VLAN、VSAN、集區、政策）。備份用 FTP、TFTP、SCP 或 SFTP 送到外面的伺服器；4.2(3d) 以後要先設定 Password Encryption Key，還原時要輸入同一把。',
      '基礎架構韌體（UCS Manager、IOM、FI）用 Auto Install 的 Install Infrastructure Firmware：UCS Manager 先升級，subordinate FI 自己重新開機，回來之後 primary FI 的重新開機變成 Pending Activities，要有人確認（Reboot Now）。FI 重新開機的期間，那一個 fabric 的 vNIC 沒有路：開了 fabric failover 的 vNIC 改走另一台 FI，作業系統也可以用兩個 fabric 的網卡做 teaming。伺服器的韌體（主機韌體套件）啟用一定要重新開機。',
    ],
    fig: { type: 'table', head: ['維護政策', '需要重新開機的變更', '用在'], rows: [['Immediate（default 的預設值）', '立刻重新開機', '還沒上線的伺服器'], ['User Ack', '放進 Pending Activities，等使用者按 Reboot Now', '要自己挑時間的正式環境'], ['Timer Automatic', '等排程的維護時段', '固定的維護時段'], ['On Next Boot（User Ack 的選項）', '伺服器下一次因為別的原因重開時一起套用', '不急的變更']] },
    steps: { t: '升級的維護時段', items: ['設定 Password Encryption Key，做 Full state 與 All configuration 備份，確認檔案在備份伺服器上。', '確認每個 vNIC 都有另一條路（fabric failover 或作業系統的 teaming），而且上游往兩台 FI 的 trunk 帶一樣的 VLAN。', 'Install Infrastructure Firmware：subordinate FI 自己重開，等它完全回來（show cluster state 是 HA READY）。', '確認 failover 過去的流量在另一台 FI 也通，再到 Pending Activities 按 Reboot Now 重開 primary。', '伺服器的韌體另外排：維護政策 User Ack，一台一台確認重新開機。'] },
    pit: ['只做 All configuration：兩台 FI 都換新的時候，Import 要先有一個在運作的網域；災難復原要 Full state。', '沒有保存 Password Encryption Key：備份還原不了。', 'vNIC 只走一個 fabric、沒有 failover，作業系統也沒有 teaming：那台 FI 重開的十分鐘就斷線。', '上游往 FI-B 的 trunk 少了某個 VLAN：平常流量都走 FI-A 看不出來，FI-A 一重開，failover 過去的 vNIC 就不通。', 'default 維護政策是 Immediate：有人改了主機韌體套件，所有用它的伺服器同時重新開機。'],
    cmd: [{ v: 'UCS Manager CLI', c: ['scope firmware', 'scope auto-install', 'install infra infra-vers 4.3(4c)A', 'show fsm status', 'scope fabric-interconnect a', 'show version', 'connect local-mgmt', 'show cluster state'] }, { v: '上游的 Nexus', c: ['show interface trunk', 'interface ethernet 1/50', 'switchport trunk allowed vlan add 10'] }],
    see: ['ucs', 'intersight', 'vlan'],
  },
  {
    id: 'aci', t: 'Cisco ACI 與 APIC', en: 'Application Centric Infrastructure', cat: 'dc',
    keys: ['ACI', 'APIC', 'EPG', 'contract', 'zoning rule', 'Bridge Domain', 'pcTag', 'F0467', 'access policy', 'Fabric Membership'], tags: ['ACI', 'APIC', 'EPG', 'contract', '資料中心', 'VXLAN'],
    sum: 'Cisco 的資料中心 fabric：Leaf 與 Spine 由 APIC 控制器集中設定。網路用物件描述（Tenant、VRF、Bridge Domain、EPG），EPG 之間預設不通，要用 contract 開放需要的埠（白名單）。',
    body: [
      'ACI 的交換器跑的是 ACI 模式的軟體（不是 NX-OS 模式），不能自己 configure terminal：所有的設定都是 APIC 上的物件，APIC 把它們「算繪」成每台交換器實際的設定再推下去。Spine 與 Leaf 之間是 IS-IS 的 underlay，Leaf 之間的流量包成 iVXLAN 經過 Spine；Leaf 用 COOP 把學到的端點回報給 Spine，查不到的送 Spine proxy。',
      '新的交換器接上 fabric 之後，APIC 透過 LLDP（infra VLAN 3967）發現它，但它只會停在 Nodes Pending Registration，直到在 Fabric Membership 填上 Node ID 與名稱。註冊之後 APIC 用 DHCP 從 TEP pool 發給它一個 TEP 位址，它才開始轉送，並且繼續往下發現接在它後面的交換器。',
    ],
    fig: { type: 'table', head: ['物件', '是什麼', '對應到傳統的網路'], rows: [['Tenant', '管理的範圍（客戶、部門、環境）', '—'], ['VRF（Context）', '一張路由表；Policy Control Enforcement 決定 EPG 之間要不要 contract', 'VRF'], ['Bridge Domain', '第二層的範圍；subnet 是 pervasive gateway（每台 Leaf 都有同一個閘道 IP 與 MAC）', 'VLAN + SVI'], ['Application Profile', '一個應用的 EPG 的集合', '—'], ['EPG', '政策相同的一組端點；靠埠 + encap（static port）或 VMM 分組', '一個 VLAN 裡的一群主機'], ['Contract', 'EPG 之間允許什麼（subject → filter）；有 provider 與 consumer', 'ACL']] },
    steps: { t: '一個 EPG 的 static port 要通過的 access policy', items: ['VLAN pool：這個 encap 在範圍裡（static 的 pool）。', 'Physical domain：引用這個 VLAN pool；EPG 也要關聯這個 domain。', 'AAEP：把 domain 掛到介面上。', 'Interface policy group：埠的設定（速率、LLDP、CDP、LACP），引用 AAEP。', 'Interface profile：port selector 選到這個埠（eth1/10），指到 policy group。', 'Switch profile：選到這台 Leaf（node 101），引用 interface profile。', '少了哪一段，EPG 底下就出現 F0467：invalid-vlan、invalid-path 或 encap-already-in-use，這個埠不會部署。'] },
    pit: ['VRF 是 enforced（預設）：同一個 EPG 裡互通，不同的 EPG 之間沒有 contract 就是 implicit deny，連 ping 都不通。', 'contract 要兩邊都掛：一邊 provide、一邊 consume。只有一邊掛等於沒有。', 'filter 只放 TCP 8080，就只有 8080 會通；預設 Apply Both Directions 與 Reverse Filter Ports，回程自動放行；provider 主動連 consumer 時，反方向的規則把埠對調（要來源埠是 8080），所以不會通。filter 沒有指定埠的（IP 全部、ICMP）才是兩個方向都通。', 'VLAN pool 的範圍沒包含 EPG 的 encap：F0467 invalid-vlan。改 pool 或換 encap。', '在交換器上找不到設定是正常的：ACI 模式的交換器只能 show，要改去 APIC。', '新的交換器上架之後沒有註冊：它在 Nodes Pending Registration，接在它下面的主機全部不通。'],
    cmd: [{ v: 'APIC（bash）', c: ['acidiag fnvread', 'moquery -c fvCEp', 'moquery -c faultInst'] }, { v: 'Leaf', c: ['show lldp neighbors', 'show discoveryissues', 'show isis dteps vrf overlay-1', 'show vlan extended', 'show endpoint ip 10.10.20.11', 'show zoning-rule scope 2654209', 'show logging ip access-list internal packet-log deny'] }],
    see: ['vxlan', 'clos-fabric', 'nexus-dashboard', 'sdn', 'acl'],
    deep: [
      {
        h: 'contract 變成 zoning rule',
        p: ['每個 EPG 有一個 pcTag（class ID，一般從 32770 起，16 位元），每個 VRF 有一個 VNID（scope）。APIC 把 contract 編成每台 Leaf 的 zoning rule：來源 pcTag → 目的 pcTag、filter、動作。封包進 Leaf 時查來源的 EPG（sclass），目的端點已知時就在入口的 Leaf 檢查；iVXLAN 的標頭帶著 sclass，出口的 Leaf 也知道它從哪個 EPG 來。'],
        table: { head: ['Priority', '是什麼'], rows: [['fully_qual(7)', 'contract：特定的來源與目的 EPG、特定的 filter'], ['any_any_filter(17)', '預設的 implarp：ARP 放行'], ['any_any_any(21)', 'implicit deny：前面都沒有符合就 deny,log'], ['any_vrf_any_deny(22)', '往 pcTag 15（L3Out 的 0.0.0.0/0）的 implicit deny']] },
        note: '被 implicit deny 擋下的封包記在 show logging ip access-list internal packet-log deny：看得到來源、目的、埠與 VRF，是查「為什麼不通」最快的地方。',
      },
      {
        h: '同一個 BD 與不同的 BD',
        p: ['同一個 BD（同一個網段）的端點在不同的 Leaf 上時，流量是橋接：ARP 不在 BD 裡泛洪（ARP flooding 預設關閉，hardware proxy），Leaf 查 COOP 之後把 ARP 以 unicast 送到對方的 Leaf，iVXLAN 用 BD 的 VNID，TTL 不變。不同的 BD 是路由：主機送給 pervasive gateway，入口的 Leaf 路由，iVXLAN 用 VRF 的 VNID。兩種情況下，EPG 不同就一樣要 contract。'],
      },
    ],
  },
  {
    id: 'nexus-dashboard', t: 'Nexus Dashboard', en: 'Cisco Nexus Dashboard', cat: 'dc',
    keys: ['Nexus Dashboard', 'Nexus Dashboard Insights', 'NDFC', 'NDO'], tags: ['Nexus Dashboard', '異常', '維運平台'],
    sum: 'Cisco 資料中心的維運平台：一個叢集上跑好幾個服務 —— Insights 分析交換器推過來的遙測資料、找出異常；Fabric Controller 設定與部署 fabric；Orchestrator 管理好幾個站點。',
    body: [
      'Insights 不是定期去問交換器，而是收交換器主動推過來的資料（streaming telemetry：軟體的計數器、介面、BGP、端點；還有 flow telemetry），和基準比較，找出異常 (anomaly)，每一筆標上嚴重程度（Critical、Major、Minor、Warning）、影響範圍與建議的處理。也會比對設定與政策（compliance），以及升級前的檢查。',
      '關鍵在「它只看得到收到的資料」：哪一台交換器沒有送，它的問題就不會出現。新上架的交換器、改過管理網路的交換器，第一件事是確認遙測連線是 Connected。',
    ],
    fig: { type: 'table', head: ['服務', '做什麼', '對應的舊產品'], rows: [['Insights (NDI)', '遙測資料的分析、異常、合規、升級前檢查', 'Network Insights、NAE'], ['Fabric Controller (NDFC)', '設定、部署與管理 NX-OS 的 fabric（VXLAN EVPN、傳統的三層）、SAN', 'DCNM'], ['Orchestrator (NDO)', '多個站點（ACI、NDFC 的 fabric）之間的政策與 EVPN multi-site', 'MSO']] },
    pit: ['以為儀表板一片綠色就是沒事：先看每一台是不是都在送資料。', '收集器在帶外管理網路，交換器的遙測卻照 default 的路由表送：use-vrf management。', '一條線兩端比較的異常（MTU、速率）只有兩端都在送的時候才看得到。'],
    cmd: [{ v: 'NX-OS', c: ['show telemetry transport', 'show telemetry transport 0 detail', 'show running-config telemetry'] }],
    see: ['dc-telemetry', 'evpn', 'vxlan', 'mtu'],
  },
  {
    id: 'storage-fabric', t: 'AI 的儲存網路', en: 'Storage Networking for AI', cat: 'dc',
    keys: ['NVMe-oF', 'checkpoint', '平行檔案系統', '儲存網路', 'NVMe over Fabrics'], tags: ['儲存', 'NVMe-oF', 'checkpoint', '平行檔案系統', 'MTU', 'NFS', '容量規劃'],
    sum: '訓練時 GPU 不斷從儲存讀資料集，並定期把模型的狀態寫出去 (checkpoint)。讀得不夠快，昂貴的 GPU 就在空等；所以儲存要有自己的頻寬規劃，常常是一張獨立的網路。',
    body: [
      '兩種主要的流量：讀資料集是大量、隨機、持續的讀取；寫 checkpoint 是每隔一段時間一次很大的循序寫入，而且所有節點同時寫。後者是典型的「平常沒事、一寫就塞」。',
      '儲存系統通常是平行檔案系統或物件儲存：資料分散在很多台儲存節點上，用戶端同時向很多台讀寫。協定上常見 NVMe-oF（把 NVMe 的指令放在 RDMA 或 TCP 上送）。',
    ],
    fig: { type: 'table', head: ['', '讀資料集', '寫 checkpoint'], rows: [['型態', '很多小的隨機讀取', '少數很大的循序寫入'], ['時間', '整個訓練過程都在讀', '定期一次，幾分鐘'], ['瓶頸', 'IOPS、延遲', '吞吐量'], ['網路的影響', '讀太慢 → GPU 使用率掉', '寫太慢 → 訓練暫停得更久']] },
    pit: ['和後端的 RDMA 共用一張網路：寫 checkpoint 的那幾分鐘，訓練的流量被擠掉。', 'MTU 沒有整條路一致：儲存流量最常用 9000，路上有一段是 1500，大區塊的讀寫就卡住或變得很慢。', '只規劃了儲存節點的埠，沒有算 Leaf 的上行：儲存機櫃的超額訂閱比要另外算，它的流量比一般機櫃集中得多。', '用 ping 與小檔案測試：要用實際的區塊大小與並行數量測。', '掛載用了儲存節點在前端（或管理）網路的位址：流量走前端的線，儲存網路完全沒用到。df -h 看掛的是哪個位址，mount 的 clientaddr= 是自己用哪個位址去連。', '所有的用戶端都掛同一個資料位址：流量全擠在一個埠上，其他的資料埠是空的。'],
    cmd: [
      { v: 'Linux（訓練節點）', c: ['df -h /ckpt', 'mount', 'showmount -e 10.30.0.5', 'sudo umount /ckpt', 'sudo mount -t nfs 10.30.0.5:/export/ckpt /ckpt', 'ping -M do -s 8972 10.30.0.5', 'dd if=/dev/zero of=/ckpt/test bs=1M count=10000 oflag=direct'] },
      { v: 'Cisco NX-OS（儲存的 Leaf）', c: ['interface ethernet 1/32', ' mtu 9216', 'show interface ethernet 1/32'] },
    ],
    see: ['ai-fabric', 'mtu', 'rdma-roce', 'clos-fabric', 'dpu-smartnic'],
    deep: [
      {
        h: '頻寬怎麼估',
        list: ['讀：每張 GPU 每秒要多少資料（看模型與資料的型態，影像與影片遠高於文字）× GPU 的數量。', '寫：checkpoint 的大小 ÷ 可以接受的寫入時間。幾百 GB 要在一分鐘內寫完，就是好幾十 Gbps，而且是所有節點同時。', '把兩者的尖峰加起來，再對照儲存機櫃的上行與儲存節點的埠數。', '快取可以削掉一部分：資料集先複製到伺服器本機的 NVMe，之後就不經過網路。'],
      },
      {
        h: 'NVMe-oF',
        table: { head: ['傳輸', '特性', '適合'], rows: [['RDMA（RoCEv2 / InfiniBand）', '延遲最低，需要無損的網路', '效能優先、網路已經為 RDMA 設計'], ['TCP', '一般的乙太網路就能跑，延遲略高', '部署容易、和既有網路共用'], ['Fibre Channel', '沿用光纖通道的 SAN', '既有的企業儲存環境']] },
      },
      {
        h: '設計上的選擇',
        list: ['獨立的儲存網路：最單純、互不影響，成本是多一組交換器與每台伺服器多兩個埠。', '和前端共用：用 QoS 保留頻寬，適合儲存流量不算大的叢集。', '不管哪一種，儲存的路徑都要有備援：儲存一斷，整個叢集的工作都停。'],
        note: '觀察 GPU 的使用率曲線：規律地掉下去又回來，間隔和 checkpoint 一樣，就是儲存或儲存網路在拖。',
      },
    ],
  },
  {
    id: 'ops-scale', t: '大規模的維運', en: 'Operating Networks at Scale', cat: 'dc',
    keys: ['ZTP', '單一事實來源', 'source of truth', 'drain', 'graceful shutdown', 'blast radius', '故障範圍', 'GIR', 'system mode maintenance', '引流'], tags: ['ZTP', '自動化', '維護', 'drain', '範本', 'GIR', 'isolate', 'reload'],
    sum: '設備到了幾百台，「登入每一台打指令」不再可行，也不安全。設定從一份資料產生、設備上架自己取得設定、變更分批套用、維護之前先把流量引走 —— 這些流程比任何單一的技術都重要。',
    body: [
      '單一事實來源 (source of truth)：機櫃、設備、埠、位址、AS 編號都記在一個資料庫裡，設定檔由範本加上這些資料產生。要改網路就改資料，不是改設備；設備上的設定和產生出來的不一樣，就是有人手動動過。',
      '零接觸佈建 (ZTP)：新設備開機後用 DHCP 取得位址與一個腳本的位置，自己下載韌體與設定。上架的人只需要接線與上電。',
    ],
    fig: { type: 'table', head: ['做法', '解決什麼'], rows: [['範本 + 資料產生設定', '每一台都一樣，不會有人為的打字錯誤'], ['ZTP', '上架不必帶筆電，換機只要換硬體'], ['分批套用（先一台、再一個 pod、再全部）', '錯誤的變更只影響一小部分'], ['變更前後的自動檢查', '鄰居數、路由數、錯誤計數在變更後應該和之前一樣'], ['先引流再維護 (drain)', '升級與更換不影響正在跑的連線']] },
    pit: ['自動化把錯誤也放大：一份錯的範本可以在幾分鐘內打掛整個機房。分批與自動回復是必要的，不是加分。', '資料庫和實際的網路不一致：開始自動化之前要先對帳，之後禁止手動改設備。', '維護時直接重開：流量有幾秒到幾十秒的中斷，長連線全部斷掉。', 'ZTP 的 DHCP 與檔案伺服器沒有備援：整排機櫃斷電復電之後沒有一台起得來。'],
    cmd: [{ v: 'Cisco NX-OS（維護模式，GIR）', c: ['system mode maintenance', 'show system mode', 'show maintenance profile', 'copy running-config startup-config', 'reload', 'no system mode maintenance', 'show snapshots compare before_maintenance after_maintenance summary', 'router bgp 65000', '  isolate'] }],
    see: ['ansible', 'config-mgmt', 'dc-bgp', 'oob', 'dc-telemetry', 'firmware'],
    deep: [
      {
        h: '先引流再動手',
        list: ['BGP：讓這台設備送出的路由帶上 graceful shutdown 的 community（65535:0），鄰居把這些路的 local-preference 降到最低；或在送出時加長 AS path。流量慢慢移到其他路徑，不會掉封包。', 'OSPF：max-metric router-lsa，把自己的鏈路成本宣告成最大值。', '確認介面上已經沒有流量、沒有還在跑的連線，才開始升級。', '回來的時候反過來：先確認鄰居與路由都正常，再把流量放回來。', '有些平台把這整套包成一個指令。NX-OS 的 system mode maintenance（Graceful Insertion and Removal，GIR）：對每個路由協定下 isolate —— BGP 把學來的路由收回去、鄰居關係留著，自己發出的網段照送但 MED 調到最大；OSPF 送出最大的 metric。命令列的提示多出 (maint-mode)。', 'isolate 只寫在 running-config：沒存檔就重開機，回來是正常模式，BGP 一建立就開始收流量。想先檢查再放流量，進維護模式之後要存檔。', '進出維護模式時系統各拍一張快照（介面、路由的數量），show snapshots compare 對照維護前後少了什麼。'],
      },
      {
        h: '縮小故障的範圍',
        list: ['Clos 的好處：任何一台壞了都只少一份頻寬。設計時避免讓某一台變得「特別」。', '變更分批：每一批之間停下來看監控，有問題就停。', '把設定分成很少變的（underlay）與常常變的（租戶、政策）：常變的部分出錯不應該影響底層的連通。', '帶外管理要完全獨立：自動化把帶內的路打斷時，還有一條路進得去修。'],
      },
      {
        h: '人的部分',
        list: ['變更要經過審查，但審查的是資料與範本的差異，不是一行一行的指令。', '事後檢討對事不對人：目的是讓系統擋得住下一次同樣的錯誤。', '文件就是資料庫與範本本身：另外寫的文件一定會過期。'],
        note: '規模大了之後，可靠度來自流程與一致性，不是來自某一台很貴的設備。',
      },
    ],
  },
  {
    id: 'fc-san', t: 'Fibre Channel 的儲存網路', en: 'Fibre Channel SAN: VSAN / zoning / NPV', cat: 'dc',
    keys: ['Fibre Channel', 'VSAN', 'zoning', 'zoneset', 'FLOGI', 'FDISC', 'FCNS', 'NPV', 'NPIV', 'pWWN', 'WWPN', 'LUN masking', 'MDS', 'FCID'],
    tags: ['Fibre Channel', 'zoning', 'VSAN', 'NPV', 'MDS', 'SAN'],
    sum: 'Fibre Channel 是專給儲存用的網路：主機的 HBA 與儲存陣列的目標埠登入 FC 交換器，zoning 決定誰看得到誰，陣列的 LUN masking 決定誰能用哪個 LUN。為了可靠，一定是兩個完全分開的 fabric（A、B）。',
    body: [
      '每個 FC 埠有一個全球唯一的 pWWN（像乙太網路的 MAC）。N_Port（HBA、目標埠）插上交換器的 F_Port 就登入（FLOGI），拿到 24 位元的 FCID（domain.area.port）。交換器之間用 E_Port（ISL）連成一個 fabric，共用一份名單（FCNS）。VSAN 把一台實體交換器切成好幾個互不相通的 fabric（像 VLAN）。',
      'zoning：zone 是一組可以互相看到的 pWWN（通常一台主機的一張 HBA 加上它要用的目標埠，single-initiator zoning），zone 放進 zoneset，每個 VSAN 一個生效中的 zoneset，改了要 zoneset activate 才生效。default-zone permit 等於不分區。device-alias 讓 zone 裡寫名字而不是一長串 pWWN。',
      'NPV：機櫃頂端的小交換器不參與 fabric（不用 domain ID、不跑 zoning），只把下面主機的登入用 FDISC 轉給核心交換器；核心那個 F 埠上會有好幾筆登入，所以核心要啟用 NPIV。這樣大型 fabric 的 domain 數量不會爆炸，邊緣交換器也比較好管。',
      'FC 不丟封包：靠的是 buffer-to-buffer credit，送的一方要有 credit 才能送。所以一台很慢的主機（slow drain）會讓 credit 用光，整條 ISL 上別人的流量也卡住 —— 和 RoCE 的 PFC 是同一類的問題。',
    ],
    fig: { type: 'table', head: ['步驟', '看哪裡', '常見的問題'], rows: [['登入 (FLOGI / FDISC)', 'show flogi database、show npv status', '埠沒開、VSAN 不對、NPV 的核心沒有 NPIV'], ['同一個 fabric (FCNS)', 'show fcns database', 'ISL 兩端的 VSAN 不同（isolated）'], ['zoning', 'show zoneset active', 'zone 建了沒有 activate、pWWN 打錯'], ['LUN masking', '陣列的 igroup', 'igroup 沒有這台主機的 pWWN'], ['主機', 'multipath -ll', '只有一個 fabric 有路徑']] },
    pit: ['zone 建好、加進 zoneset，卻沒有 zoneset activate。', '兩個 fabric 接在一起（或主機兩張 HBA 都接同一個 fabric）：一個 fabric 出事兩條路都斷。', '為了省事開 default-zone permit：任何一台主機都看得到所有的 LUN，誤格式化就是一瞬間。', 'NPV 的邊緣交換器接上去了，核心卻沒有 feature npiv。', '只顧 zoning，忘了陣列的 igroup。'],
    see: ['storage-fabric', 'pfc'],
  },
  {
    id: 'nxos-onbox', t: 'NX-OS 設備上的自動化', en: 'On-box Automation: Scheduler, Bash, Guest Shell, Python', cat: 'dc',
    keys: ['feature scheduler', 'scheduler', 'guest shell', 'feature bash-shell', 'run bash', 'clid', 'show scheduler logfile', 'NX-OS 的 Python'],
    tags: ['scheduler', 'guest shell', 'Bash'],
    sum: 'Nexus 不靠外面的伺服器也能自動做事：scheduler 定時跑指令，設備上有 Python 可以讀指令的結構化輸出，Bash 與 guest shell 是交換器裡的 Linux。',
    body: [
      'scheduler 要先 feature scheduler。job 是做什麼（底下一行一個指令），schedule 是什麼時候做（job name 加上 time）。time 有 daily、weekly、monthly，以及 start now repeat 日:時:分。跑過的結果看 show scheduler logfile；schedule 沒有設 time 就永遠不會跑。工作用建立它的那個帳號的權限執行，指令裡不能有互動的問題，所以 copy 要把 vrf 寫完整。',
      '設備上的 Python：python3 bootflash:檔名 執行腳本。cli() 傳回和螢幕上一樣的文字，clid() 傳回 JSON 字串。NX-OS 的 JSON 是 TABLE_ 包著 ROW_：有很多筆時 ROW_ 是 list，只有一筆時是 dict，直接用迴圈跑就會在只有一筆的時候壞掉。',
      'Bash 是交換器本身的 Linux（feature bash-shell，然後 run bash），要 network-admin 或 dev-ops 角色，做的事情繞過 CLI 的檢查。guest shell 是跑在交換器上的 CentOS 容器，和系統隔開，可以自己裝套件，用 dohost 執行 NX-OS 的指令。',
    ],
    fig: { type: 'table', head: ['工具', '適合', '注意'], rows: [['scheduler', '每天備份、定期執行一個腳本', '沒有 time 就不會跑；結果在 logfile'], ['EEM', '事件發生時動作（介面斷線、Syslog 出現某句話）', '不是照時間'], ['Python（cli / clid）', '讀輸出、判斷、寫 Syslog', '一筆時 ROW_ 是 dict'], ['Bash', '看 Linux 層的檔案與程序', '權限等於整台設備'], ['guest shell', '跑自己的程式與套件', '有自己的檔案系統與資源上限']] },
    pit: ['備份的檔名寫死：每天蓋掉前一天的，每一台也互相蓋掉。用 $(SWITCHNAME) 與 $(TIMESTAMP)。', '排程建好就沒再看過：密碼改了、伺服器搬了，備份就一直失敗。定期看 show scheduler logfile，也到伺服器上確認檔案真的在。', '從管理網路出去的 copy 忘了 vrf management。', '在 bootflash 上用萬用字元刪檔，把 NX-OS 的映像檔一起刪了：先 ls 看一次清單。'],
    cmd: [{ v: 'NX-OS', c: ['feature scheduler', 'scheduler job name BACKUP', 'scheduler schedule name NIGHTLY', 'time daily 02:00', 'show scheduler config', 'show scheduler logfile', 'python3 bootflash:bgpcheck.py', 'feature bash-shell', 'run bash', 'guestshell'] }],
    see: ['nx-os', 'python-net', 'config-mgmt'],
  },
  {
    id: 'mds-upgrade', t: '儲存交換器的軟體更新', en: 'MDS NX-OS Upgrade: ISSU and EPLD', cat: 'dc',
    keys: ['ISSU', 'install all', 'EPLD', 'show install all impact', 'show incompatibility', 'non-disruptive', '不中斷升級'],
    tags: ['ISSU', 'install all'],
    sum: 'MDS 用 install all 升級。條件都符合時是 ISSU：只有控制平面重新啟動，Fibre Channel 的資料照傳；不符合就是整台重新開機。兩個 fabric 一次只做一邊。',
    body: [
      '會不會中斷要事前查：show install all impact 只檢查不動手，看表格的 Impact 欄是 non-disruptive 還是 disruptive。同一個映像檔，從不同的版本升上來結果可能不一樣；發行說明有一張表寫著哪幾版可以不中斷升到目標版本，不在表上的要分兩次。',
      'ISSU 的期間控制平面會離線一小段時間（單一 supervisor 的機種大約 80 秒）：資料照傳，但是連不上 CLI、不能改設定，也收不了新的登入。所以要選在沒有主機要開機、沒有人要插線的時候。',
      '有些功能與 ISSU 不相容，show incompatibility system 會列出來，先關掉、升級完再打開。EPLD 是硬體上可程式晶片的韌體，用 install all epld 更新，更新的模組一定重新開機。',
    ],
    steps: { t: '一次升級', items: ['每一台主機 multipath -ll：兩個 fabric 都有路徑才開始。', '讀發行說明：目前的版本能不能不中斷升到目標版本。', '備份設定到外面，把 kickstart 與 system 兩個映像檔放到 bootflash，版本要一樣。', 'show incompatibility system 與 show install all impact，把會擋住的處理掉。', 'install all，回答 y，等它完成；show version、show flogi database、主機的 multipath -ll 都正常。', '觀察一段時間，再做另一個 fabric。'] },
    pit: ['兩個 fabric 同一個晚上一起升：新版有問題的時候兩條路一起出事。', '沒看 Impact 就回答 y：disruptive 就是整台重新開機。', '主機的另一條路早就壞了，沒有人發現，升級那一刻才斷線。', 'kickstart 與 system 的版本不一樣。'],
    cmd: [{ v: 'MDS', c: ['show version', 'dir bootflash:', 'show incompatibility system bootflash:<system>', 'show install all impact kickstart bootflash:<kickstart> system bootflash:<system>', 'install all kickstart bootflash:<kickstart> system bootflash:<system>', 'show install all status'] }],
    see: ['fc-san', 'firmware', 'change-mgmt'],
  },
  {
    id: 'fc-security', t: '儲存網路的安全', en: 'SAN Security: Port Security, Fabric Binding, RBAC', cat: 'dc',
    keys: ['fabric binding', 'fabric-binding', 'port-security activate', 'port-security database', 'sWWN', 'vsan policy deny', 'fcsp'],
    tags: ['fabric binding', 'RBAC'],
    sum: 'zoning 只管登入之後看得到誰。誰可以登入靠 port security，哪一台交換器可以加入靠 fabric binding，誰可以改設定靠角色。',
    body: [
      'MDS 的 port security 綁的是「哪個 WWN 可以從哪個介面登入」，每個 VSAN 各自設定。feature port-security 之後 port-security activate vsan 10 會打開 auto-learn，把現在登入中的都學進 active database；確認清單正確之後關掉 auto-learn，不在清單上的登入就會被拒絕、那個埠會關掉。',
      'fabric binding 綁的是「哪些 sWWN 可以用 ISL 加入這個 VSAN」。每一台都要設定一樣的清單，包括自己；不在清單上的交換器，ISL 會被隔離。它不會自動學，也不會自動發給別台。',
      'port security 與 fabric binding 都有 config 與 active 兩份資料庫：編輯的是 config，activate 之後才變成 active。角色 (RBAC) 用規則與 vsan policy 限制某個帳號只能改某幾個 VSAN；一個帳號有多個角色時，權限是加起來的。',
    ],
    fig: { type: 'table', head: ['機制', '看的是', '擋住什麼'], rows: [['zoning', 'pWWN 對 pWWN', '登入之後看到別人的磁碟'], ['port security', 'WWN 對介面', '不認識的主機、被搬到別的埠的線'], ['fabric binding', '交換器的 sWWN', '不該加入的交換器（ISL）'], ['LUN masking', '陣列上的 igroup', '不該用這顆 LUN 的主機'], ['RBAC', '帳號的角色與 VSAN', '改錯別人的 VSAN']] },
    pit: ['auto-learn 把不該在那裡的也學進去：啟用之後一筆一筆對清單。', '學到的只在 active database：沒有 copy 回 config，下次 activate 就不見了。', '換了 HBA 之後主機登入不了：清單還是舊的 pWWN。', '新角色加了，忘了拿掉 network-admin：等於沒有限制。'],
    cmd: [{ v: 'MDS', c: ['feature port-security', 'port-security activate vsan 10', 'show port-security database active', 'no port-security auto-learn vsan 10', 'port-security database copy vsan 10', 'feature fabric-binding', 'fabric-binding database vsan 10', 'fabric-binding activate vsan 10', 'show fabric-binding violations', 'role name san-oper'] }],
    see: ['fc-san', 'aaa', 'port-security'],
  },
  {
    id: 'ucs-aaa', t: 'UCS Manager 的帳號、角色與 LDAP', en: 'UCS Manager AAA / RBAC', cat: 'dc',
    keys: ['locale', 'Group Map', 'Provider Group', 'Role Policy for Remote Users', 'Native Authentication', 'Authentication Domain', 'Console Authentication'],
    tags: ['locale', 'RBAC'],
    sum: '角色決定能改哪一類設定，locale 決定能改哪些組織。帳號從 AD 來：LDAP Provider → Provider Group → Group Map → 驗證的網域。',
    body: [
      '角色是一組權限：network、storage、server-profile、server-equipment、read-only、admin、aaa、operations 等。一個人可以有好幾個角色，權限加在一起；每個角色都讀得到全部的設定。locale 是一組組織，限制這個人只能改那些組織底下的東西；admin、aaa、operations 是整個網域的，不能配 locale。',
      'LDAP 要接起來的東西有四個：Provider（AD 的位址、Bind DN、Base DN、Filter、SSL）、Provider Group、Group Map（群組完整的 DN 對應到角色與 locale）、驗證的網域。Provider 的 Group Authorization 要打開，才會用 memberOf 去對 Group Map。',
      '密碼對、卻沒有對應到任何角色的人，由 Role Policy for Remote Users 決定：Assign Default Role 會給 read-only，No Login 才會擋下來。Console Authentication 留在 Local，AD 壞掉的時候才進得去。',
    ],
    pit: ['Group Map 只寫群組的名字：要寫完整的 DN。', '沒有打開 Group Authorization：密碼對，卻沒有角色。', '大家共用 admin：出事的時候查不出是誰。', 'Console 也改成 LDAP：管理網路斷了就沒有人進得去。', '把 Remote Users 留在 Assign Default Role：全公司的人都看得到伺服器設定。'],
    see: ['ucs', 'ldap', 'aaa', 'ucs-ops'],
  },
];
