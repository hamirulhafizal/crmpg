export type SocialLinkPlatform =
  | 'youtube'
  | 'instagram'
  | 'tiktok'
  | 'facebook'
  | 'unknown'

/** Client- and server-safe host sniffing for supported video link hosts. */
export function detectSocialLinkPlatform(raw: string): SocialLinkPlatform {
  const trimmed = raw.trim()
  if (!trimmed) return 'unknown'
  try {
    const urlStr = trimmed.startsWith('http') ? trimmed : `https://${trimmed}`
    const host = new URL(urlStr).hostname.replace(/^www\./, '').toLowerCase()
    if (
      host === 'youtu.be' ||
      host === 'youtube.com' ||
      host.endsWith('.youtube.com') ||
      host === 'm.youtube.com'
    ) {
      return 'youtube'
    }
    if (host === 'instagram.com' || host.endsWith('.instagram.com')) return 'instagram'
    if (host === 'tiktok.com' || host.endsWith('.tiktok.com') || host === 'vm.tiktok.com') {
      return 'tiktok'
    }
    if (
      host === 'facebook.com' ||
      host.endsWith('.facebook.com') ||
      host === 'fb.watch' ||
      host === 'fb.com' ||
      host.endsWith('.fb.com')
    ) {
      return 'facebook'
    }
    return 'unknown'
  } catch {
    return 'unknown'
  }
}

export function isLikelySocialVideoUrl(raw: string): boolean {
  return detectSocialLinkPlatform(raw) !== 'unknown'
}