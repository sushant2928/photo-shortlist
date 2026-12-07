import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Checkout, Summary } from '../shared/api.ts';
import { expiration, type AppConfig } from './config.ts';
import { now, type AlbumRow, type Store } from './store.ts';

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function providerJson<T>(url: string, options: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, { ...options, signal: AbortSignal.timeout(12_000) });
  } catch {
    throw new HttpError(503, 'The payment provider is temporarily unavailable. Try again.');
  }
  if (!response.ok) throw new HttpError(502, 'The payment provider could not verify this payment.');
  return (await response.json()) as T;
}

const indiaAmount = 99900;
const globalAmount = 2900;
const stripeBase = 'https://api.stripe.com/v1/checkout/sessions';
const razorBase = 'https://api.razorpay.com/v1/';

function basic(config: AppConfig) {
  return 'Basic ' + Buffer.from(config.razorKey + ':' + config.razorSecret).toString('base64');
}

function paid(store: Store, config: AppConfig, row: AlbumRow, provider: string, ref: string): Summary {
  const result = store.tx(() => {
    const already = store.get<{ album_id: string; actor: string }>(
      'SELECT album_id,actor FROM payments WHERE provider=? AND ref=?',
      provider,
      ref,
    );
    if (already && (already.album_id !== row.id || already.actor !== row.owner)) {
      throw new HttpError(409, 'This purchase is already attached to another wedding.');
    }
    const current = store.album(row.id);
    if (!current || current.cleanup_at) throw new HttpError(404, 'This wedding is unavailable.');
    if (current.paid_at) return current;
    store.run('INSERT OR IGNORE INTO payments VALUES(?,?,?,?)', provider, ref, row.id, row.owner);
    store.run(
      'UPDATE albums SET paid_at=?,expires_at=? WHERE id=?',
      now(),
      expiration(config.months),
      row.id,
    );
    store.metric('shared_paid');
    return store.album(row.id)!;
  });
  store.changed(row.id);
  return store.summary(result);
}

export function testPayment(store: Store, config: AppConfig, row: AlbumRow) {
  if (!config.testCheckout) throw new HttpError(404, 'Test checkout is unavailable.');
  return paid(store, config, row, 'test', row.id);
}

export async function startCheckout(
  store: Store,
  config: AppConfig,
  row: AlbumRow,
  market: unknown,
): Promise<Checkout> {
  if (row.paid_at) throw new HttpError(409, 'This wedding already has shared access.');
  if (market === 'india' && config.razorKey && config.razorSecret) {
    const order = await providerJson<{ id: string }>(razorBase + 'orders', {
      method: 'POST',
      headers: { Authorization: basic(config), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        amount: indiaAmount,
        currency: 'INR',
        receipt: row.id,
        notes: { album: row.id },
      }),
    });
    store.run('INSERT INTO checkout_orders VALUES(?,?,?)', order.id, row.id, 'razorpay');
    return { kind: 'razorpay', order: order.id, key: config.razorKey, amount: indiaAmount };
  }
  if (market === 'global' && config.stripeKey) {
    const body = new URLSearchParams({
      mode: 'payment',
      success_url: config.origin + '/album/' + row.id + '?checkout={CHECKOUT_SESSION_ID}',
      cancel_url: config.origin + '/album/' + row.id,
      'metadata[album]': row.id,
      'line_items[0][price_data][currency]': 'usd',
      'line_items[0][price_data][unit_amount]': String(globalAmount),
      'line_items[0][quantity]': '1',
      'line_items[0][price_data][product_data][name]': 'Wedding Shortlist shared album',
    });
    const session = await providerJson<{ id: string; url: string }>(stripeBase, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + config.stripeKey },
      body,
    });
    store.run('INSERT INTO checkout_orders VALUES(?,?,?)', session.id, row.id, 'stripe');
    return { kind: 'stripe', url: session.url };
  }
  throw new HttpError(503, 'This checkout method needs to be configured.');
}

type PaymentBody = {
  kind?: string;
  checkout?: string;
  order?: string;
  payment?: string;
  signature?: string;
  product?: string;
  transaction?: string;
};

export async function confirmPayment(
  store: Store,
  config: AppConfig,
  row: AlbumRow,
  body: PaymentBody,
): Promise<Summary> {
  if (body.kind === 'stripe' && config.stripeKey && typeof body.checkout === 'string') {
    if (
      !store.get(
        'SELECT ref FROM checkout_orders WHERE ref=? AND album_id=? AND provider=?',
        body.checkout,
        row.id,
        'stripe',
      )
    ) {
      throw new HttpError(400, 'This checkout does not belong to the wedding.');
    }
    const result = await providerJson<{
      payment_status: string;
      amount_total: number;
      currency: string;
      metadata: { album: string };
    }>(stripeBase + '/' + encodeURIComponent(body.checkout), {
      headers: { Authorization: 'Bearer ' + config.stripeKey },
    });
    if (
      result.payment_status !== 'paid' ||
      result.amount_total !== globalAmount ||
      result.currency !== 'usd' ||
      result.metadata.album !== row.id
    ) {
      throw new HttpError(409, 'Checkout has not confirmed a completed payment.');
    }
    return paid(store, config, row, 'stripe', body.checkout);
  }
  if (
    body.kind === 'razorpay' &&
    config.razorSecret &&
    typeof body.order === 'string' &&
    typeof body.payment === 'string' &&
    typeof body.signature === 'string'
  ) {
    if (
      !store.get(
        'SELECT ref FROM checkout_orders WHERE ref=? AND album_id=? AND provider=?',
        body.order,
        row.id,
        'razorpay',
      )
    ) {
      throw new HttpError(400, 'This order does not belong to the wedding.');
    }
    const actual = Buffer.from(body.signature, 'hex');
    const expected = createHmac('sha256', config.razorSecret)
      .update(body.order + '|' + body.payment)
      .digest();
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
      throw new HttpError(400, 'The payment signature is invalid.');
    const payment = await providerJson<{
      id: string;
      order_id: string;
      amount: number;
      currency: string;
      status: string;
    }>(razorBase + 'payments/' + encodeURIComponent(body.payment), {
      headers: { Authorization: basic(config) },
    });
    if (
      payment.order_id !== body.order ||
      payment.status !== 'captured' ||
      payment.amount !== indiaAmount ||
      payment.currency !== 'INR'
    ) {
      throw new HttpError(409, 'Payment is awaiting capture. Confirm it again once it is complete.');
    }
    return paid(store, config, row, 'razorpay', payment.id);
  }
  if (
    body.kind === 'store' &&
    config.revenueCatKey &&
    typeof body.product === 'string' &&
    typeof body.transaction === 'string' &&
    config.revenueProducts.includes(body.product)
  ) {
    const result = await providerJson<{
      subscriber: {
        non_subscriptions: Record<
          string,
          { id: string; store_transaction_id?: string; is_sandbox?: boolean; refunded_at?: string }[]
        >;
      };
    }>('https://api.revenuecat.com/v1/subscribers/' + encodeURIComponent(row.owner), {
      headers: { Authorization: 'Bearer ' + config.revenueCatKey },
    });
    const transaction = result.subscriber.non_subscriptions[body.product]?.find(
      (p) =>
        (p.store_transaction_id === body.transaction || p.id === body.transaction) &&
        (!config.production || p.is_sandbox === false) &&
        !p.refunded_at,
    );
    if (!transaction)
      throw new HttpError(409, 'The store has not verified this purchase yet. Retry confirmation.');
    return paid(store, config, row, 'store', transaction.id);
  }
  throw new HttpError(400, 'No supported payment was provided.');
}
