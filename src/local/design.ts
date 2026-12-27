/** Оформление игрового стола: компактный «Эскиз» (по умолчанию), новый или классический. */
export type TableDesign = 'modern' | 'classic' | 'sketch'

export const DESIGN_STORAGE_KEY = 'card1000:design'

export const DESIGN_OPTIONS: { value: TableDesign; label: string; hint: string }[] = [
  {
    value: 'sketch',
    label: 'Компактный (эскиз) — по умолчанию',
    hint: 'Масштабируемый стол по эскизам: целиком помещается на телефоне в портрете и ландшафте, одинаково в обычном режиме и «версии для ПК»',
  },
  {
    value: 'modern',
    label: 'Новый',
    hint: 'Современный стол: крупные карты, фиксированный док действий, читаемые карточки игроков',
  },
  {
    value: 'classic',
    label: 'Классический',
    hint: 'Прежнее оформление стола — как было до мобильной доработки',
  },
]

export function isTableDesign(value: unknown): value is TableDesign {
  return value === 'modern' || value === 'classic' || value === 'sketch'
}

/** Читает выбранное оформление; по умолчанию — компактный «Эскиз». */
export function readTableDesign(): TableDesign {
  try {
    const saved = localStorage.getItem(DESIGN_STORAGE_KEY)
    return isTableDesign(saved) ? saved : 'sketch'
  } catch {
    return 'sketch'
  }
}

export function writeTableDesign(design: TableDesign): void {
  try {
    localStorage.setItem(DESIGN_STORAGE_KEY, design)
  } catch {
    // приватный режим или переполнение — настройка просто не сохранится
  }
}
