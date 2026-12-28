'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import { Icon } from '@/components/Icon'

type Mode = { kind: 'loading' } | { kind: 'verify'; factorId: string } | { kind: 'enroll'; factorId: string; qr: string; secret: string } | { kind: 'error'; message: string }

// Second step for administrators: set up an authenticator app once, then enter its 6-digit code at every sign-in.
export default function MfaForm() {
  const router = useRouter()
  const supabase = createClient()
  const [mode, setMode] = useState<Mode>({ kind: 'loading' })
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const started = useRef(false)

  useEffect(() => {
    if (started.current) return // in development React runs effects twice; enroll only once
    started.current = true
    ;(async () => {
      const { data, error: err } = await supabase.auth.mfa.listFactors()
      if (err || !data) return setMode({ kind: 'error', message: 'Could not load your second step. Refresh the page.' })
      const verified = data.totp[0]
      if (verified) return setMode({ kind: 'verify', factorId: verified.id })
      // an earlier setup that was never finished is thrown away and started again
      for (const f of data.all.filter((x) => x.factor_type === 'totp' && x.status === 'unverified')) await supabase.auth.mfa.unenroll({ factorId: f.id })
      const en = await supabase.auth.mfa.enroll({ factorType: 'totp' })
      if (en.error || !en.data) return setMode({ kind: 'error', message: en.error?.message ?? 'Could not start the setup. Refresh the page.' })
      setMode({ kind: 'enroll', factorId: en.data.id, qr: en.data.totp.qr_code, secret: en.data.totp.secret })
    })()
  }, [supabase])

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (mode.kind !== 'verify' && mode.kind !== 'enroll') return
    setBusy(true)
    setError(null)
    const ch = await supabase.auth.mfa.challenge({ factorId: mode.factorId })
    const vf = ch.error ? null : await supabase.auth.mfa.verify({ factorId: mode.factorId, challengeId: ch.data.id, code: code.trim() })
    if (!vf || vf.error) {
      setError(ch.error ? 'Could not check the code. Try again.' : 'That code is wrong or has expired. Use the newest code from your app.')
      setCode('')
      setBusy(false)
      return
    }
    router.push('/admin')
    router.refresh()
  }

  const ready = mode.kind === 'verify' || mode.kind === 'enroll'
  return (
    <div className="card space-y-4 p-6">
      <div className="flex items-center gap-2">
        <Icon name="lock" size={20} />
        <h1 className="font-[family-name:var(--font-display)] text-3xl leading-tight">Two-step sign-in</h1>
      </div>
      {mode.kind === 'loading' && <p className="text-muted">Loading…</p>}
      {mode.kind === 'error' && <p role="alert" className="text-sm font-medium text-[#b42a2a]">{mode.message}</p>}
      {mode.kind === 'enroll' && (
        <div className="space-y-3 text-sm">
          <p>Administrators must use an authenticator app. Set it up once:</p>
          <ol className="list-decimal space-y-1 pl-5">
            <li>Install Google Authenticator, Microsoft Authenticator or Authy on your phone.</li>
            <li>Scan this code with the app.</li>
            <li>Type the 6-digit number the app shows.</li>
          </ol>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={mode.qr} alt="QR code to add this account to your authenticator app" width={180} height={180} className="mx-auto rounded-lg border border-rule bg-white p-2" />
          <p className="text-xs text-muted">Cannot scan? Enter this key in the app: <span className="select-all break-all font-mono text-ink">{mode.secret}</span></p>
        </div>
      )}
      {mode.kind === 'verify' && <p className="text-sm">Open your authenticator app and type the 6-digit code for Face Attendance.</p>}
      {ready && (
        <form onSubmit={submit} className="space-y-3">
          <label className="block text-sm font-medium">6-digit code
            <input className="field mt-1.5 w-full text-center text-2xl tracking-[0.4em]" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} required autoFocus />
          </label>
          {error && <p role="alert" className="text-sm font-medium text-[#b42a2a]">{error}</p>}
          <button disabled={busy || code.length !== 6} className="btn-primary w-full">{busy ? 'Checking…' : mode.kind === 'enroll' ? 'Turn on and continue' : 'Verify and continue'}</button>
        </form>
      )}
    </div>
  )
}
