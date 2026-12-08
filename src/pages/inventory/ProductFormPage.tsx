import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useParams } from 'react-router-dom';
import { Link, useLeave, useNavigate } from '../../routes/nav';
import { useAuth } from '../../contexts/AuthContext';
import { usePermissions } from '../../hooks/usePermissions';
import { useBusinessContext } from '../../contexts/BusinessContext';
import { ProductService } from '../../services/product.service';
import { CategoryService } from '../../services/category.service';
import { StorageService, PRODUCT_IMAGE_ACCEPT, PRODUCT_IMAGE_MAX_BYTES } from '../../services/storage.service';
import { Button } from '../../components/ui/Button';
import { FormField } from '../../components/ui/FormField';
import { PageLoader } from '../../components/ui/PageLoader';
import { BarcodeScanner } from '../../components/BarcodeScanner';
import { VariantsEditor } from '../../components/VariantsEditor';
import { Card, Page, PageHeader, btn, cn, inputClass } from '../../components/kit';
import { ScanIcon } from '../../components/icons';
import { formatMoney } from '../../utils/format';
import { cartonPieces, perPiece, splitStock, toPieces } from '../../utils/packs';
import { quantityOf, unitLabel, unitNoun } from '../../utils/units';
import type { ProductCategory } from '../../types';
import { errorMessage } from '../../utils/errors';
import { useConfirm } from '../../components/ui/Confirm';
import { announceProductCreated } from '../../utils/product-events';

export default function ProductFormPage() {
  const askConfirm = useConfirm();
  const { productId } = useParams<{ productId: string }>();
  const isNew = !productId || productId === 'new';
  const navigate = useNavigate();
  const leave = useLeave();
  const { search } = useLocation();
  const query = new URLSearchParams(search);
  const { user, profile } = useAuth();
  const { hasPermission } = usePermissions();
  const storeId = profile?.currentStoreId;

  const [categories, setCategories] = useState<ProductCategory[]>([]);
  const [loading, setLoading] = useState(!isNew);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // "Add as a new product" from a product search passes what was typed
  const [name, setName] = useState(() => (isNew ? query.get('name') ?? '' : ''));
  const [sku, setSku] = useState('');
  // "Add product" from the register passes the unknown code it scanned
  const [barcode, setBarcode] = useState(() => query.get('barcode') ?? '');
  const [description, setDescription] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const { config } = useBusinessContext();
  // a new product starts on this business's first unit (Piece, Portion, Yard…)
  const [unit, setUnit] = useState(() => config.unitOptions[0] ?? 'Piece');
  const [costPrice, setCostPrice] = useState('0');
  const [sellingPrice, setSellingPrice] = useState('0');
  const [taxRate, setTaxRate] = useState('0');
  const [trackInventory, setTrackInventory] = useState(true);
  const [stockQty, setStockQty] = useState('0');
  const [reorderLevel, setReorderLevel] = useState('0');
  const [status, setStatus] = useState<'active' | 'inactive' | 'archived'>('active');
  const [imageUrl, setImageUrl] = useState('');
  const [uploadingImage, setUploadingImage] = useState(false);
  // a scanned or typed barcode is looked up (this business's products, then free product databases)
  const [lookup, setLookup] = useState<{ state: 'idle' | 'looking' | 'found' | 'none'; code?: string; source?: string }>({ state: 'idle' });
  const findBarcode = useCallback(async (raw: string) => {
    const code = raw.replace(/\s/g, '');
    if (!isNew || !storeId || code.length < 8) return;
    setLookup({ state: 'looking', code });
    const match = await ProductService.lookupBarcode(storeId, code);
    if (!match) { setLookup({ state: 'none', code }); return; }
    // fill only what's still empty; the person checks it before saving
    setName((n) => (n.trim() ? n : match.name));
    if (match.imageUrl) setImageUrl((u) => u || match.imageUrl!);
    setLookup({ state: 'found', code, source: match.source });
  }, [isNew, storeId]);
  // opened from the till with the code it scanned
  useEffect(() => { const code = query.get('barcode'); if (isNew && code) void findBarcode(code); }, [isNew, findBarcode]); // eslint-disable-line react-hooks/exhaustive-deps
  const [scanning, setScanning] = useState(false);
  // sold by the pack and the carton too: stock still counts in pieces. A pack
  // costs pieces × piece price and a carton packs × pack price, unless the
  // owner types a lower price of its own (a bulk discount).
  const [packOn, setPackOn] = useState(false);
  const [packName, setPackName] = useState('Pack');
  const [packSize, setPackSize] = useState('');
  const [packPrice, setPackPrice] = useState('');
  const [openingPacks, setOpeningPacks] = useState('0');
  const [cartonOn, setCartonOn] = useState(false);
  const [cartonName, setCartonName] = useState('Carton');
  const [cartonSize, setCartonSize] = useState('');
  const [cartonPrice, setCartonPrice] = useState('');
  const [openingCartons, setOpeningCartons] = useState('0');
  // optional fields stay behind a link until someone needs them
  const [packPriceOpen, setPackPriceOpen] = useState(false);
  const [cartonPriceOpen, setCartonPriceOpen] = useState(false);
  const [openingMoreOpen, setOpeningMoreOpen] = useState(false);
  const [descriptionOpen, setDescriptionOpen] = useState(false);
  const [taxOpen, setTaxOpen] = useState(false);
  // one wholesale price, per piece: what wholesalers pay for 1 piece
  const [wholesalePrice, setWholesalePrice] = useState('');
  const [wholesaleOpen, setWholesaleOpen] = useState(false);
  const imageInputRef = useRef<HTMLInputElement>(null);

  const [attributes, setAttributes] = useState<Record<string, string>>({});
  const [variantOptions, setVariantOptions] = useState<{ name: string; values: string[] }[] | null>(null);

  const canUpdate = hasPermission('product:update');
  const canDelete = hasPermission('product:delete');
  // cost is private to owners, managers and inventory officers; prices change
  // only with price:edit (the database enforces both)
  const canSeeCost = hasPermission('cost:view');
  const canEditPrice = hasPermission('price:edit');

  useEffect(() => {
    if (!storeId) return;
    CategoryService.getCategories(storeId).then(setCategories).catch(() => {});
  }, [storeId]);

  useEffect(() => {
    if (isNew || !productId) return;
    setLoading(true);
    ProductService.getProduct(productId)
      .then((product) => {
        setName(product.name);
        setSku(product.sku);
        setBarcode(product.barcode ?? '');
        setDescription(product.description ?? '');
        setCategoryId(product.categoryId ?? '');
        setUnit(product.unit);
        setCostPrice(String(product.costPrice));
        setSellingPrice(String(product.sellingPrice));
        setTaxRate(String(product.taxRate));
        setTrackInventory(product.trackInventory);
        setStockQty(String(product.stockQty));
        setReorderLevel(String(product.reorderLevel));
        setStatus(product.status);
        setImageUrl(product.imageUrl ?? '');
        setAttributes(product.attributes ?? {});
        setVariantOptions(product.variantOptions ?? []);
        setPackOn(Boolean(product.packSize));
        setPackName(product.packName ?? 'Pack');
        // an older "pieces per unit" note becomes the suggested pack size
        setPackSize(String(product.packSize ?? product.attributes?.pieces_per_unit ?? ''));
        setPackPrice(product.packPrice != null ? String(product.packPrice) : '');
        setCartonOn(Boolean(product.cartonSize));
        setCartonName(product.cartonName ?? 'Carton');
        setCartonSize(product.cartonSize ? String(product.cartonSize) : '');
        setCartonPrice(product.cartonPrice != null ? String(product.cartonPrice) : '');
        setWholesalePrice(product.wholesalePrice != null ? String(product.wholesalePrice) : '');
        setWholesaleOpen(product.wholesalePrice != null);
      })
      .catch((err) => setError(errorMessage(err, 'load this product')))
      .finally(() => setLoading(false));
  }, [isNew, productId]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!storeId || !user) return;

    setSaving(true);
    setError(null);
    const { pieces_per_unit: _oldNote, ...formAttributes } = attributes;
    const size = Number(packSize);
    const packs = Number(cartonSize);
    const withCarton = packOn && cartonOn;
    if (packOn && !(size > 1)) { setSaving(false); setError(`Enter how many ${unitNoun(unit, 2)} are in 1 ${packName.trim().toLowerCase() || 'pack'} (2 or more).`); return; }
    if (withCarton && !(packs > 1)) { setSaving(false); setError(`Enter how many ${unitNoun(packName.trim() || 'pack', 2)} are in 1 ${cartonName.trim().toLowerCase() || 'carton'} (2 or more).`); return; }
    const bulk = wholesalePrice.trim() === '' ? null : Number(wholesalePrice);
    const ownPrice = (v: string) => (v.trim() === '' ? null : Math.round(Number(v) * 100) / 100);
    // a pack or carton price left empty is worked out from the piece price
    const pack = packOn
      ? { packName: packName.trim() || 'Pack', packSize: size, packPrice: ownPrice(packPrice) }
      : { packSize: null, packName: null, packPrice: null };
    const carton = withCarton
      ? { cartonName: cartonName.trim() || 'Carton', cartonSize: packs, cartonPrice: ownPrice(cartonPrice) }
      : { cartonSize: null, cartonName: null, cartonPrice: null };
    const wholesale = { wholesalePrice: bulk };
    const opening = packOn ? toPieces(Number(openingPacks), Number(stockQty), { packSize: size, cartonSize: withCarton ? packs : undefined }, withCarton ? Number(openingCartons) : 0) : Number(stockQty) || 0;
    try {
      if (isNew) {
        const product = await ProductService.createProduct(storeId, user.id, {
          name,
          sku,
          barcode: barcode || undefined,
          description: description || undefined,
          categoryId: categoryId || undefined,
          unit,
          costPrice: Number(costPrice) || 0,
          sellingPrice: Number(sellingPrice) || 0,
          taxRate: Number(taxRate) || 0,
          trackInventory,
          stockQty: opening,
          reorderLevel: Number(reorderLevel) || 0,
          imageUrl: imageUrl || undefined,
          attributes: formAttributes,
          ...pack,
          ...carton,
          ...wholesale,
        });
        announceProductCreated(product);
        // opened from a product search: go straight back to it, with the new product picked
        if (query.get('pick') === '1') navigate(-1);
        else navigate(`/inventory/products/${product.id}`, { replace: true });
      } else if (productId) {
        await ProductService.updateProduct(productId, {
          name,
          sku,
          barcode: barcode || undefined,
          description: description || undefined,
          categoryId: categoryId || null,
          unit,
          ...(canEditPrice ? { sellingPrice: Number(sellingPrice) || 0, ...(canSeeCost ? { costPrice: Number(costPrice) || 0 } : {}) } : {}),
          taxRate: Number(taxRate) || 0,
          trackInventory,
          reorderLevel: Number(reorderLevel) || 0,
          status,
          imageUrl: imageUrl || undefined,
          attributes: formAttributes,
          ...(canEditPrice ? { ...pack, ...carton, ...wholesale } : {
            packSize: packOn ? size : null, packName: packOn ? pack.packName : null,
            cartonSize: withCarton ? packs : null, cartonName: withCarton ? carton.cartonName : null,
          }),
        });
        leave('/inventory/products');
      }
    } catch (err: any) {
      setError(errorMessage(err, 'save the product'));
    } finally {
      setSaving(false);
    }
  };

  const handleImageChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !storeId) return;

    if (file.size > PRODUCT_IMAGE_MAX_BYTES) {
      setError('This photo is too big. Use one under 5 MB.');
      return;
    }

    setUploadingImage(true);
    setError(null);
    try {
      const url = await StorageService.uploadProductImage(storeId, file);
      setImageUrl(url);
    } catch (err: any) {
      setError(errorMessage(err, 'upload the photo'));
    } finally {
      setUploadingImage(false);
      if (imageInputRef.current) imageInputRef.current.value = '';
    }
  };

  const handleDelete = async () => {
    if (!productId || isNew) return;
    if (!(await askConfirm({ title: 'Delete this product?', consequence: 'It comes off your product list and the sell screen. Past sales stay in your reports. This can\'t be undone. To hide it for now, set its status to Inactive instead.', confirmLabel: 'Delete product', danger: true }))) return;
    setError(null);
    try {
      await ProductService.deleteProduct(productId);
      leave('/inventory/products');
    } catch (err: any) {
      setError(errorMessage(err, 'delete the product'));
    }
  };

  if (loading) return <PageLoader />;

  const readOnly = !isNew && !canUpdate;
  const cost = Number(costPrice) || 0;
  const price = Number(sellingPrice) || 0;
  const profit = price - cost;
  const marginPct = price > 0 && cost > 0 ? Math.round((profit / price) * 100) : null;
  const label = 'mb-1.5 block text-[13px] font-medium text-ink-2';
  const linkBtn = 'text-[13px] font-semibold text-brand';
  const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);
  const hint = 'mt-1 block text-xs text-ink-3';
  const section = (id: string, title: string, sub?: string) => (
    <div className="card-head mb-4">
      <h2 className="m-0 text-[14px] font-medium text-ink" id={id}>{title}</h2>
      {sub && <p className="m-0 mt-0.5 text-[13px] text-ink-3">{sub}</p>}
    </div>
  );
  const priceLocked = readOnly || (!isNew && !canEditPrice);
  // the unit in words: "per piece", "how many pieces"
  const one = unitNoun(unit, 1);
  const many = unitNoun(unit, 2);
  const size = Number(packSize) || 0;
  const packWordOne = unitNoun(packName.trim() || 'pack', 1);
  const packWordMany = unitNoun(packName.trim() || 'pack', 2);
  const bulk = wholesalePrice.trim() === '' ? null : Number(wholesalePrice);
  const showBulk = wholesaleOpen || wholesalePrice.trim() !== '';
  const bulkHint = `What a wholesaler pays for 1 ${one}. Leave empty if you don't give one.`;
  // pack: pieces × piece price, unless it has its own (lower) price
  const packWorked = Math.round(size * price * 100) / 100;
  const packOwn = packPrice.trim() === '' ? null : Number(packPrice);
  const packEach = packOwn ?? packWorked;
  // carton: packs × pack price, unless it has its own (lower) price
  const packsIn = Number(cartonSize) || 0;
  const cartonOne = unitNoun(cartonName.trim() || 'carton', 1);
  const cartonMany = unitNoun(cartonName.trim() || 'carton', 2);
  const cartonWorked = Math.round(packsIn * packEach * 100) / 100;
  const cartonOwn = cartonPrice.trim() === '' ? null : Number(cartonPrice);
  const withCarton = packOn && cartonOn && size > 1;
  const piecesInCarton = cartonPieces({ packSize: size, cartonSize: packsIn });
  const shape = { unit, packName: packName.trim() || 'Pack', packSize: size, cartonName: cartonName.trim() || 'Carton', cartonSize: withCarton ? packsIn : undefined };
  const openingTotal = toPieces(Number(openingPacks), Number(stockQty), shape, withCarton ? Number(openingCartons) : 0);
  const money = (id: string, value: string, set: (v: string) => void, required?: boolean, suffix?: string, placeholder = '0') => (
    <div className="relative">
      <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-ink-3">₦</span>
      <input id={id} className={cn(inputClass, 'pl-7 tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none', suffix && 'pr-24')} type="number" inputMode="decimal" min={0} step="any" value={value} onChange={(e) => set(e.target.value)} required={required} placeholder={placeholder} disabled={priceLocked} />
      {suffix && <span className="pointer-events-none absolute right-3 top-1/2 max-w-[45%] -translate-y-1/2 truncate text-[13px] text-ink-3">{suffix}</span>}
    </div>
  );
  const countInput = (id: string, value: string, set: (v: string) => void, suffix: string, step = 'any', ownLabel = false) => (
    <div className="relative">
      <input id={id} aria-label={ownLabel ? suffix : undefined} className={cn(inputClass, 'pr-[52%] tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none')} type="number" inputMode="decimal" min={0} step={step} value={value} onChange={(e) => set(e.target.value)} placeholder="0" />
      <span className="pointer-events-none absolute right-3 top-1/2 max-w-[48%] -translate-y-1/2 truncate text-[13px] text-ink-3">{suffix}</span>
    </div>
  );

  return (
    <Page width="wide" className="product-form-page max-w-[1040px]">
      <PageHeader
        title={isNew ? 'Add product' : name || 'Edit product'}
        subtitle={isNew ? 'Name, price and stock are all you need to start selling it.' : 'Update this product’s details, pricing and stock.'}
        actions={!readOnly && <span className="hidden gap-2 lg:flex">
          <Button type="button" variant="outline" onClick={() => leave('/inventory/products')}>Cancel</Button>
          <Button type="submit" form="product-form" loading={saving}>{isNew ? 'Add product' : 'Save changes'}</Button>
        </span>}
      />

      {error && <div className="mb-4 rounded-lg bg-danger-soft px-4 py-3 text-sm text-danger" role="alert">{error}</div>}

      <form id="product-form" className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px] lg:gap-6" onSubmit={handleSubmit}>
        <fieldset disabled={readOnly} className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0 lg:gap-6">
          <Card aria-labelledby="basic-title">
            {section('basic-title', 'Basics')}
            <div className="mb-4">
              <label className={label} htmlFor="product-barcode">Barcode <span className="font-normal text-ink-3">(optional)</span></label>
              <div className="flex gap-2">
                <input id="product-barcode" className={cn(inputClass, 'font-mono placeholder:font-sans')} type="text" inputMode="numeric" autoComplete="off" value={barcode}
                  onChange={(e) => setBarcode(e.target.value)} onBlur={() => { if (barcode.trim() && barcode.trim() !== lookup.code) void findBarcode(barcode); }}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void findBarcode(barcode); } }}
                  placeholder="Scan or type the number" aria-describedby="product-barcode-hint" />
                {!readOnly && <Button type="button" variant="outline" onClick={() => setScanning(true)}><ScanIcon width={17} height={17} /><span>Scan</span></Button>}
              </div>
              <span className={hint} id="product-barcode-hint" role="status">
                {lookup.state === 'looking' ? 'Looking it up…'
                  : lookup.state === 'found' ? <>Found in {lookup.source}. Check the name and photo, then add your price.{lookup.source?.startsWith('Open ') && <> Details from <a className="underline" href="https://openfoodfacts.org" target="_blank" rel="noreferrer">Open Food Facts</a> and sister sites.</>}</>
                  : lookup.state === 'none' ? 'Not found online. Type the name below.'
                  : isNew ? 'Scan it first and we fill in the name and photo when we can.' : 'Cashiers scan it to add this product to a sale.'}
              </span>
              {scanning && <BarcodeScanner onDetect={(value) => { setBarcode(value); setScanning(false); void findBarcode(value); }} onClose={() => setScanning(false)} />}
            </div>
            <FormField id="product-name" label="Product name" value={name} onChange={setName} required placeholder="e.g. Indomie Chicken 70g" />
            <div className="grid gap-x-4 sm:grid-cols-2">
              <div className="mb-4">
                <label className={label} htmlFor="product-unit">You sell it by the</label>
                {/* 'pcs' (the default) and 'Piece' are the same unit: show it once */}
                <select id="product-unit" className={inputClass} value={config.unitOptions.find((u) => unitLabel(u) === unitLabel(unit)) ?? unit} onChange={(e) => setUnit(e.target.value)} aria-describedby="product-unit-hint">
                  {config.unitOptions.map((u) => <option key={u} value={u}>{unitLabel(u)}</option>)}
                  {unit && !config.unitOptions.some((u) => unitLabel(u) === unitLabel(unit)) && <option value={unit}>{unitLabel(unit)}</option>}
                </select>
                <span className={hint} id="product-unit-hint">All prices and stock on this page are per {one}.</span>
              </div>
              <div className="mb-4">
                <label className={label} htmlFor="product-category">Category</label>
                <select id="product-category" className={inputClass} value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
                  <option value="">Uncategorised</option>
                  {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </div>
            </div>
            {descriptionOpen || description.trim() !== '' ? (
              <FormField id="product-description" label="Description (optional)" value={description} onChange={setDescription} placeholder="Shown on receipts and reports" />
            ) : (
              !readOnly && <button type="button" className={linkBtn} onClick={() => setDescriptionOpen(true)}>+ Add a description</button>
            )}
          </Card>

          <Card aria-labelledby="pricing-title">
            {section('pricing-title', 'Prices', `Every price here is for 1 ${one}.`)}
            {!isNew && !canEditPrice && !readOnly && <p className="m-0 mb-3 text-[13px] text-ink-3">Only an owner or manager can change prices.</p>}
            <div className="grid gap-4 sm:grid-cols-2">
              {canSeeCost && (
                <div>
                  <label className={label} htmlFor="product-cost-price">Cost price</label>
                  {money('product-cost-price', costPrice, setCostPrice, false, `per ${one}`)}
                  <span className={hint}>What you paid for 1 {one}</span>
                </div>
              )}
              <div>
                <label className={label} htmlFor="product-selling-price">Selling price <span className="text-danger">*</span></label>
                {money('product-selling-price', sellingPrice, setSellingPrice, true, `per ${one}`)}
                <span className={hint}>What a customer pays for 1 {one}</span>
              </div>
            </div>
            {canSeeCost && price > 0 && (
              <div className={cn('mt-4 flex flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-2.5 text-sm', profit >= 0 ? 'bg-success-soft text-success-ink' : 'bg-danger-soft text-danger')} role="status">
                <span>{profit >= 0 ? 'You make' : 'You lose'} <strong className="tabular-nums">{formatMoney(Math.abs(profit))}</strong> on each {one}</span>
                {marginPct !== null && <span className="font-semibold tabular-nums">{marginPct}% margin</span>}
              </div>
            )}

            <div className="mt-4 border-t border-line pt-4">
              {showBulk ? (
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <div className="flex items-baseline justify-between gap-2">
                      <label className={label} htmlFor="product-wholesale-price">Wholesale price <span className="font-normal text-ink-3">(optional)</span></label>
                      {!priceLocked && <button type="button" className="text-xs font-semibold text-ink-3 hover:text-ink" onClick={() => { setWholesalePrice(''); setWholesaleOpen(false); }}>Remove</button>}
                    </div>
                    {money('product-wholesale-price', wholesalePrice, setWholesalePrice, false, `per ${one}`)}
                    <span className={hint}>{bulkHint}</span>
                  </div>
                  {canSeeCost && bulk != null && bulk > 0 && cost > 0 && (
                    <p className={cn('m-0 self-center text-[13px]', bulk >= cost ? 'text-ink-3' : 'text-danger')}>
                      {bulk >= cost ? <>You make <strong className="tabular-nums text-ink">{formatMoney(bulk - cost)}</strong> on each {one} sold wholesale</> : <>Below your cost: you lose {formatMoney(cost - bulk)} on each {one}</>}
                    </p>
                  )}
                </div>
              ) : (
                !priceLocked && <button type="button" className={linkBtn} onClick={() => setWholesaleOpen(true)}>+ Add a wholesale price</button>
              )}
            </div>

            {taxOpen || Number(taxRate) > 0 ? (
              <div className="mt-4 max-w-48">
                <FormField id="product-tax-rate" label="Tax (%)" type="number" max={100} min={0} step="any" value={taxRate} onChange={setTaxRate} hint="Added on top of the selling price" />
              </div>
            ) : (
              !priceLocked && <button type="button" className={cn(linkBtn, 'mt-3 block')} onClick={() => setTaxOpen(true)}>+ Add tax</button>
            )}
          </Card>

          <Card aria-labelledby="pack-title">
            <label className="flex cursor-pointer items-start gap-3">
              <input type="checkbox" className="mt-0.5 size-4 accent-[var(--color-accent)]" checked={packOn} onChange={(e) => setPackOn(e.target.checked)} />
              <span>
                <span className="block text-[14px] font-medium text-ink" id="pack-title">Also sell by the pack</span>
                {!packOn && <span className="block text-[13px] text-ink-3">For when customers can buy a whole pack, crate or dozen.</span>}
              </span>
            </label>
            {packOn && (
              <div className="mt-4">
                <div className="grid grid-cols-2 gap-x-3">
                  <FormField id="product-pack-name" label="Called" value={packName} onChange={setPackName} maxLength={30} placeholder="Pack" />
                  <FormField id="product-pack-size" label={`${cap(many)} in 1 ${packWordOne}`} type="number" min={2} step="any" value={packSize} onChange={setPackSize} required placeholder="12" />
                </div>
                {size > 1 ? (
                  <>
                    <p className="m-0 text-[13px] text-ink-2" role="status">
                      1 {packWordOne} = {quantityOf(size, unit)} = <strong className="tabular-nums">{formatMoney(packEach)}</strong>
                      {packOwn != null && packOwn < packWorked ? <span className="text-ink-3"> ({formatMoney(perPiece(packOwn, size))} per {one})</span> : null}
                    </p>
                    {packOwn != null && packOwn > packWorked && <p className="m-0 mt-1 text-[13px] text-danger">That's more than {size} single {many} ({formatMoney(packWorked)}).</p>}
                    {packPriceOpen || packPrice.trim() !== '' ? (
                      <div className="mt-3 max-w-72">
                        <div className="flex items-baseline justify-between gap-2">
                          <label className={label} htmlFor="product-pack-price">Price for 1 {packWordOne}</label>
                          {!priceLocked && <button type="button" className="text-xs font-semibold text-ink-3 hover:text-ink" onClick={() => { setPackPrice(''); setPackPriceOpen(false); }}>Remove</button>}
                        </div>
                        {money('product-pack-price', packPrice, setPackPrice, false, `per ${packWordOne}`, String(packWorked))}
                        <span className={hint}>A lower price than {formatMoney(packWorked)} is a discount for buying the whole {packWordOne}.</span>
                      </div>
                    ) : (
                      !priceLocked && <button type="button" className={cn(linkBtn, 'mt-2 block')} onClick={() => setPackPriceOpen(true)}>+ Give a lower price for a whole {packWordOne}</button>
                    )}

                    <div className="mt-4 border-t border-line pt-4">
                      {cartonOn ? (
                        <>
                          <div className="mb-3 flex items-baseline justify-between gap-2">
                            <span className="text-[14px] font-medium text-ink">Also sell by the {cartonOne}</span>
                            {!readOnly && <button type="button" className="text-xs font-semibold text-ink-3 hover:text-ink" onClick={() => setCartonOn(false)}>Remove</button>}
                          </div>
                          <div className="grid grid-cols-2 gap-x-3">
                            <FormField id="product-carton-name" label="Called" value={cartonName} onChange={setCartonName} maxLength={30} placeholder="Carton" />
                            <FormField id="product-carton-size" label={`${cap(packWordMany)} in 1 ${cartonOne}`} type="number" min={2} step="any" value={cartonSize} onChange={setCartonSize} required placeholder="4" />
                          </div>
                          {packsIn > 1 && (
                            <>
                              <p className="m-0 text-[13px] text-ink-2" role="status">
                                1 {cartonOne} = {packsIn} {unitNoun(packName.trim() || 'pack', packsIn)} = {quantityOf(piecesInCarton, unit)} = <strong className="tabular-nums">{formatMoney(cartonOwn ?? cartonWorked)}</strong>
                                {cartonOwn != null && cartonOwn < cartonWorked ? <span className="text-ink-3"> ({formatMoney(perPiece(cartonOwn, piecesInCarton))} per {one})</span> : null}
                              </p>
                              {cartonOwn != null && cartonOwn > cartonWorked && <p className="m-0 mt-1 text-[13px] text-danger">That's more than {packsIn} single {packWordMany} ({formatMoney(cartonWorked)}).</p>}
                              {cartonPriceOpen || cartonPrice.trim() !== '' ? (
                                <div className="mt-3 max-w-72">
                                  <div className="flex items-baseline justify-between gap-2">
                                    <label className={label} htmlFor="product-carton-price">Price for 1 {cartonOne}</label>
                                    {!priceLocked && <button type="button" className="text-xs font-semibold text-ink-3 hover:text-ink" onClick={() => { setCartonPrice(''); setCartonPriceOpen(false); }}>Remove</button>}
                                  </div>
                                  {money('product-carton-price', cartonPrice, setCartonPrice, false, `per ${cartonOne}`, String(cartonWorked))}
                                  <span className={hint}>A lower price than {formatMoney(cartonWorked)} is a discount for buying the whole {cartonOne}.</span>
                                </div>
                              ) : (
                                !priceLocked && <button type="button" className={cn(linkBtn, 'mt-2 block')} onClick={() => setCartonPriceOpen(true)}>+ Give a lower price for a whole {cartonOne}</button>
                              )}
                            </>
                          )}
                        </>
                      ) : (
                        !readOnly && <button type="button" className={linkBtn} onClick={() => setCartonOn(true)}>+ Also sell by the carton</button>
                      )}
                    </div>
                  </>
                ) : (
                  <p className="m-0 text-[13px] text-ink-3">Enter how many {many} are in 1 {packWordOne}.</p>
                )}
              </div>
            )}
          </Card>

          <Card aria-labelledby="inventory-title">
            <div className="flex items-start justify-between gap-4">
              {section('inventory-title', 'Stock', 'We count it down with every sale and warn you before it runs out.')}
              <label className="flex shrink-0 cursor-pointer items-center gap-2 text-[13px] font-medium text-ink-2">
                <input type="checkbox" className="size-4 accent-[var(--color-accent)]" checked={trackInventory} onChange={(e) => setTrackInventory(e.target.checked)} />
                Track stock
              </label>
            </div>
            {trackInventory ? (
              <>
                {isNew ? (
                  <div className="mb-4">
                    {packOn && size > 1 ? <span className={label} id="opening-label">How many do you have now?</span> : <label className={label} htmlFor="product-stock-qty">How many do you have now?</label>}
                    {packOn && size > 1 ? (
                      <>
                        <div className="grid grid-cols-2 gap-3" role="group" aria-labelledby="opening-label">
                          {withCarton && packsIn > 1 && countInput('product-opening-cartons', openingCartons, setOpeningCartons, cartonMany, '1', true)}
                          {(!(withCarton && packsIn > 1) || openingMoreOpen) && countInput('product-opening-packs', openingPacks, setOpeningPacks, packWordMany, '1', true)}
                          {openingMoreOpen && <div className={withCarton && packsIn > 1 ? 'col-span-2' : undefined}>{countInput('product-stock-qty', stockQty, setStockQty, `loose ${many}`, 'any', true)}</div>}
                        </div>
                        {!openingMoreOpen && <button type="button" className={cn(linkBtn, 'mt-2 block')} onClick={() => setOpeningMoreOpen(true)}>+ Add {withCarton && packsIn > 1 ? `${packWordMany} or ` : ''}loose {many}</button>}
                        {openingTotal > 0 && <span className={hint}>That's {quantityOf(openingTotal, unit)} in total.</span>}
                      </>
                    ) : (
                      <div className="max-w-60">{countInput('product-stock-qty', stockQty, setStockQty, many)}</div>
                    )}
                  </div>
                ) : (
                  <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-tray px-3 py-2.5 text-sm">
                    <span>In stock now: <strong className="tabular-nums">{quantityOf(Number(stockQty) || 0, unit)}</strong>{packOn && size > 1 && splitStock(Number(stockQty) || 0, shape) ? <span className="text-ink-3"> ({splitStock(Number(stockQty) || 0, shape)})</span> : null}</span>
                    {productId && <Link className="text-[13px] font-semibold text-brand" to={`/inventory/stock?productId=${productId}`}>Change stock</Link>}
                  </div>
                )}
                <div className="max-w-60">
                  <label className={label} htmlFor="product-reorder-level">Warn me when it falls to</label>
                  {countInput('product-reorder-level', reorderLevel, setReorderLevel, many)}
                </div>
                <span className={hint}>Leave at 0 to be warned only when it runs out.</span>
              </>
            ) : (
              <p className="m-0 text-[13px] text-ink-3">Stock isn't counted for this product. Good for services or made-to-order items.</p>
            )}
          </Card>

          {config.attributeFields.length > 0 && (
            <Card aria-labelledby="attributes-title">
              {section('attributes-title', 'More details')}
              <div className="grid gap-x-4 sm:grid-cols-2">
                {config.attributeFields.map((field) => {
                  const val = attributes[field.key] ?? '';
                  const onChange = (v: string) => setAttributes((prev) => ({ ...prev, [field.key]: v }));
                  if (field.type === 'select') {
                    return (
                      <div className="mb-4" key={field.key}>
                        <label className={label} htmlFor={`attr-${field.key}`}>{field.label}</label>
                        <select id={`attr-${field.key}`} className={inputClass} value={val} onChange={(e) => onChange(e.target.value)}>
                          <option value="">Select…</option>
                          {field.options?.map((opt) => <option key={opt} value={opt}>{opt}</option>)}
                        </select>
                      </div>
                    );
                  }
                  return <FormField key={field.key} id={`attr-${field.key}`} label={field.label} type={field.type === 'date' ? 'date' : 'text'} value={val} onChange={onChange} placeholder={field.placeholder} />;
                })}
              </div>
            </Card>
          )}

          {!isNew && productId && variantOptions && (
            <VariantsEditor productId={productId} baseSku={sku} basePrice={Number(sellingPrice) || 0} initialOptions={variantOptions}
              trackInventory={trackInventory} readOnly={readOnly} onSaved={(total) => setStockQty(String(total))} />
          )}
        </fieldset>

        <fieldset disabled={readOnly} className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0 lg:gap-6">
          <Card aria-labelledby="media-title">
            {section('media-title', 'Photo', 'Helps cashiers find it fast.')}
            <div className="flex items-center gap-4 lg:flex-col lg:items-stretch">
              {imageUrl
                ? <img src={imageUrl} alt="" className="size-24 shrink-0 rounded-xl object-cover lg:aspect-square lg:size-auto lg:w-full" />
                : <span className="inline-flex size-24 shrink-0 items-center justify-center rounded-xl bg-tray text-3xl font-semibold text-ink-3 lg:aspect-square lg:size-auto lg:w-full" aria-hidden="true">{(name || '?').charAt(0).toUpperCase()}</span>}
              {!readOnly && (
                <div className="flex flex-wrap gap-2">
                  <Button type="button" variant="outline" className="btn-sm" loading={uploadingImage} onClick={() => imageInputRef.current?.click()}>{imageUrl ? 'Replace photo' : 'Upload photo'}</Button>
                  {imageUrl && <Button type="button" variant="ghost" className="btn-sm" onClick={() => setImageUrl('')}>Remove</Button>}
                </div>
              )}
            </div>
            <input ref={imageInputRef} type="file" accept={PRODUCT_IMAGE_ACCEPT} onChange={handleImageChange} className="hidden" />
            <p className="m-0 mt-2 text-xs text-ink-3">PNG or JPG, up to 5 MB.</p>
          </Card>

          <Card aria-labelledby="identifiers-title">
            {section('identifiers-title', 'Shop code')}
            <FormField id="product-sku" label="SKU" value={sku} onChange={setSku} hint="Short internal code, e.g. IND-070" />
            {!isNew && productId && <Link className={cn(btn('outline', 'sm'), 'mt-4 w-full')} to={`/inventory/labels?ids=${productId}`}>Print labels</Link>}
          </Card>

          {!isNew && (
            <Card aria-labelledby="status-title">
              {section('status-title', 'Status')}
              <label className="sr-only" htmlFor="product-status">Status</label>
              <select id="product-status" className={inputClass} value={status} onChange={(e) => setStatus(e.target.value as 'active' | 'inactive' | 'archived')}>
                <option value="active">Active: shows on the sell screen</option>
                <option value="inactive">Inactive: hidden from the sell screen</option>
                <option value="archived">Archived: kept for your records only</option>
              </select>
              {canDelete && !readOnly && (
                <button type="button" className="mt-4 text-[13px] font-semibold text-danger" onClick={handleDelete}>Delete product</button>
              )}
            </Card>
          )}
        </fieldset>

        {!readOnly && (
          <div className="sticky bottom-[calc(72px+env(safe-area-inset-bottom))] z-20 -mx-4 flex gap-2 border-t border-line bg-surface/95 px-4 py-3 backdrop-blur sm:-mx-6 sm:px-6 lg:hidden">
            <Button type="button" variant="outline" className="flex-1" onClick={() => leave('/inventory/products')}>Cancel</Button>
            <Button type="submit" className="flex-[2]" loading={saving}>{isNew ? 'Add product' : 'Save changes'}</Button>
          </div>
        )}
      </form>
    </Page>
  );
}
