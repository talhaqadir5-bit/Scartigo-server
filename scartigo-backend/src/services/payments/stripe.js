// Stripe gateway (production). Cards are tokenised on the device with Stripe's SDK (PaymentMethod id "pm_..."),
// so card numbers never touch Scartigo servers. Amounts are in paisa (PKR minor units).
import Stripe from 'stripe';
import { config } from '../../config.js';

let client;
const stripe = () => (client ??= new Stripe(config.stripeSecretKey, { maxNetworkRetries: 2, timeout: 20000 }));
/** Tests only: swap in a fake Stripe client. */
export const __setStripeClient = (c) => { client = c; };

const cardOf = (pi) => (pi.payment_method && typeof pi.payment_method === 'object' ? pi.payment_method.card : null);

export async function charge({ order, method, stripePaymentMethodId }) {
  if (!stripePaymentMethodId) return { status: 'failed', failureReason: 'Card details must be entered with the secure card form.' };
  try {
    const pi = await stripe().paymentIntents.create({
      amount: Math.round(Number(order.total) * 100),
      currency: config.currency.toLowerCase(),
      payment_method: stripePaymentMethodId,
      confirm: true,
      automatic_payment_methods: { enabled: true, allow_redirects: 'never' },
      description: `Scartigo order ${order.order_no}`,
      metadata: { orderId: order.id, orderNo: order.order_no, method },
      expand: ['payment_method'],
    }, { idempotencyKey: `order-${order.id}` });
    const card = cardOf(pi);
    if (pi.status === 'succeeded') return { status: 'succeeded', providerRef: pi.id, cardBrand: card?.brand, last4: card?.last4 };
    if (pi.status === 'requires_action') return { status: 'requires_action', providerRef: pi.id, clientSecret: pi.client_secret };
    return { status: 'pending', providerRef: pi.id };
  } catch (e) {
    return { status: 'failed', providerRef: e.raw?.payment_intent?.id, failureReason: e.type === 'StripeCardError' ? e.message : 'The payment could not be processed.' };
  }
}

/** Current state of a PaymentIntent, straight from Stripe (used after 3-D Secure and for retried checkouts). */
export async function retrieve(providerRef) {
  const pi = await stripe().paymentIntents.retrieve(providerRef, { expand: ['payment_method'] });
  const card = cardOf(pi);
  return {
    status: pi.status, amountReceived: pi.amount_received, amount: pi.amount, currency: pi.currency,
    clientSecret: pi.status === 'requires_action' ? pi.client_secret : undefined,
    cardBrand: card?.brand, last4: card?.last4, failureReason: pi.last_payment_error?.message,
  };
}

/** Cancel an unfinished PaymentIntent so it can no longer be charged (abandoned 3-D Secure). */
export async function cancel(providerRef) {
  await stripe().paymentIntents.cancel(providerRef);
}

export async function refund(payment) {
  await stripe().refunds.create({ payment_intent: payment.provider_ref }, { idempotencyKey: `refund-${payment.id}` });
  return { ok: true };
}

export function verifyWebhook(rawBody, signature) {
  return stripe().webhooks.constructEvent(rawBody, signature, config.stripeWebhookSecret);
}
