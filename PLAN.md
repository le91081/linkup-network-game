# LinkUp 規劃

最後更新：2026-12-19

這份文件只寫還要做的事：正在做的、排好要做的、等你決定的、暫時不做的。做好的功能在 [docs/status.md](docs/status.md)（功能總表），每個階段做了什麼在 [docs/history.md](docs/history.md)（實作紀錄），行為細節、指令與簡化的地方在 [docs/](docs/) 的其他文件。
開始做一項、做完一步、加新的項目時，都先更新這裡。

## 現況

| 項目 | 現況 |
| --- | --- |
| 正在做 | 第 64 階段（模擬更接近真的設備）的主機終端機：`nmap` 的腳本，下一步是 (f4c) 其他的 TLS 腳本 |
| 做好的 | 第 1 – 63 階段；第 64 階段做好的部分（主機的 `lsof`，`nmap` 的掃描、-sV、-O、--traceroute 與 (f1) – (f4b) 的腳本）、主機的 DHCP 用戶端改成 dhcpcd見 [docs/history.md](docs/history.md) |
| 等你決定 | 沒有 DHCP 時的 169.254、歸還之後 NetworkManager 不會再要位址、dhcpcd 第二次執行先試舊租約、自由模式的關卡名稱偶爾沒存到、dhcpcd 的瀏覽器端測試偶爾失敗、STARTTLS（見下面的表） |
| 暫時不做 | 遊戲系統的五項（⏸） |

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

### 主機的 DHCP 用戶端

改成 dhcpcd 10.0.6 的 (h1) – (h4) 做好了（[docs/history.md](docs/history.md)）；下面是做的時候查到、要改到現有行為的，等你決定。

| 項目 | 狀態 | 要做的 | 份量 |
| --- | --- | --- | --- |
| 沒有 DHCP 時的 169.254 | ❓ | 做 dhcpcd 時查到的：DHCP 失敗的主機現在自己用 169.254（APIPA，Windows 的作法，`sim.js`）；Ubuntu 的 NetworkManager（`ipv4.method auto`）預設不設 IPv4LL（要先查證）。要不要照它改（會改到現有的行為與關卡的說明） | 中等 |
| 歸還之後 NetworkManager 不會再要位址 | ❓ | 做 dhcpcd 時查到的（以前的 `dhclient -r` 就這樣）：`sudo dhcpcd -k` 歸還之後，`sudo nmcli connection up eth0`、拔掉再接上網路線、重新開機都不會讓這台再要位址（網卡上記著「已經歸還」，只有再跑一次 dhcpcd 才清掉）；真的 NetworkManager 重新啟用連線或開機時會自己再要。要不要改成這三種情況也會再要 | 小 |
| dhcpcd 第二次執行先試舊租約 | ❓ | 做 dhcpcd 時查到的：真的 dhcpcd 把租約存在 `/var/lib/dhcpcd/eth0.lease`，下次執行（重新開機之後也一樣）先用舊租約 INIT-REBOOT：印 `rebinding lease of …`，沒有 `soliciting` 與 `offered`；模擬現在每次都從 DISCOVER 開始（寫在 limits.md）。要不要做 | 小 |
| 自由模式的關卡名稱偶爾沒存到 | ❓ | 做 dhcpcd 時查到的：完整的瀏覽器端測試（2026-12-19）裡，自由模式那一個測試（e2e/modes.spec.mjs，填了關卡名稱按 Tab）有一次重跑才過：名稱沒存到，一直顯示「還不能做成關卡」；單獨重跑 6 次都過。猜是任務面板剛好重新繪製，把正在打字的輸入框換掉了（還沒查證；如果是，真的玩家打到一半也會被清掉）。要不要查、要不要修 | 小 |
| dhcpcd 的瀏覽器端測試偶爾失敗 | ❓ | 做 (f4b) 時查到的：完整的瀏覽器端測試（2026-12-19）裡，dhcpcd 那一個測試（e2e/ui-stage64.spec.mjs）第一次失敗、重試才過。原因是測試打 `sudo dhcpcd eth0` 之前沒有暫停模擬：模擬時鐘照真實時間在走，機器忙的時候，檢查「還沒拿到租約」之前位址已經拿到了。遊戲本身沒有問題。要改的話，在那一步之前先暫停（`window.linkup.paused = true`，別的測試也是這樣寫），之後一樣用 tick 推時間；只改測試 | 小 |

### 第 64 階段：主機的終端機

`nmap` 照 Ubuntu 24.04 的 nmap 7.94（7.94+git20230807）的原始碼。照下面的順序做，每一步都附單元測試；瀏覽器端測試與文件在最後的收尾一起做。

| 項目 | 狀態 | 要做的 | 份量 |
| --- | --- | --- | --- |
| (f4c) 其他的 TLS 腳本 | ⬜ | ip-https-discover、sstp-discover（伺服器怎麼處理那個超大的 Content-Length）；所有 TLS 腳本的規則都用真的 shortport.ssl（沒有 -sV 時對每個開著的埠試 TLS） | 小 |
| STARTTLS | ❓ | 25 / 587 這類要先 STARTTLS 的埠，ssl-cert 對到的時候現在只提示一行「還沒做」；要不要照 sslcert.lua 的 STARTTLS（SMTP、IMAP、POP3、LDAP、FTP…）做，之後再問你 | — |
| (f5) 其他服務的腳本 | ⬜ | ftp-anon / ftp-syst、smtp-commands、mysql-info、dns-nsid / dns-recursion、ntp-info、rtsp-methods、sip-methods、snmp-sysdescr 等（`rpcinfo` 已經在 (c3a3) 做好） | 中等 |
| (f6) 主機腳本 | ⬜ | smb2-security-mode、smb2-time、smb-os-discovery、nbstat、clock-skew | 小到中等 |
| (g) 其他選項 | ⬜ | `--iflist`、`-sN` / `-sF` / `-sX`、`--stats-every` | 小 |
| 收尾 | ⬜ | `lsof` 與 `nmap` 的瀏覽器端測試；docs/features.md 與 docs/limits.md 的說明；docs/status.md 第 4 節的表格加上這兩項、docs/history.md 第 64 列補上；完整的測試、commit | 中等 |

### 關卡

目前沒有規劃中的關卡。要加新關卡時，引擎得先有對應的功能；怎麼加、編號的規則見 [docs/development.md](docs/development.md)。

### 暫時不做

| 項目 | 狀態 | 要做的 | 份量 |
| --- | --- | --- | --- |
| 遊戲系統 | ⏸ | 成就；預算與採購（依需求挑設備，有成本限制）；帳號與雲端存檔；多人（協作，或紅隊藍隊對抗）；關卡編輯器補齊（學習卡、已知資訊、設定檢查目標） | — |

範圍的調整（2026-11-22）：遊戲系統還沒做完的項目暫時不做；手機與平板、多語系、無障礙、淺色主題不在規劃內。
