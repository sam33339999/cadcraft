# 檔案庫整合：在自己的檔案庫裡用 CadCraft 開啟、儲存圖面

> 概念驗證（proof of concept），不是上游 CadCraft 的一部分。2026-11-30 以 CadCraft 0.12（`dev` 分支）驗證。

目標是做到類似 OnlyOffice 的整合：使用者在檔案庫點擊 `plan.dwg`，用 CadCraft 開啟、編輯，按 Ctrl+S 直接存回檔案庫，
不會跳出下載。**CadCraft 本身的程式碼完全不用修改。**

## 原理

CadCraft 讀寫檔案只透過 `app/host.js`。頁面上如果有 `window.cadcraftDesktop` 這個物件，CadCraft 就會改用它讀寫檔案，
存檔會直接寫回原檔。桌面版 CadCraft Studio 就是靠這個運作的（`app/host.js` 開頭的說明）。

`cc-bridge.js` 自己建立這個物件，把讀寫轉成呼叫檔案庫的 HTTP API。CadCraft 會以為自己在 Studio 裡，所以：

- 開檔、存檔都走檔案庫；
- 原本只有 Studio 才有的**鎖定功能**也會啟用：開檔時在旁邊建立 `<檔名>.cclock`，其他人再打開同一個檔案時，
  會看到「某某人正在編輯」，可以選擇唯讀開啟（`app/drawing-lock-ui.js`）。

```
檔案庫頁面 ──點擊 plan.dwg──▶ /cadcraft/?file=/projects/plan.dwg
                                   │
             index.html 先載入 cc-bridge.js（建立 window.cadcraftDesktop）
                                   │
                    CadCraft 啟動，呼叫 launchFiles() → readFile()
                                   │
                    Ctrl+S → writeFile() → PUT /api/fs（帶 If-Match）
```

## 檔案

| 檔案 | 用途 |
|---|---|
| `cc-bridge.js` | 橋接腳本：接**自己寫的**檔案庫（API 格式見檔案開頭，要依你的 API 修改） |
| `cc-bridge-webdav.js` | 橋接腳本：接**支援 WebDAV 的現成檔案庫**（Nextcloud、ownCloud、Seafile、NAS…），見下方「WebDAV 版」 |
| `server.mjs` | 範例檔案庫：提供 CadCraft 頁面（自動插入橋接腳本）和檔案 API，存放在一個資料夾裡。沒有登入和權限控管，只是示範 |
| `proxy.mjs` | 測試用的「前門」：把 CadCraft 頁面（資料夾或 `--edition-url` 的 Go 單一執行檔）和現成檔案庫放在同一個網址底下 |
| `nginx-example.conf` | 正式部署的前門：同一件事的 nginx 設定（實測過） |
| `nextcloud.mjs` | 用 Docker 起一個測試用 Nextcloud（四個使用者共用 `/projects` 資料夾） |
| `test.mjs` | 用 Chrome 跑完整流程的測試；加 `--nextcloud` 改對 Nextcloud 跑，`--edition-url` 改用 Go 單一執行檔 |

## 執行

```sh
node devshell/edition.mjs                     # 先打包瀏覽器版 → dist/cadcraft-browser-edition-vdev/（需要 PHP，見 BUILDING.md）
cd integrations/file-manager-bridge
npm install                                   # 只會在這個資料夾裝 playwright-core
node test.mjs --edition ../../dist/cadcraft-browser-edition-vdev
```

`--chrome <路徑>` 指定 Chrome（預設 `/usr/bin/google-chrome`），`--keep` 保留測試用的檔案和伺服器紀錄。

自己試用：`node server.mjs <瀏覽器版資料夾> <存放檔案的資料夾>`，再打開
`http://127.0.0.1:8790/cadcraft/?file=/某個資料夾/某個檔案.dwg`。

## WebDAV 版（`cc-bridge-webdav.js`）

2026-11-30 加入，用 Nextcloud 31（Docker `nextcloud:31-apache`）驗證：`test.mjs` 的 **11 項全部通過**，和範例檔案庫的結果相同；
網頁來自資料夾或 Go 單一執行檔都一樣（`make bridge-test`）。

大部分現成檔案庫都支援 WebDAV，而橋接需要的動作 WebDAV 都有標準做法，所以**不用改檔案庫的程式**：

| 橋接的方法 | WebDAV |
|---|---|
| `readFile` | `GET`，記下 `ETag` |
| `writeFile` | `PUT` 帶 `If-Match`，被別人改過時回 412 |
| `createFileExclusive` | `PUT` 帶 `If-None-Match: *`，已存在時回 412 |
| `removeFile` | `DELETE` |
| `stat`／`listDir` | `PROPFIND`（`Depth: 0`／`1`） |
| `account.status()` | `PROPFIND` 問 `current-user-principal`（RFC 5397），再取 `displayname` |

設定寫在 `<script>` 的屬性上（以下是 Nextcloud 的值，也是 `proxy.mjs` 的預設）：

```html
<script src="/bridge/cc-bridge-webdav.js"
        data-dav="/remote.php/dav/files/{user}"
        data-principal="/remote.php/dav/"
        data-csrf="/csrftoken"></script>
```

- `data-dav`：使用者檔案的 WebDAV 位址；`{user}` 會換成登入者的帳號（從 `data-principal` 問到的）。
  `?file=/projects/plan.dwg` 的路徑是相對於這裡。
- `data-csrf`：Nextcloud 用登入 cookie 時，寫入類的請求要帶 `requesttoken`，否則回 401（已實測）。其他產品不需要就不要設。
- 沒有 principal 的 WebDAV 伺服器：只設 `data-dav` 即可，但鎖定檔就不會寫是誰在編輯。

**CadCraft 和檔案庫一定要在同一個網址底下**（瀏覽器才會帶登入 cookie），所以最前面一定有一個「前門」負責分流，
橋接腳本也由它插入。Go 單一執行檔和 CadCraft 本身都不用改。

### 架構

```
瀏覽器
  │  http://<主機>:8791/              ← 使用者只看到這一個網址
  ▼
前門：proxy.mjs（測試用）／nginx（正式，見 nginx-example.conf）
  │
  ├─ /cadcraft/…  ──▶ CadCraft 網頁，來源擇一：
  │                    A. 資料夾       node proxy.mjs ../../dist/cadcraft-browser-edition-vdev …
  │                    B. Go 單一執行檔 node proxy.mjs --edition-url http://127.0.0.1:8000 …
  │                   只有 index.html 會被改：在 <head> 插入 cc-bridge-webdav.js；其他檔案原樣轉送
  │
  ├─ /bridge/cc-bridge-webdav.js ──▶ 前門自己提供
  │
  └─ 其他所有路徑 ──▶ Nextcloud 127.0.0.1:8080，原封不動
                      /login（登入頁）、/remote.php/dav/…（WebDAV）、/csrftoken
```

`--edition-url` 的意思是「CadCraft 網頁不從資料夾讀，改向這個伺服器要」。Go 單一執行檔的網頁在 `/`，前門把
`/cadcraft/x` 轉成 `http://127.0.0.1:8000/x`。index.html 要插入腳本，所以前門向它要**不壓縮**的版本（Go 執行檔會即時解壓）；
其他 js、wasm 維持 gzip 原樣轉送。

開一張圖、存檔時發生的事：

```
1. 在 /login 登入 Nextcloud           → 瀏覽器拿到 :8791 這個網址的登入 cookie
2. 開 /cadcraft/?file=/projects/a.dxf → 前門向 Go 執行檔要 index.html，插入 <script src="/bridge/cc-bridge-webdav.js" …>
3. 頁面載入 cc-bridge-webdav.js       → 建立 window.cadcraftDesktop，CadCraft 以為自己在桌面版裡
4. CadCraft 讀檔                      → GET  /remote.php/dav/files/alice/projects/a.dxf → 前門 → Nextcloud
5. Ctrl+S                             → PUT（If-Match）同一個網址                      → 前門 → Nextcloud
```

| 連接埠 | 是什麼 | 誰會連 |
|---|---|---|
| 8791 | 前門（`BRIDGE_PORT`） | 使用者；`HOST=0.0.0.0` 時區網也能連 |
| 8000 | Go 單一執行檔（`PORT`） | 只有前門 |
| 8080 | Nextcloud | 只有前門（和測試程式） |
| 8010、8793 | `make bridge-test` 自己用的 Go 執行檔和前門 | 測試程式 |

### 用 make（repo 根目錄）

```sh
make bridge-run                  # 起 Nextcloud、Go 單一執行檔（沒有就先建）、前門 → http://127.0.0.1:8791/
make bridge-run HOST=0.0.0.0     # 區網其他電腦也能開（Nextcloud 也會接受本機的區網位址）
make bridge-test                 # 對「Go 單一執行檔＋Nextcloud」跑 11 項測試（會重設 /projects 的圖面）
make nextcloud-down              # 刪掉測試用 Nextcloud
```

打開 `http://127.0.0.1:8791/`，用 `alice`／`cc-bridge-pw-2026` 登入 Nextcloud（另有 `bob`、`carol`、`dana`，密碼相同），
再打開 `http://127.0.0.1:8791/cadcraft/?file=/projects/base-plan.dxf`。換一個瀏覽器（或無痕視窗）用 `bob` 登入開同一個檔，
可以看到鎖定提示。第一次會下載 Nextcloud 映像（約 1 GB）並安裝；之後約 20 秒起好。測試帳號密碼是公開的，區網開放時測完記得關掉。

### 不用 make

```sh
cd integrations/file-manager-bridge
npm install
node nextcloud.mjs up [--lan] [--reset]                                       # --reset：圖面換回原始內容
node proxy.mjs ../../dist/cadcraft-browser-edition-vdev http://127.0.0.1:8080  # A. 網頁從資料夾
node proxy.mjs --edition-url http://127.0.0.1:8000 http://127.0.0.1:8080      # B. 網頁從 Go 單一執行檔（另外先跑它）
node test.mjs --nextcloud --edition ../../dist/cadcraft-browser-edition-vdev   # 測試 A
node test.mjs --nextcloud --edition-url http://127.0.0.1:8000                  # 測試 B
```

`proxy.mjs` 加 `--host 0.0.0.0` 開區網（`nextcloud.mjs up` 要加 `--lan`）。

### 正式部署

前門換成 nginx：`nginx-example.conf` 是實測過的設定（2026-11-30，`nginx:alpine` 在 Go 單一執行檔和 Nextcloud 前面，
開檔、編輯、存回 Nextcloud 都正常）。重點：

- `location = /cadcraft/` 要 `proxy_set_header Accept-Encoding ""`，`sub_filter` 才改得到 HTML；
- 轉給 Nextcloud 時用 `Host $http_host`（含連接埠），Nextcloud 的 `trusted_domains` 要有使用者開的網址；
- 用 HTTPS 時，Nextcloud 要設 `overwriteprotocol`（Nextcloud 的反向代理說明）。

### Nextcloud 要注意的事

- **每個開著的圖面每分鐘寫一次鎖定檔**，Nextcloud 會替鎖定檔留版本紀錄（版本功能預設開啟），用久了會多一些版本。
- 從檔案庫點 DWG 直接用 CadCraft 開，需要另外寫一個 Nextcloud app（在檔案的「開啟方式」加一個項目，指向
  `/cadcraft/?file=…`）。這次沒有做；目前要自己組網址。
- 另存到不存在的資料夾會失敗（WebDAV 不會自動建立資料夾）；一般的開檔、存回不受影響。

## 橋接需要的方法（`window.cadcraftDesktop`，version 1）

| 方法 | CadCraft 什麼時候呼叫 | 範例的實作 |
|---|---|---|
| `version: 1` | 判斷有沒有橋接 | — |
| `launchFiles()` | 啟動時，問要開哪些檔案 | 從網址 `?file=` 取得 |
| `readFile(path)` | 開檔、讀鎖定檔 | `GET /api/fs`；不存在時錯誤訊息要含 `not_found` |
| `writeFile(path, bytes)` | 存檔、更新鎖定檔 | `PUT /api/fs`；圖面帶 `If-Match`，被別人改過時伺服器回 412 |
| `stat(path)` | 檢查鎖定檔是否存在 | `GET /api/stat`；不存在回 `null` |
| `createFileExclusive(path, bytes)` | 建立鎖定檔（已存在就不建立） | `POST /api/fs?excl=1`；已存在回 409 → `false` |
| `removeFile(path)` | 關閉時刪除鎖定檔 | `DELETE /api/fs` |
| `listDir(path)` | 讀資料夾內容 | `GET /api/list` |
| `account.status()` | 鎖定檔裡要寫「誰」 | 範例用網址 `?user=`；正式版應該從檔案庫的登入狀態取得 |
| `openDialog()` / `saveDialog()` | 「開啟」「另存新檔」 | **暫用 `prompt()`**，正式版要換成檔案庫自己的選檔畫面 |
| `onOpenFiles(cb)` | 執行中再開其他檔案 | 只保存 callback |

路徑用檔案庫自己的格式，但要像一般路徑、結尾是真正的檔名（例如 `/projects/plan.dwg`）：CadCraft 會從路徑取出檔名和資料夾。

## 部署到你的網站

1. 打包瀏覽器版，放到網站上（例如 `/cadcraft/`）。
2. 在它的 `index.html` 的 `<head>` 一開始插入 `<script src="/你的路徑/cc-bridge.js"></script>`，
   要比 CadCraft 的模組早載入。範例的 `server.mjs` 是在送出頁面時即時插入的；也可以在部署流程裡直接改檔案。
3. 依你的檔案庫 API 修改 `cc-bridge.js` 的網址、登入者名稱和開檔／存檔對話框。
4. 檔案庫的「開啟」連結指到 `/cadcraft/?file=<路徑>`。
5. CadCraft 和檔案庫最好放在**同一個網域**：登入 cookie 可以直接共用，也不會有跨網域 iframe 的限制。

## 已驗證（`test.mjs`，11 項全部通過）

1. 用 `?file=` 開啟檔案庫裡的 DXF，旁邊建立寫著使用者名稱的鎖定檔。
2. 編輯後按 Ctrl+S 直接寫回檔案庫，沒有下載。
3. 別人在這段期間改過檔案時，存檔被拒絕，別人的修改不會被蓋掉，CadCraft 會顯示原因。
4. 第二個人打開同一個檔案時，會看到「某某人正在編輯」，可以選擇唯讀開啟。
5. DWG 開啟、編輯、存回都正常（存成 AC1032，也就是 DWG 2018 格式），重新打開後內容正確。
6. 關閉分頁後鎖定檔自動刪除。
7. 存回去的 DXF 可以重新打開，內容正確。

## 注意事項

- **頂端標籤會顯示「Desktop」**，不是「瀏覽器版」；「儲存供離線使用」按鈕也會被隱藏。
- **檔案旁邊會多出鎖定檔**：`.cclock`，DWG 還會多出 `.dwl`、`.dwl2`（其他 DWG 程式用的鎖定檔格式）。
  檔案庫的列表應該把這些隱藏起來，但 API 不要擋掉它們，CadCraft 需要讀寫。
- **每個開著的圖面，每分鐘會寫一次鎖定檔。** 瀏覽器當掉時鎖定檔不會被刪除，要等 5 分鐘才會被視為失效。
- **不是多人同時編輯。** 鎖定只是提示，使用者還是可以選擇「仍然開啟」；
  真正防止覆蓋的是伺服器的 `If-Match` 檢查，所以伺服器一定要實作這個檢查。
- **瀏覽器仍會暫存圖面**：CadCraft 原本就有的「當機後復原」功能，會把圖面存在使用者瀏覽器的 IndexedDB 裡。
- **DWG 存檔後變大很多**（測試檔從 15 KB 變成 108 KB），重新打開內容正確，原因還沒查。
- **上游改版的風險**：`window.cadcraftDesktop` 是 Studio 的內部規格，不是公開 API。每次同步上游後都要重跑 `test.mjs`。
- **商標**：如果公開提供修改過的版本，依 `TRADEMARKS.md` 要改名並拿掉 CadCraft 的 logo。
  只插入橋接腳本、不改 CadCraft 程式碼算不算「修改」，請自行判斷。

## 還沒驗證

- 正式的「開啟」「另存新檔」選檔畫面（目前用 `prompt()`）。
- 圖面引用同資料夾的圖片或外部參考時，能不能透過 `listDir` / `readFile` 讀到。
- 放在 iframe 裡的情況、跟真實登入機制的整合、大檔案、Firefox 和 Safari。
