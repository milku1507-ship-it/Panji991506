import React from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import {
  Download,
  Upload,
  Calculator,
  Layers,
  Package,
  History,
  Wallet,
  Store,
  ShoppingBag,
  CheckCircle2,
  AlertTriangle,
  FileJson,
  RefreshCw,
  Share2,
  Copy,
  Check,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  db,
  collection,
  doc,
  getDoc,
  getDocs,
  writeBatch,
  sanitizeData,
  User,
} from '../lib/firebase';
import {
  Product,
  Ingredient,
  Transaction,
  Dompet,
  StoreSettings,
  KategoriSettings,
} from '../types';
import { useSettings, DEFAULT_KATEGORI } from '../SettingsContext';
import { cn } from '@/lib/utils';

interface BackupManagerProps {
  user: User;
  products: Product[];
  setProducts: React.Dispatch<React.SetStateAction<Product[]>>;
  ingredients: Ingredient[];
  setIngredients: React.Dispatch<React.SetStateAction<Ingredient[]>>;
  transactions: Transaction[];
  setTransactions: React.Dispatch<React.SetStateAction<Transaction[]>>;
  dompets: Dompet[];
  setDompets: React.Dispatch<React.SetStateAction<Dompet[]>>;
  storeSettings: StoreSettings;
  updateStoreSettings: (newSettings: StoreSettings) => Promise<void>;
}

interface BackupSummary {
  products: number;
  variants: number;
  hppMaterials: number;
  ingredients: number;
  transactions: number;
  dompets: number;
  shopeeAudits: number;
}

interface BackupDataBundle {
  products: Product[];
  ingredients: Ingredient[];
  transactions: Transaction[];
  dompets: Dompet[];
  shopeeAudits: any[];
  storeSettings: StoreSettings;
  kategoriSettings: KategoriSettings;
  tokoSettings?: Record<string, any> | null;
}

interface BackupPayload {
  version: number;
  app: string;
  exportedAt: string;
  uid: string;
  userEmail?: string | null;
  summary: BackupSummary;
  data: BackupDataBundle;
}

/**
 * Recursively converts Firestore Timestamps and non-plain objects into JSON-safe values
 * so no field or date is ever dropped or corrupted during JSON.stringify.
 */
function serializeForJson(value: any): any {
  if (value === null || value === undefined) return value;
  if (typeof value !== 'object') return value;

  if (typeof value.toDate === 'function') {
    try {
      return value.toDate().toISOString();
    } catch {
      return String(value);
    }
  }
  if (
    typeof value.seconds === 'number' &&
    typeof value.nanoseconds === 'number' &&
    Object.keys(value).length <= 3
  ) {
    return new Date(value.seconds * 1000).toISOString();
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (Array.isArray(value)) {
    return value.map((item) => serializeForJson(item));
  }

  const out: Record<string, any> = {};
  for (const key of Object.keys(value)) {
    const v = value[key];
    if (v !== undefined) {
      out[key] = serializeForJson(v);
    }
  }
  return out;
}

function mergeById<T extends { id?: string }>(primary: T[], fallback: T[]): T[] {
  const map = new Map<string, T>();
  fallback.forEach((item, idx) => {
    const id = item?.id || `local_${idx}`;
    map.set(id, { ...item, id });
  });
  primary.forEach((item, idx) => {
    const id = item?.id || `cloud_${idx}`;
    map.set(id, { ...item, id });
  });
  return Array.from(map.values());
}

function computeSummary(bundle: BackupDataBundle): BackupSummary {
  const products = bundle.products || [];
  const variants = products.reduce(
    (sum, p) => sum + (Array.isArray(p.varian) ? p.varian.length : 0),
    0
  );
  const hppMaterials = products.reduce(
    (sum, p) =>
      sum +
      (Array.isArray(p.varian)
        ? p.varian.reduce(
            (vs, v) => vs + (Array.isArray(v.bahan) ? v.bahan.length : 0),
            0
          )
        : 0),
    0
  );

  return {
    products: products.length,
    variants,
    hppMaterials,
    ingredients: (bundle.ingredients || []).length,
    transactions: (bundle.transactions || []).length,
    dompets: (bundle.dompets || []).length,
    shopeeAudits: (bundle.shopeeAudits || []).length,
  };
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export default function BackupManager({
  user,
  products,
  setProducts,
  ingredients,
  setIngredients,
  transactions,
  setTransactions,
  dompets,
  setDompets,
  storeSettings,
  updateStoreSettings,
}: BackupManagerProps) {
  const { settings: kategoriSettings } = useSettings();
  const fileInputRef = React.useRef<HTMLInputElement>(null);

  const [cloudBundle, setCloudBundle] = React.useState<BackupDataBundle | null>(null);
  const [isLoadingCounts, setIsLoadingCounts] = React.useState(false);
  const [isDownloading, setIsDownloading] = React.useState(false);
  const [lastBackup, setLastBackup] = React.useState<{
    fileName: string;
    sizeBytes: number;
    jsonString: string;
    summary: BackupSummary;
  } | null>(null);
  const [copiedJson, setCopiedJson] = React.useState(false);

  // Restore states
  const [pendingRestore, setPendingRestore] = React.useState<{
    fileName: string;
    bundle: BackupDataBundle;
    summary: BackupSummary;
  } | null>(null);
  const [restoreMode, setRestoreMode] = React.useState<'merge' | 'replace'>('merge');
  const [isRestoring, setIsRestoring] = React.useState(false);

  const fetchCompleteBackupBundle = React.useCallback(async (): Promise<BackupDataBundle> => {
    const uid = user.uid;

    // Read cached Shopee audits as fallback/merge source
    let localAudits: any[] = [];
    try {
      const raw = localStorage.getItem('ceumilan_shopee_audits');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) localAudits = parsed;
      }
    } catch {
      // ignore localStorage errors
    }

    const [
      hppRes,
      stokRes,
      txRes,
      dompetRes,
      auditRes,
      storeRes,
      kategoriRes,
      tokoRes,
    ] = await Promise.allSettled([
      getDocs(collection(db, `users/${uid}/hpp`)),
      getDocs(collection(db, `users/${uid}/stok`)),
      getDocs(collection(db, `users/${uid}/transaksi`)),
      getDocs(collection(db, `users/${uid}/dompet`)),
      getDocs(collection(db, `users/${uid}/shopee_audits`)),
      getDoc(doc(db, `users/${uid}/profil_toko/settings`)),
      getDoc(doc(db, `users/${uid}/settings/kategori`)),
      getDoc(doc(db, `users/${uid}/settings/toko`)),
    ]);

    const cloudProducts =
      hppRes.status === 'fulfilled'
        ? hppRes.value.docs.map((d) => ({ ...d.data(), id: d.id } as Product))
        : [];
    const cloudIngredients =
      stokRes.status === 'fulfilled'
        ? stokRes.value.docs.map((d) => ({ ...d.data(), id: d.id } as Ingredient))
        : [];
    const cloudTransactions =
      txRes.status === 'fulfilled'
        ? txRes.value.docs.map((d) => ({ ...d.data(), id: d.id } as Transaction))
        : [];
    const cloudDompets =
      dompetRes.status === 'fulfilled'
        ? dompetRes.value.docs.map((d) => ({ ...d.data(), id: d.id } as Dompet))
        : [];
    const cloudAudits =
      auditRes.status === 'fulfilled'
        ? auditRes.value.docs.map((d) => ({ ...d.data(), id: d.id }))
        : [];

    const mergedProducts = serializeForJson(mergeById(cloudProducts, products));
    const mergedIngredients = serializeForJson(mergeById(cloudIngredients, ingredients));
    const mergedTransactions = serializeForJson(mergeById(cloudTransactions, transactions));
    const mergedDompets = serializeForJson(mergeById(cloudDompets, dompets));
    const mergedAudits = serializeForJson(mergeById(cloudAudits, localAudits));

    const resolvedStoreSettings: StoreSettings = serializeForJson(
      storeRes.status === 'fulfilled' && storeRes.value.exists()
        ? (storeRes.value.data() as StoreSettings)
        : storeSettings
    );

    const resolvedKategoriSettings: KategoriSettings = serializeForJson(
      kategoriRes.status === 'fulfilled' && kategoriRes.value.exists()
        ? (kategoriRes.value.data() as KategoriSettings)
        : kategoriSettings || DEFAULT_KATEGORI
    );

    const resolvedTokoSettings =
      tokoRes.status === 'fulfilled' && tokoRes.value.exists()
        ? serializeForJson(tokoRes.value.data())
        : null;

    return {
      products: mergedProducts,
      ingredients: mergedIngredients,
      transactions: mergedTransactions,
      dompets: mergedDompets,
      shopeeAudits: mergedAudits,
      storeSettings: resolvedStoreSettings,
      kategoriSettings: resolvedKategoriSettings,
      tokoSettings: resolvedTokoSettings,
    };
  }, [user.uid, products, ingredients, transactions, dompets, storeSettings, kategoriSettings]);

  const refreshPreviewCounts = React.useCallback(async () => {
    setIsLoadingCounts(true);
    try {
      const bundle = await fetchCompleteBackupBundle();
      setCloudBundle(bundle);
    } catch (err) {
      console.warn('Refresh backup preview warning:', err);
    } finally {
      setIsLoadingCounts(false);
    }
  }, [fetchCompleteBackupBundle]);

  React.useEffect(() => {
    refreshPreviewCounts();
  }, [refreshPreviewCounts]);

  const liveFallbackBundle: BackupDataBundle = React.useMemo(() => {
    let localAudits: any[] = [];
    try {
      const raw = localStorage.getItem('ceumilan_shopee_audits');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) localAudits = parsed;
      }
    } catch {
      // ignore
    }
    return {
      products,
      ingredients,
      transactions,
      dompets,
      shopeeAudits: localAudits,
      storeSettings,
      kategoriSettings: kategoriSettings || DEFAULT_KATEGORI,
    };
  }, [products, ingredients, transactions, dompets, storeSettings, kategoriSettings]);

  const activeBundle = cloudBundle || liveFallbackBundle;
  const summary = React.useMemo(() => computeSummary(activeBundle), [activeBundle]);

  const handleDownloadBackup = async () => {
    setIsDownloading(true);
    try {
      // Always fetch fresh from Firestore right at download time so nothing is ever missed
      const fullBundle = await fetchCompleteBackupBundle();
      setCloudBundle(fullBundle);

      const finalSummary = computeSummary(fullBundle);
      const now = new Date();
      const dateStr = now.toISOString().slice(0, 10);
      const timeStr = now.toTimeString().slice(0, 5).replace(':', '');
      const storeSlug = (fullBundle.storeSettings?.name || 'ceumilan')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '');

      const payload: BackupPayload = {
        version: 2,
        app: 'CeuMilan',
        exportedAt: now.toISOString(),
        uid: user.uid,
        userEmail: user.email,
        summary: finalSummary,
        data: fullBundle,
      };

      const jsonString = JSON.stringify(payload, null, 2);
      const blob = new Blob([jsonString], { type: 'application/json;charset=utf-8' });
      const fileName = `backup-${storeSlug || 'ceumilan'}-${dateStr}-${timeStr}.json`;

      // Use Blob URL (never data: URI which truncates large files) and delay revokeObjectURL
      // so mobile Chrome / Android WebView finishes streaming the entire file.
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = fileName;
      anchor.rel = 'noopener';
      anchor.style.display = 'none';
      document.body.appendChild(anchor);
      anchor.click();

      setTimeout(() => {
        if (anchor.parentNode) anchor.parentNode.removeChild(anchor);
      }, 1000);
      setTimeout(() => {
        URL.revokeObjectURL(url);
      }, 60_000);

      setLastBackup({
        fileName,
        sizeBytes: blob.size,
        jsonString,
        summary: finalSummary,
      });

      toast.success(
        `Backup lengkap diunduh (${formatBytes(blob.size)}): ${finalSummary.products} produk, ${finalSummary.ingredients} stok, ${finalSummary.transactions} transaksi`
      );
    } catch (err) {
      console.error('Download backup error:', err);
      toast.error('Gagal mengunduh file backup. Coba lagi.');
    } finally {
      setIsDownloading(false);
    }
  };

  const handleShareBackup = async () => {
    if (!lastBackup) return;
    try {
      const file = new File([lastBackup.jsonString], lastBackup.fileName, {
        type: 'application/json',
      });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({
          title: 'Backup Data CeuMilan',
          text: `Backup lengkap (${lastBackup.summary.products} produk, ${lastBackup.summary.transactions} transaksi)`,
          files: [file],
        });
        toast.success('File backup berhasil dibagikan/disimpan!');
      } else {
        toast.info('Perangkat ini tidak mendukung Share file langsung. Gunakan tombol Unduh.');
      }
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        console.error('Share backup error:', err);
        toast.error('Gagal membagikan file backup.');
      }
    }
  };

  const handleCopyJson = async () => {
    if (!lastBackup) return;
    try {
      await navigator.clipboard.writeText(lastBackup.jsonString);
      setCopiedJson(true);
      toast.success('Seluruh JSON backup disalin ke clipboard!');
      setTimeout(() => setCopiedJson(false), 2500);
    } catch {
      toast.error('Gagal menyalin JSON ke clipboard.');
    }
  };

  const parseBackupFile = (rawText: string): BackupDataBundle => {
    const parsed = JSON.parse(rawText);
    if (!parsed || typeof parsed !== 'object') {
      throw new Error('Struktur JSON tidak valid.');
    }

    // Support both v2 ({ data: { ... } }) and legacy flat formats
    const root = parsed.data && typeof parsed.data === 'object' ? parsed.data : parsed;

    const parsedProducts: Product[] = Array.isArray(root.products)
      ? root.products
      : Array.isArray(root.hpp)
      ? root.hpp
      : [];
    const parsedIngredients: Ingredient[] = Array.isArray(root.ingredients)
      ? root.ingredients
      : Array.isArray(root.stok)
      ? root.stok
      : [];
    const parsedTransactions: Transaction[] = Array.isArray(root.transactions)
      ? root.transactions
      : Array.isArray(root.transaksi)
      ? root.transaksi
      : [];
    const parsedDompets: Dompet[] = Array.isArray(root.dompets)
      ? root.dompets
      : Array.isArray(root.dompet)
      ? root.dompet
      : [];
    const parsedAudits: any[] = Array.isArray(root.shopeeAudits)
      ? root.shopeeAudits
      : Array.isArray(root.shopee_audits)
      ? root.shopee_audits
      : [];

    const parsedStoreSettings: StoreSettings =
      root.storeSettings || root.profil_toko || storeSettings;
    const parsedKategoriSettings: KategoriSettings =
      root.kategoriSettings || root.kategori || kategoriSettings || DEFAULT_KATEGORI;

    const totalItems =
      parsedProducts.length +
      parsedIngredients.length +
      parsedTransactions.length +
      parsedDompets.length +
      parsedAudits.length;

    if (
      totalItems === 0 &&
      !root.storeSettings &&
      !root.profil_toko &&
      !root.kategoriSettings &&
      !root.kategori
    ) {
      throw new Error('File backup tidak berisi data aplikasi CeuMilan yang dikenali.');
    }

    return {
      products: parsedProducts,
      ingredients: parsedIngredients,
      transactions: parsedTransactions,
      dompets: parsedDompets,
      shopeeAudits: parsedAudits,
      storeSettings: parsedStoreSettings,
      kategoriSettings: parsedKategoriSettings,
      tokoSettings: root.tokoSettings || null,
    };
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const bundle = parseBackupFile(text);
      const parsedSummary = computeSummary(bundle);
      setPendingRestore({
        fileName: file.name,
        bundle,
        summary: parsedSummary,
      });
      toast.success('File backup terbaca. Periksa rincian lalu konfirmasi pemulihan.');
    } catch (err: any) {
      console.error('Parse backup file error:', err);
      toast.error(err?.message || 'File backup tidak valid atau rusak.');
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleConfirmRestore = async () => {
    if (!pendingRestore) return;
    setIsRestoring(true);
    const uid = user.uid;
    const { bundle } = pendingRestore;

    try {
      const ops: Array<{ type: 'set' | 'delete'; ref: ReturnType<typeof doc>; data?: any }> = [];

      if (restoreMode === 'replace') {
        const [hppSnap, stokSnap, txSnap, dompetSnap, auditSnap] = await Promise.all([
          getDocs(collection(db, `users/${uid}/hpp`)),
          getDocs(collection(db, `users/${uid}/stok`)),
          getDocs(collection(db, `users/${uid}/transaksi`)),
          getDocs(collection(db, `users/${uid}/dompet`)),
          getDocs(collection(db, `users/${uid}/shopee_audits`)),
        ]);
        hppSnap.docs.forEach((d) => ops.push({ type: 'delete', ref: d.ref }));
        stokSnap.docs.forEach((d) => ops.push({ type: 'delete', ref: d.ref }));
        txSnap.docs.forEach((d) => ops.push({ type: 'delete', ref: d.ref }));
        dompetSnap.docs.forEach((d) => ops.push({ type: 'delete', ref: d.ref }));
        auditSnap.docs.forEach((d) => ops.push({ type: 'delete', ref: d.ref }));
      }

      bundle.products.forEach((p, idx) => {
        const id = p.id || `prod_${Date.now()}_${idx}`;
        ops.push({
          type: 'set',
          ref: doc(db, `users/${uid}/hpp/${id}`),
          data: sanitizeData({ ...p, id }),
        });
      });

      bundle.ingredients.forEach((ing, idx) => {
        const id = ing.id || `ing_${Date.now()}_${idx}`;
        ops.push({
          type: 'set',
          ref: doc(db, `users/${uid}/stok/${id}`),
          data: sanitizeData({ ...ing, id }),
        });
      });

      bundle.transactions.forEach((tx, idx) => {
        const id = tx.id || `tx_${Date.now()}_${idx}`;
        ops.push({
          type: 'set',
          ref: doc(db, `users/${uid}/transaksi/${id}`),
          data: sanitizeData({ ...tx, id }),
        });
      });

      bundle.dompets.forEach((d, idx) => {
        const id = d.id || `dompet_${Date.now()}_${idx}`;
        ops.push({
          type: 'set',
          ref: doc(db, `users/${uid}/dompet/${id}`),
          data: sanitizeData({ ...d, id }),
        });
      });

      bundle.shopeeAudits.forEach((a, idx) => {
        const id = a.id || `audit_${Date.now()}_${idx}`;
        ops.push({
          type: 'set',
          ref: doc(db, `users/${uid}/shopee_audits/${id}`),
          data: sanitizeData({ ...a, id }),
        });
      });

      if (bundle.storeSettings) {
        ops.push({
          type: 'set',
          ref: doc(db, `users/${uid}/profil_toko/settings`),
          data: sanitizeData({ ...bundle.storeSettings, onboardingCompleted: true }),
        });
      }

      if (bundle.kategoriSettings) {
        ops.push({
          type: 'set',
          ref: doc(db, `users/${uid}/settings/kategori`),
          data: sanitizeData(bundle.kategoriSettings),
        });
      }

      if (bundle.tokoSettings) {
        ops.push({
          type: 'set',
          ref: doc(db, `users/${uid}/settings/toko`),
          data: sanitizeData(bundle.tokoSettings),
        });
      }

      // Commit in chunks of 400 to respect Firestore's 500-write batch limit
      for (let i = 0; i < ops.length; i += 400) {
        const chunk = ops.slice(i, i + 400);
        const batch = writeBatch(db);
        chunk.forEach((op) => {
          if (op.type === 'delete') {
            batch.delete(op.ref);
          } else {
            batch.set(op.ref, op.data);
          }
        });
        await batch.commit();
      }

      // Update local state and caches immediately
      if (restoreMode === 'replace') {
        setProducts(bundle.products);
        setIngredients(bundle.ingredients);
        setTransactions(bundle.transactions);
        setDompets(bundle.dompets);
        if (bundle.shopeeAudits.length > 0) {
          localStorage.setItem('ceumilan_shopee_audits', JSON.stringify(bundle.shopeeAudits));
        } else {
          localStorage.removeItem('ceumilan_shopee_audits');
        }
      } else {
        setProducts((prev) => mergeById(bundle.products, prev));
        setIngredients((prev) => mergeById(bundle.ingredients, prev));
        setTransactions((prev) => mergeById(bundle.transactions, prev));
        setDompets((prev) => mergeById(bundle.dompets, prev));
        if (bundle.shopeeAudits.length > 0) {
          try {
            const existing = JSON.parse(localStorage.getItem('ceumilan_shopee_audits') || '[]');
            const mergedAudits = mergeById(bundle.shopeeAudits, Array.isArray(existing) ? existing : []);
            localStorage.setItem('ceumilan_shopee_audits', JSON.stringify(mergedAudits));
          } catch {
            localStorage.setItem('ceumilan_shopee_audits', JSON.stringify(bundle.shopeeAudits));
          }
        }
      }

      if (bundle.storeSettings) {
        await updateStoreSettings({ ...bundle.storeSettings, onboardingCompleted: true });
      }

      setPendingRestore(null);
      await refreshPreviewCounts();
      toast.success('Semua data backup berhasil dipulihkan ke akun kamu! ✓');
    } catch (err) {
      console.error('Restore backup error:', err);
      toast.error('Gagal memulihkan backup. Periksa koneksi lalu coba lagi.');
    } finally {
      setIsRestoring(false);
    }
  };

  const canShareFiles =
    typeof navigator !== 'undefined' && typeof navigator.canShare === 'function';

  return (
    <div className="space-y-6 pb-24">
      {/* Section 1: Download Backup */}
      <Card className="border-none shadow-sm rounded-[2rem] bg-white overflow-hidden">
        <CardContent className="p-6 space-y-5">
          <div className="flex items-start gap-4">
            <div className="w-12 h-12 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
              <Download className="w-6 h-6" />
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-xl font-black text-[#1A1A2E] leading-tight">
                  1. Unduh Backup ke Perangkat
                </h2>
                <button
                  type="button"
                  onClick={refreshPreviewCounts}
                  disabled={isLoadingCounts}
                  title="Muat ulang jumlah data dari cloud"
                  className="p-2 rounded-xl text-gray-400 hover:text-gray-600 hover:bg-gray-50 transition-colors shrink-0"
                >
                  <RefreshCw className={cn('w-4 h-4', isLoadingCounts && 'animate-spin')} />
                </button>
              </div>
              <p className="text-sm text-gray-500 font-medium mt-0.5">
                Simpan berkas .json lengkap ke HP/Laptop
              </p>
            </div>
          </div>

          <div className="bg-gray-50/80 border border-gray-100 rounded-2xl p-4 space-y-3">
            <p className="text-xs font-black text-[#1A1A2E]">
              Rincian Data yang Akan Terbackup:
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs font-semibold text-gray-600">
              <div className="flex items-center gap-2.5">
                <Calculator className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>
                  {summary.products} Produk ({summary.variants} Varian)
                </span>
              </div>
              <div className="flex items-center gap-2.5">
                <Layers className="w-4 h-4 text-blue-600 shrink-0" />
                <span>{summary.hppMaterials} Rincian Bahan HPP</span>
              </div>
              <div className="flex items-center gap-2.5">
                <Package className="w-4 h-4 text-amber-600 shrink-0" />
                <span>{summary.ingredients} Item Stok Bahan/Kemasan</span>
              </div>
              <div className="flex items-center gap-2.5">
                <History className="w-4 h-4 text-purple-600 shrink-0" />
                <span>{summary.transactions} Riwayat Transaksi</span>
              </div>
              <div className="flex items-center gap-2.5">
                <Wallet className="w-4 h-4 text-teal-600 shrink-0" />
                <span>{summary.dompets} Akun Dompet/Rekening</span>
              </div>
              <div className="flex items-center gap-2.5">
                <ShoppingBag className="w-4 h-4 text-orange-600 shrink-0" />
                <span>{summary.shopeeAudits} Rekaman Audit Shopee</span>
              </div>
              <div className="flex items-center gap-2.5 sm:col-span-2">
                <Store className="w-4 h-4 text-indigo-600 shrink-0" />
                <span>Pengaturan Toko, Logo/Banner &amp; Kategori</span>
              </div>
            </div>
          </div>

          <p className="text-xs text-gray-500 leading-relaxed">
            Berkas JSON ini aman disimpan offline. Semua data diambil langsung secara penuh dari
            cloud tanpa filter tanggal — termasuk struktur varian, foto produk, harga jual,
            margin, biaya platform Shopee, rekaman audit Shopee, dompet tabungan, hingga potongan
            stok otomatis.
          </p>

          <Button
            onClick={handleDownloadBackup}
            disabled={isDownloading}
            className="w-full h-12 rounded-2xl bg-[#00994D] hover:bg-[#008040] text-white font-bold shadow-lg shadow-emerald-600/20 flex items-center justify-center gap-2"
          >
            <Download className="w-5 h-5" />
            <span>
              {isDownloading ? 'Mengambil Semua Data...' : 'Unduh File Backup (.json)'}
            </span>
          </Button>

          {lastBackup && (
            <div className="p-4 rounded-2xl bg-emerald-50/70 border border-emerald-100 space-y-3">
              <div className="flex items-start gap-2.5">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                <div className="text-xs text-emerald-900 space-y-0.5 min-w-0">
                  <p className="font-bold truncate">{lastBackup.fileName}</p>
                  <p className="text-emerald-700">
                    Ukuran {formatBytes(lastBackup.sizeBytes)} • {lastBackup.summary.products} Produk,{' '}
                    {lastBackup.summary.hppMaterials} Bahan HPP, {lastBackup.summary.ingredients}{' '}
                    Stok, {lastBackup.summary.transactions} Transaksi, {lastBackup.summary.dompets}{' '}
                    Dompet, {lastBackup.summary.shopeeAudits} Audit Shopee
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                {canShareFiles && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleShareBackup}
                    className="rounded-xl bg-white border-emerald-200 text-emerald-800 hover:bg-emerald-50 text-xs font-bold gap-1.5"
                  >
                    <Share2 className="w-3.5 h-3.5" />
                    Bagikan / Simpan ke Files
                  </Button>
                )}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleCopyJson}
                  className="rounded-xl bg-white border-emerald-200 text-emerald-800 hover:bg-emerald-50 text-xs font-bold gap-1.5"
                >
                  {copiedJson ? (
                    <Check className="w-3.5 h-3.5" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  {copiedJson ? 'Tersalin!' : 'Salin Data JSON'}
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Section 2: Upload & Restore Backup */}
      <Card className="border-none shadow-sm rounded-[2rem] bg-white overflow-hidden">
        <CardContent className="p-6 space-y-5">
          <div className="flex items-start gap-4">
            <div className="w-12 h-12 rounded-2xl bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
              <Upload className="w-6 h-6" />
            </div>
            <div>
              <h2 className="text-xl font-black text-[#1A1A2E] leading-tight">
                2. Unggah Backup ke Akun
              </h2>
              <p className="text-sm text-gray-500 font-medium mt-0.5">
                Pulihkan data dari file .json yang tersimpan
              </p>
            </div>
          </div>

          <div className="space-y-2">
            <p className="text-xs font-bold text-[#1A1A2E]">
              Pilih Berkas Backup (.json) dari Perangkat:
            </p>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={handleFileChange}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={isRestoring}
              className="w-full border-2 border-dashed border-blue-200 hover:border-blue-400 hover:bg-blue-50/40 rounded-2xl p-6 text-center transition-colors flex flex-col items-center justify-center gap-2"
            >
              <div className="w-10 h-10 rounded-full bg-blue-50 text-blue-600 flex items-center justify-center">
                <FileJson className="w-5 h-5" />
              </div>
              <span className="text-sm font-bold text-blue-700">
                Tap untuk memilih file backup (.json)
              </span>
              <span className="text-[11px] text-gray-400">
                Mendukung berkas backup lengkap maupun versi sebelumnya
              </span>
            </button>
          </div>

          {pendingRestore && (
            <div className="p-4 rounded-2xl bg-blue-50/60 border border-blue-100 space-y-4">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="text-xs font-black text-blue-900">
                    Siap Dipulihkan: {pendingRestore.fileName}
                  </p>
                  <p className="text-[11px] text-blue-700 mt-0.5">
                    {pendingRestore.summary.products} Produk ({pendingRestore.summary.variants}{' '}
                    Varian) • {pendingRestore.summary.hppMaterials} Bahan HPP •{' '}
                    {pendingRestore.summary.ingredients} Stok •{' '}
                    {pendingRestore.summary.transactions} Transaksi •{' '}
                    {pendingRestore.summary.dompets} Dompet •{' '}
                    {pendingRestore.summary.shopeeAudits} Audit Shopee
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setRestoreMode('merge')}
                  className={cn(
                    'p-3 rounded-xl border text-left transition-all',
                    restoreMode === 'merge'
                      ? 'bg-white border-blue-500 shadow-sm'
                      : 'bg-white/50 border-gray-200 text-gray-600'
                  )}
                >
                  <p className="text-xs font-black text-[#1A1A2E]">Gabungkan &amp; Perbarui</p>
                  <p className="text-[10px] text-gray-500 mt-0.5">
                    Menambahkan dan memperbarui data tanpa menghapus data lain yang sudah ada.
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => setRestoreMode('replace')}
                  className={cn(
                    'p-3 rounded-xl border text-left transition-all',
                    restoreMode === 'replace'
                      ? 'bg-white border-red-500 shadow-sm'
                      : 'bg-white/50 border-gray-200 text-gray-600'
                  )}
                >
                  <p className="text-xs font-black text-red-600 flex items-center gap-1">
                    <AlertTriangle className="w-3.5 h-3.5" />
                    Ganti Semua Data
                  </p>
                  <p className="text-[10px] text-gray-500 mt-0.5">
                    Mengosongkan data cloud saat ini lalu menggantinya persis sesuai file backup.
                  </p>
                </button>
              </div>

              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setPendingRestore(null)}
                  disabled={isRestoring}
                  className="rounded-xl font-bold"
                >
                  Batal
                </Button>
                <Button
                  type="button"
                  onClick={handleConfirmRestore}
                  disabled={isRestoring}
                  className="flex-1 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold"
                >
                  {isRestoring ? 'Memulihkan Data...' : 'Pulihkan Data Sekarang'}
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
