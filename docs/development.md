# 開發

[← README](../README.md)　｜　做好的功能：[功能總表](status.md)　｜　還要做的：[PLAN.md](../PLAN.md)

測試、建置與發佈的細節，以及程式的結構。常用的指令在 README。

## 發佈成 Claude 的 Artifact

`npm run build:artifact` 輸出到 `dist-artifact/`：`page.html` 是要發佈的頁面（沒有 `<html>`、`<head>`、`<body>`，Artifact 發佈時會自己包上），`assets/` 底下的 JS 與 CSS 是附帶的檔案。和一般的打包有三個不同：

- three.js 不打包進來，改用 import map 從 jsDelivr 載入（Artifact 只允許幾個 CDN 的外部程式），版本和 `node_modules` 裡的一樣。
- 「匯出」不能下載檔案，改成把 JSON 顯示出來讓人複製（`src/ui/save.js`）；「匯入」照常用檔案。
- 進度存在瀏覽者自己的瀏覽器裡，和本機 `localhost:5173` 的進度分開；網址的 `?profile=` 在 Artifact 裡沒有作用。

`npm run preview:artifact` 可以先在本機（4520 埠）看打包出來的樣子。視窗寬度不到 900 像素時，畫面會換成一張提示卡：顯示目前的寬度與需要的 900 像素（拉寬視窗時跟著變），並依裝置給建議（電腦拉寬視窗、直放的平板轉成橫向、手機改用大一點的螢幕）。這張提示卡與載入畫面的樣式直接寫在 `index.html` 裡，程式還沒載入之前就排好了，不會在載入時先閃出還沒排版的文字；程式沒有載入成功時，載入畫面會換成說明。

## 瀏覽器端測試（Playwright）

`npm run test:e2e` 用電腦上已經安裝的 Google Chrome（`channel: 'chrome'`）跑，不另外下載瀏覽器；
安裝套件時可以設 `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1`。測試會先建置一份（`vite build --mode e2e` → `dist-e2e/`，附 source map、不註冊 service worker），再開一個 4519 埠的伺服器提供它（Windows 把 4519 保留起來的時候會是 `EACCES: permission denied`，用 `PW_PORT=<別的埠>` 換一個；`PW_DEV=1` 改用開發伺服器直接測原始碼；`PW_WORKERS=4` 指定平行數，預設是邏輯核心數的一半、最多 8 個；失敗的測試會自動重跑一次並錄下 trace，重跑才過的一樣算失敗），
和平常玩的 5173 是不同的來源，所以不會動到你的遊戲進度。

`e2e/` 底下現在有 62 個檔、1111 個測試，主要的幾個：

- `e2e/levels.spec.mjs`：每一關都打開、每台設備的每個分頁都畫一次，執行目標、套用參考解法、再執行到跳出過關視窗；
  畫面上不能出現 `undefined`、`NaN`、`[object Object]`，面板不能擠出水平捲軸，頁面不能有例外。1024×768 再檢查一次版面。
- `e2e/ui.spec.mjs`：用滑鼠點場景上的設備、切分頁、在 Cisco CLI 和主機終端機打指令、上方的每個按鈕、復原與重做。
- `e2e/modes.spec.mjs`：故障演練（含重新整理後接著做）、模擬考從作答到成績、自由模式拖曳接線並做成自訂關卡試玩。
- `e2e/ui-learn.spec.mjs`：新手導覽、參考解法與示範、錯題本。
- `e2e/ui-policy.spec.mjs`：在路由分頁設定路由重分配（搭配 CLI 寫的 prefix-list 與 route-map）、新增政策路由，並用 show 指令與 traceroute 確認。
- `e2e/ui-mtu.spec.mjs`：`ping -M do -s` 找出 MTU、交換器的 giants 與 2960 的 Jumbo MTU（存檔、重新開機）、PMTUD 黑洞與 TCP MSS 調整。
- `e2e/ui-stage11.spec.mjs`：VRF 的 CLI 與路由分頁、Docker 主機的終端機與分頁、HTTPS 憑證錯誤的排除（curl、換憑證、匯入根憑證、打開自動校時）。
- `e2e/ui-boot.spec.mjs`：載入畫面（程式載入之前不會露出「視窗太窄」的提示、載入失敗的說明）與視窗太窄的提示卡（寬度跟著視窗變、900 像素的門檻、依裝置的建議）。
- `e2e/ui-stage62.spec.mjs`：依章節延遲載入（一開始只抓第一章的分塊、選單列得出還沒載入的關卡、打開時先載入、一章的分塊載入失敗時的說明）。其他測試的 `boot()` 會等背景載入完成（`app.ready`），所以可以直接打開任何一關。
- `e2e/ui-expert.spec.mjs`：進階內容。知識庫的「深入了解」（小節、旁邊的目錄、點目錄跳到小節、表格與指令不超出閱讀區）、證照地圖的七張證照（排成兩列、CCNP / CCIE 的條目數、進階關卡的標籤、點條目上的關卡直接進去）、第 19 章的 CLI（管理距離造成的迴圈、`distance ospf external`、`show ip eigrp topology <網段>`、`show ip ospf database external`）。

失敗時的截圖與操作紀錄在 `e2e/.results/`，可以用 `npx playwright show-trace <trace.zip>` 一步一步回放。

## 持續整合與 GitHub Pages

推上 GitHub 之後：

- `.github/workflows/ci.yml`：每次 push 與 pull request 先跑 ESLint、引擎測試與兩種建置，再跑 Playwright（GitHub 的 ubuntu-latest 已經裝好 Google Chrome，設定不用改）；失敗時把 `e2e/.results/` 上傳成附件。
- `.github/workflows/pages.yml`：main 分支先跑引擎測試，再用相對路徑建置（`vite build --base=./`）並發佈到 GitHub Pages，放在 `https://<帳號>.github.io/<儲存庫>/` 底下也找得到檔案。第一次使用要在儲存庫的 Settings → Pages 把 Source 設成「GitHub Actions」。

## 存檔格式

進度存在瀏覽器的 localStorage（`linkup.v1`，加上 `?profile=` 就是另一份），每一份存檔、匯出的拓撲檔與關卡檔都記著格式的版本（`ver`）。
設定的資料結構改版時，在 `src/engine/migrate.js` 加一個遷移步驟：舊的存檔載入時一步一步升級；比較新的版本存的檔案不會被改動（那一關當作沒有存檔，匯入時提示要更新）。

## 離線使用

正式建置（`npm run build`、GitHub Pages）會註冊 service worker（`public/sw.js`）與 manifest：開過一次之後，沒有網路也能玩，也可以用瀏覽器的「安裝」放到桌面。頁面本身先問網路、連不上才用快取，所以有新版本時重新整理就會拿到；打包的 JS / CSS 檔名帶著雜湊值，快取裡有就直接用。關卡一章一個分塊，第一次打開之後會在背景把每一章都載入，所以快取裡有全部的關卡。開發伺服器與 Claude Artifact 不會註冊。

## 關卡清單與延遲載入

瀏覽器一開始只載入關卡清單 `src/levels/manifest.js` 與要打開的那一關所在的章節；其他章節一章一個分塊，打開時才載入，畫面閒下來之後也會在背景依序載入（`src/levels/catalog.js`）。清單由 `npm run levels:manifest`（`scripts/levels-manifest.mjs`）從 `src/levels/index.js` 產生，`npm run build` 之前會自動執行；加了關卡、改了標題、標籤、目標或學習卡之後要重新產生，忘了的話 `npm test` 會失敗並提醒。

## 效能

`npm run bench` 量大型拓撲每次重新計算的時間（Nexus 核心 + 最多 47 台 Catalyst 2960、每台 7 台 PC，最多 377 台設備）；`npm run bench -- dhcp` 改成 PC 用 DHCP。

## 程式結構

```
src/engine/   模擬引擎（不依賴瀏覽器，可直接用 Node 測試）
  ip.js、ip6.js   IPv4 / IPv6 位址工具
  model.js        設備型錄（真實機型）、線材與狀態物件
  ios.js          IOS 風格的設定指令解譯器、show running-config、startup-config
  fortios.js      FortiOS 風格的設定樹（config / edit / set / next / end）
  ops.js          每台設備的時鐘、NTP、事件紀錄與 Syslog、開機時間
  power.js        電力：每個電源供應器接哪一路、UPS 與市電中斷、機櫃的 PDU 與斷路器（跳脫與復歸）、GPU 伺服器閒置與滿載的耗電
  remote.js       SSH / Telnet 登入（長時間保持的連線、RSA 金鑰、驗證、閒置逾時、登入封鎖）
  files.js        flash 與檔案、映像檔清單與 MD5、開機時挑選映像檔、TFTP / FTP 傳輸
  snmp.js         SNMP 代理程式的驗證（community、ACL、v3）、網管伺服器的輪詢與使用率、Trap
  disc.js         CDP 與 LLDP 的通告、鄰居表與 holdtime
  ospf.js         OSPF：Router ID、Hello / Dead、DR / BDR 選舉、驗證與 MTU、SPF、多區域與 ABR、stub / NSSA 與 Type-7 的轉換、外部路由、等價多路徑；VRF 的程序是各自的節點
  bgp.js          BGP：TCP 179 的鄰居狀態、hold time、eBGP 與 iBGP（update-source、next-hop-self、split horizon、route reflector、ebgp-multihop）、路徑向量與迴圈偵測、最佳路徑、遞迴查下一站、route-map / prefix-list / as-path ACL / community
  qos.js          QoS：標記與信任邊界、class-map / policy-map 的分類、出口佇列、整形與營運商的管制
  voice.js        IP 電話的開機與註冊、CUCM、通話品質（E-model / MOS）
  wire.js         線路上的訊框：介面計數器、封包擷取、SPAN、IOS debug、FortiGate sniffer 與 debug flow
  debug.js        IOS 的 debug ip ospf、debug ip dhcp server、debug crypto isakmp / ikev2 / ipsec 的輸出
  pki.js          IOS 的 PKI：trustpoint、CA 的根憑證與核發、用設備自己的時鐘驗證憑證
  sim.js          對外的入口：重新計算 (recompute)、模擬時鐘（advance / settle / pendingOf），並匯出 sim/ 底下各模組公開的函式。
  script.js       關卡劇本的排程事件（幾秒後線路斷掉、修好、背景流量開始或停止）
                  大部分的程式 import sim.js；也有將近 50 個檔直接 import sim/ 底下的模組（多半是 core.js 的小工具）
  sim/core.js       共用的小工具：VRF、MAC、雜湊、時間格式、連線紀錄與命中次數
  sim/phys.js       供電與連線、err-disabled、DTP、語音 VLAN、LACP、STP 與連接埠的 STP 計時
  sim/l2.js         VLAN 與 Trunk 的標籤、廣播網域的探索、MAC 位址表、ARP 快取
  sim/wifi.js       Wi-Fi：加密、涵蓋範圍與牆面衰減、無線控制器與輕量型 AP、空中時間（信標、最低資料速率、低速的用戶端）
  sim/l3.js         DHCP 租約與 Relay、VRRP / HSRP、路由表與最長相符、DHCP 的 DORA 動畫
  sim/tunnels.js    VPN：IKE 的兩個階段、提案與金鑰、SA 的壽命與 DPD、NAT-T、tunnel protection 的 SA、封包走哪一條通道
  sim/gre.js        Tunnel 介面：GRE / mGRE / VTI 的 line protocol、keepalive、recursive routing、NHRP 的註冊、解析與 phase 3 捷徑
  sim/auth.js       802.1X / RADIUS、Dynamic ARP Inspection
  sim/forward.js    逐站轉送：服務、ACL、NAT、防火牆政策、交給本機的服務、MTU、連線表
  sim/transact.js   一次請求 + 回應：TCP 交握、資料區段與 PMTUD、長時間保持的連線
  sim/tftp.js       TFTP 的埠與封包：伺服器替每次傳輸開新的埠，傳輸的兩個封包各裝什麼
  sim/resolve.js    名稱解析（DNS 查詢、用戶端快取、CNAME）
  sim/objectives.js 任務目標的檢查
  sim/bandwidth.js  每段線路的速率、背景流量的分配、傳輸速率 (throughput)
  sim/mcast.js      多點傳送：第二層的 IGMP snooping 與跨網段的 PIM
  dnac.js         Catalyst Center：Token、設備清單（SNMP / SSH 輪詢）、Assurance 的問題清單
  restconf.js     RESTCONF：YANG 路徑、HTTP 方法與狀態碼、JSON / XML
  yaml.js         YAML 解析（PyYAML 風格的錯誤訊息）
  automation.js   Ansible：inventory、Jinja 變數、network_cli 與 cisco.ios 模組、PLAY RECAP
  cloud.js        公有雲的 VPC：子網路與路由表、IGW 與彈性 IP、NAT 閘道、安全群組、網路 ACL、VPN 設定檔
  faults.js       故障演練：可能的故障清單、在副本上驗證、依種子重現
  dos.js          DoS：SYN flood（state.attacks）打不打得到、FortiGate 的 DoS 政策（進來的介面、pass / block、門檻）、異常紀錄、config firewall DoS-policy
                  灌滿線路的洪水在每一段線路上佔掉多少、主機的 SYN cookie（sysctl）
  ask.js          觀察題（type: 'ask' 的任務目標）：答案的比對（MAC、IP、埠名、數字的正規化）、選錯時的說明、複選
  l2sec.js        第二層安全：Port Security 的安全位址與違規、MAC 位址表的容量與 MAC flooding、靜態 MAC、Storm Control 的門檻、RA Guard
  policy.js       路由政策：prefix-list、route-map 套在路由上（重分配進 OSPF / BGP 時的比對與 set）
  mtu.js          MTU：每個介面的 IP MTU、交換器能收的訊框、IPsec 的額外負擔、TCP MSS 的調整
  virt.js         虛擬化主機：vSwitch、連接埠群組與 VLAN 標籤、NIC teaming
  ltm.js          負載平衡器：virtual server、pool、健康檢查、SNAT Automap
  stack.js        交換器堆疊：成員、Active / Standby、成員故障
  mesh.js         Wi-Fi mesh：Root / Mesh 基地台、無線回程、無線橋接
  vpc.js          Nexus 的 vPC：peer-link、peer-keepalive、角色、一致性檢查
  pochan.js       Port-channel 的成員相容檢查：哪一個成員和 Port-channel 不一樣、哪一項不同
  roce.js         無損乙太網路（RoCEv2）：分類、no-drop、PFC、ECN 的逐跳檢查，訓練流量的分配，PFC storm 與 watchdog，計數器
  nxqos.js        NX-OS 的 QoS 指令表（type qos / network-qos / queuing、system qos、埠上的 PFC）與 running-config
  ecmp.js         ECMP 的雜湊（NX-OS 的 ip load-sharing：看哪些欄位、每台的種子）與動態負載平衡 (DLB) 的設定
  nxecmp.js       NX-OS 的 ip load-sharing 與 hardware profile dlb 的指令表與 running-config
  fec.js          FEC：每個埠設定的與實際在用的種類、兩端對不對得上
  nxgir.js        NX-OS 的維護模式（GIR）：system mode maintenance、BGP 的 isolate、進出維護模式的快照
  ckpt.js         NFS 掛載與訓練工作的 checkpoint：每台節點一條寫入的流量、寫一次要多久
  jinja.js        Jinja2 的範本檔（for / if）與階層式設定的比對：範本算出來的設定比設備多哪幾行
  vxlan.js        VXLAN：每台 VTEP 的 NVE 介面、每個 VNI 的對端經過 underlay 到不到得了
  nxvxlan.js      NX-OS 的 VXLAN 指令：vn-segment、interface nve1、member vni、ingress-replication、peer-ip
  evpn.js         BGP EVPN：每台 VTEP 的 L2VNI 與每個租戶 VRF（L3VNI、Type-5）發出的路由沿著 l2vpn evpn 的鄰居傳到哪裡、誰匯入了誰、沒進來的原因
  nxevpn.js       NX-OS 的 EVPN 指令：nv overlay evpn、address-family l2vpn evpn、evpn → vni、anycast gateway
  nxl3vni.js      NX-OS 的租戶路由指令：vrf context 的 vni 與 route-target、ip forward、router bgp 底下的 vrf
  junos.js        Juniper 的 Junos：候選設定、commit、套用到交換器
  mplsvpn.js      業者的 MPLS L3VPN：VPNv4 路由、route reflector 的反射、route-target 匯入（含同一台 PE 上的 VRF 之間）、LDP 鄰居
  patch.js        配線架：前後同一孔相通、端對端的連線
  rack.js         機櫃：設備裝在第幾 U、放不放得下、UPS 放下面、PDU 的負載（機櫃有自己的 PDU 時看每一路的負載與「一路斷電時另一路要扛多少」）
  (ui/roscli.js)  MikroTik RouterOS 的終端機
  (ui/cxcli.js)   Aruba AOS-CX 的 CLI
  docker.js       容器：映像檔、bridge 網路、連接埠發佈（只綁 127.0.0.1、埠對錯會被重設）
  web.js          網站與 HTTPS 憑證：信任的 CA、有效期間（用戶端的時鐘）、SAN 與萬用字元
  dns.js          DNS 伺服器的記錄、TTL 與用戶端快取
  sim6.js         IPv6：SLAAC 與 DHCPv6（RA 的 M / O / A 旗標、relay、binding）、鄰居探索、靜態路由與 OSPFv3、IPv6 ACL、ICMPv6 / TCP / UDP
src/levels/   關卡定義：設備、初始設定、任務目標、提示、參考解法（index.js 把全部的關卡接起來，引擎測試用它；瀏覽器用 catalog.js 與產生出來的 manifest.js，打開一關才載入它所在的檔案；basics.js 是第 1 – 4 章最早的十二關，advanced.js 是第 5 – 8 章最早的那幾關，more.js 是一對一 NAT、光纖與距離、ARP 欺騙這些補充關卡，trouble.js 是故障排除章，maint.js 是維運章，voip.js 是語音與 QoS 章，routing.js 是進階路由章，ipv6.js 是 IPv6 章的補充，vpn2.js 是多站台 VPN，wireless.js 是無線控制器章，auto.js 是自動化章的前六關，cloud.js 是雲端章，virtual.js 是虛擬化章（vSwitch、VRF、容器），team.js 是 ESXi 的 NIC teaming，lb.js 是負載平衡器，stack.js 是交換器堆疊，mesh.js 是 Wi-Fi mesh，vpc.js 是 Nexus 的 vPC，tls.js 是 HTTPS 憑證，mtu.js 是 Jumbo Frame 與 PMTUD，redist.js 是路由重分配與政策路由，routing2.js 是 OSPF 的 stub / NSSA、iBGP、VRF 裡的 OSPF 與路由洩漏，tunnels.js 是 GRE、GRE over IPsec、VTI、DMVPN 與 NAT-T，ipv6b.js 是 AAAA 與雙協定、IPv6 經過 VPN，ha.js 是 BFD 與 GLBP，ops2.js 是 NetFlow 與 police，l2sec.js 是第二層的攻擊與防護（MAC flooding、雙重標籤、Storm Control、Private VLAN、RA Guard），resil.js / audit.js / trouble2.js 是各章的補充關卡，labs.js 是第 18 章封包實驗室（觀察題），dnsfwd.js 是 DNS 轉送器，expert.js 是第 19 章進階實作，expert2.js 是第 20 章的多工單情境，dcfabric.js 是第 21 章的前六關與第 22 章的前八關（資料中心與 GPU 叢集）；其他一兩關的檔案（sdwan.js、ucsimm.js、fgha.js…）檔名就是主題，每個檔的第一行註解寫著它是什麼）
src/data/     題庫、證照對照表、學習路線 (paths.js) 與知識庫（data/kb：每一類一個檔案，more.js、extra.js 是跨分類的補充，enrich.js / enrich2.js 是替早期的文章補上的內容，deep-*.js 是「深入了解」，context.js 是名詞連結的上下文規則，match.js 是名詞連結、觀念清單與搜尋）
src/scene/    three.js 場景、設備模型、網路線、無線涵蓋範圍與封包動畫
src/ui/       設定面板、終端機、CLI、任務面板、測驗、模擬考、故障演練、評分、自由模式與關卡編輯器、對話框；levels-menu.js 是關卡選單（章節導覽、搜尋、學習路線），devicons.js 是 2D 拓撲圖與 3D 標籤共用的設備圖示，topo2d.js 是 2D 拓撲圖
test/         對每個關卡套用參考解法，並用負面案例確認引擎真的會擋
scripts/      levels-manifest.mjs：產生關卡清單（延遲載入用）
e2e/          Playwright 瀏覽器端測試（用已安裝的 Chrome）
```

新增關卡：在 `src/levels/` 的 `LEVELS` 加一筆，寫好 `setup()`、`objectives` 與 `solve()`（觀察題的 `solve()` 要把答案填進 `s.answers`），
在 `src/data/certs.js` 補上對應的考試條目，執行 `npm run levels:manifest` 重新產生關卡清單，再跑 `npm test`。
補進既有章節的關卡要排在那一章的最後（`src/levels/index.js` 最後才放進清單），前面的關卡編號才不會變。

只驗「一開始不會過、照參考解法做完會過」不夠（2026-12-25 的逐關檢查在舊的關卡查到 130 項），寫目標時還要確認：

- 解法的每一處改動單獨還原，都要有目標不過；說明要求的每一條規範（最小權限、加密、備援的每一台）也要各有一個目標看著
- 正確但和參考解法不同的寫法也要過；「應該連不到」的原因要是這一關教的那一個，不是對方剛好沒開那個埠（故意只看服務有沒有開的，目標加上 `refuse: true`）
- 故障演練要把同一次故障該測的都測到（`also: [ … ]`）；DHCP 可以指定是誰發的、範圍（`server`、`range`）
- 提示說看得到的輸出，在那個時候真的打一次對照；提示與說明卡教的指令都要能用
