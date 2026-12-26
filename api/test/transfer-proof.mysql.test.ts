/** Đợt 3, Việc 1 — ảnh chuyển khoản, tài khoản dự phòng, chuyển thừa. Số tài khoản trong file là số giả. */
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'

import { databasePool } from '../src/database/pool.js'
import type { BillView, PaymentView } from '../src/modules/bills/bill.model.js'
import { readBillView } from '../src/modules/bills/bill.repository.js'
import { listTransferProofs, readTransferProof } from '../src/modules/bills/proof.repository.js'
import { readVietQrBeneficiary } from '../src/modules/bills/vietqr.js'
import {
  DRINK_TOTAL_VND, enable, errorCode, get, issuedBill, key, mysqlDescribe, ok, post, put, resetCashierFixture, rows, type Session,
} from './support/cashier-fixture.js'
import { actor, clearFixture, initializeFixture, login, otherVenueId, seedFixtureAccount, signInAtPortal } from './support/integration-fixture.js'
import { jpegWithLocation } from './support/proof-images.js'

const image = (tag = '') => ({ dataBase64: jpegWithLocation(tag).toString('base64') })
const BACKUP = { bankBin: '970407', accountNumber: '999988887777', accountName: 'QUAN DU PHONG', isDemo: false }

mysqlDescribe('Đợt 3 — Việc 1: ảnh chuyển khoản và tài khoản dự phòng', () => {
  let cashier: Session
  let owner: Session

  beforeAll(initializeFixture)
  beforeEach(async () => {
    ({ cashier } = await resetCashierFixture())
    owner = await login('integration_owner')
  })
  afterAll(async () => {
    await clearFixture()
    await databasePool.end()
  })

  const start = async (bill: BillView, body: object = {}) =>
    (await ok<{ payment: PaymentView }>(post(cashier, `/bills/${bill.id}/payments`, {
      method: 'BANK_TRANSFER', idempotencyKey: key(), ...body,
    }))).payment
  const confirm = (bill: BillView, payment: PaymentView, body: object = {}) =>
    post(cashier, `/bills/${bill.id}/payments/${payment.id}/confirm`, { observedTransfer: true, idempotencyKey: key(), ...body })

  it('mặc định tắt: xác nhận chuyển khoản không cần ảnh, như trước', async () => {
    expect((await get(cashier, '/settings/payment-features')).body)
      .toMatchObject({ transferProof: false, quickCollect: false })
    const bill = await issuedBill()
    expect((await confirm(bill, await start(bill))).status).toBe(200)
    expect((await readBillView(databasePool, actor, bill.id)).settledPayment)
      .toMatchObject({ method: 'BANK_TRANSFER', receivingAccount: 'PRIMARY', proofCount: 0, overpaidVnd: 0 })
  })

  it('chỉ Chủ quán, Admin bật được; bật ở quán này không bật quán khác; có nhật ký', async () => {
    expect((await put(cashier, '/settings/payment-features', { transferProof: true })).status).toBe(403)
    expect((await put(owner, '/settings/payment-features', { transferProof: 1 })).status).toBe(400)
    expect((await put(owner, '/settings/payment-features', { khac: true })).status).toBe(400)
    await ok(put(owner, '/settings/payment-features', { quickCollect: true }))
    await ok(put(owner, '/settings/payment-features', { transferProof: true }))
    expect((await get(cashier, '/settings/payment-features')).body)
      .toMatchObject({ transferProof: true, quickCollect: true })
    expect(await rows("SELECT 1 FROM venue_settings WHERE `key` = 'payment_features' AND venue_id <> ?", [actor.venueId])).toEqual([])
    const logs = await rows<{ changes: unknown }>("SELECT changes FROM operation_log WHERE action = 'VENUE_SETTINGS_UPDATED'")
    expect(logs).toHaveLength(2)
    expect(JSON.stringify(logs)).toContain('Thu nhanh một màn: Tắt → Bật')
    expect(JSON.stringify(logs)).toContain('Bắt buộc ảnh chuyển khoản: Tắt → Bật')
  })

  it('đã bật: thiếu ảnh thì chưa xác nhận được; có ảnh hoặc có lý do thì được', async () => {
    await enable('transferProof')
    const bill = await issuedBill()
    const payment = await start(bill)
    const refused = await confirm(bill, payment)
    expect([refused.status, errorCode(refused)]).toEqual([422, 'TRANSFER_PROOF_REQUIRED'])
    expect((await readBillView(databasePool, actor, bill.id)).status).toBe('AWAITING_PAYMENT')

    await ok(post(cashier, `/bills/${bill.id}/proofs`, image()))
    // Gửi lại đúng ảnh cũ khi mạng chập: vẫn một ảnh.
    expect((await ok<{ proofs: unknown[] }>(post(cashier, `/bills/${bill.id}/proofs`, image()))).proofs).toHaveLength(1)
    expect((await confirm(bill, payment)).status).toBe(200)
    expect((await readBillView(databasePool, actor, bill.id)).settledPayment).toMatchObject({ proofCount: 1, proofSkipReason: null })

    // Bill đã thu thì không thêm ảnh mới.
    expect(errorCode(await post(cashier, `/bills/${bill.id}/proofs`, image('khac')))).toBe('BILL_ALREADY_PAID')
  })

  it('không chụp được ảnh: ghi lý do; lý do quá ngắn hoặc có số điện thoại thì từ chối', async () => {
    await enable('transferProof')
    const bill = await issuedBill()
    const payment = await start(bill)
    expect((await confirm(bill, payment, { proofSkipReason: ' x ' })).status).toBe(422)
    expect(errorCode(await confirm(bill, payment, { proofSkipReason: 'gọi 0900000000 để xin ảnh' }))).toBe('PHONE_IN_NOTE_FORBIDDEN')
    await ok(confirm(bill, payment, { proofSkipReason: 'Máy khách hết pin' }))
    expect((await readBillView(databasePool, actor, bill.id)).settledPayment).toMatchObject({ proofSkipReason: 'Máy khách hết pin' })
  })

  it('ảnh lưu không còn vị trí; chỉ người của quán có quyền xem bill mở được', async () => {
    const bill = await issuedBill()
    const { proofs } = await ok<{ proofs: { id: number }[] }>(post(cashier, `/bills/${bill.id}/proofs`, image()))
    const path = `/bills/${bill.id}/proofs/${proofs[0]!.id}`
    const response = await get(cashier, path)
    expect(response.headers['cache-control']).toContain('no-store')
    const { proof } = response.body as { proof: { contentType: string; dataBase64: string } }
    expect(proof.contentType).toBe('image/jpeg')
    expect(Buffer.from(proof.dataBase64, 'base64').includes('GPS')).toBe(false)

    expect((await get(await login('integration_reception'), path)).status).toBe(403)
    await seedFixtureAccount(9870, 'dot3_waiter', 'WAITER')
    expect((await post(await signInAtPortal('dot3_waiter', 'waiter'), `/bills/${bill.id}/proofs`, image('w'))).status).toBe(403)
    // Người của quán khác biết đúng mã bill và mã ảnh cũng không mở được.
    const elsewhere = { ...actor, venueId: otherVenueId }
    await expect(listTransferProofs(elsewhere, bill.id)).rejects.toMatchObject({ code: 'BILL_NOT_FOUND' })
    await expect(readTransferProof(elsewhere, bill.id, proofs[0]!.id)).rejects.toMatchObject({ code: 'TRANSFER_PROOF_NOT_FOUND' })
    expect((await get(cashier, `/bills/${bill.id + 999}/proofs`)).status).toBe(404)
    expect((await get(cashier, `/bills/${bill.id + 999}/proofs/${proofs[0]!.id}`)).status).toBe(404)
    expect((await post(cashier, `/bills/${bill.id + 999}/proofs`, image('x'))).status).toBe(404)
  })

  it('tối đa 5 ảnh mỗi bill, và file không phải ảnh bị từ chối', async () => {
    const bill = await issuedBill()
    for (let index = 0; index < 5; index += 1) await ok(post(cashier, `/bills/${bill.id}/proofs`, image(String(index))))
    expect(errorCode(await post(cashier, `/bills/${bill.id}/proofs`, image('6')))).toBe('TRANSFER_PROOF_LIMIT')
    expect(errorCode(await post(cashier, `/bills/${bill.id}/proofs`, { dataBase64: Buffer.from('<html>').toString('base64') })))
      .toBe('INVALID_PROOF_IMAGE')
  })

  it('tài khoản dự phòng: khai, đọc lại đã che số, bỏ được; nhật ký không có số đầy đủ', async () => {
    expect((await put(cashier, '/settings/backup-payment-account', { account: BACKUP })).status).toBe(403)
    expect((await get(cashier, '/settings/backup-payment-account')).status).toBe(403)
    expect((await get(owner, '/settings/backup-payment-account')).body).toEqual({ account: null })
    expect((await put(owner, '/settings/backup-payment-account', { account: { ...BACKUP, accountNumber: '12' } })).status).toBe(400)
    await ok(put(owner, '/settings/backup-payment-account', { account: BACKUP }))
    const saved = await get(owner, '/settings/backup-payment-account')
    expect(saved.body).toEqual({ account: { bankBin: '970407', accountNumberMasked: '•••7777', accountName: 'QUAN DU PHONG', isDemo: false } })
    // Để trống số thì giữ số cũ; đổi ngân hàng thì phải nhập lại.
    const withoutNumber = { bankBin: BACKUP.bankBin, accountName: BACKUP.accountName, isDemo: false }
    await ok(put(owner, '/settings/backup-payment-account', { account: { ...withoutNumber, accountName: 'TEN MOI' } }))
    expect(errorCode(await put(owner, '/settings/backup-payment-account', { account: { ...withoutNumber, bankBin: '970415' } })))
      .toBe('ACCOUNT_NUMBER_REQUIRED')
    expect(JSON.stringify(await rows('SELECT changes FROM operation_log'))).not.toContain(BACKUP.accountNumber)
    await ok(put(owner, '/settings/backup-payment-account', { account: null }))
    expect((await get(owner, '/settings/backup-payment-account')).body).toEqual({ account: null })
  })

  it('thu vào tài khoản dự phòng: QR đúng tài khoản và số tiền, bill ghi đã dùng tài khoản nào', async () => {
    const bill = await issuedBill()
    expect(bill.backupQr).toBeNull()
    const missing = await post(cashier, `/bills/${bill.id}/payments`, { method: 'BANK_TRANSFER', account: 'BACKUP', idempotencyKey: key() })
    expect(errorCode(missing)).toBe('BACKUP_ACCOUNT_NOT_CONFIGURED')

    await ok(put(owner, '/settings/backup-payment-account', { account: BACKUP }))
    const { bill: view } = await ok<{ bill: BillView }>(get(cashier, `/bills/${bill.id}`))
    expect(readVietQrBeneficiary(view.backupQr!.payload)).toMatchObject({ bankBin: '970407', accountNumber: BACKUP.accountNumber })
    expect(view.backupQr).toMatchObject({ amountVnd: DRINK_TOTAL_VND, isDemo: false, transferNote: view.qr!.transferNote })

    // Đang chờ ở tài khoản chính rồi chuyển sang dự phòng: chỉ còn một giao dịch chờ.
    const first = await start(bill)
    const second = await start(bill, { account: 'BACKUP' })
    expect(second.id).not.toBe(first.id)
    expect(second.receivingAccount).toBe('BACKUP')
    expect((await start(bill, { account: 'BACKUP' })).id).toBe(second.id)
    expect(errorCode(await confirm(bill, first))).toBe('PAYMENT_NOT_PENDING')
    await ok(confirm(bill, second))
    expect((await readBillView(databasePool, actor, bill.id)).settledPayment).toMatchObject({
      receivingAccount: 'BACKUP', accountName: 'QUAN DU PHONG', accountNumberMasked: expect.stringMatching(/•+7777$/) as string,
    })
  })

  it('chuyển thiếu thì chưa đóng bill; chuyển thừa ghi phần trả lại', async () => {
    const bill = await issuedBill()
    const payment = await start(bill)
    const short = await confirm(bill, payment, { receivedAmountVnd: DRINK_TOTAL_VND - 1000 })
    expect([short.status, errorCode(short)]).toEqual([422, 'TRANSFER_AMOUNT_INSUFFICIENT'])
    await ok(confirm(bill, payment, { receivedAmountVnd: DRINK_TOTAL_VND + 40_000 }))
    const [stored] = await rows<{ amount_vnd: number; overpaid_vnd: number }>('SELECT amount_vnd, overpaid_vnd FROM bill_payments WHERE id = ?', [payment.id])
    expect([Number(stored!.amount_vnd), Number(stored!.overpaid_vnd)]).toEqual([DRINK_TOTAL_VND, 40_000])
  })

  it('bấm xác nhận hai lần cùng mã chỉ thu một lần; ảnh của quán khác không tính', async () => {
    await enable('transferProof')
    const bill = await issuedBill()
    await ok(post(cashier, `/bills/${bill.id}/proofs`, image()))
    const payment = await start(bill)
    const body = { idempotencyKey: key() }
    const results = await Promise.all([confirm(bill, payment, body), confirm(bill, payment, body)])
    expect(results.map((result) => result.status)).toEqual([200, 200])
    expect(await rows("SELECT id FROM bill_payments WHERE status = 'CAPTURED'")).toHaveLength(1)
    expect(await rows('SELECT 1 FROM bill_transfer_proofs WHERE venue_id = ?', [otherVenueId])).toEqual([])
  })
})
