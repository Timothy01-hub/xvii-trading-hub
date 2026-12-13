// Shared Deno Payment Provider Abstraction Layer for Supabase Edge Functions
// Uses Web Crypto API (HMAC-SHA256) and keeps all aggregator credentials in Deno.env.

export type PaymentMethod = 'airtel_money' | 'mtn_money' | 'bank_card';

export interface EdgeInitiateResult {
  providerReference: string;
  instructions: string;
}

export interface EdgeStatusResult {
  status: 'pending' | 'succeeded' | 'failed' | 'cancelled' | 'expired';
  amountZmw: number;
  currency: string;
  reason?: string;
}

export async function hmacSha256Hex(secret: string, payload: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(payload));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function timingSafeEqualHex(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function initiateWithProvider(params: {
  activeProvider: 'mock' | 'aggregator';
  aggregatorName: string;
  reference: string;
  amountZmw: number;
  currency: string;
  method: PaymentMethod;
  phoneNumber: string;
}): Promise<EdgeInitiateResult> {
  if (params.activeProvider === 'mock') {
    const providerReference = `MOCK-${crypto.randomUUID().slice(0, 12).toUpperCase()}`;
    return {
      providerReference,
      instructions: `Sandbox prompt queued for ${params.phoneNumber} (${params.currency} ${params.amountZmw.toFixed(2)}).`,
    };
  }

  const baseUrl = Deno.env.get('PAYMENT_API_BASE_URL');
  const apiKey = Deno.env.get('PAYMENT_API_KEY');
  if (!baseUrl || !apiKey) {
    throw new Error(`${params.aggregatorName} credentials are not configured in Edge Function secrets.`);
  }

  throw new Error(`${params.aggregatorName} live API integration awaits chosen aggregator confirmation.`);
}

export async function queryProviderStatus(params: {
  activeProvider: 'mock' | 'aggregator';
  aggregatorName: string;
  providerReference: string;
  expectedAmountZmw: number;
}): Promise<EdgeStatusResult> {
  if (params.activeProvider === 'mock') {
    return {
      status: 'pending',
      amountZmw: params.expectedAmountZmw,
      currency: 'ZMW',
      reason: 'Awaiting USSD confirmation in sandbox.',
    };
  }

  throw new Error(`${params.aggregatorName} reconciliation query awaits chosen aggregator integration.`);
}
