import * as assert from 'assert'
import { describe, it } from 'mocha'
import { findScrollContainer, scrollIntoContainer } from '../src/lib/scroll-into-container'

type Box = { top: number; left: number; width: number; height: number }

// Minimal stand-in for a DOM element: only what the helper reads and writes.
class FakeElement {
  parentElement: FakeElement | null = null
  ownerDocument: any
  scrollTop = 0
  scrollLeft = 0
  clientTop = 0
  clientLeft = 0
  scrollCalls: any[] = []
  constructor(
    public name: string,
    public box: Box,
    public style: { overflowX?: string; overflowY?: string } = {},
    public scrollWidth = box.width,
    public scrollHeight = box.height,
  ) {}
  get clientWidth() {
    return this.box.width
  }
  get clientHeight() {
    return this.box.height
  }
  getBoundingClientRect() {
    const { top, left, width, height } = this.box
    return { top, left, width, height, right: left + width, bottom: top + height }
  }
  scrollTo(opts: { top: number; left: number }) {
    this.scrollCalls.push(opts)
    this.scrollTop = opts.top
    this.scrollLeft = opts.left
  }
}

function tree(...chain: FakeElement[]) {
  const win: any = { getComputedStyle: (el: FakeElement) => ({ overflowX: el.style.overflowX || 'visible', overflowY: el.style.overflowY || 'visible' }) }
  win.top = win
  const doc: any = { defaultView: win }
  doc.documentElement = chain[0]
  doc.body = chain[1]
  chain.forEach((el, i) => {
    el.ownerDocument = doc
    el.parentElement = i > 0 ? chain[i - 1] : null
  })
  return chain
}

describe('scrollIntoContainer', () => {
  it('scrolls the horizontal tab strip and never the document', () => {
    const [html, body, strip, tab] = tree(new FakeElement('html', { top: 0, left: 0, width: 1000, height: 3000 }, { overflowY: 'auto' }, 1000, 6000), new FakeElement('body', { top: 0, left: 0, width: 1000, height: 3000 }, { overflowY: 'auto' }, 1000, 6000), new FakeElement('strip', { top: 2000, left: 100, width: 400, height: 30 }, { overflowX: 'auto', overflowY: 'hidden' }, 1200, 30), new FakeElement('tab', { top: 2000, left: 700, width: 100, height: 30 }))
    scrollIntoContainer(tab as any, { behavior: 'smooth', block: 'nearest', inline: 'nearest' })
    assert.strictEqual(strip.scrollLeft, 300) // tab right edge (800) aligned to strip right edge (500)
    assert.strictEqual(strip.scrollTop, 0)
    assert.deepStrictEqual(strip.scrollCalls, [{ top: 0, left: 300, behavior: 'smooth' }])
    assert.strictEqual(html.scrollCalls.length + body.scrollCalls.length, 0)
    assert.strictEqual(html.scrollTop + body.scrollTop, 0)
  })

  it('pins the terminal journal to the bottom with block end', () => {
    const [, , journal, end] = tree(new FakeElement('html', { top: 0, left: 0, width: 1000, height: 800 }), new FakeElement('body', { top: 0, left: 0, width: 1000, height: 800 }), new FakeElement('journal', { top: 500, left: 0, width: 1000, height: 200 }, { overflowY: 'scroll' }, 1000, 900), new FakeElement('end', { top: 1200, left: 0, width: 1000, height: 0 }))
    scrollIntoContainer(end as any, { block: 'end' })
    assert.strictEqual(journal.scrollTop, 500) // marker at 1200 moved to the journal bottom (700)
  })

  it('does nothing when the element is already visible with nearest', () => {
    const [, , strip, tab] = tree(new FakeElement('html', { top: 0, left: 0, width: 1000, height: 800 }), new FakeElement('body', { top: 0, left: 0, width: 1000, height: 800 }), new FakeElement('strip', { top: 0, left: 0, width: 400, height: 30 }, { overflowX: 'auto' }, 1200, 30), new FakeElement('tab', { top: 0, left: 100, width: 100, height: 30 }))
    scrollIntoContainer(tab as any, { inline: 'nearest', block: 'nearest' })
    assert.strictEqual(strip.scrollCalls.length, 0)
  })

  it('supports start and center alignment', () => {
    const [, , list, item] = tree(new FakeElement('html', { top: 0, left: 0, width: 1000, height: 800 }), new FakeElement('body', { top: 0, left: 0, width: 1000, height: 800 }), new FakeElement('list', { top: 100, left: 0, width: 300, height: 200 }, { overflowY: 'auto' }, 300, 1000), new FakeElement('item', { top: 500, left: 0, width: 300, height: 20 }))
    scrollIntoContainer(item as any, { block: 'start' })
    assert.strictEqual(list.scrollTop, 400)
    list.scrollTop = 0
    scrollIntoContainer(item as any, { block: 'center' })
    assert.strictEqual(list.scrollTop, 310) // item center 510 to list center 200
  })

  it('skips ancestors that do not overflow or are not scrollable on that axis', () => {
    const [, , outer, inner, el] = tree(new FakeElement('html', { top: 0, left: 0, width: 1000, height: 800 }), new FakeElement('body', { top: 0, left: 0, width: 1000, height: 800 }), new FakeElement('outer', { top: 0, left: 0, width: 500, height: 300 }, { overflowY: 'auto' }, 500, 900), new FakeElement('inner', { top: 0, left: 0, width: 500, height: 300 }, { overflowY: 'hidden', overflowX: 'auto' }, 500, 900), new FakeElement('el', { top: 600, left: 0, width: 10, height: 10 }))
    assert.strictEqual(findScrollContainer(el as any, 'y'), outer)
    assert.strictEqual(findScrollContainer(el as any, 'x'), null)
    assert.strictEqual(inner.scrollTop, 0)
  })

  it('jumps instead of animating when running inside an iframe', () => {
    const [, , strip, tab] = tree(new FakeElement('html', { top: 0, left: 0, width: 1000, height: 800 }), new FakeElement('body', { top: 0, left: 0, width: 1000, height: 800 }), new FakeElement('strip', { top: 0, left: 0, width: 400, height: 30 }, { overflowX: 'auto' }, 1200, 30), new FakeElement('tab', { top: 0, left: 500, width: 100, height: 30 }))
    tab.ownerDocument.defaultView.top = {} // a different window: we are framed
    scrollIntoContainer(tab as any, { behavior: 'smooth', inline: 'nearest' })
    assert.deepStrictEqual(strip.scrollCalls, [{ top: 0, left: 200, behavior: 'auto' }])
  })

  it('ignores a missing element', () => {
    assert.doesNotThrow(() => scrollIntoContainer(null))
  })
})
