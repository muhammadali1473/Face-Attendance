import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/server'
import { allFaces, canManageCourse, createStudent, teacherOrAdmin, validDescriptors } from '@/lib/faceApi'
import { bestMatch, findDuplicate } from '@/lib/match'

// A new face at the classroom camera: save the person with their name, give them a unique code, enrol them in
// this one course and store their face, all in one step. Next time the camera recognises them by themselves.
export async function POST(request: Request) {
  const v = await teacherOrAdmin()
  if (v instanceof NextResponse) return v
  const { fullName, rollNo, courseId, descriptors, consent } = await request.json().catch(() => ({}))
  const name = typeof fullName === 'string' ? fullName.trim().replace(/\s+/g, ' ').slice(0, 80) : ''
  const roll = typeof rollNo === 'string' ? rollNo.trim().toUpperCase().slice(0, 30) : ''
  if (name.length < 2 || typeof courseId !== 'string' || !validDescriptors(descriptors)) return NextResponse.json({ error: 'Please type your full name.' }, { status: 400 })
  if (!/^[A-Z0-9-]{3,30}$/.test(roll)) return NextResponse.json({ error: 'Please type your roll number, for example 24MDB-CS612.' }, { status: 400 })
  if (consent !== true) return NextResponse.json({ error: 'Please agree to the face registration first.' }, { status: 400 })
  if (!(await canManageCourse(v, courseId))) return NextResponse.json({ error: 'You do not teach this course.' }, { status: 403 })

  // The roll number already belongs to a person (registered in another course): this is the same person joining one
  // more course. Registration is per course, so put them on this one, once. Their face must match, so a roll number
  // cannot be used to enrol somebody else.
  const db = createAdminClient()
  const { data: known } = await db.from('profiles').select('id,full_name,roll_no,student_code').eq('roll_no', roll).maybeSingle()
  if (known) {
    const faces = await allFaces()
    const own = faces.find((f) => f.id === known.id)
    // a face that matches this roll number's own saved face is the same person, even if a stray duplicate profile also holds it
    const sameAsOwn = !!own && descriptors.some((d) => bestMatch(d, [own]))
    if (!sameAsOwn) {
      const other = findDuplicate(descriptors, faces, known.id)
      if (other) return NextResponse.json({ error: `This face is already registered as ${other.name}.` }, { status: 409 })
      if (own) return NextResponse.json({ error: 'This roll number belongs to a different person.' }, { status: 409 })
    }
    const { data: already } = await db.from('enrollments').select('student_id').eq('course_id', courseId).eq('student_id', known.id).maybeSingle()
    if (already) return NextResponse.json({ error: `${known.full_name} is already registered in this course.` }, { status: 409 })
    const { error: enrolErr } = await db.from('enrollments').insert({ course_id: courseId, student_id: known.id })
    if (enrolErr) return NextResponse.json({ error: enrolErr.code === '23505' ? `${known.full_name} is already registered in this course.` : enrolErr.message }, { status: enrolErr.code === '23505' ? 409 : 500 })
    if (!own) {
      const now = new Date().toISOString()
      await db.from('face_templates').upsert({ student_id: known.id, descriptors, consent_at: now, updated_at: now })
    }
    return NextResponse.json({ ok: true, student: { id: known.id, name: known.full_name, roll: known.roll_no, code: known.student_code } })
  }

  // already registered? then this is somebody we know, not a new person
  const dup = findDuplicate(descriptors, await allFaces())
  if (dup) {
    const { data: p } = await createAdminClient().from('profiles').select('full_name,roll_no').eq('id', dup.id).maybeSingle()
    return NextResponse.json({ error: `This face is already registered as ${dup.name}.`, existing: { id: dup.id, name: p?.full_name ?? dup.name, roll: p?.roll_no ?? null } }, { status: 409 })
  }

  const s = await createStudent(name, roll, courseId)
  if ('error' in s) return NextResponse.json({ error: s.error }, { status: s.status })
  const now = new Date().toISOString()
  const { error } = await createAdminClient().from('face_templates').upsert({ student_id: s.id, descriptors, consent_at: now, updated_at: now })
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true, student: s })
}
