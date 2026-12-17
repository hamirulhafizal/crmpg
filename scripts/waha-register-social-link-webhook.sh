#!/usr/bin/env bash
# Register CRM social-link webhook on a WAHA session (WAHA1 / api.publicgolds.com).
# Usage: ./scripts/waha-register-social-link-webhook.sh <sessionName> [crmUserId]
set -euo pipefail

SESSION="${1:-601156747399}"
USER_ID="${2:-3193f611-f531-4a90-9dcc-5c2e996ff83f}"
WEBHOOK_URL="${SOCIAL_LINK_WHATSAPP_WEBHOOK_URL:-https://www.emas-pg.com/api/webhooks/waha/social-link}"
SECRET="${WAHA_SOCIAL_LINK_WEBHOOK_SECRET:?Set WAHA_SOCIAL_LINK_WEBHOOK_SECRET}"

WAHA_BASE="${WAHA_API_BASE_URL:-https://api.publicgolds.com}"
WAHA_KEY="${WAHA_API_KEY:?Set WAHA_API_KEY}"

curl -sS -X PUT "${WAHA_BASE}/api/sessions/${SESSION}" \
  -H "X-Api-Key: ${WAHA_KEY}" \
  -H "Content-Type: application/json" \
  -d "$(jq -n \
    --arg url "$WEBHOOK_URL" \
    --arg secret "$SECRET" \
    --arg uid "$USER_ID" \
    --arg name "$SESSION" \
    '{
      name: $name,
      config: {
        metadata: { "crmpg.user_id": $uid, "crmpg.feature": "social-link-import" },
        webhooks: [{
          url: $url,
          events: ["message.any"],
          hmac: { key: $secret },
          customHeaders: [{ name: "X-CRM-Waha-Webhook", value: $secret }],
          retries: { policy: "linear", delaySeconds: 2, attempts: 10 }
        }]
      }
    }')"

echo ""
echo "Registered webhook for session ${SESSION} -> ${WEBHOOK_URL}"