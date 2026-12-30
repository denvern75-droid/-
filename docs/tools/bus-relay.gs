/*
 * 길동무 연결 장치 (구글 Apps Script) — 하나로 두 가지를 함
 *  1) 버스 도착정보 중계(doGet ?ars=정류장번호): 서울시 버스도착정보를 앱에 전달
 *  2) 이동 기록 자동 저장(doPost): 앱의 [이동 기록 보내기]를 누르면 내 구글 드라이브 '길동무 이동 기록' 폴더에 파일로 저장
 *
 * 설치(도우미, 1회 약 10분)
 *  1) script.google.com → 새 프로젝트 → 이 파일 내용을 모두 붙여 넣고 저장
 *  2) (버스 도착정보도 쓰려면) 공공데이터포털(data.go.kr) '서울특별시_정류소정보조회 서비스' 인증키(Encoding)를 KEY 에 넣음. 안 쓰면 그대로 둬도 됨
 *  3) 배포 → 새 배포 → 유형 '웹 앱', 실행 사용자 '나', 액세스 '모든 사용자' → 배포 → 권한 허용(내 드라이브에 파일 만들기)
 *  4) 나온 웹 앱 URL 을 길동무 앱 설정의 '연결 장치 주소'에 넣음(또는 Claude 에게 알려 주면 앱에 넣어 줌)
 * 인증키와 기록은 이 스크립트와 내 드라이브에만 있고, 앱·저장소에는 들어가지 않음.
 */
const KEY = '여기에_인증키(Encoding)';
const FOLDER = '길동무 이동 기록';
const TOKEN = 'gildongmu';   // 앱이 함께 보내는 간단한 표시(엉뚱한 요청 거르기용)

function doGet(e) {
  const ars = String((e && e.parameter && e.parameter.ars) || '').replace(/\D/g, '');
  let items = [];
  if (ars && KEY.indexOf('여기에') !== 0) {
    const url = 'http://ws.bus.go.kr/api/rest/stationinfo/getStationByUid?serviceKey=' + KEY + '&arsId=' + ars + '&resultType=json';
    const r = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
    try {
      const j = JSON.parse(r.getContentText());
      items = ((j.msgBody && j.msgBody.itemList) || []).map(function (i) { return { route: i.rtNm, msg1: i.arrmsg1, msg2: i.arrmsg2, dir: i.adirection }; });
    } catch (err) { items = []; }
  }
  return json({ ars: ars, t: Date.now(), items: items });
}

function doPost(e) {
  try {
    const body = (e && e.postData && e.postData.contents) || '';
    const j = JSON.parse(body);
    if (j.app !== 'gildongmu' || j.token !== TOKEN) return json({ ok: false, why: 'not gildongmu' });
    delete j.token;
    const it = DriveApp.getFoldersByName(FOLDER);
    const folder = it.hasNext() ? it.next() : DriveApp.createFolder(FOLDER);
    const name = 'gildongmu-trips-' + Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd_HHmm') + '.txt';
    const f = folder.createFile(name, JSON.stringify(j), MimeType.PLAIN_TEXT);
    return json({ ok: true, name: name, id: f.getId() });
  } catch (err) {
    return json({ ok: false, why: String(err) });
  }
}

function json(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
