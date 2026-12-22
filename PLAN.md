# LinkUp 規劃

最後更新：2026-12-22

這份文件只寫還要做的事：正在做的、排好要做的、等你決定的、暫時不做的。做好的功能在 [docs/status.md](docs/status.md)（功能總表），每個階段做了什麼在 [docs/history.md](docs/history.md)（實作紀錄），行為細節、指令與簡化的地方在 [docs/](docs/) 的其他文件。
開始做一項、做完一步、加新的項目時，都先更新這裡。

## 現況

| 項目 | 現況 |
| --- | --- |
| 正在做 | 第 66 階段：第 65 階段查到的 18 項（下面的 (k1) – (k19)） |
| 做好的 | 第 1 – 65 階段（第 65 階段是第 64 階段查到的 18 項，最後做的是 NetworkManager 要不到位址時的重試）、主機的 DHCP 用戶端改成 dhcpcd，見 [docs/history.md](docs/history.md) |
| 等你決定 | 做第 66 階段時查到的（下面的表，❓） |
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

### 第 66 階段：第 65 階段查到的 18 項

做第 65 階段（2026-12-22 做完，見 [docs/history.md](docs/history.md)）時查到、和真的不一樣的地方，你決定照建議做（2026-12-22）。照下面的順序做，每一步都附單元測試；瀏覽器端測試與文件在最後的收尾一起做。「做 (jN) 時查到的」的 (jN) 是第 65 階段的步驟編號。

| 項目 | 狀態 | 要做的 | 份量 |
| --- | --- | --- | --- |
| (k15) `dig` 的輸出補齊 | ⬜ | 做 (j19) 在瀏覽器上試 `dig www.wikipedia.org` 時查到的（BIND 9.18 的 dig.c）：真的 dig 最後一行一定是 `;; MSG SIZE  rcvd: <位元組>`，遊戲沒有；flags 那一行寫 `ADDITIONAL: 1`（EDNS 的 OPT），但沒有印 `;; OPT PSEUDOSECTION:` 與 `; EDNS: version: 0, flags:; udp: …`；NXDOMAIN 沒有 AUTHORITY 的 SOA；`;; WHEN:` 的日期照 ctime 寫成 `Jan  5`，9.18 是 strftime 的 `%d`（`Jan 05`，要查證）。照 9.18 補齊（訊息大小照遊戲組的封包算） | 小 |
| (k16) `nmcli device` 的排列順序 | ⬜ | 做 (j18) 時想到的（還要查證 nmcli 的 devices.c）：nmcli 的裝置清單好像是照狀態排（connected 在前面），網卡要不到位址的時候 `lo` 應該排在 `eth0` 前面；遊戲一律網卡在前、`lo` 最後。查證 nmcli 的原始碼之後照真的排（查到遊戲已經對了就只記下來） | 小 |
| (k17) nmcli 的連線名稱 | ⬜ | 做 (j18) 時查到的：Ubuntu 24.04 用 netplan 設定的網卡，NetworkManager 的連線叫 `netplan-eth0`（journal 裡已經是這個名稱），遊戲的 `nmcli connection show`、`nmcli device` 的 CONNECTION 與 `nmcli connection up` 用的是 `eth0`。連線名稱改成 `netplan-eth0`（`eth0` 照樣認得、說明提醒）；UUID 跟 journal 用同一個 | 小 |
| (k18) `nmcli connection up` 等連好才回來 | ⬜ | 做 (j18) 時查到的：真的 `nmcli connection up` 會等到這一次啟用完成（預設 `--wait` 90 秒）才印 `Connection successfully activated`；DHCP 要不到的話逾時之後印 `Error: Connection activation failed: …` 的錯誤（確切的字與結束狀態要查證）。遊戲一律馬上印成功。先查證錯誤訊息與結束狀態，再照真的等（模擬時鐘），Ctrl+C 中斷 | 中等 |
| vsftpd 的 P@SW 與 EPRT | ❓ | 做 (k5) 時查到的（vsftpd 3.0 的 postlogin.c）：`P@SW` 是 PASV 的別名（同一個分支，EPSV ALL 之後不在 550 的清單裡，回 `500 Unknown command.`）；EPRT 走 handle_eprt（不看 epsv_all，成功是 `200 EPRT command successful. Consider using EPSV.`）。nmap 的 vsftpd 模型兩個都回 `500 Unknown command.`。建議：照原始碼補上（EPRT 的檢查照 handle_eprt 查證） | 小 |
| Postfix 一行太長 | ❓ | 做 (k6) 時查到的（Postfix 3.8.6 的 smtpd_chat.c 的 smtpd_chat_query_limit）：超過 line_length_limit 的一行不回錯誤、不算次數，前面的部分照一般的指令處理、後面的丟掉（記一筆 warning：request longer than）；遊戲的 Postfix 模型回 `500 5.5.0 Error: line too long`。建議：照原始碼改（smtp_get 的 SKIP 與 limit 的值再查證） | 小 |
| SIP 的用戶端工具 | ❓ | 做 (k9) 時查到的：Asterisk 的 endpoint 與 REGISTER 做好了，但遊戲裡沒有會註冊或帶帳號密碼的用戶端：nmap 的 sip-enum-users（REGISTER 一個一個分機試）、sip-brute（REGISTER 猜密碼）、SIPVicious 的 svwar 都還沒有，l95 也沒有真的電話。建議：先做 nmap 的 sip-enum-users 與 sip-brute（照 sip.lua 與腳本的原始碼） | 中等 |
| NX-OS 的 show version 開頭 | ❓ | 做 (k10) 時查到的：遊戲的 Nexus 的 show version 是 `Cisco Nexus Operating System (NX-OS) Software`、`  NXOS: version …`、`  NXOS image file is: …` 再接 IOS 的 `Technical Support:` 那一行；真的 NX-OS 開頭是 `TAC support: http://www.cisco.com/tac`、Copyright（2002 起）與授權的說明，接著 Software 區塊（BIOS、NXOS 的版本、映像檔、編譯時間）、Hardware 區塊。建議：查真的 10.3 的輸出再照著改 | 小 |
| Cisco 的 sysObjectID | ❓ | 做 (k11) 時查到的：遊戲裡所有 Cisco 設備的 sysObjectID 都是 `enterprises.9.1`；真的每個機型不一樣（LibreNMS 收的：Catalyst 8300-1N1S 是 `9.1.2989`、Nexus 93180YC-FX3 是 `9.12.3.1.3.2193`、93240YC-FX2 是 `9.12.3.1.3.2010`），nmap 與網管軟體靠它認機型。建議：照 CISCO-PRODUCTS-MIB 給每個型號查證過的值 | 小 |
| Catalyst 9800 的 sysDescr | ❓ | 做 (k11) 時查到的：C9800（無線控制器）的 CDP 版本跟 Catalyst 8300 原本一樣是一行的 `Cisco IOS XE Software, Version 17.09.05a`，SNMP 的 sysDescr 更只是型號代號 `c9800`（它不算 IOS 的設備，走一般主機那一條）；真的兩個都是 IOS XE 的四行（軟體名稱是 C9800 的映像）。建議：查實機的 sysDescr（LibreNMS 有 iosxe_c9800 的資料）再改 sysDescr 與 CDP | 小 |
| NX-OS 與 FortiGate 的 ifName / ifDescr | ❓ | 做 (k12) 時查到的：Nexus 的實體埠在 ifName 也是 `Ethernet1/1`（跟 ifDescr 一樣；遊戲的 ifName 是 `Eth1/1`）；FortiGate 的是 `wan1`、`internal1` 這種介面名稱（遊戲用面板上的 `WAN1`、`1`）。建議：照實機改 | 小 |
| SNMP 的路由表 | ❓ | 做 (k13) 時查到的：遊戲的代理沒有路由表。真的 IOS / IOS XE 有 RFC 1213 的 ipRouteTable（4.21）與 IP-FORWARD-MIB 的 inetCidrRouteTable（4.24.7；那台 9300 有 IPv6 的兩列），網管軟體（LibreNMS 的 route 模組）用後者。查到的資料只有沒開路由的 9300，欄位的值（ipRouteProto、ipRouteMetric1 等）要再找有開路由的實機 snmpwalk 查證。建議：查到再做 | 中等 |
| NX-OS 與 FortiOS 的 IP-MIB | ❓ | 做 (k13) 時查到的：IOS 的 ipForwarding、ipDefaultTTL、ipReasmTimeout 與 ipNetToMediaTable 查證過了，NX-OS（Nexus 9000）與 FortiOS 的沒有查到實機的值（LibreNMS 的 FortiGate 60F 只有 ipNetToPhysAddress 一欄）。建議：查到實機的 snmpwalk 再做 | 小 |
| IP-MIB 的計數器與新的表 | ❓ | 做 (k13) 時查到的：真的 IOS XE 的 ip 群組還有 ipInReceives、ipInDelivers、ipOutRequests 等計數器（4.3 – 4.19、4.23）、ipv4InterfaceTable（4.28，每個介面的 ipv4InterfaceReasmMaxSize 18024、EnableStatus、RetransmitTime 14400000）、ipSystemStatsTable（4.31）；遊戲的代理沒有。建議：計數器照遊戲裡經過設備的封包算，表照 9300 的 snmpwalk 補 | 中等 |
| IOS 的 show ip arp | ❓ | 做 (k13) 時查到的：遊戲的 `show ip arp` 把 Loopback、Tunnel 的位址也列成 ARP 的項目，而且沒有最後的 Interface 欄；真的 IOS 只列跑 ARP 的介面（乙太網路、SVI、子介面）上的位址，每一列最後是介面名稱（`Internet  10.1.1.1  -  aabb.cc00.0100  ARPA   GigabitEthernet0/0`）。建議：照實機改 | 小 |
| curl 的 HTTP/2 | ❓ | 做 (k14) 時查到的：真的 curl 8.5 連 https://www.wikipedia.org 會用 ALPN 談成 h2（`* ALPN: server accepted h2`、`* using HTTP/2`、`[HTTP/2] [1] …` 那幾行、`> GET / HTTP/2`、回應是 `HTTP/2 200`），遊戲的 curl 一律是 HTTP/1.1（`--http2`、`--http1.1` 也沒有差別）。要不要做 curl 的 HTTP/2（只有 ALPN 有 h2 的伺服器才會用到，遊戲裡目前只有 Wikipedia 與網際網路上的範例網站）？ | 中等 |
| Wikipedia 的其他名稱 | ❓ | 做 (k14) 時查到的：www.wikipedia.org 首頁以外的路徑會轉到 `https://en.wikipedia.org/…`，但遊戲的 DNS 沒有 en.wikipedia.org（真的也是 CNAME 到 dyna.wikimedia.org、同一個位址），`curl -L` 會查不到名稱。要不要加上 en.wikipedia.org 等名稱與文章頁的回應？ | 小 |
| curl -v 的 NewSessionTicket | ❓ | 做 (k14) 時查到的：真的 curl（OpenSSL 3）連 TLS 1.3 的網站，送出要求之後會印伺服器送來的 session ticket（`* TLSv1.3 (IN), TLS handshake, Newsession Ticket (4):`，OpenSSL 的伺服器預設送兩張，Wikimedia 也是兩張）；遊戲的 curl -v 不管連哪個網站都沒有這幾行。要不要照伺服器送幾張補上？ | 小 |
| (k19) 收尾 | ⬜ | 瀏覽器端測試、文件（features、cli、limits、status、history）、完整的測試、commit | 中等 |

### 關卡

目前沒有規劃中的關卡。要加新關卡時，引擎得先有對應的功能；怎麼加、編號的規則見 [docs/development.md](docs/development.md)。

### 暫時不做

| 項目 | 狀態 | 要做的 | 份量 |
| --- | --- | --- | --- |
| 遊戲系統 | ⏸ | 成就；預算與採購（依需求挑設備，有成本限制）；帳號與雲端存檔；多人（協作，或紅隊藍隊對抗）；關卡編輯器補齊（學習卡、已知資訊、設定檢查目標） | — |
| 歸還之後 NetworkManager 不會再要位址 | ⏸ | 做 dhcpcd 時查到的（以前的 `dhclient -r` 就這樣）：`sudo dhcpcd -k` 歸還之後，`sudo nmcli connection up eth0`、拔掉再接上網路線、重新開機都不會讓這台再要位址（網卡上記著「已經歸還」，只有再跑一次 dhcpcd 才清掉）；真的 NetworkManager 重新啟用連線或開機時會自己再要。你決定先不做（2026-12-21） | 小 |
| dhcpcd 第二次執行先試舊租約 | ⏸ | 做 dhcpcd 時查到的：真的 dhcpcd 把租約存在 `/var/lib/dhcpcd/eth0.lease`，下次執行（重新開機之後也一樣）先用舊租約 INIT-REBOOT：印 `rebinding lease of …`，沒有 `soliciting` 與 `offered`；模擬現在每次都從 DISCOVER 開始（寫在 limits.md）。你決定先不做（2026-12-21） | 小 |
| 自由模式的關卡名稱偶爾沒存到 | ⏸ | 做 dhcpcd 時查到的：完整的瀏覽器端測試（2026-12-19）裡，自由模式那一個測試（e2e/modes.spec.mjs，填了關卡名稱按 Tab）有一次重跑才過：名稱沒存到，一直顯示「還不能做成關卡」；單獨重跑 6 次都過。猜是任務面板剛好重新繪製，把正在打字的輸入框換掉了（還沒查證；如果是，真的玩家打到一半也會被清掉）。你決定先不做（2026-12-21） | 小 |

範圍的調整（2026-11-22）：遊戲系統還沒做完的項目暫時不做；手機與平板、多語系、無障礙、淺色主題不在規劃內。
