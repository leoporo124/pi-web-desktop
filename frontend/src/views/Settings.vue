<template>
  <div class="w-full flex-1 flex flex-col gap-4 sm:gap-6">
    <!-- Reused from the original launcher: page header, form cards and repair dialog. -->
    <ManageHeader>
      <h1 class="text-xl font-bold text-slate-800 dark:text-slate-100 tracking-tight">应用设置</h1>
      <div v-auto-animate class="flex items-center gap-2 shrink-0">
        <n-button v-if="isChanged" size="small" :disabled="saving || configLoading" @click="handleReset" class="!h-8 !px-3 rounded-lg text-xs font-medium">
          <template #icon><n-icon :size="15"><X /></n-icon></template>取消
        </n-button>
        <n-button type="primary" size="small" :loading="saving" :disabled="!isChanged || loadError || !configLoaded || configLoading || isActionLocked"
          @click="handleSave" class="!h-8 !px-3 rounded-lg text-xs font-medium shadow-xs shadow-fnos-blue/20">保存设置</n-button>
      </div>
    </ManageHeader>
    <div v-auto-animate class="w-full flex-1">
      <n-card v-if="loadError && !configLoaded" :bordered="false" class="shadow-sm py-12 text-center rounded-2xl">
        <n-empty description="配置加载失败"><template #extra><n-button size="small" secondary @click="configStore.fetchConfig(true)">重新加载</n-button></template></n-empty>
      </n-card>
      <n-form v-else ref="formRef" :model="config" :rules="rules" :disabled="saving || configLoading || !configLoaded" label-placement="top" size="medium">
        <div class="flex flex-col gap-4 sm:gap-6">
          <n-alert v-if="loadError" type="error">{{ lastErrorMessage }}</n-alert>
          <n-card title="网络与依赖源" :bordered="false" class="shadow-sm rounded-2xl">
            <div class="space-y-4">
              <n-form-item label="NPM 依赖源" path="registry">
                <n-select v-model:value="config.registry" :options="npmRegistryOptions" />
              </n-form-item>
              <n-form-item label="网络代理地址 (HTTP / HTTPS)" path="proxy">
                <n-input v-model:value="config.proxy" placeholder="留空跟随系统，或填写 http://127.0.0.1:7890" clearable />
              </n-form-item>
              <div class="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                代理用于下载与服务进程的联网请求，留空跟随系统代理，填写则使用自定义代理；系统未设置代理时直接连接。修改后重启空闲服务，不中断正在执行的任务。
              </div>
            </div>
          </n-card>
          <n-card title="桌面与数据" :bordered="false" class="shadow-sm rounded-2xl">
            <n-form-item label="浏览器访问密码（可选）" path="webPassword">
              <n-input v-model:value="config.webPassword" class="web-password-input" type="password" show-password-on="click" autocomplete="new-password" :maxlength="256" placeholder="留空直接访问，无需登录" clearable />
            </n-form-item>
            <p class="mb-4 text-xs text-slate-500 dark:text-slate-400 leading-relaxed">仅供本机浏览器访问；清空并保存即可取消密码。软件内工作台自动进入。修改后重启空闲服务，不中断正在执行的任务。</p>
            <div class="flex items-center justify-between gap-3">
              <span class="text-sm text-slate-800 dark:text-slate-100">关闭窗口后在托盘继续运行</span>
              <n-switch v-model:value="config.closeToTray" />
            </div>
            <div class="mt-4 flex items-center justify-between gap-3">
              <span class="text-sm text-slate-800 dark:text-slate-100">启用系统通知</span>
              <n-switch v-model:value="config.notificationsEnabled" aria-label="启用系统通知" />
            </div>
            <div class="mt-4"><n-button size="small" secondary @click="invoke('open-data')">打开数据目录</n-button></div>
            <div class="mt-3 text-xs text-slate-500 dark:text-slate-400">模型、插件与工具在工作台中设置，此处不重复配置。</div>
          </n-card>
          <n-card title="软件更新" :bordered="false" class="shadow-sm rounded-2xl">
            <div class="space-y-4">
              <div class="flex items-center justify-between gap-3">
                <span class="text-sm text-slate-800 dark:text-slate-100">当前版本 {{ desktopState?.appVersion }}</span>
                <n-button v-if="update?.status === 'available'" size="small" type="primary" :disabled="isActionLocked" @click="desktopUpdate('download-desktop-update')">下载 {{ update.version }}</n-button>
                <n-button v-else-if="update?.status === 'downloaded'" size="small" type="primary" :disabled="isActionLocked" @click="desktopUpdate('install-desktop-update')">重启并安装</n-button>
                <n-button v-else size="small" secondary :loading="['checking', 'downloading'].includes(update?.status || '')" :disabled="isActionLocked" @click="desktopUpdate('check-desktop-update')">检查更新</n-button>
              </div>
              <p class="text-xs text-slate-500 dark:text-slate-400 break-words" :role="update?.status === 'error' ? 'alert' : undefined">{{ updateDescription }}</p>
            </div>
          </n-card>
          <n-card title="重置修复" :bordered="false" class="shadow-sm rounded-2xl border border-rose-100 dark:border-rose-950/40">
            <div class="space-y-2">
              <div class="flex items-center justify-between gap-3">
                <span class="text-sm font-medium text-slate-800 dark:text-slate-100">保留数据并干净部署当前版本</span>
                <n-button type="error" size="small" secondary :loading="isBuilding" :disabled="isActionLocked || !systemStore.statusData.version" @click="handleRepairCurrent" class="shrink-0 !h-8 !px-3.5 rounded-xl">修复</n-button>
              </div>
              <p class="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">重新安装当前运行包，保留模型凭据、配置和会话。不会修改项目源码。</p>
            </div>
          </n-card>
        </div>
      </n-form>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onActivated } from 'vue'
import ManageHeader from '../components/ManageHeader.vue'
import { storeToRefs } from 'pinia'
import { NCard, NAlert, NForm, NFormItem, NInput, NSelect, NEmpty, NIcon, NButton, NSwitch, useMessage, useDialog, type FormInst, type FormRules } from 'naive-ui'
import { X } from '@vicons/tabler'
import { useConfigStore } from '../stores/config'
import { useSystemStore } from '../stores/system'
import { desktopState, invoke } from '../desktop'

const configStore = useConfigStore()
const systemStore = useSystemStore()
const { isBuilding, isActionLocked, isRunning } = storeToRefs(systemStore)
const { config, saving, loadError, lastErrorMessage, configLoaded, loading: configLoading, isChanged, isRuntimeChanged } = storeToRefs(configStore)
const message = useMessage()
const dialog = useDialog()
const formRef = ref<FormInst | null>(null)
const npmRegistryOptions = [
  { label: 'npm 官方源 (npmjs.org)', value: 'https://registry.npmjs.org' },
  { label: '国内镜像源 (npmmirror.com)', value: 'https://registry.npmmirror.com' }
]
const update = computed(() => desktopState.value?.updates)
const updateDescription = computed(() => {
  const state = update.value
  if (!state) return '从 GitHub 获取更新。'
  const descriptions: Record<string, string> = { idle: '从 GitHub 获取更新。', checking: '正在检查…', current: '已是最新版本。', available: `发现新版本 ${state.version}`, downloading: `正在下载 ${state.progress}%`, downloaded: '下载完成，安装前会确认。', error: state.error || '检查失败，请重试。' }
  return descriptions[state.status] || ''
})
const rules: FormRules = {
  proxy: { validator: (_rule, value: string) => !value || /^https?:\/\//.test(value) ? true : new Error('请使用 HTTP 或 HTTPS 代理'), trigger: 'blur' },
  webPassword: { validator: (_rule, value: string) => value.length <= 256 && !/[\x00-\x1f\x7f]/.test(value) ? true : new Error('密码不能包含换行或控制字符'), trigger: 'blur' }
}
onActivated(() => configStore.fetchConfig())
async function executeSave() {
  const result = await configStore.saveConfig()
  if (result.success) message.success('设置已保存')
  else message.error(result.message)
}
async function handleSave() {
  try { await formRef.value?.validate() } catch { return }
  if (isRuntimeChanged.value && isRunning.value) {
    dialog.warning({ title: '保存并重启服务？', content: '访问密码或代理修改后，会重启空闲的 Pi Web 服务，浏览器请从概览重新打开。有任务运行时不会保存或强制重启，请等任务结束后再试。', positiveText: '保存并重启', negativeText: '取消', onPositiveClick: executeSave })
  } else await executeSave()
}
function handleReset() { configStore.resetConfig(); formRef.value?.restoreValidation() }
function handleRepairCurrent() {
  dialog.warning({ title: '确认修复？', content: '联网重新安装当前底层版本，保留配置、密钥和会话。', positiveText: '确认修复', negativeText: '取消', onPositiveClick: async () => {
    const result = await systemStore.sendAction('repair')
    if (!result.success) message.error(result.message)
  } })
}
async function desktopUpdate(action: string) {
  try { await invoke(action) } catch (error: any) { message.error(error.message) }
}
</script>

<style scoped>
.web-password-input :deep(.n-input__suffix) {
  gap: 10px;
}
</style>
