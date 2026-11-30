# gilhyeonbot (ml)

chess.com `kaion1018` 기보로 길현봇을 학습하는 로컬 파이프라인. 설계는 루트 `plan.md` §16.
이 폴더는 배포되지 않는다(`.vercelignore`). `data/`·`.venv/`는 커밋하지 않는다.

## 환경

```bash
py -3.11 -m venv .venv
./.venv/Scripts/python -m pip install torch==2.8.0 --index-url https://download.pytorch.org/whl/cpu
./.venv/Scripts/python -m pip install -r requirements.txt
```

기본 Python 3.13 환경의 torch는 OpenMP 충돌로 실행되지 않으므로 이 가상환경만 쓴다.
`requirements.txt`는 pip가 cp949로 읽으므로 한글 주석을 넣지 않는다.

## C1 수집·파싱

```bash
./.venv/Scripts/python fetch.py   # data/raw/YYYY-MM.json (받은 달은 건너뜀, 최신 달은 다시 받음)
./.venv/Scripts/python parse.py   # data/games.jsonl, data/positions.jsonl, data/summary.json
```

Windows 콘솔에서 한글 출력이 깨지면 `PYTHONIOENCODING=utf-8`을 붙인다.

| 파일              | 단위         | 주요 필드                                                                                                         |
| ----------------- | ------------ | ----------------------------------------------------------------------------------------------------------------- |
| `games.jsonl`     | 게임         | `game_id`, `end_time`, `split`, `color`, `time_class`, `rated`, `my_rating`, `opp_rating`, `result`, `moves`(UCI) |
| `positions.jsonl` | 내 차례 국면 | `game_id`, `ply`, `fen`, `key`(수 카운터 뺀 FEN), `move`, `san`, `clock_before`, `time_spent`, `split`            |

- 표준 체스(`rules == "chess"`)만 쓴다.
- 분할: 게임 단위·종료 시각순 70/15/15 (train/val/test).
- 상대 아이디는 저장하지 않는다.

## C2 기준선 평가

```bash
./.venv/Scripts/python eval_baselines.py   # data/c2_results.json (CPU 약 40분, 대부분 Maia-3 23M)
```

`common.py`(데이터 로드·Maia-3 입력·지표)는 C3 이후에도 쓴다. 이 폴더의 스크립트는 `python -I`로 실행하지 않는다(같은 폴더의 `common`을 못 찾는다).
Maia-2 가중치는 `maia2_models/`(280MB), Maia-3은 Hugging Face 캐시에 받는다. 둘 다 커밋하지 않는다.

## C3 미세조정

```bash
./.venv/Scripts/python finetune.py --quick   # 동작 확인(설정 1개, 1에폭)
./.venv/Scripts/python finetune.py           # 설정 탐색 → 시드 3개 → data/c3/maia3-5m-gilhyeon.pt (CPU 약 50분)
```

## C4 내보내기

```bash
./.venv/Scripts/python export.py   # → public/models/gilhyeonbot/v1/{model.onnx,book.json,meta.json}, tests/fixtures/gilhyeonbot/parity.json
cd ../.. && npm run test:unit      # TS 인코딩(src/lib/gilhyeonbot/encode.ts)·onnxruntime-web 정합성
```

- `aten::rms_norm`은 opset 17로 내보낼 수 없어 내보내기 직전에 같은 계산의 모듈로 바꾼다(출력 차이 0).
- int8 동적 양자화는 fp32 대비 test NLL +0.01·top-1 −0.5%p 이내일 때만 채택한다.
- 모델을 다시 내보내면 `v1`을 올리고(`v2`) 사이트의 경로도 바꾼다(파일은 영구 캐시).

## C5 수 선택 정책

```bash
./.venv/Scripts/python tune_policy.py   # → public/models/gilhyeonbot/v1/policy.json, data/c5_results.json
```

온도·북 비중·최소 확률 컷은 사이트와 같은 int8 모델로 val에서 고른다. 사이트 쪽 구현은 `src/lib/gilhyeonbot/policy.ts`, 테스트는 `tests/unit/gilhyeonbot-policy.test.mjs`.

## C7 난이도

```bash
./.venv/Scripts/python analyze_strength.py      # 퀸 헌납 비율(내 수 vs 모델)·설정별 대국 시뮬레이션 → data/strength_results.json
./.venv/Scripts/python levels.py --write        # 단계별 나다움·강함 측정, policy.json levels, tests/fixtures/gilhyeonbot/levels.json
```

난이도는 같은 모델에 넣는 Elo를 바꾸고, 모든 단계에서 퀸 헌납 수를 뺀다(§17.7). 3단계는 온도 0.25.

```bash
./.venv/Scripts/python eval_vs_stockfish.py --grid --games 30   # Stockfish(UCI_Elo 제한) 상대 실력 측정 → data/sf_results.json
./.venv/Scripts/python safety_fixture.py                         # 퀸 헌납 판정 Python↔TS 정합성 픽스처
```

Stockfish는 측정용으로만 `data/stockfish/`에 둔다(공식 GitHub 릴리스, GPL, 배포하지 않음). `tune_policy.py`를 다시 돌리면 policy.json의 levels가 사라지므로 그 뒤에 `levels.py --write`를 다시 돌린다.

## 라이선스

이 폴더와 이후의 봇 코드·가중치는 AGPL-3.0([`LICENSE`](./LICENSE))이다(Maia-3 기반, `plan.md` §16.6).
