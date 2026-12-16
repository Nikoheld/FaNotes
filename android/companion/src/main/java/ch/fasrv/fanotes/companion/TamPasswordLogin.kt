package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.schulnetz.TAM_HOST
import ch.fasrv.fanotes.schulnetz.tamCredentialUsable

/*
 * The TAM password the user chose to save on this phone (owner's OK of 2026-12-16). It is sealed in the
 * connection's secrets (Android keystore, no backup), typed only into the school's own login form and never
 * logged or sent anywhere else. Removing it, signing in another way or a refused password deletes it.
 */

/** A user name and password from the visible sign-in, and whether the user said to keep them. */
class TamCredential(val user: String, val password: String, val save: Boolean) {
    override fun toString(): String = "TamCredential(save=$save)"
}

internal const val TAM_SECRET_USER = "tam-login-user"
internal const val TAM_SECRET_PASSWORD = "tam-login-password"

/** A JavaScript string literal that keeps every character but ASCII letters, digits and spaces as a \u escape. */
internal fun jsLiteral(value: String): String = buildString(value.length * 6 + 2) {
    append('"')
    for (c in value) {
        if ((c in 'a'..'z') || (c in 'A'..'Z') || (c in '0'..'9') || c == ' ') append(c)
        else append("\\u").append(String.format(java.util.Locale.ROOT, "%04x", c.code))
    }
    append('"')
}

/**
 * Fills the school's own password form of the page the hidden browser shows and sends it, like the user's tap on
 * "Login". Only on https [TAM_HOST], only a POST form of the school path [slug] with a visible `loginuser` and a
 * `loginpassword` password field. Errors carry fixed words, never page or field text.
 */
internal fun tamPasswordSubmitScript(nonce: String, slug: String, user: String, password: String): String = """
    (function(){
      var gen = ${jsLiteral(nonce)};
      try {
        if (location.protocol !== 'https:' || location.hostname !== ${jsLiteral(TAM_HOST)}) { window.FanotesHtml.fail(gen, 'tam-password-page'); return; }
        var forms = document.querySelectorAll('form'), form = null, u = null, p = null;
        for (var i = 0; i < forms.length && !form; i++) {
          var f = forms[i];
          var fu = f.querySelector('input[name="loginuser"]'), fp = f.querySelector('input[name="loginpassword"]');
          if (!fu || !fp || String(fu.type).toLowerCase() === 'hidden' || String(fp.type).toLowerCase() !== 'password') continue;
          if (String(f.getAttribute('method') || '').toLowerCase() !== 'post') continue;
          var a = new URL(f.getAttribute('action') || location.href, location.href);
          if (a.protocol !== 'https:' || a.hostname !== location.hostname) continue;
          if (a.pathname.replace(/^\/+/, '').split('/')[0] !== ${jsLiteral(slug)}) continue;
          form = f; u = fu; p = fp;
        }
        if (!form) { window.FanotesHtml.fail(gen, 'tam-password-no-form'); return; }
        // Marks this document: a read that still sees the mark read the old page, not TAM's answer.
        document.documentElement.setAttribute(${jsLiteral(TAM_SUBMITTED_MARK)}, '1');
        u.value = ${jsLiteral(user)};
        p.value = ${jsLiteral(password)};
        HTMLFormElement.prototype.submit.call(form);
      } catch (e) { window.FanotesHtml.fail(gen, 'tam-password-script'); }
    })()
""".trimIndent()

/** Attribute the submit script puts on the login page it sends (see [SchulnetzBrowser.submitTamPassword]). */
internal const val TAM_SUBMITTED_MARK = "data-kanti-sent"

/**
 * Name of the sign-in page's message listener that receives what the user typed into the TAM password form. It is
 * registered with WebViewCompat.addWebMessageListener for the origin https://intranet.tam.ch only, so a frame of any
 * other origin never sees it, and the app takes messages of the main frame only.
 */
internal const val TAM_CAPTURE_BRIDGE = "KantiPlusTamLogin"

/**
 * Runs in the visible TAM sign-in page: when the password form is sent (a native submit, the page's own
 * `form.submit()` or `requestSubmit()`), hands the typed user name and password to [TAM_CAPTURE_BRIDGE].
 * Nothing is changed on the page and nothing else is read.
 */
internal const val TAM_CAPTURE_JS = """
(function(){
  if (window.__kantiTamCapture) return; window.__kantiTamCapture = true;
  function grab(form){
    try {
      if (!form || !form.querySelector || !window.$TAM_CAPTURE_BRIDGE) return;
      var u = form.querySelector('input[name="loginuser"]'), p = form.querySelector('input[name="loginpassword"]');
      if (!u || !p || String(p.type).toLowerCase() !== 'password' || String(u.type).toLowerCase() === 'hidden') return;
      if (u.value && p.value) window.$TAM_CAPTURE_BRIDGE.postMessage(JSON.stringify({u: String(u.value), p: String(p.value)}));
    } catch (e) {}
  }
  document.addEventListener('submit', function(e){ grab(e.target); }, true);
  var submit = HTMLFormElement.prototype.submit;
  HTMLFormElement.prototype.submit = function(){ grab(this); return submit.apply(this, arguments); };
  if (HTMLFormElement.prototype.requestSubmit) {
    var request = HTMLFormElement.prototype.requestSubmit;
    HTMLFormElement.prototype.requestSubmit = function(){ grab(this); return request.apply(this, arguments); };
  }
})()
"""

/** The TAM sign-in page's origin, the only one the capture listener is offered to. */
internal const val TAM_ORIGIN = "https://$TAM_HOST"

/** The user name and password of one capture message `{"u":…,"p":…}`, or null for anything else. */
internal fun tamCaptureMessage(data: String?): Pair<String, String>? {
    if (data.isNullOrEmpty() || data.length > 8_192) return null
    val obj = runCatching { ch.fasrv.fanotes.json.parseJson(data) }.getOrNull() as? ch.fasrv.fanotes.json.JsonValue.Obj ?: return null
    val user = (obj.fields["u"] as? ch.fasrv.fanotes.json.JsonValue.Str)?.value ?: return null
    val password = (obj.fields["p"] as? ch.fasrv.fanotes.json.JsonValue.Str)?.value ?: return null
    return user to password
}

/**
 * Whether the sign-in page may hand over a typed password: only while the page itself is on https [TAM_HOST] and
 * the values are usable.
 */
internal fun tamCaptureAccepted(pageUrl: String?, user: String, password: String, mainFrame: Boolean = true, origin: String? = TAM_ORIGIN): Boolean {
    if (!mainFrame || !origin.equals(TAM_ORIGIN, ignoreCase = true)) return false
    val uri = runCatching { java.net.URI(pageUrl.orEmpty()) }.getOrNull() ?: return false
    return uri.scheme.equals("https", ignoreCase = true) && uri.host.equals(TAM_HOST, ignoreCase = true) && tamCredentialUsable(user, password)
}
