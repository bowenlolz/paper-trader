'use strict';
/* 診斷用：測試期交所「每筆成交資料」下載檔的格式，結果寫到 data 分支的 probe.json */
const fs = require('fs'); const { execSync } = require('child_process');
const sh = c => { try { return execSync(c, { encoding: 'latin1', maxBuffer: 64 * 1024 * 1024 }); } catch (e) { return 'ERR ' + String(e.message).slice(0, 300); } };
const out = { at: new Date().toISOString(), days: [] };
for (const d of ['2026_12_04', '2026_12_03', '2026_10_26']) {
  const url = 'https://www.taifex.com.tw/file/taifex/Dailydownload/DailydownloadCSV/Daily_' + d + '.zip';
  const code = sh('curl -sL -A "Mozilla/5.0" -o /tmp/d.zip -w "%{http_code} %{size_download} %{content_type}" "' + url + '"');
  const r = { d, http: code, list: sh('unzip -l /tmp/d.zip | tail -4') };
  if (/^200/.test(code) && !/ERR/.test(r.list)) {
    sh('unzip -p /tmp/d.zip > /tmp/d.csv');
    const txt = fs.readFileSync('/tmp/d.csv', 'latin1'); const lines = txt.split(/\r?\n/);
    r.lines = lines.length; r.head = lines.slice(0, 4);
    const codes = {}, months = {}, pick = []; let prevT = null;
    for (let i = 1; i < lines.length; i++) {
      const c = lines[i].split(','); if (c.length < 6) continue; const pc = c[1].trim(); codes[pc] = (codes[pc] || 0) + 1;
      if (pc !== 'TMF') continue; const mo = c[2].trim(); months[mo] = (months[mo] || 0) + (+c[5] || 0);
      const t = c[3].trim();
      if (pick.length < 3 || (prevT && Math.abs(+t - +prevT) > 20000 && pick.length < 40)) pick.push(lines[i]);
      prevT = t;
    }
    r.codes = Object.keys(codes).filter(k => /^(TX|MTX|TMF|TE|MX\d|TX\d)$/.test(k)).map(k => k + ':' + codes[k]).join(' ');
    r.ncodes = Object.keys(codes).length; r.tmfMonths = months; r.tmfSamples = pick.slice(0, 14);
    const tm = lines.filter(l => { const c = l.split(','); return c.length > 5 && c[1].trim() === 'TMF' && /^\d{6}$/.test(c[2].trim()); });
    r.tmfFirst = tm.slice(0, 2); r.tmfLast = tm.slice(-2); r.tmfDates = [...new Set(tm.map(l => l.split(',')[0].trim()))];
    const byDate = {}; tm.forEach(l => { const c = l.split(','); const k = c[0].trim(); const t = c[3].trim(); const o = byDate[k] || (byDate[k] = { min: t, max: t, n: 0 }); if (t < o.min) o.min = t; if (t > o.max) o.max = t; o.n++; }); r.tmfByDate = byDate;
  }
  out.days.push(r);
}
fs.writeFileSync(process.argv[2] || 'probe.json', JSON.stringify(out, null, 1)); console.log(JSON.stringify(out).slice(0, 1500));
// 診斷觸發 2026-12-12T18:15:50Z
