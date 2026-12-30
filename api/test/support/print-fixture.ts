/** Bối cảnh chung của các test in phiếu: một chương trình in giữ máy in Bar và Bếp của quán chính. */
import request from 'supertest'

import { app } from '../../src/app.js'
import { get, ok, post, put, type Session } from './cashier-fixture.js'

export interface Job {
  id: number
  leaseId: string
  station: 'BAR' | 'KITCHEN'
  kind: 'TICKET' | 'CANCEL'
  reprint: boolean
  revised: boolean
  paperMm: number
  printer: { kind: string; address: string }
  tableLabel: string
  sentAt: string
  orderedBy: string
  lines: { quantity: number; name: string; note: string | null }[]
}

export interface PrinterSettings {
  agents: { id: number; name: string; lastSeenAt: string | null; isOnline: boolean }[]
  printers: {
    station: string; agentId: number | null; isEnabled: boolean; paperMm: number; addressKind: string; address: string
    lastError: string | null; lastTest: { status: string; requestedAt: string; errorCode: string | null } | null
  }[]
}

export interface PrinterInput {
  station: 'BAR' | 'KITCHEN'
  agentId: number | null
  isEnabled: boolean
  paperMm: number
  addressKind: string
  address: string
}

export const createAgent = (by: Session, name = 'Máy Thu ngân') =>
  ok<{ agent: { id: number; name: string }; token: string }>(post(by, '/settings/print-agents', { name }))

export const printer = (station: 'BAR' | 'KITCHEN', agentId: number | null, extra: Partial<PrinterInput> = {}): PrinterInput => ({
  station, agentId, isEnabled: true, paperMm: 58, addressKind: 'NETWORK', address: '192.0.2.10', ...extra,
})

export const savePrinters = (by: Session, printers: PrinterInput[]) =>
  ok<PrinterSettings>(put(by, '/settings/printers', { printers }))
export const readPrinters = (by: Session) => ok<PrinterSettings>(get(by, '/settings/printers'))

/** Chương trình in gọi API bằng mã, không cookie, không Origin. */
export const agentPost = (token: string | null, path: string, body: object = {}) => {
  const pending = request(app).post(`/api/v1/print-agent${path}`)
  return (token === null ? pending : pending.set('Authorization', `Bearer ${token}`)).send(body)
}
export const claim = async (token: string, body: object = {}) =>
  (await ok<{ jobs: Job[] }>(agentPost(token, '/claim', body))).jobs
export const report = (token: string, job: Pick<Job, 'id' | 'leaseId'>, ok_ = true, errorCode?: string) =>
  ok<{ accepted: boolean }>(agentPost(token, `/jobs/${job.id}/result`, {
    leaseId: job.leaseId, ok: ok_, ...(errorCode === undefined ? {} : { errorCode }),
  }))
