package dev.earlydreamer.hermesloopback

import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import androidx.core.content.ContextCompat
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

/** One short-lived RFC 8252 listener. No token/password storage, logging or external binding. */
class HermesLoopbackModule : Module() {
  private val lock = Any()
  private val nextSessionId = AtomicLong(0L)
  private val activeConnections = AtomicInteger(0)
  private val mainHandler = Handler(Looper.getMainLooper())
  private var server: ServerSocket? = null
  private var waiter: Promise? = null
  private var result: Map<String, String>? = null
  private var failure: String? = null
  private var activeSessionId: Long = 0L

  override fun definition() = ModuleDefinition {
    Name("HermesLoopback")
    AsyncFunction("start") { expectedState: String ->
      require(expectedState.length >= 32) { "Invalid login state" }
      val (redirectUrl, sessionId) = synchronized(lock) {
        check(server == null) { "Login already in progress" }
        result = null
        failure = null
        val listener = ServerSocket(0, BACKLOG, InetAddress.getByName("127.0.0.1"))
        // One absolute deadline on the monotonic clock: unrelated local connections and wall-clock changes must not move it.
        val deadlineAt = SystemClock.elapsedRealtime() + LOGIN_DEADLINE_MS
        val id = nextSessionId.incrementAndGet()
        activeSessionId = id
        LoginServiceControl.activeSessionId = id
        LoginServiceControl.onCancel = { cancelSessionId ->
          if (cancelSessionId == 0L || cancelSessionId == id) stop("Login cancelled")
        }
        server = listener
        Thread({ receive(listener, expectedState, deadlineAt, id) }, "hermes-pkce-loopback").start()
        Pair("http://127.0.0.1:${listener.localPort}/callback", id)
      }
      startLoginService(sessionId)
      redirectUrl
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

  private fun receive(listener: ServerSocket, expectedState: String, deadlineAt: Long, sessionId: Long) {
    try {
      while (!listener.isClosed) {
        val remaining = deadlineAt - SystemClock.elapsedRealtime()
        if (remaining <= 0) throw java.net.SocketTimeoutException("login deadline")
        listener.soTimeout = remaining.toInt()
        val socket = listener.accept()
        if (activeConnections.get() >= MAX_CONNECTIONS) {
          try { socket.close() } catch (_: Exception) { /* Ignore close errors for rejected sockets. */ }
          continue
        }
        activeConnections.incrementAndGet()
        Thread({
          try {
            handleConnection(socket, listener, expectedState, deadlineAt, sessionId)
          } finally {
            activeConnections.decrementAndGet()
          }
        }, "hermes-pkce-conn").start()
      }
    } catch (_: Exception) {
      val shouldStop = synchronized(lock) { server === listener }
      if (shouldStop) stop("Login callback timed out or listener failed")
    }
  }

  private fun handleConnection(
    socket: Socket,
    listener: ServerSocket,
    expectedState: String,
    deadlineAt: Long,
    sessionId: Long,
  ) {
    var claimedWaiter: Promise? = null
    var claimedError: String? = null
    var claimedResult: Map<String, String>? = null
    var claimed = false
    try {
      socket.use { conn ->
        conn.soTimeout = SOCKET_TIMEOUT_MS
        val reader = conn.getInputStream().bufferedReader(Charsets.US_ASCII)
        val request = StringBuilder()
        while (request.length < MAX_REQUEST_LINE_BYTES) {
          // The absolute deadline also bounds reading: a slow sender cannot hold the login open.
          val left = deadlineAt - SystemClock.elapsedRealtime()
          if (left <= 0) throw java.net.SocketTimeoutException("login deadline")
          conn.soTimeout = minOf(SOCKET_TIMEOUT_MS.toLong(), left).toInt()
          val c = reader.read()
          if (c < 0 || c == 10) break
          request.append(c.toChar())
        }
        val parts = request.toString().trim().split(' ')
        val uri = if (parts.size == 3 && parts[0] == "GET") Uri.parse(parts[1]) else null
        val states = if (uri?.path == "/callback") uri.getQueryParameters("state") else null
        val valid = states?.size == 1 && states[0] == expectedState
        val codes = if (valid) uri?.getQueryParameters("code") else null
        val errors = if (valid) uri?.getQueryParameters("error") else null
        val code = if (codes?.size == 1) codes[0] else null
        val error = if (errors?.size == 1) errors[0] else null
        val candidateAccepted = !code.isNullOrEmpty() || !error.isNullOrEmpty()
        // Re-check before accepting a callback that finished reading after the deadline.
        if (candidateAccepted && SystemClock.elapsedRealtime() >= deadlineAt) {
          throw java.net.SocketTimeoutException("login deadline")
        }
        if (candidateAccepted) {
          synchronized(lock) {
            if (server === listener) {
              claimed = true
              server = null
              if (!error.isNullOrEmpty()) {
                failure = "Gateway rejected login"
                claimedError = failure
              } else {
                result = mapOf("code" to code!!, "state" to expectedState)
                claimedResult = result
              }
              claimedWaiter = waiter
              waiter = null
            }
          }
        }
        // Return to the app on its own; the link stays for browsers that block the scheme redirect.
        val html = if (claimed) {
          "<!doctype html><meta charset=utf-8><meta http-equiv=\"refresh\" content=\"0;url=kawaiihermes://login-complete\"><title>Hermes</title><p>로그인이 완료됐어요. 앱으로 돌아가는 중이에요.</p><a href=\"kawaiihermes://login-complete\">앱으로 돌아가기</a><script>location.replace('kawaiihermes://login-complete')</script>"
        } else {
          "<!doctype html><title>Hermes</title><p>로그인 응답을 기다리는 중이에요.</p>"
        }
        val body = html.toByteArray(Charsets.UTF_8)
        conn.getOutputStream().apply {
          write("HTTP/1.1 ${if (claimed) "200 OK" else "400 Bad Request"}\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nContent-Length: ${body.size}\r\nConnection: close\r\n\r\n".toByteArray(Charsets.US_ASCII))
          write(body)
          flush()
        }
      }
    } catch (_: Exception) {
      // Non-callback sockets (e.g. browser preconnect) must not terminate an active listener.
    } finally {
      if (claimed) {
        try { listener.close() } catch (_: Exception) { /* Ignore close errors after callback capture. */ }
        if (claimedError != null) {
          claimedWaiter?.reject("LOGIN_REJECTED", claimedError, null)
        } else if (claimedResult != null) {
          claimedWaiter?.resolve(claimedResult)
        }
        // Keep the foreground service briefly so token exchange finishes before cancel() runs.
        mainHandler.postDelayed({ stopLoginService(sessionId) }, POST_ACCEPT_GRACE_MS)
      }
    }
  }

  private fun startLoginService(sessionId: Long) {
    val context = appContext.reactContext?.applicationContext ?: return
    try {
      val intent = Intent(context, HermesLoginForegroundService::class.java).apply {
        action = HermesLoginForegroundService.ACTION_START
        putExtra(HermesLoginForegroundService.EXTRA_SESSION_ID, sessionId)
      }
      ContextCompat.startForegroundService(context, intent)
    } catch (_: Exception) {
      // Fall back to the loopback listener without blocking login if the OS rejects FGS startup.
    }
  }

  private fun stopLoginService(expectedSessionId: Long? = null) {
    val shouldStop = if (expectedSessionId == null) {
      true
    } else {
      synchronized(lock) {
        if (activeSessionId != expectedSessionId) return
        activeSessionId = 0L
        LoginServiceControl.activeSessionId = 0L
        LoginServiceControl.onCancel = null
        true
      }
    }
    if (!shouldStop) return
    val context = appContext.reactContext?.applicationContext ?: return
    try {
      context.stopService(Intent(context, HermesLoginForegroundService::class.java))
    } catch (_: Exception) {
      // Ignore service teardown failures after login cleanup.
    }
  }

  private fun stop(reason: String) {
    val (pendingWaiter, shouldStopService) = synchronized(lock) {
      try { server?.close() } catch (_: Exception) { /* Ignore listener close errors during teardown. */ }
      server = null
      result = null
      failure = reason
      val w = waiter
      waiter = null
      val active = activeSessionId != 0L
      if (active) {
        activeSessionId = 0L
        LoginServiceControl.activeSessionId = 0L
        LoginServiceControl.onCancel = null
      }
      Pair(w, active)
    }
    pendingWaiter?.reject("LOGIN_CANCELLED", reason, null)
    if (shouldStopService) stopLoginService()
  }

  companion object {
    private const val BACKLOG = 16
    private const val MAX_CONNECTIONS = 8
    private const val MAX_REQUEST_LINE_BYTES = 8192
    private const val SOCKET_TIMEOUT_MS = 5_000
    private const val LOGIN_DEADLINE_MS = 300_000L
    private const val POST_ACCEPT_GRACE_MS = 15_000L
  }
}
