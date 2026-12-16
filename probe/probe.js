'use strict';
/* 診斷用：測試期交所、證交所官方日線資料的下載方式，結果寫到 data 分支的 probe.json */
const fs = require('fs'); const { execSync } = require('child_process');
const sh = c => { try { return execSync(c, { encoding: 'latin1', maxBuffer: 64 * 1024 * 1024 }); } catch (e) { return 'ERR ' + String(e.message).slice(0, 300); } };
const big5 = p => { try { return new TextDecoder('big5').decode(fs.readFileSync(p)); } catch (e) { return 'DECODE-ERR ' + e.message; } };
const out = { at: new Date().toISOString(), node: process.version, fut: [], twse: [] };
const UA = '-A "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36"';
for (const [a, b, cid] of [['2026/11/01', '2026/11/30', 'TX'], ['2016/12/01', '2016/12/31', 'TX'], ['2026/01/01', '2026/11/30', 'TX'], ['2026/11/01', '2026/11/30', 'TMF'], ['2026/12/01', '2026/12/16', 'TX']]) {
  const code = sh('curl -sL ' + UA + ' -o /tmp/f.csv -w "%{http_code} %{size_download} %{content_type}" -e "https://www.taifex.com.tw/cht/3/futDailyMarketReport" --data "down_type=1&commodity_id=' + cid + '&commodity_id2=&queryStartDate=' + encodeURIComponent(a) + '&queryEndDate=' + encodeURIComponent(b) + '" "https://www.taifex.com.tw/cht/3/futDataDown"');
  const txt = big5('/tmp/f.csv'), lines = txt.split(/\r?\n/);
  out.fut.push({ a, b, cid, http: code, lines: lines.length, head: lines.slice(0, 6), tail: lines.slice(-4), dates: [...new Set(lines.slice(1).map(l => l.split(',')[0]))].length });
}
for (const u of ['https://www.twse.com.tw/rwd/zh/TAIEX/MI_5MINS_HIST?date=20261101&response=json', 'https://www.twse.com.tw/rwd/zh/TAIEX/MI_5MINS_HIST?date=20161201&response=json', 'https://www.twse.com.tw/indicesReport/MI_5MINS_HIST?response=json&date=20161201', 'https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY?date=20261101&stockNo=0050&response=json']) {
  const code = sh('curl -sL ' + UA + ' -o /tmp/t.json -w "%{http_code} %{size_download} %{content_type}" "' + u + '"');
  let body = ''; try { body = fs.readFileSync('/tmp/t.json', 'utf8').slice(0, 900); } catch (e) {}
  out.twse.push({ u, http: code, body }); sh('sleep 4');
}
fs.writeFileSync(process.argv[2] || 'probe.json', JSON.stringify(out, null, 1)); console.log(JSON.stringify(out).slice(0, 3000));
// 診斷觸發 2026-12-16 日線
