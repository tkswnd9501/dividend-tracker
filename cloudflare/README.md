# Scheduler
Cloudflare Workers Free. Root directory: cloudflare. Build command: empty. Deploy command: npx wrangler deploy.
Cron runs once per minute, with public HTTP disabled. Market workflow is dispatched in UTC slots; GitHub's own schedule remains a fallback.
Set GITHUB_TOKEN as a Cloudflare secret with Actions write permission restricted to this repository. Never commit tokens.
Discord polling is intentionally disabled until private transaction synchronization exists. Do not enable DISCORD_SYNC_ENABLED yet. Future secrets: DISCORD_BOT_TOKEN, DISCORD_CHANNEL_ID, DISCORD_OWNER_ID.
