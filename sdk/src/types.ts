/** Shapes exchanged with the AgentAction approval server. */

export interface Brand {
  name: string;
  logoUrl: string | null;
  color: string;
}

export interface PairingPayload {
  v: 1;
  serverUrl: string;
  secret: string;
  tenantId: string;
  brand: Brand;
  subject: { label: string };
}

export interface CreatePairingResult {
  pairing: { id: string; expiresAt: string };
  /** Render this as a QR code. It contains the one-time pairing secret. */
  qrPayload: PairingPayload;
}

export type PairingStatus = 'pending' | 'used' | 'expired';

export interface PairingState {
  id: string;
  status: PairingStatus;
  expiresAt: string;
  usedAt: string | null;
}

export interface DeviceSummary {
  id: string;
  label: string;
  platform: string;
  model: string | null;
  lastSeenAt: string | null;
  createdAt: string;
  pushEnabled: boolean;
}

/** One line shown on the approval screen. Keep values short and human. */
export interface ApprovalField {
  label: string;
  value: string;
  sensitive?: boolean;
}

export interface CreateApprovalRequestInput {
  /** The integrator's own id for the account — your own customer or user id. */
  externalId: string;
  /** Which agent asked, as the person would recognise it. */
  actorLabel: string;
  /** "<app>/<tool>", e.g. "gmail/GMAIL_SEND_EMAIL". */
  resourceKey: string;
  /**
   * A generic action label such as "Send email via Gmail". It becomes the push
   * notification body, which is readable on a locked phone, so it must never
   * contain argument values — those belong in `fields`.
   */
  title: string;
  fields: ApprovalField[];
  /** Hash of the canonical arguments; the phone signs it, so nothing can change. */
  argsHash: string;
  ttlSec?: number;
}

export type ApprovalStatus = 'pending' | 'approved' | 'denied' | 'expired';

export interface ApprovalRequestState {
  id: string;
  /**
   * The account the request is for. Before acting on a request id, check this
   * matches the account asking about it, and treat a missing value as a
   * mismatch.
   */
  externalId?: string;
  status: ApprovalStatus;
  code: string;
  resourceKey?: string;
  title?: string;
  argsHash?: string;
  expiresAt: string;
  createdAt?: string;
  decidedAt?: string | null;
  /** `window` means a grant was created, so identical calls come back ungated. */
  decisionScope?: 'once' | 'window' | null;
  /**
   * How long that grant lasts, in seconds — the duration the person chose on
   * their phone, after the agency's ceiling. Null when nothing was granted.
   */
  decisionWindowSec?: number | null;
  /** When the approval was claimed to run the call. Null until then; one approval runs one call. */
  consumedAt?: string | null;
  decidedByDeviceId?: string | null;
}

/**
 * The windows a person may choose from when they approve. The phone offers
 * these and nothing else, and the server refuses any other value, so an
 * integrator can treat the set as closed.
 */
export const GRANT_WINDOWS_SEC = [300, 900, 3600, 28800] as const;
export type GrantWindowSec = (typeof GRANT_WINDOWS_SEC)[number];

export interface CreateApprovalRequestResult {
  request: ApprovalRequestState;
  /** True when an identical request was already waiting, so no second push went out. */
  deduplicated?: boolean;
}

/** What identifies one call: the same three things a new request is de-duplicated on. */
export interface ClaimRequestInput {
  externalId: string;
  resourceKey: string;
  /** `hashArgs()` of the arguments the client sent this time. */
  argsHash: string;
}

/**
 * - `approved`: the approval is now yours and spent. Run the call, once.
 * - `pending`: the person has not answered yet. Tell the agent to wait.
 * - `denied`: the person said no. Do not run it.
 * - `none`: nothing to act on — raise a new request with `createRequest`.
 */
export type ClaimStatus = 'approved' | 'pending' | 'denied' | 'none';

export interface ClaimRequestResult {
  status: ClaimStatus;
  /** Absent when `status` is `none`. */
  request?: ApprovalRequestState;
}

export type PolicyReason = 'locked' | 'customer' | 'default' | 'off' | 'grant';

export interface PolicyEvaluation {
  gated: boolean;
  reason: PolicyReason;
  matchedKey?: string;
}

export interface EffectivePolicy {
  resourceKey: string;
  gated: boolean;
  reason: PolicyReason;
  locked: boolean;
  customerSetting: boolean | null;
  tenantDefault: boolean | null;
}

/** One of the agency's own rows: a default, and whether it is locked. */
export interface TenantPolicy {
  resourceKey: string;
  enabled: boolean;
  locked: boolean;
  scope: 'tenant';
}

export interface SubjectInput {
  externalId: string;
  label: string;
  email?: string;
}

export interface DecisionWebhookEvent {
  type: 'request.decided';
  requestId: string;
  subjectExternalId: string;
  resourceKey: string;
  status: ApprovalStatus;
  decisionScope: 'once' | 'window' | null;
  /** Seconds the grant covers. Null unless `decisionScope` is `window`. */
  decisionWindowSec: number | null;
  argsHash: string;
  decidedAt: string;
}

/** A tenant as the server describes it. Never includes its keys. */
export interface TenantSummary {
  id: string;
  name: string;
  brandName: string;
  brandLogoUrl: string | null;
  brandColor: string;
  webhookUrl: string | null;
  deviceCap: number;
  requestTtlSec: number;
  maxGrantWindowSec: number;
}

/** What an operator supplies to create one organisation's tenant. */
export interface CreateTenantInput {
  /** Your own label for this organisation. Not shown on the phone. */
  name: string;
  /** Shown on the phone after pairing, and in every notification. */
  brandName: string;
  brandLogoUrl?: string;
  /** `#rrggbb`. */
  brandColor?: string;
  /**
   * Where decisions are delivered. Put your own organisation id in the path
   * (for example `/approvals/decision/<orgId>`) so the receiver knows which
   * stored secret to verify with — and then check the decided request really
   * belongs to that organisation before acting on it.
   */
  webhookUrl?: string;
  /** Phones per end user, 1–5. */
  deviceCap?: number;
  /** How long a request waits for an answer, 300–3600 seconds. */
  requestTtlSec?: number;
  /** Longest "approve for a while" window this organisation allows; 0 turns windows off. */
  maxGrantWindowSec?: number;
}

export type UpdateTenantInput = Partial<Omit<CreateTenantInput, 'name'>>;

export interface CreateTenantResult {
  tenant: TenantSummary;
  /** Returned once. The server keeps only a hash. */
  apiKey: string;
  /** Returned once. Verifies this tenant's decision webhooks. */
  webhookSecret: string;
}
