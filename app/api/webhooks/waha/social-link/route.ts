import { after, NextResponse } from 'next/server'

import { processLinkImportJob } from '@/app/lib/social-content/link-import-jobs'
import {
  handleWahaSocialLinkWebhook,
  parseWahaInboundBody,
  verifySocialLinkWahaWebhook,
} from '@/app/lib/social-content/link-import-whatsapp'

export const runtime = 'nodejs'
export const maxDuration = 300
export const dynamic = 'force-dynamic'

export async function GET() {
  return NextResponse.json({
    ok: true,
    feature: 'social-link-import-whatsapp',
  })
}

export async function POST(request: Request) {
  if (!(await verifySocialLinkWahaWebhook(request))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  let raw: unknown
  try {
    raw = await request.json()
  } catch {
    return NextResponse.json({ ok: true, ignored: 'invalid json' })
  }

  const envelope = parseWahaInboundBody(raw)
  if (!envelope) {
    return NextResponse.json({ ok: true, ignored: 'empty envelope' })
  }

  after(async () => {
    try {
      const result = await handleWahaSocialLinkWebhook(envelope)
      if (result?.jobId) {
        await processLinkImportJob(result.jobId)
      }
    } catch (err) {
      console.error('[webhooks/waha/social-link]', err)
    }
  })

  return NextResponse.json({ ok: true })
}