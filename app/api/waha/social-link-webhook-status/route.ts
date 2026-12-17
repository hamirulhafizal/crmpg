import { NextResponse } from 'next/server'

import {
  loadSocialLinkWebhookStatus,
  registerSocialLinkWebhookForSession,
} from '@/app/lib/social-content/link-import-webhook-status'
import { requireUserApi } from '@/app/lib/auth/require-user'
import { isWhatsAppConfigured } from '@/app/lib/whatsapp/resolve'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  const auth = await requireUserApi(request)
  if (!auth.ok) return auth.response

  if (!(await isWhatsAppConfigured({ userId: auth.user.id }))) {
    return NextResponse.json({ error: 'WhatsApp integration is not configured' }, { status: 503 })
  }

  try {
    const status = await loadSocialLinkWebhookStatus(auth.user.id)
    return NextResponse.json(status)
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : 'Failed to load webhook status'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}

export async function POST(request: Request) {
  const auth = await requireUserApi(request)
  if (!auth.ok) return auth.response

  if (!(await isWhatsAppConfigured({ userId: auth.user.id }))) {
    return NextResponse.json({ error: 'WhatsApp integration is not configured' }, { status: 503 })
  }

  try {
    const body = (await request.json().catch(() => ({}))) as { sessionName?: string }
    const sessionName = (body.sessionName || '').trim()
    if (!sessionName) {
      return NextResponse.json({ error: 'sessionName is required' }, { status: 400 })
    }

    const session = await registerSocialLinkWebhookForSession(auth.user.id, sessionName)
    return NextResponse.json({ ok: true, session })
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : 'Failed to register webhook'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}