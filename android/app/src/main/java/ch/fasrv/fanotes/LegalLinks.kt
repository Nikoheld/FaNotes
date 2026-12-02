package ch.fasrv.fanotes

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import ch.fasrv.fanotes.desk.LEGAL_DELETE_ACCOUNT_LABEL
import ch.fasrv.fanotes.desk.LEGAL_DELETE_ACCOUNT_URL
import ch.fasrv.fanotes.desk.LEGAL_PRIVACY_LABEL
import ch.fasrv.fanotes.desk.LEGAL_PRIVACY_URL

/** Opens a page of the FaNotes site in the browser. A device without a browser just shows nothing. */
internal fun openLegalPage(context: Context, url: String) {
    runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
}

/** Privacy policy and account deletion, in both flavors (Play: in-app privacy link and deletion web link). */
@Composable
internal fun LegalLinks(modifier: Modifier = Modifier) {
    val context = LocalContext.current
    Row(modifier, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        TextButton(onClick = { openLegalPage(context, LEGAL_PRIVACY_URL) }) { Text(ui(LEGAL_PRIVACY_LABEL)) }
        TextButton(onClick = { openLegalPage(context, LEGAL_DELETE_ACCOUNT_URL) }) { Text(ui(LEGAL_DELETE_ACCOUNT_LABEL)) }
    }
}
