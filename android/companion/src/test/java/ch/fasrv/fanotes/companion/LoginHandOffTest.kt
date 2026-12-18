package ch.fasrv.fanotes.companion

import android.app.Application
import android.content.ComponentName
import android.content.Intent
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/** An app hand-off from a sign-in page can only open a browsable app link: no component, selector or permission grant. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class LoginHandOffTest {
    @Test fun aSignInPageCannotGrantUriPermissionsOrPickAComponent() {
        val grants = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
            Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION or Intent.FLAG_GRANT_PREFIX_URI_PERMISSION
        val launch = Intent.FLAG_ACTIVITY_NEW_TASK
        val uri = "intent://example.invalid/path#Intent;scheme=https;package=com.example.authenticator;" +
            "component=ch.fasrv.fanotes.companion/.MainActivity;launchFlags=0x${Integer.toHexString(grants or launch)};S.browser_fallback_url=https%3A%2F%2Fexample.invalid;end"
        val intent = safeLoginHandOff(Intent.parseUri(uri, Intent.URI_INTENT_SCHEME))
        assertNull(intent.component)
        assertEquals(0, intent.flags and grants)
        assertEquals(launch, intent.flags and launch)
        assertTrue(intent.hasCategory(Intent.CATEGORY_BROWSABLE))
        // The named app and the page's fallback stay.
        assertEquals("com.example.authenticator", intent.`package`)
        assertEquals("https://example.invalid", intent.getStringExtra("browser_fallback_url"))
    }

    @Test fun aSelectorIsDropped() {
        val intent = Intent(Intent.ACTION_VIEW).apply { selector = Intent(Intent.ACTION_MAIN).setComponent(ComponentName("ch.fasrv.fanotes.companion", "x.Main")) }
        assertNull(safeLoginHandOff(intent).selector)
    }
}
