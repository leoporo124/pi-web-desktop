import { defineStore } from 'pinia'
import { ref, computed, onScopeDispose } from 'vue'
import type { StatusData, CheckUpdateResult, RuntimeVersionsResult, RequestResult } from '../types/api'
import { systemApi } from '../api'
import { invoke } from '../desktop'

export const useSystemStore = defineStore('system', () => {
  const statusData = ref<StatusData>({
    name: 'Pi Web',
    version: '-',
    status: 'stopped',
    started_at: 0,
    memory: '-',
    last_message: ''
  })

  const statusLoading = ref(false)
  const statusError = ref('')
  const activeAction = ref<string | null>(null)
  const isCheckingUpdate = ref(false)
  const isCheckingVersions = ref(false)
  const currentTime = ref(Date.now())
  const statusLoaded = ref(false)

  let clockTimer: ReturnType<typeof setInterval> | null = null
  function startClock() {
    if (clockTimer) return
    clockTimer = setInterval(() => {
      currentTime.value = Date.now()
    }, 1000)
  }

  function stopClock() {
    if (clockTimer) {
      clearInterval(clockTimer)
      clockTimer = null
    }
  }

  onScopeDispose(stopClock)

  function updateStatus(data: StatusData) {
    statusLoaded.value = true
    statusError.value = ''
    statusData.value = data
  }

  async function fetchStatus() {
    if (statusLoading.value) return
    statusLoading.value = true
    statusError.value = ''
    try {
      // App's single subscription applies revision-checked state and snapshots.
      await invoke('state')
    } catch {
      if (!statusLoaded.value) statusError.value = '无法读取应用状态，请重试。'
    } finally {
      statusLoading.value = false
    }
  }

  const isRunning = computed(() => statusData.value.status === 'running')
  const isStarting = computed(() => statusData.value.status === 'starting')
  const isBuilding = computed(() => statusData.value.status === 'building')
  const isSnapshotting = computed(() => statusData.value.status === 'snapshotting')
  const isActionLocked = computed(() => !statusLoaded.value || Boolean(activeAction.value) || Boolean(statusData.value.maintenance_active) || isBuilding.value || isStarting.value || isSnapshotting.value)

  const statusTagType = computed<'success' | 'warning' | 'info' | 'default'>(() => {
    if (statusData.value.maintenance_active) return 'info'
    if (isRunning.value) return 'success'
    if (isStarting.value) return 'warning'
    if (isBuilding.value || isSnapshotting.value) return 'info'
    return 'default'
  })

  const statusLabel = computed(() => {
    if (statusData.value.maintenance_active) return '维护中'
    if (isRunning.value) return '运行中'
    if (isStarting.value) return '启动中'
    if (isBuilding.value) {
      if (activeAction.value === 'upgrade' || statusData.value.last_message?.includes('更新')) {
        return '更新中'
      }
      return '部署中'
    }
    if (isSnapshotting.value) return '快照中'
    return '已停止'
  })

  function formatDuration(total: number): string {
    const h = Math.floor(total / 3600)
    const m = Math.floor((total % 3600) / 60)
    const s = total % 60
    if (h > 0) return `${h}小时${m}分${s}秒`
    if (m > 0) return `${m}分${s}秒`
    return `${s}秒`
  }

  const uptimeText = computed(() => {
    const s = statusData.value
    if (s.status !== 'running' || !s.started_at) return '-'
    const secs = Math.max(0, Math.floor((currentTime.value - s.started_at * 1000) / 1000))
    return formatDuration(secs)
  })

  async function sendAction(action: string, payload?: Record<string, unknown>): Promise<RequestResult<StatusData>> {
    if (isActionLocked.value) {
      return { success: false, message: '当前有任务正在进行中，请稍候' }
    }

    activeAction.value = action

    try {
      return await systemApi.sendAction(action, payload)
    } catch {
      return { success: false, message: '请求失败' }
    } finally {
      // Keep the lock for the actual IPC lifetime, including long installs.
      activeAction.value = null
    }
  }

  async function checkUpdate(): Promise<RequestResult<CheckUpdateResult>> {
    if (isCheckingUpdate.value) {
      return { success: false, message: '正在检查更新中，请稍候' }
    }
    isCheckingUpdate.value = true
    try {
      return await systemApi.checkUpdate()
    } finally {
      isCheckingUpdate.value = false
    }
  }

  async function fetchRuntimeVersions(): Promise<RequestResult<RuntimeVersionsResult>> {
    if (isCheckingVersions.value) {
      return { success: false, message: '正在获取版本列表，请稍候' }
    }
    isCheckingVersions.value = true
    try {
      return await systemApi.getRuntimeVersions()
    } finally {
      isCheckingVersions.value = false
    }
  }

  async function openBrowser(): Promise<void> {
    await invoke('open-browser')
  }

  return {
    statusData,
    statusLoaded,
    statusLoading,
    statusError,
    activeAction,
    isCheckingUpdate,
    isCheckingVersions,
    isActionLocked,
    isRunning,
    isStarting,
    isBuilding,
    isSnapshotting,
    statusTagType,
    statusLabel,
    uptimeText,
    startClock,
    updateStatus,
    fetchStatus,
    sendAction,
    checkUpdate,
    fetchRuntimeVersions,
    openBrowser
  }
})
