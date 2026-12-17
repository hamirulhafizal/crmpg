import { createServiceRoleClient } from '@/app/lib/supabase/service-role'

const META_KEY = 'social_link_agent'

export type SocialLinkCaptionPrefs = {
  tone?: 'friendly' | 'professional' | 'casual' | 'motivational'
  extraInstructions?: string
  emojiLevel?: 'none' | 'light' | 'normal'
}

export type SocialLinkAgentPendingAction = {
  kind: 'apply_posting_schedule_all' | 'apply_generated_schedule_all' | 'update_caption_prefs'
  summaryBm: string
  expiresAt: string
  payload: Record<string, unknown>
}

export type SocialLinkAgentMeta = {
  caption?: SocialLinkCaptionPrefs
  pending?: SocialLinkAgentPendingAction | null
}

function asMeta(raw: unknown): SocialLinkAgentMeta {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  return raw as SocialLinkAgentMeta
}

export async function loadSocialLinkAgentMeta(
  userId: string
): Promise<SocialLinkAgentMeta & { timezone: string }> {
  const admin = createServiceRoleClient()
  const { data } = await admin
    .from('profiles')
    .select('metadata, timezone')
    .eq('id', userId)
    .maybeSingle()

  const metadata =
    data?.metadata && typeof data.metadata === 'object' && !Array.isArray(data.metadata)
      ? (data.metadata as Record<string, unknown>)
      : {}
  const agent = asMeta(metadata[META_KEY])
  const timezone =
    typeof data?.timezone === 'string' && data.timezone.trim()
      ? data.timezone.trim()
      : 'Asia/Kuala_Lumpur'
  return {
    caption: agent.caption ?? {},
    pending: agent.pending ?? null,
    timezone,
  }
}

export async function saveSocialLinkAgentMeta(
  userId: string,
  patch: Partial<SocialLinkAgentMeta>
): Promise<void> {
  const admin = createServiceRoleClient()
  const { data } = await admin.from('profiles').select('metadata').eq('id', userId).maybeSingle()
  const metadata =
    data?.metadata && typeof data.metadata === 'object' && !Array.isArray(data.metadata)
      ? { ...(data.metadata as Record<string, unknown>) }
      : {}
  const prev = asMeta(metadata[META_KEY])
  metadata[META_KEY] = {
    ...prev,
    ...patch,
    caption: patch.caption !== undefined ? patch.caption : prev.caption,
    pending: patch.pending !== undefined ? patch.pending : prev.pending,
  }
  const { error } = await admin
    .from('profiles')
    .update({ metadata, updated_at: new Date().toISOString() })
    .eq('id', userId)
  if (error) throw new Error(error.message)
}

export async function loadSocialLinkCaptionPrefs(userId: string): Promise<SocialLinkCaptionPrefs> {
  const meta = await loadSocialLinkAgentMeta(userId)
  return meta.caption ?? {}
}

export function captionPrefsToSystemAddon(prefs: SocialLinkCaptionPrefs): string {
  const lines: string[] = []
  if (prefs.tone) {
    const map: Record<string, string> = {
      friendly: 'Nada sangat mesra dan ringan, seperti kawan yang membantu.',
      professional: 'Nada profesional tetapi tidak kaku.',
      casual: 'Nada santai, gaya BM harian.',
      motivational: 'Nada motivasi tinggi, fokus tindakan.',
    }
    lines.push(map[prefs.tone] || '')
  }
  if (prefs.emojiLevel === 'none') lines.push('Jangan guna emoji langsung.')
  else if (prefs.emojiLevel === 'light') lines.push('Emoji sangat minimum (0–1).')
  else if (prefs.emojiLevel === 'normal') lines.push('Emoji sederhana (maks 2–3).')
  if (prefs.extraInstructions?.trim()) {
    lines.push(`Arahan tambahan dealer: ${prefs.extraInstructions.trim().slice(0, 1200)}`)
  }
  return lines.filter(Boolean).join('\n')
}