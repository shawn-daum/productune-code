/**
 * prdt doctor — the `iPhone:` line (T-1620).
 *
 * iph (iphone-cli) is probed read-only: `iph devices`, and `iph apps` only for a qualifying device
 * (stale-daemon check). Never `iph read` · `iph doctor` · an input command. Each case runs a fake
 * `iph` on PATH (HOME is a sandbox so the real ~/.local/bin/iph is never found); the functions are
 * called through importlib (one python process for the whole table).
 */
import path from 'path'
import fs from 'fs'
import os from 'os'
import { execFileSync } from 'child_process'
import { test, expect, describe, beforeAll, afterAll } from 'vitest'
import { tmpDir } from '../helpers/tmp-dir'

const PRDT_CLI_PY = path.resolve(__dirname, '..', '..', 'scripts', 'prdt_cli.py')

const dev = (o: Record<string, unknown>) => ({
  udid: 'U', ios_version: '27.2.1', model: 'iPhone19,2', paired: true, ready: true, state: 'ready', ...o,
})
const devices = (...d: object[]) => JSON.stringify({ ok: true, count: d.length, devices: d })

interface Case { name: string; iph: string | null; expectLine: string; expectVerdict: string; apps?: 'fail' }
const cases: Case[] = [
  { name: 'qualifying', iph: devices(dev({})), expectVerdict: 'qualifying', expectLine: 'iPhone: qualifying — iPhone19,2 · iOS 27.2.1' },
  { name: 'not installed', iph: null, expectVerdict: 'iph not installed', expectLine: 'iPhone: iph not installed — install: curl -fsSL' },
  { name: 'no device', iph: devices(), expectVerdict: 'no device', expectLine: 'iPhone: no device — by hand:' },
  { name: 'ios 26', iph: devices(dev({ ios_version: '26.4', model: 'iPhone12,1' })), expectVerdict: 'iOS < 27', expectLine: 'iPhone: iOS < 27 — iPhone12,1 · iOS 26.4' },
  { name: 'not paired', iph: devices(dev({ paired: false, ready: false, state: 'not_paired' })), expectVerdict: 'not paired/trusted', expectLine: 'iPhone: not paired/trusted —' },
  { name: 'developer mode', iph: devices(dev({ ready: false, state: 'developer_mode_off' })), expectVerdict: 'Developer Mode off', expectLine: 'iPhone: Developer Mode off —' },
  { name: 'locked', iph: devices(dev({ ready: false, state: 'locked' })), expectVerdict: 'locked', expectLine: 'iPhone: locked —' },
  { name: 'stale daemon', iph: devices(dev({})), apps: 'fail', expectVerdict: 'stale daemon', expectLine: 'iPhone: iPhone19,2 · iOS 27.2.1 listed but iph services fail (ServiceNotFound) — run `iph stop` once' },
]

let sandbox: string
let results: Record<string, { line: string; record: any; calls: string[] }>

beforeAll(() => {
  sandbox = tmpDir('prdt-iphone-')
  const spec: any[] = []
  const iosRoot = path.join(sandbox, 'iosproj')
  fs.mkdirSync(path.join(iosRoot, 'ios'), { recursive: true })
  for (const c of cases) {
    const bin = path.join(sandbox, c.name.replace(/\W/g, '_'), 'bin')
    fs.mkdirSync(bin, { recursive: true })
    const log = path.join(bin, '..', 'calls.log')
    if (c.iph !== null) {
      const apps = c.apps === 'fail'
        ? `echo '{"ok":false,"error":"coredevice.appservice ServiceNotFound"}'; exit 1`
        : `echo '{"ok":true,"count":0,"apps":[]}'`
      fs.writeFileSync(path.join(bin, 'iph'),
        `#!/bin/sh\necho "$1" >> '${log}'\ncase "$1" in devices) echo '${c.iph}';; apps) ${apps};; *) echo '{"ok":false}'; exit 1;; esac\n`,
        { mode: 0o755 })
    }
    spec.push({ name: c.name, bin, log, home: path.join(bin, '..', 'home'), root: iosRoot })
  }
  // relevance rule: iph absent -> the line prints only for a project with an iOS app target
  const rel: Record<string, string[]> = { empty: [], ios_dir: ['ios/'], xcodeproj: ['App.xcodeproj/'], nested_ios: ['app/ios/'] }
  for (const [name, entries] of Object.entries(rel)) {
    const root = path.join(sandbox, 'rel_' + name, 'proj')
    fs.mkdirSync(root, { recursive: true })
    for (const e of entries) fs.mkdirSync(path.join(root, e), { recursive: true })
    const bin = path.join(sandbox, 'rel_' + name, 'bin')
    fs.mkdirSync(bin, { recursive: true })
    spec.push({ name: 'rel_' + name, bin, log: path.join(bin, 'calls.log'), home: path.join(sandbox, 'rel_' + name, 'home'), root })
  }
  const py = `
import importlib.util, json, os, sys
from importlib.machinery import SourceFileLoader
sys.dont_write_bytecode = True
loader = SourceFileLoader("prdt_cli_t", sys.argv[1])
spec = importlib.util.spec_from_loader("prdt_cli_t", loader)
m = importlib.util.module_from_spec(spec); loader.exec_module(m)
out = {}
for c in json.loads(sys.argv[2]):
    os.makedirs(c["home"], exist_ok=True)
    os.environ["PATH"] = c["bin"] + ":/usr/bin:/bin"
    os.environ["HOME"] = c["home"]
    os.environ["PRDT_HOME"] = os.path.join(c["home"], ".prdt")
    line = m.iphone_machine_line(c["root"])
    rp = os.path.join(c["home"], ".prdt", "run", "iphone.json")
    rec = json.load(open(rp)) if os.path.exists(rp) else None
    calls = open(c["log"]).read().split() if os.path.exists(c["log"]) else []
    out[c["name"]] = {"line": line, "record": rec, "calls": calls}
print(json.dumps(out))
`
  results = JSON.parse(execFileSync('python3', ['-B', '-I', '-c', py, PRDT_CLI_PY, JSON.stringify(spec)], { encoding: 'utf8', timeout: 60000 }).trim().split('\n').pop()!)
}, 90000)

afterAll(() => fs.rmSync(sandbox, { recursive: true, force: true }))

describe('iPhone doctor line', () => {
  for (const c of cases) {
    test(c.name, () => {
      const r = results[c.name]
      expect(r.line.startsWith(c.expectLine)).toBe(true)
      expect(r.line.split('\n')).toHaveLength(1)
      expect(r.record.verdict).toBe(c.expectVerdict)
      expect(r.record.iph_installed).toBe(c.iph !== null)
      expect(typeof r.record.checked_at).toBe('string')
      // read-only: only `devices` (and `apps` for a qualifying device) is ever run
      for (const call of r.calls) expect(['devices', 'apps']).toContain(call)
    })
  }
  test('iph not installed: the line prints only for a project with an iOS app target', () => {
    expect(results['rel_empty'].line).toBeNull()
    expect(results['rel_empty'].record).toBeNull()
    for (const n of ['rel_ios_dir', 'rel_xcodeproj', 'rel_nested_ios']) {
      expect(results[n].line.startsWith('iPhone: iph not installed')).toBe(true)
    }
  })
  test('iph installed: the line prints with no iOS target in the project', () => {
    // sandbox with a fake iph and an empty project root
    const bin = path.join(sandbox, 'qualifying', 'bin')
    const root = fs.mkdtempSync(path.join(sandbox, 'noios-'))
    const out = execFileSync('python3', ['-B', '-I', '-c', `
import sys, os
from importlib.machinery import SourceFileLoader
import importlib.util
l = SourceFileLoader("t", sys.argv[1]); s = importlib.util.spec_from_loader("t", l)
m = importlib.util.module_from_spec(s); l.exec_module(m)
os.environ["PATH"] = sys.argv[2] + ":/usr/bin:/bin"; os.environ["HOME"] = sys.argv[3]; os.environ["PRDT_HOME"] = sys.argv[3] + "/.prdt"
print(m.iphone_machine_line(sys.argv[4]))`, PRDT_CLI_PY, bin, path.join(sandbox, 'noios-home'), root], { encoding: 'utf8' })
    expect(out.startsWith('iPhone: qualifying')).toBe(true)
  })
  test('qualifying record carries model and iOS, no udid', () => {
    expect(results['qualifying'].record.devices).toEqual([{ model: 'iPhone19,2', ios_version: '27.2.1', missing: null }])
  })
  test('a non-qualifying device is never probed with `iph apps`', () => {
    expect(results['ios 26'].calls).toEqual(['devices'])
    expect(results['no device'].calls).toEqual(['devices'])
  })
})
