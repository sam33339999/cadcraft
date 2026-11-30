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
| `cc-bridge.js` | 橋接腳本，正式整合時要用的就是這個（要依你的 API 修改） |
| `server.mjs` | 範例檔案庫：提供 CadCraft 頁面（自動插入橋接腳本）和檔案 API，存放在一個資料夾裡。沒有登入和權限控管，只是示範 |
| `test.mjs` | 用 Chrome 跑完整流程的測試 |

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
