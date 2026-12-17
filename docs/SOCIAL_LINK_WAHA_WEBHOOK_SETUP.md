# Social link import via WhatsApp (WAHA)

Guide for **WAHA server operators** and **CRM developers** to enable: user sends a social video URL on WhatsApp → CRM runs the existing **background link-import job** → user gets status replies on WhatsApp (queued, progress, success, failed).

Related code today (already in CRMpg):

| Piece | Location |
| --- | --- |
| WAHA client + server resolution | `app/lib/waha.ts`, `waha_servers`, `profiles.waha_server_id` |
| User sessions (`WORKING`) | `waha_user_sessions`, `app/lib/whatsapp/sessions.ts` |
| Send text/image | `app/api/waha/send/route.ts`, `app/lib/gap-lead-whatsapp.ts` |
| Paste-link background worker | `social_link_import_jobs`, `app/lib/social-content/link-import-jobs.ts` |
| Web UI paste import | `SocialPasteLinkBar`, `POST /api/social-scheduling/media/import-link` |

**Implemented:**

- `POST /api/webhooks/waha/social-link` — inbound WAHA `message` events
- Auto `PUT /api/sessions/{session}` when session status → `WORKING` (`persistWhatsAppSessionStatus`)
- WhatsApp → `enqueueLinkImportJob` + BM progress + TryPost **publish now** (dev account only)

---

## 1. Recommended architecture

```text
User phone (WhatsApp)
    │  text: https://facebook.com/share/r/...
    ▼
WAHA session (per dealer, session_name = MSISDN e.g. 6012…)
    │  webhook POST (event: message)
    ▼
CRMpg  /api/webhooks/waha/social-link
    │  resolve user_id from waha_user_sessions.session_name + session metadata
    │  detect URL → POST internal enqueue (same as paste-link API)
    ▼
social_link_import_jobs worker (existing cron + after())
    │  on status change
    ▼
WAHA  POST /api/sendText  →  user chat (same session)
```

**Why webhooks (not WebSocket) in production**

- CRMpg on Vercel/serverless has no long-lived WebSocket consumer.
- WAHA **webhooks** push to a public HTTPS URL; retries and HMAC are built in.
- Use **WebSocket** only for local debugging (`websocat` / a small sidecar worker).

References:

- [WAHA Events (webhooks + websockets)](https://waha.devlike.pro/docs/how-to/events/)
- [WAHA Sessions + `config.webhooks`](https://waha.devlike.pro/docs/how-to/sessions/)
- [Receive messages](https://waha.devlike.pro/docs/how-to/receive-messages/)

---

## 2. CRM public URLs

Set these for **production** (`https://www.emas-pg.com`):

| Purpose | URL |
| --- | --- |
| Inbound WAHA webhook | `https://www.emas-pg.com/api/webhooks/waha/social-link` |
| Health (optional) | `GET` same route → `{ ok: true }` |

**Middleware:** add this path to the auth skip list (same pattern as `/api/pg-sync/webhook` and cron routes) in `app/lib/supabase/middleware.ts` when the route exists.

**Secrets (CRM `.env` / Vercel):**

| Variable | Purpose |
| --- | --- |
| `WAHA_SOCIAL_LINK_WEBHOOK_SECRET` | Shared with WAHA `hmac.key` and/or `X-CRM-Waha-Webhook` header |
| `OPENAI_SECRET_KEY` (or `OPENAI_API_KEY`) | WhatsApp assistant replies (`link-import-whatsapp-agent.ts`) |
| `OPENAI_MODEL_WHATSAPP_AGENT` | Optional model override (default `gpt-4o-mini`) |
| `SOCIAL_LINK_WHATSAPP_AGENT` | Set `0` to disable AI and use template BM only |
| `CRON_SECRET` | Already used for `social-link-import` cron reclaim |

---

## 3. WAHA server — global hooks (all sessions)

Use on the **WAHA Docker/host** when every session should notify the same CRM endpoint (simplest for ops).

```bash
# .env on WAHA host (example)
WAHA_API_KEY=your-waha-api-key

WHATSAPP_HOOK_URL=https://www.emas-pg.com/api/webhooks/waha/social-link
WHATSAPP_HOOK_EVENTS=message.any
WHATSAPP_HOOK_HMAC_KEY=<same-as-WAHA_SOCIAL_LINK_WEBHOOK_SECRET>
WHATSAPP_HOOK_RETRIES_POLICY=linear
WHATSAPP_HOOK_RETRIES_DELAY_SECONDS=2
WHATSAPP_HOOK_RETRIES_ATTEMPTS=6
WHATSAPP_HOOK_CUSTOM_HEADERS=X-CRM-Waha-Webhook:<WAHA_SOCIAL_LINK_WEBHOOK_SECRET>
```

Notes:

- Use **`message.any`** (not `message` only) so **My notes / message-yourself** (`fromMe`) reaches CRM. CRM ignores `source: api` to avoid reply loops.
- Do not use `*` — too noisy for production.
- Global hooks **do not** show in `GET /api/sessions` `config.webhooks`; they still fire.
- CRM must accept the [event envelope](https://waha.devlike.pro/docs/how-to/events/#structure): `event`, `session`, `payload`, optional `metadata`.

Restart WAHA after changing env.

---

## 4. WAHA server — per-session webhooks (recommended for CRM auto-connect)

When a user’s session reaches `WORKING`, CRM should call WAHA (server-side, with user’s `waha_servers` config):

### 4.1 Create session with webhooks

```bash
curl -sS -X POST "$WAHA_BASE_URL/api/sessions" \
  -H "X-Api-Key: $WAHA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "60123456789",
    "start": true,
    "config": {
      "metadata": {
        "crmpg.user_id": "<uuid>",
        "crmpg.feature": "social-link-import"
      },
      "webhooks": [
        {
          "url": "https://www.emas-pg.com/api/webhooks/waha/social-link",
          "events": ["message.any"],
          "hmac": { "key": "'"$WAHA_SOCIAL_LINK_WEBHOOK_SECRET"'" },
          "customHeaders": [
            {
              "name": "X-CRM-Waha-Webhook",
              "value": "'"$WAHA_SOCIAL_LINK_WEBHOOK_SECRET"'"
            }
          ],
          "retries": {
            "policy": "linear",
            "delaySeconds": 2,
            "attempts": 10
          }
        }
      ]
    }
  }'
```

`metadata` lets the webhook handler map events even if `session_name` alone is ambiguous.

### 4.2 Update existing session (no recreate)

```bash
curl -sS -X PUT "$WAHA_BASE_URL/api/sessions/60123456789" \
  -H "X-Api-Key: $WAHA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "config": {
      "metadata": {
        "crmpg.user_id": "<uuid>",
        "crmpg.feature": "social-link-import"
      },
      "webhooks": [
        {
          "url": "https://www.emas-pg.com/api/webhooks/waha/social-link",
          "events": ["message.any"],
          "hmac": { "key": "'"$WAHA_SOCIAL_LINK_WEBHOOK_SECRET"'" }
        }
      ]
    }
  }'
```

**CRM auto-connect (implemented):**

1. When session status becomes `WORKING` (`session-status.ts`) → `ensureSocialLinkWahaWebhook`.
2. WhatsApp Integration page loads `GET /api/waha/social-link-webhook-status` → if **missing** or **misconfigured** (e.g. stale `trycloudflare.com` dev URL), auto-repair via same helper.
3. `ensureSocialLinkWahaWebhook` **merges** WAHA `config.webhooks`: drops other `/api/webhooks/waha/social-link` URLs, keeps unrelated hooks, sets production URL + `message.any`.

---

## 5. WebSocket (development / sidecar only)

WAHA exposes: `ws://HOST:PORT/ws` or `wss://…` with query params.

```bash
websocat -E "wss://YOUR_WAHA_HOST/ws?x-api-key=$WAHA_API_KEY&session=*&events=message"
```

Example listener (Node) — **do not run on Vercel**; run beside WAHA or on a small VM:

```javascript
const apiKey = process.env.WAHA_API_KEY
const wsUrl =
  `wss://YOUR_WAHA_HOST/ws?x-api-key=${apiKey}&session=*&events=message`
const socket = new WebSocket(wsUrl)
socket.onmessage = (ev) => {
  fetch('https://www.emas-pg.com/api/webhooks/waha/social-link', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-CRM-Waha-Webhook': process.env.WAHA_SOCIAL_LINK_WEBHOOK_SECRET,
    },
    body: ev.data,
  }).catch(console.error)
}
```

Production should use **HTTPS webhooks** directly from WAHA → CRM.

---

## 6. Inbound webhook handler (spec)

### 6.1 When to react

| Condition | Action |
| --- | --- |
| `event !== 'message'` | 200 OK, no-op |
| Message from self (`fromMe`) | Ignore (avoid loops on status replies) |
| No supported video URL in body | Optional short help text via `sendText` |
| Valid YouTube / IG / TikTok / Facebook URL | Enqueue job (one active job per user — existing unique index) |
| Session not `WORKING` | Reply “Connect WhatsApp in CRM first” |

URL detection: reuse `detectSocialLinkPlatform` / `normalizeSocialUrl` from `app/lib/social-content/link-platform-detect.ts` and `link-import.ts`.

### 6.2 User resolution order

1. `config.metadata['crmpg.user_id']` on WAHA session (if set).
2. Else `waha_user_sessions` where `session_name` = WAHA `session` field and `provider_type = 'waha'`.
3. Else `payload.from` normalized MSISDN → match `session_name`.

### 6.3 Outbound status messages (agent copy)

Use the same session + `chatId` from the inbound message for replies.

| Job status | Example WhatsApp text (BM/EN TBD) |
| --- | --- |
| `queued` | “⏳ Link received. Import started in background…” |
| `running` | Use `progress_label` from job (download, caption, upload R2) |
| `completed` | “✅ Done. Video + caption ready in Social Posts → Create post.” |
| `failed` | “❌ Import failed: {error_message}” |

Implementation: extend `link-import-jobs.ts` to call a `notifySocialLinkJobWhatsApp(jobId)` after each `progress` update when `job.meta.whatsapp_chat_id` is set.

Store on enqueue from webhook:

```json
{
  "whatsapp": {
    "chat_id": "60123456789@c.us",
    "session_name": "60123456789",
    "reply_locale": "ms"
  }
}
```

Send via existing stack:

```typescript
await wahaFetchWithConfig(cfg, '/api/sendText', {
  method: 'POST',
  body: JSON.stringify({
    session: sessionName,
    chatId,
    text: '…',
  }),
})
```

(Align field names with your WAHA version — CRM already uses `/api/sendText` in `gap-lead-whatsapp.ts`.)

---

## 7. Security checklist

- [ ] HTTPS only on webhook URL.
- [ ] Verify `X-Webhook-Hmac` / WAHA HMAC if enabled ([docs](https://waha.devlike.pro/docs/how-to/events/)).
- [ ] Require `X-CRM-Waha-Webhook` header matching `WAHA_SOCIAL_LINK_WEBHOOK_SECRET`.
- [ ] Rate-limit per `chat_id` (e.g. max 1 enqueue / 30s).
- [ ] Ignore group messages unless you explicitly enable (`config.ignore.groups` default false — consider `"groups": true` in session ignore config to skip groups).
- [ ] Do not echo full API keys or R2 URLs in WhatsApp errors.

---

## 8. Operator verification

1. **WAHA reachable:** `curl -H "X-Api-Key: $WAHA_API_KEY" "$WAHA_BASE_URL/api/sessions?all=true"`
2. **Session WORKING:** status for dealer MSISDN session name.
3. **Webhook test:** [webhook.site](https://webhook.site) URL temporarily in `config.webhooks`, send yourself a WhatsApp text, confirm `event: message`.
4. **CRM route:** once deployed, `curl -X POST https://www.emas-pg.com/api/webhooks/waha/social-link -H "X-CRM-Waha-Webhook: …" -d '{}'` → expect 401/400, not 404.
5. **End-to-end:** send a Facebook share link to the connected number → job row in `social_link_import_jobs` → WhatsApp progress → asset in media library.

---

## 9. Admin UI (future)

- Social Scheduling → “Import via WhatsApp” card: shows WORKING session, test ping, last import time.
- Link to **WhatsApp Server** (`/ws-integration`) if not connected.
- Toggle: “WhatsApp link import enabled” per user (entitlement).

---

## 10. Product decisions (implemented)

| # | Decision |
| --- | --- |
| 1 | **Personal** — dealer’s own linked WAHA session (1:1 chat). |
| 2 | **WAHA only** (`provider_type !== wasender`). |
| 3 | **Auto publish** — after import, `publishMode: now` to **all connected** TryPost channels (WhatsApp-triggered jobs only). Web paste-link UI still library-only. Same **caption limits** and **per-channel video trim** as Social Scheduling (Create Post → Customize). |
| 4 | **BM** status messages on WhatsApp. |
| 4b | **AI assistant** (no link in message): post counts, reach/views (TryPost analytics), posting schedule read/suggest, caption style prefs — **writes** (jadual TryPost / prefs kapsyen) hanya selepas balas **YA**; **BATAL** batalkan. Disimpan dalam `profiles.metadata.social_link_agent`. |
| 5 | **Self-chat only** — Message yourself / nombor sendiri sahaja; abaikan chat pelanggan & kumpulan (`@g.us`). |
| 6 | **Bare URL** dalam teks yang anda taip (bukan URL pratonton dari mesej pelanggan). |
| 7 | **Developer gate** — `hamirulhafizal.pg@gmail.com` only (`SOCIAL_LINK_WHATSAPP_DEV_EMAIL`). |

**Env (Vercel / `.env`):**

- `WAHA_SOCIAL_LINK_WEBHOOK_SECRET` — required; match WAHA `hmac.key` / header `X-CRM-Waha-Webhook`
- `NEXT_PUBLIC_APP_URL=https://www.emas-pg.com` (or `SOCIAL_LINK_WHATSAPP_WEBHOOK_URL` full URL)
- Optional override: `SOCIAL_LINK_WHATSAPP_DEV_EMAIL`

---

## 11. Implementation backlog (CRMpg)

1. `app/api/webhooks/waha/social-link/route.ts` — parse WAHA payload, verify secret, enqueue job.
2. `app/lib/social-content/link-import-whatsapp.ts` — notify + webhook registration helper.
3. Patch `processLinkImportJob` progress updates → optional WhatsApp notify.
4. On session `WORKING`: `ensureSocialLinkWebhook(userId, sessionName)`.
5. Middleware allowlist + env docs in `README` / Vercel project settings.
6. Feature flag in `admin_app_settings` or SaaS entitlements.

---

*Last updated: 2026-12-17 — aligns with WAHA docs “Events / Sessions” and CRMpg `social_link_import_jobs`.*