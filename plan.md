# gilhyeon.com — 개인 프로필 사이트(블로그폴리오) 구현 계획 v3

> 작성일: 2026-09-30 · v2: 보안·운영 수정 지시 반영 · **v3: 콘텐츠를 DB 기반으로 전환하고 사이트 내 관리자 에디터 추가(사용자 결정 "3번 방향")**
> 이 문서는 단계별 구현의 기준 문서입니다. **승인은 계획 승인이며 구현 시작이 아닙니다.** 구현은 사용자가 "구현 시작"을 별도로 지시할 때 P0부터 진행합니다.
> 2026-09-30 계획 승인 및 구현 시작. 실제 설치 버전은 `README.md`에 기록한다.
> 표기: `가정:` = 공식 문서로 확인하지 못한 추정. `[확인 2026-09-30]` = 공식 문서 확인(§14).

---

## 0. v3에서 달라진 핵심 (먼저 읽기)

| 항목 | v2 | v3 |
|---|---|---|
| 콘텐츠 저장 | 저장소의 MDX 파일, git push로 배포 | **Supabase DB**(`posts`, `projects`, `site_content`, `media`). 사이트 안 `/admin`에서 작성·수정·발행 |
| 본문 형식 | MDX(JSX 컴포넌트) | **Markdown + 확장 디렉티브**(`:::callout`, `::youtube`, 수식, 코드 하이라이트). 임의 JSX는 받지 않음 → 런타임 코드 실행 없음 |
| 컴파일 시점 | 빌드 타임(`@next/mdx`) | **저장 시점** 서버 액션에서 `unified`로 HTML·목차·읽기시간 생성 후 DB 저장. 함수형 remark/rehype 플러그인 사용 가능(Turbopack 문자열 제약 무관) |
| 공개 페이지 렌더 | 완전 정적 | **ISR + 저장 시 on-demand 재검증**(`revalidatePath`) |
| 관리자 기능 | 방명록 숨김/삭제만 | 대시보드, 글·프로젝트·소개·홈 카드 편집, 이미지 업로드, 초안 미리보기, 휴지통, 방명록 모더레이션 콘솔, **사용자 차단** |
| DB 장애 시 | 정적 본문은 항상 표시 | **캐시된 페이지는 계속 표시**되지만 캐시에 없는 페이지는 오류 페이지. 정적 보장이 약해짐(§13.1) |
| 마일스톤 | 정적 먼저 → DB 나중 | **DB·인증·관리자 게이트가 P1**로 앞당겨짐 |

받아들인 트레이드오프(사용자 결정): 작업량 증가(에디터·업로드·권한), 빌드 타임 정적 보장 상실, DB 의존도 상승. 대신 브라우저만으로 모든 콘텐츠를 관리할 수 있다.

---

## 1. 개요

### 1.1 목표
- 이길현(GILHYEON LEE, 인공지능학과 학부생)의 **gilhyeon.com**에 올릴 "프로필 + 블로그 + 방명록" 사이트. 레퍼런스 braydoncoyer.dev의 구성·기능 아이디어만 참고, 비주얼·카피·이미지는 새로 제작.
- 운영비는 **무료 티어 사용량 범위 내**(도메인 제외). 한도 §11.5.
- **콘텐츠는 사이트 `/admin`에서 브라우저로 작성·수정·발행**한다. 저장 즉시 공개 페이지가 갱신된다(재배포 불필요).

### 1.2 범위
| 구분 | 포함 |
|---|---|
| **MVP (P0~P6)** | 홈, About, Blog(Markdown+디렉티브·태그·조회수·목차·코드 하이라이트·RSS), Projects, Guestbook(GitHub/Google 로그인, 작성 제한), **관리자 영역**(글·프로젝트·소개·홈 카드·사진 편집, 이미지 업로드, 초안·미리보기·휴지통, 방명록 모더레이션·차단, 대시보드), 다크모드, 반응형, SEO, 접근성, 도메인 |
| **2차 (P7~)** | Toolbox, Changelog, Stats(각각 관리자 에디터 포함), 링크 미리보기, 한/영 전환, 글 리액션, slug 변경 리다이렉트 이력, 글 버전 기록, 예약 발행 |
| **제외 (결정됨)** | 뉴스레터, Speaking, 미팅 예약, Products/Connections/Links, 방문자 댓글(방명록만) |

### 1.3 사용자 결정 사항
한국어 기본 · 방명록 카드 그리드 · 뉴스레터 제외 · 보유 자료(사진, 프로젝트 목록) · **콘텐츠 DB + 사이트 내 에디터(3번)** · **본문 형식 Markdown + 디렉티브** · **에디터 CodeMirror** · **컬러 팔레트 A**(2026-09-30 구현 시작 시 확정). 표시 이름·커피챗 링크·홈 블로그 개수·도메인 등록기관·실제 문안은 미결정(§13.2).

### 1.4 레퍼런스 실사 차이 (v2와 동일, 요약)
홈 블로그 3개(레퍼런스 4개) · 푸터 3그룹 차용 · 블로그 목록은 태그 칩+조회수+읽기시간 · 방명록은 카드 그리드(레퍼런스 캔버스형) · 리액션·Toolbox·Changelog·Stats는 2차 · 뉴스레터 제외.

---

## 2. 정보 구조 (IA)

### 2.1 라우트와 렌더링·캐시 경계

공용 레이아웃(`layout.tsx`, 헤더, 푸터)은 **cookies()/headers()를 호출하지 않는다**. 로그인 상태는 `/guestbook`과 `/admin` 내부에서만 표시한다.

| 라우트 | 빌드 시 | 요청 시 (DB) | 캐시 | 갱신 | 단계 |
|---|---|---|---|---|---|
| `/` | 없음(빌드 중 DB 실패 시 fallback 셸을 캐시) | `site_content`(히어로·현재·스택·사진), 최신 공개 글 3 + 조회수 일괄, 방명록 공개 미리보기 3 + 공개 개수 — 모두 **쿠키 없는 publishable 클라이언트** | ISR `revalidate = 300` | 5분 경과 / 관리자 저장·방명록 액션의 `revalidatePath('/')` | P4 |
| `/about` | 없음 | `site_content`(intro_html, timeline, interests) | ISR 3600 | 저장 시 재검증 | P4 |
| `/blog` | 없음 | 공개 글 목록·태그 집계 + 조회수 일괄(1쿼리) | ISR 300 | 저장 시 재검증 | P3 |
| `/blog/[slug]` | `generateStaticParams`: DB 성공 시 공개 slug 목록, 실패 시 `[]` | `posts` 1행(`content_html`, `toc`) | ISR 3600, `dynamicParams = true`(첫 요청 시 생성). 미존재·미공개 → `notFound()` | 저장·발행·삭제 시 `revalidatePath('/blog/<slug>')` | P3 |
| `/projects`, `/projects/[slug]` | 동일 방식 | `projects` | ISR 3600 | 저장 시 재검증 | P4 |
| `/guestbook` | — | 세션, 목록(사용자 JWT), 관리자 여부 | `force-dynamic`, `private, no-store` | 매 요청 | P5 |
| `/admin/**` | — | `getUser()` + `is_admin()` 필수. 비로그인 → `/admin/login`, 로그인했지만 비관리자 → 404 | `force-dynamic`, `private, no-store` | 매 요청 | P1~P5 |
| `/admin/preview/post/[id]` 등 | — | 초안 포함 렌더(관리자만) | no-store | — | P2 |
| `/auth/callback`, `/auth/signout` | — | 세션 교환/해제 | no-store | — | P1 |
| `/api/views/[slug]` GET / POST | — | `post_views` 읽기 / `record_view` RPC(secret key) | `s-maxage=60` / no-store | — | P3 |
| `/api/cron/daily` | — | keepalive + 정리 RPC + 주간 백업 | no-store | 1일 1회 | P1, P6 |
| `/rss.xml`, `/sitemap.xml`, `/robots.txt` | — | 공개 글·프로젝트 | ISR 3600 | 저장 시 재검증 | P3 |
| `/blog/[slug]/opengraph-image` | — | `posts` 제목·설명 | ISR 3600 | 저장 시 재검증 | P6 |
| `/toolbox`, `/changelog`, `/stats` | 2차 | — | — | — | P7+ |

- **on-demand 재검증 규칙**: 콘텐츠 저장 서버 액션이 영향 경로를 `revalidatePath`로 즉시 만료. 글 저장 → `/`, `/blog`, `/blog/<slug>`, `/rss.xml`, `/sitemap.xml`, OG. 프로젝트 저장 → `/`, `/projects`, `/projects/<slug>`, `/sitemap.xml`. 사이트 콘텐츠 저장 → `/`, `/about`. 방명록 숨김/삭제/작성 → `/`, `/guestbook`. 경로 목록은 `lib/content/revalidate.ts` 한 곳에서 관리.
- **DB 장애 시**: ISR 재생성 중 오류가 나면 Next는 **마지막 성공 캐시를 계속 제공**한다(가정: Vercel ISR 기본 동작, P3d에서 실제 확인). 캐시가 없는 페이지(첫 요청·재배포 직후)는 `error.tsx`("잠시 후 다시 시도")를 보인다. 홈·목록의 동적 카드는 `try/catch`로 부분 fallback. **조회수·방명록 개수를 0으로 표시하지 않는다.**
- Supabase 대시보드에서 직접 데이터를 바꾼 경우 재검증이 일어나지 않으므로 ISR 주기(5분/1시간) 후 반영. 즉시 반영은 `/admin`의 "캐시 새로고침" 버튼(모든 공개 경로 `revalidatePath`).

### 2.2 상단 내비게이션 / 2.3 푸터
v2와 동일: `홈 · 소개 · 블로그 · 프로젝트 · 방명록` + GitHub·이메일·테마 토글. 푸터 3그룹(둘러보기 / 더 보기 / 연락). `/admin` 링크는 내비·푸터에 **노출하지 않는다**(URL 직접 접근, 방명록 로그인 후 관리자에게만 "관리" 링크 표시).

### 2.4 관리자 영역 `/admin`
| 경로 | 화면 |
|---|---|
| `/admin` | 대시보드: 공개/초안 글 수, 총 조회수, 조회수 상위 5, 최근 방명록 5(숨김 포함), 숨김·차단 수, "캐시 새로고침", 마지막 크론 실행 시각 |
| `/admin/login` | 비로그인 시 GitHub/Google 버튼(로그인 후 `/admin`으로) |
| `/admin/posts` | 글 목록(상태 필터 전체/공개/초안/휴지통, 제목 검색, 정렬), 새 글, 행별 발행/초안 전환·미리보기·휴지통 |
| `/admin/posts/new`, `/admin/posts/[id]` | **에디터**(§8A) |
| `/admin/projects`, `/admin/projects/[id]` | 프로젝트 목록·에디터(요약·기술·링크·썸네일·본문 Markdown 선택) |
| `/admin/site` | 탭: 히어로 문구 / 소개(intro Markdown) / 타임라인(행 추가·순서) / 관심 분야 / 현재(Now) 카드 / 스택 아이콘 / 사진 스트립(업로드·순서·alt 필수) |
| `/admin/media` | 업로드된 이미지 목록, 사용 여부, 삭제 |
| `/admin/guestbook` | 모더레이션 콘솔(§8.5): 필터(전체/공개/숨김/차단 사용자), 숨기기·복원·삭제, **사용자 차단/해제**, 사용자별 글 일괄 숨김 |
| `/admin/trash` | 휴지통(글·프로젝트): 복원·영구 삭제 |

---

## 3. 페이지별 설계 (공개)

### 3.1 홈 `/`
| # | 섹션 | 데이터 | 편집 위치 | 장애 시 |
|---|---|---|---|---|
| 1 | 히어로 | `site_content.hero`(인사말·소개 2문장·프로필 이미지) | `/admin/site` 히어로 | 코드 기본값(`site-config.ts`) |
| 2 | 사진 스트립 | `site_content.photos[]`(media id, alt, rotate) | `/admin/site` 사진 | 숨김 |
| 3 | 벤토 | `AboutCard`(intro 요약), `NowCard`(`site_content.now`), `StackCard`(`site_content.stack`), `ConnectCard`(코드 상수) | `/admin/site` | 코드 기본값 |
| 4 | 최신 글 3 | `posts` 공개 + `post_views` | `/admin/posts` | 섹션 "잠시 불러올 수 없어요" |
| 5 | My Site | `GuestbookCard`(공개 3 + 개수), `ProjectsCard`(featured) | — | 카드 fallback |
| 6 | CTA 밴드 | 코드 상수 | — | 영향 없음 |

### 3.2 About `/about`
`intro_html`(Markdown 컴파일 결과) → `Interests` → `Timeline` → `ContactStrip`. 전부 `site_content`.

### 3.3 Blog
- 목록: `FeaturedPosts`(featured 최대 2) → `TagFilter`(칩, `?tag=`, 클라이언트) → `PostList`(제목·설명·날짜·읽기시간·조회수).
- 상세: `PostHeader` → 2컬럼(`<article>`에 저장된 `content_html` 삽입 / `TableOfContents`(저장된 `toc`)) → `PostFooter`(이전/다음 공개 글). 클라이언트 아일랜드: `CodeBlockEnhancer`(복사 버튼 주입), `TableOfContents`, `LiteYouTube`(디렉티브 플레이스홀더 하이드레이션), `ViewCounter`.
- 관리자에게 "편집" 플로팅 버튼: 클라이언트 컴포넌트가 로그인 시 저장된 `sessionStorage` 힌트로만 표시(정적 캐시 오염 방지). 진짜 권한은 `/admin`에서 재검증.

### 3.4 Projects
카드(썸네일/플레이스홀더, 제목, 요약, 기술 칩, GitHub·Demo·글 링크), 유형 필터. `content_html`이 있는 프로젝트만 상세 페이지.

### 3.5 Guestbook — v2와 동일(§8).

---

## 4. 디자인 시스템 (v2와 동일, 팔레트 미확정)
플랫·컬러풀, 1px 보더 카드, 라운드 24px, 후보 팔레트 A/B/C(OKLCH 토큰), Pretendard + JetBrains Mono, 벤토 12/6/1, `next-themes`, `motion` LazyMotion, reduced-motion 준수. **관리자 화면**은 같은 토큰을 쓰되 밀도 높은 "도구" 레이아웃(사이드바 + 콘텐츠). shadcn에서 Input/Textarea/Select/Switch/Tabs/Table/Dialog 추가.

---

## 5. 기술 스택

| 영역 | 선택 | 대안 | 이유 |
|---|---|---|---|
| 프레임워크 | **Next.js 16 (App Router) + TypeScript**, P0에서 정확 버전 lockfile 고정 [확인: 16.3.x, `proxy.ts`, `next lint` 제거, async params] | Astro | 동적 관리자 영역·ISR·서버 액션 필요 |
| Node | **24.x** 로컬·CI·Vercel 통일 [확인] | — | — |
| 스타일 | Tailwind v4 + shadcn/ui | — | — |
| **본문 컴파일(런타임)** | **`unified` 파이프라인**: `remark-parse` → `remark-gfm` → `remark-math` → `remark-directive` + 자체 디렉티브 핸들러(callout/youtube/figure) → `remark-rehype` → `rehype-slug` → `rehype-autolink-headings` → `rehype-katex` → `rehype-pretty-code`(shiki, 언어 제한 번들) → 자체 `rehype-image-dims`(media 테이블 조회) → `@stefanprobst/rehype-extract-toc` → `rehype-sanitize`(허용 목록 확장: class·data-*·KaTeX 태그) → `rehype-stringify` | `@mdx-js/mdx` `compile`+`run` 런타임 MDX | MDX는 저장된 문자열을 JS로 평가(`new Function`)해야 하고 임의 JSX가 XSS·권한 상승 경로가 됨. Markdown+디렉티브는 HTML만 생성하므로 sanitize 가능. `@next/mdx`는 빌드 타임 전용이라 DB 콘텐츠에 사용 불가 |
| raw HTML | **비허용**(`rehype-raw` 미사용) | — | 필요 컴포넌트는 디렉티브로 |
| 코드 하이라이트 | `shiki` `createHighlighterCore` + 언어 12개(python, ts, js, tsx, bash, json, yaml, sql, markdown, html, css, text), 테마 2개 CSS 변수 | 전체 번들 | 서버 함수 콜드스타트·번들 크기 제한. 하이라이터는 모듈 싱글턴 |
| 에디터 | **CodeMirror 6**(`@codemirror/lang-markdown`, `@uiw/react-codemirror`) + 서버 액션 미리보기(디바운스 800ms) + 툴바 | Tiptap(WYSIWYG), 순수 textarea | Markdown 소스가 진실이라 텍스트 에디터가 맞음. WYSIWYG↔Markdown 왕복 손실 회피 |
| 이미지 | **Supabase Storage** 버킷 `media`(공개 읽기), 업로드는 브라우저 → Storage(사용자 JWT, RLS `is_admin()`), 서버 액션이 `image-size`로 크기 기록 → `media` 테이블 | Vercel Blob(유료), 레포 커밋 | 무료 1GB [확인], RLS로 관리자만 쓰기 |
| **DB/인증** | Supabase(Postgres + Auth + RLS), `@supabase/ssr`, publishable/secret 키 [확인] | Neon + Auth.js | v2 §5.1 동일 결론 + Storage·RLS로 관리자 쓰기 경계 |
| 폼/변경 | Server Actions + `zod` + `useActionState` | — | — |
| 기타 | `next-themes`, `motion`, `lucide-react`, `simple-icons`, Vercel Web Analytics, npm, ESLint flat + Prettier, Playwright + axe, `tests/db` | — | — |

**npm scripts**
```json
{ "dev": "next dev", "build": "next build", "start": "next start",
  "lint": "eslint .", "typecheck": "tsc --noEmit",
  "check": "npm run lint && npm run typecheck && npm run build",
  "test:unit": "node --test tests/unit/*.test.mjs",
  "test:e2e": "playwright test", "test:db": "node --test tests/db/*.test.mjs",
  "db:types": "supabase gen types typescript --project-id $SUPABASE_PROJECT_REF > src/lib/supabase/types.ts" }
```

---

## 6. 디렉터리 구조

```
gilhyeon_com/
├─ plan.md  README.md  .env.example  .nvmrc(24)  .gitattributes
├─ next.config.ts   # images.remotePatterns: <ref>.supabase.co/storage/v1/object/public/**, 아바타 호스트
├─ eslint.config.mjs  vercel.json(crons)  playwright.config.ts
├─ supabase/
│  ├─ migrations/0001_init.sql          # §7 전체
│  ├─ migrations/0002_storage.sql       # 버킷·storage.objects 정책
│  ├─ seed/site_content.seed.sql        # 홈·소개 기본값(플레이스홀더 문구)
│  └─ README.md                          # 적용·백업·복구·관리자 등록
├─ scripts/import-markdown.mjs           # 로컬 .md 일괄 → posts 초안 (선택)
├─ tests/unit/(markdown-compile)  tests/e2e/  tests/db/(rls, content-rls, guestbook-write, views)  tests/manual/(oauth, storage-policy).md
├─ src/
│  ├─ proxy.ts        # matcher: ['/guestbook/:path*','/auth/:path*','/admin/:path*']
│  ├─ app/
│  │  ├─ layout.tsx  page.tsx  error.tsx  not-found.tsx  globals.css
│  │  ├─ about/  blog/  blog/[slug]/(page, opengraph-image)  projects/  projects/[slug]/
│  │  ├─ guestbook/(page, actions.ts)
│  │  ├─ admin/
│  │  │  ├─ layout.tsx                 # 관리자 게이트(getUser + is_admin) + 사이드바
│  │  │  ├─ page.tsx  login/page.tsx
│  │  │  ├─ posts/(page, new/page, [id]/page, actions.ts)
│  │  │  ├─ projects/(...)  site/(page, actions.ts)  media/(...)  guestbook/(page, actions.ts)  trash/
│  │  │  └─ preview/post/[id]/page.tsx  preview/project/[id]/page.tsx
│  │  ├─ auth/callback/route.ts  auth/signout/route.ts
│  │  ├─ rss.xml/route.ts  sitemap.ts  robots.ts  opengraph-image.tsx
│  │  └─ api/views/[slug]/route.ts  api/cron/daily/route.ts
│  ├─ components/ ui/ layout/ home/ blog/(CodeBlockEnhancer·TableOfContents·LiteYouTube·ViewCounter는 client) projects/ guestbook/ about/
│  │  └─ admin/ (Sidebar, MarkdownEditor(client), PreviewPane, MetaForm, TagInput, ImageUploader(client), MediaPicker, TimelineEditor, PhotoStripEditor, ConfirmInline, DataTable)
│  ├─ lib/
│  │  ├─ markdown/ compile.ts(서버 전용)  directives.ts  rehype-image-dims.ts  sanitize-schema.ts  highlighter.ts
│  │  ├─ content/ posts.ts  projects.ts  site.ts  (읽기 쿼리, 쿠키 없는 클라이언트, 명시 컬럼)  revalidate.ts
│  │  ├─ admin/ guard.ts(requireAdmin)  slug.ts  schemas.ts(zod)  media.ts
│  │  ├─ supabase/ browser.ts  server.ts  public.ts  admin.ts(secret, /api/views·cron만)  proxy.ts  types.ts
│  │  ├─ guestbook/ moderation.ts  errors.ts  cursor.ts
│  │  ├─ views/ visitor-hash.ts
│  │  ├─ site-config.ts(이름·링크·내비·fallback 문구)  site-url.ts  utils.ts
│  └─ styles/tokens.css
└─ .github/workflows/ci.yml
```

---

## 7. 데이터 모델 — `supabase/migrations/0001_init.sql`

### 7.1 원칙 (v2 유지 + 콘텐츠 추가)
- 공개 API 노출 스키마는 `public`만. 이력·제한·관리자·차단 목록은 `private`. 함수 기본 EXECUTE 제거 후 필요한 역할에만 부여 [확인].
- **관리자 = `private.admins(user_id uuid)` 단일 기준.** `public.is_admin()`(security definer, `search_path=''`)이 RLS·서버 게이트·Storage 정책에 공통 사용.
- **콘텐츠 테이블 쓰기 = 관리자 JWT + RLS `is_admin()`.** 서비스 롤을 콘텐츠 경로에 쓰지 않는다. 컴파일된 HTML은 서버 액션이 생성해 함께 저장한다(관리자가 Data API로 직접 쓰면 HTML이 갱신되지 않으나 관리자 본인만 가능하므로 허용, README에 "대시보드에서 본문 편집 금지" 안내).
- 방명록·조회수는 v2 설계 그대로(§7.6~7.7) + **차단 사용자 검사** 추가.

### 7.2 공통·관리자
```sql
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
revoke execute on all functions in schema public from public, anon, authenticated;
alter default privileges in schema public  revoke execute on functions from public, anon, authenticated;
alter default privileges in schema private revoke execute on functions from public, anon, authenticated;

create table private.admins (user_id uuid primary key references auth.users(id) on delete cascade, note text, created_at timestamptz not null default now());
create function public.is_admin() returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from private.admins a where a.user_id = (select auth.uid()));
$$;
revoke execute on function public.is_admin() from public, anon;
grant  execute on function public.is_admin() to authenticated;

create function public.set_updated_at() returns trigger language plpgsql set search_path = '' as $$
begin new.updated_at := now(); return new; end $$;
```

### 7.3 콘텐츠 테이블
```sql
create table public.media (
  id          uuid primary key default gen_random_uuid(),
  path        text not null unique,             -- 'uploads/2026/09/<uuid>.png'
  url         text not null,
  width       int, height int, bytes int, mime text,
  alt_default text,
  created_at  timestamptz not null default now()
);

create table public.posts (
  id              uuid primary key default gen_random_uuid(),
  slug            text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) <= 80),
  title           text not null check (char_length(title) between 1 and 120),
  description     text not null default '' check (char_length(description) <= 200),
  content_md      text not null default '',
  content_html    text not null default '',     -- 서버 액션이 컴파일·sanitize한 결과
  toc             jsonb not null default '[]',
  reading_minutes int  not null default 1,
  tags            text[] not null default '{}' check (cardinality(tags) <= 5),
  lang            text not null default 'ko' check (lang in ('ko','en')),
  featured        boolean not null default false,
  status          text not null default 'draft' check (status in ('draft','published')),
  published_at    timestamptz,
  cover_media_id  uuid references public.media(id) on delete set null,
  deleted_at      timestamptz,                  -- 휴지통(soft delete)
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index posts_public on public.posts (published_at desc) where status = 'published' and deleted_at is null;
create index posts_tags on public.posts using gin (tags);
create trigger posts_updated before update on public.posts for each row execute function public.set_updated_at();

create table public.projects (
  id            uuid primary key default gen_random_uuid(),
  slug          text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) <= 80),
  title         text not null, summary text not null default '',
  content_md    text not null default '', content_html text not null default '', toc jsonb not null default '[]',
  type          text not null default 'ai' check (type in ('ai','web','other')),
  tech          text[] not null default '{}',
  links         jsonb not null default '{}',    -- {github, demo, post}
  thumbnail_media_id uuid references public.media(id) on delete set null,
  featured      boolean not null default false,
  work_status   text not null default 'done' check (work_status in ('done','wip','archived')),
  status        text not null default 'draft' check (status in ('draft','published')),
  sort_date     date not null default current_date,
  deleted_at    timestamptz, created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create trigger projects_updated before update on public.projects for each row execute function public.set_updated_at();

create table public.site_content (
  key        text primary key check (key in ('hero','intro','timeline','interests','now','stack','photos')),
  data       jsonb not null,                    -- 키별 스키마는 zod(lib/admin/schemas.ts)로 서버 검증
  updated_at timestamptz not null default now()
);
create trigger site_content_updated before update on public.site_content for each row execute function public.set_updated_at();
```
`site_content.data`: `hero {greeting, intro[2], avatar_media_id}` · `intro {md, html}` · `timeline [{period, title, description, tags[]}]` · `interests [{label, icon}]` · `now {items[]}` · `stack [{key, label}]` · `photos [{media_id, alt, rotate}]`.

### 7.4 콘텐츠 권한
```sql
alter table public.media        enable row level security;
alter table public.posts        enable row level security;
alter table public.projects     enable row level security;
alter table public.site_content enable row level security;
revoke all on table public.media, public.posts, public.projects, public.site_content from public, anon, authenticated;
grant select on table public.media, public.posts, public.projects, public.site_content to anon, authenticated;
grant insert, update, delete on table public.posts, public.projects, public.media to authenticated;
grant insert, update         on table public.site_content to authenticated;

-- 읽기: anon 정책과 authenticated 정책을 분리(anon은 is_admin 실행 권한이 없음)
create policy "posts_read_anon" on public.posts for select to anon
  using (status = 'published' and deleted_at is null and published_at <= now());
create policy "posts_read_auth" on public.posts for select to authenticated
  using ((status = 'published' and deleted_at is null and published_at <= now()) or public.is_admin());
create policy "projects_read_anon" on public.projects for select to anon
  using (status = 'published' and deleted_at is null);
create policy "projects_read_auth" on public.projects for select to authenticated
  using ((status = 'published' and deleted_at is null) or public.is_admin());
create policy "site_read"  on public.site_content for select to anon, authenticated using (true);
create policy "media_read" on public.media        for select to anon, authenticated using (true);

-- 쓰기: 관리자만
create policy "posts_insert"    on public.posts    for insert to authenticated with check (public.is_admin());
create policy "posts_update"    on public.posts    for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "posts_delete"    on public.posts    for delete to authenticated using (public.is_admin());
-- projects, media 동일 3정책; site_content는 insert/update 2정책
```
- 익명 공개 응답에 `content_md`가 포함되지 않도록 공개 읽기 쿼리는 **명시 컬럼 선택**(`content_md`는 관리자 화면에서만). 가정: 컬럼 단위 GRANT는 `select=*`를 깨뜨려 운영 실수를 늘리므로 쿼리 규약 + e2e(응답에 `content_md` 부재)로 관리.

### 7.5 Storage — `0002_storage.sql` [확인: storage.objects RLS]
```sql
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('media', 'media', true, 5242880, array['image/png','image/jpeg','image/webp','image/gif','image/avif'])
on conflict (id) do nothing;   -- 가정: 컬럼명·public 버킷 GET은 정책 없이 허용(P2d에서 확인)
insert into storage.buckets (id, name, public) values ('backups', 'backups', false) on conflict (id) do nothing;

create policy "media_admin_insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'media' and public.is_admin() and (storage.foldername(name))[1] = 'uploads');
create policy "media_admin_update" on storage.objects for update to authenticated using (bucket_id = 'media' and public.is_admin());
create policy "media_admin_delete" on storage.objects for delete to authenticated using (bucket_id = 'media' and public.is_admin());
create policy "media_admin_list"   on storage.objects for select to authenticated using (bucket_id = 'media' and public.is_admin());
create policy "backups_admin_read" on storage.objects for select to authenticated using (bucket_id = 'backups' and public.is_admin());
-- backups 쓰기는 크론(secret key, RLS 우회)만
```

### 7.6 방명록 (v2 §7.3 유지 + 차단)
`public.guestbook`, `public.guestbook_public` 뷰, `private.guestbook_writes`, RLS(select 공개 or 관리자 / delete 소유자 or 관리자), `guestbook_create` RPC(인증·길이·링크·색상·60초/24h advisory lock·identity_data 스냅샷·`now()`), `guestbook_set_hidden` RPC — **v2 SQL 그대로**. 추가:
```sql
create table private.blocked_users (user_id uuid primary key, reason text, blocked_by uuid, created_at timestamptz not null default now());
-- guestbook_create 인증 검사 직후 삽입:
--   if exists (select 1 from private.blocked_users b where b.user_id = v_uid) then raise exception 'USER_BLOCKED'; end if;

create function public.admin_block_user(p_user uuid, p_reason text, p_hide_all boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'FORBIDDEN'; end if;
  if p_user = (select auth.uid()) then raise exception 'CANNOT_BLOCK_SELF'; end if;
  insert into private.blocked_users (user_id, reason, blocked_by) values (p_user, left(p_reason, 200), (select auth.uid()))
    on conflict (user_id) do update set reason = excluded.reason;
  if p_hide_all then update public.guestbook set is_hidden = true where user_id = p_user; end if;
end $$;
create function public.admin_unblock_user(p_user uuid) returns void language plpgsql security definer set search_path = '' as $$
begin if not public.is_admin() then raise exception 'FORBIDDEN'; end if; delete from private.blocked_users b where b.user_id = p_user; end $$;
create function public.admin_list_blocked() returns table (user_id uuid, reason text, created_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select b.user_id, b.reason, b.created_at from private.blocked_users b where public.is_admin();
$$;
revoke execute on function public.admin_block_user(uuid,text,boolean), public.admin_unblock_user(uuid), public.admin_list_blocked() from public, anon;
grant  execute on function public.admin_block_user(uuid,text,boolean), public.admin_unblock_user(uuid), public.admin_list_blocked() to authenticated;
```

### 7.7 조회수 (v2 §7.4 유지 + 공개 글 존재 검사)
`record_view` 형식 검사 직후 `if not exists (select 1 from public.posts p where p.slug = p_slug and p.status = 'published' and p.deleted_at is null) then raise exception 'UNKNOWN_SLUG'; end if;` 추가 — DB가 단일 진실 소스. `private.view_hits`(일 1회), `private.rate_limits`(분당 30), `maintenance_daily()` 그대로. `record_view`·`maintenance_daily`는 service_role 전용.

### 7.8 접근 경로 요약

| 경로 | 호출자 | DB 역할 | 권한 검증 | 변경 가능 |
|---|---|---|---|---|
| 공개 콘텐츠 읽기 | ISR 페이지(쿠키 없음) | anon | RLS: published·미삭제·published_at ≤ now | — |
| 초안·휴지통 읽기 | `/admin`, 미리보기 | authenticated | RLS `is_admin()` | — |
| 글·프로젝트·사이트 콘텐츠 쓰기 | `/admin` 서버 액션 | authenticated(관리자 JWT) | 서버 `requireAdmin()`(getUser + is_admin) → zod → 컴파일 → RLS `is_admin()` | 해당 행 전체 |
| 이미지 업로드 | 브라우저 → Storage | authenticated | storage.objects 정책 `is_admin()` + 버킷 MIME·5MB | `media/uploads/**` |
| 미디어 메타 기록 | 서버 액션 | authenticated | RLS `is_admin()` | `media` 행 |
| 방명록 작성/삭제/숨김 | v2와 동일 | authenticated | RPC/RLS (+차단 검사) | — |
| 사용자 차단/해제 | `/admin/guestbook` 액션 | authenticated | RPC 내부 `is_admin()` | `private.blocked_users`, 일괄 `is_hidden` |
| 조회수 증가 | `/api/views` POST | service_role(secret) | API 형식 검증 → RPC: 공개 글 존재·분당 30·일 1회 | `post_views.count` |
| 크론 | Vercel Cron | service_role | `CRON_SECRET` Bearer [확인] | 정리 삭제, `backups/` 쓰기 |
| 관리자 추가 | SQL 에디터 | postgres | private 스키마 | `private.admins` |

secret key는 **조회수 POST와 크론 두 곳만**. 콘텐츠·미디어·방명록·차단은 모두 사용자 JWT.

---

## 8. 방명록·인증 상세 (v2 유지, 변경점만)

### 8.1 인증 흐름 변경점
- v2 §8.1 그대로: allow list(정확한 운영·로컬 경로 + 본인 슬러그 프리뷰 패턴), 환경별 절대 origin, 두 콜백 URL 구분, `proxy.ts`(`getClaims`), 액션은 `getUser()`, 취소/누락/실패 분기.
- **로그인 후 목적지**: `next`를 **고정 허용 목록 `{'/guestbook', '/admin'}`** 중 하나만 인정(그 외·외부 URL·`//`·프로토콜 상대 → `/guestbook`).
- `/admin/layout.tsx` 게이트: `getUser()` 실패 → `/admin/login`. 성공했지만 `is_admin()` false → **404**. 모든 `/admin` 서버 액션은 `requireAdmin()`을 첫 줄에서 다시 호출.

### 8.2~8.4 작성·제한·필터 — v2 그대로 (+ `USER_BLOCKED` → "이 계정은 방명록을 이용할 수 없어요").

### 8.5 모더레이션 콘솔 `/admin/guestbook`
| 기능 | 동작 |
|---|---|
| 목록 | 테이블(작성자·아바타·메시지·시각·상태), 필터 전체/공개/숨김, 사용자 검색, 20개 커서 |
| 숨기기/복원 | `guestbook_set_hidden`, `revalidatePath('/')`·`/guestbook` |
| 삭제 | RLS DELETE(관리자), 인라인 확인 |
| 사용자 차단 | `admin_block_user(user_id, reason, hide_all)` → 이후 작성 `USER_BLOCKED`. 옵션 "이 사용자의 글 모두 숨기기" |
| 차단 해제·목록 | `admin_unblock_user`, `admin_list_blocked` |
| 방명록 페이지 내 | v2와 같이 카드 메뉴 숨기기/보이기/삭제 + "관리 콘솔" 링크 |

### 8.6 화면 상태 — v2 표 유지. 8.7 조회수 API — v2 유지, slug 존재 검사는 DB(§7.7).

---

## 8A. 관리자 에디터 설계

### 8A.1 글 에디터 `/admin/posts/[id]`
- 2패널: 좌 **CodeMirror Markdown**(툴바: 굵게·기울임·링크·이미지 삽입(MediaPicker/업로드)·코드 블록(언어)·`:::callout`·`::youtube`·수식) / 우 **미리보기**(서버 액션 `previewMarkdown(md)`, 디바운스 800ms, 공개 페이지와 같은 스타일). 모바일은 탭 전환.
- 메타: 제목, **slug**(영문 필수; 비어 있으면 `post-YYYYMMDD-xxxx` 제안, **발행 후 잠금**), 설명(≤200), 태그(최대 5, 자동완성), 언어, featured, 커버, 발행일(`published_at`, 기본 발행 시각·과거 조정 가능·미래는 2차 "예약"이라 경고), 상태.
- 버튼: `초안 저장` / `발행` / `초안으로 되돌리기` / `휴지통` / `미리보기 새 탭`.
- 안전장치: 30초 자동 초안 저장(서버), `localStorage` 임시 복사, 이탈 경고, `updated_at` 낙관적 충돌 검사.
- 저장 파이프라인(`savePost`): `requireAdmin()` → zod → slug 중복 친절 메시지 → `compileMarkdown(md)` → `{html, toc, reading_minutes}` → UPDATE/INSERT(관리자 JWT, RLS) → `revalidatePath` 목록 → 반환. 실패 시 저장하지 않음.
- Markdown 파일 가져오기: `.md` 업로드 → frontmatter는 메타, 본문은 에디터로.

### 8A.2 지원 문법 (`lib/markdown`)
| 문법 | 결과 |
|---|---|
| GFM(표·체크박스·취소선·각주) | 표준 HTML |
| ` ```python title="train.py" {3-5} ` | shiki 하이라이트, 파일명, 라인 강조, 복사 버튼(클라이언트 주입) |
| `$...$`, `$$...$$` | KaTeX HTML(수식 있는 글만 CSS 로드) |
| `:::callout{type="info" title="참고"} … :::` | Callout(info/warn/tip) |
| `::youtube{id="..."}` | 클릭 시 iframe 로드 플레이스홀더 |
| `![alt](media-url)` | `media`에서 width/height 조회 → `<img width height loading="lazy">`. 외부 URL은 크기 없이 허용 + 경고 |
| `:::figure{caption="..."} ![..](..) :::` | figure/figcaption |
| raw HTML, `<script>`, 이벤트 속성 | **제거**(sanitize) |

### 8A.3 사이트 콘텐츠 에디터 `/admin/site`
탭별 폼(zod): 히어로(문구, 아바타), 소개(Markdown 에디터), 타임라인(행 추가·삭제·순서), 관심 분야, 현재, 스택(아이콘 키 검색), 사진 스트립(업로드·순서·alt 필수·회전). 저장 → `site_content` upsert → `/`·`/about` 재검증.

### 8A.4 미디어 `/admin/media`
드래그·다중 업로드(5MB, 이미지) → 브라우저에서 Storage 직접 업로드(`uploads/YYYY/MM/<uuid>.<ext>`) → 서버 액션 `registerMedia(path)`가 객체를 fetch해 `image-size`로 크기 계산 후 `media` 행 생성. 목록·검색·사용 여부(본문/커버/사진 참조)·삭제(참조 있으면 경고).

### 8A.5 대시보드 `/admin`
글·프로젝트 수(공개/초안), 총 조회수·상위 5, 최근 방명록 5(숨김 포함), 차단 수, 마지막 크론 실행(`private.cron_runs` → `admin_status()` RPC), "캐시 새로고침".

---

## 9. 콘텐츠 워크플로 (v3)
1. `/admin/posts/new` → 작성 → `초안 저장` → 미리보기 → `발행`.
2. 발행 즉시 `/`, `/blog`, `/blog/<slug>`, RSS, sitemap, OG 재검증. 재배포 불필요.
3. 수정 → 저장 → 재검증. 휴지통 → 공개 404 + 목록 제외 + 재검증. 영구 삭제는 휴지통에서.
4. 코드 배포(`git push`)는 디자인·기능 변경 시에만.
5. 초기 이관 없음(기존 글 없음). 원하면 `scripts/import-markdown.mjs`로 일괄 초안 등록.

v2의 "slug 유일성·날짜 정규화·draft 단일 진입점"은 DB 제약(unique·check)과 RLS로 대체. 목차와 헤딩 ID는 **같은 컴파일 실행**에서 생성·저장되므로 항상 일치.

---

## 10. SEO · 성능 · 접근성
- SEO: 루트 canonical 없음, 페이지별 canonical, 프리뷰 `noindex`, `generateMetadata` DB 조회(ISR), OG `next/og`(async params [확인]), sitemap/RSS는 공개 글만, JSON-LD, `lang`.
- 성능(Lighthouse 모바일 Perf ≥ 90): 공개 페이지는 ISR 캐시 히트. 본문 HTML은 저장 시 생성. shiki·KaTeX·unified는 **관리자 저장 경로에서만 로드**(`lib/markdown`은 `admin/**/actions.ts`에서만 import, ESLint `no-restricted-imports` 강제). 이미지 `next/image` + Storage remotePatterns + 저장된 크기. CodeMirror는 `/admin` 번들에만.
- 접근성: v2 체크리스트 + 관리자 폼 라벨·오류 `aria-describedby`, 툴바 키보드 접근, 테이블 헤더 스코프, 드래그 순서에 키보드 대안.

---

## 11. 배포 · 운영

### 11.1 환경변수
| 변수 | 노출 | 사용처 |
|---|---|---|
| `NEXT_PUBLIC_SITE_URL` | 클라이언트 | canonical·OG·운영 origin |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | 클라이언트 | 모든 클라이언트(RLS) — 콘텐츠 읽기·관리자 쓰기·Storage 업로드 |
| `SUPABASE_SECRET_KEY` | 서버 전용(Sensitive) | `/api/views` POST, `/api/cron/daily`만 |
| `CRON_SECRET`, `VIEW_HASH_SECRET` | 서버 전용 | 크론 검증, 방문자 해시 솔트 |
| `VERCEL_ENV`, `VERCEL_URL`, `VERCEL_BRANCH_URL` | 자동 | 환경별 origin·noindex |
DB 변수가 없으면 빌드는 성공해야 하며(빌드 중 DB 호출은 try/catch), 공개 페이지는 fallback 셸을 캐시한다.

### 11.2 절차
P0 GitHub·Vercel 첫 배포(DB 없음) → P1 Supabase 프로젝트(서울)·`0001`·`0002`·seed·`private` 미노출 확인·키 등록·GitHub/Google OAuth·Redirect URLs·**첫 로그인 후 본인 UUID를 `private.admins`에 등록**(README) → P6 도메인(현재 사용 여부 확인 → Domains 화면 권장값 [확인] → www 리다이렉트 → SSL) → Search Console.

### 11.3 keepalive·장애·복구 (v2 유지)
Hobby 크론 1일 1회·±59분·best effort [확인] → 보조 수단. 일시정지 시 캐시된 공개 페이지는 유지, `/admin`·`/guestbook`·캐시 미보유 페이지는 안내/오류. 수동 해제 후 "캐시 새로고침".

### 11.4 백업·복원 (중요도 상승)
콘텐츠가 DB에만 있으므로 **주 1회 자동 백업**: `/api/cron/daily`가 월요일 실행 시 `posts`·`projects`·`site_content`·`media` 메타를 JSON으로 직렬화해 비공개 버킷 `backups/`에 저장(최근 8개 보관, 멱등: 같은 주 파일명 덮어쓰기). 이미지 원본은 Storage 자체가 저장소. 복원: SQL 에디터에서 JSON → `insert`(README 절차), 2차에 `/admin` 가져오기 UI. 방명록은 월 1회 CSV.

### 11.5 무료 티어 한도
Supabase DB 500MB · Storage 1GB · egress 5GB/월 · MAU 50k · 활성 프로젝트 2 · 자동 백업 없음 [확인]. 이미지 ≤ 5MB/장(WebP 권장). Vercel Hobby 비상업·크론 1일 1회. Web Analytics Hobby 이벤트 한도(가정).

---

## 12. 마일스톤과 완료 기준

선행: **P0 → P1(DB·인증·관리자 게이트) → P2(파이프라인·에디터) → P3(공개 블로그·조회수) → P4(홈·About·프로젝트) → [G1 공개 가능] → P5(방명록·모더레이션) → P6(마감·도메인)**. 검증 항목은 향후 완료 기준(아직 실행되지 않음).

### P0 기반 ★★
`create-next-app@latest`(정확 버전·lockfile), `.nvmrc`/`engines`, ESLint flat·Prettier·scripts, 토큰(임시 A)·폰트·`next-themes`·shadcn, `SiteHeader/MobileNav/SiteFooter`, `site-config.ts`(fallback 문구)·`site-url.ts`, 루트 metadata·`not-found`·`error`, GitHub·Vercel **DB 없이 첫 배포**.
**DoD**: 프리뷰에서 셸·다크모드·시트 동작, `npm run check` 통과, 레이아웃 cookies 미사용, 프리뷰 noindex.

### P1 Supabase·인증·관리자 게이트 ★★★
- 1a 스키마: `0001_init.sql`(§7), `0002_storage.sql`, seed, `private` 미노출, `db:types`, 클라이언트 4종, `admin.ts` import 제한 lint.
- 1b 인증: `proxy.ts`(matcher 3개), `/auth/callback`(허용 목록 `next`), `/auth/signout`, `signInWith`, GitHub/Google 설정, Redirect URLs, identity_data 키 확인.
- 1c 게이트: `/admin/layout.tsx`, `/admin/login`, `requireAdmin()`, 빈 대시보드, 본인 UUID 등록.
- 1d 하네스: 테스트용 Supabase 프로젝트, `tests/db`(anon·일반·관리자 JWT 3종), 크론 라우트.
**DoD**: 관리자 `/admin` 진입, 일반 사용자 404, 비로그인 로그인 페이지. `tests/db`: 일반 사용자 `posts` INSERT 거부·초안 SELECT 0행, anon `private.*` 불가, 크론 헤더 없으면 401.

### P2 마크다운 파이프라인·글 에디터 ★★★
- 2a `lib/markdown/compile.ts`(§8A.2 전 문법, sanitize, shiki 코어, image-dims) + `tests/unit` 픽스처(중복 제목 헤딩·한글·인라인 코드 헤딩·raw HTML/script 제거·디렉티브).
- 2b 글 CRUD 서버 액션(`savePost/publish/unpublish/trash/restore/destroy/previewMarkdown`), zod, slug, 재검증 목록.
- 2c 에디터 UI(CodeMirror, 미리보기, 메타, 자동 저장, 이탈 경고, 충돌 검사), 글 목록, 휴지통, 미리보기 페이지.
- 2d 미디어: Storage 업로드, `registerMedia`, MediaPicker, `/admin/media`, 버킷 옵션 가정 확인.
**DoD**: 브라우저만으로 작성→이미지→미리보기→발행→수정→휴지통→복원. 컴파일 결과에 raw HTML/script 없음. 일반 사용자 JWT로 Storage 업로드·`media` INSERT 거부. 목차 링크가 헤딩 id와 일치.

### P3 공개 블로그·조회수 ★★
- 3a `/blog`, `/blog/[slug]`(ISR·dynamicParams·notFound), `TagFilter`, `FeaturedPosts`, 클라이언트 아일랜드 4종, 이전/다음.
- 3b `rss.xml`, `sitemap.ts`, `robots.ts`, OG(글).
- 3c 조회수: `/api/views`, `visitor-hash.ts`, `ViewCounter`, 목록 일괄 조회.
- 3d 재검증·장애 확인: 발행/수정/휴지통 후 즉시 갱신, DB 변수 제거 상태에서 캐시된 글 지속 서빙(가정 검증).
**DoD**: 초안 URL 404, 발행 직후 반영, 조회수 매트릭스, 공개 응답에 `content_md` 없음.

### P4 홈·About·프로젝트 + 에디터 ★★
4a `/admin/site` 탭 전부 + 저장·재검증. 4b `/admin/projects` CRUD. 4c 공개 `/`, `/about`, `/projects`, `/projects/[slug]`(ISR, fallback). 4d 사진 스트립 실사진 업로드.
**DoD**: 홈·About·프로젝트 전부 `/admin`에서 편집·즉시 반영, DB 변수 없이 빌드 + 홈 fallback 셸, Lighthouse Perf ≥ 90 / a11y ≥ 95.

### 관문 G1: 공개 가능
홈·About·블로그·프로젝트 공개, 관리자가 모든 콘텐츠를 사이트에서 관리, 매트릭스 "직접 DB 접근(콘텐츠)"·"캐시"·"콘텐츠" 통과. 도메인 연결 가능.

### P5 방명록·모더레이션 ★★★
5a 공개 방명록(v2 §8) + `USER_BLOCKED`. 5b 카드 메뉴 + `/admin/guestbook` 콘솔(차단). 5c 홈 `GuestbookCard`. 5d `tests/db`: v2 매트릭스 + 차단 사용자 거부 + 비관리자 `admin_block_user` FORBIDDEN. 실제 GitHub·Google 로그인은 수동 체크리스트(`tests/manual/oauth.md`).
**DoD**: 매트릭스 통과, 사이트에서 숨김·삭제·차단, 숨김 글이 홈·공개 응답에 없음.

### P6 마감·도메인 ★★
canonical, OG(프로젝트·기본), JSON-LD, 번들 점검(공개 서버 번들에 shiki/unified/CodeMirror 부재), 404/에러 디자인, 주간 백업 크론, README, 도메인·DNS·HTTPS·Search Console·Analytics.
**DoD**: `https://gilhyeon.com` 정상, OG 카드, Lighthouse, CI 녹색, 백업 파일 생성 확인.

### P7~ (2차)
Toolbox·Changelog·Stats(+에디터) → 링크 미리보기 → 한/영 전환 → 리액션 → slug 리다이렉트 이력 → 글 버전 기록 → 예약 발행 → 백업 가져오기 UI → 미디어 전체 내려받기.
별도 트랙: 길현봇(체스) C0~C6 — §16.

### 검증 기준 매트릭스 (향후 완료 기준)
| 영역 | 완료 기준 | Phase |
|---|---|---|
| 직접 DB 접근(콘텐츠) | 일반 사용자 JWT로 `posts/projects/site_content/media` INSERT·UPDATE·DELETE 거부, 초안·휴지통 SELECT 0행, Storage 업로드 거부. anon은 공개 행만 | P1, P2 |
| 직접 DB 접근(방명록) | v2 항목 전부 + 차단 사용자 RPC 거부 | P5 |
| 권한 | 비관리자 `guestbook_set_hidden`·`admin_block_user` FORBIDDEN, 자기 차단 불가, `/admin` 비관리자 404 | P1, P5 |
| 작성 제한 | 동시 10건 → 1 성공, 삭제 후 재작성 거부, 59초 거부/60초 허용, 5/6번째, 임의 created_at 불가 | P5 |
| 조회수 | 임의/초안 slug 404·행 미생성, RPC 직접 호출 차단, 동시 20회 → 1 증가, 분당 31회째 미집계 | P3 |
| 캐시 | 숨김 글·초안이 홈·공개 응답·RSS·sitemap에 없음, `/guestbook`·`/admin` no-store, 공개 ISR 헤더, 저장 후 즉시 재검증 | P3~P5 |
| 콘텐츠 | slug 중복 저장 오류 메시지, sanitize(raw HTML·script 제거), 목차 id 일치, 공개 응답에 `content_md` 없음 | P2, P3 |
| 장애 | DB 변수 없이 빌드 성공, 캐시된 공개 페이지 지속 서빙(가정 검증), 동적 카드 fallback, `/guestbook`·`/admin` 안내 | P3, P4 |
| 인증 | 허용 목록 외 `next` 거부, 취소/실패/만료 처리, 실제 GitHub·Google 로그인(운영·프리뷰·로컬) | P1, P5 |
| 배포 | `npm run check` + e2e 통과, Node 24 일치, lockfile, 공개 번들에 에디터·컴파일러 부재 | P0~P6 |

---

## 13. 리스크와 열린 질문

### 13.1 리스크 (v3 추가·변경 위주)
| 리스크 | 영향 | 대응 |
|---|---|---|
| **DB 의존도**: 일시정지·장애 시 캐시 미보유 페이지 오류 | 가용성 | 긴 ISR + on-demand 재검증, keepalive, 주간 백업, `error.tsx`. 정적 보장은 v2보다 약함(사용자 수용) |
| 작업량 증가 | 일정 | P2·P4 하위 분할, WYSIWYG 배제, shadcn 폼 재사용 |
| ISR 재생성 실패 시 stale 유지 여부 | 장애 동작 | 가정 → P3d 검증, 다르면 자체 캐시 레이어 검토 |
| sanitize 누락 | 자기 XSS | 허용 목록 테스트 픽스처, raw HTML 비허용 |
| shiki·KaTeX 서버 번들 | 콜드스타트 | 코어 번들·언어 제한, 관리자 액션 경로에만 import(lint) |
| Storage 정책·버킷 옵션 가정 | 업로드 실패 | P2d 확인 |
| 한글 제목 slug | UX | 수동 slug + 기본값 제안, 발행 후 잠금 |
| 관리자 계정 탈취 | 전체 콘텐츠 변경 | 2FA 권장, 매 액션 `getUser()`, 휴지통·주간 백업 |
| `next` 파라미터 | 오픈 리다이렉트 | 허용 목록 2개 |
| v2 리스크(identity_data, Google 검증, NAT 조회수, 링크 오탐, Windows, Next 16 API) | — | v2 대응 유지 |

### 13.2 열린 질문 (사용자 결정)
1. 컬러 후보 A/B/C. 2. 표시 이름. 3. 커피챗 링크 형태. 4. 홈 블로그 3개 유지. 5. 도메인 등록기관·현재 사용 여부.
6. **본문 형식**: Markdown + 디렉티브(채택)로 충분한지, 임의 JSX(MDX 런타임 평가)가 꼭 필요한지. 후자는 비추천.
7. 에디터: CodeMirror 텍스트 에디터(채택) vs WYSIWYG(Tiptap).

### 13.3 사용자가 제공해야 하는 항목
사진(초상권 확인), 소개·타임라인·관심 분야·현재 카드 문안(에디터에서 직접 입력 가능), 프로젝트 목록, GitHub OAuth App·Google Cloud·Supabase·Vercel 계정, 도메인 등록기관 접근, P1c 후 본인 UUID. 비밀값은 대시보드에만 입력.

---

## 14. 공식 문서 확인 기록

v2 표(2026-09-30, 17건) 유효: Supabase RLS·함수 권한·SSR 클라이언트·SSR 고급·Redirect URLs·Google·API 키·요금, Next.js 16 업그레이드·MDX 가이드, next-mdx-remote 아카이브, rehype-extract-toc, Velite, Vercel 도메인·크론 한도·크론 관리·Node 버전. v3 추가:

| 주제 | URL | 확인 내용 |
|---|---|---|
| Supabase Storage 접근 제어 | https://supabase.com/docs/guides/storage/security/access-control | 정책 없으면 업로드 불가, `storage.objects`에 `for insert to authenticated with check (bucket_id = … and (storage.foldername(name))[1] = …)`, 공개 읽기 정책 예시. 파일 크기·MIME·public 설정은 이 페이지에 없음 |

### 미확인 가정 (v3)
- `storage.buckets`의 `file_size_limit`/`allowed_mime_types` 컬럼명과 public 버킷 GET이 정책 없이 허용되는지.
- ISR 재생성 실패 시 마지막 성공 캐시 유지(Vercel).
- `rehype-extract-toc`·`rehype-pretty-code`·`rehype-sanitize`·`remark-directive` 최신 버전 조합 호환.
- `image-size`의 WebP/AVIF 판독(불가 시 `sharp`).
- v2 가정 유지(identity_data 키, Supabase 미사용 기준, Google 심사, Analytics 한도).

---

## 15. 변경 요약 (v2 → v3)

| # | 요청/문제 | v3 설계 | 영향 섹션 |
|---|---|---|---|
| 1 | 사이트 안에서 콘텐츠를 쉽게 수정 | `/admin`: 글·프로젝트·소개·홈 카드·사진 편집, 이미지 업로드, 초안·미리보기·휴지통, 대시보드 | §0, 2.4, 3, 8A, 12 |
| 2 | 콘텐츠 저장 위치 | 저장소 MDX → Supabase `posts/projects/site_content/media`, RLS `is_admin()` 쓰기, unique/check 제약 | §7.3~7.5, 9 |
| 3 | 본문 컴파일 | 빌드 타임 `@next/mdx` → 저장 시 `unified` 런타임 컴파일 + sanitize, Markdown + 디렉티브(JSX 없음) | §5, 8A.2 |
| 4 | 공개 페이지 렌더 | 완전 정적 → ISR + on-demand 재검증, DB 장애 시 캐시 유지(가정) | §2.1, 13.1 |
| 5 | 방명록 관리 강화 | 모더레이션 콘솔, `private.blocked_users` + 차단 RPC, 작성 시 차단 검사 | §7.6, 8.5 |
| 6 | 조회수 slug 검증 | 파일 목록 → DB `posts` 공개 여부를 RPC에서 검사 | §7.7 |
| 7 | 로그인 목적지 | `/guestbook` 고정 → 허용 목록 `{/guestbook, /admin}` | §8.1 |
| 8 | 백업 | 월 1회 수동 → 주 1회 자동 JSON(비공개 버킷) + 방명록 월 1회 | §11.4 |
| 9 | 마일스톤 | 정적 우선 → DB·인증·게이트(P1) → 에디터(P2) → 공개(P3~4) → G1 → 방명록(P5) | §12 |
| 10 | 이미지 | `public/images` + 매니페스트 → Storage + `media` 크기 기록 | §7.3, 7.5, 8A.4 |

---

## 승인 전 확인할 사항
1. **본문 형식**: Markdown + 디렉티브(코드·수식·콜아웃·YouTube·그림) 채택, 임의 JSX(MDX) 제외 — 동의 여부.
2. 에디터는 CodeMirror 기반 Markdown 텍스트 에디터 + 실시간 미리보기. WYSIWYG 선호 시 알려주기.
3. DB 장애 시 캐시 미보유 페이지가 오류가 될 수 있는 트레이드오프 수용 여부(§0, §13.1).
4. 이미지 저장소로 Supabase Storage(무료 1GB, 5MB/장) 사용 동의.
5. §13.2 열린 질문 1~5.
6. **승인 = 계획 확정.** 구현은 "구현 시작" 지시 후 P0부터. 승인 직후 동작은 이 문서를 레포 루트 `plan.md`로 동기화하는 것만.

### 지시서 §5 항목 자체 점검
1 개요 §1 ✅ · 2 IA §2 ✅ · 3 페이지 설계 §3·§2.4 ✅ · 4 디자인 §4 ✅ · 5 스택 §5 ✅ · 6 디렉터리 §6 ✅ · 7 데이터 모델·RLS §7 ✅ · 8 방명록 §8 ✅(+관리자 에디터 §8A) · 9 워크플로 §9 ✅ · 10 SEO·성능·접근성 §10 ✅ · 11 배포 §11 ✅ · 12 마일스톤 §12 ✅ · 13 리스크 §13 ✅ · 문서 확인 §14 ✅ · 변경 요약 §15 ✅

---

## 16. 길현봇 — chess.com 기보 모방 학습 체스 (C0~C6)

2026-11-26 확정. chess.com `kaion1018`의 공개 기보로 "나처럼 두는" 봇을 만들고 `/chess`에서 대국한다. 단계마다 결과 보고 후 확인받고 다음으로 간다.

### 16.1 확정 사항
- **데이터 범위**: 표준 체스(`rules === "chess"`)만. 레이팅 반영 여부·시간 제한(래피드/블리츠)은 가리지 않는다. 오즈 체스 등 변형은 제외.
- **범위**: C0~C6(MVP). 전적 저장·자동 재학습은 하지 않는다(필요 시 별도 결정).
- **기반 모델**: C2 측정 결과로 결정(Maia-2 / Maia-3 비교).
- **라이선스(C0 후 결정)**: Maia-3 채택 시 봇 관련 부분(`ml/gilhyeonbot/`, `src/lib/gilhyeonbot/`, 가중치)만 AGPL-3.0, `/chess`에 소스 링크.

### 16.2 데이터 현황 (2026-11-26)
| 항목 | 값 |
|---|---|
| 표준 체스 게임 | 149판 (래피드 145, 블리츠 4 / 비레이팅 15 포함) |
| 내 수 | 약 4,500수 (평균 61플라이/판) |
| 레이팅 | 래피드 현재 387, 최고 645 / 62승 67패 3무 |
| 부가 | 149판 모두 `%clk`, 43판 accuracies |

4,500수는 처음부터 학습하기엔 부족 → **사람 수 예측 사전학습 모델(Maia 계열) 미세조정 + 개인 오프닝 북**.

### 16.3 구조
```
[Python, 로컬 — 배포 제외]                      [gilhyeon.com — 브라우저 추론]
chess.com API → 파싱 → 학습/평가 → ONNX ──→  public/models/gilhyeonbot/{model.onnx, book.json}
                                              /chess: chess.js(규칙) + 보드 UI
                                              + onnxruntime-web(이 페이지에서만 지연 로드)
```
- 서버 추론 없음(Vercel 함수 한도·비용 0, Supabase 무관). 공개 번들 원칙(§10, `check:bundle`) 유지.
- 학습 코드 `ml/gilhyeonbot/`, `.vercelignore`로 배포 제외. 원본 기보 JSON은 커밋하지 않는다.

### 16.4 단계
#### C0 사전 확인 (코드 없음)
- 라이선스: Maia/Maia-2 코드·가중치, 보드 UI 후보(react-chessboard MIT, chessground GPL). 브라우저 배포 = 재배포로 보고 조건 정리.
- Maia-1 vs Maia-2 크기·입력 인코딩·브라우저 실행 가능성.
- Next 16 문서(`node_modules/next/dist/docs/`)에서 클라이언트 컴포넌트·동적 import·정적 자산 규칙 확인.
- **DoD**: 사용할 모델·UI 라이브러리 후보와 라이선스 결론 보고.

#### C1 수집·파싱
- 월별 아카이브 수집(받은 달 스킵, 일반 User-Agent, 순차 요청).
- python-chess로 내 차례의 (FEN, 수, 남은 시간, 상대 레이팅, 색, 결과) 추출. 표준 체스만.
- **게임 단위·시간순 분할**(최근 ~15% 테스트). 국면 단위 분할 금지(누수).
- **DoD**: 데이터셋 파일 + 요약(오프닝 분포, 시간 사용 패턴) 보고.

#### C2 기준선 평가
- 지표: 테스트 세트 내 실제 수 top-1/top-3 일치율, NLL.
- 비교: Maia-1 1100 / Maia-2(레이팅 400~650 입력) / 개인 오프닝 북 단독 / 무작위 합법 수.
- **DoD**: 표로 보고하고 C3 기반 모델 결정.

#### C3 미세조정
- 낮은 학습률·짧은 학습·앞단 동결·검증 손실 조기 종료. CPU로 충분.
- 실험: "내 기보만" vs "유사 레이팅 공개 데이터 + 내 기보".
- **DoD**: ~~기준선 대비 테스트 top-1 유의미한 향상~~ → 기준선 대비 test NLL 유의 개선(2026-11-26 변경, §16.9). 없으면 미조정 모델 + Elo 900.

#### C4 내보내기·정합성
- ONNX 변환 + int8 양자화.
- 고정 국면 ~50개에서 Python ↔ onnxruntime-web 상위 수 일치 테스트(인코딩 JS 이식이 최대 버그 지점).
- `book.json`: 국면 키 → 내 수 빈도만(상대 아이디 등 미포함).
- **DoD**: 모델·북 파일, 크기, 정합성 테스트 통과.

#### C5 수 선택 정책
1. 북에 있고 출현 ≥2회 → 실제 빈도대로 샘플링.
2. 아니면 모델 확률 → 합법 수 마스킹 → 온도 샘플링(argmax는 실제보다 강해짐). 온도는 테스트 세트로 조정.
3. 생각 시간: `%clk`에서 수순 구간별 평균 소요 시간을 흉내(상한 수 초).
- **DoD**: 단위 테스트(인코딩, 마스킹, 북 우선순위, 샘플링).

#### C6 사이트 기능 `/chess` "길현봇과 체스"
- 색 선택(백/흑/랜덤), 새 게임, 기권, PGN 기록, 종료 판정(체크메이트·스테일메이트·반복·50수, chess.js).
- 모델 지연 로드·로딩/실패 상태, 모바일 터치.
- 소개 문구("기보 149판 학습, 레이팅 약 400~600 수준"), 헤더 내비·sitemap·OG 기존 패턴, 디자인 개편(fba76a2) 규칙 준수.
- **DoD**: `npm run check` 통과, 단위 테스트, Playwright e2e 1~2건(한 판 몇 수 진행), 운영 배포 후 동작 확인.

### 16.5 리스크
| 리스크 | 대응 |
|---|---|
| 데이터가 적어 미세조정 효과 미미 | C2/C3 수치로 판단, 북 + 레이팅 조건 모델로 대체 |
| Maia-1 최저 1100 > 실제 실력 | 온도 샘플링, Maia-2 레이팅 조건 |
| GPL 라이선스 | C0에서 먼저 확인, 문제 시 대안 |
| 모델·WASM 용량 | `/chess` 한정 지연 로드, 양자화, 번들 점검 |
| Python ↔ JS 인코딩 불일치 | C4 고정 국면 정합성 테스트 |

### 16.6 C0 결과 (2026-11-26)

**모델 후보**
| | Maia-1 | Maia-2 | Maia-3 |
|---|---|---|---|
| 라이선스 | GPL-3.0 (가중치 포함 저장소) | **MIT** | **AGPL-3.0** (HF 카드: "코드·가중치는 저장소 참조") |
| 크기 | 레이팅별 1.3MB(lc0 `.pb.gz`) | 추정 2,500만~3,000만 파라미터(fp32 100MB+, C2에서 실측) | 5M / 23M / 79M (5M `.pt` 21MB, int8 시 수 MB 예상) |
| 레이팅 조건 | 1100~1900 개별 모델, 1100 미만 없음 | 버킷, **1100 미만은 한 버킷**(387과 645 구분 불가) | **연속값 0~5000** |
| 정확도 | 구세대 | NeurIPS 2024 | 57.1%(현 최고), 공식 권장 |
| 브라우저 실행 | lc0 → ONNX 변환 필요 | 사례 없음, 크기 부담 | **공식 사이트가 ONNX + onnxruntime-web으로 실행 중**(46MB 단순화 모델) |
| 학습 데이터 | Lichess | Lichess | Lichess 2023-01~2025-07 |

maia-individual(개인 미세조정 원조)은 AGPL-3.0, TF1 기반·2022년 이후 정지 → 참고만.
Lichess 레이팅이 chess.com보다 높게 나오는 경향이 있어 "레이팅 입력값"도 C2에서 탐색한다(387을 그대로 넣지 않음).

**사이트 라이브러리**: react-chessboard 5.12.4 (MIT, React 19 peer) · chess.js 1.4.0 (BSD-2) · onnxruntime-web 1.31.1 (MIT, wasm 약 12MB). chessground(GPL-3.0)는 쓰지 않는다. python-chess(GPL-3.0)는 로컬 학습에만 쓰고 배포하지 않는다.

**AGPL 영향 (Maia-3 선택 시)**: 저장소가 이미 PUBLIC이고 LICENSE 파일이 없다. 수정한(미세조정) 가중치를 네트워크로 제공하면 해당 소스·가중치를 AGPL로 공개해야 한다. 안: 봇 관련 부분(`ml/gilhyeonbot/`, `src/lib/gilhyeonbot/`, 가중치)에 AGPL-3.0 명시 + `/chess`에 소스 링크. 사이트 전체가 결합 저작물로 보일 여지가 있어 보수적으로는 저장소 전체 AGPL. (법률 자문 아님)

**Next 16**: `next/dynamic`의 `ssr: false`는 클라이언트 컴포넌트 안에서만 허용. 라이브러리는 이벤트 시점 `import()`로 지연 로드. onnxruntime-web wasm은 번들에 넣지 않고 `public/`에서 서빙(`ort.env.wasm.wasmPaths`) — C6에서 Turbopack 동작 확인.

**호스팅**: 모델·wasm은 Vercel `public/`(Hobby 대역폭 100GB/월). Supabase Storage(무료 egress 5GB/월)는 쓰지 않는다. 파일명에 버전을 넣고 `immutable` 캐시 헤더.

**로컬 환경**: NVIDIA GPU 없음(CPU 학습, 데이터가 작아 충분). 기본 Python 3.13의 torch는 OpenMP 충돌로 실행 불가 → `py -3.11`로 `ml/gilhyeonbot/.venv` 별도 생성(Maia-2 지원 3.10~3.12).

### 16.7 C1 결과 (2026-11-26)
`ml/gilhyeonbot/fetch.py`, `parse.py` (Python 3.11 가상환경). 표준 체스 149판 → 내 차례 국면 **4,529개**, 오즈 체스 1판 제외. 전 국면 수순 재생·합법 수·차례 일치 검증 0건 불일치, 시계 누락 0.

| split | 게임 | 국면 | 기간 |
|---|---|---|---|
| train | 104 | 3,145 | 2023-03 ~ 2025-10 |
| val | 23 | 759 | 2025-10 ~ 2026-05 |
| test | 22 | 625 | 2026-05 ~ 2026-11 |

- 백 77·흑 72 / 래피드 145·블리츠 4 / 레이팅 반영 134·미반영 15 / 69승 71패 9무. 종료 사유는 체크메이트 65, 기권 49, 시간패 13, 탈주 13.
- **오프닝**: 백 1.e4 75/77, 흑은 1.e4에 1…e5 38/39. 백은 킹스 폰·카로칸·포 나이츠·지오코 피아노·폰지아니, 흑은 퀸스 폰 상대가 13판.
- **래피드 소요 시간(중앙값/90%)**: 수 1~10 9.8s/26.6s · 11~20 14.0s/36.3s · 21~40 9.3s/26.6s · 41+ 4.4s/21.3s → C5 "생각 시간"에 사용.
- **오프닝 북 커버리지**: test 국면 중 train+val에 2회 이상 나온 국면은 **7.2%(45/625), 최대 6플라이** → 북은 첫 몇 수용 보조이고 본체는 모델.

### 16.8 C2 결과 (2026-11-26)
`ml/gilhyeonbot/eval_baselines.py` → `data/c2_results.json`. 레이팅 입력·히스토리 방식은 val NLL로 고르고 test에는 그 값만 썼다. test 625국면(최근 22판), top-1 표준오차 약 ±2%p.

| 모델 | 파라미터 | 고른 설정 | val top-1 | **test top-1** | test top-3 | test NLL |
|---|---|---|---|---|---|---|
| 무작위 합법 수 | - | - | 9.4% | 6.0% | 16.3% | 3.23 |
| 오프닝 북(커버 7.2%만) | - | 2회 이상 | 79.6% | 64.4% | 86.7% | - |
| Maia-2 rapid | 23.3M | 버킷 <1100 | 43.6% | 42.7% | 71.5% | 1.82 |
| **Maia-3 5M** | 5.2M | 실제 히스토리, Elo 900 | 52.2% | **51.5%** | 78.2% | 1.58 |
| Maia-3 23M | 22.9M | 실제 히스토리, Elo 900 | 53.8% | 49.9% | 78.1% | 1.57 |
| Maia-3 5M + 북(0.8·북+0.2·모델) | | | | 51.5% | 78.7% | 1.57 |

- **결정: Maia-3 5M.** Maia-2보다 test top-1 +8.8%p. 23M과는 오차 범위 안이고(val +1.6%p, test −1.6%p), 크기가 1/4이라 브라우저에 맞다. → C3은 Maia-3 5M 미세조정.
- **Elo 입력**: 900이 최적(곡선이 600~1200에서 평평, 400 이하·1500 이상에서 급락). chess.com 387~645 ↔ Lichess 학습 분포 약 900. 상대 Elo를 레이팅 차만큼 옮기는 것은 효과 없음 → 양쪽 같은 값.
- **히스토리**: 실제 직전 8국면을 넣는 쪽이 현재 국면 반복보다 top-1 +2.5%p. 브라우저에서도 실제 히스토리를 넣는다(C4 인코딩 이식 대상).
- **국면 구간별(5M, test)**: 오프닝 50.9% · 중반 52.9% · 후반 49.1%.
- **오프닝 북**: 커버하는 국면은 Maia-3도 이미 맞혀 top-1 향상 없음(top-3·NLL만 소폭). → C5에서 북은 "내 오프닝 빈도 재현"용 보조로만 두고, 비중은 C3 이후 다시 본다.
- C3 채택 기준: test top-1이 51.5%보다 의미 있게(오차 ±2%p 이상) 올라야 한다.

### 16.9 C3 결과 (2026-11-26)
`ml/gilhyeonbot/finetune.py` → `data/c3_results.json`, `data/c3/maia3-5m-gilhyeon.pt`(21MB, 커밋 안 함). 입력은 C2와 동일(실제 히스토리, Elo 900). CPU 1에폭 약 90초, 전체 47분.

**설정 탐색(val, 시드 0)** — 기준 val top-1 52.2% / NLL 1.500
| 설정 | 최적 에폭 | val top-1 | val NLL |
|---|---|---|---|
| 전체, lr 1e-5 | 5 | 53.0% | 1.416 |
| **전체, lr 3e-5** | 2 | 52.8% | **1.408** |
| 전체, lr 1e-4 | 1 | 51.4% | 1.460 |
| 전체, lr 1e-4, KL 1 | 2 | 51.5% | 1.445 |
| 상위 2블록+헤드, lr 1e-4 | 2 | 51.9% | 1.432 |
| 상위 2블록+헤드, lr 3e-4, KL 1 | 2 | 53.5% | 1.459 |

lr 1e-4 이상은 1~2에폭 만에 과적합. KL 정규화는 이 데이터 크기에서 이득 없음.

**최종(전체, lr 3e-5, 시드 3개 → test)** — 기준 test top-1 51.5% / top-3 78.2% / NLL 1.582
| 시드 | test top-1 | top-3 | NLL |
|---|---|---|---|
| 0 (저장, val NLL 최저) | 51.7% | 78.9% | 1.531 |
| 1 | 52.2% | 79.0% | 1.518 |
| 2 | 52.3% | 78.9% | 1.521 |

짝지은 부트스트랩(저장 모델 − 기준, test 625국면, 95% CI):
- **top-1: +0.2%p (−2.7 ~ +3.2)** → 유의하지 않음. 최선 수가 바뀐 85국면 중 맞힘 43·틀림 42.
- **NLL: −0.051 (−0.093 ~ −0.009)** → 유의한 개선. 내가 실제로 둔 수에 준 확률 평균 35.8% → 38.4%, 분포 엔트로피 1.59 → 1.46.
- 국면 구간: 중반 top-1 52.9% → 54.7%, 오프닝 50.9% → 48.2%(오프닝은 C5 북이 보완).

**판정**: §16.4의 채택 기준(top-1 유의 향상)은 **미달**. 다만 C5는 argmax가 아니라 확률 분포에서 샘플링하므로, 봇이 "내 수"를 둘 확률은 top-1이 아니라 p(실제 수)·NLL이 좌우한다 → 이 지표는 유의하게 개선. → **사용자 결정(2026-11-26): 미세조정 모델 채택**, C3 채택 기준을 "test NLL 유의 개선(짝지은 부트스트랩 95% CI가 0 미만)"으로 변경.

라이선스: Maia-3 가중치는 원본이든 미세조정본이든 AGPL-3.0 → `ml/gilhyeonbot/LICENSE`(AGPL-3.0 전문) 추가.

### 16.10 C4 결과 (2026-11-26)
`ml/gilhyeonbot/export.py`, `src/lib/gilhyeonbot/encode.ts`, `tests/unit/gilhyeonbot-parity.test.mjs`.

- **내보내기**: 정책 로짓만 내는 ONNX(opset 17, 입력 `tokens`(B,64,97) float32·`self_elo`/`oppo_elo`(B) int64 → `logits`(B,4352)). `torch.nn.RMSNorm` 16개는 opset 17에서 내보낼 수 없어 같은 계산의 모듈로 바꿨다(출력 차이 0). fp32 ONNX ↔ PyTorch 로짓 최대 차이 2e-5.
- **양자화(test 625국면)**
  | | 크기 | top-1 | NLL |
  |---|---|---|---|
  | PyTorch / ONNX fp32 | 20.9MB | 51.7% | 1.531 |
  | ONNX int8 (Python onnxruntime) | 6.7MB | 51.4% | 1.535 |
  | **ONNX int8 (onnxruntime-web, Node wasm)** | 6.7MB | 51.2% | 1.531 |
  기준(NLL +0.01·top-1 −0.5%p 이내) 충족 → **int8 채택**. wasm 단일 스레드 국면당 약 34ms.
- **정합성 (픽스처 50국면: test 무작위 44 + 앙파상·승격·백/흑 캐슬링·짧은 히스토리·시작 국면)**: chess.js 국면 키·합법 수 인덱스·입력 텐서가 Python과 **전부 일치**, 최선 수 50/50 일치. 확률은 fp32끼리 웹↔Python 최대 3e-6, int8끼리 평균 0.003·최대 0.023(네이티브와 wasm의 int8 커널 차이) → 테스트 허용치 평균 <0.01·최대 <0.05.
- **오프닝 북**: 전체 기보 기준 2회 이상 나온 국면 80개, 6KB. 키는 python-chess `fen()` 앞 4필드이고 chess.js와 같음을 픽스처로 확인.
- **사이트 파일**: `public/models/gilhyeonbot/v1/{model.onnx 6.7MB, book.json, meta.json(sha256)}`. 생성 파일은 `.prettierignore`, `ml/`은 ESLint 제외. 의존성 `chess.js 1.4.0`·`onnxruntime-web 1.31.1`(정확한 버전 고정).
- **환경 메모**: 이 PC의 Windows 애플리케이션 제어가 `ml_dtypes` 0.7 DLL을 차단 → 0.5.4로 고정.
- `npm run check` 통과, 단위 테스트 20/20.

### 16.11 C5 결과 (2026-11-26)
`ml/gilhyeonbot/tune_policy.py` → `public/models/gilhyeonbot/v1/policy.json`, 사이트 구현 `src/lib/gilhyeonbot/policy.ts`. 사이트와 같은 int8 모델로 val에서 고르고 test로 확인. 지표는 "봇이 내 실제 수를 뽑을 확률"(p_actual)과 그 NLL.

- 분포 = softmax(logits/T) → 최소 확률 컷·재정규화 → (북 국면이면) (1−w)·모델 + w·북 빈도.
- **온도 T = 1.0** (val NLL 최소. 0.6~1.6 탐색, 0.9 1.419 · 1.0 1.411 · 1.1 1.415) → 미세조정 모델이 이미 잘 보정됨.
- **북 비중 w = 0** (0.25와 NLL 동률 1.4106, p_actual 차이 0.0005) → 규칙대로 0. 북 데이터·코드는 유지하되 비중 0이면 `book.json`을 내려받지 않는다(C6).
  §16.4 C5의 "북 2회 이상이면 실제 빈도대로" 안은 데이터상 이득이 없어 대체됨.
- **최소 확률 컷 = 0.2%** (내 실제 수 제외 val 0.66% · test 1.1%, 0.5%부터는 val 1.45%로 기준 1% 초과). 사람이 거의 두지 않는 수만 뺀다.
- **test**: p_actual 38.3% → **38.6%**(컷 포함). JS 구현(onnxruntime-web)으로 다시 재면 38.8%, 제외 1.12%로 Python과 일치(차이는 int8 커널).
- **생각 시간**: 래피드 내 수 번호 구간(1~10·11~20·21~40·41+)별 소요 시간 5~95% 분위수 19개에서 하나를 뽑아(선형 보간) ×0.25, 0.4~3초로 자름. 중반(11~20수)이 가장 길고 41수 이후가 가장 짧은 내 패턴을 따른다. scale·상한은 C6에서 체감 보고 조정 가능.
- **자가 대국 예시(시드 1~3)**: 세 판 모두 1.e4 e5 2.Nf3 Nc6(내 실제 오프닝). 시드 2는 13수 만에 흑 체크메이트(킹 사이드 폰 전진 후 실수) — 400~600대다운 실수 포함.
- 단위 테스트 8개(규격·온도·컷·북·샘플링·생각 시간·실제 모델 자가 대국 40플라이 합법·시드 재현).

### 16.12 C6 결과 (2026-11-29)
`/chess` "길현봇과 체스" — `src/app/chess/{page,opengraph-image}.tsx`, `src/components/chess/{chess-game,chess-game-loader}.tsx`, `src/lib/gilhyeonbot/engine.ts`, `tests/e2e/chess.spec.ts`.

- **구성**: 서버 페이지(머리말·설명·AGPL 소스 링크) + 클라이언트 `ChessGameLoader`가 `next/dynamic(ssr:false)`로 판을 불러온다(Next 16: `ssr:false`는 클라이언트 컴포넌트에서만). 엔진은 `loadEngine()` 안에서 `onnxruntime-web/wasm`(CPU 전용 빌드)을 동적 import → 모델(6.7MB) 진행률 표시 → 세션 생성. 북 비중 0이라 `book.json`은 받지 않는다.
- **wasm 배포**: 처음엔 `public/ort/<버전>/`로 복사하는 스크립트를 만들었으나, Turbopack이 이미 wasm을 `/_next/static/media/<해시>.wasm`(영구 캐시)로 내보내고 그대로 동작함을 `next start`로 확인 → 복사 스크립트 제거. 모델은 `/models/gilhyeonbot/v1/*`에 `immutable` 캐시 헤더.
- **대국**: 색 선택(백/흑/무작위), 클릭·끌어다 놓기, 승격 기물 선택 창, 마지막 수·선택·둘 수 있는 칸·체크 표시, 기권, 다시 두기, 기보·PGN 복사. 종료 판정은 chess.js(체크메이트·스테일메이트·3회 반복·기물 부족·50수). 봇 생각 시간은 `thinkDelayMs − 추론 시간`.
- **React 19 Strict Mode 대응**: 봇 요청을 `게임 번호:국면 수` 키로 한 번만 보낸다. 화면 값은 ref가 아니라 `new Chess(fen)`·상태에서 계산(react-hooks 린트 규칙).
- **드래그 버그 수정**: 판 아래쪽 칸을 화면 가장자리에서 끌면 라이브러리 자동 스크롤로 페이지가 밀려 수가 안 들어감 → `allowAutoScroll: false`.
- **디자인**: 프로젝트 계열이라 액센트 mint, 판 색은 기물 SVG가 흑백이라 테마와 무관하게 고정(`--chess-*` 토큰). 1440·390px, 라이트·다크에서 가로 넘침 0.
- **내비·SEO**: 헤더 "체스"(프로젝트 다음), sitemap `/chess`, 전용 OG 카드(mint).
- **의존성**: `react-chessboard 5.12.4`(MIT, 기물 그림 포함).
- **검증**: `npm run check` 통과, 단위 28/28, e2e(`next start`) chess 3 + seo 6 두 번 연속 통과. 승격 선택 창은 e2e로 재현하지 못해 코드 검토만 함.
- **운영 확인(2026-11-30)**: push 후 약 1분 만에 배포. `E2E_BASE_URL=https://gilhyeon.com`으로 chess e2e 3건 통과, 모델 `immutable` 캐시 헤더·`/chess/opengraph-image`(PNG)·sitemap `/chess` 확인. **길현봇 C0~C6 완료.**

---

## 17. 길현봇 난이도·전적 (C7~C9)

### 17.1 조사 결과 (2026-11-30, `ml/gilhyeonbot/analyze_strength.py`)
"퀸을 너무 쉽게 내준다"는 체감 확인. 퀸 헌납 = 수를 둔 직후 퀸이 더 싼 기물에 잡히거나 무방비로 공격받음(퀸 교환 제외).
- **내 실제 수 2.06% vs 봇 2.09%** (퀸이 있는 국면 3,009개) → 모델 오류가 아니라 내 습관을 그대로 모방. argmax만 두면 1.0%.
- 시뮬레이션(설정당 40판, 오차 약 ±0.07; 상대 = 원본 Maia-3에 1100/1500 입력, lichess 기준이라 대략 chess.com 800~1300 손님대). 점수 = 승 1·무 0.5·패 0, 봇 기준.

| 봇 설정(미세조정 모델) | vs 1100 | vs 1500 | 판당 퀸 헌납(vs1100) |
|---|---|---|---|
| Elo 900 입력(현재) | 0.23 | 0.08 | 0.72 |
| Elo 900 + 퀸 헌납 필터 | 0.26 | 0.16 | 0.12 |
| Elo 1200 | 0.46 | 0.36 | 0.57 |
| **Elo 1500** | **0.65** | **0.45** | 0.38 |
| **Elo 1900** | **0.88** | **0.63** | 0.28 |
| Elo 1900 + 필터 | 0.89 | 0.71 | 0.03 |
| (참고) 원본 Maia-3 Elo 1900 | 0.85 | 0.69 | 0.28 |

- 퀸 헌납만 막아서는 거의 안 강해짐(지는 이유가 전반적 수 선택). **레이팅 입력만 올려도 확실히 강해짐** — 모델이 Elo를 입력으로 받으므로 새 모델·추가 다운로드 없이 난이도 가능.

### 17.2 확정 사항
1. 난이도 3단계, 이름: **1 평소의 길현 / 2 각성한 길현 / 3 죽음을 각오한 길현**. 기본값 2단계(손님 대부분과 비슷).
2. **인위적 차단 없음**: 헌납 필터 등 규칙으로 막지 않고 **Elo 입력만** 바꾼다(나다움 최대 유지). 단계별 "나다움"(시험 세트에서 내 실제 수 확률)을 함께 기록.
3. 공개 통계(전체 판수·난이도별 길현봇 승률)는 누구나 본다. 랭킹 대신 **난이도별 "깬 사람" 목록**을 **로그인 사용자에게만** 보여 준다.
4. 비로그인은 지금처럼 바로 두기(저장·안내 팝업 없음, 작은 "로그인하면 전적이 남아요" 링크만). 로그인하면 전적 저장·내 전적·깬 사람 목록.
5. 손님 기보는 재학습에 쓰지 않는다(§16 원칙 유지).

### 17.3 단계
**C7. 난이도** (서버·DB 없음)
- `policy.json`에 `levels: [{id:1,name,elo:900},{id:2,elo:1500},{id:3,elo:1900}]`. 엔진은 `chooseMove(..., elo)`로 대국마다 Elo 텐서만 바꿈. 온도·최소 확률·생각 시간 동일.
- 3단계 Elo는 1900 vs 2200을 추가 시뮬레이션해 "확실히 어렵지만 나다움 유지"로 확정(나다움 지표 함께 비교).
- 화면: 시작 전 색 + 난이도 선택, 마지막 선택 localStorage 기억, 대국 중 난이도 표시, PGN 헤더에 난이도. 설명에 "평소의 길현만 진짜 제 실력이에요" 한 줄.
- DoD: 정합성 테스트에 Elo 1500/1900 픽스처 추가(Python↔웹), 단위·e2e 통과, 운영 배포.

**C8. 전적 저장** — `supabase/migrations/0005_chess.sql`
- `public.chess_games`: id uuid, user_id(→auth.users, on delete cascade), level smallint(1~3), player_color('w'|'b'), result('win'|'draw'|'loss', 사람 기준), termination('checkmate'|'resign'|'stalemate'|'repetition'|'insufficient'|'fifty'), moves text(UCI 공백 구분), plies int, model_version text, created_at. RLS: select·delete 본인만, insert 직접 금지.
- `public.chess_profile`(user_id, show_in_clears boolean default true, 표시 이름·아바타 스냅샷) — 깬 사람 목록 노출 설정.
- RPC `chess_record_game`(security definer): 인증·차단 사용자 검사·값 범위·20초 1판·하루 100판(advisory lock, 방명록 방식).
- 서버 액션: `getUser()` 재검증 → chess.js로 수 목록을 처음부터 다시 두어 합법성·종료 사유·결과 일치 확인(기권은 마지막 국면 미종료만 확인) → RPC. 2수 미만·중단 판은 저장 안 함.
- 로그인: `ALLOWED_NEXT_PATHS`에 `/chess` 추가. 대국 중에는 로그인 버튼을 숨겨 진행 중 판이 날아가지 않게 함.
- `/privacy`: 수집 항목(기보·결과·시각·표시 이름), 목적(전적·깬 사람 목록), 보관(본인 삭제 또는 계정 삭제 시까지), 목록 숨기기 방법.
- DoD: 마이그레이션 적용(사용자 확인 후), RLS 테스트(타인 기록 조회·직접 insert 불가), 위조 입력(불법 수·결과 불일치) 거부 테스트, e2e(로그인 세션) 저장 확인.

**C9. 전적 화면**
- 공개(/chess, 누구나): 난이도별 전체 판수·길현봇 승률. 합계만 반환하는 DB 함수, 개인 정보 없음. 5분 캐시.
- 로그인 사용자: "내 전적"(승/무/패, 난이도별·색별, 최근 10판 + PGN 복사·삭제), **난이도별 깬 사람 목록**(첫 승리 날짜순, 이름·아바타, 인원수; `show_in_clears`가 꺼진 사람 제외). 목록 RPC는 authenticated만 실행 가능. "목록에서 내 이름 숨기기" 토글.
- 관리자 `/admin/chess`: 전체 대국 목록·필터, 기보 보기, 깬 사람 목록에서 숨김(위조 의심 대응), 차단은 기존 `admin_block_user` 재사용.
- DoD: 단위·e2e(비로그인에게 목록 안 보임, 로그인 시 보임), 운영 확인.

### 17.4 리스크
- **승리 위조**: 봇이 브라우저에서 돌아 수 목록 자체는 지어낼 수 있음(서버는 합법성·결과만 검증). 깬 사람 목록은 로그인 사용자에게만 보이고 관리자가 숨길 수 있게 하여 대응. 엔진 도움으로 이기는 것은 막지 않음.
- **표시 이름 노출**: 다른 로그인 사용자에게 이름·아바타가 보임 → 개인정보처리방침 고지 + 숨기기 토글.
- **Elo 외삽**: 미세조정 데이터는 내 수(Elo 900 고정)뿐이라 높은 Elo 입력은 원본 Maia-3 지식에 기댐 → 단계별 나다움 수치로 확인.

### 17.5 C7 결과 (2026-11-30)
- **3단계 Elo 2200으로 확정**(1900 vs 2200 비교, `ml/gilhyeonbot/levels.py`, `data/c7_results.json`). 나다움 = 사이트 int8 모델·샘플링 기준 test 국면에서 내 실제 수 확률.

| Elo 입력 | 내 실제 수 확률 | top-1 | NLL | vs 1100 | vs 1500 |
|---|---|---|---|---|---|
| **900 (평소의 길현)** | 38.6% | 51.4% | 1.76 | 0.23 | 0.08 |
| 1200 | 40.1% | 51.8% | 1.82 | 0.46 | 0.36 |
| **1500 (각성한 길현, 기본)** | 39.4% | 49.3% | 2.03 | 0.65 | 0.45 |
| 1900 | 38.1% | 46.4% | 2.57 | 0.88 | 0.63 |
| **2200 (죽음을 각오한 길현)** | 37.5% | 43.2% | 3.05 | 0.89 | 0.79 |

  내 실제 수를 고를 확률은 단계와 관계없이 38% 안팎으로 유지된다. NLL이 커지는 것은 내 실수 수(낮은 확률 수)를 더 드물게 두기 때문.
- **웹**: `policy.json`에 `levels`·`defaultLevel: 2`. 엔진 `chooseMove(fens, legal, { elo })`로 대국마다 Elo만 바꿈(모델 하나, 추가 다운로드 0). 화면에 난이도 버튼(색 선택 위), 마지막 선택은 localStorage(`gilhyeonbot:level`, 실패해도 무시), 대국 중 "상대: …" 표시, PGN 이름에 단계. 머리말을 "평소의 길현은 … 저와 비슷해요"로, 설명에 "각성한·죽음을 각오한 길현은 더 높은 레이팅을 넣어 강하게" 한 줄.
- **캐시 수정**: 기존엔 `/models/gilhyeonbot/*` 전체가 1년 immutable이라 같은 경로의 policy.json을 고치면 재방문자에게 안 보였음 → `.json`은 `max-age=0, must-revalidate`, 모델만 immutable. 엔진의 JSON fetch는 `cache: "no-cache"`(예전 immutable로 받아 둔 브라우저도 재검증).
- **테스트**: 단위 30/30(난이도 단계·기본값·잘못된 저장값, 단계별 Elo에서 Python↔웹 확률 일치 36국면·Elo가 실제로 최선 수를 바꿈), e2e chess 4 + seo 6 `next start` 두 번 연속 통과, 1440·390px 가로 넘침 0.

### 17.6 C8 결과 (2026-11-30)
- **마이그레이션 `0005_chess.sql`** (운영 적용 완료, 사용자 확인 후): `public.chess_games`(사용자·단계·색·결과·끝난 이유·UCI 수순·plies·모델 버전·관리자 숨김, 결과-사유 일관성 check, RLS select·delete 본인/관리자, insert·update 권한 없음), `public.chess_players`(표시 이름·아바타 스냅샷·`show_in_clears`, 본인 select만), `private.chess_writes`(작성 제한, 30일 뒤 `maintenance_daily`가 삭제), `chess_record_game()` **service_role 전용**(차단·10초 1판·하루 200판·형식 재검사·identity 스냅샷). 모두 `auth.users` on delete cascade. 카탈로그로 확인: authenticated는 chess_games SELECT·DELETE, chess_players SELECT만, RPC 실행 불가.
- **저장 경로 변경(§7.8 보완)**: 사용자 JWT로 RPC를 열면 수 목록을 검증할 수 없어 승리를 지어낼 수 있으므로, 조회수 POST와 같은 방식으로 **`/api/chess/games` POST**가 `getUser()` → `parseSubmission`·`judgeGame`(chess.js로 처음부터 다시 두어 합법성·종료 사유·결과를 서버가 결정, 클라이언트의 결과 값은 받지 않음) → secret key로 RPC. secret key 사용처가 3곳이 됨(조회수 POST·크론·체스 저장). Origin 검사. GET은 로그인 여부·이름(정적 /chess가 세션을 묻는 용도, no-store). proxy matcher에 `/api/chess/:path*` 추가.
- **화면**: 대국 전·후에만 계정 줄 — 비로그인 "로그인하면 전적이 남아요. [GitHub] [Google]", 로그인 "OO 님, 끝난 대국은 전적에 남아요. 로그아웃". 대국 중에는 숨김(두던 판 보호). 끝나면 자동 저장 후 "전적에 저장했어요."/오류 문구. 2수 미만은 저장 안 함. 로그인 후 돌아갈 경로 허용 목록에 `/chess`.
- **개인정보처리방침**(시행일 2026-11-30): 수집 항목(수순·난이도·색·결과·시각·이름·사진), 목적(내 전적·합계 통계·로그인 사용자에게만 보이는 깬 사람 목록·제한), 비로그인 대국 미저장, 로컬 저장소 난이도, 보관(본인 삭제·계정 삭제까지, 저장 시각 30일), 삭제·이름 숨기기 요청 방법.
- **알려진 한계**: 봇이 둔 수인지는 서버가 알 수 없어, 합법적인 수순을 지어내면 승리로 저장될 수 있다(§17.4). 로그인 실패(`?auth=failed`) 안내는 /chess에 따로 표시하지 않는다.
- **테스트**: 단위 35/35(판정: 입력 모양, 체크메이트 색 기준, 기권, 불법 수·끝난 뒤 수·짧은 판, 3회 반복·스테일메이트). e2e(`next start` + 운영 DB, 임시 사용자): 비로그인은 POST 없음, 로그인 기권 판 저장·DB 값 확인, 미종료·불법 수 422, 10초 내 재저장 429, 사용자 토큰의 직접 insert·RPC 거부, 비로그인 POST 401 + 방명록·SEO 회귀 — 19건 통과. 임시 사용자·체스 행 잔존 0 확인.

### 17.7 C8 뒤 보완: 퀸 헌납·3단계 실력 (2026-11-30)
사용자 요청: ① 평소의 길현이 퀸을 자주 던짐 ② 죽음을 각오한 길현이 의도한 레이팅보다 약함. (§17.2-2 "인위적 차단 없음"을 이 요청으로 일부 변경)
- **측정 도구**: `eval_vs_stockfish.py` — 봇 쪽은 사이트와 같은 int8 ONNX·샘플링 규칙, 상대는 Stockfish 17.1 `UCI_Elo` 제한(수당 50ms, 30판). 추정 Elo는 Stockfish 척도(CCRL 기준)라 chess.com 레이팅과 같지 않으며 오차 약 ±70. 같은 설정도 상대 Elo에 따라 100~150 차이가 나서 두 상대의 평균으로 판단.
- **원인(3단계)**: 확률대로 뽑는(온도 1) 방식이라 Elo 2200을 넣어도 낮은 확률의 실수 수를 가끔 둠 → 판당 퀸 헌납 0.4~0.57, 추정 ~1650. 17.1의 시뮬레이션 상대(샘플링한 Maia)도 같은 이유로 약해서 과대평가했음.

| 설정 | vs SF1320 | vs SF1700 | vs SF2000 | 추정(평균) | 판당 퀸 헌납 |
|---|---|---|---|---|---|
| L1 (900, T1) | 0.22 | | | ~1100 | 0.70 |
| **L1 + 퀸 필터** | 0.10 | | | ~940 | 0.27 |
| L2 (1500, T1) | 0.38 | | | ~1240 | 0.53 |
| **L2 + 퀸 필터** | 0.43 | | | ~1270 | 0.10 |
| L3 (2200, T1, 이전) | 0.82 | 0.53 | | ~1650 | 0.40~0.57 |
| L3 + 필터 | 0.83 | | | ~1600 | 0.03 |
| L3 T0.5 + 필터 | 0.90 | 0.80 | | ~1820 | 0.07 |
| **L3 T0.25 + 필터** | | 0.65 | 0.63 | **~1950** | 0.03~0.07 |
| L3 최선 수만 + 필터 | | 0.87 | 0.45 | ~2000 | 0.07~0.17 |

- **나다움**(test 국면에서 내 실제 수 확률): L1 38.6% → 필터 38.7%(내 실제 수 625개 중 퀸 헌납 10개만 빠지고 그 확률이 다른 수로 감), L3 37.5% → T0.25+필터 43.0%(최선 수가 내 수와 43% 일치).
- **결정**: 모든 단계 `avoidQueenHang: true`(퀸 헌납 수 제외, 남은 헌납은 대부분 모든 수가 퀸을 잃는 강제 상황), 3단계 `temperature: 0.25`(최선 수만 두기와 실력은 오차 안에서 같고, 같은 판이 반복되지 않음). L2는 그대로(+필터).
- **구현**: `src/lib/gilhyeonbot/safety.ts`(chess.js, Python `queen_hung`과 204국면·헌납 수 880개 일치 — `safety_fixture.py`·`gilhyeonbot-safety.test.mjs`), `samplingDistribution(…, avoid)`: 최소 확률 컷 뒤 헌납 수 제외, 남는 수가 없으면 헌납 아닌 최선 수, 전부 헌납이면 무시, 온도 0 이하는 최선 수. 엔진은 단계(`Level`)를 받아 Elo·온도·필터 적용.
- **알려진 한계**: 필터는 "둔 직후 퀸이 바로 잡히는가"만 본다. 포크·핀처럼 한 수 더 깊은 전술로 퀸을 잃는 것은 막지 않는다(나다움 유지 목적). 단계 간 간격이 L2 ~1270 → L3 ~1950으로 크다.
- **테스트**: 단위 37/37, e2e(`next start` + 운영 DB) chess 6 + seo 6 통과.

### 17.8 C9 결과 (2026-12-01)
- **마이그레이션 `0006_chess_records.sql`** 운영 적용. 공개 통계, 로그인 사용자용 깬 사람 목록, 본인의 목록 노출 설정, 관리자 대국 숨김·복원 RPC를 추가했다.
- **`/chess`**에서 난이도별 대국 수와 길현봇 승률을 공개한다(공유 캐시 5분). 로그인 사용자는 난이도·색별 전적과 최근 10판의 PGN 복사·삭제, 난이도별 깬 사람 목록과 내 이름 노출 설정을 이용할 수 있다.
- **`/admin/chess`**에서 전체 대국을 페이지 단위로 조회하고 난이도·결과·숨김 상태로 필터링한다. 수순 조회, PGN 복사, 공개 통계·깬 사람 목록에서 대국 숨김·복원, 사용자 차단을 지원한다.
- `npm run check` 통과. 단위 38건과 E2E 13건(체스 7건, SEO 6건)이 통과했다. E2E는 로컬 프로덕션 빌드와 운영 Supabase의 임시 계정으로 검증했다.
