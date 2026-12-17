import {
  isMediaR2Configured,
  loadMediaR2Settings,
  sizeLimitBytes,
  type MediaR2SettingsValue,
} from '@/app/lib/media-r2-settings'
import { buildR2ObjectKey, uploadToR2 } from '@/app/lib/media-r2-storage'
import {
  trimVideoToMaxSeconds,
  withMp4Filename,
} from '@/app/lib/social-content/chrome-safe-video'
import { createServiceRoleClient } from '@/app/lib/supabase/service-role'

const SOCIAL_FOLDER = 'social-scheduling'

export type TrimmedSocialVideoAsset = {
  id: string
  publicUrl: string
  trimmedToSec: number
  durationSec: number | null
}

/**
 * Trim 0→maxSeconds and store a derivative asset (matches /api/social-scheduling/media/trim).
 */
export async function trimSocialVideoToR2(input: {
  userId: string
  sourceBuffer: Buffer
  maxSeconds: number
  sourceAssetId?: string | null
  originalFilename?: string | null
  settings?: MediaR2SettingsValue
}): Promise<TrimmedSocialVideoAsset> {
  const maxSeconds = Math.round(input.maxSeconds)
  if (!(maxSeconds > 0)) throw new Error('Invalid trim duration.')

  const settings = input.settings ?? (await loadMediaR2Settings())
  if (!isMediaR2Configured(settings)) {
    throw new Error('Cloudflare R2 is not configured.')
  }

  const trimmed = await trimVideoToMaxSeconds(input.sourceBuffer, maxSeconds)
  const maxBytes = sizeLimitBytes(settings, 'video')
  if (trimmed.buffer.length > maxBytes) {
    throw new Error(`Trimmed video exceeds ${settings.sizeLimitsMb.video} MB limit.`)
  }

  const originalFilename = withMp4Filename(
    input.originalFilename?.trim() || `trimmed-${maxSeconds}s.mp4`
  )
  const title = `${originalFilename.replace(/\.[^.]+$/, '')} (≤${maxSeconds}s)`
  const r2Key = buildR2ObjectKey('video', originalFilename, SOCIAL_FOLDER)

  const uploaded = await uploadToR2({
    settings,
    key: r2Key,
    body: Buffer.from(trimmed.buffer),
    mimeType: trimmed.mimeType,
  })

  const admin = createServiceRoleClient()
  const now = new Date().toISOString()
  const { data, error } = await admin
    .from('admin_media_assets')
    .insert({
      title,
      original_filename: originalFilename,
      media_type: 'video',
      mime_type: trimmed.mimeType,
      size_bytes: trimmed.buffer.length,
      r2_key: uploaded.key,
      public_url: uploaded.publicUrl,
      folder: SOCIAL_FOLDER,
      uploaded_by: input.userId,
      created_at: now,
      updated_at: now,
    })
    .select('id, public_url')
    .single()

  if (error || !data) {
    const { deleteFromR2 } = await import('@/app/lib/media-r2-storage')
    await deleteFromR2(settings, uploaded.key).catch(() => {})
    throw new Error(error?.message || 'Failed to save trimmed asset')
  }

  return {
    id: data.id,
    publicUrl: data.public_url,
    trimmedToSec: maxSeconds,
    durationSec: trimmed.durationSec ?? maxSeconds,
  }
}