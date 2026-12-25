'use strict';
/* 診斷用：測試「盤面摘要」要用的官方資料來源，結果寫到 data 分支的 probe.json */
const fs = require('fs'); const { execSync } = require('child_process');
const sh = c => { try { return execSync(c, { encoding: 'latin1', maxBuffer: 64 * 1024 * 1024 }); } catch (e) { return 'ERR ' + String(e.message).slice(0, 200); } };
const UA = '-A "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36"';
const out = { at: new Date().toISOString(), r: [] };
const get = (name, url, o) => { o = o || {};
  const code = sh('curl -sL --max-time 25 ' + UA + ' -o /tmp/x.bin -w "%{http_code} %{size_download} %{content_type}" ' + (o.data ? '--data "' + o.data + '" ' : '') + (o.ref ? '-e "' + o.ref + '" ' : '') + '"' + url + '"');
  let body = ''; try { const buf = fs.readFileSync('/tmp/x.bin'); body = o.big5 ? new TextDecoder('big5').decode(buf) : buf.toString('utf8'); } catch (e) {}
  out.r.push({ name, http: code, len: body.length, head: body.slice(0, o.n || 1500), tail: o.tail ? body.slice(-o.tail) : undefined }); sh('sleep 3'); };
get('twse holiday rwd', 'https://www.twse.com.tw/rwd/zh/holidaySchedule/holidaySchedule?response=json', { n: 3000 });
get('twse holiday openapi', 'https://openapi.twse.com.tw/v1/holidaySchedule/holidaySchedule', { n: 2500 });
get('twse holiday 2027', 'https://www.twse.com.tw/rwd/zh/holidaySchedule/holidaySchedule?response=json&queryYear=116', { n: 1500 });
fs.writeFileSync(process.argv[2] || 'probe.json', JSON.stringify(out, null, 1)); console.log(JSON.stringify(out).slice(0, 2000));
// 診斷觸發 2026-12-19 盤面摘要
// 再測 inst 區間
// 測休市日曆
