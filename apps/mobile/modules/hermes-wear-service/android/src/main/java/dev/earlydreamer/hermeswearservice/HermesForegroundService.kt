package dev.earlydreamer.hermeswearservice

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import com.facebook.react.jstasks.HeadlessJsTaskEventListener
import java.lang.ref.WeakReference

internal object WearServiceState {
  @Volatile var running = false
  @Volatile var headless = false
  @Volatile var alive = false
  @Volatile var error = ""
  var context: WeakReference<ReactContext>? = null
  var listener: (() -> Unit)? = null
  fun publish() { try { listener?.invoke() } catch (_: Exception) { /* 종료 중인 React bridge일 수 있다. */ } }
  fun stopped() { running = false; headless = false; publish() }
}

/** A4: 사용자가 화면에서 켠 동안만 서비스와 같은 JS runtime을 유지한다. */
class HermesForegroundService : Service(), HeadlessJsTaskEventListener {
  private var taskId: Int? = null

  override fun onCreate() { super.onCreate(); WearServiceState.alive = true }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == ACTION_STOP) {
      WatchTransport.disconnect(this, true)
      WearServiceState.error = "user-stopped"
      WearServiceState.stopped()
      stopForeground(STOP_FOREGROUND_REMOVE)
      stopSelf()
      return START_NOT_STICKY
    }
    if (intent?.action != ACTION_START) { stopSelf(); return START_NOT_STICKY }
    if (taskId != null) return START_NOT_STICKY
    try {
      val manager = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
      if (Build.VERSION.SDK_INT >= 26) manager.createNotificationChannel(NotificationChannel(CHANNEL, "Hermes 상시 연결", NotificationManager.IMPORTANCE_LOW))
      val launch = packageManager.getLaunchIntentForPackage(packageName)
      val open = launch?.let { PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE) }
      val stop = PendingIntent.getService(this, 1, Intent(this, HermesForegroundService::class.java).setAction(ACTION_STOP),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
      val builder = NotificationCompat.Builder(this, CHANNEL)
        .setSmallIcon(android.R.drawable.stat_notify_sync)
        .setContentTitle("Hermes 상시 연결")
        .setContentText("알림을 기다리는 중이에요.")
        .setOngoing(true)
        .setOnlyAlertOnce(true)
        .addAction(0, "중지", stop)
      if (open != null) builder.setContentIntent(open)
      if (Build.VERSION.SDK_INT >= 34) startForeground(NOTIFICATION_ID, builder.build(), ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
      else startForeground(NOTIFICATION_ID, builder.build())
      WearServiceState.error = ""
      WearServiceState.running = true
      WearServiceState.publish()
      // 시작은 보이는 Activity에서만 허용하므로 기존 ReactContext를 재사용한다.
      // HeadlessJsTaskService의 무기한 PARTIAL_WAKE_LOCK은 얻지 않는다.
      val context = WearServiceState.context?.get() ?: throw IllegalStateException("React context unavailable")
      check(context.hasActiveReactInstance()) { "React runtime unavailable" }
      val tasks = HeadlessJsTaskContext.getInstance(context)
      tasks.addTaskEventListener(this)
      taskId = tasks.startTask(HeadlessJsTaskConfig("HermesAlwaysOn", Arguments.createMap(), 0, true))
    } catch (_: Exception) {
      WearServiceState.error = "start-failed"
      WearServiceState.stopped()
      stopSelf()
    }
    // React Native 기본값 START_REDELIVER_INTENT는 사용자의 명시적 시작 없이 되살릴 수 있다.
    return START_NOT_STICKY
  }

  override fun onHeadlessJsTaskStart(taskId: Int) = Unit

  override fun onHeadlessJsTaskFinish(taskId: Int) {
    if (this.taskId == taskId) { this.taskId = null; stopSelf() }
  }

  override fun onDestroy() {
    WatchTransport.disconnect(this, false)
    WearServiceState.stopped()
    val id = taskId
    taskId = null
    WearServiceState.context?.get()?.let { context ->
      val tasks = HeadlessJsTaskContext.getInstance(context)
      tasks.removeTaskEventListener(this)
      if (id != null && tasks.isTaskRunning(id)) tasks.finishTask(id)
    }
    WearServiceState.context = null
    WearServiceState.alive = false
    WearServiceState.publish()
    super.onDestroy()
  }

  companion object {
    const val ACTION_START = "dev.earlydreamer.hermeswearservice.START"
    const val ACTION_STOP = "dev.earlydreamer.hermeswearservice.STOP"
    private const val CHANNEL = "hermes_always_on"
    private const val NOTIFICATION_ID = 17101
  }
}
