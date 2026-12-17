Serenity Shield | Cloudflare ChatGuard pilot
This is a single-room development build. It has no automatic meeting start, no permanent chat storage and no moderation actions. Run node test.mjs for mock tests.
Deploy from this directory using a current Wrangler 4 CLI with npx wrangler deploy. The Worker returns 503 until configured. The SQLite-backed Durable Object binding is ROOMS. No database records are written.
Use npx wrangler secret put NAME for each variable. Never commit credentials.
ZOOM_CLIENT_ID and ZOOM_CLIENT_SECRET must match the Zoom development app.
ZOOM_SECRET_TOKEN is the development webhook signing secret.
HOST_KEY is a new random server-only shared key (32 random bytes or more, hex encoded). Store the same value as a Vercel secret.
MEETING_UUID must be the exact test meeting instance UUID, not the numeric meeting ID. Update for each new meeting.
Set CHATGUARD_STATUS_URL in Vercel to the deployed HTTPS Worker URL plus /status. Set CHATGUARD_HOST_IDS to the authorized Zoom user ID. Redeploy Vercel. Verify the Zoom app context mid matches the meeting UUID and uid matches the allowed host before testing.
Zoom sends signed RTMS start and stop events to https://serenity-shield.vercel.app/api/zoom. Vercel validates and forwards them to the Worker /zoom. Subscribe only to meeting RTMS start/stop for this pilot. Verify public chat entitlement, costs and consent before manually starting RTMS in an isolated test meeting.
Open Check public chat feed in Serenity Shield. Verify three identical Everyone messages from one tester in two seconds yield one alert. Stop RTMS in Zoom and verify the counts clear. Disconnecting the dashboard does not stop RTMS.
Memory-only state can be lost on eviction, deployment or restart. A gap may require a fresh stream. Test on Cloudflare and Zoom before relying on monitoring. No paid plan is required by this configuration file, but platform limits and Zoom credits apply.
