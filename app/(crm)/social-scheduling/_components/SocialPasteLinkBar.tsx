'use client'

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { AnimatePresence, motion } from 'framer-motion'

import { adminFetch } from '@/app/lib/admin-api-client'
import {
  detectSocialLinkPlatform,
  type SocialLinkPlatform,
} from '@/app/lib/social-content/link-platform-detect'
import type { LibraryMediaAsset } from '@/app/(crm)/social-scheduling/_components/SocialMediaLibraryPicker'
import { PlatformBadgeIcon } from '@/app/(crm)/social-scheduling/_components/SocialAccountAvatar'
import { platformLabel } from '@/app/lib/trypost/platforms'

export const SOCIAL_LINK_IMPORT_JOB_KEY = 'crmpg:social-link-import-job'

const SUPPORTED_PLATFORMS: SocialLinkPlatform[] = ['youtube', 'instagram', 'tiktok', 'facebook']

const PLACEHOLDER_BY_PLATFORM: Record<SocialLinkPlatform, string> = {
  youtube: 'https://youtu.be/… or youtube.com/watch?v=…',
  instagram: 'https://www.instagram.com/reel/…',
  tiktok: 'https://www.tiktok.com/@…/video/…',
  facebook: 'https://www.facebook.com/share/r/…',
  unknown: 'Paste a video link from YouTube, Instagram, TikTok, or Facebook',
}

type JobPublic = {
  id: string
  sourceUrl: string
  platform: string | null
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'
  progressLabel: string | null
  progressPct: number
  errorMessage: string | null
  caption: string | null
  captionSource: string | null
  asset: {
    id: string
    title: string
    publicUrl: string
    mediaType: string
    mimeType: string
    originalFilename: string
    sizeBytes?: number
    folder?: string
  } | null
}

type Props = {
  /** When the parent dialog is open — re-runs resume each time it opens. */
  active?: boolean
  disabled?: boolean
  inputRef?: RefObject<HTMLInputElement | null>
  onLockedChange?: (locked: boolean) => void
  onImported: (payload: { asset: LibraryMediaAsset; caption: string }) => void
}

function persistJobId(id: string | null) {
  try {
    if (!id) localStorage.removeItem(SOCIAL_LINK_IMPORT_JOB_KEY)
    else localStorage.setItem(SOCIAL_LINK_IMPORT_JOB_KEY, id)
  } catch {
    /* ignore */
  }
}

export function readPersistedLinkImportJobId(): string | null {
  try {
    return localStorage.getItem(SOCIAL_LINK_IMPORT_JOB_KEY)
  } catch {
    return null
  }
}

function toLibraryAsset(asset: NonNullable<JobPublic['asset']>): LibraryMediaAsset {
  return {
    id: asset.id,
    title: asset.title || asset.originalFilename || 'Imported video',
    originalFilename: asset.originalFilename || 'imported-video.mp4',
    publicUrl: asset.publicUrl,
    mediaType: asset.mediaType || 'video',
    mimeType: asset.mimeType || 'video/mp4',
    sizeBytes: asset.sizeBytes,
    folder: asset.folder,
  }
}

function placeholderJob(id: string): JobPublic {
  return {
    id,
    sourceUrl: '',
    platform: null,
    status: 'running',
    progressLabel: 'Reconnecting to background import…',
    progressPct: 5,
    errorMessage: null,
    caption: null,
    captionSource: null,
    asset: null,
  }
}

function LinkGlyph({ className = 'h-[18px] w-[18px]' }: { className?: string }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" strokeWidth={1.75} viewBox="0 0 24 24" aria-hidden>
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M13.19 8.688a4.5 4.5 0 015.89 5.89l-2.035 2.036a4.5 4.5 0 01-6.137-6.138l1.13-1.13m2.006-2.005a4.5 4.5 0 00-6.14-.008l-2.195 2.196a4.5 4.5 0 006.838 5.75l1.13-1.13"
      />
    </svg>
  )
}

export function SocialPasteLinkBar({
  active = true,
  disabled,
  inputRef,
  onLockedChange,
  onImported,
}: Props) {
  const [url, setUrl] = useState('')
  const [focused, setFocused] = useState(false)
  const [hintPlatform, setHintPlatform] = useState<SocialLinkPlatform>('unknown')
  const [job, setJob] = useState<JobPublic | null>(() => {
    const id = readPersistedLinkImportJobId()
    return id ? placeholderJob(id) : null
  })
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [resuming, setResuming] = useState(() => Boolean(readPersistedLinkImportJobId()))
  const appliedCompletedRef = useRef<Set<string>>(new Set())
  const onImportedRef = useRef(onImported)
  onImportedRef.current = onImported

  const detected = useMemo(() => detectSocialLinkPlatform(url), [url])
  const canImport = Boolean(url.trim()) && detected !== 'unknown'

  const placeholder =
    hintPlatform !== 'unknown'
      ? PLACEHOLDER_BY_PLATFORM[hintPlatform]
      : detected !== 'unknown'
        ? PLACEHOLDER_BY_PLATFORM[detected]
        : PLACEHOLDER_BY_PLATFORM.unknown

  const locked =
    submitting ||
    resuming ||
    job?.status === 'queued' ||
    job?.status === 'running'

  useEffect(() => {
    onLockedChange?.(locked)
  }, [locked, onLockedChange])

  const applyCompleted = useCallback((next: JobPublic) => {
    if (next.status !== 'completed' || !next.asset?.id || !next.asset.publicUrl) return
    if (appliedCompletedRef.current.has(next.id)) return
    appliedCompletedRef.current.add(next.id)
    persistJobId(null)
    setResuming(false)
    onImportedRef.current({
      asset: toLibraryAsset(next.asset),
      caption: typeof next.caption === 'string' ? next.caption : '',
    })
    setUrl('')
    setHintPlatform('unknown')
  }, [])

  const handleJobSnapshot = useCallback(
    (next: JobPublic) => {
      setJob(next)
      if (next.status === 'queued' || next.status === 'running') {
        persistJobId(next.id)
        setResuming(false)
        return
      }
      if (next.status === 'completed') {
        applyCompleted(next)
        return
      }
      if (next.status === 'failed') {
        persistJobId(null)
        setResuming(false)
        setError(next.errorMessage || 'Import failed.')
        return
      }
      persistJobId(null)
      setResuming(false)
      setJob(null)
    },
    [applyCompleted]
  )

  const fetchJobById = useCallback(async (jobId: string): Promise<JobPublic | null> => {
    const res = await adminFetch(
      `/api/social-scheduling/media/import-link?jobId=${encodeURIComponent(jobId)}`
    )
    const json = await res.json().catch(() => ({} as { error?: string; job?: JobPublic }))
    if (res.status === 404) return null
    if (!res.ok) {
      throw new Error(typeof json.error === 'string' ? json.error : `Status failed (${res.status})`)
    }
    return json.job ?? null
  }, [])

  const fetchActiveJob = useCallback(async (): Promise<JobPublic | null> => {
    const res = await adminFetch('/api/social-scheduling/media/import-link?active=1')
    const json = await res.json().catch(() => ({} as { error?: string; job?: JobPublic }))
    if (!res.ok) {
      throw new Error(typeof json.error === 'string' ? json.error : `Status failed (${res.status})`)
    }
    return json.job ?? null
  }, [])

  useEffect(() => {
    if (!active) return

    let cancelled = false
    const persisted = readPersistedLinkImportJobId()

    if (persisted) {
      setResuming(true)
      setJob((prev) => prev ?? placeholderJob(persisted))
      setError(null)
    } else {
      setResuming(true)
    }

    ;(async () => {
      try {
        let next: JobPublic | null = null
        if (persisted) {
          next = await fetchJobById(persisted)
        }
        if (!next) {
          next = await fetchActiveJob()
        }
        if (cancelled) return

        if (next) {
          handleJobSnapshot(next)
        } else {
          persistJobId(null)
          setJob(null)
          setResuming(false)
        }
      } catch (err) {
        if (cancelled) return
        const still = readPersistedLinkImportJobId()
        if (!still) {
          setResuming(false)
          setJob(null)
        }
        setError(err instanceof Error ? err.message : 'Could not resume background import')
      }
    })()

    return () => {
      cancelled = true
    }
  }, [active, fetchActiveJob, fetchJobById, handleJobSnapshot])

  useEffect(() => {
    if (!active) return
    const id = job?.id || readPersistedLinkImportJobId()
    if (!id) return
    if (job && job.status !== 'queued' && job.status !== 'running' && !resuming) return

    let stopped = false
    const tick = async () => {
      try {
        const next = await fetchJobById(id)
        if (stopped) return
        if (!next) {
          const activeJob = await fetchActiveJob()
          if (stopped) return
          if (activeJob) handleJobSnapshot(activeJob)
          else {
            persistJobId(null)
            setResuming(false)
            setJob(null)
          }
          return
        }
        handleJobSnapshot(next)
      } catch (err) {
        if (stopped) return
        setError(err instanceof Error ? err.message : 'Could not refresh import status')
      }
    }

    void tick()
    const timer = window.setInterval(() => void tick(), 2000)
    return () => {
      stopped = true
      window.clearInterval(timer)
    }
  }, [active, job, resuming, fetchJobById, fetchActiveJob, handleJobSnapshot])

  const submit = async () => {
    const trimmed = url.trim()
    if (!trimmed) {
      setError('Paste a video link first.')
      return
    }
    if (detected === 'unknown') {
      setError('Use a link from YouTube, Instagram, TikTok, or Facebook.')
      return
    }
    setError(null)
    setSubmitting(true)
    try {
      const res = await adminFetch('/api/social-scheduling/media/import-link', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: trimmed }),
      })
      const json = await res.json().catch(() => ({} as { error?: string; job?: JobPublic }))
      if (!res.ok || !json.job) {
        throw new Error(typeof json.error === 'string' ? json.error : `Import failed (${res.status})`)
      }
      handleJobSnapshot(json.job)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Import failed')
      setJob(null)
      setResuming(false)
      persistJobId(null)
    } finally {
      setSubmitting(false)
    }
  }

  const pasteFromClipboard = async () => {
    if (disabled || locked) return
    setError(null)
    try {
      const text = (await navigator.clipboard.readText()).trim()
      if (!text) {
        setError('Clipboard is empty.')
        return
      }
      setUrl(text)
      const plat = detectSocialLinkPlatform(text)
      if (plat !== 'unknown') setHintPlatform(plat)
      inputRef?.current?.focus()
    } catch {
      setError('Could not read clipboard — paste with ⌘V instead.')
    }
  }

  const dismissFailed = () => {
    setJob(null)
    setError(null)
    setResuming(false)
    persistJobId(null)
  }

  const showProgress = locked && (job || resuming)
  const leftPlatform = detected !== 'unknown' ? detected : hintPlatform !== 'unknown' ? hintPlatform : null

  return (
    <section
      className="relative overflow-hidden rounded-2xl border border-white/[0.08] bg-[#18181b]/90 shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]"
      aria-label="Import video from link"
    >
      <div className="pointer-events-none absolute inset-x-4 top-0 h-px bg-gradient-to-r from-transparent via-[#7c5cff]/35 to-transparent" />

      <div className="p-3 sm:p-3.5">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#7c5cff]/25 to-[#7c5cff]/5 text-[#c4b5fd] ring-1 ring-inset ring-white/[0.06]">
              <LinkGlyph />
            </span>
            <div className="min-w-0">
              <p className="text-[13px] font-semibold tracking-tight text-white">Import from link</p>
              <p className="truncate text-[11px] text-white/42">
                Video, caption &amp; trim — keeps running if you close the app
              </p>
            </div>
          </div>
          <AnimatePresence>
            {locked ? (
              <motion.span
                initial={{ opacity: 0, scale: 0.92 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.92 }}
                className="shrink-0 rounded-full bg-[#7c5cff]/20 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-[#d4c4ff]"
              >
                Working
              </motion.span>
            ) : null}
          </AnimatePresence>
        </div>

        <div className="mt-2.5 flex flex-wrap gap-1.5" role="list" aria-label="Supported platforms">
          {SUPPORTED_PLATFORMS.map((platform) => {
            const activeChip =
              detected === platform || (detected === 'unknown' && hintPlatform === platform)
            return (
              <button
                key={platform}
                type="button"
                role="listitem"
                disabled={disabled || locked}
                onClick={() => {
                  setHintPlatform((prev) => (prev === platform ? 'unknown' : platform))
                  inputRef?.current?.focus()
                }}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-1 text-[10px] font-medium transition-colors disabled:opacity-45 ${
                  activeChip
                    ? 'border-[#7c5cff]/50 bg-[#7c5cff]/15 text-[#e9e0ff]'
                    : 'border-white/[0.08] bg-white/[0.03] text-white/55 hover:border-white/15 hover:bg-white/[0.06] hover:text-white/80'
                }`}
              >
                <PlatformBadgeIcon platform={platform} size={16} rounded="lg" />
                {platformLabel(platform)}
              </button>
            )
          })}
        </div>

        <motion.div
          layout
          className={`mt-3 flex items-stretch gap-1 rounded-xl border p-1 transition-[border-color,box-shadow,background-color] duration-200 ${
            focused
              ? 'border-[#7c5cff]/55 bg-black/35 shadow-[0_0_0_3px_rgba(124,92,255,0.12)]'
              : 'border-white/[0.1] bg-black/25'
          } ${disabled || locked ? 'opacity-60' : ''}`}
        >
          <span className="flex w-9 shrink-0 items-center justify-center text-white/35" aria-hidden>
            {leftPlatform ? (
              <PlatformBadgeIcon platform={leftPlatform} size={22} rounded="lg" />
            ) : (
              <LinkGlyph className="h-[17px] w-[17px]" />
            )}
          </span>

          <label className="sr-only" htmlFor="paste-video-url">
            Video URL
          </label>
          <input
            ref={inputRef}
            id="paste-video-url"
            type="url"
            inputMode="url"
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            disabled={disabled || locked}
            value={url}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onChange={(e) => {
              setUrl(e.target.value)
              setError(null)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                if (!locked && !disabled && canImport) void submit()
              }
            }}
            onPaste={(e) => {
              const text = e.clipboardData.getData('text')
              const plat = detectSocialLinkPlatform(text)
              if (plat !== 'unknown') setHintPlatform(plat)
            }}
            placeholder={placeholder}
            className="min-w-0 flex-1 bg-transparent py-2.5 text-[13px] text-white outline-none placeholder:text-white/28 sm:text-sm"
          />

          <button
            type="button"
            disabled={disabled || locked}
            onClick={() => void pasteFromClipboard()}
            title="Paste from clipboard"
            className="flex size-9 shrink-0 items-center justify-center rounded-lg text-white/45 transition hover:bg-white/[0.06] hover:text-white/85 disabled:pointer-events-none"
            aria-label="Paste from clipboard"
          >
            <svg className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24" aria-hidden>
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2"
              />
            </svg>
          </button>

          <button
            type="button"
            disabled={disabled || locked || !canImport}
            onClick={() => void submit()}
            className={`inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg px-3.5 text-[13px] font-semibold transition-all sm:px-4 ${
              canImport && !locked && !disabled
                ? 'bg-[#7c5cff] text-white shadow-lg shadow-[#7c5cff]/25 hover:bg-[#6d4fff] active:scale-[0.98]'
                : 'bg-white/[0.07] text-white/35'
            } disabled:cursor-not-allowed`}
          >
            {locked ? (
              <>
                <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/25 border-t-white" aria-hidden />
                <span className="hidden sm:inline">Importing</span>
              </>
            ) : (
              <>
                <span className="sm:hidden">Go</span>
                <span className="hidden sm:inline">Import</span>
                <svg className="hidden h-3.5 w-3.5 sm:block" fill="none" stroke="currentColor" strokeWidth={2.5} viewBox="0 0 24 24" aria-hidden>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M13 7l5 5m0 0l-5 5m5-5H6" />
                </svg>
              </>
            )}
          </button>
        </motion.div>

        <AnimatePresence mode="wait">
          {url.trim() && detected === 'unknown' && !locked ? (
            <motion.p
              key="unknown-host"
              initial={{ opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              className="mt-2 text-[11px] text-amber-200/75"
            >
              Link host not recognized — try a public video URL from the platforms above.
            </motion.p>
          ) : null}
        </AnimatePresence>

        <AnimatePresence>
          {showProgress ? (
            <motion.div
              key="progress"
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              className="overflow-hidden"
            >
              <div className="mt-3 rounded-xl border border-[#7c5cff]/25 bg-gradient-to-b from-[#7c5cff]/12 to-[#7c5cff]/5 px-3 py-2.5">
                <div className="flex items-center gap-2 text-sm text-[#ebe6ff]">
                  <span
                    className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-white/20 border-t-[#c4b5fd]"
                    aria-hidden
                  />
                  <span className="min-w-0 flex-1 truncate font-medium">
                    {job?.progressLabel || 'Processing in background…'}
                  </span>
                  <span className="shrink-0 tabular-nums text-[11px] text-[#c4b5fd]/90">
                    {job?.progressPct ?? 5}%
                  </span>
                </div>
                <div className="mt-2 h-1 overflow-hidden rounded-full bg-black/35">
                  <motion.div
                    className="h-full rounded-full bg-gradient-to-r from-[#8b5cf6] to-[#c4b5fd]"
                    initial={{ width: 0 }}
                    animate={{
                      width: `${Math.max(6, Math.min(100, job?.progressPct ?? 5))}%`,
                    }}
                    transition={{ duration: 0.45, ease: 'easeOut' }}
                  />
                </div>
                {job?.sourceUrl ? (
                  <p className="mt-2 truncate text-[11px] text-white/45">{job.sourceUrl}</p>
                ) : (
                  <p className="mt-2 text-[11px] text-white/45">Resuming your previous import…</p>
                )}
              </div>
            </motion.div>
          ) : null}
        </AnimatePresence>

        {(job?.status === 'failed' || error) && (
          <div className="mt-3 flex items-start justify-between gap-2 rounded-xl border border-rose-400/20 bg-rose-500/12 px-3 py-2.5 text-sm text-rose-100">
            <p className="min-w-0 flex-1 text-[13px] leading-snug">{error || job?.errorMessage || 'Import failed'}</p>
            <button
              type="button"
              onClick={dismissFailed}
              className="shrink-0 rounded-lg px-2 py-1 text-xs font-medium text-rose-100/85 hover:bg-white/5"
            >
              Dismiss
            </button>
          </div>
        )}
      </div>
    </section>
  )
}