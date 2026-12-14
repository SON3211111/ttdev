// 카카오톡 안 브라우저 → 기본 브라우저(아이폰 사파리, 안드로이드 크롬 등)로 같은 주소를 다시 연다.
// 그리고 기기에 맞는 안내만 보이게 한다.
(function () {
  var agent = navigator.userAgent
  if (/KAKAOTALK/i.test(agent)) {
    location.href = 'kakaotalk://web/openExternal?url=' + encodeURIComponent(location.href)
  }
  document.addEventListener('DOMContentLoaded', function () {
    var ios = /iPhone|iPad|iPod/.test(agent) || (/Macintosh/.test(agent) && navigator.maxTouchPoints > 1)
    var android = /Android/.test(agent)
    var os = ios ? 'ios' : android ? 'android' : 'pc'
    document.querySelectorAll('section[data-os]').forEach(function (section) {
      if (section.getAttribute('data-os') !== os) section.hidden = true
    })
    if (/KAKAOTALK/i.test(agent)) document.getElementById('kakao').hidden = false
    if (ios && /CriOS|FxiOS|EdgiOS|NAVER|KAKAOTALK|Instagram|FBAN|Line\//.test(agent)) document.getElementById('not-safari').hidden = false
  })
})()
