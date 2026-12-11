import { describe, it, expect, beforeEach } from 'vitest'
import {
  archiveRecoveryItem,
  buildRecoveryBundle,
  canOpenCopy,
  copyDigestForTest,
  createRevisedPacket,
  inspectRecoveryReceipt,
  loadDocket,
  makeReceipt,
  makeReturnedEdit,
  openRecovery,
  packetKey,
  readCopy,
  readRecoveryBundle,
  register,
  replaceRecoveryCopy,
  saveReturnedEdit,
  submitRecoveryReceipt,
  verifyReturnedEdit,
} from '@/domain/material-circulation'
import type { Copy, Docket, Packet, Receipt } from '@/domain/material-circulation'

const documentId = 'HT-900'
const counterparty = '南湾采购方'

const storageKey = 'contract-review-desk:circulation:v1'

function freshDocket(): Docket {
  return { reviews: [], deliveries: [], replies: [], dispatches: [], recoveries: [] }
}

function useStorage(docket: Docket): Storage {
  const storage = new Map<string, string>()
  if (docket.recoveries.length || docket.deliveries.length || docket.reviews.length) {
    storage.set(storageKey, JSON.stringify(docket))
  }
  return {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
    clear: () => storage.clear(),
    key: (index: number) => Array.from(storage.keys())[index] ?? null,
    get length() {
      return storage.size
    },
  } as Storage
}

function makeCopy(revision: string, issuedAt: string, sectionId = 'term-1'): Copy {
  return {
    reference: `${documentId}/${revision}`,
    documentId,
    revision,
    counterparty,
    sections: [
      { id: sectionId, text: `正文 ${revision}`, format: '正文', scope: '对方可阅' },
    ],
    issuedAt,
  }
}

async function receiptFor(copy: Copy, acknowledgedAt: string): Promise<Receipt> {
  return makeReceipt(copy, acknowledgedAt)
}

const morningIssued = '2026-12-10T01:00:00.000Z'
const morningReceived = '2026-12-10T03:30:00.000Z'
const afternoonIssued = '2026-12-10T06:00:00.000Z'
const candidateReceived = '2026-12-10T08:00:00.000Z'
const afternoonReceived = '2026-12-10T09:30:00.000Z'
const restoreMorningAt = '2026-12-10T10:00:00.000Z'
const restoreAfternoonAt = '2026-12-10T10:30:00.000Z'
const archiveMorningAt = '2026-12-10T11:00:00.000Z'
const archiveAfternoonAt = '2026-12-10T11:30:00.000Z'

function morningCopy(): Copy {
  return makeCopy('R-AM', morningIssued, 'am-term')
}
function candidateCopy(): Copy {
  return makeCopy('R-PM', afternoonIssued, 'pm-term')
}
function afternoonCopy(): Copy {
  const copy = candidateCopy()
  return { ...copy, sections: [{ id: 'pm-term', text: '下午实际交付正文', format: '重点', scope: '对方可阅' }] }
}

describe('冷档恢复：从已交出文件重建待核档案', () => {
  it('恢复申请只接受同合同同交付对象的交付件，且不引入经办专用段落', () => {
    const morning = morningCopy()
    const bundle = buildRecoveryBundle('RC-1', [{ copy: morning, candidate: false }])
    expect(bundle.entries[0].copy.sections.every(section => section.scope === '对方可阅')).toBe(true)
    const roundTrip = readRecoveryBundle(JSON.stringify(bundle))
    expect(roundTrip.entries).toHaveLength(1)
  })

  it('含有经办专用段落的文件不能作为交付件进入恢复申请', () => {
    const leak = morningCopy()
    leak.sections.push({ id: 'internal', text: '经办专用资料', format: '强调', scope: '仅供经办' })
    expect(() => buildRecoveryBundle('RC-X', [{ copy: leak, candidate: false }])).toThrow('交付件')
  })

  it('打开申请后：实际件待核对、候选件待补证，且重复恢复会被拦截', () => {
    const storage = useStorage(freshDocket())
    const docket = loadDocket(storage)
    const bundle = buildRecoveryBundle('RC-2', [
      { copy: morningCopy(), candidate: false },
      { copy: candidateCopy(), candidate: true },
    ])
    const request = openRecovery(docket, bundle, restoreMorningAt)
    expect(request.items.map(item => item.state)).toEqual(['待核对', '待补证'])
    expect(() => openRecovery(docket, bundle, restoreMorningAt)).not.toThrow()
    const duplicate = buildRecoveryBundle('RC-3', [{ copy: morningCopy(), candidate: false }])
    expect(() => openRecovery(docket, duplicate, restoreMorningAt)).toThrow('重复恢复')
  })
})

describe('冷档恢复：先独立恢复午前件，下午留待补证（拆分办理）', () => {
  let storage: Storage
  let docket: Docket

  beforeEach(() => {
    storage = useStorage(freshDocket())
    docket = loadDocket(storage)
    const bundle = buildRecoveryBundle('RC-SPLIT', [
      { copy: morningCopy(), candidate: false },
      { copy: candidateCopy(), candidate: true },
    ])
    openRecovery(docket, bundle, restoreMorningAt)
  })

  it('午前真实回执核对通过后可独立归档，下午仍待补证', async () => {
    const request = docket.recoveries[0]
    const morningReceipt = await receiptFor(morningCopy(), morningReceived)
    const decision = await inspectRecoveryReceipt(JSON.stringify(morningReceipt), request.items[0])
    expect(decision.matched).toBe(true)
    submitRecoveryReceipt(docket, request.id, request.items[0].reference, decision, '甲档案员', restoreMorningAt)
    expect(request.items[0].state).toBe('已恢复')
    expect(request.items[0].receivedAt).toBe(morningReceived)
    expect(request.items[1].state).toBe('待补证')

    archiveRecoveryItem(docket, request.id, request.items[0].reference, 'ARC-AM', archiveMorningAt)
    const delivery = docket.deliveries.find(item => item.copy.reference === request.items[0].reference)!
    expect(delivery.archivedAt).toBe(archiveMorningAt)
    expect(delivery.acknowledgedAt).toBe(morningReceived)
    expect(delivery.recovery?.archiveId).toBe('ARC-AM')
    // 恢复出来的审阅记录只含对方可阅段落
    const review = docket.reviews.find(item => item.packet.documentId === documentId && item.packet.revision === 'R-AM')!
    expect(review.packet.sections.every(section => section.scope === '对方可阅')).toBe(true)

    const reArchive = () => archiveRecoveryItem(docket, request.id, request.items[0].reference, 'ARC-AM-2', archiveMorningAt)
    expect(reArchive).toThrow('已经归档')
  })

  it('首次出档后只有午前件可在查验页打开，下午候选件被拦截', async () => {
    const request = docket.recoveries[0]
    const morningReceipt = await receiptFor(morningCopy(), morningReceived)
    const decision = await inspectRecoveryReceipt(JSON.stringify(morningReceipt), request.items[0])
    submitRecoveryReceipt(docket, request.id, request.items[0].reference, decision, '甲档案员', restoreMorningAt)
    archiveRecoveryItem(docket, request.id, request.items[0].reference, 'ARC-AM', archiveMorningAt)

    const morningVerdict = await canOpenCopy(docket, morningCopy())
    expect(morningVerdict.openable).toBe(true)
    expect(morningVerdict.reason).toContain('ARC-AM')

    const candidateVerdict = await canOpenCopy(docket, candidateCopy())
    expect(candidateVerdict.openable).toBe(false)
    expect(candidateVerdict.reason).toContain('恢复中')
  })

  it('下午补入实际交付件并核对真实回执后，两件均可独立查验且实收时间不同', async () => {
    const request = docket.recoveries[0]
    const morningReceipt = await receiptFor(morningCopy(), morningReceived)
    const morningDecision = await inspectRecoveryReceipt(JSON.stringify(morningReceipt), request.items[0])
    submitRecoveryReceipt(docket, request.id, request.items[0].reference, morningDecision, '甲档案员', restoreMorningAt)
    archiveRecoveryItem(docket, request.id, request.items[0].reference, 'ARC-AM', archiveMorningAt)

    // 候选预览不能直接核对回执：用实际下午件的回执去对候选摘要，必然不匹配
    const candidateReceipt = await receiptFor(afternoonCopy(), candidateReceived)
    const candidateDecision = await inspectRecoveryReceipt(JSON.stringify(candidateReceipt), request.items[1])
    expect(candidateDecision.matched).toBe(false)
    const submitCandidate = () => submitRecoveryReceipt(
      docket, request.id, request.items[1].reference, candidateDecision, '甲档案员', restoreAfternoonAt,
    )
    // 不匹配只记录尝试；候选仍停留在待补证
    submitCandidate()
    expect(request.items[1].state).toBe('待补证')
    expect(request.items[1].attempts[0].matched).toBe(false)

    replaceRecoveryCopy(docket, request.id, request.items[1].reference, afternoonCopy())
    expect(request.items[1].state).toBe('待核对')
    expect(request.items[1].candidate).toBe(false)

    const afternoonReceipt = await receiptFor(afternoonCopy(), afternoonReceived)
    const afternoonDecision = await inspectRecoveryReceipt(JSON.stringify(afternoonReceipt), request.items[1])
    expect(afternoonDecision.matched).toBe(true)
    submitRecoveryReceipt(docket, request.id, request.items[1].reference, afternoonDecision, '乙档案员', restoreAfternoonAt)
    archiveRecoveryItem(docket, request.id, request.items[1].reference, 'ARC-PM', archiveAfternoonAt)

    expect(await canOpenCopy(docket, morningCopy())).toMatchObject({ openable: true })
    const afternoonVerdict = await canOpenCopy(docket, afternoonCopy())
    expect(afternoonVerdict.openable).toBe(true)
    // 候选预览与下午实际件同编号但摘要不同，不能借档案打开
    const staleVerdict = await canOpenCopy(docket, candidateCopy())
    expect(staleVerdict.openable).toBe(false)
    expect(staleVerdict.reason).toContain('实际领取范围不一致')

    const am = docket.deliveries.find(item => item.copy.reference === morningCopy().reference)!
    const pm = docket.deliveries.find(item => item.copy.reference === afternoonCopy().reference)!
    expect(am.acknowledgedAt).not.toBe(pm.acknowledgedAt)
    expect(am.acknowledgedAt).toBe(morningReceived)
    expect(pm.acknowledgedAt).toBe(afternoonReceived)
  })
})

describe('冷档恢复：原合并申请等候下午证据，同批出两个档案', () => {
  it('下午证据验真后同批恢复两件，下午件可打开并用本人实收凭据核对', async () => {
    const storage = useStorage(freshDocket())
    const docket = loadDocket(storage)
    const bundle = buildRecoveryBundle('RC-MERGED', [
      { copy: morningCopy(), candidate: false },
      { copy: candidateCopy(), candidate: true },
    ])
    const request = openRecovery(docket, bundle, restoreMorningAt)

    // 未出档前，午前件同样不能在查验页打开
    expect((await canOpenCopy(docket, morningCopy())).openable).toBe(false)

    replaceRecoveryCopy(docket, request.id, request.items[1].reference, afternoonCopy())
    const morningDecision = await inspectRecoveryReceipt(
      JSON.stringify(await receiptFor(morningCopy(), morningReceived)), request.items[0],
    )
    const afternoonDecision = await inspectRecoveryReceipt(
      JSON.stringify(await receiptFor(afternoonCopy(), afternoonReceived)), request.items[1],
    )
    submitRecoveryReceipt(docket, request.id, request.items[0].reference, morningDecision, '甲档案员', restoreMorningAt)
    submitRecoveryReceipt(docket, request.id, request.items[1].reference, afternoonDecision, '乙档案员', restoreAfternoonAt)
    archiveRecoveryItem(docket, request.id, request.items[0].reference, 'ARC-AM', archiveMorningAt)
    archiveRecoveryItem(docket, request.id, request.items[1].reference, 'ARC-PM', archiveAfternoonAt)

    const pmVerdict = await canOpenCopy(docket, afternoonCopy())
    expect(pmVerdict.openable).toBe(true)
    // 收件人用自己实收凭据核对恢复档案中的回执摘要
    const pmDelivery = docket.deliveries.find(item => item.copy.reference === afternoonCopy().reference)!
    const ownReceipt = await receiptFor(afternoonCopy(), afternoonReceived)
    expect(pmDelivery.receipt?.copyDigest).toBe(ownReceipt.copyDigest)
    expect(pmDelivery.receipt?.acknowledgedAt).toBe(afternoonReceived)
  })
})

describe('冷档恢复：两位档案员同时提交不匹配与正确回执', () => {
  it('保留先前实际领取与判定痕迹，防止重复恢复', async () => {
    const storage = useStorage(freshDocket())
    const docket = loadDocket(storage)
    const bundle = buildRecoveryBundle('RC-CONCURRENT', [
      { copy: morningCopy(), candidate: false },
      { copy: afternoonCopy(), candidate: false },
    ])
    const request = openRecovery(docket, bundle, restoreMorningAt)
    const pm = request.items[1]

    const wrongReceipt: Receipt = {
      reference: pm.reference,
      copyDigest: await copyDigestForTest(morningCopy()),
      acknowledgedAt: afternoonReceived,
    }
    const wrongDecision = await inspectRecoveryReceipt(JSON.stringify(wrongReceipt), pm)
    expect(wrongDecision.matched).toBe(false)
    submitRecoveryReceipt(docket, request.id, pm.reference, wrongDecision, '甲档案员', restoreAfternoonAt)
    expect(pm.state).toBe('不匹配')

    const rightDecision = await inspectRecoveryReceipt(
      JSON.stringify(await receiptFor(afternoonCopy(), afternoonReceived)), pm,
    )
    submitRecoveryReceipt(docket, request.id, pm.reference, rightDecision, '乙档案员', restoreAfternoonAt)
    expect(pm.state).toBe('已恢复')
    expect(pm.attempts).toHaveLength(2)
    expect(pm.attempts.map(attempt => attempt.matched)).toEqual([false, true])
    // 实际实收时间只由匹配回执确定，先前领取不受影响
    expect(pm.receivedAt).toBe(afternoonReceived)

    archiveRecoveryItem(docket, request.id, pm.reference, 'ARC-PM', archiveAfternoonAt)
    const repeat = () => archiveRecoveryItem(docket, request.id, pm.reference, 'ARC-PM-2', archiveAfternoonAt)
    expect(repeat).toThrow('已经归档')
    const repeatSubmit = () => submitRecoveryReceipt(
      docket, request.id, pm.reference, rightDecision, '乙档案员', restoreAfternoonAt,
    )
    expect(repeatSubmit).toThrow('已经恢复')
  })
})

describe('冷档恢复：修订关联与经办资料隔离', () => {
  it('午档回传的修订继续关联午前件，下午件与候选预览不能替换它', async () => {
    const storage = useStorage(freshDocket())
    const docket = loadDocket(storage)
    const bundle = buildRecoveryBundle('RC-REPLY', [
      { copy: morningCopy(), candidate: false },
      { copy: afternoonCopy(), candidate: false },
    ])
    const request = openRecovery(docket, bundle, restoreMorningAt)
    for (const [index, copy, received, archive] of [
      [0, morningCopy(), morningReceived, 'ARC-AM'],
      [1, afternoonCopy(), afternoonReceived, 'ARC-PM'],
    ] as const) {
      const decision = await inspectRecoveryReceipt(
        JSON.stringify(await receiptFor(copy, received)), request.items[index],
      )
      submitRecoveryReceipt(docket, request.id, request.items[index].reference, decision, '甲档案员', restoreMorningAt)
      archiveRecoveryItem(docket, request.id, request.items[index].reference, archive, archiveMorningAt)
    }

    const morning = morningCopy()
    const edit = await makeReturnedEdit(morning, 'am-term', '午前修订正文')
    const verified = await verifyReturnedEdit(JSON.stringify(edit), morning)
    saveReturnedEdit(docket, verified)
    const next = createRevisedPacket(docket, verified, 'R-AM-2')
    expect(next).toBe(`${documentId}/R-AM-2`)
    const revised = docket.reviews.find(item => item.packet.revision === 'R-AM-2')!
    expect(revised.packet.sections.find(section => section.id === 'am-term')?.text).toBe('午前修订正文')

    // 用下午件伪造午前件回传会被摘要校验拒绝
    const forged = await makeReturnedEdit(afternoonCopy(), 'pm-term', '冒充午前修订')
    await expect(verifyReturnedEdit(JSON.stringify(forged), morning)).rejects.toThrow('不匹配')
  })

  it('恢复档案不含经办专用资料，也无法从外发副本推出', async () => {
    const storage = useStorage(freshDocket())
    const docket = loadDocket(storage)
    const original: Packet = {
      documentId,
      revision: 'R-AM',
      counterparty,
      sections: [
        { id: 'am-term', text: '对外正文', format: '正文', scope: '对方可阅' },
        { id: 'lawyer-only', text: '经办专用资料', format: '强调', scope: '仅供经办' },
      ],
    }
    register(docket, original)
    // 先完成一次冷档恢复并出档，同编号文件再次恢复必须被拦截
    const bundle = buildRecoveryBundle('RC-LEAK', [{ copy: morningCopy(), candidate: false }])
    const request = openRecovery(docket, bundle, restoreMorningAt)
    const decision = await inspectRecoveryReceipt(
      JSON.stringify(await receiptFor(morningCopy(), morningReceived)), request.items[0],
    )
    submitRecoveryReceipt(docket, request.id, request.items[0].reference, decision, '甲档案员', restoreMorningAt)
    archiveRecoveryItem(docket, request.id, request.items[0].reference, 'ARC-AM', archiveMorningAt)
    const again = buildRecoveryBundle('RC-LEAK-2', [{ copy: morningCopy(), candidate: false }])
    expect(() => openRecovery(docket, again, restoreMorningAt)).toThrow('重复恢复')

    // 出档的恢复档案：外发副本里没有经办段落，恢复档案同样没有
    const restored = docket.deliveries.find(item => item.recovery?.archiveId === 'ARC-AM')!
    expect(restored.copy.sections.some(section => section.scope === '仅供经办')).toBe(false)
    expect(readCopy(JSON.stringify(restored.copy)).sections.some(section => section.scope === '仅供经办')).toBe(false)
    // 原经办原件里的专用段落不会随恢复出现在审阅台账的恢复记录中
    const restoredReview = docket.reviews.find(item => item.packet.revision === 'R-AM' && item.reason.includes('冷档恢复'))!
    expect(restoredReview.packet.sections.some(section => section.scope === '仅供经办')).toBe(false)
  })
})
