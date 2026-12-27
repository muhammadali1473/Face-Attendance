import { NextResponse } from 'next/server'
import { randomBytes, randomUUID } from 'node:crypto'
import { requireRole } from '@/lib/roles'
import { createAdminClient } from '@/lib/supabase/server'

// Admin-only: add a teacher by name so a course can be given to them straight away. The teacher has no login
// until they sign up themselves; the admin can then assign their courses to the new account.
export async function POST(request: Request) {
  const admin = await requireRole('admin')
  if (!admin) return NextResponse.json({ error: 'Admins only' }, { status: 403 })
  const { fullName } = await request.json().catch(() => ({}))
  const name = typeof fullName === 'string' ? fullName.trim().replace(/\s+/g, ' ').slice(0, 80) : ''
  if (name.length < 2) return NextResponse.json({ error: 'Enter the teacher name.' }, { status: 400 })
  const db = createAdminClient()
  const { data: same } = await db.from('profiles').select('id').in('role', ['teacher', 'admin']).ilike('full_name', name).limit(1)
  if (same?.[0]) return NextResponse.json({ ok: true, id: same[0].id })
  const { data, error } = await db.auth.admin.createUser({
    email: `teacher-${randomUUID().slice(0, 12)}@teachers.attendance.local`,
    password: randomBytes(24).toString('base64url'),
    email_confirm: true,
    user_metadata: { full_name: name },
  })
  if (error || !data.user) return NextResponse.json({ error: error?.message ?? 'Could not add the teacher.' }, { status: 500 })
  await db.from('profiles').update({ role: 'teacher', full_name: name }).eq('id', data.user.id)
  return NextResponse.json({ ok: true, id: data.user.id })
}
