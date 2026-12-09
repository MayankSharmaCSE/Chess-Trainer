"use client";

import Link from "next/link";
import { Camera, ExternalLink, Pencil } from "lucide-react";
import { Icon } from "./icons";
import { Avatar, CountryFlag, DemoBadge } from "./ui";
import { useProfileData } from "./ProfileProvider";
import { useLibrary } from "@/components/shell/LibraryProvider";
import { DEMO_PROFILE } from "@/lib/profile-mock";
import {
  accuracyPct,
  formatMonthYear,
  gameRecord,
  headlineRating,
  pct,
  speedLabel,
} from "@/lib/profile";
import { platformLabel, type ConnectedAccount } from "@/lib/bff";

function profileUrl(account: ConnectedAccount): string {
  return account.platform === "lichess"
    ? `https://lichess.org/@/${encodeURIComponent(account.username)}`
    : `https://www.chess.com/member/${encodeURIComponent(account.username)}`;
}

function Stat({ label, value, detail, accent = false }: { label: string; value: string; detail?: string; accent?: boolean }) {
  return (
    <div className="min-w-0 rounded-[12px] border border-ct-border bg-ct-surface/60 px-4 py-3">
      <dt className="truncate text-[10px] font-bold uppercase tracking-wider text-ct-muted">{label}</dt>
      <dd className={`mt-1 font-mono text-2xl font-extrabold leading-none ${accent ? "text-ct-gold" : "text-ct-text"}`}>{value}</dd>
      {detail && <p className="mt-1 truncate text-[10px] text-ct-muted">{detail}</p>}
    </div>
  );
}

/**
 * Profile summary: picture, name, connected accounts and the headline
 * numbers. Picture and details are edited in the app-wide Edit Profile
 * dialog (also reachable from the header avatar menu).
 */
export default function ProfileHeader() {
  const { user, accounts, games, totalGames, progress } = useProfileData();
  const { user: shellUser, setEditProfileOpen } = useLibrary();
  const record = gameRecord(games);
  const accuracy = accuracyPct(progress);
  const analyzed = progress?.games_analyzed ?? 0;
  const headline = headlineRating(games);
  const avatar = shellUser?.id === user.id ? shellUser.avatar_url : null;

  return (
    <section className="rounded-[16px] border border-ct-border bg-ct-card p-5 sm:p-6">
      <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
        <button
          type="button"
          onClick={() => setEditProfileOpen(true)}
          aria-label={avatar ? "Change profile picture" : "Add a profile picture"}
          className="group relative self-start rounded-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ct-gold sm:self-center"
        >
          <Avatar name={user.username} src={avatar} size="xl" className="ring-2 ring-ct-gold/50 ring-offset-2 ring-offset-ct-card" />
          <span className="absolute inset-0 grid place-items-center rounded-full bg-black/55 text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
            <Camera size={22} />
          </span>
        </button>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="max-w-full truncate font-display text-[clamp(1.5rem,3vw,2rem)] font-extrabold tracking-tight">
              {user.username}
            </h1>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-ct-border bg-ct-surface px-2 py-0.5 text-[10px] font-semibold text-ct-muted">
              <CountryFlag code={DEMO_PROFILE.countryCode} />
              {DEMO_PROFILE.country}
              <DemoBadge />
            </span>
          </div>
          <p className="mt-1 flex items-center gap-1.5 text-xs text-ct-muted">
            <Icon name="calendar" size={12} />
            Member since {formatMonthYear(user.created_at)}
          </p>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            {accounts.length > 0 ? (
              accounts.map((account) => (
                <a
                  key={account.id}
                  href={profileUrl(account)}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={`Open ${account.username} on ${platformLabel(account.platform)}`}
                  className="inline-flex items-center gap-2 rounded-full border border-ct-border bg-ct-surface py-1 pl-1 pr-3 text-xs transition-colors hover:border-ct-muted"
                >
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                      account.platform === "lichess" ? "bg-white/10 text-white" : "bg-ct-success/15 text-ct-success"
                    }`}
                  >
                    {platformLabel(account.platform)}
                  </span>
                  <span className="font-semibold">{account.username}</span>
                  <ExternalLink size={11} className="text-ct-muted" />
                </a>
              ))
            ) : (
              <Link href="/connect" className="text-xs font-semibold text-ct-gold hover:underline">
                Connect Chess.com or Lichess →
              </Link>
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={() => setEditProfileOpen(true)}
          className="inline-flex items-center gap-2 self-start rounded-[10px] border border-ct-border px-4 py-2 text-sm font-semibold transition-colors hover:border-ct-gold/60 hover:text-ct-gold sm:self-center"
        >
          <Pencil size={14} /> Edit profile
        </button>
      </div>

      <dl className="mt-5 grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">
        <Stat
          accent
          label={`${speedLabel(headline.speed)} rating`}
          value={headline.rating != null ? String(headline.rating) : "—"}
          detail={headline.rating != null ? "latest synced game" : "no rated games yet"}
        />
        <Stat label="Games played" value={totalGames.toLocaleString("en-US")} detail="in your library" />
        <Stat
          label="Win rate"
          value={record.total > 0 ? `${Math.round(pct(record.wins, record.total))}%` : "—"}
          detail={record.total > 0 ? `${record.wins}W · ${record.draws}D · ${record.losses}L` : undefined}
        />
        <Stat label="Avg accuracy" value={accuracy != null ? `${accuracy}%` : "—"} detail={analyzed ? "analysed games" : "analyse a game"} />
        <Stat label="Games analyzed" value={analyzed.toLocaleString("en-US")} detail={totalGames ? `of ${totalGames}` : undefined} />
      </dl>
    </section>
  );
}
