/* ===== Core：指標、策略訊號、模擬帳戶（純函式，可單獨測試） ===== */
const Core = (function () {
  'use strict';
  const nulls = n => new Array(n).fill(null);

  function sma(v, n) {
    const o = nulls(v.length); let s = 0;
    for (let i = 0; i < v.length; i++) {
      s += v[i]; if (i >= n) s -= v[i - n];
      if (i >= n - 1) o[i] = s / n;
    }
    return o;
  }
  function ema(v, n) {
    const o = nulls(v.length); const k = 2 / (n + 1); let e = null, s = 0, c = 0;
    for (let i = 0; i < v.length; i++) {
      const x = v[i]; if (x == null) continue;
      if (e === null) { s += x; c++; if (c === n) { e = s / n; o[i] = e; } }
      else { e = x * k + e * (1 - k); o[i] = e; }
    }
    return o;
  }
  function rsi(v, n) {
    const o = nulls(v.length); if (v.length <= n) return o;
    let g = 0, l = 0;
    for (let i = 1; i <= n; i++) { const d = v[i] - v[i - 1]; if (d > 0) g += d; else l -= d; }
    g /= n; l /= n;
    const val = () => (l === 0 ? (g === 0 ? 50 : 100) : 100 - 100 / (1 + g / l));
    o[n] = val();
    for (let i = n + 1; i < v.length; i++) {
      const d = v[i] - v[i - 1];
      g = (g * (n - 1) + Math.max(d, 0)) / n; l = (l * (n - 1) + Math.max(-d, 0)) / n;
      o[i] = val();
    }
    return o;
  }
  function kd(bars, n) {
    const K = nulls(bars.length), D = nulls(bars.length); let k = 50, d = 50;
    for (let i = n - 1; i < bars.length; i++) {
      let hh = -Infinity, ll = Infinity;
      for (let j = i - n + 1; j <= i; j++) { if (bars[j].h > hh) hh = bars[j].h; if (bars[j].l < ll) ll = bars[j].l; }
      const rsv = hh === ll ? 50 : (bars[i].c - ll) / (hh - ll) * 100;
      k = k * 2 / 3 + rsv / 3; d = d * 2 / 3 + k / 3; K[i] = k; D[i] = d;
    }
    return { K, D };
  }
  /* 平均真實區間（ATR）：最近 n 根 K 棒的平均波動幅度，取第 i 根當下的值 */
  function atr(bars, n, i) {
    if (i == null) i = bars.length - 1; if (i < n) return null; let sum = 0;
    for (let j = i - n + 1; j <= i; j++) { const b = bars[j], pc = bars[j - 1].c; sum += Math.max(b.h - b.l, Math.abs(b.h - pc), Math.abs(b.l - pc)); }
    return sum / n;
  }
  function macd(c) {
    const a = ema(c, 12), b = ema(c, 26);
    const dif = c.map((_, i) => (a[i] != null && b[i] != null ? a[i] - b[i] : null));
    return { dif, sig: ema(dif, 9) };
  }

  /* 依名稱取指標序列：close vol maN rsi k d dif macd chg */
  function indicators(bars, s, ref) {
    const c = bars.map(b => b.c); const cache = {};
    return function get(key) {
      if (cache[key]) return cache[key];
      if (key === 'close') cache[key] = c;
      else if (key === 'vol') cache[key] = bars.map(b => b.v);
      else if (/^ma\d+$/.test(key)) cache[key] = sma(c, Math.max(1, +key.slice(2)));
      else if (key === 'rsi') cache[key] = rsi(c, Math.max(2, +s.rsiN || 14));
      else if (key === 'k' || key === 'd') { const x = kd(bars, 9); cache.k = x.K; cache.d = x.D; }
      else if (key === 'dif' || key === 'macd') { const x = macd(c); cache.dif = x.dif; cache.macd = x.sig; }
      else if (key === 'chg') cache[key] = c.map(x => (ref ? (x - ref) / ref * 100 : null));
      else cache[key] = nulls(bars.length);
      return cache[key];
    };
  }

  /* 在第 i 根「已收盤」K 棒上判斷訊號，回傳 'buy' | 'sell' | null */
  function signal(bars, i, s, ref) {
    if (i < 1 || i >= bars.length) return null;
    const g = indicators(bars, s, ref);
    const ok = (a, b) => a[i - 1] != null && b[i - 1] != null && a[i] != null && b[i] != null;
    const xup = (a, b) => ok(a, b) && a[i - 1] <= b[i - 1] && a[i] > b[i];
    const xdn = (a, b) => ok(a, b) && a[i - 1] >= b[i - 1] && a[i] < b[i];
    const cond = cd => {
      const a = g(cd.l); const b = cd.r === 'num' ? a.map(() => +cd.rv) : g(cd.r);
      if (a[i] == null || b[i] == null) return false;
      if (cd.op === '>') return a[i] > b[i];
      if (cd.op === '<') return a[i] < b[i];
      if (cd.op === 'xup') return xup(a, b);
      if (cd.op === 'xdn') return xdn(a, b);
      return false;
    };
    switch (s.type) {
      case 'ma': {
        const f = g('ma' + s.fast), sl = g('ma' + s.slow);
        return xup(f, sl) ? 'buy' : xdn(f, sl) ? 'sell' : null;
      }
      case 'rsi': {
        const r = g('rsi')[i]; if (r == null) return null;
        return r < s.rsiLo ? 'buy' : r > s.rsiHi ? 'sell' : null;
      }
      case 'kd': {
        const K = g('k'), D = g('d');
        if (xup(K, D) && Math.min(K[i - 1], K[i]) < s.kdLo) return 'buy';
        if (xdn(K, D) && Math.max(K[i - 1], K[i]) > s.kdHi) return 'sell';
        return null;
      }
      case 'macd': {
        const a = g('dif'), b = g('macd');
        return xup(a, b) ? 'buy' : xdn(a, b) ? 'sell' : null;
      }
      case 'combo': {
        /* 綜合策略：每個指標各投一票（偏多或偏空），同方向的票數剛達到門檻的那一根才進場 */
        const use = Array.isArray(s.use) && s.use.length ? s.use : ['ma', 'kd', 'rsi', 'macd'];
        const need = Math.max(1, Math.min(use.length, Math.round(+s.need) || use.length));
        /* 回傳 [偏多票數, 偏空票數]；資料不足時回傳 null */
        const votes = j => {
          let up = 0, dn = 0;
          for (const u of use) {
            let a, b;
            if (u === 'ma') { a = g('ma' + s.fast)[j]; b = g('ma' + s.slow)[j]; }
            else if (u === 'kd') { a = g('k')[j]; b = g('d')[j]; }
            else if (u === 'rsi') { a = g('rsi')[j]; b = 50; }
            else if (u === 'macd') { a = g('dif')[j]; b = g('macd')[j]; }
            else continue;
            if (a == null || b == null) return null;
            if (a > b) up++; else if (a < b) dn++;
          }
          return [up, dn];
        };
        const v1 = votes(i), v0 = votes(i - 1); if (!v1 || !v0) return null;
        return v1[0] >= need && v0[0] < need ? 'buy' : v1[1] >= need && v0[1] < need ? 'sell' : null;
      }
      case 'custom': {
        const b = cond(s.buy), se = cond(s.sell);
        return b && !se ? 'buy' : se && !b ? 'sell' : null;
      }
    }
    return null;
  }

  function newAccount(cash) { return { cash0: cash, cash: cash, pos: {}, trades: [], realized: 0, fees: 0, eq: [] }; }

  /* 交易成本。side: +1 買 / -1 賣 */
  function costs(spec, side, price, qty, f) {
    const notional = price * qty * spec.mult;
    if (spec.market === 'crypto') return { fee: notional * f.cryptoRate, tax: 0 };
    if (spec.market === 'tw') {
      const fee = Math.max(f.twMin, Math.floor(notional * f.twRate * f.twDisc));
      const tax = side < 0 ? Math.floor(notional * (spec.etf ? f.etfTax : f.twTax)) : 0;
      return { fee, tax };
    }
    const per = f.futFeeBy && f.futFeeBy[spec.id] != null ? +f.futFeeBy[spec.id] : f.futFee;
    return { fee: per * qty, tax: Math.round(notional * f.futTaxRate) };
  }

  /* 成交一筆。現貨扣/加現金；期貨只結算損益與費用，並檢查保證金 */
  function execute(acct, spec, side, qty, price, t, reason, f) {
    const p = acct.pos[spec.id] || { qty: 0, avg: 0 };
    const isFut = spec.market === 'fut';
    if (!(qty > 0) || !(price > 0)) return { ok: false, msg: '數量或價格無效' };
    if (!spec.short && side < 0) {
      if (p.qty <= 0) return { ok: false, msg: '沒有庫存可賣' };
      if (qty > p.qty) qty = p.qty;
    }
    const notional = price * qty * spec.mult;
    const { fee, tax } = costs(spec, side, price, qty, f);
    let closeQty = 0;
    if (p.qty !== 0 && Math.sign(p.qty) !== side) closeQty = Math.min(Math.abs(p.qty), qty);
    const openQty = qty - closeQty;
    let newQty = p.qty + side * qty;
    if (Math.abs(newQty) < 1e-10) newQty = 0;
    if (isFut) {
      if (openQty > 0 && Math.abs(newQty) * spec.margin > acct.cash) return { ok: false, msg: '保證金不足' };
    } else if (side > 0 && notional + fee > acct.cash + 1e-9) {
      return { ok: false, msg: '現金不足' };
    }
    let gross = null;
    if (closeQty > 0) gross = (price - p.avg) * closeQty * spec.mult * Math.sign(p.qty);
    if (isFut) acct.cash += (gross || 0) - fee - tax;
    else acct.cash += -side * notional - fee - tax;
    if (gross != null) acct.realized += gross;
    acct.fees += fee + tax;
    let avg = p.avg;
    if (newQty === 0) avg = 0;
    else if (openQty > 0 && closeQty === 0) avg = (Math.abs(p.qty) * p.avg + openQty * price) / (Math.abs(p.qty) + openQty);
    else if (openQty > 0 && closeQty > 0) avg = price;
    if (newQty === 0) delete acct.pos[spec.id]; else acct.pos[spec.id] = { qty: newQty, avg: avg };
    const tr = { t: t, id: spec.id, name: spec.name, side: side, qty: qty, price: price, fee: fee, tax: tax,
      pnl: gross == null ? null : gross - fee - tax, reason: reason || '' };
    acct.trades.push(tr);
    if (acct.trades.length > 500) acct.trades.shift();
    return { ok: true, trade: tr };
  }

  /* 權益。px(id) 回傳最新價，specOf(id) 回傳商品規格 */
  function equity(acct, market, px, specOf) {
    let e = acct.cash;
    for (const id in acct.pos) {
      const p = acct.pos[id]; const price = px(id); const sp = specOf(id);
      if (price == null) { if (market !== 'fut') e += p.qty * p.avg * sp.mult; continue; }
      e += market === 'fut' ? (price - p.avg) * p.qty * sp.mult : p.qty * price * sp.mult;
    }
    return e;
  }

  return { sma, ema, rsi, kd, macd, atr, indicators, signal, newAccount, costs, execute, equity };
})();
if (typeof module !== 'undefined') module.exports = Core;
