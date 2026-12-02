import { FAQ } from "./data";

export default function Faq() {
  return (
    <section id="faq" className="mx-auto max-w-[820px] px-5 py-24">
      <h2 className="font-display text-[clamp(1.8rem,3.4vw,2.6rem)] font-extrabold leading-[1.05] tracking-[-0.01em] text-slate-100" style={{ fontStretch: "115%" }}>
        Questions
      </h2>
      <div className="mt-8 divide-y divide-slate-800 border-y border-slate-700">
        {FAQ.map((f) => (
          <details key={f.q} className="group py-1">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-4 rounded-[6px] py-4 text-[17px] font-semibold text-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-slate-300 [&::-webkit-details-marker]:hidden">
              {f.q}
              <span className="text-xl text-slate-400 transition-transform group-open:rotate-45 motion-reduce:transition-none" aria-hidden="true">+</span>
            </summary>
            <p className="max-w-[62ch] pb-5 text-[16px] leading-relaxed text-slate-300">{f.a}</p>
          </details>
        ))}
      </div>
    </section>
  );
}
