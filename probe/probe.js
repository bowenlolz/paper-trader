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
get('mis 指數+權值股', 'https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch=tse_t00.tw%7Ctse_2330.tw%7Ctse_2317.tw%7Ctse_2454.tw%7Ctse_2308.tw&json=1&delay=0', { n: 2600 });
get('taifex openapi 三大法人期貨', 'https://openapi.taifex.com.tw/v1/MarketDataOfMajorInstitutionalTradersDetailsOfFuturesContractsBytheDate', { n: 2200 });
get('taifex openapi PCR', 'https://openapi.taifex.com.tw/v1/PutCallRatio', { n: 700, tail: 500 });
get('taifex futContractsDateDown', 'https://www.taifex.com.tw/cht/3/futContractsDateDown', { data: 'queryStartDate=2026%2F12%2F14&queryEndDate=2026%2F12%2F18&commodityId=TXF', big5: true, ref: 'https://www.taifex.com.tw/cht/3/futContractsDate', n: 1500 });
get('taifex pcRatioDown', 'https://www.taifex.com.tw/cht/3/pcRatioDown', { data: 'queryStartDate=2026%2F12%2F01&queryEndDate=2026%2F12%2F18', big5: true, ref: 'https://www.taifex.com.tw/cht/3/pcRatio', n: 900 });
get('twse BFI82U 三大法人', 'https://www.twse.com.tw/rwd/zh/fund/BFI82U?response=json', { n: 1500 });
get('twse BFI82U 指定日', 'https://www.twse.com.tw/rwd/zh/fund/BFI82U?type=day&dayDate=20261217&response=json', { n: 900 });
get('twse MI_INDEX MS', 'https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?response=json&type=MS', { n: 400, tail: 2500 });
get('twse FMTQIK 成交值', 'https://www.twse.com.tw/rwd/zh/afterTrading/FMTQIK?response=json', { n: 300, tail: 700 });
fs.writeFileSync(process.argv[2] || 'probe.json', JSON.stringify(out, null, 1)); console.log(JSON.stringify(out).slice(0, 2000));
// 診斷觸發 2026-12-19 盤面摘要
