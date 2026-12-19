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
  /* 平均趨向指標（ADX）：衡量趨勢強度（0–100），數值越高代表趨勢越明確，低於 20 通常為盤整 */
  function adx(bars, n) {
    const p = Math.max(2, Math.round(+n || 14)), len = bars.length, o = nulls(len);
    if (len < p * 2) return o;
    const tr = new Array(len).fill(0), pdm = new Array(len).fill(0), mdm = new Array(len).fill(0);
    for (let i = 1; i < len; i++) {
      const b = bars[i], pb = bars[i - 1];
      tr[i] = Math.max(b.h - b.l, Math.abs(b.h - pb.c), Math.abs(b.l - pb.c));
      const up = b.h - pb.h, dn = pb.l - b.l;
      pdm[i] = up > dn && up > 0 ? up : 0;
      mdm[i] = dn > up && dn > 0 ? dn : 0;
    }
    let atrS = 0, pS = 0, mS = 0;
    for (let i = 1; i <= p; i++) { atrS += tr[i]; pS += pdm[i]; mS += mdm[i]; }
    const dx = nulls(len);
    for (let i = p; i < len; i++) {
      if (i > p) { atrS = atrS - atrS / p + tr[i]; pS = pS - pS / p + pdm[i]; mS = mS - mS / p + mdm[i]; }
      if (atrS > 0) {
        const pdi = 100 * pS / atrS, mdi = 100 * mS / atrS;
        dx[i] = (pdi + mdi) > 0 ? 100 * Math.abs(pdi - mdi) / (pdi + mdi) : 0;
      }
    }
    let dxSum = 0, dxCnt = 0;
    for (let i = p; i < p * 2; i++) if (dx[i] != null) { dxSum += dx[i]; dxCnt++; }
    if (dxCnt === p) {
      let val = dxSum / p; o[p * 2 - 1] = val;
      for (let i = p * 2; i < len; i++) {
        if (dx[i] != null) { val = (val * (p - 1) + dx[i]) / p; o[i] = val; }
      }
    }
    return o;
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
      case 'donchian': {
        /* 海龜通道突破：收盤創過去 donchEn 根新高做多、創過去 donchEn 根新低做空 */
        const en = Math.max(2, Math.round(+s.donchEn || 20));
        if (i < en) return null;
        let hh = -Infinity, ll = Infinity;
        for (let j = i - en; j < i; j++) { if (bars[j].h > hh) hh = bars[j].h; if (bars[j].l < ll) ll = bars[j].l; }
        if (bars[i].c > hh) return 'buy';
        if (bars[i].c < ll) return 'sell';
        return null;
      }
      case 'trend': {
        /* 嚴進寬出（均線結構）：多頭排列且站上短均線進多，空頭排列且跌破短均線進空（出場由 exitSignal 看跌破長均線） */
        const fN = Math.max(2, Math.round(+s.fast || 20)), sN = Math.max(fN + 1, Math.round(+s.slow || 60));
        const f = g('ma' + fN), sl = g('ma' + sN), c = bars[i].c;
        if (f[i] == null || sl[i] == null) return null;
        if (c > f[i] && f[i] > sl[i]) return 'buy';
        if (c < f[i] && f[i] < sl[i]) return 'sell';
        return null;
      }
      case 'custom': {
        const b = cond(s.buy), se = cond(s.sell);
        return b && !se ? 'buy' : se && !b ? 'sell' : null;
      }
    }
    return null;
  }

  /* 非對稱出場訊號（專用於海龜通道與嚴進寬出）：回傳 { exit: true, reason } 或 null */
  function exitSignal(bars, i, s, posQty) {
    if (!posQty || i < 1 || i >= bars.length) return null;
    if (s.type === 'donchian') {
      const ex = Math.max(2, Math.round(+s.donchEx || 10));
      if (i < ex) return null;
      let hh = -Infinity, ll = Infinity;
      for (let j = i - ex; j < i; j++) { if (bars[j].h > hh) hh = bars[j].h; if (bars[j].l < ll) ll = bars[j].l; }
      if (posQty > 0 && bars[i].c < ll) return { exit: true, reason: '海龜通道跌破 ' + ex + ' 根低點出場' };
      if (posQty < 0 && bars[i].c > hh) return { exit: true, reason: '海龜通道突破 ' + ex + ' 根高點回補' };
      return null;
    }
    if (s.type === 'trend') {
      const fN = Math.max(2, Math.round(+s.fast || 20)), sN = Math.max(fN + 1, Math.round(+s.slow || 60));
      const sl = sma(bars.map(b => b.c), sN)[i];
      if (sl == null) return null;
      if (posQty > 0 && bars[i].c < sl) return { exit: true, reason: '跌破結構均線 MA' + sN + ' 出場' };
      if (posQty < 0 && bars[i].c > sl) return { exit: true, reason: '站上結構均線 MA' + sN + ' 回補' };
      return null;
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
    } else if (side < 0 && openQty > 0 && openQty * price * spec.mult + fee > acct.cash + 1e-9) {
      return { ok: false, msg: '保證金不足' };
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

  /* 價格格式化（用於事件紀錄與顯示，避免浮點尾數如 45793.366841999996） */
  function fmtPrice(m, p) {
    if (p == null || !isFinite(p)) return '—';
    const dp = m === 'tw' ? 2 : m === 'fut' ? 0 : Math.abs(p) >= 100 ? 2 : Math.abs(p) >= 1 ? 4 : 6;
    return Number(p).toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
  }

  /* 交易日：期貨以 15:00 夜盤開盤為新的一天，其餘用台北日期 */
  function dayKey(m, tSec) {
    return new Date((tSec + 8 * 3600 + (m === 'fut' ? 9 * 3600 : 0)) * 1000).toISOString().slice(0, 10);
  }

  /* 不進場時段：'15:00-21:00, 08:45-09:15'（台北時間，可跨午夜） */
  function inNoEntry(spec, tSec) {
    if (!spec) return false;
    const d = new Date((tSec + 8 * 3600) * 1000), hm = d.getUTCHours() * 60 + d.getUTCMinutes();
    for (const part of String(spec).split(/[,，、;；\s]+/)) {
      const m = part.match(/^(\d{1,2}):?(\d{2})\s*[-~–]\s*(\d{1,2}):?(\d{2})$/);
      if (!m) continue;
      const a = +m[1] * 60 + +m[2], b = +m[3] * 60 + +m[4];
      if (a <= b ? (hm >= a && hm < b) : (hm >= a || hm < b)) return true;
    }
    return false;
  }

  /* 期貨 K 棒是否屬夜盤、是否為該盤最後一根 */
  function futBarInfo(t, sec) {
    const d = new Date((t + 8 * 3600) * 1000), hm = d.getUTCHours() * 60 + d.getUTCMinutes(), day = hm >= 525 && hm < 825;
    const left = day ? 825 - hm : (300 - hm + 1440) % 1440;
    return { night: !day, last: left * 60 <= sec };
  }

  /* 計算目前持倉生效中的停損、移動停利與停利價位（引擎與前端畫線共用） */
  function riskLevels(m, s, pos, ss) {
    if (!pos || !pos.qty) return null;
    const d = Math.sign(pos.qty), best = ss && ss.best != null ? ss.best : pos.avg;
    const pts = m === 'fut' && s.unit === 'pts', byAtr = s.unit === 'atr' && ss && ss.atr > 0;
    const u = pts ? ' 點' : byAtr ? ' 倍波動' : '%';
    const dist = v => (+v > 0 ? (pts ? +v : byAtr ? v * ss.atr : s.unit === 'atr' ? pos.avg * 0.01 * v : pos.avg * v / 100) : null);
    const slD = dist(s.sl), tpD = dist(s.tp), trD = dist(s.trail), actD = dist(s.trailAct);
    let stop = slD != null ? pos.avg - d * slD : null;
    let stopWhy = slD != null ? '停損 ' + s.sl + u : '';
    let isTrail = false;
    const favMove = d * (best - pos.avg);
    if (trD != null && (actD == null || favMove >= actD)) {
      const ts = best - d * trD;
      if (stop == null || (d > 0 ? ts > stop : ts < stop)) {
        stop = ts;
        isTrail = true;
        stopWhy = (d > 0 ? ts > pos.avg : ts < pos.avg) ? '移動停利 ' + s.trail + u : '移動停損 ' + s.trail + u;
      }
    }
    const take = tpD != null ? pos.avg + d * tpD : null;
    const takeWhy = tpD != null ? '停利 ' + s.tp + u : '';
    return { d, best, stop, stopWhy, isTrail, take, takeWhy, unit: u };
  }

  /* 趨勢濾網：以長週期均線判斷大方向（收盤高於均線偏多、低於均線偏空），避免逆勢開新倉 */
  function trendDir(bars, i, n) {
    const p = Math.round(+n || 0);
    if (!(p > 1) || !bars || i < p - 1 || i >= bars.length) return null;
    let sum = 0;
    for (let j = i - p + 1; j <= i; j++) sum += bars[j].c;
    const ma = sum / p, c = bars[i].c;
    return { dir: c > ma ? 'up' : c < ma ? 'dn' : 'flat', ma, n: p };
  }

  /* 診斷第 i 根 K 棒各指標方向與投票進度（供前端即時訊號進度條顯示） */
  function voteStatus(bars, i, s, ref) {
    if (!bars || i < 1 || i >= bars.length) return { ready: false, type: s.type || 'ma', items: [], summary: 'K 棒資料不足' };
    const g = indicators(bars, s, ref), type = s.type || 'ma';
    const r2 = v => (v == null || !isFinite(v) ? '—' : Math.abs(v) >= 100 ? v.toFixed(1) : v.toFixed(2));
    const fast = Math.max(1, +s.fast || 5), slow = Math.max(1, +s.slow || 20);
    const indItem = u => {
      if (u === 'ma') {
        const a = g('ma' + fast)[i], b = g('ma' + slow)[i];
        if (a == null || b == null) return { key: 'ma', label: '均線', dir: 'na', detail: '資料累積中' };
        const dir = a > b ? 'up' : a < b ? 'dn' : 'flat';
        return { key: 'ma', label: '均線', dir, detail: 'MA' + fast + ' ' + r2(a) + (a > b ? ' > ' : a < b ? ' < ' : ' = ') + 'MA' + slow + ' ' + r2(b) };
      }
      if (u === 'kd') {
        const a = g('k')[i], b = g('d')[i];
        if (a == null || b == null) return { key: 'kd', label: 'KD', dir: 'na', detail: '資料累積中' };
        const dir = a > b ? 'up' : a < b ? 'dn' : 'flat';
        return { key: 'kd', label: 'KD', dir, detail: 'K ' + r2(a) + (a > b ? ' > ' : a < b ? ' < ' : ' = ') + 'D ' + r2(b) };
      }
      if (u === 'rsi') {
        const a = g('rsi')[i], lo = +s.rsiLo || 30, hi = +s.rsiHi || 70;
        if (a == null) return { key: 'rsi', label: 'RSI', dir: 'na', detail: '資料累積中' };
        const dir = type === 'combo' ? (a > 50 ? 'up' : a < 50 ? 'dn' : 'flat') : (a < lo ? 'up' : a > hi ? 'dn' : 'flat');
        return { key: 'rsi', label: 'RSI', dir, detail: 'RSI' + (s.rsiN || 14) + ' ' + r2(a) + (type === 'combo' ? '（基準 50）' : '（區間 ' + lo + '–' + hi + '）') };
      }
      if (u === 'macd') {
        const a = g('dif')[i], b = g('macd')[i];
        if (a == null || b == null) return { key: 'macd', label: 'MACD', dir: 'na', detail: '資料累積中' };
        const dir = a > b ? 'up' : a < b ? 'dn' : 'flat';
        return { key: 'macd', label: 'MACD', dir, detail: 'DIF ' + r2(a) + (a > b ? ' > ' : a < b ? ' < ' : ' = ') + 'MACD ' + r2(b) };
      }
      return null;
    };
    const tr = trendDir(bars, i, s.trendMa);
    const trItem = tr ? { key: 'trend', label: '趨勢 MA' + tr.n, dir: tr.dir, detail: tr.dir === 'up' ? '站上均線（僅順勢做多）' : tr.dir === 'dn' ? '跌破均線（順勢偏空）' : '貼近均線' } : null;
    const adxMin = +s.adxMin || 0;
    const adxArr = adxMin > 0 || type === 'ai' ? adx(bars, 14) : null;
    const adxVal = adxArr ? adxArr[i] : null;
    const adxItem = adxMin > 0 ? { key: 'adx', label: 'ADX14', dir: adxVal == null ? 'na' : adxVal >= adxMin ? 'up' : 'flat', detail: adxVal == null ? '資料累積中' : r2(adxVal) + (adxVal >= adxMin ? ' ≥ ' + adxMin + '（趨勢達標）' : ' < ' + adxMin + '（盤整過濾）') } : null;
    if (type === 'ai') {
      const items = ['ma', 'kd', 'rsi'].map(indItem).filter(x => x && x.dir !== 'na');
      const a14 = atr(bars, 14, i);
      if (a14 != null) items.push({ key: 'atr', label: 'ATR14', dir: 'flat', detail: '約 ' + r2(a14) });
      if (adxVal != null) items.push({ key: 'adx', label: 'ADX14', dir: adxVal >= 20 ? 'up' : 'flat', detail: r2(adxVal) + (adxVal >= 25 ? '（強趨勢）' : adxVal >= 20 ? '（有趨勢）' : '（盤整）') });
      if (trItem) items.push(trItem);
      return { ready: true, type, up: 0, dn: 0, need: 1, items, summary: '由 Claude 定期綜合判斷（盤面＋新聞）' };
    }
    if (type === 'donchian') {
      const en = Math.max(2, Math.round(+s.donchEn || 20)), ex = Math.max(2, Math.round(+s.donchEx || 10));
      if (i < en) return { ready: false, type, up: 0, dn: 0, need: 1, items: [{ key: 'donchian', label: '海龜通道', dir: 'na', detail: '資料累積中（需 ' + en + ' 根）' }], summary: '通道資料累積中' };
      let hh = -Infinity, ll = Infinity;
      for (let j = i - en; j < i; j++) { if (bars[j].h > hh) hh = bars[j].h; if (bars[j].l < ll) ll = bars[j].l; }
      const c = bars[i].c, dir = c > hh ? 'up' : c < ll ? 'dn' : 'flat';
      const items = [{ key: 'donchian', label: '海龜 ' + en + '/' + ex, dir, detail: '上軌 ' + r2(hh) + ' / 下軌 ' + r2(ll) }];
      if (trItem) items.push(trItem);
      if (adxItem) items.push(adxItem);
      return { ready: true, type, up: dir === 'up' ? 1 : 0, dn: dir === 'dn' ? 1 : 0, need: 1, items, summary: dir === 'up' ? '突破上軌偏多' : dir === 'dn' ? '跌破下軌偏空' : '通道內觀望' };
    }
    if (type === 'trend') {
      const fN = Math.max(2, Math.round(+s.fast || 20)), sN = Math.max(fN + 1, Math.round(+s.slow || 60));
      const a = g('ma' + fN)[i], b = g('ma' + sN)[i], c = bars[i].c;
      if (a == null || b == null) return { ready: false, type, up: 0, dn: 0, need: 1, items: [{ key: 'trend', label: '嚴進寬出', dir: 'na', detail: '資料累積中（需 ' + sN + ' 根）' }], summary: '指標資料累積中' };
      const dir = c > a && a > b ? 'up' : c < a && a < b ? 'dn' : 'flat';
      const items = [{ key: 'trend', label: '嚴進寬出 ' + fN + '/' + sN, dir, detail: '收 ' + r2(c) + ' · MA' + fN + ' ' + r2(a) + ' · MA' + sN + ' ' + r2(b) }];
      if (adxItem) items.push(adxItem);
      return { ready: true, type, up: dir === 'up' ? 1 : 0, dn: dir === 'dn' ? 1 : 0, need: 1, items, summary: dir === 'up' ? '多頭結構（站上 MA' + fN + '）' : dir === 'dn' ? '空頭結構（跌破 MA' + fN + '）' : '結構整理中' };
    }
    if (type === 'combo') {
      const use = Array.isArray(s.use) && s.use.length ? s.use : ['ma', 'kd', 'rsi', 'macd'];
      const need = Math.max(1, Math.min(use.length, Math.round(+s.need) || use.length));
      const items = use.map(indItem).filter(Boolean);
      const ready = items.every(x => x.dir !== 'na');
      const up = items.filter(x => x.dir === 'up').length, dn = items.filter(x => x.dir === 'dn').length;
      if (trItem) items.push(trItem);
      if (adxItem) items.push(adxItem);
      let summary = !ready ? '指標資料累積中' : up >= need ? '偏多達門檻（' + up + '/' + need + ' 票）' : dn >= need ? '偏空達門檻（' + dn + '/' + need + ' 票）' : '觀望中（多 ' + up + ' / 空 ' + dn + '，需 ' + need + ' 票）';
      return { ready, type, up, dn, need, items, summary };
    }
    const it = indItem(type);
    const items = it ? [it] : [];
    const ready = items.length > 0 && items[0].dir !== 'na';
    if (trItem) items.push(trItem);
    if (adxItem) items.push(adxItem);
    let summary = !ready ? '指標資料累積中' : it.dir === 'up' ? '偏多狀態' : it.dir === 'dn' ? '偏空狀態' : '中性觀望';
    return { ready, type, up: it && it.dir === 'up' ? 1 : 0, dn: it && it.dir === 'dn' ? 1 : 0, need: 1, items, summary };
  }

  /* 精簡回測模擬（與 engine/backtest.js 相同規則，供看盤頁前端即時試算新參數） */
  function simulatePreview(bars, s0, m, cfg, sec, opt) {
    const FUTM = { TXF: 200, MXF: 50, TMF: 10 };
    const DEF = { fast: 5, slow: 20, rsiN: 14, rsiLo: 30, rsiHi: 70, kdLo: 20, kdHi: 80, donchEn: 20, donchEx: 10, pct: 20, riskPct: 0, lots: 1, sl: 2, tp: 4, dir: 'long', odd: false, unit: 'pct', trail: 0, trailAct: 0, trendMa: 0, adxMin: 0, exitMode: 'sig', dayLoss: 0, dayTrades: 0, flat: false, night: true, noEntry: '', pauseNew: false };
    const s = Object.assign({}, DEF, s0), id = s.id;
    const warm = Math.min(60, Math.max(25, Math.floor(bars.length * 0.2)));
    const a = newAccount(+(cfg.init && cfg.init[m]) || 0);
    const sp = m === 'crypto' ? { id, market: m, name: id, mult: 1, short: s.dir === 'both' }
      : m === 'tw' ? { id, market: m, name: id, mult: 1, short: false, etf: /^00/.test(id) }
      : { id, market: m, name: id, mult: FUTM[id] || 1, short: true, margin: +(cfg.margin && cfg.margin[id]) || 0 };
    const ss = {}; let lastPx = null;
    const eqOf = () => equity(a, m, () => lastPx, () => sp);
    const ddLimit = +(cfg.risk && cfg.risk.maxDrawdownPct) || 0, coolSec = Math.max(1, +(cfg.risk && cfg.risk.cooldownHours) || 24) * 3600;
    const ddThrot = cfg.risk && cfg.risk.ddThrottle !== false;
    let peak = a.cash0, maxDD = 0, gPeak = a.cash0, halts = 0; const eq = [];
    const order = (side, qty, price, tSec, reason) => {
      let fill = m === 'fut' && cfg.slipPts != null ? price + side * (+cfg.slipPts || 0) : price * (1 + side * (+cfg.slipBps || 0) / 10000);
      if (m === 'fut') fill = side > 0 ? Math.ceil(fill) : Math.floor(fill);
      else if (m === 'tw') fill = Math.round(fill * 100) / 100;
      else fill = Math.round(fill * 1e6) / 1e6;
      const prev = a.pos[id] ? a.pos[id].qty : 0;
      const r = execute(a, sp, side, qty, fill, tSec * 1000, reason, cfg.fees);
      if (!r.ok) return false;
      const t = r.trade, np = a.pos[id], nq = np ? np.qty : 0, flipped = prev === 0 || Math.sign(prev) !== Math.sign(nq);
      if (!np) { ss.best = null; ss.atr = null; } else if (flipped) { ss.best = t.price; ss.atr = ss.atrNow || null; }
      const key = dayKey(m, tSec); if (!ss.day || ss.day.key !== key) ss.day = { key, pnl: 0, entries: 0 };
      if (t.pnl != null) ss.day.pnl += t.pnl;
      if (nq !== 0 && (flipped || Math.abs(nq) > Math.abs(prev))) ss.day.entries++;
      return true;
    };
    const sizeFor = p => {
      const eNow = eqOf(), curDd = (a.dd || 0) * 100;
      const scale = ddThrot && ddLimit > 0 && curDd >= ddLimit * 0.5 ? 0.5 : 1;
      const riskPct = +s.riskPct || 0;
      const stopD = +s.sl > 0 ? (m === 'fut' && s.unit === 'pts' ? +s.sl : s.unit === 'atr' && ss.atrNow > 0 ? +s.sl * ss.atrNow : p * (+s.sl) / 100) : 0;
      if (m === 'fut') {
        let lots = Math.max(1, Math.floor((+s.lots || 1) * scale));
        if (riskPct > 0 && stopD > 0) lots = Math.max(1, Math.min(lots, Math.floor(eNow * riskPct / 100 * scale / (stopD * sp.mult))));
        return lots;
      }
      let usedNotional = 0;
      for (const k in a.pos) usedNotional += Math.abs(a.pos[k].qty) * a.pos[k].avg * sp.mult;
      const freeCash = Math.max(0, Math.min(a.cash, eNow - usedNotional));
      let budget = Math.min(eNow * (+s.pct || 0) / 100 * scale, freeCash * 0.995);
      if (riskPct > 0 && stopD > 0) budget = Math.min(budget, (eNow * riskPct / 100 * scale / stopD) * p);
      if (budget <= 0) return 0;
      if (m === 'crypto') return Math.floor(budget / p * 1e6) / 1e6;
      const lot = s.odd ? 1 : 1000; return Math.floor(budget / p / lot) * lot;
    };
    const canOpen = tSec => {
      const key = dayKey(m, tSec), d = ss.day && ss.day.key === key ? ss.day : { pnl: 0, entries: 0 };
      if (+s.dayLoss > 0 && d.pnl <= -s.dayLoss) return false;
      if (+s.dayTrades > 0 && d.entries >= s.dayTrades) return false;
      return true;
    };
    const winN = 300;
    for (let i = warm; i < bars.length; i++) {
      const lo = Math.max(0, i - winN + 1), win = bars.slice(lo, i + 1), b = bars[i];
      lastPx = b.c;
      if (a.halt && b.t >= a.halt.until && !a.pos[id]) { delete a.halt; gPeak = eqOf(); }
      const info = m === 'fut' ? futBarInfo(b.t, sec) : null;
      if (!(info && s.night === false && info.night)) {
        const p = a.pos[id];
        if (p) {
          if (ss.best == null) ss.best = p.avg;
          const lv = riskLevels(m, s, p, ss);
          const hitStop = lv && lv.stop != null && (lv.d > 0 ? b.l <= lv.stop : b.h >= lv.stop);
          const hitTake = lv && lv.take != null && (lv.d > 0 ? b.h >= lv.take : b.l <= lv.take);
          if (hitStop) { const pr = lv.d > 0 ? Math.min(b.o, lv.stop) : Math.max(b.o, lv.stop); if (order(-lv.d, Math.abs(p.qty), pr, b.t + sec, lv.stopWhy) && !/停利/.test(lv.stopWhy)) ss.cool = b.t + 5 * sec; }
          else if (hitTake) { const pr = lv.d > 0 ? Math.max(b.o, lv.take) : Math.min(b.o, lv.take); order(-lv.d, Math.abs(p.qty), pr, b.t + sec, lv.takeWhy); }
          else ss.best = lv.d > 0 ? Math.max(ss.best, b.h) : Math.min(ss.best, b.l);
        }
        if (info && info.last && (s.flat || s.night === false)) {
          const p2 = a.pos[id]; if (p2) order(-Math.sign(p2.qty), Math.abs(p2.qty), b.c, b.t + sec, '收盤前平倉');
        } else if (!a.halt && !(ss.cool && b.t < ss.cool)) {
          const p3 = a.pos[id], ex = p3 ? exitSignal(win, win.length - 1, s, p3.qty) : null;
          if (ex) order(-Math.sign(p3.qty), Math.abs(p3.qty), b.c, b.t + sec, ex.reason);
          const sig = signal(win, win.length - 1, s, null);
          if (sig) {
            ss.atrNow = atr(win, 14, win.length - 1);
            let qty = a.pos[id] ? a.pos[id].qty : 0; const both = (m === 'fut' || m === 'crypto') && s.dir === 'both';
            const adxV = +s.adxMin > 0 ? adx(win, 14)[win.length - 1] : null;
            const adxOk = !(+s.adxMin > 0) || (adxV != null && adxV >= +s.adxMin);
            const canEnter = !s.pauseNew && adxOk && !inNoEntry(s.noEntry, b.t + sec);
            const tr = trendDir(win, win.length - 1, s.trendMa);
            const sigExit = s.exitMode !== 'risk' && s.type !== 'donchian' && s.type !== 'trend';
            if (sig === 'buy') {
              if (qty < 0 && sigExit && order(1, -qty, b.c, b.t + sec, '回補')) qty = 0;
              if (qty === 0 && canEnter && (!tr || tr.dir === 'up') && canOpen(b.t + sec)) { const n = sizeFor(b.c); if (n > 0) order(1, n, b.c, b.t + sec, '買進'); }
            } else {
              if (qty > 0 && sigExit && order(-1, qty, b.c, b.t + sec, '賣出')) qty = 0;
              if (qty === 0 && both && canEnter && (!tr || tr.dir === 'dn') && canOpen(b.t + sec)) { const n = sizeFor(b.c); if (n > 0) order(-1, n, b.c, b.t + sec, '放空'); }
            }
          }
        }
      }
      const e = eqOf(); if (e > peak) peak = e; const dd = peak > 0 ? (peak - e) / peak : 0; if (dd > maxDD) maxDD = dd; eq.push(e);
      if (opt && opt.noGuard) continue;
      if (e > gPeak) gPeak = e;
      a.dd = gPeak > 0 ? Math.max(0, (gPeak - e) / gPeak) : 0;
      if (!a.halt && ddLimit > 0 && gPeak > 0 && (gPeak - e) / gPeak * 100 >= ddLimit) { a.halt = { until: b.t + sec + coolSec }; halts++; }
      if (a.halt && a.pos[id]) order(-Math.sign(a.pos[id].qty), Math.abs(a.pos[id].qty), b.c, b.t + sec, '回撤保護');
    }
    const closed = a.trades.filter(t => t.pnl != null), wins = closed.filter(t => t.pnl > 0);
    const gain = wins.reduce((x, t) => x + t.pnl, 0), loss = closed.filter(t => t.pnl <= 0).reduce((x, t) => x - t.pnl, 0);
    const end = eq.length ? eq[eq.length - 1] : a.cash0, r2 = x => Math.round(x * 100) / 100;
    const step = Math.max(1, Math.ceil(eq.length / 120)), curve = [];
    for (let i = 0; i < eq.length; i += step) curve.push(r2((eq[i] / a.cash0 - 1) * 100));
    if (eq.length) curve.push(r2((end / a.cash0 - 1) * 100));
    return { bars: Math.max(0, bars.length - warm), ret: r2((end / a.cash0 - 1) * 100), maxDD: r2(maxDD * 100), trades: closed.length,
      win: closed.length ? Math.round(wins.length / closed.length * 100) : null, pf: loss > 0 ? r2(gain / loss) : null, fees: Math.round(a.fees), halts, curve };
  }

  return { sma, ema, rsi, kd, macd, atr, adx, indicators, signal, exitSignal, newAccount, costs, execute, equity, fmtPrice, dayKey, inNoEntry, futBarInfo, riskLevels, trendDir, voteStatus, simulatePreview };
})();
if (typeof module !== 'undefined') module.exports = Core;
