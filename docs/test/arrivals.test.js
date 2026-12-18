const test = require('node:test');
const assert = require('node:assert');
const A = require('../arrivals.js');

test('도착 메시지 해석', () => {
  assert.equal(A.parseMsg('3분12초후[2번째 전]'), 192);
  assert.equal(A.parseMsg('곧 도착'), 30);
  assert.equal(A.parseMsg('8분후[5번째 전]'), 480);
  assert.equal(A.parseMsg('운행종료'), null);
  assert.equal(A.parseMsg('출발대기'), null);
});

test('탈 수 있는 노선만 골라 먼저 오는 버스를 권함', () => {
  const items = [
    { route: '5621', msg1: '6분후[3번째 전]', msg2: '18분후[9번째 전]' },
    { route: '금천06', msg1: '2분30초후[1번째 전]', msg2: '운행종료' },
    { route: '5530', msg1: '곧 도착', msg2: '' },
  ];
  const list = A.pick(items, ['5621', '금천06']);
  assert.deepEqual(list.map((x) => x.route), ['금천06', '5621', '5621']);
  assert.equal(A.sentence(list, '남문시장'), '금천06번이 3분 뒤 도착. 금천06번을 타세요. 다음은 5621번 6분 뒤, 5621번 18분 뒤.');
  assert.match(A.sentence([], '남문시장'), /정보가 없음/);
});

test('중계 주소로 정류장 조회', async () => {
  let url = '';
  const items = await A.fetchStop(async (u) => { url = u; return { ok: true, json: async () => ({ items: [{ route: '5617', msg1: '곧 도착' }] }) }; }, 'https://script.google.com/macros/s/x/exec', '21002');
  assert.equal(url, 'https://script.google.com/macros/s/x/exec?ars=21002');
  assert.equal(items[0].route, '5617');
});

test('노선마다 내릴 곳까지 정거장 수가 다르면 함께 알림(퇴근 5621·금천06은 두 정거장, 출근 금천06은 세 정거장)', () => {
  const q = A.pick([{ route: '5621', msg1: '4분후' }, { route: '금천06', msg1: '9분후' }], ['5621', '금천06']);
  assert.equal(A.sentence(q, '남문시장', { 5621: 2, 금천06: 2 }, '구로디지털단지역'), '5621번이 4분 뒤 도착. 5621번을 타세요. 두 정거장 뒤 구로디지털단지역에서 내림. 다음은 금천06번 9분 뒤.');
  const b = A.pick([{ route: '금천06', msg1: '곧 도착' }, { route: '5617', msg1: '5분후' }], ['5617', '금천06']);
  assert.equal(A.sentence(b, '구로디지털단지역', { 5617: 1, 금천06: 3 }, '문성초등학교'), '금천06번이 곧 도착. 금천06번을 타세요. 세 정거장 뒤 문성초등학교에서 내림. 다음은 5617번 5분 뒤(한 정거장).');
});

test('이용자 확인(2026-12-08): 5621은 퇴근 두 정거장(구디), 출근 한 정거장(독산고개)', () => {
  const R = require('../route.json').routes;
  const q = R.find((r) => r.id === 'Q').legs.find((l) => l.type === 'bus'), b = R.find((r) => r.id === 'B').legs.find((l) => l.type === 'bus');
  assert.equal(q.liveStops['5621'], 2); assert.equal(b.liveStops['5621'], 1);
  const list = A.pick([{ route: '5621', msg1: '2분후' }], b.liveBuses);
  assert.match(A.sentence(list, '구로디지털단지역', b.liveStops, Object.assign({ _: b.alightName }, b.liveAlight)), /5621번을 타세요. 한 정거장 뒤 독산고개·금천구가족문화센터\(큰길 서쪽\)에서 내림/);
});

test('이용자 요청(2026-12-11): 정류장 도착 시 사무실 쪽 버스를 하나씩 읽음(KT구로지사: 500·5530 한 정거장, 5535 두 정거장)', () => {
  const D = require('../data/to-office.json').stops;
  const kt = D['21114'];
  assert.ok(kt, 'KT구로지사(21114)');
  const s = A.officeSentence(kt, 8);
  assert.match(s, /^KT구로지사 정류장, 다음 정류장 구로디지털단지역 방면. 사무실 쪽 버스: 문성초등학교 가운데 승강장까지 500번 한 정거장, 5530번 한 정거장/);
  assert.match(s, /5535번 두 정거장/);
  assert.match(A.officeSentence(D['21002'], 8), /독산고개\(큰길 서쪽\)까지 5621번 한 정거장/);
  assert.ok(!D['18002'], '내리는 정류장 자체는 출발 정류장 목록에 없음');
});

test('이용자 요청(2026-12-11): 정류장 자동 안내는 위치가 아니라 경로 흐름으로 판단(구디 6번 출구로 나온 출근은 안내, 6번 출구로 들어가는 귀가는 안내 안 함)', () => {
  const R = require('../route.json').routes, g = (id) => R.find((r) => r.id === id);
  const B = g('B'), Q = g('Q'), H = g('H'), E = g('E');
  const bWalk = B.legs.findIndex((l) => l.type === 'walk' && /6번 출구로/.test(l.title));
  assert.equal(A.shouldAnnounceOffice(B, bWalk), true, '출근: 6번 출구로 나와 정류장으로');
  const qWalk = Q.legs.findIndex((l) => l.type === 'walk' && /6번 출구/.test(l.title));
  assert.equal(A.shouldAnnounceOffice(Q, qWalk), false, '귀가: 정류장에서 6번 출구로 들어감');
  assert.equal(A.shouldAnnounceOffice(H, 2), false);
  assert.equal(A.shouldAnnounceOffice(B, 0), false, '지하철 안');
  assert.equal(A.shouldAnnounceOffice(E, 0), false, '집에서 지하철역으로 가는 길');
  assert.equal(A.shouldAnnounceOffice(E, E.legs.findIndex((l) => l.type === 'walk' && l.points && l.points.some((p) => p.kind === 'stop'))), true, '여의도역 6번 출구에서 정류장으로');
});

test('흐름 보정(2026-12-18): 경로 선택이 틀려도 직전 움직임으로 판단', () => {
  const R = require('../route.json').routes, Q = R.find((r) => r.id === 'Q'), B = R.find((r) => r.id === 'B');
  const qWalk = Q.legs.findIndex((l) => l.type === 'walk' && /6번 출구/.test(l.title));
  const bWalk = B.legs.findIndex((l) => l.type === 'walk' && /6번 출구로/.test(l.title));
  // 아침에 지하철에서 막 나왔는데 앱은 귀가 경로(Q)로 잡혀 있음 → 그래도 사무실 쪽 버스 안내
  assert.equal(A.shouldAnnounceOffice(Q, qWalk, { fastAgo: Infinity, surfacedAgo: 60000, hour: 8 }), true);
  // 출근 경로(B)라도 방금 버스에서 내렸으면(차량 속도 1분 전) 타는 안내 하지 않음
  assert.equal(A.shouldAnnounceOffice(B, bWalk, { fastAgo: 60000, surfacedAgo: Infinity, hour: 8 }), false);
  // 저녁에 지하에서 나온 경우는 경로 흐름을 따름(귀가면 안내 안 함)
  assert.equal(A.shouldAnnounceOffice(Q, qWalk, { fastAgo: Infinity, surfacedAgo: 60000, hour: 19 }), false);
  // 직전 움직임 정보가 없으면 지금처럼 경로 흐름만으로
  assert.equal(A.shouldAnnounceOffice(B, bWalk, { fastAgo: Infinity, surfacedAgo: Infinity, hour: 8 }), true);
});
