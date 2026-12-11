import Link from "next/link";

export default function Logo({ href = "/" }: { href?: string }) {
  return (
    <Link href={href} className="group flex w-fit shrink-0 cursor-pointer select-none flex-col items-start gap-1">
      <div className="flex items-baseline text-xl font-extrabold leading-none tracking-tight sm:text-2xl">
        <span className="text-[#BA5B55]">Ru&apos;s</span>
        <span className="text-[#EAEAEA]">Auth</span>
        <span className="mb-0.5 ml-1 h-1 w-1 animate-pulse rounded-full bg-[#BA5B55] shadow-[0_0_8px_rgba(186,91,85,0.8)] sm:h-1.5 sm:w-1.5" />
      </div>

      <div className="h-0.5 w-full rounded-full bg-[#BA5B55]" />

      <p className="text-[10px] font-medium leading-none tracking-wide text-[#787878] sm:text-xs">Safer Than Condoms</p>
    </Link>
  );
}
