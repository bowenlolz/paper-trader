'use strict';
/* Claude 判斷規則（可回測的部分）。把「看大方向 → 等短線轉強 → 用法人籌碼確認 → 設停損」寫成固定規則，
   用十年日線加上期交所的法人籌碼回測；實盤時每次判斷也會對照這套規則，記錄有沒有照做。
   node engine/rules.js fetch <histC.json>     回補三大法人臺股期貨未平倉、選擇權 Put/Call 比（十年）
   規則（日 K，收盤判斷、隔天開盤成交）：
   　多方：收盤 > 20 日均線 且 20 日均線 > 60 日均線；空方相反；其餘不做。
   　進場：方向成立，且收盤站上（跌破）5 日均線、KD 的 K 在 D 之上（之下），再加上所選的籌碼確認。
   　籌碼確認：外資臺股期貨淨未平倉近 3 個交易日沒有往反方向增加；Put/Call 未平倉比不低於（不高於）自己的 20 日平均。
   　出場：收盤跌破（站上）20 日均線，或碰到進場時 2 倍波動（ATR14）的停損。新聞判斷無法回測，不在規則內。 */
const fs = require('fs');
const Core = require('./core.js');
const D = require('./daily.js');
const X = require('./context.js');
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const pad = n => String(n).padStart(2, '0'), r2 = x => Math.round(x * 100) / 100;
const VARIANTS = [{ key: 'p', name: '只看價格', f: 0, c: 0 }, { key: 'f', name: '價格＋外資期貨', f: 1, c: 0 }, { key: 'c', name: '價格＋Put/Call 比', f: 0, c: 1 }, { key: 'fc', name: '價格＋外資期貨＋Put/Call 比', f: 1, c: 1 }];
/* 實盤對照用的版本。原本事先指定為「價格＋外資期貨＋Put/Call 比、多空都做」；2026-12-20 使用者看過八個版本的回測後，
   指定改用「價格＋外資期貨、只做多」。這是看過結果才選的，它的回測數字會偏樂觀，之後要以實盤紀錄為準 */
const OFFICIAL = { key: 'f', dir: 'long' };
const STOP = { unit: 'atr', sl: 2, tp: 0, trail: 0 };

/* ---------- 籌碼回補 ---------- */
async function post(f, url, ref, body) { const ac = new AbortController(), t = setTimeout(() => ac.abort(), 30000);
  try { const r = await f(url, { method: 'POST', signal: ac.signal, headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded', Referer: ref }, body }); if (!r.ok) throw new Error('HTTP ' + r.status); return new TextDecoder('big5').decode(await r.arrayBuffer()); } finally { clearTimeout(t); } }
const q = (y, m, d) => encodeURIComponent(y + '/' + pad(m) + '/' + pad(d));
async function fetchChips(opt) {
  const f = opt.fetch || fetch, gap = opt.gap == null ? 1 : opt.gap, now = new Date((opt.now || Date.now()) + 8 * 3600e3), years = opt.years || 10;
  const H = opt.hist && opt.hist.inst ? opt.hist : { inst: {}, pcr: {} };
  const y1 = now.getUTCFullYear(), m1 = now.getUTCMonth() + 1, months = [];
  for (let k = years * 12 + 5; k >= 0; k--) { const d = new Date(Date.UTC(y1, m1 - 1 - k, 1)); months.push([d.getUTCFullYear(), d.getUTCMonth() + 1]); }
  const lastOf = o => Object.keys(o).sort().pop() || '', have = (o, ym) => Object.keys(o).some(d => d.slice(0, 6) === ym);
  const lp = lastOf(H.pcr).slice(0, 6), li = lastOf(H.inst).slice(0, 6), t0 = Date.now(), budget = opt.budgetMs || 11 * 60000, errs = []; let n = 0; H.partial = false;
  H.empty = H.empty || {}; // 查過確定沒有資料的月份（太早期），之後不再重查
  for (const [y, m] of months) {
    if (Date.now() - t0 > budget) { H.partial = true; break; }
    const ym = y + pad(m), isNow = y === y1 && m === m1, last = isNow ? now.getUTCDate() : new Date(Date.UTC(y, m, 0)).getUTCDate();
    if (!(ym < lp && (have(H.pcr, ym) || H.empty['p' + ym]))) {
      try { const o = X.parsePcr(await post(f, 'https://www.taifex.com.tw/cht/3/pcRatioDown', 'https://www.taifex.com.tw/cht/3/pcRatio', 'queryStartDate=' + q(y, m, 1) + '&queryEndDate=' + q(y, m, last))); Object.assign(H.pcr, o); if (!Object.keys(o).length && !isNow) H.empty['p' + ym] = 1; n++; } catch (e) { errs.push('PCR ' + ym + '：' + e.message); }
      await sleep(1500 * gap);
    }
    if (!(ym < li && (have(H.inst, ym) || H.empty['i' + ym]))) {
      /* 這支查詢的結束日不能晚於最新資料日：當月用 Put/Call 比的最新日期當結束日 */
      const pm = Object.keys(H.pcr).filter(d => d.slice(0, 6) === ym).sort().pop(), end = isNow ? (pm ? +pm.slice(6, 8) : 0) : last;
      if (end) { try { const o = X.parseFutInst(await post(f, 'https://www.taifex.com.tw/cht/3/futContractsDateDown', 'https://www.taifex.com.tw/cht/3/futContractsDate', 'queryStartDate=' + q(y, m, 1) + '&queryEndDate=' + q(y, m, end) + '&commodityId=TXF'));
        for (const d in o) H.inst[d] = { f: o[d].f, t: o[d].t, d: o[d].d }; if (!Object.keys(o).length && !isNow) H.empty['i' + ym] = 1; n++; } catch (e) { errs.push('法人 ' + ym + '：' + (/abort/i.test(e.message) ? '連線逾時' : e.message)); } }
      await sleep(2500 * gap);
    }
  }
  H.built = opt.now || Date.now(); H.errors = errs.slice(-12); H.fetched = n; H.src = '期交所：三大法人－區分各期貨契約（臺股期貨）、臺指選擇權 Put/Call 比';
  return H;
}

/* ---------- 規則 ---------- */
/* 先把每根日 K 需要的數值算好（均線、KD、對齊日期的籌碼） */
function prepare(bars, chips) {
  const cl = bars.map(b => b.c), ma5 = Core.sma(cl, 5), ma20 = Core.sma(cl, 20), ma60 = Core.sma(cl, 60), kd = Core.kd(bars, 9), K = kd.K || kd.k, Dv = kd.D || kd.d;
  const inst = (chips && chips.inst) || {}, pcr = (chips && chips.pcr) || {};
  const f = bars.map(b => (inst[b.d] && inst[b.d].f != null ? inst[b.d].f : null)), p = bars.map(b => (pcr[b.d] && pcr[b.d].oi != null ? pcr[b.d].oi : null));
  /* 外資淨未平倉近 3 個交易日的變化；Put/Call 比與自己前 20 個交易日平均的差 */
  const f3 = f.map((v, i) => (v != null && i >= 3 && f[i - 3] != null ? v - f[i - 3] : null));
  const pAvg = p.map((v, i) => { let s = 0, n = 0; for (let k = i - 20; k < i; k++) if (k >= 0 && p[k] != null) { s += p[k]; n++; } return n >= 10 ? s / n : null; });
  return { cl, ma5, ma20, ma60, K, Dv, f, f3, p, pAvg };
}
/* 這根 K 線收盤後規則的各項條件 */
function conds(P, i, v) {
  const C = P.cl[i], m5 = P.ma5[i], m20 = P.ma20[i], m60 = P.ma60[i]; if (m60 == null || P.K[i] == null) return null;
  const up = C > m20 && m20 > m60, dn = C < m20 && m20 < m60;
  const chip = d => { let ok = true; if (v.f && P.f3[i] != null) ok = ok && d * P.f3[i] >= 0; if (v.c && P.p[i] != null && P.pAvg[i] != null) ok = ok && d * (P.p[i] - P.pAvg[i]) >= 0; return ok; };
  return { C, m5, m20, m60, K: P.K[i], D: P.Dv[i], up, dn, trigL: C > m5 && P.K[i] > P.Dv[i], trigS: C < m5 && P.K[i] < P.Dv[i], chipL: chip(1), chipS: chip(-1), f3: P.f3[i], p: P.p[i], pAvg: P.pAvg[i], f: P.f[i] };
}
function ruleSig(P, i, v, both, cur) {
  const c = conds(P, i, v); if (!c) return null;
  const goL = c.up && c.trigL && c.chipL, goS = both && c.dn && c.trigS && c.chipS;
  if (cur > 0) return c.C < c.m20 ? (goS ? 'sell' : 'exit') : null;
  if (cur < 0) return c.C > c.m20 ? (goL ? 'buy' : 'exit') : null;
  return goL ? 'buy' : goS ? 'sell' : null;
}
function run(bars, chips, cfg, v, dir, opt) {
  const P = prepare(bars, chips), both = dir === 'both';
  return D.simulate(bars, Object.assign({ type: 'ai', dir }, STOP), (opt && opt.id) || 'TMF', cfg, Object.assign({ sigFn: (b, i, cur) => ruleSig(P, i, v, both, cur) }, opt || {}));
}
const ymdOf = ms => new Date(ms + 8 * 3600e3).toISOString().slice(0, 10).replace(/-/g, '');

function study(H, HC, cfg) {
  const { bars } = D.continuous(H.fut), WARM = 80, cut = WARM + Math.floor((bars.length - WARM) * 2 / 3), isB = bars.slice(0, cut), oosB = bars.slice(cut - WARM);
  const since = cfg.aiSince ? ymdOf(cfg.aiSince) : null, bench = D.buyHold(bars, 'TMF', cfg), rows = [];
  for (const v of VARIANTS) for (const dir of ['both', 'long']) {
    const full = run(bars, HC, cfg, v, dir, { since }), a = run(isB, HC, cfg, v, dir), z = run(oosB, HC, cfg, v, dir), off = v.key === OFFICIAL.key && dir === OFFICIAL.dir, ys = Object.keys(full.years);
    rows.push({ key: v.key, name: v.name, dir, official: off, ret: full.ret, pnl: full.pnl, maxDD: full.maxDD, trades: full.trades, win: full.win, pf: full.pf, long: full.long, short: full.short, is: a.ret, oos: z.ret,
      posY: ys.filter(y => full.years[y] > 0).length, nY: ys.length, score: full.maxDD > 0 ? r2(full.ret / full.maxDD) : 0, years: off ? full.years : undefined, curve: off ? full.curve : undefined, sincePnl: off ? full.end.sincePnl : undefined });
  }
  const cd = Object.keys((HC && HC.inst) || {}).sort(), pd = Object.keys((HC && HC.pcr) || {}).sort(), inBars = arr => bars.filter(b => b.d >= bars[WARM].d && arr.indexOf(b.d) >= 0).length;
  return { updated: Date.now(), from: bars[WARM].d, to: bars[bars.length - 1].d, split: bars[cut].d, official: OFFICIAL, stop: STOP, variants: rows,
    bench: { ret: bench.ret, maxDD: bench.maxDD, score: bench.maxDD > 0 ? r2(bench.ret / bench.maxDD) : 0 },
    chips: { instFrom: cd[0] || null, instTo: cd[cd.length - 1] || null, instDays: inBars(cd), pcrFrom: pd[0] || null, pcrDays: inBars(pd), days: bars.length - WARM, partial: !!(HC && HC.partial) },
    since, now: verdict(H, HC, cfg) };
}
/* 規則現在的狀態：照規則走到最新一根日 K，應該持有什麼、明天開盤要不要動作 */
function verdict(H, HC, cfg) {
  const all = D.continuous(H.fut).bars, bars = all.slice(-420); if (bars.length < 150) return null;
  const v = VARIANTS.find(x => x.key === OFFICIAL.key), both = OFFICIAL.dir === 'both', r = run(bars, HC, cfg, v, OFFICIAL.dir), P = prepare(bars, HC), L = bars.length - 1, c = conds(P, L, v);
  const dir = r.end.dir, pend = r.end.pend, target = pend === 'buy' ? 1 : pend === 'sell' ? -1 : pend === 'exit' ? 0 : dir, sg = x => (x == null ? '無資料' : (x > 0 ? '+' : '') + Math.round(x * 10) / 10), n0 = x => Math.round(x);
  const why = [];
  if (c) { why.push('大方向：收盤 ' + n0(c.C) + '、20 日均 ' + n0(c.m20) + '、60 日均 ' + n0(c.m60) + ' → ' + (c.up ? '多方' : c.dn ? '空方' : '不明確，不進場'));
    why.push('短線：5 日均 ' + n0(c.m5) + '、K ' + n0(c.K) + ' / D ' + n0(c.D) + ' → ' + (c.trigL ? '轉強' : c.trigS ? '轉弱' : '沒有明確轉向'));
    if (v.f) why.push('外資臺股期貨淨未平倉 ' + sg(c.f) + ' 口，近 3 日變化 ' + sg(c.f3) + ' → ' + (c.f3 == null ? '無資料（不列入）' : c.f3 > 0 ? '偏多方' : c.f3 < 0 ? '偏空方' : '持平'));
    if (v.c) why.push('Put/Call 未平倉比 ' + sg(c.p) + '%，20 日平均 ' + sg(c.pAvg) + '% → ' + (c.p == null || c.pAvg == null ? '無資料（不列入）' : c.p >= c.pAvg ? '偏多方' : '偏空方')); }
  if (r.end.cool) why.push('剛停損出場，冷卻中暫不進場');
  const nm = x => (x > 0 ? '做多' : x < 0 ? '放空' : '空手');
  return { date: bars[L].d, dir, target, signal: pend || null, both, name: v.name + '、' + (both ? '多空都做' : '只做多'), text: '規則版本「' + v.name + '、' + (both ? '多空都做' : '只做多（不放空）') + '」。規則目前部位：' + nm(dir) + (pend ? '；下一個交易日開盤要' + (pend === 'exit' ? '出場' : pend === 'buy' ? '做多' : '放空') : '；沒有新訊號') + '。規則的目標部位是「' + nm(target) + '」', why, avg: r.end.avg,
    stopNote: '規則停損為進場時 2 倍日線波動（ATR14）', chipsTo: Object.keys((HC && HC.inst) || {}).sort().pop() || null };
}
module.exports = { VARIANTS, OFFICIAL, fetchChips, prepare, conds, ruleSig, run, study, verdict };

if (require.main === module) {
  const hp = process.argv[3] || 'data/histC.json'; let H = null; try { H = JSON.parse(fs.readFileSync(hp, 'utf8')); } catch (e) {}
  if (process.argv[2] !== 'fetch') { console.error('用法：node engine/rules.js fetch <histC.json>'); process.exit(1); }
  fetchChips({ hist: H }).then(R => { fs.writeFileSync(hp, JSON.stringify(R));
    console.log('法人期貨', Object.keys(R.inst).length, '天、Put/Call 比', Object.keys(R.pcr).length, '天；本次查詢', R.fetched, '次', R.partial ? '（時間用完，下次接著補）' : '', R.errors.length ? '；失敗 ' + R.errors.join('、') : ''); })
    .catch(e => { console.error('籌碼回補失敗（不影響其他工作）：', e.message); });
}
