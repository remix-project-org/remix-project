export { PlanManagerPlugin } from './lib/plan-manager-plugin'
export { auditCreditEstimate } from './lib/ai-task-costs'
export type { BillingLocale } from './lib/plan-manager-plugin'
export { isStarterCreditPack, STARTER_PACK_CREDITS, STARTER_PACK_PRICE_CENTS } from './lib/plan-manager-machine'
export type {
  CartItem,
  PlanManagerSnapshot,
  CheckoutResult,
  CheckoutResultKind,
  CheckoutIntent,
  PlanState,
  CreditStatus,
  CreditState,
  PlanLifecycle,
  ActiveAlert,
  OpenIntent,
  OpenReason,
  ConfirmDialog,
  ConfirmAction,
  ConfirmHighlight,
  QuotaEntry
} from './lib/plan-manager-machine'
