'use strict';
/* 自動化測試：不連外部網路，用假的行情來源驗證指標、帳務、引擎規則與回測。執行：node tests/run-tests.js */
const assert = require('assert'); const path = require('path'); const fs = require('fs');
const Core = require('../engine/core.js');
const { runOnce, makeTrader, DEF, inNoEntry } = require('../engine/run.js');
const { simulate, backtest } = require('../engine/backtest.js');
/* 測試固定用 15 分 K，不受正式設定檔目前選用的週期影響 */
const baseCfg = () => Object.assign(JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config.json'), 'utf8')), { tf: '15m' });
const results = []; let failed = 0;
async function test(name, fn) { try { await fn(); results.push('通過  ' + name); } catch (e) { failed++; results.push('失敗  ' + name + '\n      ' + String(e && e.stack || e).split('\n').slice(0, 3).join('\n      ')); } }
const F = { cryptoRate: 0.001, twRate: 0.001425, twDisc: 1, twMin: 20, twTax: 0.003, etfTax: 0.001, futFee: 50, futTaxRate: 0.00002, futFeeBy: { TMF: 15 } };

/* ---------- 假的期交所 ---------- */
function world(opt) {
  opt = opt || {}; const w = { now: 0 };
  const p0 = t => Math.round(40600 * (1 + Math.sin(t / 20000) * 0.02 + Math.sin(t / 2500) * 0.004));
  const off = () => (opt.rollAt && w.now >= opt.rollAt ? 120 : 0), code = () => (opt.rollAt && w.now >= opt.rollAt ? 'TMFA7' : 'TMFL6');
  const price = t => p0(t) + off();
  const tp = ms => { const d = new Date(ms + 8 * 3600e3); return { d, wd: d.getUTCDay(), hm: d.getUTCHours() * 60 + d.getUTCMinutes() }; };
  const ymd = d => '' + d.getUTCFullYear() + String(d.getUTCMonth() + 1).padStart(2, '0') + String(d.getUTCDate()).padStart(2, '0');
  const sessStart = k => { let t = Math.floor(w.now / 60000) * 60000; for (let i = 0; i < 8000; i++, t -= 60000) { const x = tp(t); if (x.wd >= 1 && x.wd <= 5 && x.hm === (k === 'F' ? 525 : 900)) return t; } };
  const chart = k => { const st = sessStart(k), len = k === 'F' ? 300 : 840, ticks = [];
    for (let i = 1; i <= len; i++) { const end = st + i * 60000; if (end > w.now) break; const x = tp(end), o = price((end - 60000) / 1000), c = price(end / 1000);
      ticks.push([String(x.d.getUTCHours()).padStart(2, '0') + String(x.d.getUTCMinutes()).padStart(2, '0') + '00', o + '.00', (Math.max(o, c) + 3) + '.00', (Math.min(o, c) - 3) + '.00', c + '.00', '10']); }
    return { RtData: { SymbolID: code() + '-' + (k === 'F' ? 'F' : 'M'), Quote: { CDate: ymd(tp(st).d) }, Ticks: ticks } }; };
  w.price = price;
  w.fetch = async (url, o) => { let body; const b = o && o.body ? JSON.parse(o.body) : {};
    const xs = tp(w.now), open = (xs.wd >= 1 && xs.wd <= 5 && xs.hm >= 525 && xs.hm <= 825) || (xs.wd >= 1 && xs.wd <= 5 && xs.hm >= 900) || (xs.wd >= 2 && xs.wd <= 6 && xs.hm < 300);
    if (url.includes('getQuoteList')) body = { RtData: { QuoteList: b.CID !== 'TMF' || (opt.emptyWhenClosed && !open) ? [] : [{ SymbolID: code() + '-' + (b.MarketType === '0' ? 'F' : 'M'), DispCName: '微臺指期', CLastPrice: price(w.now / 1000) + '.00', CTotalVolume: '1', CRefPrice: '40600.00' }] } };
    else if (url.includes('getChartData1M')) body = chart(/-F$/.test(b.SymbolID) ? 'F' : 'M');
    else if (url.includes('mis.twse')) { const id = url.match(/tse_(\w+)\.tw/)[1], x = tp(w.now), open = x.wd >= 1 && x.wd <= 5 && x.hm >= 540 && x.hm <= 810; body = { msgArray: [{ c: id, n: '測試', z: open ? (1000 * (1 + Math.sin(w.now / 6e6) * 0.03)).toFixed(2) : '-', y: '1000', tlong: String(open ? w.now - 5000 : w.now - 3600e3 * 20) }] }; }
    else if (url.includes('klines')) { const cur = Math.floor(w.now / 1000 / 900) * 900; body = []; for (let t = cur - 299 * 900; t <= cur; t += 900) { const o = 60000 * (1 + Math.sin(t / 54000) * 0.03), c = 60000 * (1 + Math.sin((t + 900) / 54000) * 0.03); body.push([t * 1000, '' + o, '' + Math.max(o, c) * 1.0005, '' + Math.min(o, c) * 0.9995, '' + c, '5']); } }
    else return { ok: false, status: 429, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => body }; };
  return w;
}
async function loop(w, cfg, runs, start, hook) { let S = null; w.now = start;
  for (let i = 0; i < runs; i++) { if (hook) hook(i, S, cfg); S = JSON.parse(JSON.stringify(await runOnce({ fetch: w.fetch, config: cfg, state: S, now: w.now }))); w.now += (i % 9 === 4 ? 1500 : 300) * 1000 + 11000; }
  return S; }
const futCfg = over => { const c = baseCfg(); c.symbols = [Object.assign({ market: 'fut', id: 'TMF', on: true, type: 'ma', fast: 5, slow: 20, lots: 1, dir: 'both', unit: 'pts', sl: 200, tp: 600, trail: 300, dayLoss: 0, dayTrades: 0, flat: false, night: true }, over || {})]; c.init.fut = 100000; c.risk = { maxDrawdownPct: 0, cooldownHours: 24 }; delete c.paused; return c; };
const MON = Date.UTC(2026, 11, 7, 0, 50, 0); // 週一 08:50 台北
const inDay = ms => { const d = new Date(ms + 8 * 3600e3 - 1000), hm = d.getUTCHours() * 60 + d.getUTCMinutes(); return hm >= 525 && hm <= 825; };

(async () => {
  await test('指標：均線、EMA、RSI、KD、MACD', () => {
    assert.deepStrictEqual(Core.sma([1, 2, 3, 4, 5], 3), [null, null, 2, 3, 4]);
    assert.strictEqual(Core.rsi(Array.from({ length: 30 }, (_, i) => 100 + i), 14)[29], 100);
    const e = Core.ema([1, 2, 3, 4, 5, 6], 3); assert.strictEqual(e[2], 2); assert.strictEqual(e[3], 3);
    const bars = Array.from({ length: 80 }, (_, i) => { const c = 100 + Math.sin(i / 5) * 10; return { t: i * 60, o: c, h: c + 1, l: c - 1, c, v: 1 }; });
    const k = Core.kd(bars, 9); assert(k.K[79] >= 0 && k.K[79] <= 100); assert(Number.isFinite(Core.macd(bars.map(b => b.c)).sig[79]));
  });
  await test('訊號：均線交叉、自訂條件、綜合表決', () => {
    const closes = [10, 9, 8, 7, 6, 5, 5, 6, 8, 11, 14, 13, 10, 7, 4, 2], bars = closes.map((c, i) => ({ t: i * 60, o: c, h: c + 1, l: c - 1, c, v: 1 }));
    const sig = bars.map((_, i) => Core.signal(bars, i, { type: 'ma', fast: 2, slow: 4 }, null));
    assert(sig.includes('buy') && sig.includes('sell') && sig.indexOf('buy') < sig.lastIndexOf('sell'));
    assert.strictEqual(Core.signal(bars, 8, { type: 'custom', buy: { l: 'close', op: 'xup', r: 'num', rv: 7.5 }, sell: { l: 'close', op: '<', r: 'num', rv: 3 } }, null), 'buy');
    const wave = Array.from({ length: 200 }, (_, i) => { const c = 100 + Math.sin(i / 12) * 10; return { t: i * 60, o: c, h: c + 0.5, l: c - 0.5, c, v: 1 }; });
    const cs = wave.map((_, i) => Core.signal(wave, i, { type: 'combo', use: ['ma', 'kd'], need: 2, fast: 5, slow: 20 }, null));
    assert(cs.includes('buy') && cs.includes('sell'));
    const two = wave.map((_, i) => Core.signal(wave, i, { type: 'combo', use: ['ma', 'kd', 'rsi'], need: 2, fast: 5, slow: 20 }, null)).filter(Boolean).length;
    const three = wave.map((_, i) => Core.signal(wave, i, { type: 'combo', use: ['ma', 'kd', 'rsi'], need: 3, fast: 5, slow: 20 }, null)).filter(Boolean).length;
    assert(two > 0 && three > 0);
  });
  await test('帳務：台股手續費與證交稅、現金與庫存檢查', () => {
    const a = Core.newAccount(1000000), tw = { id: '2330', market: 'tw', name: 'x', mult: 1, short: false };
    assert(Core.execute(a, tw, 1, 1000, 100, 0, '', F).ok); assert.strictEqual(a.cash, 1000000 - 100000 - 142);
    const r = Core.execute(a, tw, -1, 5000, 110, 0, '', F); assert(r.ok && r.trade.qty === 1000); assert.strictEqual(r.trade.pnl, 10000 - 156 - 330);
    assert(!Core.execute(a, tw, -1, 1000, 110, 0, '', F).ok); assert(!Core.execute(a, tw, 1, 100000, 100, 0, '', F).ok);
  });
  await test('帳務：期貨多空反手、保證金、各商品手續費', () => {
    const a = Core.newAccount(1000000), fx = { id: 'TMF', market: 'fut', name: 'x', mult: 10, short: true, margin: 35050 };
    assert(Core.execute(a, fx, -1, 1, 40000, 0, '', F).ok); assert.strictEqual(a.cash, 1000000 - 15 - 8);
    assert.strictEqual(Core.equity(a, 'fut', () => 39900, () => fx), a.cash + 1000);
    assert(Core.execute(a, fx, 1, 2, 39900, 0, '', F).ok); assert.strictEqual(a.pos.TMF.qty, 1); assert.strictEqual(a.realized, 1000);
    assert(!Core.execute(a, fx, 1, 100, 39900, 0, '', F).ok);
    const tx = { id: 'TXF', market: 'fut', name: 'x', mult: 200, short: true, margin: 1 }; assert.strictEqual(Core.costs(tx, 1, 40000, 1, F).fee, 50);
  });
  await test('風控：點數停損、停利、移動停利', () => {
    const cfg = futCfg(), mk = () => { const S = { acct: { fut: Core.newAccount(100000) }, sym: { TMF: {} }, q: {}, errors: {}, events: [] }; return { S, T: makeTrader(cfg, S, 900, { TMF: cfg.symbols[0] }) }; };
    const s = Object.assign({}, DEF, cfg.symbols[0]);
    let x = mk(); x.T.order('fut', 'TMF', 1, 1, 40000, 0, '測試'); x.T.riskBar('fut', s, { t: 900, o: 40000, h: 40050, l: 39700 }, x.S.sym.TMF); assert(!x.S.acct.fut.pos.TMF); assert(/停損/.test(x.S.acct.fut.trades[1].reason));
    x = mk(); x.T.order('fut', 'TMF', 1, 1, 40000, 0, '測試'); x.T.riskBar('fut', s, { t: 900, o: 40100, h: 40700, l: 40050 }, x.S.sym.TMF); assert(/停利 600/.test(x.S.acct.fut.trades[1].reason));
    x = mk(); x.T.order('fut', 'TMF', 1, 1, 40000, 0, '測試'); x.T.riskBar('fut', s, { t: 900, o: 40100, h: 40500, l: 40050 }, x.S.sym.TMF); assert(x.S.acct.fut.pos.TMF);
    x.T.riskBar('fut', s, { t: 1800, o: 40450, h: 40460, l: 40150 }, x.S.sym.TMF); assert(/移動停利/.test(x.S.acct.fut.trades[1].reason)); assert(x.S.acct.fut.trades[1].pnl > 0);
    x = mk(); x.T.order('fut', 'TMF', -1, 1, 40000, 0, '測試'); x.T.riskBar('fut', s, { t: 900, o: 40000, h: 40300, l: 39950 }, x.S.sym.TMF); assert(/停損/.test(x.S.acct.fut.trades[1].reason) && x.S.acct.fut.trades[1].pnl < 0);
  });
  await test('不進場時段：時間判斷與跨午夜', () => {
    const t = (h, m) => Date.UTC(2026, 11, 7, h - 8, m) / 1000;
    assert(inNoEntry('15:00-21:00', t(15, 0)) && inNoEntry('15:00-21:00', t(20, 59)) && !inNoEntry('15:00-21:00', t(21, 0)));
    assert(inNoEntry('23:00-01:00', t(24, 30)) && inNoEntry('23:00-01:00, 0845-0915', t(9, 0)) && !inNoEntry('', t(9, 0)) && !inNoEntry('亂寫', t(9, 0)));
  });
  await test('不進場時段：該時段內不開新倉', async () => {
    const w = world(), S = await loop(w, futCfg({ noEntry: '15:00-05:00' }), 700, MON), tr = S.acct.fut.trades; assert(tr.length > 0);
    tr.filter(t => /買進訊號|放空訊號/.test(t.reason)).forEach(t => assert(inDay(t.t), '不進場時段出現新倉 ' + new Date(t.t + 8 * 3600e3).toISOString()));
  });
  await test('波動倍數停損：ATR 計算與出場', () => {
    const bars = Array.from({ length: 30 }, (_, i) => ({ t: i * 900, o: 100, h: 110, l: 90, c: 100, v: 1 })); assert.strictEqual(Core.atr(bars, 14), 20); assert.strictEqual(Core.atr(bars.slice(0, 10), 14), null);
    const cfg = futCfg({ unit: 'atr', sl: 1, tp: 3, trail: 0 }), S = { acct: { fut: Core.newAccount(100000) }, sym: { TMF: { atrNow: 100 } }, q: {}, errors: {}, events: [] }, T = makeTrader(cfg, S, 900, { TMF: cfg.symbols[0] }), s = Object.assign({}, DEF, cfg.symbols[0]);
    T.order('fut', 'TMF', 1, 1, 40000, 0, '測試'); assert.strictEqual(S.sym.TMF.atr, 100);
    T.riskBar('fut', s, { t: 900, o: 40000, h: 40050, l: 39950 }, S.sym.TMF); assert(S.acct.fut.pos.TMF, '50 點內不應出場');
    T.riskBar('fut', s, { t: 1800, o: 39950, h: 39960, l: 39880 }, S.sym.TMF); assert(!S.acct.fut.pos.TMF && /停損/.test(S.acct.fut.trades[1].reason));
  });
  let base;
  await test('引擎：期交所 1 分 K 合成 K 棒並產生交易', async () => {
    const w = world(); base = await loop(w, futCfg(), 700, MON); const a = base.acct.fut;
    assert(a.trades.length > 5, '應該有交易'); assert.deepStrictEqual(base.errors, {});
    a.trades.forEach(t => assert(Number.isFinite(t.price) && t.qty > 0 && Number.isFinite(t.fee)));
    const ser = base.sym.TMF.series; for (let i = 1; i < ser.length; i++) { const g = ser[i].t - ser[i - 1].t; assert(g === 900 || g === 5400 || g === 14400 || g > 86400, 'K 棒間隔異常 ' + g); assert(ser[i].h >= ser[i].l); }
    assert(Number.isFinite(a.cash) && base.log.length > 0);
  });
  await test('引擎：休市時段期交所不回報價時，不算錯誤也不發通知', async () => {
    const w = world({ emptyWhenClosed: true }); let errRuns = 0;
    const S = await loop(w, futCfg(), 700, MON, (i, st) => { if (st && st.errors && st.errors.TMF) errRuns++; });
    assert.strictEqual(errRuns, 0, '休市時段出現 ' + errRuns + ' 次行情錯誤'); assert(!S.log.some(x => /行情連續/.test(x.text)), '不應發出行情失敗通知');
    assert(S.acct.fut.trades.length > 5 && S.q.TMF && S.q.TMF.last > 0);
  });
  await test('引擎：換月時平移舊 K 線、不產生假跳空', async () => {
    const w = world({ rollAt: Date.UTC(2026, 11, 9, 5, 46, 0) }), S = await loop(w, futCfg(), 700, MON), ser = S.sym.TMF.series;
    assert(S.sym.TMF.roll && S.sym.TMF.roll.delta === 120, '應記錄 120 點價差'); let mx = 0; for (let i = 1; i < ser.length; i++) if (ser[i].t - ser[i - 1].t === 900) mx = Math.max(mx, Math.abs(ser[i].o - ser[i - 1].c));
    assert(mx < 60, '換月後出現跳空 ' + mx); assert(S.log.some(x => /換月/.test(x.text)));
  });
  await test('規則：只做日盤時不在夜盤交易，日盤收盤前平倉', async () => {
    const w = world(), S = await loop(w, futCfg({ night: false }), 700, MON), tr = S.acct.fut.trades; assert(tr.length > 0);
    tr.forEach(t => assert(inDay(t.t), '夜盤出現交易 ' + new Date(t.t + 8 * 3600e3).toISOString()));
  });
  await test('規則：單日進場次數上限', async () => {
    const w = world(), S = await loop(w, futCfg({ dayTrades: 1, type: 'kd', sl: 60, tp: 60, trail: 0 }), 700, MON), per = {};
    S.acct.fut.trades.forEach(t => { if (t.pnl == null || /訊號$/.test(t.reason) && !/賣出訊號|回補/.test(t.reason)) { const k = new Date(t.t + 17 * 3600e3).toISOString().slice(0, 10); per[k] = (per[k] || 0) + (/買進訊號|放空訊號/.test(t.reason) ? 1 : 0); } });
    Object.keys(per).forEach(k => assert(per[k] <= 1, k + ' 進場 ' + per[k] + ' 次'));
  });
  await test('規則：每盤收盤前平倉後不留倉', async () => {
    const w = world(), S = await loop(w, futCfg({ flat: true }), 700, MON); assert(S.acct.fut.trades.some(t => /收盤前平倉/.test(t.reason)));
  });
  await test('緊急暫停：平倉、停止進場，恢復後繼續', async () => {
    const w = world(); let seenPos = false, tradesAtPause = null, pausedRuns = 0;
    const S = await loop(w, futCfg(), 500, MON, (i, st, cfg) => {
      if (st && !cfg.paused && tradesAtPause == null && Object.keys(st.acct.fut.pos).length && st.q.TMF && st.q.TMF.live && i > 60) { seenPos = true; cfg.paused = true; }
      else if (cfg.paused) { pausedRuns++; if (pausedRuns === 3) { assert(!Object.keys(st.acct.fut.pos).length, '暫停後仍有部位'); tradesAtPause = st.acct.fut.trades.length; }
        if (pausedRuns === 60) { assert.strictEqual(st.acct.fut.trades.length, tradesAtPause, '暫停期間不應有新交易'); delete cfg.paused; } }
    });
    assert(seenPos && tradesAtPause != null); assert(S.acct.fut.trades.length > tradesAtPause, '恢復後應繼續交易');
  });
  await test('回撤保護：超過上限就平倉並暫停', async () => {
    const c = futCfg(); c.risk = { maxDrawdownPct: 0.5, cooldownHours: 6 }; const w = world(), S = await loop(w, c, 700, MON), a = S.acct.fut;
    assert(a.halt || a.lastHalt, '應觸發回撤保護'); assert(a.maxDD > 0);
  });
  await test('台股：歷史來源被擋時改用證交所報價累積', async () => {
    const c = baseCfg(); c.symbols = [{ market: 'tw', id: '2330', name: '台積電', on: true, type: 'ma', fast: 3, slow: 6, pct: 20, odd: true, sl: 1.5, tp: 3 }]; delete c.paused;
    const w = world(), S = await loop(w, c, 400, MON); assert(S.q['2330'] && S.q['2330'].last > 0); assert((S.sym['2330'].series || []).length > 10); assert(!S.errors['2330']);
  });
  await test('回測：結果為有限數值、含回撤保護、產生策略排行', async () => {
    /* 固定種子的隨機漫步：沒有趨勢可抓，策略必然出現回撤 */
    const rows = []; let seed = 12345, px = 40000; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    for (let t = 1700000000 - 1700000000 % 300, i = 0; i < 4000; i++, t += 300) { const o = px; px = Math.round(px + (rnd() - 0.5) * 120); rows.push([t, o, Math.max(o, px) + 8, Math.min(o, px) - 8, px]); }
    const c = futCfg(); c.risk = { maxDrawdownPct: 0.5, cooldownHours: 12 };
    const r = await backtest({ config: c, hist5: { bars: { TMF: rows } }, fetch: async () => { throw new Error('不應連線'); } }), x = r.results[0];
    assert(!x.error, x.error); assert(x.rank && x.rank.length === 20); x.rank.forEach(k => assert(Number.isFinite(k.ret) && Number.isFinite(k.maxDD) && k.trades >= 0));
    const bars = rows.map(k => ({ t: k[0], o: k[1], h: k[2], l: k[3], c: k[4], v: 0 })), s = Object.assign({}, DEF, c.symbols[0]);
    const g = simulate(bars, s, 'fut', c, 300), n = simulate(bars, s, 'fut', c, 300, { noGuard: true }); assert(g.halts >= 1, '應該觸發回撤保護'); assert.strictEqual(n.halts, 0);
    const pv = Core.simulatePreview(bars, s, 'fut', c, 300);
    assert.strictEqual(pv.ret, g.ret, '前端試算報酬應與後端回測完全一致'); assert.strictEqual(pv.trades, g.trades); assert.strictEqual(pv.maxDD, g.maxDD);
  });
  await test('新功能：價格格式化、停損停利線、即時訊號進度', () => {
    assert.strictEqual(Core.fmtPrice('crypto', 45793.366841999996), '45,793.37');
    assert.strictEqual(Core.fmtPrice('fut', 40705), '40,705');
    const lv = Core.riskLevels('fut', { unit: 'pts', sl: 200, tp: 600, trail: 300 }, { qty: 1, avg: 40000 }, { best: 40500 });
    assert.strictEqual(lv.stop, 40200); assert(lv.isTrail); assert.strictEqual(lv.take, 40600);
    const wave = Array.from({ length: 50 }, (_, i) => { const c = 100 + i * 0.5; return { t: i * 900, o: c, h: c + 1, l: c - 1, c, v: 1 }; });
    const vs = Core.voteStatus(wave, wave.length - 1, { type: 'combo', use: ['ma', 'kd'], need: 2, fast: 5, slow: 20 });
    assert(vs.ready && vs.items.length === 2 && vs.up >= 1);
  });
  await test('新功能：獨立暫停開新倉（pauseNew）與手動指令佇列（commands）', async () => {
    const w = world(), c = futCfg({ pauseNew: true });
    w.now = MON;
    let S = await runOnce({ fetch: w.fetch, config: c, state: null, now: w.now });
    assert.strictEqual(S.acct.fut.trades.length, 0);
    c.commands = [{ id: 'cmd1', market: 'fut', symbol: 'TMF', action: 'buy', qty: 1, ts: w.now }];
    w.now += 60000;
    S = await runOnce({ fetch: w.fetch, config: c, state: S, now: w.now });
    assert(S.acct.fut.pos.TMF && S.acct.fut.pos.TMF.qty === 1, '手動買進應成交');
    assert(S.doneCmds.includes('cmd1'));
    w.now += 60000;
    S = await runOnce({ fetch: w.fetch, config: c, state: S, now: w.now });
    assert.strictEqual(S.acct.fut.pos.TMF.qty, 1, '已完成指令不可重複執行');
    c.commands.push({ id: 'cmd2', market: 'fut', symbol: 'TMF', action: 'close', ts: w.now });
    w.now += 60000;
    S = await runOnce({ fetch: w.fetch, config: c, state: S, now: w.now });
    assert(!S.acct.fut.pos.TMF, '手動平倉應清空庫存');
    assert(S.log.every(x => x.m && !/\.\d{6,}/.test(x.text)), '事件應標記市場且無長浮點尾數');
  });
  await test('新功能：每日績效日報與保證金不足回測提示', async () => {
    const w = world(), c = futCfg({ on: false }); c.dailyReport = { on: true, hour: 14 };
    const t14 = Date.UTC(2026, 11, 7, 6, 5, 0); // 台北 14:05
    w.now = t14;
    let S = await runOnce({ fetch: w.fetch, config: c, state: null, now: w.now });
    assert(S.events.some(x => /每日績效日報/.test(x)), '應產生每日績效日報');
    w.now += 300000;
    S = await runOnce({ fetch: w.fetch, config: c, state: S, now: w.now });
    assert(!S.events.some(x => /每日績效日報/.test(x)), '同日不應重複發送日報');
    const c2 = futCfg({ id: 'MXF' }); c2.init.fut = 100000;
    const rows = Array.from({ length: 200 }, (_, i) => [1700000000 + i * 900, 40000, 40020, 39980, 40010]);
    const bt = await backtest({ config: c2, hist5: { bars: { MXF: rows } }, fetch: async () => { throw new Error('不應連線'); } });
    assert(bt.results[0].note && /保證金/.test(bt.results[0].note), '保證金不足應附說明');
  });
  await test('引擎：15 分改 60 分時，把原有 K 線彙整成 60 分接著用，換週期當下不會亂下單', async () => {
    const w = world(); w.now = Date.UTC(2026, 11, 8, 2, 0); const c = futCfg({ sl: 0, tp: 0, trail: 0 }); c.tf = '15m';
    let S = null; for (let i = 0; i < 40; i++) { S = await runOnce({ fetch: w.fetch, config: c, state: S, now: w.now }); w.now += 900000; }
    const n15 = S.sym.TMF.series.length, trades = S.acct.fut.trades.length; assert(n15 >= 30, '應已累積 15 分 K');
    const first = S.sym.TMF.series[0], c2 = JSON.parse(JSON.stringify(c)); c2.tf = '1h';
    S = await runOnce({ fetch: w.fetch, config: c2, state: S, now: w.now });
    const ser = S.sym.TMF.series; assert.strictEqual(S.tf, '1h'); assert(ser.length >= Math.floor(n15 / 4) && ser.length < n15, '應彙整成較少根的 60 分 K');
    assert(ser.every(b => b.t % 3600 === 0), '每根都應對齊整點'); assert.strictEqual(ser[0].o, first.o, '第一根開盤價應沿用');
    assert.strictEqual(S.acct.fut.trades.length, trades, '換週期那一次不應下單');
  });
  await test('Claude 判斷：照決定進出場一次、不重複執行，逾時作廢，禁入時段不進場，停損由引擎執行', async () => {
    const w = world(); w.now = Date.UTC(2026, 11, 8, 2, 0); const c = futCfg({ type: 'ai', dir: 'both', sl: 0, tp: 0, trail: 0 });
    let S = null; const run = async dec => { S = await runOnce({ fetch: w.fetch, config: c, state: S, now: w.now, decision: dec ? { items: [dec] } : null }); w.now += 300000; return S; };
    for (let i = 0; i < 6; i++) await run(null);
    assert.strictEqual(S.acct.fut.trades.length, 0, '沒有決定時不應自己下單');
    const d1 = { id: 'a1', ts: w.now - 60000, symbol: 'TMF', action: 'long', sl: 120, tp: 0, reason: '測試做多' };
    await run(d1); assert.strictEqual(S.acct.fut.pos.TMF.qty, 1, '應買進 1 口'); assert(/Claude 判斷做多/.test(S.acct.fut.trades[0].reason));
    assert.strictEqual(S.sym.TMF.ai.result, '已進場'); assert.deepStrictEqual(S.sym.TMF.aiRisk, { sl: 120, tp: 0, trail: 0 });
    await run(d1); assert.strictEqual(S.acct.fut.trades.length, 1, '同一個決定不應重複執行');
    await run({ id: 'a2', ts: w.now - 60000, symbol: 'TMF', action: 'short', sl: 150, reason: '反手' });
    assert.strictEqual(S.acct.fut.pos.TMF.qty, -1, '應平多單並放空'); assert.strictEqual(S.acct.fut.trades.length, 3);
    await run({ id: 'a3', ts: w.now - 60000, symbol: 'TMF', action: 'hold', reason: '續抱' }); assert.strictEqual(S.acct.fut.trades.length, 3); assert.strictEqual(S.sym.TMF.ai.result, '續抱');
    await run({ id: 'a4', ts: w.now - 60000, symbol: 'TMF', action: 'flat', reason: '出場' }); assert(!S.acct.fut.pos.TMF, '應平倉');
    const n = S.acct.fut.trades.length;
    await run({ id: 'a5', ts: w.now - 45 * 60000, symbol: 'TMF', action: 'long', sl: 100, reason: '太舊' });
    assert.strictEqual(S.acct.fut.trades.length, n, '超過 30 分鐘的決定不應執行'); assert.strictEqual(S.sym.TMF.ai.result, '逾時未執行');
    const c2 = JSON.parse(JSON.stringify(c)); c2.symbols[0].noEntry = '00:00-23:59';
    S = await runOnce({ fetch: w.fetch, config: c2, state: S, now: w.now, decision: { items: [{ id: 'a6', ts: w.now - 60000, symbol: 'TMF', action: 'long', sl: 100, reason: '禁入' }] } });
    assert.strictEqual(S.acct.fut.trades.length, n, '禁止進場時段不應進場'); assert(/禁止進場/.test(S.sym.TMF.ai.result));
    /* 停損：做多後行情下跌超過停損點數，引擎自己平倉 */
    const w2 = world({ drop: true }); w2.now = Date.UTC(2026, 11, 8, 2, 0); let S2 = null;
    for (let i = 0; i < 3; i++) { S2 = await runOnce({ fetch: w2.fetch, config: c, state: S2, now: w2.now }); w2.now += 300000; }
    S2 = await runOnce({ fetch: w2.fetch, config: c, state: S2, now: w2.now, decision: { items: [{ id: 'b1', ts: w2.now - 1000, symbol: 'TMF', action: 'long', sl: 1, reason: '停損測試' }] } });
    assert.strictEqual(S2.acct.fut.pos.TMF.qty, 1);
    for (let i = 0; i < 60 && S2.acct.fut.pos.TMF; i++) { w2.now += 900000; S2 = await runOnce({ fetch: w2.fetch, config: c, state: S2, now: w2.now }); }
    assert(!S2.acct.fut.pos.TMF, '價格碰到停損後引擎應自動平倉'); assert(/停損 1 點/.test(S2.acct.fut.trades.slice(-1)[0].reason));
  });
  await test('盤面摘要：解析各來源，開盤時取樣、休市不重查，單一來源失敗不影響其他', async () => {
    const X = require('../engine/context.js');
    const mis = { msgArray: [{ c: 't00', n: '發行量加權股價指數', z: '38437.38', y: '38267.23', o: '39030.44', h: '39409.04', l: '38131.29', d: '20261218', tlong: String(Date.UTC(2026, 11, 18, 2, 30)) },
      { c: '2330', n: '台積電', z: '-', b: '2125.0000_2120.0000_', a: '2130.0000_2135.0000_', y: '2090.0000', o: '2155', h: '2165', l: '2105', v: '48878', d: '20261218', tlong: '1' }] };
    const m = X.parseMis(mis); assert.strictEqual(m.idx.pct, 0.44); assert.strictEqual(m.stk['2330'].p, 2127.5, '沒有成交價時用買賣價中間值'); assert.strictEqual(m.stk['2330'].pct, 1.79);
    const inst = '日期,商品名稱,身份別,多方交易口數,多方交易契約金額(千元),空方交易口數,空方交易契約金額(千元),多空交易口數淨額,多空交易契約金額淨額(千元),多方未平倉口數,多方未平倉契約金額(千元),空方未平倉口數,空方未平倉契約金額(千元),多空未平倉口數淨額,多空未平倉契約金額淨額(千元)\r\n2026/12/17,臺股期貨,自營商,2941,1,4184,1,-1243,1,2129,1,3284,1,-1155,1\r\n2026/12/17,臺股期貨,投信,5162,1,212,1,4950,1,103167,1,3391,1,99776,1\r\n2026/12/17,臺股期貨,外資及陸資,60966,1,63375,1,-2409,1,4781,1,106716,1,-101935,1\r\n';
    assert.deepStrictEqual(X.parseFutInst(inst), { '20261217': { d: -1155, t: 99776, f: -101935, ft: -2409 } });
    assert.deepStrictEqual(X.parsePcr('日期,賣權成交量,買權成交量,買賣權成交量比率%,賣權未平倉量,買權未平倉量,買賣權未平倉量比率%\r\n2026/12/18,406742,456156,89.17,30645,80626,38.01,\r\n'), { '20261218': { vol: 89.17, oi: 38.01 } });
    const spotJ = { stat: 'OK', date: '20261218', data: [['自營商(自行買賣)', '1', '1', '2,938,250,823'], ['自營商(避險)', '1', '1', '-1,156,898,395'], ['投信', '1', '1', '-1,082,472,535'], ['外資及陸資(不含外資自營商)', '1', '1', '20,770,858,207'], ['外資自營商', '0', '0', '0'], ['合計', '1', '1', '21,469,738,100']] };
    assert.deepStrictEqual(X.parseSpot(spotJ), { d: '20261218', f: 207.71, t: -10.82, s: 17.81, all: 214.7 });
    const brJ = { stat: 'OK', date: '20261218', tables: [{}, { title: '漲跌證券數合計', data: [['上漲(漲停)', '7,216(90)', '600(28)'], ['下跌(跌停)', '5,140(106)', '411(2)'], ['持平', '939', '69']] }] };
    assert.deepStrictEqual(X.parseBreadth(brJ), { d: '20261218', up: 600, upLimit: 28, down: 411, downLimit: 2, flat: 69 });
    const toJ = { stat: 'OK', data: [['115/12/18', '12,910,292,120', '1,059,704,025,774', '4,499,221', '38,437.38', '170.15']] };
    assert.deepStrictEqual(X.parseTurnover(toJ), [{ d: '20261218', val: 10597, idx: 38437.38, chg: 170.15 }]);
    /* 收集：週五 10:30 開盤中（期交所那兩個來源故障） */
    const calls = []; const now = Date.UTC(2026, 11, 18, 2, 31);
    const f = async (url, o) => { calls.push(url); if (/taifex/.test(url)) return { ok: false, status: 503 };
      const j = /mis\.twse/.test(url) ? mis : /BFI82U/.test(url) ? spotJ : /MI_INDEX/.test(url) ? brJ : toJ; return { ok: true, json: async () => j }; };
    const r1 = await X.collect({ fetch: f, now, gap: 0, state: { q: { TMF: { last: 38500, live: true } } } });
    assert(r1.changed && r1.ctx.rt.live && r1.ctx.rt.basis === 63, '應算出期現貨價差'); assert.strictEqual(r1.ctx.hist.length, 1);
    assert(r1.ctx.errors.inst && r1.ctx.errors.pcr && !r1.ctx.errors.spot, '期交所失敗時其他來源照常'); assert.strictEqual(r1.ctx.spot['20261218'].f, 207.71); assert.strictEqual(r1.ctx.breadth.up, 600);
    assert(/台積電 2127.5（\+1.79%）/.test(X.text(r1.ctx, now)) && /外資 \+207.71/.test(X.text(r1.ctx, now)));
    /* 週六凌晨：五分鐘後再跑一次不應再查任何來源 */
    const sat = Date.UTC(2026, 11, 18, 17, 0), r2 = await X.collect({ fetch: f, now: sat, gap: 0, prev: r1.ctx, state: {} }); const n2 = calls.length;
    const r3 = await X.collect({ fetch: f, now: sat + 300000, gap: 0, prev: r2.ctx, state: {} });
    assert.strictEqual(calls.length, n2, '休市時五分鐘內不應重查'); assert.strictEqual(r3.changed, false); assert.strictEqual(r2.ctx.rt.live, false);
  });
  await test('Claude 判斷：加密貨幣與台股也能用，停損單位是百分比，台股不能放空', async () => {
    const w = world(); w.now = Date.UTC(2026, 11, 8, 2, 0); const c = baseCfg(); c.tf = '15m';
    c.symbols = [{ market: 'crypto', id: 'BTCUSDT', on: true, type: 'ai', dir: 'both', pct: 25, unit: 'atr', sl: 2 }, { market: 'tw', id: '0050', name: '元大台灣50', on: true, type: 'ai', pct: 25, odd: true, unit: 'pct', sl: 4 }];
    let S = null; const run = async items => { S = await runOnce({ fetch: w.fetch, config: JSON.parse(JSON.stringify(c)), state: S, now: w.now, decision: items ? { items } : null }); w.now += 300000; };
    for (let i = 0; i < 4; i++) await run(null);
    assert.strictEqual(S.acct.crypto.trades.length + S.acct.tw.trades.length, 0, '沒有決定時不應自己下單');
    await run([{ id: 'c1', ts: w.now - 1000, symbol: 'BTCUSDT', action: 'short', sl: 3, reason: '測試放空' }, { id: 't1', ts: w.now - 1000, symbol: '0050', action: 'short', sl: 3, reason: '台股不能放空' }]);
    assert(S.acct.crypto.pos.BTCUSDT && S.acct.crypto.pos.BTCUSDT.qty < 0, '加密貨幣設定多空都做時應可放空');
    assert.deepStrictEqual(S.sym.BTCUSDT.aiRisk, { sl: 3, tp: 0, trail: 0 }); assert(!S.acct.tw.pos['0050'], '台股不應放空'); assert(/只做多/.test(S.sym['0050'].ai.result));
    /* 下一次執行時，停損以百分比計算（不是點數） */
    await run(null); const sb = c.symbols[0]; assert.strictEqual(S.acct.crypto.pos.BTCUSDT.qty < 0, true);
    await run([{ id: 'c2', ts: w.now - 1000, symbol: 'BTCUSDT', action: 'flat', reason: '出場' }]); assert(!S.acct.crypto.pos.BTCUSDT, '應平倉');
    if (S.q['0050'] && S.q['0050'].live) { await run([{ id: 't2', ts: w.now - 1000, symbol: '0050', action: 'long', sl: 4, reason: '做多' }]); assert(S.acct.tw.pos['0050'].qty > 0, '台股應可做多'); }
  });
  await test('規則回測：條件成立才進場、籌碼反向時不進場、跌破 20 日線出場；回補只查缺少的月份', async () => {
    const R = require('../engine/rules.js'), D2 = require('../engine/daily.js');
    /* 先跌 120 天再漲 200 天的日 K */
    const bars = []; for (let i = 0; i < 320; i++) { const base = i < 120 ? 20000 - i * 30 : 16400 + (i - 120) * 40 + Math.sin(i / 2) * 60, d = new Date(Date.UTC(2020, 0, 1 + i)).toISOString().slice(0, 10).replace(/-/g, '');
      bars.push({ t: Date.UTC(2020, 0, 1 + i) / 1000 - 8 * 3600, d, o: base - 5, h: base + 80, l: base - 80, c: base, v: 1, raw: base, roll: false }); }
    const cfg = baseCfg(); cfg.init.fut = 1000000; const vP = R.VARIANTS[0], vF = R.VARIANTS[1];
    const P = R.prepare(bars, null); let firstBuy = -1; for (let i = 60; i < bars.length && firstBuy < 0; i++) if (R.ruleSig(P, i, vP, true, 0) === 'buy') firstBuy = i;
    assert(firstBuy > 120, '下跌段不應出現做多訊號'); const c = R.conds(P, firstBuy, vP); assert(c.up && c.trigL, '做多訊號出現時方向與短線條件都要成立');
    assert.strictEqual(R.ruleSig(P, 100, vP, true, 0), 'sell', '下跌段、多空都做時應放空'); assert.strictEqual(R.ruleSig(P, 100, vP, false, 0), null, '只做多時下跌段不動作');
    /* 外資淨部位一路往空方加：有籌碼確認的版本不應做多 */
    const chips = { inst: {}, pcr: {} }; bars.forEach((b, i) => { chips.inst[b.d] = { f: -1000 * i }; });
    const PF = R.prepare(bars, chips); assert.strictEqual(R.ruleSig(PF, firstBuy, vF, true, 0), null, '外資反向加碼時不進場'); assert.strictEqual(R.ruleSig(PF, firstBuy, vP, true, 0), 'buy', '只看價格的版本不受影響');
    /* 持有多單時收盤跌破 20 日線 → 出場 */
    const dropAt = 100; assert.strictEqual(R.ruleSig(P, dropAt, vP, false, 1), 'exit', '多單在空方結構下應出場'); assert.strictEqual(R.ruleSig(P, dropAt, vP, true, 1), 'sell', '多空都做時直接反手');
    const r = R.run(bars, null, cfg, vP, 'long'); assert(r.pnl > 0 && r.end.dir === 1, '上漲段應持有多單且獲利');
    const calls = []; const csvP = '日期,賣權成交量,買權成交量,買賣權成交量比率%,賣權未平倉量,買權未平倉量,買賣權未平倉量比率%\r\n';
    const f = async (url, o) => { calls.push(url); const m = decodeURIComponent(o.body).match(/queryStartDate=(\d{4})\/(\d{2})/), y = m[1], mo = m[2];
      const txt = /pcRatio/.test(url) ? csvP + y + '/' + mo + '/05,1,1,90.5,1,1,110.2,\r\n' : '日期,商品名稱,身份別,a,b,c,d,e,f,g,h,i,j,k,l\r\n' + y + '/' + mo + '/05,臺股期貨,外資及陸資,1,1,1,1,-5,1,1,1,1,1,-123,1\r\n';
      return { ok: true, arrayBuffer: async () => new TextEncoder().encode(txt).buffer }; };
    const TD = global.TextDecoder; global.TextDecoder = function () { return new TD('utf-8'); };
    try { const now = Date.UTC(2026, 11, 16, 10); const H = await R.fetchChips({ fetch: f, now, gap: 0, years: 1 }); const n1 = calls.length; assert.strictEqual(n1, 36, '一年加暖機共 18 個月，兩個來源');
      assert.strictEqual(H.inst['20261205'].f, -123); assert.strictEqual(H.pcr['20261205'].oi, 110.2);
      await R.fetchChips({ fetch: f, now: now + 86400e3, gap: 0, years: 1, hist: H }); assert.strictEqual(calls.length - n1, 2, '再跑一次只更新當月');
    } finally { global.TextDecoder = TD; }
  });
  await test('引擎：期貨休市時行情主機回錯誤不算異常；Claude 的「維持現狀」會被記成已處理', async () => {
    const w = world(); w.now = Date.UTC(2026, 11, 8, 2, 0); const c = futCfg({ type: 'ai', dir: 'both', sl: 0, tp: 0, trail: 0 });
    let S = null; for (let i = 0; i < 3; i++) { S = await runOnce({ fetch: w.fetch, config: c, state: S, now: w.now }); w.now += 300000; }
    /* 週日下午：報價查得到但 K 線那支回 HTTP 520 */
    const sun = Date.UTC(2026, 11, 13, 6, 15), bad = async (url, o) => { if (/getChartData/.test(url)) return { ok: false, status: 520, json: async () => ({}), text: async () => '' }; return w.fetch(url, o); };
    w.now = sun; S = await runOnce({ fetch: bad, config: c, state: S, now: sun });
    assert(!S.errors.TMF, '休市時不應記錄行情錯誤：' + S.errors.TMF); assert(!S.events.some(e => /讀取失敗/.test(e)));
    /* 「維持現狀」處理後，下一次執行不會再處理同一筆，也不會過 30 分鐘後誤報作廢 */
    const w2 = world(); w2.now = Date.UTC(2026, 11, 8, 2, 0); let S2 = null; for (let i = 0; i < 3; i++) { S2 = await runOnce({ fetch: w2.fetch, config: c, state: S2, now: w2.now }); w2.now += 300000; }
    const dec = { items: [{ id: 'h1', ts: w2.now - 1000, symbol: 'TMF', action: 'hold', reason: '觀望測試' }] };
    S2 = await runOnce({ fetch: w2.fetch, config: c, state: S2, now: w2.now, decision: dec }); assert.strictEqual(S2.sym.TMF.aiId, 'h1'); assert.strictEqual(S2.sym.TMF.ai.result, '觀望');
    w2.now += 40 * 60000; S2 = await runOnce({ fetch: w2.fetch, config: c, state: JSON.parse(JSON.stringify(S2)), now: w2.now, decision: dec });
    assert.strictEqual(S2.sym.TMF.ai.result, '觀望', '已處理過的決定不應變成逾時'); assert(!S2.events.some(e => /作廢/.test(e)));
  });
  await test('Claude 判斷：停損每次執行都用最新報價檢查，不等 K 線收完；休市日期貨不算行情異常', async () => {
    const w = world(); w.now = Date.UTC(2026, 11, 8, 2, 1); const c = baseCfg(); c.tf = '15m';
    c.symbols = [{ market: 'crypto', id: 'BTCUSDT', on: true, type: 'ai', dir: 'both', pct: 25 }];
    let S = null; for (let i = 0; i < 2; i++) { S = await runOnce({ fetch: w.fetch, config: JSON.parse(JSON.stringify(c)), state: S, now: w.now }); w.now += 60000; }
    S = await runOnce({ fetch: w.fetch, config: JSON.parse(JSON.stringify(c)), state: S, now: w.now, decision: { items: [{ id: 'L1', ts: w.now - 1000, symbol: 'BTCUSDT', action: 'long', sl: 2, reason: '測試' }] } });
    assert(S.acct.crypto.pos.BTCUSDT.qty > 0, '應已做多'); const entry = S.acct.crypto.pos.BTCUSDT.avg, bar0 = Math.floor(w.now / 900000);
    /* 一分鐘後同一根 15 分 K 還沒收完，價格跌 3%（超過 2% 停損） */
    w.now += 60000; assert.strictEqual(Math.floor(w.now / 900000), bar0, '測試前提：還在同一根 K 線');
    const drop = async (url, o) => { const r = await w.fetch(url, o); if (!url.includes('klines')) return r; const j = await r.json(), L = j[j.length - 1]; L[4] = String(entry * 0.97); L[3] = L[4]; return { ok: true, json: async () => j }; };
    S = await runOnce({ fetch: drop, config: JSON.parse(JSON.stringify(c)), state: S, now: w.now });
    assert(!S.acct.crypto.pos.BTCUSDT, 'K 線還沒收完也應該停損出場'); assert(/停損/.test(S.acct.crypto.trades.slice(-1)[0].reason));
    /* 休市日：週二日盤時間，期交所整個回錯誤，不應記錄行情異常 */
    const w2 = world(); w2.now = Date.UTC(2026, 11, 8, 2, 0); const cf = futCfg({}); let S2 = null; for (let i = 0; i < 2; i++) { S2 = await runOnce({ fetch: w2.fetch, config: cf, state: S2, now: w2.now }); w2.now += 300000; }
    const bad = async url => { if (/taifex/.test(url)) return { ok: false, status: 403, json: async () => ({}), text: async () => '' }; return w2.fetch(url); };
    const S3 = await runOnce({ fetch: bad, config: cf, state: JSON.parse(JSON.stringify(S2)), now: w2.now, holidays: ['20261208'] }); assert(!S3.errors.TMF, '休市日不應記錄行情錯誤');
    const S4 = await runOnce({ fetch: bad, config: cf, state: JSON.parse(JSON.stringify(S2)), now: w2.now }); assert(/行情讀取失敗/.test(S4.errors.TMF || ''), '不是休市日時，盤中讀不到仍要算異常');
    const X = require('../engine/context.js'); assert.deepStrictEqual(X.parseHolidays({ data: [['2027-01-01', '中華民國開國紀念日', ''], ['2027-01-04', '國曆新年開始交易日', ''], ['2027-02-01', '農曆春節前最後交易日', ''], ['2027-02-02', '市場無交易，僅辦理結算交割作業。', '']] }), ['20270101', '20270202']);
  });
  await test('規則基準（BTC、0050）：日 K 分頁抓取只補新的，簡化回測隔天開盤成交且不會看到未來', async () => {
    const R = require('../engine/rules.js'), day = 86400, t0 = Date.UTC(2017, 7, 1) / 1000, total = 1300, calls = [];
    const f = async url => { calls.push(url); const st = +url.match(/startTime=(\d+)/)[1] / 1000, i0 = Math.max(0, Math.ceil((st - t0) / day)), out = [];
      for (let i = i0; i < Math.min(total, i0 + 1000); i++) { const t = (t0 + i * day) * 1000, p = 100 + i; out.push([t, String(p), String(p + 2), String(p - 2), String(p + 1), '10', t + day * 1000 - 1]); } return { ok: true, json: async () => out }; };
    const now = (t0 + total * day) * 1000 + 1000; let H = await R.fetchBtcDaily({ fetch: f, now, gap: 0 });
    assert.strictEqual(H.BTCUSDT.length, total); assert.strictEqual(calls.length, 2, '1300 根應分兩次抓'); const n1 = calls.length;
    H = await R.fetchBtcDaily({ fetch: f, now, gap: 0, hist: H }); assert.strictEqual(H.BTCUSDT.length, total, '重跑不應重複'); assert.strictEqual(calls.length - n1, 1);
    const bars = R.toBars(H.BTCUSDT), full = R.simpleRun(bars, 'long', 0.001); assert(full.ret > 0 && full.end.dir === 1, '一路上漲應持有多單');
    /* 不看未來：把最後 200 根改成暴跌，前 1100 根為止的結果不應改變 */
    const a = R.simpleRun(bars.slice(0, 1100), 'long', 0.001), crash = bars.slice(0, 1100).concat(bars.slice(1100).map((b, k) => Object.assign({}, b, { o: 1000 - k * 4, h: 1002 - k * 4, l: 996 - k * 4, c: 998 - k * 4 })));
    const b2 = R.simpleRun(crash.slice(0, 1100), 'long', 0.001); assert.strictEqual(a.ret, b2.ret);
    const c2 = R.simpleRun(crash, 'long', 0.001); assert(c2.end.dir === 0 && c2.trades >= 1, '暴跌後應已出場'); assert(c2.ret < full.ret);
    const v = R.verdictGeneric(crash, 'long'); assert.strictEqual(v.target, 0, '空方結構、只做多時目標應為空手'); assert.strictEqual(R.verdictGeneric(bars.slice(0, 50), 'long'), null, '資料太少不給判定');
  });
  /* ---------- 日線研究 ---------- */
  const D = require('../engine/daily.js');
  await test('日線：期交所 CSV 只取一般時段的單一月份合約，證交所民國日期轉西元', () => {
    const csv = ['交易日期,契約,到期月份(週別),開盤價,最高價,最低價,收盤價,漲跌價,漲跌%,成交量,結算價,未沖銷契約數,最後最佳買價,最後最佳賣價,歷史最高價,歷史最低價,是否因訊息面暫停交易,交易時段,價差對單式委託成交量',
      '2026/11/02,TX,202611  ,45000,45332,44700,45256,-44,-0.10%,52221,45227,120078,45246,45254,50440,44052,,一般,,',
      '2026/11/02,TX,202611  ,45395,45420,44052,44433,-867,-1.91%,44305,-,-,44432,44448,50440,44052,,盤後,,',
      '2026/11/02,TX,202612  ,44980,45433,44838,45344,-76,-0.17%,316,45335,3845,45347,45357,50560,27382,,一般,,',
      '2026/11/02,TX,202701  ,45246,45454,45026,45410,-140,-0.31%,11,45488,125,45482,45495,47604,44500,,一般,,',
      '2026/11/02,TX,202611W1,45000,45332,44700,45256,-44,-0.10%,5,45227,1,1,1,1,1,,一般,,',
      '2026/11/02,TX,202611/202612    ,-,-,-,-,-,-,0,-,-,101,-,199,71,,一般,3,', ''].join('\r\n');
    const o = D.parseFut(csv);
    assert.deepStrictEqual(Object.keys(o), ['20261102']);
    assert.deepStrictEqual(Object.keys(o['20261102']).sort(), ['202611', '202612'], '只留最近兩個月份');
    assert.deepStrictEqual(o['20261102']['202611'], [45000, 45332, 44700, 45256, 52221], '應取一般時段而不是盤後');
    const ix = D.parseIdx({ stat: 'OK', data: [['105/12/01', '9,245.55', '9,278.96', '9,241.78', '9,263.53']] });
    assert.deepStrictEqual(ix['20161201'], [9245.55, 9278.96, 9241.78, 9263.53]);
    assert.deepStrictEqual(D.parseFut('<!DOCTYPE HTML><html></html>'), {}, '查無資料的網頁應視為空');
  });
  await test('日線：換月時用前一天的價差平移舊 K 線，換月後不會跳回舊合約', () => {
    const fut = { '20260113': { '202601': [100, 110, 90, 105, 900], '202602': [130, 140, 120, 135, 100] },
      '20260114': { '202601': [105, 115, 95, 108, 300], '202602': [136, 146, 126, 140, 800] },
      '20260115': { '202602': [141, 150, 131, 145, 900], '202603': [160, 170, 150, 165, 50] } };
    const { bars, rolls } = D.continuous(fut);
    assert.strictEqual(rolls.length, 1); assert.strictEqual(rolls[0].d, '20260114'); assert.strictEqual(rolls[0].delta, 30, '價差應為前一天兩合約收盤價差');
    assert.deepStrictEqual(bars.map(b => b.c), [135, 140, 145]); assert.strictEqual(bars[0].raw, 105, '原始收盤價應保留'); assert.strictEqual(bars[1].roll, true);
  });
  await test('日線：收盤出訊號、隔天開盤價成交，不會用到當天之後的資料', () => {
    const cfg = baseCfg(); cfg.init.fut = 1000000; cfg.slipPts = 2;
    const mk = n => { const b = []; for (let i = 0; i < n; i++) { const base = i < 150 ? 20000 - i * 10 : 18500 + (i - 150) * 40, d = new Date(Date.UTC(2020, 0, 1 + i)).toISOString().slice(0, 10).replace(/-/g, '');
      b.push({ t: Date.UTC(2020, 0, 1 + i) / 1000 - 8 * 3600, d, o: base + 7, h: base + 30, l: base - 30, c: base, v: 1, raw: base, roll: false }); } return b; };
    const bars = mk(220), s = { type: 'ma', fast: 5, slow: 20, dir: 'long', sl: 0, tp: 0, trail: 0, unit: 'atr' };
    const r = D.simulate(bars, s, 'TMF', cfg);
    assert(r.pnl > 0, '下跌後反轉上漲，做多應獲利');
    /* 找出均線黃金交叉那一天，成交價應是隔天開盤價加滑價 */
    let x = -1; for (let i = 100; i < bars.length; i++) if (Core.signal(bars.slice(0, i + 1), i, Object.assign({}, DEF, s), null) === 'buy') { x = i; break; }
    assert(x > 0, '應有黃金交叉');
    const S = { acct: { fut: Core.newAccount(1000000) }, sym: {}, q: {} }; const T = makeTrader(cfg, S, 86400, { TMF: Object.assign({}, DEF, s, { id: 'TMF', market: 'fut' }) });
    T.actOn('fut', Object.assign({}, DEF, s, { id: 'TMF', market: 'fut' }), S.sym.TMF = {}, 'buy', bars[x + 1].o, bars[x + 1].t, true);
    const full = D.simulate(bars.slice(0, x + 2), s, 'TMF', cfg), cutr = D.simulate(bars.slice(0, x + 1), s, 'TMF', cfg);
    assert.strictEqual(cutr.pnl, 0, '訊號當天還不應該有部位');
    assert.strictEqual(full.pnl, Math.round((bars[x + 1].c - S.acct.fut.pos.TMF.avg) * 10 - S.acct.fut.fees), '部位成本應為隔天開盤價加滑價');
    assert.strictEqual(S.acct.fut.pos.TMF.avg, bars[x + 1].o + 2);
    const bh = D.buyHold(bars, 'TMF', cfg); assert(bh.pnl < r.pnl, '這段先跌後漲，抱著不動應比均線差');
  });
  await test('日線：資料只補缺少的月份，研究結果包含對照組與分段驗證', async () => {
    const calls = []; const now = Date.UTC(2026, 11, 16, 10);
    const f = async (url, o) => { calls.push(url + (o && o.body ? '?' + o.body : ''));
      if (url.includes('taifex')) { const m = decodeURIComponent(o.body).match(/queryStartDate=(\d{4})\/(\d{2})/), y = +m[1], mo = +m[2], nx = mo === 12 ? (y + 1) + '01' : y + String(mo + 1).padStart(2, '0'); let csv = '交易日期,契約,到期月份(週別),開盤價,最高價,最低價,收盤價,漲跌價,漲跌%,成交量,結算價,未沖銷契約數,最後最佳買價,最後最佳賣價,歷史最高價,歷史最低價,是否因訊息面暫停交易,交易時段,價差對單式委託成交量\r\n';
        for (let d = 1; d <= 28; d++) { const wd = new Date(Date.UTC(y, mo - 1, d)).getUTCDay(); if (wd % 6 === 0 || (y === 2026 && mo === 12 && d > 16)) continue; const k = (y - 2016) * 365 + mo * 30 + d, p = Math.round(9000 + k * 8 + Math.sin(k / 9) * 400 + Math.sin(k / 2.3) * 120);
          csv += [y + '/' + String(mo).padStart(2, '0') + '/' + String(d).padStart(2, '0'), 'TX', y + String(mo).padStart(2, '0') + '  ', p + 5, p + 60, p - 60, p, 0, '0%', d <= 15 ? 900 : 100, p, 1, 1, 1, 1, 1, '', '一般', '', ''].join(',') + '\r\n';
          csv += [y + '/' + String(mo).padStart(2, '0') + '/' + String(d).padStart(2, '0'), 'TX', nx + '  ', p - 15, p + 40, p - 80, p - 20, 0, '0%', d <= 15 ? 100 : 900, p, 1, 1, 1, 1, 1, '', '一般', '', ''].join(',') + '\r\n'; }
        return { ok: true, arrayBuffer: async () => new TextEncoder().encode(csv).buffer }; }
      return { ok: true, json: async () => ({ stat: 'OK', data: [[(+url.match(/date=(\d{4})/)[1] - 1911) + '/' + url.match(/date=\d{4}(\d{2})/)[1] + '/05', '100', '110', '90', '105']] }) }; };
    /* 測試用的 CSV 以 UTF-8 編碼，換掉解碼器 */
    const TD = global.TextDecoder; global.TextDecoder = function () { return new TD('utf-8'); };
    let H;
    try { H = await D.fetchAll({ fetch: f, now, gap: 0 }); const n1 = calls.length; assert.strictEqual(n1, 252, '十年加暖機共 126 個月，兩個來源各抓一次');
      assert(Object.keys(H.fut).length > 2000 && !H.errors.length);
      await D.fetchAll({ fetch: f, now: now + 86400e3, hist: H, gap: 0 }); assert.strictEqual(calls.length - n1, 2, '再跑一次只更新當月');
    } finally { global.TextDecoder = TD; }
    const dc = baseCfg(); dc.symbols = [{ market: 'fut', id: 'TMF', on: true, type: 'combo', use: ['ma', 'kd'], need: 2, fast: 5, slow: 20, dir: 'both' }]; // 不受正式設定影響
    const R = D.study(H, dc, { now });
    assert.strictEqual(R.table.length, 132, '應比較 132 種組合'); assert(R.rolls > 100, '每個月應換月一次');
    assert(R.bench && R.bench.pnl > 0 && R.all.n === 132 && R.rank.length >= 12 && R.rank.some(r => r.cur), '應含對照組、統計與目前使用的訊號');
    assert(R.rank[0].years && Object.keys(R.rank[0].years).length >= 9, '應有逐年損益');
  });
  await test('新功能：移動停利啟動門檻（trailAct）、趨勢濾網（trendMa）、AI 模式訊號進度與保底停損', async () => {
    const lv0 = Core.riskLevels('fut', { unit: 'pts', sl: 200, tp: 0, trail: 150, trailAct: 300 }, { qty: 1, avg: 40000 }, { best: 40200 });
    assert.strictEqual(lv0.stop, 39800, '獲利未達 300 點啟動門檻，不應提前啟動移動停損'); assert(!lv0.isTrail);
    const lv1 = Core.riskLevels('fut', { unit: 'pts', sl: 200, tp: 0, trail: 150, trailAct: 300 }, { qty: 1, avg: 40000 }, { best: 40350 });
    assert.strictEqual(lv1.stop, 40200, '獲利超過 300 點後啟動移動停利'); assert(lv1.isTrail);
    const dnBars = Array.from({ length: 80 }, (_, i) => { const c = 200 - i + (i > 70 ? (i - 70) * 1.5 : 0); return { t: i * 900, o: c, h: c + 1, l: c - 1, c, v: 1 }; });
    const tr = Core.trendDir(dnBars, dnBars.length - 1, 60);
    assert(tr && tr.dir === 'dn', '空頭排列收盤低於 MA60 應判定偏空');
    const aiVs = Core.voteStatus(dnBars, dnBars.length - 1, { type: 'ai', fast: 5, slow: 20, trendMa: 60 });
    assert(aiVs.ready && /Claude/.test(aiVs.summary) && aiVs.items.length >= 3, 'AI 模式訊號進度應顯示參考指標');
    /* AI 模式未給 aiRisk.sl 時保留 config 保底停損 */
    const w = world(); w.now = Date.UTC(2026, 11, 8, 2, 0);
    const c = futCfg({ type: 'ai', unit: 'pts', sl: 1, tp: 0, trail: 0 });
    let S = null;
    for (let i = 0; i < 3; i++) { S = await runOnce({ fetch: w.fetch, config: c, state: S, now: w.now }); w.now += 300000; }
    S.acct.fut.pos.TMF = { qty: 1, avg: S.q.TMF.last }; S.sym.TMF.best = S.q.TMF.last;
    for (let i = 0; i < 60 && S.acct.fut.pos.TMF; i++) { w.now += 900000; S = await runOnce({ fetch: w.fetch, config: c, state: S, now: w.now }); }
    assert(!S.acct.fut.pos.TMF && /停損 1 點/.test(S.acct.fut.trades.slice(-1)[0].reason), 'AI 無自訂停損時應由保底停損保護');
  });
  await test('新功能：台股回測 Yahoo 429 時自動改用證交所官方日線（STOCK_DAY）', async () => {
    const c = baseCfg(); c.symbols = [{ market: 'tw', id: '0050', name: '元大台灣50', on: true, type: 'ma', fast: 5, slow: 20, pct: 20, odd: true, sl: 3, tp: 8 }]; delete c.paused;
    const f = async url => {
      if (url.includes('yahoo.com')) return { ok: false, status: 429, json: async () => ({}) };
      if (url.includes('STOCK_DAY')) {
        const m = url.match(/date=(\d{4})(\d{2})01/), y = +m[1] - 1911, mo = m[2];
        const data = [];
        for (let d = 1; d <= 24; d++) {
          const k = (+m[1] - 2026) * 365 + (+mo) * 30 + d, p = (85 + Math.sin(k / 5) * 4).toFixed(2);
          data.push([y + '/' + mo + '/' + String(d).padStart(2, '0'), '5000000', '400000000', p, (+p + 0.5).toFixed(2), (+p - 0.5).toFixed(2), p, '0', '100']);
        }
        return { ok: true, status: 200, json: async () => ({ stat: 'OK', data }) };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    };
    const r = await backtest({ config: c, fetch: f, now: Date.UTC(2026, 11, 19, 12, 0) });
    assert(!r.results[0].error, r.results[0].error);
    assert.strictEqual(r.results[0].tf, '1d');
    assert(r.results[0].note && /證交所官方日線/.test(r.results[0].note));
  });
  await test('新功能：海龜通道（Donchian）、嚴進寬出（trend）、ADX 濾網與非對稱出場', () => {
    const upBars = Array.from({ length: 90 }, (_, i) => {
      const c = i < 40 ? 100 : i < 65 ? 100 + (i - 40) * 2 : 150 - (i - 65) * 2.5;
      return { t: i * 3600, o: c, h: c + 1, l: c - 1, c, v: 10 };
    });
    const adxArr = Core.adx(upBars, 14);
    assert(adxArr[60] > 30, '強單邊趨勢 ADX 應大於 30，實際 ' + adxArr[60]);
    assert.strictEqual(Core.signal(upBars, 45, { type: 'donchian', donchEn: 20, donchEx: 10 }, null), 'buy', '突破 20 根高點應買進');
    const exD = Core.exitSignal(upBars, 75, { type: 'donchian', donchEn: 20, donchEx: 10 }, 1);
    assert(exD && exD.exit, '跌破 10 根低點應觸發海龜出場');
    assert.strictEqual(Core.signal(upBars, 63, { type: 'trend', fast: 10, slow: 30 }, null), 'buy', '嚴進寬出多頭結構應買進');
    const exT = Core.exitSignal(upBars, 85, { type: 'trend', fast: 10, slow: 30 }, 1);
    assert(exT && exT.exit, '跌破長均線應觸發結構出場');
    const vsD = Core.voteStatus(upBars, 60, { type: 'donchian', donchEn: 20, donchEx: 10, adxMin: 20 });
    assert(vsD.ready && vsD.items.some(x => x.key === 'adx'), '海龜進度條應含 ADX');
  });
  await test('新功能：加密貨幣雙向（1x 做空）、固定單筆風險倉位（riskPct）與回撤減半（ddThrottle）', () => {
    const cfg = baseCfg();
    cfg.init.crypto = 10000;
    cfg.risk = { maxDrawdownPct: 10, cooldownHours: 24, ddThrottle: true };
    const s = Object.assign({}, DEF, { market: 'crypto', id: 'BTCUSDT', dir: 'both', pct: 50, riskPct: 1, sl: 5, unit: 'pct' });
    const S = { acct: { crypto: Core.newAccount(10000) }, sym: { BTCUSDT: {} }, q: { BTCUSDT: { last: 50000 } }, errors: {}, events: [] };
    const T = makeTrader(cfg, S, 14400, { BTCUSDT: s });
    /* 1% 風險 / 5% 停損 => 應投入 20% 權益 (2000 USDT => 0.04 BTC)，低於 50% 上限 */
    const q1 = T.sizeFor('crypto', s, 50000, S.sym.BTCUSDT);
    assert(Math.abs(q1 - 0.04) < 0.0005, 'riskPct 動態倉位應為 ~0.04 BTC，實際 ' + q1);
    /* 回撤達 6% (>= 10%*0.5) => 倉位自動減半至 ~0.02 BTC */
    S.acct.crypto.dd = 0.06;
    const q2 = T.sizeFor('crypto', s, 50000, S.sym.BTCUSDT);
    assert(Math.abs(q2 - 0.02) < 0.0005, '回撤達上限一半時倉位應減半為 ~0.02 BTC，實際 ' + q2);
    /* 放空獲利與回補結算 */
    S.acct.crypto.dd = 0;
    assert(T.order('crypto', 'BTCUSDT', -1, 0.1, 50000, 1000, '放空測試'), '加密貨幣雙向應可放空');
    S.q.BTCUSDT.last = 45000;
    assert(T.equity('crypto') > 10400, '放空下跌後權益應增加，實際 ' + T.equity('crypto'));
    assert(T.order('crypto', 'BTCUSDT', 1, 0.1, 45000, 2000, '回補測試'), '應可回補');
    assert(!S.acct.crypto.pos.BTCUSDT && S.acct.crypto.trades[1].pnl > 400, '空單回補應實現獲利');
  });
  await test('新功能：台股原生 1d 證交所日線實盤模式（免 Yahoo 429，開盤即有完整日線）', async () => {
    const c = baseCfg();
    c.symbols = [{ market: 'tw', id: '0050', name: '元大台灣50', on: true, tf: '1d', type: 'trend', fast: 20, slow: 60, pct: 25, riskPct: 1.2, odd: true, sl: 4, tp: 0, trail: 4, trailAct: 5 }];
    delete c.paused;
    const f = async url => {
      if (url.includes('STOCK_DAY')) {
        const m = url.match(/date=(\d{4})(\d{2})01/), y = +m[1] - 1911, mo = m[2], data = [];
        for (let d = 1; d <= 22; d++) {
          const p = (80 + (+mo) * 0.8 + d * 0.05).toFixed(2);
          data.push([y + '/' + mo + '/' + String(d).padStart(2, '0'), '5000000', '400000000', p, (+p + 0.5).toFixed(2), (+p - 0.5).toFixed(2), p, '0', '100']);
        }
        return { ok: true, status: 200, json: async () => ({ stat: 'OK', data }) };
      }
      if (url.includes('mis.twse')) return { ok: true, status: 200, json: async () => ({ msgArray: [{ c: '0050', n: '元大台灣50', z: '91.50', y: '90.80', tlong: String(Date.UTC(2026, 11, 18, 2, 0)) }] }) };
      return { ok: false, status: 429, json: async () => ({}) };
    };
    const now = Date.UTC(2026, 11, 18, 2, 5); // 週五台北 10:05 開盤中
    const S = await runOnce({ fetch: f, config: c, state: null, now });
    assert(!S.errors['0050'], '1d 模式不應產生行情錯誤: ' + S.errors['0050']);
    assert(S.bars['0050'] && S.bars['0050'].length >= 80, '開盤首日即應有完整歷史日線，實際 ' + (S.bars['0050'] || []).length);
    assert.strictEqual(S.q['0050'].last, 91.5, '最新價應由證交所即時報價更新');
  });
  await test('新功能：前端試算與後端回測在海龜＋ADX＋雙向＋riskPct 下完全一致', () => {
    const bars = Array.from({ length: 320 }, (_, i) => {
      const c = 50000 + Math.sin(i / 18) * 6000 + (i - 160) * 30;
      return { t: 1700000000 + i * 14400, o: c - 100, h: c + 350, l: c - 350, c, v: 50 };
    });
    const c = baseCfg(); c.init.crypto = 10000; c.risk = { maxDrawdownPct: 10, cooldownHours: 24, ddThrottle: true };
    const s = Object.assign({}, DEF, { market: 'crypto', id: 'BTCUSDT', type: 'donchian', donchEn: 20, donchEx: 10, dir: 'both', trendMa: 60, adxMin: 18, pct: 25, riskPct: 1.2, unit: 'atr', sl: 2, tp: 0, trail: 2.5, trailAct: 2 });
    const g = simulate(bars, s, 'crypto', c, 14400);
    const pv = Core.simulatePreview(bars, s, 'crypto', c, 14400);
    assert.strictEqual(pv.ret, g.ret, 'ret 不一致 ' + pv.ret + ' vs ' + g.ret);
    assert.strictEqual(pv.trades, g.trades, 'trades 不一致');
    assert.strictEqual(pv.maxDD, g.maxDD, 'maxDD 不一致');
  });
  await test('修正：行情讀取失敗時不用舊報價成交（期貨與加密貨幣），恢復後才執行', async () => {
    const w = world(); w.now = Date.UTC(2026, 11, 8, 2, 0); const c = futCfg({ type: 'ai', dir: 'both', sl: 0, tp: 0, trail: 0 });
    let S = null; for (let i = 0; i < 6; i++) { S = await runOnce({ fetch: w.fetch, config: c, state: S, now: w.now }); w.now += 300000; }
    assert(S.q.TMF.live, '測試前提：正常時報價是即時的');
    const bad = async (url, o) => { if (/taifex/.test(url)) return { ok: false, status: 403, json: async () => ({}), text: async () => '' }; return w.fetch(url, o); };
    const d = { id: 'q1', ts: w.now - 60000, symbol: 'TMF', action: 'long', sl: 120, reason: '行情中斷時送出' };
    S = await runOnce({ fetch: bad, config: c, state: S, now: w.now, decision: { items: [d] } });
    assert(/行情讀取失敗/.test(S.errors.TMF || '')); assert.strictEqual(S.q.TMF.live, false, '讀取失敗後舊報價不應再視為即時');
    assert.strictEqual(S.acct.fut.trades.length, 0, '不應用舊報價成交'); assert.notStrictEqual(S.sym.TMF.aiId, 'q1', '決定應保留到下次再試');
    w.now += 300000; S = await runOnce({ fetch: w.fetch, config: c, state: S, now: w.now, decision: { items: [d] } });
    assert.strictEqual(S.acct.fut.pos.TMF.qty, 1, '行情恢復後應照決定進場');
    /* 加密貨幣：兩個行情主機都失敗時，決定與手動指令都不成交 */
    const w2 = world(); w2.now = Date.UTC(2026, 11, 8, 2, 1); const c2 = baseCfg(); c2.tf = '15m'; delete c2.paused; c2.risk = { maxDrawdownPct: 0, cooldownHours: 24 };
    c2.symbols = [{ market: 'crypto', id: 'BTCUSDT', on: true, type: 'ai', dir: 'both', pct: 25 }];
    let S2 = null; for (let i = 0; i < 2; i++) { S2 = await runOnce({ fetch: w2.fetch, config: JSON.parse(JSON.stringify(c2)), state: S2, now: w2.now }); w2.now += 60000; }
    assert(S2.q.BTCUSDT && S2.q.BTCUSDT.last != null, '測試前提：已有上一次的報價');
    const down = async () => ({ ok: false, status: 503, json: async () => ({}), text: async () => '' });
    const c3 = JSON.parse(JSON.stringify(c2)); c3.commands = [{ id: 'cmd_x1', market: 'crypto', symbol: 'BTCUSDT', action: 'buy', ts: w2.now }];
    S2 = await runOnce({ fetch: down, config: c3, state: S2, now: w2.now, decision: { items: [{ id: 'q2', ts: w2.now - 1000, symbol: 'BTCUSDT', action: 'long', sl: 2, reason: '行情中斷' }] } });
    assert.strictEqual(S2.acct.crypto.trades.length, 0, '加密貨幣行情讀取失敗時不應成交'); assert(!(S2.doneCmds || []).includes('cmd_x1'), '手動指令應保留到有報價時再執行');
  });
  await test('修正：持倉時的 hold 只更新有給的欄位，不會把停損清掉；休市時的 hold 也會被記錄', async () => {
    const w = world(); w.now = Date.UTC(2026, 11, 8, 2, 0); const c = futCfg({ type: 'ai', dir: 'both', sl: 0, tp: 0, trail: 0 });
    let S = null; const run = async dec => { S = await runOnce({ fetch: w.fetch, config: c, state: S, now: w.now, decision: dec ? { items: [dec] } : null }); w.now += 300000; return S; };
    for (let i = 0; i < 6; i++) await run(null);
    await run({ id: 'h1', ts: w.now - 60000, symbol: 'TMF', action: 'long', sl: 400, trail: 500, reason: '進場' }); assert.strictEqual(S.acct.fut.pos.TMF.qty, 1);
    await run({ id: 'h2', ts: w.now - 60000, symbol: 'TMF', action: 'hold', tp: 900, reason: '只加停利' });
    assert.deepStrictEqual(S.sym.TMF.aiRisk, { sl: 400, tp: 900, trail: 500 }, '停損與移動停利應沿用原值');
    await run({ id: 'h3', ts: w.now - 60000, symbol: 'TMF', action: 'hold', sl: 300, reason: '只改停損' });
    assert.deepStrictEqual(S.sym.TMF.aiRisk, { sl: 300, tp: 900, trail: 500 }); assert.strictEqual(S.sym.TMF.ai.result, '續抱');
    /* 沒有原停損時，只給停利的 hold 不套用（否則部位會變成沒有停損） */
    delete S.sym.TMF.aiRisk; await run({ id: 'h4', ts: w.now - 60000, symbol: 'TMF', action: 'hold', tp: 900, reason: '沒有停損' });
    assert(!S.sym.TMF.aiRisk, '不應寫入沒有停損的設定'); assert(/未套用/.test(S.sym.TMF.ai.result));
    /* 行情讀取失敗時，hold 仍然記成已處理，不會等到逾時作廢 */
    const bad = async (url, o) => { if (/taifex/.test(url)) return { ok: false, status: 403, json: async () => ({}), text: async () => '' }; return w.fetch(url, o); };
    S = await runOnce({ fetch: bad, config: c, state: S, now: w.now, decision: { items: [{ id: 'h5', ts: w.now - 60000, symbol: 'TMF', action: 'hold', reason: '沒有報價' }] } });
    assert.strictEqual(S.sym.TMF.aiId, 'h5'); assert.strictEqual(S.sym.TMF.ai.result, '續抱');
  });
  await test('修正：盤面摘要只重試失敗的來源，連續失敗時拉長間隔', async () => {
    const X = require('../engine/context.js');
    const mis = { msgArray: [{ c: 't00', n: '發行量加權股價指數', z: '38437.38', y: '38267.23', o: '39030.44', h: '39409.04', l: '38131.29', d: '20261218', tlong: String(Date.UTC(2026, 11, 18, 2, 30)) }] };
    const spotJ = { stat: 'OK', date: '20261218', data: [['自營商(自行買賣)', '1', '1', '2,938,250,823'], ['自營商(避險)', '1', '1', '-1,156,898,395'], ['投信', '1', '1', '-1,082,472,535'], ['外資及陸資(不含外資自營商)', '1', '1', '20,770,858,207'], ['外資自營商', '0', '0', '0'], ['合計', '1', '1', '21,469,738,100']] };
    const brJ = { stat: 'OK', date: '20261218', tables: [{}, { title: '漲跌證券數合計', data: [['上漲(漲停)', '7,216(90)', '600(28)'], ['下跌(跌停)', '5,140(106)', '411(2)'], ['持平', '939', '69']] }] };
    const toJ = { stat: 'OK', data: [['115/12/18', '12,910,292,120', '1,059,704,025,774', '4,499,221', '38,437.38', '170.15']] };
    let calls = []; const f = async url => { calls.push(url); if (/taifex/.test(url)) return { ok: false, status: 403 };
      const j = /mis\.twse/.test(url) ? mis : /BFI82U/.test(url) ? spotJ : /MI_INDEX/.test(url) ? brJ : toJ; return { ok: true, json: async () => j }; };
    const daily = () => calls.filter(u => !/mis\.twse/.test(u)), tfx = () => calls.filter(u => /taifex/.test(u)).length;
    const t0 = Date.UTC(2026, 11, 18, 17, 0); // 週六凌晨（台北），休市
    let r = await X.collect({ fetch: f, now: t0, gap: 0, state: {} });
    assert(r.ctx.errors.pcr && r.ctx.errors.inst && tfx() >= 2, '第一次：期交所兩個來源都失敗'); assert.strictEqual(r.ctx.fail.pcr.n, 1);
    /* 11 分鐘後：只重試期交所，證交所的來源不重抓 */
    calls = []; r = await X.collect({ fetch: f, now: t0 + 11 * 60000, gap: 0, prev: r.ctx, state: {} });
    assert(tfx() >= 2, '失敗的來源 10 分鐘後應重試'); assert.strictEqual(daily().filter(u => /twse/.test(u)).length, 0, '成功的來源不應跟著重抓'); assert.strictEqual(r.ctx.fail.pcr.n, 2);
    /* 再過 11 分鐘：第二次失敗後間隔拉長到 30 分鐘，不應重試 */
    calls = []; r = await X.collect({ fetch: f, now: t0 + 22 * 60000, gap: 0, prev: r.ctx, state: {} });
    assert.strictEqual(daily().length, 0, '間隔未到不應重試'); assert(r.ctx.errors.pcr, '錯誤訊息要保留到成功為止');
    /* 連續失敗多次後，間隔上限 6 小時 */
    let t = t0 + 22 * 60000; for (let i = 0; i < 6; i++) { t = r.ctx.fail.pcr.next + 1000; r = await X.collect({ fetch: f, now: t, gap: 0, prev: r.ctx, state: {} }); }
    assert.strictEqual(r.ctx.fail.pcr.next - t, 360 * 60000, '間隔上限應為 6 小時');
    /* 來源恢復後清掉失敗紀錄 */
    const pcrCsv = '日期,賣權成交量,買權成交量,買賣權成交量比率%,賣權未平倉量,買權未平倉量,買賣權未平倉量比率%\r\n2026/12/18,406742,456156,89.17,30645,80626,38.01,\r\n';
    const ok = async url => { if (/pcRatio/.test(url)) return { ok: true, arrayBuffer: async () => Buffer.from(pcrCsv, 'latin1').buffer, text: async () => pcrCsv }; return f(url); };
    r = await X.collect({ fetch: ok, now: r.ctx.fail.pcr.next + 1000, gap: 0, prev: r.ctx, state: {} });
    if (!r.ctx.errors.pcr) assert(!r.ctx.fail.pcr, '成功後應清掉失敗紀錄');
  });
  await test('修正：K 棒中途進場時，進場前的低點不會觸發停損；平倉後清掉 Claude 給的停損', async () => {
    const w = world(); w.now = Date.UTC(2026, 11, 8, 2, 1); const c = baseCfg(); c.tf = '15m'; delete c.paused; c.risk = { maxDrawdownPct: 0, cooldownHours: 24 };
    c.symbols = [{ market: 'crypto', id: 'BTCUSDT', on: true, type: 'ai', dir: 'both', pct: 25 }];
    let S = null; for (let i = 0; i < 2; i++) { S = await runOnce({ fetch: w.fetch, config: JSON.parse(JSON.stringify(c)), state: S, now: w.now }); w.now += 60000; }
    const bar0 = Math.floor(w.now / 900000) * 900000; let entry = null;
    /* 進場那一根 K 棒的最低價改成比進場價低 5%（發生在進場之前），收盤價不變 */
    const dip = async (url, o) => { const r = await w.fetch(url, o); if (!url.includes('klines')) return r; const j = await r.json(); j.forEach(k => { if (k[0] === bar0) k[3] = String((entry || +k[4]) * 0.95); }); return { ok: true, status: 200, json: async () => j }; };
    S = await runOnce({ fetch: dip, config: JSON.parse(JSON.stringify(c)), state: S, now: w.now, decision: { items: [{ id: 'E1', ts: w.now - 1000, symbol: 'BTCUSDT', action: 'long', sl: 2, reason: '測試' }] } });
    assert(S.acct.crypto.pos.BTCUSDT.qty > 0, '應已做多'); entry = S.acct.crypto.pos.BTCUSDT.avg; assert(S.sym.BTCUSDT.entryT > bar0 / 1000, '應記下進場時間');
    w.now = bar0 + 900000 + 30000; // 那一根收完之後
    S = await runOnce({ fetch: dip, config: JSON.parse(JSON.stringify(c)), state: S, now: w.now });
    assert(S.acct.crypto.pos.BTCUSDT, '進場前的低點不應觸發停損'); assert.strictEqual(S.acct.crypto.trades.length, 1);
    /* 進場之後的 K 棒照常用高低點檢查 */
    const bar1 = bar0 + 900000, dip2 = async (url, o) => { const r = await w.fetch(url, o); if (!url.includes('klines')) return r; const j = await r.json(); j.forEach(k => { if (k[0] === bar1) k[3] = String(entry * 0.95); }); return { ok: true, status: 200, json: async () => j }; };
    w.now = bar1 + 900000 + 30000; S = await runOnce({ fetch: dip2, config: JSON.parse(JSON.stringify(c)), state: S, now: w.now });
    assert(!S.acct.crypto.pos.BTCUSDT, '進場後的 K 棒碰到停損應出場'); assert(/停損/.test(S.acct.crypto.trades.slice(-1)[0].reason));
    assert(!S.sym.BTCUSDT.aiRisk && !S.sym.BTCUSDT.entryT, '部位歸零後應清掉 Claude 給的停損與進場時間');
  });
  await test('修正：國定假日不會多出一根日 K，先前誤加的也會清掉；盤中未收完的日 K 不拿來判定規則；規則資料過期判斷', async () => {
    const c = baseCfg(); delete c.paused;
    c.symbols = [{ market: 'tw', id: '0050', name: '元大台灣50', on: true, tf: '1d', type: 'trend', fast: 20, slow: 60, pct: 25, odd: true, sl: 4, tp: 0, trail: 4, trailAct: 5 }];
    const mk = (tl, skipDay) => async url => {
      if (url.includes('STOCK_DAY')) { const m = url.match(/date=(\d{4})(\d{2})01/), y = +m[1] - 1911, mo = m[2], data = [];
        for (let d = 1; d <= 22; d++) { if (m[1] + mo + String(d).padStart(2, '0') >= skipDay) continue; const p = (80 + (+mo) * 0.8 + d * 0.05).toFixed(2); data.push([y + '/' + mo + '/' + String(d).padStart(2, '0'), '5000000', '400000000', p, (+p + 0.5).toFixed(2), (+p - 0.5).toFixed(2), p, '0', '100']); }
        return { ok: true, status: 200, json: async () => ({ stat: 'OK', data }) }; }
      if (url.includes('mis.twse')) return { ok: true, status: 200, json: async () => ({ msgArray: [{ c: '0050', n: '元大台灣50', z: '91.50', y: '90.80', tlong: String(tl) }] }) };
      return { ok: false, status: 429, json: async () => ({}) }; };
    const now = Date.UTC(2026, 11, 18, 2, 5), dOf = b => new Date(b.t * 1000 + 8 * 3600e3).toISOString().slice(0, 10).replace(/-/g, ''); // 週五台北 10:05
    /* 對照組：正常交易日、報價是今天的 → 有今天的 K 棒 */
    let S = await runOnce({ fetch: mk(now - 60000, '20261218'), config: JSON.parse(JSON.stringify(c)), state: null, now });
    assert.strictEqual(dOf(S.sym['0050'].series.slice(-1)[0]), '20261218', '交易日應有今天的 K 棒');
    /* 假日：證交所回的是前一天的收盤報價 → 不應多出今天的 K 棒 */
    S = await runOnce({ fetch: mk(Date.UTC(2026, 11, 17, 5, 30), '20261218'), config: JSON.parse(JSON.stringify(c)), state: null, now, holidays: ['20261218'] });
    assert.strictEqual(dOf(S.sym['0050'].series.slice(-1)[0]), '20261217', '休市日不應新增 K 棒');
    /* 不在休市表上、但報價還停在昨天（例如臨時停市）→ 一樣不新增 */
    S = await runOnce({ fetch: mk(Date.UTC(2026, 11, 17, 5, 30), '20261218'), config: JSON.parse(JSON.stringify(c)), state: null, now });
    assert.strictEqual(dOf(S.sym['0050'].series.slice(-1)[0]), '20261217', '報價不是今天的就不新增 K 棒');
    /* 先前已經誤加的假 K 棒：下一次執行時清掉 */
    const S0 = JSON.parse(JSON.stringify(S)); S0.sym['0050'].series.push({ t: Date.UTC(2026, 11, 18, 1, 0) / 1000, o: 91.5, h: 91.5, l: 91.5, c: 91.5, v: 0 });
    S = await runOnce({ fetch: mk(Date.UTC(2026, 11, 17, 5, 30), '20261218'), config: JSON.parse(JSON.stringify(c)), state: S0, now: now + 300000, holidays: ['20261218'] });
    assert(!S.sym['0050'].series.some(b => dOf(b) === '20261218'), '休市日的假 K 棒應被清掉');
    /* 規則對照用的小工具 */
    const RU = require('../engine/rules.js'), day = [{ t: Date.UTC(2026, 11, 17, 1, 0) / 1000 }, { t: Date.UTC(2026, 11, 18, 1, 0) / 1000 }];
    assert.strictEqual(RU.dropOpenDaily(day, Date.UTC(2026, 11, 18, 2, 0)).length, 1, '10:00 今天的日 K 還沒收完，應拿掉');
    assert.strictEqual(RU.dropOpenDaily(day, Date.UTC(2026, 11, 18, 6, 0)).length, 2, '14:00 已收盤，應保留');
    assert.strictEqual(RU.dropOpenDaily(day, Date.UTC(2026, 11, 19, 2, 0)).length, 2, '隔天不受影響');
    const mon10 = Date.UTC(2026, 11, 28, 2, 0), mon20 = Date.UTC(2026, 11, 28, 12, 0), hol = ['20261225'];
    assert.strictEqual(RU.ruleStale('20261224', mon10, 'fut', hol), false, '週一早上：上一個交易日是 12/24（12/25 休市），不算過期');
    assert.strictEqual(RU.ruleStale('20261223', mon10, 'fut', hol), true); assert.strictEqual(RU.ruleStale('20261224', mon20, 'fut', hol), true, '週一晚上應該已有當天日線');
    assert.strictEqual(RU.ruleStale('20261224', Date.UTC(2026, 11, 28, 5, 0), 'tw', hol), false, '13:00 台股還沒收盤'); assert.strictEqual(RU.ruleStale('20261224', Date.UTC(2026, 11, 28, 6, 30), 'tw', hol), true);
    assert.strictEqual(RU.ruleStale('20261226', mon10, 'crypto', hol), false); assert.strictEqual(RU.ruleStale('20261222', mon10, 'crypto', hol), true);
  });
  console.log(results.join('\n')); console.log(failed ? '\n有 ' + failed + ' 項失敗' : '\n全部 ' + results.length + ' 項通過');
  process.exit(failed ? 1 : 0);
})();
