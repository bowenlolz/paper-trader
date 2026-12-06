'use strict';
/* 回測：用歷史 K 線把策略跑一遍，規則與正式引擎相同（收盤判斷訊號、K 棒高低點判斷停損停利） */
const fs = require('fs');
const Core = require('./core.js');
const path = require('path');
const { twBars, getJson, TF, DEF, FUT, makeTrader } = require('./run.js');
const DAYS = 60, WIN = 300, WARM = 60;
/* 期貨回測資料：期交所公開的前 30 個交易日每筆成交資料（hist5.json） */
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
  const s = Object.assign({}, DEF, s0), id = s.id;
  const S = { acct: {}, sym: {}, q: {}, errors: {}, events: [] }; S.acct[m] = Core.newAccount(+cfg.init[m] || 0);
  const byId = {}; byId[id] = s; const T = makeTrader(cfg, S, sec, byId), a = S.acct[m], ss = S.sym[id] = {};
  let peak = a.cash0, maxDD = 0; const eq = [];
  for (let i = WARM; i < bars.length; i++) {
    const lo = Math.max(0, i - WIN + 1), win = bars.slice(lo, i + 1);
    T.stepBar(m, s, ss, win, win.length - 1, null);
    const e = T.equity(m); if (e > peak) peak = e; const dd = peak > 0 ? (peak - e) / peak : 0; if (dd > maxDD) maxDD = dd; eq.push(e);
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
        /* 期交所回補的 5 分 K 彙整成設定週期，再接上引擎每天自己存的 K 線 */
        const map = new Map();
        ((opt.hist5 && opt.hist5.bars && opt.hist5.bars[s.id]) || []).forEach(k => { const t = k[0] - k[0] % sec, x = map.get(t);
          if (!x) map.set(t, { t, o: k[1], h: k[2], l: k[3], c: k[4], v: 0 }); else { if (k[2] > x.h) x.h = k[2]; if (k[3] < x.l) x.l = k[3]; x.c = k[4]; } });
        const base = Array.from(map.values()).sort((x, y) => x.t - y.t), lastT = base.length ? base[base.length - 1].t : 0;
        const H = opt.hist && opt.hist.tf === tf ? opt.hist.bars[s.id] || [] : [];
        bars = base.concat(H.filter(k => k[0] > lastT).map(k => ({ t: k[0], o: k[1], h: k[2], l: k[3], c: k[4], v: 0 })));
        if (bars.length < WARM + 50) throw new Error('期貨的歷史 K 線是系統每天自己存下來的，目前只有 ' + bars.length + ' 根，至少要 ' + (WARM + 50) + ' 根（約 2 個交易日）才能回測');
      } else bars = s.market === 'crypto' ? await cryptoHist(f, s.id, tf, sec) : (await twBars(f, s.id, tf, sec, '60d')).bars;
      const nowSec = out.updated / 1000; bars = bars.filter(b => b.t + sec <= nowSec);
      if (bars.length < WARM + 50) throw new Error('歷史 K 線不足（只有 ' + bars.length + ' 根）');
      const cur = Object.assign({}, DEF, s), rows = [Object.assign(simulate(bars, cur, s.market, cfg, sec), { current: true })];
      for (const type of ['ma', 'kd', 'rsi', 'macd']) {
        if (type === cur.type) continue;
        const alt = Object.assign({}, cur, { type, fast: DEF.fast, slow: DEF.slow, rsiN: DEF.rsiN, rsiLo: DEF.rsiLo, rsiHi: DEF.rsiHi, kdLo: DEF.kdLo, kdHi: DEF.kdHi });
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
  let hist5 = null; try { hist5 = JSON.parse(fs.readFileSync(path.join(path.dirname(process.argv[2] || 'data/backtest.json'), 'hist5.json'), 'utf8')); } catch (e) {}
  backtest({ config: cfg, hist, hist5 }).then(r => {
    fs.writeFileSync(process.argv[2] || 'data/backtest.json', JSON.stringify(r));
    r.results.forEach(x => console.log(x.id, x.error || x.rows.map(o => o.label + ' ' + o.ret + '%').join('、')));
  }).catch(e => { console.error(e); process.exit(1); });
}
