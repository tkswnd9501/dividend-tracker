// 배당 트래커 디스코드 봇 (Cloudflare 워커)
// - 1분마다(또는 /run 호출 즉시) 디스코드 채널을 확인
// - 토스 알림 문구·직접 입력 → 바로 해석해서 GitHub 저장소 data/dividends.csv 에 기록
// - 스크린샷 → Workers AI 로 읽고 검증되면 기록, 실패하면 GitHub Actions(OCR)로 넘김
const DONE = ['✅', '♻️', '❌', '❓'];
const SEEN = '👀';
const API = 'https://discord.com/api/v10';
const VISION = '@cf/meta/llama-3.2-11b-vision-instruct';

export default {
  async scheduled(_e, env, ctx) { ctx.waitUntil(run(env).catch((e) => console.log('run error', e.stack || e))); },
  async fetch(req, env) {
    const u = new URL(req.url);
    if (u.pathname === '/test-ai') return new Response(JSON.stringify(await testAi(env).catch((e) => ({ error: String(e.stack || e) })), null, 1), { headers: { 'content-type': 'application/json; charset=utf-8' } });
    const out = await run(env, { diag: u.pathname !== '/run' }).catch((e) => ({ error: String(e) }));
    return new Response(JSON.stringify(out, null, 1), { headers: { 'content-type': 'application/json; charset=utf-8' } });
  },
};

let guildOwner = null;
const kst = (d = new Date()) => new Date(d.getTime() + 9 * 3600e3).toISOString().slice(0, 10);

async function run(env, { diag = false } = {}) {
  const out = {};
  const dh = { Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`, 'User-Agent': 'DiscordBot (dividend-tracker, 3.0)', 'Content-Type': 'application/json' };
  const ch = `${API}/channels/${env.DISCORD_CHANNEL_ID}/messages`;
  if (!guildOwner) {
    const c = await fetch(`${API}/channels/${env.DISCORD_CHANNEL_ID}`, { headers: dh });
    if (c.ok) { const gid = (await c.json()).guild_id; if (gid) { const g = await fetch(`${API}/guilds/${gid}`, { headers: dh }); if (g.ok) guildOwner = (await g.json()).owner_id; } }
  }
  const owners = new Set([env.DISCORD_OWNER_ID, guildOwner].filter(Boolean));
  const r = await fetch(`${ch}?limit=20`, { headers: dh });
  out.discordRead = r.status;
  if (!r.ok) return out;
  const cutoff = Date.now() - 2 * 864e5;
  const pending = (await r.json()).filter((m) =>
    ((owners.has(m.author?.id) && !m.author?.bot) || m.webhook_id) &&
    new Date(m.timestamp).getTime() > cutoff &&
    ((m.attachments || []).length || (m.content || '').trim()) &&
    !(m.reactions || []).some((x) => x.me && DONE.includes(x.emoji?.name))).reverse();
  out.pending = pending.length;
  if (!pending.length || diag) return out;

  const gh = new GitHub(env);
  const tickers = await gh.tickers();
  let fallback = false;
  out.done = [];
  for (const m of pending.slice(0, 5)) {
    const seen = (m.reactions || []).some((x) => x.me && x.emoji?.name === SEEN);
    if (!seen) await fetch(`${ch}/${m.id}/reactions/${encodeURIComponent(SEEN)}/@me`, { method: 'PUT', headers: dh });
    const mdate = kst(new Date(m.timestamp));
    const imgs = (m.attachments || []).filter((a) => /^image\/(png|jpe?g|webp)/.test(a.content_type || ''));
    let recs = [];
    if (imgs.length) {
      // 이미 한 번 시도했는데(👀 후 2분 넘게) 남아 있으면 AI 는 건너뛰고 Actions OCR 로
      if (seen && Date.now() - new Date(m.timestamp).getTime() > 2 * 60e3) { fallback = true; continue; }
      for (const a of imgs.slice(0, 3)) {
        const rec = await readImage(env, a, tickers, mdate).catch((e) => { console.log('vision', e); return null; });
        if (rec) recs.push(rec);
      }
      if (!recs.length) { fallback = true; continue; }   // Actions OCR 가 이어서 처리
    } else {
      recs = m.content.split(/\n\s*\n/).map((c) => parseText(c, mdate, tickers)).filter(Boolean);
    }
    // 토스 매수 알림: "QQQM 구매 성공 991원($0.72) 구매했어요."
    const buy = !imgs.length && parseBuy(m.content || '');
    if (buy) {
      buy.date = etDate(new Date(m.timestamp));   // 미국장 거래일 기준
      let reply = null, emo = '✅';
      try {
        buy.ticker = await resolveTicker(gh, buy.name);
        if (!buy.ticker) { emo = '❓'; reply = `❓ '${buy.name}'의 티커를 모르겠어요. \`티커 ${buy.name} KO\` 처럼 보내주시면 기억하고 이 매수(${buy.krw.toLocaleString('ko-KR')}원)도 기록할게요.`; }
        else reply = await recordBuy(gh, buy);
      } catch (e) { reply = '❌ 매수 기록 실패: ' + e.message; emo = '❌'; }
      if (reply) await fetch(ch, { method: 'POST', headers: dh, body: JSON.stringify({ content: reply, message_reference: { message_id: m.id, fail_if_not_exists: false }, allowed_mentions: { parse: [] } }) });
      await fetch(`${ch}/${m.id}/reactions/${encodeURIComponent(emo)}/@me`, { method: 'PUT', headers: dh });
      out.done.push('buy'); continue;
    }
    // 티커 이름 등록: "티커 코카콜라 KO" → 기억하고, ❓ 로 남은 매수 알림을 다시 처리
    const tm = !imgs.length && (m.content || '').normalize('NFKC').match(/^\s*티커\s+(.+?)\s+([A-Za-z][A-Za-z0-9.]{0,9})\s*$/);
    if (tm) {
      const name = tm[1].trim(), tk = tm[2].toUpperCase(); let reply;
      try {
        await addTickerName(gh, name, tk);
        const redo = [];
        const recent = await (await fetch(`${ch}?limit=50`, { headers: dh })).json();
        for (const q of recent) {
          if (!(q.reactions || []).some((x) => x.me && x.emoji?.name === '❓')) continue;
          const b = parseBuy(q.content || ''); if (!b || b.name !== name) continue;
          b.ticker = tk; b.date = etDate(new Date(q.timestamp));
          const r = await recordBuy(gh, b); redo.push(`${b.date} ${tk} ${b.krw.toLocaleString('ko-KR')}원` + (r ? '\n' + r : ''));
          await fetch(`${ch}/${q.id}/reactions/${encodeURIComponent('✅')}/@me`, { method: 'PUT', headers: dh });
        }
        reply = `✅ '${name}' = ${tk} 로 기억할게요.` + (redo.length ? '\n밀린 매수 기록:\n' + redo.join('\n') : '');
      } catch (e) { reply = '❌ 저장 실패: ' + e.message; }
      await fetch(ch, { method: 'POST', headers: dh, body: JSON.stringify({ content: reply, message_reference: { message_id: m.id, fail_if_not_exists: false }, allowed_mentions: { parse: [] } }) });
      await fetch(`${ch}/${m.id}/reactions/${encodeURIComponent('✅')}/@me`, { method: 'PUT', headers: dh });
      continue;
    }
    // 자동매수 명령: "자동매수 VOO 2000" / "자동매수 VOO 중지" / "자동매수"(목록)
    if (!imgs.length && /^\s*자동\s*매수/.test(m.content || '')) {
      let reply, ok = true;
      try { reply = await autoBuyCommand(gh, m.content, mdate); } catch (e) { reply = '❌ 자동매수 변경 실패: ' + e.message; ok = false; }
      await fetch(ch, { method: 'POST', headers: dh, body: JSON.stringify({ content: reply, message_reference: { message_id: m.id, fail_if_not_exists: false }, allowed_mentions: { parse: [] } }) });
      await fetch(`${ch}/${m.id}/reactions/${encodeURIComponent(ok ? '✅' : '❌')}/@me`, { method: 'PUT', headers: dh });
      out.done.push('auto'); continue;
    }
    const lines = []; let emoji = '❌';
    if (recs.length) {
      const res = await gh.addDividends(recs);
      res.forEach(({ rec, added }) => {
        const label = `${rec.date} ${rec.ticker} ` + (rec.currency === 'USD' ? `$${rec.amount}` : `${Number(rec.amount).toLocaleString('ko-KR')}원`) + (rec.gross ? ` (세전 $${rec.gross})` : '');
        if (added) { lines.push('✅ 기록: ' + label); emoji = '✅'; } else { lines.push('♻️ 이미 있음: ' + label); if (emoji === '❌') emoji = '♻️'; }
      });
    } else lines.push('❌ 배당 내역을 읽지 못했어요. 이렇게 보내주세요: `2026-12-15 SCHD 0.12 세전 0.14` (날짜·세전 생략 가능)\n자동매수 변경은 `자동매수 VOO 2000`, 목록은 `자동매수`');
    // 휴대폰 웹훅(MacroDroid)으로 온 걸 못 읽었으면 답장 없이 ❌ 반응만 (시험 실행 등으로 채널이 지저분해지지 않게)
    if (!(m.webhook_id && emoji === '❌')) await fetch(ch, { method: 'POST', headers: dh, body: JSON.stringify({ content: lines.join('\n'), message_reference: { message_id: m.id, fail_if_not_exists: false }, allowed_mentions: { parse: [] } }) });
    await fetch(`${ch}/${m.id}/reactions/${encodeURIComponent(emoji)}/@me`, { method: 'PUT', headers: dh });
    out.done.push(emoji);
  }
  if (fallback) out.fallback = await gh.dispatchOcr();
  return out;
}

// 점검용: 채널의 가장 최근 이미지로 AI 인식만 해보고 결과를 보여줌 (기록하지 않음)
async function testAi(env) {
  const dh = { Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`, 'User-Agent': 'DiscordBot (dividend-tracker, 3.0)' };
  const msgs = await (await fetch(`${API}/channels/${env.DISCORD_CHANNEL_ID}/messages?limit=30`, { headers: dh })).json();
  const m = msgs.find((x) => (x.attachments || []).some((a) => /^image\//.test(a.content_type || '')));
  if (!m) return { error: '이미지 메시지 없음' };
  const a = m.attachments.find((x) => /^image\//.test(x.content_type || ''));
  const tickers = await new GitHub(env).tickers();
  const dbg = {};
  let rec = null, error = null;
  try { rec = await readImage(env, a, tickers, kst(new Date(m.timestamp)), dbg); } catch (e) { error = String(e); }
  return { message: m.timestamp, error, accepted: rec, model: dbg.model, raw: dbg.raw, parsed: dbg.parsed, fetch: dbg.fetch, attempts: dbg.attempts };
}

// ───────── 토스 매수 알림 → data/buys.csv 실제 매수 기록 + 자동매수 금액 자동 변경 ─────────
const BUY_RATE = 0.991;   // 토스 주식 모으기: 1,000원 주문 → 약 991원 매수 (환전 등)
function parseBuy(text) {
  const t = (text || '').normalize('NFKC');
  const m = t.match(/(?:^|\s)([^\s][^\n]*?)\s*구매\s*성공[\s\S]*?([\d,]+)\s*원\s*\(\s*\$\s*([\d.,]+)\s*\)/);
  if (!m) return null;
  const krw = +m[2].replace(/,/g, ''), usd = +m[3].replace(/,/g, '');
  return krw > 0 && usd > 0 ? { name: m[1].trim(), krw, usd } : null;
}
// 토스 알림의 종목 이름 → 티커 (ETF 는 티커 그대로, 개별주는 한글 이름으로 올 수 있음)
const NAME_MAP = { '코카콜라': 'KO', '테슬라': 'TSLA', '애플': 'AAPL', '마이크로소프트': 'MSFT', '엔비디아': 'NVDA', '아마존': 'AMZN',
  '알파벳 A': 'GOOGL', '알파벳 C': 'GOOG', '알파벳': 'GOOGL', '구글': 'GOOGL', '메타': 'META', '메타 플랫폼스': 'META', '브로드컴': 'AVGO',
  '넷플릭스': 'NFLX', '리얼티 인컴': 'O', '리얼티인컴': 'O', '존슨앤드존슨': 'JNJ', '존슨앤존슨': 'JNJ', '프록터앤드갬블': 'PG', '펩시코': 'PEP',
  '맥도날드': 'MCD', '스타벅스': 'SBUX', '월마트': 'WMT', '코스트코': 'COST', '버크셔 해서웨이 B': 'BRK.B', '비자': 'V', '마스터카드': 'MA',
  'JP모건 체이스': 'JPM', 'JP모간 체이스': 'JPM', 'JP모건': 'JPM', 'JP모간': 'JPM', '제이피모건': 'JPM', '제이피모간': 'JPM', '제이피모간 체이스': 'JPM', '알트리아': 'MO', '알트리아 그룹': 'MO', '버라이즌': 'VZ', '버라이즌 커뮤니케이션즈': 'VZ', '버라이즌 커뮤니케이션스': 'VZ', 'AT&T': 'T', '애브비': 'ABBV',
  '화이자': 'PFE', '쉐브론': 'CVX', '엑슨모빌': 'XOM', '홈디포': 'HD', '팔란티어': 'PLTR', 'AMD': 'AMD', '인텔': 'INTC', '퀄컴': 'QCOM',
  '아이온큐': 'IONQ', '유나이티드헬스': 'UNH', '일라이 릴리': 'LLY', '록히드 마틴': 'LMT', '3M': 'MMM', 'IBM': 'IBM', '오라클': 'ORCL' };
async function resolveTicker(gh, name) {
  const n = name.normalize('NFKC').trim();
  if (/^[A-Z][A-Z0-9.]{0,9}$/.test(n)) return n;
  const st = await gh.get('data/settings.yml');
  const custom = {};
  const blk = (st?.text || '').split('\n');
  const i0 = blk.findIndex((l) => /^ticker_names:/.test(l));
  if (i0 >= 0) for (let i = i0 + 1; i < blk.length && /^\s+\S/.test(blk[i]); i++) {
    const m = blk[i].match(/^\s+"?([^":]+?)"?\s*:\s*"?([A-Za-z0-9.]+)"?/); if (m) custom[m[1].trim()] = m[2].toUpperCase();
  }
  const hold = {};
  const h = await gh.get('data/holdings.yml');
  for (const m of (h?.text || '').matchAll(/ticker:\s*"?([A-Za-z0-9.]+)"?\s*\n\s*name:\s*"?([^"\n]+)"?/g)) hold[m[2].trim()] = m[1].toUpperCase();
  return custom[n] || hold[n] || NAME_MAP[n] || NAME_MAP[n.replace(/\s+/g, '')] || null;
}
async function addTickerName(gh, name, ticker) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const f = await gh.get('data/settings.yml');
    let t = f.text.replace(/\n*$/, '\n');
    if (!/^ticker_names:/m.test(t)) t += '\n# 토스 알림의 한글 종목명 → 티커 (디스코드에서 "티커 코카콜라 KO" 로 추가)\nticker_names:\n';
    const lines = t.split('\n'); const i0 = lines.findIndex((l) => /^ticker_names:/.test(l));
    let j = i0 + 1; while (j < lines.length && /^\s+\S/.test(lines[j])) j++;
    lines.splice(j, 0, `  "${name}": ${ticker}`);
    const r = await gh.put('data/settings.yml', lines.join('\n'), f.sha, `티커 이름 추가: ${name} → ${ticker}`);
    if (r.ok) return;
    if (r.status !== 409) throw new Error('GitHub 저장 실패 ' + r.status);
  }
}
function etDate(d) {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  return p;   // YYYY-MM-DD
}
async function recordBuy(gh, b) {
  // 1) 실제 매수 기록
  for (let attempt = 0; attempt < 3; attempt++) {
    const f = await gh.get('data/buys.csv');
    const lines = (f?.text || 'date,ticker,amount_krw,amount_usd,memo\n').trimEnd().split('\n');
    const head = lines.shift();
    if (lines.some((l) => { const c = l.split(','); return c[0] === b.date && c[1] === b.ticker; })) break;  // 이미 있음
    lines.push([b.date, b.ticker, b.krw, b.usd, '토스 알림'].join(','));
    lines.sort();
    const r = await gh.put('data/buys.csv', [head, ...lines].join('\n') + '\n', f?.sha, `매수 기록: ${b.date} ${b.ticker}`);
    if (r.ok) break;
    if (r.status !== 409) throw new Error('GitHub 저장 실패 ' + r.status);
  }
  // 2) 자동매수 계획과 금액 비교 → 다르면 자동 변경, 없으면 추가
  const st = await gh.get('data/settings.yml');
  const plan = (st?.text || '').split('\n').map((l) => l.match(AB_LINE)).filter(Boolean)
    .map((m) => ({ ticker: m[2].toUpperCase(), amount: +m[4], start: m[6], end: (m[8].match(/end:\s*"?([\d-]+)/) || [])[1] || null }))
    .find((p) => p.ticker === b.ticker && !p.end);
  const guess = Math.max(100, Math.round(b.krw / BUY_RATE / 100) * 100);   // 991원 → 1,000원
  if (!plan) {
    // 한 번 산 건 그 매수만 기록. 7일 안에 다른 날 또 사지면 매일 자동매수로 보고 등록
    const bf = await gh.get('data/buys.csv');
    const days = new Set((bf?.text || '').split('\n').map((l) => l.split(',')).filter((c) => c[1] === b.ticker && c[0] !== b.date && c[0] >= addDays(b.date, -7) && c[0] < b.date).map((c) => c[0]));
    if (!days.size) return `🛒 ${b.ticker} ${b.krw.toLocaleString('ko-KR')}원 매수를 기록했어요. (며칠 연속으로 사지면 매일 자동매수로 등록할게요)`;
    const r = await autoBuyCommand(gh, `자동매수 ${b.ticker} ${guess}`, b.date);
    return `🆕 ${b.ticker}가 연속으로 사져서 매일 자동매수(하루 ${guess.toLocaleString('ko-KR')}원)로 등록했어요.\n` + r;
  }
  if (Math.abs(b.krw / BUY_RATE - plan.amount) / plan.amount > 0.15 && guess !== plan.amount) {
    const r = await autoBuyCommand(gh, `자동매수 ${b.ticker} ${guess}`, b.date);
    return `🔁 ${b.ticker} 매수 금액이 ${b.krw.toLocaleString('ko-KR')}원으로 바뀌어서 자동매수를 하루 ${guess.toLocaleString('ko-KR')}원으로 변경했어요.\n` + r;
  }
  return null;   // 평소엔 조용히 ✅ 만
}

// ───────── 자동매수 명령 (data/settings.yml 의 auto_buys 수정) ─────────
const AB_LINE = /^(\s*-\s*\{\s*ticker:\s*"?)([A-Za-z0-9.]+)("?\s*,\s*amount_krw:\s*)(\d+)(\s*,\s*start:\s*"?)([\d-]+)("?)(.*?)\}\s*$/;
function addDays(d, n) { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); }
async function autoBuyCommand(gh, text, today) {
  const f = await gh.get('data/settings.yml');
  if (!f) throw new Error('settings.yml 을 못 읽음');
  const lines = f.text.split('\n');
  const plans = lines.map((l, i) => { const m = l.match(AB_LINE); return m && { i, m, ticker: m[2].toUpperCase(), amount: +m[4], start: m[6], end: (m[8].match(/end:\s*"?([\d-]+)/) || [])[1] || null }; }).filter(Boolean);
  const active = plans.filter((p) => !p.end);
  const list = () => active.length ? active.map((p) => `• ${p.ticker} 하루 ${p.amount.toLocaleString('ko-KR')}원 (${p.start}~)`).join('\n') + `\n합계 하루 ${active.reduce((a, p) => a + p.amount, 0).toLocaleString('ko-KR')}원` : '진행 중인 자동매수가 없어요.';
  const cmds = [...text.matchAll(/자동\s*매수\s+([A-Za-z][A-Za-z0-9.]{0,9})\s+([\d,]+\s*원?|중지|정지|끝|해지)/g)];
  if (!cmds.length) return '📋 지금 자동매수\n' + list() + '\n\n바꾸기: `자동매수 VOO 2000` · 멈추기: `자동매수 VOO 중지`';
  // 미국장은 한국 밤에 열리므로, 오늘 바꾸면 오늘 밤 매수부터 적용 (그 전날까지가 이전 금액)
  const start = today, endPrev = addDays(today, -1), msgs = [];
  for (const c of cmds) {
    const t = c[1].toUpperCase(), stop = /중지|정지|끝|해지/.test(c[2]), amt = stop ? 0 : +c[2].replace(/[^\d]/g, '');
    if (!stop && !(amt >= 100)) { msgs.push(`❌ ${t}: 금액을 100원 이상으로 적어주세요`); continue; }
    const cur = active.find((p) => p.ticker === t);
    if (cur) {
      if (cur.start >= start) {  // 오늘 시작한 계획이면 그 줄을 바로 고치고 끝
        lines[cur.i] = stop ? null : cur.m[1] + cur.m[2] + cur.m[3] + amt + cur.m[5] + cur.m[6] + cur.m[7] + cur.m[8].replace(/\s*$/, ' ') + '}';
        active.splice(active.indexOf(cur), 1);
        if (stop) msgs.push(`⏹️ ${t}: 자동매수 중지`);
        else { active.push({ ...cur, amount: amt }); msgs.push(`✅ ${t}: ${cur.amount.toLocaleString('ko-KR')}원 → ${amt.toLocaleString('ko-KR')}원 (${start}부터)`); }
        continue;
      } else {
        lines[cur.i] = cur.m[1] + cur.m[2] + cur.m[3] + cur.m[4] + cur.m[5] + cur.m[6] + cur.m[7] + cur.m[8].replace(/\s*$/, '') + `, end: "${endPrev}" }`;
      }
      active.splice(active.indexOf(cur), 1);
    } else if (stop) { msgs.push(`ℹ️ ${t}: 진행 중인 자동매수가 없어요`); continue; }
    if (!stop) {
      const last = Math.max(...lines.map((l, i) => (l && AB_LINE.test(l) ? i : -1)), lines.findIndex((l) => /^auto_buys:/.test(l || '')));
      if (last < 0) throw new Error('settings.yml 에 auto_buys 가 없음');
      lines.splice(last + 1, 0, `  - { ticker: ${t}, amount_krw: ${amt}, start: "${start}" }`);
      active.push({ ticker: t, amount: amt, start });
      msgs.push(`✅ ${t}: ${cur ? cur.amount.toLocaleString('ko-KR') + '원 → ' : '새로 추가 '}${amt.toLocaleString('ko-KR')}원 (${start}부터)`);
    } else msgs.push(`⏹️ ${t}: 자동매수 중지 (${endPrev}까지 기록)`);
  }
  const changed = msgs.some((x) => /^[✅⏹]/.test(x));
  if (changed) {
    const r = await gh.put('data/settings.yml', lines.filter((l) => l !== null).join('\n'), f.sha, '디스코드: 자동매수 변경');
    if (!r.ok) throw new Error('GitHub 저장 실패 ' + r.status);
  }
  return msgs.join('\n') + '\n\n📋 지금 자동매수\n' + list();
}

// ───────── GitHub 저장소 읽기·쓰기 ─────────
class GitHub {
  constructor(env) {
    this.repo = env.GITHUB_REPO;
    this.h = { Authorization: `Bearer ${env.GH_DISPATCH_TOKEN}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'dividend-tracker-worker' };
  }
  async get(path) {
    const r = await fetch(`https://api.github.com/repos/${this.repo}/contents/${path}?ref=main`, { headers: this.h });
    if (!r.ok) return null;
    const j = await r.json();
    const bin = atob(j.content.replace(/\n/g, ''));
    return { sha: j.sha, text: new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))) };
  }
  async put(path, text, sha, message) {
    const bytes = new TextEncoder().encode(text); let bin = '';
    for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return fetch(`https://api.github.com/repos/${this.repo}/contents/${path}`, { method: 'PUT', headers: this.h,
      body: JSON.stringify({ message, content: btoa(bin), sha, branch: 'main' }) });
  }
  async tickers() {
    const set = new Set();
    for (const f of ['data/holdings.yml', 'data/accounts.yml']) {
      const d = await this.get(f);
      for (const m of (d?.text || '').matchAll(/ticker:\s*["']?([A-Za-z0-9.]+)/g)) set.add(m[1].toUpperCase().split('.')[0]);
    }
    return [...set].sort((a, b) => b.length - a.length);
  }
  async addDividends(recs) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const f = await this.get('data/dividends.csv');
      const lines = (f?.text || 'date,ticker,amount,currency,gross,reinvest_ticker,reinvest_qty,reinvest_price_usd,memo\n').trimEnd().split('\n');
      const head = lines.shift();
      const rows = lines.map((l) => l.split(','));
      const res = recs.map((rec) => {
        const dup = rows.some((c) => c[0] === rec.date && (c[1] || '').toUpperCase() === rec.ticker && Number(c[2]) === Number(rec.amount));
        if (!dup) rows.push([rec.date, rec.ticker, rec.amount, rec.currency, rec.gross || '', '', '', '', '디스코드 자동 기록']);
        return { rec, added: !dup };
      });
      if (!res.some((x) => x.added)) return res;
      rows.sort((a, b) => a[0].localeCompare(b[0]));
      const r = await this.put('data/dividends.csv', [head, ...rows.map((c) => c.join(','))].join('\n') + '\n', f?.sha, '디스코드 배당 기록');
      if (r.ok) return res;
      if (r.status !== 409) throw new Error('GitHub 저장 실패 ' + r.status);
    }
    throw new Error('GitHub 저장 충돌');
  }
  async dispatchOcr() {
    const wf = `https://api.github.com/repos/${this.repo}/actions/workflows/discord.yml`;
    const last = await fetch(`${wf}/runs?per_page=1`, { headers: this.h });
    if (last.ok) {
      const run = (await last.json()).workflow_runs?.[0];
      if (run && (run.status !== 'completed' || Date.now() - new Date(run.created_at).getTime() < 3 * 60e3)) return 'waiting';
    }
    const d = await fetch(`${wf}/dispatches`, { method: 'POST', headers: this.h, body: JSON.stringify({ ref: 'main' }) });
    return d.status;
  }
}

// ───────── 스크린샷 읽기 (Workers AI) ─────────
const PROMPT = `This is a screenshot of the Korean brokerage app Toss (토스증권).
If it is a foreign dividend deposit detail screen (거래유형: 외화배당금입금), reply with ONLY this JSON and nothing else:
{"dividend":true,"ticker":"SCHD","date":"YYYY-MM-DD","net":0.12,"gross":0.14,"tax":0.02,"fee":0}
- ticker: the US ticker shown at the top
- net: the big dollar amount at the top
- date: 입금일시
- gross: 총 금액(세전), tax: 외국납부세금, fee: 수수료
If it is not such a screen, reply {"dividend":false}.`;

async function fetchImage(a, dbg) {
  // 1) 디스코드 미디어 프록시로 줄인 이미지(jpeg/png 요청) → 2) 원본
  const tries = [];
  tries.push(a.url);
  for (const url of tries) {
    const r = await fetch(url, { headers: { Accept: 'image/jpeg,image/png;q=0.9' } });
    const type = (r.headers.get('content-type') || '').split(';')[0];
    const buf = new Uint8Array(await r.arrayBuffer());
    (dbg.fetch = dbg.fetch || []).push({ status: r.status, type, size: buf.length });
    if (r.ok && /image\/(jpeg|png)/.test(type) && buf.length < 4e6) return { buf, type };
  }
  throw new Error('이미지를 jpeg/png 로 받지 못함');
}
function b64(buf) { let bin = ''; for (let i = 0; i < buf.length; i += 8192) bin += String.fromCharCode(...buf.subarray(i, i + 8192)); return btoa(bin); }

async function readImage(env, a, tickers, mdate, dbg = {}) {
  const { buf, type } = await fetchImage(a, dbg);
  const dataUrl = `data:${type};base64,${b64(buf)}`;
  // 모델·입력 형식을 차례로 시도 (Workers AI 버전에 따라 받는 형식이 달라서)
  const attempts = [
    [VISION, { messages: [{ role: 'user', content: [{ type: 'text', text: PROMPT }, { type: 'image_url', image_url: { url: dataUrl } }] }], max_tokens: 200, temperature: 0 }],
    [VISION, { messages: [{ role: 'user', content: PROMPT }], image: Array.from(buf), max_tokens: 200, temperature: 0 }],
    ['@cf/google/gemma-3-12b-it', { messages: [{ role: 'user', content: [{ type: 'text', text: PROMPT }, { type: 'image_url', image_url: { url: dataUrl } }] }], max_tokens: 200, temperature: 0 }],
    ['@cf/llava-hf/llava-1.5-7b-hf', { prompt: PROMPT, image: Array.from(buf), max_tokens: 200 }],
  ];
  let res = null; dbg.attempts = [];
  for (const [model, input] of attempts) {
    try {
      try { res = await env.AI.run(model, input); }
      catch (e) {
        if (!/agree/i.test(String(e))) throw e;
        await env.AI.run(model, { prompt: 'agree' });  // 모델 라이선스 동의 (처음 한 번)
        res = await env.AI.run(model, input);
      }
      dbg.attempts.push({ model, ok: true }); dbg.model = model; break;
    } catch (e) { dbg.attempts.push({ model, error: String(e).slice(0, 160) }); res = null; }
  }
  if (!res) throw new Error('AI 인식 실패: ' + JSON.stringify(dbg.attempts));
  // 모델이 JSON 을 이미 객체로 돌려주는 경우와 글로 돌려주는 경우 모두 처리
  const out = res?.response ?? res?.description ?? res?.result?.response ?? res;
  let j = {};
  if (out && typeof out === 'object') { j = out; dbg.raw = JSON.stringify(out); }
  else {
    const txt = String(out); dbg.raw = txt;
    try { j = JSON.parse((txt.match(/\{[\s\S]*\}/) || ['{}'])[0]); } catch (e) { /* 아래에서 거절 */ }
  }
  dbg.parsed = j;
  if (!j.dividend) return null;
  const ticker = String(j.ticker || '').toUpperCase();
  const net = Number(j.net), gross = j.gross == null ? null : Number(j.gross), tax = Number(j.tax || 0), fee = Number(j.fee || 0);
  // 날짜: "2026-12-15", "2026년 12월 15일 07:46", "2026.12.15" 등 모두 허용
  const dm = String(j.date || '').match(/(20\d{2})\D{1,3}(\d{1,2})\D{1,3}(\d{1,2})/);
  const date = dm ? ymd(+dm[1], +dm[2], +dm[3]) : null;
  // 검증: 아는 종목, 날짜, 세전-세금-수수료 = 세후
  if (!tickers.includes(ticker) || !date || date > mdate || !(net > 0)) return null;
  if (gross == null || Math.abs(gross - tax - fee - net) > 0.011) return null;
  return { date, ticker, amount: String(net), currency: 'USD', gross: String(gross) };
}

// ───────── 문구 해석 (scripts/discord_ingest.py 의 parse_text 와 같은 규칙) ─────────
function parseText(raw, today, tickers) {
  const text = (raw || '').normalize('NFKC').trim();
  if (!text || !tickers.length) return null;
  const compact = text.replace(/\s+/g, '');
  const tkRe = new RegExp(`\\b(${tickers.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\b`, 'g');
  const syms = [...new Set([...text.toUpperCase().matchAll(tkRe)].map((m) => m[1]))];
  if (syms.length !== 1) return null;
  const sym = syms[0];
  let date = null, m;
  if ((m = compact.match(/(20\d{2})년(\d{1,2})월(\d{1,2})일/) || text.match(/(20\d{2})[./-](\d{1,2})[./-](\d{1,2})/))) date = ymd(+m[1], +m[2], +m[3]);
  else if ((m = compact.match(/(\d{1,2})월(\d{1,2})일/) || text.match(/(?<![\d.])(\d{1,2})\/(\d{1,2})(?![\d/])/))) {
    const y = +today.slice(0, 4); date = ymd(y, +m[1], +m[2]); if (date > today) date = ymd(y - 1, +m[1], +m[2]);
  }
  date = date || today;
  const num = (s) => (s == null ? null : Number(s.replace(/,/g, '')));
  const labeled = (lab) => { const r = compact.match(new RegExp(lab + '[:：]?\\$?([0-9][0-9,]*(?:\\.[0-9]+)?)')); return r ? num(r[1]) : null; };
  let gross = labeled('총금액\\(?세전\\)?'); const tax = labeled('외국납부세금'), fee = labeled('수수료');
  if (gross == null) gross = labeled('세전');
  let net = labeled('(?:세후|실수령액|입금액|실입금액)');
  const currency = /[0-9]원/.test(compact) && !compact.includes('$') ? 'KRW' : 'USD';
  if (net == null && gross != null && tax != null) net = Math.round((gross - tax - (fee || 0)) * 1e6) / 1e6;
  if (net == null) {
    let c = compact;
    for (const lab of ['총금액\\(?세전\\)?', '세전', '외국납부세금', '수수료']) c = c.replace(new RegExp(lab + '[:：]?\\$?[0-9][0-9,]*(?:\\.[0-9]+)?', 'g'), '');
    c = c.replace(/20\d{2}[년./-]\d{1,2}[월./-]\d{1,2}일?|\d{1,2}월\d{1,2}일|\d{1,2}:\d{2}/g, '');
    const d = [...c.matchAll(/\$([0-9][0-9,]*(?:\.[0-9]+)?)/g)].map((x) => x[1]);
    const any = d.length ? d : [...c.split(sym).join(' ').matchAll(/(?<![0-9A-Za-z])([0-9][0-9,]*(?:\.[0-9]+)?)(?:원|달러|USD)?/g)].map((x) => x[1]);
    if (!any.length) return null;
    net = num(any[0]);
  }
  const word = /배당|분배/.test(compact);
  const manual = /^(?:20\d{2}-\d{1,2}-\d{1,2}\s+)?[A-Za-z0-9.]+\s+\$?[0-9.,]+(?:\s*(?:원|USD|달러))?(?:\s+세전\s*\$?[0-9.,]+)?$/.test(text);
  if (!(word || manual) || !(net > 0) || net > 1e9 || date > today) return null;
  return { date, ticker: sym, amount: String(net), currency, gross: gross != null ? String(gross) : '' };
}
function ymd(y, mo, d) { return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`; }
