'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'

export type AdminUser = { id: string; name: string; roll: string | null; code: string | null; role: 'student' | 'teacher' | 'admin'; face: boolean }
export type Slot = { id: string; weekday: number; start: string; minutes: number }
export type AdminTerm = { id: string; name: string; starts: string; ends: string }
export type AdminCourse = { id: string; code: string; name: string; kind: string; room: string | null; teacherId: string | null; termId: string | null; students: string[]; slots: Slot[] }

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

const field = 'field'
const btn = 'btn-secondary btn-sm'

// The editable details of one course (teacher, category, room) with a visible Save button.
function CourseFields({ course, teacherName, terms, onSave }: { course: AdminCourse; teacherName: string; terms: AdminTerm[]; onSave: (v: { code: string; name: string; teacher: string; kind: string; room: string | null; termId: string | null }) => Promise<boolean> }) {
  const [code, setCode] = useState(course.code)
  const [name, setName] = useState(course.name)
  const [teacher, setTeacher] = useState(teacherName)
  const [kind, setKind] = useState(course.kind)
  const [room, setRoom] = useState(course.room ?? '')
  const [termId, setTermId] = useState(course.termId ?? '')
  const [state, setState] = useState<'idle' | 'saving' | 'saved'>('idle')
  async function save(e: React.FormEvent) {
    e.preventDefault()
    setState('saving')
    const ok = await onSave({ code: code.trim(), name: name.trim(), teacher, kind, room: room.trim() || null, termId: termId || null })
    setState(ok ? 'saved' : 'idle')
  }
  return (
    <form onSubmit={save} className="mt-3 flex flex-wrap items-end gap-2">
      <label className="text-xs font-medium text-muted">Code
        <input className={`${field} mt-1 block w-28`} value={code} onChange={(e) => { setCode(e.target.value); setState('idle') }} required />
      </label>
      <label className="text-xs font-medium text-muted">Name
        <input className={`${field} mt-1 block w-48`} value={name} onChange={(e) => { setName(e.target.value); setState('idle') }} required />
      </label>
      <label className="text-xs font-medium text-muted">Teacher
        <input className={`${field} mt-1 block w-44`} list="teacher-names" placeholder="Type a teacher name" autoComplete="off" value={teacher} onChange={(e) => { setTeacher(e.target.value); setState('idle') }} />
      </label>
      <label className="text-xs font-medium text-muted">Category
        <select className={`${field} mt-1 block`} value={kind} onChange={(e) => { setKind(e.target.value); setState('idle') }}>
          <option value="theory">Theory</option><option value="lab">Lab</option>
        </select>
      </label>
      <label className="text-xs font-medium text-muted">Semester / term
        <select className={`${field} mt-1 block`} value={termId} onChange={(e) => { setTermId(e.target.value); setState('idle') }}>
          <option value="">No term</option>
          {terms.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      </label>
      <label className="text-xs font-medium text-muted">Room
        <input className={`${field} mt-1 block w-32`} placeholder="e.g. CS-3" value={room} onChange={(e) => { setRoom(e.target.value); setState('idle') }} />
      </label>
      <button disabled={state === 'saving'} className="btn-primary btn-sm">{state === 'saving' ? 'Saving…' : state === 'saved' ? 'Saved ✓' : 'Save course'}</button>
    </form>
  )
}

export default function AdminPanel({ courses, users, terms }: { courses: AdminCourse[]; users: AdminUser[]; terms: AdminTerm[] }) {
  const router = useRouter()
  const supabase = createClient()
  const [error, setError] = useState<string | null>(null)
  const [code, setCode] = useState('')
  const [name, setName] = useState('')
  const [teacher, setTeacher] = useState('')
  const [kind, setKind] = useState('theory')
  const [newTermId, setNewTermId] = useState('')
  const [termName, setTermName] = useState('')
  const [termStart, setTermStart] = useState('')
  const [termEnd, setTermEnd] = useState('')
  const [slotDay, setSlotDay] = useState('1')
  const [slotTime, setSlotTime] = useState('09:00')
  const [slotMinutes, setSlotMinutes] = useState('60')
  const teachers = users.filter((u) => u.role === 'teacher' || u.role === 'admin')
  const students = users.filter((u) => u.role === 'student')
  // One block per subject: courses with the same name sit together, theory on the left and labs on the right.
  const subjectOf = (n: string) => n.replace(/\s*\(theory\)\s*/i, ' ').replace(/\s+lab\s*$/i, '').replace(/\s+/g, ' ').trim()
  type Group = { key: string; title: string; theory: AdminCourse[]; labs: AdminCourse[] }
  const byName = courses.reduce<Record<string, Group>>((acc, c) => {
    const title = subjectOf(c.name)
    const g = (acc[title.toLowerCase()] ??= { key: title.toLowerCase(), title, theory: [], labs: [] })
    ;(c.kind === 'lab' ? g.labs : g.theory).push(c)
    return acc
  }, {})
  // A lab with a short name ("Web Lab", "ML Lab") joins the theory subject it abbreviates ("Web Design", "Machine Learning").
  const initials = (t: string) => t.split(' ').map((w) => w[0]).join('')
  const abbreviates = (short: string, full: string) => short !== full && (full.startsWith(short + ' ') || initials(full) === short)
  for (const g of Object.values(byName)) {
    if (g.theory.length > 0 || g.labs.length === 0) continue
    const home = Object.values(byName).find((o) => o !== g && o.theory.length > 0 && abbreviates(g.key, o.key))
    if (home) { home.labs.push(...g.labs); g.labs = [] }
  }
  const groups = Object.values(byName).filter((g) => g.theory.length + g.labs.length > 0).sort((a, b) => a.title.localeCompare(b.title))
  const nameOf = (id: string) => users.find((u) => u.id === id)?.name ?? 'Unknown'
  // Matches what was typed to one teacher by exact name. Any other name is a new teacher and is added by name;
  // if it only looks like an existing teacher ("Ali" next to "Ali Khan") the admin is asked before a new one is made.
  async function resolveTeacher(text: string): Promise<string | null> {
    const q = text.trim().toLowerCase()
    const exact = teachers.filter((t) => t.name.toLowerCase() === q)
    if (exact.length === 1) return exact[0].id
    if (exact.length > 1) { setError(`Two teachers are named "${text.trim()}". Rename one of them in People first.`); return null }
    const similar = teachers.filter((t) => t.name.toLowerCase().includes(q))
    if (similar.length > 0 && !window.confirm(`There is no teacher named "${text.trim()}". Add a new teacher with this name?\n\nSimilar: ${similar.map((t) => t.name).join(', ')}\n\nPress Cancel to pick one of them instead.`)) return null
    const res = await fetch('/api/admin/teacher', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fullName: text }) })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) { setError(body.error ?? 'Could not add the teacher'); return null }
    return body.id as string
  }

  async function run(action: PromiseLike<{ error: { message: string } | null }>) {
    setError(null)
    const { error: err } = await action
    if (err) setError(err.message)
    router.refresh()
  }

  async function setRole(id: string, role: string) {
    setError(null)
    const res = await fetch('/api/admin/role', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, role }) })
    if (!res.ok) setError((await res.json()).error ?? 'Could not change the role')
    router.refresh()
  }

  return (
    <div className="space-y-8">
      <datalist id="teacher-names">{teachers.map((t) => <option key={t.id} value={t.name} />)}</datalist>
      {error && <p role="alert" className="rounded-lg border border-[#b42a2a] bg-white p-3 text-sm font-medium text-[#b42a2a]">{error}</p>}

      <section>
        <h2 className="mb-2 font-[family-name:var(--font-display)] text-2xl font-semibold">Semesters and terms</h2>
        <p className="mb-3 text-sm text-muted">Name each semester with its start and end dates, then pick it on a course. Teachers can then view attendance for one semester at a time.</p>
        <form
          className="mb-3 flex flex-wrap items-end gap-2"
          onSubmit={async (e) => {
            e.preventDefault()
            setError(null)
            const n = termName.trim().replace(/\s+/g, ' ')
            if (terms.some((t) => t.name.toLowerCase() === n.toLowerCase())) return setError(`A term named "${n}" already exists.`)
            if (termEnd < termStart) return setError('The end date must be on or after the start date.')
            const { error: err } = await supabase.from('terms').insert({ name: n, starts_on: termStart, ends_on: termEnd })
            if (err) return setError(err.message)
            setTermName('')
            setTermStart('')
            setTermEnd('')
            router.refresh()
          }}
        >
          <label className="text-sm font-medium">Name<input className={`${field} mt-1 block w-56`} value={termName} onChange={(e) => setTermName(e.target.value)} required maxLength={60} placeholder="Fall 2026 (Semester 5)" /></label>
          <label className="text-sm font-medium">Starts<input type="date" className={`${field} mt-1 block`} value={termStart} onChange={(e) => setTermStart(e.target.value)} required /></label>
          <label className="text-sm font-medium">Ends<input type="date" className={`${field} mt-1 block`} value={termEnd} onChange={(e) => setTermEnd(e.target.value)} required /></label>
          <button className="btn-primary btn-sm">Save term</button>
        </form>
        {terms.length === 0 ? <p className="text-sm text-muted">No terms yet.</p> : (
          <ul className="flex flex-wrap gap-2">
            {terms.map((t) => (
              <li key={t.id} className="flex items-center gap-2 rounded-full border border-rule bg-white px-3 py-1 text-sm">
                <span className="font-semibold">{t.name}</span>
                <span className="text-muted">{t.starts} to {t.ends} · {courses.filter((c) => c.termId === t.id).length} courses</span>
                <button aria-label={`Delete ${t.name}`} className="btn-icon" onClick={() => window.confirm(`Delete the term "${t.name}"? Its courses stay, they just have no term.`) && run(supabase.from('terms').delete().eq('id', t.id))}>×</button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h2 className="mb-2 font-[family-name:var(--font-display)] text-2xl font-semibold">Courses</h2>
        <form
          className="mb-4 flex flex-wrap items-end gap-2"
          onSubmit={async (e) => {
            e.preventDefault()
            setError(null)
            const clash = courses.find((c) => c.code.toLowerCase() === code.trim().toLowerCase())
            if (clash) return setError(`The code "${code.trim()}" is already used by ${clash.name}. Every course needs its own code, for example ${code.trim()}-T.`)
            const tid = await resolveTeacher(teacher)
            if (!tid) return
            await run(supabase.from('courses').insert({ code, name, kind, teacher_id: tid, term_id: newTermId || null }))
            setCode('')
            setName('')
            setTeacher('')
          }}
        >
          <label className="text-sm font-medium">Code<input className={`${field} mt-1 block w-28`} value={code} onChange={(e) => setCode(e.target.value)} required placeholder="WEB-301" /></label>
          <label className="text-sm font-medium">Name<input className={`${field} mt-1 block w-52`} value={name} onChange={(e) => setName(e.target.value)} required placeholder="Web Design" /></label>
          <label className="text-sm font-medium">Teacher
            <input className={`${field} mt-1 block w-52`} list="teacher-names" value={teacher} onChange={(e) => setTeacher(e.target.value)} required placeholder="Type a teacher name" autoComplete="off" />
          </label>
          {teacher.trim() && !teachers.some((t) => t.name.toLowerCase() === teacher.trim().toLowerCase()) && <p className="basis-full text-xs text-muted">&ldquo;{teacher.trim()}&rdquo; is not in the list yet. It will be added as a new teacher when you add the course.</p>}
          <label className="text-sm font-medium">Category
            <select className={`${field} mt-1 block`} value={kind} onChange={(e) => setKind(e.target.value)}><option value="theory">Theory</option><option value="lab">Lab</option></select>
          </label>
          <label className="text-sm font-medium">Semester / term
            <select className={`${field} mt-1 block`} value={newTermId} onChange={(e) => setNewTermId(e.target.value)}>
              <option value="">No term</option>
              {terms.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </label>
          <button className="btn-primary btn-sm">Save new course</button>
        </form>
        <div className="space-y-8">
          {groups.map((g) => (
            <div key={g.key}>
              <h3 className="mb-2 text-sm font-semibold uppercase tracking-wide text-muted">{g.title}</h3>
              <div className="grid items-start gap-4 md:grid-cols-2">
                {[{ label: 'Theory', list: g.theory }, { label: 'Labs', list: g.labs }].map((col) => (
                  <div key={col.label} className="space-y-4">
                    {col.list.length === 0 && <p className="rounded-xl border border-dashed border-rule p-4 text-sm text-muted">No {col.label.toLowerCase()} for this subject.</p>}
                    {col.list.map((c) => {
            const free = students.filter((s) => !c.students.includes(s.id))
            return (
              <div key={c.id} className="card p-4">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="font-[family-name:var(--font-display)] text-2xl font-semibold leading-tight">{c.name}</h3>
                    <p className="text-sm text-muted">{c.code}</p>
                  </div>
                </div>
                <CourseFields
                  key={c.id}
                  course={c}
                  teacherName={c.teacherId ? nameOf(c.teacherId) : ''}
                  terms={terms}
                  onSave={async ({ code: newCode, name: newName, teacher: teacherText, kind, room, termId }) => {
                    setError(null)
                    const clash = courses.find((o) => o.id !== c.id && o.code.toLowerCase() === newCode.toLowerCase())
                    if (clash) { setError(`The code "${newCode}" is already used by ${clash.name}. Every course needs its own code.`); return false }
                    const t = teacherText.trim()
                    // unchanged teacher box: keep the teacher the course already has, whatever the name looks like
                    const unchanged = t === (c.teacherId ? nameOf(c.teacherId) : '')
                    const tid = unchanged ? c.teacherId : t ? await resolveTeacher(t) : null
                    if (t && !tid) return false
                    const { error: err } = await supabase.from('courses').update({ code: newCode, name: newName, teacher_id: tid, kind, room, term_id: termId }).eq('id', c.id)
                    if (err) { setError(err.message); return false }
                    router.refresh()
                    return true
                  }}
                />
                <ul className="mt-3 flex flex-wrap gap-1.5">
                  {c.students.map((sid) => (
                    <li key={sid} className="flex items-center gap-1 rounded-full border border-rule px-2.5 py-0.5 text-xs">
                      {nameOf(sid)}
                      <button aria-label={`Remove ${nameOf(sid)} from ${c.name}`} className="btn-icon" onClick={() => run(supabase.from('enrollments').delete().eq('course_id', c.id).eq('student_id', sid))}>×</button>
                    </li>
                  ))}
                  {c.students.length === 0 && <li className="text-sm text-muted">No students yet.</li>}
                </ul>
                <div className="mt-4 border-t border-rule pt-3">
                  <p className="text-sm font-semibold">Weekly timetable <span className="font-normal text-muted">(classes open and close by themselves)</span></p>
                  <ul className="mt-2 flex flex-wrap gap-1.5">
                    {[...c.slots].sort((a, b) => a.weekday - b.weekday || a.start.localeCompare(b.start)).map((sl) => (
                      <li key={sl.id} className="flex items-center gap-1 rounded-full border border-rule px-2.5 py-0.5 text-xs">
                        {DAYS[sl.weekday]} {sl.start} · {sl.minutes} min
                        <button aria-label={`Remove ${DAYS[sl.weekday]} ${sl.start} slot`} className="btn-icon" onClick={() => run(supabase.from('course_slots').delete().eq('id', sl.id))}>×</button>
                      </li>
                    ))}
                    {c.slots.length === 0 && <li className="text-sm text-muted">No timetable yet.</li>}
                  </ul>
                  <form
                    className="mt-2 flex flex-wrap items-center gap-2"
                    onSubmit={(e) => {
                      e.preventDefault()
                      run(supabase.from('course_slots').insert({ course_id: c.id, weekday: Number(slotDay), start_time: slotTime, minutes: Number(slotMinutes) }))
                    }}
                  >
                    <select aria-label="Day" className={field} value={slotDay} onChange={(e) => setSlotDay(e.target.value)}>{DAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}</select>
                    <input aria-label="Start time" type="time" className={field} value={slotTime} onChange={(e) => setSlotTime(e.target.value)} required />
                    <input aria-label="Minutes" type="number" min={10} max={300} className={`${field} w-20`} value={slotMinutes} onChange={(e) => setSlotMinutes(e.target.value)} required />
                    <button className={btn}>Add slot</button>
                  </form>
                </div>
                {free.length > 0 && (
                  <select aria-label={`Add a student to ${c.name}`} className={`${field} mt-3`} value="" onChange={(e) => e.target.value && run(supabase.from('enrollments').insert({ course_id: c.id, student_id: e.target.value }))}>
                    <option value="">Add a student…</option>
                    {free.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                )}
                <div className="mt-4 border-t border-rule pt-3">
                  <button className="btn-link is-danger" onClick={() => window.confirm(`Delete the course "${c.name}"? Its students list, timetable and all attendance records are deleted too. This cannot be undone.`) && run(supabase.from('courses').delete().eq('id', c.id))}>Delete course</button>
                </div>
              </div>
            )
                    })}
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </section>

      <section>
        <h2 className="mb-1 font-[family-name:var(--font-display)] text-2xl font-semibold">People</h2>
        <p className="mb-3 text-sm text-muted">Students sign up on their own. Promote someone to teacher here.</p>
        <div className="overflow-x-auto card">
          <table className="w-full min-w-max text-sm">
            <thead>
              <tr className="border-b border-rule text-left"><th scope="col" className="px-3 py-2">Name</th><th scope="col" className="px-3 py-2">Roll no</th><th scope="col" className="px-3 py-2">ID code</th><th scope="col" className="px-3 py-2">Role</th><th scope="col" className="px-3 py-2">Face</th></tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id} className="border-b border-rule last:border-0">
                  <td className="px-3 py-2 font-semibold">{u.name}</td>
                  <td className="px-3 py-2 text-muted">{u.roll ?? ''}</td>
                  <td className="px-3 py-2 tabular-nums text-muted">{u.code ?? ''}</td>
                  <td className="px-3 py-2">
                    <select aria-label={`Role for ${u.name}`} className={field} value={u.role} onChange={(e) => setRole(u.id, e.target.value)}>
                      <option value="student">Student</option>
                      <option value="teacher">Teacher</option>
                      <option value="admin">Admin</option>
                    </select>
                  </td>
                  <td className="px-3 py-2">
                    {u.face ? (
                      <span className="flex items-center gap-3">
                        <span style={{ color: '#0f8a63' }}>Enrolled</span>
                        <button className="btn-link is-danger" onClick={() => window.confirm(`Delete the face data of ${u.name}?`) && run(supabase.from('face_templates').delete().eq('student_id', u.id))}>Delete</button>
                      </span>
                    ) : (
                      <span className="text-muted">None</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  )
}
