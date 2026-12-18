# 模擬交易台（雲端版）

**看盤頁：<https://bowenlolz.github.io/paper-trader/>**

在 GitHub Actions 上自動執行的模擬（紙上）交易系統，以台指期微台為主，也支援台股與加密貨幣。行情是真的，資金是虛擬的。

- 完整成交紀錄：<https://raw.githubusercontent.com/bowenlolz/paper-trader/data/archive/trades.csv>
- 執行紀錄：<https://github.com/bowenlolz/paper-trader/actions>

## 檔案

- `config.json`：商品清單、策略、資金、手續費。**要調整策略就改這個檔**。
- `engine/`：交易引擎（指標、訊號、模擬成交）。
- `.github/workflows/trade.yml`：排程。
- `index.html`：看盤頁面（GitHub Pages）。
- `data` 分支的 `state.json`：帳戶、庫存、成交紀錄，由排程自動寫入。

## 啟用步驟

1. Repo 必須是 **Public**（私人 repo 的免費額度不夠每 5 分鐘跑一次，看盤頁也讀不到資料）。
2. Settings → Actions → General → Workflow permissions 選 **Read and write permissions**。
3. Actions 分頁 → 「模擬交易」→ Run workflow，手動跑第一次。
4. Settings → Pages → Source 選 **Deploy from a branch**，分支 `main`、資料夾 `/ (root)`。
5. 開 `https://<帳號>.github.io/<repo 名稱>/` 看結果。

## config.json 每個商品可用的欄位

| 欄位 | 說明 |
|---|---|
| `market` | `crypto`（Binance 交易對）、`tw`（台股代號）、`fut`（`TXF` 大台、`MXF` 小台、`TMF` 微台） |
| `on` | `true` 才會自動交易，`false` 只看盤 |
| `type` | `ma` 均線交叉、`kd`、`rsi`、`macd`、`combo` 綜合、`custom` 自訂條件 |
| `use` / `need` | 綜合策略專用：納入的指標（`ma`、`kd`、`rsi`、`macd`）與需要幾個同方向才進場 |
| `fast` / `slow` | 均線根數 |
| `rsiN` / `rsiLo` / `rsiHi`、`kdLo` / `kdHi` | 指標參數 |
| `pct` | 每次投入權益的百分比（加密貨幣、台股） |
| `odd` | 台股 `true` 買零股、`false` 買整張 |
| `lots` / `dir` | 期貨口數；`long` 只做多、`both` 多空都做 |
| `sl` / `tp` | 停損、停利，0 為不設 |
| `unit` | `pts` 用點數（期貨）、`pct` 用百分比、`atr` 用進場當下波動（14 根 ATR）的倍數；影響 `sl`、`tp`、`trail`。ATR 在目前的微台資料上表現較差，看盤頁未提供此選項 |
| `trail` | 移動停利距離：獲利拉開後，出場價跟著最佳價移動 |
| `dayLoss` / `dayTrades` | 單日已實現虧損上限（金額）與單日進場次數上限，碰到當天不再進場 |
| `night` | 期貨專用：`false` 只做日盤，日盤收盤前平倉 |
| `noEntry` | 不進場時段（台北時間），例如 `"15:00-21:00"`，可用逗號分隔多段；只限制新進場，出場不受影響 |
| `flat` | 期貨專用：`true` 每盤收盤前平倉，不留倉 |

## 在看盤頁挑選標的

看盤頁的「自動操盤設定」可以勾選要自動操盤的標的、改策略與參數、加入或移除標的。按「儲存設定」會把結果寫回 `config.json`，需要先在同一區塊設定一次 GitHub 權杖（fine-grained token，只給這個 repo 的 Contents 讀寫權限）。權杖只存在瀏覽器裡。

## 手機通知

在 repo 的 Settings → Secrets and variables → Actions 新增 `DISCORD_WEBHOOK_URL`，或 `TELEGRAM_BOT_TOKEN` 加 `TELEGRAM_CHAT_ID`。成交、風控觸發、換月、排程中斷與行情連續失敗都會通知。

## 期貨換月

近月合約到期換成下個月份時，引擎會用兩個合約重疊時段的價差把舊 K 線平移，避免假跳空；手上有部位會以到期合約最後價結算平倉，之後由新訊號重新進場。

## 帳號登入（跨裝置同步權杖）

看盤頁可用和標案追蹤網站同一組 Email／密碼登入（同一個 Firebase 專案）。GitHub 權杖存在 Firestore 的 `users/{uid}/apps/paper-trader`，登入後任何裝置都能儲存設定。Firestore 規則需允許：

```
match /users/{uid}/apps/{app} {
  allow read, write: if request.auth != null && request.auth.uid == uid;
}
```

## 回撤保護

`config.json` 的 `risk`：

- `maxDrawdownPct`：帳戶權益從最高點回落達這個百分比時，該市場全部平倉並暫停自動交易（0 為關閉）。
- `cooldownHours`：暫停多久後自動恢復，恢復時以當下權益重新當作高點。

三個市場各自計算。看盤頁會顯示目前回撤、最大回撤，以及保護是否啟動。

期貨的交易成本：`slipPts` 是每次成交的滑價點數，`fees.futFeeBy` 是各商品每口單邊手續費（預設值為假設，請改成你期貨商的實際費率），期交稅另計。

最上層的 `tf` 是 K 線週期，可用 `5m`、`15m`、`30m`、`1h`。

## 策略回測

Actions 的「策略回測」會抓過去 60 天的 K 線，把每個商品目前的策略和其他幾種策略各跑一遍，結果顯示在看盤頁最下方。修改 `config.json` 後會自動重跑，也可以手動執行。台指期的歷史資料來自期交所公開的「前 30 個交易日期貨每筆成交資料」，由「回補期貨歷史資料」工作每週下載彙整成 5 分 K，再接上引擎每天自己存的 K 線。

## 準時觸發（cron-job.org）

GitHub 內建排程常延遲到約一小時一次。要即時執行，用 cron-job.org 每分鐘呼叫一次：

- POST `https://api.github.com/repos/<帳號>/<repo>/actions/workflows/trade.yml/dispatches`
- 標頭 `Authorization: Bearer <權杖>`、`Accept: application/vnd.github+json`，內容 `{"ref":"main"}`
- 權杖為 fine-grained token，只給這個 repo 的 Actions 讀寫權限

引擎每分鐘執行，但只有出現新 K 棒、成交或事件時才存檔（平時每 5 分鐘、休市時每 60 分鐘存一次報價）。

## 緊急暫停

看盤頁「自動操盤設定」裡的「緊急：全部平倉並暫停」會在 `config.json` 寫入 `"paused": true`：引擎下一次執行時平掉所有部位（休市中的等開盤）並停止判斷訊號，直到按「恢復自動交易」。

## 測試

`node tests/run-tests.js`：不連外部網路，用假的行情來源驗證指標、帳務、風控規則、換月、緊急暫停、回撤保護與回測。每次更新 `engine/` 或 `tests/` 會由「自動化測試」工作自動執行。

## 資料保存

- 完整成交紀錄存在 `data` 分支的 `archive/trades.csv`（看盤頁成交紀錄旁有連結）。
- 「每月整理資料分支」工作每月 1 日把 `data` 分支壓成單一版本，避免 repo 越來越大；成交紀錄與歷史 K 線檔案都會保留。

## 限制

- GitHub 排程最短 5 分鐘，而且常延遲數分鐘，尖峰時可能跳過。引擎每次會補判斷漏掉的 K 棒，但做不到逐筆停損。
- 台指期直接讀期交所行情資訊網的 1 分 K（日盤與夜盤），再合成設定的週期；歷史 K 線由系統每天自己存檔，累積約 2 個交易日後才能回測。
- 台股：Yahoo 財經會擋 GitHub 主機，所以改讀證交所即時報價累積 K 棒，沒有歷史資料、無法回測。
- Repo 60 天沒有活動時，GitHub 會停用排程並寄信通知，到 Actions 頁面重新啟用即可。
- 成交價是模擬值，結果僅供練習，不構成投資建議。

## 日線十年回測

盤中 K 線只有一個多月的歷史，不足以判斷策略好壞，所以另外用官方日線做長期驗證：

- 資料：期交所「期貨每日交易行情」的臺指期（TX）一般交易時段日線，加上證交所「發行量加權股價指數歷史資料」，各回補十年，存在 `data` 分支的 `histD.json`。
- 做法：`engine/daily.js` 把近月合約接成連續 K 線（換月價差平移），用 132 種指標組合（單一指標、綜合票數、只做多或多空都做、三種停損）各跑一遍。收盤判斷訊號、隔天開盤價成交，含手續費、期交稅、滑價與每月換月成本。
- 驗證：資料分成前 2/3 與後 1/3，兩段都賺錢才算通過；另外和「買進一口抱著不動」比較報酬與最大回撤。
- 排程：`.github/workflows/daily.yml` 每個交易日 17:40（台北時間）更新資料並重算，結果寫到 `daily.json`，看盤頁的期貨分頁最下方會顯示。

這是研究用的回測，自動操盤仍照 `config.json` 的 `tf` 週期運作。

## 由 Claude 判斷進出場

標的的策略類型設為 `ai` 時，引擎不再用指標產生訊號，而是讀 `ai/decision.json` 照做：

- 排程的 Claude 工作階段執行 `node ai/brief.js` 讀盤面，查新聞後用 `node ai/decide.js` 寫下決定（做多、放空、平倉、維持）與停損點數，推上 `main`。
- 引擎在 30 分鐘內執行一次該決定；之後停損停利由引擎每根 K 線檢查。收盤前平倉、單日上限、禁入時段、回撤保護照常生效。
- 每次判斷的理由與參考新聞記錄在 `ai/journal.jsonl`。這種做法無法回測。

## 盤面摘要

`engine/context.js` 在每次交易執行後收集指數以外的資訊，存到 `data` 分支的 `context.json`：加權指數與權值股即時報價、期現貨價差（證交所基本市況報導）；三大法人臺股期貨未平倉、選擇權 Put/Call 比（期交所）；三大法人現貨買賣超、漲跌家數、成交值（證交所）。任何來源失敗都不影響交易。

