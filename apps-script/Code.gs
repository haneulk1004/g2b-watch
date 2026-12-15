/**
 * 나라장터 맞춤 입찰공고 알림 (Google Sheets + Apps Script)
 *
 * 동작:
 *  1. '설정' 시트에서 키워드/제외어/최소가격/업무구분을 읽는다.
 *  2. 조달청 공식 OpenAPI로 최근 공고를 조회한다.
 *  3. 조건에 맞는 새 공고만 '공고목록' 시트에 쌓고 이메일로 알린다.
 *  4. 실행 결과는 '실행로그' 시트에 남긴다.
 *
 * 설치: README.md 참고. 처음 한 번 setup()을 실행하면 시트와 트리거가 만들어진다.
 */

var API_BASE = 'https://apis.data.go.kr/1230000/ad/BidPublicInfoService02';
var OPS = {
  servc: { label: '용역', op: 'getBidPblancListInfoServcPPSSrch02' },
  thng: { label: '물품', op: 'getBidPblancListInfoThngPPSSrch02' },
  cnstwk: { label: '공사', op: 'getBidPblancListInfoCnstwkPPSSrch02' },
  frgcpt: { label: '외자', op: 'getBidPblancListInfoFrgcptPPSSrch02' }
};
var HEADERS = ['공고번호', '차수', '구분', '키워드', '공고명', '공고기관', '수요기관',
  '게시일시', '마감일시', '추정가격', '공고링크', '수집일시'];

/* ---------- 순수 로직 (테스트 대상) ---------- */

function parseList(text) {
  if (!text) return [];
  return String(text).split(/[,\n]/).map(function (s) { return s.trim(); })
    .filter(function (s) { return s.length > 0; });
}

function normalizeItem(item, kind, keyword) {
  return {
    id: String(item.bidNtceNo || '') + '-' + String(item.bidNtceOrd || ''),
    bidNo: String(item.bidNtceNo || ''),
    ord: String(item.bidNtceOrd || ''),
    kind: OPS[kind] ? OPS[kind].label : kind,
    keyword: keyword,
    title: item.bidNtceNm || '',
    org: item.ntceInsttNm || '',
    demandOrg: item.dminsttNm || '',
    posted: item.bidNtceDt || '',
    closes: item.bidClseDt || '',
    price: item.presmptPrce || item.asignBdgtAmt || '',
    url: item.bidNtceDtlUrl || item.bidNtceUrl || ''
  };
}

function isExcluded(row, excludes) {
  var text = (row.title + ' ' + row.org).toLowerCase();
  return excludes.some(function (x) { return x && text.indexOf(x.toLowerCase()) !== -1; });
}

function meetsMinPrice(row, minPrice) {
  if (!minPrice || minPrice <= 0) return true;
  var price = Number(row.price);
  // 가격 정보가 없는 공고는 버리지 않고 통과시킨다 (놓치는 것보다 낫다)
  if (!price || isNaN(price)) return true;
  return price >= minPrice;
}

/** 같은 공고가 여러 키워드에 걸리면 한 줄로 합치고 키워드를 병합한다. */
function dedupeRows(rows) {
  var byId = {};
  var order = [];
  rows.forEach(function (row) {
    if (!byId[row.id]) {
      byId[row.id] = row;
      order.push(row.id);
    } else {
      var keywords = parseList(byId[row.id].keyword);
      if (keywords.indexOf(row.keyword) === -1) {
        byId[row.id].keyword = keywords.concat([row.keyword]).join(', ');
      }
    }
  });
  return order.map(function (id) { return byId[id]; });
}

/** 시트가 차수 '00'을 숫자 0으로 바꿔도 같은 공고로 인식하게 정규화한다. */
function normalizeId(bidNo, ord) {
  var n = Number(ord);
  return String(bidNo) + '-' + (isNaN(n) ? String(ord) : String(n));
}

function filterRows(rows, excludes, minPrice) {
  return dedupeRows(rows.filter(function (row) {
    return !isExcluded(row, excludes) && meetsMinPrice(row, minPrice);
  }));
}

function formatPrice(price) {
  var n = Number(price);
  if (!price || isNaN(n)) return '-';
  return n.toLocaleString('ko-KR') + '원';
}

function escapeHtml(text) {
  return String(text || '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** 첫 실행은 기존 공고를 기준선으로 쌓기만 하고 메일을 보내지 않는다. */
function shouldSendEmail(isFirstRun, newCount) {
  return !isFirstRun && newCount > 0;
}

/**
 * 조회 기간을 정한다. 나라장터 API는 한 번에 최대 7일까지만 조회된다.
 * - auto: 오늘 기준 최근 N일 (자동 알림용)
 * - manual: 시작일~종료일 직접 지정 (최대 7일, 넘으면 오류)
 * 날짜 문자열은 'yyyy-MM-dd'. 반환 begin/end는 'yyyyMMddHHmm'.
 */
function resolvePeriod(cfg, now) {
  function fmt(d) {
    function pad(n) { return (n < 10 ? '0' : '') + n; }
    return d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) +
      pad(d.getHours()) + pad(d.getMinutes());
  }
  if (cfg.dateMode === 'manual' && cfg.beginDate && cfg.endDate) {
    var begin = new Date(cfg.beginDate + 'T00:00:00');
    var end = new Date(cfg.endDate + 'T23:59:00');
    if (isNaN(begin) || isNaN(end)) throw new Error('조회 기간 날짜 형식이 잘못됐습니다.');
    if (end < begin) throw new Error('조회 종료일이 시작일보다 빠릅니다.');
    if ((end - begin) / 86400000 > 7) {
      throw new Error('나라장터 API는 한 번에 최대 7일까지만 조회할 수 있습니다. 기간을 7일 이내로 줄여 주세요.');
    }
    return { begin: fmt(begin), end: fmt(end) };
  }
  var days = Math.min(Math.max(Number(cfg.days || 2), 1), 7);
  return {
    begin: fmt(new Date(now.getTime() - days * 86400000)),
    end: fmt(now)
  };
}

/** 알림 이메일은 쉼표로 여러 명을 받을 수 있다. 형식이 틀린 주소는 걸러낸다. */
function parseEmails(text) {
  return parseList(text).filter(function (email) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  });
}

function buildEmailHtml(rows) {
  var trs = rows.map(function (r) {
    var title = escapeHtml(r.title);
    if (r.url) title = '<a href="' + escapeHtml(r.url) + '">' + title + '</a>';
    return '<tr><td>' + escapeHtml(r.kind) + '</td><td>' + escapeHtml(r.keyword) +
      '</td><td>' + title + '</td><td>' + escapeHtml(r.org) + '</td><td>' +
      formatPrice(r.price) + '</td><td>' + escapeHtml(r.closes) + '</td></tr>';
  }).join('');
  return '<p>새 입찰공고 ' + rows.length + '건이 올라왔어요.</p>' +
    '<table border="1" cellpadding="6" style="border-collapse:collapse;font-size:13px">' +
    '<tr><th>구분</th><th>키워드</th><th>공고명</th><th>공고기관</th><th>추정가격</th><th>마감</th></tr>' +
    trs + '</table><p>자세한 내용은 공고목록 시트에서 확인하세요. ' +
    '중요한 공고는 나라장터 원문을 꼭 확인해 주세요.</p>';
}

/** API 응답에서 items 배열을 꺼낸다. 형태가 달라도 안전하게 처리한다. */
function extractItems(data) {
  var resp = (data && data.response) || data || {};
  var header = resp.header || {};
  var code = String(header.resultCode || '');
  if (code === '03') return { items: [], total: 0 }; // 데이터 없음
  if (code !== '00') {
    throw new Error('API 오류 ' + code + ': ' + (header.resultMsg || '알 수 없음'));
  }
  var body = resp.body || {};
  var items = body.items || [];
  if (!Array.isArray(items)) items = items.item || [];
  if (!Array.isArray(items)) items = [items];
  return { items: items, total: Number(body.totalCount || 0) };
}

/* ---------- Apps Script 실행부 ---------- */

function onOpen() {
  SpreadsheetApp.getUi().createMenu('나라장터 알림')
    .addItem('지금 공고 확인', 'run')
    .addItem('초기 설정', 'setup')
    .addToUi();
}

/**
 * 웹앱·시간 트리거 실행에서는 '활성 시트'가 없을 수 있어,
 * setup() 때 저장해 둔 시트 ID로 다시 연다.
 */
function getSpreadsheet() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (ss) return ss;
  var id = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
  if (!id) throw new Error('먼저 시트에서 확장 프로그램 > Apps Script를 열어 setup()을 한 번 실행해 주세요.');
  return SpreadsheetApp.openById(id);
}

function setup() {
  var ss = getSpreadsheet();
  PropertiesService.getScriptProperties().setProperty('SPREADSHEET_ID', ss.getId());
  var settings = ss.getSheetByName('설정') || ss.insertSheet('설정');
  if (settings.getLastRow() === 0) {
    settings.getRange(1, 1, 12, 2).setValues([
      ['항목', '값'],
      ['서비스키', '공공데이터포털 Decoding 키를 여기에 붙여넣으세요'],
      ['키워드', '홈페이지, 유지보수'],
      ['제외어', '공사, 물품'],
      ['최소추정가격', 0],
      ['업무구분', 'servc'],
      ['알림이메일', Session.getActiveUser().getEmail()],
      ['조회일수', 2],
      ['일자구분', 'posted'],
      ['기간방식', 'auto'],
      ['조회시작일', ''],
      ['조회종료일', '']
    ]);
    settings.setColumnWidth(1, 140);
    settings.setColumnWidth(2, 420);
  }
  var list = ss.getSheetByName('공고목록') || ss.insertSheet('공고목록');
  if (list.getLastRow() === 0) {
    list.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]);
    list.setFrozenRows(1);
  }
  var log = ss.getSheetByName('실행로그') || ss.insertSheet('실행로그');
  if (log.getLastRow() === 0) {
    log.getRange(1, 1, 1, 4).setValues([['실행일시', '조회건수', '신규건수', '오류']]);
    log.setFrozenRows(1);
  }
  // 하루 2회(오전 8시, 오후 1시) 자동 실행. 기존 트리거는 지우고 다시 만든다.
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'run') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('run').timeBased().everyDays(1).atHour(8).create();
  ScriptApp.newTrigger('run').timeBased().everyDays(1).atHour(13).create();
}

function readSettings() {
  var sheet = getSpreadsheet().getSheetByName('설정');
  if (!sheet) throw new Error('설정 시트가 없습니다. setup()을 먼저 실행해 주세요.');
  var values = sheet.getDataRange().getValues();
  var map = {};
  values.forEach(function (row) { if (row[0]) map[String(row[0]).trim()] = row[1]; });
  return {
    serviceKey: String(map['서비스키'] || '').trim(),
    keywords: parseList(map['키워드']),
    excludes: parseList(map['제외어']),
    minPrice: Number(map['최소추정가격'] || 0),
    kinds: parseList(map['업무구분']).filter(function (k) { return OPS[k]; }),
    email: String(map['알림이메일'] || '').trim(),
    emails: parseEmails(map['알림이메일']),
    days: Math.min(Math.max(Number(map['조회일수'] || 2), 1), 7),
    dateDiv: String(map['일자구분'] || 'posted').trim() === 'opening' ? 'opening' : 'posted',
    dateMode: String(map['기간방식'] || 'auto').trim() === 'manual' ? 'manual' : 'auto',
    beginDate: formatDateCell(map['조회시작일']),
    endDate: formatDateCell(map['조회종료일'])
  };
}

function formatDateCell(value) {
  if (!value) return '';
  if (value instanceof Date) {
    return Utilities.formatDate(value, 'Asia/Seoul', 'yyyy-MM-dd');
  }
  return String(value).trim().slice(0, 10);
}

function fetchKind(kind, keyword, begin, end, serviceKey, dateDiv) {
  var rows = [];
  var page = 1;
  var numOfRows = 100;
  while (true) {
    var params = {
      serviceKey: serviceKey,
      numOfRows: numOfRows,
      pageNo: page,
      type: 'json',
      // 1: 공고게시일시, 2: 개찰일시 (나라장터 일자구분과 동일)
      inqryDiv: dateDiv === 'opening' ? '2' : '1',
      inqryBgnDt: begin,
      inqryEndDt: end,
      bidNtceNm: keyword
    };
    var query = Object.keys(params).map(function (k) {
      return encodeURIComponent(k) + '=' + encodeURIComponent(params[k]);
    }).join('&');
    var url = API_BASE + '/' + OPS[kind].op + '?' + query;
    var response = fetchWithRetry(url);
    var parsed = extractItems(JSON.parse(response.getContentText('UTF-8')));
    parsed.items.forEach(function (item) { rows.push(normalizeItem(item, kind, keyword)); });
    if (page * numOfRows >= parsed.total || parsed.items.length === 0) break;
    page++;
  }
  return rows;
}

function fetchWithRetry(url) {
  var lastError;
  for (var attempt = 0; attempt < 3; attempt++) {
    try {
      var response = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
      if (response.getResponseCode() === 200) return response;
      lastError = new Error('HTTP ' + response.getResponseCode());
    } catch (e) {
      lastError = e;
    }
    Utilities.sleep(1000 * (attempt + 1));
  }
  throw lastError;
}

/** 이메일 발송 경로만 따로 시험할 때 쓴다 (기준선 실행은 메일을 보내지 않으므로). */
function sendTestEmail() {
  var cfg = readSettings();
  if (!cfg.emails.length) throw new Error('알림 이메일이 설정되지 않았습니다.');
  MailApp.sendEmail({
    to: cfg.emails.join(','),
    subject: '[나라장터] 테스트 메일',
    htmlBody: '<p>나라장터 맞춤 입찰공고 알림의 테스트 메일입니다. ' +
      '이 메일이 보이면 자동 알림 발송 경로가 정상입니다.</p>'
  });
  return { sentTo: cfg.emails.join(', ') };
}

function run() {
  var ss = getSpreadsheet();
  var cfg = readSettings();
  var now = new Date();
  var period = resolvePeriod(cfg, now);
  var begin = period.begin;
  var end = period.end;

  var found = [];
  var errors = [];
  cfg.kinds.forEach(function (kind) {
    cfg.keywords.forEach(function (keyword) {
      try {
        found = found.concat(fetchKind(kind, keyword, begin, end, cfg.serviceKey, cfg.dateDiv));
      } catch (e) {
        // 키워드 하나가 실패해도 나머지는 계속 진행한다
        errors.push(kind + '/' + keyword + ': ' + e.message);
      }
    });
  });

  var filtered = filterRows(found, cfg.excludes, cfg.minPrice);

  var list = ss.getSheetByName('공고목록');
  var existing = {};
  if (list.getLastRow() > 1) {
    list.getRange(2, 1, list.getLastRow() - 1, 2).getValues().forEach(function (r) {
      existing[normalizeId(r[0], r[1])] = true;
    });
  }
  var props = PropertiesService.getScriptProperties();
  // 샘플 가상 행이 있어도 첫 실제 실행은 기준선만 쌓는다
  var isFirstRun = !props.getProperty('BASELINE_DONE');
  var newRows = filtered.filter(function (r) { return !existing[normalizeId(r.bidNo, r.ord)]; });
  newRows.sort(function (a, b) { return String(b.posted).localeCompare(String(a.posted)); });

  if (newRows.length > 0) {
    var stamp = Utilities.formatDate(now, 'Asia/Seoul', 'yyyy-MM-dd HH:mm');
    var values = newRows.map(function (r) {
      return [r.bidNo, r.ord, r.kind, r.keyword, r.title, r.org, r.demandOrg,
        r.posted, r.closes, r.price, r.url, stamp];
    });
    list.getRange(list.getLastRow() + 1, 1, values.length, HEADERS.length).setValues(values);
    if (cfg.emails.length && shouldSendEmail(isFirstRun, newRows.length)) {
      MailApp.sendEmail({
        to: cfg.emails.join(','),
        subject: '[나라장터] 신규 공고 ' + newRows.length + '건 (' +
          Utilities.formatDate(now, 'Asia/Seoul', 'MM/dd') + ')',
        htmlBody: buildEmailHtml(newRows)
      });
    }
  }

  if (isFirstRun && errors.length === 0) props.setProperty('BASELINE_DONE', '1');
  var log = ss.getSheetByName('실행로그');
  log.appendRow([
    Utilities.formatDate(now, 'Asia/Seoul', 'yyyy-MM-dd HH:mm:ss'),
    filtered.length, newRows.length, errors.join(' | ')
  ]);
  return { found: filtered.length, added: newRows.length, errors: errors };
}
