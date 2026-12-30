/* 길동무 UI 레이어: 음성·진동·GPS·나침반·기록 모드 */
(function () {
  'use strict';
  const WA = window.WalkArrivals;
  const W = window.WalkNav;
  const $ = (id) => document.getElementById(id);
  const LS_ROUTE = 'walknav.route.v1', LS_SET = 'walknav.settings.v1';

  const set = Object.assign({ voice: true, rate: 1.0, vib: true, beep: true, beacon: false, noti: false, handsFree: true },
    JSON.parse(localStorage.getItem(LS_SET) || '{}'));
  const saveSet = () => localStorage.setItem(LS_SET, JSON.stringify(set));

  let data = null, route = null, started = false;
  let lastSpokeAt = Date.now();
  const flowCtx = { surfacedAt: 0, fastAt: 0 };   // 직전 움직임(정류장 자동 안내의 흐름 판단용)
  let lastFix = null, rawFix = null, watchId = null, wake = null, smoothSin = 0, smoothCos = 0, hasCompass = false;
  let actx = null, batch = [], batchTimer = null, liveAt = 0;

  // ---------- 출력(음성/진동/비프/알림) ----------
  let koVoice = null;
  function pickVoice() {
    const vs = speechSynthesis.getVoices();
    koVoice = vs.find((v) => /ko[-_]KR/i.test(v.lang)) || null;
  }
  if ('speechSynthesis' in window) { pickVoice(); speechSynthesis.onvoiceschanged = pickVoice; }

  // ---------- 안드로이드 앱(Capacitor) 연결 ----------
  // 안드로이드 앱 안에서 열리면 위치는 백그라운드 위치 플러그인(화면이 꺼져도 '안내 중' 알림과 함께 계속 받음),
  // 음성은 안드로이드 음성 엔진으로 냄. 웹(크롬)에서는 기존 방식 그대로(2026-12-18 이용자 결정: 안드로이드 형태로 전환)
  const CAP = window.Capacitor;
  const NATIVE = !!(CAP && CAP.isNativePlatform && CAP.isNativePlatform());
  // 앱 안의 연결 장치(native-bridge)에는 registerPlugin 이 없음(2026-12-18 첫 실행에서 앱 전체가 멈춘 원인) → nativePromise·nativeCallback 으로 직접 부름
  const nCall = (pl, m, o) => { try { return CAP.nativePromise(pl, m, o || {}); } catch (e) { return Promise.reject(e); } };
  const NP = NATIVE ? {
    geo: {
      addWatcher: (o, cb) => { try { return Promise.resolve(CAP.nativeCallback('BackgroundGeolocation', 'addWatcher', o, cb)); } catch (e) { return Promise.reject(e); } },
      removeWatcher: (o) => nCall('BackgroundGeolocation', 'removeWatcher', o),
      openSettings: () => nCall('BackgroundGeolocation', 'openSettings'),
    },
    tts: { speak: (o) => nCall('TextToSpeech', 'speak', o), stop: () => nCall('TextToSpeech', 'stop'), langs: () => nCall('TextToSpeech', 'getSupportedLanguages'), voices: () => nCall('TextToSpeech', 'getSupportedVoices') },
    noti: { requestPermissions: () => nCall('LocalNotifications', 'requestPermissions') },
    has: (name) => { try { return !!(CAP.isPluginAvailable && CAP.isPluginAvailable(name)); } catch (e) { return false; } },
    writeFile: (o) => nCall('Filesystem', 'writeFile', o),
    share: (o) => nCall('Share', 'share', o),
  } : null;
  let nativeBusy = 0;
  // 안드로이드 음성이 실패하면 이유를 이동 기록에 남기고, 웹 음성(있으면)으로 대신 말함(2026-12-28 이용자: 말이 다시 없음)
  let ttsFail = 0, ttsFailMsg = '', ttsLang = 'ko-KR';
  // 음성 자가 진단(2026-12-30 이용자: 볼륨을 올리고 폰을 껐다 켜도 음성이 안 나옴)
  // 결과를 화면 안내 칸에 크게 쓰고 진동으로도 알림: 성공 = 긴 진동 1번, 실패 = 짧은 진동 3번. 이동 기록에도 남김
  async function ttsSelfTest() {
    if (!NATIVE) return;
    const show = (t) => { try { const n = document.getElementById('now'); n.setAttribute('aria-live', 'polite'); n.textContent = t; } catch (e) { /* 화면 전 */ } };
    let langs = [];
    try { const r = await NP.tts.langs(); langs = (r && r.languages) || []; } catch (e) { /* 목록 실패 */ }
    const ko = langs.find((l) => /^ko(-|_|$)/i.test(l));
    if (ko) ttsLang = ko;
    try {
      await Promise.race([NP.tts.speak({ text: '길동무 음성 시험입니다.', lang: ttsLang, rate: 1, queueStrategy: 0 }), new Promise((_, rej) => setTimeout(() => rej(new Error('응답 없음 8초')), 8000))]);
      try { navigator.vibrate && navigator.vibrate(600); } catch (e) { /* 없음 */ }
      try { tripEvent('음성 시험', { ok: true, lang: ttsLang, langs: langs.length }); } catch (e) { /* 기록 전 */ }
      return true;
    } catch (e) {
      const why = String((e && (e.message || e.code)) || e);
      ttsFailMsg = why;
      try { navigator.vibrate && navigator.vibrate([150, 120, 150, 120, 150]); } catch (x) { /* 없음 */ }
      try { tripEvent('음성 시험', { ok: false, why: why.slice(0, 120), lang: ttsLang, langs: langs.slice(0, 12) }); } catch (x) { /* 기록 전 */ }
      show(`음성 시험 실패: ${why}. 사용 가능한 언어 ${langs.length}개${ko ? '' : ', 한국어 없음'}. 이 화면을 찍어 Claude에게 보내 주세요.`);
      return false;
    }
  }
  const webSay = (s) => { try { if ('speechSynthesis' in window) { const u = new SpeechSynthesisUtterance(s); u.lang = 'ko-KR'; u.rate = set.rate; speechSynthesis.speak(u); } } catch (e) { /* 없음 */ } };
  const nativeSay = (s) => {
    nativeBusy++;
    let done = false;
    const release = () => { if (!done) { done = true; nativeBusy = Math.max(0, nativeBusy - 1); } };
    // 안드로이드 음성이 끝났다는 응답을 주지 않아도 문장 길이만큼 지나면 '말하는 중'을 풂(응답이 안 오면 이후 안내가 모두 버려지던 문제 방지)
    setTimeout(release, 2500 + 180 * String(s).length / Math.max(0.5, set.rate || 1));
    NP.tts.speak({ text: s, lang: ttsLang, rate: +set.rate || 1, queueStrategy: 1 })
      .then(() => { ttsFail = 0; })
      .catch((e) => { ttsFail++; ttsFailMsg = String((e && (e.message || e.code)) || e); if (ttsFail <= 3) { try { tripEvent('음성 오류', { msg: ttsFailMsg.slice(0, 120) }); } catch (x) { /* 기록 전 */ } } webSay(s); try { const n = document.getElementById('now'); n.setAttribute('aria-live', 'polite'); n.textContent = s + ' (앱 음성 오류: ' + ttsFailMsg.slice(0, 60) + ')'; } catch (x) { /* 화면 전 */ } })   /* 음성이 실패하면 화면낭독기(TalkBack)가 대신 읽게 함 */
      .finally(release);
  };
  const nativeStop = () => { nativeBusy = 0; NP.tts.stop().catch(() => {}); };
  const io = {
    // 우선순위: high = 지금 말하던 것을 끊고 말함 / queue = 이어서 반드시 말함 / normal = 말하는 중이면 버림(false 반환)
    speak(text, prio) {
      lastSpokeAt = Date.now();
      const voiceOn = set.voice && (NATIVE || 'speechSynthesis' in window);
      const busy = voiceOn && (NATIVE ? nativeBusy > 0 || batch.length > 0 : (speechSynthesis.speaking || speechSynthesis.pending || batch.length > 0));
      if (prio === 'normal' && busy) return false;
      const live = $('now'), tNow = Date.now();        // 화면낭독기가 읽는 문장도 낭독용으로 정리
      if (!voiceOn && prio === 'queue' && tNow - liveAt < 1500) live.textContent += ' ' + W.spoken(text);   // 음성 끔 모드: 같은 순간의 이어지는 문장이 앞 문장(예: 내리세요)을 덮어쓰지 않게 이어 붙임
      else live.textContent = W.spoken(text);
      liveAt = tNow;
      if (!voiceOn) return true;
      const utter = (t) => W.spoken(t).split(/(?<=[.?!])\s+/).filter(Boolean).forEach((s) => {   // 문장 단위로 읽어 중간에 끊기지 않게
        if (NATIVE) return nativeSay(s);
        const u = new SpeechSynthesisUtterance(s); u.lang = 'ko-KR'; u.rate = set.rate; if (koVoice) u.voice = koVoice; speechSynthesis.speak(u);
      });
      if (prio === 'high') {                           // 취소 직후 바로 말하면 누락되는 기기가 있어 60ms 뒤에 말함
        if (NATIVE) nativeStop(); else speechSynthesis.cancel(); batch = [text]; clearTimeout(batchTimer);
        batchTimer = setTimeout(() => { const b = batch; batch = []; b.forEach(utter); }, 60);
      } else if (batch.length) batch.push(text);       // 대기 중인 high 뒤에 순서대로 이어 붙임(순서 뒤집힘 방지)
      else utter(text);
      return true;
    },
    vibrate(p) { if (set.vib && navigator.vibrate) navigator.vibrate(p); },
    beep(freq) {
      if (!set.beep) return;
      try {
        actx = actx || new (window.AudioContext || window.webkitAudioContext)();
        const o = actx.createOscillator(), g = actx.createGain();
        o.frequency.value = freq; g.gain.value = 0.2;
        o.connect(g); g.connect(actx.destination); o.start(); o.stop(actx.currentTime + 0.12);
      } catch (e) { /* 무시 */ }
    },
    // 좌우 스테레오 비콘: 오른쪽이면 오른쪽 귀, 정면이면 높은 음, 뒤쪽이면 낮은 음 두 번
    beacon(rel) {
      if (!set.beacon) return;
      try {
        actx = actx || new (window.AudioContext || window.webkitAudioContext)();
        const a = Math.abs(rel), pan = Math.sin((rel * Math.PI) / 180);
        const freq = a <= 20 ? 880 : a >= 150 ? 330 : 587;
        const beep = (delay) => {
          const o = actx.createOscillator(), g = actx.createGain();
          o.frequency.value = freq; g.gain.value = 0.25; o.connect(g);
          if (actx.createStereoPanner) { const p = actx.createStereoPanner(); p.pan.value = pan; g.connect(p); p.connect(actx.destination); } else g.connect(actx.destination);
          const t0 = actx.currentTime + delay; o.start(t0); o.stop(t0 + 0.09);
        };
        beep(0); if (a >= 150) beep(0.18);
      } catch (e) { /* 무시 */ }
    },
    notify(text) {
      if (!set.noti || !('Notification' in window) || Notification.permission !== 'granted') return;
      navigator.serviceWorker && navigator.serviceWorker.ready.then((r) =>
        r.showNotification('길동무', { body: text, tag: 'walknav', renotify: true, vibrate: [200, 100, 200] }));
    },
    onAuto(type, f, why) { tripEvent('자동:' + ({ alight: '내림', board: '탑승', crossed: '건넘', back: '버스로 복귀', surface: '지상', under: '지하', stay: '목적지 주변 머묾' }[type] || type), Object.assign(f && f.lat ? { at: [+f.lat.toFixed(6), +f.lng.toFixed(6)], acc: Math.round(f.acc || 0), speed: f.speed == null ? null : +(+f.speed).toFixed(1) } : {}, why ? { why } : {})); },
    onLegChange(i, l) { refreshRec(); tripEvent('구간', { leg: i, title: l && l.title }); },
  };
  const engine = W.createEngine({ io, handsFree: set.handsFree });
  const kf = W.createKalman();
  let geoErr = { code: 0, t: 0 };
  const WL = window.WalkLearn;
  const LK = window.WalkLinks;
  const SD = window.WalkSeed;
  let learner = null;

  // ---------- 센서 ----------
  function startGeo() {
    if (watchId != null) return;
    if (NATIVE) {   // 안드로이드 앱: 화면이 꺼져도 위치를 계속 받음(상단에 '길동무 안내 중' 알림이 뜸)
      watchId = 'native';
      NP.noti.requestPermissions().catch(() => {}).finally(() => {
        NP.geo.addWatcher({ backgroundTitle: '길동무 안내 중', backgroundMessage: '화면이 꺼져도 길 안내를 계속함.', requestPermissions: true, stale: false, distanceFilter: 0 },
          (loc, err) => {
            if (err) { const t = Date.now(); if (t - geoErr.t < 90000) return; geoErr = { code: 1, t }; io.speak(err.code === 'NOT_AUTHORIZED' ? '위치 권한이 없음. 위치를 항상 허용으로 바꿔 주세요.' : '위치를 받지 못하고 있음.', 'queue'); if (err.code === 'NOT_AUTHORIZED') NP.geo.openSettings().catch(() => {}); return; }
            if (loc) onPos({ coords: { latitude: loc.latitude, longitude: loc.longitude, accuracy: loc.accuracy, heading: loc.bearing, speed: loc.speed } });
          }).then((id) => { watchId = id; }).catch(() => { watchId = null; });
      });
      return;
    }
    if (!navigator.geolocation) { io.speak('이 기기는 위치 기능을 지원하지 않음', 'high'); return; }
    watchId = navigator.geolocation.watchPosition((p) => onPos(p), (e) => onGeoErr(e), { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
  }
  function onPos(p) {
    {
      const prevT = rawFix ? rawFix.t : 0;
      if (prevT && Date.now() - prevT >= 60000) flowCtx.surfacedAt = Date.now();   // 1분 넘게 위치가 없다가 다시 잡힘: 지하(지하철)에서 막 나옴
      if (Number.isFinite(p.coords.speed) && p.coords.speed > 4) flowCtx.fastAt = Date.now();   // 차량 속도: 버스·차에 타고 있었음
      rawFix = { lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy,
        heading: p.coords.heading, speed: Number.isFinite(p.coords.speed) ? p.coords.speed : null, t: Date.now() };
      recSample(rawFix);                 // 기록은 원시 값으로(이중 평활 방지)
      tripFix(rawFix);
      lastFix = kf.update(rawFix);       // 안내는 칼만 평활 값으로
      if (learner) learner.onFix(lastFix);
      engine.onFix(lastFix); render();
    }
  }
  function onGeoErr(e) { const t = Date.now(); if (t - geoErr.t < 90000) return; geoErr = { code: e.code, t }; if (e.code === 3) return; /* 위치 확인 지연은 엔진의 GPS 안내가 대신 알림 */ io.speak(e.code === 1 ? '위치 권한이 꺼져 있음. 설정에서 위치 권한을 허용해 주세요.' : e.code === 2 ? '위치를 잡을 수 없음. GPS를 켜고 하늘이 트인 곳으로 이동해 주세요.' : '위치 확인이 늦어지고 있음. 잠시 기다려 주세요.', 'queue'); }
  // 안내를 모두 마치면 안드로이드 위치 감시를 멈춤(알림·배터리)
  function stopNativeGeo() { if (NATIVE && watchId && watchId !== 'native') { NP.geo.removeWatcher({ id: watchId }).catch(() => {}); watchId = null; } }
  async function startCompass() {
    try {
      if (window.DeviceOrientationEvent && typeof DeviceOrientationEvent.requestPermission === 'function') {
        const r = await DeviceOrientationEvent.requestPermission();
        if (r !== 'granted') return;
      }
    } catch (e) { return; }
    const onO = (e) => {
      let h = null;
      if (typeof e.webkitCompassHeading === 'number') h = e.webkitCompassHeading;
      else if (e.absolute || e.type === 'deviceorientationabsolute') h = W.compassHeading(e.alpha, e.beta, e.gamma);
      if (h == null) return;
      const r = (h * Math.PI) / 180;
      smoothSin = smoothSin * 0.8 + Math.sin(r) * 0.2; smoothCos = smoothCos * 0.8 + Math.cos(r) * 0.2;
      hasCompass = true;
      engine.onCompass(((Math.atan2(smoothSin, smoothCos) * 180) / Math.PI + 360) % 360);
    };
    window.addEventListener('deviceorientationabsolute', onO, true);
    window.addEventListener('deviceorientation', onO, true);
  }

  // ---------- 경로 로드/저장 ----------
  async function loadData() {
    const saved = localStorage.getItem(LS_ROUTE);
    if (saved) { try { data = JSON.parse(saved); } catch (e) { data = null; } }
    let fresh = null;
    try { fresh = await (await fetch('route.json', { cache: 'no-cache' })).json(); } catch (e) { /* 오프라인 */ }
    if (data && fresh && (fresh.version || 0) > (data.version || 0)) {     // 배포된 경로가 새 판이면 문구는 새 판으로, 기록한 위치는 지점 id로 옮김
      const keep = {};
      data.routes.forEach((rt) => { if (rt.home) keep[rt.id + ':home'] = rt.home; rt.legs.forEach((l, i) => { (l.points || []).forEach((q) => { keep[rt.id + ':' + q.id] = q; }); if (l.alight) keep[rt.id + ':alight' + i] = l.alight; if (l.learned) keep[rt.id + ':learned' + i] = l.learned; }); });
      const carry = (dst, src) => { if (src && W.hasXY(src) && ((src.samples && src.samples.some((q) => q.t > 0)) || !W.hasXY(dst)))   // 폰에서 걷거나 공유해 얻은 좌표(t>0)만 옮김. 배포 자료(t=0)는 새 판 값을 씀
      ['lat', 'lng', 'samples', 'recAcc', 'weak', 'quarantine'].forEach((k) => { if (src[k] !== undefined) dst[k] = src[k]; }); };
      fresh.routes.forEach((rt) => { if (keep[rt.id + ':home']) rt.home = keep[rt.id + ':home']; rt.legs.forEach((l, i) => { (l.points || []).forEach((q) => carry(q, keep[rt.id + ':' + q.id])); if (l.alight) carry(l.alight, keep[rt.id + ':alight' + i]); }); });   // 걸으며 만든 꺾는 곳은 새 판에 없으므로 '걸었던 기록' 문구도 옮기지 않음
      data = fresh; localStorage.setItem(LS_ROUTE, JSON.stringify(data));
    }
    if (!data) data = fresh;
    if (!data) throw new Error('경로 파일을 읽지 못함');
    const sel = $('routeSel'); sel.innerHTML = '';
    data.routes.forEach((r, i) => { const o = document.createElement('option'); o.value = i; o.textContent = r.name; sel.appendChild(o); });
    data.routes.forEach((rt) => rt.legs.forEach((l) => (l.points || []).forEach((p) => { if (W.hasXY(p) && !p.auto && !(p.samples && p.samples.length) && p.weak === undefined) p.weak = true; }))); // 출처를 모르는 좌표는 지도 기준(약함)으로 취급
    route = data.routes[0];
    refreshRec(); refreshStartBtn();
  }
  const persist = () => localStorage.setItem(LS_ROUTE, JSON.stringify(data));

  // ---------- 기록 모드 ----------
  let recTarget = null, recBuf = [], recTimer = null;
  function recSample(f) { if (recTarget && f.acc <= 40) recBuf.push(f); }
  function allWalkPoints() {
    const out = [];
    (route ? route.legs : []).forEach((l, li) => { if (l.type === 'walk') l.points.forEach((p, pi) => out.push({ l, li, p, pi })); });
    return out;
  }
  function refreshRec() {
    const box = $('ptList'); if (!box || !route) return; box.innerHTML = '';
    fillLearnUI();
    const pts = allWalkPoints();
    pts.forEach(({ p, l }) => {
      const row = document.createElement('div'); row.className = 'pt';
      const ok = W.hasXY(p);
      const info = document.createElement('div');
      const n = (p.samples || []).length;
      const sp = n > 1 ? ` · 편차 ${Math.round(W.robustFuse(p.samples).spread)}m` : '';
      info.innerHTML = `<b>${p.name}</b><br><small>${l.title}</small><br><span class="${ok ? 'ok' : 'bad'}">${ok ? '저장됨 ' + p.lat.toFixed(6) + ', ' + p.lng.toFixed(6) + ' (' + n + '회' + sp + ')' : '좌표 없음'}</span>`;
      const b = document.createElement('button'); b.textContent = '여기 저장'; b.style.width = '140px';
      b.setAttribute('aria-label', `${p.name} 위치를 현재 위치로 기록. 현재 ${n}회 기록됨`);
      b.onclick = () => recordPoint(p);
      const box2 = document.createElement('div'); box2.style.cssText = 'display:flex;flex-direction:column;gap:6px';
      box2.appendChild(b);
      if (n) { const c = document.createElement('button'); c.textContent = '기록 지우기'; c.className = 'danger'; c.style.width = '140px'; c.style.minHeight = '48px';
        c.onclick = () => { if (confirm(p.name + ' 기록을 지울까요?')) { p.samples = []; p.lat = null; p.lng = null; persist(); refreshRec(); } };
        box2.appendChild(c); }
      row.append(info, box2); box.appendChild(row);
    });
    // 하차 정류장 좌표(버스 구간)
    route.legs.forEach((l) => {
      if (l.type !== 'bus' || !l.alight) return;
      const row = document.createElement('div'); row.className = 'pt';
      const ok = W.hasXY(l.alight);
      const info = document.createElement('div');
      info.innerHTML = `<b>하차 정류장: ${l.alight.name}</b><br><span class="${ok ? 'ok' : 'bad'}">${ok ? '저장됨' : '좌표 없음 (없으면 하차 알림 불가)'}</span>`;
      const b = document.createElement('button'); b.textContent = '여기 저장'; b.style.width = '140px';
      b.onclick = () => recordPoint(l.alight);
      row.append(info, b); box.appendChild(row);
    });
  }
  // ---------- 학습 보행(자동 기록) ----------
  function fillLearnUI() {
    const sel = $('learnFrom'); if (!sel || !route) return;
    const keep = sel.value;
    sel.innerHTML = '';
    route.legs.forEach((l, i) => { const o = document.createElement('option'); o.value = i; o.textContent = (i === 0 ? '처음부터: ' : (i + 1) + '단계: ') + l.title; sel.appendChild(o); });
    if (keep && sel.options[keep]) sel.value = keep;
    const sums = route.legs.map((l, i) => (l.learned && l.learned.text) ? `<p><b>${i + 1}단계 ${l.title}</b><br>${l.learned.text}</p>` : '').join('');
    $('learnSum').innerHTML = sums || '<p>아직 걸어서 기록된 구간이 없음.</p>';
  }
  function findPoint(id) {
    for (const l of route.legs) { const p = (l.points || []).find((q) => q.id === id); if (p) return p; }
    return null;
  }
  // 기존 좌표(출처 불명)는 지우지 않고 낮은 비중(오차 25m)의 기준값으로 남겨 새 측정과 융합
  const markWeak = (tgt) => { tgt.weak = !(tgt.samples || []).some((s) => !s.src || s.src === 'walk'); };
  function seedExisting(tgt) {
    if (W.hasXY(tgt) && !(tgt.samples && tgt.samples.length)) tgt.samples = [{ lat: tgt.lat, lng: tgt.lng, acc: 25, t: 0, src: 'seed' }];
  }
  function applyLearnedPoint(e) {
    let tgt = null;
    if (e.id === 'home') tgt = route.home = route.home || { name: '집' };
    else if (e.id === 'alight') tgt = route.legs[e.legIndex].alight;
    else tgt = findPoint(e.id);
    if (!tgt) return;
    seedExisting(tgt);
    tgt.samples = tgt.samples || [];
    if (W.hasXY(tgt)) {     // 기존 위치와 크게 다른 학습 값은 오감지일 수 있어 병합하지 않고 보류함
      const walkedBefore = tgt.samples.some((q) => !q.src || q.src === 'walk');
      const dd = W.dist(tgt, e);
      if (dd > (walkedBefore ? 60 : 80)) {
        (tgt.quarantine = tgt.quarantine || []).push({ lat: e.lat, lng: e.lng, acc: e.acc, t: Date.now() }); persist();
        io.speak(`${tgt.name || '이'} 지점 기록이 기존 위치와 ${W.fmtDist(dd)} 달라 반영하지 않고 보류했음.`, 'queue'); return;
      }
    }
    tgt.samples.push({ lat: e.lat, lng: e.lng, acc: e.acc, t: Date.now(), src: 'walk' });
    const m = W.robustFuse(tgt.samples);
    tgt.lat = m.lat; tgt.lng = m.lng; tgt.recAcc = Math.round(m.acc); markWeak(tgt); if (m.conflict) tgt.weak = true;
    persist(); refreshRec();
  }
  function applyLearnedLeg(e) {
    const l = route.legs[e.legIndex]; if (!l || !l.points) return;
    l.points = l.points.filter((p) => !p.auto);            // 이전 자동 꺾는 지점 교체
    const last = l.points.pop();
    e.turns.forEach((t, i) => l.points.push({ id: `auto-${e.legIndex}-${i}`, auto: true, weak: false, name: '꺾는 곳', kind: 'turn', radius: 8, lat: t.lat, lng: t.lng, samples: [{ lat: t.lat, lng: t.lng, acc: 8, t: Date.now(), src: 'walk' }],
      turn: t.turn, angle: t.angle,
      say: `${t.turn === 'left' ? '왼쪽' : '오른쪽'}으로 약 ${t.angle}도 꺾기. 이후 ${W.fmtDist(t.nextLen)} 직진.` }));
    l.points.push(last);
    l.learned = { text: e.text, distance: Math.round(e.distance), at: Date.now() };
    persist(); refreshRec();
  }
  function stopLearn(msg) {
    learner = null; $('learnBtn').textContent = '직접 걸으며 자동 기록';
    if (msg) io.speak(msg, 'high');
  }
  $('learnBtn').onclick = async () => {
    if (learner) return stopLearn('학습 보행을 중지했음. 지금까지 기록된 내용은 저장되어 있음.');
    route = data.routes[+$('routeSel').value];
    startGeo(); startCompass();
    try { wake = await navigator.wakeLock.request('screen'); } catch (e) { io.speak('화면이 꺼지면 안내가 멈출 수 있음. 화면을 켜 두세요.', 'queue'); }
    learner = WL.createLearner({ route,
      say: (t) => io.speak(t, 'queue'),
      onPoint: applyLearnedPoint, onLegDone: applyLearnedLeg,
      onDone: () => stopLearn() });
    $('learnBtn').textContent = '학습 보행 중지';
    io.speak('학습 보행을 시작함. 평소처럼 걸으세요. 위치는 자동으로 기록되며 별도 조작은 필요 없음. 하늘이 트인 곳에서 5초 정도 서 있으면 집 위치가 먼저 기록됨.', 'high');
    learner.start(+$('learnFrom').value || 0);
  };
  $('learnSumBtn').onclick = () => {
    const parts = route.legs.map((l, i) => (l.learned && l.learned.text) ? `${i + 1}단계 ${l.title}. ${l.learned.text}.` : '').filter(Boolean);
    io.speak(parts.length ? parts.join(' ') : '아직 걸어서 기록된 구간이 없음.', 'high');
  };
  setInterval(() => { if (learner) learner.tick(); }, 1000);

  // ---------- 지도 데이터 자동 연결(처음 가는 길 대비) ----------
  function findById(rt, id) { for (const l of rt.legs) { const p = (l.points || []).find((q) => q.id === id); if (p) return p; } return null; }
  async function autoSeed(force) {
    if (!SD || !navigator.onLine || !route || !data) return;
    const need = route.legs.some((l) => (l.points || []).some((p) => !W.hasXY(p)));
    const last = +localStorage.getItem('walknav.seed.t') || 0;
    if (!force && (!need || Date.now() - last < 6 * 3600 * 1000)) return;
    $('seedMsg').textContent = '지도 데이터를 가져오는 중임.';
    if (force) io.speak('지도 데이터로 출구와 정류장 위치를 가져오는 중임.', 'normal');
    let rep;
    try { rep = await SD.run({ fetch: window.fetch.bind(window), route, destination: data.destination }); }
    catch (e) { $('seedMsg').textContent = '지도 데이터를 가져오지 못했음: ' + e.message; if (force) io.speak('지도 데이터를 가져오지 못했음.', 'high'); return; }
    if (rep.seeds.length || !rep.skipped.some((q) => /조회 실패/.test(q.reason))) localStorage.setItem('walknav.seed.t', String(Date.now()));   // 조회 자체가 실패했으면 다음에 다시 시도
    const notes = [];
    rep.seeds.forEach((s) => {
      const tgt = findById(route, s.id); if (!tgt) return;
      const walked = (tgt.samples || []).some((q) => !q.src || q.src === 'walk');
      if (walked) return;                                    // 걸어서 확인된 지점은 지도 데이터로 바꾸지 않음
      const before = W.hasXY(tgt) ? { lat: tgt.lat, lng: tgt.lng } : null;
      seedExisting(tgt); tgt.samples = tgt.samples || [];
      tgt.samples.push({ lat: s.lat, lng: s.lng, acc: s.acc, t: Date.now(), src: 'osm' });
      const m = W.robustFuse(tgt.samples);
      tgt.lat = m.lat; tgt.lng = m.lng; tgt.recAcc = Math.round(m.acc); markWeak(tgt);
      if (before && W.dist(before, s) > 50) notes.push(`${tgt.name}: 기존 좌표와 지도 데이터가 ${Math.round(W.dist(before, s))}미터 다름`);
    });
    persist(); refreshRec();
    const msg = `지도 데이터로 ${rep.seeds.length}개 지점의 위치를 채웠고 ${rep.skipped.length}개는 애매하거나 없어 건너뜀.` + (notes.length ? ' 주의: ' + notes.join('. ') + '.' : '') + ' 지도 데이터 기준이라 오차가 있을 수 있음.';
    $('seedMsg').textContent = msg + (rep.skipped.length ? ' 건너뜀: ' + rep.skipped.map((q) => q.name).join(', ') : '');
    const still = route.legs.reduce((n, l) => n + (l.points || []).filter((q) => !W.hasXY(q)).length, 0);
    if (rep.seeds.length || force) io.speak(msg, 'queue');
    else if (still && !started) io.speak(`위치 정보가 없는 지점이 ${still}개 있음. 그 지점에서는 방향을 안내하지 못함.`, 'queue');   // 조용히 실패하지 않음
  }
  $('seedBtn').onclick = () => autoSeed(true);

  // ---------- 외부 지도 앱 연계 ----------
  function officeDest() {
    const last = route && route.legs.slice().reverse().find((l) => l.type === 'walk' && l.points.length);
    const p = last && last.points[last.points.length - 1];
    return { name: (data && data.destination) || '독산로85길 37', lat: p && W.hasXY(p) ? p.lat : null, lng: p && W.hasXY(p) ? p.lng : null };
  }
  const openMap = (k) => { const l = LK.mapLinks(officeDest(), 'transit'); io.speak(['카카오맵', '네이버지도', '구글지도'][['kakao', 'naver', 'google'].indexOf(k)] + '을 엽니다.', 'high'); window.location.href = l[k]; };
  $('openKakao').onclick = () => openMap('kakao');
  $('openNaver').onclick = () => openMap('naver');
  $('openGoogle').onclick = () => openMap('google');

  // ---------- 공유로 받은 위치 ----------
  let shared = null;
  function savePoints() {
    const out = [];
    out.push({ label: '집', ref: () => (route.home = route.home || { name: '집' }) });
    route.legs.forEach((l) => {
      (l.points || []).filter((p) => !p.auto).forEach((p) => out.push({ label: p.name, ref: () => p }));
      if (l.type === 'bus' && l.alight) out.push({ label: '하차 정류장 ' + l.alight.name, ref: () => l.alight });
    });
    return out;
  }
  function handleShared(text) {
    const r = LK.parseShared(text);
    const box = $('shareBox'); box.hidden = false; shared = r;
    if (!r.ok) {
      const why = { short: '공유된 링크가 짧은 주소라 위치 숫자가 들어 있지 않음. 지도 앱에서 좌표를 복사해 공유하거나, 걸어서 자동 기록을 이용해 주세요.',
        outside: '받은 위치가 서울권 밖이라 저장하지 않았음.', none: '공유된 내용에서 위치를 찾지 못했음.' }[r.reason] || '위치를 읽지 못했음.';
      $('shareMsg').textContent = why; $('shareSaveBtn').hidden = true; $('shareTarget').hidden = true;
      io.speak('공유를 받았음. ' + why, 'high'); return;
    }
    const pts = savePoints();
    const sel = $('shareTarget'); sel.innerHTML = '';
    let best = 0, bs = -1, second = -1;
    const ph = document.createElement('option'); ph.value = -1; ph.textContent = '지점을 선택해 주세요'; sel.appendChild(ph); // 직접 고르기 전에는 저장 불가
    pts.forEach((q, i) => { const o = document.createElement('option'); o.value = i; o.textContent = q.label; sel.appendChild(o); const sc = LK.similarity(r.name, q.label); if (sc > bs) { second = bs; bs = sc; best = i; } else if (sc > second) second = sc; });
    const sure = bs >= 0.95 && bs - second >= 0.15;   // 이름이 사실상 같을 때만 자동 선택('금호역'만으로 '금호역 1번 출구'를 고르지 않음)   // 출구와 정류장처럼 이름이 비슷한 후보가 여럿이면 자동 선택하지 않음
    if (sure) sel.value = best;
    $('shareSaveBtn').hidden = false; sel.hidden = false;
    const nm = r.name ? r.name + ', ' : '';
    $('shareMsg').textContent = `받은 위치: ${nm}위도 ${r.lat.toFixed(5)}, 경도 ${r.lng.toFixed(5)}. 지도 앱의 위치는 건물이나 장소 중심이라 출구·정류장과 수 미터 어긋날 수 있음.`;
    io.speak(`공유를 받았음. ${nm}위치를 읽었음. ` + (sure ? `${pts[best].label} 지점으로 저장할까요. 맞으면 이 지점으로 저장을 누르세요.` : '저장할 지점을 고른 뒤 저장을 누르세요.'), 'high');
  }
  $('shareSaveBtn').onclick = () => {
    if (!shared || !shared.ok) return;
    const idx = +$('shareTarget').value;
    if (!(idx >= 0)) { io.speak('저장할 지점을 먼저 선택해 주세요.', 'high'); return; }
    const q = savePoints()[idx]; if (!q) return;
    const tgt = q.ref();
    seedExisting(tgt);
    tgt.samples = tgt.samples || [];
    tgt.samples.push({ lat: shared.lat, lng: shared.lng, acc: 25, t: Date.now(), src: shared.source }); // 장소 중심 좌표는 오차 25m로 가중치를 낮춤
    const m = W.robustFuse(tgt.samples);
    tgt.lat = m.lat; tgt.lng = m.lng; tgt.recAcc = Math.round(m.acc); markWeak(tgt);
    persist(); refreshRec(); $('shareBox').hidden = true;
    io.speak(`${q.label} 위치를 저장했음. 걸어서 기록하면 더 정확해짐.`, 'high'); shared = null; $('now').focus();
  };
  $('shareCancelBtn').onclick = () => { $('shareBox').hidden = true; shared = null; io.speak('저장하지 않았음.', 'high'); };
  (function readShareParams() {
    const q = new URLSearchParams(location.search);
    const txt = [q.get('title'), q.get('text'), q.get('url')].filter(Boolean).join(' ');
    if (!txt) return;
    history.replaceState(null, '', location.pathname);
    const wait = setInterval(() => { if (data) { clearInterval(wait); route = data.routes[+$('routeSel').value || 0]; handleShared(txt); } }, 200);
  })();
  window.__walknav_share = handleShared;

  function recordPoint(p) {
    if (!lastFix) { startGeo(); io.speak('GPS를 잡는 중임. 잠시 후 다시 눌러주세요.', 'high'); return; }
    recTarget = p; recBuf = (rawFix && Date.now() - rawFix.t < 5000 && rawFix.acc <= 40) ? [rawFix] : []; io.speak('위치 기록 중. 8초간 가만히 서 계세요.', 'high');
    clearTimeout(recTimer);
    recTimer = setTimeout(() => {
      let buf = recBuf.slice();
      if (!buf.length && rawFix && Date.now() - rawFix.t < 60000 && rawFix.acc <= 40) buf = [rawFix]; // 갱신이 드문 환경 대비
      if (!buf.length) { io.speak('GPS가 부정확해 저장하지 못했음. 하늘이 트인 곳에서 다시 시도해 주세요.', 'high'); recTarget = null; return; }
      // 1) 한 번의 기록(8초): 이상치 제거 + 오차 가중 평균. 같은 순간의 오차는 서로 닮아 있으므로 오차값은 줄이지 않고 중앙 오차를 사용
      const one = W.robustFuse(buf);
      const avg = { lat: one.lat, lng: one.lng, acc: W.median(buf.map((f) => f.acc)), t: Date.now() };
      if (avg.acc > W.REC.rejectAcc) {
        io.speak(`오차가 약 ${Math.round(avg.acc)}미터로 너무 큼. 하늘이 트인 곳에서 잠시 후 다시 기록해 주세요.`, 'high'); recTarget = null; return;
      }
      p.samples = p.samples || [];
      const base = p.samples.length ? W.robustFuse(p.samples) : (W.hasXY(p.ref) ? p.ref : null);
      const shift = base ? W.dist(base, avg) : 0;
      p.samples.push(avg);
      // 2) 여러 번 기록: 기록 간 오차는 독립에 가까우므로 융합하면 오차가 줄어듦
      const m = W.robustFuse(p.samples);
      p.lat = m.lat; p.lng = m.lng; p.recAcc = Math.round(m.acc); p.weak = !!m.conflict;
      persist(); refreshRec();
      let msg = `${p.name || '지점'} 위치를 저장했음. ${p.samples.length}회 기록, 추정 오차 약 ${Math.round(m.acc)}미터.`;
      if (m.rejected) msg += ` 튀는 기록 ${m.rejected}건은 제외했음.`;
      if (avg.acc > W.REC.warnAcc) msg += ' 이번 측정 오차가 큰 편이니 다른 시간에 한 번 더 기록하길 권함.';
      if (shift > W.REC.warnShiftM) msg += ` 주의, 이전 기록과 약 ${Math.round(shift)}미터 어긋남. 서 있는 위치를 확인하고 다시 기록하세요.`;
      else if (p.samples.length < 2) msg += ' 정확도를 위해 다른 날 한 번 더 기록하길 권함.';
      io.speak(msg, 'high');
      recTarget = null;
    }, 8000);
  }
  $('addPtBtn').onclick = () => {
    if (!rawFix) return io.speak('GPS가 아직 없음', 'high');
    const s = engine.status(); const l = s.leg;
    if (!l || l.type !== 'walk') return io.speak('도보 구간에서만 지점을 추가할 수 있음. 먼저 안내를 시작하고 도보 구간으로 이동하세요.', 'high');
    const name = prompt('지점 이름 (예: 횡단보도 앞, 골목 꺾는 곳)', '꺾는 지점'); if (!name) return;
    const kind = prompt('종류: turn(꺾는 곳) / crossing(횡단보도) 중 입력', 'turn') || 'turn';
    const say = prompt('도착 시 읽어줄 안내 (예: 오른쪽으로 꺾어 직진)', '') || '';
    const np = { id: 'u' + Date.now(), name, kind, radius: 8, say, lat: rawFix.lat, lng: rawFix.lng, recAcc: Math.round(rawFix.acc), samples: [{ lat: rawFix.lat, lng: rawFix.lng, acc: rawFix.acc, t: Date.now() }] };
    const idx = Math.max(0, engine._S.pi);
    l.points.splice(idx, 0, np); persist(); refreshRec();
    io.speak(`${name} 지점을 추가했음`, 'high');
  };
  $('exportBtn').onclick = () => { $('io').value = JSON.stringify(data, null, 1); $('io').select(); try { navigator.clipboard.writeText($('io').value); } catch (e) {} io.speak('경로를 복사했음', 'high'); };
  $('importBtn').onclick = () => {
    try { const d = JSON.parse($('io').value); if (!d.routes) throw new Error('routes 없음'); data = d; persist(); loadData(); io.speak('경로를 불러왔음', 'high'); }
    catch (e) { io.speak('불러오기 실패: ' + e.message, 'high'); }
  };
  $('resetBtn').onclick = () => { if (confirm('기록한 좌표를 모두 지우고 초기 경로로 되돌릴까요?')) { localStorage.removeItem(LS_ROUTE); loadData(); } };

  // ---------- 화면 갱신 ----------
  function render() {
    const s = engine.status();
    $('mLeg').textContent = s.leg ? `${s.legIndex + 1}/${s.legCount} ${s.leg.title}` : '-';
    $('mPt').textContent = s.point ? s.point.name : (s.leg && s.leg.type === 'subway' && s.leg.stations ? `${s.leg.stations[s.stIdx]}역 → 하차 ${s.leg.stations[s.leg.stations.length - 1]}역` : '-');
    $('mDist').textContent = s.dist != null ? W.fmtDist(s.dist) : '-';
    $('mDir').textContent = s.clock || '-';
    $('mAcc').textContent = s.acc != null ? Math.round(s.acc) + 'm' : '-';
    $('mSrc').textContent = s.headingSrc || (hasCompass ? '대기' : '없음');
  }

  // ---------- 이동 기록(안내 시작과 함께 자동 저장) ----------
  // 궤적(3초마다 위치)과 사건(구간 전환, 이용자 확인)을 폰에 저장. 나중에 좌표 보정과 꺾는 지점 분석에 사용
  const LS_TRIPS = 'walknav.trips.v1';
  let trip = null, tripLastAt = 0;
  const loadTrips = () => { try { return JSON.parse(localStorage.getItem(LS_TRIPS) || '[]'); } catch (e) { return []; } };
  function saveTrip() {
    if (!trip) return;
    const all = loadTrips().filter((x) => x.id !== trip.id); all.push(trip);
    while (all.length > 6) all.shift();
    try { localStorage.setItem(LS_TRIPS, JSON.stringify(all)); } catch (e) { all.shift(); try { localStorage.setItem(LS_TRIPS, JSON.stringify(all)); } catch (e2) { /* 저장 공간 부족 */ } }
  }
  function tripStart() { trip = { id: 'trip-' + Date.now(), routeId: route.id, routeName: route.name, start: Date.now(), track: [], events: [] }; tripLastAt = 0; saveTrip(); }
  // 경로가 바뀌었거나 2시간 넘게 지난 기록에는 이어 붙이지 않음(출근·퇴근 기록이 한 파일에 섞이지 않게)
  const tripStale = () => !trip || trip.routeId !== route.id || Date.now() - trip.start > 2 * 3600 * 1000;
  function tripFix(f) {
    if (!trip || f.t - tripLastAt < 3000 || !(f.acc <= 60) || trip.track.length >= 4000) return;
    tripLastAt = f.t;
    trip.track.push([Math.round((f.t - trip.start) / 1000), +f.lat.toFixed(6), +f.lng.toFixed(6), Math.round(f.acc), f.speed == null ? null : +(+f.speed).toFixed(1)]);
    if (trip.track.length % 10 === 0) saveTrip();
  }
  function tripEvent(type, extra) {
    if (!trip) return;
    trip.events.push(Object.assign({ t: Math.round((Date.now() - trip.start) / 1000), type, fix: rawFix && Date.now() - rawFix.t < 10000 ? [+rawFix.lat.toFixed(6), +rawFix.lng.toFixed(6), Math.round(rawFix.acc)] : null }, extra || {}));
    saveTrip();
  }
  // 이용자가 다음 버튼으로 확인한 순간의 위치를 '확인된 좌표'로 저장(찾았음·건넜음·내렸음)
  function captureConfirm(s) {
    const f = rawFix && Date.now() - rawFix.t < 10000 && rawFix.acc <= 25 ? rawFix : null;
    const l = s.leg; if (!l) return;
    if (s.waitCross) { tripEvent('건넜음', { leg: s.legIndex }); if (f) { (l.crossSamples = l.crossSamples || []).push({ lat: f.lat, lng: f.lng, acc: f.acc, t: Date.now() }); persist(); } return; }
    if (l.type === 'walk' && s.point) {
      tripEvent('찾았음', { leg: s.legIndex, point: s.point.id, name: s.point.name });
      if (f && (s.near || !W.hasXY(s.point))) applyLearnedPoint({ id: s.point.id, legIndex: s.legIndex, lat: f.lat, lng: f.lng, acc: Math.max(f.acc, 8) });
      return;
    }
    if (l.type === 'bus') {
      tripEvent('내렸음', { leg: s.legIndex });
      if (f && f.speed != null && f.speed < 3 && l.alight) applyLearnedPoint({ id: 'alight', legIndex: s.legIndex, lat: f.lat, lng: f.lng, acc: Math.max(f.acc, 8) });
      return;
    }
    if (l.type === 'subway') tripEvent('역', { leg: s.legIndex, idx: s.stIdx });
  }
  $('tripShareBtn').onclick = async () => {
    const all = loadTrips();
    if (!all.length) return io.speak('저장된 이동 기록이 없음.', 'high');
    saveTrip();
    // 크롬 안드로이드는 JSON 파일 공유를 막고, 긴 글 공유는 크기 제한으로 실패함 → 텍스트(.txt) 파일로 보내고 경로 전체 자료는 빼서 크기를 줄임
    const text = JSON.stringify({ app: 'gildongmu', exported: new Date().toISOString(), routeVersion: data && data.version, trips: all });
    const name = 'gildongmu-trips-' + new Date().toISOString().slice(0, 10) + '.txt';
    const file = new File([text], name, { type: 'text/plain' });
    // 연결 장치(구글 Apps Script, docs/tools/bus-relay.gs)가 설정돼 있으면 버튼 한 번으로 내 구글 드라이브에 바로 저장(2026-12-30 이용자 요청)
    const relay = relayUrl();
    if (relay) {
      try {
        io.speak('이동 기록을 드라이브로 보내는 중임.', 'high');
        const body = JSON.stringify({ app: 'gildongmu', token: 'gildongmu', exported: new Date().toISOString(), routeVersion: data && data.version, trips: all });
        const r = await fetch(relay, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body });   // text/plain: 브라우저 사전 확인 요청 없이 보냄
        let j = null; try { j = await r.json(); } catch (e) { /* 응답을 못 읽어도 저장됐을 수 있음 */ }
        if (!j || j.ok) { io.speak(`이동 기록 ${all.length}건을 구글 드라이브의 길동무 이동 기록 폴더에 저장했음.`, 'high'); return; }
      } catch (e) { /* 아래 방법으로 */ }
      io.speak('드라이브로 바로 보내지 못해 다른 방법으로 보냄.', 'queue');
    }
    if (NATIVE) {   // 앱 화면 안에서는 크롬 공유(navigator.share)가 동작하지 않음 → 안드로이드 파일 저장 + 공유 창(앱 1.1부터)
      if (NP.has('Filesystem') && NP.has('Share')) {
        try {
          const w = await NP.writeFile({ path: name, data: text, directory: 'CACHE', encoding: 'utf8' });
          io.speak('공유 창에서 드라이브를 고르고 저장을 누르세요.', 'high');
          await NP.share({ title: '길동무 이동 기록', files: [w.uri], dialogTitle: '이동 기록 보내기' });
          io.speak(`이동 기록 ${all.length}건을 보냈음.`, 'high'); return;
        } catch (e) { if (/cancel/i.test(String(e && e.message))) return io.speak('보내기 창을 닫았음.', 'high'); }
      }
      // 앱 1.0: 클립보드 복사. 앱 화면 안에서는 navigator.clipboard 가 거부될 수 있어 예전 방식(execCommand)으로도 시도
      const copyOld = () => { try { const ta = document.createElement('textarea'); ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0'; document.body.appendChild(ta); ta.select(); const ok = document.execCommand('copy'); ta.remove(); return ok; } catch (e) { return false; } };
      let copied = false;
      try { await navigator.clipboard.writeText(text); copied = true; } catch (e) { copied = copyOld(); }
      tripEvent('기록 보내기', { how: copied ? 'copy' : 'fail' });
      io.speak(copied ? `이동 기록 ${all.length}건을 복사해 두었음. Claude 대화창에 붙여 넣으면 됨. 앱을 1.1로 새로 설치하면 드라이브로 바로 보낼 수 있음.` : '이동 기록을 보내지 못했음. 기록은 앱에 그대로 남아 있음. 앱을 1.1로 새로 설치하면 보낼 수 있음.', 'high');
      return;
    }
    const download = () => { try { const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = name; document.body.appendChild(a); a.click(); a.remove(); return true; } catch (e) { return false; } };
    try {
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        io.speak('공유 창에서 드라이브를 고르고 저장을 누르면, Claude가 구글 드라이브에서 바로 읽을 수 있음.', 'high');
        await navigator.share({ files: [file], title: '길동무 이동 기록' }); io.speak(`이동 기록 ${all.length}건을 보냈음.`, 'high'); return;
      }
      throw new Error('파일 공유 미지원');
    } catch (e) {
      if (e && e.name === 'AbortError') return io.speak('보내기 창을 닫았음. 다시 누르면 다시 열림.', 'high');
      const ok = download();
      io.speak(ok ? `공유가 되지 않아 이동 기록 ${all.length}건을 폰의 다운로드 폴더에 ${name} 파일로 저장했음.` : '이동 기록을 보내지 못했음. 기록은 폰에 그대로 남아 있음.', 'high');
    }
  };

  // ---------- 버튼 ----------
  // 안내 중에 경로를 바꾸면 그 경로로 바로 다시 안내함(2026-12-03: 이동 중 바꿨는데 안내가 이전 경로로 계속되던 문제)
  // 2026-12-10 기록: 안내 시작 뒤 25초 만에 경로가 바뀜 → 안내 시작 버튼이 숨으면서 그 자리에 오던 [경로 바꾸기]가 두 번째 탭에 눌린 것으로 판단.
  // 버튼을 조작 묶음 끝으로 옮기고, 안내 중에는 15초 안에 두 번 눌러야 바뀌게 함
  let cycleArm = 0;
  if ($('cycleBtn')) $('cycleBtn').onclick = () => {
    if (started && Date.now() - cycleArm > 15000) { cycleArm = Date.now(); const nxt = nextCycle(); io.speak(`경로를 ${data.routes[nxt].name.split('.')[0]}(으)로 바꿉니다. 맞으면 한 번 더 누르세요.`, 'high'); return; }
    cycleArm = 0; doCycle();
  };
  function nextCycle() {
    const order = ['E', 'R', 'Q', 'H', 'B', 'D', 'G', 'S'].map((id) => data.routes.findIndex((r) => r.id === id)).filter((i) => i >= 0);
    const cur = order.indexOf(+$('routeSel').value); return order[(cur + 1) % order.length];
  }
  function doCycle() {   // 다음 경로(출근·퇴근 주요 경로 순서)로 바꾸고 이름을 읽음
    const next = nextCycle();
    $('routeSel').value = next;
    if (started) $('routeSel').onchange({ target: $('routeSel') });
    else { route = data.routes[next]; refreshRec(); io.speak(`${data.routes[next].name}. 안내 시작을 누르면 이 경로로 시작함.`, 'high'); }
  };
  $('routeSel').onchange = (e) => {
    route = data.routes[+e.target.value]; refreshRec();
    if (!started) return;
    const f = rawFix && Date.now() - rawFix.t < 60000 ? rawFix : null;   // 1분 넘게 위치가 없으면 지하로 봄
    let li = 0, why = '처음';
    if (f) {
      let best = null;
      route.legs.forEach((l, i) => { if (l.type !== 'walk') return; [l.start].concat(l.points || []).forEach((p) => { if (p && W.hasXY(p)) { const d = W.dist(f, p); if (!best || d < best.d) best = { d, i, name: p.name }; } }); });
      if (best && best.d <= 700) { li = best.i; why = best.name + ' 근처'; }
      if (f.speed > 3.5 && route.legs[li + 1] && route.legs[li + 1].type === 'bus' && route.legs[li].type === 'walk') li += 1;
    } else {
      const si = route.legs.findIndex((l) => l.type === 'subway');   // 지하철 안: 이 경로의 첫 지하철 구간부터
      if (si >= 0) { li = si; why = '지하철'; }
    }
    localStorage.removeItem(PROG);
    tripEvent('경로 변경', { route: route.id, leg: li, why });
    engine.start(route, li);
    io.speak(`경로를 ${route.name.split('.')[0]}(으)로 바꿨음. ${why}부터 안내함.`, 'queue');
  };
  const PROG = 'walknav.prog.v1';
  const loadProg = () => { try { const q = JSON.parse(localStorage.getItem(PROG) || 'null'); return q && Date.now() - q.t < 12 * 3600 * 1000 ? q : null; } catch (e) { return null; } };
  const saveProg = () => { if (!started || !route) return; const s = engine.snapshot(); if (s) localStorage.setItem(PROG, JSON.stringify(Object.assign({ routeId: route.id, t: Date.now() }, s))); else if (engine.status().legIndex >= (route.legs || []).length) localStorage.removeItem(PROG); };
  const refreshStartBtn = () => { $('startBtn').textContent = loadProg() ? '이어서 안내 시작' : '안내 시작'; };
  setInterval(saveProg, 2000);
  // 현재 위치에서 가장 가까운 경로·구간을 고름(이용자가 경로를 고르거나 단계를 건너뛰지 않아도 되게).
  // 중앙 승강장 하차 지점(출근 하차·퇴근 승차가 같은 곳)은 애매해 후보에서 뺌. 700m 안에 후보가 없으면 null
  function pickStart(f) {
    const cands = [];
    const add = (ri, li, p, why) => { if (p && W.hasXY(p)) cands.push({ ri, li, d: W.dist(f, p), why }); };
    const amNow = new Date().getHours() < 15;   // 구로디지털단지역 출구~정류장은 오전이면 출근(B), 오후면 퇴근(H)으로 나눔
    data.routes.forEach((rt, ri) => {
      if (!['B', 'R', 'E', 'H'].includes(rt.id)) return;
      if (amNow && (rt.id === 'R' || rt.id === 'H')) return;   // 오전에는 퇴근 경로를 고르지 않음(2026-12-02: 아침 집에서 퇴근 마지막 구간 '집'이 가장 가까워 퇴근으로 시작된 문제)
      if (!amNow && rt.id === 'E') return;                        // 오후에는 출근 경로를 고르지 않음
      rt.legs.forEach((l, li) => {
        if (l.type !== 'walk' || l.startMedian) return;
        if (rt.id === 'H' && (li < 2 || amNow)) return;   // H의 사무실~문성초 구간은 R과 같은 자리이므로 R이 맡음
        if (rt.id === 'B' && li === 1 && !amNow) return;
        if (rt.id === 'R' && li === 0) {   // 퇴근 출발: 사무실 근처
          const e = data.routes.find((x) => x.id === 'E'); const off = e && e.legs.filter((x) => x.type === 'walk').pop();
          return add(ri, li, off && off.points[off.points.length - 1], '사무실');
        }
        add(ri, li, l.start, l.start && l.start.name);
        l.points.forEach((p) => add(ri, li, p, p.name));
        const pb = li > 0 ? rt.legs[li - 1] : null; if (pb && pb.type === 'bus') add(ri, li, pb.alight, pb.alight && pb.alight.name);
      });
    });
    // 역 주변(출구 좌표가 없는 곳)과 출근·퇴근이 겹치는 곳은 시간으로 나눔. 좌표는 OSM 역 이름 정류장 기준(2026-11-22 조회)
    const am = new Date().getHours() < 15, idx = (id) => data.routes.findIndex((x) => x.id === id);
    const ER = am ? null : data.routes[idx('R')];
    [[{ lat: 37.5555076, lng: 127.0199438 }, am ? ['E', 0] : ['R', ER ? ER.legs.length - 1 : 0], '신금호역'],
     [{ lat: 37.5482380, lng: 127.0156690 }, am ? ['D', 0] : null, '금호역'],
     [{ lat: 37.4833516, lng: 126.9417168 }, ['B', 0], '봉천역'],
     [{ lat: 37.4840, lng: 126.9030 }, am || idx('H') < 0 ? ['B', 1] : ['H', 2], '구로디지털단지역']].forEach(([p, to, why]) => { if (!to || idx(to[0]) < 0) return; const dd = W.dist(f, p); if (dd <= 300) cands.push({ ri: idx(to[0]), li: to[1], d: dd, why }); });   // 역 기준점은 300m 안에서만(집에서 누르면 두 역 중 하나로 잘못 고르지 않게)
    const iS = idx('S');   // 독산보건지소·별빛남문시장 정류장(18228·18229) 근처면 시간과 상관없이 사무실 방향(2026-12-04 이용자: 관악초에서 버스로 옴)
    if (iS >= 0 && Math.min(W.dist(f, { lat: 37.473744, lng: 126.903198 }), W.dist(f, { lat: 37.473347, lng: 126.903414 })) <= 80) return { ri: iS, li: 0, d: 0, why: '별빛남문시장 정류장' };
    const e = data.routes[idx('E')], ae = e && e.legs.find((l) => l.type === 'bus' && l.alight && W.hasXY(l.alight));
    if (ae && Math.min(W.dist(f, ae.alight), W.hasXY(ae.alight.alt) ? W.dist(f, ae.alight.alt) : Infinity) <= 150) {   // 문성초등학교 정류장: 오전이면 출근 하차 뒤, 오후면 퇴근 출발
      const south = W.dist(f, ae.alight) <= 40 && (!W.hasXY(ae.alight.alt) || W.dist(f, ae.alight) < W.dist(f, ae.alight.alt));   // 남쪽 승강장(18002, 독산 방면 하차)이면 시간과 상관없이 사무실로 가는 중(2026-12-04: 오후에 복지관에서 버스로 출근)
      const toOffice = am || south;
      const r = idx(toOffice ? 'E' : 'R'), rt = data.routes[r], li = toOffice ? rt.legs.findIndex((l) => l.startMedian) : 0;
      return { ri: r, li, d: 0, why: '문성초등학교 정류장' };
    }
    // 오전에 이미 3호선·2호선 열차 안에서 시작하면 D 경로의 해당 열차 구간(2026-12-28~30 출근 3회 모두 3호선 옥수·압구정 부근에서 자동 시작됐는데 E로 잡혀 끝까지 안내가 없었음)
    const iD = idx('D');
    if (am && iD >= 0) {
      const l3 = [[37.5414, 127.0177], [37.5270, 127.0284], [37.5164, 127.0203], [37.5129, 127.0113], [37.5050, 127.0049]];   // 옥수·압구정·신사·잠원·고속터미널
      const l2 = [[37.4918, 127.0077], [37.4817, 126.9978], [37.4765, 126.9817], [37.4771, 126.9638], [37.4810, 126.9530], [37.4824, 126.9420], [37.4842, 126.9298], [37.4875, 126.9131]];   // 서초~신대방
      const near = (arr) => Math.min(...arr.map(([a, b]) => W.dist(f, { lat: a, lng: b })));
      if (near(l3) <= 500) return { ri: iD, li: 1, d: 0, why: '3호선 열차 안' };
      if (W.dist(f, { lat: 37.4938, lng: 127.0140 }) <= 300) return { ri: iD, li: 2, d: 0, why: '교대역 환승' };
      if (near(l2) <= 500) return { ri: iD, li: 3, d: 0, why: '2호선 열차 안' };
    }
    cands.sort((x, y) => x.d - y.d);
    if (cands.length && cands[0].d <= 700) return cands[0];
    if (am && iD >= 0) return { ri: iD, li: 0, d: 0, why: '집 근처로 보고 금호역 쪽 출근(3호선·교대·2호선·구디)' };   // 2026-12-30: 실제 출근 3회 모두 이 경로
    if (am && idx('E') >= 0) return { ri: idx('E'), li: 0, d: 0, why: '집 근처로 보고 신금호역 쪽 출근' };   // 오전에 역·경로 근처가 아니면 집에서 출발하는 기본 출근 경로
    return null;
  }
  let starting = false;
  $('startBtn').onclick = async () => {
    if (starting || started) return; starting = true;
    startGeo(); startCompass();
    ttsSelfTest();   // 앱이면 시작할 때 음성 자가 진단
    let wakeFail = false;
    try { wake = await navigator.wakeLock.request('screen'); } catch (e) { wakeFail = true; }
    if (set.noti && 'Notification' in window && Notification.permission === 'default') await Notification.requestPermission();
    io.speak('현재 위치를 확인해 경로를 자동으로 고름. 잠시 기다리세요.', 'high');
    // 위치가 잡힐 때까지 기다림(지하에서는 지상에 나올 때까지). 1분마다 기다리는 중임을 알림
    const t0 = Date.now(); let saidAt = t0;
    while (!(rawFix && rawFix.t >= t0 && rawFix.acc <= 80)) {
      await new Promise((r) => setTimeout(r, 1000));
      if (Date.now() - saidAt >= 60000) { saidAt = Date.now(); io.speak('아직 위치를 잡지 못했음. 지상에 나오면 자동으로 안내를 시작함.', 'queue'); }
    }
    let pick = pickStart(rawFix);
    const iR = data.routes.findIndex((x) => x.id === 'R'), iH = data.routes.findIndex((x) => x.id === 'H');
    // 퇴근 경로 선택 창(confirm)은 없앰: 창이 뜨면 앱 전체가 멈추고 음성도 나오지 않음(2026-12-03 이용자: 저녁에 음성이 안 나옴). 기본은 여의도(R), 바꾸려면 [경로 바꾸기]
    route = pick ? data.routes[pick.ri] : data.routes[+$('routeSel').value];
    if (pick) $('routeSel').value = pick.ri;
    let li = pick ? pick.li : 0;
    if (pick && rawFix.speed > 3.5 && route.legs[li] && route.legs[li].type === 'walk' && route.legs[li + 1] && route.legs[li + 1].type === 'bus') li += 1;
    else if (pick && rawFix.speed > 3.5 && li > 0 && route.legs[li] && route.legs[li].type === 'walk' && route.legs[li - 1].type === 'bus') li -= 1;   // 버스 안에서 눌렀는데 하차 뒤 도보 구간이 잡힌 경우 버스 구간부터(2026-12-18 기록)   // 버스 안에서 누르면(차량 속도) 걷기 구간이 아니라 버스 구간부터 시작(2026-12-01 기록: 버스 안에서 눌러 걷기 안내가 나옴)
    started = true; starting = false;
    const prog = loadProg();
    const newTrip = tripStale(); if (newTrip) tripStart();   // 기록을 먼저 열어 첫 구간 사건부터 남김
    if (pick) { tripEvent('자동 시작', { route: route.id, leg: li, near: pick.why, m: Math.round(pick.d) }); io.speak(`${route.name.split('.')[0]} 경로, ${pick.why || ''} 근처에서 시작함. 다른 경로는 경로 바꾸기 버튼.`, 'high'); }
    else io.speak('가까운 경로 지점이 없어 목록에서 선택된 경로를 처음부터 안내함.', 'high');
    if (prog && prog.routeId === route.id && (prog.li == null || prog.li >= li)) engine.restore(route, prog); else engine.start(route, li);
    if (lastFix) engine.onFix(lastFix);
    if (wakeFail) io.speak('화면이 꺼지면 안내가 멈출 수 있음. 화면을 켜 두세요.', 'queue');
    if (newTrip) io.speak('이동 기록을 함께 저장함.', 'queue');
    $('startBtn').hidden = true;   // 진행 중 실수로 눌러 처음으로 돌아가지 않게 숨김
    $('now').focus();              // 숨긴 버튼에 있던 화면낭독기 포커스를 안내 영역으로 옮김
    refreshRec(); render();
  };
  // 화면이 꺼졌다 켜지면 화면 켜짐 유지를 다시 요청하고, 그동안 안내가 멈췄을 수 있음을 알림
  let hiddenAt = 0;
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); return; }
    if (!started) return;
    try { if (!wake || wake.released) wake = await navigator.wakeLock.request('screen'); } catch (e) { /* 지원 안 함 */ }
    if (hiddenAt && Date.now() - hiddenAt >= 10000 && !NATIVE) { /* 안드로이드 앱은 화면이 꺼져도 안내가 이어지므로 알리지 않음 */ tripEvent('화면 꺼짐', { sec: Math.round((Date.now() - hiddenAt) / 1000) }); io.speak('화면이 꺼져 있는 동안 안내가 멈췄었음. 지금 위치로 다시 안내함.', 'high'); engine.repeat(); }
    hiddenAt = 0;
  });
  $('restartBtn').onclick = () => {
    if (!confirm('처음부터 다시 안내할까요?')) return;
    localStorage.removeItem(PROG);
    if (started) engine.start(route, 0); else { $('startBtn').hidden = false; refreshStartBtn(); io.speak('저장된 진행 위치를 지웠음.', 'high'); }
  };
  let ttsTested = 0;
  $('repeatBtn').onclick = async () => { if (NATIVE && Date.now() - ttsTested > 60000) { ttsTested = Date.now(); const ok = await ttsSelfTest(); if (ok === false) return; } engine.repeat(); };   // 앱이면 다시 듣기 때 음성 자가 진단(1분에 한 번)
  $('now').onclick = () => engine.repeat();
  const armed = {};
  const twice = (key, fn, msg) => () => { const t = Date.now(); if (armed[key] && t - armed[key] < 15000) { armed[key] = 0; fn(); render(); } else { armed[key] = t; io.speak(msg, 'high'); } };
  const confirmNext = twice('next', () => engine.next(), '안내 중인 지점을 건너뜁니다. 맞으면 한 번 더 누르세요.');
  const doNext = () => {            // 지하철 역 세기, 버스 하차, 위치 정보 없는 지점은 한 번에. 안내 중인 도보 지점을 건너뛰는 것만 확인
    const s = engine.status();
    const go = () => { captureConfirm(s); engine.next(); render(); };
    if (s.waitCross) { go(); return; }   // 길을 건넜다는 확인은 한 번에
    if (s.leg && s.leg.type === 'bus' && s.busEarly) return twice('busnext', go, '아직 달리는 중이거나 하차 정류장 전인 것 같음. 정말 내렸으면 한 번 더 누르세요.')();
    if (s.leg && s.leg.type === 'walk' && s.point && W.hasXY(s.point) && !s.near) return twice('next', () => { tripEvent('건너뜀', { leg: s.legIndex, point: s.point.id }); engine.next(); }, '안내 중인 지점을 건너뜁니다. 맞으면 한 번 더 누르세요.')();
    go();
  };
  $('nextBtn').onclick = () => { doNext(); saveProg(); };
  $('detailBtn').onclick = () => engine.detail();
  $('prevBtn').onclick = () => { const s = engine.status(); if (s.leg && s.leg.type === 'subway' && s.stIdx > 0) { engine.prevLeg(); render(); } else twice('prev', () => engine.prevLeg(), '이전 단계로 돌아갑니다. 맞으면 한 번 더 누르세요.')(); };
  $('skipBtn').onclick = twice('skip', () => engine.skipLeg(), '이 단계를 건너뜁니다. 맞으면 한 번 더 누르세요.');
  $('shareBtn').onclick = async () => {
    if (!lastFix) return io.speak('아직 위치를 잡지 못했음', 'high');
    const url = `https://maps.google.com/?q=${lastFix.lat},${lastFix.lng}`;
    const text = `현재 위치(오차 약 ${Math.round(lastFix.acc)}m): ${url}`;
    try { if (navigator.share) await navigator.share({ title: '내 위치', text }); else await navigator.clipboard.writeText(text); io.speak('위치를 보낼 준비를 했음', 'high'); }
    catch (e) { /* 취소 */ }
  };
  $('voiceCmdBtn').onclick = () => {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) return io.speak('이 브라우저는 음성 명령을 지원하지 않음', 'high');
    if ('speechSynthesis' in window) speechSynthesis.cancel();   // 앱 음성을 인식기가 다시 듣지 않도록
    const r = new SR(); r.lang = 'ko-KR'; r.maxAlternatives = 3;
    r.onresult = (ev) => {
      const t = ev.results[0][0].transcript;
      if (/다시|반복/.test(t)) engine.repeat();
      else if (/위치|도움/.test(t)) $('shareBtn').click();
      else if (/다음/.test(t)) doNext();     // 되돌릴 수 없는 이전·건너뛰기는 음성 명령에서 제외, '역'만으로는 반응하지 않음(오인식 방지)
      else io.speak('명령을 이해하지 못했음. 다시, 다음, 위치 중에서 말씀해 주세요.', 'high');
      render();
    };
    r.onerror = () => io.speak('음성 인식 실패', 'high');
    r.start();
  };

  // 설정
  $('voiceOn').checked = set.voice; $('rate').value = set.rate; $('rate').setAttribute('aria-valuetext', '속도 ' + set.rate + '배');
  $('vibOn').checked = set.vib; $('beepOn').checked = set.beep; $('beaconOn').checked = set.beacon; $('notiOn').checked = set.noti;
  const syncLive = () => $('now').setAttribute('aria-live', set.voice ? 'off' : 'polite'); // 앱 음성이 꺼지면 화면낭독기가 대신 읽음
  $('voiceOn').onchange = (e) => { set.voice = e.target.checked; saveSet(); syncLive(); };
  syncLive();
  $('rate').oninput = (e) => { set.rate = +e.target.value; e.target.setAttribute('aria-valuetext', '속도 ' + set.rate + '배'); saveSet(); };
  $('vibOn').onchange = (e) => { set.vib = e.target.checked; saveSet(); };
  $('hfOn').checked = set.handsFree;
  $('hfOn').onchange = (e) => { set.handsFree = e.target.checked; saveSet(); engine.setHandsFree(set.handsFree); };
  $('beepOn').onchange = (e) => { set.beep = e.target.checked; saveSet(); };
  $('beaconOn').onchange = (e) => { set.beacon = e.target.checked; saveSet(); };
  $('notiOn').onchange = async (e) => {
    set.noti = e.target.checked; saveSet();
    if (set.noti && 'Notification' in window) await Notification.requestPermission();
  };

  loadData().then(() => autoSeed(false)).catch((e) => { $('now').textContent = '경로를 불러오지 못했음: ' + e.message; });
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  setInterval(() => { if (started) { engine.tick(); render(); heartbeat(); } }, 1000);
  // 3분 넘게 아무 말이 없으면 지금 어떤 경로·구간을 안내 중인지 짧게 알림. 위치가 경로에서 2km 넘게 떨어져 있으면 경로가 다를 수 있다고 알림
  // (2026-12-03 이용자: 음성이 계속 안 나옴 → 방향(경로)이 달라서인지 알 수 없었음)
  // ---------- 버스 실시간 도착 안내 ----------
  // 정류장 근처(80m 안)에서 버스를 기다리는 동안 1분마다 '○번이 ○분 뒤 도착, ○번을 타세요' 를 말함(2026-12-08 이용자 요청)
  let arrAt = 0, arrBusy = false;
  const relayUrl = () => (set.busRelay || (data && data.busRelay) || '').trim();
  function boardingLeg() {
    const st = engine.status(); if (!st || !st.leg) return null;
    const l = st.leg, i = st.legIndex, nl = route.legs[i + 1];
    if (l.type === 'bus' && l.boardArs && !(engine._S && engine._S.busRiding)) return l;
    if (l.type === 'walk' && nl && nl.type === 'bus' && nl.boardArs && rawFix) {
      const stop = (l.points || []).filter((p) => W.hasXY(p)).pop();
      if (stop && W.dist(rawFix, stop) <= 80) return nl;
    }
    return null;
  }
  async function announceArrivals(force) {
    const l = boardingLeg(); if (!l || arrBusy) return false;
    if (!force && (Date.now() - arrAt < 60000 || (rawFix && rawFix.speed > 2.5))) return false;
    const relay = relayUrl();
    arrAt = Date.now();
    if (!relay) { if (force) io.speak(`이 정류장에서 탈 수 있는 버스는 ${l.liveBuses.map((b) => b + '번' + (l.liveStops && l.liveStops[b] ? ' ' + l.liveStops[b] + '정거장' : '')).join(', ')}. 실시간 도착 정보는 아직 연결되지 않았음.`, 'high'); return true; }
    arrBusy = true;
    try {
      const items = await WA.fetchStop(fetch, relay, l.boardArs);
      const list = WA.pick(items, l.liveBuses);
      tripEvent('버스 도착 정보', { ars: l.boardArs, first: list[0] ? `${list[0].route}:${list[0].sec}` : null });
      io.speak(WA.sentence(list, l.boardName, l.liveStops, Object.assign({ _: l.alightName }, l.liveAlight || {})), force ? 'high' : 'queue');
    } catch (e) { if (force) io.speak('버스 도착 정보를 받지 못했음. 안내방송과 주변 사람에게 확인하세요.', 'high'); }
    finally { arrBusy = false; }
    return true;
  }
  if ($('arrBtn')) $('arrBtn').onclick = () => { if (!started || !boardingLeg()) return io.speak('버스 정류장 근처에서 쓸 수 있음.', 'high'); announceArrivals(true); };
  if ($('relayIn')) { $('relayIn').value = set.busRelay || ''; $('relayIn').onchange = (e) => { set.busRelay = e.target.value.trim(); saveSet(); io.speak('버스 도착정보 주소를 저장했음.', 'high'); }; }

  // ---------- 정류장 도착 자동 안내: 사무실 쪽 버스 번호 ----------
  // 버스 정류장 25m 안에 8초 머물면(걷는 속도 이하) 그 정류장에서 사무실 쪽으로 가는 버스를 하나씩 읽음. 같은 정류장은 10분에 한 번.
  // 말로 묻지 않아도 나오게 함(2026-12-11 이용자: 길에서는 음성 인식이 잘 안 됨)
  let toOffice = null, stopHere = null, stopSince = 0; const stopSaid = {};
  fetch('data/to-office.json', { cache: 'no-cache' }).then((r) => r.json()).then((j) => { toOffice = j.stops || {}; }).catch(() => {});
  async function stopArrivalCheck() {
    const stc = engine.status();
    const ctx = { fastAgo: flowCtx.fastAt ? Date.now() - flowCtx.fastAt : Infinity, surfacedAgo: flowCtx.surfacedAt ? Date.now() - flowCtx.surfacedAt : Infinity, hour: new Date().getHours() };
    if (!stc || !WA.shouldAnnounceOffice(route, stc.legIndex, ctx)) { stopHere = null; return; }   // 경로 흐름 + 직전 움직임으로 사무실로 가는 중일 때만
    if (!toOffice || !rawFix || Date.now() - rawFix.t > 10000 || rawFix.acc > 25 || rawFix.speed > 2) { stopHere = null; return; }
    let best = null;
    for (const ars in toOffice) { const e = toOffice[ars], dd = W.dist(rawFix, { lat: e.la, lng: e.lo }); if (dd <= 25 && (!best || dd < best.d)) best = { ars, e, d: dd }; }
    if (!best) { stopHere = null; return; }
    if (!stopHere || stopHere !== best.ars) { stopHere = best.ars; stopSince = Date.now(); return; }
    if (Date.now() - stopSince < 8000 || (stopSaid[best.ars] && Date.now() - stopSaid[best.ars] < 600000)) return;
    const bl = boardingLeg(); if (bl && bl.boardArs === best.ars) return;   // 경로 안내 중인 정류장은 경로 쪽 도착 안내가 맡음
    stopSaid[best.ars] = Date.now();
    tripEvent('정류장 도착', { ars: best.ars, name: best.e.n, m: Math.round(best.d) });
    io.vibrate && io.vibrate([120, 80, 120]);
    io.speak(WA.officeSentence(best.e, 8), 'queue');
    const relay = relayUrl();
    if (relay) {   // 실시간 정보가 연결돼 있으면 먼저 오는 버스도 알림
      try {
        const list = WA.pick(await WA.fetchStop(fetch, relay, best.ars), best.e.b.map((x) => x[0]));
        if (list.length) { const st = {}, wh = {}; best.e.b.forEach(([rt, n, w]) => { st[rt] = n; wh[rt] = w; }); io.speak(WA.sentence(list, best.e.n, st, wh), 'queue'); }
      } catch (e) { /* 실시간 실패 시 노선 안내만 */ }
    }
  }

  // ---------- 경로 자동 전환 ----------
  // 선택된 경로와 실제 가는 방향이 다르면 자동으로 맞는 경로로 바꿈(2026-12-18 이용자 요청).
  // 판단: 정확한 위치(30m 이내)가 지금 경로의 남은 지점들과 400m 넘게 떨어진 상태가 45초 이어지고, 그 자리에서 고른 경로·구간이 지금과 다를 때.
  // 버스·차량으로 달리는 중(최근 90초 차량 속도)과 지하 구간에서는 판단하지 않음(달리는 동안은 어느 버스인지 위치로 구분이 어려움). 바꾼 뒤 3분은 다시 바꾸지 않음
  let misfitSince = 0, lastAutoSwitch = 0;
  function autoRouteCheck() {
    const st = engine.status(); if (!st || !st.leg || !rawFix) return;
    if (Date.now() - rawFix.t > 10000 || rawFix.acc > 30) return;
    if (st.leg.type === 'subway' || st.leg.type === 'indoor') { misfitSince = 0; return; }
    if (flowCtx.fastAt && Date.now() - flowCtx.fastAt < 90000) { misfitSince = 0; return; }
    if (st.leg.type === 'bus' && !(rawFix.speed >= 0.4 && rawFix.speed <= 2.5)) { misfitSince = 0; return; }   // 버스 구간에서는 걷는 속도가 이어질 때만(정체로 오래 서 있는 버스를 하차로 오인하지 않게)
    if (Date.now() - lastAutoSwitch < 180000) return;
    const fit = W.routeFit(route, st.legIndex, rawFix);
    if (!(fit > 400) || fit === Infinity) { misfitSince = 0; return; }
    if (!misfitSince) { misfitSince = Date.now(); return; }
    if (Date.now() - misfitSince < 45000) return;
    misfitSince = 0;
    const pick = pickStart(rawFix);
    if (!pick || /^집 근처로 보고/.test(pick.why || '') || pick.d > 400) return;   // 근처에 맞는 경로 지점이 없으면 바꾸지 않음
    const nr = data.routes[pick.ri];
    let li = pick.li;
    if (nr === route && li === st.legIndex) return;
    lastAutoSwitch = Date.now();
    route = nr; $('routeSel').value = pick.ri; refreshRec();
    localStorage.removeItem(PROG);
    tripEvent('경로 자동 전환', { route: nr.id, leg: li, near: pick.why, m: Math.round(pick.d), fit: Math.round(fit) });
    engine.start(nr, li);
    io.speak(`가는 방향이 다른 경로와 맞아 ${nr.name.split('.')[0]} 경로로 바꿨음. ${pick.why || ''} 근처부터 안내함.`, 'high');
  }

  // ---------- 안드로이드 앱 업데이트(앱 1.2부터): 버튼 한 번 → 설치 창에서 '업데이트' ----------
  // 2026-12-30 이용자 요청: 한 번 누르면 바로 업데이트. 설치 파일을 직접 받게 하지 않고 앱이 새 파일을 받아 설치 창을 엶
  const VER_URL = 'https://github.com/denvern75-droid/-/releases/download/android-latest/version.json';
  let appLatest = null, appUpdAnnounced = 0;
  async function checkAppUpdate(say) {
    if (!NATIVE || !NP.has('AppUpdate')) return null;
    try {
      const me = await nCall('AppUpdate', 'info');
      const t = await nCall('AppUpdate', 'fetchText', { url: VER_URL + '?ts=' + Date.now() });
      const v = JSON.parse(t.text);
      appLatest = (v.versionCode > me.versionCode) ? v : null;
      const btn = $('appUpdBtn'); if (btn) { btn.hidden = !appLatest; if (appLatest) btn.textContent = `앱 업데이트 (${v.versionName})`; }
      if (appLatest && (say || Date.now() - appUpdAnnounced > 6 * 3600000) && !(started && engine.status() && route && engine.status().legIndex < route.legs.length)) {
        appUpdAnnounced = Date.now();
        io.speak(`새 앱 ${v.versionName} 버전이 있음. 조작 묶음의 앱 업데이트 버튼을 누르면 설치 창이 뜨고, 업데이트를 누르면 끝남.`, 'queue');
      }
      return appLatest;
    } catch (e) { return null; }
  }
  if ($('appUpdBtn')) $('appUpdBtn').onclick = async () => {
    if (!appLatest) { const v = await checkAppUpdate(true); if (!v) return io.speak('이미 최신 앱임.', 'high'); }
    io.speak('새 앱을 받는 중임. 잠시 뒤 설치 창이 뜨면 업데이트를 누르세요.', 'high');
    try {
      const r = await nCall('AppUpdate', 'install', { url: appLatest.apk });
      tripEvent('앱 업데이트', { to: appLatest.versionName, status: r && r.status });
      if (r && r.status === 'permission') io.speak('처음 한 번만 필요함. 열린 화면에서 이 출처 허용을 켜고 돌아와, 앱 업데이트 버튼을 다시 누르세요.', 'high');
    } catch (e) {
      tripEvent('앱 업데이트', { error: String(e && e.message || e).slice(0, 120) });
      io.speak('새 앱을 받지 못했음. 인터넷 연결을 확인하고 다시 누르세요. 설치가 막히면 보안 위험 자동 차단이 켜져 있는지 확인해야 함.', 'high');
    }
  };
  setTimeout(() => checkAppUpdate(false), 5000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkAppUpdate(false); });

  // ---------- 새 버전 자동 적용 ----------
  // 앱(웹뷰)이 예전 화면 코드를 계속 쓰던 문제(2026-12-30 이용자: 폰을 껐다 켜야 고친 내용이 적용됨) → 10분마다·화면 복귀 때 sw.js 의 버전 표시를 확인하고,
  // 바뀌었으면 안내 중이 아닐 때 새로 고침. 안내 중이면 안내가 끝난 뒤에
  let buildTag = null, reloadWanted = false, lastBuildCheck = 0;
  async function checkUpdate() {
    if (Date.now() - lastBuildCheck < 600000 && buildTag) return; lastBuildCheck = Date.now();
    try {
      const t = await (await fetch('sw.js?ts=' + Date.now(), { cache: 'no-store' })).text();
      const tag = (t.match(/walknav-v\d+/) || [])[0]; if (!tag) return;
      if (!buildTag) { buildTag = tag; return; }
      if (tag !== buildTag) reloadWanted = true;
    } catch (e) { /* 오프라인 */ }
    maybeReload();
  }
  function maybeReload() {
    if (!reloadWanted) return;
    const st = started ? engine.status() : null;
    if (started && st && route && st.legIndex < route.legs.length) return;   // 안내 중에는 바꾸지 않음
    try { if ('serviceWorker' in navigator) navigator.serviceWorker.getRegistrations().then((rs) => rs.forEach((r) => r.update())); } catch (e) { /* 없음 */ }
    location.reload();
  }
  checkUpdate();
  setInterval(checkUpdate, 60000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { lastBuildCheck = 0; checkUpdate(); } });

  function heartbeat() {
    { const st0 = engine.status(); if (NATIVE && st0 && route && st0.legIndex >= route.legs.length) stopNativeGeo(); }
    autoRouteCheck();
    stopArrivalCheck();
    announceArrivals(false);
    if (Date.now() - lastSpokeAt < 180000) return;
    const st = engine.status(); if (!st || !st.leg) return;
    let far = false;
    if (rawFix && Date.now() - rawFix.t < 30000 && rawFix.acc <= 50) {
      let m = Infinity;
      route.legs.forEach((l) => { [l.start, l.alight].concat(l.points || []).forEach((p) => { if (p && W.hasXY(p)) m = Math.min(m, W.dist(rawFix, p)); }); });
      far = m > 2000 && m !== Infinity;
    }
    tripEvent('상태 알림', { leg: st.legIndex, far });
    io.speak(far ? `지금 위치가 ${route.name.split('.')[0]} 경로와 2킬로미터 넘게 떨어져 있음. 경로가 다를 수 있으니 경로 바꾸기 버튼을 누르세요.` : `${route.name.split('.')[0]} 경로, ${st.leg.title} 안내 중.`, 'queue');
  }   // GPS 두절 감지는 나침반 이벤트가 없어도 동작해야 함
  window.__walknav = { engine, get route() { return route; }, feed: (f) => { lastFix = f; if (learner) learner.onFix(f); engine.onFix(f); render(); }, feedRaw: (f) => { rawFix = f; tripFix(f); lastFix = kf.update(f); engine.onFix(lastFix); render(); } };
})();
