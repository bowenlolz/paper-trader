'use strict';
/* 回測：用歷史 K 線把策略跑一遍，規則與正式引擎相同（收盤判斷訊號、K 棒高低點判斷停損停利） */
const fs = require('fs');
const Core = require('./core.js');
const path = require('path');
const { twBars, twDailyBars, getJson, TF, DEF, FUT, makeTrader, comboLabel } = require('./run.js');
const DAYS = 60, WIN = 300, WARM = 60;
/* 期貨回測資料：期交所公開的前 30 個交易日每筆成交資料（hist5.json） */
const LABEL = s => s.type === 'combo' ? comboLabel(s) : ({ ma: '均線交叉 ' + s.fast + '/' + s.slow, kd: 'KD 交叉', rsi: 'RSI 超買超賣', macd: 'MACD 交叉', donchian: '海龜通道 ' + (+s.donchEn || 20) + '/' + (+s.donchEx || 10), trend: '嚴進寬出 ' + (+s.fast || 20) + '/' + (+s.slow || 60), custom: '自訂條件', ai: '由 Claude 判斷' }[s.type]);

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

function simulate(bars, s0, m, cfg, sec, opt) {
  const s = Object.assign({}, DEF, s0), id = s.id;
  const S = { acct: {}, sym: {}, q: {}, errors: {}, events: [] }; S.acct[m] = Core.newAccount(+cfg.init[m] || 0);
  const byId = {}; byId[id] = s; const T = makeTrader(cfg, S, sec, byId), a = S.acct[m], ss = S.sym[id] = {};
  let peak = a.cash0, maxDD = 0; const eq = [];
  /* 回撤保護與正式引擎相同：從高點回落達上限就平倉、暫停，冷卻結束後以當時權益重新起算 */
  const ddLimit = +(cfg.risk && cfg.risk.maxDrawdownPct) || 0, coolSec = Math.max(1, +(cfg.risk && cfg.risk.cooldownHours) || 24) * 3600;
  let gPeak = a.cash0, halts = 0;
  for (let i = WARM; i < bars.length; i++) {
    const lo = Math.max(0, i - WIN + 1), win = bars.slice(lo, i + 1), bar = bars[i];
    if (a.halt && bar.t >= a.halt.until && !a.pos[id]) { delete a.halt; S.q[id] = Object.assign(S.q[id] || {}, { last: bar.c }); gPeak = T.equity(m); }
    T.stepBar(m, s, ss, win, win.length - 1, null, sec);
    const e = T.equity(m); if (e > peak) peak = e; const dd = peak > 0 ? (peak - e) / peak : 0; if (dd > maxDD) maxDD = dd; eq.push(e);
    if (opt && opt.noGuard) continue;
    if (e > gPeak) gPeak = e;
    a.dd = gPeak > 0 ? Math.max(0, (gPeak - e) / gPeak) : 0;
    if (!a.halt && ddLimit > 0 && gPeak > 0 && (gPeak - e) / gPeak * 100 >= ddLimit) { a.halt = { until: bar.t + sec + coolSec }; halts++; }
    if (a.halt && a.pos[id]) T.order(m, id, -Math.sign(a.pos[id].qty), Math.abs(a.pos[id].qty), bar.c, bar.t + sec, '回撤保護平倉');
  }
  const closed = a.trades.filter(t => t.pnl != null), wins = closed.filter(t => t.pnl > 0);
  const gain = wins.reduce((x, t) => x + t.pnl, 0), loss = closed.filter(t => t.pnl <= 0).reduce((x, t) => x - t.pnl, 0);
  const end = eq.length ? eq[eq.length - 1] : a.cash0, r2 = x => Math.round(x * 100) / 100;
  const step = Math.max(1, Math.ceil(eq.length / 120)), curve = [];
  for (let i = 0; i < eq.length; i += step) curve.push(r2((eq[i] / a.cash0 - 1) * 100));
  if (eq.length) curve.push(r2((end / a.cash0 - 1) * 100));
  return { type: s.type, label: LABEL(s), ret: r2((end / a.cash0 - 1) * 100), maxDD: r2(maxDD * 100), trades: closed.length,
    win: closed.length ? Math.round(wins.length / closed.length * 100) : null, pf: loss > 0 ? r2(gain / loss) : null, fees: Math.round(a.fees), halts, closedPnl: Math.round(gain - loss), curve };
}

async function backtest(opt) {
  const f = opt.fetch || fetch, cfg = opt.config, tf = TF[cfg.tf] ? cfg.tf : '5m', sec = TF[tf];
  const out = { updated: opt.now || Date.now(), tf, days: DAYS, results: [] };
  for (const s of (cfg.symbols || [])) {
    if (s.market === 'fut' && !FUT[s.id]) continue;
    try {
      let bars, symTf = TF[s.tf] ? s.tf : tf, symSec = TF[symTf], note = null;
      if (s.market === 'fut') {
        /* 期交所回補的 5 分 K 彙整成設定週期，再接上引擎每天自己存的 K 線 */
        const map = new Map(), src5 = (opt.hist5 && opt.hist5.bars && opt.hist5.bars[s.id]) || [];
        /* 回補資料之後引擎才換月的話，回補的 K 線還停在舊合約價位，要平移同樣的價差才能接上 */
        const rl = opt.state && opt.state.sym && opt.state.sym[s.id] && opt.state.sym[s.id].roll, adj = rl && src5.length && rl.t > src5[src5.length - 1][0] ? +rl.delta || 0 : 0;
        src5.forEach(k => { const t = k[0] - k[0] % symSec, x = map.get(t), o = k[1] + adj, hh = k[2] + adj, l = k[3] + adj, c = k[4] + adj;
          if (!x) map.set(t, { t, o, h: hh, l, c, v: 0 }); else { if (hh > x.h) x.h = hh; if (l < x.l) x.l = l; x.c = c; } });
        const base = Array.from(map.values()).sort((x, y) => x.t - y.t), lastT = base.length ? base[base.length - 1].t : 0;
        const H = opt.hist && opt.hist.tf === symTf ? opt.hist.bars[s.id] || [] : [];
        bars = base.concat(H.filter(k => k[0] > lastT).map(k => ({ t: k[0], o: k[1], h: k[2], l: k[3], c: k[4], v: 0 })));
        const live = (opt.state && opt.state.tf === symTf && opt.state.sym && opt.state.sym[s.id] && opt.state.sym[s.id].series) || [], lt = bars.length ? bars[bars.length - 1].t : 0, nowS = out.updated / 1000;
        bars = bars.concat(live.filter(x => x.t > lt && x.t + symSec <= nowS).map(x => ({ t: x.t, o: x.o, h: x.h, l: x.l, c: x.c, v: 0 })));
        if (bars.length < WARM + 50) throw new Error('期貨的歷史 K 線是系統每天自己存下來的，目前只有 ' + bars.length + ' 根，至少要 ' + (WARM + 50) + ' 根（約 2 個交易日）才能回測');
      } else if (s.market === 'crypto') {
        bars = await cryptoHist(f, s.id, symTf, symSec);
      } else if (symTf === '1d') {
        bars = (await twDailyBars(f, s.id, 8, out.updated)).bars;
        note = '使用證交所官方日線（近 8 個月）回測，與實盤 1d 週期一致';
      } else {
        try {
          bars = (await twBars(f, s.id, symTf, symSec, '60d')).bars;
        } catch (twErr) {
          bars = (await twDailyBars(f, s.id, 8, out.updated)).bars;
          symTf = '1d'; symSec = 86400;
          note = 'Yahoo 財經限流（' + String((twErr && twErr.message) || twErr) + '），已自動改用證交所官方日線（近 8 個月）回測';
        }
      }
      const nowSec = out.updated / 1000; bars = bars.filter(b => b.t + symSec <= nowSec);
      if (bars.length < WARM + 50) throw new Error('歷史 K 線不足（只有 ' + bars.length + ' 根）');
      const cur = Object.assign({}, DEF, s), rows = [Object.assign(simulate(bars, cur, s.market, cfg, symSec), { current: true })];
      for (const type of ['ma', 'kd', 'rsi', 'macd', 'donchian', 'trend']) {
        if (type === cur.type) continue;
        const alt = Object.assign({}, cur, { type, fast: type === 'trend' ? 20 : DEF.fast, slow: type === 'trend' ? 60 : DEF.slow, rsiN: DEF.rsiN, rsiLo: DEF.rsiLo, rsiHi: DEF.rsiHi, kdLo: DEF.kdLo, kdHi: DEF.kdHi, donchEn: 20, donchEx: 10 });
        const r = simulate(bars, alt, s.market, cfg, symSec); delete r.curve; rows.push(r);
      }
      /* 策略排行：單一指標與各種綜合組合都跑一遍。資料切成前 2/3 與後 1/3 分別驗證，
         兩段都賺錢才列為推薦，避免只挑到「剛好適合過去」的組合 */
      let rank = null, rec = null;
      if (s.on || opt.rankAll) {
        const cands = ['ma', 'kd', 'rsi', 'macd'].map(type => ({ type }));
        const inds = ['ma', 'kd', 'rsi', 'macd'];
        for (let mask = 1; mask < 16; mask++) { const use = inds.filter((_, k) => mask & (1 << k)); if (use.length < 2) continue; for (let need = Math.ceil((use.length + 1) / 2); need <= use.length; need++) cands.push({ type: 'combo', use, need }); }
        const cut = Math.floor(bars.length * 2 / 3), isBars = bars.slice(0, cut), oosBars = bars.slice(Math.max(0, cut - WARM));
        rank = cands.map(c => {
          const st = Object.assign({}, cur, { fast: cur.type === 'ma' || cur.type === 'combo' ? cur.fast : DEF.fast, slow: cur.type === 'ma' || cur.type === 'combo' ? cur.slow : DEF.slow }, c);
          const full = simulate(bars, st, s.market, cfg, symSec), a = simulate(isBars, st, s.market, cfg, symSec), z = simulate(oosBars, st, s.market, cfg, symSec);
          return { type: c.type, use: c.use || null, need: c.need || null, label: full.label, ret: full.ret, maxDD: full.maxDD, trades: full.trades, win: full.win, pf: full.pf, halts: full.halts, is: a.ret, oos: z.ret,
            score: full.maxDD > 0 ? Math.round(full.ret / full.maxDD * 100) / 100 : 0, ok: a.ret > 0 && z.ret > 0 && full.trades >= (symTf === '1d' ? 6 : 20) };
        }).sort((x, y) => (y.ok - x.ok) || (y.score - x.score));
        rec = rank[0] && rank[0].ok ? 0 : null;
      }
      /* 參數敏感度：把目前策略的每個參數往上往下調，看結果會不會大幅翻轉。差一點就由賺轉賠的參數最不可靠 */
      let sens = null, track = null;
      if (s.on || opt.rankAll) {
        sens = []; const pts = s.market === 'fut' && cur.unit === 'pts', rd = v => (pts ? Math.round(v) : Math.round(v * 100) / 100);
        const vary = (key, label, vals, unit) => { vals = [...new Set(vals)].filter(v => v > 0); if (vals.length < 2) return;
          sens.push({ key, label, unit: unit || '', cur: cur[key], rows: vals.map(v => { const o = {}; o[key] = v; const r = simulate(bars, Object.assign({}, cur, o), s.market, cfg, symSec); return { v, ret: r.ret, maxDD: r.maxDD, trades: r.trades }; }) }); };
        const u = pts ? '點' : cur.unit === 'atr' ? '倍ATR' : '%', mul = x => [0.5, 0.75, 1, 1.25, 1.5].map(k => rd(x * k));
        if (+cur.sl > 0) vary('sl', '停損', mul(+cur.sl), u); if (+cur.tp > 0) vary('tp', '停利', mul(+cur.tp), u); if (+cur.trail > 0) vary('trail', '移動停利', mul(+cur.trail), u);
        if (+cur.dayTrades > 0) vary('dayTrades', '單日進場上限', [cur.dayTrades - 1, cur.dayTrades, cur.dayTrades + 1, cur.dayTrades + 2], '次');
        if (cur.type === 'donchian') {
          vary('donchEn', '突破週期', [10, 15, 20, 25, 30], '根'); vary('donchEx', '出場通道', [5, 10, 15, 20], '根');
        }
        if (cur.type === 'ma' || cur.type === 'trend' || (cur.type === 'combo' && (cur.use || ['ma']).indexOf('ma') >= 0)) {
          vary('fast', '短均線', [cur.fast - 2, cur.fast, cur.fast + 3, cur.fast + 5].filter(v => v >= 2 && v < cur.slow), '根'); vary('slow', '長均線', [cur.slow - 5, cur.slow, cur.slow + 10, cur.slow + 20].filter(v => v > cur.fast), '根'); }
        /* 實際與回測對照：從這組設定開始實際運作那一刻起，回測應該做出的交易 vs 引擎實際做的交易 */
        const ss = opt.state && opt.state.sym && opt.state.sym[s.id], since = ss && ss.liveSince;
        if (s.on && since) {
          const sinceSec = since / 1000, idx = bars.findIndex(x => x.t + symSec > sinceSec), acct = opt.state.acct && opt.state.acct[s.market];
          const act = ((acct && acct.trades) || []).filter(t => t.id === s.id && t.t >= since && t.pnl != null);
          track = { since, actTrades: act.length, actPnl: Math.round(act.reduce((x, t) => x + t.pnl, 0)), expTrades: 0, expPnl: 0, bars: 0 };
          if (idx >= WARM && bars.length - idx >= 1) { const e = simulate(bars.slice(idx - WARM), cur, s.market, cfg, symSec); track.expTrades = e.trades; track.expPnl = e.closedPnl; track.bars = bars.length - idx; }
        }
      }
      const first = bars[WARM].c, lastC = bars[bars.length - 1].c;
      if (s.market === 'fut') {
        const lots = Math.max(1, Math.floor(+cur.lots || 1)), needM = (+(cfg.margin && cfg.margin[s.id]) || 0) * lots, cap = +cfg.init.fut || 0;
        if (needM > cap) note = '本金 NT$ ' + Math.round(cap).toLocaleString('en-US') + ' 低於 ' + lots + ' 口保證金 NT$ ' + Math.round(needM).toLocaleString('en-US') + '，無法開倉';
      }
      out.results.push({ market: s.market, id: s.id, name: s.name || '', tf: symTf, bars: bars.length - WARM, from: bars[WARM].t, to: bars[bars.length - 1].t + symSec,
        hold: Math.round((lastC / first - 1) * 10000) / 100, guard: +(cfg.risk && cfg.risk.maxDrawdownPct) || 0, pct: cur.pct, lots: s.market === 'fut' ? cur.lots : null, note, rows, rank, rec, sens, track });
    } catch (e) { const msg = String((e && e.message) || e); out.results.push({ market: s.market, id: s.id, error: s.market === 'tw' && /429|403/.test(msg) ? '回測失敗：Yahoo 財經拒絕 GitHub 主機的連線（' + msg + '），目前拿不到台股歷史 K 線' : (s.market === 'fut' ? '' : '回測失敗：') + msg }); }
  }
  return out;
}
module.exports = { backtest, simulate };

if (require.main === module) {
  const cfg = JSON.parse(fs.readFileSync(process.argv[3] || 'config.json', 'utf8'));
  let hist = null; try { hist = JSON.parse(fs.readFileSync(path.join(path.dirname(process.argv[2] || 'data/backtest.json'), 'hist.json'), 'utf8')); } catch (e) {}
  let hist5 = null; try { hist5 = JSON.parse(fs.readFileSync(path.join(path.dirname(process.argv[2] || 'data/backtest.json'), 'hist5.json'), 'utf8')); } catch (e) {}
  let state = null; try { state = JSON.parse(fs.readFileSync(path.join(path.dirname(process.argv[2] || 'data/backtest.json'), 'state.json'), 'utf8')); } catch (e) {}
  backtest({ config: cfg, hist, hist5, state }).then(r => {
    fs.writeFileSync(process.argv[2] || 'data/backtest.json', JSON.stringify(r));
    r.results.forEach(x => console.log(x.id, x.error || x.rows.map(o => o.label + ' ' + o.ret + '%').join('、')));
  }).catch(e => { console.error(e); process.exit(1); });
}
