package com.superagent.app;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * 安卓灵动岛 (2026-12-23): each task in progress or waiting on the computer as one Android 16 Live Update, the promoted ongoing
 * notification that Xiaomi HyperOS 3 draws on its Super Island, OPPO / OnePlus ColorOS 16 on Fluid Cloud, vivo OriginOS 6 on its
 * Origin Island, Honor MagicOS 10 in its capsule, Samsung One UI 8.5+ in the Now Bar and stock Android as a status-bar chip.
 * Older Android shows the same thing as an ordinary ongoing notification with a progress bar.
 *
 * The computer decides what each one says (phone.js `live`, from live-rooms.js, the same picture the iPhone gets through
 * PushWard); this only draws it. Built against API 23, so the Android 16 parts are extras set by their string keys:
 * android.requestPromotedOngoing (ask to be promoted) and android.shortCriticalText (the few characters in the chip, which is all
 * the island of Xiaomi, OPPO and vivo reads). Samsung admits a post to the Now Bar only with android.ongoingActivityNoti.automation.
 *
 * Asked by LiveTick about every minute while something is in progress, when the app comes to the front, and by InboxJob about
 * every 15 minutes.
 */
final class LiveUpdates {
    static final String CHANNEL = "live";
    static final int BASE = 0x40000000;               // InboxJob's ids are small numbers; these never meet them
    static final long ENDED_FOR = 30 * 60 * 1000L;    // 「已交付」 stays this long, then goes by itself

    private LiveUpdates() {}

    /** What one look found: the first task shown (0 when nothing is in progress or waiting) and what to end. */
    static final class Look {
        boolean answered;
        int first;                 // 0: nothing in progress or waiting
        final List<Integer> cancel = new ArrayList<>();
        final List<Object[]> finals = new ArrayList<>();   // { id, Notification }
        String origin;
        final Map<String, JSONObject> waiting = new LinkedHashMap<>();   // Android 16 only: what waits for the user and is up (or was swiped away)
    }

    static int idOf(String slug) { return BASE | (slug.hashCode() & 0x3fffffff); }

    /** Ask the computer (each address this phone is signed in at, the one that worked last first) and post what it says. */
    static Look look(Context c) {
        Look out = new Look();
        SharedPreferences p = InboxJob.prefs(c);
        if (!p.getBoolean("notify", false)) return out;
        List<String> homes = new ArrayList<>();
        String home = p.getString("home", null);
        if (home != null) homes.add(home);
        for (String x : p.getString("homes", "").split("\n")) if (!x.isEmpty() && !homes.contains(x)) homes.add(x);
        for (String origin : homes) {
            String token = p.getString("token:" + origin, null);
            if (token == null) continue;
            JSONObject got;
            try { got = InboxJob.post(origin + "api/live", token, "{}"); } catch (Exception e) { continue; }
            if (got == null) continue;
            try { apply(c, origin, got, out); } catch (Exception e) { return out; }
            out.answered = true;
            out.origin = origin;
            return out;
        }
        return out;
    }

    static void apply(Context c, String origin, JSONObject got, Look out) throws Exception {
        channel(c);
        SharedPreferences p = InboxJob.prefs(c);
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        Set<String> shown = new LinkedHashSet<>();
        for (String x : p.getString("live:shown", "").split("\n")) if (!x.isEmpty()) shown.add(x);
        Set<String> now = new LinkedHashSet<>();
        SharedPreferences.Editor e = p.edit();
        boolean promoted = promoted(nm);

        JSONArray items = got.optJSONArray("items");
        for (int i = 0; items != null && i < items.length(); i++) {
            JSONObject m = items.getJSONObject(i);
            String slug = m.optString("id", "");
            if (!slug.matches("sa-[0-9a-f]{20}")) continue;
            now.add(slug);
            if (promoted && "wait".equals(m.optString("tone"))) out.waiting.put(slug, m);
            String mark = m.optString("tone") + "|" + m.optInt("step") + "|" + m.optString("state");
            if (mark.equals(p.getString("live:mute:" + slug, null))) continue;   // swiped away: back only when it changes
            e.remove("live:mute:" + slug);
            Notification n = build(c, origin, m, false);
            int id = idOf(slug);
            nm.notify(id, n);
            if (out.first == 0) out.first = id;
        }

        boolean partial = got.optBoolean("partial", false);
        JSONArray ended = got.optJSONArray("ended");
        Set<String> gone = new LinkedHashSet<>(shown);
        gone.removeAll(now);
        for (int i = 0; ended != null && i < ended.length(); i++) {
            JSONObject m = ended.getJSONObject(i);
            String slug = m.optString("id", "");
            if (!gone.remove(slug)) continue;   // only the ones this phone was showing
            out.finals.add(new Object[] { idOf(slug), finished(c, origin, m) });
            e.remove("live:mute:" + slug);
        }
        // neither in progress, waiting nor finished (it stopped moving, or the task went): take it down, unless the computer could
        // not read every project this time, then keep it until the next look
        for (String slug : gone) {
            if (partial) { now.add(slug); continue; }
            out.cancel.add(idOf(slug));
            e.remove("live:mute:" + slug);
        }
        StringBuilder sb = new StringBuilder();
        for (String s : now) sb.append(s).append('\n');
        e.putString("live:shown", sb.toString()).apply();
        if (out.first != 0) hint(c, nm);
    }

    /**
     * A message from the computer (InboxJob) about things that all wait on this phone's Live Updates already: nothing more is
     * shown, the first of them that was not swiped away is posted once more on the channel that rings. false: show the message.
     */
    static boolean ring(Context c, Look look, JSONArray about) {
        if (about == null || about.length() == 0) return false;
        for (int i = 0; i < about.length(); i++) if (!look.waiting.containsKey(about.optString(i))) return false;
        SharedPreferences p = InboxJob.prefs(c);
        for (int i = 0; i < about.length(); i++) {
            String slug = about.optString(i);
            if (p.contains("live:mute:" + slug)) continue;
            InboxJob.channel(c);
            ((NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE)).notify(idOf(slug), build(c, look.origin, look.waiting.get(slug), true));
            break;
        }
        return true;
    }

    /** End what the look said to end. */
    static void finish(Context c, Look look) {
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        for (Object[] f : look.finals) nm.notify((Integer) f[0], (Notification) f[1]);
        for (int id : look.cancel) nm.cancel(id);
    }

    static PendingIntent tap(Context c, String origin, String path, int code) {
        if (path == null || !path.startsWith("/")) path = "/";
        Intent open = new Intent(c, MainActivity.class).setAction(Intent.ACTION_VIEW).setData(Uri.parse(origin + path.substring(1)))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        return PendingIntent.getActivity(c, code, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    static int colorOf(JSONObject m) {
        try { return Color.parseColor(m.optString("color", "#5856D6")); } catch (Exception e) { return 0xFF5856D6; }
    }

    @SuppressWarnings("deprecation")
    static Notification build(Context c, String origin, JSONObject m, boolean ring) {
        String slug = m.optString("id");
        int id = idOf(slug);
        String task = m.optString("task", "Super Agent");
        String project = m.optString("project", "");
        String body = project.isEmpty() ? task : project + " · " + task;
        StringBuilder big = new StringBuilder(body);
        if (!m.optString("detail").isEmpty()) big.append('\n').append(m.optString("detail"));
        if (!m.optString("advice").isEmpty()) big.append('\n').append(m.optString("advice"));
        String stage = m.optString("stage", "");
        int step = m.optInt("step", 0), total = m.optInt("total", 0);

        Intent mute = new Intent(c, LiveDismissed.class).putExtra("id", slug)
            .putExtra("mark", m.optString("tone") + "|" + step + "|" + m.optString("state"));
        Notification.Builder b = new Notification.Builder(c)
            .setSmallIcon(R.drawable.ic_notify)
            .setContentTitle(m.optString("state", "在做"))
            .setContentText(body)
            .setStyle(new Notification.BigTextStyle().bigText(big.toString()))
            .setOngoing(true)
            .setOnlyAlertOnce(!ring)
            .setShowWhen(false)
            .setColor(colorOf(m))
            .setCategory(Notification.CATEGORY_PROGRESS)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setContentIntent(tap(c, origin, m.optString("url", "/"), id))
            .setDeleteIntent(PendingIntent.getBroadcast(c, id, mute, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT));
        if (total > 0) b.setSubText(stage.isEmpty() ? step + "/" + total : stage + " · " + step + "/" + total);
        JSONObject bar = m.optJSONObject("bar");
        if (bar != null && bar.optInt("max", 0) > 0) b.setProgress(bar.optInt("max"), Math.max(0, Math.min(bar.optInt("value"), bar.optInt("max"))), false);

        Bundle x = new Bundle();
        x.putBoolean("android.requestPromotedOngoing", true);                 // Notification.EXTRA_REQUEST_PROMOTED_ONGOING (API 36)
        String chip = m.optString("chip", "");
        if (!chip.isEmpty()) x.putCharSequence("android.shortCriticalText", chip);   // Notification.EXTRA_SHORT_CRITICAL_TEXT (API 36)
        if ("samsung".equalsIgnoreCase(Build.MANUFACTURER)) {               // One UI 8.5+: only this one key lets an app into the Now Bar
            x.putBoolean("android.ongoingActivityNoti.automation", true);
            x.putString("android.ongoingActivityNoti.automationPackage", c.getPackageName());
        }
        b.addExtras(x);
        onChannel(b, ring ? InboxJob.CHANNEL : CHANNEL);
        return b.build();
    }

    /** The last word on a task this phone was showing: 已交付 (green) or 已暂停 (grey), gone by itself after half an hour. */
    @SuppressWarnings("deprecation")
    static Notification finished(Context c, String origin, JSONObject m) {
        String slug = m.optString("id");
        Notification.Builder b = new Notification.Builder(c)
            .setSmallIcon(R.drawable.ic_notify)
            .setContentTitle(m.optString("state", "已交付"))
            .setContentText(m.optString("task", "Super Agent"))
            .setColor(colorOf(m))
            .setOnlyAlertOnce(true)
            .setAutoCancel(true)
            .setContentIntent(tap(c, origin, "/", idOf(slug)));
        onChannel(b, CHANNEL);
        if (Build.VERSION.SDK_INT >= 26) {
            try { Notification.Builder.class.getMethod("setTimeoutAfter", long.class).invoke(b, ENDED_FOR); } catch (Exception e) { /* older */ }
        }
        return b.build();
    }

    static void onChannel(Notification.Builder b, String channel) {
        if (Build.VERSION.SDK_INT < 26) return;
        try { Notification.Builder.class.getMethod("setChannelId", String.class).invoke(b, channel); } catch (Exception e) { /* older */ }
    }

    /** Its own channel, quiet: a new stage changes the words, it does not ring. Made by reflection (built against API 23). */
    static void channel(Context c) {
        if (Build.VERSION.SDK_INT < 26) return;
        try {
            Class<?> cls = Class.forName("android.app.NotificationChannel");
            Object ch = cls.getConstructor(String.class, CharSequence.class, int.class)
                .newInstance(CHANNEL, "任务进度（灵动岛）", 3 /* IMPORTANCE_DEFAULT: a Live Update is never a MIN channel */);
            cls.getMethod("setSound", Uri.class, Class.forName("android.media.AudioAttributes")).invoke(ch, null, null);
            cls.getMethod("enableVibration", boolean.class).invoke(ch, false);
            cls.getMethod("setShowBadge", boolean.class).invoke(ch, false);
            NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
            NotificationManager.class.getMethod("createNotificationChannel", cls).invoke(nm, ch);
        } catch (Exception e) { /* no channel: Android 8+ shows nothing, the page still works */ }
    }

    /** Whether this phone draws Live Updates for the app (Android 16, and not switched off). */
    static boolean promoted(NotificationManager nm) {
        if (Build.VERSION.SDK_INT < 36) return false;
        try { return (Boolean) NotificationManager.class.getMethod("canPostPromotedNotifications").invoke(nm); } catch (Exception e) { return false; }
    }

    /**
     * Android 16 may say this app may not post Live Updates: the user turned them off, or the phone ships the switch off (ColorOS
     * 16.0.5 does). Say once where the switch is, with a tap to the app's notification settings. Some phones say false and still
     * draw the island, so it only says where to look if nothing shows.
     */
    static void hint(Context c, NotificationManager nm) {
        if (Build.VERSION.SDK_INT < 36) return;
        SharedPreferences p = InboxJob.prefs(c);
        if (promoted(nm)) { if (p.getBoolean("live:hinted", false)) p.edit().remove("live:hinted").apply(); return; }
        if (p.getBoolean("live:hinted", false)) return;
        p.edit().putBoolean("live:hinted", true).apply();
        Intent settings = new Intent("android.settings.APP_NOTIFICATION_SETTINGS")
            .putExtra("android.provider.extra.APP_PACKAGE", c.getPackageName()).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        String words = "如果灵动岛上没有 Super Agent 的进度：点这里，在通知设置里打开「实时活动」"
            + "（OPPO、一加叫「流体云显示实时活动」，三星叫「实时通知」）。";
        Notification.Builder b = new Notification.Builder(c)
            .setSmallIcon(R.drawable.ic_notify)
            .setContentTitle("让进度显示在灵动岛上")
            .setContentText(words)
            .setStyle(new Notification.BigTextStyle().bigText(words))
            .setAutoCancel(true)
            .setContentIntent(PendingIntent.getActivity(c, 3, settings, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT));
        onChannel(b, InboxJob.CHANNEL);
        InboxJob.channel(c);
        nm.notify("live-hint", 0, b.build());
    }
}
