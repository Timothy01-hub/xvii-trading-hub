import crypto from 'node:crypto';
// Generated lazily (Cloudflare Workers forbid random generation at module load)
const ephemeralSecrets: Record<string, string> = {};
function ephemeralSecret(name: string): string {
  return (ephemeralSecrets[name] ??= crypto.randomBytes(32).toString('hex'));
}


export type PaymentMethodType = 'airtel_money' | 'mtn_money' | 'bank_card';
export type ProviderPaymentStatus = 'pending' | 'succeeded' | 'failed' | 'cancelled' | 'expired';

export interface InitiatePaymentInput {
  reference: string;
  amountZmw: number;
  currency: string;
  method: PaymentMethodType;
  phoneNumber: string | null;
  customerEmail: string;
  customerName: string;
  planName: string;
  callbackUrl: string;
}

export interface InitiatePaymentResult {
  providerReference: string;
  status: ProviderPaymentStatus;
  instructions: string;
  rawResponse: Record<string, unknown>;
}

export interface CheckStatusResult {
  providerReference: string;
  status: ProviderPaymentStatus;
  amountZmw: number;
  currency: string;
  providerMessage: string;
  rawResponse: Record<string, unknown>;
}

export interface VerifiedWebhookPayload {
  signatureValid: boolean;
  eventType: string;
  reference: string;
  providerReference: string;
  status: ProviderPaymentStatus;
  amountZmw: number;
  currency: string;
  reason?: string;
}

export interface RefundInput {
  reference: string;
  providerReference: string | null;
  amountZmw: number;
  currency: string;
  phoneNumber: string | null;
  reason: string;
}

export interface RefundResult {
  refundReference: string;
  status: 'processed' | 'failed';
  message: string;
  rawResponse: Record<string, unknown>;
}

export interface PaymentProviderAdapter {
  readonly id: 'mock' | 'aggregator';
  readonly displayName: string;
  initiatePayment(input: InitiatePaymentInput): Promise<InitiatePaymentResult>;
  checkStatus(providerReference: string, reference: string, expectedAmountZmw: number): Promise<CheckStatusResult>;
  verifyAndParseWebhook(
    headers: Record<string, string | string[] | undefined>,
    rawBody: string
  ): VerifiedWebhookPayload;
  refund(input: RefundInput): Promise<RefundResult>;
}

export class ProviderUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProviderUnavailableError';
  }
}


export function getPaymentWebhookSecret(): string {
  return process.env.PAYMENT_WEBHOOK_SECRET || ephemeralSecret('webhook');
}

export function signWebhookPayload(rawJson: string): string {
  return crypto.createHmac('sha256', getPaymentWebhookSecret()).update(rawJson).digest('hex');
}

// In-memory sandbox state for mock provider testing (never holds secrets or PINs)
const mockTransactions = new Map<
  string,
  {
    reference: string;
    amountZmw: number;
    currency: string;
    status: ProviderPaymentStatus;
    message: string;
  }
>();

let mockSimulateDown = false;

export function setMockProviderDown(down: boolean): void {
  mockSimulateDown = down;
}

export function isMockProviderDown(): boolean {
  return mockSimulateDown;
}

export function setMockTransactionStatus(
  providerReference: string,
  status: ProviderPaymentStatus,
  message = ''
): void {
  const existing = mockTransactions.get(providerReference);
  if (existing) {
    existing.status = status;
    existing.message = message || `Sandbox status updated to ${status}`;
    mockTransactions.set(providerReference, existing);
  }
}

export function registerMockTransaction(
  providerReference: string,
  reference: string,
  amountZmw: number,
  currency = 'ZMW'
): void {
  if (!mockTransactions.has(providerReference)) {
    mockTransactions.set(providerReference, {
      reference,
      amountZmw,
      currency,
      status: 'pending',
      message: 'Awaiting USSD PIN confirmation on handset',
    });
  }
}

export class MockZambiaMobileMoneyAdapter implements PaymentProviderAdapter {
  readonly id = 'mock' as const;
  readonly displayName = 'ZamPay Sandbox (Mock Mobile Money)';

  async initiatePayment(input: InitiatePaymentInput): Promise<InitiatePaymentResult> {
    if (mockSimulateDown) {
      throw new ProviderUnavailableError(
        'Mobile money gateway is temporarily unreachable. Your existing membership remains unchanged—please try again shortly.'
      );
    }

    const providerReference = `MOCK-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
    registerMockTransaction(providerReference, input.reference, input.amountZmw, input.currency);

    const networkLabel = input.method === 'airtel_money' ? 'Airtel Money' : 'MTN Mobile Money';
    return {
      providerReference,
      status: 'pending',
      instructions: `USSD prompt sent to ${input.phoneNumber || 'your phone'} via ${networkLabel} for ZMW ${input.amountZmw.toFixed(2)}.`,
      rawResponse: {
        sandbox: true,
        network: input.method,
        providerReference,
        reference: input.reference,
      },
    };
  }

  async checkStatus(
    providerReference: string,
    reference: string,
    expectedAmountZmw: number
  ): Promise<CheckStatusResult> {
    if (mockSimulateDown) {
      throw new ProviderUnavailableError('Mock provider status endpoint is currently offline.');
    }

    const tx = mockTransactions.get(providerReference);
    if (!tx) {
      return {
        providerReference,
        status: 'pending',
        amountZmw: expectedAmountZmw,
        currency: 'ZMW',
        providerMessage: 'Still awaiting customer approval on handset.',
        rawResponse: { sandbox: true, reference, status: 'pending' },
      };
    }
    return {
      providerReference,
      status: tx.status,
      amountZmw: tx.amountZmw,
      currency: tx.currency,
      providerMessage: tx.message,
      rawResponse: { sandbox: true, reference: tx.reference, status: tx.status },
    };
  }

  verifyAndParseWebhook(
    headers: Record<string, string | string[] | undefined>,
    rawBody: string
  ): VerifiedWebhookPayload {
    return verifyStandardHmacWebhook(headers, rawBody);
  }

  async refund(input: RefundInput): Promise<RefundResult> {
    if (mockSimulateDown) {
      return {
        refundReference: '',
        status: 'failed',
        message: 'Mock provider offline during refund request.',
        rawResponse: { sandbox: true, ok: false },
      };
    }

    const refundReference = `MOCK-RFND-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
    return {
      refundReference,
      status: 'processed',
      message: `Sandbox refund of ${input.currency} ${input.amountZmw.toFixed(2)} reversed to ${input.phoneNumber || 'member wallet'}.`,
      rawResponse: {
        sandbox: true,
        refundReference,
        originalReference: input.reference,
      },
    };
  }
}

export class AggregatorMobileMoneyAdapter implements PaymentProviderAdapter {
  readonly id = 'aggregator' as const;
  readonly displayName: string;

  constructor(aggregatorName?: string) {
    this.displayName =
      process.env.PAYMENT_AGGREGATOR_NAME?.trim() || aggregatorName?.trim() || 'Configured Mobile Money Aggregator';
  }

  private assertConfigured(): { baseUrl: string; apiKey: string; apiSecret: string } {
    const baseUrl = process.env.PAYMENT_API_BASE_URL?.trim() || '';
    const apiKey = process.env.PAYMENT_API_KEY?.trim() || '';
    const apiSecret = process.env.PAYMENT_API_SECRET?.trim() || '';
    if (!baseUrl || !apiKey || !apiSecret) {
      throw new ProviderUnavailableError(
        `${this.displayName} credentials are not configured yet. Please keep Sandbox Mock active or configure aggregator API credentials first.`
      );
    }
    return { baseUrl, apiKey, apiSecret };
  }

  async initiatePayment(_input: InitiatePaymentInput): Promise<InitiatePaymentResult> {
    this.assertConfigured();
    // Intentionally deferred until Developer confirms chosen Zambian aggregator API specification
    throw new ProviderUnavailableError(
      `${this.displayName} live API adapter is awaiting your aggregator selection before enabling production USSD calls.`
    );
  }

  async checkStatus(
    _providerReference: string,
    _reference: string,
    _expectedAmountZmw: number
  ): Promise<CheckStatusResult> {
    this.assertConfigured();
    throw new ProviderUnavailableError(`${this.displayName} status polling is awaiting aggregator selection.`);
  }

  verifyAndParseWebhook(
    headers: Record<string, string | string[] | undefined>,
    rawBody: string
  ): VerifiedWebhookPayload {
    return verifyStandardHmacWebhook(headers, rawBody);
  }

  async refund(_input: RefundInput): Promise<RefundResult> {
    this.assertConfigured();
    return {
      refundReference: '',
      status: 'failed',
      message: `${this.displayName} refund endpoint is awaiting aggregator selection.`,
      rawResponse: {},
    };
  }
}

function verifyStandardHmacWebhook(
  headers: Record<string, string | string[] | undefined>,
  rawBody: string
): VerifiedWebhookPayload {
  const sigHeader = headers['x-payment-signature'] || headers['x-webhook-signature'];
  const providedSig = Array.isArray(sigHeader) ? sigHeader[0] : sigHeader || '';

  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(rawBody) as Record<string, unknown>;
  } catch {
    return {
      signatureValid: false,
      eventType: 'malformed_json',
      reference: '',
      providerReference: '',
      status: 'failed',
      amountZmw: 0,
      currency: 'ZMW',
      reason: 'Malformed JSON body',
    };
  }

  const expectedSig = signWebhookPayload(rawBody);
  let signatureValid = false;
  if (providedSig && providedSig.length === expectedSig.length) {
    try {
      signatureValid = crypto.timingSafeEqual(Buffer.from(providedSig, 'utf8'), Buffer.from(expectedSig, 'utf8'));
    } catch {
      signatureValid = false;
    }
  }

  const rawStatus = String(parsed.status || 'failed').toLowerCase();
  const status: ProviderPaymentStatus =
    rawStatus === 'succeeded' || rawStatus === 'successful' || rawStatus === 'completed'
      ? 'succeeded'
      : rawStatus === 'cancelled'
        ? 'cancelled'
        : rawStatus === 'expired' || rawStatus === 'timeout'
          ? 'expired'
          : rawStatus === 'pending'
            ? 'pending'
            : 'failed';

  return {
    signatureValid,
    eventType: String(parsed.eventType || `payment.${status}`),
    reference: String(parsed.reference || ''),
    providerReference: String(parsed.providerReference || ''),
    status,
    amountZmw: Number(parsed.amountZmw ?? parsed.amount ?? 0),
    currency: String(parsed.currency || 'ZMW').toUpperCase(),
    reason: typeof parsed.reason === 'string' ? parsed.reason : undefined,
  };
}

export function getPaymentProviderAdapter(
  activeProvider: 'mock' | 'aggregator',
  aggregatorName?: string
): PaymentProviderAdapter {
  if (activeProvider === 'aggregator') {
    return new AggregatorMobileMoneyAdapter(aggregatorName);
  }
  return new MockZambiaMobileMoneyAdapter();
}
