import {
  loadSocialLinkAgentMeta,
  saveSocialLinkAgentMeta,
  type SocialLinkAgentPendingAction,
  type SocialLinkCaptionPrefs,
} from '@/app/lib/social-content/social-link-agent-prefs'
import { getTryPostClientForUser, loadTryPostWorkspaceForUser } from '@/app/lib/trypost/workspaces'
import { isSupportedTryPostPlatform } from '@/app/lib/trypost/types'

const PENDING_TTL_MS = 45 * 60 * 1000

export function isAffirmativeMessage(text: string): boolean {
  const t = text.trim().toLowerCase().replace(/[.!]/g, '')
  return /^(ya|yep|yes|ok|okay|sahkan|confirm|proceed|teruskan|boleh|set|apply)$/.test(t)
}

export function isCancelMessage(text: string): boolean {
  const t = text.trim().toLowerCase().replace(/[.!]/g, '')
  return /^(batal|cancel|tak|tidak|no|jangan)$/.test(t)
}

function buildWeeklySchedule(times: string[]): Array<{ day: number; enabled: boolean; times: string[] }> {
  return Array.from({ length: 7 }, (_, day) => ({
    day,
    enabled: true,
    times: [...times],
  }))
}

export async function proposeCaptionPrefsUpdate(
  userId: string,
  prefs: SocialLinkCaptionPrefs,
  summaryBm: string
): Promise<string> {
  const expiresAt = new Date(Date.now() + PENDING_TTL_MS).toISOString()
  const pending: SocialLinkAgentPendingAction = {
    kind: 'update_caption_prefs',
    summaryBm,
    expiresAt,
    payload: { prefs },
  }
  await saveSocialLinkAgentMeta(userId, { pending })
  return `${summaryBm}\n\nBalas *YA* untuk simpan, atau *BATAL* untuk batalkan.`
}

export async function proposePostingTimesForAllChannels(
  userId: string,
  input: { times: string[]; postingGoal?: number; timezone?: string },
  summaryBm: string
): Promise<string> {
  const expiresAt = new Date(Date.now() + PENDING_TTL_MS).toISOString()
  const pending: SocialLinkAgentPendingAction = {
    kind: 'apply_posting_schedule_all',
    summaryBm,
    expiresAt,
    payload: {
      times: input.times,
      posting_goal: input.postingGoal ?? 14,
      timezone: input.timezone ?? 'Asia/Kuala_Lumpur',
    },
  }
  await saveSocialLinkAgentMeta(userId, { pending })
  return `${summaryBm}\n\nBalas *YA* untuk apply ke semua channel bersambung, atau *BATAL*.`
}

export async function proposeGeneratedScheduleForAll(
  userId: string,
  postsPerWeek: number,
  summaryBm: string
): Promise<string> {
  const expiresAt = new Date(Date.now() + PENDING_TTL_MS).toISOString()
  const pending: SocialLinkAgentPendingAction = {
    kind: 'apply_generated_schedule_all',
    summaryBm,
    expiresAt,
    payload: { goal: postsPerWeek },
  }
  await saveSocialLinkAgentMeta(userId, { pending })
  return `${summaryBm}\n\nBalas *YA* untuk generate & replace jadual semua channel, atau *BATAL*.`
}

export async function clearPendingAction(userId: string): Promise<void> {
  await saveSocialLinkAgentMeta(userId, { pending: null })
}

export async function executePendingAction(userId: string): Promise<{ ok: true; message: string } | { ok: false; message: string }> {
  const meta = await loadSocialLinkAgentMeta(userId)
  const pending = meta.pending
  if (!pending) {
    return { ok: false, message: 'Tiada tindakan menunggu pengesahan.' }
  }
  if (Date.parse(pending.expiresAt) < Date.now()) {
    await clearPendingAction(userId)
    return { ok: false, message: 'Tindakan tamat tempoh. Minta cadangan semula.' }
  }

  if (pending.kind === 'update_caption_prefs') {
    const prefs = (pending.payload.prefs ?? {}) as SocialLinkCaptionPrefs
    await saveSocialLinkAgentMeta(userId, {
      caption: { ...(meta.caption ?? {}), ...prefs },
      pending: null,
    })
    return { ok: true, message: '✅ Tetapan kapsyen default dikemas kini. Import link seterusnya akan ikut gaya baru.' }
  }

  const workspace = await loadTryPostWorkspaceForUser(userId)
  if (!workspace) {
    return { ok: false, message: 'TryPost belum disambung.' }
  }
  const channels = (workspace.channels ?? []).filter(
    (c) => c.status === 'connected' && isSupportedTryPostPlatform(c.platform)
  )
  if (!channels.length) {
    return { ok: false, message: 'Tiada channel aktif.' }
  }

  const { client } = await getTryPostClientForUser(userId)
  let updated = 0
  const errors: string[] = []

  if (pending.kind === 'apply_posting_schedule_all') {
    const times = Array.isArray(pending.payload.times)
      ? (pending.payload.times as string[]).filter((t) => /^\d{2}:\d{2}$/.test(t))
      : []
    const timezone = String(pending.payload.timezone || 'Asia/Kuala_Lumpur')
    const posting_goal = Number(pending.payload.posting_goal) || 14
    if (!times.length) {
      return { ok: false, message: 'Masa tidak sah dalam cadangan.' }
    }
    const schedule = buildWeeklySchedule(times)
    for (const ch of channels) {
      try {
        await client.updatePostingSchedule(ch.id, {
          timezone: ch.timezone || timezone,
          posting_goal,
          posting_schedule: schedule,
        })
        updated += 1
      } catch (e) {
        errors.push(`${ch.platform}: ${e instanceof Error ? e.message : 'gagal'}`)
      }
    }
  } else if (pending.kind === 'apply_generated_schedule_all') {
    const goal = Math.min(140, Math.max(1, Number(pending.payload.goal) || 7))
    for (const ch of channels) {
      try {
        await client.generatePostingSchedule(ch.id, { mode: 'recommended', goal })
        updated += 1
      } catch (e) {
        errors.push(`${ch.platform}: ${e instanceof Error ? e.message : 'gagal'}`)
      }
    }
  }

  await clearPendingAction(userId)
  if (!updated) {
    return { ok: false, message: `Gagal kemas kini jadual. ${errors.slice(0, 2).join(' ')}` }
  }
  const tail = errors.length ? ` (${errors.length} channel gagal)` : ''
  return {
    ok: true,
    message: `✅ Jadual posting dikemas kini untuk ${updated} channel${tail}.`,
  }
}