"use client";

// SPDX-License-Identifier: AGPL-3.0-only
// 길현봇과 체스 (plan.md §16 C6, §17 C7 난이도·C8 전적 저장). 라이선스: ml/gilhyeonbot/LICENSE

import { useEffect, useMemo, useRef, useState } from "react";
import { Chess, type Square } from "chess.js";
import { Chessboard, type PieceDropHandlerArgs, type SquareHandlerArgs } from "react-chessboard";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { type Engine, type LoadProgress, loadEngine } from "@/lib/gilhyeonbot/engine";
import { type Level, levelsOf, resolveLevel, thinkDelayMs } from "@/lib/gilhyeonbot/policy";
import { MIN_PLIES } from "@/lib/gilhyeonbot/record";
import { ChessAccount, type Account } from "./chess-account";
import { ChessRecords } from "./chess-records";

type Color = "w" | "b";
type ColorChoice = Color | "random";
type EngineState =
  | { kind: "loading"; progress: LoadProgress | null }
  | { kind: "ready"; engine: Engine }
  | { kind: "error"; message: string };
type Phase = "setup" | "playing" | "over";
type FromTo = { from: Square; to: Square };
type SaveState =
  | { kind: "saving" }
  | { kind: "saved" }
  | { kind: "skipped"; message: string }
  | { kind: "error"; message: string };

const SAVE_ERRORS: Record<string, string> = {
  AUTH_REQUIRED:
    "로그인이 만료돼 전적을 저장하지 못했어요. 다시 로그인하면 다음 대국부터 저장돼요.",
  USER_BLOCKED: "이 계정은 전적을 저장할 수 없어요.",
  RATE_LIMIT_MINUTE: "대국을 너무 빨리 저장하고 있어요. 이번 대국은 저장하지 못했어요.",
  RATE_LIMIT_DAY: "오늘 저장할 수 있는 대국 수를 넘었어요.",
};

const BOT = "길현봇";
const START_FEN = new Chess().fen();
const PROMOTION_PIECES = [
  { piece: "q", label: "퀸" },
  { piece: "r", label: "룩" },
  { piece: "b", label: "비숍" },
  { piece: "n", label: "나이트" },
] as const;
const COLOR_OPTIONS = [
  ["w", "백 (먼저 둠)"],
  ["b", "흑"],
  ["random", "무작위"],
] as const;

const LEVEL_STORAGE_KEY = "gilhyeonbot:level";

/** 마지막으로 고른 난이도(브라우저에만 저장). 저장소를 못 쓰면 null. */
function readStoredLevel(): number | null {
  try {
    const v = Number(window.localStorage.getItem(LEVEL_STORAGE_KEY));
    return Number.isInteger(v) && v > 0 ? v : null;
  } catch {
    return null;
  }
}

function storeLevel(id: number) {
  try {
    window.localStorage.setItem(LEVEL_STORAGE_KEY, String(id));
  } catch {
    // 사생활 보호 모드 등: 기억하지 못해도 대국에는 지장 없다
  }
}

function uciOf(m: { from: string; to: string; promotion?: string }) {
  return m.from + m.to + (m.promotion ?? "");
}

function resultText(chess: Chess, player: Color): string {
  if (chess.isCheckmate()) {
    return chess.turn() === player
      ? `체크메이트. ${BOT}이 이겼어요.`
      : `체크메이트! ${BOT}을 이겼어요.`;
  }
  if (chess.isStalemate()) return "스테일메이트, 무승부예요.";
  if (chess.isThreefoldRepetition()) return "같은 국면이 세 번 나와 무승부예요.";
  if (chess.isInsufficientMaterial()) return "체크메이트할 기물이 없어 무승부예요.";
  if (chess.isDrawByFiftyMoves()) return "50수 규칙으로 무승부예요.";
  return "무승부예요.";
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function ChessGame() {
  // 대국 전체(반복 판정·PGN용)는 ref, 화면은 fen·sans 상태에서 그린다
  const gameRef = useRef(new Chess());
  const fensRef = useRef<string[]>([START_FEN]);
  const gameIdRef = useRef(0);
  const botRequestRef = useRef<string | null>(null);
  const levelRef = useRef<Level | null>(null);

  const [engineState, setEngineState] = useState<EngineState>({ kind: "loading", progress: null });
  const [colorChoice, setColorChoice] = useState<ColorChoice>("w");
  // 이 컴포넌트는 ssr:false로만 그려지므로 첫 렌더에서 localStorage를 읽어도 된다
  const [levelChoice, setLevelChoice] = useState<number | null>(readStoredLevel);
  const [gameLevel, setGameLevel] = useState<Level | null>(null);
  const [player, setPlayer] = useState<Color>("w");
  const [phase, setPhase] = useState<Phase>("setup");
  const [result, setResult] = useState<string | null>(null);
  const [fen, setFen] = useState(START_FEN);
  const [sans, setSans] = useState<string[]>([]);
  const [lastMove, setLastMove] = useState<FromTo | null>(null);
  const [selected, setSelected] = useState<Square | null>(null);
  const [promotion, setPromotion] = useState<FromTo | null>(null);
  const [copied, setCopied] = useState(false);
  const [account, setAccount] = useState<Account>({ kind: "unknown" });
  const [save, setSave] = useState<SaveState | null>(null);
  const [savedCount, setSavedCount] = useState(0);

  const view = useMemo(() => new Chess(fen), [fen]);
  const policy = engineState.kind === "ready" ? engineState.engine.policy : null;
  const chosenLevel = policy ? resolveLevel(policy, levelChoice) : null;
  const botTurn = phase === "playing" && view.turn() !== player;
  const myTurn = phase === "playing" && view.turn() === player;

  // 모델·런타임은 페이지에 들어온 뒤 내려받는다 (모델 약 7MB + wasm)
  useEffect(() => {
    const ac = new AbortController();
    const gameIds = gameIdRef; // 언마운트 시 진행 중인 봇 수를 무효화
    let engine: Engine | null = null;
    loadEngine((progress) => setEngineState({ kind: "loading", progress }), ac.signal)
      .then((e) => {
        engine = e;
        if (ac.signal.aborted) void e.dispose();
        else setEngineState({ kind: "ready", engine: e });
      })
      .catch((err: unknown) => {
        if (ac.signal.aborted) return;
        console.error("[gilhyeonbot]", err);
        setEngineState({
          kind: "error",
          message: "길현봇을 불러오지 못했어요. 새로고침해 보세요.",
        });
      });
    return () => {
      ac.abort();
      gameIds.current++;
      void engine?.dispose();
    };
  }, []);

  // 로그인 여부(정적 페이지라 브라우저에서 묻는다). 실패하면 그냥 비로그인처럼 둔다.
  useEffect(() => {
    const ac = new AbortController();
    fetch("/api/chess/games", { signal: ac.signal, cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { user: { name: string } | null; available?: boolean } | null) => {
        setAccount(
          d?.user
            ? { kind: "user", name: d.user.name }
            : d?.available === false
              ? { kind: "unavailable" }
              : { kind: "anon" },
        );
      })
      .catch(() => {
        if (!ac.signal.aborted) setAccount({ kind: "anon" });
      });
    return () => ac.abort();
  }, []);

  /** 끝난 대국을 전적에 저장(로그인했을 때만). 결과는 서버가 수 목록을 다시 두어 정한다. */
  function saveGame(resigned: boolean) {
    if (account.kind !== "user" || engineState.kind !== "ready" || !levelRef.current) return;
    const moves = gameRef.current.history({ verbose: true }).map(uciOf);
    if (moves.length < MIN_PLIES) {
      setSave({ kind: "skipped", message: "너무 짧은 대국은 전적에 남기지 않아요." });
      return;
    }
    const id = gameIdRef.current;
    setSave({ kind: "saving" });
    fetch("/api/chess/games", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        level: levelRef.current.id,
        playerColor: player,
        moves,
        resigned,
        modelVersion: engineState.engine.policy.version,
      }),
    })
      .then(async (r) => {
        const d = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
        if (r.ok && d.ok) setSavedCount((n) => n + 1);
        if (id !== gameIdRef.current) return;
        if (r.ok && d.ok) setSave({ kind: "saved" });
        else {
          if (d.error === "AUTH_REQUIRED") setAccount({ kind: "anon" });
          setSave({
            kind: "error",
            message:
              SAVE_ERRORS[d.error ?? ""] ?? "전적을 저장하지 못했어요. 잠시 후 다시 시도해 주세요.",
          });
        }
      })
      .catch(() => {
        if (id === gameIdRef.current)
          setSave({ kind: "error", message: "전적을 저장하지 못했어요. 연결을 확인해 주세요." });
      });
  }

  function applyMove(from: string, to: string, promo?: string): boolean {
    const game = gameRef.current;
    let san: string;
    try {
      san = game.move({ from, to, promotion: promo }).san;
    } catch {
      return false;
    }
    fensRef.current.push(game.fen());
    setFen(game.fen());
    setSans((s) => [...s, san]);
    setLastMove({ from: from as Square, to: to as Square });
    setSelected(null);
    if (game.isGameOver()) {
      setPhase("over");
      setResult(resultText(game, player));
      saveGame(false);
    }
    return true;
  }

  // 봇 차례: 같은 국면에 한 번만 요청한다(Strict Mode에서 effect가 두 번 돌아도)
  useEffect(() => {
    if (engineState.kind !== "ready" || !botTurn) return;
    const requestKey = `${gameIdRef.current}:${fensRef.current.length}`;
    if (botRequestRef.current === requestKey) return;
    botRequestRef.current = requestKey;
    const id = gameIdRef.current;
    const engine = engineState.engine;
    const game = gameRef.current;
    (async () => {
      const move = await engine.chooseMove(
        fensRef.current,
        game.moves({ verbose: true }).map(uciOf),
        { level: levelRef.current },
      );
      const moveNumber = Math.ceil(fensRef.current.length / 2);
      await sleep(Math.max(0, thinkDelayMs(moveNumber, engine.policy) - move.inferenceMs));
      if (id !== gameIdRef.current) return;
      applyMove(move.uci.slice(0, 2), move.uci.slice(2, 4), move.uci[4]);
    })().catch((err: unknown) => {
      console.error("[gilhyeonbot]", err);
      if (id === gameIdRef.current) {
        setEngineState({
          kind: "error",
          message: "길현봇이 수를 고르다 멈췄어요. 새로고침해 보세요.",
        });
      }
    });
    // applyMove는 매 렌더 새로 만들어지지만 읽는 값(player)은 대국 중 바뀌지 않는다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engineState, botTurn, fen]);

  const start = () => {
    gameIdRef.current++;
    botRequestRef.current = null;
    gameRef.current = new Chess();
    fensRef.current = [START_FEN];
    levelRef.current = chosenLevel;
    setGameLevel(chosenLevel);
    const color: Color = colorChoice === "random" ? (Math.random() < 0.5 ? "w" : "b") : colorChoice;
    setPlayer(color);
    setFen(START_FEN);
    setSans([]);
    setLastMove(null);
    setSelected(null);
    setPromotion(null);
    setResult(null);
    setCopied(false);
    setSave(null);
    setPhase("playing");
  };

  const resign = () => {
    gameIdRef.current++;
    setPromotion(null);
    setSelected(null);
    setPhase("over");
    setResult(`기권했어요. ${BOT}이 이겼어요.`);
    saveGame(true);
  };

  /** 사람 수 시도. 승격이면 고르는 창을 띄우고 false(말은 제자리로). */
  const tryMove = (from: Square, to: Square) => {
    if (!myTurn || promotion) return false;
    const moves = view.moves({ square: from, verbose: true }).filter((m) => m.to === to);
    if (moves.length === 0) return false;
    if (moves.some((m) => m.promotion)) {
      setPromotion({ from, to });
      setSelected(null);
      return false;
    }
    return applyMove(from, to);
  };

  const onPieceDrop = ({ sourceSquare, targetSquare }: PieceDropHandlerArgs) =>
    targetSquare ? tryMove(sourceSquare as Square, targetSquare as Square) : false;

  const onSquareClick = ({ square, piece }: SquareHandlerArgs) => {
    if (!myTurn || promotion) return;
    const sq = square as Square;
    if (selected && selected !== sq && tryMove(selected, sq)) return;
    const own = piece !== null && piece.pieceType[0] === player;
    setSelected(own && selected !== sq ? sq : null);
  };

  const squareStyles = useMemo(() => {
    const styles: Record<string, React.CSSProperties> = {};
    if (lastMove) {
      styles[lastMove.from] = { background: "var(--chess-last)" };
      styles[lastMove.to] = { background: "var(--chess-last)" };
    }
    if (selected) {
      styles[selected] = { background: "var(--chess-selected)" };
      for (const m of view.moves({ square: selected, verbose: true })) {
        styles[m.to] = {
          ...styles[m.to],
          backgroundImage: m.captured
            ? "radial-gradient(circle, transparent 58%, var(--chess-hint) 60%)"
            : "radial-gradient(circle, var(--chess-hint) 22%, transparent 24%)",
        };
      }
    }
    if (view.inCheck()) {
      const king = view
        .board()
        .flat()
        .find((p) => p?.type === "k" && p.color === view.turn());
      if (king) {
        styles[king.square] = {
          ...styles[king.square],
          boxShadow: "inset 0 0 0 4px var(--chess-check)",
        };
      }
    }
    return styles;
  }, [view, lastMove, selected]);

  const rows: [number, string, string | undefined][] = [];
  for (let i = 0; i < sans.length; i += 2) rows.push([i / 2 + 1, sans[i], sans[i + 1]]);

  const copyPgn = async () => {
    const game = gameRef.current;
    game.setHeader("Event", "gilhyeon.com 길현봇과 체스");
    game.setHeader("Site", "https://gilhyeon.com/chess");
    game.setHeader("Date", new Date().toISOString().slice(0, 10).replaceAll("-", "."));
    const botName = gameLevel ? `${BOT} (${gameLevel.name})` : BOT;
    game.setHeader("White", player === "w" ? "방문자" : botName);
    game.setHeader("Black", player === "b" ? "방문자" : botName);
    try {
      await navigator.clipboard.writeText(game.pgn());
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  let status: string;
  if (engineState.kind === "error") status = engineState.message;
  else if (engineState.kind === "loading") {
    const p = engineState.progress;
    status = `${BOT}을 불러오는 중이에요.`;
    if (p?.total) status += ` ${Math.floor((p.loaded / p.total) * 100)}%`;
    else if (p) status += ` ${(p.loaded / 1024 / 1024).toFixed(1)}MB`;
  } else if (phase === "setup") status = "난이도와 색을 고르고 대국을 시작하세요.";
  else if (phase === "over") status = result ?? "대국이 끝났어요.";
  else if (botTurn) status = `${BOT}이 생각하고 있어요.`;
  else status = view.inCheck() ? "체크! 내 차례예요." : "내 차례예요.";

  return (
    <div data-accent="mint" className="space-y-12">
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,560px)_minmax(0,1fr)] lg:gap-10">
        <div className="relative">
          <div
            className="border-border overflow-hidden rounded-[var(--radius-card)] border"
            data-testid="chessboard"
            data-fen={fen}
            data-player={player}
          >
            <Chessboard
              options={{
                id: "gilhyeonbot",
                position: fen,
                boardOrientation: player === "w" ? "white" : "black",
                allowDragging: myTurn && !promotion,
                allowDrawingArrows: false,
                // 판이 한 화면에 들어오므로 끄는 동안 페이지가 밀리지 않게 한다
                allowAutoScroll: false,
                canDragPiece: ({ piece }) => myTurn && piece.pieceType[0] === player,
                onPieceDrop,
                onSquareClick,
                squareStyles,
                lightSquareStyle: { backgroundColor: "var(--chess-light)" },
                darkSquareStyle: { backgroundColor: "var(--chess-dark)" },
                lightSquareNotationStyle: { color: "var(--chess-dark)" },
                darkSquareNotationStyle: { color: "var(--chess-light)" },
                animationDurationInMs: 180,
              }}
            />
          </div>
          {promotion && (
            <div
              role="dialog"
              aria-label="승격할 기물 고르기"
              className="bg-background/80 absolute inset-0 flex items-center justify-center rounded-[var(--radius-card)]"
            >
              <div className="bg-card border-border space-y-3 rounded-[var(--radius-card)] border p-4">
                <p className="text-aux font-medium">어떤 기물로 승격할까요?</p>
                <div className="flex flex-wrap gap-2">
                  {PROMOTION_PIECES.map(({ piece, label }) => (
                    <Button
                      key={piece}
                      variant="outline"
                      size="lg"
                      onClick={() => {
                        const { from, to } = promotion;
                        setPromotion(null);
                        applyMove(from, to, piece);
                      }}
                    >
                      {label}
                    </Button>
                  ))}
                </div>
                <Button variant="ghost" size="sm" onClick={() => setPromotion(null)}>
                  취소
                </Button>
              </div>
            </div>
          )}
        </div>

        <div className="space-y-6">
          <p
            role="status"
            aria-live="polite"
            data-testid="chess-status"
            className={cn(
              "text-item font-semibold",
              engineState.kind === "error" && "text-destructive",
            )}
          >
            {status}
          </p>
          {phase === "over" && save && (
            <p
              data-testid="chess-save"
              className={cn(
                "text-aux -mt-4",
                save.kind === "error" ? "text-destructive" : "text-muted-foreground",
              )}
            >
              {save.kind === "saving"
                ? "전적에 저장하는 중이에요."
                : save.kind === "saved"
                  ? "전적에 저장했어요."
                  : save.message}
            </p>
          )}

          <div className="space-y-4">
            {phase !== "playing" && policy && chosenLevel && (
              <fieldset>
                <legend className="text-aux text-muted-foreground mb-2">난이도</legend>
                <div className="flex flex-wrap gap-2">
                  {levelsOf(policy).map((level) => (
                    <Button
                      key={level.id}
                      variant={chosenLevel.id === level.id ? "default" : "outline"}
                      aria-pressed={chosenLevel.id === level.id}
                      onClick={() => {
                        setLevelChoice(level.id);
                        storeLevel(level.id);
                      }}
                    >
                      {level.name}
                    </Button>
                  ))}
                </div>
              </fieldset>
            )}
            {phase !== "setup" && gameLevel && (
              <p className="text-aux text-muted-foreground" data-testid="chess-level">
                상대: {gameLevel.name}
              </p>
            )}
            {phase !== "playing" && (
              <fieldset>
                <legend className="text-aux text-muted-foreground mb-2">내 색</legend>
                <div className="flex flex-wrap gap-2">
                  {COLOR_OPTIONS.map(([value, label]) => (
                    <Button
                      key={value}
                      variant={colorChoice === value ? "default" : "outline"}
                      aria-pressed={colorChoice === value}
                      onClick={() => setColorChoice(value)}
                    >
                      {label}
                    </Button>
                  ))}
                </div>
              </fieldset>
            )}
            <div className="flex flex-wrap gap-2">
              {phase === "playing" ? (
                <Button variant="outline" size="lg" onClick={resign}>
                  기권
                </Button>
              ) : (
                <Button size="lg" onClick={start} disabled={engineState.kind !== "ready"}>
                  {phase === "over" ? "다시 두기" : "대국 시작"}
                </Button>
              )}
              {sans.length > 0 && (
                <Button variant="ghost" size="lg" onClick={copyPgn}>
                  {copied ? "PGN 복사됨" : "PGN 복사"}
                </Button>
              )}
            </div>
          </div>

          {rows.length > 0 && (
            <section aria-labelledby="moves-heading">
              <h2 id="moves-heading" className="text-aux text-muted-foreground mb-2">
                기보
              </h2>
              <ol
                data-testid="move-list"
                className="border-border text-aux max-h-72 overflow-y-auto rounded-[var(--radius-card)] border font-mono"
              >
                {rows.map(([n, w, b]) => (
                  <li key={n} className="odd:bg-muted/50 grid grid-cols-[3rem_1fr_1fr] px-3 py-1">
                    <span className="text-muted-foreground">{n}.</span>
                    <span>{w}</span>
                    <span>{b ?? ""}</span>
                  </li>
                ))}
              </ol>
            </section>
          )}

          {phase !== "playing" && <ChessAccount account={account} />}
        </div>
      </div>
      <ChessRecords
        account={account}
        levels={policy ? levelsOf(policy) : null}
        refreshKey={savedCount}
      />
    </div>
  );
}
