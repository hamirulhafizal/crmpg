import {
  defaultContentTypeForPlatform,
  fitCaptionForDestination,
} from '@/app/lib/trypost/content-types'
import { createSocialPosts } from '@/app/lib/trypost/posts'
import { isSupportedTryPostPlatform } from '@/app/lib/trypost/types'
import { loadTryPostWorkspaceForUser } from '@/app/lib/trypost/workspaces'

/**
 * Auto-publish imported link to all connected TryPost channels (publish now).
 */
export async function publishLinkImportToAllChannels(
  userId: string,
  input: { caption: string; mediaUrl: string }
): Promise<{ channelCount: number }> {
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

  const destinations = channels.map((ch) => {
    const contentType = defaultContentTypeForPlatform(ch.platform, ['video'])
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

    return {
      socialAccountId: ch.id,
      content,
      contentType,
      mediaUrls: [input.mediaUrl],
      ...(Object.keys(meta).length ? { meta } : {}),
    }
  })

  await createSocialPosts({
    userId,
    content: input.caption,
    socialAccountIds: channels.map((c) => c.id),
    publishMode: 'now',
    mediaUrls: [input.mediaUrl],
    destinations,
  })

  return { channelCount: channels.length }
}