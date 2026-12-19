// Barcode / QR normalisation for the in-store scanner.
// Cameras report the same product differently: iOS reports UPC-A as a 13-digit EAN with a leading 0,
// Android reports 12 digits; QR codes may carry a URL. We turn every scan into a list of candidate codes.

export function gtinValid(code) {
  if (!/^\d{8}$|^\d{12,14}$/.test(code)) return false;
  const d = code.split('').map(Number);
  const check = d.pop();
  const sum = d.reverse().reduce((s, n, i) => s + n * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === check;
}

export function parseScan(raw) {
  let s = String(raw || '').trim().slice(0, 512);
  // QR payloads: our own deep links or Open Food Facts product URLs
  const m = s.match(/^(?:scartigo:\/\/product\/|https?:\/\/(?:[a-z0-9-]+\.)*(?:scartigo\.[a-z.]+|openfoodfacts\.org|openbeautyfacts\.org)\/(?:p|product)\/)([0-9A-Za-z-]{4,64})/i);
  if (m) s = m[1];
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)) return { productId: s.toLowerCase(), codes: [], display: s };
  s = s.replace(/\s+/g, '');
  if (!/^[0-9A-Za-z-]{4,32}$/.test(s)) return { codes: [], display: s.slice(0, 32), invalid: true };
  const codes = new Set([s]);
  if (/^\d+$/.test(s)) {
    if (s.length === 12) codes.add('0' + s);                         // UPC-A -> EAN-13
    if (s.length === 13 && s.startsWith('0')) codes.add(s.slice(1)); // EAN-13 -> UPC-A
    if (s.length === 14 && s.startsWith('0')) codes.add(s.slice(1)); // GTIN-14 -> EAN-13
    if (s.length < 13 && s.length !== 8) codes.add(s.padStart(13, '0'));
  }
  return { codes: [...codes], display: s, checksumOk: /^\d+$/.test(s) ? gtinValid(s) : null };
}
