# line貼圖工作室（linetie-tu-gong-zuo-shi）

Muse TypeScript 空間（ts-space）。製作 LINE 動態貼圖的完整工作室：先定台詞與角色設定，逐格上傳圖字合一的貼圖圖片，檢查文字後用程式動畫（上下跳、左右搖等）合成 APNG，最後打包成可上傳 LINE Creators Market 送審的 ZIP。繁體中文介面，手機與桌面介面都支援（390px 無橫向溢出），專案、台詞與上傳圖片保存在空間資料庫，重新載入後還在。

- 專案管理：8／16／24 張三種張數，預填日常台詞；專案欄位含標題、角色設定、畫風、狀態與進度顯示。
- 逐格編輯：每格台詞、表情／動作描述、五種動畫（上下跳、左右搖、放大縮小、左右移動、旋轉擺動）、動畫強度、格數、播放秒數、循環次數，以及五項檢查清單（台詞定稿、生圖完成、文字檢查、動畫完成、規格檢查）。
- 圖片上傳：檔案選擇、拖放、貼上三種方式；棋盤格／淺色／深色背景切換預覽透明背景與白邊，動畫即時預覽。
- 生圖提示詞：單格與整組提示詞一鍵複製，貼給 AI 生圖工具逐張生成、角色保持一致。
- 真 APNG 匯出（瀏覽器端手寫編碼器，`client/src/apng.ts`）：貼圖 320×270 APNG、主圖 `main.png` 240×240 APNG、標籤圖 `tab.png` 96×74 PNG，ZIP 根目錄放 `main.png`、`tab.png`、`01.png`…兩位數編號，無子資料夾。
- 規格把關：缺圖時列出缺的編號並擋下匯出；單檔超過 1MB 指出是哪一張；附 LINE 官方製作準則連結、AI 使用申報提醒與送審檢查清單。

## 目錄結構

```
linetie-tu-gong-zuo-shi/
├── space.json          # 空間中繼資料（名稱、slug、runtime、入口）
├── package.json        # 相依套件與 build/typecheck scripts（bun）
├── bun.lock            # 相依版本鎖定
├── bunfig.toml
├── tsconfig.base.json
├── AGENTS.md           # 本空間的建置/維護說明（給 builder agent）
├── DATA-PLAN.md        # 資料來源說明（LINE 官方規格、ZIP 命名慣例）
├── client/             # React 前端（App.tsx 主畫面、apng.ts APNG 編碼與 ZIP 匯出、api.ts）
├── server/src/         # server actions（actions.ts）、資料表 schema（schema.ts）
└── drizzle/            # Drizzle SQL migrations
```

## 安裝／執行

這是 Muse 的 TypeScript 空間（ts-space），不是獨立網站；正式運行由 Muse 平台負責：原始碼放在 Muse 主機的 `~/workspace/ts-spaces/linetie-tu-gong-zuo-shi/`，平台建置後在 Muse App 的空間分頁開啟，server actions 也由平台執行。

本機檢視／型別檢查（需要 bun；`@hatch/space-sdk` 是 Muse 主機上的本機套件，離開 Muse 主機無法完整安裝）：

```bash
bun install
bun run typecheck
```

不要手動 `bun run build` 發布；建置與發布走 Muse 的 web artifact 工具（見 `AGENTS.md`）。

## 使用方式

在 Muse App 開啟「line貼圖工作室」空間：新增專案選張數（8／16／24），改台詞與角色設定，複製整組生圖提示詞去生圖，逐格上傳圖片、檢查文字、選動畫與格數／秒數／循環，全部完成後匯出 ZIP，到 LINE Creators Market 新增動態貼圖上傳送審（AI 使用要誠實申報）。

## 需要的設定與環境

- 無外部 API、無金鑰、無環境變數：專案、台詞、檢查清單存在空間自己的 SQLite 資料庫，上傳圖片以 blob 保存。
- 技術棧：React 19＋TypeScript 前端、Muse space SDK server actions、Drizzle＋SQLite 資料庫、bun 建置。APNG 編碼與 ZIP 打包為前端手寫實作，無額外套件。相依套件見 `package.json`。

## 注意事項

- LINE 動態貼圖規格（以官方製作準則為準）：8／16／24 張、最大 320×270 且寬或高至少一邊 270px、5–20 格、播放秒數為整數且秒數×循環 ≤ 4 秒、每檔 ≤ 1MB、透明背景；主圖 240×240 APNG、標籤圖 96×74 PNG。
- 上傳圖片建議透明背景、圖字合一；生圖後逐張檢查文字有無錯字，錯字那張重生。
- 本 repo 只含空間原始碼，不含使用者建立的專案、上傳圖片或任何憑證。
- 修改本空間請走 Muse 的 web artifact 建置流程，不要手改建置產物（見 `AGENTS.md`）。

## 未包含

- `node_modules/`（可 `bun install` 重裝）、`app.db*`（空間資料庫，含使用者專案與上傳圖片，不推送）、`icon.webp`、`client/dist*`、`server/dist`、`.space-build*/`、`.harness/`、`audits/`、`.xmds-icon`、`*.tsbuildinfo*`。

## 執行環境補充（LT-13）

`package.json` 中 `@hatch/space-sdk` 使用本機絕對路徑依賴 `file:/opt/hatch/skills/spaces/ts-runtime/dist/space-sdk.tgz`，這是 Muse 平台提供的 SDK tarball，只存在於 Muse 主機上；在其他機器上 clone 此 repo 會因找不到該路徑而無法安裝。要移植到一般環境，需把 `@hatch/space-sdk` 換成公開 registry 版本（若有）或自行實作 `defineAction`／`ctx.db`／`ctx.blobs` 等 SDK 介面。其餘依賴（react、@tanstack/react-query、drizzle-orm、zod、tailwindcss）皆為 npm registry 公開版本。

## 行為備註（W-LT2-01~07 修正）

- 寫入權限：owner／edit 可寫，view 唯讀；無 viewer 的寫入一律拒絕（server action 逐一檢查）。唯讀者在權限載入完成前不會看到可寫入口，拖放／貼上同樣停用。
- 刪除／減少張數時，blob 清理以 pending_blob_deletes 追蹤並有寬限期與引用再確認，避免刪到上傳中的圖片或留下未追蹤孤兒。
- Migration 0003 為 stickers 加 FK 與 (project_id, slot) unique：每組重複 slot 保留 id 最大（最新）一列，phrase／expression／note 為空時從被丟棄舊列補回最新非空值；被丟棄列的 image_blob_key 先寫入 pending_blob_deletes 再清理。正式資料庫套用時為 0 專案、0 貼圖格，無資料被丟棄。
- 版本衝突檢查為必填（expectedUpdatedAt），設定儲存成功後才提示已儲存；圖片上傳會解碼驗證實際尺寸；匯出逐張處理並支援取消。

## 行為備註（W-LT3-01~05 修正）

- 清理：pending_blob_deletes 寬限期一分鐘；可寫身分讀取專案列表時也會觸發清理，不必等下一次寫入。刪除／減少／掃描的清理記錄失敗會明確拋錯（訊息註明主操作已完成與失敗的 key），不吞錯。上傳在 DB 切換後會再確認 blob 存在，缺失就重寫，避免清理競態造成懸空引用。
- Migration：0003 修訂版合併策略擴及圖片／動畫／檢查清單（保留列無圖時採用舊列圖片與其動畫、檢查清單，被採用的 key 不排入清理）。正式庫套用舊版 0003 時為 0 專案、0 格，修訂版不重跑也無資料差異；0004 為新 migration，確保 pending 表與索引在任何 DB 都存在。
- 圖片驗證限制：server 做結構驗證（PNG chunk CRC＋串流 inflate 上限、JPEG marker／熵編碼掃描、WebP RIFF／partition），不是完整像素解碼；client 上傳前先以 createImageBitmap 解碼，偽造檔頭的損壞圖會先在 client 被擋。交錯 PNG 以 Adam7 預期尺寸串流核對。
- 匯出記憶體：匯出清單只保留檔名／規格／大小 metadata，不保留 blob；單檔下載與 ZIP 打包時逐檔即時重產，ZIP 以 Blob parts 組裝、CRC 串流分段計算，峰值約一張 APNG。24 張真機耗時未實測。
- 唯讀介面：編輯器欄位在唯讀身分下停用，避免誤以為可編輯。
