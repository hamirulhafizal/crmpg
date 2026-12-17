function parseTryPostDate(value: string | null | undefined): string | null {
  if (!value) return null
  const trimmed = value.trim()
  if (!trimmed) return null
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(trimmed)
    ? `${trimmed.replace(' ', 'T')}Z`
    : trimmed
  const ms = Date.parse(normalized)
  if (Number.isNaN(ms)) return null
  return new Date(ms).toISOString()
}
import { assertTryPostAnalyticsAccess } from '@/app/lib/trypost/access'
import { getTryPostClientForUser, loadTryPostWorkspaceForUser } from '@/app/lib/trypost/workspaces'
import { isSupportedTryPostPlatform } from '@/app/lib/trypost/types'
import type { TryPostApiPost } from '@/app/lib/trypost/types'

export function userTimezoneOrDefault(tz?: string | null): string {
  const t = tz?.trim()
  return t || 'Asia/Kuala_Lumpur'
}

/** Local calendar date YYYY-MM-DD in timezone. */
export function localDateKey(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date)
}

/** UTC range covering one local calendar day [start, end). */
export function localDayUtcRange(dateKey: string, timeZone: string): { start: Date; end: Date } {
  const probe = new Date(`${dateKey}T12:00:00Z`)
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    timeZoneName: 'shortOffset',
  }).formatToParts(probe)
  const off =
    parts.find((p) => p.type === 'timeZoneName')?.value?.replace('GMT', '')?.trim() || '+08:00'
  const norm = off.startsWith('+') || off.startsWith('-') ? off : `+${off}`
  const start = new Date(`${dateKey}T00:00:00${norm}`)
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000)
  return { start, end }
}

function postInstant(post: TryPostApiPost): string | null {
  return (
    parseTryPostDate(post.published_at) ||
    parseTryPostDate(post.scheduled_at) ||
    null
  )
}

function inUtcRange(iso: string, start: Date, end: Date): boolean {
  const ms = Date.parse(iso)
  return ms >= start.getTime() && ms < end.getTime()
}

export async function summarizePostsForLocalDay(
  userId: string,
  dateKey: string,
  timeZone: string
): Promise<{
  published: number
  scheduled: number
  failed: number
  dateKey: string
  timeZone: string
}> {
  const { client } = await getTryPostClientForUser(userId)
  const { start, end } = localDayUtcRange(dateKey, timeZone)
  const publishedPosts = await client.listAllPosts({ status: 'published' }, 25)
  const scheduledPosts = await client.listAllPosts({ status: 'scheduled' }, 15)
  const failedPosts = await client.listAllPosts({ status: 'failed' }, 10)

  let published = 0
  for (const p of publishedPosts) {
    const at = parseTryPostDate(p.published_at)
    if (at && inUtcRange(at, start, end)) published += 1
  }
  let scheduled = 0
  for (const p of scheduledPosts) {
    const at = parseTryPostDate(p.scheduled_at)
    if (at && inUtcRange(at, start, end)) scheduled += 1
  }
  let failed = 0
  for (const p of failedPosts) {
    const at = postInstant(p)
    if (at && inUtcRange(at, start, end)) failed += 1
  }

  return { published, scheduled, failed, dateKey, timeZone }
}

function numFromDeep(obj: unknown, keys: string[]): number | null {
  if (!obj || typeof obj !== 'object') return null
  const stack: unknown[] = [obj]
  const seen = new Set<unknown>()
  while (stack.length) {
    const cur = stack.pop()
    if (!cur || typeof cur !== 'object' || seen.has(cur)) continue
    seen.add(cur)
    for (const [k, v] of Object.entries(cur as Record<string, unknown>)) {
      if (keys.includes(k) && typeof v === 'number' && Number.isFinite(v)) return v
      if (typeof v === 'string' && keys.includes(k)) {
        const n = Number(v)
        if (Number.isFinite(n)) return n
      }
      if (v && typeof v === 'object') stack.push(v)
    }
  }
  return null
}

export async function summarizeAnalyticsForLocalDay(
  userId: string,
  dateKey: string,
  timeZone: string
): Promise<{
  dateKey: string
  reach: number | null
  views: number | null
  engagement: number | null
  analyticsLocked: boolean
  note?: string
}> {
  const gate = await assertTryPostAnalyticsAccess(userId)
  if (!gate.ok) {
    return {
      dateKey,
      reach: null,
      views: null,
      engagement: null,
      analyticsLocked: true,
      note: gate.error,
    }
  }

  const { client } = await getTryPostClientForUser(userId)
  const report = await client.getWorkspaceAnalytics({
    range: 'custom',
    start: dateKey,
    end: dateKey,
  })

  const reach =
    numFromDeep(report, ['reach', 'reach_count', 'total_reach']) ??
    numFromDeep((report as { summary?: unknown })?.summary, ['reach', 'reach_count'])
  const views =
    numFromDeep(report, ['views', 'views_count', 'impressions', 'impressions_count']) ??
    numFromDeep((report as { summary?: unknown })?.summary, ['views', 'views_count', 'impressions'])
  const engagement =
    numFromDeep(report, ['engagement', 'engagement_count']) ??
    numFromDeep((report as { summary?: unknown })?.summary, ['engagement', 'engagement_count'])

  return {
    dateKey,
    reach,
    views,
    engagement,
    analyticsLocked: false,
    note:
      reach == null && views == null
        ? 'Metrik mungkin belum disegerak atau platform tidak menyokong reach untuk tempoh ini.'
        : undefined,
  }
}

export async function listChannelScheduleSummaries(userId: string): Promise<
  Array<{
    id: string
    platform: string
    name: string
    timezone: string | null
    postingGoal: number | null
    enabledDays: number
    sampleTimes: string[]
  }>
> {
  const workspace = await loadTryPostWorkspaceForUser(userId)
  if (!workspace) return []
  const { client } = await getTryPostClientForUser(userId)
  const channels = (workspace.channels ?? []).filter(
    (c) => c.status === 'connected' && isSupportedTryPostPlatform(c.platform)
  )
  const out = []
  for (const ch of channels.slice(0, 12)) {
    try {
      const sched = await client.getPostingSchedule(ch.id)
      const days = sched.posting_schedule ?? []
      const enabled = days.filter((d) => d.enabled && d.times?.length)
      const times = enabled.flatMap((d) => d.times).slice(0, 6)
      out.push({
        id: ch.id,
        platform: ch.platform,
        name: ch.display_name || ch.username || ch.platform,
        timezone: sched.timezone ?? ch.timezone ?? null,
        postingGoal: sched.posting_goal ?? ch.posting_goal ?? null,
        enabledDays: enabled.length,
        sampleTimes: [...new Set(times)],
      })
    } catch {
      out.push({
        id: ch.id,
        platform: ch.platform,
        name: ch.display_name || ch.username || ch.platform,
        timezone: ch.timezone ?? null,
        postingGoal: ch.posting_goal ?? null,
        enabledDays: 0,
        sampleTimes: [],
      })
    }
  }
  return out
}