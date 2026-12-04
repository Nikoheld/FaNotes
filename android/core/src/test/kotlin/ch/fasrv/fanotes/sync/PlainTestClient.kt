package ch.fasrv.fanotes.sync

import java.util.concurrent.TimeUnit
import okhttp3.OkHttpClient

/** Tests talk to a local fake server over http; the production client ([defaultSyncHttpClient]) refuses http. */
internal fun plainHttpTestClient(): OkHttpClient = OkHttpClient.Builder()
    .connectTimeout(20, TimeUnit.SECONDS)
    .readTimeout(60, TimeUnit.SECONDS)
    .writeTimeout(60, TimeUnit.SECONDS)
    .build()
