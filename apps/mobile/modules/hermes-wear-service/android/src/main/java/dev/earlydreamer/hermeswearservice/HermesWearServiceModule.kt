package dev.earlydreamer.hermeswearservice

import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import androidx.core.content.ContextCompat
import androidx.core.view.WindowCompat
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.common.LifecycleState
import com.google.android.gms.wearable.Wearable
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.lang.ref.WeakReference

class HermesWearServiceModule : Module() {
  private var recovery: Pair<String, String>? = null
  private var systemBars: Pair<Boolean, Int>? = null
  private val notifyState: () -> Unit = { sendEvent("onStateChanged", state()) }
  private fun state(): Map<String, Any> = mapOf("running" to WearServiceState.running,
    "headless" to WearServiceState.headless, "alive" to WearServiceState.alive, "error" to WearServiceState.error)

  override fun definition() = ModuleDefinition {
    Name("HermesWearService")
    Events("onStateChanged", "onWatchCommand", "onWatchRecovery", "onWatchPublication")
    OnCreate {
      WearServiceState.listener = notifyState
      WatchTransport.listener = { origin, json -> sendEvent("onWatchCommand", mapOf("origin" to origin, "json" to json)) }
      WatchTransport.publicationListener = { path, epoch, id, success ->
        sendEvent("onWatchPublication", mapOf("path" to path, "epoch" to epoch, "id" to id, "success" to success))
      }
      captureRecovery(appContext.currentActivity?.intent)
    }
    OnNewIntent { intent -> captureRecovery(intent) }
    OnActivityEntersForeground { captureRecovery(appContext.currentActivity?.intent); applySystemBars() }
    OnDestroy {
      if (WearServiceState.listener === notifyState) WearServiceState.listener = null
      WatchTransport.listener = null
      WatchTransport.publicationListener = null
      if (WearServiceState.running) appContext.reactContext?.let { it.stopService(Intent(it, HermesForegroundService::class.java)) }
    }
    AsyncFunction("start") {
      val context = appContext.reactContext as? ReactApplicationContext ?: throw IllegalStateException("React context unavailable")
      check(context.lifecycleState == LifecycleState.RESUMED && appContext.currentActivity != null) { "Foreground activity required" }
      if (!WearServiceState.running) {
        WearServiceState.error = ""
        WearServiceState.context = WeakReference(context)
        ContextCompat.startForegroundService(context, Intent(context, HermesForegroundService::class.java).setAction(HermesForegroundService.ACTION_START))
      }
    }
    AsyncFunction("stop") {
      val context = appContext.reactContext ?: return@AsyncFunction null
      WearServiceState.stopped()
      context.stopService(Intent(context, HermesForegroundService::class.java))
      null
    }
    Function("activateWatch") { scope: String, epoch: String ->
      val context = appContext.reactContext ?: throw IllegalStateException("React context unavailable")
      check(WearServiceState.running && WearServiceState.headless)
      WatchTransport.activate(context, scope, epoch)
    }
    Function("deactivateWatch") { explicit: Boolean ->
      appContext.reactContext?.let { WatchTransport.disconnect(it, explicit) }
    }
    Function("publishWatch") { path: String, json: String, id: String ->
      val context = appContext.reactContext ?: throw IllegalStateException("React context unavailable")
      WatchTransport.publish(context, path, json, id)
    }
    Function("consumeWatchRecovery") { scope: String ->
      val activity = appContext.currentActivity ?: return@Function false
      val context = appContext.reactContext as? ReactApplicationContext ?: return@Function false
      if (context.lifecycleState != LifecycleState.RESUMED) return@Function false
      captureRecovery(activity.intent)
      val pending = recovery ?: return@Function false
      if (pending.first != scope) return@Function false
      recovery = null
      WatchTransport.consumeRecovery(activity, scope, pending.first, pending.second)
    }
    Function("status") { state() }
    Function("setSystemBars") { dark: Boolean, color: String ->
      require(color.matches(Regex("#[0-9A-Fa-f]{6}")))
      systemBars = dark to Color.parseColor(color)
      applySystemBars()
    }
    Function("headlessReady") {
      if (WearServiceState.running) { WearServiceState.headless = true; WearServiceState.publish() }
    }
    Function("batteryExempt") {
      val context = appContext.reactContext ?: return@Function false
      (context.getSystemService(Context.POWER_SERVICE) as PowerManager).isIgnoringBatteryOptimizations(context.packageName)
    }
    AsyncFunction("openBatterySettings") {
      val context = appContext.reactContext ?: throw IllegalStateException("React context unavailable")
      context.startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }
    AsyncFunction("connectedWearNodes") { promise: Promise ->
      val context = appContext.reactContext
      if (context == null) {
        promise.reject("WEAR_CONTEXT", "React context unavailable", null)
      } else {
        Wearable.getNodeClient(context).connectedNodes
          .addOnSuccessListener { nodes -> promise.resolve(nodes.size) }
          .addOnFailureListener { error -> promise.reject("WEAR_NODES", "Wear OS connection unavailable", error) }
      }
    }
  }

  @Suppress("DEPRECATION")
  private fun applySystemBars() {
    val activity = appContext.currentActivity ?: return
    val selected = systemBars ?: return
    activity.runOnUiThread {
      val window = activity.window
      window.statusBarColor = selected.second
      // Android 8 이전에는 밝은 내비게이션 바 아이콘을 어둡게 바꿀 수 없다.
      window.navigationBarColor = if (Build.VERSION.SDK_INT < 26) Color.rgb(26, 27, 38) else selected.second
      if (Build.VERSION.SDK_INT >= 29) window.isNavigationBarContrastEnforced = false
      val controller = WindowCompat.getInsetsController(window, window.decorView)
      controller.isAppearanceLightStatusBars = !selected.first
      if (Build.VERSION.SDK_INT >= 26) controller.isAppearanceLightNavigationBars = !selected.first
    }
  }

  private fun captureRecovery(intent: Intent?) {
    val scope = intent?.getStringExtra(WatchTransport.RECOVERY_SCOPE) ?: return
    val nonce = intent.getStringExtra(WatchTransport.RECOVERY_NONCE)
    val context = appContext.reactContext ?: return
    intent.removeExtra(WatchTransport.RECOVERY_SCOPE)
    intent.removeExtra(WatchTransport.RECOVERY_NONCE)
    if (nonce == null || !WatchTransport.isRecovery(context, scope, nonce)) return
    recovery = scope to nonce
    try { sendEvent("onWatchRecovery", emptyMap<String, Any>()) } catch (_: Exception) { /* cold start 전에는 JS가 아직 없을 수 있다. */ }
  }
}
