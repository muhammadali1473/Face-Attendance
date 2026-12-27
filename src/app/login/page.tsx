'use client'

import { Suspense, useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { Icon, Logo } from '@/components/Icon'
import { STUDENT_PORTAL, TEACHER_SIGNUP } from '@/lib/features'

const CAN_SIGN_UP = STUDENT_PORTAL || TEACHER_SIGNUP

class TimedOut extends Error {}

// Gives up after `ms`; onTimeout can cancel the request that is still running (an aborted fetch stops for real).
function withTimeout<T>(p: PromiseLike<T>, ms = 20000, onTimeout?: () => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { onTimeout?.(); reject(new TimedOut('timeout')) }, ms)
    Promise.resolve(p).then((v) => { clearTimeout(t); resolve(v) }, (e) => { clearTimeout(t); reject(e) })
  })
}

function LoginForm() {
  const router = useRouter()
  const params = useSearchParams()
  const [mode, setMode] = useState<'signin' | 'signup'>(CAN_SIGN_UP && params.get('mode') === 'signup' ? 'signup' : 'signin')
  const [fullName, setFullName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [stage, setStage] = useState('')

  // Warm up the page we land on so the last step after signing in is quick.
  useEffect(() => { router.prefetch('/') }, [router])

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setLoading(true)
    setError(null)
    let step: 'signup' | 'signin' = 'signin'
    try {
      if (mode === 'signup') {
        step = 'signup'
        setStage('Creating your account…')
        const abort = new AbortController()
        const res = await withTimeout(fetch('/api/signup', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email, password, fullName }),
          signal: abort.signal,
        }), 20000, () => abort.abort())
        if (!res.ok) {
          setError((await res.json().catch(() => ({}))).error ?? 'Sign up failed')
          setLoading(false)
          return
        }
      }
      step = 'signin'
      setStage(mode === 'signup' ? 'Signing you in…' : 'Signing in…')
      // signed in by the server, which counts wrong passwords and locks sign-in after too many
      const abort = new AbortController()
      const res = await withTimeout(fetch('/api/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password }),
        signal: abort.signal,
      }), 20000, () => abort.abort())
      if (!res.ok) {
        setError((await res.json().catch(() => ({}))).error ?? 'Could not sign in. Try again.')
        setLoading(false)
        return
      }
    } catch (e) {
      // A hung or failed request must not leave the button stuck on "Please wait".
      const slow = e instanceof TimedOut || (e instanceof DOMException && e.name === 'AbortError')
      setError(slow
        ? step === 'signup' ? 'Creating the account is taking too long. It may have been created, so try signing in.' : 'Signing in is taking too long. Check your connection and try again.'
        : 'Something went wrong. Check your connection and try again.')
      setLoading(false)
      return
    }
    setStage('Opening your classes…')
    const next = params.get('next')
    router.push(next && next.startsWith('/') && !next.startsWith('//') ? next : '/')
    router.refresh()
  }

  const input = 'field mt-1.5 w-full'
  return (
    <div className="card grid w-full max-w-3xl overflow-hidden md:grid-cols-[1fr_1.1fr]">
      <div className="hidden flex-col justify-between bg-midnight p-8 text-[#f3faf8] md:flex">
        <Logo size={44} />
        <div>
          <p className="font-[family-name:var(--font-display)] text-4xl leading-tight">Look at the camera. You are present.</p>
          <p className="mt-3 text-sm leading-relaxed text-[#b7d4cf]">Attendance for UET Mardan classes, taken by the teacher&apos;s camera. No roll calls or sign-in sheets.</p>
        </div>
      </div>
      <form onSubmit={submit} className="space-y-4 p-7 md:p-9">
        <h1 className="font-[family-name:var(--font-display)] text-4xl leading-none">{mode === 'signin' ? 'Welcome back' : 'Create your teacher account'}</h1>
        {mode === 'signup' && (
          <label className="block text-sm font-medium">Full name
            <input className={input} value={fullName} onChange={(e) => setFullName(e.target.value)} required />
          </label>
        )}
        <label className="block text-sm font-medium">Email
          <input className={input} type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </label>
        <label className="block text-sm font-medium">Password
          <span className="relative mt-1.5 block">
            <input className="field w-full pr-20" type={showPassword ? 'text' : 'password'} minLength={mode === 'signup' ? 8 : undefined} value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete={mode === 'signin' ? 'current-password' : 'new-password'} />
            <button type="button" onClick={() => setShowPassword((v) => !v)} aria-pressed={showPassword} aria-label={showPassword ? 'Hide password' : 'Show password'} className="absolute inset-y-0 right-1.5 flex items-center rounded-full px-3 text-sm font-semibold text-muted hover:text-ink">
              {showPassword ? 'Hide' : 'Show'}
            </button>
          </span>
        </label>
        {error && <p role="alert" className="text-sm font-medium text-[#b42a2a]">{error}</p>}
        <button disabled={loading} className="btn-primary btn-lg btn-block">
          {loading ? stage || 'Please wait' : mode === 'signin' ? 'Sign in' : 'Create account'}
          {!loading && <Icon name="arrow" size={16} />}
        </button>
        {CAN_SIGN_UP && (
          <button type="button" onClick={() => { setMode(mode === 'signin' ? 'signup' : 'signin'); setError(null) }} className="btn-link w-full justify-center">
            {mode === 'signin' ? 'New teacher? Create an account' : 'Already have an account? Sign in'}
          </button>
        )}
        <p className="text-center text-xs text-muted">{mode === 'signup' ? 'After you sign up, you can create your own courses and register your students.' : 'New teachers can create an account and add their own courses.'}</p>
        <Link href="/" className="block text-center text-sm text-muted hover:text-ink">Back to home</Link>
      </form>
    </div>
  )
}

export default function LoginPage() {
  return (
    <main className="flex flex-1 items-center justify-center px-4 py-8">
      <Suspense fallback={null}>
        <LoginForm />
      </Suspense>
    </main>
  )
}
