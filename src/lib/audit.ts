import { createAdminClient } from '@/lib/supabase/server'

// Writes one line to the audit log from server code. Best effort: a logging failure never blocks the action itself.
export async function audit(actor: string | null, action: string, subject: string | null, detail: Record<string, unknown> = {}) {
  try {
    await createAdminClient().from('audit_log').insert({ actor, action, subject, detail })
  } catch {
    /* ignore */
  }
}
