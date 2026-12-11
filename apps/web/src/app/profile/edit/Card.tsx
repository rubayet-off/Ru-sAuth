import type { ReactNode } from "react";

/** One settings block, styled like the profile sections. */
export default function Card({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <section className="flex w-full flex-col gap-4 border border-[#2A2C32] bg-[#17181C] p-6 sm:p-8">
      <div className="border-b border-[#2A2C32] pb-4">
        <h2 className="text-lg font-semibold">{title}</h2>
        <p className="mt-1 text-sm text-[#787878]">{description}</p>
      </div>
      {children}
    </section>
  );
}

/** A finished step or fixed value, shown in a quiet box. */
export function InfoBox({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-3 border border-[#2A2C32] bg-[#0E0F12] px-3 py-2.5">
      <span className="text-xs text-[#787878]">{label}</span>
      <span className="min-w-0 break-all text-right text-sm font-medium">{value}</span>
    </div>
  );
}
