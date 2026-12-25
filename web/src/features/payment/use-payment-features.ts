import { useQuery } from "@tanstack/react-query"
import { fetchPaymentFeatures, PAYMENT_FEATURES_OFF, type PaymentFeatures } from "@/services/payment"

export const paymentFeaturesKey = ["payment-features"] as const

/** Công tắc tính năng tiền của quán. Chưa đọc được thì coi là tắt: màn thu tiền chạy như trước đợt 3. */
export function usePaymentFeatures(): PaymentFeatures {
  return useQuery({ queryKey: paymentFeaturesKey, queryFn: fetchPaymentFeatures }).data ?? PAYMENT_FEATURES_OFF
}
