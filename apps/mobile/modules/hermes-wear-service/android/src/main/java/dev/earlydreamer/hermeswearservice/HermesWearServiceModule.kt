package dev.earlydreamer.hermeswearservice

import android.content.Context
import android.content.Intent
import android.os.PowerManager
import android.provider.Settings
import androidx.core.content.ContextCompat
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.common.LifecycleState
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.lang.ref.WeakReference

class HermesWearServiceModule : Module() {
  private val notifyState: () -> Unit = { sendEvent("onStateChanged", state()) }
  private fun state(): Map<String, Any> = mapOf("running" to WearServiceState.running,
    "headless" to WearServiceState.headless, "alive" to WearServiceState.alive, "error" to WearServiceState.error)

  override fun definition() = ModuleDefinition {
    Name("HermesWearService")
    Events("onStateChanged")
    OnCreate { WearServiceState.listener = notifyState }
    OnDestroy {
      if (WearServiceState.listener === notifyState) WearServiceState.listener = null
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
    Function("status") { state() }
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
  }
}
