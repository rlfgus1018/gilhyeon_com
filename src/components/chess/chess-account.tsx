"use client";

// 길현봇 전적 로그인 줄 (plan.md §17 C8). 비로그인은 바로 두기, 로그인하면 끝난 대국을 전적에 저장한다.
// 대국 중에는 그리지 않는다(로그인하러 나가면 두던 판이 사라지므로).

import { Button } from "@/components/ui/button";
import { GitHubIcon } from "@/components/icons";
import { signInWith } from "@/lib/auth/actions";

export type Account =
  { kind: "unknown" } | { kind: "anon" } | { kind: "unavailable" } | { kind: "user"; name: string };

export function ChessAccount({ account }: { account: Account }) {
  if (account.kind === "unknown" || account.kind === "unavailable") return null;

  if (account.kind === "user") {
    return (
      <div
        data-testid="chess-account"
        className="text-aux text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1"
      >
        <p>
          <span className="text-foreground font-medium">{account.name}</span> 님, 끝난 대국은 전적에
          남아요.
        </p>
        <form action="/auth/signout" method="post">
          <input type="hidden" name="next" value="/chess" />
          <button type="submit" className="hover:text-foreground underline underline-offset-4">
            로그아웃
          </button>
        </form>
      </div>
    );
  }

  return (
    <div
      data-testid="chess-account"
      className="text-aux text-muted-foreground flex flex-wrap items-center gap-2"
    >
      <p className="mr-1">로그인하면 전적이 남아요.</p>
      <form action={signInWith}>
        <input type="hidden" name="provider" value="github" />
        <input type="hidden" name="next" value="/chess" />
        <Button type="submit" variant="outline" size="sm">
          <GitHubIcon className="size-3.5" />
          GitHub
        </Button>
      </form>
      <form action={signInWith}>
        <input type="hidden" name="provider" value="google" />
        <input type="hidden" name="next" value="/chess" />
        <Button type="submit" variant="outline" size="sm">
          Google
        </Button>
      </form>
    </div>
  );
}
