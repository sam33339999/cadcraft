# 規格：在 Web OS 裡用 CadCraft 開啟、編輯、儲存 DWG／DXF

> 第 4.1 版（2026-12-02）。webos 端已照第 4 版實作。變更紀錄在最後一節。
> 進度和還沒做的事記在 `WEBOS-PROGRESS.md`。
> 這份檔案是雙方唯一的依據：要改規格，請說「第幾節改成什麼」，由 CadCraft 端改這份檔案並升版。

## 1. 目標（使用者看到的）

- 在檔案總管雙擊 `.dwg` 或 `.dxf`，開一個 CadCraft 視窗，直接顯示這張圖。
- 編輯後按 Ctrl+S 直接寫回原檔，不會跳出下載。
- 另存新檔：在同一個資料夾建立新檔，同名時自動改名，存完後視窗標題換成新檔名。
- 存檔失敗時跳通知，並一直顯示紅色橫幅（和 Word 一樣）。
- 有未儲存的修改時，關閉視窗、登出或關閉分頁都會先確認。
- 存檔後，開著的檔案總管馬上看得到變化。
- 同一個檔案已經開著時，再開一次會把那個視窗叫到前面，不會開第二個。

## 2. 分工

| | CadCraft 端 | webos 端 |
|---|---|---|
| 編輯器本體 | 提供瀏覽器版 release（zip＋SHA-256），`index.html` 已插好 `cc-bridge-webos.js` | 照 WordCraft 的 release-fetch 做法下載、比對 SHA-256，放到 `public/cadcraft/`（`.gitignore` 排除） |
| 訊息 | `cc-bridge-webos.js`：在 iframe 裡建立 `window.cadcraftDesktop`，把讀寫轉成第 4 節的請求，並送出 4.3 的通知 | `src/apps/cad/bridge.ts`：處理請求、呼叫 `filesClient`、回送結果 |
| App 設定 | — | `src/apps/cad/manifest.ts`（**不設** `unloadWhenMinimized`）、在 registry 註冊、`FilesApp.tsx` 讓 `.dwg/.dxf` 用 `open('cad', { path })` 開 |
| 其他 webos 修改 | — | `IframeBridge.dispose?()`；ctx 加 env（`account` 用）；`instanceKey`／`keys`；檔案總管列表隱藏鎖定檔；dispose 用不會導到登入頁的刪除 |

iframe 網址：`/cadcraft/index.html?file=<encodeURIComponent(path)>`。必須同源（IframeHost 只收同源訊息，同源才不加 sandbox）。

### 2.1 webos 模式下 CadCraft 的行為（CadCraft 端確認過）

- **一個視窗可以有多份文件。** CadCraft 有文件分頁，可以「新圖面」，也可以把電腦上的檔案拖進來。CadCraft 端不關掉這些功能，由 host 用「文件集合」處理（5.1）。
- **「開啟」對話框**：第一版沒有。bridge 的 `openDialog` 直接回 `null`（等於使用者按了取消），不送給 host。
- **另存失敗時不換文件路徑。** CadCraft 只在寫入成功後才把文件的存檔目標換成新路徑（`app/save-ui.js:202-206`）。失敗後按 Ctrl+S 會寫回原本的檔案（還沒存過的新圖面則會再呼叫一次 `saveDialog`），不會寫到上次失敗的路徑。
- **CadCraft 會自己重新載入頁面**：在設定裡換介面語言時（`devshell/site/assets/js/app-settings.js:1601`）。網址的 `?file=` 會保留。所以 host 要處理重複的 hello（4.1）。
- **不會註冊 service worker。** 頁面上有 `window.cadcraftDesktop` 時，CadCraft 不註冊 `sw.js`，也不顯示「儲存供離線使用」（`devshell/site/assets/js/app-offline.js:18`）。bridge 腳本在 CadCraft 之前載入，所以 webos 模式下永遠不會有 SW。

## 3. 和 WordCraft 最大的不同

WordCraft 是 host 推資料（ready → host 送 bytes；存檔時它送 bytes 出來）。
CadCraft 是**它主動來要**：依路徑讀檔、寫檔、查檔案、列資料夾，一次開檔會發好幾個請求，而且可能同時有好幾個在進行。
所以協定是**帶 id 的請求和回應**，`wordcraft:*` 訊息不能沿用。

## 4. 訊息協定（version 1）

所有 `bytes` 一律是 `ArrayBuffer`，放進 transfer list 傳，不複製。

### 4.1 握手

```ts
// iframe → host（bridge 腳本一載入就送）
{ type: 'cadcraft:hello', version: 1 }
// host → iframe
{ type: 'cadcraft:hello', version: 1 }
```

- host 不支援對方的版本時，回 `{ type: 'cadcraft:hello', version: <host 支援的>, error: 'unsupported_version' }`，並顯示紅色橫幅。
- 握手完成前，iframe 不送 `cadcraft:call`。
- **10 秒內沒收到 host 的 hello**（例如直接在瀏覽器開 `/cadcraft/index.html?file=…`）：bridge 在頁面上顯示「這個頁面要從 Web OS 開啟」，不會停在空白畫面。
- **host 再次收到 hello 時，視為新頁面**（CadCraft 重新載入了，原本的編輯內容已經不在）：
  - 丟掉之前還沒回的結果（不送給新頁面，避免 id 撞在一起）；
  - 重設 `cadcraft:dirty`（當成 false）、failed、「另存失敗」；
  - 舊頁面還在佇列裡的寫入照樣寫完，寫完前照樣算未儲存；
  - 可覆蓋集合、文件集合、鎖定檔清單保留，dispose 時照樣刪鎖定檔；
  - 舊頁面在 `pagehide` 送的 `remove` 這時**會**收到（contentWindow 沒變），照常處理。

### 4.2 請求和回應

```ts
// iframe → host
{ type: 'cadcraft:call', id: number, op: Op, path?: string, bytes?: ArrayBuffer, opts?: object }
// host → iframe：每個 call 剛好回一次，id 相同
{ type: 'cadcraft:result', id, ok: true,  value?: unknown }
{ type: 'cadcraft:result', id, ok: false, error: { code: ErrorCode, message: string } }
```

| op | 做什麼 | 對應 filesClient | 成功時的 value |
|---|---|---|---|
| `read` | 讀檔 | `readBytes(path)` | `ArrayBuffer` |
| `write` | 寫入（`overwrite` 照 5.2） | `writeBytes(path, bytes, overwrite)` | — |
| `createExclusive` | 只在不存在時建立 | `writeBytes(path, bytes, false)` | `true`；已存在回 `false`（**不是錯誤**） |
| `remove` | 刪除 | `remove(path)` | —；不存在也算成功 |
| `stat` | 查檔案資訊 | `stat(path)` | `{ size, mtime, dir }`，`mtime` 是**毫秒數字**；不存在回 `null`（**不是錯誤**） |
| `list` | 列資料夾 | `list(dir)` | `[{ name, dir: boolean }]`，**包含鎖定檔**（只有檔案總管隱藏）；資料夾不存在回 `not_found` |
| `saveDialog` | 另存新檔要存到哪裡 | `list` ＋ `uniqueName` | 和開檔路徑同資料夾、不重複的完整路徑。第一版沒有對話框，**不會回 `null`** |
| `account` | 目前登入的是誰 | `env.userEmail` | `{ name }` |

`saveDialog` 的 `opts` 是 CadCraft 原本就會傳的 `{ defaultPath, filters, title }`（`app/host.js:582`）。
`defaultPath` 是建議的檔名（例如 `Plan.dwg`），host 只取最後一段。

不認得的 `op`：回錯誤 `unsupported`。

### 4.3 單向通知（iframe → host，不用回）

```ts
{ type: 'cadcraft:dirty', dirty: boolean }        // 編輯器裡有沒有未儲存的修改（任何一個分頁）
{ type: 'cadcraft:documents', paths: string[] }   // 這個視窗現在正在編輯的檔案（完整集合，有變化就送）
```

`cadcraft:dirty`：bridge 每 500 ms 看一次 `window.cadcraft.doc.dirty` 和 `.cc-doctab-dirty`，另外每次寫入有結果後也馬上看一次；只在值改變時送。
CadCraft 自己在寫入成功前不會把文件標成已儲存，寫入失敗時也會一直保持未儲存（`app/save-ui.js:202-204` 失敗就 return，`:211` 才 `markSaved`）。
所以存檔進行中、存檔失敗（包括另存失敗），`cadcraft:dirty` 都是 true。

`cadcraft:documents` 怎麼來的：CadCraft 對每一份**存在檔案庫裡、可以編輯**的圖面（開檔的那份、另存成功的那份）都會建立 `<路徑>.cclock`，
分頁關掉時刪掉（`app/save-ui.js:207`、`app/drawing-lock-ui.js:145`）。bridge 依此算出集合。
所以 WBLOCK、eTransmit 這類「匯出」雖然也走 `saveDialog`，但不會出現在集合裡（它們不會建立鎖定檔）。

**這個集合只用來決定標題和 `keys`，不用來決定能不能覆蓋**（覆蓋看 5.2 的「可覆蓋集合」）。它在下面這些情況會少算，host 不能依賴它寫檔：

- 選「唯讀開啟」的圖面不建立鎖定檔，所以不在集合裡。
- 建立鎖定檔失敗時（例如額度用完）不在集合裡。
- 另存寫入成功後，到 `cadcraft:documents` 送來前，有一小段時間差。

（選「仍然開啟」時，CadCraft 會用自己的鎖蓋掉別人的鎖，`app/drawing-lock-ui.js:111`、`:120`，所以照樣在集合裡。）

為什麼不從存檔目標算：每個分頁的存檔目標存在 `app/cadcraft.js:1457` 的 `saveTargets`，是 CadCraft 內部的變數，頁面上拿不到
（`window.cadcraft` 只露出目前分頁的 `doc`）。要拿到就得改 CadCraft，這和「CadCraft 一行都不改」的原則衝突，所以第一版不做。

### 4.4 host 的實作細節（webos 端第 4 版實作，bridge 要對齊）

- **握手前或版本不符時收到 call**：回錯誤 `unsupported`，message 是「還沒完成握手」。版本不符的橫幅會一直留著，之後的 dirty、documents 不會清掉它。
- **saveDialog**：
  - `defaultPath` 沒有或空白時，用「未命名.dwg」。
  - `defaultPath` 用 `/` 和 `\` 切開，只取最後一段（`C:\x\Plan.dwg`、`../Plan.dwg` 都變成 `Plan.dwg`）。
  - 還沒寫入的待另存名稱也算被占用：連續兩次 saveDialog 會拿到 `Plan (1).dwg`、`Plan (2).dwg`。
- **cadcraft:documents**：`paths` 只收以 `/` 開頭的字串，其他忽略。bridge 送 host 給的完整路徑（`?file=` 的值或 saveDialog 回傳的值）。
- **write、createExclusive**：`bytes` 收 `ArrayBuffer` 或 `Uint8Array`；少了 `path` 或 `bytes` 回 `unknown`。`createExclusive` 建立的非鎖定檔也加進可覆蓋集合。
- **stat**：`mtime` = `Date.parse(updatedAt)`，毫秒。
- **read**：`value` 是 `ArrayBuffer`，放在 transfer list 裡。
- **dispose 之後**：不再回任何結果。

### 4.5 錯誤碼

| webos 錯誤碼 | 協定 `ErrorCode` |
|---|---|
| `NOT_FOUND` | `not_found`（CadCraft 靠這個字判斷「不存在」，一定要用它） |
| `EXISTS` | `exists` |
| `FILE_TOO_LARGE` | `too_large`（單檔超過 20 MB） |
| `QUOTA_EXCEEDED`、`PAYLOAD_TOO_LARGE` | `quota`（`checkUploadSize` 在「檔案 > 剩餘額度 + 1 MB」時回 413，實際上是額度不足） |
| `UNAUTHORIZED` | `unauthorized` |
| 其他（`INVALID_PATH`、`IS_A_DIR`、`UPLOAD_FAILED` 等） | `unknown` |
| 不認得的 op | `unsupported` |

`message` 放給人看的中文說明。`too_large`、`quota` 用 CAD 自己的訊息，**不要**用現有 `errorMessage` 的「請分批上傳」。

### 4.6 大小上限（`src/server/storage/memory.ts:4`）

單檔 20 MB，每個使用者共 200 MB。橫幅要寫出這兩個數字。
注意：DWG 存回後可能比原檔大很多（測試檔 15 KB → 108 KB，原因未查）。

## 5. Host 要負責的行為

### 5.1 host 要記的三個集合

| 集合 | 內容 | 會不會變小 | 用來 |
|---|---|---|---|
| **可覆蓋集合** | 開檔路徑 ＋ 這個視窗寫入成功過的「待另存」路徑 ＋ 曾經出現在 `cadcraft:documents` 的路徑 | **只增不減** | 決定寫入用 `overwrite=true`（5.2） |
| **文件集合** | 一開始是 `{ 開檔路徑 }`；第一次收到**包含開檔路徑**的 `cadcraft:documents` 之後，完全以 `cadcraft:documents` 為準 | 會（分頁關掉） | 標題、`keys` |
| **failed** | 可覆蓋集合裡、最近一次寫入失敗的路徑 | 會 | 橫幅、未儲存（5.3） |

- 開檔路徑只在一開始「暫時」留在文件集合裡。CadCraft 把原圖分頁關掉後，再從檔案總管開原圖，會開新視窗，不會叫出已經沒在編輯它的視窗。
  （如果第一份 `cadcraft:documents` 就不含開檔路徑，例如唯讀開啟，開檔路徑會一直留在文件集合裡，直到之後的某份 documents 含有它再拿掉為止。）
- 標題：文件集合裡**最近一次加入**的路徑的檔名；文件集合是空的時候，用 app 名稱。
- `keys` = 文件集合。

### 5.2 寫入怎麼分類

| 寫入的路徑 | 怎麼寫 | 成功後 | 失敗時 |
|---|---|---|---|
| 可覆蓋集合裡的路徑 | `overwrite=true` | `notifyChanged`；從 failed 拿掉這個路徑 | 通知；加進 failed |
| 「待另存」：`saveDialog` 給出、還沒寫入成功的路徑 | **每次都用 `overwrite=false`**，直到第一次成功 | 不再是「待另存」，加進可覆蓋集合；`notifyChanged`；清掉「另存失敗」 | 通知；記下「另存失敗」（`exists` 時橫幅請使用者再另存新檔一次）；**不加進 failed** |
| 鎖定檔（5.4） | 照 op | 不通知、**不呼叫 `notifyChanged`** | 不通知、不影響未儲存、不出橫幅 |
| 其他路徑（這個視窗從來沒建立過） | `overwrite=false` | `notifyChanged`；加進可覆蓋集合 | 通知，不影響橫幅和未儲存 |

- 路徑同時符合多列時，從上往下取第一個符合的（鎖定檔例外：一律走鎖定檔那列）。
- 路徑離開文件集合（分頁關了）時，也從 failed 拿掉。
- 「待另存」寫入成功後是不是文件，由之後的 `cadcraft:documents` 決定（另存新檔會進文件集合，匯出不會），但不論是不是，都可以覆蓋。

### 5.3 順序、橫幅和未儲存

- `write`、`createExclusive`、`remove` **排進同一條佇列**，照收到的順序一次一個。`read`、`stat`、`list`、`saveDialog`、`account` 不用排隊。
- **橫幅**：failed 不是空的，或有「另存失敗」還沒被之後的**待另存**寫入成功清掉，就顯示；兩者都清掉後收起。
- **未儲存** = `cadcraft:dirty` 為 true，**或**有可覆蓋路徑或待另存路徑的寫入在進行，**或** failed 不是空的。
  → 用既有的 `setDirty`，webos 現有的關閉確認和 `beforeunload` 就會生效。
- 另存失敗不加進 failed，是因為 CadCraft 這時會保持 `cadcraft:dirty` 為 true（4.3），不需要 host 再記一次；匯出失敗也就不會讓視窗一直卡在未儲存。
  host 這邊的 failed 和「寫入進行中」是第二層保險：萬一上游改版讓 `cadcraft:dirty` 偵測失效，覆蓋原檔失敗仍然算未儲存。

### 5.4 鎖定檔

CadCraft 對每份文件在旁邊建立鎖定檔，每分鐘寫一次，關閉時刪掉：

- `Plan.dwg.cclock`、`Plan.dxf.cclock`（CadCraft 自己的）
- `Plan.dwl`、`Plan.dwl2`（只有 DWG；其他 DWG 程式認得的格式）

判斷：檔名以 `.cclock`、`.dwl`、`.dwl2` 結尾。

- 檔案總管的列表**隱藏**它們；`list` 這個 op **不過濾**；讀寫刪都不能擋。
- **關閉視窗時 host 要自己刪。** iframe 被移除時，CadCraft 在 `pagehide` 送的 `remove` 會被丟掉。
  CAD bridge 記下這個視窗 `createExclusive`／`write` 過的鎖定檔，`dispose()` 時：
  - 刪除**排進同一條佇列**，排在還沒寫完的寫入後面（否則佇列裡的心跳寫入會把鎖定檔建回來）；
  - 用不會導到登入頁的刪除，失敗不提示；
  - dispose 之後收到的訊息一律忽略。
- **dispose 不會執行的情況**：瀏覽器關掉、當掉、**登出**（整頁跳轉）。CadCraft 本來就會處理：
  - 它看鎖定檔**內容裡**的 `seen` 時間，超過 5 分鐘沒更新就當成過期（`app/drawing-lock.js:34`）。host 不需要用 mtime 判斷。
  - 鎖定檔裡有瀏覽器自己的 id（存在 localStorage）。**同一個瀏覽器**再開，會認出是自己的，不會提示（`app/drawing-lock.js:92`）。
  - 換一個瀏覽器或電腦、而且還沒過 5 分鐘，才會看到「某人正在編輯」，可以選「仍然開啟」。

### 5.5 其他

- 只處理來源是這個 iframe、而且同源的訊息（IframeHost 已做到）。
- 開檔時先找同一個 app、`keys` 裡有這個路徑的視窗，有的話還原並叫到前面。這個檢查放在 `maxInstances` 檢查**之前**。
- CAD 的 manifest **不能**設 `unloadWhenMinimized`：卸載會觸發 dispose，未存的修改會不見。

## 6. 不在這次範圍

- 多人同時編輯；寫入時的防覆蓋檢查（`ifMtime`，之後再說）
- Web OS 自己的開檔、另存新檔對話框（`openDialog`、host 主動送 `cadcraft:open`）
- 開著圖的時候，在檔案總管把它改名或搬走：CAD 會寫回舊路徑（產生新檔），`keys` 也會過期
- 持久化 storage（目前 `MemoryStorageAdapter`，重啟就沒了）

## 7. 已知風險

- **同源、沒有 sandbox**：CadCraft 的程式碼和 webos 主頁權限相同。release 要鎖定版本並比對 SHA-256。
  webos 模式不註冊 service worker（2.1），所以不會有舊版快取讓 SHA-256 鎖定失效。
- **CadCraft 內部規格**：`window.cadcraftDesktop`（`app/host.js:49`）、用來判斷未儲存的 `window.cadcraft.doc.dirty`（`app/cadcraft.js:540`）
  和 `.cc-doctab-dirty`（`app/doctabs.js:137`）、鎖定檔的命名，都不是公開 API。每次同步上游都要重跑測試。
- 頂端標籤會顯示「Desktop」，「儲存供離線使用」按鈕會被隱藏。
- 登入過期時 `filesClient` 會把整頁導到登入頁；鎖定檔每分鐘寫一次，所以最多一分鐘內就會跳頁。有 `cadcraft:dirty` 時，`beforeunload` 會先提醒。

## 8. 驗收

開檔、存檔

- [ ] 雙擊 `.dxf`、`.dwg` 能開啟，看得到圖；檔案不存在時由 preflight 顯示錯誤，不載入 CadCraft
- [ ] 修改後視窗標成未儲存；Ctrl+S 後原檔更新、沒有下載、檔案總管看得到修改時間變了、未儲存標記消失
- [ ] 另存新檔：同資料夾出現新檔，同名時自動改名，視窗標題換成新檔名；之後 Ctrl+S 寫到新檔
- [ ] 另存的目標被別人搶先建立（`exists`）：出現橫幅、標成未儲存、沒有蓋掉別人的檔案；再另存一次成功後恢復正常
- [ ] 同一個視窗開「新圖面」並存檔：新檔出現、標題換成它；之後原圖的 Ctrl+S 照樣覆蓋原檔，失敗時照樣出橫幅
- [ ] WBLOCK 匯出：新檔出現，但標題不變、不進文件集合
- [ ] 原圖存檔失敗（出現橫幅）後做一次 WBLOCK 匯出成功：橫幅和未儲存**不會**被清掉；原圖再存一次成功後才清掉
- [ ] WBLOCK 匯出失敗：跳通知、出現橫幅；但編輯器沒有未儲存的修改時，視窗不會一直算未儲存
- [ ] 選「唯讀開啟」後 Ctrl+S：照樣覆蓋原檔（開檔路徑在可覆蓋集合裡），不會一直回 `exists`
- [ ] 在 CadCraft 裡關掉原圖分頁（還開著另存的新檔）後，從檔案總管再開原圖：開新視窗，不會叫出這個視窗

失敗和上限

- [ ] 單檔超過 20 MB：通知＋紅色橫幅（寫出 20 MB）＋未儲存；再存一次成功後恢復
- [ ] 剩餘額度不夠（413 那條路）：訊息寫的是空間不足（寫出 200 MB），不是「分批上傳」

關閉、縮小、多視窗

- [ ] 有未儲存的修改時關閉視窗，會先確認
- [ ] 存檔進行中關閉視窗：會先確認；確認後檔案完整寫完，之後鎖定檔才被刪
- [ ] 有未儲存的修改時登出或關閉分頁：瀏覽器的 `beforeunload` 會先提醒
- [ ] 縮小再還原：圖和未儲存狀態都還在
- [ ] 同時開兩張不同的圖：未儲存、橫幅、鎖定檔各自獨立；開到 `maxInstances` 上限時有提示
- [ ] 同一個檔案再開一次，叫出原本的視窗；另存新檔後，再開原檔會開新視窗，再開新檔會叫出原本的視窗

鎖定檔

- [ ] 檔案總管看不到 `.cclock`、`.dwl`、`.dwl2`；CadCraft 的 `list` 看得到
- [ ] 鎖定檔每分鐘寫入，不會讓視窗變成未儲存、不跳通知、檔案總管不會閃一下
- [ ] 關閉視窗後鎖定檔被刪掉
- [ ] 登出後重新登入、在同一個瀏覽器馬上重開同一張圖：不會出現「某人正在編輯」

握手

- [ ] 在 CadCraft 設定裡換語言（頁面重新載入）：圖重新開啟，之前的請求不會錯亂
- [ ] 直接開 `/cadcraft/index.html?file=…`（沒有 host）：10 秒後顯示「這個頁面要從 Web OS 開啟」
- [ ] 握手版本不符時顯示橫幅，不會卡在空白畫面

## 9. 變更紀錄

**第 4.1 版**
- 5.3：「另存失敗」只被之後的**待另存**寫入成功清掉（和 5.2 的表一致；覆蓋原圖成功不會清掉它）。
- 新增 4.4：webos 端實作時定下的細節。原 4.4、4.5 改成 4.5、4.6。

**第 4 版**（回應 webos 端對第 3 版的審查）
- 4.3：`cadcraft:documents` 只用來決定標題和 `keys`，寫明它在哪些情況會少算；說明為什麼不從存檔目標算（`saveTargets` 是 CadCraft 內部變數，要改 CadCraft 才拿得到）。
  寫明 `cadcraft:dirty` 的偵測頻率，以及 CadCraft 在存檔進行中、失敗時都保持未儲存。
- 5.1：分成三個集合：可覆蓋集合（只增不減）、文件集合（標題、`keys`）、failed（依路徑記錄）。開檔路徑只暫時留在文件集合裡。標題規則補上集合變小、變空的情況。
- 5.2：可覆蓋集合用 `overwrite=true`；待另存失敗不進 failed；其他路徑寫入成功後也加進可覆蓋集合。
- 5.3：橫幅和未儲存依 failed 集合判斷，不再用單一個「上次失敗」開關。
- 4.1：重複 hello 時寫明哪些重設、哪些保留。
- 8：補上 B、C 情境的驗收項目。

**第 3 版**（回應 webos 端對第 2 版的審查）
- 4.4：`PAYLOAD_TOO_LARGE` → `quota`；CAD 用自己的上限訊息。
- 5.2：「待另存」在第一次寫入成功前每次都用 `overwrite=false`；鎖定檔不呼叫 `notifyChanged`；**其他路徑改成 `overwrite=false`**（避免蓋掉別人的檔案）。
- 5.1：「目前的文件」改成「文件集合」。新增 4.3 的 `cadcraft:documents`，讓 host 分得出另存新檔和匯出（WBLOCK、eTransmit 也走 `saveDialog`）。
- 4.1：hello 等 10 秒；重複的 hello 視為新頁面。
- 5.4：dispose 的刪除排進佇列、不導到登入頁、之後的訊息忽略；登出也不會 dispose；同一個瀏覽器重開不會提示。
- 5.5：`instanceKey`／`keys` 的檢查在 `maxInstances` 之前；不設 `unloadWhenMinimized`。
- 2.1（新）：CadCraft 端確認的行為——多份文件、沒有開啟對話框、另存失敗不換路徑、會自己重新載入、不註冊 SW。
- 6：開著圖時改名或搬走，不在範圍。
- 8：補上 webos 端建議的項目，另加「新圖面」「WBLOCK」「登出後重開」「換語言」。

**第 2 版**：依 webos 端第一次審查修訂（錯誤碼表、大小上限、`cadcraft:dirty`、hello、鎖定檔由 host 在 dispose 時刪）。
