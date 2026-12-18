'use strict';
/* 배당 트래커 — data/*.yml, data/*.csv, data/prices.json 을 읽어 화면을 그립니다. */

const CFG = { owner: 'tkswnd9501', repo: 'dividend-tracker', branch: 'main', workflow: 'update-prices.yml' };
(() => { // GitHub Pages 주소에서 저장소 자동 인식
  const h = location.hostname;
  if (h.endsWith('.github.io')) {
    CFG.owner = h.split('.')[0];
    const p = location.pathname.split('/').filter(Boolean)[0];
    if (p) CFG.repo = p;
  }
})();
const TOKEN_KEY = 'dt_token';
const ASSETS_KEY = 'dt_assets_local';
const PROJ_KEY = 'dt_projection_v3';   // v3: ISA 월 적립 기본값 반영 (이전에 저장된 입력값은 초기화)
const API = `https://api.github.com/repos/${CFG.owner}/${CFG.repo}`;

// 화면에 없는 칸이 있어도(예: 새 버전 배포 직후 캐시) 멈추지 않도록 빈 요소를 돌려줌
const $ = (s) => document.querySelector(s) || document.createElement('div');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const n0 = (v) => (v == null || !isFinite(v)) ? '-' : Math.round(v).toLocaleString('ko-KR');
const won = (v) => (v == null || !isFinite(v)) ? '-' : n0(v) + '원';
const big = (v) => { // 1억 2,345만원
  if (v == null || !isFinite(v)) return '-';
  const a = Math.abs(v), s = v < 0 ? '-' : '';
  if (a >= 1e8) { const e = Math.floor(a / 1e8), m = Math.round((a % 1e8) / 1e4); return `${s}${e}억${m ? ' ' + m.toLocaleString('ko-KR') + '만' : ''}원`; }
  if (a >= 1e5) return s + Math.round(a / 1e4).toLocaleString('ko-KR') + '만원';
  return won(v);
};
const pct = (v, d = 1, sign = true) => (v == null || !isFinite(v)) ? '-' : (sign && v > 0 ? '+' : '') + v.toFixed(d) + '%';
const cls = (v) => v > 0 ? 'up' : v < 0 ? 'down' : '';
let CUR = localStorage.getItem('dt_cur') || 'KRW';   // 표의 기본 통화 ($ / 원)
const usdFmt = (v) => { if (v == null || !isFinite(v)) return '-'; const a = Math.abs(v), s = v < 0 ? '-' : '';
  return s + '$' + (a >= 1 ? a.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : a.toFixed(a > 0 && a < 0.01 ? 4 : 2)); };
// 원화·달러 함께 표시: 선택한 통화를 크게, 다른 통화를 작게
function dual({ krw = null, usd = null, rate = null, signed = false }) {
  rate = rate || +(S.prices || {}).fx || null;
  if (krw == null && usd != null && rate) krw = usd * rate;
  if (usd == null && krw != null && rate) usd = krw / rate;
  const sg = (v) => signed && v > 0 ? '+' : '';
  const k = krw == null ? '-' : sg(krw) + n0(krw) + '원', u = usd == null ? '-' : sg(usd) + usdFmt(usd);
  const [a, b] = CUR === 'USD' ? [u, k] : [k, u];
  return `${a}<br><small class="muted">${b}</small>`;
}
const token = () => localStorage.getItem(TOKEN_KEY) || '';
const todayStr = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const dstr = (d) => d instanceof Date ? d.toISOString().slice(0, 10) : (d == null ? '' : String(d));

let S = {};            // 불러온 데이터
const charts = {};

/* ───────── 데이터 불러오기 ───────── */
async function loadText(path) {
  if (token()) {
    try {
      const r = await fetch(`${API}/contents/${path}?ref=${CFG.branch}&t=${Date.now()}`, {
        headers: { Authorization: 'Bearer ' + token(), Accept: 'application/vnd.github.raw' }, cache: 'no-store' });
      if (r.ok) return await r.text();
      if (r.status === 404) return null;
    } catch (e) { /* 아래 정적 파일로 */ }
  }
  try {
    const r = await fetch(`${path}?t=${Date.now()}`, { cache: 'no-store' });
    return r.ok ? await r.text() : null;
  } catch (e) { return null; }
}
const yml = (t) => (t ? jsyaml.load(t) : null) || {};

function parseCSV(text) {
  if (!text) return [];
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cur); rows.push(row); row = []; cur = ''; }
    else cur += c;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  const head = (rows.shift() || []).map((h) => h.trim());
  return rows.filter((r) => r.some((x) => x.trim())).map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? '').trim()])));
}

async function loadAll() {
  const [h, a, as, st, p, d, hist, ab] = await Promise.all([
    'data/holdings.yml', 'data/accounts.yml', 'data/assets.yml', 'data/settings.yml',
    'data/prices.json', 'data/dividends.csv', 'data/history.csv', 'data/autobuys.csv'].map(loadText));
  const assetsRemote = normAssets(yml(as));
  let assets = assetsRemote;
  const local = localStorage.getItem(ASSETS_KEY);
  if (local) { try { assets = normAssets(JSON.parse(local)); } catch (e) { /* 무시 */ } }
  S = {
    holdings: (yml(h).holdings || []).map(normPos),
    accounts: yml(a),
    assets, assetsRemote,
    settings: yml(st),
    prices: p ? JSON.parse(p) : { tickers: {} },
    dividends: parseCSV(d),
    history: parseCSV(hist),
    autobuys: parseCSV(ab).map((r) => ({ ...r, amount_krw: +r.amount_krw, shares: +r.shares, price_usd: +r.price_usd, fx: +r.fx, add: r.add !== '0' })),
  };
  S.pension = (S.accounts.pension || []).map((x) => normPos({ ...x, account: '연금저축' }));
  S.isa = (S.accounts.isa || []).map((x) => normPos({ ...x, account: 'ISA' }));
  // 자동 매수분을 보유 수량에 더하기 (account 가 있으면 ISA·연금저축 계좌로)
  const mNames = {}; (set().monthly_buys || []).forEach((m) => { mNames[String(m.ticker)] = m.name; });
  S.autobuys.filter((r) => r.add).forEach((r) => {
    const list = r.account === 'ISA' ? S.isa : r.account ? S.pension : S.holdings, krwOnly = !!r.account;
    let pos = list.find((x) => x.ticker === r.ticker);
    if (!pos) { pos = normPos({ ticker: r.ticker, name: mNames[r.ticker] || r.ticker, shares: 0, cost_krw: 0, ...(r.account ? { account: r.account === 'ISA' ? 'ISA' : '연금저축' } : {}) }); list.push(pos); }
    pos.shares += r.shares; pos.cost_krw = (pos.cost_krw || 0) + r.amount_krw;
    if (!krwOnly && (pos.cost_usd != null || !pos.cost_krw)) pos.cost_usd = (pos.cost_usd || 0) + r.amount_krw / r.fx;
    pos.autoShares = (pos.autoShares || 0) + r.shares;
  });
}
function normPos(x) { return { ...x, ticker: String(x.ticker), shares: +x.shares || 0, cost_krw: x.cost_krw == null ? null : +x.cost_krw, cost_usd: x.cost_usd == null ? null : +x.cost_usd }; }
function normAssets(a) {
  a = a || {};
  return {
    cash: (a.cash || []).map((c) => ({ type: c.type === '예금' ? '예금' : '현금', name: c.name || '', balance: c.balance ?? '', rate: c.rate ?? 0, maturity: dstr(c.maturity), tax_free: !!c.tax_free,
      ...(c.monthly ? { monthly: +c.monthly, pay_day: +c.pay_day || 25, as_of: dstr(c.as_of) } : {}) })),
    savings: (a.savings || []).map((s) => ({
      name: s.name || '', monthly: s.monthly ?? 0, balance: s.balance ?? '', start: dstr(s.start), maturity: dstr(s.maturity),
      rate: s.rate ?? 0, gov_monthly: s.gov_monthly ?? 0, tax_free: !!s.tax_free })),
  };
}

/* ───────── 계산 ───────── */
const set = () => S.settings || {};
const fx = () => +S.prices.fx || null;
const wht = () => (set().withholding_pct ?? 15) / 100;
const tinfo = (t) => (S.prices.tickers || {})[t] || null;

// 한 포지션의 평가금·배당
function calcPos(p, { taxed = true } = {}) {
  const t = tinfo(p.ticker);
  const usd = !t || t.currency === 'USD';
  const rate = usd ? (fx() || 0) : 1;
  const price = t?.price ?? null;
  const value = price != null ? p.shares * price * rate : null;
  const prev = t?.prev_close != null ? p.shares * t.prev_close * rate : null;
  const gain = value != null && p.cost_krw != null ? value - p.cost_krw : null;
  const valueUsd = usd && price != null ? p.shares * price : null;
  const gainUsd = valueUsd != null && p.cost_usd != null ? valueUsd - p.cost_usd : null;
  const dps = t?.ttm_dps || 0;
  const taxRate = taxed && usd ? wht() : 0;
  const annualGross = p.shares * dps * rate;
  const annualNet = annualGross * (1 - taxRate);
  const yieldPct = price ? dps / price * 100 : null;
  // 월별 배당 (세후, 원)
  const months = Array(12).fill(0);
  const pm = Array.isArray(p.pay_months) && p.pay_months.length ? p.pay_months.map(Number) : null;
  if (pm) pm.forEach((m) => { if (m >= 1 && m <= 12) months[m - 1] += annualNet / pm.length; });
  else (t?.events || []).forEach((e) => { months[e.pay_month - 1] += p.shares * e.amount * rate * (1 - taxRate); });
  const payMonths = pm || [...new Set((t?.events || []).map((e) => e.pay_month))].sort((a, b) => a - b);
  return { ...p, t, price, value, prev, gain, gainPct: gain != null && p.cost_krw ? gain / p.cost_krw * 100 : null,
    valueUsd, gainUsd, gainPctUsd: gainUsd != null && p.cost_usd ? gainUsd / p.cost_usd * 100 : null,
    dps, yieldPct, annualGross, annualNet, months, payMonths, usd };
}

function monthsBetween(a, b) { return (b.getFullYear() - a.getFullYear()) * 12 + (b.getMonth() - a.getMonth()); }
function calcSaving(s) {
  const st = s.start ? new Date(s.start) : null, mt = s.maturity ? new Date(s.maturity) : null;
  const total = st && mt && !isNaN(st) && !isNaN(mt) ? Math.max(0, monthsBetween(st, mt)) : 0;
  const now = new Date(todayStr());
  let paid = 0;
  if (st && now >= st) paid = Math.min(total || Infinity, monthsBetween(st, now) + (now.getDate() >= st.getDate() ? 1 : 0));
  if (!isFinite(paid)) paid = 0;
  const monthly = +s.monthly || 0, rate = (+s.rate || 0) / 100, tax = s.tax_free ? 0 : 0.154;
  const balance = s.balance === '' || s.balance == null ? monthly * paid : +s.balance;
  const interest = monthly * rate / 12 * total * (total + 1) / 2;       // 적금 단리
  const gov = (+s.gov_monthly || 0) * total;
  const maturityAmt = monthly * total + interest * (1 - tax) + gov;
  const realRate = (+s.rate || 0) * (1 - tax) - (set().inflation_pct ?? 0);
  return { balance, paid, total, interest, gov, maturityAmt, realRate };
}
// 매달 자동이체가 들어가는 통장(주택청약 등): as_of 이후 지난 납입일 수만큼 더함
function cashBalance(c) {
  const base = +c.balance || 0, m = +c.monthly || 0;
  if (!m || !c.as_of) return base;
  const day = +c.pay_day || 25, a = new Date(dstr(c.as_of)), now = new Date(todayStr());
  let n = 0, d = new Date(a.getFullYear(), a.getMonth(), day);
  if (d <= a) d = new Date(a.getFullYear(), a.getMonth() + 1, day);
  while (d <= now && n < 1200) { n++; d = new Date(d.getFullYear(), d.getMonth() + 1, day); }
  return base + m * n;
}
function calcCash(c) {
  const tax = c.tax_free ? 0 : 0.154, bal = cashBalance(c);
  return { balance: bal, realRate: (+c.rate || 0) * (1 - tax) - (set().inflation_pct ?? 0), annualInterest: bal * (+c.rate || 0) / 100 };
}

function compute() {
  const us = S.holdings.map((p) => calcPos(p));
  const acc = [...S.pension, ...S.isa].map((p) => calcPos(p, { taxed: false }));
  const all = [...us, ...acc];
  const sum = (arr, k) => arr.reduce((a, x) => a + (x[k] || 0), 0);
  const stocks = sum(all, 'value');
  const cost = all.filter((x) => x.cost_krw != null && x.value != null).reduce((a, x) => a + x.cost_krw, 0);
  const valuedWithCost = all.filter((x) => x.cost_krw != null && x.value != null).reduce((a, x) => a + x.value, 0);
  const cash = S.assets.cash.reduce((a, c) => a + calcCash(c).balance, 0) + S.assets.savings.reduce((a, s) => a + calcSaving(s).balance, 0);
  const annualNet = sum(all, 'annualNet');
  const months = Array(12).fill(0); all.forEach((x) => x.months.forEach((v, i) => { months[i] += v; }));
  const received = S.dividends.map((d) => {
    const amt = +d.amount || 0, gross = d.gross !== '' && d.gross != null ? +d.gross : null;
    const rate = (d.currency || 'USD').toUpperCase() === 'USD' ? ((S.prices.fx_by_date || {})[d.date] || fx() || 0) : 1;
    return { ...d, krw: amt * rate, grossKrw: gross != null ? gross * rate : amt * rate / (1 - wht()), rate };
  });
  return { us, acc, all, stocks, cost, valuedWithCost, cash, total: stocks + cash, annualNet, months, received,
    receivedTotal: received.reduce((a, x) => a + x.krw, 0) };
}

/* ───────── 화면 ───────── */
function render() {
  const C = compute();
  S.C = C;
  const up = S.prices.updated;
  renderUpdated();
  document.querySelectorAll('.repoName').forEach((e) => { e.textContent = CFG.repo; });

  // 요약 카드 (원본과 같은 표기)
  const rate = fx() || 0, usdF = (v) => '$' + (v || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const sh = (v) => C.total ? Math.round(v / C.total * 100) : 0;
  $('#sTotal').textContent = wonSign(C.total);
  $('#sTotalSub').textContent = `주식 ${wonSign(C.stocks)} (${sh(C.stocks)}%) · 현금 ${wonSign(C.cash)} (${sh(C.cash)}%)`;
  $('#sStocks').textContent = wonSign(C.stocks);
  const stocksUsd = C.all.reduce((a, x) => a + (x.valueUsd != null ? x.valueUsd : rate ? (x.value || 0) / rate : 0), 0);
  const withU = C.all.filter((x) => x.gainUsd != null), gU = withU.reduce((a, x) => a + x.gainUsd, 0), cU = withU.reduce((a, x) => a + x.cost_usd, 0);
  $('#sStocksSub').innerHTML = `${usdF(stocksUsd)}${withU.length ? ` · 손익 <span class="${cls(gU)}">${gU >= 0 ? '+' : '-'}${usdF(Math.abs(gU))} (${pct(cU ? gU / cU * 100 : 0, 2)})</span>` : ''}`;
  $('#sAnnual').textContent = wonSign(C.annualNet);
  $('#sAnnualSub').textContent = rate ? usdF(C.annualNet / rate) : '';
  $('#sMonthly').textContent = wonSign(C.annualNet / 12);
  $('#sMonthlySub').textContent = `포트폴리오 배당률(세후) ${C.stocks ? (C.annualNet / C.stocks * 100).toFixed(1) : '0.0'}%`;
  $('#sReceived').textContent = wonSign(C.receivedTotal);
  const rK = S.dividends.filter((d) => (d.currency || 'USD').toUpperCase() !== 'USD').reduce((a, d) => a + (+d.amount || 0), 0);
  const rU = S.dividends.filter((d) => (d.currency || 'USD').toUpperCase() === 'USD').reduce((a, d) => a + (+d.amount || 0), 0);
  $('#sReceivedSub').textContent = `${S.dividends.length}건 · 원화 ${wonSign(rK)} · 달러 ${usdF(rU)}`;

  renderHistory(C); renderAssets();
  renderHoldings(C); renderAccounts(C); renderMonthly(C); renderReceived(C);
  setupProjection(C); renderDividends(C); renderAutobuys();
  $('#editDivLink').href = `https://github.com/${CFG.owner}/${CFG.repo}/edit/${CFG.branch}/data/dividends.csv`;
}

// 상단: "시세 12. 16. 오전 08:17 (6시간 전) · 미국장 🌙 닫힘"
function usMarket() {
  const et = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/New_York' }));
  const d = et.getDay(), m = et.getHours() * 60 + et.getMinutes();
  if (d === 0 || d === 6) return ['🌙', '닫힘'];
  if (m >= 570 && m < 960) return ['☀️', '열림'];
  if (m >= 240 && m < 570) return ['🌅', '프리장'];
  if (m >= 960 && m < 1200) return ['🌆', '애프터장'];
  return ['🌙', '닫힘'];
}
function ago(t) {
  const s = (Date.now() - t) / 1000;
  if (s < 60) return '방금';
  if (s < 3600) return Math.floor(s / 60) + '분 전';
  if (s < 86400) return Math.floor(s / 3600) + '시간 전';
  return Math.floor(s / 86400) + '일 전';
}
function renderUpdated() {
  const up = S.prices && S.prices.updated, el = $('#updated');
  if (!up) { el.textContent = '시세 데이터가 아직 없어요. ↻ 시세 업데이트를 눌러주세요.'; return; }
  const t = new Date(up);
  const when = t.toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const [icon, state] = usMarket();
  el.innerHTML = `시세 ${when} (${ago(t)}) · 미국장 ${icon} ${state}${fx() ? ` · 환율 ${n0(fx())}원` : ''}`;
}
setInterval(() => { if (S.prices) renderUpdated(); }, 60000);
const wonSign = (v) => (v == null || !isFinite(v)) ? '-' : '₩' + Math.round(v).toLocaleString('ko-KR');
const yAge = (r) => r ? `${r.year}년${r.age ? ` (${r.age}세)` : ''}` : null;
// 지금 쓸 수 있는 월 배당(세후): 미국주식 세후 + ISA(9.9%) + 연금저축(수령 나이 이후만)
function currentUsableMonthly(C) {
  const birth = +set().birth_year || null, age = birth ? +todayStr().slice(0, 4) - birth : null, penAge = +set().pension_start_age || 55;
  let v = 0;
  C.all.forEach((x) => {
    if (!x.account) v += x.annualNet;
    else if (x.account === 'ISA') v += x.annualGross * (1 - 0.099);
    else if (age == null || age >= penAge) v += x.annualGross * (1 - pensionTax(age || penAge, x.annualGross));
  });
  return v / 12;
}
function renderGoals(C, sim) {
  if (!sim) return;
  const gl = set().goals || {};
  const goals = [].concat(gl.monthly_dividend_krw || []).map(Number).filter(Boolean);
  const pv = ((set().projection || {}).pv_inflation_pct ?? 2.5) / 100;
  const cur = currentUsableMonthly(C);
  const yrs = sim.length;
  const rows = goals.map((g) => {
    const hit = sim.find((r) => r.monthly >= g);
    const hitPv = sim.find((r) => r.monthly / Math.pow(1 + pv, r.y) >= g);
    const p = Math.min(100, cur / g * 100);
    const label = g % 10000 === 0 ? `월 ${(g / 10000).toLocaleString('ko-KR')}만원` : `월 ${won(g)}`;
    return `<div class="goal"><div class="g-top"><b>${label}</b><span>${(cur / g * 100).toFixed(1)}%</span></div>
      <div class="bar"><i style="width:${p}%"></i></div>
      <div class="g-sub">예상 도달 <b>${yAge(hit) || yrs + '년 내 미도달'}</b> · 현재가치 기준 ${yAge(hitPv) || yrs + '년 내 미도달'}</div></div>`;
  }).join('');
  const penAge = +set().pension_start_age || 55, birth = +set().birth_year;
  $('#goals').innerHTML = `<div class="goal-now">현재 월 배당 (세후) <b>${wonSign(cur)}</b></div>
    ${rows || '<div class="empty">data/settings.yml 의 goals.monthly_dividend_krw 에 목표를 적어주세요.</div>'}
    <p class="note">미국주식 + 연금저축 + ISA 합산, 아래 예측 설정 기준. 현재가치 기준은 물가 ${(pv * 100).toFixed(1)}% 반영. 연금저축은 ${penAge}세${birth ? `(${birth + penAge}년)` : ''}부터 수령 가능해 그 전에는 합계에서 뺍니다. 세금: 미국주식 배당은 원천징수 ${set().withholding_pct ?? 15}%를 뗀 금액으로 재투자, 연금·ISA 계좌 안 분배금은 과세이연으로 전액 재투자하고 꺼내 쓸 때 연금소득세(5.5~3.3%, 연 1,500만 원 초과 16.5%)·ISA 9.9%를 뺍니다.</p>`;
}

function renderTax(C, sim) {
  if (!sim) return;
  const LIMIT = 20000000, WARN = 15000000;
  const Y = todayStr().slice(0, 4), M = +todayStr().slice(5, 7);
  const interest = S.assets.cash.filter((c) => !c.tax_free).reduce((a, c) => a + calcCash(c).annualInterest, 0)
    + S.assets.savings.filter((s) => !s.tax_free).reduce((a, s) => a + calcSaving(s).balance * (+s.rate || 0) / 100, 0);
  const other = +S.accounts.other_financial_income_krw || 0;
  // 올해 받은 배당(세전, 일반계좌) + 남은 달 예상
  const received = C.received.filter((r) => (r.date || '').startsWith(Y)).reduce((a, r) => a + r.grossKrw, 0);
  const grossMonths = Array(12).fill(0);
  C.us.forEach((x) => x.months.forEach((v, i) => { grossMonths[i] += x.usd ? v / (1 - wht()) : v; }));
  const recvThisMonth = C.received.filter((r) => (r.date || '').startsWith(`${Y}-${String(M).padStart(2, '0')}`)).reduce((a, r) => a + r.grossKrw, 0);
  let remain = grossMonths.slice(M).reduce((a, v) => a + v, 0) + Math.max(0, grossMonths[M - 1] - recvThisMonth);
  remain += (interest + other) * (12 - M + 1) / 12;
  const total = received + remain;
  const state = total > LIMIT ? ['❗', '종합과세', 'bad'] : total > WARN ? ['⚠️', '주의', 'warn'] : ['✅', '여유', 'ok'];
  const flat = interest + other;
  const over = (lim) => sim.find((r) => r.usGross + flat > lim);
  const yrs = sim.length;
  $('#taxBar').innerHTML = `<div class="tax-top"><b>${Y}년 금융소득 (세전)</b><span class="tax-state ${state[2]}">${state[0]} ${state[1]}</span></div>
    <div class="bar tax"><i style="width:${Math.min(100, received / LIMIT * 100)}%"></i><i class="light" style="width:${Math.min(100 - Math.min(100, received / LIMIT * 100), remain / LIMIT * 100)}%"></i><s style="left:${WARN / LIMIT * 100}%"></s></div>
    <div class="g-sub">받은 금액 <b>${wonSign(received)}</b> &nbsp; 남은 예상 <b>${wonSign(remain)}</b></div>
    <div class="g-sub">올해 합계 예상 <b>${wonSign(total)}</b> / 2,000만 (${(total / LIMIT * 100).toFixed(1)}%)</div>
    <div class="tax-boxes">
      <div class="tbox"><small>1,500만 원 넘는 해 (주의)</small><b>${yAge(over(WARN)) || yrs + '년 내 없음'}</b></div>
      <div class="tbox"><small>2,000만 원 넘는 해 (종합과세)</small><b>${yAge(over(LIMIT)) || yrs + '년 내 없음'}</b></div>
    </div>`;
}

// 자산 현황 · 물가 방어 (원본과 같은 카드 3개)
function renderHistory(C) {
  const inf = +(set().inflation_pct ?? 0), base = +(set().base_rate_pct ?? 0), br = base + 2;
  const us = C.us.reduce((a, x) => a + (x.value || 0), 0), acc = C.acc.reduce((a, x) => a + (x.value || 0), 0), cash = C.cash, total = C.total || 1;
  const share = (v) => (v / total * 100).toFixed(1) + '%';
  // 현금 세후 이자
  const cashItems = [...S.assets.cash.map((c) => ({ bal: calcCash(c).balance, rate: +c.rate || 0, tf: c.tax_free })),
    ...S.assets.savings.map((x) => ({ bal: calcSaving(x).balance, rate: +x.rate || 0, tf: x.tax_free }))];
  const cashInt = cashItems.reduce((a, c) => a + c.bal * c.rate / 100 * (c.tf ? 1 : 0.846), 0);
  const cashRate = cash ? cashInt / cash * 100 : 0;
  // 배당 성장률: 종목별 성장률을 배당금으로 가중 평균
  const st = projParams();
  const divs = C.all.filter((x) => x.annualNet > 0);
  const divSum = divs.reduce((a, x) => a + x.annualNet, 0);
  const g = divSum ? divs.reduce((a, x) => a + x.annualNet * st.growthOf(x.ticker), 0) / divSum * 100 : 0;
  const priceG = st.mode === 'same' ? g : st.mode === 'zero' ? 0 : +st.custom || 0;
  const stocks = us + acc;
  const flow = C.annualNet + cashInt;                       // 1년 세후 배당 + 이자
  const expected = (stocks * priceG / 100 + flow) / total * 100;   // 기대 수익률 = 배당·이자 + 배당 성장(주가)
  const flowPct = flow / total * 100;
  const chk = (v, target, label) => {
    const ok = v >= target, d = v - target;
    return `<div class="chk-line ${ok ? 'ok' : 'bad'}">${ok ? '✅' : '❌'} ${label} ${target.toFixed(2)}% ${ok ? '이상' : '미만'} <span>(${d >= 0 ? '+' : ''}${d.toFixed(2)}%p)</span></div>`;
  };
  const card = (title, v, checks, body, ok) => `<div class="rcard ${ok ? 'ok' : 'bad'}"><div class="r-title">${title}</div><div class="r-val">${v.toFixed(2)}%</div>${checks}<p>${body}</p></div>`;
  $('#assetSummary').innerHTML = `
    <div class="alloc"><span><i style="background:#2563eb"></i>미국주식 <b>${wonSign(us)}</b> <small>${share(us)}</small></span>
      <span><i style="background:#16a34a"></i>연금·ISA <b>${wonSign(acc)}</b> <small>${share(acc)}</small></span>
      <span><i style="background:#ea580c"></i>현금 (예금·적금·비상금) <b>${wonSign(cash)}</b> <small>${share(cash)}</small></span>
      <span>총 자산 <b>${wonSign(C.total)}</b></span></div>
    <div class="rcards">
      ${card('총 자산 기대 수익률', expected, chk(expected, br, '기준금리+2%p') + chk(expected, inf, '물가상승률'),
        `총 자산 ${wonSign(C.total)}이 1년에 약 <b>${wonSign(C.total * expected / 100)}</b> 늘어날 것으로 예상돼요. 기준금리+2%p를 지키려면 <b>${wonSign(C.total * br / 100)}</b>, 물가만 따라가려면 ${wonSign(C.total * inf / 100)}가 필요해요.`, expected >= br)}
      ${card('총 자산 현금흐름 수익률', flowPct, chk(flowPct, inf, '물가상승률'),
        `1년에 들어오는 세후 배당·이자 <b>${wonSign(flow)}</b> ÷ 총 자산이에요. 물가보다 높으면 원금을 안 쓰고도 물가만큼 쓸 수 있어요.`, flowPct >= inf)}
      ${card('배당 성장률', g, chk(g, inf, '물가상승률'),
        `배당금이 매년 늘어나는 속도예요. 물가보다 빠르면 배당의 <b>구매력이 커져요.</b>`, g >= inf)}
    </div>
    <div class="cash-line">현금 ${wonSign(cash)}의 세후 수익률은 <b>${cashRate.toFixed(1)}%</b> — 물가 대비 <span class="${cashRate >= inf ? 'pos' : 'neg'}">${cashRate >= inf ? '+' : ''}${(cashRate - inf).toFixed(2)}%p</span> (현금 비중이 커질수록 총 자산 수익률이 낮아져요)</div>
    <p class="note">기준값: 기준금리 ${base}%, 소비자물가 ${inf}% (data/settings.yml). 총 자산 = 주식(미국주식 + 연금·ISA) + 현금(예금·적금·비상금). 기대 수익률은 세후 배당·이자 + 배당 성장(주가가 배당만큼 오른다고 가정), 현금은 이자만. 배당 성장률은 '종목별 연 배당성장률' 설정의 배당금 가중 평균.</p>`;
}

/* 예금·적금·현금 표 */
function renderAssets() {
  const A = S.assets;
  const rows = [...A.cash.map((c, i) => ({ kind: 'cash', i, it: c, type: c.type || '현금' })), ...A.savings.map((x, i) => ({ kind: 'savings', i, it: x, type: '적금' }))];
  const inf = +(set().inflation_pct ?? 0);
  const inp = (f, v, type = 'number', extra = '') => `<input type="${type}" data-f="${f}" value="${esc(v ?? '')}" ${extra}>`;
  const body = rows.map(({ kind, i, it, type }) => {
    const sav = kind === 'savings', k = sav ? calcSaving(it) : null;
    const after = (+it.rate || 0) * (it.tax_free ? 1 : 0.846), real = after - inf;
    return `<tr class="asset" data-kind="${kind}" data-i="${i}">
      <td><button class="xbtn" data-del title="삭제">✕</button></td>
      <td><select data-f="type">${['예금', '적금', '현금'].map((t) => `<option ${t === type ? 'selected' : ''}>${t}</option>`).join('')}</select></td>
      <td>${inp('name', it.name, 'text', 'class="w-name"')}</td>
      <td>${inp('balance', it.balance, 'number', `class="w-num"${sav ? ` placeholder="${n0((+it.monthly || 0) * k.paid)}"` : ''}`)}${!sav && it.monthly && cashBalance(it) !== +it.balance ? `<br><small class="muted">→ 지금 ${n0(cashBalance(it))}</small>` : ''}</td>
      <td>${inp('rate', it.rate, 'number', 'step="0.01" class="w-rate"' + (type === '현금' ? '' : ''))}</td>
      <td>${sav || type === '예금' ? inp('monthly', it.monthly, 'number', 'class="w-num"') : '<span class="muted">-</span>'}${!sav && it.monthly ? `<br><small class="muted">매달 ${it.pay_day || 25}일</small>` : ''}</td>
      <td>${sav ? inp('start', it.start, 'date') : '<span class="muted">-</span>'}</td>
      <td>${type === '현금' ? '<span class="muted">-</span>' : inp('maturity', it.maturity, 'date')}</td>
      <td><input type="checkbox" data-f="tax_free" ${it.tax_free ? 'checked' : ''}></td>
      <td>${after.toFixed(1)}%</td>
      <td class="${real >= 0 ? 'pos' : 'neg'}">${real >= 0 ? '+' : ''}${real.toFixed(2)}%p</td>
      <td>${sav ? inp('gov_monthly', it.gov_monthly, 'number', 'class="w-num"') : '<span class="muted">-</span>'}</td>
      <td>${sav ? `${k.paid}/${k.total}회` : '<span class="muted">-</span>'}</td>
      <td>${sav ? `<b>${won(k.maturityAmt)}</b>` : '<span class="muted">-</span>'}</td>
    </tr>`;
  }).join('');
  const sum = rows.reduce((a, r) => a + (r.kind === 'savings' ? calcSaving(r.it).balance : calcCash(r.it).balance), 0);
  const mon = A.savings.reduce((a, x) => a + (+x.monthly || 0), 0) + A.cash.reduce((a, x) => a + (+x.monthly || 0), 0);
  $('#assetsEditor').innerHTML = rows.length ? `<div class="table-wrap"><table class="asset-table"><thead><tr><th></th><th>유형</th><th>이름</th><th>현재 잔액</th><th>연 이자율 %</th><th>월 납입액</th><th>가입일</th><th>만기일</th><th>비과세</th><th>세후 금리</th><th>실질 금리</th><th>정부지원/월</th><th>납입</th><th>만기 예상 수령</th></tr></thead><tbody>${body}</tbody></table></div>`
    : '<div class="empty">아직 없어요. ＋ 버튼으로 추가하세요.</div>';
  $('#assetSum').textContent = `합계 ${wonSign(sum)} · 월 납입 ${wonSign(mon)}`;
}
function onAssetInput(e) {
  const box = e.target.closest('.asset'); if (!box) return;
  const list = S.assets[box.dataset.kind], item = list[+box.dataset.i];
  if (e.target.matches('[data-del]')) { list.splice(+box.dataset.i, 1); return assetsChanged(true); }
  const f = e.target.dataset.f; if (!f) return;
  if (f === 'type') {
    if (e.type !== 'change') return;
    const v = e.target.value; list.splice(+box.dataset.i, 1);
    if (v === '적금') S.assets.savings.push({ name: item.name, monthly: 0, balance: item.balance, start: todayStr(), maturity: item.maturity || '', rate: item.rate, gov_monthly: 0, tax_free: item.tax_free });
    else S.assets.cash.push({ type: v, name: item.name, balance: item.balance, rate: item.rate, maturity: v === '예금' ? (item.maturity || '') : '', tax_free: item.tax_free });
    return assetsChanged(true);
  }
  if (box.dataset.kind === 'cash' && (f === 'balance' || f === 'monthly')) {
    if (f === 'balance' || !item.as_of) item.as_of = todayStr();
    if (f === 'monthly' && !item.pay_day) item.pay_day = 25;
  }
  if (e.target.type === 'checkbox') item[f] = e.target.checked;
  else if (e.target.type === 'number') item[f] = e.target.value === '' ? '' : +e.target.value;
  else item[f] = e.target.value;
  assetsChanged(e.type === 'change');
}
function assetsChanged(full) {
  localStorage.setItem(ASSETS_KEY, JSON.stringify(S.assets));
  if (full) { const y = window.scrollY; render(); window.scrollTo(0, y); }
}
function assetsYaml() {
  const clean = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v === '' ? null : v]));
  const head = '# 예금 · 적금 · 현금 — 사이트의 💾 저장으로 갱신됩니다.\n# cash: name, balance, rate, tax_free / savings: name, monthly, balance, start, maturity, rate, gov_monthly, tax_free\n\n';
  return head + jsyaml.dump({ cash: S.assets.cash.map(clean), savings: S.assets.savings.map(clean) }, { quotingType: '"', forceQuotes: false, lineWidth: -1 })
    .replace(/(start|maturity): (\d{4}-\d{2}-\d{2})/g, '$1: "$2"');
}
async function saveAssets() {
  if (!token()) return openToken();
  const btn = $('#saveAssets'); btn.disabled = true;
  try {
    const path = 'data/assets.yml';
    const r = await gh(`/contents/${path}?ref=${CFG.branch}`);
    const sha = r.ok ? (await r.json()).sha : undefined;
    const bytes = new TextEncoder().encode(assetsYaml());
    let bin = ''; bytes.forEach((b) => { bin += String.fromCharCode(b); });
    const put = await gh(`/contents/${path}`, { method: 'PUT', body: JSON.stringify({ message: '예금·적금 수정', content: btoa(bin), sha, branch: CFG.branch }) });
    if (!put.ok) throw new Error(`${put.status} ${(await put.json().catch(() => ({}))).message || ''}`);
    localStorage.removeItem(ASSETS_KEY);
    S.assetsRemote = JSON.parse(JSON.stringify(S.assets));
    status('저장했어요. 모든 기기에 반영됩니다.');
  } catch (e) { status('저장 실패: ' + e.message + ' (토큰의 Contents 권한을 확인하세요)', true); }
  btn.disabled = false;
}

/* 보유 종목 표 */
function posTable(rows, { taxed }) {
  if (!rows.length) return '<tbody><tr><td class="empty" colspan="9">아직 없어요.</td></tr></tbody>';
  const sum = (k) => rows.reduce((a, x) => a + (x[k] || 0), 0);
  const cost = rows.reduce((a, x) => a + (x.cost_krw || 0), 0), val = sum('value'), g = val - cost;
  const allUsd = rows.every((x) => x.valueUsd != null && x.cost_usd != null);
  const costU = allUsd ? rows.reduce((a, x) => a + x.cost_usd, 0) : null, valU = allUsd ? sum('valueUsd') : null, gU = allUsd ? valU - costU : null;
  return `<thead><tr><th>종목</th><th>수량</th><th>현재가</th><th>평가금</th><th>손익</th><th>배당률</th><th>연 배당${taxed ? '(세후)' : ''}</th><th>비중</th><th>지급월</th></tr></thead>
  <tbody>${rows.sort((a, b) => (b.value || 0) - (a.value || 0)).map((x) => `<tr>
    <td class="tk">${esc(x.ticker)}<small>${esc(x.name || x.t?.name || '')}${x.account ? ' · ' + x.account : ''}${x.autoShares ? ' · 자동 +' + (+x.autoShares.toFixed(6)) + '주' : ''}</small></td>
    <td>${+x.shares.toFixed(6)}</td>
    <td>${x.price == null ? '-' : x.usd ? dual({ usd: x.price }) : dual({ krw: x.price })}${x.t?.prev_close ? `<br><small class="${cls(x.price - x.t.prev_close)}">${pct((x.price / x.t.prev_close - 1) * 100, 2)}</small>` : ''}</td>
    <td>${x.value == null ? '-' : dual({ krw: x.value, usd: x.valueUsd })}</td>
    <td class="${cls(CUR === 'USD' && x.gainUsd != null ? x.gainUsd : x.gain)}">${x.gain == null ? '-' : dual({ krw: x.gain, usd: x.gainUsd, signed: true })}<br><small>${pct(CUR === 'USD' && x.gainPctUsd != null ? x.gainPctUsd : x.gainPct)}</small></td>
    <td>${x.yieldPct ? x.yieldPct.toFixed(2) + '%' : '-'}</td>
    <td>${x.annualNet ? dual({ krw: x.annualNet }) : '-'}</td>
    <td>${val ? ((x.value || 0) / val * 100).toFixed(1) + '%' : '-'}</td>
    <td>${x.payMonths.length === 12 ? '<span class="pill">매월</span>' : x.payMonths.map((m) => `<span class="pill">${m}월</span>`).join('') || '-'}</td>
  </tr>`).join('')}</tbody>
  <tfoot><tr><td>합계</td><td></td><td></td><td>${dual({ krw: val, usd: valU })}</td><td class="${cls(CUR === 'USD' && gU != null ? gU : g)}">${dual({ krw: g, usd: gU, signed: true })}<br><small>${CUR === 'USD' && gU != null && costU ? pct(gU / costU * 100) : cost ? pct(g / cost * 100) : ''}</small></td>
  <td>${val ? (sum('annualGross') / val * 100).toFixed(2) + '%' : '-'}</td><td>${dual({ krw: sum('annualNet') })}</td><td></td><td></td></tr></tfoot>`;
}
function renderHoldings(C) { $('#tblHoldings').innerHTML = posTable(C.us, { taxed: true }); }
function renderAccounts(C) { $('#tblAccounts').innerHTML = posTable(C.acc, { taxed: false }); }

/* 차트 */
function drawChart(id, type, data, { money = false, stacked = false, y2 = false } = {}) {
  if (charts[id]) charts[id].destroy();
  const tick = (v) => big(v).replace('원', '');
  const scales = { x: { stacked, grid: { display: false } }, y: { stacked, ticks: { callback: money ? tick : undefined }, beginAtZero: type === 'bar' } };
  if (y2) scales.y2 = { position: 'right', grid: { display: false }, ticks: { callback: tick }, beginAtZero: true };
  charts[id] = new Chart(document.getElementById(id), {
    type, data,
    options: { responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
      plugins: { legend: { labels: { boxWidth: 12, font: { size: 11 } } },
        tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${won(c.parsed.y)}` } } },
      scales },
  });
}
const PALETTE = ['#3182f6', '#12b886', '#f59f00', '#7950f2', '#f04452', '#15aabf', '#e64980', '#868e96', '#94d82d', '#fd7e14'];
function renderMonthly(C) {
  const rows = C.all.filter((x) => x.annualNet > 0);
  drawChart('chMonthly', 'bar', {
    labels: Array.from({ length: 12 }, (_, i) => i + 1 + '월'),
    datasets: rows.map((x, i) => ({ label: x.ticker, data: x.months.map(Math.round), backgroundColor: PALETTE[i % PALETTE.length], borderRadius: 3 })),
  }, { money: true, stacked: true });
}
function renderReceived(C) {
  const by = {};
  C.received.forEach((r) => { const m = (r.date || '').slice(0, 7); if (!m) return; by[m] = by[m] || {}; by[m][r.ticker] = (by[m][r.ticker] || 0) + r.krw; });
  // 최근 12개월 축
  const now = new Date(todayStr()); const labels = [];
  for (let i = 11; i >= 0; i--) { const d = new Date(now.getFullYear(), now.getMonth() - i, 1); labels.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`); }
  Object.keys(by).forEach((m) => { if (!labels.includes(m) && m < labels[0]) labels.unshift(m); });
  labels.sort();
  const tks = [...new Set(C.received.map((r) => r.ticker))];
  drawChart('chReceived', 'bar', {
    labels: labels.map((m) => m.slice(2).replace('-', '.')),
    datasets: tks.map((t, i) => ({ label: t, data: labels.map((m) => Math.round(by[m]?.[t] || 0)), backgroundColor: PALETTE[i % PALETTE.length], borderRadius: 3 })),
  }, { money: true, stacked: true });
}

/* 재투자 복리 예측 */
let projReady = false;
function projState() {
  const p = set().projection || {};
  let saved = {}; try { saved = JSON.parse(localStorage.getItem(PROJ_KEY) || '{}'); } catch (e) { /* */ }
  return {
    fx: saved.fx ?? Math.round(fx() || 1400), wht: saved.wht ?? (set().withholding_pct ?? 15),
    mode: saved.mode ?? (p.price_growth_mode || 'same'), custom: saved.custom ?? (p.custom_price_growth_pct ?? 5),
    monthly: saved.monthly ?? (p.monthly_contribution_krw ?? 0), ticker: saved.ticker ?? (p.contribution_ticker || 'SCHD'),
    growth: saved.growth || {}, years: p.years || 40, cap: p.dividend_growth_cap_pct ?? 6,
    longG: (p.long_term_growth_pct ?? 3) / 100, fade: p.growth_fade_years ?? 15,
    pension: saved.pension ?? (p.pension_monthly_krw ?? 0), isa: saved.isa ?? (p.isa_monthly_krw ?? 0),
    convert: saved.convert ?? (p.convert_accounts ?? true), convYield: saved.convYield ?? (p.convert_yield_pct ?? 3.0),
  };
}
function setupProjection(C) {
  const st = projState();
  $('#projYearsLabel').textContent = st.years; $('#capLabel').textContent = st.cap;
  const tickers = [...new Set([...C.all.map((x) => x.ticker), st.ticker])];
  $('#pTicker').innerHTML = tickers.map((t) => `<option ${t === st.ticker ? 'selected' : ''}>${esc(t)}</option>`).join('');
  $('#pFx').value = st.fx; $('#pWht').value = st.wht; $('#pMode').value = st.mode; $('#pCustom').value = st.custom; $('#pMonthly').value = st.monthly;
  $('#pPension').value = st.pension; $('#pIsa').value = st.isa; $('#pConvert').checked = !!st.convert; $('#pConvYield').value = st.convYield;
  $('#growthInputs').innerHTML = tickers.filter((t) => tinfo(t)?.ttm_dps).map((t) => {
    const c = tinfo(t)?.div_cagr_5y; const def = defGrowth(t, st.cap);
    return `<label title="${c == null ? '기록 부족→5%' : '최근 5년 ' + (c * 100).toFixed(1) + '%'}">${esc(t)}<input type="number" step="0.1" data-g="${esc(t)}" value="${st.growth[t] ?? def}"></label>`;
  }).join('') || '<div class="muted">시세 업데이트 후 표시됩니다.</div>';
  if (!projReady) {
    document.querySelectorAll('#pFx,#pWht,#pMode,#pCustom,#pMonthly,#pTicker,#pPension,#pIsa,#pConvert,#pConvYield').forEach((el) => el.addEventListener('input', saveProj));
    $('#growthInputs').addEventListener('input', saveProj);
    projReady = true;
  }
  runProjection();
}
function saveProj() {
  const growth = {}; document.querySelectorAll('[data-g]').forEach((el) => { growth[el.dataset.g] = +el.value; });
  localStorage.setItem(PROJ_KEY, JSON.stringify({ fx: +$('#pFx').value, wht: +$('#pWht').value, mode: $('#pMode').value,
    custom: +$('#pCustom').value, monthly: +$('#pMonthly').value, ticker: $('#pTicker').value, growth,
    pension: +$('#pPension').value, isa: +$('#pIsa').value, convert: $('#pConvert').checked, convYield: +$('#pConvYield').value }));
  runProjection();
}
// 예측 입력값: 화면 입력(있으면) → 저장값 → settings.yml 순
function defGrowth(t, cap) {
  if ([].concat((set().projection || {}).income_tickers || []).map(String).includes(t)) return 1;   // 커버드콜·고배당 ETF
  const c = tinfo(t)?.div_cagr_5y; return c == null ? Math.min(cap, 4) : Math.max(0, Math.min(cap, Math.round(c * 1000) / 10));
}
function projParams(fromDom = false) {
  const st = projState();
  const g = (t) => {
    const el = fromDom && document.querySelector(`[data-g="${CSS.escape(t)}"]`);
    return (el ? +el.value : (st.growth[t] ?? defGrowth(t, st.cap))) / 100;
  };
  if (fromDom) Object.assign(st, { fx: +$('#pFx').value || fx() || 0, wht: +$('#pWht').value || 0, mode: $('#pMode').value,
    custom: +$('#pCustom').value || 0, monthly: +$('#pMonthly').value || 0, ticker: $('#pTicker').value,
    pension: +$('#pPension').value || 0, isa: +$('#pIsa').value || 0, convert: $('#pConvert').checked, convYield: +$('#pConvYield').value || 0 });
  st.growthOf = g;
  return st;
}
// 연금소득세: 55~69세 5.5%, 70~79세 4.4%, 80세~ 3.3%, 연 1,500만 원 초과 시 16.5%
function pensionTax(age, annual) { return annual > 15000000 ? 0.165 : age >= 80 ? 0.033 : age >= 70 ? 0.044 : 0.055; }
function simulate(st) {
  const C = S.C, Y0 = +todayStr().slice(0, 4), birth = +set().birth_year || null, penAge = +set().pension_start_age || 55;
  const tax = (st.wht || 0) / 100, contrib = (st.monthly || 0) * 12, cT = st.ticker;
  const pos = C.us.map((x) => {
    const t = x.t || {};
    return { ticker: x.ticker, kind: 'us', V: x.price != null ? x.shares * x.price * (x.usd ? st.fx : 1) : 0,
      y: x.price ? (t.ttm_dps || 0) / x.price : 0, tax: x.usd ? tax : 0, gd: st.growthOf(x.ticker) };
  });
  // 연금저축 · ISA: 계좌별로 하나로 묶고 월 납입을 더함. 전환 체크 시 잔고 전체를 분배율 N% 배당 ETF 로 계산
  const pool = (kind, acc, monthly) => {
    const rows = C.acc.filter((x) => acc === 'ISA' ? x.account === 'ISA' : x.account !== 'ISA');
    const V = rows.reduce((a, x) => a + (x.value || 0), 0);
    const yw = V ? rows.reduce((a, x) => a + (x.value || 0) * ((x.yieldPct || 0) / 100), 0) / V : 0;
    const gw = V ? rows.reduce((a, x) => a + (x.value || 0) * st.growthOf(x.ticker), 0) / V : st.growthOf(cT);
    if (!V && !monthly) return null;
    return { ticker: kind, kind, V, y: st.convert || !V ? (st.convYield || 0) / 100 : yw, tax: 0, gd: gw, add: monthly * 12 };
  };
  [pool('pension', '연금저축', st.pension || 0), pool('isa', 'ISA', st.isa || 0)].filter(Boolean).forEach((p) => pos.push(p));
  if (!pos.some((p) => p.ticker === cT && p.kind === 'us')) {
    const t = tinfo(cT) || {};
    pos.push({ ticker: cT, kind: 'us', V: 0, y: t.price ? (t.ttm_dps || 0) / t.price : 0, tax: (t.currency || 'USD') === 'USD' ? tax : 0, gd: st.growthOf(cT) });
  }
  const target = pos.find((p) => p.ticker === cT && p.kind === 'us');
  // 매일 자동 매수(진행 중인 계획): 1년 약 252 거래일
  const autoYear = {};
  (set().auto_buys || []).filter((a) => !a.end).forEach((a) => {
    const t = String(a.ticker); autoYear[t] = (autoYear[t] || 0) + (+a.amount_krw || 0) * 252;
    if (!pos.some((p) => p.ticker === t && p.kind === 'us')) {
      const ti = tinfo(t) || {};
      pos.push({ ticker: t, kind: 'us', V: 0, y: ti.price ? (ti.ttm_dps || 0) / ti.price : 0, tax: (ti.currency || 'USD') === 'USD' ? tax : 0, gd: st.growthOf(t) });
    }
  });
  const autoTotal = Object.values(autoYear).reduce((a, v) => a + v, 0);
  const gp = (p) => st.mode === 'same' ? p.gd : st.mode === 'zero' ? 0 : (st.custom || 0) / 100;
  const out = []; let paidIn = C.stocks;
  pos.forEach((p) => { p.gd0 = p.gd; });
  // 고성장은 오래 못 감: 성장률이 fade 년에 걸쳐 장기 성장률로 수렴 (이미 낮은 종목은 그대로)
  const gAt = (p, y) => p.gd0 <= st.longG ? p.gd0 : st.longG + (p.gd0 - st.longG) * Math.max(0, 1 - (y - 1) / (st.fade || 1));
  for (let y = 1; y <= st.years; y++) {
    pos.forEach((p) => { p.gd = gAt(p, y); });
    const r = { y, year: Y0 + y, age: birth ? Y0 + y - birth : null, usGross: 0, usNet: 0, isa: 0, pension: 0 };
    pos.forEach((p) => {
      const d = p.V * p.y * (1 - p.tax);   // 올해 받은 배당 → 전액 재투자
      p.V = p.V * (1 + gp(p)) + d + (p === target ? contrib : 0) + (p.kind === 'us' ? (autoYear[p.ticker] || 0) : 0) + (p.add || 0);
      p.y = p.y * (1 + p.gd) / (1 + gp(p));
    });
    // 그 해 말 기준 연간 배당 수준
    pos.forEach((p) => {
      const gross = p.V * p.y;
      if (p.kind === 'us') { r.usGross += gross; r.usNet += gross * (1 - p.tax); } else r[p.kind] += gross;
    });
    paidIn += contrib + autoTotal + ((st.pension || 0) + (st.isa || 0)) * 12;
    const penOk = r.age == null || r.age >= penAge;
    r.usable = r.usNet + r.isa * (1 - 0.099) + (penOk ? r.pension * (1 - pensionTax(r.age || penAge, r.pension)) : 0);
    r.monthly = r.usable / 12; r.total = pos.reduce((a, p) => a + p.V, 0); r.principal = paidIn;
    out.push(r);
  }
  return out;
}
function runProjection() {
  const st = projParams(true);
  $('#pCustomWrap').style.display = st.mode === 'custom' ? '' : 'none';
  const sim = simulate(st);
  const Y0 = +todayStr().slice(0, 4), birth = +set().birth_year || null, penAge = +set().pension_start_age || 55;
  const ageOf = (y) => birth ? ` (${y - birth}세)` : '';
  const cur = currentUsableMonthly(S.C);
  const pvRate = ((set().projection || {}).pv_inflation_pct ?? 2.5) / 100;
  // 표: 현재, 1·3·5·10·20·30년 후
  const rows = [{ label: '현재', year: Y0, monthly: cur, total: S.C.stocks }]
    .concat([1, 3, 5, 10, 20, 30].filter((y) => y <= sim.length).map((y) => ({ label: `${y}년 후`, year: sim[y - 1].year, monthly: sim[y - 1].monthly, total: sim[y - 1].total })));
  $('#projTable').innerHTML = `<table class="proj-table"><thead><tr><th>시점</th><th>월 배당 (세후)</th><th>지금 돈으로</th><th>연 배당 (세후)</th><th>총 평가액</th></tr></thead><tbody>${rows.map((r) =>
    `<tr><td>${r.label} <small class="muted">${r.year}년${ageOf(r.year)}</small></td><td><b>${wonSign(r.monthly)}</b></td><td class="muted">${wonSign(r.monthly / Math.pow(1 + pvRate, r.year - Y0))}</td><td>${wonSign(r.monthly * 12)}</td><td>${wonSign(r.total)}</td></tr>`).join('')}</tbody></table>`;
  $('#projNote').textContent = `미국주식 + 연금저축 + ISA 합계 · 연금저축은 ${penAge}세${birth ? `(${birth + penAge}년)` : ''}부터 합계에 포함 · 배당성장률은 ${st.fade}년에 걸쳐 ${(st.longG * 100).toFixed(0)}%로 서서히 낮아진다고 가정 · '지금 돈으로'는 물가 ${(pvRate * 100).toFixed(1)}% 반영` +
    ((set().auto_buys || []).some((x) => !x.end) ? ' · 매일 자동 매수(settings.yml auto_buys, 1년 252 거래일) 포함' : '');
  // 차트: 연도별 월 배당 막대 + 목표선
  const labels = [String(Y0), ...sim.map((r) => String(r.year))];
  const data = [Math.round(cur), ...sim.map((r) => Math.round(r.monthly))];
  const goals = [].concat((set().goals || {}).monthly_dividend_krw || []).map(Number).filter(Boolean);
  const dash = ['#adb5bd', '#868e96', '#495057'];
  if (charts.chProjection) charts.chProjection.destroy();
  charts.chProjection = new Chart($('#chProjection'), {
    data: { labels, datasets: [
      { type: 'bar', label: '월 배당 (세후)', data, backgroundColor: '#2563eb', borderRadius: 2, order: 2 },
      { type: 'bar', label: '지금 돈으로', data: data.map((v, i) => Math.round(v / Math.pow(1 + pvRate, i))), backgroundColor: 'rgba(147,197,253,.95)', borderRadius: 2, order: 1, grouped: false },
      ...goals.map((g, i) => ({ type: 'line', label: `목표 ${g % 10000 === 0 ? (g / 10000).toLocaleString('ko-KR') + '만' : won(g)}`, data: labels.map(() => g),
        borderColor: dash[i % dash.length], borderDash: [5, 4], borderWidth: 1.5, pointRadius: 0, fill: false, order: 0 })),
    ] },
    options: { responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
      plugins: { legend: { labels: { boxWidth: 14, font: { size: 11 }, sort: (a, b) => a.datasetIndex - b.datasetIndex } }, tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${wonSign(c.parsed.y)}` } } },
      scales: { x: { grid: { display: false }, ticks: { maxRotation: 60, minRotation: 45, font: { size: 10 } } },
        y: { beginAtZero: true, ticks: { callback: (v) => (v / 10000).toLocaleString('ko-KR') + '만' } } } },
  });
  renderGoals(S.C, sim); renderTax(S.C, sim);
}

/* 배당 기록 */
function renderDividends(C) {
  const rows = [...C.received].sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  $('#tblDividends').innerHTML = rows.length ? `<thead><tr><th>날짜</th><th>종목</th><th>세후</th><th>세전</th><th>환율</th><th>재매수</th><th>메모</th></tr></thead><tbody>${rows.map((r) => {
    const usd = (r.currency || 'USD').toUpperCase() === 'USD';
    const f = (v) => v === '' || v == null ? '-' : usd ? dual({ usd: +v, rate: r.rate }) : dual({ krw: +v, rate: fx() });
    return `<tr><td>${esc(r.date)}${r.src === 'actual' ? ' <span class="pill">실제</span>' : ''}</td><td class="tk">${esc(r.ticker)}</td><td>${f(r.amount)}</td><td>${f(r.gross)}</td><td>${usd ? n0(r.rate) : '-'}</td>
      <td>${r.reinvest_ticker ? `${esc(r.reinvest_ticker)} ${esc(r.reinvest_qty)}주${r.reinvest_price_usd ? ' @$' + esc(r.reinvest_price_usd) : ''}` : '-'}</td><td style="text-align:left">${esc(r.memo)}</td></tr>`;
  }).join('')}</tbody><tfoot><tr><td>합계</td><td></td><td>${dual({ krw: C.receivedTotal })}</td><td></td><td></td><td></td><td></td></tr></tfoot>`
    : '<tbody><tr><td class="empty">아직 기록이 없어요.</td></tr></tbody>';
}

/* 자동 매수 */
function renderAutobuys() {
  const daily = set().auto_buys || [], monthly = (set().monthly_buys || []).map((m) => ({ ...m, monthly: true }));
  const plans = [...daily, ...monthly], rows = S.autobuys || [];
  if (!plans.length) { $('#autoBuys').innerHTML = '<div class="empty">data/settings.yml 의 auto_buys(매일) · monthly_buys(매달)에 자동 매수 계획을 적으면 기록돼요.</div>'; return; }
  const isK = (r) => !!r.account || +r.fx === 1;
  const rU = (r) => isK(r) ? 0 : r.amount_krw / r.fx;
  const sum = rows.reduce((a, r) => a + r.amount_krw, 0), sumU = rows.reduce((a, r) => a + rU(r), 0), anyK = rows.some(isK);
  $('#autoBuys').innerHTML = `<div class="table-wrap"><table><thead><tr><th>종목</th><th>금액</th><th>시작</th><th>횟수</th><th>누적 금액</th><th>누적 수량</th><th>현재 가치</th><th>손익</th></tr></thead><tbody>${plans.map((p) => {
    // 같은 종목도 금액을 바꾼 구간(start~end)별로 따로 합산
    const st0 = dstr(p.start), en0 = p.end ? dstr(p.end) : '9999-12-31', k = !!p.monthly;
    const b = rows.filter((r) => r.ticker === String(p.ticker) && r.date >= st0 && r.date <= en0 && !!r.account === k)
      .reduce((a, r) => ({ n: a.n + 1, krw: a.krw + r.amount_krw, usd: a.usd + rU(r), sh: a.sh + r.shares }), { n: 0, krw: 0, usd: 0, sh: 0 }), t = tinfo(p.ticker);
    const usdT = t?.currency === 'USD' && !k;
    const val = t?.price ? b.sh * t.price * (usdT ? (fx() || 0) : 1) : null;
    const valU = t?.price && usdT ? b.sh * t.price : null, gU = valU != null ? valU - b.usd : null;
    const useU = CUR === 'USD' && gU != null;
    const D = (o) => usdT ? dual(o) : won(o.krw);
    const label = k ? `${esc(p.name || p.ticker)}<small>${esc(p.ticker)} · ${esc(p.account || 'ISA')}</small>` : esc(p.ticker);
    const amt = k ? `${won(+p.amount_krw)}<br><small>매달 ${+p.day || 1}일</small>` : `${won(+p.amount_krw)}<br><small>매일</small>`;
    return `<tr><td class="tk">${label}${p.end ? '<small>~' + esc(dstr(p.end)) + ' 종료</small>' : ''}</td><td>${amt}</td><td>${esc(dstr(p.start))}</td><td>${b.n}회</td><td>${D({ krw: b.krw, usd: b.usd })}</td><td>${+b.sh.toFixed(6)}</td><td>${val == null ? '-' : D({ krw: val, usd: valU })}</td><td class="${cls(useU ? gU : (val ?? b.krw) - b.krw)}">${val == null || !b.n ? '-' : usdT ? dual({ krw: val - b.krw, usd: gU, signed: true }) : won(val - b.krw)}<br><small>${!b.n ? '' : useU && b.usd ? pct(gU / b.usd * 100) : b.krw && val != null ? pct((val / b.krw - 1) * 100) : ''}</small></td></tr>`;
  }).join('')}</tbody><tfoot><tr><td>합계</td><td>${won(daily.filter((p) => !p.end).reduce((a, p) => a + (+p.amount_krw || 0), 0))}<br><small>매일</small>${monthly.some((p) => !p.end) ? `<br>${won(monthly.filter((p) => !p.end).reduce((a, p) => a + (+p.amount_krw || 0), 0))}<br><small>매달</small>` : ''}</td><td></td><td></td><td>${anyK ? won(sum) : dual({ krw: sum, usd: sumU })}</td><td></td><td></td><td></td></tr></tfoot></table></div>
  ${rows.length ? `<details class="growth"><summary>최근 매수 내역 (${rows.length}건)</summary><div class="table-wrap"><table><thead><tr><th>날짜</th><th>종목</th><th>금액</th><th>가격</th><th>환율</th><th>수량</th></tr></thead><tbody>${[...rows].sort((x, y) => x.date < y.date ? -1 : x.date > y.date ? 1 : 0).slice(-40).reverse().map((r) => isK(r)
    ? `<tr><td>${esc(r.date)} <span class="pill">${esc(r.account || 'KRW')}</span>${r.src === 'actual' ? ' <span class="pill">실제</span>' : ''}</td><td class="tk">${esc(r.ticker)}</td><td>${won(r.amount_krw)}</td><td>${won(r.price_usd)}</td><td>-</td><td>${+r.shares.toFixed(8)}</td></tr>`
    : `<tr><td>${esc(r.date)}${r.src === 'actual' ? ' <span class="pill">실제</span>' : ''}</td><td class="tk">${esc(r.ticker)}</td><td>${dual({ krw: r.amount_krw, rate: r.fx })}</td><td>${dual({ usd: r.price_usd, rate: r.fx })}</td><td>${n0(r.fx)}</td><td>${+r.shares.toFixed(8)}</td></tr>`).join('')}</tbody></table></div></details>` : ''}`;
}

/* ───────── GitHub 연동 ───────── */
function gh(path, opt = {}) {
  return fetch(API + path, { ...opt, headers: { Authorization: 'Bearer ' + token(), Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(opt.headers || {}) }, cache: 'no-store' });
}
let statusTimer;
function status(msg, err = false, sticky = false) {
  const el = $('#status'); el.hidden = !msg; el.textContent = msg || ''; el.classList.toggle('err', err);
  clearTimeout(statusTimer); if (msg && !sticky) statusTimer = setTimeout(() => { el.hidden = true; }, 6000);
}
function openToken() { $('#tokenInput').value = ''; $('#tokenDlg').showModal(); }

async function updatePrices() {
  if (!token()) return openToken();
  const btn = $('#btnUpdate'); btn.disabled = true;
  try {
    const started = Date.now();
    const r = await gh(`/actions/workflows/${CFG.workflow}/dispatches`, { method: 'POST', body: JSON.stringify({ ref: CFG.branch }) });
    if (r.status === 401) throw new Error('토큰이 올바르지 않거나 만료됐어요');
    if (!r.ok) throw new Error(`${r.status} (토큰의 Actions 권한을 확인하세요)`);
    status('시세 업데이트 중… 보통 1~2분 걸려요.', false, true);
    let run = null;
    for (let i = 0; i < 40; i++) {
      await new Promise((ok) => setTimeout(ok, i < 2 ? 5000 : 8000));
      const rr = await gh(`/actions/workflows/${CFG.workflow}/runs?event=workflow_dispatch&per_page=5`);
      const js = await rr.json();
      run = (js.workflow_runs || []).find((x) => new Date(x.created_at).getTime() >= started - 60000);
      if (run && run.status === 'completed') break;
    }
    if (!run || run.status !== 'completed') throw new Error('시간이 오래 걸리고 있어요. 잠시 후 새로고침해 보세요.');
    if (run.conclusion !== 'success') throw new Error(`실행 실패 (${run.conclusion}) — GitHub Actions 기록을 확인하세요`);
    await loadAll(); render();
    status('업데이트 완료!');
  } catch (e) { status('업데이트 실패: ' + e.message, true, true); }
  btn.disabled = false;
}

/* ───────── 시작 ───────── */
function bind() {
  document.querySelectorAll('#curToggle button').forEach((b) => {
    b.classList.toggle('on', b.dataset.cur === CUR);
    b.addEventListener('click', () => {
      CUR = b.dataset.cur; localStorage.setItem('dt_cur', CUR);
      document.querySelectorAll('#curToggle button').forEach((x) => x.classList.toggle('on', x.dataset.cur === CUR));
      const y = window.scrollY; render(); window.scrollTo(0, y);
    });
  });
  $('#btnUpdate').addEventListener('click', updatePrices);
  $('#tokenDlg').addEventListener('close', () => {
    const v = $('#tokenDlg').returnValue;
    if (v === 'save' && $('#tokenInput').value.trim()) { localStorage.setItem(TOKEN_KEY, $('#tokenInput').value.trim()); updatePrices(); }
  });
  $('#tokenClear').addEventListener('click', () => { localStorage.removeItem(TOKEN_KEY); $('#tokenDlg').close('cancel'); status('토큰을 삭제했어요.'); });
  $('#btnUpdate').addEventListener('contextmenu', (e) => { e.preventDefault(); openToken(); });
  const ed = $('#assetsEditor');
  ed.addEventListener('input', (e) => { if (e.target.type !== 'checkbox' && e.target.type !== 'date' && e.target.tagName !== 'SELECT') onAssetInput(e); });
  ed.addEventListener('change', onAssetInput);
  ed.addEventListener('click', (e) => { if (e.target.matches('[data-del]')) onAssetInput(e); });
  $('#addCash').addEventListener('click', () => { S.assets.cash.push({ type: '예금', name: '', balance: '', rate: 0, maturity: '', tax_free: false }); assetsChanged(true); });
  $('#addSaving').addEventListener('click', () => { S.assets.savings.push({ name: '', monthly: 0, balance: '', start: todayStr(), maturity: '', rate: 0, gov_monthly: 0, tax_free: false }); assetsChanged(true); });
  $('#revertAssets').addEventListener('click', () => { localStorage.removeItem(ASSETS_KEY); S.assets = JSON.parse(JSON.stringify(S.assetsRemote)); render(); status('저장된 값으로 되돌렸어요.'); });
  $('#saveAssets').addEventListener('click', saveAssets);
}

// 자동 새로고침: 화면으로 돌아오면(1분 이상 지났을 때) + 보고 있는 동안 5분마다. 입력 중이면 건너뜀
let lastLoad = 0, loading = false;
async function refresh(minGap = 60e3) {
  if (loading || Date.now() - lastLoad < minGap || document.visibilityState !== 'visible') return;
  const ae = document.activeElement;
  if (ae && /^(INPUT|SELECT|TEXTAREA)$/.test(ae.tagName)) return;
  if ($('#tokenDlg').open) return;
  loading = true;
  try { await loadAll(); const y = window.scrollY; render(); window.scrollTo(0, y); lastLoad = Date.now(); }
  catch (e) { console.error(e); }
  loading = false;
}
document.addEventListener('visibilitychange', () => refresh());
window.addEventListener('focus', () => refresh());
setInterval(() => refresh(4.5 * 60e3), 5 * 60e3);

(async () => {
  bind();
  try { await loadAll(); render(); lastLoad = Date.now(); }
  catch (e) { console.error(e); status('불러오기 실패: ' + e.message, true, true); }
})();
