export type RequestResult<T> =
  | { success: true; data: T; message: string }
  | { success: false; message: string; code?: number }

export interface StatusData {
  name: string
  version?: string
  app_version?: string
  status: 'stopped' | 'starting' | 'running' | 'building' | 'snapshotting'
  started_at: number
  pid?: number
  memory?: string
  last_message: string
  maintenance_active?: boolean
}

export interface CheckUpdateResult {
  has_update: boolean
  current_version?: string
  remote_version?: string
  message: string
}

export interface RuntimeVersionsResult {
  current_version: string
  versions: string[]
  recommended_version: string
  min_version: string
}

export interface SettingsConfig {
  registry: string
  proxy: string
  updateFeed: string
  closeToTray: boolean
  notificationsEnabled: boolean
  webPassword: string
}

export interface SnapshotMeta {
  id: string
  name: string
  created_at: number
  size_bytes: number
  pi_web_version: string
  format_version: number
}

export interface SnapshotSummary {
  items: SnapshotMeta[]
  total_size_bytes: number
}

export interface CreateSnapshotParams { name: string }

export interface DesktopState {
  revision: number
  appVersion: string
  page: 'chat' | 'manage'
  runtime: {
    status: 'stopped' | 'starting' | 'running'
    busy: boolean
    error: string
    progress: string
    version: string
    latest: string | null
    updateAvailable: boolean
    installed: boolean
    startedAt: number
    pid: number | null
    memoryBytes: number | null
  }
  settings: Omit<SettingsConfig, 'webPassword'> & { webPasswordSet: boolean }
  updates: {
    configured: boolean
    status: string
    version: string
    progress: number
    error: string
  }
  backups?: Array<{ id: string; label: string; createdAt: number; bytes: number; version: string; format: number }>
  logs?: string
}
