<template>
  <n-config-provider :theme="currentTheme" :theme-overrides="currentThemeOverrides">
    <n-global-style />
      <n-dialog-provider>
          <n-message-provider>
            <!-- 整体视口容器：Naive UI 原生 Layout -->
            <n-layout has-sider position="absolute" class="h-full w-full bg-fnos-bg" content-style="overflow: hidden;">
              <!-- 桌面端侧边栏 Sider：Naive UI 原生 NLayoutSider -->
              <n-layout-sider bordered :width="240" :native-scrollbar="false" class="hidden sm:block select-none z-10"
                content-style="display: flex; flex-direction: column; justify-content: space-between; height: 100%;">
                <!-- 顶部品牌与主导航菜单 -->
                <div class="flex flex-col gap-3 p-3">
                  <!-- 内置 Pi Web 版本及更新提示：与概览共用运行环境状态。 -->
                  <n-tooltip trigger="hover" placement="right">
                    <template #trigger>
                      <div data-runtime-brand @click="openRepo"
                        class="flex items-center gap-3 px-3 py-3 rounded-2xl bg-slate-50 dark:bg-white/[0.04] border border-slate-100/80 dark:border-white/[0.06] transition-all duration-200 hover:border-slate-200 dark:hover:border-white/[0.12] hover:bg-slate-100/50 dark:hover:bg-white/[0.07] cursor-pointer group select-none">
                        <img :src="iconUrl" alt="Pi Web"
                          class="w-8 h-8 rounded-xl object-contain shrink-0 transition-transform duration-200 group-hover:scale-105" />
                        <div class="min-w-0 flex-1">
                          <div class="flex items-center justify-between gap-1.5">
                            <div
                              class="text-sm font-bold text-slate-800 dark:text-slate-100 leading-tight truncate group-hover:text-fnos-blue dark:group-hover:text-blue-400 transition-colors">
                             Pi Web
                             </div>
                            <span v-if="runtimeHasUpdate"
                              class="text-[10px] font-mono px-1.5 py-0.5 rounded-full bg-blue-50 dark:bg-blue-950/60 border border-blue-200/80 dark:border-blue-800/60 text-fnos-blue dark:text-blue-400 font-semibold leading-none shrink-0 shadow-xs transition-transform group-hover:scale-105">
                              Update
                            </span>
                          </div>
                          <div class="text-[11px] text-slate-400 dark:text-slate-500 font-medium truncate mt-0.5">
                              {{ runtimeVersion }}
                          </div>
                        </div>
                      </div>
                    </template>
                    <span>访问 Pi Web 项目仓库</span>
                  </n-tooltip>

                  <!-- 主导航菜单 -->
                  <n-menu :value="activePage" :options="menuOptions" @update:value="handleMenuSelect" />
                </div>

                <!-- 底部设置项：统一采用 NMenu 驱动交互与主题高亮 -->
                <div class="p-3">
                  <n-divider class="!my-2" />
                  <n-menu :value="activePage" :options="settingsMenuOptions" @update:value="handleMenuSelect" />
                </div>
              </n-layout-sider>

              <!-- 右侧主界面（滚动 Content + 移动端 Footer） -->
              <n-layout class="h-full min-h-0 min-w-0 flex-1 flex flex-col overflow-hidden bg-fnos-bg"
                content-style="display: flex; flex-direction: column; height: 100%; min-height: 0; overflow: hidden;">
                <div class="manage-header-shell">
                  <div id="manage-header" data-manage-header class="w-full max-w-6xl min-w-0 flex items-center justify-between gap-3">
                    <component :is="headerContent" />
                  </div>
                </div>
                <!-- 主内容滚动区域：Naive UI 原生 NLayoutContent -->
                  <n-layout-content data-manage-content :native-scrollbar="false" content-class="app-content-scroll"
                  content-style="min-height: 100%; display: flex; flex-direction: column; align-items: center;"
                  class="flex-1 min-h-0 min-w-0">
                  <!-- 全局统一宽度约束容器 -->
                  <div data-manage-motion :data-workspace-covered="desktopState?.page === 'chat'" class="w-full max-w-6xl flex-1 flex flex-col min-h-0">
                    <Transition name="view-fade">
                      <KeepAlive>
                        <component :is="currentView" :key="tab" />
                      </KeepAlive>
                    </Transition>
                  </div>
                  <n-back-top :bottom="70" :right="20" class="sm:!bottom-8 sm:!right-8" />
                </n-layout-content>

                <!-- 移动端底部导航 Tabbar：全套纯正 Naive UI 组件 -->
                <n-layout-footer bordered position="absolute"
                  class="sm:hidden z-50 !bg-fnos-card/95 !backdrop-blur-md px-1 pt-1 shadow-lg mobile-tabbar-footer">
                  <n-flex justify="space-around" align="center" :wrap="false" class="w-full">
                    <n-button v-for="t in mobileTabs" :key="t.key" text :type="activePage === t.key ? 'primary' : 'default'"
                      @click="handleMenuSelect(t.key)" class="flex-1 !py-1 !px-0 transition-transform duration-150 active:scale-90">
                      <div class="flex flex-col items-center gap-0.5 select-none">
                        <n-icon :size="20" class="transition-transform duration-200"
                          :class="activePage === t.key ? 'scale-110' : 'scale-100'">
                          <component :is="t.icon" />
                        </n-icon>
                        <span class="text-[10.5px] leading-tight transition-colors duration-150 whitespace-nowrap"
                          :class="activePage === t.key ? 'font-bold text-fnos-blue dark:text-blue-400' : 'font-normal text-slate-500 dark:text-slate-400'">
                          {{ t.label }}
                        </span>
                      </div>
                    </n-button>
                  </n-flex>
                </n-layout-footer>
              </n-layout>
            </n-layout>
          </n-message-provider>
      </n-dialog-provider>
  </n-config-provider>
</template>

<script setup lang="ts">
import { h, ref, shallowRef, provide, computed, watch, onMounted, nextTick, type Component, type Slot } from 'vue'
import {
  NConfigProvider,
  NGlobalStyle,
  NMessageProvider,
  NDialogProvider,
  NLayout,
  NLayoutSider,
  NLayoutContent,
  NLayoutFooter,
  NMenu,
  NDivider,
  NFlex,
  NButton,
  NBackTop,
  NIcon,
  NTooltip,
  darkTheme,
  useOsTheme,
  type MenuOption
} from 'naive-ui'
import {
  Dashboard,
   MessageCircle,
  FileText,
  Settings,
   History
} from '@vicons/tabler'
import { getThemeOverrides } from './theme'
import Overview from './views/Overview.vue'
import Logs from './views/Logs.vue'
import SettingsView from './views/Settings.vue'
import Snapshots from './views/Snapshots.vue'
import { useAppStore } from './stores/app'
import { useSystemStore } from './stores/system'
import { desktopState, invoke } from './desktop'

const appStore = useAppStore()
const systemStore = useSystemStore()
const headerContent = shallowRef<Slot>()
provide('manage-header', (slot: Slot) => { headerContent.value = slot })
const runtimeVersion = computed(() => {
  if (!desktopState.value) return '读取中…'
  const version = desktopState.value.runtime.version
  return version ? `v${version}` : '未部署'
})
const runtimeHasUpdate = computed(() => desktopState.value?.runtime.updateAvailable === true)
const iconUrl = `${import.meta.env.BASE_URL}icon.png`
const osTheme = useOsTheme()
const themeMode = ref<'light' | 'dark'>(osTheme.value === 'dark' ? 'dark' : 'light')

// 监听系统偏好自动切换（当非宿主覆盖时）
watch(osTheme, (newOsTheme) => {
  themeMode.value = newOsTheme === 'dark' ? 'dark' : 'light'
})

// 同步 HTML 根节点 class 与 dataset
watch(themeMode, (mode) => {
  document.documentElement.dataset.theme = mode
  if (mode === 'dark') {
    document.documentElement.classList.add('dark')
  } else {
    document.documentElement.classList.remove('dark')
  }
}, { immediate: true })

const currentTheme = computed(() => (themeMode.value === 'dark' ? darkTheme : null))
const currentThemeOverrides = computed(() => getThemeOverrides(themeMode.value))

type TabKey = 'overview' | 'snapshots' | 'logs' | 'settings'

const tabLabels: Record<TabKey, string> = {
  overview: '概览 · Pi Web',
  snapshots: '快照管理 · Pi Web',
  logs: '运行日志 · Pi Web',
  settings: '应用设置 · Pi Web'
}

const views: Record<TabKey, Component> = {
  overview: Overview,
  logs: Logs,
  snapshots: Snapshots,
  settings: SettingsView
}

function renderIcon(icon: Component) {
  return () => h(NIcon, null, { default: () => h(icon) })
}

const menuOptions = computed<MenuOption[]>(() => [
  { key: 'chat', label: '工作台', icon: renderIcon(MessageCircle), disabled: !systemStore.isRunning },
  { key: 'overview', label: '概览', icon: renderIcon(Dashboard) },
  { key: 'snapshots', label: '快照管理', icon: renderIcon(History) },
  { key: 'logs', label: '运行日志', icon: renderIcon(FileText) }
])

const settingsMenuOptions: MenuOption[] = [
  { key: 'settings', label: '应用设置', icon: renderIcon(Settings) }
]

const mobileTabs = [
  { key: 'overview' as TabKey, label: '概览', icon: Dashboard },
  { key: 'snapshots' as TabKey, label: '快照', icon: History },
  { key: 'logs' as TabKey, label: '日志', icon: FileText },
  { key: 'settings' as TabKey, label: '设置', icon: Settings }
]

const tab = computed<TabKey>({
  get: () => Object.prototype.hasOwnProperty.call(views, appStore.currentTab) ? appStore.currentTab as TabKey : 'overview',
  set: (v) => appStore.setTab(v)
})

const requestedPage = ref<string | null>(null)
const activePage = computed(() => requestedPage.value || (desktopState.value?.page === 'chat' ? 'chat' : tab.value))

watch(activePage, (newPage) => {
    document.title = newPage === 'chat' ? '工作台 · Pi Web' : tabLabels[newPage as TabKey]
}, { immediate: true })

let menuRequest = 0
const handleMenuSelect = async (key: string) => {
  if (key !== 'chat' && !Object.prototype.hasOwnProperty.call(views, key)) return
  const request = ++menuRequest
  requestedPage.value = key
  try {
    if (key === 'chat') { await invoke('page', 'chat'); return }
    tab.value = key as TabKey
    // Render the requested management tab underneath the opaque native workspace
    // before revealing it. No v-show blank frame or second hidden Vue transition.
    await nextTick()
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    if (request === menuRequest) await invoke('page', 'manage')
  } finally {
    if (request === menuRequest) requestedPage.value = null
  }
}

const currentView = computed(() => views[tab.value])

watch(tab, () => {
  const scroll = document.querySelector('[data-manage-content] .n-scrollbar-container')
  if (scroll) scroll.scrollTop = 0
}, { flush: 'sync' })

function openRepo() {
  void invoke('open-upstream')
}

onMounted(() => {
  appStore.init()
})
</script>

<style scoped>
.manage-header-shell {
  flex-shrink: 0;
  display: flex;
  justify-content: center;
  padding: 20px 14px 10px;
}

#manage-header {
  height: 36px;
}

:deep(.app-content-scroll) {
  padding: 14px 14px calc(68px + env(safe-area-inset-bottom, 0px)) 14px;
}

.mobile-tabbar-footer {
  padding-bottom: calc(8px + env(safe-area-inset-bottom, 0px));
}

@media (min-width: 640px) {
  .manage-header-shell {
    padding: 32px 24px 10px;
  }

  :deep(.app-content-scroll) {
    padding: 24px;
  }
}
</style>
