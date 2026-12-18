import {
  composeSocialLinkWhatsAppAgentText,
  detectSocialLinkPlatform,
} from '@/app/lib/social-content/link-import-whatsapp-agent'
import { isLikelySocialVideoUrl } from '@/app/lib/social-content/link-platform-detect'
import {
  isSocialLinkWhatsAppUser,
  resolveSocialLinkWhatsAppDevUserId,
  socialLinkWhatsAppWebhookSecret,
  socialLinkWhatsAppWebhookUrl,
} from '@/app/lib/social-content/link-import-whatsapp-config'
import { normalizeSocialUrl } from '@/app/lib/social-content/link-import'
import { createServiceRoleClient } from '@/app/lib/supabase/service-role'
import { wahaFetch } from '@/app/lib/waha'
import { normalizePhoneToMsisdn } from '@/app/lib/phone-msisdn'
import {
  isSameMsisdnAsSession,
  isWhatsAppStatusChatId,
  sendWhatsAppTextReplyToInbound,
} from '@/app/lib/whatsapp/send'

export type SocialLinkWhatsAppMeta = {
  chat_id: string
  session_name: string
}

const URL_IN_TEXT =
  /https?:\/\/[^\s<>"']+|(?:youtube\.com|youtu\.be|instagram\.com|tiktok\.com|facebook\.com|fb\.watch)[^\s<>"']*/gi

export async function verifySocialLinkWahaWebhook(request: Request): Promise<boolean> {
  const secret = await socialLinkWhatsAppWebhookSecret()
  if (!secret) return false
  const header = request.headers.get('x-crm-waha-webhook')?.trim()
  return header === secret
}

export function extractBareUrlFromMessageText(text: string): string | null {
  const trimmed = text.trim()
  if (!trimmed) return null
  const matches = trimmed.match(URL_IN_TEXT)
  if (!matches?.length) {
    if (/^[^\s]+\.[^\s]+/.test(trimmed) && !trimmed.includes(' ')) {
      try {
        const normalized = normalizeSocialUrl(trimmed)
        if (isLikelySocialVideoUrl(normalized)) return normalized
      } catch {
        return null
      }
    }
    return null
  }
  for (const raw of matches) {
    try {
      const normalized = normalizeSocialUrl(raw)
      if (isLikelySocialVideoUrl(normalized)) return normalized
    } catch {
      continue
    }
  }
  return null
}

function isGroupChatId(chatId: string): boolean {
  return chatId.includes('@g.us') || chatId.includes('@newsletter')
}

/** Text the user actually sent (no link-preview / catalog metadata). */
function extractUserTypedMessageText(payload: NonNullable<WahaInboundEnvelope['payload']>): string {
  const chunks: string[] = []
  if (typeof payload.body === 'string' && payload.body.trim()) chunks.push(payload.body.trim())
  if (typeof payload.caption === 'string' && payload.caption.trim()) chunks.push(payload.caption.trim())
  if (!chunks.length && payload._data && typeof payload._data === 'object') {
    const body = (payload._data as Record<string, unknown>).body
    if (typeof body === 'string' && body.trim()) chunks.push(body.trim())
  }
  return chunks.join('\n').trim()
}

/** Self-chat paste: URL may live in link-preview metadata when body is empty (common for FB Reels). */
function extractSocialVideoUrlFromSelfChat(
  payload: NonNullable<WahaInboundEnvelope['payload']>
): string | null {
  const typed = extractUserTypedMessageText(payload)
  const fromTyped = extractBareUrlFromMessageText(typed)
  if (fromTyped) return fromTyped

  const data = payload._data
  if (!data || typeof data !== 'object') return null
  const d = data as Record<string, unknown>
  for (const key of ['matchedText', 'canonicalUrl', 'description'] as const) {
    const v = d[key]
    if (typeof v !== 'string' || !v.trim()) continue
    const candidate = extractBareUrlFromMessageText(v)
    if (candidate && isLikelySocialVideoUrl(candidate)) return candidate
  }
  return null
}

async function resolveSelfNotesReplyChatId(
  sessionName: string,
  inboundChatId: string
): Promise<string> {
  const inbound = inboundChatId.trim()
  if (inbound && !isWhatsAppStatusChatId(inbound)) return inbound
  return `${normalizePhoneToMsisdn(sessionName)}@s.whatsapp.net`
}

type WahaInboundEnvelope = {
  event?: string
  session?: string
  metadata?: Record<string, unknown>
  me?: { id?: string; lid?: string; jid?: string }
  payload?: {
    from?: string
    fromMe?: boolean
    source?: string
    body?: string
    caption?: string
    chatId?: string
    to?: string
    id?: { remote?: string }
    _data?: Record<string, unknown>
  }
}

export function parseWahaInboundBody(raw: unknown): WahaInboundEnvelope | null {
  if (!raw || typeof raw !== 'object') return null
  return raw as WahaInboundEnvelope
}

export async function resolveUserIdForWahaSession(sessionName: string): Promise<string | null> {
  const devId = await resolveSocialLinkWhatsAppDevUserId()
  if (!devId) return null

  const admin = createServiceRoleClient()
  const { data } = await admin
    .from('waha_user_sessions')
    .select('user_id, provider_type')
    .eq('session_name', sessionName)
    .eq('user_id', devId)
    .maybeSingle()

  if (!data || data.provider_type === 'wasender') return null
  return data.user_id
}

export const SOCIAL_LINK_WAHA_WEBHOOK_PATH = '/api/webhooks/waha/social-link'

export function isSocialLinkInboundWebhookUrl(url: string | null | undefined): boolean {
  if (!url) return false
  return url.includes(SOCIAL_LINK_WAHA_WEBHOOK_PATH)
}

function urlsMatchForSocialWebhook(registered: string, expected: string): boolean {
  try {
    const r = new URL(registered)
    const e = new URL(expected)
    return r.pathname === e.pathname && r.hostname === e.hostname
  } catch {
    return registered.trim() === expected.trim()
  }
}

type WahaWebhookConfig = {
  url?: string
  events?: string[]
  hmac?: { key?: string }
  customHeaders?: Array<{ name?: string; value?: string }>
  retries?: { policy?: string; delaySeconds?: number; attempts?: number }
}

/**
 * Registers CRM social-link webhook on WAHA. Replaces stale tunnel/dev URLs and
 * keeps unrelated webhooks on the session.
 */
export async function ensureSocialLinkWahaWebhook(userId: string, sessionName: string): Promise<void> {
  if (!(await isSocialLinkWhatsAppUser(userId))) return

  const webhookUrl = await socialLinkWhatsAppWebhookUrl()
  const secret = await socialLinkWhatsAppWebhookSecret()
  if (!webhookUrl || !secret) {
    console.warn('[social-link-whatsapp] webhook URL or WAHA_SOCIAL_LINK_WEBHOOK_SECRET not set')
    return
  }

  let existingConfig: {
    metadata?: Record<string, unknown>
    webhooks?: WahaWebhookConfig[]
  } = {}

  try {
    const detail = await wahaFetch<{
      config?: { metadata?: Record<string, unknown>; webhooks?: WahaWebhookConfig[] }
    }>(`/api/sessions/${encodeURIComponent(sessionName)}`, {}, { userId })
    existingConfig = detail?.config ?? {}
  } catch (e) {
    console.warn('[social-link-whatsapp] could not read session config before webhook PUT', e)
  }

  const prevHooks = Array.isArray(existingConfig.webhooks) ? existingConfig.webhooks : []
  const preserved = prevHooks.filter((h) => !isSocialLinkInboundWebhookUrl(h.url))
  const hadWrongSocial = prevHooks.some(
    (h) => isSocialLinkInboundWebhookUrl(h.url) && h.url && !urlsMatchForSocialWebhook(h.url, webhookUrl)
  )
  const hadCorrect = prevHooks.some(
    (h) => h.url && urlsMatchForSocialWebhook(h.url, webhookUrl)
  )
  const eventsOk = (events: string[] | undefined) => Boolean(events?.includes('message.any'))

  if (hadCorrect && !hadWrongSocial) {
    const correct = prevHooks.find(
      (h) => h.url && urlsMatchForSocialWebhook(h.url, webhookUrl)
    )
    if (correct && eventsOk(correct.events)) {
      return
    }
  }

  const socialHook: WahaWebhookConfig = {
    url: webhookUrl,
    // `message` skips fromMe; My notes / message-yourself needs message.any
    events: ['message.any'],
    hmac: { key: secret },
    customHeaders: [{ name: 'X-CRM-Waha-Webhook', value: secret }],
    retries: { policy: 'linear', delaySeconds: 2, attempts: 8 },
  }

  const metadata = {
    ...(existingConfig.metadata && typeof existingConfig.metadata === 'object'
      ? existingConfig.metadata
      : {}),
    'crmpg.user_id': userId,
    'crmpg.feature': 'social-link-import',
  }

  await wahaFetch(
    `/api/sessions/${encodeURIComponent(sessionName)}`,
    {
      method: 'PUT',
      body: JSON.stringify({
        name: sessionName,
        config: {
          metadata,
          webhooks: [...preserved, socialHook],
        },
      }),
    },
    { userId }
  )

  if (hadWrongSocial) {
    console.info(
      `[social-link-whatsapp] replaced stale social-link webhook on ${sessionName} → ${webhookUrl}`
    )
  }
}

export async function sendSocialLinkWhatsAppText(
  userId: string,
  sessionName: string,
  chatId: string,
  text: string
): Promise<void> {
  const outbound = text.trim().slice(0, 4000)
  if (!outbound) return

  let target = chatId.trim()
  if (!target || isWhatsAppStatusChatId(target)) {
    target = await resolveSelfNotesReplyChatId(sessionName, chatId)
  }

  try {
    await wahaFetch(
      '/api/sendText',
      { method: 'POST', body: JSON.stringify({ session: sessionName, chatId: target, text: outbound }) },
      { userId }
    )
  } catch (directErr) {
    console.warn('[social-link-whatsapp] direct sendText failed, retrying via chat resolve', directErr)
    await sendWhatsAppTextReplyToInbound({
      userId,
      session: sessionName,
      inboundChatId: target,
      text: outbound,
      enableTyping: false,
    })
  }
}

export const SOCIAL_LINK_WA_MSG = {
  queued: 'Link diterima. Sedang memproses di latar belakang…',
  help: 'Hantar pautan video sahaja (YouTube, Instagram, TikTok atau Facebook).',
  noSession: 'Sambungan WhatsApp belum aktif. Buka CRM → WhatsApp Server dan log masuk semula.',
  notEnabled: 'Ciri import link melalui WhatsApp belum diaktifkan untuk akaun ini.',
  busy: 'Import lain masih berjalan. Tunggu sebentar, kemudian hantar link sekali lagi.',
  progress: (label: string) => `⏳ ${label}`,
  success: (n: number) =>
    `✅ Siap! Video dan kapsyen telah diterbitkan ke ${n} channel.`,
  failed: (reason: string) => `❌ Import gagal: ${reason.slice(0, 320)}`,
} as const

export function readWhatsAppMeta(meta: Record<string, unknown> | null | undefined): SocialLinkWhatsAppMeta | null {
  const wa = meta?.whatsapp
  if (!wa || typeof wa !== 'object') return null
  const chat_id = String((wa as SocialLinkWhatsAppMeta).chat_id || '').trim()
  const session_name = String((wa as SocialLinkWhatsAppMeta).session_name || '').trim()
  if (!chat_id || !session_name) return null
  return { chat_id, session_name }
}

function isSelfNotesChat(
  sessionName: string,
  chatId: string,
  from: string,
  to: string,
  me?: WahaInboundEnvelope['me']
): boolean {
  if (
    isSameMsisdnAsSession(sessionName, chatId) ||
    isSameMsisdnAsSession(sessionName, from) ||
    isSameMsisdnAsSession(sessionName, to)
  ) {
    return true
  }
  const meIds = [me?.lid, me?.id, me?.jid].filter((x): x is string => Boolean(x?.trim()))
  for (const id of meIds) {
    const bare = id.split('@')[0] || ''
    if (chatId.includes(id) || (bare && chatId.startsWith(bare))) return true
    if (from.includes(id) || (bare && from.includes(bare))) return true
    if (to.includes(id) || (bare && to.includes(bare))) return true
  }
  return false
}

export async function handleWahaSocialLinkWebhook(
  envelope: WahaInboundEnvelope
): Promise<{ jobId: string } | null> {
  const event = String(envelope.event || '').trim()
  if (event !== 'message' && event !== 'message.any') return null

  const payload = envelope.payload
  if (!payload) return null

  // Ignore our own sendText replies (prevents message.any loops)
  if (String(payload.source || '').toLowerCase() === 'api') return null

  const sessionName = String(envelope.session || '').trim()
  if (!sessionName) return null

  const chatIdInbound = String(
    payload.chatId || payload.from || payload.to || payload.id?.remote || ''
  ).trim()

  const selfChat = isSelfNotesChat(
    sessionName,
    chatIdInbound,
    payload.from || '',
    payload.to || '',
    envelope.me
  )

  if (payload.fromMe === true && !selfChat) return null

  let chatId = chatIdInbound
  if (!chatId && selfChat) {
    chatId = `${normalizePhoneToMsisdn(sessionName)}@s.whatsapp.net`
  }
  if (!chatId || isGroupChatId(chatId)) return null
  if (isWhatsAppStatusChatId(chatId) && !selfChat) return null

  // Import + AI assistant only in Message yourself / self thread — never customer 1:1 chats.
  if (!selfChat) return null

  const userId =
    (typeof envelope.metadata?.['crmpg.user_id'] === 'string'
      ? envelope.metadata['crmpg.user_id']
      : null) || (await resolveUserIdForWahaSession(sessionName))

  if (!userId || !(await isSocialLinkWhatsAppUser(userId))) {
    return null
  }

  void ensureSocialLinkWahaWebhook(userId, sessionName).catch((e) => {
    console.warn('[social-link-whatsapp] ensure webhook failed', e)
  })

  const replyChatId = await resolveSelfNotesReplyChatId(sessionName, chatId)

  const text = extractUserTypedMessageText(payload)
  const url = extractSocialVideoUrlFromSelfChat(payload)

  if (!url) {
    if (text) {
      const { handleSocialLinkWhatsAppAgentTurn } = await import(
        '@/app/lib/social-content/social-link-agent-turn'
      )
      const reply = await handleSocialLinkWhatsAppAgentTurn(userId, text)
      await sendSocialLinkWhatsAppText(userId, sessionName, replyChatId, reply).catch(() => {})
    }
    return null
  }

  const { enqueueLinkImportJob } = await import('@/app/lib/social-content/link-import-jobs')

  let job
  try {
    job = await enqueueLinkImportJob({
      userId,
      url,
      meta: {
        whatsapp: {
          chat_id: replyChatId,
          session_name: sessionName,
          inbound_chat_id: chatId,
        },
        source: 'waha',
      },
    })
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Gagal mula import.'
    const reply = await composeSocialLinkWhatsAppAgentText({
      type: 'job_failed',
      error: msg,
      url,
    })
    await sendSocialLinkWhatsAppText(userId, sessionName, replyChatId, reply)
    return null
  }

  const ack = await composeSocialLinkWhatsAppAgentText({
    type: 'link_accepted',
    url,
    platform: detectSocialLinkPlatform(url),
  })
  await sendSocialLinkWhatsAppText(userId, sessionName, replyChatId, ack).catch(() => {})

  return { jobId: job.id }
}