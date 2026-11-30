# nophp 使用說明：不用 PHP 產生 CadCraft 的頁面

這個資料夾讓開發、打包都不需要安裝 PHP。做法、驗證結果與兩版的比較見 [docs/nophp.md](../../docs/nophp.md)；
這份只講**怎麼用**。所有指令都在 repo 根目錄執行，`make` 會列出全部。

## 1. 先分清楚：會產生三種東西

| | 是什麼 | 怎麼產生 | 怎麼用 |
|---|---|---|---|
| **A. 頁面產生器** | 取代 `php` 指令的程式。給它 PHP 檔，印出 HTML 就結束。**不是伺服器** | Node 版：不用產生（`devshell/nophp/node/php.mjs`）<br>Go 版：`make go-build` → `.cc-nophp/bin/nophp`（5 MB） | 通常不直接用，由 B、C 在背後呼叫 |
| **B. 開發伺服器** | `devshell/serve.mjs`（Node），每次重新整理都用 A 重新產生頁面 | 不用產生 | `make node-serve` 或 `make go-serve` |
| **C. 單一執行檔** | 網頁伺服器，裡面嵌入整個瀏覽器版（5,466 個檔案）。不需要 Node、PHP | `make server` → `dist/cadcraft-edition-v0.12.0-<os>-<arch>`（105 MB） | `make server-run`，或直接執行那個檔案 |

另外 `make node-edition` / `make go-edition` 會打包出**瀏覽器版資料夾**（`dist/cadcraft-browser-edition-v0.12.0/`），
可以放到任何網頁伺服器（Apache、nginx…）。C 就是把這個資料夾嵌進一個執行檔。

## 2. 我想要……

| 想做的事 | 指令 |
|---|---|
| 開發時在瀏覽器看 app，改了程式重新整理就看到 | `make node-serve`（或 `make go-serve`），開 http://127.0.0.1:8000/ |
| 同上，但讓區網其他電腦也能開 | `make node-serve HOST=0.0.0.0` |
| 看某個語言的頁面 | 開發伺服器網址加 `?lang=ja`，或 `make node-render LOCALE=ja` 存成 `.cc-nophp/out/node.html` |
| 打包瀏覽器版，放到自己的網頁伺服器 | `make node-edition` → `dist/cadcraft-browser-edition-v0.12.0/` |
| 給別人一個檔案，執行就能用 | `make server` → `dist/cadcraft-edition-v0.12.0-linux-amd64` |
| 給 Windows／Mac 的人 | `make server TARGET_OS=windows`、`make server TARGET_OS=darwin TARGET_ARCH=arm64` |
| 在自己電腦啟動單一執行檔 | `make server-run`（會開瀏覽器）；區網用 `make server-run HOST=0.0.0.0` |
| 開檔、存檔接到檔案庫（Nextcloud 等），不用下載 | `make bridge-run`；單一執行檔本身不含這個功能，見 [檔案庫整合](../../integrations/file-manager-bridge/README.md) |
| 確認產生的頁面和真 PHP 一樣 | `make compare-ref` 一次（需要 Docker），之後 `make compare` |
| 跑測試 | `make test` |

## 3. A 和 C 的差別

`nophp devshell/render.php` 和單一執行檔（`make server-run`）常被搞混：

| | A：`.cc-nophp/bin/nophp devshell/render.php` | C：`make server-run` |
|---|---|---|
| 執行後 | 印出**一頁** HTML，結束 | 一直執行，監聽 `HOST:PORT`，提供整個 app |
| 內容 | 只有頁面本身 | 頁面＋JS、wasm、翻譯檔、第三方函式庫 |
| 頁面種類 | **開發版**：絕對路徑 `/assets/…`、開發用功能、語言在產生時決定 | **瀏覽器版**（`--edition 0.12`）：相對路徑、啟動畫面、預設 PRO-cad1 版面、關閉雲端與帳號、瀏覽器端翻譯、可離線 |
| 執行時需要 | repo 裡的 `app/`、`devshell/site/`、`devshell/app.json` | 什麼都不用，單一檔案可以拿到別台電腦 |
| 改了程式之後 | 下次執行就是新的（Go 版改 `.inc` 要先 `make go-generate`） | 建置當下的快照，要重新 `make server` |

A 的輸出不能單獨在瀏覽器開：頁面裡的 `/assets/…` 要靠 B 對應到 `app/`、`devshell/site/`、`devshell/vendor/`。
C 的首頁其實就是 A 加上 `--edition 0.12` 產生，再由 `edition.mjs` 改寫路徑後嵌入的。

## 4. Node 版還是 Go 版

產生的頁面完全一樣（逐 byte），只差在使用方式：

| | Node 版（`node-*`） | Go 版（`go-*`） |
|---|---|---|
| 需要 | Node（專案本來就要） | Go 1.24+ |
| 改了 `.inc`（`ui.inc`、`settings.inc`…） | 什麼都不用做 | `make go-generate`（`go-build`、`go-serve` 會自動跑） |
| 產生一頁 | 約 0.3 秒 | 約 0.05 秒 |

`make server` 預設用 Node 版產生頁面；`make server RENDER=go` 改用 Go 版，兩者做出的執行檔相同。

## 5. 可調整的變數

寫在 `make` 後面（`make server-run PORT=8080`）或前面當環境變數（`PORT=8080 make server-run`）都可以。

| 變數 | 預設 | 說明 |
|---|---|---|
| `VERSION` | `0.12` | 瀏覽器版的版本（`x.y` 或 `dev`） |
| `LOCALE` | 英文 | `node-render`／`go-render` 的語言，例如 `ja`、`zh-Hant`、`en-XA`（偽語系） |
| `HOST` | `127.0.0.1` | `0.0.0.0` = 所有網路介面，區網其他電腦也能開；伺服器會列出可連的網址 |
| `PORT` | `8000` | 連接埠 |
| `RENDER` | `node` | `make server` 用哪一版產生頁面（`node` / `go` / `php`） |
| `TARGET_OS`／`TARGET_ARCH` | 本機 | 單一執行檔的目標平台：`linux` `darwin` `windows` ／ `amd64` `arm64` |

不透過 `make` 時，`serve.mjs`、`edition.mjs` 用環境變數 `CC_RENDER=php|node|go` 選擇；不設時有 PHP 就用 PHP，沒有就用 Node 版。

## 6. 要注意的地方

- **`make server-run` 只在執行檔不存在時才建置。** 已經建過就直接執行舊的。改了程式之後要先重新建置：
  `make server && make server-run HOST=0.0.0.0`。
- **Go 版改了 `.inc` 要重新產生。** 沒跑 `make go-generate` 的話，`nophp` 會拒絕執行並提示，不會產生舊的頁面。
- **`HOST=0.0.0.0` 會讓同一個網路的人都能開。** 單一執行檔與開發伺服器都沒有帳號密碼，只在信任的網路使用。
- **上游改了 `devshell/stubs.php` 或 `Lang.php`**：兩版都會停下來，要求把修改移植到
  `node/shell.mjs` 與 `go/php/shell.go`（這兩個是手寫移植，見 docs/nophp.md 第 1 節）。
- **遇到不支援的 PHP 語法或函式**：會停下來並印出檔名與行號，需要補轉換器或 runtime。
- 產物都不會進 git：`.cc-nophp/`（Go 執行檔、render 輸出、PHP 對照組）與 `dist/`。`make clean` 刪掉執行檔與 render 輸出。

## 7. 對外連線（2026-11-30 檢查）

用 headless Chrome 開頁面 45 秒、記錄每個請求：開發伺服器（Node 版、Go 版）與單一執行檔都是 **0 個對外請求**。

- **硬體規格回報已關掉**：`devshell/stubs.php` 的 `AppBuilds::hardware()` 一律回答 false，這個 repo 產生的頁面
  （開發版、瀏覽器版）都不載入 `app-hardware.js`，不偵測、也不送 `POST https://getcadcraft.com/api/v1/hardware`。
  （之前開發伺服器每月會送一次匿名的 GPU／CPU／螢幕資訊；瀏覽器版本來就不送。）
- **只有自己開啟的功能才會連外**：地圖圖層（你輸入的圖磚網址）、即時協作（WebSocket）、LIMS／historian 伺服器、
  WaterWorks 即時資料、regs 外掛「安裝地區法規」（getcadcraft.com 的 Library）。沒有開就不會連。
- **工具會下載、不會上傳**：`fetch-vendor.mjs`／`serve.mjs` 從 getcadcraft.com 下載固定版本的第三方函式庫
  （`serve.mjs --offline` 不下載）；`npm test` 會 `npm install`／`pip install` 測試用套件（`--offline` 略過）；
  Go 版編譯時從 proxy.golang.org 下載 `golang.org/x/text`；`compare-ref` 用 Docker 拉 `php:8.3-cli`。
- AI 功能在這個 repo 裡沒有任何模型供應商的位址：模型來自 Studio 或另外安裝的 own-ai-key 外掛。

## 8. 單一執行檔的選項

```sh
./dist/cadcraft-edition-v0.12.0-linux-amd64                       # http://127.0.0.1:8000/
./dist/cadcraft-edition-v0.12.0-linux-amd64 --addr 0.0.0.0:8080   # 所有網路介面，連接埠 8080
./dist/cadcraft-edition-v0.12.0-linux-amd64 --open                # 啟動後打開瀏覽器
./dist/cadcraft-edition-v0.12.0-linux-amd64 --isolate require-corp # 加上 COOP/COEP 標頭（需要時才用）
```

檔案預設以 gzip 壓縮後嵌入（440 MB → 105 MB），送出時帶 `Content-Encoding: gzip`；不支援 gzip 的用戶端由伺服器解壓。
`node devshell/nophp/build-edition-server.mjs --no-gzip` 可以做不壓縮的版本（444 MB）。

單一執行檔**只負責送出 CadCraft 網頁**，沒有登入、不存檔案，也不含檔案庫橋接：單獨執行時，開檔、存檔和一般瀏覽器版一樣（存檔會下載）。
要接檔案庫，是在它前面放一個「前門」（`make bridge-run`，或正式用 nginx），由前門把橋接腳本塞進網頁；執行檔本身不用改，
也不需要另外編譯。說明見 [integrations/file-manager-bridge/README.md](../../integrations/file-manager-bridge/README.md)。
