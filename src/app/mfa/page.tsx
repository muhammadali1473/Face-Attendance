import { Suspense } from 'react'
import { connection } from 'next/server'
import { redirect } from 'next/navigation'
import { getViewerSoft, HOME } from '@/lib/roles'
import MfaForm from '@/components/MfaForm'

async function Gate(): Promise<React.ReactNode> {
  await connection()
  const v = await getViewerSoft()
  if (!v) redirect('/login?next=/mfa')
  if (!v.needsMfa) redirect(HOME[v.role]) // only admins who still need the second step belong here
  return <MfaForm />
}

export default function MfaPage() {
  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col px-4 pb-16 pt-6">
      <Suspense fallback={<p className="text-muted">Loading…</p>}>
        <Gate />
      </Suspense>
    </main>
  )
}
