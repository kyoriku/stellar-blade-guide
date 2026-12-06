import type { LucideIcon } from 'lucide-react'

interface Props {
  children: React.ReactNode
  icon?: LucideIcon
  id?: string
}

// A heading too wide for its line wraps into even lines, as LocationHeading (CollectibleSection.tsx) does.
export default function SectionHeader({ children, icon: Icon, id }: Props) {
  return (
    <div className="flex items-center gap-3 mb-2 scroll-anchor" id={id}>
      {Icon && <Icon className="w-5 h-5 text-cyan-400 flex-shrink-0" aria-hidden="true" />}
      <div className="flex flex-auto items-center min-w-0">
        <h2 className="min-w-0 text-balance text-xl font-semibold text-gray-200">{children}</h2>
        {/* Absolute, so the line and its gap add nothing to the width the wrap is decided on. */}
        <div className="relative flex-1 self-stretch">
          <div className="absolute left-3 right-0 top-[calc(50%-0.5px)] h-px bg-gradient-to-r from-gray-700 to-transparent" />
        </div>
      </div>
    </div>
  )
}