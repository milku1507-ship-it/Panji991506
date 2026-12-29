import React from 'react';
import * as XLSX from 'xlsx';
import JSZip from 'jszip';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { toast } from 'sonner';
import { FileSpreadsheet, Calculator, Save, Download, AlertTriangle } from 'lucide-react';
import { db, collection, getDocs } from '../lib/firebase';
import { formatCurrency } from '../lib/formatUtils';
import {
  Platform, PLATFORM_LABEL, HppHistoryEntry, OrderLine, IncomeLine, ProblemLine,
  computeMarketplace, rowsToOrders, rowsToIncome, rowsToProblems, classifyProblemFile,
  masterHppFromProducts, parseAmount,
} from '../lib/marketplaceFinance';

// Label slot persis tool keuangan marketplace lama, per platform.
const SLOT_LABELS: Record<Platform, { ordersPrev: string; orders: string; income: string; returns: string; rts?: string }> = {
  shopee: {
    ordersPrev: 'Pesanan Selesai Bulan sebelumnya · H-1',
    orders: 'Pesanan Selesai Bulan target · H',
    income: 'Penghasilan Dilepas Bulan target saja · H',
    returns: 'Retur & Gagal Kirim (ZIP)',
  },
  tiktok: {
    ordersPrev: 'Pesanan Selesai — Bulan Sebelumnya',
    orders: 'Pesanan Selesai — Bulan Target',
    income: 'Settlement / Penghasilan — Bulan Target',
    returns: 'Retur / Refund',
    rts: 'Gagal Kirim (RTS)',
  },
  lazada: {
    ordersPrev: 'Pesanan Terkirim — Bulan Sebelumnya',
    orders: 'Pesanan Terkirim — Bulan Target',
    income: 'Laporan Akun / Transaksi — Bulan Target',
    returns: 'Retur / Pengembalian',
    rts: 'Gagal Kirim',
  },
};
type Slot = 'ordersPrev' | 'orders' | 'income' | 'returns' | 'rts';

export interface MarketplaceCommit {
  platform: Platform; periode: string; result: ReturnType<typeof computeMarketplace>;
}

interface Props {
  isOpen: boolean; onClose: () => void; user: any; products: any[];
  onCommit: (c: MarketplaceCommit) => Promise<void>;
}

async function readNamedRows(file: File): Promise<{ name: string; rows: Record<string, any>[] }[]> {
  const buf = await file.arrayBuffer();
  if (/\.zip$/i.test(file.name)) {
    const zip = await JSZip.loadAsync(buf);
    const out: { name: string; rows: Record<string, any>[] }[] = [];
    for (const name of Object.keys(zip.files)) {
      if (!/\.(xlsx|xls|csv)$/i.test(name)) continue;
      const data = await zip.files[name].async('arraybuffer');
      out.push({ name, rows: sheetRows(data) });
    }
    return out;
  }
  return [{ name: file.name, rows: sheetRows(buf) }];
}
async function readRows(file: File): Promise<Record<string, any>[]> {
  return (await readNamedRows(file)).flatMap(x => x.rows);
}
function sheetRows(data: ArrayBuffer): Record<string, any>[] {
  const wb = XLSX.read(data, { type: 'array' });
  const rows: Record<string, any>[] = [];
  for (const name of wb.SheetNames) {
    const sheet = XLSX.utils.sheet_to_json<Record<string, any>>(wb.Sheets[name], { defval: '' });
    rows.push(...sheet);
  }
  return rows;
}

export default function KeuanganMarketplaceModal({ isOpen, onClose, user, products, onCommit }: Props) {
  const [platform, setPlatform] = React.useState<Platform>('shopee');
  const [periode, setPeriode] = React.useState(() => new Date().toISOString().slice(0, 7));
  const [operasional, setOperasional] = React.useState('');
  const [ordersPrev, setOrdersPrev] = React.useState<OrderLine[]>([]);
  const [orders, setOrders] = React.useState<OrderLine[]>([]);
  const [income, setIncome] = React.useState<IncomeLine[]>([]);
  const [returns, setReturns] = React.useState<ProblemLine[]>([]);
  const [rts, setRts] = React.useState<ProblemLine[]>([]);
  const [history, setHistory] = React.useState<HppHistoryEntry[]>([]);
  const [result, setResult] = React.useState<ReturnType<typeof computeMarketplace> | null>(null);
  const [saving, setSaving] = React.useState(false);

  React.useEffect(() => {
    if (!isOpen || !user) return;
    (async () => {
      try {
        const snap = await getDocs(collection(db, `users/${user.uid}/hpp_history`));
        setHistory(snap.docs.map(d => d.data() as HppHistoryEntry));
      } catch { /* riwayat kosong tidak masalah */ }
    })();
  }, [isOpen, user]);

  const onFile = async (slot: Slot, file?: File) => {
    if (!file) return;
    try {
      // Shopee: satu ZIP Pengembalian/Pembatalan dipisah otomatis menjadi
      // retur/refund dan gagal kirim; file pesanan batal diabaikan.
      if (platform === 'shopee' && slot === 'returns') {
        const parts = await readNamedRows(file);
        const ret: ProblemLine[] = []; const gagal: ProblemLine[] = []; let batal = 0;
        for (const part of parts) {
          const headers = part.rows.length ? Object.keys(part.rows[0]) : [];
          const cat = classifyProblemFile(part.name, headers);
          if (cat === 'cancel') { batal++; continue; }
          if (cat === 'rts') gagal.push(...rowsToProblems(part.rows));
          else ret.push(...rowsToProblems(part.rows));
        }
        setReturns(ret); setRts(gagal);
        toast.success(`${ret.length} baris retur · ${gagal.length} baris gagal kirim terbaca${batal ? ' · file pesanan batal diabaikan' : ''}`);
        setResult(null); return;
      }
      const rows = await readRows(file);
      if (slot === 'ordersPrev') { const o = rowsToOrders(rows); setOrdersPrev(o); toast.success(`${o.length} baris pesanan bulan sebelumnya terbaca`); }
      if (slot === 'orders') { const o = rowsToOrders(rows); setOrders(o); toast.success(`${o.length} baris pesanan bulan target terbaca`); }
      if (slot === 'income') { const i = rowsToIncome(rows); setIncome(i); toast.success(`${i.length} baris penghasilan terbaca`); }
      if (slot === 'returns') { const r = rowsToProblems(rows); setReturns(r); toast.success(`${r.length} baris retur terbaca`); }
      if (slot === 'rts') { const r = rowsToProblems(rows); setRts(r); toast.success(`${r.length} baris gagal kirim terbaca`); }
      setResult(null);
    } catch (e) { toast.error('File tidak terbaca. Pastikan Excel/CSV/ZIP dari Seller Center.'); }
  };

  const hitung = () => {
    if (!orders.length && !ordersPrev.length && !income.length) { toast.error('Upload Pesanan Selesai bulan target dan penghasilan bulan target dulu.'); return; }
    setResult(computeMarketplace({
      platform, ordersPrev, ordersTarget: orders, income, returns, rts, history,
      master: masterHppFromProducts(products),
      operasional: parseAmount(operasional),
    }));
  };

  const exportExcel = () => {
    if (!result) return;
    const wb = XLSX.utils.book_new();
    const ringkasan = [
      ['Platform', PLATFORM_LABEL[platform]], ['Periode', periode],
      ['Omzet', result.omzet], ['Dana Dilepas', result.danaDilepas],
      ['Total Fee Marketplace (info, sudah terpotong)', result.totalFees],
      ['HPP Murni', result.hppTotal], ['Operasional', result.operasional],
      ['Laba Kotor', result.labaKotor], ['Laba Bersih', result.labaBersih],
      ['Qty Terjual', result.qtyTotal],
    ];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(ringkasan), 'Ringkasan');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(result.perSku), 'Per SKU');
    if (result.unmapped.length) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(result.unmapped), 'SKU Tanpa HPP');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
      ['Asal pesanan terhitung', 'Pesanan', 'Omzet', 'Qty'],
      ['Dari bulan sebelumnya (H-1)', result.prevCounted.count, result.prevCounted.omzet, result.prevCounted.qty],
      ['Dari bulan target (H)', result.targetCounted.count, result.targetCounted.omzet, result.targetCounted.qty],
      ['Belum dilepas (pending)', result.pending.count, result.pending.omzet, result.pending.qty],
    ]), 'Asal Pesanan');
    if (result.pendingOrders.length) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(result.pendingOrders), 'Pending');
    if (result.returns.length) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(result.returns), 'Retur');
    if (result.rts.length) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(result.rts), 'Gagal Kirim');
    XLSX.writeFile(wb, `keuangan-${platform}-${periode}.xlsx`);
  };

  const simpan = async () => {
    if (!result) return;
    setSaving(true);
    try { await onCommit({ platform, periode, result }); toast.success('Hasil tersimpan'); onClose(); }
    catch { toast.error('Gagal menyimpan, coba lagi.'); }
    finally { setSaving(false); }
  };

  const rp = (n: number) => `Rp${formatCurrency(Math.round(n), true)}`;

  return (
    <Dialog open={isOpen} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-3xl max-h-[92vh] overflow-y-auto rounded-3xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><FileSpreadsheet className="w-5 h-5 text-emerald-600" /> Keuangan Marketplace</DialogTitle>
          <DialogDescription>
            Laba = dana dilepas − HPP murni − operasional. Fee marketplace sudah terpotong di dana dilepas, jadi hanya ditampilkan, tidak dikurang lagi.
            HPP otomatis dari halaman HPP (tanpa pajak/fee marketplace), tidak perlu diinput ulang. Perubahan HPP diatur hanya di halaman HPP.
          </DialogDescription>
        </DialogHeader>

        <div className="flex gap-2">
          {(Object.keys(PLATFORM_LABEL) as Platform[]).map(p => (
            <Button key={p} type="button" variant={platform === p ? 'default' : 'outline'} className="rounded-2xl font-bold"
              onClick={() => { setPlatform(p); setResult(null); setOrdersPrev([]); setOrders([]); setIncome([]); setReturns([]); setRts([]); }}>{PLATFORM_LABEL[p]}</Button>
          ))}
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div><Label>Periode (bulan target)</Label><Input type="month" value={periode} onChange={e => setPeriode(e.target.value)} className="rounded-xl" /></div>
          <div><Label>Biaya Operasional (Rp)</Label><Input inputMode="numeric" placeholder="cth. 1500000" value={operasional} onChange={e => setOperasional(e.target.value)} className="rounded-xl" /></div>
          <div><Label>{SLOT_LABELS[platform].ordersPrev} — WAJIB</Label>
            <Input type="file" accept=".xlsx,.xls,.csv,.zip" className="rounded-xl" onChange={e => onFile('ordersPrev', e.target.files?.[0])} />
            {ordersPrev.length > 0 && <Badge variant="secondary" className="mt-1">{ordersPrev.length} baris pesanan</Badge>}</div>
          <div><Label>{SLOT_LABELS[platform].orders} — WAJIB</Label>
            <Input type="file" accept=".xlsx,.xls,.csv,.zip" className="rounded-xl" onChange={e => onFile('orders', e.target.files?.[0])} />
            {orders.length > 0 && <Badge variant="secondary" className="mt-1">{orders.length} baris pesanan</Badge>}</div>
          <div><Label>{SLOT_LABELS[platform].income} — WAJIB</Label>
            <Input type="file" accept=".xlsx,.xls,.csv,.zip" className="rounded-xl" onChange={e => onFile('income', e.target.files?.[0])} />
            {income.length > 0 && <Badge variant="secondary" className="mt-1">{income.length} baris penghasilan</Badge>}</div>
          <div><Label>{SLOT_LABELS[platform].returns} — OPSIONAL</Label>
            <Input type="file" accept=".xlsx,.xls,.csv,.zip" className="rounded-xl" onChange={e => onFile('returns', e.target.files?.[0])} />
            {platform === 'shopee'
              ? <p className="text-xs text-gray-500 mt-1">Cukup upload satu ZIP Pengembalian/Pembatalan — retur &amp; gagal kirim terbaca otomatis, pesanan batal diabaikan.</p>
              : returns.length > 0 && <Badge variant="secondary" className="mt-1">{returns.length} baris retur</Badge>}
            {platform === 'shopee' && (returns.length > 0 || rts.length > 0) &&
              <Badge variant="secondary" className="mt-1">{returns.length} retur · {rts.length} gagal kirim</Badge>}</div>
          {SLOT_LABELS[platform].rts && (
            <div><Label>{SLOT_LABELS[platform].rts} — OPSIONAL</Label>
              <Input type="file" accept=".xlsx,.xls,.csv,.zip" className="rounded-xl" onChange={e => onFile('rts', e.target.files?.[0])} />
              {rts.length > 0 && <Badge variant="secondary" className="mt-1">{rts.length} baris gagal kirim</Badge>}</div>
          )}
        </div>
        <p className="text-xs text-gray-500">Pesanan terhitung = Pesanan Selesai bulan sebelumnya + bulan target yang nomor pesanannya cocok dengan file penghasilan bulan target. Pesanan bulan target yang belum cair masuk hitungan bulan berikutnya.</p>

        <Button type="button" className="rounded-2xl font-bold" onClick={hitung}><Calculator className="w-4 h-4" /> Hitung</Button>

        {result && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 md:grid-cols-3 gap-2 text-sm">
              {[['Omzet', result.omzet], ['Dana Dilepas', result.danaDilepas], ['Fee Marketplace (info)', result.totalFees],
                ['HPP Murni', result.hppTotal], ['Operasional', result.operasional], ['Laba Bersih', result.labaBersih]].map(([label, val]) => (
                <div key={label as string} className="rounded-2xl bg-gray-50 p-3">
                  <p className="text-xs text-gray-500">{label}</p><p className="font-black">{rp(val as number)}</p>
                </div>
              ))}
            </div>
            <div className="grid grid-cols-3 gap-2 text-sm">
              <div className="rounded-2xl bg-gray-50 p-3"><p className="text-xs text-gray-500">Dari bulan sebelumnya · H-1</p><p className="font-black">{rp(result.prevCounted.omzet)}</p><p className="text-xs text-gray-500">{result.prevCounted.count} pesanan · {result.prevCounted.qty} pcs</p></div>
              <div className="rounded-2xl bg-gray-50 p-3"><p className="text-xs text-gray-500">Dari bulan target · H</p><p className="font-black">{rp(result.targetCounted.omzet)}</p><p className="text-xs text-gray-500">{result.targetCounted.count} pesanan · {result.targetCounted.qty} pcs</p></div>
              <div className="rounded-2xl bg-gray-50 p-3"><p className="text-xs text-gray-500">Belum dilepas</p><p className="font-black">{rp(result.pending.omzet)}</p><p className="text-xs text-gray-500">{result.pending.count} pesanan · masuk bulan berikutnya</p></div>
            </div>
            <p className="text-xs text-gray-500">{result.orderCount} pesanan terhitung · qty terjual {result.qtyTotal} · duplikat dibuang: {result.dupOrders} pesanan, {result.dupIncome} penghasilan</p>
            {result.pendingOrders.length > 0 && (
              <details className="text-xs text-gray-600"><summary className="font-bold cursor-pointer">Pesanan pending / belum cair ({result.pendingOrders.length})</summary>
                {result.pendingOrders.slice(0, 50).map(o => <p key={o.orderId + o.sku}>{o.orderId} · {o.product} ×{o.qty} · {rp(o.omzet)}</p>)}
              </details>
            )}
            {result.returns.length > 0 && (
              <details className="text-xs text-gray-600"><summary className="font-bold cursor-pointer">Retur ({result.returns.length}) · total {rp(result.returTotal)}</summary>
                {result.returns.slice(0, 50).map((o, i) => <p key={o.orderId + i}>{o.orderId} · {o.product} ×{o.qty} · {rp(o.amount)}{o.reason ? ` · ${o.reason}` : ''}</p>)}
              </details>
            )}
            {result.rts.length > 0 && (
              <details className="text-xs text-gray-600"><summary className="font-bold cursor-pointer">Gagal kirim ({result.rts.length}) · total {rp(result.rtsTotal)}</summary>
                {result.rts.slice(0, 50).map((o, i) => <p key={o.orderId + i}>{o.orderId} · {o.product} ×{o.qty} · {rp(o.amount)}{o.status ? ` · ${o.status}` : ''}</p>)}
              </details>
            )}
            {Object.entries(result.fees).map(([k, v]) => <p key={k} className="text-xs text-gray-500">{k}: {rp(Number(v))}</p>)}
            {result.warnings.map(w => <p key={w} className="text-xs text-amber-700 flex gap-1"><AlertTriangle className="w-3.5 h-3.5" />{w}</p>)}
            {result.unmapped.length > 0 && (
              <p className="text-xs text-red-600">SKU tanpa HPP (tidak ikut HPP): {result.unmapped.map(u => `${u.sku || '(kosong)'} ×${u.qty}`).join(', ')}</p>
            )}
            <div className="flex gap-2">
              <Button type="button" variant="outline" className="rounded-2xl font-bold" onClick={exportExcel}><Download className="w-4 h-4" /> Export Excel</Button>
              <Button type="button" className="rounded-2xl font-bold" disabled={saving} onClick={simpan}><Save className="w-4 h-4" /> {saving ? 'Menyimpan…' : 'Simpan Hasil'}</Button>
            </div>
            <p className="text-xs text-gray-400">Simpan menulis ringkasan ke Transaksi (dana dilepas sebagai pemasukan, operasional sebagai pengeluaran) sehingga ikut Laporan, dan menyimpan hasil per bulan ke akunmu.</p>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
