import { defineStore } from 'pinia'
import { ref, computed, toRaw } from 'vue'
import { configApi } from '../api'
import type { SettingsConfig } from '../types/api'

export const useConfigStore = defineStore('config', () => {
  const config = ref<SettingsConfig>({ registry: 'https://registry.npmjs.org', proxy: '', updateFeed: '', closeToTray: true, notificationsEnabled: true, webPassword: '' })
  const savedConfig = ref<SettingsConfig | null>(null)
  const loading = ref(false)
  const saving = ref(false)
  const loadError = ref(false)
  const lastErrorMessage = ref('')
  const configLoaded = ref(false)
  const isChanged = computed(() => !!savedConfig.value && JSON.stringify(config.value) !== JSON.stringify(savedConfig.value))
  const isRuntimeChanged = computed(() => !!savedConfig.value && (config.value.proxy !== savedConfig.value.proxy || config.value.webPassword !== savedConfig.value.webPassword))
  function resetConfig() { if (savedConfig.value) config.value = { ...savedConfig.value } }
  async function fetchConfig(discard = false) {
    if (loading.value || saving.value) return
    loading.value = true
    loadError.value = false
    try {
      const result = await configApi.getConfig()
      if (!result.success) { loadError.value = true; lastErrorMessage.value = result.message; return }
      if (discard || !isChanged.value) config.value = { ...result.data }
      savedConfig.value = { ...result.data }
      configLoaded.value = true
    } finally { loading.value = false }
  }
  async function saveConfig() {
    saving.value = true
    try {
      const result = await configApi.saveConfig(toRaw(config.value))
      if (result.success) { config.value = { ...result.data }; savedConfig.value = { ...result.data } }
      return result
    } finally { saving.value = false }
  }
  return { config, savedConfig, loading, saving, loadError, lastErrorMessage, configLoaded, isChanged, isRuntimeChanged, resetConfig, fetchConfig, saveConfig }
})
