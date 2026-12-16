package ch.fasrv.fanotes.companion

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The saved TAM password in the hidden browser and the visible sign-in page. Made-up values only. */
class TamPasswordLoginTest {
    private val tricky = "p\"a'ss\\w</script>\n ord ü😀"

    @Test fun aJavaScriptLiteralKeepsEveryCharacterAndCannotBreakOut() {
        val literal = jsLiteral(tricky)
        assertTrue(literal.startsWith("\"") && literal.endsWith("\""))
        val inner = literal.substring(1, literal.length - 1)
        // Only letters, digits, spaces and \u escapes: no quote, backslash sequence, tag or line break of its own.
        assertTrue(inner, Regex("""^([A-Za-z0-9 ]|\\u[0-9a-f]{4})*$""").matches(inner))
        // Decoding the escapes gives the value back.
        val decoded = Regex("""\\u([0-9a-f]{4})""").replace(inner) { it.groupValues[1].toInt(16).toChar().toString() }
        assertEquals(tricky, decoded)
    }

    @Test fun theSubmitScriptCarriesTheValuesOnlyAsEscapedLiterals() {
        val script = tamPasswordSubmitScript("nonce123", "tbz", "demo.student", tricky)
        assertFalse("the raw password never appears", script.contains(tricky))
        assertFalse(script.contains("</script>"))
        assertTrue(script.contains(jsLiteral(tricky)))
        assertTrue(script.contains(jsLiteral("demo.student")))
        // Only the school's own POST form on the TAM host, sent like the page's own Login button.
        assertTrue(script.contains(jsLiteral("intranet.tam.ch")))
        assertTrue(script.contains(jsLiteral("tbz")))
        assertTrue(script.contains("!== 'post'"))
        assertTrue(script.contains("HTMLFormElement.prototype.submit.call(form)"))
        // The page it sends is marked first, so a late read of that old page is never taken as TAM's answer.
        assertTrue(script.indexOf(jsLiteral(TAM_SUBMITTED_MARK)) in 0 until script.indexOf("HTMLFormElement.prototype.submit.call(form)"))
        // Failures report fixed words, never the values.
        assertFalse(script.contains("e.message"))
    }

    @Test fun theSignInPageTakesTypedValuesOnlyFromTheTamPage() {
        assertTrue(tamCaptureAccepted("https://intranet.tam.ch/tbz", "demo.student", "secret"))
        assertTrue(tamCaptureAccepted("https://INTRANET.tam.ch/tbz/", "demo.student", "secret"))
        assertFalse(tamCaptureAccepted("http://intranet.tam.ch/tbz", "demo.student", "secret"))
        assertFalse(tamCaptureAccepted("https://login.microsoftonline.com/x", "demo.student", "secret"))
        assertFalse(tamCaptureAccepted("https://intranet.tam.ch.evil.example/tbz", "demo.student", "secret"))
        assertFalse(tamCaptureAccepted(null, "demo.student", "secret"))
        assertFalse(tamCaptureAccepted("https://intranet.tam.ch/tbz", "", "secret"))
        assertFalse(tamCaptureAccepted("https://intranet.tam.ch/tbz", "demo.student", ""))
    }

    @Test fun onlyTheMainFrameOfTheTamOriginMayHandOverAPassword() {
        val page = "https://intranet.tam.ch/tbz"
        assertTrue(tamCaptureAccepted(page, "demo.student", "secret", mainFrame = true, origin = TAM_ORIGIN))
        assertFalse("a frame inside the page", tamCaptureAccepted(page, "demo.student", "secret", mainFrame = false, origin = TAM_ORIGIN))
        assertFalse("another origin", tamCaptureAccepted(page, "demo.student", "secret", mainFrame = true, origin = "https://widgets.example.ch"))
        assertFalse(tamCaptureAccepted(page, "demo.student", "secret", mainFrame = true, origin = null))
    }

    @Test fun aCaptureMessageIsReadStrictly() {
        assertEquals("demo.student" to "se\"cret", tamCaptureMessage("{\"u\":\"demo.student\",\"p\":\"se\\\"cret\"}"))
        assertEquals(null, tamCaptureMessage(null))
        assertEquals(null, tamCaptureMessage(""))
        assertEquals(null, tamCaptureMessage("not json"))
        assertEquals(null, tamCaptureMessage("{\"u\":\"demo\"}"))
        assertEquals(null, tamCaptureMessage("{\"u\":1,\"p\":\"x\"}"))
        assertEquals(null, tamCaptureMessage("{\"u\":\"a\",\"p\":\"" + "x".repeat(9_000) + "\"}"))
    }

    @Test fun theCaptureScriptOnlyReadsThePasswordForm() {
        assertTrue(TAM_CAPTURE_JS.contains("window.$TAM_CAPTURE_BRIDGE.postMessage(JSON.stringify("))
        assertTrue(TAM_CAPTURE_JS.contains("input[name=\"loginpassword\"]"))
        // It never sends, fetches or changes anything itself.
        for (word in listOf("fetch(", "XMLHttpRequest", ".value =", "location.href =", "localStorage")) assertFalse(word, TAM_CAPTURE_JS.contains(word))
    }

    @Test fun aCredentialNeverPrintsItsValues() {
        val text = TamCredential("demo.student", "secret-value", save = true).toString()
        assertFalse(text.contains("demo.student"))
        assertFalse(text.contains("secret-value"))
    }
}
