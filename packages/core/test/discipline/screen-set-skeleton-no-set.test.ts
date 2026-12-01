/**
 * T-1087 (T-1069 QA) — the screen-set skeleton's last script on a decision
 * document with no screens.
 *
 * A decision document copies skeleton.html but drops the `#set` section (no
 * screens), so `#roster` · `#frame` · `#device` · `#cond` are absent. The last
 * IIFE used to call `roster.querySelector(...)` on load and threw a TypeError,
 * which left the page's click handler (evidence `<details>` unfolding on a
 * `#hash` link) as the only thing that still worked — by luck of ordering.
 *
 * The script is run in a `vm` context with a stub `document` whose
 * `getElementById` returns null for every id: the shape of a page with no set.
 * No DOM library is in the repo; the IIFE only needs these few members.
 */

import fs from 'fs'
import path from 'path'
import vm from 'vm'
import { test, expect } from 'vitest'

const SKELETON = path.resolve(__dirname, '..', '..', 'discipline', 'designer', 'screen-set', 'skeleton.html')

function lastScript(html: string): string {
  const blocks = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
  return blocks[blocks.length - 1][1]
}

function runWithoutSet() {
  const handlers: Array<(ev: unknown) => void> = []
  const document = {
    getElementById: () => null,
    querySelectorAll: () => [],
    addEventListener: (_type: string, fn: (ev: unknown) => void) => { handlers.push(fn) },
  }
  vm.runInNewContext(lastScript(fs.readFileSync(SKELETON, 'utf8')), { document })
  return handlers
}

test('no #set (decision document with no screens) → the last script loads without throwing', () => {
  expect(() => runWithoutSet()).not.toThrow()
})

test('no #set → a click on a [data-screen] element outside any roster does not throw', () => {
  const [onClick] = runWithoutSet()
  const item = { dataset: { screen: 'x' } }
  const target = { closest: (sel: string) => (sel === '[data-screen]' ? item : null) }
  expect(() => onClick({ target, preventDefault() {} })).not.toThrow()
})
