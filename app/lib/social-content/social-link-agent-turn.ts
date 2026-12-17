import OpenAI from 'openai'

import {
  clearPendingAction,
  executePendingAction,
  isAffirmativeMessage,
  isCancelMessage,
  proposeCaptionPrefsUpdate,
  proposeGeneratedScheduleForAll,
  proposePostingTimesForAllChannels,
} from '@/app/lib/social-content/social-link-agent-actions'
import {
  listChannelScheduleSummaries,
  localDateKey,
  summarizeAnalyticsForLocalDay,
  summarizePostsForLocalDay,
} from '@/app/lib/social-content/social-link-agent-insights'
import {
  captionPrefsToSystemAddon,
  loadSocialLinkAgentMeta,
} from '@/app/lib/social-content/social-link-agent-prefs'
import { composeSocialLinkWhatsAppAgentText } from '@/app/lib/social-content/link-import-whatsapp-agent'
import { loadTryPostWorkspaceForUser } from '@/app/lib/trypost/workspaces'
import { isSupportedTryPostPlatform } from '@/app/lib/trypost/types'

function createOpenAIClient(): OpenAI | null {
  const apiKey = process.env.OPENAI_SECRET_KEY || process.env.OPENAI_API_KEY
  if (!apiKey?.trim()) return null
  return new OpenAI({ apiKey: apiKey.trim() })
}

function agentDisabled(): boolean {
  return process.env.SOCIAL_LINK_WHATSAPP_AGENT?.trim() === '0'
}

const FAQ_BLOCK = `Soalan lazim (FAQ ringkas):
• Import video: hantar satu pautan YouTube / Instagram / TikTok / Facebook (video).
• Insight: boleh tanya "berapa pos hari ini?", "reach semalam?", "jadual posting saya?".
• Cadangan masa post: akan dicadangkan; untuk simpan ke TryPost, anda mesti balas YA.
• Ubah gaya kapsyen/CTA: boleh minta (contoh: lebih mesra, kurang emoji); simpan dengan balas YA.
• Batal: balas BATAL bila ada tindakan menunggu pengesahan.
• Analytics: reach/views bergantung sync TryPost & plan; jika tiada data, sistem akan beritahu.`

const AGENT_TOOLS: OpenAI.Chat.Completions.ChatCompletionTool[] = [
  {
    type: 'function',
    function: {
      name: 'get_posts_summary',
      description: 'Kira bilangan post published/scheduled/failed untuk hari tertentu (timezone pengguna).',
      parameters: {
        type: 'object',
        properties: {
          day: { type: 'string', enum: ['today', 'yesterday', 'custom'], description: 'Hari target' },
          date: { type: 'string', description: 'YYYY-MM-DD jika day=custom' },
        },
        required: ['day'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_analytics_summary',
      description: 'Reach/views/engagement agregat workspace untuk satu hari (custom date).',
      parameters: {
        type: 'object',
        properties: {
          day: { type: 'string', enum: ['today', 'yesterday', 'custom'] },
          date: { type: 'string' },
        },
        required: ['day'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_posting_schedules',
      description: 'Senarai jadual posting setiap channel TryPost yang bersambung.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'propose_set_posting_times_all_channels',
      description:
        'Cadangkan masa HH:mm untuk semua hari, simpan sebagai pending — perlu pengesahan YA pengguna sebelum tulis.',
      parameters: {
        type: 'object',
        properties: {
          times: {
            type: 'array',
            items: { type: 'string', description: 'HH:mm 24j' },
          },
          posting_goal: { type: 'number', description: 'Sasaran post/minggu 1-140' },
          summary_bm: { type: 'string', description: 'Ringkasan untuk pengguna' },
        },
        required: ['times', 'summary_bm'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'propose_generate_recommended_schedules',
      description:
        'Gunakan TryPost generate recommended schedule untuk semua channel (perlu YA).',
      parameters: {
        type: 'object',
        properties: {
          posts_per_week: { type: 'number' },
          summary_bm: { type: 'string' },
        },
        required: ['posts_per_week', 'summary_bm'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'propose_update_caption_prefs',
      description:
        'Kemas kini tetapan default kapsyen import (tone, emoji, arahan) — perlu YA sebelum simpan.',
      parameters: {
        type: 'object',
        properties: {
          tone: { type: 'string', enum: ['friendly', 'professional', 'casual', 'motivational'] },
          emoji_level: { type: 'string', enum: ['none', 'light', 'normal'] },
          extra_instructions: { type: 'string' },
          summary_bm: { type: 'string' },
        },
        required: ['summary_bm'],
      },
    },
  },
]

function resolveDayKey(
  day: string,
  customDate: string | undefined,
  timeZone: string
): string {
  const now = new Date()
  if (day === 'custom' && customDate && /^\d{4}-\d{2}-\d{2}$/.test(customDate)) return customDate
  const today = localDateKey(now, timeZone)
  if (day === 'yesterday') {
    const y = new Date(now.getTime() - 24 * 60 * 60 * 1000)
    return localDateKey(y, timeZone)
  }
  return today
}

async function runTool(
  userId: string,
  timeZone: string,
  name: string,
  args: Record<string, unknown>
): Promise<string> {
  switch (name) {
    case 'get_posts_summary': {
      const dateKey = resolveDayKey(String(args.day || 'today'), args.date as string | undefined, timeZone)
      const s = await summarizePostsForLocalDay(userId, dateKey, timeZone)
      return JSON.stringify(s)
    }
    case 'get_analytics_summary': {
      const dateKey = resolveDayKey(String(args.day || 'today'), args.date as string | undefined, timeZone)
      const a = await summarizeAnalyticsForLocalDay(userId, dateKey, timeZone)
      return JSON.stringify(a)
    }
    case 'list_posting_schedules': {
      const rows = await listChannelScheduleSummaries(userId)
      return JSON.stringify({ channels: rows })
    }
    case 'propose_set_posting_times_all_channels': {
      const times = Array.isArray(args.times)
        ? args.times.map(String).filter((t) => /^\d{1,2}:\d{2}$/.test(t))
        : []
      const normalized = times.map((t) => {
        const [h, m] = t.split(':')
        return `${h.padStart(2, '0')}:${m}`
      })
      const summary = String(args.summary_bm || 'Kemas kini jadual posting.')
      const msg = await proposePostingTimesForAllChannels(
        userId,
        {
          times: normalized,
          postingGoal: Number(args.posting_goal) || undefined,
          timezone: timeZone,
        },
        summary
      )
      return JSON.stringify({ confirmation_message: msg })
    }
    case 'propose_generate_recommended_schedules': {
      const goal = Math.min(140, Math.max(1, Number(args.posts_per_week) || 7))
      const summary = String(args.summary_bm || `Jana jadual disyorkan ${goal} post/minggu.`)
      const msg = await proposeGeneratedScheduleForAll(userId, goal, summary)
      return JSON.stringify({ confirmation_message: msg })
    }
    case 'propose_update_caption_prefs': {
      const prefs = {
        tone: args.tone as 'friendly' | 'professional' | 'casual' | 'motivational' | undefined,
        emojiLevel: args.emoji_level as 'none' | 'light' | 'normal' | undefined,
        extraInstructions:
          typeof args.extra_instructions === 'string' ? args.extra_instructions : undefined,
      }
      const summary = String(args.summary_bm || 'Kemas kini gaya kapsyen default.')
      const msg = await proposeCaptionPrefsUpdate(userId, prefs, summary)
      return JSON.stringify({ confirmation_message: msg })
    }
    default:
      return JSON.stringify({ error: 'Unknown tool' })
  }
}

async function buildWorkspaceSnippet(userId: string): Promise<string> {
  const ws = await loadTryPostWorkspaceForUser(userId)
  if (!ws) return 'TryPost: tidak disambung.'
  const connected = (ws.channels ?? []).filter(
    (c) => c.status === 'connected' && isSupportedTryPostPlatform(c.platform)
  )
  return `TryPost: ${connected.length} channel aktif (${connected.map((c) => c.platform).join(', ') || '—'}).`
}

/**
 * Handle a non-link WhatsApp message: insights, FAQ, caption/schedule prefs (with confirm).
 */
export async function handleSocialLinkWhatsAppAgentTurn(
  userId: string,
  text: string
): Promise<string> {
  const trimmed = text.trim()
  if (!trimmed) {
    return composeSocialLinkWhatsAppAgentText({ type: 'user_message', text: '' })
  }

  const meta = await loadSocialLinkAgentMeta(userId)
  const timeZone = meta.timezone

  if (meta.pending) {
    if (isCancelMessage(trimmed)) {
      await clearPendingAction(userId)
      return 'Baik, tindakan dibatalkan. Anda boleh minta cadangan baru bila-bila masa.'
    }
    if (isAffirmativeMessage(trimmed)) {
      const result = await executePendingAction(userId)
      return result.message
    }
  }

  if (agentDisabled()) {
    return composeSocialLinkWhatsAppAgentText({ type: 'user_message', text: trimmed })
  }

  const openai = createOpenAIClient()
  if (!openai) {
    return (
      `${FAQ_BLOCK}\n\n` +
      (await composeSocialLinkWhatsAppAgentText({ type: 'user_message', text: trimmed }))
    )
  }

  const workspaceLine = await buildWorkspaceSnippet(userId)
  const captionAddon = captionPrefsToSystemAddon(meta.caption ?? {})
  const pendingHint = meta.pending
    ? `Tindakan menunggu YA/BATAL: ${meta.pending.summaryBm}`
  : 'Tiada tindakan pending.'

  const model =
    process.env.OPENAI_MODEL_WHATSAPP_AGENT?.trim() ||
    process.env.OPENAI_MODEL_SOCIAL_CAPTION?.trim() ||
    'gpt-4o-mini'

  const system = `Anda pembantu AI WhatsApp untuk jadual sosial EMAS-PG (TryPost + import pautan video).
${workspaceLine}
Zon waktu pengguna: ${timeZone}
${pendingHint}

${FAQ_BLOCK}

Kebolehan:
- Jawab insight menggunakan function tools (jangan reka angka).
- Cadangkan masa posting berdasarkan jadual sedia ada atau amalan umum MY (pagi 8–10, tengahari 12–2, malam 7–10).
- Untuk APA-APA perubahan tetapan (jadual TryPost atau kapsyen default), WAJIB panggil tool propose_* — jangan claim sudah disimpan tanpa pengesahan YA.
- Kapsyen import sekarang: ${captionAddon || 'default sistem'}
- 100% BM, pendek (2–6 ayat), mesra. Emoji minimum.`

  const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
    { role: 'system', content: system },
    { role: 'user', content: trimmed.slice(0, 2000) },
  ]

  try {
    let completion = await openai.chat.completions.create({
      model,
      temperature: 0.55,
      max_tokens: 520,
      tools: AGENT_TOOLS,
      tool_choice: 'auto',
      messages,
    })

    for (let round = 0; round < 4; round++) {
      const choice = completion.choices[0]
      const msg = choice?.message
      if (!msg) break

      const toolCalls = msg.tool_calls
      if (!toolCalls?.length) {
        const out = msg.content?.trim()
        if (out) return out.slice(0, 3900)
        break
      }

      messages.push(msg)
      for (const tc of toolCalls) {
        if (tc.type !== 'function') continue
        let parsed: Record<string, unknown> = {}
        try {
          parsed = tc.function.arguments ? JSON.parse(tc.function.arguments) : {}
        } catch {
          parsed = {}
        }
        const result = await runTool(userId, timeZone, tc.function.name, parsed)
        messages.push({
          role: 'tool',
          tool_call_id: tc.id,
          content: result,
        })
        const body = JSON.parse(result) as { confirmation_message?: string }
        if (body.confirmation_message) {
          return body.confirmation_message.slice(0, 3900)
        }
      }

      completion = await openai.chat.completions.create({
        model,
        temperature: 0.55,
        max_tokens: 520,
        tools: AGENT_TOOLS,
        messages,
      })
    }

    const fallback = completion.choices[0]?.message?.content?.trim()
    if (fallback) return fallback.slice(0, 3900)
  } catch (e) {
    console.warn('[social-link-agent-turn] failed', e)
  }

  return composeSocialLinkWhatsAppAgentText({ type: 'user_message', text: trimmed })
}