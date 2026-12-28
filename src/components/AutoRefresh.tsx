'use client'

import { useEffect } from 'react'
import { useRouter } from 'next/navigation'

// Keeps a server-rendered page current (classes opening and closing, new marks, timetable) without a manual reload.
export default function AutoRefresh({ seconds = 30 }: { seconds?: number }) {
  const router = useRouter()
  useEffect(() => {
    const tick = () => document.visibilityState === 'visible' && router.refresh()
    const t = setInterval(tick, seconds * 1000)
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearInterval(t)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [router, seconds])
  return null
}
