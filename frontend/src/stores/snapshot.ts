import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import type { SnapshotMeta, SnapshotSummary, CreateSnapshotParams, RequestResult } from '../types/api'
import { snapshotApi } from '../api'
import { desktopState } from '../desktop'

export const useSnapshotStore = defineStore('snapshot', () => {
  const snapshots = ref<SnapshotMeta[]>([])
  const totalSizeBytes = ref(0)
  const loading = ref(true)
  const actionLoading = ref(false)
  const progressAction = ref<'create' | 'restore' | ''>('')
  const progressVisible = computed(() => Boolean(progressAction.value))
  // The backend reports stages, not a measured percentage.
  const progressTitle = computed(() => desktopState.value?.runtime.progress ||
    (progressAction.value === 'restore' ? '正在校验并还原快照…' : '正在创建快照…'))

  function updateSummary(summary: SnapshotSummary) {
    snapshots.value = summary.items
    totalSizeBytes.value = summary.total_size_bytes
    loading.value = false
  }

  async function runTask<T>(action: 'create' | 'restore' | '', task: () => Promise<RequestResult<T>>): Promise<RequestResult<T>> {
    if (actionLoading.value) return { success: false, message: '快照操作正在进行，请稍候' }
    actionLoading.value = true
    progressAction.value = action
    try {
      return await task()
    } finally {
      actionLoading.value = false
      progressAction.value = ''
    }
  }

  const createSnapshot = (params: CreateSnapshotParams) => runTask('create', () => snapshotApi.create(params))
  const restoreSnapshot = (id: string) => runTask('restore', () => snapshotApi.restore(id))
  const deleteSnapshot = (id: string) => runTask('', () => snapshotApi.delete(id))

  return { snapshots, totalSizeBytes, loading, actionLoading, progressVisible, progressTitle,
    updateSummary, createSnapshot, restoreSnapshot, deleteSnapshot }
})
