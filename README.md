# 배당 트래커

[Stocks](https://github.com/sungjun-kang/Stocks)의 기능 구성을 참고한 독립 구현입니다. GitHub Pages, GitHub Actions 및 Cloudflare 스케줄러를 사용합니다.

## 시작
Settings → Pages → Source → GitHub Actions.
Actions → Market update → Run workflow. 공개 시세만 data/market.json에 저장됩니다.
개인 보유 수량, 매입가, 배당 기록, 현금은 브라우저 localStorage에 저장됩니다. JSON 백업은 직접 내보내기/가져오기 하세요.
시장 데이터 수집 대상은 data/tickers.json에서 변경합니다. 종목 목록 자체는 공개됩니다.
Cloudflare Worker는 cloudflare 디렉터리에서 배포합니다. 기존 Runtime secrets를 사용하며 D1은 사용하지 않습니다. 매일 09:10 KST에 공개 종목의 배당락/지급 일정이 있으면 Discord에 알립니다. 지급 일정이 누락되거나 데이터가 오래되면 알림이 생략됩니다. 실제 계좌 입금 알림이 아닙니다.

## 주의
실제 증권 계좌 연결, 주문, 출금 기능 없음. 토큰을 입력하지 않습니다. 브라우저 데이터 삭제 시 복구하려면 백업이 필요합니다.
시세는 지연될 수 있고 배당은 최근 12개월 기준 추정입니다. 배당락월은 실제 지급월이 아닙니다. 세율과 성장률은 사용자 가정입니다.
현재 버전은 보유 종목, 계좌 구분, 현금, 배당 기록, 월별 추정, DRIP 예측, JSON 백업을 지원합니다. Discord 자동 기록, 기기간 자동 동기화, 세금 정밀 계산은 미구현입니다.

## 자동매수 예상 기록
백업 JSON의 autoBuys 배열은 symbol, amount(원), period(weekday/weekly/monthly), startDate(YYYY-MM-DD)를 포함합니다. 시작일 없는 기존 계획은 불러온 날짜부터 계산합니다. 공개 일별 종가·환율을 기준으로 브라우저에서 재계산하며 실제 거래나 보유 수량은 변경하지 않습니다. 최대 약 1년 시세 범위, 주간/월간 기준일 이후 첫 거래일 사용(해당 주/월에 없으면 생략). 실제 체결 연동은 미구현입니다.
