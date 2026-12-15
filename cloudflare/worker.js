

const HOST="dividend-tracker.tkswnd9501-c23.workers.dev";
const safeHeaders={"Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer","X-Frame-Options":"DENY","Content-Security-Policy":"default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"};
const hash=async s=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s))),x=>x.toString(16).padStart(2,"0")).join("");
const random=()=>Array.from(crypto.getRandomValues(new Uint8Array(32)),x=>x.toString(16).padStart(2,"0")).join("");
const nowSeconds=()=>Math.floor(Date.now()/1000);
function response(body,status=200,headers={}){return new Response(body,{status,headers:{...safeHeaders,...headers}});}
function json(data,status=200){return response(JSON.stringify(data),status,{"Content-Type":"application/json"});}
async function ensureDB(env){if(!env.DB)throw Error("Database binding missing");await env.DB.batch([
 env.DB.prepare("CREATE TABLE IF NOT EXISTS dividends (receipt_key TEXT PRIMARY KEY,date TEXT NOT NULL,symbol TEXT NOT NULL,currency TEXT NOT NULL,amount REAL NOT NULL,gross REAL,tax REAL,fee REAL,source_id TEXT NOT NULL)"),
 env.DB.prepare("CREATE TABLE IF NOT EXISTS login_links (token_hash TEXT PRIMARY KEY,expires INTEGER NOT NULL)"),
 env.DB.prepare("CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY,expires INTEGER NOT NULL)"),
 env.DB.prepare("CREATE TABLE IF NOT EXISTS login_messages (message_id TEXT PRIMARY KEY)")
]);}
function details(d){const v=[d.gross,d.tax,d.fee];if(v.every(x=>typeof x==="number"&&Number.isFinite(x)&&x>=0)&&Math.abs(d.gross-d.tax-d.fee-d.amount)<0.000001)return v;return [null,null,null];}
async function ingest(env,records){for(const d of records){const [g,t,f]=details(d);const k=[d.date,d.symbol,d.currency,d.amount].join(":");await env.DB.prepare("INSERT INTO dividends(receipt_key,date,symbol,currency,amount,gross,tax,fee,source_id) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(receipt_key) DO UPDATE SET gross=COALESCE(excluded.gross,dividends.gross),tax=COALESCE(excluded.tax,dividends.tax),fee=COALESCE(excluded.fee,dividends.fee)").bind(k,d.date,d.symbol,d.currency,d.amount,g,t,f,d.id).run();}}
async function discordArchive(env){
 if(!env.DISCORD_BOT_TOKEN||!env.DISCORD_CHANNEL_ID){console.error("Discord runtime configuration missing");return;}
 const headers={Authorization:"Bot "+env.DISCORD_BOT_TOKEN,"User-Agent":"DiscordBot (dividend-tracker, 1.0)","Content-Type":"application/json"};
 async function call(path,body){const r=await fetch("https://discord.com/api/v10/"+path,{headers,method:body?"POST":"GET",...(body?{body:JSON.stringify(body)}:{})});if(!r.ok)throw Error("Discord HTTP "+r.status);return r.json();}
 const [identity,ch,recent]=await Promise.all([call("users/@me"),call("channels/"+env.DISCORD_CHANNEL_ID),call("channels/"+env.DISCORD_CHANNEL_ID+"/messages?limit=100")]);
 const bot=identity.id;
 if(ch.type!==0||!ch.guild_id)throw Error("Channel verification failed");
 const owner=(await call("guilds/"+ch.guild_id)).owner_id;
 if(!owner||owner===bot)throw Error("Owner verification failed");
 const messages=[...recent];
 // Login delivery must not depend on dividend ingestion succeeding.
 for(const m of recent){
  if(m.author?.id!==owner||m.author?.bot||m.content?.trim()!=="!login"||Date.now()-Date.parse(m.timestamp)>600000)continue;
  const claimed=await env.DB.prepare("INSERT OR IGNORE INTO login_messages(message_id) VALUES(?)").bind(m.id).run();
  if(!claimed.meta.changes)continue;
  const token=random();
  await env.DB.prepare("INSERT INTO login_links VALUES(?,?)").bind(await hash(token),nowSeconds()+600).run();
  try{const dm=await call("users/@me/channels",{recipient_id:owner});await call("channels/"+dm.id+"/messages",{content:"배당 트래커 로그인 (10분, 1회용): https://"+HOST+"/login#"+token,allowed_mentions:{parse:[]},flags:4});console.log("Login DM delivered");}
  catch(e){await env.DB.prepare("DELETE FROM login_links WHERE token_hash=?").bind(await hash(token)).run();await env.DB.prepare("DELETE FROM login_messages WHERE message_id=?").bind(m.id).run();console.error("Login DM delivery failed:",/^Discord HTTP \d{3}$/.test(e.message)?e.message:"internal error");try{await call("channels/"+env.DISCORD_CHANNEL_ID+"/messages",{content:"로그인 링크를 DM으로 전달하지 못했습니다. 서버의 개인정보 설정에서 다이렉트 메시지를 허용해 주세요. 보안을 위해 채널에는 로그인 링크를 게시하지 않습니다.",message_reference:{message_id:m.id},allowed_mentions:{parse:[],replied_user:false},nonce:m.id+"-dm",enforce_nonce:true});}catch{}break;}
 }
 // Fetch older archive pages only after current login commands have been answered.
 let batch=recent;
 for(let i=1;i<5&&batch.length===100;i++){batch=await call("channels/"+env.DISCORD_CHANNEL_ID+"/messages?limit=100&before="+batch.at(-1).id);messages.push(...batch);}
 await ingest(env,extract(messages,bot,owner));
 await env.DB.batch([env.DB.prepare("DELETE FROM login_links WHERE expires<?").bind(nowSeconds()),env.DB.prepare("DELETE FROM sessions WHERE expires<?").bind(nowSeconds())]);
}
async function authorized(req,env){const token=(req.headers.get("Cookie")||"").match(/(?:^|;\s*)dt_session=([a-f0-9]{64})(?:;|$)/)?.[1];return !!(token&&await env.DB.prepare("SELECT 1 FROM sessions WHERE token_hash=? AND expires>?").bind(await hash(token),nowSeconds()).first());}
const loginPage='<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>배당 트래커 로그인</title><h1>배당 트래커</h1><p>Discord 비공개 채널에서 !login 을 보내고 Bot이 개인 메시지로 보낸 로그인 링크를 여세요.</p><p id="loginStatus"></p><script src="/login.js" defer></script></html>';
const loginJS='(async()=>{const token=location.hash.slice(1);if(!/^[a-f0-9]{64}$/.test(token))return;history.replaceState(null,"","/login");try{const r=await fetch("/api/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({token})});if(!r.ok)throw Error();location.replace("/");}catch{document.getElementById("loginStatus").textContent="로그인 링크가 만료되었거나 사용되었습니다. Discord에서 !login 을 다시 보내세요.";}})();';
async function privateSite(req,env){
 const u=new URL(req.url);if(u.hostname!==HOST)return response("Not found",404);
 if(u.pathname==="/login"&&req.method==="GET")return response(loginPage,200,{"Content-Type":"text/html; charset=utf-8"});
 if(u.pathname==="/login.js"&&req.method==="GET")return response(loginJS,200,{"Content-Type":"application/javascript"});
 if(!env.DB)return response("Database setup pending",503);
 if(u.pathname==="/api/login"&&req.method==="POST"){
  if(req.headers.get("Origin")!==u.origin)return json({},403);
  let d;try{d=await req.json();}catch{return json({},400);}
  if(typeof d?.token!=="string"||!/^[a-f0-9]{64}$/.test(d.token))return json({},400);
  const consumed=await env.DB.prepare("DELETE FROM login_links WHERE token_hash=? AND expires>?").bind(await hash(d.token),nowSeconds()).run();
  if(!consumed.meta.changes)return json({},401);
  const token=random();await env.DB.prepare("INSERT INTO sessions VALUES(?,?)").bind(await hash(token),nowSeconds()+2592000).run();
  return response("{}",200,{"Content-Type":"application/json","Set-Cookie":"dt_session="+token+"; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=2592000"});
 }
 if(!await authorized(req,env))return u.pathname.startsWith("/api/")?json({},401):response("",302,{"Location":"/login"});
 if(req.method!=="GET")return json({},405);
 if(u.pathname==="/api/dividends"){const r=await env.DB.prepare("SELECT date,symbol,currency,amount,gross,tax,fee,source_id AS id FROM dividends ORDER BY date DESC").all();return json({records:r.results});}
 const path=u.pathname==="/"?"/index.html":u.pathname;
 if(!["/index.html","/app.js","/style.css","/data/market.json","/data/distribution_schedule.json","/data/tickers.json"].includes(path))return response("Not found",404);
 const upstream=await fetch("https://tkswnd9501.github.io/dividend-tracker"+path,{redirect:"error"});
 if(!upstream.ok)return response("Asset unavailable",502);
 return response(upstream.body,200,{"Content-Type":upstream.headers.get("Content-Type")||"application/octet-stream"});
}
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
// Scheduler only. No public HTTP endpoint or portfolio storage.
export default {
  async fetch(request,env) { try{return await privateSite(request,env);}catch{console.error("Private site request failed");return response("Service temporarily unavailable",503);} },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(tick(new Date(event.scheduledTime), env));
    ctx.waitUntil((async()=>{try{await ensureDB(env);await discordArchive(env);}catch(e){console.error("Private archive sync failed:",/^Discord HTTP \d{3}$/.test(e.message)?e.message:"internal error");}})());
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
  if(env.DISCORD_SYNC_ENABLED !== "true" || !env.DISCORD_BOT_TOKEN || !env.DISCORD_CHANNEL_ID  ) return;
  try {
    const url="https://discord.com/api/v10/channels/"+encodeURIComponent(env.DISCORD_CHANNEL_ID)+"/messages";
    const headers={Authorization:"Bot "+env.DISCORD_BOT_TOKEN,"User-Agent":"DiscordBot (https://github.com/tkswnd9501/dividend-tracker, 1.0)","Content-Type":"application/json"};
    const r=await fetch(url+"?limit=20",{headers});
    if(!r.ok) throw new Error("Discord HTTP "+r.status);
    const msgs=await r.json();
    const ch=await fetch(url.replace(/\/messages$/,""),{headers});if(!ch.ok)throw new Error("Channel verification HTTP "+ch.status);
    const info=await ch.json();if(info.type!==0||!info.guild_id)return;
    const g=await fetch("https://discord.com/api/v10/guilds/"+encodeURIComponent(info.guild_id),{headers});if(!g.ok)throw new Error("Guild verification HTTP "+g.status);
    const owner=(await g.json()).owner_id;if(!/^\d{17,20}$/.test(owner||""))return;
    const pending=msgs.filter(x=>!x.author?.bot&&x.author?.id===owner&&x.attachments?.some(a=>a.content_type?.startsWith("image/"))&&!(x.reactions||[]).some(y=>y.me&&["🆕"].includes(y.emoji?.name))&&!msgs.some(y=>y.author?.bot&&y.message_reference?.message_id===x.id&&(y.content?.startsWith("[DIVIDEND-OCR v4]"))));
    if(pending.length) {
      // Avoid dispatching repeatedly while an OCR job is queued or running.
      const headersGH={Authorization:"Bearer "+env.GITHUB_TOKEN,Accept:"application/vnd.github+json","User-Agent":"dividend-scheduler","X-GitHub-Api-Version":"2022-11-28"};
      const runs=await fetch("https://api.github.com/repos/"+env.GITHUB_REPO+"/actions/workflows/discord-ocr.yml/runs?branch=main&per_page=5",{headers:headersGH});
      if(!runs.ok)throw new Error("OCR status HTTP "+runs.status);
      const active=(await runs.json()).workflow_runs.some(x=>x.status!=="completed");
      if(!active)await dispatch(env,"discord-ocr.yml");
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
