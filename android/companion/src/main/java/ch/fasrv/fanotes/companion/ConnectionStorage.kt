package ch.fasrv.fanotes.companion

import android.content.Context
import android.content.SharedPreferences
import android.os.Handler
import android.os.Looper
import android.webkit.CookieManager
import android.webkit.WebView
import androidx.webkit.ProfileStore
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import ch.fasrv.fanotes.schulnetz.slotFileName
import ch.fasrv.fanotes.schulnetz.slotKey
import ch.fasrv.fanotes.schulnetz.slotWebProfile
import java.io.File
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutionException
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit

/*
 * Storage of one school connection. Slot "" is the app's original storage (keys, files, cookie jar),
 * so the first connection of an existing install reads exactly what it always did. Every other slot
 * namespaces its preference keys, keeps its files in files/connections/<slot>/ and its cookies in a
 * WebView profile of its own.
 */

/** A view of the app preferences in which every key belongs to one connection's slot. */
class SlotPrefs(private val base: SharedPreferences, val slot: String) {
    private fun k(key: String) = slotKey(slot, key)
    fun getString(key: String, fallback: String?): String? = base.getString(k(key), fallback)
    fun getBoolean(key: String, fallback: Boolean): Boolean = base.getBoolean(k(key), fallback)
    fun getLong(key: String, fallback: Long): Long = base.getLong(k(key), fallback)
    fun getInt(key: String, fallback: Int): Int = base.getInt(k(key), fallback)
    fun getStringSet(key: String, fallback: Set<String>?): Set<String>? = base.getStringSet(k(key), fallback)
    fun contains(key: String): Boolean = base.contains(k(key))
    fun edit(): Editor = Editor(base.edit())

    /** Every key of this slot, for removing a connection. The original slot never lists others' keys. */
    fun keys(): Set<String> = base.all.keys.filter { key ->
        if (slot.isEmpty()) false else key.endsWith("@$slot")
    }.toSet()

    inner class Editor(private val editor: SharedPreferences.Editor) {
        fun putString(key: String, value: String?) = apply { editor.putString(k(key), value) }
        fun putBoolean(key: String, value: Boolean) = apply { editor.putBoolean(k(key), value) }
        fun putLong(key: String, value: Long) = apply { editor.putLong(k(key), value) }
        fun putInt(key: String, value: Int) = apply { editor.putInt(k(key), value) }
        fun putStringSet(key: String, value: Set<String>?) = apply { editor.putStringSet(k(key), value) }
        fun remove(key: String) = apply { editor.remove(k(key)) }
        fun apply() = editor.apply()
        fun commit(): Boolean = editor.commit()
    }
}

/**
 * The Agenda types a read of this connection switched on in schulNetz and has not seen off again. Written to disk
 * before the toggle is sent (commit, not apply), so a read that Android kills half way is finished by the next one.
 */
class AgendaPendingStore(private val prefs: SlotPrefs, private val now: () -> Long = System::currentTimeMillis) {
    private fun stored() = prefs.getString(CompanionGraph.AGENDA_PENDING_PREF, "").orEmpty()

    fun codes(): Set<String> = ch.fasrv.fanotes.schulnetz.agendaPendingKept(stored(), now()).keys

    /** Replaces the list by [codes]; true once it is on disk. A refused write also leaves the list in memory as it was. */
    fun store(codes: Set<String>): Boolean {
        val before = stored()
        if (put(ch.fasrv.fanotes.schulnetz.agendaPendingText(before, codes, now())).commit()) return true
        put(before).apply()
        return false
    }

    private fun put(text: String) = prefs.edit().run {
        if (text.isEmpty()) remove(CompanionGraph.AGENDA_PENDING_PREF) else putString(CompanionGraph.AGENDA_PENDING_PREF, text)
    }
}

/** A file of a connection's slot; the folders are created on demand. */
fun slotFile(context: Context, slot: String, name: String): File =
    File(context.filesDir, slotFileName(slot, name)).also { it.parentFile?.mkdirs() }

/** The slot's own folder (none for the original slot, whose files live at the top level). */
fun slotDir(context: Context, slot: String): File? = if (slot.isEmpty()) null else File(context.filesDir, "connections/$slot")

/**
 * Cookie jars. Each further connection signs in inside its own WebView profile, so two Microsoft or
 * school accounts never share or overwrite a session. Needs the WebView multi-profile feature.
 */
object SchoolCookies {
    fun profilesSupported(): Boolean = runCatching { WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE) }.getOrDefault(false)

    /** True when a connection in [slot] can have a session of its own on this device. */
    fun isolated(slot: String): Boolean = slotWebProfile(slot) == null || profilesSupported()

    /** The profiles' cookie jars, once looked up. A jar itself may be used from any thread. */
    private val managers = ConcurrentHashMap<String, CookieManager>()

    /**
     * The cookie jar of [slot], from any thread. WebView's profile store may only be asked on the main thread (it
     * throws an IllegalStateException elsewhere), so a background read has the lookup done there.
     */
    fun manager(slot: String): CookieManager {
        val profile = slotWebProfile(slot) ?: return CookieManager.getInstance()
        managers[profile]?.let { return it }
        check(profilesSupported()) { "WebView profiles are not supported" }
        val found = onMainThread { ProfileStore.getInstance().getOrCreateProfile(profile).cookieManager }
        return managers.putIfAbsent(profile, found) ?: found
    }

    /** Puts a WebView into the slot's profile. Must run before the WebView loads anything. */
    fun bind(webView: WebView, slot: String) {
        val profile = slotWebProfile(slot) ?: return
        check(profilesSupported()) { "WebView profiles are not supported" }
        ProfileStore.getInstance().getOrCreateProfile(profile)
        WebViewCompat.setProfile(webView, profile)
    }

    /** Drops a removed connection's cookies, storage and cache. The original jar is only cleared. */
    fun forget(slot: String) {
        val profile = slotWebProfile(slot)
        if (profile == null) {
            CookieManager.getInstance().removeAllCookies(null)
            CookieManager.getInstance().flush()
            return
        }
        managers.remove(profile)
        if (!profilesSupported()) return
        runCatching {
            onMainThread {
                val store = ProfileStore.getInstance()
            store.getProfile(profile)?.cookieManager?.let { it.removeAllCookies(null); it.flush() }
                store.deleteProfile(profile)
            }
        }
    }
}

/**
 * Runs [block] on the main thread and returns its result; right away when already there. Waits at most
 * [timeoutMs], so a busy main thread fails a background read instead of hanging it.
 */
internal fun <T> onMainThread(timeoutMs: Long = 10_000L, block: () -> T): T {
    val main = Looper.getMainLooper()
    if (Looper.myLooper() == main) return block()
    val task = FutureTask(block)
    check(Handler(main).post(task)) { "main thread gone" }
    return try {
        task.get(timeoutMs, TimeUnit.MILLISECONDS)
    } catch (failed: ExecutionException) {
        throw failed.cause ?: failed
    }
}
