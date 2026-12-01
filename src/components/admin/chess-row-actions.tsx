"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { setChessGameHidden } from "@/app/admin/(gated)/chess/actions";
import { blockGuestbookUser } from "@/app/admin/(gated)/guestbook/actions";

/** 길현봇 대국 한 줄의 관리: 숨기기/복원, 사용자 차단(인라인 확인), PGN 복사 (plan.md §17 C9) */
export function ChessRowActions({
  id,
  userId,
  playerName,
  hidden,
  blocked,
  isSelf,
  pgn,
}: {
  id: string;
  userId: string;
  playerName: string;
  hidden: boolean;
  blocked: boolean;
  isSelf: boolean;
  pgn: string;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [confirmBlock, setConfirmBlock] = useState(false);
  const [copied, setCopied] = useState(false);

  const run = (fn: () => Promise<{ ok: true } | { ok: false; message: string }>) =>
    start(async () => {
      setError(null);
      const r = await fn();
      if (!r.ok) setError(r.message);
      setConfirmBlock(false);
      router.refresh();
    });

  return (
    <div className="flex flex-wrap items-center gap-1">
      {error && (
        <p role="alert" className="text-destructive text-xs">
          {error}
        </p>
      )}
      <Button
        size="xs"
        variant="ghost"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(pgn);
            setCopied(true);
          } catch {
            setCopied(false);
          }
        }}
      >
        {copied ? "복사됨" : "PGN"}
      </Button>
      <Button
        size="xs"
        variant="outline"
        disabled={pending}
        onClick={() => run(() => setChessGameHidden(id, !hidden))}
      >
        {hidden ? "복원" : "숨기기"}
      </Button>
      {!isSelf &&
        !blocked &&
        (confirmBlock ? (
          <span className="flex items-center gap-1 text-xs">
            {playerName} 님 차단?
            <Button
              size="xs"
              variant="destructive"
              disabled={pending}
              onClick={() =>
                run(async () => {
                  const r = await blockGuestbookUser({
                    userId,
                    reason: "체스 전적 의심",
                    hideAll: false,
                  });
                  return r.ok ? r : { ok: false, message: r.message };
                })
              }
            >
              확인
            </Button>
            <Button size="xs" variant="ghost" onClick={() => setConfirmBlock(false)}>
              취소
            </Button>
          </span>
        ) : (
          <Button size="xs" variant="ghost" onClick={() => setConfirmBlock(true)}>
            차단
          </Button>
        ))}
    </div>
  );
}
