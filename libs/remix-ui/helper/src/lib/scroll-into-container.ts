export type ScrollAlignment = 'start' | 'center' | 'end' | 'nearest'

export interface ScrollIntoContainerOptions {
  block?: ScrollAlignment
  inline?: ScrollAlignment
  behavior?: 'auto' | 'smooth'
}

const SCROLLABLE_OVERFLOW = ['auto', 'scroll', 'overlay']

const isScrollable = (el: HTMLElement, axis: 'x' | 'y'): boolean => {
  const style = el.ownerDocument.defaultView.getComputedStyle(el)
  const overflow = axis === 'y' ? style.overflowY : style.overflowX
  if (!SCROLLABLE_OVERFLOW.includes(overflow)) return false
  return axis === 'y' ? el.scrollHeight > el.clientHeight : el.scrollWidth > el.clientWidth
}

/**
 * Nearest ancestor of `el` that can scroll along `axis`.
 * The document's root and body are never returned.
 */
export const findScrollContainer = (el: HTMLElement, axis: 'x' | 'y'): HTMLElement | null => {
  const doc = el.ownerDocument
  let node = el.parentElement
  while (node && node !== doc.body && node !== doc.documentElement) {
    if (isScrollable(node, axis)) return node
    node = node.parentElement
  }
  return null
}

const delta = (align: ScrollAlignment, elStart: number, elSize: number, viewStart: number, viewSize: number): number => {
  const elEnd = elStart + elSize
  const viewEnd = viewStart + viewSize
  switch (align) {
  case 'start':
    return elStart - viewStart
  case 'end':
    return elEnd - viewEnd
  case 'center':
    return elStart + elSize / 2 - (viewStart + viewSize / 2)
  default:
    if (elStart < viewStart) return elStart - viewStart
    if (elEnd > viewEnd) return elEnd - viewEnd
    return 0
  }
}

/**
 * Like `Element.scrollIntoView`, but only scrolls the nearest scrollable ancestor
 * on each requested axis. `scrollIntoView` scrolls every ancestor, including the
 * host page when Remix runs inside an iframe, which pulls the embedding page down
 * to the IDE (see #6084).
 */
export const scrollIntoContainer = (el: HTMLElement | null | undefined, options: ScrollIntoContainerOptions = {}): void => {
  if (!el) return
  const { block, inline } = options
  // Chromium does not run smooth scrolls in an off-screen iframe and drops them, so jump
  // instead when embedded. Otherwise the active tab or the last log line could stay hidden.
  const win = el.ownerDocument.defaultView
  const behavior = win && win !== win.top ? 'auto' : options.behavior || 'auto'
  const rect = el.getBoundingClientRect()
  const targets = new Map<HTMLElement, { top: number; left: number }>()
  const target = (container: HTMLElement) => {
    if (!targets.has(container)) targets.set(container, { top: container.scrollTop, left: container.scrollLeft })
    return targets.get(container)
  }
  if (block) {
    const container = findScrollContainer(el, 'y')
    if (container) {
      const view = container.getBoundingClientRect()
      target(container).top += delta(block, rect.top, rect.height, view.top + container.clientTop, container.clientHeight)
    }
  }
  if (inline) {
    const container = findScrollContainer(el, 'x')
    if (container) {
      const view = container.getBoundingClientRect()
      target(container).left += delta(inline, rect.left, rect.width, view.left + container.clientLeft, container.clientWidth)
    }
  }
  targets.forEach(({ top, left }, container) => {
    if (top === container.scrollTop && left === container.scrollLeft) return
    if (typeof container.scrollTo === 'function') container.scrollTo({ top, left, behavior })
    else {
      container.scrollTop = top
      container.scrollLeft = left
    }
  })
}
