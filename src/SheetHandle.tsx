import { useRef } from 'react'

export type Sheet = 'peek' | 'half' | 'full'
const order: Sheet[] = ['peek', 'half', 'full']

interface Props {
  sheet: Sheet
  heights: Record<Sheet, number>
  onChange: (sheet: Sheet) => void
}

// The phone sheet's handle: drag it, or tap it to step through the sizes.
export default function SheetHandle({ sheet, heights, onChange }: Props) {
  const drag = useRef<{ app: HTMLElement, y: number, height: number, moved: boolean } | null>(null)
  const nearest = (height: number) => order.reduce((best, item) => Math.abs(heights[item] - height) < Math.abs(heights[best] - height) ? item : best)

  return <button type="button" className="sheet-handle" aria-label={sheet === 'full' ? 'Show more map' : 'Show more list'}
    onPointerDown={(event) => {
      event.currentTarget.setPointerCapture(event.pointerId)
      drag.current = { app: event.currentTarget.closest<HTMLElement>('.app')!, y: event.clientY, height: heights[sheet], moved: false }
    }}
    onPointerMove={(event) => {
      const from = drag.current
      if (!from) return
      const height = heights[sheet] + from.y - event.clientY
      if (!from.moved && Math.abs(height - heights[sheet]) < 6) return
      from.moved = true
      from.app.classList.add('dragging')
      // Past either end it gives a third of the way, then springs back on release.
      const inside = Math.min(heights.full, Math.max(heights.peek, height))
      from.height = inside + (height - inside) / 3
      // Straight to the style: a render per finger move would redraw the whole list.
      from.app.style.setProperty('--sheet', `${from.height}px`)
    }}
    onPointerUp={() => {
      const from = drag.current
      if (!from?.moved) return
      const next = nearest(from.height)
      from.app.classList.remove('dragging')
      from.app.style.setProperty('--sheet', `${heights[next]}px`)
      onChange(next)
    }}
    onPointerCancel={() => {
      drag.current?.app.classList.remove('dragging')
      drag.current?.app.style.setProperty('--sheet', `${heights[sheet]}px`)
      drag.current = null
    }}
    onClick={() => { if (!drag.current?.moved) onChange(order[(order.indexOf(sheet) + 1) % order.length]); drag.current = null }}><span /></button>
}
