import { describe, expect, it } from 'vitest'
import { formatOfferTitle, formatSetOfferTitle } from '@/lib/offers'

describe('formatSetOfferTitle', () => {
  it('shows plain Сет without number by default', () => {
    expect(formatSetOfferTitle('KudaFest')).toBe('Сет')
    expect(formatSetOfferTitle(null)).toBe('Сет')
  })

  it('adds № only when showNumber is true', () => {
    expect(
      formatSetOfferTitle('KudaFest', {
        showNumber: true,
        offerTitle: 'Сет №1',
      }),
    ).toBe('Сет №1')
    expect(
      formatSetOfferTitle('BreakFest', {
        showNumber: true,
        index: 1,
      }),
    ).toBe('Сет №2')
  })

  it('never appends «в подарок» for sets via formatOfferTitle', () => {
    expect(formatOfferTitle('set', 'Сет №1', 'KudaFest')).toBe('Сет')
    expect(
      formatOfferTitle('set', 'Сет №1', 'KudaFest', { showSetNumber: true }),
    ).toBe('Сет №1')
    expect(formatOfferTitle('compliment', 'Кофе', null)).toBe('Кофе в подарок')
    // даже если в БД тип ещё compliment / в названии уже «в подарок»
    expect(formatOfferTitle('compliment', 'Сет №1', null)).toBe('Сет №1')
    expect(formatOfferTitle('compliment', 'Сет №1 в подарок', null)).toBe('Сет №1')
  })
})
