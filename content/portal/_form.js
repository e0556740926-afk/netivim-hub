// Shared lead form of the six portal pages → POST /api/leads → leads screen and Salesforce.
(function () {
  var $ = function (i) { return document.getElementById(i) }
  var form = $('form'), msg = $('msg'), btn = form.querySelector('[type=submit]'), busy = false
  // Same rule as every public form: no marketing box under 18 (a parent may still tick it).
  function minor() { var a = parseInt($('ag').value, 10); return a > 0 && a < 18 && !$('pfp').checked }
  function sync() { var m = minor(); $('pfmw').hidden = m; if (m) $('pfm').checked = false }
  $('ag').addEventListener('input', sync); $('pfp').addEventListener('change', sync); sync()
  fetch('/api/privacy/public').then(function (r) { return r.json() }).then(function (d) {
    var p = d && d.privacy; if (!p) return
    if (p.org_name) $('pfo').textContent = p.org_name + (p.org_reg ? ' (ע״ר ' + p.org_reg + ')' : '')
    if (p.privacy_email) $('pfe').textContent = ' בפנייה ל-' + p.privacy_email
  }).catch(function () {})
  function fail(text, field) { msg.textContent = text; if (field) field.focus() }
  form.onsubmit = function (e) {
    e.preventDefault(); if (busy) return
    var name = $('nm').value.trim(), phone = $('ph').value.trim(), digits = phone.replace(/\D/g, '').replace(/^972/, '0')
    if (name.length < 2) return fail('חסר שם, כדי שנדע למי לחזור.', $('nm'))
    if (!/^0\d{8,9}$/.test(digits)) return fail('מספר הטלפון לא נראה שלם. אפשר לבדוק אותו שוב?', $('ph'))
    var picked = [].map.call($('mine').querySelectorAll('button'), function (b) { return b.textContent.replace(/[×✕]/g, '').trim() })
    var quiz = $('qsum') && !$('qsum').hidden ? $('qsum').textContent : ''
    busy = true; btn.disabled = true; msg.textContent = 'שולחים…'
    fetch('/api/leads', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
      portal_slug: window.PORTAL_SLUG, name: name, phone: phone, age: $('ag').value, is_parent: $('pfp').checked,
      marketing_opt_in: $('pfm').checked, picked: picked, quiz: quiz, website: $('pfw').value
    }) }).then(function (r) { return r.json().catch(function () { return null }).then(function (d) { return { ok: r.ok, d: d } }) })
      .then(function (r) {
        if (!r.ok || !r.d || !r.d.ok) throw new Error(r.d && r.d.field_error || '')
        var box = document.createElement('div'); box.className = 'pf-ok'; box.tabIndex = -1; box.setAttribute('role', 'status')
        box.innerHTML = '<h3>קיבלנו, תודה!</h3><p>יועץ של נתיבים יחזור אליכם בהקדם. אפשר גם להתקשר: <a href="tel:036449779" dir="ltr" style="color:inherit;font-weight:800">03-6449779</a></p>'
        form.replaceWith(box); box.focus({ preventScroll: true }); box.scrollIntoView({ block: 'center' })
      }).catch(function (err) {
        busy = false; btn.disabled = false
        if (err.message && /[א-ת]/.test(err.message)) return fail(err.message)
        msg.innerHTML = 'השליחה לא הצליחה. נסו שוב, או התקשרו <a href="tel:036449779" dir="ltr">03-6449779</a>.'
      })
  }
  // Fetch the rest of the pictures quietly, so later scenes open without a gap.
  addEventListener('load', function () { setTimeout(function () { (window.PORTAL_IMG || []).forEach(function (u) { new Image().src = u }) }, 800) })
})()
