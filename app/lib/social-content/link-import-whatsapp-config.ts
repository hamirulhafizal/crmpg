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

export {
  socialLinkWebhookPublicUrl as socialLinkWhatsAppWebhookUrl,
  socialLinkWebhookSecret as socialLinkWhatsAppWebhookSecret,
} from '@/app/lib/social-content/social-link-waha-settings'