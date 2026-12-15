# Scheduler
Cloudflare Workers Free. Root: cloudflare. Deploy: npx wrangler deploy.
Public HTTP is disabled. Cron dispatches market and Discord OCR workflows and sends dividend calendar notifications. No login or private database access. Existing database is retained but detached. Keep credentials in runtime secrets only.
