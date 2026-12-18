/*
 * 버스 실시간 도착 정보 — 브라우저/Node 공용
 * 서울시 버스도착정보(ws.bus.go.kr, 공공데이터포털 인증키 필요)는 http 전용·브라우저 교차출처 제한이 있어
 * 중계(구글 Apps Script, docs/tools/bus-relay.gs)를 거쳐 받음. 인증키는 중계 쪽에만 둠(저장소·앱에 넣지 않음).
 * 중계 응답: { ars, t, items: [{ route, msg1, msg2, dir }] }
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WalkArrivals = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  // '3분12초후[2번째 전]' → 192, '곧 도착' → 30, '운행종료'·'출발대기'·빈 값 → null
  function parseMsg(m) {
    const s = String(m || '');
    if (/곧\s*도착/.test(s)) return 30;
    const mm = s.match(/(\d+)\s*분/), ss = s.match(/(\d+)\s*초/);
    if (!mm && !ss) return null;
    return (mm ? +mm[1] * 60 : 0) + (ss ? +ss[1] : 0);
  }
  // 허용 노선만 골라 도착 순으로. 같은 노선은 첫째·둘째 차 모두 넣음
  function pick(items, allowed) {
    const ok = new Set((allowed || []).map(String));
    const out = [];
    (items || []).forEach((it) => {
      if (ok.size && !ok.has(String(it.route))) return;
      [it.msg1, it.msg2].forEach((m, k) => { const sec = parseMsg(m); if (sec != null) out.push({ route: String(it.route), sec, dir: it.dir || '', nth: k + 1 }); });
    });
    return out.sort((a, b) => a.sec - b.sec);
  }
  const spokenMin = (sec) => (sec <= 60 ? '곧' : `${Math.round(sec / 60)}분 뒤`);
  // 안내 문장: 가장 먼저 오는 버스를 권하고 다음 두 대를 덧붙임
  const KN = ['', '한', '두', '세', '네', '다섯', '여섯', '일곱', '여덟', '아홉', '열'];
  const stopsText = (n) => (n > 0 && n < KN.length ? `${KN[n]} 정거장` : `${n} 정거장`);
  // stops: { 노선: 내릴 곳까지 정거장 수 }. 노선마다 정거장 수가 다르면(예: 금천06은 세 정거장) 함께 알림
  function sentence(list, stopName, stops, alightName) {
    if (!list.length) return `${stopName || '이 정류장'}에 곧 올 탈 수 있는 버스 정보가 없음.`;
    const f = list[0], n = stops && stops[f.route];
    const an = alightName && typeof alightName === 'object' ? (alightName[f.route] || alightName._ || '') : (alightName || '');   // 노선마다 내리는 정류장이 다를 수 있음(출근 5621은 독산고개)
    const where = n ? ` ${stopsText(n)} 뒤 ${an}에서 내림.`.replace(' 에서', '에서') : '';
    const rest = list.slice(1, 3).map((x) => `${x.route}번 ${spokenMin(x.sec)}${stops && stops[x.route] && stops[x.route] !== n ? '(' + stopsText(stops[x.route]) + ')' : ''}`).join(', ');
    return `${f.route}번이 ${spokenMin(f.sec)} 도착. ${f.route}번을 타세요.${where}${rest ? ' 다음은 ' + rest + '.' : ''}`;
  }
  async function fetchStop(fetchFn, relay, ars) {
    const url = `${relay}${relay.indexOf('?') >= 0 ? '&' : '?'}ars=${encodeURIComponent(ars)}`;
    const r = await fetchFn(url, { cache: 'no-store' });
    if (!r.ok) throw new Error('relay ' + r.status);
    const j = await r.json();
    return j.items || [];
  }
  // 정류장에 도착했을 때 사무실 쪽으로 가는 버스를 하나씩 읽음(2026-12-11 이용자 요청). entry: to-office.json 의 정류장 항목
  // 내리는 곳별로 묶고, 정거장 수가 적은 순서. 너무 길지 않게 최대 limit 대
  function officeSentence(entry, limit) {
    const bs = (entry.b || []).slice(0, limit || 8), groups = [];
    bs.forEach(([rt, n, where]) => { let g = groups.find((x) => x.where === where); if (!g) groups.push(g = { where, list: [] }); g.list.push(`${rt}번 ${stopsText(n)}`); });
    const dir = entry.nx ? `, 다음 정류장 ${entry.nx} 방면` : '';
    if (!groups.length) return `${entry.n} 정류장${dir}. 사무실 쪽으로 가는 버스 정보가 없음.`;
    return `${entry.n} 정류장${dir}. 사무실 쪽 버스: ` + groups.map((g) => `${g.where}까지 ${g.list.join(', ')}`).join('. ') + '.';
  }
  // 정류장 도착 자동 안내를 할지: 위치가 아니라 앞뒤 구간(경로 흐름)으로 판단(2026-12-11 이용자: 구디 6번 출구와 정류장이 거의 같은 자리라 GPS로는 구분 불가)
  // 퇴근·귀가 경로이거나, 지금 구간 다음이 지하철·역 안(출구로 들어가는 길)이면 사무실 쪽 버스를 읽지 않음
  // ctx(선택): { fastAgo, surfacedAgo, hour } — 직전 움직임으로 경로 선택이 틀려도 흐름을 보정(2026-12-18)
  //  - 3분 안에 차량 속도가 있었으면 버스에서 막 내린 것 → 타는 안내 하지 않음
  //  - 5분 안에 지하에서 나왔고 오후 3시 전이면 출근 중 지하철에서 나온 것 → 경로가 귀가로 잡혀 있어도 안내
  function shouldAnnounceOffice(route, legIndex, ctx) {
    if (ctx && ctx.fastAgo < 180000) return false;
    if (ctx && ctx.surfacedAgo < 300000 && ctx.hour < 15) return true;
    if (!route || !route.legs) return false;
    if (/^(R|Q|H)$/.test(route.id) || /퇴근|귀가/.test(route.name || '')) return false;
    const l = route.legs[legIndex], nl = route.legs[legIndex + 1];
    if (!l || l.type === 'subway' || l.type === 'indoor') return false;
    if (l.type === 'walk' && nl && (nl.type === 'subway' || nl.type === 'indoor')) return false;
    return true;
  }
  return { parseMsg, pick, sentence, fetchStop, officeSentence, shouldAnnounceOffice };
});
