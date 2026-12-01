# CadCraft 接進 Web OS：進度與待辦

> 最後更新：2026-12-02。規格在 `WEBOS.md`（第 4.1 版），這份只記「做到哪裡、還差什麼」。

## 一句話

CadCraft 已經可以放進 Web OS 的視窗裡開圖、存圖，CadCraft 本身一行都沒改。
兩邊的程式都寫好了，Release 也發了，**還差在真的 Web OS 裡實際操作一次，照 `WEBOS.md` 第 8 節驗收。**

## 已完成

### CadCraft 這邊（這個 repo，`dev` 分支）

| 項目 | 檔案 | 狀態 |
|---|---|---|
| 規格（和 webos 端一起訂的） | `WEBOS.md` | 第 4.1 版，webos 端已照著實作 |
| bridge：把開檔、存檔轉成 postMessage 交給 Web OS | `cc-bridge-webos.js` | 完成 |
| 測試：假的 Web OS 視窗＋Chrome 自動測試 | `webos-fake-host.html`、`test-webos.mjs` | 27 項全過（原始瀏覽器版、本機打包、正式 Release 三種都跑過） |
| 打包：瀏覽器版＋插好 bridge 的 zip 和 SHA-256 | `package-webos.sh` | 完成；同一個 commit 打包兩次，結果完全相同 |
| 自動發 Release | `.github/workflows/web-release.yml` | 完成；推 `web-v<版本>` tag 就會發 |
| 第一個 Release | `web-v0.12.1-webos.1` | 已發布，見下面 |

第一個 Release：

- 網址：https://github.com/sam33339999/cadcraft/releases/tag/web-v0.12.1-webos.1
- 檔案：`cadcraft-web-0.12.1-webos.1.zip`（約 102 MB，解壓後約 450 MB）和 `.zip.sha256`
- SHA-256：`97a410053d78e3c173ca9163180d9afb8543758eeff3320c80557b2e30dd48d2`
- 由 commit `21bddaae` 打包

### Web OS 這邊（`internal-tanstack-webos` repo，由 webos 那邊的 Claude session 做）

依 webos 端的回報：

- `src/apps/cad/`（bridge、manifest）、視窗關閉時清掉鎖定檔、同一個檔案再開時叫出原本的視窗、檔案總管用 CAD 開 `.dwg`／`.dxf`、隱藏鎖定檔：已實作，typecheck 和 184 個測試通過。
- `scripts/fetch-cadcraft.sh`（`pnpm fetch:cadcraft`）＋`cadcraft.lock`：已改用正式 Release，SHA-256 比對通過，已解壓到 `public/cadcraft/`。`cadcraft.lock` 已 commit（webos repo 的 `beb0872`）。

## 還沒做

1. **端對端驗收（最重要）。** 在真的 Web OS 裡，照 `WEBOS.md` 第 8 節逐項操作：開圖、存檔、另存新檔、存檔失敗、關閉視窗、縮小再還原、鎖定檔、換語言等等。
   兩種做法擇一：
   - 人工：啟動 webos、登入，從檔案總管開一張 `.dwg`，照清單點過一遍。
   - 自動：用 Playwright 驅動 Chrome 跑第 8 節，像 `test-webos.mjs` 那樣。需要先知道 webos 怎麼啟動，以及一個測試帳號。
   發現 host 和 bridge 對不上，就照「`WEBOS.md` 第幾節改成什麼」的方式提出，改規格後升版。
2. **之後的 Release 流程還沒實際走過第二次。** 每次從上游同步（`main` → `dev`）後：
   - 重跑 `node integrations/file-manager-bridge/test-webos.mjs --edition <瀏覽器版資料夾>`；bridge 依賴 CadCraft 內部的東西（`window.cadcraftDesktop`、`window.cadcraft.doc.dirty`、`.cc-doctab-dirty`、鎖定檔的命名），上游改了就可能壞。
   - 版本號要以 `Makefile` 的 `VERSION` 開頭，例如 `web-v0.12.2-webos.1`；同一個 CadCraft 版本再發就遞增後面的數字。
   - 發好之後，把 tag 和 SHA-256 給 webos 端更新 `cadcraft.lock`。
   - 推 tag 會公開發布，要先確認。

## 這次範圍外（`WEBOS.md` 第 6 節）

- Web OS 自己的「開啟」「另存新檔」選檔畫面：目前「開啟」等於取消，「另存新檔」固定存在同一個資料夾、自動改名。
- 多人同時編輯、寫入時的防覆蓋檢查（`ifMtime`）。
- 開著圖時在檔案總管改名或搬走。
- Web OS 的檔案目前存在記憶體裡，伺服器重啟就沒了；要長期使用得換成持久化的 storage。

## 已知問題

- DWG 存回後會變大很多（測試檔從 15 KB 變成 108 KB），重新打開內容正確，原因還沒查（`README.md` 第 9 節）。
- Web OS 的單一檔案上限 20 MB，總額度 200 MB，大的 DWG 可能存不進去。
- CadCraft 和 Web OS 同源、沒有 sandbox，等於完全信任這份打包結果；所以 webos 端一定要用 `cadcraft.lock` 的 SHA-256 鎖定版本。
