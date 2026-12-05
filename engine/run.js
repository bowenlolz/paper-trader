'use strict';
/* 模擬交易引擎：每次執行抓最新 K 線，補判斷上次執行後收盤的 K 棒，更新 state.json */
const fs = require('fs');
const Core = require('./core.js');
const TF = { '5m': 300, '15m': 900, '30m': 1800, '1h': 3600 };
const FUT = { TXF: { name: '臺指期', mult: 200 }, MXF: { name: '小型臺指', mult: 50 }, TMF: { name: '微型臺指', mult: 10 } };
const DEF = { on: false, type: 'ma', fast: 5, slow: 20, rsiN: 14, rsiLo: 30, rsiHi: 70, kdLo: 20, kdHi: 80,
  buy: { l: 'close', op: 'xup', r: 'ma20', rv: 0 }, sell: { l: 'close', op: 'xdn', r: 'ma20', rv: 0 },
  pct: 20, lots: 1, sl: 2, tp: 4, dir: 'long', odd: false };
const UA = { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36' };
const num = x => { const f = parseFloat(x); return isFinite(f) ? f : null; };

async function getJson(f, url, opts) {
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 15000);
  try { const r = await f(url, Object.assign({ signal: ac.signal }, opts || {})); if (!r.ok) throw new Error('HTTP ' + r.status); return await r.json(); }
  finally { clearTimeout(t); }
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
/* 證交所基本市況報導：只有最新一筆報價，沒有歷史 K 線 */
async function twQuote(f, id) {
  const ex = encodeURIComponent('tse_' + id + '.tw|otc_' + id + '.tw');
  const j = await getJson(f, 'https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch=' + ex + '&json=1&delay=0&_=' + Date.now(), { headers: Object.assign({ Referer: 'https://mis.twse.com.tw/stock/index.jsp' }, UA) });
  const r = ((j && j.msgArray) || []).find(x => x.c === id); if (!r) throw new Error('證交所沒有回傳 ' + id + ' 報價');
  return { price: num(r.z), ref: num(r.y), tl: +r.tlong || 0, name: r.n || '' };
}
function futSession(nowMs) {
  const d = new Date(nowMs + 8 * 3600e3); const wd = d.getUTCDay(), hm = d.getUTCHours() * 60 + d.getUTCMinutes();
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

async function runOnce(opt) {
  const f = opt.fetch || fetch, cfg = opt.config, now = opt.now || Date.now(), nowSec = now / 1000;
  const tf = TF[cfg.tf] ? cfg.tf : '5m', sec = TF[tf];
  const S = opt.state && opt.state.acct ? opt.state : { acct: {}, sym: {}, q: {}, bars: {} };
  for (const m of ['crypto', 'tw', 'fut']) {
    const a0 = S.acct[m], init = +cfg.init[m] || 0;
    /* 還沒交易過的帳戶，起始資金跟著 config 走 */
    if (!a0 || (!a0.trades.length && !Object.keys(a0.pos).length && a0.cash0 !== init)) S.acct[m] = Core.newAccount(init);
  }
  S.sym = S.sym || {}; S.q = S.q || {}; S.bars = S.bars || {};
  if (S.tf && S.tf !== tf) { for (const id in S.sym) { S.sym[id].lastEval = null; S.sym[id].series = []; } }
  S.tf = tf; S.errors = {}; S.notes = {};
  const syms = (cfg.symbols || []).map(s => Object.assign({}, DEF, s)).filter(s => s.market !== 'fut' || FUT[s.id]);
  const byId = {}; syms.forEach(s => { byId[s.id] = s; });
  const spec = (m, id) => {
    const s = byId[id] || {};
    if (m === 'crypto') return { id, market: m, name: id.replace(/USDT$/, '') + '/USDT', mult: 1, short: false };
    if (m === 'tw') return { id, market: m, name: (id + ' ' + (s.name || '')).trim(), mult: 1, short: false, etf: /^00/.test(id) };
    return { id, market: m, name: FUT[id].name, mult: FUT[id].mult, short: true, margin: +cfg.margin[id] || 0 };
  };
  const px = id => (S.q[id] ? S.q[id].last : null);
  const equity = m => Core.equity(S.acct[m], m, px, id => spec(m, id));
  const order = (m, id, side, qty, price, tSec, reason) => {
    let fill = price * (1 + side * (+cfg.slipBps || 0) / 10000);
    if (m === 'fut') fill = side > 0 ? Math.ceil(fill) : Math.floor(fill); else if (m === 'tw') fill = Math.round(fill * 100) / 100;
    const r = Core.execute(S.acct[m], spec(m, id), side, qty, fill, tSec * 1000, reason, cfg.fees);
    if (!r.ok) S.errors[id] = '下單失敗：' + r.msg; return r.ok;
  };
  const sizeFor = (m, s, p) => {
    if (m === 'fut') return Math.max(1, Math.floor(+s.lots || 1));
    const budget = Math.min(equity(m) * (+s.pct || 0) / 100, S.acct[m].cash * 0.995); if (budget <= 0) return 0;
    if (m === 'crypto') return Math.floor(budget / p * 1e6) / 1e6;
    const lot = s.odd ? 1 : 1000; return Math.floor(budget / p / lot) * lot;
  };
  const label = s => ({ ma: '均線交叉 ' + s.fast + '/' + s.slow, rsi: 'RSI ' + s.rsiN, kd: 'KD', macd: 'MACD', custom: '自訂條件' }[s.type] || '');
  const posOf = (m, id) => S.acct[m].pos[id];
  const actOn = (m, s, sig, price, tSec) => {
    const id = s.id; let qty = posOf(m, id) ? posOf(m, id).qty : 0; const both = m === 'fut' && s.dir === 'both';
    if (sig === 'buy') {
      if (qty < 0) { if (!order(m, id, 1, -qty, price, tSec, label(s) + ' 回補')) return; qty = 0; }
      if (qty === 0) { const n = sizeFor(m, s, price); if (n > 0) order(m, id, 1, n, price, tSec, label(s) + ' 買進訊號'); else S.errors[id] = '買進訊號：資金不足以買進最小單位'; }
    } else {
      if (qty > 0) { if (!order(m, id, -1, qty, price, tSec, label(s) + ' 賣出訊號')) return; qty = 0; }
      if (qty === 0 && both) order(m, id, -1, sizeFor(m, s, price), price, tSec, label(s) + ' 放空訊號');
    }
  };
  /* 用一根 K 棒的高低點檢查停損停利；同一根都碰到時保守地先算停損 */
  const riskBar = (m, s, b, ss) => {
    const p = posOf(m, s.id); if (!p) return; const d = Math.sign(p.qty), q = Math.abs(p.qty), tSec = b.t + sec;
    const stop = +s.sl > 0 ? p.avg * (1 - d * s.sl / 100) : null, take = +s.tp > 0 ? p.avg * (1 + d * s.tp / 100) : null;
    const hitStop = stop != null && (d > 0 ? b.l <= stop : b.h >= stop), hitTake = take != null && (d > 0 ? b.h >= take : b.l <= take);
    if (hitStop) { const pr = d > 0 ? Math.min(b.o, stop) : Math.max(b.o, stop); if (order(m, s.id, -d, q, pr, tSec, '停損 ' + s.sl + '%')) ss.cool = b.t + 5 * sec; }
    else if (hitTake) { const pr = d > 0 ? Math.max(b.o, take) : Math.min(b.o, take); order(m, s.id, -d, q, pr, tSec, '停利 ' + s.tp + '%'); }
  };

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
          const sig = Core.signal(ss.series, i, s, ref); if (sig) actOn(m, s, sig, price, nowSec);
        }
        ss.lastEval = pb.t;
      }
    }
  };
  for (const s of syms) {
    const m = s.market, id = s.id; const ss = S.sym[id] || (S.sym[id] = {});
    try {
      let bars, ref = null, fq = null, sess = null;
      if (m === 'fut') {
        sess = futSession(now);
        const day = await futQuote(f, id, '0'); let night = null; try { night = await futQuote(f, id, '1'); } catch (e) {}
        const tp = new Date(now + 8 * 3600e3), hm = tp.getUTCHours() * 60 + tp.getUTCMinutes(), wd = tp.getUTCDay();
        const gap = wd >= 1 && wd <= 5 && hm > 825 && hm < 900;
        fq = sess === '0' || gap || !night ? day : night; ref = fq.ref;
        const lists = [ss.series || []];
        for (const qv of [day, night]) { if (!qv) continue; try { lists.push(futBars(await futChart(f, qv.sid), sec, nowSec)); } catch (e) { if (qv === fq) throw e; } }
        bars = mergeBars(lists, 600);
        if (!bars.length) throw new Error('期交所沒有 K 線資料');
      }
      else if (m === 'crypto') { bars = await cryptoBars(f, id, tf); const back = bars[Math.max(0, bars.length - 1 - Math.round(86400 / sec))]; ref = back ? back.o : null; }
      else {
        let r = null; try { r = await twBars(f, id, tf, sec); } catch (e) { ss.histErr = String((e && e.message) || e); }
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
      const closedN = bars.filter(b => b.t + sec <= nowSec).length;
      if (closedN) {
        if (ss.lastEval == null || !s.on) ss.lastEval = bars[closedN - 1].t;
        else for (let i = 0; i < closedN; i++) {
          const b = bars[i]; if (b.t <= ss.lastEval) continue;
          S.q[id] = Object.assign(S.q[id] || {}, { last: b.c });
          riskBar(m, s, b, ss);
          if (!S.acct[m].halt && !(ss.cool && b.t < ss.cool)) { const sig = Core.signal(bars, i, s, ref); if (sig) actOn(m, s, sig, b.c, b.t + sec); }
          ss.lastEval = b.t;
        }
      }
      const L = bars[bars.length - 1];
      S.q[id] = { last: L.c, ref, t: (L.t + sec) * 1000 > now ? now : (L.t + sec) * 1000, name: spec(m, id).name, live: now - L.t * 1000 < 3 * sec * 1000 + 1500000 };
      S.bars[id] = bars.slice(-150).map(b => ({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c }));
      if (m === 'tw') ss.series = bars.slice(-300).map(b => ({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: 0 }));
      if (m === 'fut') {
        ss.series = bars.map(b => ({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v || 0 }));
        S.q[id] = { last: fq.price, ref: fq.ref, t: (L.t + sec) * 1000 > now ? now : (L.t + sec) * 1000, name: FUT[id].name + '（' + fq.contract + '）', live: !!sess && now - L.t * 1000 < sec * 1000 + 20 * 60000 };
      }
    } catch (e) { S.errors[id] = '行情讀取失敗：' + String((e && e.message) || e); }
  }
  /* 回撤保護：權益從最高點回落超過上限時，平倉並暫停該市場的自動交易 */
  const risk = cfg.risk || {}, ddLimit = +risk.maxDrawdownPct || 0, coolMs = Math.max(1, +risk.cooldownHours || 24) * 3600e3;
  for (const m of ['crypto', 'tw', 'fut']) {
    const a = S.acct[m]; let e0 = equity(m);
    a.peak = Math.max(a.peak || a.cash0, e0); a.dd = a.peak > 0 ? (a.peak - e0) / a.peak : 0; a.maxDD = Math.max(a.maxDD || 0, a.dd);
    if (!a.halt && ddLimit > 0 && a.dd * 100 >= ddLimit) a.halt = { t: now, dd: a.dd, peak: a.peak, until: now + coolMs };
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
  S.src = { fut: '期交所行情資訊網 1 分 K', tw: '證交所基本市況報導', crypto: 'Binance' };
  S.updated = now; S.runs = (S.runs || 0) + 1;
  return S;
}
module.exports = { runOnce, twBars, getJson, TF, DEF, futBars, FUT };

if (require.main === module) {
  const out = process.argv[2] || 'data/state.json';
  const cfg = JSON.parse(fs.readFileSync(process.argv[3] || 'config.json', 'utf8'));
  let state = null; try { state = JSON.parse(fs.readFileSync(out, 'utf8')); } catch (e) {}
  runOnce({ config: cfg, state }).then(S => {
    fs.writeFileSync(out, JSON.stringify(S));
    /* 期貨沒有免費歷史 K 線，所以把每天抓到的 K 棒存檔，供回測使用（累積到一定數量才寫檔，避免檔案頻繁變動） */
    try {
      const hp = require('path').join(require('path').dirname(out), 'hist.json'); let H = null; try { H = JSON.parse(fs.readFileSync(hp, 'utf8')); } catch (e) {}
      if (!H || H.tf !== S.tf) H = { tf: S.tf, bars: {} };
      const sec = TF[S.tf], nowSec = Date.now() / 1000; let added = 0, fresh = !fs.existsSync(hp);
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
