import React from 'react';
import * as XLSX from 'xlsx';
import JSZip from 'jszip';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { toast } from 'sonner';
import { FileSpreadsheet, Calculator, Save, Download, Plus, AlertTriangle, ChevronDown, ChevronUp } from 'lucide-react';
import { db, collection, getDocs } from '../lib/firebase';
import { formatCurrency } from '../lib/formatUtils';
import {
  Platform, PLATFORM_LABEL, HppHistoryEntry, OrderLine, IncomeLine,
  computeMarketplace, rowsToOrders, rowsToIncome, rowsToHppHistory,
  masterHppFromProducts, parseAmount,
} from '../lib/marketplaceFinance';

export interface MarketplaceCommit {
  platform: Platform; periode: string; result: ReturnType<typeof computeMarketplace>;
  history: HppHistoryEntry[];
}

interface Props {
  isOpen: boolean; onClose: () => void; user: any; products: any[];
  onCommit: (c: MarketplaceCommit) => Promise<void>;
}

async function readRows(file: File): Promise<Record<string, any>[]> {
  const buf = await file.arrayBuffer();
  if (/\.zip$/i.test(file.name)) {
    const zip = await JSZip.loadAsync(buf);
    const rows: Record<string, any>[] = [];
    for (const name of Object.keys(zip.files)) {
      if (!/\.(xlsx|xls|csv)$/i.test(name)) continue;
      const data = await zip.files[name].async('arraybuffer');
      rows.push(...sheetRows(data));
    }
    return rows;
  }
  return sheetRows(buf);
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
  const [orders, setOrders] = React.useState<OrderLine[]>([]);
  const [income, setIncome] = React.useState<IncomeLine[]>([]);
  const [history, setHistory] = React.useState<HppHistoryEntry[]>([]);
  const [result, setResult] = React.useState<ReturnType<typeof computeMarketplace> | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [manual, setManual] = React.useState({ sku: '', hpp: '', berlakuSejak: '' });
  const [showAdvanced, setShowAdvanced] = React.useState(false);

  React.useEffect(() => {
    if (!isOpen || !user) return;
    (async () => {
      try {
        const snap = await getDocs(collection(db, `users/${user.uid}/hpp_history`));
        setHistory(snap.docs.map(d => d.data() as HppHistoryEntry));
      } catch { /* riwayat kosong tidak masalah */ }
    })();
  }, [isOpen, user]);

  const onFile = async (kind: 'orders' | 'income' | 'hpp', file?: File) => {
    if (!file) return;
    try {
      const rows = await readRows(file);
      if (kind === 'orders') { const o = rowsToOrders(rows); setOrders(o); toast.success(`${o.length} baris pesanan terbaca`); }
      if (kind === 'income') { const i = rowsToIncome(rows); setIncome(i); toast.success(`${i.length} baris penghasilan terbaca`); }
      if (kind === 'hpp') {
        const h = rowsToHppHistory(rows, platform);
        setHistory(prev => [...prev, ...h]); toast.success(`${h.length} riwayat HPP terbaca`);
      }
      setResult(null);
    } catch (e) { toast.error('File tidak terbaca. Pastikan Excel/CSV/ZIP dari Seller Center.'); }
  };

  const hitung = () => {
    if (!orders.length && !income.length) { toast.error('Upload file pesanan dan/atau penghasilan dulu.'); return; }
    setResult(computeMarketplace({
      platform, orders, income, history,
      master: masterHppFromProducts(products),
      operasional: parseAmount(operasional),
    }));
  };

  const tambahManual = () => {
    const hpp = parseAmount(manual.hpp);
    if (!manual.sku.trim() || !hpp) { toast.error('Isi SKU dan HPP.'); return; }
    setHistory(prev => [...prev, { sku: manual.sku.trim(), platform, hpp, berlakuSejak: manual.berlakuSejak, sumber: 'manual' }]);
    setManual({ sku: '', hpp: '', berlakuSejak: '' }); setResult(null);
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
    XLSX.writeFile(wb, `keuangan-${platform}-${periode}.xlsx`);
  };

  const simpan = async () => {
    if (!result) return;
    setSaving(true);
    try { await onCommit({ platform, periode, result, history }); toast.success('Hasil tersimpan'); onClose(); }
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
            HPP otomatis dari menu HPP aplikasi (tanpa pajak/fee marketplace), tidak perlu diinput ulang.
          </DialogDescription>
        </DialogHeader>

        <div className="flex gap-2">
          {(Object.keys(PLATFORM_LABEL) as Platform[]).map(p => (
            <Button key={p} type="button" variant={platform === p ? 'default' : 'outline'} className="rounded-2xl font-bold"
              onClick={() => { setPlatform(p); setResult(null); }}>{PLATFORM_LABEL[p]}</Button>
          ))}
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div><Label>Periode (bulan)</Label><Input type="month" value={periode} onChange={e => setPeriode(e.target.value)} className="rounded-xl" /></div>
          <div><Label>Biaya Operasional (Rp)</Label><Input inputMode="numeric" placeholder="cth. 1500000" value={operasional} onChange={e => setOperasional(e.target.value)} className="rounded-xl" /></div>
          <div><Label>File Pesanan Selesai (Excel/CSV/ZIP)</Label>
            <Input type="file" accept=".xlsx,.xls,.csv,.zip" className="rounded-xl" onChange={e => onFile('orders', e.target.files?.[0])} />
            {orders.length > 0 && <Badge variant="secondary" className="mt-1">{orders.length} baris pesanan</Badge>}</div>
          <div><Label>File Penghasilan / Dana Dilepas</Label>
            <Input type="file" accept=".xlsx,.xls,.csv,.zip" className="rounded-xl" onChange={e => onFile('income', e.target.files?.[0])} />
            {income.length > 0 && <Badge variant="secondary" className="mt-1">{income.length} baris penghasilan</Badge>}</div>
        </div>

        <div className="rounded-2xl border p-3 space-y-2">
          <button type="button" className="flex w-full items-center justify-between text-left" onClick={() => setShowAdvanced(v => !v)} aria-expanded={showAdvanced}>
            <span className="font-bold text-sm">Lanjutan: Riwayat Perubahan HPP ({history.length})</span>
            {showAdvanced ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>
          <p className="text-xs text-gray-500">HPP otomatis dari menu HPP aplikasi. Riwayat ini opsional, hanya untuk perubahan HPP di tengah bulan atau SKU yang HPP-nya beda antar platform.</p>
          {showAdvanced && (<>
          <p className="text-xs text-gray-500">Berlaku per platform, dicocokkan ke tanggal+jam pesanan dibuat.</p>
          <div className="grid grid-cols-4 gap-2">
            <Input placeholder="SKU" value={manual.sku} onChange={e => setManual({ ...manual, sku: e.target.value })} className="rounded-xl" />
            <Input placeholder="HPP baru" inputMode="numeric" value={manual.hpp} onChange={e => setManual({ ...manual, hpp: e.target.value })} className="rounded-xl" />
            <Input type="datetime-local" value={manual.berlakuSejak} onChange={e => setManual({ ...manual, berlakuSejak: e.target.value })} className="rounded-xl" />
            <Button type="button" variant="outline" className="rounded-xl font-bold" onClick={tambahManual}><Plus className="w-4 h-4" /> Manual</Button>
          </div>
          <div><Label>atau upload file riwayat HPP (kolom SKU, HPP, Tanggal Berlaku, Platform)</Label>
            <Input type="file" accept=".xlsx,.xls,.csv,.zip" className="rounded-xl" onChange={e => onFile('hpp', e.target.files?.[0])} /></div>
          {history.slice(-6).map((h, i) => (
            <p key={i} className="text-xs text-gray-500">{h.sku} · {h.platform} · {rp(h.hpp)} · berlaku {h.berlakuSejak ? h.berlakuSejak.replace('T', ' ') : 'sejak awal'} ({h.sumber})</p>
          ))}
          </>)}
        </div>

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
            <p className="text-xs text-gray-500">Qty terjual {result.qtyTotal} · duplikat dibuang: {result.dupOrders} pesanan, {result.dupIncome} penghasilan</p>
            {Object.entries(result.fees).map(([k, v]) => <p key={k} className="text-xs text-gray-500">{k}: {rp(Number(v))}</p>)}
            {result.warnings.map(w => <p key={w} className="text-xs text-amber-700 flex gap-1"><AlertTriangle className="w-3.5 h-3.5" />{w}</p>)}
            {result.unmapped.length > 0 && (
              <p className="text-xs text-red-600">SKU tanpa HPP (tidak ikut HPP): {result.unmapped.map(u => `${u.sku || '(kosong)'} ×${u.qty}`).join(', ')}</p>
            )}
            <div className="flex gap-2">
              <Button type="button" variant="outline" className="rounded-2xl font-bold" onClick={exportExcel}><Download className="w-4 h-4" /> Export Excel</Button>
              <Button type="button" className="rounded-2xl font-bold" disabled={saving} onClick={simpan}><Save className="w-4 h-4" /> {saving ? 'Menyimpan…' : 'Simpan Hasil'}</Button>
            </div>
            <p className="text-xs text-gray-400">Simpan menulis ringkasan ke Transaksi (dana dilepas sebagai pemasukan, operasional sebagai pengeluaran) sehingga ikut Laporan, dan menyimpan hasil per bulan + riwayat HPP ke akunmu.</p>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
