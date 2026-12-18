import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { appError } from "@nexvision/shared";
import type {
  NormalizedWebhookEvent,
  NormalizedWebhookEventType,
  PaymentProviderCapabilities,
  PaymentStatus,
} from "./types.js";

export interface PaymentGatewayAdapter {
  readonly providerName: string;
  readonly isTestAdapter: boolean;
  readonly capabilities: PaymentProviderCapabilities;

  createCustomer(params: {
    readonly organizationId: string;
    readonly name: string;
    readonly email: string;
  }): Promise<{ readonly externalCustomerId: string }>;

  createCheckoutSession(params: {
    readonly organizationId: string;
    readonly externalCustomerId: string;
    readonly planSlug: string;
    readonly amountMinor: bigint;
    readonly currency: string;
    readonly invoiceId: string;
    readonly successUrl: string;
    readonly cancelUrl: string;
  }): Promise<{
    readonly externalSessionId: string;
    readonly checkoutUrl: string;
    readonly externalPaymentId: string;
  }>;

  retrievePaymentStatus(externalPaymentId: string): Promise<{
    readonly status: PaymentStatus;
    readonly amountMinor: bigint;
    readonly currency: string;
  }>;

  refundPayment(params: {
    readonly externalPaymentId: string;
    readonly amountMinor: bigint;
    readonly currency: string;
    readonly reason: string;
  }): Promise<{ readonly externalRefundId: string; readonly status: "SUCCEEDED" | "PENDING" }>;

  verifyAndNormalizeWebhook(params: {
    readonly rawBody: string;
    readonly signatureHeader: string;
    readonly timestampHeader?: string;
    readonly webhookSecret: string;
    readonly maxSkewSeconds?: number;
    readonly now?: Date;
  }): NormalizedWebhookEvent;
}

/**
 * Verifies an HMAC-SHA256 webhook signature over `timestamp.rawBody` using constant-time comparison
 * and enforces bounded timestamp skew to reject replay attacks.
 */
export const verifyHmacWebhookSignature = (params: {
  readonly rawBody: string;
  readonly signatureHeader: string;
  readonly timestampHeader?: string;
  readonly webhookSecret: string;
  readonly maxSkewSeconds?: number;
  readonly now?: Date;
}): void => {
  if (!params.webhookSecret) {
    throw appError("UNAUTHORIZED", "Webhook signing secret is not configured.", 401);
  }
  if (!params.signatureHeader) {
    throw appError("UNAUTHORIZED", "Missing webhook signature header.", 401);
  }

  const maxSkew = params.maxSkewSeconds ?? 300;
  const nowSec = Math.floor((params.now ?? new Date()).getTime() / 1000);
  let signedPayload = params.rawBody;

  if (params.timestampHeader !== undefined) {
    const ts = Number(params.timestampHeader);
    if (!Number.isInteger(ts) || Math.abs(nowSec - ts) > maxSkew) {
      throw appError("UNAUTHORIZED", "Webhook timestamp is invalid or outside replay window.", 401);
    }
    signedPayload = `${ts}.${params.rawBody}`;
  }

  const expectedHex = createHmac("sha256", params.webhookSecret)
    .update(signedPayload, "utf8")
    .digest("hex");
  const normalizedSig = params.signatureHeader.replace(/^sha256=/i, "").trim().toLowerCase();

  const a = Buffer.from(expectedHex, "hex");
  const b = Buffer.from(normalizedSig, "hex");
  if (a.length === 0 || a.length !== b.length || !timingSafeEqual(a, b)) {
    throw appError("UNAUTHORIZED", "Invalid webhook signature.", 401);
  }
};

export const signWebhookPayloadForTest = (
  rawBody: string,
  webhookSecret: string,
  timestampSec: number,
): string =>
  `sha256=${createHmac("sha256", webhookSecret).update(`${timestampSec}.${rawBody}`, "utf8").digest("hex")}`;

/**
 * Local test-only payment adapter for unit, integration, and E2E suites.
 * Never permitted for real payment processing in production environments.
 */
export class LocalTestPaymentAdapter implements PaymentGatewayAdapter {
  public readonly providerName = "local_test";
  public readonly isTestAdapter = true;
  public readonly capabilities: PaymentProviderCapabilities = {
    supportsCheckoutSession: true,
    supportsRefunds: true,
    supportsPartialRefunds: true,
    supportsWebhooks: true,
  };

  private readonly paymentStore = new Map<
    string,
    { status: PaymentStatus; amountMinor: bigint; currency: string }
  >();

  async createCustomer(params: {
    readonly organizationId: string;
    readonly name: string;
    readonly email: string;
  }): Promise<{ readonly externalCustomerId: string }> {
    return { externalCustomerId: `test_cus_${params.organizationId.slice(0, 8)}` };
  }

  async createCheckoutSession(params: {
    readonly organizationId: string;
    readonly externalCustomerId: string;
    readonly planSlug: string;
    readonly amountMinor: bigint;
    readonly currency: string;
    readonly invoiceId: string;
    readonly successUrl: string;
    readonly cancelUrl: string;
  }): Promise<{
    readonly externalSessionId: string;
    readonly checkoutUrl: string;
    readonly externalPaymentId: string;
  }> {
    const extPayId = `test_pay_${randomUUID().slice(0, 12)}`;
    const extSessId = `test_sess_${randomUUID().slice(0, 12)}`;
    this.paymentStore.set(extPayId, {
      status: "PENDING",
      amountMinor: params.amountMinor,
      currency: params.currency,
    });
    return {
      externalSessionId: extSessId,
      checkoutUrl: `${params.successUrl}?testSessionId=${extSessId}&invoiceId=${params.invoiceId}`,
      externalPaymentId: extPayId,
    };
  }

  async retrievePaymentStatus(externalPaymentId: string) {
    const rec = this.paymentStore.get(externalPaymentId);
    if (!rec) {
      return { status: "PENDING" as const, amountMinor: 0n, currency: "USD" };
    }
    return rec;
  }

  async refundPayment(params: {
    readonly externalPaymentId: string;
    readonly amountMinor: bigint;
    readonly currency: string;
    readonly reason: string;
  }): Promise<{ readonly externalRefundId: string; readonly status: "SUCCEEDED" | "PENDING" }> {
    const existing = this.paymentStore.get(params.externalPaymentId);
    if (existing) {
      existing.status =
        params.amountMinor >= existing.amountMinor ? "REFUNDED" : "PARTIALLY_REFUNDED";
    }
    return {
      externalRefundId: `test_ref_${randomUUID().slice(0, 12)}`,
      status: "SUCCEEDED",
    };
  }

  verifyAndNormalizeWebhook(params: {
    readonly rawBody: string;
    readonly signatureHeader: string;
    readonly timestampHeader?: string;
    readonly webhookSecret: string;
    readonly maxSkewSeconds?: number;
    readonly now?: Date;
  }): NormalizedWebhookEvent {
    verifyHmacWebhookSignature(params);
    const parsed = JSON.parse(params.rawBody) as Record<string, unknown>;
    const rawType = typeof parsed.type === "string" ? parsed.type : "unknown";
    const validTypes = new Set<NormalizedWebhookEventType>([
      "payment.succeeded",
      "payment.failed",
      "refund.succeeded",
      "subscription.canceled",
      "subscription.past_due",
    ]);
    const eventType: NormalizedWebhookEventType = validTypes.has(
      rawType as NormalizedWebhookEventType,
    )
      ? (rawType as NormalizedWebhookEventType)
      : "unknown";

    return {
      externalEventId: String(parsed.id ?? ""),
      provider: this.providerName,
      eventType,
      occurredAt:
        typeof parsed.occurredAt === "string" ? new Date(parsed.occurredAt) : new Date(),
      ...(typeof parsed.organizationId === "string" ? { organizationId: parsed.organizationId } : {}),
      ...(typeof parsed.subscriptionId === "string" ? { subscriptionId: parsed.subscriptionId } : {}),
      ...(typeof parsed.invoiceId === "string" ? { invoiceId: parsed.invoiceId } : {}),
      ...(typeof parsed.externalPaymentId === "string"
        ? { externalPaymentId: parsed.externalPaymentId }
        : {}),
      ...(typeof parsed.externalRefundId === "string"
        ? { externalRefundId: parsed.externalRefundId }
        : {}),
      ...(typeof parsed.amountMinor === "string" || typeof parsed.amountMinor === "number"
        ? { amountMinor: BigInt(parsed.amountMinor) }
        : {}),
      ...(typeof parsed.currency === "string" ? { currency: parsed.currency } : {}),
      ...(typeof parsed.failureCode === "string" ? { failureCode: parsed.failureCode } : {}),
      ...(typeof parsed.failureMessage === "string"
        ? { failureMessage: parsed.failureMessage }
        : {}),
      rawPayload: parsed,
    };
  }
}
