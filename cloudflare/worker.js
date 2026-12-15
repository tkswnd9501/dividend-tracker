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
  // Enable only after a private-data sync workflow is implemented.
  if(env.DISCORD_SYNC_ENABLED !== "true") return;
  if(!env.DISCORD_BOT_TOKEN || !env.DISCORD_CHANNEL_ID || !env.DISCORD_OWNER_ID) return;
  try {
    const r=await fetch("https://discord.com/api/v10/channels/"+encodeURIComponent(env.DISCORD_CHANNEL_ID)+"/messages?limit=20",{headers:{Authorization:"Bot "+env.DISCORD_BOT_TOKEN,"User-Agent":"DiscordBot (https://github.com/tkswnd9501/dividend-tracker, 1.0)"}});
    if(!r.ok) throw new Error("Discord HTTP "+r.status);
    const msgs=await r.json();
    if(msgs.some(x=>!x.author?.bot && x.author?.id===env.DISCORD_OWNER_ID && !(x.reactions||[]).some(y=>y.me))) await dispatch(env,"discord-sync.yml");
  } catch(e) { console.error("Discord:",e.message); }
}
