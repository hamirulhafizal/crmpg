import { createServiceRoleClient } from '@/app/lib/supabase/service-role'

export const SOCIAL_LINK_WHATSAPP_DEV_EMAIL =
  (process.env.SOCIAL_LINK_WHATSAPP_DEV_EMAIL || 'hamirulhafizal.pg@gmail.com').trim().toLowerCase()

let cachedDevUserId: string | null | undefined

export async function resolveSocialLinkWhatsAppDevUserId(): Promise<string | null> {
  if (cachedDevUserId !== undefined) return cachedDevUserId

  const admin = createServiceRoleClient()
  const target = SOCIAL_LINK_WHATSAPP_DEV_EMAIL

  for (let page = 1; page <= 20; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 })
    if (error) {
      console.error('[social-link-whatsapp] listUsers failed', error.message)
      break
    }
    const users = data?.users ?? []
    if (!users.length) break
    const match = users.find((u) => (u.email || '').trim().toLowerCase() === target)
    if (match?.id) {
      cachedDevUserId = match.id
      return cachedDevUserId
    }
    if (users.length < 200) break
  }

  cachedDevUserId = null
  return null
}

export async function isSocialLinkWhatsAppUser(userId: string): Promise<boolean> {
  const devId = await resolveSocialLinkWhatsAppDevUserId()
  return Boolean(devId && devId === userId)
}

export function socialLinkWhatsAppWebhookSecret(): string | null {
  const s = (process.env.WAHA_SOCIAL_LINK_WEBHOOK_SECRET || '').trim()
  return s || null
}

export function socialLinkWhatsAppWebhookUrl(): string | null {
  const explicit = (process.env.SOCIAL_LINK_WHATSAPP_WEBHOOK_URL || '').trim()
  if (explicit) return explicit.replace(/\/$/, '')
  const app =
    (process.env.NEXT_PUBLIC_APP_URL || '').trim().replace(/\/$/, '') ||
    (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : '')
  if (!app) return null
  return `${app}/api/webhooks/waha/social-link`
}