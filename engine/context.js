'use strict';
/* 盤面摘要：指數以外的市場資訊，給「由 Claude 判斷」參考，也顯示在看盤頁。
   即時（每次執行）：加權指數、權值股、期現貨價差　來源：證交所基本市況報導
   每日（收盤後）：三大法人台指期未平倉、選擇權 Put/Call 比　來源：期交所
   　　　　　　　　三大法人現貨買賣超、漲跌家數、成交值　　　來源：證交所
   用法：node engine/context.js <context.json> <state.json>   任何一項抓不到都不影響交易，只是那一項沿用舊資料 */
const fs = require('fs');
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
const STOCKS = ['2330', '2317', '2454', '2308', '2382'];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const num = x => { const f = parseFloat(String(x == null ? '' : x).replace(/,/g, '')); return isFinite(f) ? f : null; };
const r2 = x => (x == null ? null : Math.round(x * 100) / 100);
const tpe = ms => new Date(ms + 8 * 3600e3), ymd = d => d.toISOString().slice(0, 10).replace(/-/g, '');
async function get(f, url, o) { const ac = new AbortController(), t = setTimeout(() => ac.abort(), 25000);
  try { const r = await f(url, Object.assign({ signal: ac.signal }, o || {}, { headers: Object.assign({ 'User-Agent': UA }, (o && o.headers) || {}) })); if (!r.ok) throw new Error('HTTP ' + r.status); return r; } finally { clearTimeout(t); } }
const big5 = async r => new TextDecoder('big5').decode(await r.arrayBuffer());
const form = (ref, body) => ({ method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: ref }, body });

/* ---------- 解析 ---------- */
function parseMis(j) {
  const out = { idx: null, stk: {} };
  for (const m of (j && j.msgArray) || []) {
    const y = num(m.y); let p = num(m.z);
    if (p == null) { const b = num(String(m.b || '').split('_')[0]), a = num(String(m.a || '').split('_')[0]); p = b && a ? (a + b) / 2 : num(m.pz) || b || a; }
    if (p == null || !y) continue;
    const row = { p, y, pct: r2((p / y - 1) * 100), o: num(m.o), h: num(m.h), l: num(m.l), t: +m.tlong || null, d: m.d };
    if (m.c === 't00') out.idx = row; else out.stk[m.c] = Object.assign(row, { n: m.n, v: num(m.v) });
  }
  return out;
}
/* 期交所三大法人（臺股期貨）CSV → { 'YYYYMMDD': { f: 外資淨未平倉口數, t: 投信, d: 自營商, ft: 外資當日交易淨口數 } } */
function parseFutInst(txt) {
  const out = {};
  for (const line of String(txt).split(/\r?\n/).slice(1)) { const c = line.split(','); if (c.length < 15 || c[1].trim() !== '臺股期貨') continue;
    const d = c[0].trim().replace(/\//g, ''), who = c[2].trim(), k = /外資/.test(who) ? 'f' : /投信/.test(who) ? 't' : /自營/.test(who) ? 'd' : null; if (!k || !/^\d{8}$/.test(d)) continue;
    const o = out[d] || (out[d] = {}); o[k] = num(c[13]); if (k === 'f') o.ft = num(c[7]); }
  return out;
}
/* 選擇權 Put/Call 比 CSV → { 'YYYYMMDD': { vol: 成交量比%, oi: 未平倉量比% } } */
function parsePcr(txt) {
  const out = {};
  for (const line of String(txt).split(/\r?\n/).slice(1)) { const c = line.split(','), d = (c[0] || '').trim().replace(/\//g, ''); if (/^\d{8}$/.test(d) && num(c[6]) != null) out[d] = { vol: num(c[3]), oi: num(c[6]) }; }
  return out;
}
/* 證交所三大法人買賣金額 → { d, f: 外資（億）, t: 投信, d2: 自營商合計, all } */
function parseSpot(j) {
  if (!j || j.stat !== 'OK' || !Array.isArray(j.data)) return null;
  const yi = x => Math.round(num(x) / 1e6) / 100, o = { d: j.date, f: 0, t: 0, s: 0, all: null };
  for (const r of j.data) { const n = String(r[0]); if (/^外資及陸資/.test(n)) o.f = yi(r[3]); else if (/^投信/.test(n)) o.t = yi(r[3]); else if (/^自營商/.test(n)) o.s = r2(o.s + yi(r[3])); else if (/合計/.test(n)) o.all = yi(r[3]); }
  return o;
}
/* 證交所大盤統計 → { d, up, upLimit, down, downLimit, flat }（只算股票） */
function parseBreadth(j) {
  if (!j || j.stat !== 'OK') return null; const t = (j.tables || []).find(x => x && /漲跌證券數/.test(x.title || '')); if (!t) return null;
  const pick = re => { const r = (t.data || []).find(x => re.test(x[0])); const m = r && String(r[2]).replace(/,/g, '').match(/^(\d+)(?:\((\d+)\))?/); return m ? [+m[1], m[2] == null ? null : +m[2]] : [null, null]; };
  const u = pick(/^上漲/), dn = pick(/^下跌/), fl = pick(/^持平/); return { d: j.date, up: u[0], upLimit: u[1], down: dn[0], downLimit: dn[1], flat: fl[0] };
}
/* 證交所開休市日期表 → 休市的日期（YYYYMMDD）。「開始交易日」「最後交易日」是有開盤的日子，不算休市 */
function parseHolidays(j) {
  if (!j || !Array.isArray(j.data)) return [];
  return j.data.filter(r => r && /^\d{4}-\d{2}-\d{2}$/.test(String(r[0])) && !/開始交易|最後交易/.test(String(r[1]))).map(r => String(r[0]).replace(/-/g, ''));
}
/* 證交所每日成交資訊 → [{ d, val: 成交值（億）, idx: 收盤指數, chg }] */
function parseTurnover(j) {
  if (!j || j.stat !== 'OK' || !Array.isArray(j.data)) return [];
  return j.data.map(r => { const p = String(r[0]).trim().split('/'); return { d: (+p[0] + 1911) + p[1].padStart(2, '0') + p[2].padStart(2, '0'), val: Math.round(num(r[2]) / 1e8), idx: num(r[4]), chg: num(r[5]) }; });
}

/* ---------- 收集 ---------- */
async function collect(opt) {
  const f = opt.fetch || fetch, now = opt.now || Date.now(), gap = opt.gap == null ? 1 : opt.gap, C = opt.prev && opt.prev.v === 1 ? JSON.parse(JSON.stringify(opt.prev)) : { v: 1, rt: null, hist: [], inst: {}, pcr: {}, spot: {}, breadth: null, turnover: [] };
  const S = opt.state || {}, T = tpe(now), today = ymd(T), hm = T.getUTCHours() * 60 + T.getUTCMinutes(), wd = T.getUTCDay(), weekday = wd >= 1 && wd <= 5;
  let changed = !opt.prev; const errs = {};
  /* 即時：現貨開盤時段（含收盤後幾分鐘）每次都抓；其他時間每小時確認一次就好 */
  const stockHours = weekday && hm >= 9 * 60 && hm <= 13 * 60 + 40;
  if (stockHours || !C.rt || now - (C.rtCheck || 0) > 3600e3) {
    C.rtCheck = now; if (!stockHours) changed = true; // 記下確認時間，避免休市時每次執行都重查
    try {
      const m = parseMis(await (await get(f, 'https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch=' + encodeURIComponent(['tse_t00.tw'].concat(STOCKS.map(s => 'tse_' + s + '.tw')).join('|')) + '&json=1&delay=0')).json());
      if (m.idx) {
        const live = !!m.idx.t && now - m.idx.t < 10 * 60000, futQ = ['TXF', 'MXF', 'TMF'].map(k => S.q && S.q[k]).find(q => q && q.live && q.last != null);
        const rt = { t: m.idx.t, live, idx: m.idx, stk: m.stk, fut: live && futQ ? futQ.last : null }; rt.basis = rt.fut != null ? Math.round(rt.fut - m.idx.p) : null;
        if (!C.rt || C.rt.t !== rt.t || C.rt.live !== rt.live) changed = true; C.rt = rt;
        if (live) { C.hist = (C.hist || []).filter(x => x[4] === today); const last = C.hist[C.hist.length - 1];
          if (!last || m.idx.t / 1000 - last[0] >= 280) { C.hist.push([Math.round(m.idx.t / 1000), m.idx.p, m.stk['2330'] ? m.stk['2330'].pct : null, rt.basis, today]); changed = true; } C.hist = C.hist.slice(-70); }
      }
    } catch (e) { errs.rt = String(e.message || e); }
  }
  /* 每日資料：收盤後（14:40 起）每 30 分鐘試一次，直到當天的都到齊；平常每 12 小時確認一次 */
  const lastOf = o => Object.keys(o || {}).sort().pop() || '';
  const want = weekday && hm >= 14 * 60 + 40 ? today : null;
  /* 各來源分開判斷要不要抓，避免一個來源失敗就把全部重抓一輪：
     連續失敗的來源依次數拉長間隔（10 分、30 分、1 小時、3 小時、6 小時）；缺當天資料的每 30 分鐘試一次；其餘每 12 小時確認一次 */
  const has = o => Object.keys(o || {}).length > 0, BACK = [10, 30, 60, 180, 360];
  const F = C.fail = C.fail || {}, TR = C.tried = C.tried || {}; C.dailyErr = C.dailyErr || {};
  const need = { pcr: !has(C.pcr) || (want && lastOf(C.pcr) < want), inst: !has(C.inst) || (want && lastOf(C.inst) < want), spot: !has(C.spot) || (want && lastOf(C.spot) < want),
    turnover: !(C.turnover || []).length || (want && lastOf(C.spot) < want), breadth: !C.breadth || (want && C.breadth.d < want), holidays: true };
  const due = name => F[name] ? now >= F[name].next : now - (TR[name] || 0) > (need[name] ? 30 * 60000 : 12 * 3600e3);
  {
    const from = new Date(T.getTime() - 16 * 86400e3), q = d => encodeURIComponent(d.toISOString().slice(0, 10).replace(/-/g, '/'));
    const range = 'queryStartDate=' + q(from) + '&queryEndDate=' + q(T), keep = (o, n) => { const ks = Object.keys(o).sort(); ks.slice(0, Math.max(0, ks.length - n)).forEach(k => delete o[k]); };
    const step = async (name, fn) => { if (!due(name)) return; TR[name] = now; C.dailyCheck = now; changed = true;
      try { await fn(); delete F[name]; delete C.dailyErr[name]; }
      catch (e) { const n = ((F[name] && F[name].n) || 0) + 1; F[name] = { n, next: now + BACK[Math.min(n, BACK.length) - 1] * 60000 }; C.dailyErr[name] = /abort/i.test(String(e.message)) ? '連線逾時' : String(e.message || e); }
      await sleep(3000 * gap); };
    await step('pcr', async () => { Object.assign(C.pcr, parsePcr(await big5(await get(f, 'https://www.taifex.com.tw/cht/3/pcRatioDown', form('https://www.taifex.com.tw/cht/3/pcRatio', range))))); keep(C.pcr, 10); });
    /* 期交所這支查詢的結束日期不能晚於最新一筆資料的日期（假日或當天還沒公布時會回錯誤頁），所以先抓 Put/Call 比（同一天公布）得知最新資料日，再從那天往前試 */
    await step('inst', async () => { let got = null;
      const lp = lastOf(C.pcr), base = lp ? new Date(Date.UTC(+lp.slice(0, 4), +lp.slice(4, 6) - 1, +lp.slice(6, 8))) : T;
      for (let back = 0; back < 4 && !got; back++) { const end = new Date(base.getTime() - back * 86400e3); if (back) await sleep(4000 * gap);
        const txt = await big5(await get(f, 'https://www.taifex.com.tw/cht/3/futContractsDateDown', form('https://www.taifex.com.tw/cht/3/futContractsDate', 'queryStartDate=' + q(from) + '&queryEndDate=' + q(end) + '&commodityId=TXF')));
        const o = parseFutInst(txt); if (Object.keys(o).length) got = o; }
      if (!got) throw new Error('查無資料'); Object.assign(C.inst, got); keep(C.inst, 10); });
    await step('turnover', async () => { const t = parseTurnover(await (await get(f, 'https://www.twse.com.tw/rwd/zh/afterTrading/FMTQIK?response=json')).json()); if (t.length) { const m = {}; (C.turnover || []).concat(t).forEach(x => { m[x.d] = x; }); C.turnover = Object.keys(m).sort().slice(-10).map(k => m[k]); } });
    await step('spot', async () => { const s = parseSpot(await (await get(f, 'https://www.twse.com.tw/rwd/zh/fund/BFI82U?response=json')).json()); if (s) C.spot[s.d] = { f: s.f, t: s.t, s: s.s, all: s.all };
      /* 前幾天缺的補回來（一次最多補兩天，避免太頻繁查詢證交所） */
      const miss = (C.turnover || []).map(x => x.d).filter(d => !C.spot[d]).slice(-2);
      for (const d of miss) { await sleep(3000 * gap); const x = parseSpot(await (await get(f, 'https://www.twse.com.tw/rwd/zh/fund/BFI82U?type=day&dayDate=' + d + '&response=json')).json()); if (x && x.d === d) C.spot[d] = { f: x.f, t: x.t, s: x.s, all: x.all }; }
      keep(C.spot, 10); });
    /* 開休市日期表：一週更新一次，今年與明年各查一次 */
    if (!C.hol || now - (C.hol.checked || 0) > 7 * 86400e3 || !(C.hol.dates || []).some(d => d.slice(0, 4) === String(T.getUTCFullYear()))) await step('holidays', async () => { const yr = T.getUTCFullYear(), set = new Set((C.hol && C.hol.dates) || []);
      for (const y of [yr, yr + 1]) { const j = await (await get(f, 'https://www.twse.com.tw/rwd/zh/holidaySchedule/holidaySchedule?response=json&date=' + y + '0101')).json(); parseHolidays(j).forEach(d => set.add(d)); await sleep(2500 * gap); }
      const keep0 = (T.getUTCFullYear() - 1) + '0101'; C.hol = { checked: now, dates: Array.from(set).filter(d => d >= keep0).sort() }; });
    await step('breadth', async () => { const b = parseBreadth(await (await get(f, 'https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?response=json&type=MS')).json()); if (b) C.breadth = b; });
  }
  C.errors = Object.assign({}, C.dailyErr || {}, errs); C.src = { rt: '證交所基本市況報導', fut: '期交所三大法人、Put/Call 比', spot: '證交所三大法人買賣金額、大盤統計' };
  if (changed) C.updated = now;
  return { ctx: C, changed };
}

/* ---------- 文字摘要（給 Claude 讀） ---------- */
function text(C, now) {
  if (!C) return '（還沒有盤面摘要資料）';
  const L = [], sg = v => (v == null ? '—' : (v > 0 ? '+' : '') + v), hmS = t => tpe(t).toISOString().slice(11, 16), md = d => d.slice(4, 6) + '/' + d.slice(6, 8);
  if (C.rt && C.rt.idx) { const r = C.rt, age = Math.round(((now || Date.now()) - r.t) / 60000);
    L.push('【現貨盤面】' + (r.live ? '即時 ' + hmS(r.t) : '非即時（最後報價 ' + md(r.idx.d) + ' ' + hmS(r.t) + '，' + (age > 600 ? '已收盤' : age + ' 分鐘前') + '）'));
    L.push('加權指數 ' + r.idx.p + '（' + sg(r.idx.pct) + '%，開 ' + r.idx.o + ' 高 ' + r.idx.h + ' 低 ' + r.idx.l + '）' + (r.basis != null ? '｜期現貨價差 ' + sg(r.basis) + ' 點（期貨－現貨）' : ''));
    L.push('權值股：' + Object.keys(r.stk).map(k => r.stk[k].n + ' ' + r.stk[k].p + '（' + sg(r.stk[k].pct) + '%）').join('、'));
    const h = (C.hist || []).filter(x => x[4] === r.idx.d); if (h.length > 2) { const step = Math.max(1, Math.floor(h.length / 8)), pick = h.filter((_, i) => i % step === 0 || i === h.length - 1);
      L.push('今日走勢（時間 指數 台積電漲跌% 價差）：' + pick.map(x => hmS(x[0] * 1000) + ' ' + Math.round(x[1]) + ' ' + sg(x[2]) + '% ' + sg(x[3])).join('｜')); } }
  const di = Object.keys(C.inst || {}).sort().slice(-5);
  if (di.length) { L.push('【期貨籌碼】三大法人臺股期貨淨未平倉（口，正＝淨多單）');
    di.forEach((d, i) => { const o = C.inst[d], p = i ? C.inst[di[i - 1]] : null; L.push(md(d) + ' 外資 ' + sg(o.f) + (p && p.f != null ? '（日增減 ' + sg(o.f - p.f) + '）' : '') + '、投信 ' + sg(o.t) + '、自營商 ' + sg(o.d)); }); }
  const dp = Object.keys(C.pcr || {}).sort().slice(-5); if (dp.length) L.push('選擇權 Put/Call 未平倉比（%，高於 100 代表賣權未平倉較多）：' + dp.map(d => md(d) + ' ' + C.pcr[d].oi + '（成交量比 ' + C.pcr[d].vol + '）').join('、'));
  const ds = Object.keys(C.spot || {}).sort().slice(-5); if (ds.length) L.push('【現貨籌碼】三大法人買賣超（億元）：' + ds.map(d => md(d) + ' 外資 ' + sg(C.spot[d].f) + ' 投信 ' + sg(C.spot[d].t) + ' 自營 ' + sg(C.spot[d].s)).join('｜'));
  if (C.breadth) L.push('漲跌家數（' + md(C.breadth.d) + '，股票）：上漲 ' + C.breadth.up + '（漲停 ' + C.breadth.upLimit + '）、下跌 ' + C.breadth.down + '（跌停 ' + C.breadth.downLimit + '）、持平 ' + C.breadth.flat);
  if ((C.turnover || []).length) L.push('成交值（億元）與加權收盤：' + C.turnover.slice(-6).map(x => md(x.d) + ' ' + x.val + '／' + x.idx + '（' + sg(x.chg) + '）').join('｜'));
  const e = Object.keys(C.errors || {}); if (e.length) L.push('（這次沒抓到：' + e.join('、') + '，以上為較早的資料）');
  return L.join('\n');
}
module.exports = { parseHolidays, parseMis, parseFutInst, parsePcr, parseSpot, parseBreadth, parseTurnover, collect, text, STOCKS };

if (require.main === module) {
  const out = process.argv[2] || 'data/context.json'; let prev = null, state = null;
  try { prev = JSON.parse(fs.readFileSync(out, 'utf8')); } catch (e) {}
  try { state = JSON.parse(fs.readFileSync(process.argv[3] || 'data/state.json', 'utf8')); } catch (e) {}
  collect({ prev, state }).then(r => { if (r.changed) fs.writeFileSync(out, JSON.stringify(r.ctx)); console.log('盤面摘要', r.changed ? '已更新' : '沒有變動', JSON.stringify(r.ctx.errors)); })
    .catch(e => { console.error('盤面摘要失敗（不影響交易）：', e.message); });
}
