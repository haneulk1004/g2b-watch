const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const source = fs.readFileSync(
  path.join(__dirname, '..', 'apps-script', 'Code.gs'), 'utf8');
const sandbox = { console };
vm.createContext(sandbox);
vm.runInContext(source, sandbox);
const {
  parseList, normalizeItem, isExcluded, meetsMinPrice, dedupeRows,
  filterRows, normalizeId, shouldSendEmail, formatPrice, buildEmailHtml, extractItems, resolvePeriod, parseEmails
} = sandbox;

const item = (overrides = {}) => ({
  bidNtceNo: '20261215001', bidNtceOrd: '00',
  bidNtceNm: '홈페이지 유지보수 용역', ntceInsttNm: '서울특별시',
  dminsttNm: '서울특별시청', bidNtceDt: '2026-12-15 10:00',
  bidClseDt: '2026-12-22 10:00', presmptPrce: '50000000',
  bidNtceDtlUrl: 'https://example.com/bid/1', ...overrides
});

test('parseList: 쉼표와 줄바꿈, 빈 값 처리', () => {
  assert.strictEqual(JSON.stringify(parseList('홈페이지, 유지보수\n시스템,,')), JSON.stringify(['홈페이지', '유지보수', '시스템']));
  assert.strictEqual(parseList('').length, 0);
  assert.strictEqual(parseList(null).length, 0);
});

test('normalizeItem: API 필드를 행으로 변환', () => {
  const row = normalizeItem(item(), 'servc', '홈페이지');
  assert.strictEqual(row.id, '20261215001-00');
  assert.strictEqual(row.kind, '용역');
  assert.strictEqual(row.price, '50000000');
});

test('isExcluded: 제외어가 제목이나 기관에 있으면 제외', () => {
  const row = normalizeItem(item({ bidNtceNm: '청사 공사 홈페이지 구축' }), 'servc', '홈페이지');
  assert.strictEqual(isExcluded(row, ['공사']), true);
  assert.strictEqual(isExcluded(row, ['물품']), false);
});

test('meetsMinPrice: 최소가격 미만 제외, 가격 없으면 통과', () => {
  const cheap = normalizeItem(item({ presmptPrce: '1000000' }), 'servc', '홈페이지');
  const noPrice = normalizeItem(item({ presmptPrce: '', asignBdgtAmt: '' }), 'servc', '홈페이지');
  assert.strictEqual(meetsMinPrice(cheap, 20000000), false);
  assert.strictEqual(meetsMinPrice(cheap, 0), true);
  assert.strictEqual(meetsMinPrice(noPrice, 20000000), true);
});

test('dedupeRows: 같은 공고는 키워드를 합쳐 한 줄로', () => {
  const rows = [
    normalizeItem(item(), 'servc', '홈페이지'),
    normalizeItem(item(), 'servc', '유지보수'),
    normalizeItem(item({ bidNtceOrd: '01' }), 'servc', '홈페이지')
  ];
  const result = dedupeRows(rows);
  assert.strictEqual(result.length, 2); // 정정공고(차수 다름)는 별도 행
  assert.strictEqual(result[0].keyword, '홈페이지, 유지보수');
});

test('filterRows: 제외어와 최소가격을 함께 적용', () => {
  const rows = [
    normalizeItem(item(), 'servc', '홈페이지'),
    normalizeItem(item({ bidNtceNo: '2', bidNtceNm: '홈페이지 공사' }), 'servc', '홈페이지'),
    normalizeItem(item({ bidNtceNo: '3', presmptPrce: '500000' }), 'servc', '홈페이지')
  ];
  const result = filterRows(rows, ['공사'], 20000000);
  assert.strictEqual(result.length, 1);
  assert.strictEqual(result[0].bidNo, '20261215001');
});

test('extractItems: 정상/없음/오류 응답 처리', () => {
  const ok = extractItems({ response: { header: { resultCode: '00' },
    body: { items: [item()], totalCount: 1 } } });
  assert.strictEqual(ok.items.length, 1);
  assert.strictEqual(ok.total, 1);

  const empty = extractItems({ response: { header: { resultCode: '03' }, body: {} } });
  assert.strictEqual(empty.items.length, 0);

  assert.throws(() => extractItems({ response: {
    header: { resultCode: '30', resultMsg: '서비스키 오류' }, body: {} } }), /API 오류 30/);
});

test('extractItems: items가 객체 형태여도 배열로 변환', () => {
  const result = extractItems({ response: { header: { resultCode: '00' },
    body: { items: { item: item() }, totalCount: 1 } } });
  assert.strictEqual(result.items.length, 1);
});

test('buildEmailHtml: 제목 이스케이프와 가격 포맷', () => {
  const row = normalizeItem(item({ bidNtceNm: '<script>홈페이지</script>' }), 'servc', '홈페이지');
  const html = buildEmailHtml([row]);
  assert.ok(!html.includes('<script>홈페이지'));
  assert.ok(html.includes('50,000,000원'));
  assert.strictEqual(formatPrice(''), '-');
});

test('normalizeId: 차수 00과 0을 같은 공고로 인식', () => {
  assert.strictEqual(normalizeId('20261215001', '00'), normalizeId('20261215001', 0));
  assert.notStrictEqual(normalizeId('20261215001', '00'), normalizeId('20261215001', '01'));
});

test('shouldSendEmail: 첫 실행은 기준선만 쌓고 메일 없음', () => {
  assert.strictEqual(shouldSendEmail(true, 331), false);
  assert.strictEqual(shouldSendEmail(false, 3), true);
  assert.strictEqual(shouldSendEmail(false, 0), false);
});

test('resolvePeriod 자동: 최근 N일', () => {
  const now = new Date('2026-12-15T18:00:00');
  const p = resolvePeriod({ dateMode: 'auto', days: 2 }, now);
  assert.equal(p.begin, '202612131800');
  assert.equal(p.end, '202612151800');
});

test('resolvePeriod 직접 지정: 시작일 00:00 ~ 종료일 23:59', () => {
  const p = resolvePeriod(
    { dateMode: 'manual', beginDate: '2026-12-01', endDate: '2026-12-07' },
    new Date('2026-12-15T18:00:00'));
  assert.equal(p.begin, '202612010000');
  assert.equal(p.end, '202612072359');
});

test('resolvePeriod 직접 지정: 7일 초과면 오류', () => {
  assert.throws(() => resolvePeriod(
    { dateMode: 'manual', beginDate: '2026-12-01', endDate: '2026-12-20' },
    new Date('2026-12-15T18:00:00')), /최대 7일/);
});

test('resolvePeriod 직접 지정: 종료일이 빠르면 오류', () => {
  assert.throws(() => resolvePeriod(
    { dateMode: 'manual', beginDate: '2026-12-07', endDate: '2026-12-01' },
    new Date('2026-12-15T18:00:00')), /빠릅니다/);
});

test('parseEmails: 쉼표로 여러 명, 잘못된 주소 제외', () => {
  assert.deepEqual(
    parseEmails('a@company.co.kr, b@company.co.kr, 잘못된주소, c@d.co'),
    ['a@company.co.kr', 'b@company.co.kr', 'c@d.co']);
  assert.deepEqual(parseEmails(''), []);
});
