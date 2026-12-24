package com.superagent.app;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.SystemClock;

/**
 * Keeps the Live Updates fresh while something is in progress (LiveUpdates): after each look that found a task in progress or
 * waiting, it looks again in about a minute (an inexact, non-waking alarm: with the screen off it waits until the phone wakes, so
 * it costs no battery while nobody can see the island). Once nothing is in progress it stops; InboxJob looks about every 15
 * minutes and starts it again, and so does opening the app. No foreground service: built against API 23, the app cannot declare
 * the service type Android 14 asks for, and Android 12+ would not let it start one from the background anyway.
 */
public class LiveTick extends BroadcastReceiver {
    static final long EVERY = 60 * 1000L;
    static final long WINDOW = 30 * 1000L;

    @Override
    public void onReceive(Context c, Intent i) {
        final Context app = c.getApplicationContext();
        final PendingResult done = goAsync();
        new Thread(new Runnable() { public void run() {
            try { now(app, true); } finally { done.finish(); }
        }}, "live-updates").start();
    }

    /**
     * Look now (on this thread), and again in about a minute if something is in progress or waiting. inbox: also ask what the
     * computer has told since last time, after the look, so what already waits on a Live Update rings there (LiveUpdates.ring).
     */
    static void now(Context c, boolean inbox) {
        synchronized (LiveTick.class) {
            LiveUpdates.Look look = LiveUpdates.look(c);
            LiveUpdates.finish(c, look);
            if (inbox) try { InboxJob.check(c, look); } catch (Exception e) { /* next time */ }
            if (look.first != 0) next(c);
        }
    }

    /** Look on a thread of its own (from the app in front, or when its notifications were just turned on). */
    static void soon(final Context c) {
        if (!InboxJob.prefs(c).getBoolean("notify", false)) return;
        final Context app = c.getApplicationContext();
        new Thread(new Runnable() { public void run() { now(app, false); } }, "live-updates").start();
    }

    static void next(Context c) {
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        PendingIntent tick = PendingIntent.getBroadcast(c, 9, new Intent(c, LiveTick.class),
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        am.setWindow(AlarmManager.ELAPSED_REALTIME, SystemClock.elapsedRealtime() + EVERY, WINDOW, tick);
    }
}
