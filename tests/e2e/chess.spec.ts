import { expect, test, type Page } from "@playwright/test";
import {
  adminClient,
  anonClient,
  createTestUser,
  e2eConfigured,
  userClient,
} from "./helpers/admin-session";

/**
 * 길현봇과 체스 (plan.md §16 C6, §17 C7~C9): 모델 로드 → 대국 시작 → 사람 수 → 봇 응수, 흑 선택 시 봇 선수,
 * 난이도 선택·기억.
 * 실제 모델·wasm을 내려받으므로 첫 로드가 느릴 수 있다.
 */

const square = (page: Page, sq: string) => page.locator(`[id="gilhyeonbot-square-${sq}"]`);
const status = (page: Page) => page.getByTestId("chess-status");
const fen = (page: Page) => page.getByTestId("chessboard").getAttribute("data-fen");

/** 사람처럼 여러 단계로 끈다(드래그 감지에 활성화 거리가 있어 dragTo의 순간 이동은 무시된다). */
async function drag(page: Page, from: string, to: string) {
  await square(page, from).scrollIntoViewIfNeeded();
  const a = await square(page, from).boundingBox();
  const b = await square(page, to).boundingBox();
  if (!a || !b) throw new Error("칸을 찾지 못했습니다");
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 });
  await page.mouse.up();
}

async function waitReady(page: Page) {
  await page.goto("/chess");
  await expect(page.getByRole("heading", { level: 1, name: "길현봇과 체스" })).toBeVisible();
  await expect(status(page)).toHaveText("난이도와 색을 고르고 대국을 시작하세요.", {
    timeout: 60_000,
  });
}

test("백으로 두면 클릭으로 수를 두고 봇이 응수한다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));

  await waitReady(page);
  await page.getByRole("button", { name: "대국 시작" }).click();
  await expect(status(page)).toHaveText("내 차례예요.");

  await square(page, "e2").click();
  await square(page, "e4").click();
  await expect(page.getByTestId("move-list")).toContainText("e4");
  // 봇 응수(생각 시간 최대 3초) 후 다시 내 차례
  await expect(status(page)).toHaveText("내 차례예요.", { timeout: 15_000 });
  await expect(
    page.getByTestId("move-list").locator("li").first().locator("span").nth(2),
  ).not.toBeEmpty();
  expect(await fen(page)).toMatch(/ w /);

  // 기권 → 다시 두기
  await page.getByRole("button", { name: "기권" }).click();
  await expect(status(page)).toHaveText("기권했어요. 길현봇이 이겼어요.");
  await expect(page.getByRole("button", { name: "다시 두기" })).toBeEnabled();
  expect(errors).toEqual([]);
});

test("흑을 고르면 판이 뒤집히고 봇이 먼저 둔다", async ({ page }) => {
  await waitReady(page);
  await page.getByRole("button", { name: "흑" }).click();
  await page.getByRole("button", { name: "대국 시작" }).click();
  await expect(page.getByTestId("chessboard")).toHaveAttribute("data-player", "b");
  await expect(page.getByTestId("move-list")).toBeVisible({ timeout: 15_000 });
  await expect(status(page)).toHaveText("내 차례예요.");
  expect(await fen(page)).toMatch(/ b /);
  // 끌어다 놓기로 두기 (백의 첫 수가 무엇이든 1…e5는 합법)
  await drag(page, "e7", "e5");
  await expect(page.getByTestId("move-list")).toContainText("e5");
});

test("난이도: 기본은 각성한 길현, 고른 단계는 새로고침해도 기억한다", async ({ page }) => {
  await waitReady(page);
  const level = (name: string) => page.getByRole("button", { name, exact: true });
  await expect(level("각성한 길현")).toHaveAttribute("aria-pressed", "true");
  await level("죽음을 각오한 길현").click();
  await expect(level("죽음을 각오한 길현")).toHaveAttribute("aria-pressed", "true");

  await page.reload();
  await expect(status(page)).toHaveText("난이도와 색을 고르고 대국을 시작하세요.", {
    timeout: 60_000,
  });
  await expect(level("죽음을 각오한 길현")).toHaveAttribute("aria-pressed", "true");

  await page.getByRole("button", { name: "흑" }).click();
  await page.getByRole("button", { name: "대국 시작" }).click();
  await expect(page.getByTestId("chess-level")).toHaveText("상대: 죽음을 각오한 길현");
  // 대국 중에는 난이도를 바꿀 수 없다
  await expect(level("평소의 길현")).toHaveCount(0);
  await expect(status(page)).toHaveText("내 차례예요.", { timeout: 15_000 });
});

test("정적 자산: 모델은 영구 캐시, 비로그인은 기록 저장 요청 없음", async ({ page }) => {
  const requests: string[] = [];
  page.on("request", (r) => requests.push(`${r.method()} ${new URL(r.url()).pathname}`));
  await waitReady(page);
  const model = await page.request.get("/models/gilhyeonbot/v1/model.onnx");
  expect(model.ok()).toBe(true);
  expect(model.headers()["cache-control"]).toContain("immutable");
  // 정책 JSON은 같은 경로에서 바뀔 수 있어(난이도 등) 재검증한다
  const policy = await page.request.get("/models/gilhyeonbot/v1/policy.json");
  expect(policy.headers()["cache-control"]).toContain("must-revalidate");
  expect((await policy.json()).levels).toHaveLength(3);
  // 북 비중 0이면 book.json을 받지 않는다
  expect(requests).not.toContain("GET /models/gilhyeonbot/v1/book.json");

  // 비로그인: 로그인 안내만, 기권해도 저장 요청(POST) 없음
  await expect(page.getByTestId("chess-account")).toContainText("로그인하면 전적이 남아요.");
  await page.getByRole("button", { name: "대국 시작" }).click();
  await expect(page.getByTestId("chess-account")).toHaveCount(0); // 대국 중에는 숨김
  await square(page, "e2").click();
  await square(page, "e4").click();
  await expect(status(page)).toHaveText("내 차례예요.", { timeout: 15_000 });
  await page.getByRole("button", { name: "기권" }).click();
  await expect(page.getByTestId("chess-save")).toHaveCount(0);
  expect(requests.filter((r) => r.startsWith("POST /api/"))).toEqual([]);
  expect(requests).toContain("GET /api/chess/games");
});

test.describe("로그인: 끝난 대국을 전적에 저장 (plan.md §17 C8)", () => {
  test.skip(!e2eConfigured, "Supabase 환경변수(.env.local)가 필요해요");

  test("기권한 대국이 서버 판정으로 저장되고, 가짜 결과는 거부된다", async ({
    browser,
    baseURL,
  }) => {
    const user = await createTestUser(baseURL!, { admin: false });
    const ctx = await browser.newContext({ baseURL, locale: "ko-KR" });
    try {
      await ctx.addCookies(user.cookies);
      const page = await ctx.newPage();
      await waitReady(page);
      await expect(page.getByTestId("chess-account")).toContainText("E2E 방문자");
      await page.getByRole("button", { name: "평소의 길현", exact: true }).click();
      await page.getByRole("button", { name: "대국 시작" }).click();
      await square(page, "e2").click();
      await square(page, "e4").click();
      await expect(status(page)).toHaveText("내 차례예요.", { timeout: 15_000 });
      await page.getByRole("button", { name: "기권" }).click();
      await expect(page.getByTestId("chess-save")).toHaveText("전적에 저장했어요.");

      const { data: rows } = await adminClient()
        .from("chess_games")
        .select("level, player_color, result, termination, plies, moves, model_version")
        .eq("user_id", user.id);
      expect(rows).toHaveLength(1);
      expect(rows![0]).toMatchObject({
        level: 1,
        player_color: "w",
        result: "loss",
        termination: "resign",
        plies: 2,
        model_version: "v1",
      });
      expect(rows![0].moves).toMatch(/^e2e4 [a-h][1-8][a-h][1-8]$/);

      // 끝나지 않은 판을 기권 없이 보내거나 불법 수를 보내면 저장되지 않는다
      const post = (data: object) => page.request.post("/api/chess/games", { data });
      const bad1 = await post({
        level: 3,
        playerColor: "w",
        moves: ["e2e4", "e7e5"],
        resigned: false,
        modelVersion: "v1",
      });
      expect(bad1.status()).toBe(422);
      const bad2 = await post({
        level: 3,
        playerColor: "w",
        moves: ["e2e4", "e2e4"],
        resigned: true,
        modelVersion: "v1",
      });
      expect(bad2.status()).toBe(422);
      // 10초 안의 두 번째 저장은 작성 제한
      const tooSoon = await page.request.post("/api/chess/games", {
        data: {
          level: 3,
          playerColor: "w",
          moves: ["e2e4", "e7e5"],
          resigned: true,
          modelVersion: "v1",
        },
      });
      expect(tooSoon.status()).toBe(429);

      // 사용자 토큰으로는 DB에 직접 넣거나 저장 함수를 부를 수 없다(서버 검증 우회 불가)
      const db = userClient(user.accessToken);
      const insert = await db.from("chess_games").insert({
        user_id: user.id,
        level: 3,
        player_color: "b",
        result: "win",
        termination: "checkmate",
        moves: "f2f3 e7e5 g2g4 d8h4",
        plies: 4,
        model_version: "v1",
      });
      expect(insert.error).not.toBeNull();
      const rpc = await db.rpc("chess_record_game", {
        p_user: user.id,
        p_level: 3,
        p_color: "b",
        p_result: "win",
        p_termination: "checkmate",
        p_moves: "f2f3 e7e5 g2g4 d8h4",
        p_plies: 4,
        p_model: "v1",
      });
      expect(rpc.error).not.toBeNull();
      // 본인 기록은 읽을 수 있다
      const mine = await db.from("chess_games").select("id");
      expect(mine.data).toHaveLength(1);
      const { count } = await adminClient()
        .from("chess_games")
        .select("id", { count: "exact", head: true })
        .eq("user_id", user.id);
      expect(count).toBe(1);
    } finally {
      await ctx.close();
      await user.cleanup();
    }
  });

  test("비로그인 저장 요청은 401", async ({ request }) => {
    const res = await request.post("/api/chess/games", {
      data: {
        level: 1,
        playerColor: "b",
        moves: ["f2f3", "e7e5", "g2g4", "d8h4"],
        resigned: false,
        modelVersion: "v1",
      },
    });
    expect(res.status()).toBe(401);
  });
});

test.describe("전적 화면: 내 전적·깬 사람·관리자 숨김 (plan.md §17 C9)", () => {
  test.skip(!e2eConfigured, "Supabase 환경변수(.env.local)가 필요해요");

  test("이긴 대국이 내 전적·깬 사람 목록에 나오고, 숨기기·관리자 숨김·삭제가 반영된다", async ({
    browser,
    baseURL,
  }) => {
    const visitor = await createTestUser(baseURL!, { admin: false });
    const admin = await createTestUser(baseURL!, { admin: true });
    const vCtx = await browser.newContext({ baseURL, locale: "ko-KR" });
    const aCtx = await browser.newContext({ baseURL, locale: "ko-KR" });
    try {
      await vCtx.addCookies(visitor.cookies);
      await aCtx.addCookies(admin.cookies);
      const page = await vCtx.newPage();
      // 3단계를 흑으로 이긴 대국(합법 수순) 저장
      const saved = await page.request.post("/api/chess/games", {
        data: {
          level: 3,
          playerColor: "b",
          moves: ["f2f3", "e7e5", "g2g4", "d8h4"],
          resigned: false,
          modelVersion: "v1",
        },
      });
      expect(saved.status()).toBe(200);
      const { id: gameId } = (await saved.json()) as { id: string };

      const my = page.getByTestId("chess-my-records");
      const clears3 = page.getByTestId("chess-clears-3");
      const myClear = clears3.getByText("(나)", { exact: true });
      await page.goto("/chess");
      await expect(my).toContainText("1판 · 1승 0무 0패");
      await expect(my).toContainText("흑 1판 · 1승 0무 0패");
      await expect(my).toContainText("백 0판 · 0승 0무 0패");
      await expect(my).toContainText("체크메이트");
      await expect(myClear).toBeVisible();

      // 목록에서 내 이름 숨기기 → 보이기
      await page.getByRole("button", { name: "목록에서 내 이름 숨기기" }).click();
      await expect(myClear).toHaveCount(0);
      await page.getByRole("button", { name: "목록에 내 이름 보이기" }).click();
      await expect(myClear).toBeVisible();

      // 관리자: 목록에서 그 대국을 숨기면 깬 사람 목록에서 빠진다
      const aPage = await aCtx.newPage();
      await aPage.goto("/admin/chess");
      const row = aPage.getByTestId(`admin-chess-game-${gameId}`);
      await expect(row).toContainText("방문자");
      await expect(row).toContainText("죽음을 각오한 길현");
      await row.getByRole("button", { name: "숨기기" }).click();
      await expect(row.getByText("숨김", { exact: true })).toBeVisible();
      await page.reload();
      await expect(my).toContainText("1판 · 1승 0무 0패"); // 내 전적에는 남는다
      await expect(clears3).toBeVisible();
      await expect(myClear).toHaveCount(0);

      await aPage.getByRole("link", { name: "숨김", exact: true }).click();
      await expect(row).toBeVisible();
      await row.getByRole("button", { name: "복원" }).click();
      await expect(row).toHaveCount(0);
      await page.reload();
      await expect(myClear).toBeVisible();

      // 내 기록 삭제
      await my.getByRole("button", { name: /대국 기록 삭제/ }).click();
      await my.getByRole("button", { name: "지우기" }).click();
      await expect(my).toContainText("아직 저장된 대국이 없어요.");

      // 비로그인: 공개 통계만, 깬 사람 목록 없음, RPC도 거부
      const anonPage = await browser.newPage({ baseURL });
      const stats = await anonPage.request.get("/api/chess/stats");
      expect(stats.ok()).toBe(true);
      expect(stats.headers()["cache-control"]).toContain("s-maxage=300");
      expect(stats.headers()["set-cookie"]).toBeUndefined();
      await anonPage.goto("/chess");
      await expect(anonPage.getByTestId("chess-stats")).toBeVisible();
      await expect(anonPage.getByTestId("chess-clears")).toHaveCount(0);
      await anonPage.close();
      expect((await anonClient().rpc("chess_clears")).error).not.toBeNull();
      expect(
        (
          await userClient(visitor.accessToken).rpc("chess_set_hidden", {
            p_id: "00000000-0000-0000-0000-000000000000",
            p_hidden: true,
          })
        ).error?.message,
      ).toMatch(/FORBIDDEN/);
    } finally {
      await vCtx.close();
      await aCtx.close();
      try {
        await visitor.cleanup();
      } finally {
        await admin.cleanup();
      }
    }
  });
});
