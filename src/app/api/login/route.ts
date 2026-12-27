import { NextResponse } from 'next/server'
import { createAdminClient, createClient } from '@/lib/supabase/server'

const WINDOW_MINUTES = 15
const MAX_PER_EMAIL = 5
const MAX_PER_ADDRESS = 30 // higher: a whole lab can share one address

// Signs in on the server so repeated wrong passwords can be counted and stopped. After 5 failures for one email
// (or 30 from one address) in 15 minutes, sign-in is refused until the window passes, whatever the password is.
export async function POST(request: Request) {
  const { email, password } = await request.json().catch(() => ({}))
  if (typeof email !== 'string' || typeof password !== 'string' || email.length > 254 || password.length > 200 || !email.includes('@')) {
    return NextResponse.json({ error: 'Enter your email and password.' }, { status: 400 })
  }
  const key = email.trim().toLowerCase()
  const ip = (request.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() || 'unknown'
  const db = createAdminClient()
  const since = new Date(Date.now() - WINDOW_MINUTES * 60000).toISOString()
  const failures = (col: 'email' | 'ip', value: string) =>
    db.from('login_attempts').select('id', { count: 'exact', head: true }).eq(col, value).eq('ok', false).gte('at', since)
  const [byEmail, byIp] = await Promise.all([failures('email', key), failures('ip', ip)])
  if ((byEmail.count ?? 0) >= MAX_PER_EMAIL || (byIp.count ?? 0) >= MAX_PER_ADDRESS) {
    return NextResponse.json({ error: `Too many failed attempts. Wait ${WINDOW_MINUTES} minutes and try again.` }, { status: 429 })
  }

  const supabase = await createClient()
  const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password })
  if (error) {
    await db.from('login_attempts').insert({ email: key, ip, ok: false })
    const left = Math.max(0, MAX_PER_EMAIL - 1 - (byEmail.count ?? 0))
    const hint = left > 0 ? ` ${left} attempt${left === 1 ? '' : 's'} left before a ${WINDOW_MINUTES}-minute lock.` : ` Sign-in is now locked for ${WINDOW_MINUTES} minutes.`
    // a plain wrong password; anything else (network, server) is not the user's fault
    if (error.status && error.status >= 500) return NextResponse.json({ error: 'The sign-in service is busy. Try again.' }, { status: 503 })
    return NextResponse.json({ error: `Wrong email or password.${hint}` }, { status: 401 })
  }
  await db.from('login_attempts').insert({ email: key, ip, ok: true })
  await db.from('login_attempts').delete().eq('email', key).eq('ok', false) // a good sign-in clears the count
  await db.from('login_attempts').delete().lt('at', new Date(Date.now() - 30 * 86400000).toISOString()) // keep 30 days
  return NextResponse.json({ ok: true })
}
