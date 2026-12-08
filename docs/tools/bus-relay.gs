/*
 * 길동무 버스 도착정보 중계 (구글 Apps Script)
 * 1) 공공데이터포털(data.go.kr)에서 '서울특별시_정류소정보조회 서비스' 활용 신청 → 일반 인증키(Encoding) 복사
 * 2) script.google.com 새 프로젝트에 이 파일 내용을 붙여 넣고 KEY 에 인증키를 넣음
 * 3) 배포 → 새 배포 → 유형 '웹 앱', 실행 사용자 '나', 액세스 '모든 사용자' → 배포 → 웹 앱 URL 복사
 * 4) 그 URL 을 길동무 설정의 '버스 도착정보 주소'에 넣거나, 저장소 docs/route.json 의 busRelay 에 넣음
 * 인증키는 이 스크립트 안에만 있고 앱·저장소에는 들어가지 않음.
 */
const KEY = '여기에_인증키(Encoding)';
function doGet(e) {
  const ars = String((e && e.parameter && e.parameter.ars) || '').replace(/\D/g, '');
  let items = [];
  if (ars) {
    const url = 'http://ws.bus.go.kr/api/rest/stationinfo/getStationByUid?serviceKey=' + KEY + '&arsId=' + ars + '&resultType=json';
    const r = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
    try {
      const j = JSON.parse(r.getContentText());
      items = ((j.msgBody && j.msgBody.itemList) || []).map(function (i) { return { route: i.rtNm, msg1: i.arrmsg1, msg2: i.arrmsg2, dir: i.adirection }; });
    } catch (err) { items = []; }
  }
  return ContentService.createTextOutput(JSON.stringify({ ars: ars, t: Date.now(), items: items })).setMimeType(ContentService.MimeType.JSON);
}
