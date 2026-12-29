import React from 'react';
import * as XLSX from 'xlsx';
import JSZip from 'jszip';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { toast } from 'sonner';
import { History, Plus, Trash2 } from 'lucide-react';
import { db, collection, getDocs, doc, setDoc, deleteDoc, writeBatch, sanitizeData } from '../lib/firebase';
import { formatCurrency } from '../lib/formatUtils';
import { Platform, PLATFORM_LABEL, HppHistoryEntry, rowsToHppHistory, parseAmount } from '../lib/marketplaceFinance';

// Riwayat perubahan HPP hanya dikelola di halaman HPP (perintah Jia).
// Panel Keuangan Marketplace di halaman Transaksi hanya membaca koleksi ini
// untuk trigger tanggal+jam, tidak bisa menambah/mengubah dari sana.
type Entry = HppHistoryEntry & { id: string };
type PlatformChoice = Platform | 'semua';

const PLATFORM_CHOICES: { value: PlatformChoice; label: string }[] = [
  { value: 'semua', label: 'Semua Platform' },
  { value: 'shopee', label: PLATFORM_LABEL.shopee },
  { value: 'tiktok', label: PLATFORM_LABEL.tiktok },
  { value: 'lazada', label: PLATFORM_LABEL.lazada },
];
const platformLabel = (p: PlatformChoice) => PLATFORM_CHOICES.find(c => c.value === p)?.label ?? p;
const entryId = (h: HppHistoryEntry) =>
  `${h.platform}-${h.sku}-${h.berlakuSejak || 'awal'}`.replace(/[^a-zA-Z0-9-]/g, '_');

async function readRows(file: File): Promise<Record<string, any>[]> {
  const buf = await file.arrayBuffer();
  const sheetRows = (data: ArrayBuffer) => {
    const wb = XLSX.read(data, { type: 'array' });
    const rows: Record<string, any>[] = [];
    for (const name of wb.SheetNames) {
      rows.push(...XLSX.utils.sheet_to_json<Record<string, any>>(wb.Sheets[name], { defval: '' }));
    }
    return rows;
  };
  if (/\.zip$/i.test(file.name)) {
    const zip = await JSZip.loadAsync(buf);
    const rows: Record<string, any>[] = [];
    for (const name of Object.keys(zip.files)) {
      if (!/\.(xlsx|xls|csv)$/i.test(name)) continue;
      rows.push(...sheetRows(await zip.files[name].async('arraybuffer')));
    }
    return rows;
  }
  return sheetRows(buf);
}

export default function HppHistoryManager({ user }: { user: any }) {
  const [entries, setEntries] = React.useState<Entry[]>([]);
  const [loading, setLoading] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [manual, setManual] = React.useState<{ platform: PlatformChoice; sku: string; hpp: string; berlakuSejak: string }>(
    { platform: 'semua', sku: '', hpp: '', berlakuSejak: '' });
  const [filePlatform, setFilePlatform] = React.useState<PlatformChoice>('semua');

  const load = React.useCallback(async () => {
    if (!user) { setEntries([]); return; }
    setLoading(true);
    try {
      const snap = await getDocs(collection(db, `users/${user.uid}/hpp_history`));
      const list = snap.docs.map(d => ({ ...(d.data() as HppHistoryEntry), id: d.id }));
      list.sort((a, b) => (b.berlakuSejak || '').localeCompare(a.berlakuSejak || ''));
      setEntries(list);
    } catch { /* riwayat kosong tidak masalah */ }
    finally { setLoading(false); }
  }, [user]);

  React.useEffect(() => { load(); }, [load]);

  const tambahManual = async () => {
    if (!user) return;
    const hpp = parseAmount(manual.hpp);
    if (!manual.sku.trim() || !hpp) { toast.error('Isi SKU dan HPP baru.'); return; }
    const entry: HppHistoryEntry = {
      sku: manual.sku.trim(), platform: manual.platform, hpp,
      berlakuSejak: manual.berlakuSejak, sumber: 'manual',
    };
    setSaving(true);
    try {
      await setDoc(doc(db, `users/${user.uid}/hpp_history/${entryId(entry)}`), sanitizeData(entry));
      toast.success('Riwayat perubahan HPP tersimpan');
      setManual({ ...manual, sku: '', hpp: '', berlakuSejak: '' });
      await load();
    } catch { toast.error('Gagal menyimpan riwayat, coba lagi.'); }
    finally { setSaving(false); }
  };

  const onFile = async (file?: File) => {
    if (!file || !user) return;
    try {
      const rows = await readRows(file);
      const list = rowsToHppHistory(rows, filePlatform);
      if (!list.length) { toast.error('Tidak ada baris riwayat terbaca. Kolom wajib: SKU, HPP.'); return; }
      setSaving(true);
      const batch = writeBatch(db);
      for (const h of list) batch.set(doc(db, `users/${user.uid}/hpp_history/${entryId(h)}`), sanitizeData(h));
      await batch.commit();
      toast.success(`${list.length} riwayat perubahan HPP tersimpan`);
      await load();
    } catch { toast.error('File tidak terbaca. Pastikan Excel/CSV/ZIP.'); }
    finally { setSaving(false); }
  };

  const hapus = async (entry: Entry) => {
    if (!user) return;
    try {
      await deleteDoc(doc(db, `users/${user.uid}/hpp_history/${entry.id}`));
      toast.success('Riwayat dihapus');
      await load();
    } catch { toast.error('Gagal menghapus riwayat, coba lagi.'); }
  };

  const rp = (n: number) => `Rp${formatCurrency(Math.round(n), true)}`;
  const selectClass = 'flex h-10 w-full rounded-xl border border-input bg-background px-3 py-2 text-sm';

  return (
    <Card className="border-none shadow-sm rounded-2xl bg-white">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-lg font-black text-[#1A1A2E]">
          <History className="w-5 h-5 text-emerald-600" /> Riwayat Perubahan HPP
        </CardTitle>
        <CardDescription>
          Perubahan HPP hanya diatur di halaman HPP ini. Keuangan Marketplace memakai HPP dari halaman ini,
          dan riwayat di bawah dipakai untuk pesanan sebelum/sesudah tanggal+jam perubahan berlaku.
          Kosongkan bila HPP tidak pernah berubah di tengah bulan.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-2 md:grid-cols-5 gap-2 items-end">
          <div><Label>Platform</Label>
            <select className={selectClass} value={manual.platform}
              onChange={e => setManual({ ...manual, platform: e.target.value as PlatformChoice })}>
              {PLATFORM_CHOICES.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
            </select></div>
          <div><Label>SKU</Label>
            <Input placeholder="cth. AP1" value={manual.sku}
              onChange={e => setManual({ ...manual, sku: e.target.value })} className="rounded-xl" /></div>
          <div><Label>HPP Baru (Rp)</Label>
            <Input placeholder="cth. 850" inputMode="numeric" value={manual.hpp}
              onChange={e => setManual({ ...manual, hpp: e.target.value })} className="rounded-xl" /></div>
          <div><Label>Berlaku Sejak (tanggal + jam)</Label>
            <Input type="datetime-local" value={manual.berlakuSejak}
              onChange={e => setManual({ ...manual, berlakuSejak: e.target.value })} className="rounded-xl" /></div>
          <Button type="button" variant="outline" className="rounded-xl font-bold" disabled={saving} onClick={tambahManual}>
            <Plus className="w-4 h-4" /> Tambah
          </Button>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-3 gap-2 items-end">
          <div><Label>Platform untuk file (bila tidak ada kolom Platform)</Label>
            <select className={selectClass} value={filePlatform}
              onChange={e => setFilePlatform(e.target.value as PlatformChoice)}>
              {PLATFORM_CHOICES.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
            </select></div>
          <div className="md:col-span-2"><Label>atau upload file riwayat HPP (kolom SKU, HPP, Tanggal Berlaku, Platform)</Label>
            <Input type="file" accept=".xlsx,.xls,.csv,.zip" className="rounded-xl" disabled={saving}
              onChange={e => onFile(e.target.files?.[0])} /></div>
        </div>

        <div className="space-y-1">
          <p className="text-sm font-bold">Riwayat tersimpan ({entries.length})</p>
          {loading && <p className="text-xs text-gray-500">Memuat…</p>}
          {!loading && entries.length === 0 && (
            <p className="text-xs text-gray-500">Belum ada riwayat. Hitungan marketplace memakai HPP saat ini dari halaman ini.</p>
          )}
          {entries.map(h => (
            <div key={h.id} className="flex items-center justify-between gap-2 rounded-xl bg-gray-50 px-3 py-2">
              <p className="text-xs text-gray-600">
                <span className="font-bold">{h.sku}</span> · {platformLabel(h.platform)} · {rp(h.hpp)} ·
                berlaku {h.berlakuSejak ? h.berlakuSejak.replace('T', ' ') : 'sejak awal'} ({h.sumber})
              </p>
              <Button type="button" variant="ghost" size="icon" className="shrink-0 text-red-500" onClick={() => hapus(h)} aria-label="Hapus riwayat">
                <Trash2 className="w-4 h-4" />
              </Button>
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}
