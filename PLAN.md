# LinkUp 規劃

最後更新：2026-12-23

這份文件只寫還要做的事：正在做的、排好要做的、等你決定的、暫時不做的。做好的功能在 [docs/status.md](docs/status.md)（功能總表），每個階段做了什麼在 [docs/history.md](docs/history.md)（實作紀錄），行為細節、指令與簡化的地方在 [docs/](docs/) 的其他文件。
開始做一項、做完一步、加新的項目時，都先更新這裡。

## 現況

| 項目 | 現況 |
| --- | --- |
| 正在做 | 第 67 階段：第 66 階段查到的 26 項（下面的 (m1) – (m27)） |
| 做好的 | 第 1 – 66 階段（第 66 階段是第 65 階段查到的 18 項，最後做的是 `nmcli connection up` 等連好才回來）、主機的 DHCP 用戶端改成 dhcpcd，見 [docs/history.md](docs/history.md) |
| 等你決定 | 做第 67 階段時查到的（下面的表，❓；現在沒有） |
| 暫時不做 | 遊戲系統的五項；dhcpcd 時查到的三項（⏸） |

## 目標與原則

讓玩家用和真實設備相同的操作（接線、圖形介面、命令列）把網路架起來、把壞掉的網路修好，學到的東西可以直接用在工作和證照考試上。

1. **貼近真實**：行為、預設值、計時器、錯誤訊息與指令語法都以真實設備為準。不得不簡化的地方要寫進 [docs/limits.md](docs/limits.md)，不能默默省略。
2. **一份設定、多種操作方式**：圖形介面、CLI、關卡的參考解法改的都是同一份設定，結果必須一致。
3. **失敗要說得出原因**：測試沒過時，要指出卡在哪一台設備、哪一層、為什麼。
4. **引擎不依賴瀏覽器**：`src/engine/` 的每一項行為都要能用 Node 測試，新功能要附測試。
5. **對照證照大綱**：關卡與題庫對應到 CCNA、Network+、Security+ 的條目，缺口要看得見。

## 這份文件的寫法

1. 「還要做的」一列一項，欄位固定是「項目｜狀態｜要做的｜份量」；大的項目先拆成好幾列再做。
2. 份量只寫相對的大小（小、中等、大），不寫時數。
3. 做完的那一列搬到 docs：功能總表（docs/status.md）、實作紀錄（docs/history.md）與對應的說明文件，不留在這裡。
4. 不在這裡的東西不做：做的時候發現要改到現有行為的，先寫成一列「❓ 等你決定」，同意了才做。
5. 空的格子寫「—」；指令與設定用 `等寬字`，表格裡的直線寫成 `\|`。

## 狀態圖例

| 標記 | 意思 |
| --- | --- |
| 🔨 | 正在做 |
| ⬜ | 排好了，還沒開始 |
| ❓ | 等你決定要不要做、怎麼做 |
| ⏸ | 暫時不做（依你的決定，之後再評估） |

## 還要做的

### 第 67 階段：第 66 階段查到的 26 項

做第 66 階段（2026-12-23 做完，見 [docs/history.md](docs/history.md)）時查到、和真的不一樣的地方，你決定照建議做（2026-12-23）。照下面的順序做（服務與 curl、Cisco 與 SNMP、dig 與 DNS、nmcli），每一步都附單元測試；瀏覽器端測試與文件在最後的收尾一起做。「做 (kN) 時查到的」的 (kN) 是第 66 階段的步驟編號；這一階段的編號用 (m)，跳過 l，免得跟關卡代號（l26 這些）搞混。

| 項目 | 狀態 | 要做的 | 份量 |
| --- | --- | --- | --- |
| (m6) SIP 的用戶端工具 | ⬜ | 做 (k9) 時查到的：Asterisk 的 endpoint 與 REGISTER 做好了，但遊戲裡沒有會註冊或帶帳號密碼的用戶端：nmap 的 sip-enum-users（REGISTER 一個一個分機試）、sip-brute（REGISTER 猜密碼）、SIPVicious 的 svwar 都還沒有，l95 也沒有真的電話。先做 nmap 的 sip-enum-users 與 sip-brute（照 sip.lua 與腳本的原始碼） | 中等 |
| (m7) IOS 的 show ip arp | ⬜ | 做 (k13) 時查到的：遊戲的 `show ip arp` 把 Loopback、Tunnel 的位址也列成 ARP 的項目，而且沒有最後的 Interface 欄；真的 IOS 只列跑 ARP 的介面（乙太網路、SVI、子介面）上的位址，每一列最後是介面名稱（`Internet  10.1.1.1  -  aabb.cc00.0100  ARPA   GigabitEthernet0/0`）。照實機改 | 小 |
| (m8) NX-OS 的 show version 開頭 | ⬜ | 做 (k10) 時查到的：遊戲的 Nexus 的 show version 是 `Cisco Nexus Operating System (NX-OS) Software`、`  NXOS: version …`、`  NXOS image file is: …` 再接 IOS 的 `Technical Support:` 那一行；真的 NX-OS 開頭是 `TAC support: http://www.cisco.com/tac`、Copyright（2002 起）與授權的說明，接著 Software 區塊（BIOS、NXOS 的版本、映像檔、編譯時間）、Hardware 區塊。查真的 10.3 的輸出再照著改 | 小 |
| (m9) Cisco 的 sysObjectID | ⬜ | 做 (k11) 時查到的：遊戲裡所有 Cisco 設備的 sysObjectID 都是 `enterprises.9.1`；真的每個機型不一樣（LibreNMS 收的：Catalyst 8300-1N1S 是 `9.1.2989`、Nexus 93180YC-FX3 是 `9.12.3.1.3.2193`、93240YC-FX2 是 `9.12.3.1.3.2010`），nmap 與網管軟體靠它認機型。照 CISCO-PRODUCTS-MIB 給每個型號查證過的值 | 小 |
| (m10) Catalyst 9800 的 sysDescr | ⬜ | 做 (k11) 時查到的：C9800（無線控制器）的 CDP 版本跟 Catalyst 8300 原本一樣是一行的 `Cisco IOS XE Software, Version 17.09.05a`，SNMP 的 sysDescr 更只是型號代號 `c9800`（它不算 IOS 的設備，走一般主機那一條）；真的兩個都是 IOS XE 的四行（軟體名稱是 C9800 的映像）。查實機的 sysDescr（LibreNMS 有 iosxe_c9800 的資料）再改 sysDescr 與 CDP | 小 |
| (m11) NX-OS 與 FortiGate 的 ifName / ifDescr | ⬜ | 做 (k12) 時查到的：Nexus 的實體埠在 ifName 也是 `Ethernet1/1`（跟 ifDescr 一樣；遊戲的 ifName 是 `Eth1/1`）；FortiGate 的是 `wan1`、`internal1` 這種介面名稱（遊戲用面板上的 `WAN1`、`1`）。照實機改 | 小 |
| (m12) IP-MIB 的計數器與新的表 | ⬜ | 做 (k13) 時查到的：真的 IOS XE 的 ip 群組還有 ipInReceives、ipInDelivers、ipOutRequests 等計數器（4.3 – 4.19、4.23）、ipv4InterfaceTable（4.28，每個介面的 ipv4InterfaceReasmMaxSize 18024、EnableStatus、RetransmitTime 14400000）、ipSystemStatsTable（4.31）；遊戲的代理沒有。計數器照遊戲裡經過設備的封包算，表照 9300 的 snmpwalk 補 | 中等 |
| (m13) NX-OS 與 FortiOS 的 IP-MIB | ⬜ | 做 (k13) 時查到的：IOS 的 ipForwarding、ipDefaultTTL、ipReasmTimeout 與 ipNetToMediaTable 查證過了，NX-OS（Nexus 9000）與 FortiOS 的沒有查到實機的值（LibreNMS 的 FortiGate 60F 只有 ipNetToPhysAddress 一欄）。先找實機的 snmpwalk：找到的照著做，找不到的部分寫回 PLAN（❓） | 小 |
| (m14) SNMP 的路由表 | ⬜ | 做 (k13) 時查到的：遊戲的代理沒有路由表。真的 IOS / IOS XE 有 RFC 1213 的 ipRouteTable（4.21）與 IP-FORWARD-MIB 的 inetCidrRouteTable（4.24.7；那台 9300 有 IPv6 的兩列），網管軟體（LibreNMS 的 route 模組）用後者。查到的資料只有沒開路由的 9300，欄位的值（ipRouteProto、ipRouteMetric1 等）要再找有開路由的實機 snmpwalk 查證。先找有開路由的實機 snmpwalk：找到的照著做，找不到的部分寫回 PLAN（❓） | 中等 |
| (m15) `dig @伺服器 -x` | ⬜ | 做 (k15) 時查到的：`dig -x <IP> @<伺服器>`（指定伺服器的反查）交給 ui/term-dns.js，那裡不認得 `-x`，把 IP 當成名稱查 A，印出 `192.168.1.80.  undefined  IN  A  192.168.1.80` 這種錯的東西；真的 dig 是向那台伺服器查 PTR。照真的做（向那台伺服器查 PTR） | 小 |
| (m16) dig 的兩個警告 | ⬜ | 做 (k15) 時讀 dig.c 查到的：名稱是 `.local` 的話 dig 在標頭先印 `;; WARNING: .local is reserved for Multicast DNS` 與 `;; You are currently testing what happens when an mDNS query is leaked to DNS`；問的伺服器不遞迴（flags 有 rd 沒有 ra，例如關卡裡只當權威的 BIND）印 `;; WARNING: recursion requested but not available`。遊戲都沒有印。照 dig.c 補上 | 小 |
| (m17) 沒有區域名稱的 DNS 伺服器 | ⬜ | 做 (k15) 時查到的：13 台 DNS 伺服器裡有 9 台（l69、l71、l74、l93、l120、l132、l148、l176、l178）的記錄沒有設區域名稱（dnsZone.origin），它們查得到的回答有 aa，查不到的 NXDOMAIN 卻沒有 aa、AUTHORITY 也沒有 SOA（真的 BIND 每一筆記錄都在某個 zone 裡，自己的區域查不到一定是 aa 加上那個區域的 SOA）。照記錄推出區域（名稱的最後兩段，例如 corp.local；PTR 是 /24 的反查區域），查不到的時候照那個區域回 aa 與 SOA | 小 |
| (m18) 一般 dig 的 NODATA 與 SERVFAIL | ⬜ | 做 (k15) 時在瀏覽器看到的：一般的 `dig <名稱>`（ui/terminal.js，問 resolv.conf 的伺服器）名稱存在但沒有那一種記錄（例如 l71 的 `dig www.corp.local aaaa`）印 `status: NXDOMAIN`，真的是 `NOERROR`、ANSWER 0（名稱是 CNAME 的話 ANSWER 是那一筆 CNAME），AUTHORITY 是區域的 SOA；伺服器回 SERVFAIL（例如 l212 簽章過期）印 `communications error to 8.8.8.8#53: timed out` 與 `no servers could be reached`，真的 dig 預設 +nofail，印 `status: SERVFAIL` 的回答（有 EDE 就帶著）。`dig @伺服器` 那一條已經是對的。照真的改 | 小 |
| (m19) dig 的 ad 旗標 | ⬜ | 做 (k15) 時量到的：dig 9.18 的查詢預設設 AD，Google、Cloudflare 對有簽章、驗證過的回答回 `ad`（例如 example.com：`flags: qr rd ra ad`），HiNet 不驗證不回；遊戲一般的 `dig <名稱>` 從來不印 ad（只有 `dig @伺服器 +dnssec` 那一條有）。照 resolver 與區域有沒有簽章補上 | 小 |
| (m20) DNS 封包的 EDNS | ⬜ | 做 (k15) 時查到的：真的 dig 的查詢帶 OPT（udp 1232、COOKIE），回答也帶伺服器的 OPT；遊戲的擷取裡 DNS 的查詢與回答都沒有 OPT（ADDITIONAL 0），所以 dig 印的 MSG SIZE 會比擷取裡的 DNS 長度多 OPT 那幾個位元組。擷取也照真的帶 OPT（systemd-resolved、nslookup、host 送的各自查證） | 中等 |
| (m21) nmcli 的 lo | ⬜ | 做 (k16)、(k17) 時讀 devices.c 查到的：NetworkManager 1.42 之後 `lo` 有一個外部的連線，`nmcli connection show` 也列得出來（`lo  <UUID>  loopback  lo`，排在 netplan-eth0 這些後面）；沒有指定介面的 `nmcli device show` 會列出所有的裝置（nmc_get_devices_sorted），NetworkManager 1.42 之後 `lo` 也在（GENERAL.TYPE loopback、GENERAL.STATE 100 (connected (externally))、IP4.ADDRESS[1] 127.0.0.1/8、IP6.ADDRESS[1] ::1/128 這些）；遊戲只列網卡，`nmcli device show lo` 也是 `Error: Device 'lo' not found.`，`nmcli connection show` 也沒有 lo。補上 `lo`（欄位、值與 UUID 先查證） | 小 |
| (m22) 沒連上的 Wi-Fi 網卡 | ⬜ | 做 (k16) 時在瀏覽器看到的：筆電的 wlan0 沒有連上任何基地台時，遊戲的 `nmcli device` 印 `unavailable`；真的 NetworkManager 是 `disconnected`（30），只有關掉無線電（`nmcli radio wifi off`、rfkill）才是 `unavailable`。另外 Ubuntu 的 wpa_supplicant 支援 P2P 的網卡還會多一個 `p2p-dev-wlan0  wifi-p2p  disconnected  --`（跟驅動有關，要查證）。照真的改（p2p-dev 先查證） | 小 |
| (m23) 只剩數字的主機名稱 | ⬜ | 做 (k16) 時在瀏覽器看到的：主機名稱是從設備的中文名字去掉非英數字得來的，12 台（l15 的訪客手機、l86 的 1201 / 1202 號房、l196 的備份伺服器、l219 的工程師 1 – 6）只剩下數字，提示字元變成 `user@1:~$`。改用設備的代號（bak1、eng1 這些） | 小 |
| (m24) nmcli 的 D-Bus active path 編號 | ⬜ | 做 (k18) 時查到的：每一次啟用（開機、每一次自動重試、每一次 `nmcli connection up`）NetworkManager 都產生新的 ActiveConnection 物件，編號一直加（`/org/freedesktop/NetworkManager/ActiveConnection/7` 這種）；遊戲一律是 2 加上網卡的順序。照啟用的次數算 | 小 |
| (m25) journal 的 NetworkManager 欄位 | ⬜ | 做 (k18) 時查到的：logging.backend 是 journal 的時候，NetworkManager 的每一筆紀錄帶 NM_DEVICE、NM_CONNECTION 這些欄位（nmcli 啟用失敗的 Hint 就是叫你 `journalctl -xe NM_CONNECTION=<UUID> + NM_DEVICE=eth0`）；遊戲的 journal 沒有這些欄位，照 Hint 打會是 `-- No entries --`。補上（欄位名稱與哪些訊息帶哪些欄位先查證 nm-logging.c） | 小 |
| (m26) Wi-Fi 的 `nmcli connection up` | ⬜ | 做 (k18) 時查到的：Wi-Fi 的連線找不到基地台、密碼錯的時候，真的 `nmcli connection up` 會等到失敗，原因是 `The Wi-Fi network could not be found`、`Secrets were required, but not provided` 這些（等多久、確切的字要查證）；遊戲的 Wi-Fi 網卡沒有連上的時候照舊馬上印成功。照真的做（等多久、確切的字先查證） | 小 |
| vsftpd 的 PORT 最後多一個逗號 | ❓ | 做 (m1) 時讀 ipaddrparse.c 查到的：vsf_sysutil_parse_uchar_string_sep 只要求前五段後面還有東西、第六段後面沒有東西，所以 `PORT 10,0,99,10,4,1,`（最後多一個逗號）真的 vsftpd 收（200）；遊戲照逗號切成六段，多一個逗號就是 `500 Illegal PORT command.`。要不要照原始碼改？ | 小 |
| 其他語言的 Wikipedia | ❓ | 做 (m4) 時查到的：zh.wikipedia.org（台灣的玩家最可能打的）、ja、de… 真的也都是 `CNAME dyna.wikimedia.org`（TTL 86400），遊戲沒有這些名稱（查不到）。zh 的 MediaWiki 有字詞轉換：`/` 轉到 `/wiki/Wikipedia:%E9%A6%96%E9%A1%B5`、`/wiki/路由器` 是 200（`content-language: zh`、`vary` 多了 `Accept-Language`）、`/zh-tw/…` 這些變體路徑用 `s-maxage=3600`、不分 User-Agent，`content-security-policy-report-only` 少了 spenden.wikimedia.de。另外 wikipedia.org 本身真的還有 MX、NS、TXT，遊戲只有 A / AAAA。建議：加上 zh.wikipedia.org（`/wiki/` 與 `/zh-tw/` 這些變體路徑、繁簡標題都對到同一篇），其他語言先不做 | 中等 |
| dig 的輸出選項與好幾個名稱 | ❓ | 做 (m4) 時在瀏覽器上查到的：遊戲的 dig 只認得 `+short`，`+noall +answer`、`+nocmd`、`+nostats`、`+noquestion` 這些照樣印全部；`dig a.com b.com` 只查第一個（加 `+short` 也一樣）。真的 dig 9.18：`+noall +answer` 只印答案那幾行；一次好幾個名稱每一個都查（各自一段輸出，細節做的時候照 dig.c 查證）。建議：照 BIND 9.18 的 dig.c 做常用的輸出選項（+[no]all、+[no]answer、+[no]question、+[no]authority、+[no]additional、+[no]comments、+[no]cmd、+[no]stats）與好幾個名稱 | 中等 |
| curl -v 的 Certificate level | ❓ | 做 (m5) 時用真的 curl 8.5.0 查到的：`*  SSL certificate verify ok.` 後面每一層憑證一行 `*   Certificate level 0: Public key type EC/prime256v1 (256/128 Bits/secBits), signed using ecdsa-with-SHA384`（lib/vtls/openssl.c 的 infof_certstack，OpenSSL 3 才有），遊戲沒有印。建議：照 infof_certstack 印（金鑰的種類與長度、簽章演算法照遊戲的憑證鏈） | 小 |
| curl -v 的 [n bytes data] | ❓ | 做 (m5) 時用真的 curl 8.5.0 查到的：輸出不是終端機的時候（`-o 檔案`、`-o /dev/null`、接在管線裡），`-v` 的每一段資料印一行 `} [512 bytes data]`（送出）或 `{ [122 bytes data]`（收到）（src/tool_cb_dbg.c：config->isatty 只有輸出到終端機才是真的），TLS 的每一筆紀錄先印 5 個位元組的標頭再印內容的長度；遊戲一律不印。建議：照 tool_cb_dbg.c 做，長度照遊戲的 TLS 紀錄與 HTTP 的內容 | 中等 |
| Wikipedia 沒有 User-Agent 的 403 | ❓ | 做 (m5) 時用真的 curl 8.5.0 查到的：2026-12-23 不送 User-Agent 連 https://www.wikipedia.org/wiki/DNS，HTTP/1.1 的 403 沒有 `connection: close`，連線也沒有關（`* Connection #0 to host www.wikipedia.org left intact`）；遊戲的 403 有 `connection: close`、印 Closing connection（Host 不對的 400 有 connection: close，遊戲是對的）。建議：403 拿掉 connection: close、不關連線 | 小 |
| curl -v 的交握照伺服器的 TLS 版本 | ❓ | 做 (m5) 時查到的：遊戲的 curl -v 一律印 TLS 1.3 的交握（`TLSv1.3 (IN), TLS handshake, Server hello`… 與 `SSL connection using TLSv1.3 / TLS_AES_256_GCM_SHA384 / X25519`，Wikipedia 是 TLS_AES_128_GCM_SHA256），連只有 TLS 1.0 – 1.2 的伺服器也是（RouterOS 的 www-ssl、2960-CX 的 IOS 網頁）；(m3) 的 NewSessionTicket 也跟著印在 TLS 1.3 的位置。docs/limits.md 也寫了「curl 的交握沒有 TLS 版本與加密套件的協商」；nmap 那邊已經照每家程式挑版本、加密套件、群組（nmap-srv.js 的 TLS_PROGS）。建議：curl 的交握也用同一份設定挑，TLS 1.2 照 OpenSSL 的訊息順序印（ServerKeyExchange、ServerHelloDone、ClientKeyExchange…，票在交握中間），細節做的時候用真的 curl 8.5.0 查證 | 中等 |
| (m27) 收尾 | ⬜ | 瀏覽器端測試、文件（features、cli、limits、status、history）、完整的測試、commit | 中等 |

### 關卡

目前沒有規劃中的關卡。要加新關卡時，引擎得先有對應的功能；怎麼加、編號的規則見 [docs/development.md](docs/development.md)。

### 暫時不做

| 項目 | 狀態 | 要做的 | 份量 |
| --- | --- | --- | --- |
| 遊戲系統 | ⏸ | 成就；預算與採購（依需求挑設備，有成本限制）；帳號與雲端存檔；多人（協作，或紅隊藍隊對抗）；關卡編輯器補齊（學習卡、已知資訊、設定檢查目標） | — |
| 歸還之後 NetworkManager 不會再要位址 | ⏸ | 做 dhcpcd 時查到的（以前的 `dhclient -r` 就這樣）：`sudo dhcpcd -k` 歸還之後，`sudo nmcli connection up netplan-eth0`、拔掉再接上網路線、重新開機都不會讓這台再要位址（網卡上記著「已經歸還」，只有再跑一次 dhcpcd 才清掉）；真的 NetworkManager 重新啟用連線或開機時會自己再要。你決定先不做（2026-12-21） | 小 |
| dhcpcd 第二次執行先試舊租約 | ⏸ | 做 dhcpcd 時查到的：真的 dhcpcd 把租約存在 `/var/lib/dhcpcd/eth0.lease`，下次執行（重新開機之後也一樣）先用舊租約 INIT-REBOOT：印 `rebinding lease of …`，沒有 `soliciting` 與 `offered`；模擬現在每次都從 DISCOVER 開始（寫在 limits.md）。你決定先不做（2026-12-21） | 小 |
| 自由模式的關卡名稱偶爾沒存到 | ⏸ | 做 dhcpcd 時查到的：完整的瀏覽器端測試（2026-12-19）裡，自由模式那一個測試（e2e/modes.spec.mjs，填了關卡名稱按 Tab）有一次重跑才過：名稱沒存到，一直顯示「還不能做成關卡」；單獨重跑 6 次都過。猜是任務面板剛好重新繪製，把正在打字的輸入框換掉了（還沒查證；如果是，真的玩家打到一半也會被清掉）。你決定先不做（2026-12-21） | 小 |

範圍的調整（2026-11-22）：遊戲系統還沒做完的項目暫時不做；手機與平板、多語系、無障礙、淺色主題不在規劃內。
