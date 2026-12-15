# productune (`prdt`)

> 오케스트라처럼, 들으면서 곡(제품)을 tune 해 나간다.
> **코드를 잘 알지 못하는 기획자가 프로덕트를 성공적으로 만들 수 있는 도구** —
> Claude Code 위에서 도는 PM 오케스트레이션 시스템. CLI **`prdt`** + Electron **GUI**.

이 저장소는 **코드 전용(code-only) repo**다. PRD·티켓·위키 같은 프로젝트 메타는
별도 git(`.prdt/meta.git`)이 관리하며 여기에 포함되지 않는다 — [메타/코드 분리](#메타코드-분리-v12) 참고.

## 한 장 요약

```
사용자 ─한 문장─▶ prdt-po (오케스트레이터 — 판단·라우팅·git·위키 큐레이션만)
                    │  intent만 담은 [ctx] 디스패치 — 절차는 worker 소유
                    ├─▶ prdt-designer   PRD·UX·브랜드·디자인시스템
                    ├─▶ prdt-developer  구현·리팩터·버그픽스
                    └─▶ prdt-qa         smoke·grill·보안·라이브 검증

lifecycle:  Define → Build → Ship → Retro → idle   (gate 없음 — PO 판단 + 진입 ritual)
지식:       doctrine(철학) + contracts(공유 규율) + persona별 habit/playbook
기억:       docs/_shared/wiki/ — inbox 1줄 append → Retro에서 큐레이션. SQLite FTS(한글) 검색
강제:       hook(주입·재주입·기록)만 기계, 나머지는 prdt doctor(non-blocking lint)
```

핵심 원칙: **PO는 메뉴만, 레시피는 worker** · **Markdown = SoT, DB는 파생물** ·
**강제는 사후·증거 기반** · **산출물이면 ticket, 의식이면 위키 log 1줄**.

## 설치

요구사항: [Claude Code](https://claude.com/claude-code) CLI, `jq`, `python3`.

```bash
packages/core/scripts/install.sh     # idempotent — discipline을 ~/.prdt로 미러, agents·hooks 등록, 소스가 바뀌었으면 node bridge 재빌드
```

## 사용

```bash
prdt                        # PO와 대화 시작 — "OOO 만들고 싶어" 한 문장이면 됨
                            #   (미init 프로젝트면 init: slug·version → 곧바로 PO 진입)
```

```bash
prdt doctor                 # non-blocking lint: state·ticket·wiki·discipline cap
prdt wiki search "질의"     # 위키 검색 (FTS5 trigram, 한글)
prdt wiki reindex|lint      # 파생 index.md 재생성 / 위키 lint
prdt tickets [--ready|--backlog|--version v1|--feature auth]
prdt tickets --link T-NNN   # 그 티켓이 선택된 뷰어를 여는 file:// 링크를 출력 (PO 세션 안에서 부르면 hook이 열어 줌, --no-open이면 링크만)
prdt viewer [TARGET ...]    # 정적 뷰어 재생성 + TARGET(티켓 id·문서 경로)이 선택된 채로 열리는 링크 출력
prdt schedule                # 열린 티켓을 critical path 순으로 잰 다음 발주 순서 — 읽기 전용, 아무것도 쓰지 않음
prdt track open|review|merge|drop T-NNN  # 트랙별 worktree(tracks/T-NNN, branch track/T-NNN) — merge는 테스트 뒤 base로 fast-forward, drop은 폐기, 둘 다 push 안 함
prdt history                # 버전별 티켓 집계 + retro 포인터
prdt wordlist check <파일|->   # UX 문구 금지 목록 검사: 줄:칸: 낱말 → 대체어 (export --format json|lines = 제품 프롬프트용 목록)
prdt settings [set <키> <값>|unset <키>]  # register.*·viewer.auto-open·plan.tier 등 기기 설정 한 곳 (prdt register set도 그대로 동작)
prdt meta log|remote|split  # 메타 git 조작 (v1.2 — 아래 참고)
prdt env check|set|unset|ls|run  # 기기 env 저장소 — 값은 화면·로그에 나오지 않고 이름·설정 여부만 보임
prdt layout check|migrate   # docs 폴더 구조 점검 / 예전 구조 → 제품별 구조 이전 (migrate는 목록만, --apply가 있어야 실제로 옮김)
prdt update                  # 설치판 → 새 버전 + 그 사이 릴리스 노트를 보여준 뒤 pull+재설치 (새 커밋이 없으면 재설치만)
prdt decisions find <낱말…>  # 기록된 결정(결정 티켓·위키 decision 페이지·log.md의 사용자 인용)을 한 줄씩 찾음
prdt dispatch ls|caps|wait|ctx  # 진행 중인 디스패치 · 발주 한도와 현재값 · 한도가 풀릴 때까지 대기 · 티켓의 [ctx] 줄 — 읽기 전용
prdt lanes pause|resume [레인 ...]  # 레인 멈춤/재개를 기록 (레인 이름이 없으면 전부) — prdt schedule이 멈춘 레인을 보여 줌
prdt deploy record|merge|push|promote  # 배포 기록(DEPLOY.md) · 배포 결정 커밋을 main에 반영 + 버전 태그 · Vercel promote — 사용자가 배포에 동의한 뒤에만
prdt usage [--since 7d]      # 이 기기의 prdt 프로젝트 전체 비용 합계
prdt feedback record|list    # 페르소나 행동 불만을 프로젝트를 넘어 패턴별로 집계
prdt resource ls|sweep       # 에이전트가 띄운 서버·VM 같은 기기 자원 표시 보기 / 프로젝트가 사라진 표시 정리
prdt attest prepush --blocks-main yes|no --hotfix-escape yes|no --reason "..."  # 남의 pre-push hook을 사람이 읽은 결과를 그 hook의 sha256에 고정 — doctor가 참고
prdt canon-seen check|reviewed  # 설치된 규율이 바뀐 뒤 다시 볼 override 줄 / 검토 완료 기록 (알림 멈춤)
```

프로젝트 측 구조(prdt가 관리하는 프로젝트에 생기는 것들):

```
.prdt/                      # po-state.json · config.json · meta.git(메타 저장소) · index.db(파생)
docs/
├── _shared/                # 프로젝트 공용 — design.md · features/ · wiki/ · tickets/backlog/
│   └── wiki/               # decision-- · fact-- · learning-- · feature-- · term-- (inbox.md · log.md)
└── <product>/              # 제품마다 하나 (첫 제품 = 프로젝트 slug)
    ├── prd/PRD.md          # PRD 작업 문서 = 상주 head + 열린 버전 섹션 하나 (경로 고정)
    │   └── versions/v<N>.<m>.md    # 닫힌 버전 섹션 — close 때 파일 하나로 물러남 (T-657)
    ├── tickets/<version>/T-NNN.md  # ticket-lite (전역 id · 3값 status)
    │   └── backlog/        # backlog = version 없는 ticket (승격 = git mv)
    ├── artifacts/<version>/<slug>.<ext>  # 사용자 리뷰 산출물, 제품마다 manifest.json 1개
    └── wiki/               # retro--v<N>.<m>.md
```

## 개발 (이 repo)

pnpm workspace + turbo 모노레포. Node 20+, `pnpm@10`.

```bash
pnpm install
pnpm dev          # GUI 개발 서버 (vite — @productune/gui)
pnpm test         # 전체 테스트 (turbo run test — core·gui vitest)
pnpm build        # 전체 빌드
pnpm lint         # locale 키 체크 등
packages/core/scripts/prdt menus  # playbook frontmatter → 각 _index.md 메뉴 재생성 (이 checkout 대상, install.sh는 설치본에 매번 다시 돌림)
prdt cases plan|run|record|accept  # 규율 문구 diff의 재현 케이스: 고를 케이스 · 격리 세션 실행 · 채점 기록 · 후보 케이스 승인
```

```
packages/core/                # discipline + CLI + hooks + core 라이브러리(TS)
├── doctrine.md               # 빌드 철학 (전 페르소나 주입)
├── discipline/               # contracts.md + {po,designer,developer,qa}/{habit.md,playbooks/}
├── agents/prdt-*.md          # thin pointer (주입 실패 시 self-load)
├── scripts/                  # prdt CLI(python) · hooks/ · install.sh · statusline
└── src/                      # git-workflow(meta split 등) core API — GUI가 사용
packages/gui/                 # Electron GUI (vite + react + vitest, smoke는 playwright)
```

GUI 단독 명령: `pnpm --filter @productune/gui smoke`(playwright smoke),
`... dist:mac`(mac DMG 패키징).

## 메타/코드 분리 (v1.2)

v1.2부터 한 워킹트리를 **두 git이 나눠 관리**한다(two-git / one-worktree):

- **코드 repo**(이 저장소, 프로젝트 루트 아래 `code/`의 `.git`) — 제품 코드만. v1.3부터 물리 분리라
  코드 repo의 `.gitignore`에 메타 경로를 막는 managed 블록은 없다(폐기됨) — 메타 워킹트리(프로젝트 루트)에
  코드 `.gitignore`가 없어서 필요 없다.
- **메타 repo**(`.prdt/meta.git`) — allowlist 경로만 추적한다: `.prdt`, `docs/_shared`, `docs/<product>`
  (제품마다), `docs/design.md`·`docs/features`·`docs/wiki` 같은 예전 구조 경로 등. 코드 디렉터리는 제외.
  `prdt meta log|remote|split`으로 조작하며, 커밋은 PO가 자동으로 쌓는다.

그래서 이 repo를 clone하면 `docs/` 메타 문서가 없는 게 정상이다 — 설계 문서·티켓·위키는
메타 repo 소유이고, 이 README는 코드 repo 단독으로 완결되도록 쓰였다.
