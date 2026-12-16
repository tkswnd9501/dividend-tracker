
const TRACKER_ORIGIN="https://tkswnd9501.github.io";
const TRACKER_URL=TRACKER_ORIGIN+"/dividend-tracker/";
const encoder=new TextEncoder();
async function syncToken(env){
 if(!env.DISCORD_BOT_TOKEN)throw Error("Missing runtime credential");
 const key=await crypto.subtle.importKey("raw",encoder.encode(env.DISCORD_BOT_TOKEN),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
 const bytes=new Uint8Array(await crypto.subtle.sign("HMAC",key,encoder.encode("dividend-tracker-readonly-sync-v1")));
 return Array.from(bytes,x=>x.toString(16).padStart(2,"0")).join("");
}
async function tokenHash(t){return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",encoder.encode(t))),x=>x.toString(16).padStart(2,"0")).join("");}
function equalToken(a,b){if(a.length!==b.length)return false;let x=0;for(let i=0;i<a.length;i++)x|=a.charCodeAt(i)^b.charCodeAt(i);return x===0;}
const finite=(x,min=0,max=1e15)=>typeof x==='number'&&Number.isFinite(x)&&x>=min&&x<=max;
const text=(x,n=80)=>typeof x==='string'&&x.length>0&&x.length<=n;
const symbol=x=>text(x,20)&&/^[A-Z0-9.^=-]+$/.test(x);
function validate(s){if(!s||!['holdings','cash','dividends'].every(k=>Array.isArray(s[k])&&s[k].length<=10000))throw Error('잘못된 백업');for(const k of ['fx','goal','contrib'])if(!finite(s[k]))throw Error();if(!finite(s.tax,0,100)||!finite(s.priceGrowth,-90,100)||!finite(s.divGrowth,-90,100))throw Error();for(const h of s.holdings)if(!symbol(h.symbol)||!['일반','ISA','연금'].includes(h.account)||!finite(h.qty,0.000001)||!finite(h.cost))throw Error();for(const c of s.cash)if(!text(c.name)||!finite(c.amount)||!finite(c.rate,0,100))throw Error();for(const c of s.cash){c.type=c.type||'예금';c.monthly=c.monthly??0;c.start=c.start||'';c.end=c.end||'';c.exempt=c.exempt===true;if(!['예금','적금','현금'].includes(c.type)||!finite(c.monthly)||!(c.start===''||isoDate(c.start))||!(c.end===''||isoDate(c.end))||(c.start&&c.end&&c.start>c.end))throw Error();}for(const k of ['inflation','baseRate']){if(s[k]===undefined)s[k]=k==='inflation'?2.7:3.25;if(!finite(s[k],0,100))throw Error();}for(const d of s.dividends)if(!symbol(d.symbol)||!/^\d{4}-\d{2}-\d{2}$/.test(d.date)||!finite(d.amount)||!['USD','KRW'].includes(d.currency)||!finite(d.fx,d.currency==='USD'?0.000001:0))throw Error();if(s.holdings.some(h=>h.costCurrency!==undefined&&!['KRW','USD','LOCAL'].includes(h.costCurrency)))throw Error();if(!isoDate(s.snapshotDate))s.snapshotDate='2026-12-15';if(s.autoBuys===undefined)s.autoBuys=[];if(!Array.isArray(s.autoBuys)||s.autoBuys.length>100||s.autoBuys.some(a=>!symbol(a.symbol)||!finite(a.amount)||!['weekday','weekly','monthly'].includes(a.period)||(a.startDate!==undefined&&!isoDate(a.startDate))))throw Error();for(const a of s.autoBuys)if(!a.startDate)a.startDate=dateNY();return s;}
function dateNY(){const parts=Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date()).map(x=>[x.type,x.value]));return parts.year+'-'+parts.month+'-'+parts.day;}
function isoDate(x){return typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x;}


const TOSS_BASE="https://openapi.tossinvest.com";
function tossNumber(v){if(typeof v!=="string"&&typeof v!=="number")throw Error("shape");const n=Number(v);if(!Number.isFinite(n))throw Error("shape");return n;}
async function tossRequest(path,options){
 const r=await fetch(TOSS_BASE+path,{...options,redirect:"error"});
 if(!r.ok)throw Error("TOSS_HTTP_"+r.status);
 return r.json();
}
async function refreshToss(env){
 if(!env.TOSS_CLIENT_ID||!env.TOSS_CLIENT_SECRET)return {status:"not_configured"};
 const current=await env.DB.prepare("SELECT payload,updated FROM toss_snapshot WHERE id=1").first();
 if(current&&Date.now()-current.updated<300000)return {status:"ok",...JSON.parse(current.payload)};
 let token;
 const cached=await env.DB.prepare("SELECT token,expires FROM toss_auth WHERE id=1").first();
 if(cached&&cached.expires>Date.now()+120000)token=cached.token;
 else{
  const d=await tossRequest("/oauth2/token",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({grant_type:"client_credentials",client_id:env.TOSS_CLIENT_ID,client_secret:env.TOSS_CLIENT_SECRET})});
  if(typeof d.access_token!=="string"||!Number.isFinite(d.expires_in)||d.expires_in<=0)throw Error("shape");
  token=d.access_token;
  await env.DB.prepare("INSERT INTO toss_auth VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET token=excluded.token,expires=excluded.expires").bind(token,Date.now()+d.expires_in*1000).run();
 }
 const headers={Authorization:"Bearer "+token};
 const accounts=(await tossRequest("/api/v1/accounts",{headers})).result;
 if(!Array.isArray(accounts)||accounts.length>20)throw Error("shape");
 const holdings=[];
 let index=0;
 for(const account of accounts){
  if(!Number.isSafeInteger(account.accountSeq))throw Error("shape");
  if(index)await new Promise(r=>setTimeout(r,250));
  const result=(await tossRequest("/api/v1/holdings",{headers:{...headers,"X-Tossinvest-Account":String(account.accountSeq)}})).result;
  if(!Array.isArray(result?.items))throw Error("shape");
  index++;
  for(const item of result.items){
   if(!symbol(item.symbol)||!["USD","KRW"].includes(item.currency))throw Error("shape");
   holdings.push({account:index,symbol:item.symbol,name:String(item.name||item.symbol).slice(0,100),currency:item.currency,qty:tossNumber(item.quantity),cost:tossNumber(item.averagePurchasePrice),price:tossNumber(item.lastPrice),value:tossNumber(item.marketValue?.amount),profit:tossNumber(item.profitLoss?.amount),rate:tossNumber(item.profitLoss?.rate)});
  }
 }
 const payload={holdings,updated:new Date().toISOString()};
 await env.DB.prepare("INSERT INTO toss_snapshot VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload,updated=excluded.updated").bind(JSON.stringify(payload),Date.now()).run();
 return {status:"ok",...payload};
}
async function tossSnapshot(env){
 try{return await refreshToss(env);}catch(e){
 const code=/^TOSS_HTTP_\d{3}$/.test(e.message)?e.message:"TOSS_UNAVAILABLE";
 if(code==="TOSS_HTTP_401")await env.DB.prepare("DELETE FROM toss_auth WHERE id=1").run();
 const previous=await env.DB.prepare("SELECT payload FROM toss_snapshot WHERE id=1").first();
 return {status:code,...(previous?JSON.parse(previous.payload):{})};
 }
}

const apiHeaders={"Access-Control-Allow-Origin":TRACKER_ORIGIN,"Access-Control-Allow-Methods":"GET, PUT, OPTIONS","Access-Control-Allow-Headers":"Authorization, Content-Type","Vary":"Origin","Cache-Control":"no-store","X-Tracker-API":"portfolio-v2","X-Content-Type-Options":"nosniff","Content-Type":"application/json"};
function apiResponse(data,status=200){return new Response(JSON.stringify(data),{status,headers:apiHeaders});}
async function syncApi(req,env){
 const u=new URL(req.url);
 if(!["/api/dividends","/api/portfolio","/api/toss"].includes(u.pathname))return new Response("Not found",{status:404});
 if(req.headers.get("Origin")!==TRACKER_ORIGIN)return apiResponse({},403);
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers:apiHeaders});
 if(req.method!=="GET"&&!(u.pathname==="/api/portfolio"&&req.method==="PUT"))return apiResponse({},405);
 const candidate=(req.headers.get("Authorization")||"").match(/^Bearer ([a-f0-9]{64})$/)?.[1];
 if(!candidate)return apiResponse({},401);
 if(!equalToken(candidate,await syncToken(env)))return apiResponse({},401);
 if(!env.DB)return apiResponse({},503);
 if(u.pathname==="/api/toss")return apiResponse(await tossSnapshot(env));
 if(u.pathname==="/api/portfolio"){
  const current=await env.DB.prepare("SELECT revision,payload FROM portfolio WHERE id=1").first();
  if(req.method==="GET")return apiResponse(current?{revision:current.revision,state:JSON.parse(current.payload)}:{revision:0,state:null});
  let body;try{const raw=await req.text();if(encoder.encode(raw).length>500000)return apiResponse({},413);body=JSON.parse(raw);if(!Number.isSafeInteger(body.revision)||body.revision<0)throw Error();body.state=validate(body.state);}catch{return apiResponse({},400);}
  const payload=JSON.stringify(body.state);
  if(body.revision!==(current?.revision??0))return apiResponse({},409);
  if(!current){
   const r=await env.DB.prepare("INSERT OR IGNORE INTO portfolio(id,revision,payload) VALUES(1,1,?)").bind(payload).run();
   return r.meta.changes?apiResponse({revision:1}):apiResponse({},409);
  }
  const r=await env.DB.prepare("UPDATE portfolio SET revision=revision+1,payload=? WHERE id=1 AND revision=?").bind(payload,body.revision).run();
  return r.meta.changes?apiResponse({revision:body.revision+1}):apiResponse({},409);
 }
 const r=await env.DB.prepare("SELECT date,symbol,currency,amount,gross,tax,fee,source_id AS id FROM dividends ORDER BY date DESC").all();
 return apiResponse({records:r.results});
}
function details(d){const v=[d.gross,d.tax,d.fee];if(v.every(x=>typeof x==="number"&&Number.isFinite(x)&&x>=0)&&Math.abs(d.gross-d.tax-d.fee-d.amount)<0.000001)return v;return [null,null,null];}
async function ingest(env,records){for(const d of records){const [g,t,f]=details(d);const k=[d.date,d.symbol,d.currency,d.amount].join(":");await env.DB.prepare("INSERT INTO dividends(receipt_key,date,symbol,currency,amount,gross,tax,fee,source_id) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(receipt_key) DO UPDATE SET gross=COALESCE(excluded.gross,dividends.gross),tax=COALESCE(excluded.tax,dividends.tax),fee=COALESCE(excluded.fee,dividends.fee)").bind(k,d.date,d.symbol,d.currency,d.amount,g,t,f,d.id).run();}}

function extract(msgs,bot,owner){
 const src=new Map(msgs.map(m=>[m.id,m])),out=new Map();
 for(const m of msgs){
 if(m.author?.id!==bot)continue;
 const o=src.get(m.message_reference?.message_id);
 if(!o||o.author?.id!==owner||o.author?.bot||!o.attachments?.some(a=>a.content_type?.startsWith("image/")))continue;
 const match=m.content?.match(/^\[DIVIDEND-OCR(?: v\d+)?\] (\{[^\r\n]+\})/);if(!match)continue;
 let d;try{d=JSON.parse(match[1]);}catch{continue;}
 if(!d||!["VOO","QQQM","SPYI","DIVO","SCHD"].includes(d.symbol)||!["USD","KRW"].includes(d.currency)||typeof d.date!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(d.date)||!Number.isFinite(Date.parse(d.date))||new Date(d.date).toISOString().slice(0,10)!==d.date||typeof d.amount!=="number"||!Number.isFinite(d.amount)||d.amount<=0||d.amount>1e10)continue;
 const key=[d.date,d.symbol,d.currency,d.amount].join(":");const [gross,tax,fee]=details(d);if(!out.has(key)||out.get(key).gross===null&&gross!==null)out.set(key,{date:d.date,symbol:d.symbol,currency:d.currency,amount:d.amount,id:o.id,gross,tax,fee});
 }
 return [...out.values()];
}

async function syncArchive(env){
 if(!env.DB||!env.DISCORD_BOT_TOKEN||!env.DISCORD_CHANNEL_ID)return;
 const headers={Authorization:"Bot "+env.DISCORD_BOT_TOKEN,"User-Agent":"DiscordBot (dividend-tracker, 1.0)","Content-Type":"application/json"};
 async function call(path,body){
 const r=await fetch("https://discord.com/api/v10/"+path,{headers,method:body?"POST":"GET",...(body?{body:JSON.stringify(body)}:{})});
 if(!r.ok)throw Error("Discord HTTP "+r.status);return r.json();
 }
 const [identity,ch,recent]=await Promise.all([call("users/@me"),call("channels/"+env.DISCORD_CHANNEL_ID),call("channels/"+env.DISCORD_CHANNEL_ID+"/messages?limit=100")]);
 if(ch.type!==0||!ch.guild_id)return;
 const owner=(await call("guilds/"+ch.guild_id)).owner_id;
 if(!owner||owner===identity.id)return;
 const records=extract(recent,identity.id,owner);
 await ingest(env,records);
 const token=await syncToken(env),marker=await tokenHash(owner+":"+token);
 if(await env.DB.prepare("SELECT 1 FROM sync_pairing WHERE marker=?").bind(marker).first())return;
 // Send the private capability only to the verified owner, never to a server channel.
 const dm=await call("users/@me/channels",{recipient_id:owner});
 await call("channels/"+dm.id+"/messages",{content:"배당 트래커 최초 연결 (개인 전용 링크, 공유 금지)\n"+TRACKER_URL+"#sync="+token+"\n기존 GitHub Pages에서 열면 이후 배당금이 자동 반영됩니다.",allowed_mentions:{parse:[]},flags:4});
 await env.DB.prepare("INSERT OR IGNORE INTO sync_pairing(marker) VALUES(?)").bind(marker).run();
}

// Authenticated private API and scheduled OCR archive.
export default {
  async fetch(request,env) { try{return await syncApi(request,env);}catch{console.error("Sync API failed");return apiResponse({},503);} },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(tick(new Date(event.scheduledTime), env));
    ctx.waitUntil(syncArchive(env).catch(()=>console.error("Private dividend sync failed")));
  }
};
async function dispatch(env, workflow) {
  if (!env.GITHUB_TOKEN) throw new Error("GITHUB_TOKEN missing");
  const res = await fetch("https://api.github.com/repos/" + env.GITHUB_REPO + "/actions/workflows/" + workflow + "/dispatches", {
    method:"POST", headers:{Authorization:"Bearer "+env.GITHUB_TOKEN, Accept:"application/vnd.github+json", "Content-Type":"application/json","User-Agent":"dividend-scheduler","X-GitHub-Api-Version":"2022-11-28"},
    body:JSON.stringify({ref:"main"})
  });
  if (!res.ok) throw new Error("GitHub dispatch HTTP "+res.status);
}
async function tick(now, env) {
  const d=now.getUTCDay(), h=now.getUTCHours(), m=now.getUTCMinutes();
  if(d>=1 && d<=5 && ((h>=13 && h<=21 && (m===17 || m===47)) || (h===23 && m===17))) {
    try { await dispatch(env,"market.yml"); } catch(e) { console.error("Market:",e.message); }
  }
  // Daily public dividend calendar notification. No portfolio data or order access.
  if(h===0 && m===10) {
    try { await notifyCalendar(now,env); } catch(e) { console.error("Calendar:",e.message); }
  }
  // OCR is opt-in; no images or financial details in workflow dispatch.
  if(!env.DISCORD_BOT_TOKEN || !env.DISCORD_CHANNEL_ID) { console.error("OCR scheduler credentials missing"); return; }
  if(env.DISCORD_SYNC_ENABLED === "false") { console.log("OCR explicitly disabled"); return; }
  try {
    const url="https://discord.com/api/v10/channels/"+encodeURIComponent(env.DISCORD_CHANNEL_ID)+"/messages";
    const headers={Authorization:"Bot "+env.DISCORD_BOT_TOKEN,"User-Agent":"DiscordBot (https://github.com/tkswnd9501/dividend-tracker, 1.0)","Content-Type":"application/json"};
    const r=await fetch(url+"?limit=100",{headers});
    if(!r.ok) throw new Error("Discord HTTP "+r.status);
    const msgs=await r.json();
    const ch=await fetch(url.replace(/\/messages$/,""),{headers});if(!ch.ok)throw new Error("Channel verification HTTP "+ch.status);
    const info=await ch.json();if(info.type!==0||!info.guild_id)return;
    const g=await fetch("https://discord.com/api/v10/guilds/"+encodeURIComponent(info.guild_id),{headers});if(!g.ok)throw new Error("Guild verification HTTP "+g.status);
    const owner=(await g.json()).owner_id;if(!/^\d{17,20}$/.test(owner||""))return;
    const identity=await fetch("https://discord.com/api/v10/users/@me",{headers});if(!identity.ok)throw Error("Bot identity HTTP "+identity.status);
    const bot=(await identity.json()).id;
    const pending=msgs.filter(x=>!x.author?.bot&&x.author?.id===owner&&x.attachments?.some(a=>["image/png","image/jpeg","image/webp"].includes((a.content_type||"").split(";")[0]))&&!(x.reactions||[]).some(y=>y.me&&["🆕"].includes(y.emoji?.name))&&!msgs.some(y=>y.author?.id===bot&&y.message_reference?.message_id===x.id&&(y.content?.startsWith("[DIVIDEND-OCR v4]"))));
    console.log("OCR pending images:",pending.length);
    if(pending.length) {
      // Avoid dispatching repeatedly while an OCR job is queued or running.
      const headersGH={Authorization:"Bearer "+env.GITHUB_TOKEN,Accept:"application/vnd.github+json","User-Agent":"dividend-scheduler","X-GitHub-Api-Version":"2022-11-28"};
      const runs=await fetch("https://api.github.com/repos/"+env.GITHUB_REPO+"/actions/workflows/discord-ocr.yml/runs?branch=main&per_page=5",{headers:headersGH});
      if(!runs.ok) { console.error("OCR status HTTP "+runs.status+"; using workflow concurrency guard"); await dispatch(env,"discord-ocr.yml"); return; }
      const active=(await runs.json()).workflow_runs.some(x=>x.status!=="completed" && Date.now()-Date.parse(x.created_at)<15*60000);
      if(!active){await dispatch(env,"discord-ocr.yml");console.log("OCR dispatch accepted");}else console.log("OCR already active");
    }
  } catch(e) { console.error("Discord:",e.message); }
}

async function notifyCalendar(now,env){
 if(!env.DISCORD_BOT_TOKEN || !env.DISCORD_CHANNEL_ID) throw new Error("Discord configuration missing");
 const r=await fetch("https://raw.githubusercontent.com/"+env.GITHUB_REPO+"/main/data/market.json",{headers:{"Cache-Control":"no-cache"}});
 if(!r.ok) throw new Error("Market data HTTP "+r.status);
 const data=await r.json();
 if(!data.updated || now.getTime()-Date.parse(data.updated)>36*3600000) return;
 const date=now.toISOString().slice(0,10);
 let overrides={};try{const c=await fetch("https://raw.githubusercontent.com/"+env.GITHUB_REPO+"/main/data/distribution_schedule.json",{headers:{"Cache-Control":"no-cache"}});if(c.ok)overrides=await c.json();}catch{}
 const lines=[];
 for(const [ticker,m] of Object.entries(data.tickers||{})){
   if(!/^[A-Z0-9.^=-]{1,20}$/.test(ticker) || !m.updated || now.getTime()-Date.parse(m.updated)>36*3600000) continue;
   const s=overrides[ticker];const use=s?.official&&(!m.next_ex||m.next_ex<=s.ex||m.next_ex<date);const ex=use?s.ex:m.next_ex,pay=use?s.pay:m.next_pay;
   if(ex===date || m.last_ex===date) lines.push("📌 "+ticker+" 배당락일"+(m.last_amount!=null?" (최근 주당 배당 "+m.last_amount+" "+m.currency+")":""));
   if(pay===date) lines.push("💰 "+ticker+" 배당 지급 예정일 (실제 입금 여부 별도 확인)");
 }
 if(!lines.length) return;
 const url="https://discord.com/api/v10/channels/"+encodeURIComponent(env.DISCORD_CHANNEL_ID)+"/messages";
 const headers={Authorization:"Bot "+env.DISCORD_BOT_TOKEN,"User-Agent":"DiscordBot (https://github.com/tkswnd9501/dividend-tracker, 1.0)","Content-Type":"application/json"};
 const marker="[배당 일정 "+date+"]";
 const hist=await fetch(url+"?limit=100",{headers});
 if(!hist.ok) throw new Error("Discord history HTTP "+hist.status);
 if((await hist.json()).some(x=>x.author?.bot&&x.content?.startsWith(marker))) return;
 const post=await fetch(url,{method:"POST",headers,body:JSON.stringify({content:(marker+"\n"+lines.join("\n")).slice(0,1900),allowed_mentions:{parse:[]},nonce:"calendar-"+date,enforce_nonce:true})});
 if(!post.ok) throw new Error("Discord send HTTP "+post.status);
}
