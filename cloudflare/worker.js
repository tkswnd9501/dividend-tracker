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
  // Owner-only attachment acknowledgement; no image download, OCR or public data writes.
  if(!env.DISCORD_BOT_TOKEN || !env.DISCORD_CHANNEL_ID || !env.DISCORD_OWNER_ID) return;
  try {
    const url="https://discord.com/api/v10/channels/"+encodeURIComponent(env.DISCORD_CHANNEL_ID)+"/messages";
    const headers={Authorization:"Bot "+env.DISCORD_BOT_TOKEN,"User-Agent":"DiscordBot (https://github.com/tkswnd9501/dividend-tracker, 1.0)","Content-Type":"application/json"};
    const r=await fetch(url+"?limit=20",{headers});
    if(!r.ok) throw new Error("Discord HTTP "+r.status);
    const msgs=await r.json();
    const pending=msgs.filter(x=>!x.author?.bot&&x.author?.id===env.DISCORD_OWNER_ID&&x.attachments?.some(a=>a.content_type?.startsWith("image/"))&&!(x.reactions||[]).some(y=>y.me&&y.emoji?.name==="📷"));
    for(const x of pending.slice(0,3)){
      const post=await fetch(url,{method:"POST",headers,body:JSON.stringify({content:"📷 이미지 접수 확인. 현재 OCR 및 실제 배당 기록 동기화는 미연결 상태입니다. 자산에 반영되지 않았습니다.",message_reference:{message_id:x.id,fail_if_not_exists:false},allowed_mentions:{parse:[],replied_user:false},nonce:x.id,enforce_nonce:true})});
      if(!post.ok)throw new Error("Discord reply HTTP "+post.status);
      const ack=await fetch(url+"/"+encodeURIComponent(x.id)+"/reactions/"+encodeURIComponent("📷")+"/@me",{method:"PUT",headers});
      if(!ack.ok)throw new Error("Discord reaction HTTP "+ack.status);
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
