// Sandbox gateway for development, demos and staging. It never sees a full card number:
// the app sends only holder name, expiry and the last 4 digits (PCI-DSS: no PAN/CVV on our servers).
// Test outcomes (by last 4 digits): 0002 declined, 9995 insufficient funds, 0069 expired card, 3220 requires 3-D Secure.
import crypto from 'node:crypto';

const brandOf = (bin) => (bin?.startsWith('4') ? 'visa' : /^5[1-5]|^2[2-7]/.test(bin || '') ? 'mastercard' : /^220[0-4]|^62/.test(bin || '') ? 'paypak' : 'card');

export async function charge({ method, card }) {
  await new Promise((r) => setTimeout(r, 250)); // realistic latency
  if (method === 'card') {
    if (!card?.last4 || !/^\d{4}$/.test(card.last4)) return { status: 'failed', failureReason: 'Enter a valid card.' };
    const [mm, yy] = (card.expiry || '').split('/').map(Number);
    const exp = new Date(2000 + yy, mm, 0, 23, 59, 59);
    if (!mm || mm > 12 || exp < new Date() || card.last4 === '0069') return { status: 'failed', failureReason: 'Your card has expired.' };
    if (card.last4 === '0002') return { status: 'failed', failureReason: 'Your card was declined. Please use a different card.' };
    if (card.last4 === '9995') return { status: 'failed', failureReason: 'Your card has insufficient funds.' };
    if (card.last4 === '3220') return { status: 'requires_action', providerRef: `sbx_${crypto.randomUUID()}`, failureReason: '3-D Secure verification required.' };
    return { status: 'succeeded', providerRef: `sbx_${crypto.randomUUID()}`, cardBrand: brandOf(card.bin), last4: card.last4 };
  }
  return { status: 'succeeded', providerRef: `sbx_${crypto.randomUUID()}` };
}

export async function refund() {
  return { ok: true };
}
