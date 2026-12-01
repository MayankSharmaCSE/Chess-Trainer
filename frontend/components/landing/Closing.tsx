import { Logo } from "./Navbar";
import { SIGNUP_URL } from "./data";

export function FinalCta() {
  return (
    <section className="border-y border-slate-800 bg-gradient-to-br from-[#0F172A] via-[#111A2E] to-[#0D1A14]">
      <div className="mx-auto flex max-w-[1180px] flex-col items-start gap-8 px-5 py-24 md:flex-row md:items-end md:justify-between">
        <p className="max-w-[16ch] font-display text-[clamp(2.2rem,5vw,4rem)] font-extrabold leading-[0.98] tracking-[-0.02em] text-white" style={{ fontStretch: "125%" }}>
          Your games already contain your training plan.
        </p>
        <a href={SIGNUP_URL} className="shrink-0 rounded-[10px] bg-emerald-500 px-6 py-3.5 text-[16px] font-bold text-slate-950 transition hover:bg-emerald-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400">
          Analyze my games
        </a>
      </div>
    </section>
  );
}

export function Footer() {
  const links = ["About", "Privacy", "Terms", "GitHub", "Contact"];
  return (
    <footer className="bg-[#0B1120]">
      <div className="mx-auto flex max-w-[1180px] flex-col gap-6 px-5 py-10 md:flex-row md:items-center md:justify-between">
        <Logo />
        <ul className="flex flex-wrap gap-x-6 gap-y-2">
          {links.map((l) => (
            <li key={l}><a href="#" className="text-sm text-slate-300 hover:text-slate-100">{l}</a></li>
          ))}
        </ul>
        <p className="text-sm text-slate-400">Not affiliated with Chess.com or Lichess.</p>
      </div>
    </footer>
  );
}
