/**
 * T-1445 B5 / B6: two copies stay on purpose because their reader must work without the
 * other module (hook with no prdt_lanes on its path, statusline fallback when the `_pl` import
 * fails). This pins them equal so a one-sided edit fails here.
 */
import path from 'path'
import fs from 'fs'
import { test, expect } from 'vitest'
import { prdtSource } from '../helpers/copy-prdt'

const SCRIPTS = path.resolve(__dirname, '..', '..', 'scripts')
const read = (...p: string[]) => fs.readFileSync(path.join(SCRIPTS, ...p), 'utf8')

test('B6: RIDER_STAGE_DOMAIN is the same tuple in prdt_cli.py and prdt-user-prompt.sh', () => {
  const re = /^RIDER_STAGE_DOMAIN = (\(.*\))$/m
  const cli = prdtSource(path.join(SCRIPTS, 'prdt')).match(re)  // T-1585: the body with its prdt_cmd parts inlined
  const hook = read('hooks', 'prdt-user-prompt.sh').match(re)
  expect(cli).not.toBeNull()
  expect(hook?.[1]).toBe(cli?.[1])
})

test('B5: statusline stage_of_type fallback names the same type sets as prdt_lanes.stage_of_type', () => {
  const lanes = read('prdt_lanes.py')
  const sets = (src: string) => [...src.matchAll(/\(("[a-z]+", "[a-z]+")\)/g)].map((m) => m[1])
  const define = lanes.match(/^STAGE_DEFINE_TYPES = \((.*)\)$/m)?.[1]
  const ship = lanes.match(/^STAGE_SHIP_TYPES = \((.*)\)$/m)?.[1]
  const fn = read('statusline-prdt.sh').match(/def stage_of_type\(t\):\n([\s\S]*?)\n\n\n/)?.[1] ?? ''
  expect(define).toBeDefined()
  expect(ship).toBeDefined()
  expect(fn).toContain(`t in (${define})`)
  expect(fn).toContain(`t in (${ship})`)
  expect(sets(fn).length).toBe(2)
})
