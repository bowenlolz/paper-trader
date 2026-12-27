'use strict';
/* 給排程的 Claude 工作階段用：寫下這一次的判斷，推上 GitHub 後引擎會在幾分鐘內照做。
   用法：node ai/decide.js <long|short|flat|hold> --sl 180 [--tp 400] [--trail 0] --reason "理由" [--news "新聞一｜新聞二"] [--symbol TMF] [--dry]
   long＝做多（有空單會先平掉）、short＝放空、flat＝平倉出場、hold＝維持現狀。進場一定要給停損：期貨是點數（50～600），台股與加密貨幣是百分比（0.5～15）。 */
const fs = require('fs'), path = require('path'), { execSync } = require('child_process');
const root = path.join(__dirname, '..'), argv = process.argv.slice(2), action = argv[0];
const opt = k => { const i = argv.indexOf('--' + k); return i > 0 ? argv[i + 1] : null; }, die = m => { console.error('錯誤：' + m); process.exit(1); };
/* node ai/decide.js push：把前面用 --defer 暫存的決定一次推上去（三個標的只觸發一次引擎執行與一次網頁更新） */
if (action === 'push') { const shp = c => execSync(c, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); let ok = false;
  for (let i = 0; i < 4 && !ok; i++) { try { shp('git push -q origin HEAD:main'); ok = true; } catch (e) { try { shp('git pull -q --rebase origin main'); } catch (e2) {} } }
  if (!ok) die('推送失敗，判斷沒有送出'); console.log('已送出，引擎會在幾分鐘內執行。'); process.exit(0); }
if (!['long', 'short', 'flat', 'hold'].includes(action)) die('第一個參數要是 long、short、flat 或 hold');
const sl = +opt('sl') || 0, tp = +opt('tp') || 0, trail = +opt('trail') || 0, trailAct = +opt('trailAct') || 0, reason = String(opt('reason') || '').trim(), symbol = opt('symbol') || 'TMF', dry = argv.includes('--dry'), force = argv.includes('--force');
if (reason.length < 10) die('--reason 請寫清楚判斷理由（至少 10 個字）');
if ((action === 'long' || action === 'short') && tp > 0 && tp < sl * 1.2 && !force) die('風險報酬比不足：--tp (' + tp + ') 至少需為 --sl (' + sl + ') 的 1.2 倍（若確定要送請加 --force）');
const cfg = JSON.parse(fs.readFileSync(path.join(root, 'config.json'), 'utf8')), s = (cfg.symbols || []).find(x => x.id === symbol);
if (!s || s.type !== 'ai') die(symbol + ' 目前不是「由 Claude 判斷」模式，沒有寫入');
/* 停損停利的單位：期貨用點數，台股與加密貨幣用百分比 */
const mk = s.market || 'fut', isFut = mk === 'fut', entry = action === 'long' || action === 'short';
if (isFut) { if ((entry || sl > 0) && !(sl >= 50 && sl <= 600)) die('停損點數 --sl 要在 50～600 點之間（進場一定要給；hold 有給也要在這個範圍）'); if (tp && tp < 30) die('--tp 太小'); if (trail && trail < 50) die('--trail 太小'); }
else { if ((entry || sl > 0) && !(sl >= 0.5 && sl <= 15)) die('停損百分比 --sl 要在 0.5～15 之間（單位 %；進場一定要給，hold 有給也要在這個範圍）'); if (tp && tp < 0.5) die('--tp 太小'); if (trail && trail < 0.5) die('--trail 太小'); }
if (action === 'short' && !(mk !== 'tw' && s.dir === 'both')) die(symbol + ' 設定為只做多，不能放空');
const sh = c => execSync(c, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
let price = null, pos = null, ddRemNtd = null, eqNow = null;
try {
  sh("git fetch -q origin '+data:refs/remotes/origin/data'");
  const S = JSON.parse(sh('git show origin/data:state.json'));
  price = S.q[symbol] && S.q[symbol].last;
  const a = S.acct[mk], p = a.pos[symbol]; pos = p ? p.qty : 0;
  const eq = a.eq && a.eq.length ? a.eq[a.eq.length - 1][1] : a.cash0, peak = a.peak || eq, lim = +(cfg.risk && cfg.risk.maxDrawdownPct) || 0;
  eqNow = eq; if (lim > 0 && peak > 0) ddRemNtd = Math.max(0, Math.round(peak * (lim - (peak - eq) / peak * 100) / 100));
} catch (e) {}
const mult = { TXF: 200, MXF: 50, TMF: 10 }[symbol] || 10;
if (isFut && entry && ddRemNtd != null && ddRemNtd < 2000 && sl * mult > Math.max(800, ddRemNtd * 0.9) && !force) {
  die('回撤護欄：帳戶剩餘回撤緩衝僅約 ' + ddRemNtd + ' 元，本次 --sl ' + sl + ' 點（' + (sl * mult) + ' 元）可能直接觸發回撤熔斷；請縮小停損、改用 hold，或明確加 --force');
}
/* 台股與加密貨幣：這筆單停損時大約會賠多少（部位約占帳戶 pct%），超過剩餘回撤緩衝就擋下來 */
if (!isFut && entry && ddRemNtd != null && eqNow != null && !force) { const est = eqNow * (+s.pct || 20) / 100 * sl / 100; if (est > ddRemNtd * 0.9) die('回撤護欄：這筆單停損約賠 ' + Math.round(est) + '，超過帳戶剩餘回撤緩衝 ' + ddRemNtd + '；請縮小停損或改用 hold'); }
/* 對照可回測的規則（目前只有台指期）：方向和規則不同就要寫明偏離原因，之後才能比較「照規則」和「實際判斷」哪個好 */
let rule = null; const deviate = String(opt('deviate') || '').trim();
if (isFut) { try { const HD = JSON.parse(sh('git show origin/data:histD.json')); let HC = null; try { HC = JSON.parse(sh('git show origin/data:histC.json')); } catch (e) {} const v = require('../engine/rules.js').verdict(HD, HC, cfg); if (v) rule = { date: v.date, target: v.target, signal: v.signal }; } catch (e) {} }
if (!isFut) { try { const RU = require('../engine/rules.js'), dirG = RU.GENERIC_OFFICIAL[symbol] || 'long'; let gb = null; if (mk === 'crypto') { const HX = JSON.parse(sh('git show origin/data:histX.json')); gb = HX[symbol] ? RU.toBars(HX[symbol]) : null; } else { const b = RU.dropOpenDaily((JSON.parse(sh('git show origin/data:state.json')).bars || {})[symbol] || [], Date.now()); if (b.length > 1 && b[b.length - 1].t - b[b.length - 2].t >= 86400) gb = RU.toBars(b.map(x => [x.t, x.o, x.h, x.l, x.c])); } const v = gb ? RU.verdictGeneric(gb, dirG) : null; if (v) rule = { date: v.date, target: v.target, signal: v.signal }; } catch (e) {} }
/* 規則用的日 K 過期時（例如資料來源被擋），規則的判定不能當成把關依據：標記起來、印出警告，不拿它要求或免除偏離原因 */
if (rule) { let hol = []; try { hol = (JSON.parse(sh('git show origin/data:context.json')).hol || {}).dates || []; } catch (e) {}
  if (require('../engine/rules.js').ruleStale(rule.date, Date.now(), mk, hol)) { rule.stale = true; console.error('⚠ 規則用的日 K 只到 ' + rule.date + '，已經過期，這次無法對照規則（紀錄會標記 stale）'); } }
if (rule && !rule.stale && entry) { const want = action === 'long' ? 1 : -1; if (want !== rule.target && deviate.length < 10) die('這次' + (want > 0 ? '做多' : '放空') + '和規則的目標部位（' + (rule.target > 0 ? '做多' : rule.target < 0 ? '放空' : '空手') + '）不同。若確定要做，請加 --deviate "偏離規則的原因"（至少 10 個字）；否則改送 hold'); }
const ts = Date.now(), id = new Date(ts + 8 * 3600e3).toISOString().slice(0, 16).replace(/[-:T]/g, '') + '-' + Math.random().toString(36).slice(2, 6);
/* 團隊討論：技術面、籌碼面、消息面各自表態（long／short／hold），風控表態（ok／no），反方提出質疑，最後由主審決定。
   每個角色的立場都記進紀錄，之後才能統計誰比較準。進場的門檻寫死在這裡：三個分析角色至少兩個同方向、沒有人反方向、風控同意 */
const role = (k, allowed) => { const raw = String(opt(k) || '').trim(), m = raw.match(/^([a-zA-Z]+)\s*[：:]\s*([\s\S]+)$/); if (!m) return null; const view = m[1].toLowerCase(); if (allowed.indexOf(view) < 0 || m[2].trim().length < 8) return null; return { view, why: m[2].trim().slice(0, 240) }; };
/* 加密貨幣沒有可靠的籌碼資料時，籌碼面可以表態 na（不計票），這時技術面與消息面必須都同意才能進場 */
const team = { tech: role('tech', ['long', 'short', 'hold']), chips: role('chips', mk === 'crypto' ? ['long', 'short', 'hold', 'na'] : ['long', 'short', 'hold']), macro: role('macro', ['long', 'short', 'hold']), risk: role('risk', ['ok', 'no']), bear: String(opt('bear') || '').trim().slice(0, 300) };
const miss = ['tech', 'chips', 'macro', 'risk'].filter(k => !team[k]); if (team.bear.length < 15) miss.push('bear');
if (miss.length) die('團隊意見不完整（' + miss.join('、') + '）。格式：--tech "long：理由" --chips "hold：理由" --macro "short：理由"（三者擇一 long／short／hold）、--risk "ok：理由"（ok 或 no）、--bear "反方的質疑，至少 15 個字"');
if (entry) { const dir = action, opp = action === 'long' ? 'short' : 'long', views = [team.tech.view, team.chips.view, team.macro.view].filter(v => v !== 'na'), agree = views.filter(v => v === dir).length, against = views.filter(v => v === opp).length;
  if (agree < 2 || against > 0 || team.risk.view !== 'ok') die('團隊門檻未過：技術面、籌碼面、消息面同意' + (dir === 'long' ? '做多' : '放空') + '的有 ' + agree + ' 個、反方向 ' + against + ' 個、風控「' + team.risk.view + '」。進場需要至少 2 個同方向、沒有反方向、風控 ok；請改送 hold，不要為了過門檻而改寫角色意見'); }
const d = { id, ts, symbol, market: mk, action, sl, tp, trail, unit: isFut ? 'pts' : 'pct', reason, team };
if (trailAct > 0) d.trailAct = trailAct;
if (rule) { d.rule = rule; if (deviate) d.deviate = deviate; }
const news = (opt('news') || '').split(/[｜|]/).map(x => x.trim()).filter(Boolean).slice(0, 6);
console.log(JSON.stringify(Object.assign({ price, pos, news }, d), null, 1));
if (dry) { console.log('（--dry：沒有寫入）'); process.exit(0); }
/* 每個標的保留最新一筆；其他標的還沒過期（40 分鐘內）的決定要留著，不然會被這次蓋掉 */
let others = []; try { others = (JSON.parse(fs.readFileSync(path.join(__dirname, 'decision.json'), 'utf8')).items || []).filter(x => x && x.symbol !== symbol && ts - x.ts < 40 * 60000); } catch (e) {}
fs.writeFileSync(path.join(__dirname, 'decision.json'), JSON.stringify({ items: others.concat([d]) }, null, 1) + '\n');
fs.appendFileSync(path.join(__dirname, 'journal.jsonl'), JSON.stringify(Object.assign({}, d, { price, pos, news })) + '\n');
/* 推上 GitHub；剛好有別人同時更新就重新對齊再推一次 */
try {
  sh('git add ai/decision.json ai/journal.jsonl');
  sh('git -c user.name="Claude" -c user.email="noreply@anthropic.com" commit -q -m "Claude 判斷：' + symbol + ' ' + action + '"');
  if (argv.includes('--defer')) { console.log('已暫存（還沒送出）。全部標的都暫存後，執行 node ai/decide.js push 一次送出。'); process.exit(0); }
  let ok = false; for (let i = 0; i < 4 && !ok; i++) { try { sh('git push -q origin HEAD:main'); ok = true; } catch (e) { try { sh('git pull -q --rebase origin main'); } catch (e2) {} } }
  if (!ok) die('推送失敗，這次判斷沒有送出');
  console.log('已送出，引擎會在幾分鐘內執行。');
} catch (e) { die('送出失敗：' + String(e.message).split('\n').slice(0, 3).join(' ')); }
