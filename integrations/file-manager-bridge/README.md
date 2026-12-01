# 檔案庫整合：在檔案庫裡用 CadCraft 開啟、儲存圖面

> 概念驗證（proof of concept），不是上游 CadCraft 的一部分。2026-11-30 以 CadCraft 0.12（`dev` 分支）驗證。

目標是做到類似 OnlyOffice 的整合：使用者在檔案庫點擊 `plan.dwg`，用 CadCraft 開啟、編輯，按 Ctrl+S 直接存回檔案庫，
不會跳出下載。**CadCraft 本身的程式碼完全不用修改，也不用另外編譯。**

## 1. 先讀這裡：橋接是什麼、不是什麼

### 一句話

**橋接是一支小小的 JavaScript（`cc-bridge*.js`），在網頁送到瀏覽器時才塞進 CadCraft 的 `index.html`。**
它告訴 CadCraft「開檔、存檔不要用下載，改成交給檔案庫」。它不在 CadCraft 的程式碼裡，也不在編譯產物裡。

### 要湊齊四個角色

| 角色 | 做什麼 | 這個資料夾裡的例子 | 正式上線時 |
|---|---|---|---|
| **CadCraft 網頁** | 畫圖的程式本身（純靜態檔：html、js、wasm） | 瀏覽器版資料夾，或 Go 單一執行檔 | 同左，**原封不動** |
| **橋接腳本** | 把開檔、存檔轉成呼叫檔案庫 | `cc-bridge.js`（自訂 API）、`cc-bridge-webdav.js`（WebDAV） | 同左，依檔案庫改設定 |
| **檔案庫** | 真正存放圖面、管登入和權限 | `server.mjs` 的假檔案庫、Docker 的 Nextcloud | 你們選的或自己寫的檔案庫 |
| **前門** | 讓上面三樣看起來是**同一個網址**，並把橋接腳本塞進網頁 | `server.mjs`、`proxy.mjs` | nginx（`nginx-example.conf`） |

為什麼一定要有前門：瀏覽器只有在 CadCraft 網頁和檔案庫是**同一個網址**時，才會把檔案庫的登入狀態（cookie）一起送出。
所以前面一定要有一層負責分流，橋接腳本也剛好由它塞進去。

### 常見的誤會

**「用 Go 編譯的版本支援橋接嗎？」**
這個問題本身不成立：橋接和「怎麼編譯」無關。用 PHP、Node 或 Go 產生的瀏覽器版，網頁逐 byte 相同（`docs/nophp.md`），
都能用橋接（實測過）。差別只在「誰來送網頁」：

- **瀏覽器版資料夾**：交給前門直接讀。
- **Go 單一執行檔**（`make server`）：它只會送網頁，**不會塞橋接腳本，也不是檔案庫**。所以單獨跑它，CadCraft 就是一般瀏覽器版
  （存檔會下載）。要接檔案庫，就在它前面放前門（`proxy.mjs --edition-url`，或 nginx），它自己一行都不用改。

**「`make server` 要不要加一個橋接選項？」**
不要。橋接的設定（WebDAV 網址、要不要 token）每個網站都不同，屬於「部署」，不屬於「編譯」。
寫死在執行檔裡，每個網站就得各編一份，而且前面還是需要前門。

**「`/cadcraft/` 要另外實作嗎？」**
不用。它只是前門分給 CadCraft 網頁的路徑名稱，換成 `/cad/` 也可以。

**「`proxy.mjs`、`server.mjs` 是正式要用的嗎？」**
不是，都是測試用：

- `server.mjs`：前門＋假檔案庫（存在本機資料夾，沒有登入），搭配 `cc-bridge.js`。
- `proxy.mjs`：只當前門，檔案庫是真的 Nextcloud，搭配 `cc-bridge-webdav.js`。

正式上線時，前門用 nginx，檔案庫用真的。

**「要選 `cc-bridge.js` 還是 `cc-bridge-webdav.js`？」**
看檔案庫：

- 支援 WebDAV 的現成檔案庫（Nextcloud、ownCloud、Seafile、NAS、SFTPGo…）→ `cc-bridge-webdav.js`，**不用改檔案庫**。
- 自己寫的檔案庫 → 最省事是讓它也支援 WebDAV（各語言都有現成函式庫），一樣用 `cc-bridge-webdav.js`；
  要用自己的 API，才改 `cc-bridge.js`。

## 2. 原理

CadCraft 讀寫檔案只透過 `app/host.js`。頁面上如果有 `window.cadcraftDesktop` 這個物件，CadCraft 就會改用它讀寫檔案，
存檔直接寫回原檔。桌面版 CadCraft Studio 就是靠這個運作的（`app/host.js` 開頭的說明）。

橋接腳本自己建立這個物件，把讀寫轉成呼叫檔案庫。CadCraft 會以為自己在 Studio 裡，所以：

- 開檔、存檔都走檔案庫；
- 原本只有 Studio 才有的**鎖定功能**也會啟用：開檔時在旁邊建立 `<檔名>.cclock`，其他人再打開同一個檔案時，
  會看到「某某人正在編輯」，可以選擇唯讀開啟（`app/drawing-lock-ui.js`）。

橋接腳本必須比 CadCraft 的模組**早載入**，所以要放在 `<head>` 的最前面。

## 3. 架構（WebDAV 版＋Go 單一執行檔＋Nextcloud）

```
瀏覽器
  │  http://<主機>:8791/              ← 使用者只看到這一個網址
  ▼
前門：proxy.mjs（測試用）／nginx（正式，見 nginx-example.conf）
  │
  ├─ /cadcraft/…  ──▶ CadCraft 網頁，來源擇一：
  │                    A. 資料夾        node proxy.mjs ../../dist/cadcraft-browser-edition-vdev …
  │                    B. Go 單一執行檔  node proxy.mjs --edition-url http://127.0.0.1:8000 …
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
| 8790 | `server.mjs`（假檔案庫的版本） | 使用者 |

## 4. 怎麼跑

### 用 make（repo 根目錄；需要 Docker、Go）

```sh
make bridge-run                  # 起 Nextcloud、Go 單一執行檔（沒有就先建）、前門 → http://127.0.0.1:8791/
make bridge-run HOST=0.0.0.0     # 區網其他電腦也能開（Nextcloud 也會接受本機的區網位址）
make bridge-test                 # 對「Go 單一執行檔＋Nextcloud」跑 11 項測試（會重設 /projects 的圖面）
make nextcloud-down              # 刪掉測試用 Nextcloud
```

打開 `http://127.0.0.1:8791/`，用 `alice`／`cc-bridge-pw-2026` 登入 Nextcloud（另有 `bob`、`carol`、`dana`，密碼相同），
再打開 `http://127.0.0.1:8791/cadcraft/?file=/projects/base-plan.dxf`。換一個瀏覽器（或無痕視窗）用 `bob` 登入開同一個檔，
可以看到鎖定提示。第一次會下載 Nextcloud 映像（約 1 GB）並安裝；之後約 20 秒起好。
**測試帳號密碼是公開的**，區網開放時測完記得關掉。

### 不用 make

```sh
node devshell/edition.mjs                    # 打包瀏覽器版 → dist/cadcraft-browser-edition-vdev/（CC_RENDER=node／go 不需要 PHP）
cd integrations/file-manager-bridge
npm install                                  # 只會在這個資料夾裝 playwright-core（測試用）

# WebDAV 版：Nextcloud
node nextcloud.mjs up [--lan] [--reset]                                       # --reset：圖面換回原始內容
node proxy.mjs ../../dist/cadcraft-browser-edition-vdev http://127.0.0.1:8080  # A. 網頁從資料夾
node proxy.mjs --edition-url http://127.0.0.1:8000 http://127.0.0.1:8080      # B. 網頁從 Go 單一執行檔（另外先跑它）
node test.mjs --nextcloud --edition ../../dist/cadcraft-browser-edition-vdev   # 測試 A
node test.mjs --nextcloud --edition-url http://127.0.0.1:8000                  # 測試 B

# 自訂 API 版：假檔案庫
node server.mjs ../../dist/cadcraft-browser-edition-vdev <存放檔案的資料夾>     # → http://127.0.0.1:8790/cadcraft/?file=/某資料夾/某檔.dwg&user=Sam
node test.mjs --edition ../../dist/cadcraft-browser-edition-vdev
```

`proxy.mjs` 加 `--host 0.0.0.0` 開區網（`nextcloud.mjs up` 要加 `--lan`）。`test.mjs` 的 `--chrome <路徑>` 指定 Chrome
（預設 `/usr/bin/google-chrome`），`--keep` 保留測試用的檔案和伺服器紀錄。

## 5. 正式部署

1. **CadCraft 網頁**：瀏覽器版資料夾或 Go 單一執行檔，照原樣放到伺服器上，不用改。
2. **前門**：用 nginx。`nginx-example.conf` 是實測過的設定（2026-11-30，`nginx:alpine` 在 Go 單一執行檔和 Nextcloud 前面，
   登入、開檔、編輯、存回 Nextcloud 都正常）。重點：
   - `location = /cadcraft/` 要 `proxy_set_header Accept-Encoding ""`，`sub_filter` 才改得到 HTML；
   - 轉給 Nextcloud 時用 `Host $http_host`（含連接埠），Nextcloud 的 `trusted_domains` 要有使用者開的網址；
   - 用 HTTPS 時，Nextcloud 要設 `overwriteprotocol`（見 Nextcloud 的反向代理說明）。
3. **橋接腳本的設定**：寫在 `<script>` 的屬性上（第 6 節），nginx 設定裡的 `sub_filter` 那一行。
4. **檔案庫的「開啟」連結**指到 `/cadcraft/?file=<路徑>`。Nextcloud 要在檔案的「開啟方式」加項目，需要另外寫一個 Nextcloud app（還沒做）。

也可以不用 `sub_filter`：在部署流程裡直接改瀏覽器版的 `index.html`，插入同一行 `<script>`。

## 6. 兩個橋接腳本

### `cc-bridge-webdav.js`（WebDAV，建議）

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

### `cc-bridge.js`（自訂 API）

給不想支援 WebDAV 的自製檔案庫。API 格式寫在檔案開頭（`GET/PUT/POST/DELETE /api/fs`、`/api/stat`、`/api/list`），
`server.mjs` 是實作範例。要依你的 API 修改網址；登入者名稱範例用網址 `?user=`，正式版要從檔案庫的登入狀態取得。

兩個腳本的開檔、存檔對話框都**暫用 `prompt()`**，正式版要換成檔案庫自己的選檔畫面。
以後有其他協議，就再加一個 `cc-bridge-<協議>.js`，每個都是獨立一個檔案、一行 `<script>`。

## 7. 橋接要提供的方法（`window.cadcraftDesktop`，version 1）

自己寫橋接腳本時照這張表。這是 Studio 的內部規格，不是公開 API。

| 方法 | CadCraft 什麼時候呼叫 | 注意 |
|---|---|---|
| `version: 1` | 判斷有沒有橋接 | — |
| `launchFiles()` | 啟動時，問要開哪些檔案 | 範例從網址 `?file=` 取得 |
| `readFile(path)` | 開檔、讀鎖定檔 | 不存在時錯誤訊息要含 `not_found` |
| `writeFile(path, bytes)` | 存檔、更新鎖定檔 | 圖面要防覆蓋（`If-Match`），被別人改過要失敗 |
| `stat(path)` | 檢查鎖定檔是否存在 | 不存在回 `null`，不要丟錯誤 |
| `createFileExclusive(path, bytes)` | 建立鎖定檔（已存在就不建立） | 已存在回 `false` |
| `removeFile(path)` | 關閉時刪除鎖定檔 | — |
| `listDir(path)` | 讀資料夾內容 | 回 `[{ name, dir }]` |
| `account.status()` | 鎖定檔裡要寫「誰」 | 回 `{ state: 'signed_in', user: { name } }` |
| `openDialog()` / `saveDialog()` | 「開啟」「另存新檔」 | 回路徑陣列／路徑，取消回 `null` |
| `onOpenFiles(cb)` | 執行中再開其他檔案 | — |

路徑用檔案庫自己的格式，但要像一般路徑、結尾是真正的檔名（例如 `/projects/plan.dwg`）：CadCraft 會從路徑取出檔名和資料夾。

## 8. 已驗證

`test.mjs` 的 11 項檢查，在三種組合下**全部通過**：

| 橋接腳本 | 前門 | 網頁來源 | 檔案庫 |
|---|---|---|---|
| `cc-bridge.js` | `server.mjs` | 資料夾 | 假檔案庫 |
| `cc-bridge-webdav.js` | `proxy.mjs` | 資料夾 | Nextcloud 31 |
| `cc-bridge-webdav.js` | `proxy.mjs --edition-url` | Go 單一執行檔 | Nextcloud 31（`make bridge-test`） |

另外手動驗證 nginx（`nginx-example.conf`）＋Go 單一執行檔＋Nextcloud：登入、開檔、編輯、存回都正常。

11 項檢查的內容：

1. 用 `?file=` 開啟檔案庫裡的 DXF，旁邊建立寫著使用者名稱的鎖定檔。
2. 編輯後按 Ctrl+S 直接寫回檔案庫，沒有下載。
3. 別人在這段期間改過檔案時，存檔被拒絕，別人的修改不會被蓋掉，CadCraft 會顯示原因。
4. 第二個人打開同一個檔案時，會看到「某某人正在編輯」，可以選擇唯讀開啟。
5. DWG 開啟、編輯、存回都正常（存成 AC1032，也就是 DWG 2018 格式），重新打開後內容正確。
6. 關閉分頁後鎖定檔自動刪除。
7. 存回去的 DXF 可以重新打開，內容正確。

## 9. 注意事項

- **頂端標籤會顯示「Desktop」**，不是「瀏覽器版」；「儲存供離線使用」按鈕也會被隱藏。
- **檔案旁邊會多出鎖定檔**：`.cclock`，DWG 還會多出 `.dwl`、`.dwl2`（其他 DWG 程式用的鎖定檔格式）。
  檔案庫的列表應該把這些隱藏起來，但不要擋掉它們，CadCraft 需要讀寫。
- **每個開著的圖面，每分鐘會寫一次鎖定檔。** 瀏覽器當掉時鎖定檔不會被刪除，要等 5 分鐘才會被視為失效。
  Nextcloud 會替鎖定檔留版本紀錄（版本功能預設開啟），用久了會多一些版本。
- **不是多人同時編輯。** 鎖定只是提示，使用者還是可以選擇「仍然開啟」；
  真正防止覆蓋的是檔案庫的 `If-Match` 檢查，所以檔案庫一定要支援（WebDAV 本來就有）。
- **另存到不存在的資料夾會失敗**（WebDAV 不會自動建立資料夾）；一般的開檔、存回不受影響。
- **瀏覽器仍會暫存圖面**：CadCraft 原本就有的「當機後復原」功能，會把圖面存在使用者瀏覽器的 IndexedDB 裡。
- **DWG 存檔後變大很多**（測試檔從 15 KB 變成 108 KB），重新打開內容正確，原因還沒查。
- **上游改版的風險**：`window.cadcraftDesktop` 是 Studio 的內部規格，不是公開 API。每次同步上游後都要重跑測試（`make bridge-test`）。
- **商標**：如果公開提供修改過的版本，依 `TRADEMARKS.md` 要改名並拿掉 CadCraft 的 logo。
  只插入橋接腳本、不改 CadCraft 程式碼算不算「修改」，請自行判斷。

## 10. 還沒做、還沒驗證

- Nextcloud 的「開啟方式」整合（點 DWG 直接用 CadCraft 開），目前要自己組網址。
- 正式的「開啟」「另存新檔」選檔畫面（目前用 `prompt()`）。
- 圖面引用同資料夾的圖片或外部參考時，能不能透過 `listDir` / `readFile` 讀到。
- Nextcloud 以外的 WebDAV 檔案庫、放在 iframe 裡、大檔案、HTTPS、Firefox 和 Safari。

## 11. 檔案

| 檔案 | 角色 | 用途 |
|---|---|---|
| `cc-bridge-webdav.js` | 橋接腳本 | 接支援 WebDAV 的檔案庫（正式要用的） |
| `cc-bridge.js` | 橋接腳本 | 接自訂 API 的檔案庫（要依你的 API 修改） |
| `cc-bridge-webos.js` | 橋接腳本 | 放進 Web OS 的視窗（iframe），用 postMessage 交給父頁面讀寫；協定見 `WEBOS.md` |
| `WEBOS.md` | 規格 | 和 Web OS 端約定的協定與 host 行為 |
| `WEBOS-PROGRESS.md` | 進度 | 接進 Web OS 做到哪裡、還沒做的事、之後怎麼發新版 |
| `package-webos.sh` | 打包 | 產生 `cadcraft-web-<版本>.zip`（瀏覽器版＋已插好的 `cc-bridge-webos.js`）和 `.sha256`；推 `web-v<版本>` tag 時由 `.github/workflows/web-release.yml` 執行並發 Release |
| `nginx-example.conf` | 前門（正式） | nginx 設定範例，實測過 |
| `proxy.mjs` | 前門（測試） | CadCraft 網頁（資料夾或 `--edition-url`）＋現成檔案庫放在同一個網址 |
| `server.mjs` | 前門＋假檔案庫（測試） | 搭配 `cc-bridge.js`，檔案存在本機資料夾，沒有登入 |
| `nextcloud.mjs` | 檔案庫（測試） | 用 Docker 起 Nextcloud，四個使用者共用 `/projects` |
| `test.mjs` | 測試 | 用 Chrome 跑 11 項檢查（`--nextcloud`、`--edition-url`） |
| `test-webos.mjs`、`webos-fake-host.html` | 測試 | 假的 Web OS 視窗，用 Chrome 跑 `cc-bridge-webos.js` 的 27 項檢查（`--serve` 只開伺服器，可以手動試） |
