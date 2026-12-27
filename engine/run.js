'use strict';
/* 模擬交易引擎：每次執行抓最新 K 線，補判斷上次執行後收盤的 K 棒，更新 state.json */
const fs = require('fs');
const Core = require('./core.js');
const TF = { '5m': 300, '15m': 900, '30m': 1800, '1h': 3600, '4h': 14400, '1d': 86400 };
const FUT = { TXF: { name: '臺指期', mult: 200 }, MXF: { name: '小型臺指', mult: 50 }, TMF: { name: '微型臺指', mult: 10 } };
const DEF = { on: false, pauseNew: false, type: 'ma', fast: 5, slow: 20, rsiN: 14, rsiLo: 30, rsiHi: 70, kdLo: 20, kdHi: 80, donchEn: 20, donchEx: 10,
  buy: { l: 'close', op: 'xup', r: 'ma20', rv: 0 }, sell: { l: 'close', op: 'xdn', r: 'ma20', rv: 0 },
  pct: 20, riskPct: 0, lots: 1, sl: 2, tp: 4, dir: 'long', odd: false,
  unit: 'pct', trail: 0, trailAct: 0, trendMa: 0, adxMin: 0, exitMode: 'sig', dayLoss: 0, dayTrades: 0, flat: false, night: true, noEntry: '' };
const UA = { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36' };
const num = x => { const f = parseFloat(String(x == null ? '' : x).replace(/,/g, '')); return isFinite(f) ? f : null; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function getJson(f, url, opts) {
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 15000);
    try {
      const r = await f(url, Object.assign({ signal: ac.signal }, opts || {}));
      if (!r.ok) {
        const err = new Error('HTTP ' + r.status);
        if ((r.status === 520 || r.status === 502 || r.status === 504) && attempt < 2) {
          lastErr = err; await sleep(600 * (attempt + 1)); continue;
        }
        throw err;
      }
      return await r.json();
    } catch (e) {
      lastErr = e;
      if (e && e.name === 'AbortError' && attempt < 2) { await sleep(600 * (attempt + 1)); continue; }
      throw e;
    } finally { clearTimeout(t); }
  }
  throw lastErr;
}
async function cryptoBars(f, id, tf) {
  let err;
  for (const host of ['https://data-api.binance.vision', 'https://api.binance.com']) {
    try {
      const a = await getJson(f, host + '/api/v3/klines?symbol=' + id + '&interval=' + tf + '&limit=300');
      if (!Array.isArray(a)) throw new Error((a && a.msg) || '回傳格式不符');
      return a.map(k => ({ t: k[0] / 1000, o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5] }));
    } catch (e) { err = e; }
  }
  throw err;
}
async function twBars(f, id, tf, sec, range) {
  let err;
  for (const pair of [['query1', '.TW'], ['query2', '.TW'], ['query1', '.TWO']]) {
    const suf = pair[1];
    try {
      const j = await getJson(f, 'https://' + pair[0] + '.finance.yahoo.com/v8/finance/chart/' + id + suf + '?interval=' + (tf === '1h' ? '60m' : tf) + '&range=' + (range || '5d'), { headers: UA });
      const r = j.chart.result[0]; const ts = r.timestamp || []; const d = r.indicators.quote[0]; const map = new Map();
      for (let i = 0; i < ts.length; i++) {
        const c = d.close[i]; if (c == null) continue; const t = ts[i] - ts[i] % sec;
        map.set(t, { t, o: d.open[i] == null ? c : d.open[i], h: d.high[i] == null ? c : d.high[i], l: d.low[i] == null ? c : d.low[i], c, v: (d.volume[i] || 0) / 1000 });
      }
      const bars = Array.from(map.values()).sort((a, b) => a.t - b.t);
      if (!bars.length) throw new Error('沒有 K 線資料');
      return { bars, ref: num(r.meta && (r.meta.previousClose != null ? r.meta.previousClose : r.meta.chartPreviousClose)) };
    } catch (e) { err = e; }
  }
  throw err;
}
/* 證交所官方月日線（STOCK_DAY）：Yahoo 財經 HTTP 429 限流時供台股回測備援使用 */
async function twDailyBars(f, id, months, nowMs) {
  const n = Math.max(2, Math.min(12, months || 7));
  const now = new Date((nowMs || Date.now()) + 8 * 3600e3);
  const y0 = now.getUTCFullYear(), m0 = now.getUTCMonth() + 1;
  const map = new Map();
  for (let k = n - 1; k >= 0; k--) {
    const d = new Date(Date.UTC(y0, m0 - 1 - k, 1));
    const ymd = d.getUTCFullYear() + String(d.getUTCMonth() + 1).padStart(2, '0') + '01';
    try {
      const j = await getJson(f, 'https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY?date=' + ymd + '&stockNo=' + encodeURIComponent(id) + '&response=json', { headers: UA });
      if (!j || j.stat !== 'OK' || !Array.isArray(j.data)) continue;
      for (const row of j.data) {
        const p = String(row[0] || '').trim().split('/'); if (p.length !== 3) continue;
        const o = num(row[3]), h = num(row[4]), l = num(row[5]), c = num(row[6]), v = (num(row[1]) || 0) / 1000;
        if (o == null || h == null || l == null || c == null) continue;
        const t = Date.UTC(+p[0] + 1911, +p[1] - 1, +p[2], 1, 0, 0) / 1000; // 台北 09:00
        map.set(t, { t, o, h, l, c, v });
      }
      if (k > 0) await sleep(600);
    } catch (e) {}
  }
  const bars = Array.from(map.values()).sort((a, b) => a.t - b.t);
  if (!bars.length) throw new Error('證交所沒有回傳 ' + id + ' 日線資料');
  return { bars, ref: bars.length > 1 ? bars[bars.length - 2].c : bars[0].o };
}
/* 證交所基本市況報導：只有最新一筆報價，沒有歷史 K 線 */
async function twQuote(f, id) {
  const ex = encodeURIComponent('tse_' + id + '.tw|otc_' + id + '.tw');
  const j = await getJson(f, 'https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch=' + ex + '&json=1&delay=0&_=' + Date.now(), { headers: Object.assign({ Referer: 'https://mis.twse.com.tw/stock/index.jsp' }, UA) });
  const r = ((j && j.msgArray) || []).find(x => x.c === id); if (!r) throw new Error('證交所沒有回傳 ' + id + ' 報價');
  return { price: num(r.z), ref: num(r.y), tl: +r.tlong || 0, name: r.n || '' };
}
/* 休市日（國定假日等，來自證交所的開休市日期表）。日盤與當晚的夜盤都不開；清晨的夜盤屬於前一天，前一天休市才算休市 */
let HOLIDAYS = new Set();
const ymdTpe = ms => new Date(ms + 8 * 3600e3).toISOString().slice(0, 10).replace(/-/g, '');
function futSession(nowMs) {
  const d = new Date(nowMs + 8 * 3600e3); const wd = d.getUTCDay(), hm = d.getUTCHours() * 60 + d.getUTCMinutes();
  if (HOLIDAYS.size && HOLIDAYS.has(ymdTpe(hm < 300 ? nowMs - 86400e3 : nowMs))) return null;
  if (wd >= 1 && wd <= 5 && hm >= 525 && hm <= 825) return '0';
  if ((wd >= 1 && wd <= 5 && hm >= 900) || (wd >= 2 && wd <= 6 && hm < 300)) return '1';
  return null;
}
async function futQuote(f, id, sess) {
  const body = { MarketType: sess || '0', SymbolType: 'F', KindID: '1', CID: id, ExpireMonth: '', RowSize: '全部', PageNo: '', SortColumn: '', AscDesc: 'A' };
  const j = await getJson(f, 'https://mis.taifex.com.tw/futures/api/getQuoteList', { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, UA), body: JSON.stringify(body) });
  const list = (j && j.RtData && j.RtData.QuoteList) || [];
  const row = list.find(r => r.SymbolID && r.SymbolID.indexOf(id) === 0 && /-[FM]$/.test(r.SymbolID) && r.SymbolID.indexOf('/') < 0 && num(r.CLastPrice) != null);
  if (!row) throw new Error('期交所沒有回傳 ' + id + ' 報價');
  return { price: num(row.CLastPrice), cum: num(row.CTotalVolume), ref: num(row.CRefPrice), contract: row.DispCName || row.SymbolID, sid: row.SymbolID };
}
/* 期交所走勢圖資料：當盤每一分鐘的開高低收量。T 是該分鐘的結束時間（HHMMSS，台北時間） */
async function futChart(f, sid) {
  const j = await getJson(f, 'https://mis.taifex.com.tw/futures/api/getChartData1M', { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, UA), body: JSON.stringify({ SymbolID: sid }) });
  const rt = j && j.RtData; if (!rt || !Array.isArray(rt.Ticks)) throw new Error('期交所沒有回傳 ' + sid + ' 走勢資料');
  return rt;
}
function futBars(rt, sec, nowSec) {
  const d = String((rt.Quote && rt.Quote.CDate) || ''); if (!/^\d{8}$/.test(d) || !rt.Ticks.length) return [];
  const night = /-M$/.test(rt.SymbolID || '');
  const base = Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8)) / 1000 - 8 * 3600;
  const map = new Map();
  for (const k of rt.Ticks) {
    const tt = String(k[0]); let mins = (+tt.slice(0, 2)) * 60 + (+tt.slice(2, 4)); if (night && mins <= 15 * 60) mins += 1440;
    const o = num(k[1]), h = num(k[2]), l = num(k[3]), c = num(k[4]); if (o == null || h == null || l == null || c == null) continue;
    const start = base + (mins - 1) * 60, t = start - start % sec, b = map.get(t);
    if (!b) map.set(t, { t, o, h, l, c, v: num(k[5]) || 0 }); else { if (h > b.h) b.h = h; if (l < b.l) b.l = l; b.c = c; b.v += num(k[5]) || 0; }
  }
  let bars = Array.from(map.values()).sort((a, b) => a.t - b.t);
  /* 日期歸屬若與假設不同（K 棒落在未來），整批往前一天 */
  if (bars.length && bars[bars.length - 1].t > nowSec + 600) bars.forEach(b => { b.t -= 86400; });
  return bars;
}
function mergeBars(lists, cap) {
  const map = new Map(); lists.forEach(l => (l || []).forEach(b => map.set(b.t, b)));
  return Array.from(map.values()).sort((a, b) => a.t - b.t).slice(-cap);
}

const INDN = { ma: '均線', kd: 'KD', rsi: 'RSI', macd: 'MACD' };
function comboLabel(s) { const use = Array.isArray(s.use) && s.use.length ? s.use : ['ma', 'kd', 'rsi', 'macd']; return '綜合 ' + use.map(u => INDN[u] || u).join('+') + '（' + Math.max(1, Math.min(use.length, Math.round(+s.need) || use.length)) + ' 票）'; }
const dayKey = Core.dayKey;
const inNoEntry = Core.inNoEntry;
const futBarInfo = Core.futBarInfo;
/* 下單、部位大小、停損停利與訊號執行。正式引擎與回測共用同一套規則 */
function makeTrader(cfg, S, sec, byId) {
  S.events = S.events || []; S.eventItems = S.eventItems || []; S.errors = S.errors || {}; S.sym = S.sym || {}; S.q = S.q || {};
  const ev = (t, m) => { S.events.push(t); S.eventItems.push({ text: t, m: m || 'sys' }); };
  const spec = (m, id) => {
    const s = byId[id] || {};
    if (m === 'crypto') return { id, market: m, name: id.replace(/USDT$/, '') + '/USDT', mult: 1, short: s.dir === 'both' };
    if (m === 'tw') return { id, market: m, name: (id + ' ' + (s.name || '')).trim(), mult: 1, short: false, etf: /^00/.test(id) };
    return { id, market: m, name: (FUT[id] || {}).name || id, mult: (FUT[id] || { mult: 1 }).mult, short: true, margin: +cfg.margin[id] || 0 };
  };
  const px = id => (S.q[id] ? S.q[id].last : null);
  const equity = m => Core.equity(S.acct[m], m, px, id => spec(m, id));
  const posOf = (m, id) => S.acct[m].pos[id];
  const order = (m, id, side, qty, price, tSec, reason) => {
    /* 滑價：期貨用點數（slipPts），其餘用萬分比（slipBps） */
    let fill = m === 'fut' && cfg.slipPts != null ? price + side * (+cfg.slipPts || 0) : price * (1 + side * (+cfg.slipBps || 0) / 10000);
    if (m === 'fut') fill = side > 0 ? Math.ceil(fill) : Math.floor(fill);
    else if (m === 'tw') fill = Math.round(fill * 100) / 100;
    else fill = Math.round(fill * 1e6) / 1e6;
    const prev = posOf(m, id) ? posOf(m, id).qty : 0, sp = spec(m, id);
    const r = Core.execute(S.acct[m], sp, side, qty, fill, tSec * 1000, reason, cfg.fees);
    if (!r.ok) { S.errors[id] = '下單失敗：' + r.msg; return false; }
    const t = r.trade, ss = S.sym[id] || (S.sym[id] = {}), np = posOf(m, id), nq = np ? np.qty : 0;
    const flipped = prev === 0 || Math.sign(prev) !== Math.sign(nq);
    /* 部位歸零：清掉進場時間與 Claude 給的停損停利，避免套到之後的部位上；新部位記下進場時間 */
    if (!np) { ss.best = null; ss.atr = null; delete ss.entryT; delete ss.aiRisk; } else if (flipped) { ss.best = t.price; ss.atr = ss.atrNow || null; ss.entryT = tSec; }
    const key = dayKey(m, tSec); if (!ss.day || ss.day.key !== key) ss.day = { key, pnl: 0, entries: 0 };
    if (t.pnl != null) ss.day.pnl += t.pnl;
    if (nq !== 0 && (flipped || Math.abs(nq) > Math.abs(prev))) ss.day.entries++;
    ev((side > 0 ? '買進 ' : '賣出 ') + sp.name + ' ' + t.qty + (m === 'fut' ? ' 口' : '') + ' @ ' + Core.fmtPrice(m, t.price) + '｜' + reason + (t.pnl != null ? '｜損益 ' + (t.pnl > 0 ? '+' : '') + Math.round(t.pnl * 100) / 100 : ''), m);
    return true;
  };
  /* 下單量計算：支援固定單筆風險比例（riskPct）與回撤達上限一半時自動減半（ddThrottle） */
  const sizeFor = (m, s, p, ss) => {
    const a = S.acct[m], eNow = equity(m), sp = spec(m, s.id);
    const ddLimit = +(cfg.risk && cfg.risk.maxDrawdownPct) || 0, ddThrot = cfg.risk && cfg.risk.ddThrottle !== false;
    const curDd = (a.dd || 0) * 100, scale = ddThrot && ddLimit > 0 && curDd >= ddLimit * 0.5 ? 0.5 : 1;
    const riskPct = +s.riskPct || 0, atrVal = ss && ss.atrNow > 0 ? ss.atrNow : null;
    const stopD = +s.sl > 0 ? (m === 'fut' && s.unit === 'pts' ? +s.sl : s.unit === 'atr' && atrVal ? +s.sl * atrVal : p * (+s.sl) / 100) : 0;
    if (m === 'fut') {
      let lots = Math.max(1, Math.floor((+s.lots || 1) * scale));
      if (riskPct > 0 && stopD > 0) lots = Math.max(1, Math.min(lots, Math.floor(eNow * riskPct / 100 * scale / (stopD * sp.mult))));
      return lots;
    }
    let usedNotional = 0;
    for (const k in a.pos) usedNotional += Math.abs(a.pos[k].qty) * a.pos[k].avg * spec(m, k).mult;
    const freeCash = Math.max(0, Math.min(a.cash, eNow - usedNotional));
    let budget = Math.min(eNow * (+s.pct || 0) / 100 * scale, freeCash * 0.995);
    if (riskPct > 0 && stopD > 0) budget = Math.min(budget, (eNow * riskPct / 100 * scale / stopD) * p);
    if (budget <= 0) return 0;
    if (m === 'crypto') return Math.floor(budget / p * 1e6) / 1e6;
    const lot = s.odd ? 1 : 1000; return Math.floor(budget / p / lot) * lot;
  };
  const label = s => (s.type === 'combo' ? comboLabel(s) : ({ ma: '均線交叉 ' + s.fast + '/' + s.slow, rsi: 'RSI ' + s.rsiN, kd: 'KD', macd: 'MACD', donchian: '海龜通道 ' + (+s.donchEn || 20) + '/' + (+s.donchEx || 10), trend: '嚴進寬出 ' + (+s.fast || 20) + '/' + (+s.slow || 60), custom: '自訂條件', ai: 'Claude 判斷' }[s.type] || ''));
  /* 單日虧損上限、單日進場次數上限：碰到就當天不再進場（已有部位仍照常出場） */
  const canOpen = (m, s, ss, tSec) => {
    const key = dayKey(m, tSec), d = ss.day && ss.day.key === key ? ss.day : { pnl: 0, entries: 0 }; let why = null;
    if (+s.dayLoss > 0 && d.pnl <= -s.dayLoss) why = '已達單日虧損上限 ' + s.dayLoss;
    else if (+s.dayTrades > 0 && d.entries >= s.dayTrades) why = '已達單日進場上限 ' + s.dayTrades + ' 次';
    if (why && ss.day && ss.day.key === key && !ss.day.blocked) { ss.day.blocked = true; ev(spec(m, s.id).name + ' ' + why + '，今天不再進場', m); }
    return !why;
  };
  const actOn = (m, s, ss, sig, price, tSec, canEnter) => {
    if (canEnter == null) canEnter = true;
    const id = s.id; let qty = posOf(m, id) ? posOf(m, id).qty : 0; const both = (m === 'fut' || m === 'crypto') && s.dir === 'both';
    const sigExit = s.exitMode !== 'risk' && s.type !== 'donchian' && s.type !== 'trend';
    if (sig === 'buy') {
      if (qty < 0 && sigExit) { if (!order(m, id, 1, -qty, price, tSec, label(s) + ' 回補')) return; qty = 0; }
      if (qty === 0 && canEnter && canOpen(m, s, ss, tSec)) { const n = sizeFor(m, s, price, ss); if (n > 0) order(m, id, 1, n, price, tSec, label(s) + ' 買進訊號'); else S.errors[id] = '買進訊號：資金不足以買進最小單位'; }
    } else {
      if (qty > 0 && sigExit) { if (!order(m, id, -1, qty, price, tSec, label(s) + ' 賣出訊號')) return; qty = 0; }
      if (qty === 0 && both && canEnter && canOpen(m, s, ss, tSec)) { const n = sizeFor(m, s, price, ss); if (n > 0) order(m, id, -1, n, price, tSec, label(s) + ' 放空訊號'); }
    }
  };
  /* 用一根 K 棒的高低點檢查停損、停利與移動停利；同一根都碰到時保守地先算停損。
     期貨可用點數（unit: 'pts'）、ATR 倍數（unit: 'atr'），其餘用百分比 */
  const riskBar = (m, s, b, ss, barSec) => {
    const bSec = barSec || sec;
    const p = posOf(m, s.id); if (!p) { ss.best = null; return; }
    if (ss.best == null) ss.best = p.avg;
    const lv = Core.riskLevels(m, s, p, ss); if (!lv) return;
    const d = lv.d, q = Math.abs(p.qty), tSec = b.t + bSec;
    const stop = lv.stop, take = lv.take, why = lv.stopWhy;
    const hitStop = stop != null && (d > 0 ? b.l <= stop : b.h >= stop), hitTake = take != null && (d > 0 ? b.h >= take : b.l <= take);
    if (hitStop) { const pr = d > 0 ? Math.min(b.o, stop) : Math.max(b.o, stop); if (order(m, s.id, -d, q, pr, tSec, why) && !/停利/.test(why)) ss.cool = b.t + 5 * bSec; }
    else if (hitTake) { const pr = d > 0 ? Math.max(b.o, take) : Math.min(b.o, take); order(m, s.id, -d, q, pr, tSec, lv.takeWhy); }
    else ss.best = d > 0 ? Math.max(ss.best, b.h) : Math.min(ss.best, b.l);
  };
  /* 處理一根已收盤的 K 棒：風控 → 收盤前平倉 → 非對稱出場 → 訊號（含趨勢濾網與 ADX 強度過濾） */
  const stepBar = (m, s, ss, bars, i, ref, barSec) => {
    const bSec = barSec || sec;
    const b = bars[i], id = s.id; S.q[id] = Object.assign(S.q[id] || {}, { last: b.c });
    const info = m === 'fut' ? futBarInfo(b.t, bSec) : null;
    if (info && s.night === false && info.night) return;
    /* K 棒中途才進場的那一根（Claude 判斷、手動指令）：高低點包含進場前的價格，不能拿來判斷停損停利，只用收盤價檢查 */
    riskBar(m, s, ss.entryT && b.t < ss.entryT ? { t: b.t, o: b.c, h: b.c, l: b.c, c: b.c } : b, ss, bSec);
    if (info && info.last && (s.flat || s.night === false)) { const p = posOf(m, id); if (p) order(m, id, -Math.sign(p.qty), Math.abs(p.qty), b.c, b.t + bSec, '收盤前平倉'); return; }
    if (!S.acct[m].halt && !(ss.cool && b.t < ss.cool)) {
      const pCur = posOf(m, id), ex = pCur ? Core.exitSignal(bars, i, s, pCur.qty) : null;
      if (ex) order(m, id, -Math.sign(pCur.qty), Math.abs(pCur.qty), b.c, b.t + bSec, ex.reason);
      const sig = Core.signal(bars, i, s, ref); if (!sig) return;
      ss.atrNow = Core.atr(bars, 14, i);
      const tr = Core.trendDir(bars, i, s.trendMa);
      const trendOk = !tr || (sig === 'buy' ? tr.dir === 'up' : tr.dir === 'dn');
      const adxV = +s.adxMin > 0 ? Core.adx(bars, 14)[i] : null;
      const adxOk = !(+s.adxMin > 0) || (adxV != null && adxV >= +s.adxMin);
      actOn(m, s, ss, sig, b.c, b.t + bSec, !s.pauseNew && trendOk && adxOk && !inNoEntry(s.noEntry, b.t + bSec));
    }
  };
  return { spec, equity, order, sizeFor, actOn, riskBar, stepBar, posOf, ev, canOpen };
}

async function runOnce(opt) {
  HOLIDAYS = new Set((opt && opt.holidays) || []);
  const f = opt.fetch || fetch, cfg = opt.config, now = opt.now || Date.now(), nowSec = now / 1000;
  const tf = TF[cfg.tf] ? cfg.tf : '5m', sec = TF[tf];
  const S = opt.state && opt.state.acct ? opt.state : { acct: {}, sym: {}, q: {}, bars: {} };
  for (const m of ['crypto', 'tw', 'fut']) {
    const a0 = S.acct[m], init = +cfg.init[m] || 0;
    /* 還沒交易過的帳戶，起始資金跟著 config 走 */
    if (!a0 || (!a0.trades.length && !Object.keys(a0.pos).length && a0.cash0 !== init)) S.acct[m] = Core.newAccount(init);
  }
  S.sym = S.sym || {}; S.q = S.q || {}; S.bars = S.bars || {};
  /* 換週期：新週期是舊週期的整數倍時（例如 15 分 → 60 分），把手上的 K 線彙整成新週期接著用，指標不必重新累積 */
  if (S.tf && S.tf !== tf) { const old = TF[S.tf]; for (const id in S.sym) { const ss = S.sym[id]; ss.lastEval = null;
    if (old && sec % old === 0 && Array.isArray(ss.series) && ss.series.length) { const map = new Map();
      ss.series.forEach(b => { const t = b.t - b.t % sec, x = map.get(t); if (!x) map.set(t, { t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v || 0 }); else { if (b.h > x.h) x.h = b.h; if (b.l < x.l) x.l = b.l; x.c = b.c; x.v += b.v || 0; } });
      ss.series = Array.from(map.values()).sort((x, y) => x.t - y.t); } else ss.series = []; } }
  S.tf = tf; S.errors = {}; S.notes = {};
  /* 緊急暫停（config 的 paused）：所有標的視為關閉、不判斷訊號，下面會把現有部位平掉 */
  const paused = !!cfg.paused;
  const syms = (cfg.symbols || []).map(s => Object.assign({}, DEF, s, paused ? { on: false } : null)).filter(s => s.market !== 'fut' || FUT[s.id]);
  const byId = {}; syms.forEach(s => { byId[s.id] = s; });
  /* Claude 判斷的標的：有 AI 指定停損點數時優先採用；否則保留 config.json 設定的保底停損作為硬風控 */
  syms.forEach(s => { if (s.type === 'ai') { const r = (S.sym && S.sym[s.id] && S.sym[s.id].aiRisk) || {}; if (+r.sl > 0 || +r.tp > 0 || +r.trail > 0) Object.assign(s, { unit: s.market === 'fut' ? 'pts' : 'pct', sl: +r.sl || 0, tp: +r.tp || 0, trail: +r.trail || 0, trailAct: +r.trailAct || 0 }); } });
  S.events = []; S.eventItems = [];
  const T = makeTrader(cfg, S, sec, byId);
  const { spec, equity, order, sizeFor, actOn, riskBar, stepBar, posOf, ev, canOpen } = T;
  if (S.updated && now - S.updated > 30 * 60000 && now - (S.gapT || 0) > 6 * 3600e3 && (S.gapT = now) && syms.some(s => s.on && (s.market === 'crypto' || (s.market === 'fut' && futSession(now) && futSession(S.updated)))))
    ev('排程中斷了約 ' + Math.round((now - S.updated) / 60000) + ' 分鐘，這段期間的訊號已用 K 棒收盤價補判斷', 'sys');

  /* 沒有歷史 K 線的商品：用每次執行拿到的報價累積成 K 棒，再判斷訊號 */
  const accum = (m, s, ss, price, ref) => {
    ss.series = ss.series || [];
    const b = Math.floor(nowSec / sec) * sec, L = ss.series[ss.series.length - 1];
    if (s.on) riskBar(m, s, { t: b - sec, o: price, h: price, l: price }, ss);
    if (L && L.t === b) { L.h = Math.max(L.h, price); L.l = Math.min(L.l, price); L.c = price; }
    else if (!L || b > L.t) {
      ss.series.push({ t: b, o: price, h: price, l: price, c: price, v: 0 }); if (ss.series.length > 300) ss.series.shift();
      const i = ss.series.length - 2;
      if (i >= 0) {
        const pb = ss.series[i];
        if (s.on && !S.acct[m].halt && i >= 1 && pb.t !== ss.lastEval && b - pb.t <= 3 * sec && !(ss.cool && pb.t < ss.cool)) {
          const sig = Core.signal(ss.series, i, s, ref); if (sig) actOn(m, s, ss, sig, price, nowSec);
        }
        ss.lastEval = pb.t;
      }
    }
  };
  /* 這次執行行情讀取失敗的標的、以及確實拿到新 K 線的標的：成交只能用這次拿到的報價，不能沿用上一次留下的舊價 */
  const failedNow = new Set(), quotedNow = new Set();
  const fillable = (m, id) => { const qv = S.q[id]; return !!(qv && qv.last != null && !failedNow.has(id) && (m === 'crypto' ? quotedNow.has(id) : qv.live)); };
  for (const s of syms) {
    const m = s.market, id = s.id; const ss = S.sym[id] || (S.sym[id] = {});
    const symTf = TF[s.tf] ? s.tf : tf, symSec = TF[symTf];
    if (ss.tf && ss.tf !== symTf) { ss.lastEval = null; }
    ss.tf = symTf;
    /* 記錄這組策略設定從什麼時候開始實際運作，供「實際與回測對照」使用 */
    if (s.on) { const o = Object.assign({}, s); delete o.name; delete o.on; const hsh = JSON.stringify(o) + '|' + symTf; if (ss.cfgHash !== hsh) { ss.cfgHash = hsh; ss.liveSince = now; } } else ss.cfgHash = null;
    try {
      let bars, ref = null, fq = null, sess = null;
      if (m === 'fut') {
        sess = futSession(now);
        /* 休市時段（例如清晨 05:00 到 08:45、週末）期交所不回傳報價，這是正常情況：沿用上一次的報價，不算錯誤也不發通知。
           只有在該盤交易時間內拿不到報價才視為行情異常 */
        let day = null, night = null, qErr = null;
        try { day = await futQuote(f, id, '0'); } catch (e) { qErr = e; }
        try { night = await futQuote(f, id, '1'); } catch (e) { if (!qErr) qErr = e; }
        if ((sess === '0' && !day) || (sess === '1' && !night)) throw qErr || new Error('期交所沒有回傳 ' + id + ' 報價');
        if (!day && !night) { if (S.q[id]) S.q[id].live = false; S.bars[id] = (ss.series || []).slice(-150); continue; }
        const tp = new Date(now + 8 * 3600e3), hm = tp.getUTCHours() * 60 + tp.getUTCMinutes(), wd = tp.getUTCDay();
        const gap = wd >= 1 && wd <= 5 && hm > 825 && hm < 900;
        fq = (sess === '0' || gap || !night) && day ? day : night; ref = fq.ref;
        const code = fq.sid.replace(/-[FM]$/, ''), fresh = [];
        for (const qv of [day, night]) {
          if (!qv || qv.sid.replace(/-[FM]$/, '') !== code) continue;
          try { fresh.push(futBars(await futChart(f, qv.sid), symSec, nowSec)); } catch (e) { if (qv === fq) throw e; }
        }
        /* 換月：近月合約到期後換成下個月份，兩者有價差。把舊 K 線平移到新合約的價位，避免假跳空觸發訊號 */
        if (ss.code && ss.code !== code && ss.series && ss.series.length) {
          const nb = new Map(); fresh.forEach(l => l.forEach(b => nb.set(b.t, b)));
          const diffs = ss.series.filter(b => nb.has(b.t)).map(b => nb.get(b.t).c - b.c).sort((x, y) => x - y);
          const oldLast = ss.series[ss.series.length - 1], firstNew = Array.from(nb.values()).sort((x, y) => x.t - y.t)[0];
          const delta = diffs.length ? diffs[Math.floor(diffs.length / 2)] : (firstNew ? firstNew.o - oldLast.c : 0);
          const p = posOf(m, id); if (p) order(m, id, -Math.sign(p.qty), Math.abs(p.qty), oldLast.c, nowSec, '合約到期結算平倉');
          ss.series.forEach(b => { b.o += delta; b.h += delta; b.l += delta; b.c += delta; });
          ss.roll = { t: Math.round(nowSec), delta, from: ss.code, to: code }; ss.cool = nowSec + symSec;
          ev(FUT[id].name + ' 換月：' + ss.code + ' → ' + code + '，價差 ' + (delta > 0 ? '+' : '') + delta + ' 點，舊 K 線已平移', 'fut');
        }
        ss.code = code;
        bars = mergeBars([ss.series || []].concat(fresh), 600);
        if (!bars.length) throw new Error('期交所沒有 K 線資料');
      }
      else if (m === 'crypto') { bars = await cryptoBars(f, id, symTf); const back = bars[Math.max(0, bars.length - 1 - Math.round(86400 / symSec))]; ref = back ? back.o : null; }
      else if (symTf === '1d') {
        /* 台股原生官方日線模式：以證交所 STOCK_DAY 歷史日線打底，盤中用 mis.twse 即時報價更新當日 K 棒並即時檢查停損停利 */
        const tpe = new Date(now + 8 * 3600e3), todayKey = tpe.toISOString().slice(0, 10), wd = tpe.getUTCDay(), hm = tpe.getUTCHours() * 60 + tpe.getUTCMinutes();
        const todayStart = Date.UTC(tpe.getUTCFullYear(), tpe.getUTCMonth(), tpe.getUTCDate(), 1, 0, 0) / 1000; // 台北 09:00
        const needSeed = !Array.isArray(ss.series) || ss.series.length < 80 || ss.daySeed !== todayKey && (hm >= 840 || !ss.daySeed);
        if (needSeed) {
          try {
            const dr = await twDailyBars(f, id, 7, now);
            ss.series = mergeBars([ss.series || [], dr.bars], 300);
            ss.daySeed = todayKey; ss.seed = true;
          } catch (e) { ss.histErr = String((e && e.message) || e); }
        }
        let qv = null; try { qv = await twQuote(f, id); } catch (e) {}
        /* 休市日不會有日 K：先前在國定假日誤加的假 K 棒（開高低收都等於前一天收盤）在這裡清掉 */
        bars = (ss.series || []).filter(b => !HOLIDAYS.has(ymdTpe(b.t * 1000)));
        if (qv && qv.price != null) {
          const fresh = qv.tl > 0 && now - qv.tl < 20 * 60000;
          if (s.on && fresh) riskBar(m, s, { t: todayStart - symSec, o: qv.price, h: qv.price, l: qv.price, c: qv.price }, ss, symSec);
          /* 報價時間必須是今天、今天也不是休市日，才算今天的 K 棒；否則國定假日會用前一天的收盤價多出一根假 K 棒 */
          const quoteToday = qv.tl > 0 && ymdTpe(qv.tl) === ymdTpe(now) && !HOLIDAYS.has(ymdTpe(now));
          if (wd >= 1 && wd <= 5 && hm >= 540 && quoteToday) {
            const lastB = bars[bars.length - 1];
            if (lastB && lastB.t === todayStart) { lastB.h = Math.max(lastB.h, qv.price); lastB.l = Math.min(lastB.l, qv.price); lastB.c = qv.price; }
            else if (!lastB || todayStart > lastB.t) bars.push({ t: todayStart, o: qv.price, h: qv.price, l: qv.price, c: qv.price, v: 0 });
          }
          ref = qv.ref != null ? qv.ref : (bars.length > 1 ? bars[bars.length - 2].c : null);
        } else {
          ref = bars.length > 1 ? bars[bars.length - 2].c : null;
        }
        if (!bars.length) throw new Error('證交所沒有回傳 ' + id + ' 日線資料');
        /* 台股 13:30 收盤，台北 13:35 後該交易日日 K 視為已收盤 */
        const twCloseBar = b => (b.t < todayStart) || (b.t === todayStart && hm >= 815);
        const closedN = bars.filter(twCloseBar).length;
        if (closedN) {
          if (ss.lastEval == null || !s.on) ss.lastEval = bars[closedN - 1].t;
          else for (let i = 0; i < closedN; i++) {
            const b = bars[i]; if (b.t <= ss.lastEval) continue;
            stepBar(m, s, ss, bars, i, ref, symSec);
            ss.lastEval = b.t;
          }
        }
        const L = bars[bars.length - 1], liveNow = !!(qv && qv.tl > 0 && now - qv.tl < 20 * 60000);
        S.q[id] = { last: (qv && qv.price != null ? qv.price : L.c), ref, t: (qv && qv.tl) || (L.t + 16200) * 1000, name: spec(m, id).name, live: liveNow };
        S.bars[id] = bars.slice(-240).map(b => ({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v || 0 }));
        ss.series = bars.slice(-300).map(b => ({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v || 0 }));
        continue;
      }
      else {
        let r = null; try { r = await twBars(f, id, symTf, symSec); } catch (e) { ss.histErr = String((e && e.message) || e); }
        if (r) { bars = r.bars; ref = r.ref; ss.seed = true; }
        else {
          const qv = await twQuote(f, id); const prev = S.q[id] || {}; const fresh = qv.tl > 0 && now - qv.tl < 20 * 60000, changed = ss.tl !== qv.tl; ss.tl = qv.tl;
          const last = qv.price != null ? qv.price : (prev.last != null ? prev.last : qv.ref);
          S.q[id] = { last, ref: qv.ref, t: qv.tl || now, name: spec(m, id).name, live: fresh };
          if (fresh && changed && qv.price != null) accum(m, s, ss, qv.price, qv.ref);
          S.bars[id] = (ss.series || []).slice(-150); S.notes = S.notes || {}; S.notes[id] = '沒有歷史 K 線（' + ss.histErr + '），改用證交所即時報價累積';
          continue;
        }
      }
      if (!bars.length) throw new Error('沒有 K 線資料');
      const closedN = bars.filter(b => b.t + symSec <= nowSec).length;
      if (closedN) {
        if (ss.lastEval == null || !s.on) ss.lastEval = bars[closedN - 1].t;
        else for (let i = 0; i < closedN; i++) {
          const b = bars[i]; if (b.t <= ss.lastEval) continue;
          stepBar(m, s, ss, bars, i, ref, symSec);
          ss.lastEval = b.t;
        }
      }
      const L = bars[bars.length - 1];
      S.q[id] = { last: L.c, ref, t: (L.t + symSec) * 1000 > now ? now : (L.t + symSec) * 1000, name: spec(m, id).name, live: now - L.t * 1000 < 3 * symSec * 1000 + 1500000 }; quotedNow.add(id);
      S.bars[id] = bars.slice(-240).map(b => ({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v || 0 }));
      if (m === 'tw') ss.series = bars.slice(-300).map(b => ({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v || 0 }));
      if (m === 'fut') {
        ss.series = bars.map(b => ({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v || 0 }));
        ss.contract = fq.contract;
        S.q[id] = { last: fq.price, ref: fq.ref, t: (L.t + symSec) * 1000 > now ? now : (L.t + symSec) * 1000, name: FUT[id].name + '（' + fq.contract + '）', live: !!sess && now - L.t * 1000 < symSec * 1000 + 20 * 60000 };
      }
      /* Claude 判斷的標的：停損停利每次執行都用最新報價檢查，不必等這根 K 線收完（BTC 是 4 小時 K、0050 是日 K，等收完太慢） */
      if (s.on && s.type === 'ai' && posOf(m, id) && S.q[id] && S.q[id].last != null && (m === 'crypto' || S.q[id].live)) { const px = S.q[id].last; riskBar(m, s, { t: nowSec - symSec, o: px, h: px, l: px, c: px }, ss, symSec); }
    } catch (e) {
      /* 期貨休市時（週末、兩盤之間）期交所的行情主機偶爾回錯誤：這時本來就不交易，不算行情異常也不發通知 */
      failedNow.add(id); if (S.q[id]) S.q[id].live = false; // 讀取失敗：上一次留下的報價不再視為即時，避免之後用舊價成交
      if (!(m === 'fut' && !futSession(now))) S.errors[id] = '行情讀取失敗：' + String((e && e.message) || e);
    }
  }
  /* 手動指令佇列（由看盤頁寫入 config.json 的 commands，執行一次後記進 S.doneCmds） */
  S.doneCmds = Array.isArray(S.doneCmds) ? S.doneCmds : [];
  const doneSet = new Set(S.doneCmds);
  for (const cmd of (cfg.commands || [])) {
    if (!cmd || !cmd.id || doneSet.has(cmd.id)) continue;
    if (cmd.ts && now - cmd.ts > 24 * 3600e3) { doneSet.add(cmd.id); S.doneCmds.push(cmd.id); continue; }
    const cm = cmd.market, cid = cmd.symbol, qv = S.q[cid];
    if (!S.acct[cm] || (cm === 'fut' && !FUT[cid])) { doneSet.add(cmd.id); S.doneCmds.push(cmd.id); continue; }
    const canFill = fillable(cm, cid);
    if (!canFill) continue;
    const p = posOf(cm, cid), sc = byId[cid] || Object.assign({ market: cm, id: cid }, DEF);
    if (cmd.action === 'close') {
      if (p) order(cm, cid, -Math.sign(p.qty), Math.abs(p.qty), qv.last, nowSec, '手動平倉');
      else ev(spec(cm, cid).name + ' 手動平倉：目前無庫存', cm);
    } else if (cmd.action === 'buy' || cmd.action === 'sell') {
      const side = cmd.action === 'buy' ? 1 : -1;
      const qty = +cmd.qty > 0 ? +cmd.qty : sizeFor(cm, sc, qv.last);
      if (qty > 0) order(cm, cid, side, qty, qv.last, nowSec, side > 0 ? '手動買進' : '手動賣出');
      else S.errors[cid] = '手動下單失敗：資金不足以買進最小單位';
    }
    doneSet.add(cmd.id); S.doneCmds.push(cmd.id);
  }
  if (S.doneCmds.length > 100) S.doneCmds = S.doneCmds.slice(-100);
  /* 由 Claude 判斷進出場：排程的 Claude 工作階段把決定寫進 ai/decision.json，引擎在這裡照做一次。
     停損停利（點數）跟著決定一起給，之後每根 K 線由引擎自己檢查；收盤前平倉、單日上限、禁入時段、回撤保護照常生效 */
  for (const d of ((opt.decision && opt.decision.items) || [])) {
    if (!d || !d.id || !d.symbol) continue;
    const s = byId[d.symbol], m = s && s.market; if (!s || s.type !== 'ai' || !S.acct[m]) continue;
    const ss = S.sym[s.id] || (S.sym[s.id] = {}); if (ss.aiId === d.id) continue;
    const tv = d.team && typeof d.team === 'object' ? { tech: d.team.tech && d.team.tech.view, chips: d.team.chips && d.team.chips.view, macro: d.team.macro && d.team.macro.view, risk: d.team.risk && d.team.risk.view, bear: String(d.team.bear || '').slice(0, 300) } : undefined; // 團隊各角色的立場，給看盤頁顯示
    const done = res => { ss.aiId = d.id; ss.ai = { id: d.id, team: tv, ts: d.ts || null, action: d.action, sl: +d.sl || 0, tp: +d.tp || 0, trail: +d.trail || 0, reason: String(d.reason || '').slice(0, 400), result: res, at: now }; };
    const name = spec(m, s.id).name, qv = S.q[s.id], why = String(d.reason || '').replace(/\s+/g, ' ').slice(0, 60);
    if (!d.ts || now - d.ts > 30 * 60000) { done('逾時未執行'); ev(name + ' Claude 的判斷超過 30 分鐘沒有被執行，已作廢', m); continue; }
    const p = posOf(m, s.id), qty = p ? p.qty : 0, want = d.action === 'long' ? 1 : d.action === 'short' ? -1 : 0;
    const mkAiRisk = x => { const r = { sl: +x.sl || 0, tp: +x.tp || 0, trail: +x.trail || 0 }; if (+x.trailAct > 0) r.trailAct = +x.trailAct; return r; };
    /* 維持現狀不需要成交，休市或沒有報價時也照樣記錄。只更新有給的欄位，沒給的沿用原值；合併後沒有停損就不套用，維持原本的停損 */
    if (d.action === 'hold') {
      if (qty && (+d.sl > 0 || +d.tp > 0 || +d.trail > 0)) {
        const old = ss.aiRisk || {}, nu = mkAiRisk(d), mg = { sl: nu.sl > 0 ? nu.sl : +old.sl || 0, tp: nu.tp > 0 ? nu.tp : +old.tp || 0, trail: nu.trail > 0 ? nu.trail : +old.trail || 0 };
        const ta = nu.trailAct > 0 ? nu.trailAct : +old.trailAct || 0; if (ta > 0) mg.trailAct = ta;
        if (mg.sl > 0) ss.aiRisk = mg; else { done('續抱（沒有給停損，停利與移動停利未套用）'); continue; }
      }
      done(qty ? '續抱' : '觀望'); continue;
    }
    if (!fillable(m, s.id)) continue; // 休市或暫時沒有報價：下次再試，超過 30 分鐘作廢
    if (d.action !== 'long' && d.action !== 'short' && d.action !== 'flat') { done('無效的指令'); continue; }
    if (qty && Math.sign(qty) !== want) { if (!order(m, s.id, -Math.sign(qty), Math.abs(qty), qv.last, nowSec, 'Claude 判斷平倉｜' + why)) continue; }
    if (!want) { done(qty ? '已平倉' : '原本就沒有部位'); continue; }
    if (qty && Math.sign(qty) === want) { ss.aiRisk = mkAiRisk(d); done('已有同方向部位，更新停損停利'); continue; }
    let block = null;
    if (paused) block = '系統已緊急暫停'; else if (S.acct[m].halt) block = '回撤保護暫停中'; else if (s.pauseNew) block = '已設定暫停新進場';
    else if (inNoEntry(s.noEntry, nowSec)) block = '目前是禁止進場時段'; else if (want < 0 && !((m === 'fut' || m === 'crypto') && s.dir === 'both')) block = '設定為只做多';
    else if (!canOpen(m, s, ss, nowSec)) block = '已達單日上限';
    if (block) { done('未進場：' + block); ev(name + ' Claude 判斷' + (want > 0 ? '做多' : '放空') + '，但' + block + '，沒有進場', m); continue; }
    ss.aiRisk = mkAiRisk(d); Object.assign(s, { unit: m === 'fut' ? 'pts' : 'pct' }, ss.aiRisk); ss.atrNow = null; // 期貨用點數，台股與加密貨幣用百分比
    const n = sizeFor(m, s, qv.last, ss);
    if (n > 0 && order(m, s.id, want, n, qv.last, nowSec, 'Claude 判斷' + (want > 0 ? '做多' : '放空') + '｜' + why)) done('已進場'); else done('下單失敗');
  }
  if (paused) {
    let left = 0;
    for (const m of ['crypto', 'tw', 'fut']) for (const id of Object.keys(S.acct[m].pos)) { const p = S.acct[m].pos[id], qv = S.q[id]; if (qv && qv.live && qv.last != null && (m !== 'fut' || FUT[id])) order(m, id, -Math.sign(p.qty), Math.abs(p.qty), qv.last, nowSec, '緊急平倉'); if (S.acct[m].pos[id]) left++; }
    if (!S.pausedAt) { S.pausedAt = now; ev('已收到緊急暫停：停止所有自動交易' + (left ? '，還有 ' + left + ' 個部位因為休市暫時無法平倉，開盤後會自動平掉' : '，目前沒有未平倉部位'), 'sys'); }
  } else if (S.pausedAt) { delete S.pausedAt; ev('已恢復自動交易', 'sys'); }
  S.paused = paused;
  /* 回撤保護：權益從最高點回落超過上限時，平倉並暫停該市場的自動交易 */
  const risk = cfg.risk || {}, ddLimit = +risk.maxDrawdownPct || 0, coolMs = Math.max(1, +risk.cooldownHours || 24) * 3600e3;
  for (const m of ['crypto', 'tw', 'fut']) {
    const a = S.acct[m]; let e0 = equity(m);
    a.peak = Math.max(a.peak || a.cash0, e0); a.dd = a.peak > 0 ? (a.peak - e0) / a.peak : 0; a.maxDD = Math.max(a.maxDD || 0, a.dd);
    if (!a.halt && ddLimit > 0 && a.dd * 100 >= ddLimit) { a.halt = { t: now, dd: a.dd, peak: a.peak, until: now + coolMs }; ev('回撤保護啟動：' + ({ crypto: '加密貨幣', tw: '台股', fut: '期貨' }[m]) + '帳戶從高點回落 ' + (a.dd * 100).toFixed(2) + '%，平倉並暫停 ' + Math.round(coolMs / 3600e3) + ' 小時', m); }
    if (a.halt) {
      for (const id of Object.keys(a.pos)) { const p = a.pos[id], qv = S.q[id]; if (qv && qv.live && qv.last != null && (FUT[id] || m !== 'fut')) order(m, id, -Math.sign(p.qty), Math.abs(p.qty), qv.last, nowSec, '回撤保護平倉'); }
      if (now >= a.halt.until && !Object.keys(a.pos).length) { a.lastHalt = a.halt; delete a.halt; a.peak = equity(m); a.dd = 0; }
    }
  }
  for (const m of ['crypto', 'tw', 'fut']) {
    const a = S.acct[m], e = Math.round(equity(m) * 100) / 100, L = a.eq[a.eq.length - 1];
    if (!L || L[1] !== e || nowSec - L[0] >= 3600) a.eq.push([Math.round(nowSec), e]);
    if (a.eq.length > 3000) a.eq.splice(0, a.eq.length - 3000);
  }
  for (const id in S.bars) if (!byId[id]) { delete S.bars[id]; }
  S.errN = S.errN || {};
  syms.forEach(x => { if (S.errors[x.id] && /行情讀取失敗/.test(S.errors[x.id])) { S.errN[x.id] = (S.errN[x.id] || 0) + 1; if (S.errN[x.id] === 3 && x.on) ev(spec(x.market, x.id).name + ' 行情連續 3 次讀取失敗：' + S.errors[x.id], x.market); } else delete S.errN[x.id]; });
  /* 每日收盤績效日報：依設定時間（預設台北 14:00）每天最多送一次 */
  const dr = cfg.dailyReport;
  if (dr && dr.on) {
    const tpD = new Date(now + 8 * 3600e3), tpeDay = tpD.toISOString().slice(0, 10), hr = tpD.getUTCHours(), targetHr = Math.max(0, Math.min(23, dr.hour == null ? 14 : Math.floor(+dr.hour)));
    if (hr >= targetHr && S.lastDigestDay !== tpeDay) {
      S.lastDigestDay = tpeDay;
      const lines = ['每日績效日報（' + tpeDay + '）'];
      const MK = { fut: '台指期', crypto: '加密貨幣', tw: '台股' };
      for (const m of ['fut', 'crypto', 'tw']) {
        const a = S.acct[m], eqv = equity(m), pnl = eqv - a.cash0, pct = a.cash0 > 0 ? pnl / a.cash0 * 100 : 0;
        const posN = Object.keys(a.pos).length;
        const todayPnl = a.trades.filter(t => t.pnl != null && dayKey(m, t.t / 1000) === tpeDay).reduce((x, t) => x + t.pnl, 0);
        const unit = m === 'crypto' ? ' USDT' : ' 元';
        const fmtN = v => (m === 'crypto' ? v.toFixed(2) : Math.round(v).toLocaleString('en-US'));
        lines.push('・' + MK[m] + '：權益 ' + fmtN(eqv) + unit + '（總損益 ' + (pnl >= 0 ? '+' : '') + fmtN(pnl) + ' / ' + (pct >= 0 ? '+' : '') + pct.toFixed(2) + '%，今日已實現 ' + (todayPnl >= 0 ? '+' : '') + fmtN(todayPnl) + '，最大回撤 -' + ((a.maxDD || 0) * 100).toFixed(2) + '%，持倉 ' + posN + ' 筆）');
      }
      ev(lines.join('\n'), 'sys');
    }
  }
  S.log = (S.log || []).concat(S.eventItems.map(it => ({ t: now, text: it.text, m: it.m }))).slice(-80);
  delete S.eventItems;
  S.src = { fut: '期交所行情資訊網 1 分 K', tw: '證交所基本市況報導', crypto: 'Binance' };
  S.updated = now; S.runs = (S.runs || 0) + 1;
  return S;
}
module.exports = { runOnce, makeTrader, twBars, twDailyBars, getJson, TF, DEF, futBars, FUT, comboLabel, inNoEntry };

if (require.main === module) {
  const out = process.argv[2] || 'data/state.json';
  const cfg = JSON.parse(fs.readFileSync(process.argv[3] || 'config.json', 'utf8'));
  let state = null; try { state = JSON.parse(fs.readFileSync(out, 'utf8')); } catch (e) {}
  /* 每分鐘觸發時，沒有新 K 棒、沒有成交也沒有事件就不存檔，避免 data 分支每分鐘多一筆紀錄 */
  /* aiId 也算進去：Claude 送出「維持現狀」時沒有成交也沒有事件，不存檔的話引擎會一直當成還沒處理，30 分鐘後誤報作廢 */
  const snap = st => JSON.stringify([Object.keys((st && st.sym) || {}).sort().map(k => [k, st.sym[k].lastEval, st.sym[k].aiId || null]), ['crypto', 'tw', 'fut'].map(m => (st && st.acct && st.acct[m] ? [st.acct[m].trades.length, Object.keys(st.acct[m].pos).length, !!st.acct[m].halt] : 0))]);
  const before = snap(state), lastCommit = (state && state.commitT) || 0;
  let decision = null; try { decision = JSON.parse(fs.readFileSync(require('path').join(require('path').dirname(process.argv[3] || 'config.json'), 'ai', 'decision.json'), 'utf8')); } catch (e) {}
  /* 休市日曆由盤面摘要那一步每週更新，存在同一個資料夾的 context.json */
  let holidays = []; try { holidays = (JSON.parse(fs.readFileSync(require('path').join(require('path').dirname(process.argv[2] || 'data/state.json'), 'context.json'), 'utf8')).hol || {}).dates || []; } catch (e) {}
  runOnce({ config: cfg, state, decision, holidays }).then(async S => {
    /* 手機通知：Discord webhook 或 Telegram 機器人，金鑰放在 GitHub Secrets */
    const env = process.env, chan = { discord: !!env.DISCORD_WEBHOOK_URL, telegram: !!(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) };
    const lines = S.events.slice(); const key = JSON.stringify(chan);
    if ((chan.discord || chan.telegram) && S.notifyKey !== key) lines.unshift('通知已連線，之後有成交、風控或異常會在這裡通知你');
    S.notify = chan; S.notifyKey = key;
    if (lines.length && (chan.discord || chan.telegram)) {
      const text = '【模擬交易台】\n' + lines.join('\n'); const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.status).catch(e => 'error');
      S.notifyStatus = { t: Date.now() };
      if (chan.discord) { S.notifyStatus.discord = await post(env.DISCORD_WEBHOOK_URL, { content: text.slice(0, 1900) }); console.log('discord', S.notifyStatus.discord); }
      if (chan.telegram) { S.notifyStatus.telegram = await post('https://api.telegram.org/bot' + env.TELEGRAM_BOT_TOKEN + '/sendMessage', { chat_id: env.TELEGRAM_CHAT_ID, text: text.slice(0, 3900) }); console.log('telegram', S.notifyStatus.telegram); }
    }
    const nowMs = Date.now(), tp = new Date(nowMs + 8 * 3600e3), hm = tp.getUTCHours() * 60 + tp.getUTCMinutes(), wd = tp.getUTCDay();
    const active = (cfg.symbols || []).some(x => x.on && (x.market === 'crypto' || (x.market === 'fut' && futSession(nowMs)) || (x.market === 'tw' && wd >= 1 && wd <= 5 && hm >= 540 && hm <= 815)));
    const due = nowMs - lastCommit >= (active ? 5 : 60) * 60000;
    if (!(lines.length || before !== snap(S) || due)) { console.log('沒有新 K 棒或事件，這次不存檔'); return; }
    S.commitT = nowMs;
    fs.writeFileSync(out, JSON.stringify(S));
    /* 完整成交紀錄另外存檔：state 只留最近 500 筆，每月整理 data 分支歷史後也不會遺失 */
    try {
      const path = require('path'), dir = path.join(path.dirname(out), 'archive'); fs.mkdirSync(dir, { recursive: true });
      const jp = path.join(dir, 'trades.json'); let all = []; try { all = JSON.parse(fs.readFileSync(jp, 'utf8')); } catch (e) {}
      const key = t => [t.m, t.t, t.id, t.side, t.qty, t.price, t.pnl == null ? 'O' : 'C', t.reason || ''].join('|'), seen = new Set(all.map(key)); let add = 0;
      for (const m of ['crypto', 'tw', 'fut']) for (const t of S.acct[m].trades) { const r = { m, t: t.t, id: t.id, name: t.name, side: t.side, qty: t.qty, price: t.price, fee: t.fee, tax: t.tax, pnl: t.pnl, reason: t.reason }; if (!seen.has(key(r))) { seen.add(key(r)); all.push(r); add++; } }
      if (add || !fs.existsSync(path.join(dir, 'trades.csv'))) {
        all.sort((a, b) => a.t - b.t); fs.writeFileSync(jp, JSON.stringify(all));
        const MK = { crypto: '加密貨幣', tw: '台股', fut: '期貨' }, q = v => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
        const tpe = ms => new Date(ms + 8 * 3600e3).toISOString().slice(0, 19).replace('T', ' ');
        fs.writeFileSync(path.join(dir, 'trades.csv'), '\ufeff' + [['時間(台北)', '市場', '商品', '買賣', '數量', '成交價', '手續費', '稅', '損益', '原因']].concat(all.map(t => [tpe(t.t), MK[t.m], t.name, t.side > 0 ? '買' : '賣', t.qty, t.price, t.fee, t.tax, t.pnl == null ? '' : t.pnl, t.reason])).map(r => r.map(q).join(',')).join('\r\n') + '\r\n');
      }
    } catch (e) { console.error('archive', e.message); }
    /* 期貨沒有免費歷史 K 線，所以把每天抓到的 K 棒存檔，供回測使用（累積到一定數量才寫檔，避免檔案頻繁變動） */
    try {
      const hp = require('path').join(require('path').dirname(out), 'hist.json'); let H = null; try { H = JSON.parse(fs.readFileSync(hp, 'utf8')); } catch (e) {}
      /* 換週期時把舊週期累積的 K 線另存一份，不直接丟掉 */
      if (H && H.tf && H.tf !== S.tf) { try { fs.writeFileSync(hp.replace(/hist\.json$/, 'hist-' + H.tf + '.json'), JSON.stringify(H)); } catch (e) {} }
      if (!H || H.tf !== S.tf) H = { tf: S.tf, bars: {} };
      const sec = TF[S.tf], nowSec = Date.now() / 1000; let added = 0, fresh = !fs.existsSync(hp);
      H.rolls = H.rolls || {};
      (cfg.symbols || []).filter(x => x.market === 'fut').forEach(x => { const r = S.sym[x.id] && S.sym[x.id].roll, arr = H.bars[x.id];
        if (r && arr && H.rolls[x.id] !== r.t) { arr.forEach(k => { for (let j = 1; j <= 4; j++) k[j] += r.delta; }); H.rolls[x.id] = r.t; fresh = true; added++; } });
      (cfg.symbols || []).filter(x => x.market === 'fut').forEach(x => {
        const ser = (S.sym[x.id] && S.sym[x.id].series) || [], arr = H.bars[x.id] || (H.bars[x.id] = []), lastT = arr.length ? arr[arr.length - 1][0] : 0;
        ser.forEach(b => { if (b.t > lastT && b.t + sec <= nowSec) { arr.push([b.t, b.o, b.h, b.l, b.c]); added++; } });
        if (arr.length > 12000) arr.splice(0, arr.length - 12000);
      });
      if (added && (fresh || added >= 20 * Math.max(1, (cfg.symbols || []).filter(x => x.market === 'fut').length))) { fs.writeFileSync(hp, JSON.stringify(H)); }
    } catch (e) { console.error('hist', e.message); }
    const errs = Object.keys(S.errors); console.log('完成第 ' + S.runs + ' 次執行' + (errs.length ? '，有問題的商品：' + errs.map(k => k + ' ' + S.errors[k]).join('；') : ''));
  }).catch(e => { console.error(e); process.exit(1); });
}
