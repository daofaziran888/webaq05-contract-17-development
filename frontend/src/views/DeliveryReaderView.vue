<template>
  <section class="page">
    <div class="page-head"><h2>交付件查验</h2></div>
    <label>选择合同交付件 <input type="file" accept="application/json,.json" @change="openCopy" /></label>
    <label class="reader-field">选择合同交接包 <input type="file" accept="application/json,.json" @change="openDispatch" /></label>
    <label v-if="bundleRows.length" class="reader-field">交接包内的签发件
      <select v-model="reference" @change="selectDispatchCopy">
        <option value="">请选择签发件</option>
        <option v-for="row in bundleRows" :key="row.copy.reference" :value="row.copy.reference" :disabled="!row.verdict.openable">
          {{ row.copy.reference }}{{ row.verdict.openable ? '' : `（${row.verdict.reason}）` }}
        </option>
      </select>
    </label>
    <ul v-if="blockedRows.length" class="reader-blocked">
      <li v-for="row in blockedRows" :key="row.copy.reference">
        {{ row.copy.reference }} 无法打开：{{ row.verdict.reason }}
      </li>
    </ul>
    <p v-if="message" role="status">{{ message }}</p>
    <article v-if="copy" aria-label="收到的交付件">
      <h3>{{ copy.reference }}</h3>
      <p>交付对象 {{ copy.counterparty }}</p>
      <p v-if="openReason" class="reader-source">领取依据：{{ openReason }}</p>
      <ContractSections :sections="copy.sections" />
      <button class="btn primary" type="button" :disabled="busy" @click="confirm">下载收件回执</button>
      <form class="reply-form" @submit.prevent="returnEdit">
        <h4>回传修订</h4>
        <label>拟修改段落
          <select v-model="sectionId" required>
            <option value="">请选择段落</option>
            <option v-for="section in copy.sections" :key="section.id" :value="section.id">{{ section.id }}</option>
          </select>
        </label>
        <label>拟改正文 <textarea v-model="replacement" rows="3" required maxlength="2000" /></label>
        <button class="btn" type="submit" :disabled="busy">下载修订回传</button>
      </form>
    </article>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import ContractSections from '@/components/ContractSections.vue'
import {
  canOpenCopy, downloadJson, loadDocket, makeReceipt, makeReturnedEdit, readCopy, readDispatchFile,
} from '@/domain/material-circulation'
import type { AccessVerdict, Copy } from '@/domain/material-circulation'

type BundleRow = { copy: Copy; verdict: AccessVerdict }

const copy = ref<Copy | null>(null)
const message = ref('')
const bundleRows = ref<BundleRow[]>([])
const reference = ref('')
const busy = ref(false)
const sectionId = ref('')
const replacement = ref('')
const openReason = ref('')
let selection = 0

const blockedRows = computed(() => bundleRows.value.filter(row => !row.verdict.openable))

function resetCopy() {
  copy.value = null
  sectionId.value = ''
  replacement.value = ''
  openReason.value = ''
  message.value = ''
}

function selectDispatchCopy() {
  selection++
  resetCopy()
  const row = bundleRows.value.find(item => item.copy.reference === reference.value)
  if (row && row.verdict.openable) {
    copy.value = row.copy
    openReason.value = row.verdict.reason
  }
}

async function openDispatch(event: Event) {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0]
  if (!file) return
  const request = ++selection
  resetCopy()
  bundleRows.value = []
  reference.value = ''
  target.value = ''
  try {
    if (file.size > 2 * 1024 * 1024) throw new Error('交接包超过 2 MiB')
    const received = readDispatchFile(await file.text())
    const docket = loadDocket(localStorage)
    const rows: BundleRow[] = []
    for (const item of received.copies) {
      rows.push({ copy: item, verdict: await canOpenCopy(docket, item) })
    }
    if (request === selection) {
      bundleRows.value = rows
      const blocked = rows.filter(row => !row.verdict.openable).length
      message.value = `交接批次 ${received.batch}：${rows.length - blocked} 份可查验，${blocked} 份不在实际领取范围。`
    }
  } catch (error) {
    if (request === selection) message.value = error instanceof Error ? error.message : '交接包无法打开'
  }
}

async function openCopy(event: Event) {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0]
  if (!file) return
  const request = ++selection
  resetCopy()
  bundleRows.value = []
  reference.value = ''
  target.value = ''
  try {
    if (file.size > 256 * 1024) throw new Error('交付件文件超过 256 KiB')
    const received = readCopy(await file.text())
    const verdict = await canOpenCopy(loadDocket(localStorage), received)
    if (request !== selection) return
    if (!verdict.openable) {
      message.value = verdict.reason
      return
    }
    copy.value = received
    openReason.value = verdict.reason
  } catch (error) {
    if (request === selection) message.value = error instanceof Error ? error.message : '交付件无法读取'
  }
}

async function confirm() {
  const selected = copy.value
  if (!selected || busy.value) return
  const request = selection
  busy.value = true
  try {
    const receipt = await makeReceipt(selected)
    if (request === selection) {
      downloadJson(receipt, `${selected.documentId}-${selected.revision}-receipt.json`)
      message.value = '收件回执已生成。'
    }
  } catch (error) {
    if (request === selection) message.value = error instanceof Error ? error.message : '收件回执无法生成'
  } finally {
    busy.value = false
  }
}
async function returnEdit() {
  const selected = copy.value
  if (!selected || busy.value) return
  const request = selection
  busy.value = true
  try {
    const edit = await makeReturnedEdit(selected, sectionId.value, replacement.value)
    if (request === selection) {
      downloadJson(edit, `${selected.documentId}-${selected.revision}-edit.json`)
      message.value = '修订回传已生成。'
    }
  } catch (error) {
    if (request === selection) message.value = error instanceof Error ? error.message : '修订回传无法生成'
  } finally {
    busy.value = false
  }
}
</script>

<style scoped>
.reader-field { display: block; margin-block: .65rem; }
.reader-blocked { margin-block: .6rem; padding-inline-start: 1.4rem; color: #8a2f2f; }
.reader-source { color: #35506e; }
.reply-form { margin-block: 1rem; }
.reply-form label { display: grid; gap: .35rem; max-width: 40rem; margin-block: .65rem; }
.reply-form textarea, .reply-form select { font: inherit; padding: .4rem; }
</style>
