import { expect, test, type Page } from "@playwright/test";

/**
 * 길현봇과 체스 (plan.md §16 C6, §17 C7): 모델 로드 → 대국 시작 → 사람 수 → 봇 응수, 흑 선택 시 봇 선수,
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

test("정적 자산: 모델은 영구 캐시, 대국 기록 요청 없음", async ({ page }) => {
  const requests: string[] = [];
  page.on("request", (r) => requests.push(new URL(r.url()).pathname));
  await waitReady(page);
  const model = await page.request.get("/models/gilhyeonbot/v1/model.onnx");
  expect(model.ok()).toBe(true);
  expect(model.headers()["cache-control"]).toContain("immutable");
  // 정책 JSON은 같은 경로에서 바뀔 수 있어(난이도 등) 재검증한다
  const policy = await page.request.get("/models/gilhyeonbot/v1/policy.json");
  expect(policy.headers()["cache-control"]).toContain("must-revalidate");
  expect((await policy.json()).levels).toHaveLength(3);
  // 북 비중 0이면 book.json을 받지 않는다
  expect(requests).not.toContain("/models/gilhyeonbot/v1/book.json");
  expect(requests.filter((p) => p.startsWith("/api/"))).toEqual([]);
});
