'use strict';
/* 給排程的 Claude 工作階段用：把目前盤面、部位與最近的判斷整理成一頁文字。
   用法：node ai/brief.js   （會先從 GitHub 抓最新的 data 分支） */
const fs = require('fs'), path = require('path'), { execSync } = require('child_process');
const root = path.join(__dirname, '..'), Core = require('../engine/core.js'), D = require('../engine/daily.js');
const sh = c => execSync(c, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
try { sh("git fetch -q origin '+data:refs/remotes/origin/data'"); } catch (e) { console.log('（抓不到最新 data 分支：' + String(e.message).split('\n')[0] + '）'); }
const show = f => { try { return JSON.parse(sh('git show origin/data:' + f)); } catch (e) { return null; } };
const S = show('state.json'), HD = show('histD.json'), cfg = JSON.parse(fs.readFileSync(path.join(root, 'config.json'), 'utf8'));
if (!S) { console.log('讀不到 state.json，無法判斷。'); process.exit(1); }
const id = process.argv[2] || 'TMF', s = (cfg.symbols || []).find(x => x.id === id) || {}, ss = (S.sym || {})[id] || {}, q = (S.q || {})[id] || {}, mk = s.market || 'fut', isFut = mk === 'fut', a = S.acct[mk];
const mult = isFut ? ({ TXF: 200, MXF: 50, TMF: 10 }[id] || 10) : 1, cur = mk === 'crypto' ? 'USDT' : '元', U = isFut ? '點' : '%', tfName = s.tf || S.tf, qtyU = isFut ? ' 口' : mk === 'tw' ? ' 股' : '';
const tp = ms => new Date(ms + 8 * 3600e3).toISOString().replace('T', ' ').slice(5, 16), n0 = x => (x == null ? '—' : Math.round(x)), now = Date.now();
const eq = a.eq && a.eq.length ? a.eq[a.eq.length - 1][1] : a.cash0, peak = a.peak || Math.max.apply(null, (a.eq || [[0, a.cash0]]).map(x => x[1]));
const p = a.pos[id];
console.log('現在（台北）', tp(now), '｜資料更新', tp(S.updated), '（' + Math.round((now - S.updated) / 60000) + ' 分鐘前）｜週期', tfName, '｜市場', { fut: '台指期', tw: '台股', crypto: '加密貨幣（24 小時交易）' }[mk]);
console.log('標的', id, q.name || '', '｜最新價', q.last, '｜昨收', q.ref, '｜報價即時', q.live ? '是（開盤中）' : '否（休市或無報價）');
console.log('部位', p ? (p.qty > 0 ? '多 ' : '空 ') + Math.abs(p.qty) + qtyU + '，成本 ' + p.avg + '，未實現 ' + Math.round((q.last - p.avg) * p.qty * mult * 100) / 100 + ' ' + cur : '無', '｜目前停損/停利/移動（' + U + '）', JSON.stringify(ss.aiRisk || null));
console.log('【使用者指定的進場原則（2026-12-29 起，和排程提示詞裡「反方無法反駁就不做」那句不同時以這裡為準）】團隊門檻通過後，反方的質疑不是否決條件：風險報酬比至少 1.5 比 1 就進場試單，一律給 --tp 且至少是 --sl 的 1.5 倍（工具會檢查），停利目標要有 K 線依據（前高、通道上緣等），--reason 寫明反方指出的風險；找不到達 1.5 比 1 的停損停利位置才因反方質疑而不做。其他規定（團隊門檻、風控、回撤護欄、--deviate、不用 --force）不變。');
const ddPct = peak ? (peak - eq) / peak * 100 : 0, ddRem = Math.max(0, (cfg.risk.maxDrawdownPct || 0) - ddPct), ddRemNtd = Math.max(0, Math.round(peak * ddRem / 100));
console.log({ fut: '期貨', tw: '台股', crypto: '加密貨幣' }[mk] + '帳戶權益', n0(eq), '（起始 ' + a.cash0 + '）｜高點', n0(peak), '｜回撤', ddPct.toFixed(2) + '%', '｜回撤保護上限', cfg.risk.maxDrawdownPct + '%（剩餘緩衝 ' + ddRem.toFixed(2) + '% ≈ ' + ddRemNtd + ' ' + cur + '）', a.halt ? '｜★回撤保護暫停中，不能進場' : ddRem <= 1.5 ? '｜⚠ 逼近回撤上限，僅在極高把握時出手且嚴控停損' : '');
console.log('停損', s.type === 'ai' ? '由每次判斷給定（設定檔裡的停損參數在 Claude 模式下不使用）' : (s.sl ? s.sl + ' ' + (s.unit || 'pts') : '未設'), '｜可放空', (mk !== 'tw' && s.dir === 'both') ? '是' : '否（只能做多或空手）', isFut ? '｜十年回測提醒：台指期做空長期期望值低（66 組雙向僅 8 組做空獲利），日線站上 MA20/60 時慎空' : '｜每次進場約用帳戶 ' + (s.pct || 20) + '% 的資金');
console.log('今天', JSON.stringify(ss.day || {}), '｜限制：單日進場', s.dayTrades || '不限', '次、單日虧損上限', s.dayLoss || '未設', '、禁入時段', s.noEntry || '無', '、每盤收盤前平倉', isFut ? (s.flat ? '是' : '否') : '不適用', cfg.paused ? '｜★系統緊急暫停中' : '');
console.log('上一次判斷', ss.ai ? tp(ss.ai.at) + ' ' + ss.ai.action + ' → ' + ss.ai.result + '｜' + ss.ai.reason : '無');
const bars = ((S.bars && S.bars[id] && S.bars[id].length ? S.bars[id] : ss.series) || []).slice(-160), L = bars.length - 1;
const r1 = x => (x == null ? '—' : Math.round(x * 10) / 10);
let h1Dir = '—', h4Dir = '—', d1Dir = '—', atr1h = null, adx1h = null;
if (L > 30) {
  const cl = bars.map(b => b.c), two = (name, arr) => name + ' ' + r1(arr[L]) + '（前一根 ' + r1(arr[L - 1]) + '）';
  const ma5 = Core.sma(cl, 5), ma20 = Core.sma(cl, 20), ma60 = Core.sma(cl, 60);
  const kdv = Core.kd(bars, 9), mc = Core.macd(cl), hist = mc.dif.map((x, i) => (x != null && mc.sig[i] != null ? x - mc.sig[i] : null));
  const adxArr = Core.adx(bars, 14); adx1h = adxArr[L]; atr1h = Core.atr(bars, 14, L);
  if (ma20[L] != null && ma60[L] != null) h1Dir = cl[L] > ma20[L] && ma20[L] > ma60[L] ? '多頭排列' : cl[L] < ma20[L] && ma20[L] < ma60[L] ? '空頭排列' : '震盪整理';
  /* 聚合 4 小時 K 判斷中週期趨勢 */
  const b4m = new Map(); bars.forEach(b => { const t = b.t - b.t % 14400, x = b4m.get(t); if (!x) b4m.set(t, { t, o: b.o, h: b.h, l: b.l, c: b.c }); else { if (b.h > x.h) x.h = b.h; if (b.l < x.l) x.l = b.l; x.c = b.c; } });
  const b4 = Array.from(b4m.values()).sort((a, b) => a.t - b.t), c4 = b4.map(b => b.c), m4 = Core.sma(c4, 20);
  if (b4.length >= 20 && m4[b4.length - 1] != null) h4Dir = c4[b4.length - 1] > m4[b4.length - 1] ? '站上 4h MA20（偏多）' : '跌破 4h MA20（偏空）';
  console.log('\n' + tfName + ' K 指標（最後一根可能還沒收完）：' + [two('均線5', ma5), two('均線20', ma20), two('均線60', ma60), two('K', kdv.K || kdv.k), two('D', kdv.D || kdv.d), two('RSI14', Core.rsi(cl, 14)), two('MACD柱', hist), 'ADX14 ' + r1(adx1h) + (adx1h != null ? (adx1h >= 25 ? '（強趨勢）' : adx1h >= 20 ? '（有趨勢）' : '（盤整）') : '')].join('、'));
  if (atr1h && !isFut) { const pc = k => Math.round(atr1h * k / (q.last || cl[L]) * 1000) / 10; console.log('ATR14 約 ' + r1(atr1h) + '（價格的 ' + pc(1) + '%）｜停損參考：1.5x=' + pc(1.5) + '%、2x=' + pc(2) + '%、3x=' + pc(3) + '%'); }
  if (atr1h && isFut) {
    const a15 = Math.round(atr1h * 1.5), a20 = Math.round(atr1h * 2), a25 = Math.round(atr1h * 2.5), a30 = Math.round(atr1h * 3);
    console.log('ATR14 約 ' + n0(atr1h) + ' 點｜動態風控建議（1口微台）：1.5x=' + a15 + '點(' + (a15 * 10) + '元)、2x=' + a20 + '點(' + (a20 * 10) + '元)、2.5x=' + a25 + '點(' + (a25 * 10) + '元)、3x=' + a30 + '點(' + (a30 * 10) + '元)' + (ddRemNtd > 0 && a20 * 10 > ddRemNtd ? '｜⚠ 2xATR 已超過剩餘回撤緩衝(' + ddRemNtd + '元)' : ''));
  }
  const win20 = bars.slice(-20), hh20 = Math.max.apply(null, win20.map(b => b.h)), ll20 = Math.min.apply(null, win20.map(b => b.l));
  console.log(tfName + ' K 近 20 根海龜通道：上軌 ' + r1(hh20) + '（距 ' + r1(hh20 - (q.last || cl[L])) + '）／ 下軌 ' + r1(ll20) + '（距 ' + r1((q.last || cl[L]) - ll20) + '）');
  if (!isFut) console.log('趨勢：' + tfName + ' ' + h1Dir);
  console.log('\n最近 30 根 ' + tfName + ' K（台北時間 開 高 低 收）');
  bars.slice(-30).forEach(b => console.log(tp(b.t * 1000), b.o, b.h, b.l, b.c));
}
if (isFut && HD && HD.fut) {
  const db = D.continuous(HD.fut).bars, m = n => Math.round(db.slice(-n).reduce((x, b) => x + b.c, 0) / n);
  const m20 = m(20), m60 = m(60), lastD = db[db.length - 1], d5 = db.slice(-5), d20 = db.slice(-20);
  d1Dir = lastD.c > m20 && m20 > m60 ? '多頭結構（收>MA20>MA60）' : lastD.c < m20 && m20 < m60 ? '空頭結構（收<MA20<MA60）' : '均線糾結';
  console.log('\n【多週期共振矩陣】60m：' + h1Dir + '｜4h：' + h4Dir + '｜日線：' + d1Dir);
  console.log('【關鍵支撐壓力位】前日高 ' + n0(lastD.h) + ' / 低 ' + n0(lastD.l) + ' / 收 ' + n0(lastD.c) + '｜5日區間 ' + n0(Math.min.apply(null, d5.map(b => b.l))) + '–' + n0(Math.max.apply(null, d5.map(b => b.h))) + '｜20日海龜區間 ' + n0(Math.min.apply(null, d20.map(b => b.l))) + '–' + n0(Math.max.apply(null, d20.map(b => b.h))));
  console.log('\n日 K（日盤，連續月）：20 日均', m20, '、60 日均', m60, '｜最近 12 天（日期 開 高 低 收）'); db.slice(-12).forEach(b => console.log(b.d, b.o, b.h, b.l, b.c));
}
/* 可回測的規則現在怎麼說（只有台指期有；規則用日 K 與法人籌碼，新聞不在內） */
let RULE = null; if (isFut && HD && HD.fut) { try { RULE = require('../engine/rules.js').verdict(HD, show('histC.json'), cfg); } catch (e) {} }
/* BTC 用幣安日 K、0050 用引擎累積的日 K，套同一套價格規則（沒有籌碼） */
if (!isFut) { try { const RU = require('../engine/rules.js'), dirG = RU.GENERIC_OFFICIAL[id] || 'long'; let gb = null; if (mk === 'crypto') { const HX = show('histX.json'); gb = HX && HX[id] ? RU.toBars(HX[id]) : null; } else { const b = RU.dropOpenDaily((S.bars && S.bars[id]) || [], now); if (b.length > 1 && b[b.length - 1].t - b[b.length - 2].t >= 86400) gb = RU.toBars(b.map(x => [x.t, x.o, x.h, x.l, x.c])); } RULE = gb ? RU.verdictGeneric(gb, dirG) : null; } catch (e) {} }
if (RULE) { let hol = []; try { hol = ((show('context.json') || {}).hol || {}).dates || []; } catch (e) {} if (require('../engine/rules.js').ruleStale(RULE.date, now, mk, hol)) console.log('\n⚠⚠ 規則用的日 K 只到 ' + RULE.date + '，已經過期（資料來源可能被擋或排程沒跑）。下面的規則判定是舊的，不能當成現在的依據。'); }
if (RULE) { console.log('\n【規則判定】（截至 ' + RULE.date + ' 日 K 收盤' + (isFut ? '；籌碼資料到 ' + (RULE.chipsTo || '無') : '') + '）' + RULE.text); RULE.why.forEach(x => console.log('・' + x)); console.log('・' + RULE.stopNote + '。你的決定若和規則的目標部位方向相反，或規則是空手而你要進場，送出時必須加 --deviate "偏離原因"'); }
if (mk !== 'crypto') { const CX = show('context.json'); if (CX && CX.hol && (CX.hol.dates || []).indexOf(new Date(now + 8 * 3600e3).toISOString().slice(0, 10).replace(/-/g, '')) >= 0) console.log('\n★今天是休市日（證交所開休市日期表），台股與期貨日盤不開盤'); console.log('\n' + require('../engine/context.js').text(CX, now)); }
const tr = a.trades.filter(t => t.id === id).slice(-8); console.log('\n最近成交'); tr.forEach(t => console.log(tp(t.t), t.side > 0 ? '買' : '賣', t.qty, '@', t.price, t.reason, t.pnl != null ? '損益 ' + Math.round(t.pnl) : ''));
try { const j = fs.readFileSync(path.join(__dirname, 'journal.jsonl'), 'utf8').trim().split('\n').map(x => JSON.parse(x)).filter(x => (x.symbol || 'TMF') === id).slice(-6); console.log('\n最近的判斷紀錄'); j.forEach(x => console.log(tp(x.ts), x.action, 'sl', x.sl, 'tp', x.tp, x.trail ? 'trail ' + x.trail : '', '價', x.price, '｜', x.reason)); } catch (e) {}
/* 團隊各角色的近期表現：某次表態做多或放空之後，到至少 3 小時後的下一筆紀錄為止，價格有沒有往那個方向走（變動不到 0.15% 不計） */
try { const J = fs.readFileSync(path.join(__dirname, 'journal.jsonl'), 'utf8').trim().split('\n').map(x => JSON.parse(x)).filter(x => (x.symbol || 'TMF') === id && x.team && x.price), st = {};
  J.forEach((e, i) => { const nx = J.slice(i + 1).find(y => y.ts - e.ts >= 3 * 3600e3 && y.price); if (!nx) return; const ch = (nx.price - e.price) / e.price * 100; if (Math.abs(ch) < 0.15) return;
    ['tech', 'chips', 'macro'].forEach(k => { const v = e.team[k] && e.team[k].view; if (v !== 'long' && v !== 'short') return; const o = st[k] || (st[k] = { n: 0, ok: 0 }); o.n++; if ((v === 'long') === (ch > 0)) o.ok++; }); });
  const nm = { tech: '技術面', chips: '籌碼面', macro: '消息面' }, ks = Object.keys(st);
  console.log('\n團隊各角色表態後的方向命中（樣本少時不要當真）：' + (ks.length ? ks.map(k => nm[k] + ' ' + st[k].ok + '/' + st[k].n).join('、') : '還沒有足夠紀錄')); } catch (e) {}
const all = a.trades.filter(t => t.id === id && t.pnl != null && t.t >= ((cfg.aiSinceBy && cfg.aiSinceBy[id]) || cfg.aiSince || Infinity));
const w = all.filter(t => t.pnl > 0), l = all.filter(t => t.pnl <= 0);
const avgW = w.length ? Math.round(w.reduce((x, t) => x + t.pnl, 0) / w.length) : 0;
const avgL = l.length ? Math.round(l.reduce((x, t) => x + t.pnl, 0) / l.length) : 0;
const longCl = all.filter(t => t.side < 0), shortCl = all.filter(t => t.side > 0);
console.log('\n【Claude 實戰自我檢討】改由 Claude 判斷以來：平倉 ' + all.length + ' 筆、勝率 ' + (all.length ? Math.round(w.length / all.length * 100) + '%' : '—') + '（平均賺 +' + avgW + ' / 平均賠 ' + avgL + '）、多單 ' + longCl.length + ' 筆(' + Math.round(longCl.reduce((x, t) => x + t.pnl, 0)) + ') / 空單 ' + shortCl.length + ' 筆(' + Math.round(shortCl.reduce((x, t) => x + t.pnl, 0)) + ')、累計損益 ' + Math.round(all.reduce((x, t) => x + t.pnl, 0)) + ' ' + cur);
