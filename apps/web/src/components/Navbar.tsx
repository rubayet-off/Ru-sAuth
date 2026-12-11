import { FileText } from "@mynaui/icons-react";
import Link from "next/link";

import { GithubIcon } from "./icons";
import Logo from "./Logo";

export const GITHUB_URL = "https://github.com/rubayet-off/Ru-sAuth";

/** Logo on the left; GitHub and one main link on the right. */
export default function Navbar({
  action = { href: "/docs", label: "Documentation" },
}: {
  action?: { href: string; label: string };
}) {
  return (
    <nav className="relative z-20 flex w-full flex-none items-center justify-between gap-3 px-4 py-3 sm:px-6 sm:py-4 md:px-20 md:py-5">
      <Logo />

      <div className="flex items-center gap-3 sm:gap-4">
        <a
          href={GITHUB_URL}
          target="_blank"
          rel="noopener noreferrer"
          title="GitHub"
          aria-label="GitHub"
          className="text-[#787878] transition-colors hover:text-[#BA5B55]"
        >
          <GithubIcon size={20} stroke={2} />
        </a>

        <Link
          href={action.href}
          className="flex shrink-0 items-center justify-center gap-1.5 border border-[#BA5B55] bg-[#BA5B55]/20 px-2.5 py-2 text-xs font-medium transition-colors hover:bg-transparent sm:gap-2 sm:px-4 sm:py-3 sm:text-sm"
        >
          <FileText size={16} stroke={1.5} className="mb-px sm:hidden" />
          <FileText size={18} stroke={1.5} className="mb-px hidden sm:block" />
          <span className="mb-0.5 leading-none">{action.label}</span>
        </Link>
      </div>
    </nav>
  );
}
