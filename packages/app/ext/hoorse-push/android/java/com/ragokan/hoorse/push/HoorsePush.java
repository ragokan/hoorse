package com.ragokan.hoorse.push;

import android.app.ActivityManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.os.Bundle;
import android.util.Log;

import com.google.android.gms.tasks.OnCompleteListener;
import com.google.android.gms.tasks.Task;
import com.google.firebase.FirebaseApp;
import com.google.firebase.FirebaseOptions;
import com.google.firebase.messaging.FirebaseMessaging;
import com.google.firebase.messaging.RemoteMessage;

import java.util.Map;
import java.util.UUID;

/**
 * Hoorse's FCM glue: the token (asked by Rust, answered with a broadcast to the app's own package) and the
 * notifications Expo's push service sends, shown as expo-notifications shows them on Android
 * (https://docs.expo.dev/versions/latest/sdk/notifications/#android-push-notification-payload-specification):
 * a data message whose {@code title}, {@code message}, {@code body} (JSON), {@code channelId}, {@code tag},
 * {@code threadIdentifier}, {@code subtitle}, {@code color}, {@code badge}, {@code sticky} and
 * {@code autoDismiss} it reads ({@code NotificationData.kt}, {@code RemoteNotificationContent.kt}).
 */
public final class HoorsePush {
    static final String TAG = "hoorse-push";
    /** The broadcast with a token (extra {@code token}); {@code android.rs} listens. */
    static final String ACTION_TOKEN = "com.ragokan.hoorse.push.TOKEN";
    /** The broadcast of a failed registration (extra {@code message}). */
    static final String ACTION_FAILED = "com.ragokan.hoorse.push.FAILED";
    /** The notification channel: name {@code "default"}, importance {@code DEFAULT}. */
    static final String CHANNEL_ID = "default";
    /** FCM's manifest meta-data names for the channel's notification icon and color resources (Cargo.toml). */
    static final String META_ICON = "com.google.firebase.messaging.default_notification_icon";
    static final String META_COLOR = "com.google.firebase.messaging.default_notification_color";
    /** Hoorse's notification icon color, used only if the manifest names no resource. */
    static final int FALLBACK_ICON_COLOR = 0xFF20744A;
    /** Hoorse's notification icon drawable, used only if the manifest names no resource. */
    static final String ICON_DRAWABLE = "notification_icon";
    /** A group no summary is posted for: with {@code GROUP_ALERT_SUMMARY} its notifications never alert. */
    static final String SILENT_GROUP = "hoorse.push.silent";

    private HoorsePush() {}

    /** Firebase from the google-services values in the app's resources; false without them. */
    static boolean ensureFirebase(Context context) {
        if (!FirebaseApp.getApps(context).isEmpty()) return true;
        FirebaseOptions options = FirebaseOptions.fromResource(context);
        if (options == null) return false;
        FirebaseApp.initializeApp(context, options);
        return true;
    }

    /** {@code "default"} is created before registering; Expo's payloads name it too. */
    static void ensureChannel(Context context) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null || manager.getNotificationChannel(CHANNEL_ID) != null) return;
        manager.createNotificationChannel(
                new NotificationChannel(CHANNEL_ID, "default", NotificationManager.IMPORTANCE_DEFAULT));
    }

    /** Called from Rust ({@code android.rs}): asks FCM for this device's token. Any thread. */
    public static void requestToken(Context context) {
        final Context app = context.getApplicationContext();
        try {
            ensureChannel(app);
            if (!ensureFirebase(app)) {
                broadcastFailure(app, "Firebase is not configured: the app has no google-services values");
                return;
            }
            FirebaseMessaging.getInstance().getToken().addOnCompleteListener(new OnCompleteListener<String>() {
                @Override
                public void onComplete(Task<String> task) {
                    if (task.isSuccessful() && task.getResult() != null) {
                        broadcastToken(app, task.getResult());
                    } else {
                        Exception error = task.getException();
                        broadcastFailure(app, error != null ? String.valueOf(error.getMessage()) : "FCM gave no token");
                    }
                }
            });
        } catch (RuntimeException error) {
            Log.w(TAG, "cannot ask FCM for a token", error);
            broadcastFailure(app, String.valueOf(error.getMessage()));
        }
    }

    static void broadcastToken(Context context, String token) {
        Intent intent = new Intent(ACTION_TOKEN).setPackage(context.getPackageName());
        intent.putExtra("token", token);
        context.sendBroadcast(intent);
    }

    static void broadcastFailure(Context context, String message) {
        Intent intent = new Intent(ACTION_FAILED).setPackage(context.getPackageName());
        intent.putExtra("message", message);
        context.sendBroadcast(intent);
    }

    /** Shows one message as expo-notifications does ({@code ExpoNotificationBuilder}, {@code ExpoPresentationDelegate}). */
    static void show(Context context, RemoteMessage message) {
        Map<String, String> data = message.getData();
        RemoteMessage.Notification remote = message.getNotification();
        String title = first(remote != null ? remote.getTitle() : null, data.get("title"));
        String text = first(remote != null ? remote.getBody() : null, data.get("message"));
        if (title == null && text == null) return;
        ensureChannel(context);
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null) return;

        String channel = first(remote != null ? remote.getChannelId() : null, data.get("channelId"));
        if (channel == null || manager.getNotificationChannel(channel) == null) channel = CHANNEL_ID;
        // FirebaseMessagingDelegate.getNotificationIdentifier: the tag, so a newer one replaces it.
        String tag = first(data.get("tag"), message.getMessageId());
        if (tag == null) tag = UUID.randomUUID().toString();
        String body = data.get("body");

        Notification.Builder builder = new Notification.Builder(context, channel)
                .setSmallIcon(icon(context))
                .setContentTitle(title)
                .setContentText(text)
                .setStyle(new Notification.BigTextStyle().bigText(text))
                .setAutoCancel(!"false".equalsIgnoreCase(data.get("autoDismiss")))
                .setOngoing("true".equalsIgnoreCase(data.get("sticky")))
                .setColor(color(context, first(remote != null ? remote.getColor() : null, data.get("color"))));
        if (message.getSentTime() > 0) builder.setWhen(message.getSentTime()).setShowWhen(true);
        String subtitle = data.get("subtitle");
        if (subtitle != null) builder.setSubText(subtitle);
        Integer badge = integer(data.get("badge"));
        if (badge != null) builder.setNumber(badge);
        String group = data.get("threadIdentifier");
        if (group != null && !group.isEmpty()) builder.setGroup(group);
        if (inForeground()) {
            // With the app in front: in the list only (shouldShowList), no banner and no sound.
            if (group == null || group.isEmpty()) builder.setGroup(SILENT_GROUP);
            builder.setGroupAlertBehavior(Notification.GROUP_ALERT_SUMMARY);
        }
        if (body != null) builder.getExtras().putString("body", body);
        PendingIntent press = pressIntent(context, tag, body);
        if (press != null) builder.setContentIntent(press);
        manager.notify(tag, 0, builder.build());
    }

    /**
     * Opens the app's launch activity with the payload as extras ({@code id}, {@code body}): NSH hands such an
     * intent to the foreign notification handler, which nsh-extra reports to {@code Push.on("press")}.
     */
    private static PendingIntent pressIntent(Context context, String id, String body) {
        Intent launch = context.getPackageManager().getLaunchIntentForPackage(context.getPackageName());
        if (launch == null) return null;
        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        launch.putExtra("id", id);
        if (body != null) launch.putExtra("body", body);
        return PendingIntent.getActivity(context, id.hashCode(), launch,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private static boolean inForeground() {
        ActivityManager.RunningAppProcessInfo info = new ActivityManager.RunningAppProcessInfo();
        ActivityManager.getMyMemoryState(info);
        return info.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND;
    }

    private static int icon(Context context) {
        // The channel's resource, named by the app's manifest placeholders (Hoorse: notification_icon, Trustme:
        // trustme_notification_icon), so FCM's background display and this foreground builder use the same glyph.
        Integer resource = metaDataResource(context, META_ICON);
        if (resource != null) return resource;
        int drawable = context.getResources().getIdentifier(ICON_DRAWABLE, "drawable", context.getPackageName());
        if (drawable != 0) return drawable;
        // An adaptive launcher icon crashes the shade as a small icon on Android 8.0.
        return android.os.Build.VERSION.SDK_INT > 26 ? context.getApplicationInfo().icon : android.R.drawable.stat_notify_chat;
    }

    private static int color(Context context, String value) {
        if (value != null) {
            try {
                return Color.parseColor(value);
            } catch (IllegalArgumentException ignored) {
                // the plugin's color
            }
        }
        Integer resource = metaDataResource(context, META_COLOR);
        if (resource != null) {
            try {
                return context.getColor(resource);
            } catch (RuntimeException ignored) {
                // the fallback below
            }
        }
        return FALLBACK_ICON_COLOR;
    }

    private static Integer metaDataResource(Context context, String name) {
        try {
            Bundle meta = context.getPackageManager().getApplicationInfo(context.getPackageName(), PackageManager.GET_META_DATA).metaData;
            if (meta == null) return null;
            Object value = meta.get(name);
            return value instanceof Integer && (Integer) value != 0 ? (Integer) value : null;
        } catch (PackageManager.NameNotFoundException ignored) {
            return null;
        }
    }

    private static Integer integer(String value) {
        if (value == null) return null;
        try {
            return Integer.valueOf(value.trim());
        } catch (NumberFormatException ignored) {
            return null;
        }
    }

    private static String first(String a, String b) {
        return a != null ? a : b;
    }
}
