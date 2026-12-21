# 위키 제목 알림 연결표 (T-1769)

- 작업 순간의 입력이 행의 트리거에 맞으면 훅 한 줄이 그 행의 위키 청크 주소를 3개까지 알린다 (`[prdt wiki]`). 청크 내용은 싣지 않는다. 같은 주소는 세션에 한 번만 알린다.
- 순간: 발주 시작 (PO 를 뺀 페르소나: `[ctx].change_meta.files` · 티켓 `feature:`) · 파일 쓰기 (`path` · `text`) · Bash 명령 (`cmd`) · PO 티켓 쓰기 (`feature`) · PO 단계 이동 (`stage`).
- 칸: `kind` = path (저장소 기준 상대 경로, 대소문자 무시 glob: `**/` 앞 폴더 아무거나 · `*` 한 폴더 안) · feature · stage · slug (`[ctx].slug` 부분 일치) · text (쓰는 글 부분 일치) · cmd (명령 줄의 단순 명령 하나에 대한 glob: `;` `&` `|` `(` `)` 줄바꿈으로 나눈 각 명령을 쓴 그대로, 앞의 `VAR=값` 을 뗀 모양, 실행기 npx · bunx · pnpx · pnpm · yarn · npm run 을 뗀 모양으로 맞춘다. `playwright*` 는 `cd packages/gui && npx playwright test` 에 맞고 `git log --grep playwright` 에는 안 맞는다). 트리거 여럿은 `\|` 로 잇는다. `where` = cmd 행만: 명령을 도는 폴더 (작업 폴더가 그 아래이거나 명령이 그 경로를 이름 댐). `addresses` = 위키 청크 주소 (`prefix/{a,b}` 묶음, 기기 위키는 `machine:`). `record` = 행의 근거 (규칙 # 또는 사례 id). 근거 없는 행은 두지 않는다.
- 순위: 더 긴 트리거 먼저, 같으면 청크 제목 · 이름 낱말이 입력과 겹치는 수. 표에 없는 주소는 알리지 않는다. `prdt wiki lint` 가 풀리지 않는 주소를 경고한다.
- 출처: v1.18 `wiki-rule-slots.md` 1절 `if:` 조건, 설계 `docs/productune/artifacts/v1.19/wiki-title-notice-design.md` 6절.

| kind | trigger | where | addresses | record |
|---|---|---|---|---|
| path | `**/.prdt/overrides/**` | - | `fact--v1.17-tooling/empty-override-file-injected` | #56 |
| path | `packages/gui/src/**/*gate*.test.*\|**/auth-route*.test.*\|**/urlRoute*.test.*\|**/webview-nav-guard*.test.*\|**/escapeHatch*.test.*\|**/todoAuthIntent*.test.*\|**/todo-item*.test.*` | - | `fact--url-routing-auth` | #33 #88 |
| path | `**/packages/*/test/**` | - | `fact--test-suite/{run-basics-v110,fixtures-v115,tmpdir-realpath-v111,doctor-tests-v110,prdtcall-loader-pitfalls}` | #16 #55 #61 #62 #66 |
| path | `**/packages/core/test/**` | - | `fact--discipline-editing/pins-hold-rules` | #13 #43 #44 |
| path | `**/render.mjs` | - | `fact--static-viewer/interaction-tests-v110` | #67 |
| path | `**/scripts/hooks/**` | - | `fact--claude-hooks/{additionalcontext-size-cap,python-fullmatch,repo-text-safe-label,userpromptsubmit-default-30s}` | #48 #50 #51 #58 |
| path | `**/packages/core/discipline/**` | - | `fact--discipline-editing/hot-to-cold-move-tests` | #59 |
| path | `docs/*/artifacts/**/*.html` | - | `fact--ds-craft/screen-set-build` | #46 |
| path | `packages/viewer/**/*.mjs\|packages/viewer/**/*.js` | - | `fact--static-viewer/tests-verification-v113` | C-069 |
| slug | `execvp` | - | `fact--v1.13-tooling/claude-run-wrapper` | #49 |
| stage | `ship` | - | `fact--test-suite/run-v112` | #7 |
| text | `product_dir_name\|PRODUCT_RESERVED_NAMES` | - | `fact--v1.14-tooling/product-dir-name-copies` | #68 |
| text | `META_EXCLUDE` | - | `feature--meta-split` | #72 |
| cmd | `playwright*\|node *playwright*` | `packages/gui` | `fact--test-suite/{playwright-gui-v110,playwright-direct-render}` | #64 #65 |
| cmd | `*--testTimeout*` | - | `fact--cli-pty-testing/hook-timeout-knob` | #60 |
| cmd | `pnpm lint*` | `packages/core` | `fact--test-suite/core-typecheck-dod` | #98 |
| cmd | `vitest*` | `packages/gui` | `fact--test-suite/shared-checkout-worktree` | #17 |
| cmd | `*PRDT_DISCIPLINE=*prdt doctor*` | - | `fact--discipline-editing/source-tree-silences-drift` | #38 |
| cmd | `claude -p*` | - | `machine:fact--claude-code-host-runs` | #31 |
| cmd | `curl *vercel.app*` | - | `machine:fact--claude-code-host-runs` | #20 |
| cmd | `prdt env run*` | - | `term--machine-scope` | #74 |
