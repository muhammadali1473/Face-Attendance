'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import { detectFaces, loadFaceApi, openCamera } from '@/lib/face'
import { bestMatch, eyeAspectRatio, Verifier, type GalleryEntry } from '@/lib/match'
import { clock, STATUS_COLOR, type Status } from '@/lib/stats'
import { Icon, STATUS_ICON } from '@/components/Icon'

export type KioskStudent = { id: string; name: string; roll: string | null }
type Rec = { status: Status; marked_at: string; method: string }

const PROMPTS = ['Look straight at the camera', 'Turn your head a little to the left', 'Turn your head a little to the right', 'Tilt your head up a little', 'Tilt your head down a little']
const SAMPLES = PROMPTS.length
const ROLL = /^[A-Za-z0-9-]{3,30}$/

type Props = {
  sessionId: string
  courseId: string
  courseName: string
  startsAt: string
  closed: boolean
  students: KioskStudent[]
  initial: Record<string, Rec>
}

export default function Kiosk({ sessionId, courseId, courseName, startsAt, closed: initiallyClosed, students: initialStudents, initial }: Props) {
  const router = useRouter()
  const supabase = useMemo(() => createClient(), [])
  const video = useRef<HTMLVideoElement>(null)
  const overlay = useRef<HTMLCanvasElement>(null)
  const stream = useRef<MediaStream | null>(null)
  const running = useRef(false)
  const gallery = useRef<GalleryEntry[]>([])
  const verifier = useRef(new Verifier(false))
  const pending = useRef(new Set<string>())
  const recordsRef = useRef<Record<string, Rec>>(initial)
  const [records, setRecords] = useState<Record<string, Rec>>(initial)
  const [closed, setClosed] = useState(initiallyClosed)
  const [camera, setCamera] = useState<'off' | 'loading' | 'on'>('off')
  const [ratio, setRatio] = useState(4 / 3)
  const [enrolled, setEnrolled] = useState<number | null>(null)
  const [requireBlink, setRequireBlink] = useState(false)
  const [banner, setBanner] = useState<{ text: string; color: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [live, setLive] = useState(false)
  const [focusId, setFocusId] = useState<string | null>(null)
  const focusRef = useRef<string | null>(null)
  const [unknown, setUnknown] = useState(false)
  const unknownRef = useRef(false)
  const bannerTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [students, setStudents] = useState<KioskStudent[]>(initialStudents)
  const studentsRef = useRef<KioskStudent[]>(initialStudents)
  const addedRef = useRef(new Map<string, KioskStudent>())
  // new props (after a refresh) win; people registered on this page stay until the server list includes them
  useEffect(() => {
    const extra = [...addedRef.current.values()].filter((a) => !initialStudents.some((x) => x.id === a.id))
    studentsRef.current = [...initialStudents, ...extra]
    setStudents(studentsRef.current)
  }, [initialStudents])
  const [regOpen, setRegOpen] = useState(false)
  const [walkName, setWalkName] = useState('')
  const [walkRoll, setWalkRoll] = useState('')
  const [walkConsent, setWalkConsent] = useState(false)
  const [regStatus, setRegStatus] = useState<{ step: number; hint: string } | null>(null)
  const [regMessage, setRegMessage] = useState<string | null>(null)
  const regRef = useRef<{ samples: number[][]; last: number; name: string; roll: string; studentId?: string } | null>(null)
  // a student already on the list whose face is being registered (or registered again)
  const [regTarget, setRegTarget] = useState<KioskStudent | null>(null)
  const [faceIds, setFaceIds] = useState<Set<string>>(new Set())
  // the face being registered already belongs to someone: offer to put that person on this course
  const [existing, setExisting] = useState<{ id: string; name: string; roll: string | null } | null>(null)

  const setRec = useCallback((id: string, rec: Rec) => {
    recordsRef.current = { ...recordsRef.current, [id]: rec }
    setRecords(recordsRef.current)
  }, [])

  const flash = useCallback((text: string, color: string) => {
    setBanner({ text, color })
    if (bannerTimer.current) clearTimeout(bannerTimer.current)
    bannerTimer.current = setTimeout(() => setBanner(null), 3500)
  }, [])

  // live roster: any device marking this class shows up here
  useEffect(() => {
    const channel = supabase
      .channel(`attendance-${sessionId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'attendance', filter: `session_id=eq.${sessionId}` }, (p) => {
        const row = p.new as { student_id?: string; status?: Status; marked_at?: string; method?: string }
        if (row.student_id && row.status) setRec(row.student_id, { status: row.status, marked_at: row.marked_at ?? new Date().toISOString(), method: row.method ?? 'face' })
      })
      .subscribe((s) => setLive(s === 'SUBSCRIBED'))
    return () => {
      supabase.removeChannel(channel)
    }
  }, [supabase, sessionId, setRec])

  const stopCamera = useCallback(() => {
    running.current = false
    regRef.current = null
    setRegStatus(null)
    focusRef.current = null
    setFocusId(null)
    unknownRef.current = false
    setUnknown(false)
    stream.current?.getTracks().forEach((t) => t.stop())
    stream.current = null
    setCamera('off')
  }, [])
  useEffect(() => stopCamera, [stopCamera])

  async function mark(id: string, name: string, distance: number) {
    if (pending.current.has(id)) return
    pending.current.add(id)
    const { data, error: err } = await supabase.rpc('mark_attendance', { p_session: sessionId, p_student: id, p_method: 'face', p_confidence: Number(distance.toFixed(3)) })
    if (err) setError(err.message)
    else if (data === 'present' || data === 'late') {
      setRec(id, { status: data, marked_at: new Date().toISOString(), method: 'face' })
      flash(`${name}: ${data === 'late' ? 'Late' : 'Present'}`, STATUS_COLOR[data as Status])
    }
    verifier.current.forget(id)
    pending.current.delete(id)
  }

  async function loadGallery() {
    const g = await supabase.rpc('course_face_gallery', { p_course: courseId })
    if (g.error) return
    gallery.current = (g.data ?? []).map((r: { student_id: string; full_name: string; descriptors: number[][] }) => ({ id: r.student_id, name: r.full_name, descriptors: r.descriptors }))
    setEnrolled(gallery.current.length)
    setFaceIds(new Set(gallery.current.map((x) => x.id)))
  }

  // who already has a face saved, shown on the list before the camera is even started
  useEffect(() => {
    const t = setTimeout(() => void loadGallery(), 0)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // A new person: save them with the name and roll number typed, enrol them, store their face, and mark them
  // present in this class straight away so they show on the list.
  async function submitWalkin(name: string, roll: string, samples: number[][]) {
    let res: Response | null = null
    let body: { error?: string; student?: { id: string; name: string; roll: string | null }; existing?: { id: string; name: string; roll: string | null } } = {}
    try {
      res = await fetch('/api/faces/walkin', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fullName: name, rollNo: roll, courseId, descriptors: samples, consent: true }) })
      body = await res.json().catch(() => ({}))
    } catch {
      /* offline or dropped connection: handled below so the camera loop keeps running */
    }
    regRef.current = null
    setRegStatus(null)
    if (!res) {
      setRegMessage('Could not reach the server. Check the connection and try again.')
      return
    }
    if (!res.ok || !body.student) {
      setRegMessage(body.error ?? 'Could not register. Please try again.')
      setExisting(body.existing ?? null)
      return
    }
    const st = body.student
    addedRef.current.set(st.id, { id: st.id, name: st.name, roll: st.roll })
    studentsRef.current = [...studentsRef.current, { id: st.id, name: st.name, roll: st.roll }]
    setStudents(studentsRef.current)
    setWalkName('')
    setWalkRoll('')
    setWalkConsent(false)
    setRegMessage(null)
    setRegOpen(false)
    const m = await supabase.rpc('mark_attendance', { p_session: sessionId, p_student: st.id, p_method: 'face', p_confidence: 0 })
    const who = `${st.name}${st.roll ? ` · ${st.roll}` : ''}`
    if (m.error) {
      setError(`${st.name} is registered but could not be marked: ${m.error.message}`)
      flash(`${who}: registered, not marked`, STATUS_COLOR.absent)
    } else if (m.data === 'present' || m.data === 'late') {
      setRec(st.id, { status: m.data as Status, marked_at: new Date().toISOString(), method: 'face' })
      flash(`${who}: registered, ${m.data}`, STATUS_COLOR[m.data as Status])
    }
    await loadGallery()
  }

  // Register (or register again) the face of a student who is already on the list. Standing at the camera proves
  // they are here, so a still-open class marks them present (this also fixes a wrong "absent").
  async function submitFace(id: string, name: string, samples: number[][]) {
    let res: Response | null = null
    let body: { error?: string; existing?: { id: string; name: string; roll: string | null } } = {}
    try {
      res = await fetch('/api/faces/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ studentId: id, descriptors: samples, consent: true }) })
      body = await res.json().catch(() => ({}))
    } catch {
      /* offline: handled below */
    }
    regRef.current = null
    setRegStatus(null)
    if (!res) {
      setRegMessage('Could not reach the server. Check the connection and try again.')
      return
    }
    if (!res.ok) {
      setRegMessage(body.error ?? 'Could not register. Please try again.')
      setExisting(body.existing ?? null)
      return
    }
    setWalkConsent(false)
    setRegMessage(null)
    setRegOpen(false)
    setRegTarget(null)
    await loadGallery()
    if (closed) return flash(`${name}: face registered`, STATUS_COLOR.present)
    const m = await supabase.rpc('mark_attendance', { p_session: sessionId, p_student: id, p_method: 'face', p_confidence: 0 })
    if (!m.error && (m.data === 'present' || m.data === 'late')) {
      setRec(id, { status: m.data as Status, marked_at: new Date().toISOString(), method: 'face' })
      flash(`${name}: face registered, ${m.data}`, STATUS_COLOR[m.data as Status])
    } else flash(`${name}: face registered`, STATUS_COLOR.present)
  }

  function openRegister(s: KioskStudent | null) {
    setRegTarget(s)
    setRegOpen(true)
    setRegMessage(null)
    setExisting(null)
    setWalkConsent(false)
  }

  // Delete a saved face (the person and their marks stay) so it can be registered again.
  async function removeFace(p: { id: string; name: string }) {
    if (!window.confirm(`Remove the saved face of ${p.name}? They stay on the list and can register their face again.`)) return
    const res = await fetch('/api/faces/register', { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ studentId: p.id }) })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) {
      setRegMessage(body.error ?? 'Could not remove the face.')
      return
    }
    setExisting(null)
    setRegMessage(`${p.name}'s saved face was removed. You can register this face now.`)
    flash(`${p.name}: face removed`, STATUS_COLOR.late)
    await loadGallery()
  }

  // the face belongs to somebody already known: put that person on this course instead of making a second one
  async function addExisting(p: { id: string; name: string; roll: string | null }) {
    const res = await fetch('/api/enrollments', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ studentId: p.id, courseId }) })
    const body = await res.json().catch(() => ({}))
    if (!res.ok && res.status !== 409) {
      setRegMessage(body.error ?? 'Could not add them to this course.')
      return
    }
    if (!studentsRef.current.some((x) => x.id === p.id)) {
      addedRef.current.set(p.id, p)
      studentsRef.current = [...studentsRef.current, p]
      setStudents(studentsRef.current)
    }
    setExisting(null)
    setRegMessage(null)
    setRegOpen(false)
    setWalkName('')
    setWalkRoll('')
    setWalkConsent(false)
    flash(`${p.name}: added to this course`, STATUS_COLOR.present)
    await loadGallery()
    // they are standing at the camera, so a class that is still open marks them present and they show on the sheet
    if (closed) return
    const m = await supabase.rpc('mark_attendance', { p_session: sessionId, p_student: p.id, p_method: 'face', p_confidence: 0 })
    if (!m.error && (m.data === 'present' || m.data === 'late')) {
      setRec(p.id, { status: m.data as Status, marked_at: new Date().toISOString(), method: 'face' })
      flash(`${p.name}: added to this course, ${m.data}`, STATUS_COLOR[m.data as Status])
    }
  }

  async function startRegistration() {
    if (!walkConsent || (!regTarget && (walkName.trim().length < 2 || !ROLL.test(walkRoll.trim())))) return
    setRegMessage(null)
    setExisting(null)
    if (camera === 'off') await startCamera()
    if (!running.current) return // the camera did not start; the error is already shown
    regRef.current = regTarget
      ? { samples: [], last: 0, name: regTarget.name, roll: '', studentId: regTarget.id }
      : { samples: [], last: 0, name: walkName.trim().replace(/\s+/g, ' '), roll: walkRoll.trim().toUpperCase() }
    setRegStatus({ step: 0, hint: '' })
  }

  async function startCamera() {
    setError(null)
    setCamera('loading')
    try {
      const [f, g] = await Promise.all([loadFaceApi(), supabase.rpc('course_face_gallery', { p_course: courseId })])
      if (g.error) throw g.error
      gallery.current = (g.data ?? []).map((r: { student_id: string; full_name: string; descriptors: number[][] }) => ({ id: r.student_id, name: r.full_name, descriptors: r.descriptors }))
      setEnrolled(gallery.current.length)
      setFaceIds(new Set(gallery.current.map((x) => x.id)))
      const v = video.current!
      stream.current = await openCamera(v)
      setRatio(v.videoWidth / v.videoHeight)
      verifier.current = new Verifier(requireBlink)
      running.current = true
      setCamera('on')

      const loop = async () => {
        if (!running.current) return
        const faces = await detectFaces(f, v)
        const c = overlay.current
        const ctx = c?.getContext('2d')
        if (c && ctx) {
          c.width = v.videoWidth
          c.height = v.videoHeight
          ctx.clearRect(0, 0, c.width, c.height)
          ctx.lineWidth = 4
          ctx.font = '600 22px sans-serif'
        }
        const now = Date.now()
        const reg = regRef.current
        if (reg) {
          // registration: take samples of the single face in front of the camera
          if (faces.length === 0) setRegStatus({ step: reg.samples.length, hint: 'No face found. Move closer and face the camera.' })
          else if (faces.length > 1) setRegStatus({ step: reg.samples.length, hint: 'Only one person should be in front of the camera.' })
          else if (faces[0].detection.box.width / v.videoWidth < 0.2) setRegStatus({ step: reg.samples.length, hint: 'Come a little closer.' })
          else {
            setRegStatus({ step: reg.samples.length, hint: '' })
            if (now - reg.last > 1500) {
              reg.last = now
              reg.samples.push(Array.from(faces[0].descriptor))
              setRegStatus({ step: reg.samples.length, hint: '' })
              if (reg.samples.length >= SAMPLES) {
                const done = { ...reg }
                regRef.current = null
                if (done.studentId) await submitFace(done.studentId, done.name, done.samples)
                else await submitWalkin(done.name, done.roll, done.samples)
              }
            }
          }
          if (ctx) for (const face of faces) {
            const b = face.detection.box
            ctx.strokeStyle = '#5ee0b4'
            ctx.strokeRect(b.x, b.y, b.width, b.height)
          }
          if (running.current) setTimeout(loop, 150)
          return
        }
        let seen: string | null = null
        let sawUnknown = false
        for (const face of faces) {
          const m = bestMatch(face.descriptor, gallery.current)
          if (!m) sawUnknown = true
          let color = '#b42a2a'
          let label = 'Need to register first'
          if (m) {
            const done = recordsRef.current[m.id]
            const roll = studentsRef.current.find((x) => x.id === m.id)?.roll
            const who = roll ? `${m.name} · ${roll}` : m.name
            if (done && done.status !== 'absent') {
              color = '#0f8a63'
              label = `${who} ✓ ${done.status}`
            } else {
              const ear = (eyeAspectRatio(face.landmarks.getLeftEye()) + eyeAspectRatio(face.landmarks.getRightEye())) / 2
              const r = verifier.current.update(m.id, ear, now)
              color = '#c98a0b'
              seen = m.id
              label = r.hits < 3 ? who : r.ok ? who : `${who}: blink`
              if (r.ok) void mark(m.id, m.name, m.distance)
            }
          }
          if (ctx) {
            const b = face.detection.box
            ctx.strokeStyle = color
            ctx.strokeRect(b.x, b.y, b.width, b.height)
            const w = ctx.measureText(label).width + 12
            ctx.fillStyle = color
            const lx = Math.max(0, Math.min(b.x, ctx.canvas.width - w))
            ctx.fillRect(lx, Math.max(0, b.y - 30), w, 30)
            ctx.fillStyle = '#fff'
            ctx.fillText(label, lx + 6, Math.max(22, b.y - 8))
          }
        }
        if (sawUnknown !== unknownRef.current) {
          unknownRef.current = sawUnknown
          setUnknown(sawUnknown)
        }
        if (seen !== focusRef.current) {
          focusRef.current = seen
          setFocusId(seen)
        }
        if (running.current) setTimeout(loop, 150)
      }
      loop()
    } catch (e) {
      stopCamera()
      setError(e instanceof Error && e.name === 'NotAllowedError' ? 'Camera access was blocked. Allow the camera in your browser.' : e instanceof Error ? e.message : 'Could not start the camera.')
    }
  }

  async function manual(id: string, status: Status) {
    const { error: err } = await supabase.rpc('mark_attendance', { p_session: sessionId, p_student: id, p_method: 'manual', p_status: status, p_note: 'Marked by teacher' })
    if (err) setError(err.message)
    else setRec(id, { status, marked_at: new Date().toISOString(), method: 'manual' })
  }

  async function closeClass() {
    if (!window.confirm('Close this class? Everyone who was not scanned will be marked absent.')) return
    stopCamera()
    const { error: err } = await supabase.rpc('close_session', { p_session: sessionId })
    if (err) {
      setError(err.message)
      return
    }
    const { data } = await supabase.from('attendance').select('student_id,status,marked_at,method').eq('session_id', sessionId)
    recordsRef.current = Object.fromEntries((data ?? []).map((r) => [r.student_id, { status: r.status as Status, marked_at: r.marked_at, method: r.method }]))
    setRecords(recordsRef.current)
    setClosed(true)
    router.refresh()
  }

  const counts = useMemo(() => {
    const v = Object.values(records)
    return { present: v.filter((r) => r.status === 'present').length, late: v.filter((r) => r.status === 'late').length, absent: v.filter((r) => r.status === 'absent').length }
  }, [records])
  const waiting = students.length - counts.present - counts.late - counts.absent

  return (
    <div className="grid gap-6 lg:grid-cols-[1.4fr_1fr]">
      <section aria-label="Camera">
        <div className="relative overflow-hidden rounded-lg border border-rule bg-ink" style={{ aspectRatio: String(ratio) }}>
          <video ref={video} playsInline muted className="absolute inset-0 h-full w-full object-fill" />
          <canvas ref={overlay} className="absolute inset-0 h-full w-full" />
          {camera === 'off' && <p className="absolute inset-0 flex items-center justify-center px-6 text-center text-white/80">{closed ? 'This class is closed.' : 'Start the camera and ask students to step forward one at a time.'}</p>}
          {camera === 'loading' && <p className="absolute inset-0 flex items-center justify-center bg-black/50 text-white">Loading face recognition…</p>}
          {regStatus && (
            <p role="status" className="absolute inset-x-0 bottom-0 bg-black/70 px-4 py-3 text-center text-lg font-semibold text-white">{regStatus.hint || `${PROMPTS[Math.min(regStatus.step, SAMPLES - 1)]} (${regStatus.step}/${SAMPLES})`}</p>
          )}
          {banner && (
            <p role="status" className="absolute inset-x-0 top-0 px-4 py-3 text-center text-xl font-bold text-white" style={{ background: banner.color }}>{banner.text}</p>
          )}
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          {!closed && camera !== 'on' && <button disabled={camera === 'loading'} onClick={startCamera} className="btn-primary"><Icon name="camera" size={16} />Start camera</button>}
          {camera === 'on' && <button onClick={stopCamera} className="btn-secondary"><Icon name="x" size={16} />Stop camera</button>}
          {!closed && <button onClick={closeClass} className="btn-danger"><Icon name="lock" size={16} />Close class</button>}
          {!closed && (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={requireBlink} disabled={camera === 'on'} onChange={(e) => { setRequireBlink(e.target.checked); verifier.current.setRequireBlink(e.target.checked) }} />
              Require a blink (guards against photos)
            </label>
          )}
        </div>
        {enrolled !== null && enrolled < students.length && (
          <p className="mt-2 text-sm text-muted">{enrolled} of {students.length} students have enrolled their face. The others can be marked by hand.</p>
        )}
        {error && <p role="alert" className="mt-2 text-sm font-medium text-[#b42a2a]">{error}</p>}
      </section>

      <section aria-label="Roster">
        <h2 className="font-[family-name:var(--font-display)] text-2xl leading-tight">{courseName}</h2>
        <p className="text-sm text-muted">Started {clock(startsAt)} · {closed ? 'closed' : live ? 'live' : 'connecting'}</p>
        <p className="mt-2 flex flex-wrap gap-x-4 text-sm font-semibold">
          <span style={{ color: STATUS_COLOR.present }}>Present {counts.present}</span>
          <span style={{ color: STATUS_COLOR.late }}>Late {counts.late}</span>
          <span style={{ color: STATUS_COLOR.absent }}>Absent {counts.absent}</span>
          {!closed && <span className="text-muted">Waiting {waiting}</span>}
        </p>
        {!closed && !regOpen && !regStatus && (
          <div role="status" className={`mt-3 rounded-xl border bg-white p-4 text-sm ${unknown || students.length === 0 ? 'border-[#c98a0b]' : 'border-rule'}`}>
            {(unknown || students.length === 0) && <p className="font-semibold">{students.length === 0 ? 'No students on this course yet.' : 'This face is not registered yet.'}</p>}
            <p className="mt-1 text-muted">Register a new student here. They are saved, added to this course and marked present straight away.</p>
            <button type="button" onClick={() => openRegister(null)} className="btn-primary btn-sm mt-3"><Icon name="scan" size={14} />Register a student</button>
          </div>
        )}
        {!closed && (regOpen || regStatus) && (
          <div className="card mt-3 space-y-3 p-4" role="dialog" aria-label="Register a student">
            <p className="font-[family-name:var(--font-display)] text-xl leading-tight">{regTarget ? `Register face: ${regTarget.name}` : 'Register a student'}</p>
            {!regTarget && <div className="grid gap-2 sm:grid-cols-2">
              <input className="field w-full" placeholder="Full name" aria-label="Full name" value={walkName} onChange={(e) => setWalkName(e.target.value)} disabled={!!regStatus} />
              <input className="field w-full" placeholder="Roll number, e.g. 24MDB-CS612" aria-label="Roll number" value={walkRoll} onChange={(e) => setWalkRoll(e.target.value)} disabled={!!regStatus} />
            </div>}
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-1" checked={walkConsent} onChange={(e) => setWalkConsent(e.target.checked)} disabled={!!regStatus} />
              <span>I agree to have this face turned into numbers for attendance. No photo is saved.</span>
            </label>
            <div className="flex flex-wrap items-center gap-3">
              <button disabled={!!regStatus || camera === 'loading' || !walkConsent || (!regTarget && (walkName.trim().length < 2 || !ROLL.test(walkRoll.trim())))} onClick={startRegistration} className="btn-primary btn-sm"><Icon name="scan" size={14} />{regStatus ? 'Scanning…' : regTarget ? 'Scan face and mark present' : 'Register and mark present'}</button>
              {!regStatus && <button type="button" onClick={() => { setRegOpen(false); setRegTarget(null); setRegMessage(null); setExisting(null) }} className="btn-link">Cancel</button>}
            </div>
            <p className="text-xs text-muted">The camera starts and asks for {SAMPLES} head positions. It takes about 15 seconds.</p>
            {regMessage && <p role="alert" className="text-sm font-medium text-[#b42a2a]">{regMessage}</p>}
            {existing && !regStatus && (
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => void addExisting(existing)} className="btn-secondary btn-sm"><Icon name="plus" size={14} />Add {existing.name} to this course</button>
                <button type="button" onClick={() => void removeFace(existing)} className="btn-secondary btn-sm"><Icon name="x" size={14} />Remove {existing.name}&apos;s saved face</button>
              </div>
            )}
          </div>
        )}
        <ul className="mt-3 divide-y divide-rule border-y border-rule">
          {students.map((s) => {
            const r = records[s.id]
            return (
              <li key={s.id} className={`flex items-center justify-between gap-3 px-2 py-2.5 transition-colors ${focusId === s.id && !r ? 'bg-[#fdf3dc]' : ''}`}>
                <div>
                  <p className="font-semibold leading-tight">{s.name}</p>
                  <p className="text-xs text-muted">{s.roll ?? ''}</p>
                  {!closed && <button type="button" disabled={!!regStatus} onClick={() => openRegister(s)} className="btn-link text-xs">{faceIds.has(s.id) ? 'Register face again' : 'Register face'}</button>}
                  {!closed && faceIds.has(s.id) && <button type="button" disabled={!!regStatus} onClick={() => void removeFace(s)} className="btn-link is-danger ml-3 text-xs">Remove face</button>}
                </div>
                <div className="flex items-center gap-2 text-sm">
                  {r ? (
                    <span className="flex items-center gap-1.5 font-medium capitalize" style={{ color: STATUS_COLOR[r.status] }}><Icon name={STATUS_ICON[r.status]} size={15} />{r.status}{r.status !== 'absent' && ` ${clock(r.marked_at)}`}{r.method === 'manual' && ' (by hand)'}</span>
                  ) : (
                    focusId === s.id ? (
                      <span className="flex items-center gap-1.5 font-semibold text-[#8a5a00]"><Icon name="scan" size={15} />{requireBlink ? 'Blink to mark' : 'Marking…'}</span>
                    ) : (
                      <span className="flex items-center gap-1.5 text-muted"><Icon name="scan" size={15} />Not yet</span>
                    )
                  )}
                    <span role="group" aria-label={`Mark ${s.name}`} className="flex gap-1">
                      {(['present', 'late', 'absent'] as Status[]).map((st) => (
                        <button key={st} type="button" onClick={() => manual(s.id, st)} aria-pressed={r?.status === st} className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold capitalize ${r?.status === st ? 'text-white' : 'border-rule text-muted hover:text-ink'}`} style={r?.status === st ? { background: STATUS_COLOR[st], borderColor: STATUS_COLOR[st] } : undefined}>{st}</button>
                      ))}
                    </span>
                </div>
              </li>
            )
          })}
        </ul>
      </section>
    </div>
  )
}
