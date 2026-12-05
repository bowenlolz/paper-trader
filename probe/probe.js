'use strict';
/* 診斷用：從 GitHub 主機測試各行情來源，結果寫到 data 分支的 probe.json */
const fs = require('fs');
const UA = { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36' };
async function hit(name, url, opts) {
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 15000);
  try { const r = await fetch(url, Object.assign({ signal: ac.signal }, opts || {})); const text = await r.text(); return { name, status: r.status, len: text.length, head: text.slice(0, 1800), tail: text.slice(-400), text }; }
  catch (e) { return { name, error: String(e && e.message || e) }; } finally { clearTimeout(t); }
}
const post = body => ({ method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, UA), body: JSON.stringify(body) });
(async () => {
  const out = { at: new Date().toISOString(), results: [] };
  const base = 'https://mis.taifex.com.tw/futures/api/';
  const ids = {};
  for (const mt of ['0', '1']) {
    const r = await hit('quoteList mt=' + mt, base + 'getQuoteList', post({ MarketType: mt, SymbolType: 'F', KindID: '1', CID: 'TMF', ExpireMonth: '', RowSize: '全部', PageNo: '', SortColumn: '', AscDesc: 'A' }));
    try { const j = JSON.parse(r.text); const row = j.RtData.QuoteList.find(x => /^TMF.+-[FM]$/.test(x.SymbolID) && x.SymbolID.indexOf('/') < 0); if (row) { ids[mt] = row.SymbolID; r.row = row; } } catch (e) {}
    out.results.push(r);
  }
  out.ids = ids;
  for (const mt of ['0', '1']) {
    const sid = ids[mt]; if (!sid) continue;
    for (const ep of ['getChartData1M', 'getChartData5M', 'getChartData1D', 'getQuoteDetail']) {
      out.results.push(await hit(ep + ' ' + sid, base + ep, post(ep === 'getQuoteDetail' ? { SymbolID: [sid] } : { SymbolID: sid })));
    }
  }
  out.results.push(await hit('twse mis 2330', 'https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch=tse_2330.tw&json=1&delay=0', { headers: Object.assign({ Referer: 'https://mis.twse.com.tw/stock/index.jsp' }, UA) }));
  out.results.push(await hit('yahoo 2330', 'https://query2.finance.yahoo.com/v8/finance/chart/2330.TW?interval=15m&range=5d', { headers: UA }));
  out.results.forEach(r => { delete r.text; });
  fs.writeFileSync(process.argv[2] || 'probe.json', JSON.stringify(out, null, 1));
  out.results.forEach(r => console.log(r.name, r.status || r.error, r.len || ''));
})();
