package com.nabocorp.companion

import android.util.Base64
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.IOException
import java.io.InputStream
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

/** WebView consumes this stream on a worker thread. Only the main transcript can resolve a media token. */
internal class VideoRequests(private val view: WebView) {
    private val pending = ConcurrentHashMap<String, CompletableFuture<JSONObject?>>()
    @Volatile private var closed = false

    fun receive(reply: JSONObject) {
        pending.remove(reply.optString("id"))?.complete(reply.optJSONObject("part"))
    }

    fun close() {
        closed = true
        pending.values.forEach { it.complete(null) }
        pending.clear()
    }

    private fun readPart(token: String, range: String): JSONObject {
        val id = UUID.randomUUID().toString()
        val future = CompletableFuture<JSONObject?>()
        pending[id] = future
        try {
            if (closed) throw IOException()
            view.post {
                if (pending.containsKey(id)) view.evaluateJavascript("""
                    window.companionTranscript.readVideo(${JSONObject.quote(token)}, ${JSONObject.quote(range)})
                      .then(part => companionNative.postMessage(JSON.stringify({channel:'video', id:'$id', part})))
                """, null)
            }
            return future.get(31, TimeUnit.SECONDS) ?: throw IOException()
        } catch (error: Exception) {
            throw IOException("Video unavailable", error)
        } finally { pending.remove(id) }
    }

    fun response(request: WebResourceRequest): WebResourceResponse {
        val token = request.url.lastPathSegment.orEmpty()
        val range = request.requestHeaders.entries.firstOrNull { it.key.equals("Range", true) }?.value
        val first = try { readPart(token, range.orEmpty()) } catch (_: IOException) {
            return WebResourceResponse("text/plain", null, 404, "Unavailable", emptyMap(), null)
        }
        val start = first.getInt("start")
        val end = first.getInt("end")
        val headers = mutableMapOf("Accept-Ranges" to "bytes", "Cache-Control" to "no-store",
            "Content-Length" to (end - start + 1).toString())
        if (range != null) headers["Content-Range"] = "bytes $start-$end/${first.getInt("size")}"
        val stream = object : InputStream() {
            private var offset = start
            private var initialSkip = start.toLong()
            private var chunk = ByteArrayInputStream(Base64.decode(first.getString("data"), Base64.DEFAULT))
            // WebView seeks the response stream to the requested byte even for a 206.
            // Our first block already starts there, so account for that seek exactly once.
            override fun skip(n: Long): Long {
                if (initialSkip == 0L) return super.skip(n)
                val skipped = n.coerceIn(0L, initialSkip)
                initialSkip -= skipped
                return skipped
            }
            override fun read(): Int {
                val one = ByteArray(1)
                return if (read(one, 0, 1) < 0) -1 else one[0].toInt() and 255
            }
            override fun read(bytes: ByteArray, off: Int, len: Int): Int {
                initialSkip = 0
                if (len == 0) return 0
                if (offset > end || closed) return -1
                if (chunk.available() == 0) {
                    val part = readPart(token, "bytes=$offset-$end")
                    chunk = ByteArrayInputStream(Base64.decode(part.getString("data"), Base64.DEFAULT))
                }
                return chunk.read(bytes, off, len).also { if (it > 0) offset += it }
            }
        }
        return WebResourceResponse(first.getString("mime"), null, if (range != null) 206 else 200,
            if (range != null) "Partial Content" else "OK", headers, stream)
    }
}
