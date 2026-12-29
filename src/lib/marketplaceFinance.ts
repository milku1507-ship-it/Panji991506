// Keuangan Marketplace engine (draft authored 2026-12-29, pending approval to integrate)
// Rules: laba = danaDilepas - HPP murni - operasional. Marketplace fees are
// reported only, never subtracted again (dana dilepas is already net).
export type Platform = 'shopee' | 'tiktok' | 'lazada';
export interface HppHistoryEntry { sku: string; platform: Platform | 'semua'; hpp: number; berlakuSejak: string; /* ISO datetime, '' = sejak awal */ sumber: 'manual' | 'file' | 'master' | 'otomatis'; }
export interface OrderLine { orderId: string; createdAt: string; sku: string; product: string; variation: string; qty: number; omzet: number; status: string; }
export interface IncomeLine { orderId: string; released: number; fees: Record<string, number>; }
export const normSku = (v: unknown) => String(v ?? '').trim().toUpperCase().replace(/\s+/g, '');
export function parseAmount(v: unknown): number {
  if (typeof v === 'number') return isFinite(v) ? v : 0;
  let s = String(v ?? '').trim().replace(/[Rp\s]/gi, '');
  if (!s || s === '-') return 0;
  const neg = /^\(.*\)$/.test(s); s = s.replace(/[()]/g, '');
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^-?\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  const n = Number(s.replace(/[^0-9.-]/g, '')) || 0;
  return neg ? -Math.abs(n) : n;
}
// HPP murni from variant materials as recorded on the variant (m.harga),
// NOT current stock price; biaya_lain (marketplace fee/tax) excluded.
export function hppMurniVariant(variant: any): number {
  const qBatch = Math.max(1, Number(variant?.qty_batch) || 1);
  const bahan = (variant?.bahan || []).reduce((acc: number, m: any) => acc + (Number(m.qty) || 0) * (Number(m.harga) || 0), 0);
  return (bahan + (Number(variant?.harga_packing) || 0)) / qBatch;
}
export function resolveHpp(sku: string, platform: Platform, orderCreatedAt: string, history: HppHistoryEntry[], masterHpp?: number) {
  const key = normSku(sku);
  const rows = history.filter(h => normSku(h.sku) === key && (h.platform === platform || h.platform === 'semua'))
    .sort((a, b) => (a.berlakuSejak || '').localeCompare(b.berlakuSejak || ''));
  if (!rows.length) return masterHpp != null ? { hpp: masterHpp, warning: '' } : { hpp: null as number | null, warning: 'SKU tanpa HPP' };
  const t = orderCreatedAt || '';
  let chosen: HppHistoryEntry | undefined;
  for (const r of rows) if (!r.berlakuSejak || r.berlakuSejak <= t) chosen = r;
  if (!chosen) return { hpp: rows[0].hpp, warning: 'Pesanan sebelum riwayat HPP pertama; dipakai HPP terawal' };
  return { hpp: chosen.hpp, warning: '' };
}
export function computeMarketplace(input: { platform: Platform; orders: OrderLine[]; income: IncomeLine[]; history: HppHistoryEntry[]; master: Record<string, number>; operasional: number }) {
  const seenOrder = new Set<string>(); const seenIncome = new Set<string>();
  let omzet = 0, danaDilepas = 0, hppTotal = 0, qtyTotal = 0, dupOrders = 0, dupIncome = 0;
  const fees: Record<string, number> = {}; const unmapped = new Map<string, { sku: string; qty: number; omzet: number }>();
  const warnings: string[] = []; const perSku = new Map<string, any>();
  for (const o of input.orders) {
    const lineKey = `${o.orderId}|${normSku(o.sku)}|${o.variation}`;
    if (seenOrder.has(lineKey)) { dupOrders++; continue; } seenOrder.add(lineKey);
    if (/batal|cancel/i.test(o.status)) continue;
    omzet += o.omzet; qtyTotal += o.qty;
    const r = resolveHpp(o.sku, input.platform, o.createdAt, input.history, input.master[normSku(o.sku)]);
    if (r.warning && !warnings.includes(r.warning)) warnings.push(r.warning);
    const lineHpp = r.hpp == null ? 0 : r.hpp * o.qty; hppTotal += lineHpp;
    if (r.hpp == null) { const u = unmapped.get(normSku(o.sku)) || { sku: o.sku, qty: 0, omzet: 0 }; u.qty += o.qty; u.omzet += o.omzet; unmapped.set(normSku(o.sku), u); }
    const p = perSku.get(normSku(o.sku)) || { sku: o.sku, product: o.product, qty: 0, omzet: 0, hpp: 0 };
    p.qty += o.qty; p.omzet += o.omzet; p.hpp += lineHpp; perSku.set(normSku(o.sku), p);
  }
  for (const i of input.income) {
    if (seenIncome.has(i.orderId)) { dupIncome++; continue; } seenIncome.add(i.orderId);
    danaDilepas += i.released;
    for (const [k, v] of Object.entries(i.fees)) fees[k] = (fees[k] || 0) + Math.abs(v);
  }
  const labaKotor = danaDilepas - hppTotal;
  return { platform: input.platform, omzet, danaDilepas, fees, totalFees: Object.values(fees).reduce((a, b) => a + b, 0), hppTotal, operasional: input.operasional, labaKotor, labaBersih: labaKotor - input.operasional, qtyTotal, dupOrders, dupIncome, unmapped: [...unmapped.values()], warnings, perSku: [...perSku.values()] };
}

// ---------- Row parsers (aliases ported from the old finance tool) ----------
const normHeader = (v: unknown) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
function pick(row: Record<string, any>, aliases: string[]): any {
  const map = new Map(Object.keys(row).map(k => [normHeader(k), row[k]]));
  for (const a of aliases) { const v = map.get(normHeader(a)); if (v !== undefined && v !== '') return v; }
  return undefined;
}
function pickContains(row: Record<string, any>, needles: string[]): any {
  for (const k of Object.keys(row)) { const nk = normHeader(k); if (needles.some(n => nk.includes(normHeader(n))) && row[k] !== '') return row[k]; }
  return undefined;
}
export function parseDateTime(v: unknown): string {
  if (v == null || v === '') return '';
  if (typeof v === 'number') { // Excel serial
    const d = new Date(Math.round((v - 25569) * 86400 * 1000));
    return isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 16);
  }
  const s = String(v).trim();
  const m = s.match(/(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}`;
  const m2 = s.match(/(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:[ ,]+(\d{1,2})[:.](\d{2}))?/);
  if (m2) return `${m2[3]}-${m2[2].padStart(2, '0')}-${m2[1].padStart(2, '0')}T${(m2[4] || '00').padStart(2, '0')}:${m2[5] || '00'}`;
  const d = new Date(s);
  return isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 16);
}
export function rowsToOrders(rows: Record<string, any>[]): OrderLine[] {
  const out: OrderLine[] = [];
  for (const row of rows) {
    const orderId = String(pick(row, ['No. Pesanan', 'Nomor Pesanan', 'Order ID', 'Order Number', 'order_id', 'No Pesanan', 'ID Pesanan']) ?? '').trim();
    const sku = String(pick(row, ['Nomor Referensi SKU', 'Seller SKU', 'SKU Penjual', 'SKU', 'Kode Produk', 'seller_sku', 'SKU ID']) ?? '').trim();
    if (!orderId && !sku) continue;
    const qty = Math.max(0, parseAmount(pick(row, ['Jumlah', 'Qty', 'Quantity', 'Jumlah Produk', 'Kuantitas']) ?? 1)) || 1;
    // Omzet = subtotal / total harga produk, BUKAN Total Pembayaran pembeli.
    let omzet = parseAmount(pick(row, ['Subtotal Pesanan', 'Total Harga Produk', 'Harga Produk', 'Subtotal', 'Total Harga', 'Harga Setelah Diskon', 'Paid Price', 'Unit Price']));
    const unitPrice = parseAmount(pick(row, ['Harga Satuan', 'Harga Awal', 'Original Price']));
    if (!omzet && unitPrice) omzet = unitPrice * qty;
    out.push({
      orderId: orderId || `tanpa-nomor-${out.length}`,
      createdAt: parseDateTime(pick(row, ['Waktu Pesanan Dibuat', 'Tanggal Pesanan', 'Order Time', 'Created Time', 'Waktu Pembuatan', 'Tanggal Dibuat', 'Order Created Time'])),
      sku,
      product: String(pick(row, ['Nama Produk', 'Product Name', 'Produk']) ?? ''),
      variation: String(pick(row, ['Nama Variasi', 'Variasi', 'Variation', 'Variant', 'Nama Varian']) ?? ''),
      qty, omzet,
      status: String(pick(row, ['Status Pesanan', 'Status', 'Order Status']) ?? ''),
    });
  }
  return out;
}
const FEE_ALIASES: [string, string[]][] = [
  ['Biaya Admin', ['Biaya Administrasi', 'Biaya Admin', 'Admin Fee', 'Commission Fee', 'Biaya Komisi']],
  ['Biaya Layanan', ['Biaya Layanan', 'Service Fee']],
  ['Biaya Proses', ['Biaya Proses Pesanan', 'Biaya Proses', 'Processing Fee']],
  ['Gratis Ongkir XTRA', ['Gratis Ongkir XTRA', 'Biaya Gratis Ongkir']],
  ['Biaya Promosi', ['Biaya Promosi', 'Promotion Fee']],
  ['Ongkir', ['Ongkos Kirim', 'Biaya Pengiriman', 'Shipping Fee']],
  ['Biaya Lainnya', ['Biaya Lainnya', 'Other Fee', 'Biaya Lain']],
];
export function rowsToIncome(rows: Record<string, any>[]): IncomeLine[] {
  const out: IncomeLine[] = [];
  for (const row of rows) {
    const orderId = String(pick(row, ['No. Pesanan', 'Nomor Pesanan', 'Order ID', 'Order Number', 'order_id', 'ID Pesanan']) ?? '').trim();
    const released = parseAmount(pick(row, ['Total Penghasilan', 'Penghasilan', 'Dana Dilepas', 'Total yang Dilepas', 'Jumlah Dilepas', 'Settlement Amount', 'Total Settlement', 'Amount', 'Payout']));
    if (!orderId && !released) continue;
    const fees: Record<string, number> = {};
    for (const [label, aliases] of FEE_ALIASES) { const v = parseAmount(pick(row, aliases)); if (v) fees[label] = v; }
    out.push({ orderId: orderId || `tanpa-nomor-${out.length}`, released, fees });
  }
  return out;
}
export function rowsToHppHistory(rows: Record<string, any>[], defaultPlatform: Platform | 'semua'): HppHistoryEntry[] {
  const out: HppHistoryEntry[] = [];
  for (const row of rows) {
    const sku = String(pick(row, ['SKU', 'Seller SKU', 'Nomor Referensi SKU', 'Kode Produk']) ?? '').trim();
    const hpp = parseAmount(pick(row, ['HPP', 'HPP per pcs', 'Harga Modal', 'Harga Pokok', 'Modal per pcs', 'HPP / Unit']));
    if (!sku || !hpp) continue;
    const platRaw = String(pick(row, ['Platform', 'Marketplace']) ?? '').toLowerCase();
    const platform: Platform | 'semua' = platRaw.includes('tiktok') ? 'tiktok' : platRaw.includes('lazada') ? 'lazada' : platRaw.includes('shopee') ? 'shopee' : defaultPlatform;
    const berlaku = parseDateTime(pick(row, ['Tanggal Berlaku', 'Berlaku Sejak', 'Tanggal Perubahan', 'Efektif', 'Tanggal']));
    out.push({ sku, platform, hpp, berlakuSejak: berlaku, sumber: 'file' });
  }
  return out;
}
export function masterHppFromProducts(products: any[]): Record<string, number> {
  const master: Record<string, number> = {};
  for (const p of products || []) for (const v of p?.varian || []) {
    const sku = normSku(v?.sku); if (sku) master[sku] = hppMurniVariant(v);
  }
  return master;
}
export const PLATFORM_LABEL: Record<Platform, string> = { shopee: 'Shopee', tiktok: 'TikTok Shop', lazada: 'Lazada' };
