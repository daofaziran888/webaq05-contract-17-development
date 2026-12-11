<template>
  <section class="page recovery">
    <div class="page-head"><h2>冷档恢复</h2></div>

    <section class="desk-panel" aria-labelledby="bundle-title">
      <h3 id="bundle-title">制作冷档恢复申请</h3>
      <p class="hint">同一合同的多次交付装入一次申请；只拿到候选预览的文件标为候选，留待补证。</p>
      <div class="desk-actions">
        <label>载入实际交付件
          <input type="file" accept="application/json,.json" @change="chooseBundleCopy($event, false)" />
        </label>
        <label>载入候选预览
          <input type="file" accept="application/json,.json" @change="chooseBundleCopy($event, true)" />
        </label>
      </div>
      <ul v-if="staged.length" class="reply-list">
        <li v-for="entry in staged" :key="entry.copy.reference">
          {{ entry.copy.reference }} · {{ entry.candidate ? '候选预览（待补证）' : '实际交付件' }}
          <button class="btn" type="button" @click="staged = staged.filter(item => item.copy.reference !== entry.copy.reference)">移除</button>
        </li>
      </ul>
      <form class="desk-actions" @submit.prevent="createBundle">
        <label class="inline-field">恢复申请号
          <input v-model="bundleId" required maxlength="48" />
        </label>
        <button class="btn primary" type="submit" :disabled="!staged.length">生成并下载恢复申请</button>
      </form>
    </section>

    <p v-if="message" class="desk-feedback" role="status">{{ message }}</p>

    <section class="desk-panel" aria-labelledby="request-title">
      <h3 id="request-title">恢复办理</h3>
      <div class="desk-actions">
        <label>打开冷档恢复申请
          <input type="file" accept="application/json,.json" @change="openRequest" />
        </label>
      </div>
      <label v-if="docket.recoveries.length" class="desk-field">恢复申请
        <select v-model="requestId">
          <option value="">请选择恢复申请</option>
          <option v-for="request in docket.recoveries" :key="request.id" :value="request.id">
            {{ request.id }} · {{ request.documentId }} · {{ request.items.length }} 份
          </option>
        </select>
      </label>
      <p v-else>还没有打开的恢复申请。</p>

      <article v-if="request" class="request-detail">
        <p>合同 {{ request.documentId }} · 交付对象 {{ request.counterparty }} · 申请 {{ request.id }}</p>
        <label class="inline-field">当班档案员
          <input v-model="archivist" maxlength="48" placeholder="填写档案员姓名" />
        </label>
        <ul class="item-list">
          <li v-for="item in request.items" :key="item.reference" class="item-card">
            <header>
              <strong>{{ item.reference }}</strong>
              <span class="state" :data-state="item.state">{{ item.candidate ? '候选 · ' : '' }}{{ item.state }}</span>
            </header>
            <ContractSections :sections="item.copy.sections" />
            <dl class="item-meta">
              <div><dt>签发时间</dt><dd>{{ item.copy.issuedAt }}</dd></div>
              <div><dt>实际实收时间</dt><dd>{{ item.receivedAt ?? '—' }}</dd></div>
              <div><dt>恢复时间</dt><dd>{{ item.restoredAt ?? '—' }}</dd></div>
              <div><dt>冷档归档号</dt><dd>{{ item.archiveId ?? '—' }}</dd></div>
            </dl>

            <div class="desk-actions">
              <button
                v-if="item.archivedAt"
                class="btn"
                type="button"
                @click="downloadArchivedCopy(item.copy)"
              >
                重做合格查阅件
              </button>
              <label v-if="item.state === '待补证'">
                补入实际交付件
                <input type="file" accept="application/json,.json" @change="replaceCopy($event, item.reference)" />
              </label>
              <label :class="{ disabled: item.state === '已恢复' || !!item.archivedAt }">
                核对收件回执
                <input
                  type="file"
                  accept="application/json,.json"
                  :disabled="item.state === '已恢复' || !!item.archivedAt"
                  @change="submitReceipt($event, item.reference)"
                />
              </label>
              <form class="desk-actions" @submit.prevent="archiveItem(item.reference, $event)">
                <label class="inline-field">冷档归档号
                  <input name="archiveId" required maxlength="48" :disabled="item.state !== '已恢复' || !!item.archivedAt" />
                </label>
                <button class="btn primary" type="submit" :disabled="item.state !== '已恢复' || !!item.archivedAt">
                  独立归档
                </button>
              </form>
            </div>

            <ul v-if="item.attempts.length" class="attempt-list">
              <li v-for="(attempt, index) in item.attempts" :key="index" :class="{ mismatch: !attempt.matched }">
                {{ attempt.archivist }} · {{ attempt.matched ? '匹配' : '不匹配' }} ·
                回执实收 {{ attempt.acknowledgedAt }} · 判定 {{ attempt.decidedAt }}
              </li>
            </ul>
          </li>
        </ul>
      </article>
    </section>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import ContractSections from '@/components/ContractSections.vue'
import {
  archiveRecoveryItem, buildRecoveryBundle, downloadCopy, downloadJson, inspectRecoveryReceipt, loadDocket,
  openRecovery, readCopy, readRecoveryBundle, replaceRecoveryCopy, submitRecoveryReceipt, updateDocket,
} from '@/domain/material-circulation'
import type { Copy, Docket, RecoveryBundleEntry } from '@/domain/material-circulation'

const docket = ref<Docket>({ reviews: [], deliveries: [], replies: [], dispatches: [], recoveries: [] })
const message = ref('')
const staged = ref<RecoveryBundleEntry[]>([])
const bundleId = ref('')
const requestId = ref('')
const archivist = ref('')

const request = computed(() => docket.value.recoveries.find(item => item.id === requestId.value))

function refresh() {
  try {
    docket.value = loadDocket(localStorage)
  } catch {
    message.value = '本地恢复记录无法读取，请保留原文件以备核查。'
  }
}

onMounted(() => {
  refresh()
  window.addEventListener('storage', refresh)
})
onUnmounted(() => window.removeEventListener('storage', refresh))

function change(action: (current: Docket) => void, feedback: string): boolean {
  try {
    docket.value = updateDocket(localStorage, action)
    message.value = feedback
    return true
  } catch (error) {
    message.value = error instanceof Error ? error.message : '恢复无法办理'
    return false
  }
}

async function readFile(event: Event): Promise<{ file: File; input: HTMLInputElement; text: string } | null> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return null
  const text = await file.text()
  return { file, input, text }
}

async function chooseBundleCopy(event: Event, candidate: boolean) {
  try {
    const picked = await readFile(event)
    if (!picked) return
    const copy = readCopy(picked.text)
    if (staged.value.some(entry => entry.copy.reference === copy.reference)) {
      throw new Error(`${copy.reference} 已经加入申请`)
    }
    staged.value.push({ copy, candidate })
    message.value = `${copy.reference} 已作为${candidate ? '候选预览' : '实际交付件'}加入。`
  } catch (error) {
    message.value = error instanceof Error ? error.message : '交付件无法载入'
  } finally {
    (event.target as HTMLInputElement).value = ''
  }
}

function createBundle() {
  try {
    const bundle = buildRecoveryBundle(bundleId.value, staged.value)
    downloadJson(bundle, `${bundle.id}-recovery.json`)
    staged.value = []
    bundleId.value = ''
    message.value = '冷档恢复申请已生成并下载。'
  } catch (error) {
    message.value = error instanceof Error ? error.message : '恢复申请无法生成'
  }
}

async function openRequest(event: Event) {
  try {
    const picked = await readFile(event)
    if (!picked) return
    if (picked.file.size > 2 * 1024 * 1024) throw new Error('恢复申请超过 2 MiB')
    const bundle = readRecoveryBundle(picked.text)
    let id = ''
    if (change(data => { id = openRecovery(data, bundle, new Date().toISOString()).id }, '冷档恢复申请已打开。')) {
      requestId.value = id
    }
  } catch (error) {
    message.value = error instanceof Error ? error.message : '恢复申请无法打开'
  } finally {
    (event.target as HTMLInputElement).value = ''
  }
}

async function replaceCopy(event: Event, reference: string) {
  try {
    const picked = await readFile(event)
    if (!picked) return
    const copy = readCopy(picked.text)
    if (change(data => replaceRecoveryCopy(data, requestId.value, reference, copy), '实际交付件已补入，可核对真实回执。')) {
      // 状态已刷新
    }
  } catch (error) {
    message.value = error instanceof Error ? error.message : '实际交付件无法补入'
  } finally {
    (event.target as HTMLInputElement).value = ''
  }
}

async function submitReceipt(event: Event, reference: string) {
  const picked = await readFile(event)
  if (!picked) return
  const input = picked.input
  try {
    if (picked.file.size > 16 * 1024) throw new Error('收件回执文件超过 16 KiB')
    if (!request.value) throw new Error('请先选择恢复申请')
    const item = request.value.items.find(entry => entry.reference === reference)
    if (!item) throw new Error('恢复文件不存在')
    const decision = await inspectRecoveryReceipt(picked.text, item)
    const keeper = archivist.value.trim()
    if (!keeper) throw new Error('请先填写当班档案员')
    if (requestId.value !== request.value.id) throw new Error('恢复申请已切换，请重新提交')
    change(
      data => submitRecoveryReceipt(data, requestId.value, reference, decision, keeper, new Date().toISOString()),
      decision.matched ? '真实回执已核对，文件已恢复待归档。' : '回执与文件不匹配，已保留判定并维持原实际领取记录。',
    )
  } catch (error) {
    message.value = error instanceof Error ? error.message : '收件回执无法核对'
  } finally {
    input.value = ''
  }
}

function archiveItem(reference: string, event: Event) {
  const form = event.target as HTMLFormElement
  const archiveId = String(new FormData(form).get('archiveId') ?? '')
  if (change(
    data => archiveRecoveryItem(data, requestId.value, reference, archiveId, new Date().toISOString()),
    '冷档已独立归档，可从交付件查验页按实际领取范围查验。',
  )) {
    form.reset()
  }
}

function downloadArchivedCopy(copy: Copy) {
  try {
    downloadCopy(copy)
    message.value = '合格查阅件已重新生成。'
  } catch (error) {
    message.value = error instanceof Error ? error.message : '查阅件无法生成'
  }
}
</script>

<style scoped>
.recovery { max-width: 76rem; }
.desk-panel { margin-block: 1rem; padding: 1rem; border: 1px solid #d7dee8; border-radius: .5rem; background: white; }
.desk-panel h3 { margin: 0 0 .8rem; }
.hint { color: #4b5563; }
.desk-actions { display: flex; align-items: center; flex-wrap: wrap; gap: .6rem; }
.inline-field { display: inline-flex; align-items: center; gap: .4rem; }
.inline-field input { font: inherit; padding: .45rem; border: 1px solid #aab5c3; border-radius: .3rem; }
.desk-feedback { padding: .7rem; background: #eef4fc; }
.reply-list, .item-list, .attempt-list { padding-inline-start: 1.5rem; }
.item-card { margin-block: .9rem; padding: .8rem; border: 1px solid #d7dee8; border-radius: .4rem; background: #f8fafc; list-style: none; }
.item-card header { display: flex; justify-content: space-between; gap: 1rem; align-items: center; }
.state { padding: .15rem .55rem; border-radius: 999px; background: #e5edf7; font-size: .85rem; }
.state[data-state='已恢复'] { background: #dcf3e6; }
.state[data-state='不匹配'] { background: #f7dede; }
.state[data-state='待补证'] { background: #fbeeda; }
.item-meta { display: grid; grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr)); gap: .3rem 1rem; margin: .5rem 0; }
.item-meta dt { color: #5b6675; font-size: .85rem; }
.item-meta dd { margin: 0; }
.attempt-list { margin-block: .5rem; }
.attempt-list li { padding: .25rem 0; }
.attempt-list .mismatch { color: #8a2f2f; }
label.disabled { color: #8a93a0; }
</style>
