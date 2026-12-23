import path from 'node:path'
import process from 'node:process'

import { env } from '../src/config/env.js'
import { databasePool } from '../src/database/pool.js'
import { MENU_IMPORT_EFFECTIVE_FROM, type MenuImportPlan } from '../src/modules/menu/import-mapping.js'
import {
  applyMenuImportPlan,
  findImportVenue,
  type MenuImportOutcome,
  type MenuImportVenue,
} from '../src/modules/menu/menu-import.repository.js'
import { assertWorkbookFitsVenue, planFromWorkbook, type WorkbookFormat } from './menu-workbook.js'

interface Arguments {
  file: string
  apply: boolean
  /** Quán người chạy ghi rõ; `null` là không ghi, chỉ file 21GAM cũ được dùng quán mặc định của máy. */
  target: { code: string } | { organizationId: number; venueId: number } | null
  /** Có `--venue` hoặc `--venue-id`. Chỉ `--organization-id` thì quán vẫn là quán mặc định. */
  venueNamed: boolean
  effectiveFrom: string
}

function positiveInteger(value: string | undefined, name: string, fallback: number): number {
  if (value === undefined) return fallback
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new Error(`${name} phải là số nguyên dương.`)
  return parsed
}

function argumentsFrom(argv: string[]): Arguments {
  const values = new Map<string, string>()
  let apply = false
  for (const argument of argv) {
    if (argument === '--apply') apply = true
    else if (argument === '--dry-run') apply = false
    else if (argument.startsWith('--') && argument.includes('=')) {
      const separator = argument.indexOf('=')
      values.set(argument.slice(2, separator), argument.slice(separator + 1))
    } else throw new Error(`Tham số không hỗ trợ: ${argument}`)
  }
  const file = values.get('file')
  if (!file) throw new Error('Thiếu --file=<đường dẫn xlsx>.')
  const effectiveFrom = values.get('effective-from') ?? MENU_IMPORT_EFFECTIVE_FROM
  if (Number.isNaN(Date.parse(effectiveFrom))) throw new Error('--effective-from phải là ISO-8601 hợp lệ.')
  const code = values.get('venue')
  if (code !== undefined && (values.has('venue-id') || values.has('organization-id'))) {
    throw new Error('Chỉ dùng một cách chọn quán: --venue=<mã quán>, hoặc --organization-id và --venue-id.')
  }
  const byId = {
    organizationId: positiveInteger(values.get('organization-id'), 'organization-id', env.organizationId),
    venueId: positiveInteger(values.get('venue-id'), 'venue-id', env.venueId),
  }
  return {
    file: path.resolve(file),
    apply,
    target: code !== undefined ? { code } : values.has('venue-id') || values.has('organization-id') ? byId : null,
    venueNamed: code !== undefined || values.has('venue-id'),
    effectiveFrom: new Date(effectiveFrom).toISOString(),
  }
}

function summary(
  plan: MenuImportPlan, format: WorkbookFormat, venue: MenuImportVenue | null, args: Arguments, outcome: MenuImportOutcome | null,
) {
  const at = (station: 'BAR' | 'KITCHEN') => plan.items.filter((item) => item.preparationStation === station).length
  return {
    mode: args.apply ? 'apply' : 'dry-run',
    venue,
    format,
    source: plan.source,
    /** Trạng thái của món MỚI. Món đã có giữ nguyên trạng thái của nó. */
    newItemStatus: 'PENDING_VERIFICATION',
    file: args.file,
    groups: plan.groups,
    classifications: plan.classifications,
    categoryRecords: plan.categories.length,
    items: plan.items.length,
    itemsByPreparationPlace: { bartender: at('BAR'), kitchen: at('KITCHEN') },
    variants: plan.variantCount,
    prices: plan.priceCount,
    warnings: plan.warnings.length,
    errors: plan.errors.length,
    verificationRows: plan.verificationRowCount,
    ...(outcome === null ? {} : { written: outcome.tally, orphanedItemCodes: outcome.orphanedItemCodes }),
    warningDetails: plan.warnings,
    errorDetails: plan.errors,
  }
}

const args = argumentsFrom(process.argv.slice(2))
try {
  const { format, plan } = await planFromWorkbook(args.file)
  if (format === 'VENUE_TEMPLATE' && !args.venueNamed) {
    throw new Error('File mẫu chung phải ghi rõ quán đích, ví dụ --venue=MID9.')
  }
  // Chạy thử file 21GAM cũ không ghi quán thì không cần database, như trước.
  const venue = args.target !== null || args.apply
    ? await findImportVenue(args.target ?? { organizationId: env.organizationId, venueId: env.venueId })
    : null
  if (venue) assertWorkbookFitsVenue(format, venue.code)
  const writable = args.apply && plan.errors.length === 0
  const outcome = writable && venue
    ? await applyMenuImportPlan(venue, plan, { effectiveFrom: new Date(args.effectiveFrom) })
    : null
  console.log(JSON.stringify(summary(plan, format, venue, args, outcome), null, 2))
  if (plan.errors.length) {
    console.error(`${plan.errors.length} lỗi, không ghi dữ liệu:`)
    for (const error of plan.errors) console.error(`  ${error.rowNumber === null ? '' : `Dòng ${error.rowNumber}: `}${error.message}`)
    process.exitCode = 1
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
} finally {
  await databasePool.end()
}
