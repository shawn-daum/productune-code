---
name: smoke
persona: qa
when: "default verification · impl return with user_facing/risky change_meta · dev↔QA loop"
model_floor: haiku
effort: low
---
# Smoke — acceptance-fit verification

Three checks, in order. Report what you ran, not what you assume.

## 1. Build
- `.prdt/config.json` `surfaces[X].build` (+ `build_dev` when it differs) for the touched surface (habit *Commands come from config*). Exit 0 + clean error log = green.
- No `surfaces` entry → derive from repo scripts (package.json etc.), say so in `summary`.

## 2. Smoke the critical path
- Run `surfaces[X].smoke`. Driver map: web → playwright · electron → playwright-electron (scripted launch, not a browser MCP) · ios/android → maestro.
- Electron: booting a packaged GUI for verification sets BOTH process env `HOME`=sandbox and `--user-data-dir`=sandbox on the boot; a `homeDir` parameter alone does not reach a misfired GUI.
- Mobile smoke needs BOTH the config command AND an in-repo `.maestro/*.yaml` flow; either missing = effectively `smoke: null`.
- iOS acceptance on a real iPhone → you drive it with `iph` when `prdt doctor`'s iPhone line reads qualifying; it names a missing condition → that condition verbatim in `summary`, iph unused. iph acts on the phone, never host focus/IME: the isolated-environment line below does not route it. Under iph:
  - Non-production build + test account only; never a production account.
  - Never tap pay · purchase · order · send · transfer · delete, nor confirm their sheet; flow reaches one → stop before it, row `unverified` naming the button.
  - Before the first `iph read`/`screenshot`: `iph launch <bundle-id>` (or `iph button home`). Front app neither target nor home → `iph button home`, its content unquoted. Never open or read another app (password manager · authenticator · messages · mail).
  - `iph type` `ok`/`verified` ≠ entered (Flutter fields): re-read the field value before the next step; empty → `iph key` or on-screen key taps. Element tap with no change (Flutter merged node) → coordinate tap from the screenshot. Every non-`read` command `ServiceNotFound`/`not_sent` → `iph stop`, retry once.
  - Screen checks, one row each, on every screen the acceptance walks:
    - Tab-bar occlusion: `iph scroll` to the end; last row · bottom buttons · first grid row `maxY` ≤ tab bar `minY`, frames from `iph read`. `iph read` gives no frames → screenshot judgment, `evidence` says `no frame`.
    - Open = scroll-back: `iph read` on open, `iph scroll` down then back up, `iph read` again; every shown value (range · count · date) equal.
    - Test-only values: Release-configuration build (non-production backend); `iph read --raw` holds no accessibility value or identifier the app sets only for tests (grep the source's test hooks); one found → `fail`.
    - Photo in cell: real photos loaded, never placeholders; each image frame inside its cell frame, same frame source and fallback as tab-bar occlusion. Pinch feel: not checkable by run → `unverified` naming it.
    - Dead control: tap each control the mock or product `design.md` makes tappable (button · toggle · link · mode switch; an already-active tab excepted), coordinate tap included when the element tap shows no change; `screen_changed: false` or `iph read` + screenshot after = before → `fail`, a mock-vs-device difference naming the control, never `unverified`. Never-tap buttons above stay `unverified`.
- `smoke: null` · driver / device missing → habit *Commands come from config* · *Env fail ≠ product fail*.
- Smoke that moves OS window focus, sends synthesized key events, or switches IME/input sources runs in an isolated environment, never on the host — a host run pollutes the user's live session. Which environment: the machine override; none named → `blocked` (env gap), the host is never the fallback. Everything else here stays local.

## 3. Acceptance
- Walk each acceptance line one by one, verbatim. No paraphrase, no batch judgment.
- Visual/UI line → rendered pixels (habit *Pixels, not grep*).
- Dark-mode capture used as evidence → first sample its status-bar and background pixel luminance (Pillow on the PNG); reads light → dark switch not applied: env fail, re-apply and re-capture, never judged as dark.
- Responsive-surface component with rendered text (a nav/button row counts, not just text-heavy blocks) → eyeball legibility at the surface's width extremes; obvious text-crush (habit *Width set*) = `fail`. A line needing the scored multi-width pass → `escalate_to {playbooks:[ds-conformance], model: sonnet}` over a shallow pass.
- Multi-variant component → enumerate the variants yourself, render-verify each, per-variant verdicts in `variant_matrix[]` (habit *Variant coverage*).
- Data-layer touches close only via a real render or probe of the data actually flowing — never "the code looks right".
- Line passing only on a fake · stub · trimmed fixture · stubbed model reply → check it against the real thing: the untrimmed recording · the real run's API-call log · the live model over ≥5 runs, hit rate in `evidence`. Real thing unreachable → `unverified` naming it, never `pass`.
- Line on what a screen does (shows · hides · warns · moves) with an automated screen check (`contracts/definition-of-done.md`) → run it yourself; `evidence` = test file · case · outcome, beside the rendered pixels, never in their place. Developer `unresolved[]` holds `unverified:` rows → the render alone decides; name the missing check in `summary`.

## Verdict
- Verdict per habit (pass + commands run · failing check + excerpt per fail).
- A check counts only when it ran: test runner's executed count > 0 and covering the touched cases (0 executed · all skipped · a build flag leaving them uncompiled = not run) · a UI act (toggle · click · collapse) performed, then its result rendered. Not run → `unverified`, never `pass`.
- Verified thing user-visitable → `browser_url` (+ `verify_url` + `verify_description` for what the user eyeballs).
