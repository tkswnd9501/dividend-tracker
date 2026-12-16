# 배당 트래커

[sungjun-kang/Stocks](https://sungjun-kang.github.io/Stocks/)와 같은 구성의 개인 배당 트래커입니다. GitHub Pages + GitHub Actions로 돌아갑니다.

## 처음 한 번
1. Settings → Pages → Source: **GitHub Actions**
2. Actions 탭 → "시세 업데이트" → Run workflow (이후로는 평일 하루 두 번 자동 실행)
3. 사이트에서 ↻ 시세 업데이트 → 토큰 입력 (Actions·Contents 읽기/쓰기 권한, 이 저장소만)

## 데이터 고치기
| 파일 | 내용 |
|---|---|
| `data/holdings.yml` | 미국 직접보유 종목 (수량, 매수금액, 지급월) |
| `data/accounts.yml` | 연금저축·ISA, 기타 금융소득 |
| `data/assets.yml` | 예금·적금·현금 (사이트에서 고치고 💾 저장 가능) |
| `data/settings.yml` | 목표, 원천징수율, 물가·기준금리, 복리 예측 기본값 |
| `data/dividends.csv` | 배당 수령 기록 |
| `data/prices.json`, `data/history.csv` | 자동 생성 — 직접 고치지 마세요 |

데이터 파일을 고쳐서 커밋하면 시세가 자동으로 다시 계산됩니다.
