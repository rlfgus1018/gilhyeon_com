"""chess.com 공개 API에서 월별 기보 아카이브를 받는다 (plan.md §16 C1).

    python fetch.py [--user kaion1018]

- data/raw/YYYY-MM.json 으로 저장한다. 이미 받은 달은 건너뛰되,
  가장 최근 아카이브 달은 아직 게임이 추가될 수 있으므로 매번 다시 받는다.
- 요청은 순차로 보낸다(chess.com은 병렬 요청에 429를 준다).
"""

from __future__ import annotations

import argparse
import json
import time
import urllib.error
import urllib.request
from pathlib import Path

API = "https://api.chess.com/pub/player/{user}/games/archives"
USER_AGENT = "gilhyeonbot-data-fetch/1.0"
RAW_DIR = Path(__file__).parent / "data" / "raw"


def get_json(url: str, retries: int = 4) -> dict:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    for attempt in range(retries):
        try:
            with urllib.request.urlopen(req, timeout=30) as res:
                return json.load(res)
        except urllib.error.HTTPError as e:
            if e.code == 429 and attempt < retries - 1:
                time.sleep(2 ** (attempt + 1))
                continue
            raise
    raise RuntimeError(f"요청 실패: {url}")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--user", default="kaion1018")
    args = ap.parse_args()

    RAW_DIR.mkdir(parents=True, exist_ok=True)
    archives: list[str] = get_json(API.format(user=args.user.lower()))["archives"]
    if not archives:
        print("아카이브가 없습니다.")
        return

    fetched = skipped = 0
    for i, url in enumerate(archives):
        year, month = url.rstrip("/").split("/")[-2:]
        out = RAW_DIR / f"{year}-{month}.json"
        is_latest = i == len(archives) - 1
        if out.exists() and not is_latest:
            skipped += 1
            continue
        data = get_json(url)
        tmp = out.with_suffix(".tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        tmp.replace(out)
        fetched += 1
        print(f"{year}-{month}: {len(data.get('games', []))}판")
        time.sleep(0.3)

    print(f"완료: 받음 {fetched}개월, 건너뜀 {skipped}개월 → {RAW_DIR}")


if __name__ == "__main__":
    main()
