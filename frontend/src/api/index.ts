// Keep the original management views/stores; only their transport changes.
import { invoke, toStatus } from '../desktop'
import type { RequestResult, SettingsConfig, CreateSnapshotParams } from '../types/api'

async function request<T>(task: () => Promise<T>): Promise<RequestResult<T>> {
  try { return { success: true, data: await task(), message: '操作完成' } }
  catch (error: any) { return { success: false, message: error.message.replace(/^Error invoking remote method '[^']+': Error: /, '') } }
}

export const systemApi = {
  checkUpdate: () => request(async () => {
    const result = await invoke('check-runtime-update')
    return { has_update: result.available, current_version: result.current, remote_version: result.latest, message: '当前没有可用的兼容更新' }
  }),
  getRuntimeVersions: () => request(() => invoke('runtime-versions')),
  sendAction: (action: string, payload?: Record<string, unknown>) => request(async () => {
    const actions: Record<string, string> = { deploy: 'install', upgrade: 'install', repair: 'install' }
    const state = await invoke(actions[action] || action, payload?.target_version)
    return toStatus(state)
  })
}

export const logApi = {
  clearLogs: () => request(async () => { await invoke('clear-log'); return true }),
  downloadLogs: () => invoke('export-log')
}

export const configApi = {
  getConfig: () => request(async () => await invoke('get-settings') as SettingsConfig),
  saveConfig: (config: SettingsConfig) => request(async () => {
    await invoke('save-settings', { ...config })
    return await invoke('get-settings') as SettingsConfig
  })
}

export const snapshotApi = {
  create: (params: CreateSnapshotParams) => request(() => invoke('backup', { ...params })),
  restore: (id: string) => request(() => invoke('restore', id)),
  delete: (id: string) => request(() => invoke('remove-backup', id))
}
