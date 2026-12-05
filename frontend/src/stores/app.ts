import { defineStore } from 'pinia'
import { ref, watch, onScopeDispose } from 'vue'
import { desktopState, acceptState, toStatus, toSnapshots } from '../desktop'
import { useSystemStore } from './system'
import { useLogStore } from './log'
import { useSnapshotStore } from './snapshot'

export const useAppStore = defineStore('app', () => {
  const currentTab = ref('overview')
  let initialized = false
  const disposers: Array<() => void> = []
  function setTab(tab: string) { currentTab.value = tab }
  function init() {
    if (initialized) return
    initialized = true
    const system = useSystemStore()
    const logs = useLogStore()
    const snapshots = useSnapshotStore()
    system.startClock()
    disposers.push(watch(desktopState, state => {
      if (!state) return
      system.updateStatus(toStatus(state))
      if (state.backups) snapshots.updateSummary(toSnapshots(state))
      if (state.logs !== undefined) logs.setLogs([state.logs])
    }))
    disposers.push(window.piDesktop.subscribe(acceptState))
    disposers.push(window.piDesktop.onLog(line => logs.appendChunk(line + '\n')))
    void system.fetchStatus()
  }
  onScopeDispose(() => disposers.forEach(dispose => dispose()))
  return { currentTab, setTab, init }
})
