import { type RefObject } from 'preact'

import { useEffect } from 'preact/hooks'

/** The label each mounted card shows. */
const labelByCard = new Map<Element, string>()
/** The mounted cards on screen. */
const visibleCards = new Set<Element>()
let sharedObserver: IntersectionObserver | null = null

function cardObserver(): IntersectionObserver {
  sharedObserver ??= new IntersectionObserver((entries) => {
    for (const entry of entries) {
      // An entry queued before its card unmounted can still arrive after.
      if (entry.isIntersecting && labelByCard.has(entry.target)) visibleCards.add(entry.target)
      else visibleCards.delete(entry.target)
    }
  })
  return sharedObserver
}

/** Track whether the card in `ref`, which shows `label`, is on screen while it is mounted. */
export function useOnScreen(ref: RefObject<HTMLElement>, label: string | undefined): void {
  useEffect(() => {
    const card = ref.current
    if (!card || !label) return
    const observer = cardObserver()
    labelByCard.set(card, label)
    observer.observe(card)
    return () => {
      observer.unobserve(card)
      labelByCard.delete(card)
      visibleCards.delete(card)
    }
  }, [ref, label])
}

/** The labels of the cards on screen now. */
export function labelsOnScreen(): string[] {
  const labels = new Set<string>()
  for (const card of visibleCards) {
    const label = labelByCard.get(card)
    if (label) labels.add(label)
  }
  return [...labels]
}
