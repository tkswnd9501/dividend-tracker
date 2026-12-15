// Scheduler only. No public HTTP endpoint or portfolio storage.
export default {
  async fetch() { return new Response("Not found", {status:404}); },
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
