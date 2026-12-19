package com.videoauto2.mobile

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat

/** 后台保活前台服务：长任务进行中显示常驻通知，避免切后台/锁屏时被系统回收。 */
class KeepAliveService : Service() {

    companion object {
        const val CHANNEL_ID = "wolong_keepalive"
        const val NOTIFICATION_ID = 9527
        const val EXTRA_TEXT = "text"

        private val reasons = LinkedHashMap<String, String>()

        @Synchronized
        fun add(context: Context, key: String, text: String) {
            reasons[key] = text
            val latest = reasons.values.lastOrNull() ?: text
            val intent = Intent(context, KeepAliveService::class.java).putExtra(EXTRA_TEXT, latest)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent)
            } else {
                context.startService(intent)
            }
        }

        @Synchronized
        fun remove(context: Context, key: String) {
            reasons.remove(key)
            if (reasons.isEmpty()) {
                context.stopService(Intent(context, KeepAliveService::class.java))
            } else {
                val latest = reasons.values.last()
                val intent = Intent(context, KeepAliveService::class.java).putExtra(EXTRA_TEXT, latest)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    context.startForegroundService(intent)
                } else {
                    context.startService(intent)
                }
            }
        }

        @Synchronized
        fun keys(): List<String> = reasons.keys.toList()
    }

    override fun onCreate() {
        super.onCreate()
        createChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val text = intent?.getStringExtra(EXTRA_TEXT)?.takeIf { it.isNotBlank() } ?: "正在后台处理任务…"
        startForeground(NOTIFICATION_ID, buildNotification(text))
        return START_NOT_STICKY
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun createChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (manager.getNotificationChannel(CHANNEL_ID) != null) return
        val channel = NotificationChannel(CHANNEL_ID, "后台任务", NotificationManager.IMPORTANCE_LOW)
        channel.description = "本机转写、同行同步、视频生成等任务进行中保持后台运行"
        channel.setShowBadge(false)
        manager.createNotificationChannel(channel)
    }

    private fun buildNotification(text: String): Notification {
        val openIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_sys_download)
            .setContentTitle("卧龙AI 正在后台运行")
            .setContentText(text)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setContentIntent(openIntent)
            .build()
    }
}
