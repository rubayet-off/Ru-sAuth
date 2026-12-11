import { Check } from "@mynaui/icons-react";
import type { ComponentType, ReactNode } from "react";

import Logo from "./Logo";

/* Building blocks for the homepage and the documentation, in the same
   style as the rest of the site. */

export type IconType = ComponentType<{ size?: number; stroke?: number; className?: string }>;

export const card = "border border-[#2A2C32] bg-[#17181C]";
export const innerCard = "border border-[#2A2C32] bg-[#0E0F12]";

export function IconBox({ icon: Icon }: { icon: IconType }) {
  return (
    <span className="flex h-10 w-10 shrink-0 items-center justify-center border border-[#BA5B55]/40 bg-[#BA5B55]/10 text-[#BA5B55]">
      <Icon size={20} stroke={1.5} />
    </span>
  );
}

export function Eyebrow({ children }: { children: ReactNode }) {
  return <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#BA5B55]">{children}</p>;
}

export function Section({
  id,
  eyebrow,
  title,
  intro,
  children,
}: {
  id: string;
  eyebrow: string;
  title: string;
  intro?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section id={id} className="flex scroll-mt-24 flex-col gap-8 border-t border-[#2A2C32] pt-16">
      <div className="flex flex-col gap-3">
        <Eyebrow>{eyebrow}</Eyebrow>
        <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">{title}</h2>
        {intro && <p className="max-w-2xl text-sm leading-7 text-[#787878] sm:text-base">{intro}</p>}
      </div>
      {children}
    </section>
  );
}

export function NumberCard({ value, label }: { value: string; label: string }) {
  return (
    <div className={`${card} p-4 sm:p-5`}>
      <p className="text-xl font-bold text-[#BA5B55] sm:text-2xl">{value}</p>
      <p className="mt-1.5 text-xs leading-5 text-[#787878]">{label}</p>
    </div>
  );
}

export function FeatureCard({ icon, title, text }: { icon: IconType; title: string; text: string }) {
  return (
    <div className={`${card} flex flex-col gap-4 p-5 transition-colors hover:border-[#BA5B55]/50`}>
      <IconBox icon={icon} />
      <div>
        <h3 className="text-base font-semibold">{title}</h3>
        <p className="mt-1.5 text-sm leading-6 text-[#787878]">{text}</p>
      </div>
    </div>
  );
}

/** A code sample with an optional file name. */
export function Code({ title, children }: { title?: string; children: string }) {
  return (
    <div className={`${card} min-w-0 overflow-hidden`}>
      {title && (
        <p className="border-b border-[#2A2C32] bg-[#1C1D22] px-4 py-2 font-mono text-xs text-[#787878]">{title}</p>
      )}
      <pre className="hide-scrollbar overflow-x-auto p-4 text-[13px] leading-6 text-[#EAEAEA]">
        <code>{children.trim()}</code>
      </pre>
    </div>
  );
}

/** Inline code. */
export function C({ children }: { children: ReactNode }) {
  return (
    <code className="border border-[#2A2C32] bg-[#1C1D22] px-1.5 py-0.5 font-mono text-[0.85em] text-[#EAEAEA]">
      {children}
    </code>
  );
}

export function CheckList({ items }: { items: ReactNode[] }) {
  return (
    <ul className="flex flex-col gap-2">
      {items.map((item, index) => (
        <li key={index} className="flex items-start gap-2 text-sm leading-6 text-[#787878]">
          <Check size={16} stroke={2} className="mt-1 shrink-0 text-[#BA5B55]" />
          <span>{item}</span>
        </li>
      ))}
    </ul>
  );
}

export function StepArrow() {
  return (
    <span aria-hidden className="flex shrink-0 items-center justify-center py-1 text-[#BA5B55] md:px-2 md:py-0">
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
        className="rotate-90 md:rotate-0"
      >
        <path d="M5 12h14" />
        <path d="m12 5 7 7-7 7" />
      </svg>
    </span>
  );
}

export function Flow({
  icon,
  title,
  steps,
  note,
}: {
  icon: IconType;
  title: string;
  steps: { title: string; text: string }[];
  note?: string;
}) {
  return (
    <div className={`${card} p-5 sm:p-6`}>
      <div className="flex items-center gap-3">
        <IconBox icon={icon} />
        <h3 className="text-base font-semibold sm:text-lg">{title}</h3>
      </div>

      <ol className="mt-5 flex flex-col md:flex-row md:items-stretch">
        {steps.map((step, index) => (
          <li key={step.title} className="flex flex-col md:flex-1 md:flex-row">
            <div className={`${innerCard} flex flex-1 flex-col items-center justify-center p-4 text-center`}>
              <p className="text-sm font-semibold">{step.title}</p>
              <p className="mt-1 text-xs leading-5 text-[#787878]">{step.text}</p>
            </div>
            {index < steps.length - 1 && <StepArrow />}
          </li>
        ))}
      </ol>

      {note && (
        <p className="mt-4 border-l-2 border-[#BA5B55] pl-3 text-xs leading-5 text-[#787878] sm:text-sm sm:leading-6">
          {note}
        </p>
      )}
    </div>
  );
}

/* ------------------------------ Developer ------------------------------ */

export const PORTFOLIO_URL = "https://rubayet.vercel.app";

const SOCIALS = [
  { label: "GitHub", href: "https://github.com/rubayet-off" },
  { label: "LinkedIn", href: "https://www.linkedin.com/in/rowshan-rubayet-off2004" },
  { label: "Facebook", href: "https://www.facebook.com/share/1Db3Pci5sK/" },
  { label: "Instagram", href: "https://www.instagram.com/rubayet.off?stkn=MXVzNjFsNndvOTV3Yg==" },
];

function SocialIcon({ label }: { label: string }) {
  const common = {
    width: 18,
    height: 18,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 2,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };

  if (label === "GitHub")
    return (
      <svg {...common}>
        <path d="M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.08-1.25-.27-2.48-1-3.5.28-1.15.28-2.35 0-3.5 0 0-1 0-3 1.5-2.64-.5-5.36-.5-8 0C6 2 5 2 5 2c-.3 1.15-.3 2.35 0 3.5A5.403 5.403 0 0 0 4 9c0 3.5 3 5.5 6 5.5-.39.49-.68 1.05-.85 1.65-.17.6-.22 1.23-.15 1.85v4" />
        <path d="M9 18c-4.51 2-5-2-7-2" />
      </svg>
    );
  if (label === "LinkedIn")
    return (
      <svg {...common}>
        <path d="M16 8a6 6 0 0 1 6 6v7h-4v-7a2 2 0 0 0-2-2 2 2 0 0 0-2 2v7h-4v-7a6 6 0 0 1 6-6z" />
        <rect width="4" height="12" x="2" y="9" />
        <circle cx="4" cy="4" r="2" />
      </svg>
    );
  if (label === "Facebook")
    return (
      <svg {...common}>
        <path d="M18 2h-3a5 5 0 0 0-5 5v3H7v4h3v8h4v-8h3l1-4h-4V7a1 1 0 0 1 1-1h3z" />
      </svg>
    );
  return (
    <svg {...common}>
      <rect width="20" height="20" x="2" y="2" rx="5" ry="5" />
      <path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z" />
      <line x1="17.5" x2="17.51" y1="6.5" y2="6.5" />
    </svg>
  );
}

export function DeveloperCard() {
  return (
    <div className={`${card} flex flex-col gap-6 p-5 sm:p-6 md:flex-row md:items-center md:justify-between`}>
      <div className="flex items-center gap-4">
        <span className="flex h-14 w-14 shrink-0 items-center justify-center border border-[#BA5B55]/50 bg-[#BA5B55]/10 text-lg font-bold text-[#BA5B55]">
          RR
        </span>
        <div>
          <p className="text-lg font-bold">Rowshan Rubayet</p>
          <p className="mt-1 text-sm text-[#787878]">Undergraduate CSE student, United International University</p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <a
          href={PORTFOLIO_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="flex h-10 items-center gap-2 border border-[#BA5B55] bg-[#BA5B55] px-4 text-sm font-medium transition-colors hover:bg-transparent hover:text-[#BA5B55]"
        >
          <span className="leading-none">Portfolio</span>
        </a>
        {SOCIALS.map((link) => (
          <a
            key={link.label}
            href={link.href}
            target="_blank"
            rel="noopener noreferrer"
            title={link.label}
            aria-label={link.label}
            className="flex h-10 w-10 items-center justify-center border border-[#2A2C32] bg-[#0E0F12] text-[#787878] transition-colors hover:border-[#BA5B55] hover:text-[#BA5B55]"
          >
            <SocialIcon label={link.label} />
          </a>
        ))}
      </div>
    </div>
  );
}

export function SiteFooter() {
  return (
    <footer className="border-t border-[#2A2C32] py-6">
      <p className="mx-auto max-w-5xl px-4 text-center text-sm text-[#787878] sm:px-6">
        Ru&apos;sAuth &middot; MIT licensed &middot; Designed and developed by Rowshan Rubayet
      </p>
    </footer>
  );
}

/** The fixed top bar of the homepage and docs. */
export function TopBar({ links }: { links: { href: string; label: string; primary?: boolean }[] }) {
  return (
    <nav className="fixed inset-x-0 top-0 z-50 border-b border-[#2A2C32] bg-[#17181C]/80 backdrop-blur-md">
      <div className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
        <Logo />
        <div className="flex items-center gap-2 sm:gap-3">
          {links.map((link) => (
            <a
              key={link.href}
              href={link.href}
              {...(link.href.startsWith("http") ? { target: "_blank", rel: "noopener noreferrer" } : {})}
              className={
                link.primary
                  ? "flex shrink-0 items-center justify-center border border-[#BA5B55] bg-[#BA5B55]/20 px-3 py-2 text-xs font-medium transition-colors hover:bg-transparent sm:px-4 sm:text-sm"
                  : "px-1 text-xs text-[#787878] transition-colors hover:text-[#BA5B55] sm:text-sm"
              }
            >
              {link.label}
            </a>
          ))}
        </div>
      </div>
    </nav>
  );
}
