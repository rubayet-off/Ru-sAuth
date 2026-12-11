export default function OrDivider({ className = "" }: { className?: string }) {
  return (
    <div className={`${className} flex items-center gap-3 text-xs leading-none text-[#787878]`.trim()}>
      <div className="h-px flex-1 bg-[#2A2C32]" />
      <span className="font-semibold">OR</span>
      <div className="h-px flex-1 bg-[#2A2C32]" />
    </div>
  );
}
