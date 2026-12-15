/**
 * 웹사이트 화면 (Apps Script 웹앱)
 *
 * 배포: 배포 > 새 배포 > 웹 앱
 *  - 실행 계정: 나 (스크립트 소유자)
 *  - 액세스 권한: 나만 (구매자 본인 계정에 설치하는 구조)
 *
 * 화면은 웹사이트지만 데이터는 뒤의 시트(설정/공고목록/실행로그)에 쌓이고,
 * 자동 이메일 알림은 setup()이 만든 시간 트리거가 보낸다.
 * 인증키는 화면으로 내려보내지 않는다. 저장 여부만 알려준다.
 */

function doGet() {
  return HtmlService.createTemplateFromFile('Index').evaluate()
    .setTitle('나라장터 맞춤 입찰공고 알림')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

function getDashboardData() {
  var cfg = readSettings();
  var ss = getSpreadsheet();
  var list = ss.getSheetByName('공고목록');
  var rows = [];
  if (list && list.getLastRow() > 1) {
    var values = list.getRange(2, 1, list.getLastRow() - 1, HEADERS.length).getValues();
    rows = values.map(function (r) {
      return {
        bidNo: String(r[0]), ord: String(r[1]), kind: r[2], keyword: r[3],
        title: r[4], org: r[5], demandOrg: r[6], posted: String(r[7]),
        closes: String(r[8]), price: r[9], url: r[10], collectedAt: String(r[11])
      };
    }).reverse().slice(0, 100);
  }
  var lastLog = null;
  var log = ss.getSheetByName('실행로그');
  if (log && log.getLastRow() > 1) {
    var last = log.getRange(log.getLastRow(), 1, 1, 4).getValues()[0];
    lastLog = { at: String(last[0]), found: last[1], added: last[2], errors: String(last[3] || '') };
  }
  return {
    settings: {
      hasKey: !!cfg.serviceKey,
      keywords: cfg.keywords.join(', '),
      excludes: cfg.excludes.join(', '),
      minPrice: cfg.minPrice,
      kinds: cfg.kinds.join(', '),
      email: cfg.email,
      days: cfg.days,
      dateDiv: cfg.dateDiv,
      dateMode: cfg.dateMode,
      beginDate: cfg.beginDate,
      endDate: cfg.endDate
    },
    rows: rows,
    lastLog: lastLog
  };
}

function saveSettingsFromWeb(form) {
  var sheet = getSpreadsheet().getSheetByName('설정');
  if (!sheet) { setup(); sheet = getSpreadsheet().getSheetByName('설정'); }
  var labels = sheet.getRange(1, 1, sheet.getLastRow(), 1).getValues()
    .map(function (r) { return String(r[0]).trim(); });
  function setValue(label, value) {
    var idx = labels.indexOf(label);
    if (idx === -1) {
      sheet.appendRow([label, value]);
    } else {
      sheet.getRange(idx + 1, 2).setValue(value);
    }
  }
  // 키는 새로 입력했을 때만 바꾼다. 빈칸이면 기존 키 유지.
  if (form.serviceKey && String(form.serviceKey).trim()) {
    setValue('서비스키', String(form.serviceKey).trim());
  }
  setValue('키워드', form.keywords || '');
  setValue('제외어', form.excludes || '');
  setValue('최소추정가격', Number(form.minPrice || 0));
  setValue('업무구분', form.kinds || 'servc');
  setValue('알림이메일', form.email || '');
  setValue('조회일수', Math.min(Math.max(Number(form.days || 2), 1), 7));
  setValue('일자구분', form.dateDiv === 'opening' ? 'opening' : 'posted');
  setValue('기간방식', form.dateMode === 'manual' ? 'manual' : 'auto');
  setValue('조회시작일', form.beginDate || '');
  setValue('조회종료일', form.endDate || '');
  return getDashboardData();
}

function runFromWeb() {
  var result = run();
  return { result: result, data: getDashboardData() };
}

function enableAutoAlert() {
  setup();
  return getDashboardData();
}

function sendTestEmailFromWeb() {
  var result = sendTestEmail();
  return { result: { added: 0, sentTo: result.sentTo }, data: getDashboardData() };
}
