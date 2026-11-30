# 降低打包流程對 PHP 的依賴：現況與方案

記錄日期：2026-11-30。第 1 節的實測數字來自 0.11（`dev` 分支 `f4e08130`）；行號與行數已對照合併 0.12 後的 `dev`（`179cd7d6`）更新。

> **結論（2026-11-30）：採用第四個方案「機械化轉換」，見 [nophp.md](nophp.md)。** PHP 範本由程式自動轉成 JavaScript（Node 版）
> 或 Go，產生的頁面和真 PHP 逐 byte 相同，已合併進 `dev`（`3474e964`）。下面第 3 節的方案 C（php-wasm）曾在分支
> `explore/php-wasm` 驗證（82 個 case 逐 byte 相同），因 GPL 授權、需要 Node 24.18 與約 100 MB 下載而未採用；該分支已刪除，
> 最後的 commit 是 `8bc615e6`。本文件以下保留當時的分析。

## 1. 現況

- 瀏覽器版（browser edition）可以自己打包並放到網站上：`node devshell/edition.mjs` 產出一個純靜態資料夾
  （0.11 為 3566 個檔案、373.5 MB，其中說明文件 224 MB、語言檔 68 MB；0.12 為 5466 個檔案、439.6 MB），放在任何子目錄都能跑，伺服器不需要 PHP 或 Node。
- 已實測：放在根目錄與 `/tools/` 子目錄，用 headless Chrome 開啟，介面正常載入、console 無錯誤。
  只有外掛找不到 `zh` 翻譯檔的 404，不影響使用。
- 產出中沒有防止被 iframe 嵌入的程式碼，也沒有設 X-Frame-Options。建議同網域嵌入：跨網域 iframe 可能限制
  開檔／存檔對話框與「離線使用」（service worker）。這點尚未實測。
- `npm test`：9 個測試檔全部通過。
- 專案**沒有使用 Vite 或任何打包工具**：`package.json` 沒有 dependencies，程式是原生 ES modules，
  靠瀏覽器的 import map（來自 `app/manifest.json`）載入；第三方函式庫由 `devshell/fetch-vendor.mjs`
  依 `devshell/vendor.json` 的固定版本下載並驗證。
- 商標（`TRADEMARKS.md`）：程式碼是 Apache-2.0，但名稱與 logo 不在授權內。原版未修改的 release 可沿用
  CadCraft 名稱；含自己修改的版本（例如 `dev`）若公開提供，需改名並拿掉 logo。

## 2. PHP 在打包流程中做什麼

PHP 只在**打包時**當模板引擎用，產出的網站本身不需要 PHP。原因是 CadCraft 原本是 getcadcraft.com
（PHP 網站）的一部分，開源 repo 沿用官網同一套模板與類別，確保官網和自行打包的頁面一致。

| 用途 | 檔案 | 是否必要 |
|---|---|---|
| 產生 `index.html` | `devshell/render.php --edition`，由 `devshell/edition.mjs:238` 呼叫 | 打包時必要 |
| 編譯說明文件（`app/help/*.md` → `help.js`） | `devshell/build-help.php` | 只有修改說明的 `.md` 時才需要；編譯結果已在 repo 中 |
| 開發伺服器即時重新產生頁面 | `devshell/serve.mjs:89` | 可省略；沒有 PHP 時改用預先產生的 `devshell/index.html` |

`render.php` 產生 `index.html` 時會：

- 把 `app/ui.inc`、`app/settings.inc` 與外層框架組成頁面，並填入翻譯字串（`Lang::t` / `Lang::e`）；
- 產生 import map，把 `/assets/vendor/<lib>/current/` 換成固定版本號；
- 把網址改成相對路徑（所以能放在任何子目錄）；
- 寫入瀏覽器版開關（圖庫、雲端、帳號、跨 app 交接都關閉，不連到官網）；
- 嵌入「離線使用」的檔案清單與內建工作區版面。

repo 中預先產生的 `devshell/index.html` 是開發版（絕對路徑、沒有瀏覽器版開關），不能直接當成瀏覽器版的頁面。

### 牽涉的 PHP 程式碼（約 2,500 行）

| 檔案 | 行數 | 來源 |
|---|---|---|
| `app/ui.inc` | 786 | 上游，每次發版都會改 |
| `app/settings.inc` | 306 | 上游 |
| `devshell/site/core/components/app-settings.inc` | 552 | 從上游官網同步 |
| `devshell/site/core/classes/Lang.php` | 410 | 從上游官網同步 |
| `devshell/render.php` | 285 | 開發工具 |
| `devshell/stubs.php` | 206 | 開發工具（補上官網特有的函式，以及 `AppBuilds` 類別） |

- 模板（0.11 時統計）：47 個 `if`、13 個 `foreach`，約 970 次 `e()` / `t()`（跳脫與翻譯）。
- 周邊程式碼：約 60 種 PHP 內建函式（如 `preg_replace_callback`、帶旗標的 `json_encode`、`htmlspecialchars`），
  以及 static class、closure。
- 上游持續更新：`devshell/site` 被同步 commit 改過 11 次，每次發版都會改到 `ui.inc`。

## 3. 方案比較

### A. 用 Node 自己寫 PHP 解析器／直譯器：不採用

等於在 JS 重新實作一部分 PHP（陣列語意、PCRE 與 JS 正規表示式差異、上述內建函式）。工作量比重寫還大，
且上游只要用到新的內建函式就會壞。

### B. 移除 PHP，用 JS 重寫：可行，但維護成本持續存在

約 2,500 行，預估幾天可完成。成本在之後：上游每次修改 `ui.inc` 或同步 `devshell/site`，都要手動移植到 JS 版。
只有在決定長期分家、不再合併上游時才划算。

### C. 保留 PHP 檔，在 Node 中執行 WebAssembly 版 PHP：建議

使用 `@php-wasm/node`（WordPress Playground 的 PHP WebAssembly 版本），在 Node 中執行真正的 PHP。
PHP 檔不動，理論上輸出與系統 PHP 完全相同，系統不需安裝 PHP。

預計改動：

- `devshell/edition.mjs:54-55`、`:238`：沒有設定 `PHP_BIN` 時改用 php-wasm 執行 `render.php`；
- `devshell/serve.mjs:89`、`devshell/build-help.php` 的呼叫端比照處理。

代價：

- 會是專案第一個 npm 依賴。只裝一個 PHP 版本約 90 MB（`@php-wasm/node` 30 MB + `@php-wasm/node-8-3` 60 MB）；
  直接裝 `@php-wasm/node` 會拉進所有版本（約 465 MB），要避免。
- 替代做法：比照 `devshell/vendor.json` 以固定版本按需下載並驗證，讓 `package.json` 維持沒有依賴。

## 4. 結果

- 方案 C（php-wasm）：在分支 `explore/php-wasm` 完成逐 byte 比對（82 個 case 相同），未採用；分支已刪除（commit `8bc615e6`）。
- 採用的做法：機械化轉換（方案 B 的自動化版本，上游改了範本不用手動移植），見 [nophp.md](nophp.md) 與
  [devshell/nophp/README.md](../devshell/nophp/README.md)。`serve.mjs`、`edition.mjs` 用 `CC_RENDER=php|node|go` 選擇，
  沒有 PHP 時自動用 Node 版。
- 原本「下一步」第 3 項的比對測試已做：`devshell/nophp/compare.mjs`（對照真 PHP）與 `tests/bin/test-nophp.mjs`（`npm test`）。
