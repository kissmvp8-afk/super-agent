package com.superagent.app;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/**
 * The app's own notifications (Web Push does not reach a WebView). Every so often (Android runs it about every 15 minutes, with a
 * network; about every minute while something is in progress, LiveTick) it asks the computer what it has told since last time
 * (phone.js, POST /api/inbox) at each address this phone is signed in at, with that address's token, and shows each message as a notification. A tap opens the request it is about.
 *
 * Nothing else is sent; the computer decides what is worth telling (the same things as the phone page's Web Push).
 */
public class InboxJob extends JobService {
    static final int JOB = 7;
    static final String CHANNEL = "waiting";

    static SharedPreferences prefs(Context c) { return c.getSharedPreferences("shell", Context.MODE_PRIVATE); }

    /** Turn it on (again): the periodic check, and the channel the notifications go to. */
    static void schedule(Context c) {
        channel(c);
        JobScheduler js = (JobScheduler) c.getSystemService(Context.JOB_SCHEDULER_SERVICE);
        if (js == null) return;
        JobInfo job = new JobInfo.Builder(JOB, new ComponentName(c, InboxJob.class))
            .setPeriodic(15 * 60 * 1000L)
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
            .setPersisted(true)
            .build();
        js.schedule(job);
    }

    /** Android 8+ shows nothing without a channel; built against API 23, so it is made by reflection. */
    static void channel(Context c) {
        if (Build.VERSION.SDK_INT < 26) return;
        try {
            Class<?> cls = Class.forName("android.app.NotificationChannel");
            Object ch = cls.getConstructor(String.class, CharSequence.class, int.class)
                .newInstance(CHANNEL, "等你处理的事", 3 /* NotificationManager.IMPORTANCE_DEFAULT, API 24 */);
            NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
            NotificationManager.class.getMethod("createNotificationChannel", cls).invoke(nm, ch);
        } catch (Exception e) { /* no channel: Android shows nothing, the page still works */ }
    }

    @Override
    public boolean onStartJob(final JobParameters params) {
        new Thread(new Runnable() { public void run() {
            try { LiveTick.now(getApplicationContext(), true); } catch (Exception e) { /* next time */ }
            jobFinished(params, false);
        }}).start();
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters params) { return true; }

    /** Ask each address this phone is signed in at, the one that worked last first, until one answers. */
    static void check(Context c, LiveUpdates.Look look) throws Exception {
        SharedPreferences p = prefs(c);
        if (!p.getBoolean("notify", false)) return;
        java.util.List<String> homes = new java.util.ArrayList<>();
        String home = p.getString("home", null);
        if (home != null) homes.add(home);
        for (String x : p.getString("homes", "").split("\n")) if (!x.isEmpty() && !homes.contains(x)) homes.add(x);
        for (String origin : homes) {
            String token = p.getString("token:" + origin, null);
            if (token == null) continue;
            JSONObject got;
            try { got = post(origin + "api/inbox", token, "{\"after\":" + p.getLong("seq", 0) + "}"); }
            catch (Exception e) { continue; }   // this address does not answer now: the next one
            if (got == null) continue;
            JSONArray list = got.optJSONArray("messages");
            long seq = p.getLong("seq", 0);
            for (int i = 0; list != null && i < list.length(); i++) {
                JSONObject m = list.getJSONObject(i);
                if (!LiveUpdates.ring(c, look, m.optJSONArray("live"))) show(c, origin, m);
                seq = Math.max(seq, m.optLong("seq", seq));
            }
            p.edit().putLong("seq", Math.max(seq, 0)).apply();
            return;
        }
    }

    static JSONObject post(String url, String token, String body) throws Exception {
        HttpURLConnection h = (HttpURLConnection) new URL(url).openConnection();
        h.setConnectTimeout(8000);
        h.setReadTimeout(10000);
        h.setRequestMethod("POST");
        h.setDoOutput(true);
        h.setRequestProperty("Content-Type", "application/json");
        h.setRequestProperty("Authorization", "Bearer " + token);
        try (OutputStream o = h.getOutputStream()) { o.write(body.getBytes(StandardCharsets.UTF_8)); }
        if (h.getResponseCode() != 200) { h.disconnect(); return null; }
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try (InputStream in = h.getInputStream()) {
            byte[] buf = new byte[8192];
            for (int n; (n = in.read(buf)) > 0 && out.size() < 256 * 1024; ) out.write(buf, 0, n);
        }
        h.disconnect();
        return new JSONObject(out.toString("UTF-8"));
    }

    @SuppressWarnings("deprecation")
    static void show(Context c, String origin, JSONObject m) {
        String path = m.optString("url", "/");
        if (!path.startsWith("/")) path = "/";
        Intent open = new Intent(c, MainActivity.class).setAction(Intent.ACTION_VIEW).setData(Uri.parse(origin + path.substring(1)))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int id = (int) (m.optLong("seq", 0) % Integer.MAX_VALUE);
        PendingIntent tap = PendingIntent.getActivity(c, id, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification.Builder b = new Notification.Builder(c)
            .setSmallIcon(R.drawable.ic_notify)
            .setContentTitle(m.optString("title", "Super Agent"))
            .setContentText(m.optString("body", ""))
            .setStyle(new Notification.BigTextStyle().bigText(m.optString("body", "")))
            .setAutoCancel(true)
            .setContentIntent(tap);
        if (Build.VERSION.SDK_INT >= 26) {
            try { Notification.Builder.class.getMethod("setChannelId", String.class).invoke(b, CHANNEL); } catch (Exception e) { /* older */ }
        }
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        String tag = m.optString("tag", "");
        nm.notify(tag.isEmpty() ? null : tag, tag.isEmpty() ? id : 0, b.build());
    }
}
