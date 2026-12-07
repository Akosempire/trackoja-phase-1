// A shop-counter POS: a touchscreen showing the real TrackOja dashboard, a card
// terminal and a receipt printer. All drawn in CSS around a real screenshot.
import dashboard from '../../assets/landing-dash.webp';
import { BrandMark } from '../../components/BrandMark';

export function PosMockup({ className = '' }: { className?: string }) {
  return (
    <div className={`relative mx-auto w-full max-w-[980px] ${className}`}>
      {/* the screen */}
      <div className="relative mx-auto w-[86%]">
        <div className="rounded-[26px] bg-[#15172a] p-[10px] shadow-[0_50px_100px_-40px_rgba(22,24,43,.6),inset_0_0_0_2px_#2c2f48] sm:p-[14px]">
          <div className="relative overflow-hidden rounded-[16px] bg-white">
            <img src={dashboard} alt="The TrackOja dashboard: today's sales, money in by payment method, and what needs attention" className="block aspect-[16/10] w-full object-cover object-top" />
            <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-[linear-gradient(115deg,rgba(255,255,255,.22)_0%,rgba(255,255,255,0)_32%)]" />
          </div>
          <div className="mt-[8px] flex items-center justify-center gap-2 sm:mt-[10px]" aria-hidden="true">
            <BrandMark className="size-3.5 opacity-80 sm:size-4" />
            <span className="text-[9px] font-semibold tracking-[.18em] text-white/45 sm:text-[10px]">TRACKOJA POS</span>
          </div>
        </div>
        {/* neck and base */}
        <div aria-hidden="true" className="mx-auto h-[38px] w-[16%] bg-[linear-gradient(90deg,#1c1f36,#2b2e4a,#1c1f36)] sm:h-[56px]" />
        <div aria-hidden="true" className="mx-auto h-[14px] w-[42%] rounded-t-[10px] rounded-b-[18px] bg-[linear-gradient(180deg,#2b2e4a,#15172a)] shadow-[0_24px_40px_-18px_rgba(22,24,43,.6)]" />
      </div>

      {/* receipt printer, front left */}
      <div aria-hidden="true" className="absolute bottom-[-4%] left-[-2%] w-[23%] sm:left-[1%]">
        <div className="relative mx-auto w-[78%] translate-y-[14px] rounded-t-[6px] bg-white px-[8%] pb-6 pt-3 shadow-[0_8px_24px_-12px_rgba(22,24,43,.4)] [clip-path:polygon(0_0,100%_0,100%_100%,90%_96%,80%_100%,70%_96%,60%_100%,50%_96%,40%_100%,30%_96%,20%_100%,10%_96%,0_100%)]">
          <div className="flex items-center justify-center gap-1"><BrandMark className="size-3" /><span className="text-[8px] font-bold text-[#16182b]">TrackOja</span></div>
          <div className="mt-1.5 space-y-1">
            {[['Indomie (carton)', '₦11,500'], ['Peak Milk Tin', '₦3,200'], ['Coca-Cola 50cl ×3', '₦1,200']].map(([n, v]) => (
              <div key={n} className="flex justify-between gap-1 text-[6.5px] text-[#4b4f66] sm:text-[7.5px]"><span className="truncate">{n}</span><span>{v}</span></div>
            ))}
            <div className="flex justify-between border-t border-dashed border-[#c9cbe0] pt-1 text-[7.5px] font-bold text-[#16182b] sm:text-[8.5px]"><span>Total</span><span>₦15,900</span></div>
          </div>
        </div>
        <div className="relative h-[54px] rounded-[14px] bg-[linear-gradient(180deg,#f4f4f8,#dcdde8)] shadow-[0_24px_40px_-18px_rgba(22,24,43,.55),inset_0_1px_0_#fff] sm:h-[72px]">
          <div className="absolute left-[12%] right-[12%] top-[10px] h-[4px] rounded-full bg-[#15172a]/70" />
          <div className="absolute bottom-3 right-4 size-2 rounded-full bg-[#22c55e] shadow-[0_0_8px_#22c55e]" />
        </div>
      </div>

      {/* card terminal, front right */}
      <div aria-hidden="true" className="absolute bottom-[-6%] right-[-1%] w-[16%] rotate-[8deg] sm:right-[3%]">
        <div className="rounded-[18px] bg-[linear-gradient(180deg,#26294a,#15172a)] p-[8%] shadow-[0_30px_50px_-20px_rgba(22,24,43,.7)]">
          <div className="rounded-[8px] bg-[#e9fbef] px-[8%] py-[10%] text-center">
            <p className="m-0 text-[6px] font-semibold uppercase tracking-wider text-[#15803d] sm:text-[8px]">Approved</p>
            <p className="m-0 text-[9px] font-extrabold text-[#16182b] sm:text-[13px]">₦22,200</p>
          </div>
          <div className="mt-[10%] grid grid-cols-3 gap-[6%]">
            {Array.from({ length: 12 }, (_, i) => <span key={i} className={`block aspect-[1.4] rounded-[3px] ${i === 11 ? 'bg-[#22c55e]' : i === 9 ? 'bg-[#ef4444]' : 'bg-white/15'}`} />)}
          </div>
        </div>
      </div>
    </div>
  );
}
