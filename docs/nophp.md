# 不用 PHP 產生頁面：Node 版與 Go 版（機械化轉換）

記錄日期：2026-11-30。在分支 `explore/no-php-go-node` 開發（從 `dev` `c3296911` 開出），已合併進 `dev`（`3474e964`），分支已刪除。
背景與其他方案見 [php-dependency.md](php-dependency.md)（方案 A/B/C）；php-wasm 的驗證與計畫在已刪除的分支 `explore/php-wasm`（commit `8bc615e6`）。

## 0. 一句話說明

把 PHP 範本**用程式自動轉成** JavaScript（Node 版）或 Go（Go 版）。PHP 原始檔一行都不改，仍然是唯一的原始碼；
上游改了 `ui.inc`，重新轉換即可（Node 版是每次執行時自動轉）。兩版產生的頁面和真 PHP **逐 byte 相同**（第 2 節）。
另外測試了 Go 用 `go:embed` 把整個瀏覽器版包進單一執行檔，可以直接啟動（第 5 節）。

## 1. 做法

### 1.1 哪些是機械化轉換、哪些是手寫

| 檔案 | 處理方式 | 原因 |
|---|---|---|
| `devshell/render.php` | 機械化轉換 | 頁面本身（範本＋組頁邏輯） |
| `app/ui.inc`、`app/settings.inc` | 機械化轉換 | 上游每次發版都會改 |
| `devshell/site/core/components/app-settings.inc`、`app-splash.inc` | 機械化轉換 | 從官網同步，會改 |
| `devshell/stubs.php`（206 行）、`devshell/site/core/classes/Lang.php`（410 行） | **手寫移植一次**（各一份 JS、一份 Go） | 是 class 函式庫，不是範本；用 sha256 釘住 |

轉換器的三個步驟（兩版相同，Go 版是逐行照 Node 版移植）：

1. **Lexer**：照 PHP 自己的切法——`<?php` 之外是 HTML、`<?=` 等於 `echo`、`?>` 等於 `;` 並吃掉緊接的一個換行
   （這一點不照做，輸出就會差一個換行）。
2. **Parser**：PHP 8 的運算子優先順序（Pratt parser），支援這些檔案實際用到的語法：`if/elseif/else`（含 `: … endif;`）、
   `foreach`（含 `[$a, $b]` 解構）、`for`、`continue 2`、closure（`function () use (…)`、`fn () =>`，含 closure 內夾 HTML）、
   `??`、`?:`、`??=`、陣列 `+`、`...` 展開、具名函式（含條件式宣告）、`global`、`require`、`@`、型別轉換、字串內插。
3. **Writer**：每個敘述轉成呼叫 runtime 的程式碼。Node 版產生 JS（執行時 `new Function` 載入），Go 版產生 `.go`
   （`go generate` 寫進 `devshell/nophp/go/tpl/`，經 `gofmt`）。

Runtime 照 PHP 的語意實作：有序陣列（int/string 鍵，`"12"` 自動變 `12`）、賦值即複製、int 與 float 分開、
`echo` 浮點數（precision 14）與 `json_encode`（serialize_precision -1）的格式、`json_encode` 的 `JSON_HEX_*` 等旗標、
`htmlspecialchars`、`version_compare`（照 `versioning.c` 逐步移植）、`round`、PCRE 的 `$`（也吻合結尾換行前）、
PHP 8 的寬鬆比較，以及 PHP 命令列印警告的格式（`\nWarning: … in 檔案 on line N\n`，印進頁面裡）。

### 1.2 防呆：不會悄悄產生錯的頁面

- **不認得的語法**（`match`、`switch`、class、參考 `&$x`…）：轉換時直接停，印出「檔名:行號: "match" is not supported」。
- **沒實作的函式／類別**：執行到時停，印出名稱與位置；`inc2js.mjs --check` / `inc2go -check` 事先列出。
- **手寫移植的 `stubs.php`、`Lang.php` 被上游改了**：sha256 不符就停，要求重新移植（`NOPHP_ALLOW_CHANGED=1` 可強制略過）。
- **Go 版**：`.inc` 改了但沒重新 `go generate` → 拒絕執行，提示要重新產生（Node 版沒有這個問題：每次執行都重新轉換）。

以上都實測過（第 2 節最後一項）。

## 2. 驗證結果

對照組：Docker `php:8.3-cli`（PHP 8.3.37，無 intl）。

| 項目 | Node 版 | Go 版 |
|---|---|---|
| `compare.mjs`：`render.php` 開發版、en-XA、76 個語系、cookie／`?lang=` 共 85 個 case | 85/85 逐 byte 相同 | 85/85 逐 byte 相同 |
| `fixtures/semantics.php`（浮點格式、json 旗標、PHP 8 比較、closure 傳值、警告格式、version_compare…） | 相同 | 相同 |
| `edition.mjs --version 0.12` 整個資料夾（5,466 檔、440 MB）vs 用真 PHP 打包 | 只有 `release.json` 的打包時間不同 | 同左 |
| `serve.mjs` 開發伺服器（cookie `ja`、`?lang=de`）vs 真 PHP | 相同 | 相同 |
| `npm test`（新增 `test-nophp.mjs`；`test-devshell-lang.mjs` 沒有 PHP 時不再略過頁面檢查） | 通過 | 通過 |
| 改了 `.inc`／加入不支援的語法 | 自動套用修改／停在 `settings.inc:308` | 拒絕執行並提示 `go generate`／停在 `settings.inc:308` |

比對時找到並修正的差異：`json_encode` 的 `'`（HEX_APOS）、`-0.0` 常數變成 `0`、Go 的 `ucfirst` 弄壞 UTF-8、
PHP 8.3 的警告文字是 `Trying to access array offset on null`，以及 `$a > $b` 的求值順序。

另外發現：從 repo 直接跑 `render.php --edition` 時，真 PHP 會把 `Warning: Undefined array key "bootstrap"` 印進頁面
（因為 repo 的 `devshell/app.json` 沒有 `shell` 鍵；`edition.mjs` 暫存的 `app.json` 有，所以正式打包沒有這個問題）。
兩版連這個警告也印得一模一樣。

## 3. 怎麼測

日常使用（三種產物的差別、各種情境該下哪個指令、注意事項）見 [devshell/nophp/README.md](../devshell/nophp/README.md)。

最簡單是用 repo 根目錄的 `Makefile`：`make` 列出全部指令（`make node-serve`、`make go-serve`、`make go-edition`、
`make server-run`、`make compare`…）。`HOST=0.0.0.0` 讓區網其他電腦也能開（伺服器會列出本機可連的位址），
例如 `make node-serve HOST=0.0.0.0`、`make server-run HOST=0.0.0.0 PORT=8080`。下面是它背後的指令：

```sh
# 不用 PHP 跑開發伺服器、打包瀏覽器版（CC_RENDER 不設：有 PHP 用 PHP，沒有就用 Node 版）
CC_RENDER=node node devshell/serve.mjs
CC_RENDER=go   node devshell/serve.mjs                       # 需要 Go；第一次會自動 go build（約 1 秒）
CC_RENDER=node node devshell/edition.mjs --version 0.12

# 直接當成 php 用
node devshell/nophp/node/php.mjs devshell/render.php --lang ja > /tmp/ja.html
.cc-nophp/bin/nophp devshell/render.php --edition 0.12 > /tmp/ed.html

# 和真 PHP 逐 byte 比對（需要 Docker，或 PHP_BIN 指向一個 PHP）
node devshell/nophp/compare.mjs --ref        # 產生對照組，存在 .cc-nophp/ref/（不 commit）
node devshell/nophp/compare.mjs              # Node 版與 Go 版各 86 個 case；--quick 只比 5 個語系；--only node|go

# 不需要 PHP 的回歸測試（npm test 也會跑）
npm test -- --only test-nophp.mjs

# 轉換器本身
node devshell/nophp/node/inc2js.mjs --out /tmp/js app/ui.inc            # 看轉出來的 JS
node devshell/nophp/node/inc2js.mjs --check devshell/render.php app/*.inc
(cd devshell/nophp/go && go generate ./... && go run ./cmd/inc2go -check) # Go 版：重新產生 tpl/*.go

# Go 單一執行檔（第 5 節）
node devshell/nophp/build-edition-server.mjs --version 0.12            # → dist/cadcraft-edition-v0.12.0-linux-amd64
node devshell/nophp/build-edition-server.mjs --os windows --arch amd64 # 跨平台編譯
./dist/cadcraft-edition-v0.12.0-linux-amd64 --open
```

## 4. 兩版比較

| | Node 版 | Go 版 |
|---|---|---|
| 程式碼 | `devshell/nophp/node/`，約 2,160 行 | `devshell/nophp/go/`，約 5,380 行（另有產生的 `tpl/*.go` 約 3,500 行） |
| 需要的工具 | 只要 Node（專案本來就要） | Go 1.24+；依賴 `golang.org/x/text`（複數規則） |
| 改了 `.inc` 之後 | 什麼都不用做，下次執行自動轉換 | `go generate ./...` 再 `go build`（`CC_RENDER=go` 會自動 build，但 generate 要手動） |
| 產生一頁的時間 | 約 0.26–0.32 秒（含 Node 啟動），133 MB 記憶體 | 約 0.05–0.07 秒，25 MB 記憶體 |
| 產出 | 無（直接執行） | `nophp` 執行檔 5 MB，可跨平台編譯 |
| 語言數 | 專案維持「JS（＋上游的 PHP 原始檔）」 | 多一種語言：Go |
| 複數形（`Lang::pluralCategory`） | `Intl.PluralRules`（與 PHP＋intl 的 ICU 同一份 CLDR 資料） | `x/text/feature/plural`（同上） |
| 授權 | 全部自寫，Apache-2.0 | 自寫＋`x/text`（BSD-3） |

兩版都不需要 php-wasm（GPL）或 Docker，也都不需要 Node 24。

## 5. Go 單一執行檔：可以，已實測

`devshell/nophp/go/cmd/edition-server/` 用 `//go:embed all:site` 把整個瀏覽器版包進執行檔，`http.FileServer` 提供檔案，
MIME 類型照 `.htaccess`／`web.config`。`build-edition-server.mjs` 先打包瀏覽器版（用哪個 `CC_RENDER` 都可以），放進
`site/`，再 `go build`，結束後清掉 `site/`。

| 項目 | 結果 |
|---|---|
| 大小 | 不壓縮 443.7 MB；**預設先 gzip 再嵌入：105 MB**（5,164 個檔案，440 MB → 99 MB），送出時帶 `Content-Encoding: gzip`，不支援 gzip 的用戶端由伺服器即時解壓 |
| 建置時間 | 打包約 4 秒＋`go build` 2–11 秒 |
| 執行時記憶體 | 約 17 MB（嵌入的檔案按需讀取） |
| 跨平台 | 在 Linux 上產生 Windows `.exe`（PE32+ x86-64），同一個指令加 `--os windows` |
| 正確性 | `index.html` 與真 PHP 打包的相同；隨機 300 個檔案解壓後逐 byte 相同；`.wasm` 送 `application/wasm` |
| 瀏覽器實測 | headless Chrome 開啟：介面完整載入（325 個工具列按鈕、3 個 canvas、依瀏覽器語言切成簡體中文），console 只有一個外掛 `electrical/lang/zh.json` 的 404（任何伺服器都一樣，見 php-dependency.md） |

**重點：「用 Go 包成單一執行檔」和「用哪個語言轉換範本」是兩個獨立的決定。** 瀏覽器版是純靜態檔，
Go 伺服器只負責提供檔案；上面的 105 MB 執行檔就是用 Node 版轉換器打包、再由 Go 嵌入的。

**單一執行檔不含檔案庫整合**（開檔、存檔接到 Nextcloud 等）。橋接和怎麼編譯無關：是在執行檔前面放一個前門，
由前門把橋接腳本塞進網頁，執行檔一行都不用改（`make bridge-run`、`make bridge-test`；
見 [integrations/file-manager-bridge/README.md](../integrations/file-manager-bridge/README.md)）。

## 6. 已知限制

- **只支援這些檔案用到的 PHP。** 上游若在範本用了新語法或新函式，轉換或執行會停下來並指出位置；需要在轉換器或
  runtime 補上（兩版各補一次）。目前用到約 60 個 PHP 內建函式。
- **`stubs.php`、`Lang.php` 是手寫移植**，上游改了會被 sha256 擋下，要手動同步兩份。
- **複數形**：對照組 PHP 沒有 intl（一律 `other`），兩版用 CLDR 規則（等同有 intl 的 PHP）。目前頁面沒有複數字串，所以輸出相同；
  以後若有，結果會跟「有 intl 的 PHP」（官網）一致。
- **`build-help.php`（說明文件編譯）沒有處理**：它用到官網的 `Help.php`，不在這次範圍；`help.js` 已在 repo 中，只有改說明的 `.md` 才需要 PHP。
- `tests/tools/` 底下的 `.php` 是官網測試工具，沒有處理。
- 瀏覽器版的 `INSTALL.md`（`edition.mjs` 產生）仍寫「需要 PHP 8.1」，等決定之後再改。

## 7. 需要你決定的事

1. **範本轉換用哪一版。** 建議 **Node 版**：專案本來就只需要 Node，改了 `.inc` 不用任何步驟，程式碼少一半；
   開發伺服器每頁 0.3 秒對開發來說夠用。Go 版快 5 倍、記憶體少，但多一種語言與一個 generate 步驟。
   兩版同時維護要付兩倍成本，建議只留一版。
2. **要不要提供 Go 單一執行檔版的瀏覽器版**（第 5 節）。它和第 1 題無關，可以單獨採用：只需要
   `cmd/edition-server/main.go`（約 140 行）與 `build-edition-server.mjs`。
3. **`CC_RENDER` 預設值。** 目前不設時「有 PHP 用 PHP，沒有用 Node 版」，行為對已裝 PHP 的人不變。確定之後可以改成預設 Node 版，
   並更新 `BUILDING.md` 與 `INSTALL.md`。
4. ~~**`explore/php-wasm` 分支**~~：已刪除（2026-11-30，commit `8bc615e6`），php-wasm 不採用。

## 8. 檔案

| 檔案 | 說明 |
|---|---|
| `devshell/nophp/node/inc2js.mjs` | Node 版轉換器（lexer／parser／JS writer），也可單獨執行 |
| `devshell/nophp/node/rt.mjs`、`fns.mjs` | PHP 值與內建函式 |
| `devshell/nophp/node/shell.mjs` | 手寫移植的 `stubs.php`、`Lang.php` |
| `devshell/nophp/node/php.mjs` | 當成 `php` 用的入口 |
| `devshell/nophp/go/conv/` | Go 版轉換器（`parse.go` 逐行照 `inc2js.mjs`，`gen.go` 寫 Go） |
| `devshell/nophp/go/php/` | Go 版 runtime（`value.go`、`lib.go`、`fns.go`、`rt.go`、`shell.go`） |
| `devshell/nophp/go/tpl/` | `go generate` 產生的範本（勿手改） |
| `devshell/nophp/go/cmd/nophp`、`cmd/inc2go`、`cmd/edition-server` | 執行檔：`php` 替代品、轉換器、單一執行檔伺服器 |
| `devshell/nophp/runner.mjs` | `CC_RENDER` 的選擇；`serve.mjs`、`edition.mjs` 用它 |
| `devshell/nophp/compare.mjs` | 和真 PHP 逐 byte 比對 |
| `devshell/nophp/build-edition-server.mjs` | 產生單一執行檔 |
| `devshell/nophp/fixtures/semantics.php`、`semantics.expected.txt` | PHP 語意測試與 PHP 8.3 的輸出 |
| `tests/bin/test-nophp.mjs` | `npm test` 的回歸測試（不需要 PHP） |
