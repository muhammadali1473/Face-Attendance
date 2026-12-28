'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import { Icon } from '@/components/Icon'

export default function StartClassButton({ courseId }: { courseId: string }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  return (
    <>
      <button
        disabled={busy}
        className="btn-primary"
        onClick={async () => {
          setBusy(true)
          setError(null)
          const { data, error: err } = await createClient().rpc('start_session', { p_course: courseId })
          if (err || !data) {
            setError(err?.message ?? 'Could not start the class')
            setBusy(false)
            return
          }
          router.push(`/teacher/session/${data}`)
        }}
      >
        <Icon name="play" size={14} />
        {busy ? 'Starting…' : 'Start class'}
      </button>
      {error && <p role="alert" className="w-full text-sm text-[#b42a2a]">{error}</p>}
    </>
  )
}
