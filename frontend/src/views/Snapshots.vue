<template>
  <div class="w-full flex-1 flex flex-col gap-3.5 sm:gap-6 pb-20 sm:pb-6">
    <!-- 页头：桌面与移动端响应式布局 -->
    <ManageHeader>
      <div class="flex items-baseline gap-2 min-w-0">
        <h1 class="text-lg sm:text-xl font-bold text-slate-800 dark:text-slate-100 tracking-tight shrink-0">快照管理</h1>
        <span v-if="snapshots.length" class="text-xs text-slate-400 dark:text-slate-500 font-medium truncate"
          :title="`共 ${snapshots.length} 个 · ${formatSize(totalSizeBytes)}`">
          共 {{ snapshots.length }} 个 · {{ formatSize(totalSizeBytes) }}
        </span>
      </div>

      <div class="flex items-center gap-1.5 sm:gap-2 shrink-0">
        <n-button type="primary" size="small" :disabled="actionLoading || !desktopState?.runtime.installed || desktopState.runtime.busy" @click="openCreateModal"
          class="!px-3 sm:!h-9 rounded-lg">
          创建快照
        </n-button>
      </div>
    </ManageHeader>

    <!-- 快照任务阶段提示 -->
    <n-collapse-transition :show="progressVisible">
      <div role="status"
        class="p-3 sm:p-4 rounded-xl sm:rounded-2xl bg-fnos-card border border-blue-100 dark:border-blue-900/40 shadow-sm flex flex-col gap-2">
        <div class="flex items-center justify-between text-xs sm:text-sm gap-2">
          <div class="flex items-center gap-2 font-medium text-slate-700 dark:text-slate-200 min-w-0 flex-1">
            <n-spin v-if="actionLoading" :size="14" class="shrink-0" />
            <span class="truncate" :title="progressTitle">{{ progressTitle }}</span>
          </div>
        </div>
      </div>
    </n-collapse-transition>

    <!-- 快照列表 / 空状态 -->
    <div class="w-full flex-1">
      <n-card v-if="!snapshots.length && !loading" :bordered="false" class="py-12 text-center shadow-sm rounded-2xl">
        <n-empty description="暂无快照备份">
          <template #icon>
            <n-icon :size="48" class="text-slate-300 dark:text-slate-600">
              <History />
            </n-icon>
          </template>
        </n-empty>
      </n-card>

      <!-- 单列快照卡片流（一行一个，融合工作区卡片设计风格） -->
      <div v-else class="flex flex-col gap-2.5 sm:gap-3">
        <n-card v-for="item in snapshots" :key="item.id" :bordered="false"
          class="select-none shadow-sm rounded-2xl" content-style="padding: 14px 18px;">
          <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4">
            <!-- 左侧核心信息 -->
            <div class="flex items-start sm:items-center gap-2.5 sm:gap-3.5 min-w-0 flex-1">
              <!-- 时光机图标：工作区同款层次感底色与 hover 缩放高亮 -->
              <div
                class="w-10 h-10 rounded-xl bg-slate-100 dark:bg-white/[0.06] text-slate-500 dark:text-slate-400 flex items-center justify-center shrink-0 mt-0.5 sm:mt-0">
                <n-icon :size="20">
                  <History />
                </n-icon>
              </div>

              <!-- 标题与标签行容器 -->
              <div class="min-w-0 flex-1 space-y-1 sm:space-y-1.5">
                <!-- 第一行：标题 + 仅数据徽章 + 版本标签（单行自适应截断） -->
                <div class="flex items-center gap-1.5 sm:gap-2 min-w-0">
                  <span
                      class="text-sm sm:text-base font-semibold text-slate-800 dark:text-slate-100 truncate min-w-0"
                    :title="item.name">
                    {{ item.name }}
                  </span>

                  <!-- 语义化版本标签 (Semver) -->
                  <n-tag size="tiny" :bordered="false"
                    class="shrink-0 font-mono text-[10px] sm:text-xs bg-slate-100 dark:bg-white/[0.08] text-slate-600 dark:text-slate-300">
                    {{ formatSnapshotVersion(item) }}
                  </n-tag>

                  <!-- 旧版不兼容标签 -->
                  <n-tag v-if="isLegacySnapshot(item)" type="warning" size="tiny" :bordered="false"
                    class="shrink-0 text-[10px] sm:text-xs">
                    不兼容
                  </n-tag>
                </div>

                  <!-- 创建时间与归档大小 -->
                <div
                  class="text-[11px] sm:text-xs text-slate-400 dark:text-slate-500 flex items-center flex-wrap gap-x-2.5 gap-y-0.5">
                  <div class="flex items-center gap-1 shrink-0">
                    <n-icon :size="12">
                      <Clock />
                    </n-icon>
                    <span>{{ formatTime(item.created_at) }}</span>
                  </div>
                  <span>·</span>
                  <span>{{ formatSize(item.size_bytes) }}</span>
                </div>
              </div>
            </div>

            <!-- 右侧 / 移动端底部操作栏 -->
            <div
              class="flex items-center justify-end gap-2 shrink-0 pt-2 border-t border-slate-100/80 dark:border-white/[0.04] sm:border-0 sm:pt-0">
              <n-tooltip v-if="isLegacySnapshot(item)" trigger="hover">
                <template #trigger>
                  <span>
                    <n-button secondary type="primary" size="small" disabled
                      class="!h-7 sm:!h-8 !px-2.5 sm:!px-3 rounded-lg text-xs font-medium opacity-50 cursor-not-allowed">
                      <template #icon>
                        <n-icon>
                          <Rotate />
                        </n-icon>
                      </template>
                      还原
                    </n-button>
                  </span>
                </template>
                该快照格式不受当前管理器支持
              </n-tooltip>

              <n-button v-else secondary type="primary" size="small" :disabled="actionLoading"
                @click="promptRestore(item)"
                class="!h-7 sm:!h-8 !px-2.5 sm:!px-3 rounded-lg text-xs font-medium transition-transform duration-150 active:scale-95">
                <template #icon>
                  <n-icon>
                    <Rotate />
                  </n-icon>
                </template>
                还原
              </n-button>

               <n-button secondary size="small" :disabled="actionLoading" @click="invoke('export-backup', item.id)">导出</n-button>
               <n-button secondary type="error" size="small" :disabled="actionLoading" @click="promptDelete(item)"
                class="!h-7 sm:!h-8 !px-2.5 sm:!px-3 rounded-lg text-xs font-medium transition-transform duration-150 active:scale-95">
                <template #icon>
                  <n-icon>
                    <Trash />
                  </n-icon>
                </template>
                删除
              </n-button>
            </div>
          </div>
        </n-card>
      </div>
    </div>
    <!-- 创建快照弹窗 -->
    <n-modal v-model:show="showCreateModal" preset="dialog" title="创建 Pi Web 快照" positive-text="创建快照" negative-text="取消"
      :loading="actionLoading" @positive-click="handleCreateSnapshot">
      <div class="space-y-3.5 pt-1 text-xs">
        <!-- 快照说明 -->
        <div
          class="p-2 rounded-xl bg-slate-50 dark:bg-white/[0.03] border border-slate-200/60 dark:border-white/[0.06] text-[11.5px] text-slate-500 dark:text-slate-400">
          备份配置、模型凭据和会话，不包含项目源码、缓存及运行包。创建时暂停空闲服务，完成后恢复。备份可能包含 API 密钥，请妥善保管。
        </div>

        <div class="space-y-1.5">
          <div class="flex items-center justify-between font-medium text-slate-700 dark:text-slate-200">
            <span>快照名称</span>
            <span v-if="isDuplicateName" class="text-[11px] text-amber-500 font-normal">已存在同名快照</span>
          </div>
          <n-input v-model:value="snapName" placeholder="请输入快照名称" autofocus maxlength="40"
            :status="isDuplicateName ? 'warning' : undefined" />
        </div>
      </div>
    </n-modal>
  </div>
</template>

<script setup lang="ts">
import { ref, computed } from 'vue'
import ManageHeader from '../components/ManageHeader.vue'
import { storeToRefs } from 'pinia'
import {
  NButton,
  NCard,
  NEmpty,
  NIcon,
  NTag,
  NInput,
  NModal,
  NCollapseTransition,
  NSpin,
  NTooltip,
  useMessage,
  useDialog
} from 'naive-ui'
import {
  History,
  Clock,
  Trash,
   Rotate
} from '@vicons/tabler'
import { useSnapshotStore } from '../stores/snapshot'
import { desktopState, invoke } from '../desktop'
import type { SnapshotMeta } from '../types/api'

const message = useMessage()
const dialog = useDialog()
const snapshotStore = useSnapshotStore()

const {
  snapshots,
  totalSizeBytes,
  loading,
  actionLoading,
  progressVisible,
  progressTitle
} = storeToRefs(snapshotStore)

// 创建弹窗状态
const showCreateModal = ref(false)
const snapName = ref('')

const isDuplicateName = computed(() => {
  const name = snapName.value.trim().toLowerCase()
  if (!name) return false
  return snapshots.value.some(s => (s.name || '').trim().toLowerCase() === name)
})

function formatSnapshotVersion(item: SnapshotMeta): string {
  return item.pi_web_version ? `Pi Web ${item.pi_web_version}` : '-'
}

function isLegacySnapshot(item: SnapshotMeta): boolean {
  return item.format_version !== 1
}

function openCreateModal() {
  const d = new Date()
  let baseName = `快照_${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}`
  if (snapshots.value.some(s => (s.name || '').trim().toLowerCase() === baseName.toLowerCase())) {
    baseName += `_${pad(d.getSeconds())}`
  }
  snapName.value = baseName
  showCreateModal.value = true
}

function handleCreateSnapshot() {
  const name = snapName.value.trim()
  if (!name) {
    message.warning('请输入快照名称')
    return false
  }
  if (isDuplicateName.value) {
    message.warning(`已存在同名快照「${name}」，请更换名称`)
    return false
  }

  showCreateModal.value = false

  void snapshotStore.createSnapshot({
    name,
  }).then(res => {
    if (res.success) {
      message.success('快照已创建')
    } else {
      message.error(res.message || '创建快照失败')
    }
  }).catch((err: any) => {
    message.error(err?.message || '创建快照失败')
  })

  return true
}

function promptRestore(item: SnapshotMeta) {
  dialog.warning({
    title: '确认还原快照？',
    content: `确定还原快照「${item.name}」吗？将还原 Pi Web ${item.pi_web_version} 对应的配置、模型凭据和会话；版本不同时先联网安装精确版本。还原前自动备份当前数据，项目源码不受影响。`,
    positiveText: '确认还原',
    negativeText: '取消',
    onPositiveClick: () => {
      void handleRestore(item.id)
    }
  })
}

function promptDelete(item: SnapshotMeta) {
  dialog.warning({
    title: '确认删除快照？',
    content: `确定永久删除快照「${item.name}」？此操作不可撤回。`,
    positiveText: '确认删除',
    negativeText: '取消',
    onPositiveClick: () => {
      void handleDelete(item.id)
    }
  })
}

async function handleRestore(id: string) {
  try {
    const res = await snapshotStore.restoreSnapshot(id)
    if (res.success) {
      message.success('快照已还原')
    } else {
      message.error(res.message || '还原快照失败')
    }
  } catch (err: any) {
    message.error(err?.message || '还原快照失败')
  }
}

async function handleDelete(id: string) {
  try {
    const res = await snapshotStore.deleteSnapshot(id)
    if (res.success) {
      message.success('已删除')
    } else {
      message.error(res.message || '删除失败')
    }
  } catch (err: any) {
    message.error(err?.message || '删除失败')
  }
}

function formatSize(bytes: number) {
  if (!bytes || bytes <= 0) return '0 B'
  const k = 1024
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB']
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(k)), sizes.length - 1)
  return (bytes / Math.pow(k, i)).toFixed(1) + ' ' + sizes[i]
}

function formatTime(timestamp: number) {
  if (!timestamp) return '-'
  const d = new Date(timestamp * 1000)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function pad(n: number) {
  return n < 10 ? '0' + n : String(n)
}

</script>
