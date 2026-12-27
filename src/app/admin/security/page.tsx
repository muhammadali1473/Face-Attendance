import { Suspense } from 'react'
import { connection } from 'next/server'
import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { getViewer, HOME } from '@/lib/roles'
import SectionNav from '@/components/SectionNav'
import PageSkeleton from '@/components/PageSkeleton'

type Entry = { id: number; at: string; actor: string | null; action: string; subject: string | null; detail: Record<string, unknown> }

const LABEL: Record<string, string> = {
  'attendance.manual': 'Marked by hand',
  'attendance.change': 'Attendance changed',
  'attendance.delete': 'Attendance deleted',
  'course.create': 'Course created',
  'course.teacher': 'Course teacher changed',
  'course.delete': 'Course deleted',
  'role.change': 'Role changed',
  'teacher.create': 'Teacher added',
}
const WHEN = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit', timeZone: 'Asia/Karachi' })
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const COURSE_ACTIONS = new Set(['course.create', 'course.teacher', 'course.delete'])

function hoursAgo(h: number): string {
  return new Date(Date.now() - h * 3600000).toISOString()
}

// Emails with 5 or more failures whose latest failure is inside the 15-minute lock window.
function lockedNow(list: [string, { n: number; last: string }][]): number {
  const cutoff = Date.now() - 15 * 60000
  return list.filter(([, r]) => r.n >= 5 && new Date(r.last).getTime() > cutoff).length
}

async function Panel(): Promise<React.ReactNode> {
  await connection()
  const v = await getViewer()
  if (!v) redirect('/login?next=/admin/security')
  if (v.role !== 'admin') redirect(HOME[v.role])
  const supabase = await createClient()
  const dayAgo = hoursAgo(24)
  const [{ data: log }, { data: attempts }, { data: people }] = await Promise.all([
    supabase.from('audit_log').select('id,at,actor,action,subject,detail').order('at', { ascending: false }).limit(200),
    supabase.from('login_attempts').select('email,ip,ok,at').gte('at', dayAgo).order('at', { ascending: false }).limit(1000),
    supabase.from('profiles').select('id,full_name,roll_no'),
  ])
  const who = new Map((people ?? []).map((p) => [p.id, p.full_name || p.roll_no || 'Unnamed']))
  const name = (id: string | null) => (id ? who.get(id) ?? 'Deleted user' : 'System')
  const entries = (log ?? []) as Entry[]

  const detail = (e: Entry): string => {
    const d = e.detail
    switch (e.action) {
      case 'attendance.manual': return `set ${String(d.status)}${d.note ? ` (${String(d.note)})` : ''}`
      case 'attendance.change': return `${String(d.from)} to ${String(d.to)} (${String(d.method)})`
      case 'attendance.delete': return `was ${String(d.status)}`
      case 'course.create': case 'course.delete': return `${String(d.code)} ${String(d.name)}`
      case 'course.teacher': return `${String(d.code)}: ${name((d.from as string) ?? null)} to ${name((d.to as string) ?? null)}`
      case 'role.change': return `${String(d.from ?? 'none')} to ${String(d.to)}`
      case 'teacher.create': return String(d.name ?? '')
      default: return ''
    }
  }
  const subject = (e: Entry) => (e.subject && UUID.test(e.subject) && !COURSE_ACTIONS.has(e.action) ? name(e.subject) : '')

  const rows = attempts ?? []
  const failed = rows.filter((a) => !a.ok)
  const byEmail = new Map<string, { n: number; last: string; ips: Set<string> }>()
  for (const a of failed) {
    const r = byEmail.get(a.email) ?? { n: 0, last: a.at, ips: new Set<string>() }
    r.n += 1
    if (a.ip) r.ips.add(a.ip)
    byEmail.set(a.email, r)
  }
  const suspicious = [...byEmail.entries()].sort((a, b) => b[1].n - a[1].n)

  return (
    <div className="space-y-8">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          { label: 'Sign-ins, last 24 h', value: rows.filter((a) => a.ok).length },
          { label: 'Failed sign-ins, last 24 h', value: failed.length, warn: true },
          { label: 'Locked now (5+ failures)', value: lockedNow(suspicious), warn: true },
          { label: 'Logged changes shown', value: entries.length },
        ].map((k) => (
          <div key={k.label} className="card p-3">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted">{k.label}</p>
            <p className="mt-1 font-[family-name:var(--font-display)] text-3xl leading-none tabular-nums" style={{ color: k.warn && k.value > 0 ? '#b42a2a' : undefined }}>{k.value}</p>
          </div>
        ))}
      </div>

      <section aria-label="Failed sign-ins">
        <h2 className="font-[family-name:var(--font-display)] text-2xl leading-tight">Failed sign-ins (last 24 hours)</h2>
        <p className="mt-1 text-sm text-muted">Five wrong passwords for one email in 15 minutes locks that email for 15 minutes.</p>
        {suspicious.length === 0 ? <p className="mt-2 text-sm text-muted">No failed sign-ins.</p> : (
          <div className="card mt-2 overflow-x-auto">
            <table className="w-full min-w-max text-sm">
              <thead><tr className="border-b border-rule text-left"><th className="px-3 py-2">Email</th><th className="px-3 py-2 text-right">Failures</th><th className="px-3 py-2">Last attempt</th><th className="px-3 py-2">Addresses</th></tr></thead>
              <tbody>
                {suspicious.map(([email, r]) => (
                  <tr key={email} className="border-b border-rule last:border-0">
                    <td className="px-3 py-2 font-semibold">{email}</td>
                    <td className="px-3 py-2 text-right font-bold tabular-nums" style={{ color: r.n >= 5 ? '#b42a2a' : undefined }}>{r.n}</td>
                    <td className="whitespace-nowrap px-3 py-2">{WHEN.format(new Date(r.last))}</td>
                    <td className="px-3 py-2 text-muted">{[...r.ips].join(', ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section aria-label="Audit log">
        <h2 className="font-[family-name:var(--font-display)] text-2xl leading-tight">Audit log</h2>
        <p className="mt-1 text-sm text-muted">Every hand-made attendance change, deleted mark, course change and role change. Entries cannot be edited or deleted by anyone through the app.</p>
        {entries.length === 0 ? <p className="mt-2 text-sm text-muted">Nothing has been logged yet.</p> : (
          <div className="card mt-2 overflow-x-auto">
            <table className="w-full min-w-max text-sm">
              <thead><tr className="border-b border-rule text-left"><th className="px-3 py-2">When</th><th className="px-3 py-2">Who</th><th className="px-3 py-2">What</th><th className="px-3 py-2">About</th><th className="px-3 py-2">Details</th></tr></thead>
              <tbody>
                {entries.map((e) => (
                  <tr key={e.id} className="border-b border-rule last:border-0">
                    <td className="whitespace-nowrap px-3 py-2 tabular-nums">{WHEN.format(new Date(e.at))}</td>
                    <td className="whitespace-nowrap px-3 py-2 font-semibold">{name(e.actor)}</td>
                    <td className="whitespace-nowrap px-3 py-2">{LABEL[e.action] ?? e.action}</td>
                    <td className="whitespace-nowrap px-3 py-2">{subject(e)}</td>
                    <td className="px-3 py-2 text-muted">{detail(e)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  )
}

export default function SecurityPage() {
  return (
    <main className="flex-1">
      <div className="mx-auto w-full max-w-6xl px-4 pb-4">
        <h1 className="font-[family-name:var(--font-display)] text-4xl leading-tight sm:text-5xl">Security</h1>
        <div className="mt-3"><SectionNav admin /></div>
      </div>
      <div className="mx-auto w-full max-w-6xl px-4 pb-16 pt-2">
        <Suspense fallback={<PageSkeleton />}>
          <Panel />
        </Suspense>
      </div>
    </main>
  )
}
