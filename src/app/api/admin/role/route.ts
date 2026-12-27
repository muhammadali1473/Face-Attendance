import { NextResponse } from 'next/server'
import { requireRole } from '@/lib/roles'
import { createAdminClient } from '@/lib/supabase/server'
import { audit } from '@/lib/audit'

// Admin-only: promote a user to teacher or admin, or set them back to student.
export async function POST(request: Request) {
  const admin = await requireRole('admin')
  if (!admin) return NextResponse.json({ error: 'Admins only' }, { status: 403 })
  const { id, role } = await request.json().catch(() => ({}))
  if (typeof id !== 'string' || !['student', 'teacher', 'admin'].includes(role)) return NextResponse.json({ error: 'Bad request' }, { status: 400 })
  if (id === admin.id && role !== 'admin') return NextResponse.json({ error: 'You cannot remove your own admin role.' }, { status: 400 })
  const db = createAdminClient()
  const { data: before } = await db.from('profiles').select('role').eq('id', id).maybeSingle()
  const { error } = await db.from('profiles').update({ role }).eq('id', id)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  if (before?.role !== role) await audit(admin.id, 'role.change', id, { from: before?.role ?? null, to: role })
  return NextResponse.json({ ok: true })
}
