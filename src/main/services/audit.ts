import { randomUUID } from 'node:crypto'
import type { Db } from '../db'

export type AuditAction =
  | 'create'
  | 'open'
  | 'close'
  | 'proxy_change'
  | 'seed_rotate'
  | 'kernel_upgrade'
  | 'cookie_export'
  | 'sync_start'
  | 'profile_export'
  | 'profile_import'
  | 'launch_failed'
  | 'archive'
  | 'purge'

/** `detail` không bao giờ được chứa password, cookie hay token. */
export function audit(db: Db, action: AuditAction, profileId: string | null, detail: Record<string, unknown> = {}): void {
  db.prepare('INSERT INTO audit_log (id, at, action, profile_id, detail) VALUES (?, ?, ?, ?, ?)').run(
    randomUUID(),
    new Date().toISOString(),
    action,
    profileId,
    JSON.stringify(detail)
  )
}
