'use strict';
/* 日線研究：回補期交所、證交所的官方日線資料（十年），並用日 K 把各種指標策略跑一遍。
   node engine/daily.js fetch <histD.json>                      下載／更新官方日線
   node engine/daily.js study <histD.json> <daily.json> <config> 回測與策略排行
   期貨價格用臺指期（TX）一般交易時段的官方日線；小型、微型臺指的點數與它幾乎相同，只差每點金額與手續費。
   規則：收盤判斷訊號，隔天開盤價成交；停損停利用當天高低點判斷，跳空時用開盤價成交。 */
const fs = require('fs');
const Core = require('./core.js');
const { makeTrader, DEF, FUT, comboLabel } = require('./run.js');
const YEARS = 10, WIN = 300, WARM = 80, OPEN = 8 * 3600 + 45 * 60, DAY = 86400;
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const num = x => { const f = parseFloat(String(x).replace(/,/g, '')); return isFinite(f) ? f : null; };
const pad = n => String(n).padStart(2, '0');
/* 每個連線最多等 25 秒，避免卡住整個工作 */
async function get(f, url, o) { const ac = new AbortController(), t = setTimeout(() => ac.abort(), 25000); try { return await f(url, Object.assign({ signal: ac.signal }, o || {})); } finally { clearTimeout(t); } }
const tOf = d => Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8)) / 1000 - 8 * 3600;

/* ---------- 下載 ---------- */
async function futMonth(f, y, m, lastDay) {
  const body = 'down_type=1&commodity_id=TX&commodity_id2=&queryStartDate=' + encodeURIComponent(y + '/' + pad(m) + '/01') + '&queryEndDate=' + encodeURIComponent(y + '/' + pad(m) + '/' + pad(lastDay));
  const r = await get(f, 'https://www.taifex.com.tw/cht/3/futDataDown', { method: 'POST', headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded', Referer: 'https://www.taifex.com.tw/cht/3/futDailyMarketReport' }, body });
  if (!r.ok) throw new Error('期交所 HTTP ' + r.status);
  const txt = new TextDecoder('big5').decode(await r.arrayBuffer());
  return parseFut(txt);
}
/* 期交所每日行情 CSV → { 'YYYYMMDD': { 'YYYYMM': [開,高,低,收,量] } }，只取一般交易時段的單一月份合約 */
function parseFut(txt) {
  const lines = txt.split(/\r?\n/), out = {};
  if (!/交易日期/.test(lines[0] || '')) { if (/<html|<!DOCTYPE/i.test(txt.slice(0, 400))) return out; throw new Error('期交所回傳格式不符'); }
  for (let i = 1; i < lines.length; i++) {
    const c = lines[i].split(','); if (c.length < 18 || c[1].trim() !== 'TX') continue;
    const mo = c[2].trim(); if (!/^\d{6}$/.test(mo) || c[17].trim() !== '一般') continue;
    const d = c[0].trim().replace(/\//g, ''), o = num(c[3]), h = num(c[4]), l = num(c[5]), cl = num(c[6]);
    if (!/^\d{8}$/.test(d) || o == null || h == null || l == null || cl == null) continue;
    (out[d] || (out[d] = {}))[mo] = [o, h, l, cl, num(c[9]) || 0];
  }
  /* 每天只留最近的兩個月份，換月時才有新舊合約的價差可以算 */
  for (const d in out) { const ks = Object.keys(out[d]).sort(); ks.slice(2).forEach(k => delete out[d][k]); }
  return out;
}
async function idxMonth(f, y, m) {
  const r = await get(f, 'https://www.twse.com.tw/rwd/zh/TAIEX/MI_5MINS_HIST?date=' + y + pad(m) + '01&response=json', { headers: { 'User-Agent': UA } });
  if (!r.ok) throw new Error('證交所 HTTP ' + r.status);
  return parseIdx(await r.json());
}
function parseIdx(j) {
  const out = {}; if (!j || j.stat !== 'OK' || !Array.isArray(j.data)) return out;
  for (const row of j.data) {
    const p = String(row[0]).trim().split('/'); if (p.length !== 3) continue;
    const v = row.slice(1, 5).map(num); if (v.some(x => x == null)) continue;
    out[(+p[0] + 1911) + pad(+p[1]) + pad(+p[2])] = v;
  }
  return out;
}
async function retry(fn, n, wait) { let err; for (let i = 0; i < n; i++) { try { return await fn(); } catch (e) { err = e; await sleep(wait * (i + 1)); } } throw err; }

async function fetchAll(opt) {
  const f = opt.fetch || fetch, now = new Date((opt.now || Date.now()) + 8 * 3600e3), gap = opt.gap == null ? 1 : opt.gap;
  const H = opt.hist && opt.hist.fut ? opt.hist : { fut: {}, idx: {} };
  const months = [], y1 = now.getUTCFullYear(), m1 = now.getUTCMonth() + 1;
  /* 多抓 5 個月當指標暖機，回測才有完整十年 */
  for (let k = YEARS * 12 + 5; k >= 0; k--) { const d = new Date(Date.UTC(y1, m1 - 1 - k, 1)); months.push([d.getUTCFullYear(), d.getUTCMonth() + 1]); }
  /* 已經有的月份不重抓；最後一筆資料所在的月份與之後的月份才更新 */
  const lastOf = o => Object.keys(o).sort().pop() || '', lf = lastOf(H.fut).slice(0, 6), li = lastOf(H.idx).slice(0, 6);
  const have = (o, y, m) => Object.keys(o).some(d => d.slice(0, 6) === y + pad(m));
  let nf = 0, ni = 0, idxFail = 0; const errs = [], t0 = Date.now(), budget = opt.budgetMs || 14 * 60000; H.partial = false;
  for (const [y, m] of months) {
    /* 時間用完就先存檔，下次執行會從缺的月份接著補 */
    if (Date.now() - t0 > budget) { H.partial = true; break; }
    const key = y + pad(m), isNow = y === y1 && m === m1, lastDay = isNow ? now.getUTCDate() : new Date(Date.UTC(y, m, 0)).getUTCDate();
    if (!(key < lf && have(H.fut, y, m))) {
      try { Object.assign(H.fut, await retry(() => futMonth(f, y, m, lastDay), 2, 3000 * gap)); nf++; } catch (e) { errs.push('期交所 ' + key + '：' + e.message); }
      await sleep(1200 * gap);
    }
    /* 加權指數只當對照用；證交所連續失敗就先跳過，不拖累期貨資料 */
    if (idxFail < 3 && !(key < li && have(H.idx, y, m))) {
      try { Object.assign(H.idx, await retry(() => idxMonth(f, y, m), 2, 6000 * gap)); ni++; idxFail = 0; } catch (e) { idxFail++; errs.push('證交所 ' + key + '：' + e.message); }
      await sleep(3500 * gap);
    }
    if (opt.onMonth) opt.onMonth(H);
  }
  /* 更早的舊資料不保留 */
  const cut = months[0][0] + pad(months[0][1]) + '01';
  for (const o of [H.fut, H.idx]) for (const d of Object.keys(o)) if (d < cut) delete o[d];
  H.src = { fut: '期交所 期貨每日交易行情（臺指期 TX，一般交易時段）', idx: '證交所 發行量加權股價指數歷史資料' };
  H.built = opt.now || Date.now(); H.errors = errs; H.fetched = { fut: nf, idx: ni };
  return H;
}

/* ---------- 連續月 ---------- */
/* 近月合約接成一條連續 K 線。成交量移到次月那天換月，用前一天兩個合約的收盤價差把更早的 K 線平移（與正式引擎相同做法） */
function continuous(fut) {
  const dates = Object.keys(fut).sort(), bars = [], rolls = []; let front = null, prev = null;
  for (const d of dates) {
    const day = fut[d], ks = Object.keys(day).sort(); if (!ks.length) continue;
    let pick = ks[0]; if (ks[1] && day[ks[1]][4] > day[ks[0]][4]) pick = ks[1];
    if (front && pick < front && day[front]) pick = front;
    let roll = false;
    if (front && pick !== front) {
      const a = prev && prev[pick] && prev[front] ? prev : (day[pick] && day[front] ? day : null);
      const delta = a ? a[pick][3] - a[front][3] : 0;
      bars.forEach(b => { b.o += delta; b.h += delta; b.l += delta; b.c += delta; });
      rolls.push({ d, from: front, to: pick, delta }); roll = true;
    }
    front = pick; prev = day; const k = day[pick];
    bars.push({ t: tOf(d), d, o: k[0], h: k[1], l: k[2], c: k[3], v: k[4], raw: k[3], roll });
  }
  return { bars, rolls };
}

/* ---------- 回測 ---------- */
const STOPS = [
  { key: 'none', label: '不設停損，訊號反轉才出場', set: { sl: 0, tp: 0, trail: 0, unit: 'atr' } },
  { key: 'atr2', label: '停損 2 倍波動、移動停利 3 倍', set: { sl: 2, tp: 0, trail: 3, unit: 'atr' } },
  { key: 'atr3', label: '停損 3 倍波動、移動停利 5 倍', set: { sl: 3, tp: 0, trail: 5, unit: 'atr' } }
];
const sigLabel = s => s.type === 'combo' ? comboLabel(s) : ({ ma: '均線交叉 ' + s.fast + '/' + s.slow, kd: 'KD 交叉', rsi: 'RSI 超買超賣', macd: 'MACD 交叉' }[s.type]);
function candidates() {
  const sigs = [{ type: 'ma', fast: 5, slow: 20 }, { type: 'ma', fast: 10, slow: 30 }, { type: 'ma', fast: 20, slow: 60 }, { type: 'kd' }, { type: 'rsi' }, { type: 'macd' }];
  const inds = ['ma', 'kd', 'rsi', 'macd'];
  for (let mask = 1; mask < 16; mask++) { const use = inds.filter((_, k) => mask & (1 << k)); if (use.length < 2) continue; for (let need = Math.ceil((use.length + 1) / 2); need <= use.length; need++) sigs.push({ type: 'combo', use, need, fast: 5, slow: 20 }); }
  const out = [];
  for (const sg of sigs) for (const dir of ['long', 'both']) for (const st of STOPS) out.push({ sig: sg, dir, stop: st });
  return out;
}
const r2 = x => Math.round(x * 100) / 100;

/* opt.sigFn(bars, i, 目前方向) 可以換成自訂的訊號（回傳 'buy'、'sell'、'exit' 或 null）；opt.since（YYYYMMDD）會另外算出那天之後的損益 */
function simulate(bars, s0, id, cfg, opt) {
  opt = opt || {};
  const m = 'fut', s = Object.assign({}, DEF, s0, { id, market: m, on: true, dayLoss: 0, dayTrades: 0, flat: false, night: true, noEntry: '', pauseNew: false });
  const S = { acct: {}, sym: {}, q: {}, errors: {}, events: [] }; S.acct[m] = Core.newAccount(+cfg.init.fut || 0);
  const byId = {}; byId[id] = s; const T = makeTrader(cfg, S, DAY, byId), a = S.acct[m], ss = S.sym[id] = {}, sp = T.spec(m, id);
  const seen = new Set(), st = { n: 0, wins: 0, gain: 0, loss: 0, long: 0, short: 0 };
  const collect = () => { for (let k = a.trades.length - 1; k >= 0; k--) { const t = a.trades[k]; if (seen.has(t)) break; seen.add(t); if (t.pnl == null) continue;
    st.n++; if (t.pnl > 0) { st.wins++; st.gain += t.pnl; } else st.loss -= t.pnl; if (t.side < 0) st.long += t.pnl; else st.short += t.pnl; } };
  let peak = a.cash0, maxDD = 0, pend = null, pendAtr = null, sinceEq = null; const eq = [], years = {}; let yPrev = a.cash0, yCur = null;
  for (let i = WARM; i < bars.length; i++) {
    const b = bars[i], win = bars.slice(Math.max(0, i - WIN + 1), i + 1), L = win.length - 1;
    /* 換月：持有部位要平掉舊合約、買進新合約，多付一次來回的成本 */
    if (b.roll && T.posOf(m, id)) { const q = Math.abs(T.posOf(m, id).qty); let c = 0; for (const side of [1, -1]) { const k = Core.costs(sp, side, b.o, q, cfg.fees); c += k.fee + k.tax + (+cfg.slipPts || 0) * sp.mult * q; } a.cash -= c; a.fees += c; }
    if (pend) { ss.atrNow = pendAtr; S.q[id] = { last: b.o }; const p0 = T.posOf(m, id);
      if (pend === 'exit') { if (p0) T.order(m, id, -Math.sign(p0.qty), Math.abs(p0.qty), b.o, b.t + OPEN, '規則出場'); } else T.actOn(m, s, ss, pend, b.o, b.t + OPEN, true);
      pend = null; collect(); }
    T.riskBar(m, s, b, ss); collect();
    S.q[id] = { last: b.c };
    if (!(ss.cool && b.t < ss.cool)) { const pc = T.posOf(m, id), sig = opt.sigFn ? opt.sigFn(bars, i, pc ? Math.sign(pc.qty) : 0) : Core.signal(win, L, s, null); if (sig) { pend = sig; pendAtr = Core.atr(win, 14, L); } }
    const e = T.equity(m); if (opt.since && sinceEq == null && b.d >= opt.since) sinceEq = eq.length ? eq[eq.length - 1] : a.cash0; if (e > peak) peak = e; const dd = peak > 0 ? (peak - e) / peak : 0; if (dd > maxDD) maxDD = dd; eq.push(e);
    const y = b.d.slice(0, 4); if (yCur && y !== yCur) { years[yCur] = Math.round(eq[eq.length - 2] - yPrev); yPrev = eq[eq.length - 2]; } yCur = y;
  }
  const end = eq.length ? eq[eq.length - 1] : a.cash0; if (yCur) years[yCur] = Math.round(end - yPrev);
  const step = Math.max(1, Math.ceil(eq.length / 160)), curve = []; for (let i = 0; i < eq.length; i += step) curve.push(Math.round(eq[i] - a.cash0)); curve.push(Math.round(end - a.cash0));
  const pe = T.posOf(m, id), endState = { dir: pe ? Math.sign(pe.qty) : 0, avg: pe ? pe.avg : null, pend, cool: !!(ss.cool && bars.length && bars[bars.length - 1].t < ss.cool), sincePnl: sinceEq == null ? null : Math.round(end - sinceEq) };
  return { end: endState, pnl: Math.round(end - a.cash0), ret: r2((end / a.cash0 - 1) * 100), maxDD: r2(maxDD * 100), trades: st.n, win: st.n ? Math.round(st.wins / st.n * 100) : null, pf: st.loss > 0 ? r2(st.gain / st.loss) : null,
    long: Math.round(st.long), short: Math.round(st.short), fees: Math.round(a.fees), years, curve, bust: !!(S.errors[id] && /保證金/.test(S.errors[id])) };
}
/* 對照組：第一天買進一口、一路抱到最後（含每月換月成本） */
function buyHold(bars, id, cfg) {
  const sp = { id, market: 'fut', mult: FUT[id].mult }, init = +cfg.init.fut || 0, o0 = bars[WARM].o, cost = side => { const k = Core.costs(sp, side, o0, 1, cfg.fees); return k.fee + k.tax + (+cfg.slipPts || 0) * sp.mult; };
  let cash = init - cost(1), peak = init, maxDD = 0, yPrev = init, yCur = null, last = init; const years = {}, eq = [];
  for (let i = WARM; i < bars.length; i++) {
    const b = bars[i]; if (b.roll && i > WARM) cash -= cost(1) + cost(-1);
    const e = cash + (b.c - o0) * sp.mult; if (e > peak) peak = e; const dd = (peak - e) / peak; if (dd > maxDD) maxDD = dd; eq.push(e);
    const y = b.d.slice(0, 4); if (yCur && y !== yCur) { years[yCur] = Math.round(last - yPrev); yPrev = last; } yCur = y; last = e;
  }
  years[yCur] = Math.round(last - yPrev);
  const step = Math.max(1, Math.ceil(eq.length / 160)), curve = []; for (let i = 0; i < eq.length; i += step) curve.push(Math.round(eq[i] - init)); curve.push(Math.round(last - init));
  return { pnl: Math.round(last - init), ret: r2((last / init - 1) * 100), maxDD: r2(maxDD * 100), years, curve };
}

function study(H, cfg, opt) {
  opt = opt || {}; const id = opt.id || 'TMF';
  const { bars, rolls } = continuous(H.fut);
  if (bars.length < WARM + 250) throw new Error('日線資料不足（只有 ' + bars.length + ' 天）');
  const cut = WARM + Math.floor((bars.length - WARM) * 2 / 3), isBars = bars.slice(0, cut), oosBars = bars.slice(cut - WARM);
  const bench = buyHold(bars, id, cfg), bIs = buyHold(isBars, id, cfg), bOos = buyHold(oosBars, id, cfg);
  bench.is = bIs.ret; bench.oos = bOos.ret; bench.score = bench.maxDD > 0 ? r2(bench.ret / bench.maxDD) : 0;
  const live = (cfg.symbols || []).find(x => x.market === 'fut' && x.id === id) || {};
  const sameSig = (a, b) => a.type === b.type && (a.type !== 'ma' && a.type !== 'combo' || (+a.fast === +(b.fast || DEF.fast) && +a.slow === +(b.slow || DEF.slow))) && (a.type !== 'combo' || (JSON.stringify(a.use) === JSON.stringify(b.use || []) && +a.need === +b.need));
  const rows = candidates().map(c => {
    const s = Object.assign({}, c.sig, c.stop.set, { dir: c.dir });
    const full = simulate(bars, s, id, cfg), a = simulate(isBars, s, id, cfg), z = simulate(oosBars, s, id, cfg);
    const ys = Object.keys(full.years), posY = ys.filter(y => full.years[y] > 0).length;
    return { label: sigLabel(Object.assign({}, DEF, c.sig)), dir: c.dir, stop: c.stop.key, pnl: full.pnl, ret: full.ret, maxDD: full.maxDD, trades: full.trades, win: full.win, pf: full.pf, long: full.long, short: full.short,
      is: a.ret, oos: z.ret, years: full.years, posY, nY: ys.length, bust: full.bust, score: full.maxDD > 0 ? r2(full.ret / full.maxDD) : 0,
      ok: a.ret > 0 && z.ret > 0 && full.trades >= 30, cur: sameSig(c.sig, live) && c.dir === (live.dir || 'long'), curve: full.curve };
  });
  rows.forEach(r => { r.beat = r.ok && r.score > bench.score; });
  rows.sort((x, y) => (y.ok - x.ok) || (y.score - x.score));
  const med = a => { const b = a.slice().sort((x, y) => x - y); return b.length ? b[Math.floor(b.length / 2)] : 0; };
  const grp = f => { const g = rows.filter(f); return { n: g.length, pos: g.filter(r => r.ret > 0).length, ok: g.filter(r => r.ok).length, beat: g.filter(r => r.beat).length, medRet: med(g.map(r => r.ret)), medDD: med(g.map(r => r.maxDD)), medOos: med(g.map(r => r.oos)), shortPos: g.filter(r => r.short > 0).length }; };
  const keep = new Set(rows.slice(0, 12).concat(rows.filter(r => r.cur)));
  rows.forEach((r, i) => { r.rank = i + 1; if (i > 2 && !r.cur) delete r.curve; });
  const di = Object.keys(H.idx || {}).sort(), i0 = di.find(d => d >= bars[WARM].d), i1 = di[di.length - 1];
  return { updated: opt.now || Date.now(), id, name: FUT[id].name, mult: FUT[id].mult, init: +cfg.init.fut || 0, src: H.src, from: bars[WARM].d, to: bars[bars.length - 1].d, days: bars.length - WARM, split: bars[cut].d,
    rolls: rolls.length, rollSum: rolls.reduce((x, r) => x + r.delta, 0), first: bars[WARM].raw, last: bars[bars.length - 1].raw,
    idx: i0 && i1 ? { from: i0, to: i1, a: H.idx[i0][3], b: H.idx[i1][3] } : null,
    cost: { fee: (cfg.fees.futFeeBy && cfg.fees.futFeeBy[id]) || cfg.fees.futFee, slip: +cfg.slipPts || 0 },
    bench, stops: STOPS.map(s => ({ key: s.key, label: s.label })), all: grp(() => true), longOnly: grp(r => r.dir === 'long'), both: grp(r => r.dir === 'both'),
    rank: rows.filter(r => keep.has(r)), table: rows.map(r => [r.label, r.dir, r.stop, r.ret, r.maxDD, r.is, r.oos, r.trades, r.short, r.ok ? 1 : 0, r.beat ? 1 : 0]) };
}
module.exports = { parseFut, parseIdx, fetchAll, continuous, simulate, buyHold, study, candidates };

if (require.main === module) {
  const mode = process.argv[2], hp = process.argv[3] || 'data/histD.json';
  let H = null; try { H = JSON.parse(fs.readFileSync(hp, 'utf8')); } catch (e) {}
  (async () => {
    if (mode === 'fetch') {
      H = await fetchAll({ hist: H }); const nf = Object.keys(H.fut).length, ni = Object.keys(H.idx).length;
      console.log('期貨日線', nf, '天、加權指數', ni, '天；本次下載', JSON.stringify(H.fetched), H.errors.length ? '；失敗 ' + H.errors.join('、') : '');
      if (nf < 200) throw new Error('期貨日線下載失敗');
      fs.writeFileSync(hp, JSON.stringify(H));
    } else if (mode === 'study') {
      if (!H) throw new Error('找不到 ' + hp);
      const cfg = JSON.parse(fs.readFileSync(process.argv[5] || 'config.json', 'utf8')), R = study(H, cfg);
      /* Claude 判斷規則的回測（含法人籌碼）；籌碼檔不存在或失敗都不影響上面的結果 */
      try { let HC = null; try { HC = JSON.parse(fs.readFileSync(require('path').join(require('path').dirname(hp), 'histC.json'), 'utf8')); } catch (e) {} const RU = require('./rules.js'), dir0 = require('path').dirname(hp); R.rules = RU.study(H, HC, cfg);
        /* BTC 與 0050 的價格規則：BTC 用幣安日 K（多年），0050 用引擎已累積的日 K（不到一年半就只給目前判定） */
        R.rulesX = {}; try { const HX = JSON.parse(fs.readFileSync(dir0 + '/histX.json', 'utf8')); R.rulesX.BTCUSDT = RU.studyGeneric(RU.toBars(HX.BTCUSDT), 'BTCUSDT', 0.0012); } catch (e) {}
        try { const ST = JSON.parse(fs.readFileSync(dir0 + '/state.json', 'utf8')), b = (ST.bars && ST.bars['0050']) || []; if (b.length > 1 && b[b.length - 1].t - b[b.length - 2].t >= 86400) R.rulesX['0050'] = RU.studyGeneric(RU.toBars(b.map(x => [x.t, x.o, x.h, x.l, x.c])), '0050', 0.003); } catch (e) {} console.log('規則回測', R.rules.variants.map(v => v.key + '/' + v.dir + ' ' + v.ret + '%').join('、')); } catch (e) { console.log('規則回測失敗：' + e.message); }
      fs.writeFileSync(process.argv[4] || 'data/daily.json', JSON.stringify(R));
      console.log(R.from, '→', R.to, R.days, '天；抱著不動', R.bench.ret + '%（回撤 ' + R.bench.maxDD + '%）');
      R.rank.slice(0, 8).forEach(r => console.log(r.rank, r.label, r.dir, r.stop, r.ret + '%', '回撤 ' + r.maxDD + '%', '前段 ' + r.is + '%', '後段 ' + r.oos + '%', r.ok ? '通過' : ''));
    } else throw new Error('用法：node engine/daily.js fetch|study ...');
  })().catch(e => { console.error(e); process.exit(1); });
}
