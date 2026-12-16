import { type RefObject } from 'preact'

import { useEffect } from 'preact/hooks'

/** The cards on screen, by element, with the label each shows in `data-label`. */
const onScreen = new Map<Element, string>()
let observer: IntersectionObserver | null = null

function cardObserver(): IntersectionObserver {
  observer ??= new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const label = entry.target.getAttribute('data-label')
      if (entry.isIntersecting && label) onScreen.set(entry.target, label)
      else onScreen.delete(entry.target)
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
    cards.observe(element)
    return () => {
      cards.unobserve(element)
      onScreen.delete(element)
    }
  }, [ref, label])
}

/** The labels of the cards on screen now. */
export function labelsOnScreen(): string[] {
  return [...new Set(onScreen.values())]
}
