package dev.earlydreamer.hermesloopback

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import androidx.core.app.NotificationCompat

internal object LoginServiceControl {
  @Volatile var activeSessionId: Long = 0L
  @Volatile var onCancel: ((Long) -> Unit)? = null
}

/** Keeps the process unfrozen during the short Custom Tabs PKCE login wait. */
class HermesLoginForegroundService : Service() {
  private val handler = Handler(Looper.getMainLooper())
  private val timeoutStop = Runnable { stopAndClear() }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val action = intent?.action
    if (action == ACTION_CANCEL) {
      val sessionId = intent.getLongExtra(EXTRA_SESSION_ID, 0L)
      if (sessionId == 0L || sessionId == LoginServiceControl.activeSessionId) {
        LoginServiceControl.onCancel?.invoke(sessionId)
      }
      stopAndClear()
      return START_NOT_STICKY
    }
    if (action != ACTION_START) {
      stopSelf()
      return START_NOT_STICKY
    }
    val sessionId = intent.getLongExtra(EXTRA_SESSION_ID, 0L)
    try {
      // Android 12+ requires startForeground() within seconds of startForegroundService(), even if the login already ended.
      val manager = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
      if (Build.VERSION.SDK_INT >= 26) {
        val channel = NotificationChannel(CHANNEL, "Hermes 로그인", NotificationManager.IMPORTANCE_LOW).apply {
          setSound(null, null)
          enableVibration(false)
        }
        manager.createNotificationChannel(channel)
      }
      val launch = packageManager.getLaunchIntentForPackage(packageName)
      val open = launch?.let {
        PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
      }
      val cancelIntent = Intent(this, HermesLoginForegroundService::class.java).apply {
        this.action = ACTION_CANCEL
        putExtra(EXTRA_SESSION_ID, sessionId)
      }
      val cancel = PendingIntent.getService(this, 1, cancelIntent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
      val builder = NotificationCompat.Builder(this, CHANNEL)
        .setSmallIcon(android.R.drawable.stat_notify_sync)
        .setContentTitle("Hermes 로그인 진행 중")
        .setContentText("브라우저 로그인을 마칠 때까지 연결을 유지해요.")
        .setOngoing(true)
        .setOnlyAlertOnce(true)
        .setSilent(true)
        .addAction(0, "취소", cancel)
      if (open != null) builder.setContentIntent(open)
      if (Build.VERSION.SDK_INT >= 34) {
        startForeground(NOTIFICATION_ID, builder.build(), ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
      } else {
        startForeground(NOTIFICATION_ID, builder.build())
      }
    } catch (_: Exception) {
      stopSelf()
      return START_NOT_STICKY
    }
    if (LoginServiceControl.activeSessionId == 0L) {
      stopAndClear()
      return START_NOT_STICKY
    }
    handler.removeCallbacks(timeoutStop)
    handler.postDelayed(timeoutStop, SAFETY_TIMEOUT_MS)
    return START_NOT_STICKY
  }

  private fun stopAndClear() {
    handler.removeCallbacks(timeoutStop)
    stopForeground(STOP_FOREGROUND_REMOVE)
    stopSelf()
  }

  override fun onDestroy() {
    handler.removeCallbacksAndMessages(null)
    super.onDestroy()
  }

  companion object {
    const val ACTION_START = "dev.earlydreamer.hermesloopback.LOGIN_START"
    const val ACTION_CANCEL = "dev.earlydreamer.hermesloopback.LOGIN_CANCEL"
    const val EXTRA_SESSION_ID = "sessionId"
    private const val CHANNEL = "hermes_login_loopback"
    // Separate from HermesForegroundService notification ID 17101.
    private const val NOTIFICATION_ID = 17102
    private const val SAFETY_TIMEOUT_MS = 305_000L
  }
}
