import { shallowRef } from 'vue'
import type { DesktopState, StatusData, SnapshotSummary } from './types/api'

declare global {
  interface Window {
    piDesktop: {
      invoke(action: string, value?: unknown): Promise<any>
      subscribe(callback: (state: DesktopState) => void): () => void
      onLog(callback: (line: string) => void): () => void
    }
  }
}

export const desktopState = shallowRef<DesktopState | null>(null)

export function acceptState(state: DesktopState) {
  if (desktopState.value && state.revision < desktopState.value.revision) return
  // Log snapshots are one-shot. Reusing an old snapshot on every metrics tick
  // would erase newer streamed lines; backups remain cached until refreshed.
  desktopState.value = { ...desktopState.value, ...state, logs: state.logs }
}

export async function invoke(action: string, value?: unknown): Promise<any> {
  const result = await window.piDesktop.invoke(action, value)
  if (result?.runtime) acceptState(result)
  return result
}

export function toStatus(state: DesktopState): StatusData {
  const runtime = state.runtime
  return {
    name: 'Pi Web', version: runtime.version, app_version: state.appVersion,
    status: runtime.busy ? (runtime.progress.includes('备份') ? 'snapshotting' : 'building') : runtime.status,
    started_at: Math.floor((runtime.startedAt || 0) / 1000), pid: runtime.pid || undefined,
    memory: runtime.memoryBytes ? `${(runtime.memoryBytes / 1024 ** 2).toFixed(1)} MB` : '-',
    last_message: runtime.error || runtime.progress,
    maintenance_active: runtime.busy
  }
}

export function toSnapshots(state: DesktopState): SnapshotSummary {
  const items = (state.backups || []).map(item => ({
    id: item.id, name: item.label, created_at: Math.floor(item.createdAt / 1000),
    size_bytes: item.bytes, pi_web_version: item.version, format_version: item.format
  }))
  return { items, total_size_bytes: items.reduce((total, item) => total + item.size_bytes, 0) }
}
