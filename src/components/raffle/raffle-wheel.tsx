'use client'

import { useMemo } from 'react'

type RaffleWheelProps = {
  sectors: number[]
  rotationDeg: number
  spinning: boolean
}

function sectorColor(tickets: number, index: number): { fill: string; text: string } {
  if (tickets >= 5) return { fill: '#D97706', text: '#FFFFFF' } // Золотой джекпот (5)
  if (tickets === 4) return { fill: '#DC4F40', text: '#FFFFFF' } // Фирменный красный KudaFest (4)
  if (tickets === 3) return { fill: '#1F2937', text: '#FFFFFF' } // Графитовый (3)
  if (tickets === 2) return { fill: '#FDE8E4', text: '#991B1B' } // Мягкий коралловый (2)
  return index % 2 === 0
    ? { fill: '#FFFFFF', text: '#374151' }
    : { fill: '#F9FAFB', text: '#374151' }
}

function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number) {
  const rad = ((angleDeg - 90) * Math.PI) / 180
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad),
  }
}

function describeSectorPath(
  cx: number,
  cy: number,
  r: number,
  startAngle: number,
  endAngle: number,
) {
  const start = polarToCartesian(cx, cy, r, endAngle)
  const end = polarToCartesian(cx, cy, r, startAngle)
  const largeArc = endAngle - startAngle <= 180 ? '0' : '1'
  return `M ${cx} ${cy} L ${start.x} ${start.y} A ${r} ${r} 0 ${largeArc} 0 ${end.x} ${end.y} Z`
}

/**
 * Честное колесо с равными по площади секторами (обычно 20).
 * Указатель расположен ровно сверху (0°).
 * Центр сектора i находится на угле (i + 0.5) * (360 / N).
 */
export function RaffleWheel({ sectors, rotationDeg, spinning }: RaffleWheelProps) {
  const count = Math.max(1, sectors.length)
  const sliceDeg = 360 / count
  const cx = 160
  const cy = 160
  const r = 150

  const renderedSectors = useMemo(
    () =>
      sectors.map((tickets, idx) => {
        const startAngle = idx * sliceDeg
        const endAngle = (idx + 1) * sliceDeg
        const midAngle = startAngle + sliceDeg / 2
        const labelPos = polarToCartesian(cx, cy, r * 0.76, midAngle)
        const colors = sectorColor(tickets, idx)
        return {
          idx,
          tickets,
          path: describeSectorPath(cx, cy, r, startAngle, endAngle),
          labelPos,
          midAngle,
          ...colors,
        }
      }),
    [sectors, sliceDeg],
  )

  return (
    <div className="relative mx-auto flex w-full max-w-[320px] items-center justify-center select-none">
      {/* Указатель сверху */}
      <div
        className="pointer-events-none absolute -top-2 left-1/2 z-20 -translate-x-1/2 drop-shadow-sm"
        aria-hidden="true"
      >
        <svg width="28" height="28" viewBox="0 0 28 28" fill="none">
          <path d="M14 26L3 6C2.3 4.7 3.2 3 4.7 3H23.3C24.8 3 25.7 4.7 25 6L14 26Z" fill="#DC4F40" stroke="#FFFFFF" strokeWidth="2" />
        </svg>
      </div>

      {/* Вращающийся диск */}
      <div
        className="w-full"
        style={{
          transform: `rotate(${rotationDeg}deg)`,
          transition: spinning
            ? 'transform 4.2s cubic-bezier(0.14, 0.85, 0.22, 1)'
            : 'none',
        }}
      >
        <svg
          viewBox="0 0 320 320"
          className="h-auto w-full drop-shadow-md"
          role="img"
          aria-label="Колесо розыгрыша КудаФеста"
        >
          <circle cx={cx} cy={cy} r={r + 4} fill="#1F2937" />
          {renderedSectors.map((s) => (
            <g key={s.idx}>
              <path d={s.path} fill={s.fill} stroke="#E5E7EB" strokeWidth="1" />
              <text
                x={s.labelPos.x}
                y={s.labelPos.y}
                fill={s.text}
                fontSize="14"
                fontWeight="700"
                textAnchor="middle"
                dominantBaseline="central"
                transform={`rotate(${s.midAngle}, ${s.labelPos.x}, ${s.labelPos.y})`}
              >
                {s.tickets}
              </text>
            </g>
          ))}
          {/* Центральная кнопка-ось */}
          <circle cx={cx} cy={cy} r="28" fill="#FFFFFF" stroke="#DC4F40" strokeWidth="4" />
          <text
            x={cx}
            y={cy}
            fill="#DC4F40"
            fontSize="10"
            fontWeight="800"
            textAnchor="middle"
            dominantBaseline="central"
          >
            KUDA
          </text>
        </svg>
      </div>
    </div>
  )
}

/**
 * Вычисляет следующий угол вращения по часовой стрелке так,
 * чтобы центр сектора targetSectorIndex остановился точно под верхним указателем (0°).
 */
export function computeNextWheelRotation(
  currentDeg: number,
  targetSectorIndex: number,
  totalSectors: number,
): number {
  const sliceDeg = 360 / Math.max(1, totalSectors)
  const sectorCenter = (targetSectorIndex + 0.5) * sliceDeg
  // Чтобы sectorCenter оказался на 0° (вверху), колесо должно иметь угол (360 - sectorCenter) mod 360.
  const desiredMod = (360 - (sectorCenter % 360)) % 360
  const currentMod = ((currentDeg % 360) + 360) % 360
  let delta = desiredMod - currentMod
  if (delta <= 0) delta += 360
  // Добавляем 5 полных оборотов для красивой анимации.
  return currentDeg + 360 * 5 + delta
}
