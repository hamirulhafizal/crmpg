import {
  isSocialLinkWhatsAppUser,
  socialLinkWhatsAppWebhookSecret,
  socialLinkWhatsAppWebhookUrl,
} from '@/app/lib/social-content/link-import-whatsapp-config'
import {
  ensureSocialLinkWahaWebhook,
  isSocialLinkInboundWebhookUrl,
} from '@/app/lib/social-content/link-import-whatsapp'
import { getWahaConfig, wahaFetch } from '@/app/lib/waha'
import {
  isWorkingWhatsAppSessionStatus,
  normalizeWhatsAppSessionStatus,
} from '@/app/lib/whatsapp/session-status'
import { getWhatsAppServerConfig } from '@/app/lib/whatsapp/resolve'
import { listWhatsAppSessions } from '@/app/lib/whatsapp/sessions'

export type SocialLinkWebhookConnectionState =
  | 'connected'
  | 'misconfigured'
  | 'missing'
  | 'session_inactive'
  | 'unavailable'
  | 'crm_not_configured'

export type SocialLinkWebhookSessionStatus = {
  sessionName: string
  sessionStatus: string
  webhook: {
    state: SocialLinkWebhookConnectionState
    expectedUrl: string | null
    registeredUrl: string | null
    events: string[]
    message: string
  }
}

export type SocialLinkWebhookStatusPayload = {
  featureEnabled: boolean
  provider: 'waha' | 'wasender'
  crm: {
    webhookUrl: string | null
    secretConfigured: boolean
    endpointReachable: boolean | null
  }
  websocket: {
    /** CRM does not hold a WAHA WebSocket in production. */
    usedByCrm: false
    wahaWsUrl: string | null
    state: 'idle'
    hint: string
  }
  sessions: SocialLinkWebhookSessionStatus[]
  /** True when server auto-registered/repaired WAHA webhooks on this request. */
  autoRepaired?: boolean
  repairedSessions?: string[]
}

function wsUrlFromHttpBase(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/$/, '')
  if (trimmed.startsWith('https://')) return `wss://${trimmed.slice('https://'.length)}/ws`
  if (trimmed.startsWith('http://')) return `ws://${trimmed.slice('http://'.length)}/ws`
  return `${trimmed}/ws`
}

async function probeCrmWebhookGet(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { method: 'GET', cache: 'no-store' })
    if (!res.ok) return false
    const json = (await res.json().catch(() => null)) as { ok?: boolean; feature?: string } | null
    return Boolean(json?.ok && json?.feature === 'social-link-import-whatsapp')
  } catch {
    return false
  }
}

/**
 * WAHA list vs GET /sessions/:name can disagree briefly after a config PUT.
 * Prefer WORKING from either source so webhook UI matches the session card.
 */
function resolveSessionStatusForWebhook(fromDetail: string, fromList: string): string {
  const detail = normalizeWhatsAppSessionStatus(fromDetail)
  const list = normalizeWhatsAppSessionStatus(fromList)
  if (isWorkingWhatsAppSessionStatus(detail)) return detail
  if (isWorkingWhatsAppSessionStatus(list)) return list
  return detail || list || 'DISCONNECTED'
}

function describeWebhookState(input: {
  enabled: boolean
  secretConfigured: boolean
  expectedUrl: string | null
  sessionStatus: string
  registeredUrl: string | null
  events: string[]
}): { state: SocialLinkWebhookConnectionState; message: string } {
  if (!input.enabled) {
    return {
      state: 'unavailable',
      message: 'Import link via WhatsApp is not enabled for this account yet.',
    }
  }
  if (!input.secretConfigured || !input.expectedUrl) {
    return {
      state: 'crm_not_configured',
      message: 'Set WAHA_SOCIAL_LINK_WEBHOOK_SECRET and NEXT_PUBLIC_APP_URL on the server.',
    }
  }
  if (!isWorkingWhatsAppSessionStatus(input.sessionStatus)) {
    return {
      state: 'session_inactive',
      message: 'Connect the session (WORKING) before the webhook can receive messages.',
    }
  }
  if (!input.registeredUrl) {
    return {
      state: 'missing',
      message: 'WAHA is not sending message events to CRM yet. Tap Register webhook.',
    }
  }
  let urlOk = false
  if (input.registeredUrl && input.expectedUrl) {
    try {
      const r = new URL(input.registeredUrl)
      const e = new URL(input.expectedUrl)
      urlOk = r.pathname === e.pathname && r.hostname === e.hostname
    } catch {
      urlOk = input.registeredUrl === input.expectedUrl
    }
  } else if (input.registeredUrl) {
    urlOk = input.registeredUrl.includes('/api/webhooks/waha/social-link')
  }
  const eventsOk =
    input.events.length === 0 ||
    input.events.includes('message.any') ||
    input.events.includes('message')
  if (urlOk && eventsOk) {
    return {
      state: 'connected',
      message: 'Webhook active — paste a video link in 1:1 chat to import & publish.',
    }
  }
  return {
    state: 'misconfigured',
    message: `Registered URL or events do not match CRM (${input.registeredUrl}). Re-registering automatically…`,
  }
}

async function readSessionSocialWebhook(
  userId: string,
  sessionName: string,
  expectedUrl: string | null
): Promise<{
  registeredUrl: string | null
  events: string[]
  sessionStatus: string
}> {
  let registeredUrl: string | null = null
  let events: string[] = []
  let sessionStatus = ''
  try {
    const detail = await wahaFetch<{
      status?: string
      config?: { webhooks?: Array<{ url?: string; events?: string[] }> }
    }>(`/api/sessions/${encodeURIComponent(sessionName)}`, {}, { userId })
    const raw = (detail as { status?: string; state?: string })?.status ?? (detail as { state?: string })?.state
    sessionStatus = raw ? normalizeWhatsAppSessionStatus(raw) : ''
    const hooks = detail?.config?.webhooks ?? []
    const socialHooks = hooks.filter((h) => isSocialLinkInboundWebhookUrl(h.url))
    let match =
      expectedUrl && socialHooks.length
        ? socialHooks.find((h) => h.url === expectedUrl)
        : undefined
    if (!match && expectedUrl && socialHooks.length) {
      match = socialHooks.find((h) => {
        if (!h.url) return false
        try {
          const r = new URL(h.url)
          const e = new URL(expectedUrl)
          return r.pathname === e.pathname && r.hostname === e.hostname
        } catch {
          return false
        }
      })
    }
    const chosen = match ?? socialHooks[0] ?? hooks[0]
    if (chosen?.url) registeredUrl = chosen.url
    if (Array.isArray(chosen?.events)) events = chosen.events
  } catch {
  }
  return { registeredUrl, events, sessionStatus }
}

export async function loadSocialLinkWebhookStatus(
  userId: string,
  options?: { autoRepair?: boolean }
): Promise<SocialLinkWebhookStatusPayload> {
  const autoRepair = options?.autoRepair !== false
  const cfg = await getWhatsAppServerConfig({ userId })
  const featureEnabled = await isSocialLinkWhatsAppUser(userId)
  const expectedUrl = await socialLinkWhatsAppWebhookUrl()
  const secretConfigured = Boolean(await socialLinkWhatsAppWebhookSecret())

  let wahaWsUrl: string | null = null
  try {
    const waha = await getWahaConfig({ userId })
    if (waha.baseUrl) wahaWsUrl = wsUrlFromHttpBase(waha.baseUrl)
  } catch {
    wahaWsUrl = null
  }

  let endpointReachable: boolean | null = null
  if (expectedUrl) {
    endpointReachable = await probeCrmWebhookGet(expectedUrl)
  }

  const sessionsListed = await listWhatsAppSessions(userId)
  const repairedSessions: string[] = []

  const buildSessionStatuses = async (): Promise<SocialLinkWebhookSessionStatus[]> => {
    const sessionStatuses: SocialLinkWebhookSessionStatus[] = []

    if (cfg.provider !== 'waha' || !featureEnabled) return sessionStatuses

    for (const s of sessionsListed) {
      const { registeredUrl, events, sessionStatus } = await readSessionSocialWebhook(
        userId,
        s.name,
        expectedUrl
      )
      const liveStatus = resolveSessionStatusForWebhook(sessionStatus, s.status)

      const { state, message } = describeWebhookState({
        enabled: featureEnabled,
        secretConfigured,
        expectedUrl,
        sessionStatus: liveStatus,
        registeredUrl,
        events,
      })

      sessionStatuses.push({
        sessionName: s.name,
        sessionStatus: liveStatus,
        webhook: {
          state,
          expectedUrl,
          registeredUrl,
          events,
          message,
        },
      })
    }
    return sessionStatuses
  }

  let sessionStatuses = await buildSessionStatuses()

  if (autoRepair && cfg.provider === 'waha' && featureEnabled && secretConfigured && expectedUrl) {
  for (const s of sessionStatuses) {
      const listed = sessionsListed.find((x) => x.name === s.sessionName)
      const working =
        isWorkingWhatsAppSessionStatus(s.sessionStatus) ||
        isWorkingWhatsAppSessionStatus(listed?.status || '')
      const needsRepair =
        working &&
        (s.webhook.state === 'missing' || s.webhook.state === 'misconfigured')
      if (!needsRepair) continue
      try {
        await ensureSocialLinkWahaWebhook(userId, s.sessionName)
        repairedSessions.push(s.sessionName)
      } catch (e) {
        console.warn(
          `[social-link-webhook] auto-repair failed session=${s.sessionName}`,
          e
        )
      }
    }
    if (repairedSessions.length > 0) {
      sessionStatuses = await buildSessionStatuses()
    }
  }

  return {
    featureEnabled,
    provider: cfg.provider,
    crm: {
      webhookUrl: expectedUrl,
      secretConfigured,
      endpointReachable,
    },
    websocket: {
      usedByCrm: false,
      wahaWsUrl,
      state: 'idle',
      hint: 'Production uses HTTPS webhooks. WAHA WebSocket is optional for server-side debugging only.',
    },
    sessions: sessionStatuses,
    autoRepaired: repairedSessions.length > 0,
    repairedSessions: repairedSessions.length ? repairedSessions : undefined,
  }
}

export async function registerSocialLinkWebhookForSession(
  userId: string,
  sessionName: string
): Promise<SocialLinkWebhookSessionStatus | null> {
  if (!(await isSocialLinkWhatsAppUser(userId))) {
    throw new Error('Feature not enabled for this account.')
  }
  await ensureSocialLinkWahaWebhook(userId, sessionName)
  const full = await loadSocialLinkWebhookStatus(userId)
  return full.sessions.find((s) => s.sessionName === sessionName) ?? null
}