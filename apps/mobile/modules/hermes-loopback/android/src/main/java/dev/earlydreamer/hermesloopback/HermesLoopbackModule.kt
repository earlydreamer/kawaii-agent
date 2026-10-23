package dev.earlydreamer.hermesloopback

import android.net.Uri
import android.os.SystemClock
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.net.InetAddress
import java.net.ServerSocket

/** One short-lived RFC 8252 listener. No token/password storage, logging or external binding. */
class HermesLoopbackModule : Module() {
  private val lock = Any()
  private var server: ServerSocket? = null
  private var waiter: Promise? = null
  private var result: Map<String, String>? = null
  private var failure: String? = null

  override fun definition() = ModuleDefinition {
    Name("HermesLoopback")
    AsyncFunction("start") { expectedState: String ->
      require(expectedState.length >= 32) { "Invalid login state" }
      synchronized(lock) {
        check(server == null) { "Login already in progress" }
        result = null
        failure = null
        val listener = ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))
        // One absolute deadline on the monotonic clock: unrelated local connections and wall-clock changes must not move it.
        val deadlineAt = SystemClock.elapsedRealtime() + 300_000
        server = listener
        Thread({ receive(listener, expectedState, deadlineAt) }, "hermes-pkce-loopback").start()
        "http://127.0.0.1:${listener.localPort}/callback"
      }
    }
    AsyncFunction("waitForCallback") { promise: Promise ->
      synchronized(lock) {
        when {
          result != null -> promise.resolve(result)
          failure != null -> promise.reject("LOGIN_CALLBACK", failure, null)
          server == null -> promise.reject("LOGIN_NOT_STARTED", "Start login first", null)
          waiter != null -> promise.reject("LOGIN_BUSY", "Already awaiting callback", null)
          else -> waiter = promise
        }
      }
    }
    AsyncFunction("cancel") { stop("Login cancelled") }
    OnDestroy { stop("Module closed") }
  }

  private fun receive(listener: ServerSocket, expectedState: String, deadlineAt: Long) {
    try {
      while (!listener.isClosed) {
        val remaining = deadlineAt - SystemClock.elapsedRealtime()
        if (remaining <= 0) throw java.net.SocketTimeoutException("login deadline")
        listener.soTimeout = remaining.toInt()
        listener.accept().use { socket ->
          socket.soTimeout = 5_000
          val reader = socket.getInputStream().bufferedReader(Charsets.US_ASCII)
          val request = StringBuilder()
          while (request.length < 8192) {
            // The absolute deadline also bounds reading: a slow sender cannot hold the login open.
            val left = deadlineAt - SystemClock.elapsedRealtime()
            if (left <= 0) throw java.net.SocketTimeoutException("login deadline")
            socket.soTimeout = minOf(5_000L, left).toInt()
            val c = reader.read()
            if (c < 0 || c == 10) break
            request.append(c.toChar())
          }
          val parts = request.toString().trim().split(' ')
          val uri = if (parts.size == 3 && parts[0] == "GET") Uri.parse(parts[1]) else null
          val valid = uri?.path == "/callback" && uri.getQueryParameter("state") == expectedState
          val code = if (valid) uri?.getQueryParameter("code") else null
          val error = if (valid) uri?.getQueryParameter("error") else null
          val accepted = !code.isNullOrEmpty() || !error.isNullOrEmpty()
          // Re-check before accepting a callback that finished reading after the deadline.
          if (accepted && SystemClock.elapsedRealtime() >= deadlineAt) throw java.net.SocketTimeoutException("login deadline")
          // Return to the app on its own; the link stays for browsers that block the scheme redirect.
          val html = if (accepted) {
            "<!doctype html><meta charset=utf-8><meta http-equiv=\"refresh\" content=\"0;url=kawaiihermesprobe://login-complete\"><title>Hermes</title><p>로그인이 완료됐어. 앱으로 돌아가는 중이야.</p><a href=\"kawaiihermesprobe://login-complete\">앱으로 돌아가기</a><script>location.replace('kawaiihermesprobe://login-complete')</script>"
          } else "<!doctype html><title>Hermes</title><p>로그인 응답을 기다리는 중이야.</p>"
          val body = html.toByteArray(Charsets.UTF_8)
          socket.getOutputStream().apply {
            write("HTTP/1.1 ${if (accepted) "200 OK" else "400 Bad Request"}\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nContent-Length: ${body.size}\r\nConnection: close\r\n\r\n".toByteArray(Charsets.US_ASCII))
            write(body)
            flush()
          }
          if (accepted) {
            synchronized(lock) {
              if (server !== listener) return
              if (!error.isNullOrEmpty()) {
                failure = "Gateway rejected login"
                waiter?.reject("LOGIN_REJECTED", failure, null)
              } else {
                result = mapOf("code" to code!!, "state" to expectedState)
                waiter?.resolve(result)
              }
              waiter = null
              server = null
              listener.close()
            }
            return
          }
        }
      }
    } catch (_: Exception) {
      synchronized(lock) {
        if (server === listener) stop("Login callback timed out or listener failed")
      }
    }
  }

  private fun stop(reason: String) = synchronized(lock) {
    server?.close()
    server = null
    result = null
    failure = reason
    waiter?.reject("LOGIN_CANCELLED", reason, null)
    waiter = null
  }
}
