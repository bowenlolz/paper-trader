'use strict';
/* 回補期貨歷史 K 線：下載期交所公開的「前 30 個交易日期貨每筆成交資料」，彙整成 5 分 K 存到 hist5.json
   每個交易日的檔案包含前一晚夜盤與當天日盤；日期欄位是實際日曆日 */
const fs = require('fs'); const readline = require('readline'); const { spawn, execSync } = require('child_process');
const PROD = { TX: 'TXF', MTX: 'MXF', TMF: 'TMF' }, BASE = 300;
const KEEP = 30000; // 每個商品最多保留的 5 分 K 根數（約 130 個交易日）
const out = process.argv[2] || 'hist5.json';

function parseFile(zip) {
  return new Promise((resolve, reject) => {
    const data = {}; // id -> month -> { vol, bars: Map, dayClose }
    const p = spawn('unzip', ['-p', zip]); const rl = readline.createInterface({ input: p.stdout, crlfDelay: Infinity });
    p.stdout.setEncoding('latin1'); p.on('error', reject);
    rl.on('line', line => {
      const c = line.split(','); if (c.length < 6) return; const id = PROD[c[1].trim()]; if (!id) return;
      const mo = c[2].trim(); if (!/^\d{6}$/.test(mo)) return;
      const d = c[0].trim(), tt = c[3].trim().padStart(6, '0'), price = +c[4], vol = +c[5] || 0; if (!/^\d{8}$/.test(d) || !(price > 0)) return;
      let ts = Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8), +tt.slice(0, 2), +tt.slice(2, 4), +tt.slice(4, 6)) / 1000 - 8 * 3600;
      if (tt === '134500' || tt === '050000') ts -= 1; // 收盤那一筆歸到最後一根
      const t = ts - ts % BASE, hm = +tt.slice(0, 4);
      const pm = (data[id] || (data[id] = {})), m = pm[mo] || (pm[mo] = { vol: 0, bars: new Map(), dayClose: null });
      m.vol += vol; const b = m.bars.get(t);
      if (!b) m.bars.set(t, [t, price, price, price, price]); else { if (price > b[2]) b[2] = price; if (price < b[3]) b[3] = price; b[4] = price; }
      if (hm >= 845 && hm <= 1345) m.dayClose = price;
    });
    rl.on('close', () => resolve(data));
  });
}

(async () => {
  const days = []; const now = Date.now() + 8 * 3600e3;
  for (let i = 60; i >= 0; i--) { const d = new Date(now - i * 86400e3); if (d.getUTCDay() % 6 === 0) continue; days.push(d.toISOString().slice(0, 10).replace(/-/g, '_')); }
  const H = { tf: '5m', src: '期交所前30個交易日期貨每筆成交資料', built: Date.now(), files: [], bars: { TXF: [], MXF: [], TMF: [] }, rolls: {} };
  const prevMonth = {}, prevClose = {};
  for (const d of days) {
    const zip = '/tmp/taifex_' + d + '.zip';
    let code = ''; try { code = execSync('curl -sL -A "Mozilla/5.0" -o ' + zip + ' -w "%{http_code} %{content_type}" "https://www.taifex.com.tw/file/taifex/Dailydownload/DailydownloadCSV/Daily_' + d + '.zip"', { encoding: 'utf8' }); } catch (e) { continue; }
    if (!/^200 .*zip/.test(code)) continue;
    let data; try { data = await parseFile(zip); } catch (e) { console.error(d, e.message); continue; } finally { try { fs.unlinkSync(zip); } catch (e) {} }
    let n = 0;
    for (const id of Object.keys(H.bars)) {
      const pm = data[id]; if (!pm) continue;
      const mo = Object.keys(pm).sort((a, b) => pm[b].vol - pm[a].vol)[0], m = pm[mo];
      /* 換月：用前一個交易日兩個月份的日盤收盤價差，把更早的 K 線平移到新合約價位 */
      if (prevMonth[id] && prevMonth[id] !== mo) {
        const pc = prevClose[id] || {}; const delta = pc[mo] != null && pc[prevMonth[id]] != null ? pc[mo] - pc[prevMonth[id]] : 0;
        H.bars[id].forEach(b => { for (let j = 1; j <= 4; j++) b[j] += delta; }); (H.rolls[id] || (H.rolls[id] = [])).push({ day: d, from: prevMonth[id], to: mo, delta });
      }
      const lastT = H.bars[id].length ? H.bars[id][H.bars[id].length - 1][0] : 0;
      Array.from(m.bars.values()).sort((a, b) => a[0] - b[0]).forEach(b => { if (b[0] > lastT) { H.bars[id].push(b); n++; } });
      prevMonth[id] = mo; prevClose[id] = {}; Object.keys(pm).forEach(k => { prevClose[id][k] = pm[k].dayClose; });
    }
    H.files.push(d); console.log(d, '新增 5 分 K', n);
  }
  if (!H.files.length) { console.error('沒有下載到任何檔案'); process.exit(1); }
  /* 期交所只提供最近 30 個交易日，所以把之前已經存下來、更早的 K 線接在前面，歷史才會越存越長。
     舊資料可能停在上一個合約的價位：用兩份資料重疊那段的收盤價差（取中位數）平移後再接上 */
  const olds = [out, require('path').join(__dirname, 'seed-hist5.json')].map((p, k) => { try { const o = JSON.parse(fs.readFileSync(p, 'utf8')); o.mine = k === 0; return o; } catch (e) { return null; } }).filter(o => o && o.bars);
  const mineOld = olds.find(o => o.mine); if (mineOld && mineOld.gaps) H.gaps = JSON.parse(JSON.stringify(mineOld.gaps));
  let kept = 0;
  for (const O of olds) for (const id of Object.keys(H.bars)) {
    const nb = H.bars[id], ob = O.bars[id] || []; if (!nb.length || !ob.length || ob[0][0] >= nb[0][0]) continue;
    const idx = new Map(nb.map(b => [b[0], b[4]])), diffs = ob.filter(b => idx.has(b[0])).map(b => idx.get(b[0]) - b[4]).sort((x, y) => x - y);
    if (diffs.length < 20) {
      /* 沒有足夠的重疊可以對齊。種子檔不接（避免假跳空）；但自己累積的舊資料不能丟：
         回補停太久（超過 30 個交易日）時兩段完全接不上，照原價接在前面並記下斷點，否則這次寫檔會把累積的歷史整批蓋掉 */
      if (!O.mine) continue;
      const first0 = nb[0][0], head0 = ob.filter(b => b[0] < first0); if (!head0.length) continue;
      H.bars[id] = head0.concat(nb).slice(-KEEP); kept += head0.length;
      H.gaps = H.gaps || {}; (H.gaps[id] || (H.gaps[id] = [])).push({ at: first0, overlap: diffs.length });
      console.log('警告：' + id + ' 的新舊資料重疊只有 ' + diffs.length + ' 根，無法對齊價位；舊 K 線照原價保留，斷點記在 gaps');
      continue;
    }
    const delta = diffs[Math.floor(diffs.length / 2)], first = nb[0][0];
    const head = ob.filter(b => b[0] < first).map(b => [b[0], b[1] + delta, b[2] + delta, b[3] + delta, b[4] + delta]);
    H.bars[id] = head.concat(nb).slice(-KEEP); kept += head.length;
  }
  H.from = H.bars.TMF.length ? H.bars.TMF[0][0] : null; H.src = '期交所期貨每筆成交資料（每週回補最近 30 個交易日並累積）';
  fs.writeFileSync(out, JSON.stringify(H));
  console.log('沿用先前存下的較早 K 線', kept, '根');
  console.log('完成：', H.files.length, '個交易日，', Object.keys(H.bars).map(k => k + ' ' + H.bars[k].length + ' 根').join('、'), '換月', JSON.stringify(H.rolls));
})();
