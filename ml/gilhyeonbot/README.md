# gilhyeonbot (ml)

chess.com `kaion1018` 기보로 길현봇을 학습하는 로컬 파이프라인. 설계는 루트 `plan.md` §16.
이 폴더는 배포되지 않는다(`.vercelignore`). `data/`·`.venv/`는 커밋하지 않는다.

## 환경

```bash
py -3.11 -m venv .venv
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

## 라이선스

이 폴더와 이후의 봇 코드·미세조정 가중치는 AGPL-3.0으로 공개한다(Maia-3 기반, `plan.md` §16.6). LICENSE 파일은 C3에서 미세조정 가중치가 생길 때 추가한다.
