import React from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { db, collection, onSnapshot } from '../lib/firebase';
import { formatCurrency } from '../lib/formatUtils';
import { PLATFORM_LABEL, Platform } from '../lib/marketplaceFinance';

// Ringkasan Keuangan Marketplace di Laporan: membaca hasil per bulan yang
// disimpan dari halaman Transaksi (users/<uid>/keuangan_marketplace).
export default function KeuanganMarketplaceReportWidget({ user }: { user: any }) {
  const [items, setItems] = React.useState<any[]>([]);
  React.useEffect(() => {
    if (!user) return;
    const unsub = onSnapshot(collection(db, `users/${user.uid}/keuangan_marketplace`), (snap) => {
      setItems(snap.docs.map(d => ({ ...d.data(), id: d.id })).sort((a: any, b: any) => String(b.periode).localeCompare(String(a.periode))));
    }, () => setItems([]));
    return () => unsub();
  }, [user]);
  if (!items.length) return null;
  const rp = (n: number) => `Rp${formatCurrency(Math.round(n || 0), true)}`;
  return (
    <Card className="rounded-3xl">
      <CardHeader><CardTitle className="text-base">Keuangan Marketplace</CardTitle></CardHeader>
      <CardContent className="space-y-2">
        {items.map((it: any) => (
          <div key={it.id} className="flex flex-wrap justify-between gap-2 rounded-2xl bg-gray-50 p-3 text-sm">
            <span className="font-bold">{PLATFORM_LABEL[it.platform as Platform] || it.platform} · {it.periode}</span>
            <span>Omzet {rp(it.omzet)}</span><span>Dana dilepas {rp(it.danaDilepas)}</span>
            <span>HPP {rp(it.hppTotal)}</span><span className="font-black">Laba bersih {rp(it.labaBersih)}</span>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
