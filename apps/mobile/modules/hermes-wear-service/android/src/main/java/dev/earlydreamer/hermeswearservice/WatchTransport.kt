package dev.earlydreamer.hermeswearservice

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.os.Build
import androidx.core.app.NotificationCompat
import com.google.android.gms.wearable.DataEvent
import com.google.android.gms.wearable.DataEventBuffer
import com.google.android.gms.wearable.PutDataRequest
import com.google.android.gms.wearable.Wearable
import com.google.android.gms.wearable.WearableListenerService
import org.json.JSONObject
import org.json.JSONArray
import java.security.MessageDigest
import java.util.ArrayDeque
import java.util.UUID

/** 재동기화된 명령은 발신 노드와 seq로 구분한다. 대화를 바꾸는 명령은 활성 epoch 안에서만 기록한다. */
internal object WatchTransport {
  const val RECOVERY_SCOPE = "dev.earlydreamer.hermeswearservice.RECOVERY_SCOPE"
  const val RECOVERY_NONCE = "dev.earlydreamer.hermeswearservice.RECOVERY_NONCE"
  private const val PREFS = "hermes_watch_transport"
  private const val STATE = "/hermes/state"
  private const val CONFIG = "/hermes/stt-config"
  private const val COMMAND = "/hermes/command"
  private val queue = ArrayDeque<Publication>()
  private var publishing = false
  private var active = false
  private var epoch = ""
  private var lastReply = ""
  private val effectSeq = HashSet<String>()
  @Volatile var listener: ((String, String) -> Unit)? = null
  @Volatile var publicationListener: ((String, String, String, Boolean) -> Unit)? = null
  private data class Publication(val path: String, val body: String, val epoch: String, val id: String)

  @Synchronized fun activate(context: Context, scope: String, next: String) {
    require(scope.matches(Regex("[a-f0-9]{64}")) && next.isNotEmpty())
    context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean("enabled", true).putString("scope", scope).remove("recovery-nonce").commit()
    (context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).cancel(17102)
    if (epoch != next) { queue.clear(); effectSeq.clear(); lastReply = "" }
    epoch = next
    active = true
    clearConfig(context)
  }

  @Synchronized fun disconnect(context: Context, explicit: Boolean) {
    val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    if (explicit) prefs.edit().putBoolean("enabled", false).remove("recovery-nonce").commit()
    active = false
    queue.clear()
    effectSeq.clear()
    lastReply = ""
    epoch = UUID.randomUUID().toString()
    disconnected(context, null)
    clearConfig(context)
  }

  @Synchronized fun publish(context: Context, path: String, text: String, id: String) {
    if (!active || !WearServiceState.running || !WearServiceState.headless || (path != STATE && path != CONFIG)) return
    val body = runCatching { JSONObject(text) }.getOrNull() ?: return
    if (body.optInt("contractVersion") != 1 || body.optString("bridgeEpoch") != epoch) return
    enqueue(context, path, body, epoch, id)
  }

  @Synchronized private fun enqueue(context: Context, path: String, body: JSONObject, expected: String, id: String = "") {
    val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    val key = if (path == STATE) "state-time" else "config-time"
    val timestamp = maxOf(System.currentTimeMillis(), prefs.getLong(key, 0L) + 1L)
    prefs.edit().putLong(key, timestamp).commit()
    body.put("updatedAt", timestamp)
    // 요청 응답 정보는 이후 상태에도 유지하므로 아직 전송하지 않은 같은 경로는 최신 값만 남긴다.
    queue.removeAll { it.path == path }
    if (queue.size >= 32) queue.removeFirst()
    queue.addLast(Publication(path, body.toString(), expected, id))
    drain(context.applicationContext)
  }

  @Synchronized private fun drain(context: Context) {
    if (publishing) return
    while (queue.isNotEmpty()) {
      val next = queue.removeFirst()
      if (next.epoch != epoch) continue
      publishing = true
      try {
        Wearable.getDataClient(context).putDataItem(PutDataRequest.create(next.path).setData(next.body.toByteArray(Charsets.UTF_8)).setUrgent())
          .addOnCompleteListener { result -> synchronized(this) {
            if (next.id.isNotEmpty()) runCatching { publicationListener?.invoke(next.path, next.epoch, next.id, result.isSuccessful) }
            publishing = false; drain(context)
          } }
      } catch (_: Exception) {
        if (next.id.isNotEmpty()) runCatching { publicationListener?.invoke(next.path, next.epoch, next.id, false) }
        publishing = false
        queue.clear()
      }
      return
    }
  }

  @Synchronized fun receive(context: Context, origin: String, bytes: ByteArray) {
    if (origin.isEmpty() || bytes.size > 131072) return
    val text = bytes.toString(Charsets.UTF_8)
    val command = runCatching { JSONObject(text) }.getOrNull() ?: return
    val seq = command.optString("seq")
    val type = command.optString("type")
    if (command.optInt("contractVersion") != 1 || seq.isEmpty() || seq.length > 512 || type !in setOf("send", "approve", "interrupt", "reconnect", "requestState")) return
    val digest = MessageDigest.getInstance("SHA-256").digest("$origin\u0000$seq".toByteArray(Charsets.UTF_8))
      .joinToString("") { "%02x".format(it) }
    val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    val effect = type == "send" || type == "approve" || type == "interrupt"
    if (effect) {
      // 이전 세대의 데이터는 재시작 후 처음 배달됐더라도 부작용을 낼 수 없다.
      if (active && command.optString("bridgeEpoch") != epoch) return
      if (active && (effectSeq.contains(digest) || effectSeq.size >= 8192)) return
      if (active) effectSeq.add(digest)
    } else {
      val history = runCatching { JSONArray(prefs.getString("recent-requests", "[]")) }.getOrDefault(JSONArray())
      val recent = (0 until history.length()).mapNotNull { history.optString(it).takeIf(String::isNotEmpty) }.toMutableList()
      if (recent.contains(digest)) return
      recent.add(digest)
      while (recent.size > 512) recent.removeAt(0)
      if (!prefs.edit().putString("recent-requests", JSONArray(recent).toString()).commit()) return
    }
    val callback = listener
    if (active && WearServiceState.running && WearServiceState.headless && callback != null) {
      try { callback(origin, text); return } catch (_: Exception) { /* React가 종료 중이다. */ }
    }
    val newEpoch = epoch.isEmpty() || active
    if (newEpoch) { active = false; epoch = UUID.randomUUID().toString(); lastReply = ""; queue.clear(); effectSeq.clear() }
    disconnected(context, if (type == "requestState") seq else null)
    if (newEpoch) clearConfig(context)
    notifyRecovery(context)
  }

  private fun disconnected(context: Context, replyTo: String?) {
    if (replyTo != null) lastReply = replyTo
    val enabled = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean("enabled", false)
    val body = JSONObject().put("contractVersion", 1).put("bridgeEpoch", epoch).put("face", "SLEEPY")
      .put("status", if (enabled) "폰에서 앱을 열어주세요" else "폰에서 꺼져 있어요")
      .put("connected", false).put("fresh", lastReply.isNotEmpty())
    if (lastReply.isNotEmpty()) body.put("replyTo", lastReply)
    enqueue(context, STATE, body, epoch)
  }

  private fun clearConfig(context: Context) {
    val body = JSONObject().put("contractVersion", 1).put("bridgeEpoch", epoch).put("hints", "").put("dictionary", JSONArray())
    enqueue(context, CONFIG, body, epoch)
  }

  private fun notifyRecovery(context: Context) {
    val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    val scope = prefs.getString("scope", null) ?: return
    val nonce = prefs.getString("recovery-nonce", null) ?: UUID.randomUUID().toString().also {
      if (!prefs.edit().putString("recovery-nonce", it).commit()) return
    }
    val launch = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return
    launch.putExtra(RECOVERY_SCOPE, scope)
    launch.putExtra(RECOVERY_NONCE, nonce)
    val open = PendingIntent.getActivity(context, 17102, launch, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (Build.VERSION.SDK_INT >= 26) manager.createNotificationChannel(NotificationChannel("hermes_watch_recovery", "워치 연결", NotificationManager.IMPORTANCE_DEFAULT))
    val notification = NotificationCompat.Builder(context, "hermes_watch_recovery")
      .setSmallIcon(android.R.drawable.stat_notify_sync).setContentTitle("Hermes 워치")
      .setContentText("워치 연결을 다시 켜려면 눌러주세요").setContentIntent(open).setAutoCancel(true).setOnlyAlertOnce(true).build()
    try { manager.notify(17102, notification) } catch (_: SecurityException) { /* 알림 권한이 없으면 워치 안내만 남긴다. */ }
  }

  @Synchronized fun consumeRecovery(context: Context, scope: String, actualScope: String?, nonce: String?): Boolean {
    val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    if (actualScope != scope || prefs.getString("scope", null) != scope || nonce == null || prefs.getString("recovery-nonce", null) != nonce) return false
    return prefs.edit().remove("recovery-nonce").commit()
  }

  @Synchronized fun isRecovery(context: Context, scope: String, nonce: String): Boolean {
    val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    return prefs.getString("scope", null) == scope && prefs.getString("recovery-nonce", null) == nonce
  }
}

class WatchCommandService : WearableListenerService() {
  override fun onDataChanged(events: DataEventBuffer) {
    try {
      for (event in events) {
        if (event.type != DataEvent.TYPE_CHANGED || event.dataItem.uri.path != "/hermes/command") continue
        val origin = event.dataItem.uri.host ?: continue
        val bytes = event.dataItem.data ?: continue
        WatchTransport.receive(applicationContext, origin, bytes)
      }
    } finally { events.release() }
  }
}
