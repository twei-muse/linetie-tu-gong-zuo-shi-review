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

## 行為備註（W-LT4-01~05 修正）

- 清理失敗訊息一致註明主操作已完成與待清理數量（不暴露 blob key、不拋原始 DB 錯誤）；待清理數量（cleanupPending）顯示在專案頁並自動重試，列表清理失敗不再無提示吞掉。清理刪除前檢查 blob 建立時間（最近一分鐘內重寫過就刷新記錄不刪）與引用再確認；上傳切換後再確認 blob 存在，head 查詢失敗會重試一次、仍無法確認就明確報錯而非誤判缺失重寫。競態窗口已縮小但無法完全消除（blob 刪除不在 DB 交易內）。
- Migration：0003 修訂版採用舊圖時，動畫設定只在保留列仍為預設值時才採用（不覆蓋既有設定），檢查清單以 json_patch 合併（保留列優先）。新增 0005 冪等重建 stickers（FK＋(project_id, slot) unique＋pending 表／索引），未套用 0003 約束的環境也會修復；合併策略同 0003 修訂版。
- 圖片驗證：client 上傳前先讀檔頭尺寸（PNG IHDR／JPEG SOF／WebP）擋超過 2500 萬像素，再解碼並比對檔頭與實際尺寸一致，ImageBitmap 用後 close。server PNG 驗證補 filter byte（0..4，含 Adam7 逐列）與 PLTE 完整性（長度、colorType 3 必須有 PLTE）；JPEG／WebP server 仍為結構驗證、非完整像素解碼（限制同 W-LT3 備註）。
- 匯出：產物快取至 ZIP 下載後釋放，避免清單與打包各編碼一遍（取代 W-LT3「逐檔即時重產、峰值約一張 APNG」做法）；ZipBuilder parts 保留 entry blob 引用直到 finish（Blob 可能落盤），峰值約整組 ZIP 大小。快取未命中而重產時會再驗單檔 ≤1MB 並同步更新清單大小 metadata。24 張真機耗時未實測。
- 唯讀（view/use）可以瀏覽與匯出下載（單檔 APNG／ZIP），不可新增、修改、刪除或上傳；寫入只允許 owner/edit，server 逐一檢查。

## 行為備註（W-LT5-01~04 修正）

- 清理雙失敗訊息不暴露 blob key，註明主操作已完成與待清理數量。
- JPEG 檔頭以分段 slice 掃描找 SOF（大 EXIF 不跳過像素預檢）；EXIF 旋轉寬高互換視為一致，不誤拒。
- Migration 0006 修復非法 JSON 的 checks／submission；0003／0005 合併加 json_valid 守衛，非法 JSON 不使 migration 失敗。
- 匯出快取單檔下載後釋放該檔、清單 stale 時整組失效；24 張真機記憶體耗時未實測。

## 行為備註（W-LT6-01~04 修正）

- EXIF 旋轉 JPEG：client 解碼尺寸與 SOF 寬高互換時，server 同步放行互換並儲存旋轉後的顯示尺寸，UI 標示、預覽與匯出一致；PNG／WebP 仍須與檔頭尺寸完全一致。
- checks／submission 守衛：合法 JSON 但非物件（數字／字串／陣列）一律以 json_type = 'object' 守衛處理——列表聚合只計字面 true、解析失敗回預設值、0003／0005 合併的 json_patch 兩側都守衛，新 migration 0007 把既有非物件或非法 JSON 列修復為 '{}'。
- JPEG 分段掃描（client 檔頭預檢與 server 尺寸／結構驗證一致）：處理 marker 前的填充 0xFF、跳過無長度欄位的 standalone marker（TEM／RSTn／SOI），段數上限由 64 提高為 4096 段（offset 必然前進，仍保留合理防護）。
- 匯出快取取捨：單檔下載與 ZIP 打包中途都不釋放快取，ZIP 下載完成、清單 stale、重新產生清單或離開匯出分頁時才整組釋放（取代 W-LT5「單檔下載後釋放該檔」做法）。好處是單檔下載後再下載 ZIP（或打包取消後重試）不需重產任何一檔；代價是快取在 ZIP 下載前保留約整組 ZIP 大小的 blob（Blob 可能落盤）。24 張真機記憶體耗時未實測。

## 行為備註（W-LT7-01~04 修正）

- 寬高互換放行只限 JPEG，client 與 server 一致：client 以 magic
  bytes 嗅探實際格式（不看宣告的 MIME），只有真 JPEG 可互換，
  PNG/WebP 必須與檔頭尺寸完全一致，不會 client 放行、server 拒絕。
- checks/submission 逐欄容錯：物件中單欄型別錯誤只預設該欄，
  正確欄位保留；非物件／非法 JSON 才整組預設。Migration 0008
  正規化既有列的錯誤型別欄位（正確 true 欄保留、錯誤欄改 false，
  合法列不動）。
- JPEG 檔頭掃描成本：整檔一次讀入（上限 16MiB，上傳本身上限
  12MB）後在記憶體掃描分段，最多兩次讀取，不再逐段 slice；
  惡意多段檔案實測（2000 段間隔 4KB、共 8MB）1 次 slice 嗅探
  ＋1 次整檔讀取、約 10ms 找到 SOF；大 EXIF 合法檔（3×60KB
  APP1）同樣正確。超過 16MiB 的檔案只掃前 256KiB，SOF 在其後
  時預檢跳過、仍有解碼後像素檢查（上傳 12MB 上限下不會發生）。
- 24 張匯出耗時／記憶體（桌面模擬，非真機）：以 PIL 模擬相同
  流程（26 檔逐格 PNG 編碼＋APNG 組裝＋整組快取保留＋ZIP），
  平塗貼圖風合成圖 8 格約 7.0 秒、快取共 4.1MiB、峰值 RSS
  62MiB；20 格約 8.9 秒、快取 10.2MiB。噪點極多的悲觀合成圖
  8 格約 11.5 秒、快取 19.1MiB（單檔 811KiB，接近 1MB 上限），
  20 格約 34 秒且單檔 2.0MiB 已超 LINE 上限、實務上會被匯出
  檢查擋下。瀏覽器 canvas 編碼與手機 CPU 速度不同，真機 24 張
  耗時與記憶體仍未實測；快取保留量等於整組產出大小，ZIP 下載
  後即釋放。

## 行為備註（W-LT8-01~04 修正）

- 模擬數字僅供量級參考：W-LT7 的桌面 PIL 模擬與真機差距未量化，
  影響因素包含瀏覽器 canvas PNG 編碼器實作、手機 CPU 速度與
  散熱降頻、原圖複雜度與尺寸，實際可能差數倍。匯出分頁會顯示
  上次產生清單／打包 ZIP 的實際耗時（完成通知也附秒數），真機
  smoke 時請記錄裝置、張數、每格格數與介面顯示的秒數，作為
  之後調整預估的依據。
- 讀取上限對齊：檔頭掃描的整檔讀取上限與上傳上限同為 12MB
  （共用 MAX_UPLOAD_BYTES 常數），不再有 16MiB 的其他路徑；
  超過上限的檔案在任何讀取之前就被拒絕（上傳入口、fileToUpload
  與 headerDimensions 三層都先檢查）。
- 未知欄位處理：migration 0008 只正規化已知欄位；checks／
  submission 中未知的額外欄位在未被 0008 觸及的列會保留在 DB，
  但解析與列表聚合一律忽略未知欄位，之後該格／專案存檔時
  寫回的 JSON 只含已知欄位，未知欄位即被移除。被 0008 正規化
  的列在修復當下就只保留已知欄位。
- 產生前預估與取消：匯出分頁依總畫面格數與原圖平均大小顯示
  預估秒數區間（桌面模擬量級、手機可能更久），格數 ≥16 的
  格子會先提醒單檔容易超過 1MB。取消真的會停：AbortSignal
  在每一格畫面編碼與每一檔打包前檢查，取消後清單不更新、
  已產生的部分快取捨棄，不會混入之後的 ZIP；打包 ZIP 中途
  取消則保留快取，重試不需重產。

## 行為備註（W-LT9-01~04 修正）

- 預估校準：首次預估在桌面模擬量級上加保守係數（每格畫面
  平塗 20–90ms、複雜 45–135ms），降低真機首次低估的機會；
  完成一次產生清單後，以實際耗時算出這台裝置的每格毫秒數
  存入 localStorage，下次預估改以實際值 ×0.7–1.5 校準，
  介面會註明是否已校準。校準值只存在該裝置瀏覽器，不上傳。
- 複雜度代理限制：預估以原圖平均檔案大小粗估複雜度，小檔
  但細節多的圖可能被低估，介面與此處都註明預估僅供參考；
  實際耗時以完成後顯示的數字為準。
- 取消回報：取消產生／打包時，通知會附已產生檔數、已編碼
  格數與已耗時，並說明部分已捨棄（打包取消則快取保留可
  重試）；「上次耗時」只記錄完成的那次，取消不更新，介面
  已註明，避免誤認取消未生效。
- 未知欄位長期保留無功能影響：讀取時 parseBooleanFields 只取
  已知 boolean 欄位，介面顯示與列表聚合都是正規化後的結果，
  未知欄位即使長期留在 DB 也不影響任何功能；該格／專案下次
  存檔時寫回只含已知欄位，未知欄位即被移除，不需專門清理。

## W-LT10 行為備註

- 校準分兩類：每格毫秒校準依原圖平均大小分平塗／複雜兩桶
  分別存 localStorage，預估只用同類的校準值，該類尚無紀錄時
  用首次保守區間；校準區間加寬為實際值 ×0.6–1.8，吸收同類
  內複雜度代理看不到的偏差。舊版單一校準值不再使用，完成
  一次後即建立分類校準。
- 校準值夾制：讀取時只接受 5–500ms/格的合理範圍，竄改或
  損壞的極小／極大／非數字值一律忽略，回到首次保守預估，
  不會產生失真預測；寫入時同樣檢查範圍。
- 取消數字語意：取消通知的檔數／格數是取消前已完成的部分，
  極快取消可能為 0，通知已註明；0 不代表取消未生效。
- 未知欄位不主動清理是設計取捨：未知欄位只存在單列 JSON
  內、無索引，體積增量以該列大小為限且不隨操作累積成長，
  無功能影響；不做全表掃描清理以免無謂改寫列，該格／專案
  下次存檔時寫回只含已知欄位、未知欄位即被移除（已落實），
  讀取顯示也已正規化只呈現已知欄位。

## W-LT11 行為備註

- 分桶邊界借用：原圖平均大小在 384–768KB（512KB 分界的
  0.75–1.5 倍）附近、且本類尚無校準時，借用另一類校準並
  加寬區間（×0.5–2.0），介面註明借用；遠離分界時兩桶不
  互通，避免平塗校準低估複雜圖（反之亦然）。這是可接受的
  近似，預估仍僅供參考。
- 校準上限放寬：合理範圍改為 5–1000ms/格（取代 W-LT10 的
  500 上限），極慢裝置的真實校準能寫入、不再永遠停在首次
  保守預估；超過 1000 仍視為竄改／損壞忽略並回保守值。
- 取消文案：通知開頭明說「已取消，不會產生檔案／不會下載
  ZIP」，數字為取消前已完成的部分、極快取消可能為 0，
  0 不代表未生效。
- 未知欄位體積邊界（完整說明）：未知欄位只能來自舊資料或
  手動改 DB，正常操作寫入的 checks/submission 只含已知
  欄位，因此未知內容不會隨使用累積成長；其大小以該列既有
  JSON 為限、無索引、解析時忽略，長期保留僅微增該列體積、
  無功能影響。不做全表清理掃描以免無謂改寫列；下次存檔
  寫回只含已知欄位即移除，讀取顯示已正規化。
