import { NextResponse } from 'next/server'
import { randomBytes, randomUUID } from 'node:crypto'
import { requireRole } from '@/lib/roles'
import { createAdminClient } from '@/lib/supabase/server'
import { audit } from '@/lib/audit'

// Admin-only: add a teacher by name so a course can be given to them straight away. The teacher has no login
// until they sign up themselves; the admin can then assign their courses to the new account.
export async function POST(request: Request) {
  const admin = await requireRole('admin')
  if (!admin) return NextResponse.json({ error: 'Admins only' }, { status: 403 })
  const { fullName } = await request.json().catch(() => ({}))
  const name = typeof fullName === 'string' ? fullName.trim().replace(/\s+/g, ' ').slice(0, 80) : ''
  if (name.length < 2) return NextResponse.json({ error: 'Enter the teacher name.' }, { status: 400 })
  const db = createAdminClient()
  // same name as an existing teacher: reuse them (compared in code, so "%" and "_" in a name are never wildcards)
  const { data: people } = await db.from('profiles').select('id, full_name').in('role', ['teacher', 'admin'])
  const same = (people ?? []).find((p) => (p.full_name ?? '').trim().toLowerCase() === name.toLowerCase())
  if (same) return NextResponse.json({ ok: true, id: same.id })
  const { data, error } = await db.auth.admin.createUser({
    email: `teacher-${randomUUID().slice(0, 12)}@teachers.attendance.local`,
    password: randomBytes(24).toString('base64url'),
    email_confirm: true,
    user_metadata: { full_name: name },
  })
  if (error || !data.user) return NextResponse.json({ error: error?.message ?? 'Could not add the teacher.' }, { status: 500 })
  const { error: roleErr } = await db.from('profiles').update({ role: 'teacher', full_name: name }).eq('id', data.user.id)
  if (roleErr) {
    // do not leave a half-made account behind that is not a teacher
    await db.auth.admin.deleteUser(data.user.id)
    return NextResponse.json({ error: 'Could not add the teacher.' }, { status: 500 })
  }
  await audit(admin.id, 'teacher.create', data.user.id, { name })
  return NextResponse.json({ ok: true, id: data.user.id })
}
