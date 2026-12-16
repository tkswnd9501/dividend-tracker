// 1분마다 디스코드 채널을 확인해서, 아직 처리 안 된 내 메시지가 있으면
// GitHub Actions 의 "디스코드 배당 기록" 작업을 바로 실행시킵니다.
// (GitHub 예약 실행은 1시간 가까이 늦어질 수 있어서 이 워커가 방아쇠 역할을 함)
const DONE = ['✅', '♻️', '❌'];
const SEEN = '👀';

export default {
  async scheduled(_event, env, ctx) { ctx.waitUntil(check(env)); },
  // 브라우저로 워커 주소를 열면 점검 결과(개수만)를 보여줌
  async fetch(_req, env) {
    const r = await check(env, true);
    return new Response(JSON.stringify(r, null, 1), { headers: { 'content-type': 'application/json; charset=utf-8' } });
  },
};

let guildOwner = null;
async function check(env, diag = false) {
  const out = {};
  const dh = { Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`, 'User-Agent': 'DiscordBot (dividend-tracker, 2.0)' };
  const ch = `https://discord.com/api/v10/channels/${env.DISCORD_CHANNEL_ID}/messages`;
  if (!guildOwner) {
    const c = await fetch(`https://discord.com/api/v10/channels/${env.DISCORD_CHANNEL_ID}`, { headers: dh });
    out.channel = c.status;
    if (c.ok) {
      const gid = (await c.json()).guild_id;
      if (gid) { const g = await fetch(`https://discord.com/api/v10/guilds/${gid}`, { headers: dh }); if (g.ok) guildOwner = (await g.json()).owner_id; }
    }
  }
  const owners = new Set([env.DISCORD_OWNER_ID, guildOwner].filter(Boolean));
  out.ownerIdMatchesServerOwner = guildOwner ? guildOwner === env.DISCORD_OWNER_ID : null;
  const r = await fetch(`${ch}?limit=20`, { headers: dh });
  out.discordRead = r.status;
  if (!r.ok) { console.log('discord read failed', r.status); return out; }
  const cutoff = Date.now() - 2 * 864e5;
  const msgs = await r.json();
  out.messages = msgs.length;
  out.mine = msgs.filter((m) => (owners.has(m.author?.id) && !m.author?.bot) || m.webhook_id).length;
  const pending = msgs.filter((m) =>
    ((owners.has(m.author?.id) && !m.author?.bot) || m.webhook_id) &&
    new Date(m.timestamp).getTime() > cutoff &&
    ((m.attachments || []).length || (m.content || '').trim()) &&
    !(m.reactions || []).some((x) => x.me && DONE.includes(x.emoji?.name)));
  out.pending = pending.length;
  if (!pending.length) return out;

  // 받았다는 표시 👀
  for (const m of pending) {
    if (!(m.reactions || []).some((x) => x.me && x.emoji?.name === SEEN)) {
      await fetch(`${ch}/${m.id}/reactions/${encodeURIComponent(SEEN)}/@me`, { method: 'PUT', headers: dh });
    }
  }

  const gh = { Authorization: `Bearer ${env.GH_DISPATCH_TOKEN}`, Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'dividend-tracker-worker' };
  const wf = `https://api.github.com/repos/${env.GITHUB_REPO}/actions/workflows/discord.yml`;
  // 이미 돌고 있거나 3분 안에 실행했으면 기다림 (같은 메시지로 계속 실행하지 않도록)
  const last = await fetch(`${wf}/runs?per_page=1`, { headers: gh });
  if (last.ok) {
    const run = (await last.json()).workflow_runs?.[0];
    if (run && (run.status !== 'completed' || Date.now() - new Date(run.created_at).getTime() < 3 * 60e3)) { out.waiting = run.status; return out; }
  } else out.githubRead = last.status;
  if (diag) { out.note = 'pending 메시지가 있어 1분 안에 자동 실행됩니다'; return out; }
  const d = await fetch(`${wf}/dispatches`, { method: 'POST', headers: gh, body: JSON.stringify({ ref: 'main' }) });
  out.dispatch = d.status;
  console.log('dispatch', d.status, 'pending', pending.length);
  return out;
}
