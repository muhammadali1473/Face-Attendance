import { Suspense } from 'react'
import Link from 'next/link'
import { connection } from 'next/server'
import { notFound, redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { getSettings } from '@/lib/settings'
import { getViewer, HOME } from '@/lib/roles'
import { Icon } from '@/components/Icon'
import { clock, dayKey, isDayKey, longDate, shiftDay, STATUS_COLOR, tally, todayKey, type Status } from '@/lib/stats'
import PageSkeleton from '@/components/PageSkeleton'
import StartClassButton from '@/components/StartClassButton'
import AutoRefresh from '@/components/AutoRefresh'
import { closeOverdue } from '@/lib/sessions'

type SP = { from?: string; to?: string; year?: string; range?: string; term?: string }
type Slot = { weekday: number; start_time: string; minutes: number }
type Sess = { id: string; starts_at: string; ends_at: string | null; status: string }

const MARK: Record<Status, string> = { present: 'P', late: 'L', absent: 'A' }
const WEEKDAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTH = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'Asia/Karachi' })
const COL_DATE = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Karachi' })
const ROW_DATE = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Karachi' })

// "09:00" + 90 minutes -> "10:30 AM"
function span(start: string, minutes: number): string {
  const [h, m] = start.split(':').map(Number)
  const at = (t: number) => {
    const hh = Math.floor(t / 60) % 24
    return `${hh % 12 || 12}:${String(t % 60).padStart(2, '0')} ${hh < 12 ? 'AM' : 'PM'}`
  }
  return `${at(h * 60 + m)} – ${at(h * 60 + m + minutes)}`
}

function weekdayOf(key: string): number {
  return new Date(`${key}T12:00:00+05:00`).getUTCDay()
}

// The period being looked at: a custom range, one calendar year, this month, the last 30 days, or everything.
function resolveRange(sp: SP, today: string, term: { name: string; starts_on: string; ends_on: string } | null): { from: string | null; to: string | null; label: string } {
  if (term && !isDayKey(sp.from) && !isDayKey(sp.to)) return { from: term.starts_on, to: term.ends_on, label: term.name }
  if (isDayKey(sp.from) || isDayKey(sp.to)) {
    const from = isDayKey(sp.from) ? sp.from : null
    const to = isDayKey(sp.to) ? sp.to : null
    return { from, to, label: `${from ? longDate(from) : 'the beginning'} to ${to ? longDate(to) : 'today'}` }
  }
  if (sp.year && /^\d{4}$/.test(sp.year)) return { from: `${sp.year}-01-01`, to: `${sp.year}-12-31`, label: sp.year }
  if (sp.range === 'month') return { from: `${today.slice(0, 7)}-01`, to: today, label: 'this month' }
  if (sp.range === '30') return { from: shiftDay(today, -29), to: today, label: 'the last 30 days' }
  return { from: null, to: null, label: 'all time' }
}

async function Report({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<SP> }): Promise<React.ReactNode> {
  await connection()
  const { id } = await params
  const sp = await searchParams
  const v = await getViewer()
  if (!v) redirect(`/login?next=/teacher/course/${id}`)
  if (v.role === 'student') redirect(HOME.student)
  const supabase = await createClient()
  const [{ passMark }] = await Promise.all([getSettings(), closeOverdue(supabase)])
  const today = todayKey()

  const [{ data: course }, { data: roster }, { data: allSessions }, { data: slotRows }] = await Promise.all([
    supabase.from('courses').select('id,code,name,kind,room,term:terms(id,name,starts_on,ends_on),teacher:profiles!courses_teacher_id_fkey(full_name)').eq('id', id).maybeSingle(),
    supabase.from('enrollments').select('profiles(id,full_name,roll_no,student_code)').eq('course_id', id),
    supabase.from('class_sessions').select('id,starts_at,ends_at,status').eq('course_id', id).order('starts_at', { ascending: true }).limit(2000),
    supabase.from('course_slots').select('weekday,start_time,minutes').eq('course_id', id),
  ])
  if (!course) notFound()

  const slots = ((slotRows ?? []) as Slot[]).sort((a, b) => a.weekday - b.weekday || a.start_time.localeCompare(b.start_time))
  const sessionsAll = (allSessions ?? []) as Sess[]
  const years = [...new Set(sessionsAll.map((s) => dayKey(s.starts_at).slice(0, 4)))].sort().reverse()
  const courseTerm = (course.term as unknown as { id: string; name: string; starts_on: string; ends_on: string } | null) ?? null
  const { data: termList } = await supabase.from('terms').select('id,name,starts_on,ends_on').order('starts_on', { ascending: false })
  const chosen = (termList ?? []).find((t) => t.id === sp.term) ?? null
  const range = resolveRange(sp, today, chosen)
  const inRange = sessionsAll.filter((s) => {
    const d = dayKey(s.starts_at)
    return (!range.from || d >= range.from) && (!range.to || d <= range.to)
  })
  const held = inRange.filter((s) => s.status === 'closed')
  const openNow = sessionsAll.find((s) => s.status === 'open') ?? null

  // attendance for the classes in this period, read in pages (the API returns at most 1000 rows per request)
  const ids = inRange.map((s) => s.id)
  const att: { session_id: string; student_id: string; status: Status }[] = []
  for (let i = 0; i < ids.length; i += 150) {
    const chunk = ids.slice(i, i + 150)
    for (let from = 0; ; from += 1000) {
      const { data } = await supabase.from('attendance').select('session_id,student_id,status').in('session_id', chunk).range(from, from + 999)
      att.push(...((data ?? []) as typeof att))
      if (!data || data.length < 1000) break
    }
  }
  const cell = new Map(att.map((a) => [`${a.session_id}:${a.student_id}`, a.status]))
  const perSession = new Map<string, { present: number; late: number; absent: number }>()
  for (const a of att) {
    const t = perSession.get(a.session_id) ?? { present: 0, late: 0, absent: 0 }
    t[a.status] += 1
    perSession.set(a.session_id, t)
  }

  const students = (roster ?? [])
    .flatMap((r) => (r.profiles ? [r.profiles as unknown as { id: string; full_name: string; roll_no: string | null; student_code: string | null }] : []))
    .sort((a, b) => a.full_name.localeCompare(b.full_name))
  const rows = students.map((s) => {
    const marks = held.map((x) => cell.get(`${x.id}:${s.id}`))
    return { s, marks, t: tally(marks.filter((m): m is Status => !!m)) }
  })
  const low = rows.filter((r) => r.t.pct !== null && r.t.pct < passMark)
  const graded = rows.filter((r) => r.t.pct !== null)
  const average = graded.length ? Math.round(graded.reduce((n, r) => n + (r.t.pct ?? 0), 0) / graded.length) : null

  // today's timetable and the next class
  const todaySlots = slots.filter((s) => s.weekday === weekdayOf(today))
  let next: { day: string; slot: Slot } | null = null
  if (slots.length) {
    const nowMin = Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Karachi' }).format(new Date()).replace(':', '')) // hhmm
    for (let d = 0; d < 8 && !next; d++) {
      const day = shiftDay(today, d)
      for (const s of slots.filter((x) => x.weekday === weekdayOf(day))) {
        const hhmm = Number(s.start_time.slice(0, 5).replace(':', ''))
        if (d > 0 || hhmm > nowMin) { next = { day, slot: s }; break }
      }
    }
  }

  // month banners above the date columns
  const months: { label: string; span: number }[] = []
  for (const x of held) {
    const label = MONTH.format(new Date(x.starts_at))
    if (months.at(-1)?.label === label) months.at(-1)!.span += 1
    else months.push({ label, span: 1 })
  }

  const chip = (href: string, text: string, on: boolean) => (
    <Link key={text} href={href} scroll={false} aria-current={on ? 'true' : undefined} className={`rounded-full border px-3 py-1 text-sm font-semibold ${on ? 'border-ink bg-ink text-white' : 'border-rule text-muted hover:text-ink'}`}>{text}</Link>
  )
  const base = `/teacher/course/${course.id}`
  const none = !sp.from && !sp.to && !sp.year && !sp.range && !chosen

  return (
    <div className="space-y-6">
      <AutoRefresh />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-[family-name:var(--font-display)] text-4xl leading-tight sm:text-5xl">{course.name}</h1>
          <p className="mt-1 text-muted">{course.kind === 'lab' ? 'Lab' : 'Theory'} · {course.code}{course.room ? ` · Room ${course.room}` : ''}{courseTerm ? ` · ${courseTerm.name}` : ''} · {(course.teacher as unknown as { full_name: string } | null)?.full_name ?? 'no teacher'}</p>
        </div>
        <a href={`/api/export?course=${course.id}`} className="btn-secondary"><Icon name="download" size={15} />Download CSV</a>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="card p-4" aria-label="Today">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-muted">Today · {longDate(today)}</h2>
          {todaySlots.length > 0 ? (
            <ul className="mt-2 space-y-1 text-sm">
              {todaySlots.map((s, i) => <li key={i} className="font-semibold">{span(s.start_time.slice(0, 5), s.minutes)} <span className="font-normal text-muted">({s.minutes} min)</span></li>)}
            </ul>
          ) : (
            <p className="mt-2 text-sm text-muted">No class is scheduled today.</p>
          )}
          {next && !(next.day === today && openNow) && <p className="mt-2 text-sm text-muted">Next class: {next.day === today ? 'today' : WEEKDAY[weekdayOf(next.day)]}{next.day !== today ? `, ${longDate(next.day).split(',').slice(1).join(',').trim().replace(/ \d{4}$/, '')}` : ''} at {span(next.slot.start_time.slice(0, 5), next.slot.minutes)}</p>}
          <div className="mt-3 flex flex-wrap items-center gap-3">
            {openNow ? (
              <>
                <p className="w-full text-sm font-medium" style={{ color: '#0f8a63' }}>Class open since {clock(openNow.starts_at)}</p>
                <Link href={`/teacher/session/${openNow.id}`} className="btn-primary"><Icon name="play" size={14} />Resume class</Link>
              </>
            ) : (
              <StartClassButton courseId={course.id} />
            )}
          </div>
        </section>

        <section className="card p-4" aria-label="Weekly timetable">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-muted">Weekly timetable</h2>
          {slots.length === 0 ? (
            <p className="mt-2 text-sm text-muted">No timetable set. Ask the administrator to add the days and times in Administration.</p>
          ) : (
            <table className="mt-2 w-full text-sm">
              <tbody>
                {slots.map((s, i) => (
                  <tr key={i} className={`border-b border-rule last:border-0 ${s.weekday === weekdayOf(today) ? 'font-semibold' : ''}`}>
                    <th scope="row" className="w-28 py-1.5 pr-3 text-left font-semibold">{WEEKDAY[s.weekday]}</th>
                    <td className="py-1.5">{span(s.start_time.slice(0, 5), s.minutes)}</td>
                    <td className="py-1.5 text-right text-muted">{s.minutes} min</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>

      <section aria-label="Period" className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="mr-1 text-sm font-semibold text-muted">Period</span>
          {chip(base, 'All time', none)}
          {chip(`${base}?range=month`, 'This month', sp.range === 'month' && !sp.from && !sp.to && !sp.year)}
          {chip(`${base}?range=30`, 'Last 30 days', sp.range === '30' && !sp.from && !sp.to && !sp.year)}
          {(termList ?? []).map((t) => chip(`${base}?term=${t.id}`, `${t.name}${courseTerm?.id === t.id ? ' ·  this course' : ''}`, chosen?.id === t.id && !sp.from && !sp.to))}
          {years.map((y) => chip(`${base}?year=${y}`, y, sp.year === y && !sp.from && !sp.to))}
        </div>
        <form method="get" action={base} className="flex flex-wrap items-end gap-3 text-sm">
          <label className="block">From<input type="date" name="from" defaultValue={isDayKey(sp.from) ? sp.from : ''} className="field mt-1 block" /></label>
          <label className="block">To<input type="date" name="to" defaultValue={isDayKey(sp.to) ? sp.to : ''} className="field mt-1 block" /></label>
          <button type="submit" className="btn-secondary btn-sm">Show</button>
        </form>
      </section>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          { label: 'Students', value: String(students.length) },
          { label: `Classes held (${range.label})`, value: String(held.length) },
          { label: 'Average attendance', value: average === null ? '–' : `${average}%` },
          { label: `Below ${passMark}%`, value: String(low.length), warn: low.length > 0 },
        ].map((k) => (
          <div key={k.label} className="card p-3">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted">{k.label}</p>
            <p className="mt-1 font-[family-name:var(--font-display)] text-3xl leading-none tabular-nums" style={{ color: k.warn ? '#b42a2a' : undefined }}>{k.value}</p>
          </div>
        ))}
      </div>

      {low.length > 0 && (
        <p role="alert" className="rounded-lg border border-[#b42a2a] bg-white p-3 text-sm font-medium text-[#b42a2a]">
          Below {passMark}%: {low.map((r) => `${r.s.full_name} (${r.t.pct}%)`).join(', ')}
        </p>
      )}

      <section aria-label="Class history">
        <h2 className="font-[family-name:var(--font-display)] text-2xl leading-tight">Class history</h2>
        {inRange.length === 0 ? (
          <p className="mt-2 text-sm text-muted">No classes were held in {range.label}.</p>
        ) : (
          <div className="card mt-2 overflow-x-auto">
            <table className="w-full min-w-max text-sm">
              <thead>
                <tr className="border-b border-rule text-left">
                  <th scope="col" className="px-3 py-2">Date</th>
                  <th scope="col" className="px-3 py-2">Time</th>
                  <th scope="col" className="px-3 py-2">Status</th>
                  <th scope="col" className="px-3 py-2 text-right">Present</th>
                  <th scope="col" className="px-3 py-2 text-right">Late</th>
                  <th scope="col" className="px-3 py-2 text-right">Absent</th>
                  <th scope="col" className="px-3 py-2"><span className="sr-only">Open</span></th>
                </tr>
              </thead>
              <tbody>
                {[...inRange].reverse().map((x) => {
                  const t = perSession.get(x.id) ?? { present: 0, late: 0, absent: 0 }
                  const open = x.status === 'open'
                  return (
                    <tr key={x.id} className="border-b border-rule last:border-0">
                      <th scope="row" className="whitespace-nowrap px-3 py-2 text-left font-semibold">{ROW_DATE.format(new Date(x.starts_at))}</th>
                      <td className="whitespace-nowrap px-3 py-2 tabular-nums">{clock(x.starts_at)}{x.ends_at ? ` – ${clock(x.ends_at)}` : ''}</td>
                      <td className="px-3 py-2"><span className="rounded-full px-2 py-0.5 text-xs font-semibold" style={open ? { background: '#0b3d3a', color: '#5ee0b4' } : { background: '#e8ecf1', color: '#5e6b7e' }}>{open ? 'Open' : 'Closed'}</span></td>
                      <td className="px-3 py-2 text-right font-bold tabular-nums" style={{ color: STATUS_COLOR.present }}>{t.present}</td>
                      <td className="px-3 py-2 text-right font-bold tabular-nums" style={{ color: STATUS_COLOR.late }}>{t.late}</td>
                      <td className="px-3 py-2 text-right font-bold tabular-nums" style={{ color: STATUS_COLOR.absent }}>{t.absent}</td>
                      <td className="px-3 py-2 text-right"><Link href={`/teacher/session/${x.id}`} className="font-semibold underline hover:text-brass">{open ? 'Resume' : 'View'}</Link></td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section aria-label="Attendance by student">
        <h2 className="font-[family-name:var(--font-display)] text-2xl leading-tight">Attendance by student</h2>
        <div className="card mt-2 overflow-x-auto">
          <table className="w-full min-w-max text-sm">
            <thead>
              {months.length > 0 && (
                <tr className="border-b border-rule">
                  <th colSpan={2} className="sticky left-0 bg-white" />
                  {months.map((m) => <th key={m.label} colSpan={m.span} scope="colgroup" className="border-l border-rule px-2 py-1 text-left text-xs font-semibold uppercase tracking-wide text-muted">{m.label}</th>)}
                </tr>
              )}
              <tr className="border-b border-rule text-left">
                <th scope="col" className="sticky left-0 bg-white px-3 py-2">Student</th>
                <th scope="col" className="px-3 py-2">%</th>
                {held.map((x) => (
                  <th key={x.id} scope="col" className="px-2 py-2 text-center font-medium text-muted">
                    <span className="block whitespace-nowrap">{COL_DATE.format(new Date(x.starts_at))}</span>
                    <span className="block whitespace-nowrap text-xs font-normal">{clock(x.starts_at)}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(({ s, marks, t }) => (
                <tr key={s.id} className="border-b border-rule last:border-0">
                  <th scope="row" className="sticky left-0 whitespace-nowrap bg-white px-3 py-2 text-left font-semibold">
                    <Link href={`/teacher/student/${s.id}`} className="hover:text-brass hover:underline">{s.full_name}</Link>
                    <span className="block text-xs font-normal text-muted">{[s.roll_no, s.student_code].filter(Boolean).join(' · ')}</span>
                  </th>
                  <td className="px-3 py-2 font-bold tabular-nums" style={{ color: t.pct !== null && t.pct < passMark ? '#b42a2a' : undefined }}>{t.pct === null ? '–' : `${t.pct}%`}</td>
                  {marks.map((m, i) => (
                    <td key={i} className="px-2 py-2 text-center font-bold" style={{ color: m ? STATUS_COLOR[m] : undefined }} title={m}>{m ? MARK[m] : '·'}</td>
                  ))}
                </tr>
              ))}
              {rows.length === 0 && <tr><td colSpan={2 + held.length} className="px-3 py-4 text-muted">No students are enrolled yet.</td></tr>}
            </tbody>
          </table>
        </div>
        <p className="mt-2 text-xs text-muted">P present · L late (counts as attended) · A absent · Percentages cover {range.label}.</p>
      </section>
    </div>
  )
}

export default function CoursePage(props: { params: Promise<{ id: string }>; searchParams: Promise<SP> }) {
  return (
    <main className="mx-auto w-full max-w-6xl flex-1 px-4 pb-16">
      <Link href="/teacher" className="text-sm font-semibold underline">Back to my classes</Link>
      <div className="mt-3">
        <Suspense fallback={<PageSkeleton />}>
          <Report params={props.params} searchParams={props.searchParams} />
        </Suspense>
      </div>
    </main>
  )
}
