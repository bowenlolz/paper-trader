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
const id = process.argv[2] || 'TMF', s = (cfg.symbols || []).find(x => x.id === id) || {}, ss = (S.sym || {})[id] || {}, q = (S.q || {})[id] || {}, a = S.acct.fut;
const tp = ms => new Date(ms + 8 * 3600e3).toISOString().replace('T', ' ').slice(5, 16), n0 = x => (x == null ? '—' : Math.round(x)), now = Date.now();
const eq = a.eq && a.eq.length ? a.eq[a.eq.length - 1][1] : a.cash0, peak = a.peak || Math.max.apply(null, (a.eq || [[0, a.cash0]]).map(x => x[1]));
const p = a.pos[id];
console.log('現在（台北）', tp(now), '｜資料更新', tp(S.updated), '（' + Math.round((now - S.updated) / 60000) + ' 分鐘前）｜週期', S.tf);
console.log('標的', id, q.name || '', '｜最新價', q.last, '｜昨收', q.ref, '｜報價即時', q.live ? '是（開盤中）' : '否（休市或無報價）');
console.log('部位', p ? (p.qty > 0 ? '多 ' : '空 ') + Math.abs(p.qty) + ' 口，成本 ' + p.avg + '，未實現 ' + Math.round((q.last - p.avg) * p.qty * 10) + ' 元' : '無', '｜目前停損/停利/移動（點）', JSON.stringify(ss.aiRisk || null));
const ddPct = peak ? (peak - eq) / peak * 100 : 0, ddRem = Math.max(0, (cfg.risk.maxDrawdownPct || 0) - ddPct);
console.log('期貨帳戶權益', n0(eq), '（起始 ' + a.cash0 + '）｜高點', n0(peak), '｜回撤', ddPct.toFixed(2) + '%', '｜回撤保護上限', cfg.risk.maxDrawdownPct + '%（剩餘緩衝 ' + ddRem.toFixed(2) + '%）', a.halt ? '｜★回撤保護暫停中，不能進場' : ddRem <= 1.5 ? '｜⚠ 逼近回撤上限，僅在極高把握時出手且嚴控停損' : '');
console.log('保底硬停損（引擎層）', s.sl ? s.sl + ' ' + (s.unit || 'pts') : '未設', '｜十年回測提醒：台指期做空長期期望值低（66 組雙向僅 8 組做空獲利），日線站上 MA20/60 時慎空');
console.log('今天', JSON.stringify(ss.day || {}), '｜限制：單日進場', s.dayTrades, '次、單日虧損', s.dayLoss, '元、禁入時段', s.noEntry || '無', '、每盤收盤前平倉', s.flat ? '是' : '否', cfg.paused ? '｜★系統緊急暫停中' : '');
console.log('上一次判斷', ss.ai ? tp(ss.ai.at) + ' ' + ss.ai.action + ' → ' + ss.ai.result + '｜' + ss.ai.reason : '無');
const bars = (ss.series || []).slice(-120), L = bars.length - 1;
if (L > 30) {
  const cl = bars.map(b => b.c), r1 = x => (x == null ? '—' : Math.round(x * 10) / 10), two = (name, arr) => name + ' ' + r1(arr[L]) + '（前一根 ' + r1(arr[L - 1]) + '）';
  const kdv = Core.kd(bars, 9), mc = Core.macd(cl), hist = mc.dif.map((x, i) => (x != null && mc.sig[i] != null ? x - mc.sig[i] : null));
  console.log('\n60 分 K 指標（最後一根可能還沒收完）：' + [two('均線5', Core.sma(cl, 5)), two('均線20', Core.sma(cl, 20)), two('均線60', Core.sma(cl, 60)), two('K', kdv.K || kdv.k), two('D', kdv.D || kdv.d), two('RSI14', Core.rsi(cl, 14)), two('MACD柱', hist)].join('、'));
  console.log('ATR14 約', n0(Core.atr(bars, 14, L)), '點');
  console.log('\n最近 30 根 60 分 K（台北時間 開 高 低 收）');
  bars.slice(-30).forEach(b => console.log(tp(b.t * 1000), b.o, b.h, b.l, b.c));
}
if (HD && HD.fut) { const db = D.continuous(HD.fut).bars, m = n => Math.round(db.slice(-n).reduce((x, b) => x + b.c, 0) / n);
  console.log('\n日 K（日盤，連續月）：20 日均', m(20), '、60 日均', m(60), '｜最近 12 天（日期 開 高 低 收）'); db.slice(-12).forEach(b => console.log(b.d, b.o, b.h, b.l, b.c)); }
const CX = show('context.json'); console.log('\n' + require('../engine/context.js').text(CX, now));
const tr = a.trades.slice(-8); console.log('\n最近成交'); tr.forEach(t => console.log(tp(t.t), t.side > 0 ? '買' : '賣', t.qty, '@', t.price, t.reason, t.pnl != null ? '損益 ' + Math.round(t.pnl) : ''));
try { const j = fs.readFileSync(path.join(__dirname, 'journal.jsonl'), 'utf8').trim().split('\n').slice(-6).map(x => JSON.parse(x)); console.log('\n最近的判斷紀錄'); j.forEach(x => console.log(tp(x.ts), x.action, 'sl', x.sl, 'tp', x.tp, '價', x.price, '｜', x.reason)); } catch (e) {}
const all = a.trades.filter(t => t.pnl != null && t.t >= (cfg.aiSince || Infinity)); const w = all.filter(t => t.pnl > 0).length;
console.log('\n改由 Claude 判斷以來：平倉', all.length, '筆、獲利', w, '筆、累計損益', Math.round(all.reduce((x, t) => x + t.pnl, 0)), '元');
