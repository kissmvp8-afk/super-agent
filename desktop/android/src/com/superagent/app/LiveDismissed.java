package com.superagent.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * A Live Update swiped away (LiveUpdates.build's delete intent): do not put it back every minute. It comes back only when it
 * says something new (another stage, waiting on you, done).
 */
public class LiveDismissed extends BroadcastReceiver {
    @Override
    public void onReceive(Context c, Intent i) {
        String slug = i.getStringExtra("id"), mark = i.getStringExtra("mark");
        if (slug == null || mark == null || !slug.matches("sa-[0-9a-f]{20}")) return;
        InboxJob.prefs(c).edit().putString("live:mute:" + slug, mark).apply();
    }
}
