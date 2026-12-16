import { type RefObject } from 'preact'

import { useEffect } from 'preact/hooks'

/** The mounted cards, by element, with the label each shows. */
const observed = new Map<Element, string>()
/** The mounted cards on screen. */
const visible = new Set<Element>()
let observer: IntersectionObserver | null = null

function cardObserver(): IntersectionObserver {
  observer ??= new IntersectionObserver((entries) => {
    for (const entry of entries) {
      // An entry queued before its card unmounted can still arrive after.
      if (entry.isIntersecting && observed.has(entry.target)) visible.add(entry.target)
      else visible.delete(entry.target)
    }
  })
  return observer
}

/** Track whether the card in `ref`, which shows `label`, is on screen while it is mounted. */
export function useOnScreen(ref: RefObject<HTMLElement>, label: string | undefined): void {
  useEffect(() => {
    const element = ref.current
    if (!element || !label) return
    const cards = cardObserver()
    observed.set(element, label)
    cards.observe(element)
    return () => {
      cards.unobserve(element)
      observed.delete(element)
      visible.delete(element)
    }
  }, [ref, label])
}

/** The labels of the cards on screen now. */
export function labelsOnScreen(): string[] {
  const labels = new Set<string>()
  for (const element of visible) {
    const label = observed.get(element)
    if (label) labels.add(label)
  }
  return [...labels]
}
