const $=id=>document.getElementById(id), KEY='dividend-tracker-local-v1';
const defaults=()=>({holdings:[],cash:[],inflation:2.7,baseRate:3.25,dividends:[],autoBuys:[],snapshotDate:'2026-12-15',fx:0,tax:15,goal:1000000,contrib:0,priceGrowth:5,divGrowth:3});
const finite=(x,min=0,max=1e15)=>typeof x==='number'&&Number.isFinite(x)&&x>=min&&x<=max;
const text=(x,n=80)=>typeof x==='string'&&x.length>0&&x.length<=n;
const symbol=x=>text(x,20)&&/^[A-Z0-9.^=-]+$/.test(x);
function validate(s){if(!s||!['holdings','cash','dividends'].every(k=>Array.isArray(s[k])&&s[k].length<=10000))throw Error('잘못된 백업');for(const k of ['fx','goal','contrib'])if(!finite(s[k]))throw Error();if(!finite(s.tax,0,100)||!finite(s.priceGrowth,-90,100)||!finite(s.divGrowth,-90,100))throw Error();for(const h of s.holdings)if(!symbol(h.symbol)||!['일반','ISA','연금'].includes(h.account)||!finite(h.qty,0.000001)||!finite(h.cost))throw Error();for(const c of s.cash)if(!text(c.name)||!finite(c.amount)||!finite(c.rate,0,100))throw Error();for(const c of s.cash){c.type=c.type||'예금';c.monthly=c.monthly??0;c.start=c.start||'';c.end=c.end||'';c.exempt=c.exempt===true;if(!['예금','적금','현금'].includes(c.type)||!finite(c.monthly)||!(c.start===''||isoDate(c.start))||!(c.end===''||isoDate(c.end))||(c.start&&c.end&&c.start>c.end))throw Error();}for(const k of ['inflation','baseRate']){if(s[k]===undefined)s[k]=k==='inflation'?2.7:3.25;if(!finite(s[k],0,100))throw Error();}for(const d of s.dividends)if(!symbol(d.symbol)||!/^\d{4}-\d{2}-\d{2}$/.test(d.date)||!finite(d.amount)||!['USD','KRW'].includes(d.currency)||!finite(d.fx,d.currency==='USD'?0.000001:0))throw Error();if(s.holdings.some(h=>h.costCurrency!==undefined&&!['KRW','USD','LOCAL'].includes(h.costCurrency)))throw Error();if(!isoDate(s.snapshotDate))s.snapshotDate='2026-12-15';if(s.autoBuys===undefined)s.autoBuys=[];if(!Array.isArray(s.autoBuys)||s.autoBuys.length>100||s.autoBuys.some(a=>!symbol(a.symbol)||!finite(a.amount)||!['weekday','weekly','monthly'].includes(a.period)||(a.startDate!==undefined&&!isoDate(a.startDate))))throw Error();for(const a of s.autoBuys)if(!a.startDate)a.startDate=dateNY();return s;}
function dateNY(){const parts=Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date()).map(x=>[x.type,x.value]));return parts.year+'-'+parts.month+'-'+parts.day;}
function isoDate(x){return typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x;}
let calendarOverrides={};
let localReadFailed=false;let state=defaults(),market={tickers:{},fx:null};try{const raw=localStorage.getItem(KEY);if(raw)state=validate(JSON.parse(raw));}catch{localReadFailed=true;alert('저장된 기록을 읽지 못했습니다. 기존 데이터를 덮어쓰지 않으려면 백업을 복구하세요.');}
const money=x=>Number.isFinite(x)?Math.round(x).toLocaleString('ko-KR')+'원':'—',num=x=>Number.isFinite(x)?x.toLocaleString('ko-KR',{maximumFractionDigits:6}):'—';
const fx=()=>state.fx||market.fx||null;
function save(){if(localReadFailed){alert('기존 기록 보호를 위해 저장을 중단했습니다. 먼저 백업을 복구하세요.');return;}try{localStorage.setItem(KEY,JSON.stringify(state));}catch{alert('브라우저 저장 실패. 백업을 내려받으세요.');}render();}
function node(tag,value){const n=document.createElement(tag);n.textContent=value;return n;}
function removeButton(fn){const b=node('button','삭제');b.type='button';b.onclick=()=>{if(confirm('이 기록을 삭제할까요?'))fn();};return b;}
function row(body,values,fn){const tr=document.createElement('tr');values.forEach(v=>tr.append(node('td',v)));if(fn){const td=document.createElement('td');td.append(removeButton(fn));tr.append(td);}body.append(tr);}
function record(body,value,fn){const div=node('div','');div.className='record';div.append(node('span',value),removeButton(fn));body.append(div);}
function bars(id,vals){const root=$(id);root.replaceChildren();const max=Math.max(1,...vals);vals.forEach((v,i)=>{const div=node('div','');div.className='bar';const meter=document.createElement('meter');meter.max=max;meter.value=v;div.append(node('span',(i+1)+'월'),meter,node('span',money(v)));root.append(div);});}
const fields=['inflation','baseRate','fx','tax','goal','contrib','priceGrowth','divGrowth'];function syncFields(){fields.forEach(k=>$(k).value=state[k]);$('snapshotDate').value=state.snapshotDate;}
function estimatePlan(a,m,fxDaily,today){
 const rows=[];if(!isoDate(a.startDate)||!m||!m.daily_prices)return rows;
 const dates=Object.keys(m.daily_prices).filter(d=>isoDate(d)&&d>=a.startDate&&d<today).sort();
 const first=new Date(a.startDate+'T00:00:00Z'),weekday=first.getUTCDay(),day=first.getUTCDate();
 const seen=new Set();
 for(const d of dates){
  const dt=new Date(d+'T00:00:00Z');
  let bucket=d;
  if(a.period==='weekly'){const monday=new Date(dt);monday.setUTCDate(dt.getUTCDate()-((dt.getUTCDay()+6)%7));bucket=monday.toISOString().slice(0,10);const target=(weekday+6)%7;if((dt.getUTCDay()+6)%7<target)continue;}
  if(a.period==='monthly'){bucket=d.slice(0,7);const last=new Date(Date.UTC(dt.getUTCFullYear(),dt.getUTCMonth()+1,0)).getUTCDate();if(dt.getUTCDate()<Math.min(day,last))continue;}
  if(seen.has(bucket))continue;
  const price=m.daily_prices[d];const rate=m.currency==='KRW'?1:m.currency==='USD'?fxDaily[d]:null;
  if(!Number.isFinite(price)||price<=0||!Number.isFinite(rate)||rate<=0)continue;
  seen.add(bucket);rows.push({date:d,symbol:a.symbol,amount:a.amount,qty:a.amount/(price*rate),price,rate});
 }
 return rows;
}
function costKRW(h,m,rate){const currency=h.costCurrency==='LOCAL'||!h.costCurrency?m?.currency:h.costCurrency;return h.qty*h.cost*(currency==='KRW'?1:currency==='USD'?fx()||NaN:NaN);}
function renderEstimated(){
 const root=$('estimatedBuys');root.replaceChildren();
 let total=0,missingHistory=0;const today=dateNY();if(!state.autoBuys.length){row(root,['자동매수 계획 없음','—','—','—','—','—']);$('estimatedTotal').textContent='계획을 등록하거나 JSON 백업을 불러오세요.';return;}
 for(const a of state.autoBuys){const m=market.tickers[a.symbol];if(!m||!Object.keys(m.daily_prices||{}).length||(m.currency==='USD'&&!Object.keys(market.fx_daily||{}).length)){missingHistory++;row(root,[a.symbol,a.startDate,'시세 수집 필요','—','—','—']);continue;}const rows=estimatePlan(a,m,market.fx_daily||{},today);const sum=rows.reduce((x,r)=>x+r.amount,0),qty=rows.reduce((x,r)=>x+r.qty,0);total+=sum;
 const rate=m?.currency==='KRW'?1:m?.currency==='USD'?fx():null;
 const annual=rate&&Number.isFinite(m?.dps)?qty*m.dps*rate*(1-state.tax/100):NaN;
 row(root,[a.symbol,a.startDate,String(rows.length),money(sum),num(qty),money(annual)]);
 }
 $('estimatedTotal').textContent='누적 예상 투자액 '+money(total)+' · 실제 보유 수량과 별도 표시'+(missingHistory?' · '+missingHistory+'종목 일별 데이터 미수집 (합계 제외)':'');
}
function monthlyPlan(){return state.autoBuys.reduce((sum,a)=>sum+a.amount*(a.period==='weekday'?260/12:a.period==='weekly'?52/12:1),0);}
function renderAutoBuys(){const root=$('autoBuys');root.replaceChildren();state.autoBuys.forEach((a,i)=>record(root,a.symbol+' · '+a.startDate+' 시작 · '+money(a.amount)+' / '+({weekday:'평일',weekly:'매주',monthly:'매월'}[a.period]),()=>{state.autoBuys.splice(i,1);save();}));$('planTotal').textContent='예상 월 투자 '+money(monthlyPlan())+' · 연 투자 '+money(monthlyPlan()*12)+' (평일 기준, 휴장일 미반영)';}
function renderCalendar(){
 const root=$('calendar');root.replaceChildren();const today=dateNY();
 for(const [ticker,m] of Object.entries(market.tickers||{}).sort(([a],[b])=>a.localeCompare(b))){
 const s=calendarOverrides[ticker];const use=s&&(!m.next_ex||m.next_ex<=s.ex||m.next_ex<today);
 const ex=use?s.ex:m.next_ex, pay=use?s.pay:m.next_pay;
 const past=pay&&pay<today;const label=use?(s.official?'운용사 일정':'외부 자료 · 미검증'):'시장 데이터';
 const tr=document.createElement('tr');
 const values=[ticker,ex||'미제공',pay||'미제공',m.last_ex||'미제공',m.last_amount==null?'—':num(m.last_amount)+' '+m.currency,(past?'지급일 경과 · ':'')+label];
 for(const v of values)tr.append(node('td',v));
 if(use){const a=document.createElement('a');a.href=s.source;a.target='_blank';a.rel='noopener noreferrer';a.textContent=' 출처';tr.lastChild.append(a);}
 root.append(tr);
 }
}
// Regular expected distribution months; not confirmed future payment dates.
function allocateMonthly(months,m,qty,rate,tax){
 if(!Array.isArray(m?.distribution_history))return qty*m.dps*rate*(1-tax/100);
 let allocated=0;
 for(const d of m.distribution_history){
  if(!isoDate(d.ex_date)||!Number.isFinite(d.amount)||d.amount<=0)continue;
  const amount=qty*d.amount*rate*(1-tax/100);
  months[Number(d.ex_date.slice(5,7))-1]+=amount;allocated+=amount;
 }
 return Math.max(0,qty*m.dps*rate*(1-tax/100)-allocated);
}

function legacyForecast(value,annual,monthly,priceGrowth,divGrowth){
 const result=[{month:0,value,dividend:annual/12}];
 let principal=value;const baseYield=value>0?annual/value:0;
 for(let month=1;month<=480;month++){
  const year=Math.floor((month-1)/12);
  const y=baseYield*Math.pow((1+divGrowth/100)/(1+priceGrowth/100),year);
  principal=principal*Math.pow(1+priceGrowth/100,1/12)+principal*y/12+monthly;
  result.push({month,value:principal,dividend:principal*y/12});
 }
 return result;
}

function settings(){return state.forecastSettings&&typeof state.forecastSettings==="object"?state.forecastSettings:{};}
function perTicker(t){return settings().tickers?.[t]||{};}
function payoutMonths(m,t){const raw=perTicker(t).months;const custom=typeof raw==="string"?[...new Set(raw.split(",").map(Number).filter(n=>Number.isInteger(n)&&n>=1&&n<=12))]:[];if(custom.length)return custom;const months=[...new Set((m?.distribution_history||[]).map(d=>Number(d.ex_date?.slice(5,7))).filter(n=>n>=1&&n<=12))].sort((x,y)=>x-y);return months;}
function rebuildControls(){
 const root=$("tickerControls");root.replaceChildren();const opts=settings(),tickers=[...new Set([...state.holdings.map(h=>h.symbol),...state.autoBuys.map(a=>a.symbol),...Object.keys(market.tickers||{})])].sort();
 $("priceMode").value=opts.priceMode||"custom";const sel=$("contribTicker");sel.replaceChildren();sel.append(node("option","자동"));sel.firstChild.value="";for(const t of tickers){const o=node("option",t);o.value=t;sel.append(o);}sel.value=opts.contribTicker||"";
 if(!tickers.length)return;
 const tab=document.createElement("table"),body=document.createElement("tbody");const heading=document.createElement("tr");for(const s of ["종목","연 배당성장률 %","입금월 (쉼표 구분)","재투자 종목"])heading.append(node("th",s));tab.append(heading,body);
 for(const t of tickers){const tr=document.createElement("tr"),o=perTicker(t);tr.append(node("td",t));for(const [key,val] of [["growth",o.growth??state.divGrowth],["months",o.months??payoutMonths(market.tickers[t],t).join(",")],["reinvest",o.reinvest??t]]){const td=document.createElement("td"),el=document.createElement(key==="reinvest"?"select":"input");if(key==="reinvest"){for(const x of tickers){const op=node("option",x);op.value=x;el.append(op);}}else if(key==="growth"){el.type="number";el.min=-90;el.max=100;el.step=".1";}el.value=val;el.onchange=()=>{const v=key==="growth"?Number(el.value):el.value;if(key==="growth"&&!finite(v,-90,100))return;if(key==="months"&&v&&!v.split(",").every(x=>/^\s*(?:[1-9]|1[0-2])\s*$/.test(x)))return;const f=settings();state.forecastSettings={...f,tickers:{...f.tickers,[t]:{...perTicker(t),[key]:v}}};save();};td.append(el);tr.append(td);}body.append(tr);}root.append(tab);
}
function forecast(value,annual,monthly,priceGrowth,divGrowth){
 const positions=new Map(),opts=settings(),mode=opts.priceMode||"custom";
 const add=(t,account,qty)=>{const m=market.tickers[t],rate=m?.currency==="KRW"?1:m?.currency==="USD"?fx():0;if(!rate||!Number.isFinite(m?.price)||m.price<=0)return;const k=account+"|"+t,old=positions.get(k);if(old){old.qty+=qty;return;}const g=Number(perTicker(t).growth??divGrowth);positions.set(k,{t,account,qty,price:m.price*rate,dps:(Number.isFinite(m.dps)?m.dps:0)*rate,months:payoutMonths(m,t),g:finite(g,-90,100)?g/100:0});};
 for(const h of state.holdings)add(h.symbol,h.account,h.qty);
 for(const a of state.autoBuys)add(a.symbol,"일반",additionalAfterSnapshot(a,market.tickers[a.symbol],market.fx_daily||{},dateNY(),state.snapshotDate).reduce((n,x)=>n+x.qty,0));
 for(const t of Object.keys(market.tickers||{}))add(t,"일반",0);
 const tax=1-state.tax/100,monthlyBase=state.contrib,chosen=opts.contribTicker||state.holdings.find(h=>h.account==="일반")?.symbol||state.autoBuys[0]?.symbol||Object.keys(market.tickers||{})[0];
 const snap=month=>{let value=0,annual=0;for(const x of positions.values()){value+=x.qty*x.price;annual+=x.qty*x.dps*(x.account==="일반"?tax:1);}return {month,value,dividend:annual/12};};
 const result=[snap(0)],start=new Date().getMonth();
 for(let month=1;month<=480;month++){const cal=(start+month)%12+1,buys=[];for(const x of positions.values()){if(x.qty<=0||!x.months.includes(cal))continue;const target=positions.get(x.account+"|"+(perTicker(x.t).reinvest||x.t))||x;buys.push([target,x.qty*x.dps*(x.account==="일반"?tax:1)/x.months.length]);}for(const [x,v] of buys)if(x.price>0)x.qty+=v/x.price;const buy=(t,v)=>{const x=positions.get("일반|"+t);if(x&&x.price>0)x.qty+=v/x.price;};buy(chosen,monthlyBase);for(const a of state.autoBuys)buy(a.symbol,a.amount*(a.period==="weekday"?260/12:a.period==="weekly"?52/12:1));for(const x of positions.values()){x.dps*=Math.pow(1+x.g,1/12);x.price*=Math.pow(1+(mode==="same"?x.g:mode==="flat"?0:priceGrowth/100),1/12);}result.push(snap(month));}return result;
}
function renderFinancialTax(){const root=$("financialTax");root.replaceChildren();let gross=0,unknown=0;const year=String(new Date().getFullYear());for(const d of state.dividends){if(!d.date.startsWith(year))continue;if(d.account==="ISA"||d.account==="연금")continue;if(d.account!=="일반"||!hasDetails(d)){unknown++;continue;}gross+=d.gross*(d.currency==="USD"?d.fx:1);}const interest=state.cash.filter(c=>!c.exempt).reduce((s,c)=>s+c.amount*c.rate/100,0);const total=gross+interest;for(const [k,v] of [["확인된 올해 일반계좌 세전 배당",gross],["예상 연간 과세 예금 이자",interest],["합계 (확인·추정)",total]]){const p=node("p","");p.append(node("span",k+" "),node("strong",money(v)));root.append(p);}const bar=document.createElement("progress");bar.max=20000000;bar.value=Math.min(total,20000000);root.append(bar,node("p",num(total/20000000*100)+"% · 계좌 또는 세전 정보 미확인 "+unknown+"건 제외"));}
function maturity(c){if(c.type!=="적금"||!isoDate(c.start)||!isoDate(c.end)||c.monthly<=0)return "—";const start=new Date(c.start+"T00:00:00Z"),end=new Date(c.end+"T00:00:00Z"),now=new Date();const months=(end.getUTCFullYear()-start.getUTCFullYear())*12+end.getUTCMonth()-start.getUTCMonth();if(months<=0||months>600)return "—";const paid=Math.max(0,Math.min(months,(now.getUTCFullYear()-start.getUTCFullYear())*12+now.getUTCMonth()-start.getUTCMonth()+(now.getUTCDate()>=start.getUTCDate()?1:0)));const interest=c.monthly*c.rate/100/12*months*(months+1)/2;return paid+"/"+months+"회 · "+money(c.monthly*months+interest*(c.exempt?1:.846));}
$("priceMode").onchange=()=>{state.forecastSettings={...settings(),priceMode:$("priceMode").value};save();};
$("contribTicker").onchange=()=>{state.forecastSettings={...settings(),contribTicker:$("contribTicker").value};save();};

function renderForecastChart(points){
 const root=$('forecastChart');root.replaceChildren();
 const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg');
 svg.setAttribute('viewBox','0 0 1000 320');svg.setAttribute('role','img');svg.setAttribute('aria-label','40년 예상 월 배당 그래프');
 const annual=points.filter(p=>p.month%12===0),max=Math.max(5000000,...annual.map(p=>Number.isFinite(p.dividend)?p.dividend:0));
 const top=20,bottom=270,left=85,w=900,step=w/annual.length;
 function el(tag,attrs,label){const x=document.createElementNS(ns,tag);for(const [k,v] of Object.entries(attrs))x.setAttribute(k,String(v));if(label!==undefined)x.textContent=label;svg.append(x);return x;}
 for(const target of [0,1000000,3000000,5000000]){const y=bottom-(bottom-top)*target/max;el('line',{x1:left,x2:985,y1:y,y2:y,stroke:'#8190a4','stroke-dasharray':target?'5 4':'0'});el('text',{x:left-7,y:y-3,'text-anchor':'end',fill:'#aab9ce','font-size':12},target/10000+'만');}
 const year=new Date().getFullYear();
 annual.forEach((p,i)=>{const h=Math.max(0,Math.min(bottom-top,(bottom-top)*p.dividend/max));const bar=el('rect',{x:left+i*step+2,y:bottom-h,width:Math.max(1,step-4),height:h,fill:'#619aff'});const title=document.createElementNS(ns,'title');title.textContent=(year+i)+'년 · 월 '+money(p.dividend);bar.append(title);if(i%5===0)el('text',{x:left+i*step+step/2,y:290,'text-anchor':'middle',fill:'#aab9ce','font-size':12},year+i);});
 root.append(svg);
}
function renderGoals(annual,points,missing){
 const root=$('goalProgress');root.replaceChildren();
 $('currentDividend').textContent=money(annual/12);
 const now=new Date(),year=now.getFullYear();
 const targets=[...new Set([1000000,3000000,5000000,...(state.goal>0?[state.goal]:[])])].sort((a,b)=>a-b);
 function when(target,real){
  if(missing)return '시세 확인 필요';
  const hit=points.find(p=>p.dividend/(real?Math.pow(1.025,p.month/12):1)>=target);
  if(!hit)return '40년 내 미도달';
  if(hit.month===0)return '달성 완료';
  return (year+Math.floor((now.getMonth()+hit.month)/12))+'년';
 }
 for(const target of targets){
  const card=node('div','');card.className='goal-item';
  const head=node('div','');head.className='goal-head';
  const ratio=annual/12/target*100;
  head.append(node('strong','월 '+money(target)),node('span',ratio.toLocaleString('ko-KR',{minimumFractionDigits:1,maximumFractionDigits:2})+'%'));
  const bar=document.createElement('progress');bar.max=100;bar.value=Math.max(0,Math.min(100,ratio));bar.setAttribute('aria-label','월 '+money(target)+' 목표 진행률');
  const detail=node('p','예상 도달 '+when(target,false)+' · 현재가치 기준 '+when(target,true));detail.className='goal-detail';
  card.append(head,bar,detail);root.append(card);
 }
}
function additionalAfterSnapshot(a,m,fxDaily,today,snapshotDate){
 return estimatePlan(a,m,fxDaily,today).filter(r=>r.date>=snapshotDate);
}
function assetMetrics(stock,dividend,cash,divGrowth,inflation,baseRate){
 const balance=cash.reduce((s,c)=>s+c.amount,0);
 const interest=cash.reduce((s,c)=>s+c.amount*c.rate/100*(c.exempt?1:.846),0);
 const total=stock+balance;
 const cashflow=dividend+interest, expected=cashflow+stock*divGrowth/100;
 return {total,balance,interest,cashflow,expected,expectedRate:total?expected/total*100:NaN,cashflowRate:total?cashflow/total*100:NaN,cashRate:balance?interest/balance*100:NaN,benchmark:baseRate+2,inflation};
}
function renderAssets(stock,dividend,missing){
 const m=assetMetrics(stock,dividend,state.cash,state.divGrowth,state.inflation,state.baseRate);
 const root=$('assetMetrics');root.replaceChildren();
 const pct=v=>Number.isFinite(v)?v.toFixed(2)+'%':'—';
 const pp=v=>Number.isFinite(v)?(v>=0?'+':'')+v.toFixed(2)+'%p':'—';
 const ratio=v=>m.total?pct(v/m.total*100):'—';
 $('assetMix').textContent='주식 '+money(stock)+' ('+ratio(stock)+') · 현금성 자산 '+money(m.balance)+' ('+ratio(m.balance)+') · 총 자산 '+money(m.total);
 const cards=[
 ['총 자산 기대 수익률',m.expectedRate,m.benchmark,'기준금리 + 2%p', '연간 예상 증가액 '+money(m.expected)+' · 기준 수익률에 필요한 금액 '+money(m.total*m.benchmark/100)],
 ['총 자산 현금흐름 수익률',m.cashflowRate,m.inflation,'물가상승률','연 예상 세후 배당·이자 '+money(m.cashflow)],
 ['배당 성장률 가정',stock?state.divGrowth:NaN,m.inflation,'물가상승률','예측 설정의 연 배당 성장률을 사용합니다.']
 ];
 for(const [title,v,benchmark,label,detail] of cards){
  const card=node('article','');card.className='asset-card '+(!Number.isFinite(v)?'neutral':v>=benchmark?'positive':'negative');
  const check=node('p',Number.isFinite(v)?(v>=benchmark?'✓ ':'✕ ')+label+' '+pct(benchmark)+' 대비 '+pp(v-benchmark):'계산할 자산 없음');check.className='asset-check';
  card.append(node('small',title),node('strong',pct(v)),check,node('p',detail));root.append(card);
 }
 $('cashYield').textContent='현금성 자산 '+money(m.balance)+' · 세후 이자율 '+pct(m.cashRate)+' · 물가 대비 '+pp(m.cashRate-m.inflation)+(missing?' · 일부 시세 미수집':'');
 const body=$('cash');body.replaceChildren();
 state.cash.forEach((c,i)=>{
  const net=c.rate*(c.exempt?1:.846);
  const tr=document.createElement('tr');
  const del=document.createElement('td');del.append(removeButton(()=>{state.cash.splice(i,1);save();}));tr.append(del);
  function cell(key,type,options){
   const td=document.createElement('td'),el=document.createElement(options?'select':'input');
   if(options){for(const o of options){const opt=node('option',o);opt.value=o;el.append(opt);}}
   else{el.type=type;if(type==='number'){el.min=0;el.step='any';}}
   if(type==='checkbox')el.checked=c[key];else el.value=c[key]??'';
   el.setAttribute('aria-label',key);
   el.onchange=()=>{const v=type==='checkbox'?el.checked:type==='number'?Number(el.value):el.value;const next={...c,[key]:v};
    try{validate({...state,cash:[next]});state.cash[i]=next;save();}catch{alert('입력값을 확인하세요.');render();}};
   td.append(el);tr.append(td);
  }
  cell('type','text',['예금','적금','현금']);cell('name','text');cell('amount','number');cell('rate','number');cell('monthly','number');cell('start','date');cell('end','date');cell('exempt','checkbox');
  tr.append(node('td',pct(net)),node('td',pp(net-state.inflation)),node('td',maturity(c)));body.append(tr);
 });
 $('cashTotal').textContent='합계 '+money(m.balance)+' · 적금 월 납입 '+money(state.cash.filter(c=>c.type==='적금').reduce((s,c)=>s+c.monthly,0));
}
const FUND_NAMES={VOO:'Vanguard S&P 500 ETF',QQQM:'Invesco NASDAQ 100 ETF',SPYI:'NEOS S&P 500 High Income ETF',DIVO:'Amplify CWP Enhanced Dividend Income ETF',SCHD:'Schwab U.S. Dividend Equity ETF'};
function holdingMetrics(h,m,rate,cost,tax){
 const valid=Number.isFinite(m?.price)&&m.price>0&&Number.isFinite(rate)&&rate>0;
 const value=valid?h.qty*m.price*rate:NaN;
 const gross=Number.isFinite(m?.dps)&&valid?h.qty*m.dps*rate:NaN;
 const dates=Object.keys(m?.daily_prices||{}).sort();
 const previous=dates.length>=2?m.daily_prices[dates[dates.length-2]]:NaN;
 const latest=dates.length?m.daily_prices[dates[dates.length-1]]:NaN;
 return {value,profit:value-cost,returnPct:cost>0?(value/cost-1)*100:NaN,dayPct:previous>0&&Number.isFinite(latest)?(latest/previous-1)*100:NaN,yoc:cost>0?gross/cost*100:NaN,yieldPct:valid&&Number.isFinite(m.dps)?m.dps/m.price*100:NaN,net:gross*(1-tax/100)};
}
function renderHolding(h,i,m,rate){
 const x=holdingMetrics(h,m,rate,costKRW(h,m,rate),h.account==='일반'?state.tax:0);
 const pct=(v,signed=false)=>Number.isFinite(v)?(signed&&v>0?'+':'')+v.toFixed(2)+'%':'—';
 const quote=(v,c)=>Number.isFinite(v)?(c==='USD'?String.fromCharCode(36)+v.toFixed(2):c==='KRW'?money(v):num(v)):'—';
 const currency=h.costCurrency==='LOCAL'||!h.costCurrency?m?.currency:h.costCurrency;
 const tr=document.createElement('tr'),name=document.createElement('td');
 name.append(node('strong',h.symbol));const sub=node('small',FUND_NAMES[h.symbol]||'');sub.className='fund-name';name.append(sub);tr.append(name);
 function cell(v,sign){const td=node('td',v);if(Number.isFinite(sign)&&sign!==0)td.className=sign>0?'gain':'loss';tr.append(td);}
 cell(h.account);cell(num(h.qty));cell(quote(h.cost,currency));cell(quote(m?.price,m?.currency));cell(pct(x.dayPct,true),x.dayPct);cell(money(x.value));cell((x.profit>0?'+':'')+money(x.profit),x.profit);cell(pct(x.returnPct,true),x.returnPct);cell(pct(x.yoc));cell(quote(m?.dps,m?.currency));cell(pct(x.yieldPct));cell(money(x.net));
 const action=document.createElement('td');action.append(removeButton(()=>{state.holdings.splice(i,1);save();}));tr.append(action);$(h.account==='일반'?'holdings':'accountHoldings').append(tr);
}
function render(){rebuildControls();renderFinancialTax();renderEstimated();renderAutoBuys();renderCalendar();let value=0,annual=0,missing=0,received=0,unallocated=0;const months=Array(12).fill(0),actual=Array(12).fill(0);$('holdings').replaceChildren();$('accountHoldings').replaceChildren();state.holdings.forEach((h,i)=>{const m=market.tickers[h.symbol],rate=m?.currency==='KRW'?1:m?.currency==='USD'?fx():null;const known=m&&rate&&Number.isFinite(m.price)&&Number.isFinite(m.dps);const v=known?h.qty*m.price*rate:NaN,a=known?h.qty*m.dps*rate*(h.account==='일반'?1-state.tax/100:1):NaN;if(known){value+=v;annual+=a;unallocated+=allocateMonthly(months,m,h.qty,rate,h.account==='일반'?state.tax:0);}else missing++;renderHolding(h,i,m,rate);});
const actualAnnual=annual;let estimatedValue=0,estimatedAnnual=0,estimatedMissing=0;
for(const plan of state.autoBuys){
 const m=market.tickers[plan.symbol],rate=m?.currency==='USD'?fx():m?.currency==='KRW'?1:null;
 if(!m||!rate||!Object.keys(m.daily_prices||{}).length||(m.currency==='USD'&&!Object.keys(market.fx_daily||{}).length)){estimatedMissing++;continue;}
 const rows=additionalAfterSnapshot(plan,m,market.fx_daily||{},dateNY(),state.snapshotDate);
 const qty=rows.reduce((sum,r)=>sum+r.qty,0);
 if(!Number.isFinite(m.price)||!Number.isFinite(m.dps)){estimatedMissing++;continue;}
 const v=qty*m.price*rate,a=qty*m.dps*rate*(1-state.tax/100);
 estimatedValue+=v;estimatedAnnual+=a;unallocated+=allocateMonthly(months,m,qty,rate,state.tax);
}
value+=estimatedValue;annual+=estimatedAnnual;
$('estimateBasis').textContent='실제 등록 보유분 월 '+money(actualAnnual/12)+' + 기준일 이후 예상 매수분 월 '+money(estimatedAnnual/12)+' · '+state.snapshotDate+' 미국 거래일부터 추가 추정'+(estimatedMissing?' · '+estimatedMissing+'종목 시세 미수집':'');
let cash=state.cash.reduce((s,c)=>s+c.amount,0);renderAssets(value,annual,missing+estimatedMissing);
$('dividends').replaceChildren();state.dividends.forEach((d,i)=>{const v=d.amount*(d.currency==='USD'?d.fx:1);received+=v;if(d.date.slice(0,4)===String(new Date().getFullYear())){const month=Number(d.date.slice(5,7))-1;if(month>=0&&month<12)actual[month]+=v;}record($('dividends'),d.date+' · '+d.symbol+' · '+(hasDetails(d)?'세전 '+num(d.gross)+' / 세금 '+num(d.tax)+' / 수수료 '+num(d.fee)+' / ':'세전·세금 미확인 / ')+'세후 '+num(d.amount)+' '+d.currency+' · '+money(v),()=>{state.dividends.splice(i,1);save();});});
const kpis=$('kpis');kpis.replaceChildren();for(const [k,v] of [['추정 총 자산',value+cash],['추정 주식 평가액',value],['연 예상 배당 (세후)',annual],['월 평균 배당',annual/12],['누적 세후 배당',received],['확인된 세전 배당',state.dividends.filter(hasDetails).reduce((s,d)=>s+d.gross*(d.currency==='USD'?d.fx:1),0)],['확인된 납부 세금',state.dividends.filter(hasDetails).reduce((s,d)=>s+d.tax*(d.currency==='USD'?d.fx:1),0)]]){const a=node('article','');a.append(node('span',k),node('strong',money(v)));kpis.append(a);} $('goalText').textContent='목표 달성률 '+(state.goal?num(annual/12/state.goal*100)+'%':'미설정')+(missing?' · 시세/환율 누락 '+missing+'종목 (합계 제외)':'');$('monthNote').textContent='최근 12개월 실제 주당 분배금 이력 × 현재 추정 보유 수량 × 현재 환율 × 세후 비율 · 배당락월 기준, 실제 입금월과 다를 수 있음'+(unallocated>0.01?' · 이력 미수집 금액 '+money(unallocated)+' 제외':'');bars('months',months);bars('actual',actual);
$('projection').replaceChildren();const points=forecast(value,annual,state.contrib+monthlyPlan(),state.priceGrowth,state.divGrowth);renderGoals(annual,points,missing);renderForecastChart(points);for(const year of [0,1,3,5,10,20,30,40]){const p=points[year*12];row($('projection'),[(year?year+'년 후':'현재')+' · '+(new Date().getFullYear()+year)+'년',money(p.dividend),money(p.dividend*12),money(p.value)]);}}
$('snapshotDate').addEventListener('change',()=>{const d=$('snapshotDate').value;if(isoDate(d)&&d<=dateNY()){state.snapshotDate=d;save();}else $('snapshotDate').value=state.snapshotDate;});
fields.forEach(k=>$(k).addEventListener('change',()=>{const n=Number($(k).value),min=k.endsWith('Growth')?-90:0,max=k==='tax'||k.endsWith('Growth')?100:1e15;if(finite(n,min,max)){state[k]=n;save();}else $(k).value=state[k];}));
function form(id,fn){$(id).addEventListener('submit',e=>{e.preventDefault();try{fn(Object.fromEntries(new FormData(e.target)));save();e.target.reset();if(id==='autoForm')e.target.elements.startDate.value=dateNY();}catch{alert('입력값을 확인하세요.');}});}
form('holdingForm',d=>{const h={symbol:d.symbol.trim().toUpperCase(),account:d.account,qty:Number(d.qty),cost:Number(d.cost),costCurrency:d.costCurrency};if(!symbol(h.symbol)||!finite(h.qty,0.000001)||!finite(h.cost))throw Error();state.holdings=state.holdings.filter(x=>x.symbol!==h.symbol||x.account!==h.account);state.holdings.push(h);});
form('autoForm',d=>{const a={symbol:d.symbol,amount:Number(d.amount),period:d.period,startDate:d.startDate};if(!isoDate(a.startDate)||!symbol(a.symbol)||!finite(a.amount)||!['weekday','weekly','monthly'].includes(a.period))throw Error();state.autoBuys=state.autoBuys.filter(x=>x.symbol!==a.symbol);state.autoBuys.push(a);});
$('addDeposit').onclick=()=>{state.cash.push({type:'예금',name:'새 예금',amount:0,rate:0,monthly:0,start:'',end:'',exempt:false});save();};
$('addSavings').onclick=()=>{state.cash.push({type:'적금',name:'새 적금',amount:0,rate:0,monthly:0,start:'',end:'',exempt:false});save();};
form('divForm',d=>{const v={date:d.date,symbol:d.symbol.trim().toUpperCase(),account:d.account,amount:Number(d.amount),currency:d.currency,fx:d.currency==='USD'?Number(d.fx):1};if(!symbol(v.symbol)||!finite(v.amount)||!finite(v.fx,0.000001))throw Error();state.dividends.push(v);});
$('export').onclick=()=>{const url=URL.createObjectURL(new Blob([JSON.stringify(state,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='dividend-backup.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
$('import').onchange=async e=>{try{const f=e.target.files[0];if(!f||f.size>5000000)throw Error();const next=validate(JSON.parse(await f.text()));if(confirm('현재 기록을 백업 내용으로 교체할까요?')){state=next;localReadFailed=false;syncFields();save();}}catch{alert('올바른 백업 JSON 파일이 아닙니다.');}e.target.value='';};
async function refresh(){try{const r=await fetch('data/market.json',{cache:'no-store'});if(!r.ok)throw Error();market=await r.json();try{const c=await fetch('data/distribution_schedule.json',{cache:'no-store'});if(c.ok)calendarOverrides=await c.json();}catch{}$('status').textContent=market.updated?'시세 갱신: '+market.updated:'아직 수집된 시세 없음 · GitHub Actions 실행 필요';}catch{$('status').textContent='시세 조회 실패 · 기존 기록은 유지됩니다.';}render();}



const receiptKey=d=>[d.date,d.symbol,d.currency,d.amount].join(":");
function hasDetails(d){return [d.gross,d.tax,d.fee].every(x=>finite(x))&&Math.abs(d.gross-d.tax-d.fee-d.amount)<.000001;}
function mergeReceipts(records,existing,rates){
 const seen=new Map(existing.map(d=>[receiptKey(d),d]));let added=0,updated=0,missing=0;
 for(const d of records){
 if(!d||!isoDate(d.date)||!["VOO","QQQM","SPYI","DIVO","SCHD"].includes(d.symbol)||!["USD","KRW"].includes(d.currency)||!finite(d.amount,.000001,1e10))continue;
 const k=receiptKey(d),old=seen.get(k);
 if(old){if(hasDetails(d)&&!hasDetails(old)){Object.assign(old,{gross:d.gross,tax:d.tax,fee:d.fee});updated++;}continue;}
 const day=Object.keys(rates||{}).filter(k=>k<=d.date&&finite(rates[k],.000001)).sort().pop();
 const rate=d.currency==="KRW"?1:day?rates[day]:null;if(!rate){missing++;continue;}
 const row={date:d.date,symbol:d.symbol,amount:d.amount,currency:d.currency,fx:rate,fxDate:d.currency==="USD"?day:d.date,source:"discord",sourceId:d.id};
 if(hasDetails(d))Object.assign(row,{gross:d.gross,tax:d.tax,fee:d.fee});
 existing.push(row);seen.set(k,row);added++;
 }return {added,updated,missing};
}

const syncEndpoint="https://dividend-tracker.tkswnd9501-c23.workers.dev/api/dividends";
const syncKey="dividend-tracker-sync-v1";
let syncBusy=false;
function getSyncToken(){
 const m=location.hash.match(/^#sync=([a-f0-9]{64})$/);
 if(m){localStorage.setItem(syncKey,m[1]);history.replaceState(null,"",location.pathname+location.search);}
 return localStorage.getItem(syncKey);
}
async function syncDiscord(){
 if(syncBusy||portfolioBusy||portfolioConflict||localReadFailed)return;
 const status=$("syncStatus");let token;
 try{token=getSyncToken();}catch{status.textContent="브라우저 저장소 접근 실패";return;}
 if(!token){status.textContent="Discord Bot이 DM으로 보내는 최초 연결 링크를 열면 자동 동기화됩니다.";return;}
 syncBusy=true;
 try{
 const r=await fetch(syncEndpoint,{headers:{Authorization:"Bearer "+token},cache:"no-store",credentials:"omit",redirect:"error"});
 if(r.status===401)throw Error("auth");if(!r.ok)throw Error("http");
 const data=await r.json();if(!Array.isArray(data.records))throw Error("shape");
 const next=structuredClone(state.dividends);
 const {added,updated,missing}=mergeReceipts(data.records,next,market.fx_daily||{});
 if(added||updated){
 const newState={...state,dividends:next};
 localStorage.setItem(KEY,JSON.stringify(newState));state=newState;render();
 }
 status.textContent="Discord 자동 동기화 · 신규 "+added+"건 · 상세 갱신 "+updated+"건"+(missing?" · 환율 대기 "+missing+"건":"");
 }catch(e){status.textContent=e.message==="auth"?"연결 인증 실패 · 기존 기록 유지":"동기화 실패 · 기존 기록 유지";}finally{syncBusy=false;}
}


const portfolioEndpoint="https://dividend-tracker.tkswnd9501-c23.workers.dev/api/portfolio";
const baselineKey="dividend-tracker-portfolio-base-v1";
const recoveryKey="dividend-tracker-portfolio-recovery-v1";
let portfolioBusy=false, portfolioConflict=false;
function portfolioPayload(){return JSON.stringify(state);}
function baseline(){try{return JSON.parse(localStorage.getItem(baselineKey)||"null");}catch{return null;}}
function setBaseline(revision,payload){localStorage.setItem(baselineKey,JSON.stringify({revision,payload}));}
function hasLocalPortfolio(){return state.holdings.length||state.cash.length||state.dividends.length||state.autoBuys.length||portfolioPayload()!==JSON.stringify(defaults());}
async function syncPortfolio(){
 if(portfolioBusy||syncBusy||localReadFailed||portfolioConflict)return;
 const status=$("portfolioStatus");let token;try{token=getSyncToken();}catch{return;}
 if(!token){status.textContent="PC와 모바일에서 동일한 Discord 최초 연결 링크를 열어 주세요.";return;}
 portfolioBusy=true;
 const request=async(method,body)=>fetch(portfolioEndpoint,{method,headers:{Authorization:"Bearer "+token,...(body?{"Content-Type":"application/json"}:{})},...(body?{body:JSON.stringify(body)}:{}),cache:"no-store",credentials:"omit",redirect:"error"});
 try{
  const before=portfolioPayload(),base=baseline();
  const r=await request("GET");if(!r.ok)throw Error("HTTP "+r.status);
  const remote=await r.json();if(!Number.isSafeInteger(remote.revision)||remote.revision<0)throw Error("shape");
  if(before!==portfolioPayload())return;
  if(remote.state!==null)remote.state=validate(remote.state);
  const remotePayload=remote.state===null?null:JSON.stringify(remote.state);
  const dirty=base?before!==base.payload:!!hasLocalPortfolio();
  async function push(){
   const result=await request("PUT",{revision:remote.revision,state:JSON.parse(before)});
   if(result.status===409){status.textContent="다른 기기에서 변경됨 · 다음 동기화에서 확인";return;}
   if(!result.ok)throw Error("write");
   const ack=await result.json();setBaseline(ack.revision,before);status.textContent="전체 자산 동기화 완료";
  }
  if(remote.state===null){if(dirty)await push();else status.textContent="기존 기록이 있는 PC에서 먼저 연결해 주세요.";return;}
  if(before===remotePayload){setBaseline(remote.revision,before);status.textContent="전체 자산 동기화 완료";return;}
  if(dirty&&(!base||remote.revision!==base.revision)){
   localStorage.setItem(recoveryKey,before);
   portfolioConflict=true;status.textContent="기기별 기록이 다릅니다. 기존 기록을 보존했습니다. 아래 버튼으로 선택하세요.";
   $("portfolioResolve").hidden=false;return;
  }
  if(dirty){await push();return;}
  localStorage.setItem(recoveryKey,before);
  localStorage.setItem(KEY,remotePayload);state=remote.state;setBaseline(remote.revision,remotePayload);syncFields();render();status.textContent="전체 자산 동기화 완료";
 }catch(e){status.textContent="전체 자산 동기화 실패"+(/^HTTP \\d+$/.test(e.message)?" ("+e.message+")":"")+" · 기존 기록 유지";}finally{portfolioBusy=false;}
}
$("portfolioResolve").onclick=async()=>{
 if(!confirm("현재 기기의 기록을 별도 복구 사본으로 보존하고 서버 기록을 불러올까요? 먼저 백업 저장을 권장합니다."))return;
 try{const token=getSyncToken();const r=await fetch(portfolioEndpoint,{headers:{Authorization:"Bearer "+token},cache:"no-store",credentials:"omit",redirect:"error"});if(!r.ok)throw Error();const d=await r.json();const next=validate(d.state);localStorage.setItem(recoveryKey,portfolioPayload());localStorage.setItem(KEY,JSON.stringify(next));state=next;setBaseline(d.revision,JSON.stringify(next));portfolioConflict=false;$("portfolioResolve").hidden=true;syncFields();render();$("portfolioStatus").textContent="서버 기록 불러오기 완료";}catch{$("portfolioStatus").textContent="불러오기 실패 · 기존 기록 유지";}
};
$("portfolioRecovery").onclick=()=>{const raw=localStorage.getItem(recoveryKey);if(!raw){alert("복구 사본이 없습니다.");return;}const url=URL.createObjectURL(new Blob([raw],{type:"application/json"}));const el=document.createElement("a");el.href=url;el.download="dividend-recovery.json";el.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
async function syncAll(){await syncPortfolio();if(!portfolioConflict&&!portfolioBusy){await syncDiscord();await syncPortfolio();}}


let tossBusy=false;
async function syncToss(){
 if(tossBusy)return;
 const status=$("tossStatus");status.textContent="토스 계좌 연결 확인 중…";let token;try{token=getSyncToken();}catch{status.textContent="브라우저 인증 저장소 접근 실패";return;}
 if(!token){status.textContent="최초 비공개 연결 후 계좌 조회 가능";return;}
 tossBusy=true;$("tossRefresh").disabled=true;status.textContent="토스증권 API 조회 중…";
 try{
 const r=await fetch("https://dividend-tracker.tkswnd9501-c23.workers.dev/api/toss",{headers:{Authorization:"Bearer "+token},cache:"no-store",credentials:"omit",redirect:"error",signal:AbortSignal.timeout(20000)});
 if(!r.ok)throw Error("HTTP "+r.status);
 const d=await r.json();
 const messages={not_configured:"토스 API 키 서버 등록 필요",TOSS_HTTP_403:"토스 API 호출 허용 환경 확인 필요 (403)",TOSS_HTTP_401:"토스 API 인증 실패 (401)",TOSS_HTTP_429:"토스 API 호출 한도 초과"};
 status.textContent=d.status==="ok"?"토스증권 조회 완료 · "+new Date(d.updated).toLocaleString("ko-KR"):((messages[d.status]||"토스 조회 실패")+(d.updated?" · 마지막 정상 조회 "+new Date(d.updated).toLocaleString("ko-KR"):""));
 if(Array.isArray(d.holdings)){
 const body=$("tossHoldings");body.replaceChildren();
 for(const x of d.holdings){const fmt=v=>num(v)+" "+x.currency;row(body,[x.account,x.symbol,x.name,num(x.qty),fmt(x.cost),fmt(x.price),fmt(x.value),fmt(x.profit),num(x.rate*100)+"%"]);}
 }
 }catch(e){status.textContent="토스 연결 실패"+(/^HTTP \d+$/.test(e.message)?" ("+e.message+")":e.name==="TimeoutError"?" (응답 시간 초과)":" (네트워크 또는 응답 오류)")+" · 기존 데이터 유지";}finally{tossBusy=false;$("tossRefresh").disabled=false;}
}
$("tossRefresh").onclick=syncToss;
setInterval(syncToss,300000);

setInterval(refresh,300000);setInterval(syncAll,60000);$('refresh').onclick=refresh;syncFields();$('autoForm').elements.startDate.value=dateNY();try{render();}catch(e){$('status').textContent='화면 초기화 오류 · 기존 기록 유지';}refresh().then(syncAll).catch(()=>{});syncToss();
