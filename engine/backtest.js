'use strict';
/* 回測：用歷史 K 線把策略跑一遍，規則與正式引擎相同（收盤判斷訊號、K 棒高低點判斷停損停利） */
const fs = require('fs');
const Core = require('./core.js');
const path = require('path');
const { twBars, getJson, TF, DEF, FUT } = require('./run.js');
const DAYS = 60, WIN = 300, WARM = 60;
const LABEL = s => ({ ma: '均線交叉 ' + s.fast + '/' + s.slow, kd: 'KD 交叉', rsi: 'RSI 超買超賣', macd: 'MACD 交叉', custom: '自訂條件' }[s.type]);

async function cryptoHist(f, id, tf, sec) {
  const need = Math.ceil(DAYS * 86400 / sec); let err;
  for (const host of ['https://data-api.binance.vision', 'https://api.binance.com']) {
    try {
      let out = [], end = null;
      while (out.length < need) {
        const a = await getJson(f, host + '/api/v3/klines?symbol=' + id + '&interval=' + tf + '&limit=1000' + (end ? '&endTime=' + end : ''));
        if (!Array.isArray(a) || !a.length) break;
        out = a.map(k => ({ t: k[0] / 1000, o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5] })).concat(out);
        end = a[0][0] - 1; if (a.length < 1000) break;
      }
      if (!out.length) throw new Error('沒有歷史資料');
      return out.slice(-need);
    } catch (e) { err = e; }
  }
  throw err;
}

function simulate(bars, s0, m, cfg, sec) {
  const s = Object.assign({}, DEF, s0), id = s.id, isFut = m === 'fut', both = isFut && s.dir === 'both';
  const sp = isFut ? { id, market: m, name: id, mult: FUT[id].mult, short: true, margin: +cfg.margin[id] || 0 } : { id, market: m, name: id, mult: 1, short: false, etf: /^00/.test(id) };
  const a = Core.newAccount(+cfg.init[m] || 0), slip = (+cfg.slipBps || 0) / 10000;
  let last = null, cool = 0, peak = a.cash0, maxDD = 0; const eq = [];
  const equity = () => Core.equity(a, m, () => last, () => sp);
  const order = (side, qty, price, t, reason) => {
    let fill = price * (1 + side * slip); if (isFut) fill = side > 0 ? Math.ceil(fill) : Math.floor(fill); else if (m === 'tw') fill = Math.round(fill * 100) / 100;
    return Core.execute(a, sp, side, qty, fill, t * 1000, reason, cfg.fees).ok;
  };
  const size = price => {
    if (isFut) return Math.max(1, Math.floor(+s.lots || 1));
    const budget = Math.min(equity() * (+s.pct || 0) / 100, a.cash * 0.995); if (budget <= 0) return 0;
    return m === 'crypto' ? Math.floor(budget / price * 1e6) / 1e6 : Math.floor(budget / price / (s.odd ? 1 : 1000)) * (s.odd ? 1 : 1000);
  };
  for (let i = WARM; i < bars.length; i++) {
    const b = bars[i], p = a.pos[id];
    if (p) {
      const d = Math.sign(p.qty), q = Math.abs(p.qty);
      const stop = +s.sl > 0 ? p.avg * (1 - d * s.sl / 100) : null, take = +s.tp > 0 ? p.avg * (1 + d * s.tp / 100) : null;
      const hitStop = stop != null && (d > 0 ? b.l <= stop : b.h >= stop), hitTake = take != null && (d > 0 ? b.h >= take : b.l <= take);
      if (hitStop) { if (order(-d, q, d > 0 ? Math.min(b.o, stop) : Math.max(b.o, stop), b.t + sec, '停損')) cool = b.t + 5 * sec; }
      else if (hitTake) order(-d, q, d > 0 ? Math.max(b.o, take) : Math.min(b.o, take), b.t + sec, '停利');
    }
    last = b.c;
    if (b.t >= cool) {
      const lo = Math.max(0, i - WIN + 1), win = bars.slice(lo, i + 1), sig = Core.signal(win, win.length - 1, s, null);
      let qty = a.pos[id] ? a.pos[id].qty : 0;
      if (sig === 'buy') {
        if (qty < 0 && order(1, -qty, b.c, b.t + sec, '回補')) qty = 0;
        if (qty === 0) { const n = size(b.c); if (n > 0) order(1, n, b.c, b.t + sec, '買進'); }
      } else if (sig === 'sell') {
        if (qty > 0 && order(-1, qty, b.c, b.t + sec, '賣出')) qty = 0;
        if (qty === 0 && both) order(-1, size(b.c), b.c, b.t + sec, '放空');
      }
    }
    const e = equity(); if (e > peak) peak = e; const dd = peak > 0 ? (peak - e) / peak : 0; if (dd > maxDD) maxDD = dd; eq.push(e);
  }
  const closed = a.trades.filter(t => t.pnl != null), wins = closed.filter(t => t.pnl > 0);
  const gain = wins.reduce((x, t) => x + t.pnl, 0), loss = closed.filter(t => t.pnl <= 0).reduce((x, t) => x - t.pnl, 0);
  const end = eq.length ? eq[eq.length - 1] : a.cash0, r2 = x => Math.round(x * 100) / 100;
  const step = Math.max(1, Math.ceil(eq.length / 120)), curve = [];
  for (let i = 0; i < eq.length; i += step) curve.push(r2((eq[i] / a.cash0 - 1) * 100));
  if (eq.length) curve.push(r2((end / a.cash0 - 1) * 100));
  return { type: s.type, label: LABEL(s), ret: r2((end / a.cash0 - 1) * 100), maxDD: r2(maxDD * 100), trades: closed.length,
    win: closed.length ? Math.round(wins.length / closed.length * 100) : null, pf: loss > 0 ? r2(gain / loss) : null, fees: Math.round(a.fees), curve };
}

async function backtest(opt) {
  const f = opt.fetch || fetch, cfg = opt.config, tf = TF[cfg.tf] ? cfg.tf : '5m', sec = TF[tf];
  const out = { updated: opt.now || Date.now(), tf, days: DAYS, results: [] };
  for (const s of (cfg.symbols || [])) {
    if (s.market === 'fut' && !FUT[s.id]) continue;
    try {
      let bars;
      if (s.market === 'fut') {
        const H = opt.hist && opt.hist.tf === tf ? opt.hist.bars[s.id] || [] : [];
        bars = H.map(k => ({ t: k[0], o: k[1], h: k[2], l: k[3], c: k[4], v: 0 }));
        if (bars.length < WARM + 50) throw new Error('期貨的歷史 K 線是系統每天自己存下來的，目前只有 ' + bars.length + ' 根，至少要 ' + (WARM + 50) + ' 根（約 2 個交易日）才能回測');
      } else bars = s.market === 'crypto' ? await cryptoHist(f, s.id, tf, sec) : (await twBars(f, s.id, tf, sec, '60d')).bars;
      const nowSec = out.updated / 1000; bars = bars.filter(b => b.t + sec <= nowSec);
      if (bars.length < WARM + 50) throw new Error('歷史 K 線不足（只有 ' + bars.length + ' 根）');
      const cur = Object.assign({}, DEF, s), rows = [Object.assign(simulate(bars, cur, s.market, cfg, sec), { current: true })];
      for (const type of ['ma', 'kd', 'rsi', 'macd']) {
        if (type === cur.type) continue;
        const alt = Object.assign({}, DEF, { id: s.id, type, pct: cur.pct, sl: cur.sl, tp: cur.tp, odd: cur.odd, lots: cur.lots, dir: cur.dir });
        const r = simulate(bars, alt, s.market, cfg, sec); delete r.curve; rows.push(r);
      }
      const first = bars[WARM].c, lastC = bars[bars.length - 1].c;
      out.results.push({ market: s.market, id: s.id, name: s.name || '', bars: bars.length - WARM, from: bars[WARM].t, to: bars[bars.length - 1].t + sec,
        hold: Math.round((lastC / first - 1) * 10000) / 100, pct: cur.pct, lots: s.market === 'fut' ? cur.lots : null, rows });
    } catch (e) { const msg = String((e && e.message) || e); out.results.push({ market: s.market, id: s.id, error: s.market === 'tw' && /429|403/.test(msg) ? '回測失敗：Yahoo 財經拒絕 GitHub 主機的連線（' + msg + '），目前拿不到台股歷史 K 線' : (s.market === 'fut' ? '' : '回測失敗：') + msg }); }
  }
  return out;
}
module.exports = { backtest, simulate };

if (require.main === module) {
  const cfg = JSON.parse(fs.readFileSync(process.argv[3] || 'config.json', 'utf8'));
  let hist = null; try { hist = JSON.parse(fs.readFileSync(path.join(path.dirname(process.argv[2] || 'data/backtest.json'), 'hist.json'), 'utf8')); } catch (e) {}
  backtest({ config: cfg, hist }).then(r => {
    fs.writeFileSync(process.argv[2] || 'data/backtest.json', JSON.stringify(r));
    r.results.forEach(x => console.log(x.id, x.error || x.rows.map(o => o.label + ' ' + o.ret + '%').join('、')));
  }).catch(e => { console.error(e); process.exit(1); });
}
