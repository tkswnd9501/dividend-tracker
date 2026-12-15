# Dividend Tracker

개인 자산 및 배당 관리 웹 애플리케이션. GitHub에는 코드와 DB 스키마만 저장합니다.

## 초기 구현
- Cloudflare Worker + 정적 UI, D1 계좌/종목/거래/배당 스키마
- Cloudflare Access RS256 JWT 검증 및 단일 사용자 이메일 허용 정책
- 인증 전 UI와 자산 API 차단, no-store, CSP, 안전한 텍스트 렌더링
- 읽기 전용 포트폴리오 API (최근 거래 및 배당 최대 100건)

## 로컬 검증
Node.js 22 이상에서 `npm test` 실행. 테스트는 외부 계정이나 실제 데이터를 사용하지 않습니다.

## 배포 전 필요한 설정
1. Cloudflare D1 생성 후 wrangler.toml에 DB binding과 database_id 추가, migration 적용.
2. 보호할 도메인 및 Cloudflare Access 정책 생성. Cisco Duo SSO를 IdP로 연동하고 본인 계정만 허용.
3. Worker에 ACCESS_ISSUER (https://TEAM.cloudflareaccess.com), ACCESS_AUD (Access application audience), ALLOWED_EMAIL 등록. 개인 이메일은 공개 설정 파일에 기록하지 않음.
4. Worker custom domain을 Access로 보호. workers.dev와 preview URL은 비활성 유지.
5. 정상 JWT 및 위조/만료 JWT, 우회 경로를 테스트한 후 배포.

현재 실제 배포, D1 연결, Duo 연동, 쓰기 API, 시세/환율 수집, Cron, Discord 연동 및 백업은 미구현입니다. 배포 전 인증 통합 테스트가 필요합니다. 실제 자산 정보나 API 키를 커밋하지 마세요.
