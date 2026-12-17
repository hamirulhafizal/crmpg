import { trimSocialVideoToR2 } from '@/app/lib/social-content/link-import-media-trim'
import {
  defaultContentTypeForPlatform,
  fitCaptionForDestination,
  getContentTypeRule,
} from '@/app/lib/trypost/content-types'
import { createSocialPosts } from '@/app/lib/trypost/posts'
import { isSupportedTryPostPlatform } from '@/app/lib/trypost/types'
import { loadTryPostWorkspaceForUser } from '@/app/lib/trypost/workspaces'

export type PublishLinkImportInput = {
  caption: string
  mediaUrl: string
  sourceAssetId?: string | null
  /** Raw video bytes (for auto-trim derivatives; same as uploaded master). */
  sourceVideoBuffer?: Buffer | null
  durationSec?: number | null
  originalFilename?: string | null
}

/**
 * Auto-publish imported link to all connected TryPost channels (publish now).
 * Per-channel video trim + caption fit (same rules as Create Post → Customize).
 */
export async function publishLinkImportToAllChannels(
  userId: string,
  input: PublishLinkImportInput
): Promise<{ channelCount: number; trimNotes: string[] }> {
  const workspace = await loadTryPostWorkspaceForUser(userId)
  if (!workspace?.id) {
    throw new Error('Workspace TryPost tidak disambung.')
  }

  const channels = (workspace.channels ?? []).filter(
    (c) => c.status === 'connected' && isSupportedTryPostPlatform(c.platform)
  )
  if (!channels.length) {
    throw new Error('Tiada channel sosial yang aktif untuk diterbitkan.')
  }

  const durationSec = input.durationSec ?? null
  const canTrim = Boolean(input.sourceVideoBuffer && input.sourceVideoBuffer.length > 0)
  const trimUrlByMaxSec = new Map<number, string>()
  const trimNotes: string[] = []

  const destinations = []
  for (const ch of channels) {
    const contentType = defaultContentTypeForPlatform(ch.platform, ['video'])
    const typeRule = getContentTypeRule(ch.platform, contentType)
    const maxSec = typeRule?.max_video_duration_sec ?? null

    let mediaUrl = input.mediaUrl
    if (
      canTrim &&
      maxSec &&
      maxSec > 0 &&
      typeof durationSec === 'number' &&
      durationSec > maxSec + 0.45
    ) {
      const key = Math.round(maxSec)
      let trimmedUrl = trimUrlByMaxSec.get(key)
      if (!trimmedUrl) {
        const trimmed = await trimSocialVideoToR2({
          userId,
          sourceBuffer: input.sourceVideoBuffer!,
          maxSeconds: key,
          sourceAssetId: input.sourceAssetId,
          originalFilename: input.originalFilename,
        })
        trimmedUrl = trimmed.publicUrl
        trimUrlByMaxSec.set(key, trimmedUrl)
        trimNotes.push(
          `${ch.platform}: auto-trim ≤${key}s (from ${Math.round(durationSec)}s)`
        )
      }
      mediaUrl = trimmedUrl
    }

    const { content } = fitCaptionForDestination({
      platform: ch.platform,
      contentType,
      content: input.caption,
      accountMaxLength: ch.max_content_length,
      mediaCount: 1,
    })

    const meta: Record<string, unknown> = {}
    if (ch.platform === 'tiktok') {
      meta.privacy_level = 'PUBLIC_TO_EVERYONE'
    }

    destinations.push({
      socialAccountId: ch.id,
      content,
      contentType,
      mediaUrls: [mediaUrl],
      ...(Object.keys(meta).length ? { meta } : {}),
    })
  }

  await createSocialPosts({
    userId,
    content: input.caption,
    socialAccountIds: channels.map((c) => c.id),
    publishMode: 'now',
    mediaUrls: [input.mediaUrl],
    destinations,
  })

  return { channelCount: channels.length, trimNotes }
}