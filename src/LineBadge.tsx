import { lineLabel, textOn } from './format'
import type { TransitLine } from './types'

export default function LineBadge({ line }: { line: TransitLine }) {
  return <span className={`line-badge mode-${line.mode}`} style={{ background: line.color, color: textOn(line.color) }} title={line.name}>{lineLabel(line)}</span>
}
