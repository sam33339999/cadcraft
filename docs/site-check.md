# site-check：和線上版對照，找出 repo 漏掉的東西

`make site-check`（`devshell/site-check.mjs`）把 getcadcraft.com 上**同一個版本**的頁面，和我們打包出來的瀏覽器版頁面並排比對，
列出「網站有、這裡沒有」的東西。合併上游新版之後跑一次，就知道要補什麼，不用等到畫面看起來怪怪的才發現。

## 為什麼需要它

上游的 repo 有兩種 shell 檔案，都沒有辦法自動跟上網站：

| 檔案 | 來源 | 會漏掉什麼 |
|---|---|---|
| `devshell/site/`（JS、CSS、樣式檔、`app-settings.inc`） | 上游發版時從網站同步過來的複本 | 同步時沒帶到的檔案。例如 0.12 只帶了 13 個介面樣式中的 3 個，PRO-cad1 預設就失效了 |
| `devshell/render.php`、`devshell/stubs.php` | 上游**手寫**的簡化版，模仿網站的 `app-shell.inc`、`app-bar.inc`、`AppBuilds`。網站的原始檔沒有公開 | 網站改了，手寫版沒跟上。例如新的上方列、`data-cc-ws-edit`、「關於」對話框 |

網站的 PHP 看不到，但它**輸出的頁面**和它**提供的檔案**是公開的。這個工具就比對這兩樣。

## 用法

```sh
make site-check                 # 比對 VERSION（Makefile，現在是 0.12.1）
make site-check ARGS=--app      # 連 app 本身的檔案一起比（約 800 個請求，20 秒）
make site-check ARGS=--fix      # 把本機「完全沒有」的 shell 檔和樣式檔下載回來（不覆蓋任何已有的檔案）
node devshell/site-check.mjs --local http://127.0.0.1:8000/   # 直接比對執行中的單一執行檔
```

本機頁面是用 `edition.mjs` 打包到暫存目錄產生的，和真正的離線版一模一樣，不需要 PHP，約 4 秒。
線上頁面用 `/use/<app>/<版本>`，**不是** `/use/<app>`：後者跑的是網站目前的預設版本，可能和你比的版本不同。

結束碼（直接跑 `node devshell/site-check.mjs`）：沒有新的差異是 0，有新的差異是 1，跑不起來（網路、打包失敗）是 2。透過 `make` 跑時，只要失敗，make 一律回傳 2。

## 它比什麼

| 區塊 | 對應到哪裡 | 例子 |
|---|---|---|
| `<html>` 屬性 | `render.php` 的 `<html>`，以及 inline script 設定的屬性。值是運算式時記成 `(script)`，所以「線上會設、本機不會設」也抓得到 | `data-cc-ws-edit`、`data-cc-ws-paint` |
| `<body>` class | `render.php` 的 `<body class>` | `shell-bar-next`、`shell-lab` |
| 上方列 | `render.php` 的 `<header class="app-bar">`（網站的 `app-bar.inc`） | Find、「更多」選單 |
| 內嵌設定 | `render.php` 的 `<script type="application/json" id=…>` | `cc-workspace` 的樣式清單和預設、`cc-pen` |
| 載入的檔案 | `<script>`、`<link>`、import map、modulepreload | |
| 元件 | 頁面上的 `data-*`。只在線上出現，代表網站有某個元件的 HTML，`render.php` 沒輸出 | `data-about`（關於對話框）、`data-newhere`（新手導覽） |
| 檔案內容 | 線上引用到的 shell 檔、內建樣式（`--app` 再加上 app 檔）逐 byte 比對 | |

網站凍結版本時，會把 `/assets/vendor/<函式庫>/current/` 換成實際版本號（`edition.mjs` 打包時也會這樣換）。只差在這裡的檔案算相同，報告會註明。

檔案不同時，會再拿上游的 `main` 比一次，分成三種：

- **site is newer than upstream's snapshot**：網站在上游發版後又改了，repo 還是舊的。
- **changed here**：網站提供的還是上游的版本，是我們自己在 `dev` 改的。只顯示資訊，不算失敗。
- **differs from the site and from upstream**：兩邊都改了，要人看。

## 已知差異：`devshell/site-check.known.json`

有些差異本來就該存在。例如網站有帳號和團隊 API，離線版沒有；離線版用自己的語言切換方式。
這些記在 `site-check.known.json`，每一項都寫了原因，報告裡標成 `known`，不會讓檢查失敗。

**只有在弄清楚原因之後，才把差異加進去。** 加進去就等於說「這不是缺漏」。key 的寫法：

- `online:<名稱>`／`local:<名稱>`：只出現在某一邊的東西
- `<區塊 id>.<key>`：內嵌設定裡的某個值
- 結尾加 `*` 表示前綴，例如 `cc-offline.*`

## `--fix` 會做和不會做的事

- **會**：下載本機完全沒有的 shell 檔、樣式檔，內容和網站逐 byte 相同。
- **不會**：覆蓋已經存在的檔案（網站較新的檔案只回報，要不要換由人決定），也不會改 `render.php`、`stubs.php`。
  下載回來的檔案不會自動 commit，而且 `render.php` 可能還要跟著改才會用到它們。補完再跑一次就知道。

## 紀錄：2026-12-01 在 0.12.1 上找到並補上的

在修正前的 commit（`7eeb9345`）上跑，它把當時手動找出的問題全部列出來了：缺 10 個樣式檔、沒有預設 PRO-cad1、少了 `data-cc-ws-edit`、`shell-bar-next` 和新的上方列。這些在 `3422ff80` 補上。

之後它又列出 8 項，加上新的 `<html>` 屬性判斷多抓到 1 項，都在 `render.php` 補上，HTML 照抄線上頁面，文字改用 `Lang::e` 輸出：

| 差異 | 是什麼 | 怎麼補 |
|---|---|---|
| `data-about`（加上 `data-name`、`data-support`） | 「關於 CadCraft」對話框。`app-about.js` 找不到對話框就什麼都不做：送出 `cc-about-open`，線上會打開，本機沒反應 | 輸出對話框（網站的 `app-about.inc`）。離線版會隱藏表單、改連到網站的 support 頁，所以拿掉網站專用的 `_csrf` 和防機器人欄位。連結直接用網站的完整網址：離線版不能有絕對路徑，而 `data-about-site` 會讓網址被加兩次 |
| `data-newhere` | 第一次開啟時的「初次使用？」導覽 | 輸出導覽卡片和光圈（網站的 `app-newhere.inc`） |
| `data-pp-view` | 載入時先畫出版面骨架（`.ws-prepaint`） | 輸出骨架和重播上次版面的 script（網站的 `app-prepaint.inc`）。各 app 的畫面種類和指令列高度，取自線上頁面 |
| `data-cc-ws-paint`（新判斷抓到的） | 骨架的 CSS 要靠這個屬性才會顯示 | 開機 script 照網站設定它 |
| 開機 script 的 `cc-workspace-app` | 0.12.1 設定裡「這個 app」的介面樣式，開機時沒被採用 | 開機 script 先讀它，和網站一樣 |
| `cc-pen` | 觸控筆支援（網站 `.env` 的 `PEN_SHARED=1`） | 輸出 `{"on":true}` |
| `site.css`、`app-settings.js` | 網站在 0.12.1 發版後又改了（導覽列欄寬；TakeoffCraft 用的 `data-af-free` 區段） | 換成網站的版本 |

補完之後：`make site-check` 和 `--app`（885 個檔案）都沒有新差異。用 Chrome 和線上 0.12.1 對照，關於對話框、導覽、觸控筆模組、「這個 app」樣式的行為都一致，截圖只差導覽按鈕上一個詞（網站的翻譯檔較新）。
