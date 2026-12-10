'use client'

import { useId, useMemo } from 'react'

type RaffleWheelProps = {
  sectors: number[]
  rotationDeg: number
  spinning: boolean
}

type SectorPalette = { from: string; to: string; text: string }

function sectorPalette(points: number, index: number): SectorPalette {
  if (points >= 5) return { from: '#FFD66B', to: '#F59E0B', text: '#7C2D12' }
  if (points === 4) return { from: '#F26B5B', to: '#C9372A', text: '#FFFFFF' }
  if (points === 3) return { from: '#3A3F5C', to: '#1E2236', text: '#FFFFFF' }
  if (points === 2) return { from: '#FFE3DC', to: '#FBC8BB', text: '#9F2A1E' }
  return index % 2 === 0
    ? { from: '#FFFFFF', to: '#FFF4EC', text: '#4B5563' }
    : { from: '#FFF9F4', to: '#FDEBDD', text: '#4B5563' }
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

const BULB_COUNT = 24

/**
 * Честное колесо с равными по площади секторами (обычно 20).
 * Указатель расположен ровно сверху (0°).
 * Центр сектора i находится на угле (i + 0.5) * (360 / N).
 */
export function RaffleWheel({ sectors, rotationDeg, spinning }: RaffleWheelProps) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '')
  const count = Math.max(1, sectors.length)
  const sliceDeg = 360 / count
  const cx = 160
  const cy = 160
  const r = 138

  const renderedSectors = useMemo(
    () =>
      sectors.map((points, idx) => {
        const startAngle = idx * sliceDeg
        const endAngle = (idx + 1) * sliceDeg
        const midAngle = startAngle + sliceDeg / 2
        const labelPos = polarToCartesian(cx, cy, r * 0.78, midAngle)
        return {
          idx,
          points,
          path: describeSectorPath(cx, cy, r, startAngle, endAngle),
          labelPos,
          midAngle,
          palette: sectorPalette(points, idx),
        }
      }),
    [sectors, sliceDeg],
  )

  const bulbs = useMemo(
    () =>
      Array.from({ length: BULB_COUNT }, (_, i) => ({
        i,
        ...polarToCartesian(cx, cy, 151, (i * 360) / BULB_COUNT),
      })),
    [],
  )

  return (
    <div className="relative mx-auto w-full max-w-[300px] select-none p-2 sm:max-w-[320px]">
      <style>{`
        @keyframes kc-wheel-bulb { 0%, 100% { opacity: 1 } 50% { opacity: .25 } }
        .kc-bulb-${uid} { animation: kc-wheel-bulb 1.6s ease-in-out infinite; }
        .kc-bulb-${uid}.kc-fast { animation-duration: .35s; }
        @media (prefers-reduced-motion: reduce) { .kc-bulb-${uid} { animation: none; } }
      `}</style>

      {/* Мягкое свечение под колесом */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute rounded-full"
        style={{ inset: 24, background: 'rgba(220,79,64,.28)', filter: 'blur(28px)' }}
      />

      {/* Указатель сверху */}
      <div
        className="pointer-events-none absolute"
        style={{ top: -2, left: '50%', zIndex: 30, transform: 'translateX(-50%)' }}
        aria-hidden="true"
      >
        <svg width="40" height="50" viewBox="0 0 40 50" fill="none">
          <defs>
            <linearGradient id={`ptr-${uid}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#FFE08A" />
              <stop offset="100%" stopColor="#F59E0B" />
            </linearGradient>
          </defs>
          <path
            d="M20 47 L6 19 A15 15 0 1 1 34 19 Z"
            fill={`url(#ptr-${uid})`}
            stroke="#FFFFFF"
            strokeWidth="3"
            strokeLinejoin="round"
            style={{ filter: 'drop-shadow(0 3px 5px rgba(0,0,0,.35))' }}
          />
          <circle cx="20" cy="15" r="5.5" fill="#DC4F40" stroke="#FFFFFF" strokeWidth="2" />
        </svg>
      </div>

      <div className="relative">
        {/* Неподвижный обод с огоньками */}
        <svg viewBox="0 0 320 320" className="block h-auto w-full" aria-hidden="true">
          <defs>
            <linearGradient id={`rim-${uid}`} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#E85A49" />
              <stop offset="55%" stopColor="#B92E22" />
              <stop offset="100%" stopColor="#8E1F16" />
            </linearGradient>
          </defs>
          <circle cx={cx} cy={cy} r="159" fill={`url(#rim-${uid})`} />
          <circle cx={cx} cy={cy} r="143" fill="#7A1A12" />
          {bulbs.map((b) => (
            <circle
              key={b.i}
              cx={b.x}
              cy={b.y}
              r="3.6"
              fill="#FFF3C4"
              className={`kc-bulb-${uid}${spinning ? ' kc-fast' : ''}`}
              style={{
                animationDelay: `${(b.i % 2) * (spinning ? 0.175 : 0.8)}s`,
                filter: 'drop-shadow(0 0 3px rgba(255,214,107,.9))',
              }}
            />
          ))}
        </svg>

        {/* Вращающийся диск */}
        <div
          className="absolute overflow-hidden rounded-full"
          style={{ inset: `${((160 - r) / 320) * 100}%` }}
        >
          <div
            className="h-full w-full will-change-transform"
            style={{
              transform: `rotate(${rotationDeg}deg)`,
              transition: spinning ? 'transform 4.2s cubic-bezier(0.14, 0.85, 0.22, 1)' : 'none',
            }}
          >
            <svg
              viewBox={`${cx - r} ${cy - r} ${r * 2} ${r * 2}`}
              className="block h-full w-full"
              role="img"
              aria-label="Колесо акции КудаКлаба на КудаФесте"
            >
              <defs>
                {renderedSectors.map((s) => (
                  <linearGradient
                    key={s.idx}
                    id={`sec-${uid}-${s.idx}`}
                    gradientUnits="userSpaceOnUse"
                    x1={cx}
                    y1={cy}
                    x2={s.labelPos.x}
                    y2={s.labelPos.y}
                  >
                    <stop offset="0%" stopColor={s.palette.to} />
                    <stop offset="100%" stopColor={s.palette.from} />
                  </linearGradient>
                ))}
                <radialGradient id={`gloss-${uid}`} cx="50%" cy="30%" r="70%">
                  <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.28" />
                  <stop offset="60%" stopColor="#FFFFFF" stopOpacity="0" />
                </radialGradient>
              </defs>

              {renderedSectors.map((s) => (
                <g key={s.idx}>
                  <path
                    d={s.path}
                    fill={`url(#sec-${uid}-${s.idx})`}
                    stroke="#FFFFFF"
                    strokeOpacity="0.85"
                    strokeWidth="1.5"
                  />
                  <text
                    x={s.labelPos.x}
                    y={s.labelPos.y}
                    fill={s.palette.text}
                    fontSize={s.points >= 4 ? 19 : 17}
                    fontWeight="800"
                    textAnchor="middle"
                    dominantBaseline="central"
                    transform={`rotate(${s.midAngle}, ${s.labelPos.x}, ${s.labelPos.y})`}
                    style={{ fontVariantNumeric: 'tabular-nums' }}
                  >
                    {s.points}
                  </text>
                </g>
              ))}
              <circle cx={cx} cy={cy} r={r} fill={`url(#gloss-${uid})`} />
            </svg>
          </div>
        </div>

        {/* Неподвижный центр */}
        <div
          aria-hidden="true"
          className="absolute flex items-center justify-center rounded-full"
          style={{
            top: '50%',
            left: '50%',
            width: '22%',
            height: '22%',
            transform: 'translate(-50%, -50%)',
            background: 'radial-gradient(circle at 35% 30%, #FF8A76 0%, #DC4F40 45%, #A82519 100%)',
            border: '4px solid #FFFFFF',
            boxShadow: '0 4px 14px rgba(0,0,0,.35), inset 0 -3px 6px rgba(0,0,0,.2)',
          }}
        >
          <span
            className="text-white"
            style={{
              fontSize: 12,
              fontWeight: 900,
              letterSpacing: '0.08em',
              textShadow: '0 1px 2px rgba(0,0,0,.3)',
            }}
          >
            KUDA
          </span>
        </div>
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
  const desiredMod = (360 - (sectorCenter % 360)) % 360
  const currentMod = ((currentDeg % 360) + 360) % 360
  let delta = desiredMod - currentMod
  if (delta <= 0) delta += 360
  return currentDeg + 360 * 5 + delta
}
