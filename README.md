# 배당 트래커

[Stocks](https://github.com/sungjun-kang/Stocks)의 기능 구성을 참고한 독립 구현입니다. GitHub Pages + GitHub Actions만 사용합니다.

## 시작
Settings → Pages → Source → GitHub Actions.
Actions → Market update → Run workflow. 공개 시세만 data/market.json에 저장됩니다.
개인 보유 수량, 매입가, 배당 기록, 현금은 브라우저 localStorage에 저장됩니다. JSON 백업은 직접 내보내기/가져오기 하세요.
시장 데이터 수집 대상은 data/tickers.json에서 변경합니다. 종목 목록 자체는 공개됩니다.
기존 Cloudflare Git 연동은 Dashboard에서 해제해야 합니다. 이 프로젝트는 Worker/D1을 사용하지 않습니다.

## 주의
실제 증권 계좌 연결, 주문, 출금 기능 없음. 토큰을 입력하지 않습니다. 브라우저 데이터 삭제 시 복구하려면 백업이 필요합니다.
시세는 지연될 수 있고 배당은 최근 12개월 기준 추정입니다. 배당락월은 실제 지급월이 아닙니다. 세율과 성장률은 사용자 가정입니다.
현재 버전은 보유 종목, 계좌 구분, 현금, 배당 기록, 월별 추정, DRIP 예측, JSON 백업을 지원합니다. Discord 자동 기록, 기기간 자동 동기화, 세금 정밀 계산은 미구현입니다.
