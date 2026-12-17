import { createServiceRoleClient } from '@/app/lib/supabase/service-role'

export const SOCIAL_LINK_WAHA_SETTINGS_KEY = 'social_link_waha_webhook'

export type SocialLinkWahaWebhookSettings = {
  webhookSecret: string
  appUrl: string
}

let cache: SocialLinkWahaWebhookSettings | null | undefined

function normalizeAppUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '')
}

function appUrlFromEnv(): string {
  const explicit = (process.env.SOCIAL_LINK_WHATSAPP_WEBHOOK_URL || '').trim()
  if (explicit) {
    if (explicit.includes('/api/webhooks/waha/social-link')) {
      return normalizeAppUrl(explicit.replace(/\/api\/webhooks\/waha\/social-link$/, ''))
    }
    return normalizeAppUrl(explicit)
  }
  const app = (process.env.NEXT_PUBLIC_APP_URL || '').trim()
  if (app) return normalizeAppUrl(app)
  if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL}`
  return ''
}

async function loadFromDatabase(): Promise<SocialLinkWahaWebhookSettings | null> {
  try {
    const admin = createServiceRoleClient()
    const { data, error } = await admin
      .from('admin_app_settings')
      .select('value')
      .eq('key', SOCIAL_LINK_WAHA_SETTINGS_KEY)
      .maybeSingle()
    if (error) throw error
    const v =
      data?.value && typeof data.value === 'object' && !Array.isArray(data.value)
        ? (data.value as Record<string, unknown>)
        : {}
    const webhookSecret = String(v.webhookSecret || v.webhook_secret || '').trim()
    const appUrl = normalizeAppUrl(String(v.appUrl || v.app_url || ''))
    if (!webhookSecret) return null
    return { webhookSecret, appUrl }
  } catch (e) {
    console.warn('[social-link-waha-settings] load failed', e)
    return null
  }
}

export async function loadSocialLinkWahaWebhookSettings(): Promise<SocialLinkWahaWebhookSettings | null> {
  if (cache !== undefined) return cache

  const envSecret = (process.env.WAHA_SOCIAL_LINK_WEBHOOK_SECRET || '').trim()
  const stored = envSecret ? null : await loadFromDatabase()

  const webhookSecret = envSecret || stored?.webhookSecret || ''
  if (!webhookSecret) {
    cache = null
    return null
  }

  const appUrl = appUrlFromEnv() || stored?.appUrl || ''
  cache = { webhookSecret, appUrl }
  return cache
}

export function invalidateSocialLinkWahaWebhookSettingsCache(): void {
  cache = undefined
}

export async function socialLinkWebhookPublicUrl(): Promise<string | null> {
  const explicit = (process.env.SOCIAL_LINK_WHATSAPP_WEBHOOK_URL || '').trim()
  if (explicit) return normalizeAppUrl(explicit)

  const settings = await loadSocialLinkWahaWebhookSettings()
  const base = settings?.appUrl || appUrlFromEnv()
  if (!base) return null
  return `${normalizeAppUrl(base)}/api/webhooks/waha/social-link`
}

export async function socialLinkWebhookSecret(): Promise<string | null> {
  const settings = await loadSocialLinkWahaWebhookSettings()
  return settings?.webhookSecret || null
}