# LinkUp 規劃

最後更新：2026-12-23

這份文件只寫還要做的事：正在做的、排好要做的、等你決定的、暫時不做的。做好的功能在 [docs/status.md](docs/status.md)（功能總表），每個階段做了什麼在 [docs/history.md](docs/history.md)（實作紀錄），行為細節、指令與簡化的地方在 [docs/](docs/) 的其他文件。
開始做一項、做完一步、加新的項目時，都先更新這裡。

## 現況

| 項目 | 現況 |
| --- | --- |
| 正在做 | 第 67 階段：第 66 階段查到的 26 項（下面的 (m1) – (m27)；做好 12 項、拿掉 10 項，還剩 5 列） |
| 做好的 | 第 1 – 66 階段（第 66 階段是第 65 階段查到的 18 項，最後做的是 `nmcli connection up` 等連好才回來）、主機的 DHCP 用戶端改成 dhcpcd，見 [docs/history.md](docs/history.md) |
| 等你決定 | 做第 67 階段時查到的五項（下面的表，❓）：dig 的輸出選項與好幾個名稱、curl -v 的交握照伺服器的 TLS 版本、NX-OS 的 show ip arp、不遞迴的 BIND、nslookup / host 指定伺服器 |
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
4. 不在這裡的東西不做：做的時候發現要改到現有行為的，先寫成一列「❓ 等你決定」，同意了才做。只有會影響關卡、或玩家常用的指令的差異才寫；玩家幾乎不會注意到的輸出細節不寫也不做。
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

做第 66 階段（2026-12-23 做完，見 [docs/history.md](docs/history.md)）時查到、和真的不一樣的地方，你決定照建議做（2026-12-23）。照下面的順序做（服務與 curl、Cisco、dig 與 DNS、nmcli），每一步都附單元測試；瀏覽器端測試與文件在最後的收尾一起做。「做 (kN) 時查到的」的 (kN) 是第 66 階段的步驟編號；這一階段的編號用 (m)，跳過 l，免得跟關卡代號（l26 這些）搞混。2026-12-23 你決定拿掉關卡用不到的 10 項：(m6) SIP 的用戶端工具、(m9) – (m14) SNMP 與 Cisco 的細節、(m20) DNS 封包的 EDNS、(m21) nmcli 的 lo、(m24) nmcli 的 active path 編號（收尾時記到 docs/history.md）。

| 項目 | 狀態 | 要做的 | 份量 |
| --- | --- | --- | --- |
| (m22) 沒連上的 Wi-Fi 網卡 | ⬜ | 做 (k16) 時在瀏覽器看到的：筆電的 wlan0 沒有連上任何基地台時，遊戲的 `nmcli device` 印 `unavailable`；真的 NetworkManager 是 `disconnected`（30），只有關掉無線電（`nmcli radio wifi off`、rfkill）才是 `unavailable`。照真的改 | 小 |
| (m23) 只剩數字的主機名稱 | ⬜ | 做 (k16) 時在瀏覽器看到的：主機名稱是從設備的中文名字去掉非英數字得來的，12 台（l15 的訪客手機、l86 的 1201 / 1202 號房、l196 的備份伺服器、l219 的工程師 1 – 6）只剩下數字，提示字元變成 `user@1:~$`。改用設備的代號（bak1、eng1 這些） | 小 |
| (m25) journal 的 NetworkManager 欄位 | ⬜ | 做 (k18) 時查到的：logging.backend 是 journal 的時候，NetworkManager 的每一筆紀錄帶 NM_DEVICE、NM_CONNECTION 這些欄位（nmcli 啟用失敗的 Hint 就是叫你 `journalctl -xe NM_CONNECTION=<UUID> + NM_DEVICE=eth0`）；遊戲的 journal 沒有這些欄位，照 Hint 打會是 `-- No entries --`。補上（欄位名稱與哪些訊息帶哪些欄位先查證 nm-logging.c） | 小 |
| (m26) Wi-Fi 的 `nmcli connection up` | ⬜ | 做 (k18) 時查到的：Wi-Fi 的連線找不到基地台、密碼錯的時候，真的 `nmcli connection up` 會等到失敗，原因是 `The Wi-Fi network could not be found`、`Secrets were required, but not provided` 這些（等多久、確切的字要查證）；遊戲的 Wi-Fi 網卡沒有連上的時候照舊馬上印成功。照真的做（等多久、確切的字先查證） | 小 |
| dig 的輸出選項與好幾個名稱 | ❓ | 做 (m4) 時在瀏覽器上查到的：遊戲的 dig 只認得 `+short`，`+noall +answer`、`+nocmd`、`+nostats`、`+noquestion` 這些照樣印全部；`dig a.com b.com` 只查第一個（加 `+short` 也一樣）。真的 dig 9.18：`+noall +answer` 只印答案那幾行；一次好幾個名稱每一個都查（各自一段輸出，細節做的時候照 dig.c 查證）。建議：照 BIND 9.18 的 dig.c 做常用的輸出選項（+[no]all、+[no]answer、+[no]question、+[no]authority、+[no]additional、+[no]comments、+[no]cmd、+[no]stats）與好幾個名稱 | 中等 |
| curl -v 的交握照伺服器的 TLS 版本 | ❓ | 做 (m5) 時查到的：遊戲的 curl -v 一律印 TLS 1.3 的交握（`TLSv1.3 (IN), TLS handshake, Server hello`… 與 `SSL connection using TLSv1.3 / TLS_AES_256_GCM_SHA384 / X25519`，Wikipedia 是 TLS_AES_128_GCM_SHA256），連只有 TLS 1.0 – 1.2 的伺服器也是（RouterOS 的 www-ssl、2960-CX 的 IOS 網頁）；(m3) 的 NewSessionTicket 也跟著印在 TLS 1.3 的位置。docs/limits.md 也寫了「curl 的交握沒有 TLS 版本與加密套件的協商」；nmap 那邊已經照每家程式挑版本、加密套件、群組（nmap-srv.js 的 TLS_PROGS）。建議：curl 的交握也用同一份設定挑，TLS 1.2 照 OpenSSL 的訊息順序印（ServerKeyExchange、ServerHelloDone、ClientKeyExchange…，票在交握中間），細節做的時候用真的 curl 8.5.0 查證 | 中等 |
| NX-OS 的 show ip arp | ❓ | 做 (m7) 時查到的：遊戲的 Nexus 用 IOS 的格式；真的 NX-OS（ntc-templates 收的）開頭是 Flags 的說明、`IP ARP Table for context default`、`Total number of entries: 22`，欄位是 `Address         Age       MAC Address     Interface`，Age 寫成 `00:00:57`，而且只列學到的，不列自己的位址。EVPN 與資料中心的關卡會用到這個指令。建議：照實機改 | 小 |
| 不遞迴的 BIND | ❓ | 做 (m16) 時查到的：關卡裡沒有開轉送的內部 DNS（l69、l71、l74、l93、l148、l176）：問它自己區域以外的名稱（例如 `dig www.example.com`），真的 BIND 不替人遞迴就回 `REFUSED`（ping 是 Temporary failure in name resolution），遊戲是 NXDOMAIN（Name or service not known）；真的 nslookup 每次查詢還會先印一行 `;; Got recursion not available from 10.0.2.53`（nslookup.c 的 check_ra）。會影響玩家在這些關卡看到的錯誤訊息。建議：兩個都照真的做 | 小 |
| nslookup / host 指定伺服器 | ❓ | 做 (m15) 時查到的：`nslookup www.example.com 8.8.8.8`、`host www.example.com 8.8.8.8`（最後面寫要問哪一台）遊戲會忽略後面的伺服器，還是問 resolv.conf 的那一台，印出來的 Server 也是它。這是排除 DNS 問題很常用的寫法。建議：照真的問指定的那一台（host 前面多印 Using domain server: 那幾行） | 小 |
| (m27) 收尾 | ⬜ | 瀏覽器端測試、文件（features、cli、limits、status、history；history 記下拿掉的 10 項）、完整的測試、commit | 中等 |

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
