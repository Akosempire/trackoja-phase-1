// "Make your next sale. Right here." A working sample of the TrackOja sell
// screen: tap products, change quantities, pick how they paid, and charge.
// Nothing leaves the browser.
import { useMemo, useState } from 'react';
import { BrandMark } from '../../components/BrandMark';
import { formatNaira } from './landingContent';

interface DemoProduct { id: string; name: string; unit: string; price: number; stock: number; cat: 'Drinks' | 'Food items' | 'Toiletries'; tint: string }

const PRODUCTS: DemoProduct[] = [
  { id: 'indomie', name: 'Indomie Chicken', unit: 'carton', price: 11500, stock: 22, cat: 'Food items', tint: '#fde7d9' },
  { id: 'peak', name: 'Peak Milk Tin 400g', unit: 'tin', price: 3200, stock: 3, cat: 'Food items', tint: '#e5ecff' },
  { id: 'coke', name: 'Coca-Cola 50cl', unit: 'bottle', price: 400, stock: 46, cat: 'Drinks', tint: '#ffe1e1' },
  { id: 'semo', name: 'Semovita 1kg', unit: 'bag', price: 4200, stock: 14, cat: 'Food items', tint: '#fff3cf' },
  { id: 'dettol', name: 'Dettol Soap 110g', unit: 'bar', price: 900, stock: 4, cat: 'Toiletries', tint: '#dff6ea' },
  { id: 'eva', name: 'Eva Water 75cl', unit: 'bottle', price: 300, stock: 8, cat: 'Drinks', tint: '#dff2fb' },
  { id: 'hollandia', name: 'Hollandia Yoghurt 1L', unit: 'pack', price: 2500, stock: 14, cat: 'Drinks', tint: '#f1e7ff' },
  { id: 'closeup', name: 'Close-Up Toothpaste', unit: 'tube', price: 1500, stock: 19, cat: 'Toiletries', tint: '#ffe4ef' },
];
const CATS = ['All', 'Drinks', 'Food items', 'Toiletries'] as const;
const METHODS = ['Cash', 'Transfer', 'POS'] as const;
const initials = (n: string) => n.split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase();

export function LiveDemo() {
  const [stock, setStock] = useState(() => Object.fromEntries(PRODUCTS.map((p) => [p.id, p.stock])) as Record<string, number>);
  const [cart, setCart] = useState<Record<string, number>>({ indomie: 1, coke: 3 });
  const [cat, setCat] = useState<(typeof CATS)[number]>('All');
  const [q, setQ] = useState('');
  const [method, setMethod] = useState<(typeof METHODS)[number]>('Transfer');
  const [done, setDone] = useState<{ number: number; total: number; method: string } | null>(null);
  const [saleNo, setSaleNo] = useState(1042);

  const shown = PRODUCTS.filter((p) => (cat === 'All' || p.cat === cat) && p.name.toLowerCase().includes(q.trim().toLowerCase()));
  const lines = useMemo(() => PRODUCTS.filter((p) => cart[p.id]).map((p) => ({ ...p, qty: cart[p.id] })), [cart]);
  const count = lines.reduce((n, l) => n + l.qty, 0);
  const total = lines.reduce((n, l) => n + l.qty * l.price, 0);

  const change = (id: string, by: number) => setCart((c) => {
    const left = stock[id] ?? 0;
    const next = Math.max(0, Math.min(left, (c[id] ?? 0) + by));
    const out = { ...c };
    if (next === 0) delete out[id]; else out[id] = next;
    return out;
  });
  const charge = () => {
    if (!total) return;
    setStock((s) => { const n = { ...s }; for (const l of lines) n[l.id] -= l.qty; return n; });
    setDone({ number: saleNo, total, method });
    setSaleNo((n) => n + 1);
    setCart({});
  };

  return (
    <div className="overflow-hidden rounded-[22px] border border-[#e1e2ee] bg-white text-left shadow-[0_60px_120px_-60px_rgba(22,24,43,.55)]">
      {/* window bar */}
      <div className="flex h-10 items-center gap-2 border-b border-[#ececf4] bg-[#f7f7fb] px-4">
        <span className="size-3 rounded-full bg-[#ff5f57]" /><span className="size-3 rounded-full bg-[#febc2e]" /><span className="size-3 rounded-full bg-[#28c840]" />
        <span className="ml-3 truncate text-[12px] font-medium text-[#7a7e94]">TrackOja — Ada Supermarket</span>
      </div>
      <div className="grid min-h-[560px] lg:grid-cols-[200px_minmax(0,1fr)_320px]">
        {/* sidebar */}
        <aside className="hidden flex-col bg-[#080c14] p-3 text-white lg:flex">
          <div className="flex items-center gap-2 rounded-xl bg-white/5 p-2"><BrandMark className="size-7" tone="light" /><span className="min-w-0 leading-tight"><span className="block truncate text-[13px] font-semibold">Ada Supermarket</span><span className="block text-[11px] text-white/55">Ikeja</span></span></div>
          <button type="button" className="mt-3 flex h-9 items-center justify-between rounded-lg bg-[#4a52e0] px-3 text-[13px] font-semibold" onClick={() => { setCart({}); setDone(null); }}>+ New sale <kbd className="rounded bg-white/20 px-1.5 text-[10px] font-medium">F2</kbd></button>
          <nav className="mt-4 space-y-0.5 text-[13px]">
            {['Overview', 'Sell', 'Products', 'Customers', 'Restock', 'Reports'].map((n) => (
              <span key={n} className={`block rounded-lg px-3 py-2 ${n === 'Sell' ? 'bg-white/10 font-semibold' : 'text-white/65'}`}>{n}</span>
            ))}
          </nav>
          <div className="mt-auto rounded-xl bg-white/5 p-3 text-[12px]"><span className="block font-semibold">Ada Obi</span><span className="text-white/55">Owner · sample shop</span></div>
        </aside>

        {/* products */}
        <div className="min-w-0 border-[#ececf4] bg-[#fafafd] p-4 lg:border-r">
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name, or scan a barcode" aria-label="Search sample products"
            className="h-11 w-full rounded-xl border border-[#e1e2ee] bg-white px-4 text-[14px] text-[#16182b] outline-none placeholder:text-[#9a9db2] focus:border-[#4a52e0]" />
          <div className="mt-3 flex gap-2 overflow-x-auto pb-1">
            {CATS.map((c) => (
              <button key={c} type="button" onClick={() => setCat(c)} aria-pressed={cat === c}
                className={`shrink-0 rounded-full px-3.5 py-1.5 text-[13px] font-medium ${cat === c ? 'bg-[#16182b] text-white' : 'border border-[#e1e2ee] bg-white text-[#4b4f66]'}`}>
                {c}{c === 'All' && <span className="ml-1 opacity-60">{PRODUCTS.length}</span>}
              </button>
            ))}
          </div>
          <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
            {shown.map((p) => {
              const left = stock[p.id] - (cart[p.id] ?? 0);
              return (
                <button key={p.id} type="button" onClick={() => change(p.id, 1)} disabled={left <= 0}
                  className="group flex flex-col rounded-2xl border border-[#ececf4] bg-white p-2.5 text-left transition duration-200 hover:-translate-y-1 hover:border-[#c9ccff] hover:shadow-[0_16px_30px_-18px_rgba(74,82,224,.55)] active:scale-[.96] disabled:opacity-50">
                  <span className="grid aspect-[4/3] place-items-center rounded-xl text-[20px] font-extrabold text-[#16182b]/70" style={{ background: p.tint }}>{initials(p.name)}</span>
                  <span className="mt-2 line-clamp-2 text-[13px] font-semibold leading-tight text-[#16182b]">{p.name}</span>
                  <span className={`mt-0.5 text-[11.5px] ${left <= 4 ? 'font-semibold text-[#c2410c]' : 'text-[#7a7e94]'}`}>{left} {p.unit}{left === 1 ? '' : 's'} left</span>
                  <span className="mt-1.5 flex items-center justify-between"><span className="text-[14px] font-bold text-[#16182b]">{formatNaira(p.price)}</span>
                    <span className="grid size-7 place-items-center rounded-full bg-[#eceeff] text-[16px] font-bold text-[#4a52e0] group-hover:bg-[#4a52e0] group-hover:text-white">+</span></span>
                </button>
              );
            })}
            {shown.length === 0 && <p className="col-span-full m-0 rounded-xl border border-dashed border-[#d8d9e6] p-6 text-center text-[13px] text-[#7a7e94]">No sample product matches “{q}”.</p>}
          </div>
        </div>

        {/* current sale */}
        <div className="relative flex min-w-0 flex-col p-4">
          <div className="flex items-center justify-between">
            <h3 className="m-0 text-[15px] font-bold text-[#16182b]">Current sale <span className="font-medium text-[#7a7e94]">({count} item{count === 1 ? '' : 's'})</span></h3>
            <button type="button" className="rounded-lg border border-[#e1e2ee] px-2.5 py-1 text-[12px] font-medium text-[#4b4f66]" onClick={() => setCart({})}>Clear</button>
          </div>
          <div className="mt-3 rounded-xl border border-[#ececf4] px-3 py-2 text-[13px] text-[#7a7e94]">Walk-in customer</div>
          <ul className="m-0 mt-3 flex-1 list-none space-y-2 overflow-y-auto p-0">
            {lines.map((l) => (
              <li key={l.id} className="lp-slide-in flex items-center gap-2 rounded-xl bg-[#fafafd] p-2">
                <span className="min-w-0 flex-1"><span className="block truncate text-[13px] font-semibold text-[#16182b]">{l.name}</span><span className="text-[11.5px] text-[#7a7e94]">{formatNaira(l.price)} each</span></span>
                <span className="flex items-center rounded-full border border-[#e1e2ee] bg-white">
                  <button type="button" aria-label={`One less ${l.name}`} className="grid size-7 place-items-center text-[15px] text-[#4b4f66]" onClick={() => change(l.id, -1)}>−</button>
                  <span className="w-5 text-center text-[13px] font-semibold tabular-nums">{l.qty}</span>
                  <button type="button" aria-label={`One more ${l.name}`} className="grid size-7 place-items-center text-[15px] text-[#4b4f66]" onClick={() => change(l.id, 1)}>+</button>
                </span>
                <span className="w-[70px] text-right text-[13px] font-bold tabular-nums text-[#16182b]">{formatNaira(l.qty * l.price)}</span>
              </li>
            ))}
            {lines.length === 0 && <li className="rounded-xl border border-dashed border-[#d8d9e6] p-6 text-center text-[13px] text-[#7a7e94]">Tap a product to add it</li>}
          </ul>
          <div className="mt-3 border-t border-[#ececf4] pt-3">
            <div className="flex justify-between text-[13px] text-[#7a7e94]"><span>Subtotal</span><span className="tabular-nums">{formatNaira(total)}</span></div>
            <div className="mt-1 flex justify-between text-[18px] font-extrabold text-[#16182b]"><span>Total</span><span key={total} className="lp-pop tabular-nums">{formatNaira(total)}</span></div>
            <div className="mt-3 grid grid-cols-3 gap-1 rounded-xl bg-[#f1f1f7] p-1" role="group" aria-label="How they paid">
              {METHODS.map((m) => (
                <button key={m} type="button" aria-pressed={method === m} onClick={() => setMethod(m)}
                  className={`h-8 rounded-lg text-[13px] font-semibold ${method === m ? 'bg-white text-[#16182b] shadow-sm' : 'text-[#7a7e94]'}`}>{m}</button>
              ))}
            </div>
            <button type="button" onClick={charge} disabled={!total}
              className="mt-3 flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#4a52e0] text-[15px] font-bold text-white transition hover:-translate-y-0.5 hover:bg-[#343bb8] hover:shadow-[0_14px_28px_-14px_rgba(74,82,224,.8)] active:scale-[.98] disabled:opacity-40">
              Charge {formatNaira(total)}
            </button>
          </div>

          {done && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-white/95 p-6 text-center backdrop-blur-sm" role="status">
              <span className="lp-pop grid size-14 place-items-center rounded-full bg-[#dcfce7] text-[26px] text-[#15803d]">✓</span>
              <p className="m-0 text-[18px] font-extrabold text-[#16182b]">Sale recorded</p>
              <p className="m-0 text-[13px] text-[#4b4f66]">Receipt #{String(done.number).padStart(6, '0')} · {formatNaira(done.total)} by {done.method.toLowerCase() === 'pos' ? 'POS' : done.method.toLowerCase()}</p>
              <p className="m-0 text-[12px] text-[#7a7e94]">Stock went down on the shelf as you sold.</p>
              <div className="mt-1 flex gap-2">
                <span className="rounded-full bg-[#dcf8e8] px-3 py-1.5 text-[12px] font-semibold text-[#15803d]">Send on WhatsApp</span>
                <button type="button" className="rounded-full bg-[#16182b] px-4 py-1.5 text-[12px] font-semibold text-white" onClick={() => setDone(null)}>New sale</button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
