import cors from 'cors'
import express, { type Express, type RequestHandler } from 'express'

import { isAdminHub } from './auth/admin-hub.js'
import { authRouter } from './auth/auth.route.js'
import { requireTrustedOrigin } from './auth/auth.middleware.js'
import { env } from './config/env.js'
import { errorHandler } from './middleware/error-handler.js'
import { notFoundHandler } from './middleware/not-found.js'
import { billGroupRouter } from './modules/bills/group.route.js'
import { billMergeRouter } from './modules/bills/merge.route.js'
import { billRouter } from './modules/bills/bill.route.js'
import { bottleEventRouter } from './modules/bottle-events/bottle-event.route.js'
import { cashDrawerRouter } from './modules/bills/cash-drawer.route.js'
import { debtRouter } from './modules/bills/debt.route.js'
import { bookingRouter } from './modules/bookings/booking.route.js'
import { accountRouter } from './modules/accounts/account.route.js'
import { operationRouter } from './modules/operations/operation.route.js'
import { tableRouter } from './modules/tables/table.route.js'
import { visitRouter } from './modules/visits/visit.route.js'
import { waitlistRouter } from './modules/waitlist/waitlist.route.js'
import { referrerRouter } from './modules/referrers/referrer.route.js'
import { socialRouter } from './modules/social/social.route.js'
import { serviceTeamRouter } from './modules/service-teams/service-team.route.js'
import { printAgentRouter } from './modules/printing/print-agent.route.js'
import { printerSettingsRouter } from './modules/printing/printer-settings.route.js'
import { settingsRouter, venueSettingsRouter } from './modules/venues/venue-settings.route.js'
import { healthRouter } from './routes/health.route.js'
import { receptionRouter } from './modules/reception/guest-count.route.js'
import { customerHistoryRouter } from './modules/visits/customer-history.route.js'
import { receptionistCustomerLookupRouter } from './modules/visits/receptionist-customer-lookup.route.js'
import { waiterMenuRouter } from './modules/menu/menu.route.js'
import { waiterOrderRouter } from './modules/orders/order.route.js'
import { pendingOrderRouter } from './modules/orders/pending-order.route.js'
import { orderCancellationRouter } from './modules/orders/order-cancellation.route.js'
import { preparationRouter } from './modules/preparation/preparation.route.js'
import { reportRouter } from './modules/reports/report.route.js'
import { accountingRouter } from './modules/accounting/accounting.route.js'
import { spendingRouter } from './modules/spending/spending.route.js'
import { iposRouter } from './modules/ipos/ipos.route.js'
import { inventoryRouter } from './modules/inventory/inventory.route.js'
import { devRouter } from './modules/dev/dev-clock.route.js'
import { devClockEnabled } from './time/application-clock.js'

export const app: Express = express()

app.disable('x-powered-by')
// Sau nginx, req.ip phải là IP của điện thoại chứ không phải 127.0.0.1. Chỉ tin
// đúng số hop đã khai báo: tin tất cả thì bất kỳ ai cũng tự đặt được
// X-Forwarded-For, còn mặc định 0 giữ nguyên hành vi cũ cho dev và test.
if (env.trustProxyHops > 0) app.set('trust proxy', env.trustProxyHops)
app.use(cors<express.Request>((request, callback) => {
  callback(null, { origin: isAdminHub(request) ? false : env.webOrigin, credentials: true })
}))
app.use(express.json({ limit: '1mb' }))
// Chương trình in ở quán không phải trình duyệt nên không có Origin; nó không dùng cookie mà dùng mã riêng.
app.use('/api/v1/print-agent', printAgentRouter)
app.use('/api/v1', requireTrustedOrigin)

app.use('/api/v1/health', healthRouter)
app.use('/api/v1', customerHistoryRouter)
// REC-BUG-017 (15/12/2026): thông tin tài khoản (/auth/me) và tra cứu khách của Lễ tân (tên, SĐT che, cổ
// đông) không được để trình duyệt hay proxy giữ lại — máy Lễ tân dùng chung, đăng xuất rồi vẫn mở lại được.
const noStore: RequestHandler = (_request, response, next) => {
  response.set('Cache-Control', 'no-store, private, max-age=0')
  next()
}
app.use('/api/v1/auth', noStore)
app.use('/api/v1/le-tan', noStore)
app.use('/api/v1/auth', authRouter)
app.use('/api/v1/tables', tableRouter)
app.use('/api/v1/bookings', bookingRouter)
app.use('/api/v1/accounts', accountRouter)
app.use('/api/v1/operations', operationRouter)
app.use('/api/v1/visits', visitRouter)
app.use('/api/v1/social', socialRouter)
app.use('/api/v1/waitlist', waitlistRouter)
app.use('/api/v1/referrers', referrerRouter)
app.use('/api/v1/settings', settingsRouter)
app.use('/api/v1/settings', printerSettingsRouter)
app.use('/api/v1/venues', venueSettingsRouter)
app.use('/api/v1/service-teams', serviceTeamRouter)
app.use('/api/v1/bottle-events', bottleEventRouter)
app.use('/api/v1/reception', receptionRouter)
// NA-52: tra cứu khách của Lễ tân. Đường dẫn tiếng Việt khớp cổng /letan của
// web; phân quyền nằm trong router, không ở đường dẫn.
app.use('/api/v1/le-tan', receptionistCustomerLookupRouter)
app.use('/api/v1/waiter', waiterMenuRouter)
app.use('/api/v1/waiter', waiterOrderRouter)
app.use('/api/v1/waiter/pending-orders', pendingOrderRouter)
app.use('/api/v1/orders', orderCancellationRouter)
app.use('/api/v1/bills', billRouter)
app.use('/api/v1/bill-groups', billGroupRouter)
app.use('/api/v1/bill-merges', billMergeRouter)
app.use('/api/v1/cash-drawer', cashDrawerRouter)
app.use('/api/v1/debts', debtRouter)
app.use('/api/v1/preparation', preparationRouter)
app.use('/api/v1/reports', reportRouter)
app.use('/api/v1/inventory', inventoryRouter)
app.use('/api/v1/accounting/ipos', iposRouter)
app.use('/api/v1/accounting', accountingRouter)
app.use('/api/v1/spending', spendingRouter)
// TU-42: chỉ bản Dev có /api/v1/dev/*. Production không gắn router → 404.
if (devClockEnabled()) app.use('/api/v1/dev', devRouter)

app.use(notFoundHandler)
app.use(errorHandler)

