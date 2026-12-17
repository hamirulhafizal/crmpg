import OpenAI from 'openai'

import {
  detectSocialLinkPlatform,
  type SocialLinkPlatform,
} from '@/app/lib/social-content/link-platform-detect'
export type SocialLinkWhatsAppAgentScene =
  | { type: 'user_message'; text: string }
  | { type: 'link_accepted'; url: string; platform: SocialLinkPlatform }
  | { type: 'job_success'; platform: string; title?: string | null; channelCount: number }
  | { type: 'job_failed'; error: string; url?: string }

const PLATFORM_LABEL: Record<SocialLinkPlatform, string> = {
  youtube: 'YouTube',
  instagram: 'Instagram',
  tiktok: 'TikTok',
  facebook: 'Facebook',
  unknown: 'platform sosial',
}

function createOpenAIClient(): OpenAI | null {
  const apiKey = process.env.OPENAI_SECRET_KEY || process.env.OPENAI_API_KEY
  if (!apiKey?.trim()) return null
  return new OpenAI({ apiKey: apiKey.trim() })
}

function agentDisabled(): boolean {
  return process.env.SOCIAL_LINK_WHATSAPP_AGENT?.trim() === '0'
}

function fallbackForScene(scene: SocialLinkWhatsAppAgentScene): string {
  switch (scene.type) {
    case 'user_message':
      return 'Hantar pautan video sahaja (YouTube, Instagram, TikTok atau Facebook).'
    case 'link_accepted':
      return 'Link diterima. Sedang memproses di latar belakang…'
    case 'job_success':
      return `✅ Siap! Video dan kapsyen telah diterbitkan ke ${scene.channelCount} channel.`
    case 'job_failed':
      return `❌ Import gagal: ${scene.error.slice(0, 320)}`
    default:
      return 'Hantar pautan video sahaja (YouTube, Instagram, TikTok atau Facebook).'
  }
}

const SYSTEM_PROMPT = `Anda pembantu AI WhatsApp untuk CRM jadual sosial (EMAS-PG / rakan automasi emas).
Pengguna hantar mesej ke nombor WhatsApp peribadi mereka (chat 1:1).

Peranan anda:
- Bantu pengguna import pautan video (YouTube, Instagram, TikTok, Facebook) → sistem muat turun, jana kapsyen BM, terbit ke channel TryPost yang bersambung.
- Jawab insight ringkas (bilangan post, reach — jika data ada), FAQ, cadangan masa post, dan tetapan kapsyen (simpan hanya selepas pengguna sahkan YA).
- Hanya dalam chat **Message yourself** (bukan chat pelanggan).
- Jawab soalan ringkas tentang cara guna: hantar pautan video sahaja (boleh satu URL dalam mesej), tunggu status, jangan hantar banyak link serentak.
- Nada mesra, profesional, 100% Bahasa Melayu (kecuali nama platform).
- Pendek untuk WhatsApp: 2–5 ayat, elak essay. Emoji minimum (0–2).
- Jangan reka status palsu. Jika link diterima, kata sedang diproses di latar belakang. Jangan janji masa tepat.
- Jangan minta data peribadi sensitif. Jangan beri nasihat kewangan melampau — fokus aliran import & jadual sosial.`

function userPromptForScene(scene: SocialLinkWhatsAppAgentScene): string {
  switch (scene.type) {
    case 'user_message':
      return JSON.stringify({
        scene: 'user_message',
        mesej_pengguna: scene.text.slice(0, 1500),
        arahan: 'Balas bantu pengguna. Jika mereka belum hantar pautan video, terangkan cara hantar link. Jika soalan luar skop, jawab ringkas dan arahkan ke link video jika relevan.',
      })
    case 'link_accepted':
      return JSON.stringify({
        scene: 'link_accepted',
        platform: PLATFORM_LABEL[scene.platform],
        url_ringkas: scene.url.slice(0, 280),
        arahan: 'Sahkan link diterima, sebut platform, terangkan langkah seterusnya (muat turun, kapsyen BM, terbit channel). Galakkan tunggu kemas kini.',
      })
    case 'job_success':
      return JSON.stringify({
        scene: 'job_success',
        platform: scene.platform,
        tajuk_video: scene.title?.slice(0, 120) || null,
        bilangan_channel: scene.channelCount,
        arahan: 'Ucapkan tahniah ringkas, sebut video sudah diterbitkan ke N channel. Nada positif.',
      })
    case 'job_failed':
      return JSON.stringify({
        scene: 'job_failed',
        ralat: scene.error.slice(0, 400),
        url: scene.url?.slice(0, 200) || null,
        arahan: 'Maafkan, jelaskan gagal secara mudah, cadangkan cuba lagi atau hantar link lain. Jangan salahkan pengguna keras.',
      })
    default:
      return '{}'
  }
}

/** OpenAI reply for WA social-link assistant; falls back to template BM if API unavailable. */
export async function composeSocialLinkWhatsAppAgentText(
  scene: SocialLinkWhatsAppAgentScene
): Promise<string> {
  if (agentDisabled()) return fallbackForScene(scene)

  const openai = createOpenAIClient()
  if (!openai) return fallbackForScene(scene)

  const model =
    process.env.OPENAI_MODEL_WHATSAPP_AGENT?.trim() ||
    process.env.OPENAI_MODEL_SOCIAL_CAPTION?.trim() ||
    'gpt-4o-mini'

  try {
    const completion = await openai.chat.completions.create({
      model,
      temperature: 0.72,
      max_tokens: 380,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: userPromptForScene(scene) },
      ],
    })
    const text = completion.choices[0]?.message?.content?.trim()
    if (!text) return fallbackForScene(scene)
    return text.slice(0, 3900)
  } catch (e) {
    console.warn('[social-link-whatsapp-agent] OpenAI failed', e)
    return fallbackForScene(scene)
  }
}

export function platformLabelForUrl(url: string): string {
  const p = detectSocialLinkPlatform(url)
  return PLATFORM_LABEL[p]
}

export { detectSocialLinkPlatform }