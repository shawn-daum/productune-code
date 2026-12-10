/**
 * T-1768 — wiki rules moved to PreToolUse Bash denies in prdt-tool-notes.sh
 * (docs/productune/artifacts/v1.18/wiki-rule-slots.md §2: #15 probe-home ·
 * #21 run-all-fg · #12 derive-busy). Deny on the bad act, silent on near-misses.
 * Wording is read from discipline/tool-notes/bash.md (the hook's only source).
 * derive-busy's "suite running" fact is pinned with a `ps` stub on PATH.
 */
import path from 'path'
import fs from 'fs'
import os from 'os'
import { spawnSync } from 'child_process'
import { describe, test, expect, beforeAll } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'
import { subprocessTimeout } from '../helpers/subprocess-timeout'

const CORE_ROOT = path.resolve(__dirname, '..', '..')
const HOOK = path.join(CORE_ROOT, 'scripts', 'hooks', 'prdt-tool-notes.sh')
const NOTES = path.join(CORE_ROOT, 'discipline', 'tool-notes', 'bash.md')

function noteText(rule: string): string {
  const sec = fs.readFileSync(NOTES, 'utf8').split(/^## /m).find((s) => s.split('\n', 1)[0].trim() === rule)
  if (!sec) throw new Error(`no section ${rule} in bash.md`)
  return sec.split('\n').filter((l) => l.startsWith('> ')).map((l) => l.slice(2)).join('\n')
}

let psBusy: string, psIdle: string
beforeAll(() => {
  const root = fs.realpathSync(tmpDir('wiki-rule-denies-'))
  const mk = (dir: string, body: string): string => {
    fs.mkdirSync(path.join(root, dir), { recursive: true })
    fs.writeFileSync(path.join(root, dir, 'ps'), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
    return path.join(root, dir)
  }
  psBusy = mk('busy', "echo '/opt/homebrew/bin/node /x/node_modules/vitest/vitest.mjs run'")
  psIdle = mk('idle', "echo '/opt/homebrew/bin/node /x/node_modules/vitest/vitest.mjs run test/a.test.ts'")
})

function pre(command: string, o: { bg?: boolean; path?: string } = {}) {
  const env: NodeJS.ProcessEnv = { ...process.env, PRDT_HOME: CORE_ROOT, SHELL: '/bin/bash' }
  delete env.CLAUDE_CODE_SHELL
  if (o.path) env.PATH = `${o.path}:${process.env.PATH}`
  const tin: Record<string, unknown> = { command, description: 'x' }
  if (o.bg !== undefined) tin.run_in_background = o.bg
  const res = spawnSync('bash', [HOOK], {
    input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: tin }),
    env, encoding: 'utf8', timeout: subprocessTimeout('hook'),
  })
  expect(res.status).toBe(0)
  return res.stdout.trim() ? JSON.parse(res.stdout) : null
}
const denied = (out: any, rule: string) => {
  expect(out?.hookSpecificOutput?.permissionDecision).toBe('deny')
  expect(out.hookSpecificOutput.permissionDecisionReason).toBe('[prdt tool-note] ' + noteText(rule))
}

describe('#15 probe-home: headless prdt agent without a sandbox PRDT_HOME', () => {
  test.each([
    ['claude -p --agent prdt-po "hi"'],
    ['claude --print --agent=prdt-developer x'],
    ['~/.local/bin/claude -p --agent prdt-po x'],
    ['cd /tmp && claude -p --agent prdt-qa x'],
    ['PRDT_HOME=~/.prdt claude -p --agent prdt-po x'],          // the real home is no sandbox
    ['PRDT_HOME=$HOME/.prdt claude -p --agent prdt-po x'],
    ['echo PRDT_HOME=/tmp/s; claude -p --agent prdt-po x'],     // an echo argument assigns nothing
  ])('deny: %s', (c) => denied(pre(c), 'probe-home'))
  test.each([
    ['PRDT_HOME=/tmp/sb claude -p --agent prdt-po x'],
    ['env PRDT_HOME=/tmp/sb claude -p --agent prdt-po x'],
    ['export PRDT_HOME=/tmp/sb; claude -p --agent prdt-po x'],
    ['PRDT_META_BACKUP=0 PRDT_HOME=/tmp/sb claude -p --agent prdt-po x'],
    ['claude -p "hi"'],                                         // no prdt agent
    ['claude -p --agent general-purpose x'],
    ['claude --agent prdt-po'],                                 // interactive, no -p
    ["echo 'claude -p --agent prdt-po'"],                       // quoted text
    ['grep -r "claude -p --agent prdt-po" docs'],
  ])('allow: %s', (c) => expect(pre(c)).toBeNull())
})

describe('#21 run-all-fg: run-all.sh in a foreground Bash call', () => {
  test.each([
    ['_pm/bin/tests/run-all.sh'],
    ['bash _pm/bin/tests/run-all.sh'],
    ['cd _pm/bin/tests && ./run-all.sh 2>&1 | tail -5'],
    ['timeout 1800 bash run-all.sh'],
    ['sh /abs/run-all.sh > log.txt'],
  ])('deny: %s', (c) => denied(pre(c), 'run-all-fg'))
  test('deny: run_in_background false', () => denied(pre('bash run-all.sh', { bg: false }), 'run-all-fg'))
  test('allow: run_in_background true', () => expect(pre('bash run-all.sh', { bg: true })).toBeNull())
  test.each([
    ['bash run-all.sh &'],
    ['cat _pm/bin/tests/run-all.sh'],
    ['grep -n vitest run-all.sh'],
    ['vim run-all.sh'],
    ['echo run-all.sh'],
    ['bash run-all.sh.bak'],
    ["git log -- 'run-all.sh'"],
  ])('allow: %s', (c) => expect(pre(c)).toBeNull())
})

describe('#12 derive-busy: reindex / sync while a full suite runs', () => {
  test.each([
    ['prdt wiki reindex'],
    ['prdt artifacts sync'],
    ['cd /p && prdt wiki reindex --quiet'],
  ])('deny while a suite runs: %s', (c) => denied(pre(c, { path: psBusy }), 'derive-busy'))
  test.each([['prdt wiki reindex'], ['prdt artifacts sync']])(
    'allow when only a single-file run is live: %s', (c) => expect(pre(c, { path: psIdle })).toBeNull())
  test.each([
    ['PRDT_HOME=/tmp/sb prdt wiki reindex'],
    ['prdt wiki reindex --help'],
    ['prdt wiki ls'],
    ['prdt artifacts ls'],
    ["echo 'prdt wiki reindex'"],
  ])('allow while a suite runs: %s', (c) => expect(pre(c, { path: psBusy })).toBeNull())
})
