
const origin="https://tkswnd9501.github.io";
function reply(data,status=200){return new Response(JSON.stringify(data),{status,headers:{"Access-Control-Allow-Origin":origin,"Access-Control-Allow-Headers":"Authorization","Access-Control-Allow-Methods":"GET, OPTIONS","Cache-Control":"no-store","Content-Type":"application/json","Vary":"Origin"}});}
async function receipts(req,env){
 if(new URL(req.url).pathname!=="/api/dividends")return reply({},404);
 if(req.headers.get("Origin")!==origin)return reply({},403);
 if(req.method==="OPTIONS")return reply(null);
 if(req.method!=="GET")return reply({},405);
 if(!env.DIVIDEND_SYNC_KEY||env.DIVIDEND_SYNC_KEY.length<32)return reply({},503);
 const enc=new TextEncoder(),digest=async x=>new Uint8Array(await crypto.subtle.digest("SHA-256",enc.encode(x)));
 const x=await digest(req.headers.get("Authorization")||""),y=await digest("Bearer "+env.DIVIDEND_SYNC_KEY);let diff=0;for(let i=0;i<x.length;i++)diff|=x[i]^y[i];if(diff)return reply({},401);
 try{
 const headers={Authorization:"Bot "+env.DISCORD_BOT_TOKEN,"User-Agent":"DiscordBot (dividend-tracker, 1.0)"};
 async function get(path){const r=await fetch("https://discord.com/api/v10/"+path,{headers});if(!r.ok)throw Error();return r.json();}
 const bot=(await get("users/@me")).id;
 const ch=await get("channels/"+env.DISCORD_CHANNEL_ID);
 if(ch.type!==0||!ch.guild_id)throw Error();
 const owner=(await get("guilds/"+ch.guild_id)).owner_id;
 if(!owner||owner===bot)throw Error();
 const msgs=[];let before="";
 for(let i=0;i<5;i++){const batch=await get("channels/"+env.DISCORD_CHANNEL_ID+"/messages?limit=100"+(before?"&before="+before:""));msgs.push(...batch);if(batch.length<100)break;before=batch.at(-1).id;}
 return reply({records:extract(msgs,bot,owner)});
 }catch{return reply({},502);}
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
 const key=[d.date,d.symbol,d.currency,d.amount].join(":");if(!out.has(key))out.set(key,{date:d.date,symbol:d.symbol,currency:d.currency,amount:d.amount,id:o.id});
 }
 return [...out.values()];
}
// Scheduler only. No public HTTP endpoint or portfolio storage.
export default {
  async fetch(request,env) { return receipts(request,env); },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(tick(new Date(event.scheduledTime), env));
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
    const pending=msgs.filter(x=>!x.author?.bot&&x.author?.id===owner&&x.attachments?.some(a=>a.content_type?.startsWith("image/"))&&!(x.reactions||[]).some(y=>y.me&&["✅","🧾"].includes(y.emoji?.name))&&!msgs.some(y=>y.author?.bot&&y.message_reference?.message_id===x.id&&(y.content?.startsWith("[DIVIDEND-OCR v3]")||y.content?.startsWith("[DIVIDEND-OCR v2] {")||y.content?.startsWith("[DIVIDEND-OCR] {"))));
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
