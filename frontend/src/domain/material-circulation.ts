export const formats = ['正文', '强调', '重点', '删除线'] as const
export const scopes = ['对方可阅', '仅供经办'] as const
const storageKey = 'contract-review-desk:circulation:v1'
const maxIntakeSize = 256 * 1024

export type Format = (typeof formats)[number]
export type Scope = (typeof scopes)[number]
export type Section = { id: string; text: string; format: Format; scope: Scope }
export type Packet = {
  documentId: string
  revision: string
  counterparty: string
  sections: Section[]
}
export type Review = { packet: Packet; state: '待审阅' | '已签发' | '已退回'; reason: string }
export type Copy = {
  reference: string
  documentId: string
  revision: string
  counterparty: string
  sections: Section[]
  issuedAt: string
}
export type Receipt = { reference: string; copyDigest: string; acknowledgedAt: string }
export type Delivery = {
  copy: Copy
  acknowledgedAt: string | null
  archivedAt: string | null
  receipt?: Receipt
  recovery?: RecoveryMark
}
export type RecoveryMark = { requestId: string; archiveId: string; restoredAt: string }
export type ReturnedEdit = { reference: string; copyDigest: string; sectionId: string; replacement: string }
export type ReplyRecord = { edit: ReturnedEdit; nextReference: string | null }
export type Dispatch = {
  id: string
  recipient: string
  references: string[]
  createdAt: string
}
export type RecoveryItemState = '待补证' | '待核对' | '不匹配' | '已恢复'
export type RecoveryAttempt = {
  reference: string
  copyDigest: string
  acknowledgedAt: string
  matched: boolean
  decidedAt: string
  archivist: string
}
export type RecoveryItem = {
  reference: string
  copy: Copy
  candidate: boolean
  state: RecoveryItemState
  receivedAt: string | null
  restoredAt: string | null
  archivedAt: string | null
  archiveId: string | null
  attempts: RecoveryAttempt[]
}
export type RecoveryRequest = {
  id: string
  documentId: string
  counterparty: string
  createdAt: string
  items: RecoveryItem[]
}
export type RecoveryBundleEntry = { copy: Copy; candidate: boolean }
export type RecoveryBundle = {
  id: string
  documentId: string
  counterparty: string
  entries: RecoveryBundleEntry[]
}
export type RecoveryDecision = {
  reference: string
  copyDigest: string
  acknowledgedAt: string
  matched: boolean
}
export type Docket = {
  reviews: Review[]
  deliveries: Delivery[]
  replies: ReplyRecord[]
  dispatches: Dispatch[]
  recoveries: RecoveryRequest[]
}

export const samplePacket: Packet = {
  documentId: 'HT-041', revision: 'R1', counterparty: '北岭设备合作方',
  sections: [
    { id: 'delivery', text: '验收件周五 16 时交接', format: '重点', scope: '对方可阅' },
    { id: 'legal-note', text: '经办律师另行确认备用验收人', format: '强调', scope: '仅供经办' },
  ],
}

function text(value: unknown, label: string, maximum: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum) {
    throw new Error(`${label}需要填写，且最多 ${maximum} 个字符`)
  }
  return value.trim()
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label}无效`)
  return value as Record<string, unknown>
}

function editionId(value: unknown, label: string): string {
  const id = text(value, label, 48)
  if (!/^[A-Za-z0-9]+(?:[._-][A-Za-z0-9]+)*$/.test(id)) throw new Error(`${label}只能使用字母、数字、点、连字符和下划线`)
  return id
}

function parseDocument(input: string, label: string, maxSize = maxIntakeSize): Record<string, unknown> {
  if (new TextEncoder().encode(input).length > maxSize) throw new Error(`${label}超过 ${maxSize / 1024} KiB`)
  let value: unknown
  try {
    value = JSON.parse(input)
  } catch {
    throw new Error(`${label}需要使用 JSON 格式`)
  }
  return record(value, label)
}

export function readPacket(input: string): Packet {
  return parsePacket(parseDocument(input, '收件材料'))
}

function parsePacket(raw: Record<string, unknown>): Packet {
  if (!Array.isArray(raw.sections) || !raw.sections.length || raw.sections.length > 100) {
    throw new Error('材料需要包含 1 至 100 段内容')
  }
  const known = new Set<string>()
  const sections = raw.sections.map((value: unknown, index: number): Section => {
    const item = record(value, `第 ${index + 1} 段`)
    const id = editionId(item.id, '段落编号')
    if (known.has(id)) throw new Error(`段落编号重复：${id}`)
    known.add(id)
    const format = formats.find(candidate => candidate === item.format)
    const scope = scopes.find(candidate => candidate === item.scope)
    if (!format || !scope) throw new Error(`段落 ${id} 的格式或阅览范围无效`)
    return { id, format, scope, text: text(item.text, '段落正文', 2000) }
  })
  return {
    documentId: editionId(raw.documentId, '合同编号'),
    revision: editionId(raw.revision, '材料版本'),
    counterparty: text(raw.counterparty, '交付对象', 120),
    sections,
  }
}

export function packetKey(packet: Packet): string {
  return `${packet.documentId}/${packet.revision}`
}

export function counterpartySections(packet: Packet): Section[] {
  return packet.sections.filter(section => section.scope === '对方可阅')
}

export function loadDocket(storage: Storage): Docket {
  const saved = storage.getItem(storageKey)
  if (!saved) return { reviews: [], deliveries: [], replies: [], dispatches: [], recoveries: [] }
  const docket = JSON.parse(saved) as Docket
  return {
    ...docket,
    replies: docket.replies ?? [],
    dispatches: docket.dispatches ?? [],
    recoveries: docket.recoveries ?? [],
  }
}

export function updateDocket(storage: Storage, change: (current: Docket) => void): Docket {
  const current = loadDocket(storage)
  change(current)
  storage.setItem(storageKey, JSON.stringify(current))
  return current
}

export function register(docket: Docket, packet: Packet) {
  if (docket.reviews.some(review => packetKey(review.packet) === packetKey(packet))) {
    throw new Error('同一合同和版本已经登记，请打开原审阅记录')
  }
  docket.reviews.push({ packet, state: '待审阅', reason: '' })
}

export function issue(docket: Docket, key: string, date: string) {
  const review = pendingReview(docket, key)
  const { documentId, revision, counterparty } = review.packet
  const sections = counterpartySections(review.packet)
  if (!sections.length) throw new Error('材料没有可交付正文，无法签发')
  const copy = { reference: key, documentId, revision, counterparty, sections, issuedAt: date }
  docket.deliveries.push({ copy, acknowledgedAt: null, archivedAt: null })
  review.state = '已签发'
}

export function returnForChange(docket: Docket, key: string, reason: string) {
  const review = pendingReview(docket, key)
  review.reason = text(reason, '退回原因', 1000)
  review.state = '已退回'
}

function pendingReview(docket: Docket, key: string): Review {
  const review = docket.reviews.find(item => packetKey(item.packet) === key)
  if (!review || review.state !== '待审阅') throw new Error('这份材料已办结，请重新打开记录核对')
  return review
}

export function acknowledge(docket: Docket, reference: string, date: string) {
  const delivery = findDelivery(docket, reference)
  if (!delivery.acknowledgedAt) delivery.acknowledgedAt = date
}

export function archiveCopy(docket: Docket, reference: string, date: string) {
  const delivery = findDelivery(docket, reference)
  if (!delivery.acknowledgedAt) throw new Error('请先登记收件回执')
  if (!delivery.archivedAt) delivery.archivedAt = date
}

function findDelivery(docket: Docket, reference: string): Delivery {
  const delivery = docket.deliveries.find(item => item.copy.reference === reference)
  if (!delivery) throw new Error('请先选中要办理的签发件')
  return delivery
}

function timestamp(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) {
    throw new Error('签发或收件时间无效')
  }
  const date = new Date(value)
  if (!Number.isFinite(date.valueOf()) || date.toISOString() !== value) throw new Error('签发或收件时间无效')
  return value
}

export function readCopy(input: string): Copy {
  const raw = parseDocument(input, '交付件')
  const { documentId, revision, counterparty, sections } = parsePacket(raw)
  const reference = `${documentId}/${revision}`
  if (raw.reference !== reference || sections.some(section => section.scope !== '对方可阅')) {
    throw new Error('该文件无法作为交付件查阅')
  }
  return { reference, documentId, revision, counterparty, sections, issuedAt: timestamp(raw.issuedAt) }
}

export async function makeReceipt(copy: Copy, acknowledgedAt?: string): Promise<Receipt> {
  return {
    reference: copy.reference,
    copyDigest: await copyDigest(copy),
    acknowledgedAt: acknowledgedAt ? timestamp(acknowledgedAt) : new Date().toISOString(),
  }
}

export async function verifyReceipt(input: string, copy: Copy): Promise<Receipt> {
  const raw = parseDocument(input, '收件回执')
  const digest = await copyDigest(copy)
  if (raw.reference !== copy.reference || raw.copyDigest !== digest) throw new Error('该回执与选中的签发件不匹配')
  const acknowledgedAt = timestamp(raw.acknowledgedAt)
  if (acknowledgedAt < copy.issuedAt) throw new Error('收件时间早于签发时间')
  return { reference: copy.reference, copyDigest: digest, acknowledgedAt }
}

async function copyDigest(copy: Copy): Promise<string> {
  const stable = readCopy(JSON.stringify(copy))
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(stable)))
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
}

export { copyDigest as copyDigestForTest }

export function recordReceipt(docket: Docket, receipt: Receipt) {
  const delivery = findDelivery(docket, receipt.reference)
  if (delivery.archivedAt) throw new Error('该签发件已经归档')
  if (delivery.receipt) {
    if (delivery.receipt.acknowledgedAt !== receipt.acknowledgedAt) throw new Error('该签发件已有收件回执')
    return
  }
  delivery.receipt = receipt
  delivery.acknowledgedAt = receipt.acknowledgedAt
}

function replyFields(copy: Copy, sectionId: unknown, replacement: unknown) {
  const id = editionId(sectionId, '回传段落')
  if (!copy.sections.some(section => section.id === id)) throw new Error('签发件里没有这个段落')
  return { sectionId: id, replacement: text(replacement, '拟改正文', 2000) }
}

export async function makeReturnedEdit(copy: Copy, sectionId: string, replacement: string): Promise<ReturnedEdit> {
  const fields = replyFields(copy, sectionId, replacement)
  return { reference: copy.reference, copyDigest: await copyDigest(copy), ...fields }
}

export async function verifyReturnedEdit(input: string, copy: Copy): Promise<ReturnedEdit> {
  const raw = parseDocument(input, '修订回传')
  const digest = await copyDigest(copy)
  if (raw.reference !== copy.reference || raw.copyDigest !== digest) throw new Error('修订回传与选中的签发件不匹配')
  return { reference: copy.reference, copyDigest: digest, ...replyFields(copy, raw.sectionId, raw.replacement) }
}

export function saveReturnedEdit(docket: Docket, edit: ReturnedEdit) {
  findDelivery(docket, edit.reference)
  const same = docket.replies.some(({ edit: known }) =>
    known.reference === edit.reference && known.sectionId === edit.sectionId && known.replacement === edit.replacement,
  )
  if (!same) docket.replies.push({ edit, nextReference: null })
}

export function createRevisedPacket(docket: Docket, edit: ReturnedEdit, version: string): string {
  const candidate = docket.replies.find(item => item.edit.reference === edit.reference &&
    item.edit.sectionId === edit.sectionId && item.edit.replacement === edit.replacement)
  if (!candidate) throw new Error('请先登记修订回传')
  if (candidate.nextReference) return candidate.nextReference
  const original = docket.reviews.find(item => packetKey(item.packet) === edit.reference)
  if (!original || original.state !== '已签发') throw new Error('签发原件无法找到')
  const packet: Packet = {
    ...original.packet,
    revision: editionId(version, '后续材料版本'),
    sections: original.packet.sections.map(section => section.id === edit.sectionId && section.scope === '对方可阅'
      ? { ...section, text: edit.replacement }
      : section),
  }
  register(docket, packet)
  const key = packetKey(packet)
  candidate.nextReference = key
  return key
}

export function registerDispatch(docket: Docket, id: string, references: string[], date: string) {
  id = editionId(id, '交接批号')
  if (!references.length || references.length > 20) throw new Error('请选择 1 至 20 份签发件')
  if (docket.dispatches.some(item => item.id === id)) throw new Error('交接批号已经存在，请打开原批次')
  const copies = [...new Set(references)].map(reference => findDelivery(docket, reference).copy)
  const recipient = copies[0].counterparty
  if (copies.some(copy => copy.counterparty !== recipient)) throw new Error('请将不同交付对象分开交接')
  const encoded = JSON.stringify({ batch: id, recipient, copies }, null, 2)
  readDispatchFile(encoded)
  docket.dispatches.push({ id, recipient, references: copies.map(copy => copy.reference), createdAt: date })
}

export function downloadDispatch(docket: Docket, id: string) {
  const dispatch = docket.dispatches.find(item => item.id === id)
  if (!dispatch) throw new Error('交接批次不存在')
  const copies = dispatch.references.map(reference => findDelivery(docket, reference).copy)
  downloadJson({ batch: dispatch.id, recipient: dispatch.recipient, copies }, `${dispatch.id}-dispatch.json`)
}

type DispatchFile = { batch: string; recipient: string; copies: Copy[] }

export function readDispatchFile(input: string): DispatchFile {
  const raw = parseDocument(input, '合同交接包', 2 * 1024 * 1024)
  const batch = editionId(raw.batch, '交接批号')
  const recipient = text(raw.recipient, '交付对象', 120)
  if (!Array.isArray(raw.copies) || !raw.copies.length || raw.copies.length > 20) throw new Error('交接包需要包含 1 至 20 份签发件')
  const copies = raw.copies.map(value => readCopy(JSON.stringify(value)))
  if (new Set(copies.map(copy => copy.reference)).size !== copies.length || copies.some(copy => copy.counterparty !== recipient)) {
    throw new Error('交接包内的签发件重复或交付对象不一致')
  }
  return { batch, recipient, copies }
}

export function downloadJson(value: Copy | Receipt | ReturnedEdit | DispatchFile | RecoveryBundle, filename: string) {
  const body = JSON.stringify(value, null, 2)
  const url = URL.createObjectURL(new Blob([body], { type: 'application/json' }))
  const anchor = document.createElement('a')
  anchor.download = filename
  anchor.href = url
  anchor.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function downloadCopy(copy: Copy) {
  downloadJson(copy, `${copy.documentId}-${copy.revision}.json`)
}

// ────────────────────────────────────────────────────────
// 冷档恢复：仅凭已交出的交付件与真实回执重建可独立查验的档案
// ────────────────────────────────────────────────────────

const recoverySizeLimit = 2 * 1024 * 1024

function ensureRecoveries(docket: Docket): RecoveryRequest[] {
  if (!docket.recoveries) docket.recoveries = []
  return docket.recoveries
}

export function findRecovery(docket: Docket, requestId: string): RecoveryRequest {
  const request = ensureRecoveries(docket).find(item => item.id === requestId)
  if (!request) throw new Error('冷档恢复申请不存在，请重新选择')
  return request
}

export function findRecoveryItem(request: RecoveryRequest, reference: string): RecoveryItem {
  const item = request.items.find(entry => entry.reference === reference)
  if (!item) throw new Error('恢复申请中没有这份文件')
  return item
}

export function readRecoveryBundle(input: string): RecoveryBundle {
  const raw = parseDocument(input, '冷档恢复申请', recoverySizeLimit)
  const id = editionId(raw.id, '恢复申请号')
  const documentId = editionId(raw.documentId, '合同编号')
  const counterparty = text(raw.counterparty, '交付对象', 120)
  if (!Array.isArray(raw.entries) || !raw.entries.length || raw.entries.length > 20) {
    throw new Error('恢复申请需要包含 1 至 20 份文件')
  }
  const known = new Set<string>()
  const entries: RecoveryBundleEntry[] = raw.entries.map((value: unknown, index: number) => {
    const entry = record(value, `第 ${index + 1} 份文件`)
    const copy = readCopy(JSON.stringify(entry.copy))
    if (copy.documentId !== documentId) throw new Error(`第 ${index + 1} 份文件不属于同一合同`)
    if (copy.counterparty !== counterparty) throw new Error(`第 ${index + 1} 份文件的交付对象不一致`)
    if (known.has(copy.reference)) throw new Error(`文件编号重复：${copy.reference}`)
    known.add(copy.reference)
    if (entry.candidate !== true && entry.candidate !== false) {
      throw new Error(`第 ${index + 1} 份文件需要标明是否为候选预览`)
    }
    return { copy, candidate: entry.candidate }
  })
  return { id, documentId, counterparty, entries }
}

export function buildRecoveryBundle(id: string, entries: RecoveryBundleEntry[]): RecoveryBundle {
  if (!entries.length) throw new Error('请先载入恢复申请内的文件')
  const first = entries[0].copy
  return readRecoveryBundle(JSON.stringify({
    id,
    documentId: first.documentId,
    counterparty: first.counterparty,
    entries,
  }))
}

export function openRecovery(docket: Docket, bundle: RecoveryBundle, date: string): RecoveryRequest {
  const requests = ensureRecoveries(docket)
  const existing = requests.find(request => request.id === bundle.id)
  if (existing) return existing
  for (const entry of bundle.entries) {
    if (docket.deliveries.some(delivery => delivery.copy.reference === entry.copy.reference)) {
      throw new Error(`${entry.copy.reference} 已有原签发或恢复档案，不能重复恢复`)
    }
    if (requests.some(request => request.items.some(item => item.reference === entry.copy.reference))) {
      throw new Error(`${entry.copy.reference} 已在其他恢复申请中，不能重复恢复`)
    }
  }
  const request: RecoveryRequest = {
    id: bundle.id,
    documentId: bundle.documentId,
    counterparty: bundle.counterparty,
    createdAt: timestamp(date),
    items: bundle.entries.map(entry => ({
      reference: entry.copy.reference,
      copy: entry.copy,
      candidate: entry.candidate,
      state: entry.candidate ? '待补证' : '待核对',
      receivedAt: null,
      restoredAt: null,
      archivedAt: null,
      archiveId: null,
      attempts: [],
    })),
  }
  requests.push(request)
  return request
}

export async function inspectRecoveryReceipt(input: string, item: RecoveryItem): Promise<RecoveryDecision> {
  const raw = parseDocument(input, '收件回执', 16 * 1024)
  if (raw.reference !== item.reference) throw new Error('该回执不属于选中的恢复文件')
  const digest = await copyDigest(item.copy)
  const acknowledgedAt = timestamp(raw.acknowledgedAt)
  const matched = raw.copyDigest === digest && acknowledgedAt >= item.copy.issuedAt
  return { reference: item.reference, copyDigest: digest, acknowledgedAt, matched }
}

export function submitRecoveryReceipt(
  docket: Docket,
  requestId: string,
  reference: string,
  decision: RecoveryDecision,
  archivist: string,
  date: string,
): void {
  const request = findRecovery(docket, requestId)
  const item = findRecoveryItem(request, reference)
  if (decision.reference !== reference) throw new Error('回执与选中的恢复文件不一致')
  const keeper = text(archivist, '档案员', 48)
  item.attempts.push({
    reference,
    copyDigest: decision.copyDigest,
    acknowledgedAt: decision.acknowledgedAt,
    matched: decision.matched,
    decidedAt: timestamp(date),
    archivist: keeper,
  })
  if (!decision.matched) {
    if (item.state === '待核对') item.state = '不匹配'
    return
  }
  if (item.state === '已恢复') throw new Error('该文件已经恢复，不能重复提交回执')
  if (item.state === '待补证') throw new Error('请先用实际交付件替换候选预览，再核对回执')
  item.state = '已恢复'
  item.restoredAt = timestamp(date)
  item.receivedAt = decision.acknowledgedAt
}

export function replaceRecoveryCopy(docket: Docket, requestId: string, reference: string, copy: Copy): void {
  const request = findRecovery(docket, requestId)
  const item = findRecoveryItem(request, reference)
  if (!item.candidate || item.state !== '待补证') throw new Error('只有待补证的候选预览可以替换为实际交付件')
  if (copy.reference !== reference) throw new Error('实际交付件与待补证文件编号不一致')
  if (copy.documentId !== request.documentId || copy.counterparty !== request.counterparty) {
    throw new Error('实际交付件不属于本恢复申请的合同或交付对象')
  }
  item.copy = copy
  item.candidate = false
  item.state = '待核对'
}

export function archiveRecoveryItem(
  docket: Docket,
  requestId: string,
  reference: string,
  archiveId: string,
  date: string,
): void {
  const request = findRecovery(docket, requestId)
  const item = findRecoveryItem(request, reference)
  if (item.state !== '已恢复' || !item.receivedAt || !item.restoredAt) {
    throw new Error('请先核对真实回执并完成恢复，再独立归档')
  }
  if (item.archivedAt) throw new Error('该恢复档案已经归档')
  const id = editionId(archiveId, '冷档归档号')
  if (docket.deliveries.some(delivery => delivery.recovery?.archiveId === id) ||
      request.items.some(other => other.archiveId === id)) {
    throw new Error('冷档归档号已经存在')
  }
  const matched = item.attempts.filter(attempt => attempt.matched)
  const receipt: Receipt = {
    reference,
    copyDigest: matched[matched.length - 1].copyDigest,
    acknowledgedAt: item.receivedAt,
  }
  const archivedAt = timestamp(date)
  docket.deliveries.push({
    copy: item.copy,
    acknowledgedAt: item.receivedAt,
    archivedAt,
    receipt,
    recovery: { requestId: request.id, archiveId: id, restoredAt: item.restoredAt },
  })
  docket.reviews.push({
    packet: {
      documentId: item.copy.documentId,
      revision: item.copy.revision,
      counterparty: item.copy.counterparty,
      sections: item.copy.sections,
    },
    state: '已签发',
    reason: `冷档恢复 ${request.id}`,
  })
  item.archivedAt = archivedAt
  item.archiveId = id
}

export type AccessVerdict = { openable: boolean; reason: string }

async function recoveryAccess(docket: Docket, copy: Copy): Promise<AccessVerdict | null> {
  const digest = await copyDigest(copy)
  for (const request of ensureRecoveries(docket)) {
    const item = request.items.find(entry => entry.reference === copy.reference)
    if (!item) continue
    if (!item.archivedAt) {
      return { openable: false, reason: '该文件仍在冷档恢复中，未完成可供独立查验的归档' }
    }
    if (digest !== await copyDigest(item.copy)) {
      return { openable: false, reason: '该文件与档案的实际领取范围不一致' }
    }
    return { openable: true, reason: `冷档恢复档案 ${item.archiveId}` }
  }
  return null
}

export async function canOpenCopy(docket: Docket, copy: Copy): Promise<AccessVerdict> {
  const recovery = await recoveryAccess(docket, copy)
  if (recovery) return recovery
  if (docket.deliveries.some(delivery => delivery.copy.reference === copy.reference)) {
    return { openable: true, reason: '原签发记录' }
  }
  return { openable: false, reason: '没有对应的签发记录或冷档恢复档案' }
}
