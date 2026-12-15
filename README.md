# g2b-watch

나라장터 입찰공고를 키워드로 모니터링하는 Python 스크립트입니다. 공공데이터포털의 조달청 입찰공고정보서비스 API로 공고를 조회하고, 새로 올라온 공고만 이메일로 보냅니다. 쌓인 이력은 로컬 SQLite에서 검색할 수 있습니다.

## 기능

- 키워드별, 업무구분별(용역, 물품, 공사, 외자) 공고명 검색
- 제외어 필터로 부분일치 잡음 제거 (예: "재활" 검색 시 "재활용" 제외)
- 공고번호와 차수를 키로 중복 발송 방지. 정정공고는 차수가 달라 신규로 감지
- 키워드 하나가 API 오류로 실패해도 나머지는 계속 실행
- HTML 표 형식 메일 발송 (Gmail SMTP)
- 누적 이력 검색 CLI

## 준비

1. [공공데이터포털](https://www.data.go.kr)에서 "조달청_나라장터 입찰공고정보서비스"를 활용신청하고 Decoding 서비스키를 발급받습니다.
2. Gmail 2단계 인증을 켜고 앱 비밀번호를 발급받습니다.
3. 환경변수를 설정합니다.

| 변수 | 설명 |
|---|---|
| `G2B_SERVICE_KEY` | 공공데이터포털 서비스키 (Decoding) |
| `SMTP_USER` | 발송 Gmail 주소 |
| `SMTP_PASS` | Gmail 앱 비밀번호 |
| `MAIL_TO` | 수신 주소, 쉼표로 여러 개 가능 (생략 시 `SMTP_USER`) |

4. `config.example.json`을 `config.json`으로 복사하고 키워드를 입력합니다.

```json
{
  "keywords": ["키워드1", "키워드2"],
  "kinds": ["servc", "thng", "cnstwk"],
  "exclude": []
}
```

`kinds`는 `servc`(용역), `thng`(물품), `cnstwk`(공사), `frgcpt`(외자)입니다.

## 사용

```bash
python g2b_watch.py run --dry-run     # 메일 발송과 DB 저장 없이 결과만 출력 (첫 실행 권장)
python g2b_watch.py run               # 최근 2일 공고 조회, 신규만 메일 발송
python g2b_watch.py run --days 7      # 주간 요약
python g2b_watch.py search 키워드 --days 30   # 쌓인 이력 검색
```

Windows 작업 스케줄러나 cron에 `python g2b_watch.py run`을 등록하면 매일 자동 실행됩니다. PC가 꺼져 있던 날은 `--days`를 늘려 실행하면 놓친 공고를 메웁니다.

## 구조

- `g2b_watch.py`: 조회, 필터, 중복 제거, 메일 발송, 검색 CLI
- `config.json`: 키워드와 제외어 (git에서 제외됨)
- `g2b_watch.db`: 처리한 공고 이력 (git에서 제외됨)

## 한계

- 공고명 검색은 API 쪽에서 단순 부분일치입니다. 제외어를 직접 관리해야 합니다.
- 입찰공고만 다룹니다. 사전규격, 발주계획, 낙찰결과는 별도 API입니다.
- 엔드포인트와 파라미터는 조달청 API 명세 변경에 따라 달라질 수 있으므로, 오류 시 활용신청 상세 페이지의 명세를 확인하세요.

## 웹사이트 버전 (Apps Script)

시트 화면 대신 웹사이트에서 설정하고, 하루 2회 자동 이메일 알림을 받는 버전입니다.

- `apps-script/Code.gs` — 조회·필터·이메일 엔진
- `apps-script/WebApp.gs` — 웹사이트 화면용 서버 함수
- `apps-script/Index.html` — 웹사이트 화면
- `apps-script/appsscript.json` — 웹앱 배포 설정
- `web/index.html` — 서버 없이 브라우저에서 바로 조회하는 HTML 버전
- `test/code.test.js` — 로직 테스트 (`node --test test/*.test.js`)
- `배포-안내.md` — 설치·배포 순서

2026-12-15 라이브 확인: API 엔드포인트는 `BidPublicInfoService02`와 오퍼레이션 `02` 접미사를 사용합니다.
