package com.superagent.app;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ContentValues;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.provider.MediaStore;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.io.IOException;
import java.io.InputStream;
import java.util.Arrays;

/**
 * The whole app: one WebView.
 *
 * The first time (and whenever the computer forgets this phone) it shows its own page, setup.html, served from the app's assets
 * under https://appassets.androidplatform.net so the camera may be used there: scan the QR code the computer shows under
 * 「设置 → 手机」, or paste the address. After that it opens the computer's phone page (desktop/src/mobile/) straight away; the page
 * keeps its own token and its last progress, exactly as in a phone browser.
 *
 * One QR code, every address: the computer's page tells the app each address the computer can be reached at (remember()), the
 * best first, and which of them this phone is signed in at. When the one it opens does not answer (away from home, the router
 * gave the computer a new address), the app tries the next one it is signed in at before it shows 「连不上你的电脑」.
 *
 * Nothing here talks to the computer itself; the shell only remembers which computer (scheme://host:port) to open.
 */
public class MainActivity extends Activity {
    static final String ASSETS = "appassets.androidplatform.net";
    static final String SETUP = "https://" + ASSETS + "/setup.html";
    static final int CAMERA_ASK = 1;
    static final int NOTIFY_ASK = 2;
    static final int FILES_ASK = 3;

    WebView web;
    SharedPreferences prefs;
    PermissionRequest waitingCamera;
    ValueCallback<Uri[]> waitingFiles;   // the page's 「＋」, until the person has picked (or not)
    Uri photo;                            // where the camera puts the picture taken from there

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        prefs = getSharedPreferences("shell", MODE_PRIVATE);
        web = new WebView(this);
        web.setBackgroundColor(getResources().getColor(R.color.paper, getTheme()));
        setContentView(web);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);            // the page keeps its token and last progress in localStorage
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);   // the camera preview on setup.html
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setUserAgentString(s.getUserAgentString() + " SuperAgentAndroid");

        web.addJavascriptInterface(new Shell(), "SuperAgentShell");
        web.setWebViewClient(new Client());
        web.setWebChromeClient(new Chrome());

        if (prefs.getBoolean("notify", false)) InboxJob.schedule(this);
        String tapped = tapped(getIntent());
        if (tapped != null) { web.loadUrl(tapped); return; }
        if (saved != null && web.restoreState(saved) != null) return;
        String home = prefs.getString("home", null);
        web.loadUrl(home != null ? home : SETUP);
    }

    /** A tapped notification (InboxJob): the request it is about, at an address this phone is signed in at; otherwise null. */
    String tapped(Intent intent) {
        if (intent == null || intent.getData() == null || !Intent.ACTION_VIEW.equals(intent.getAction())) return null;
        String url = intent.getData().toString();
        return isHome(url) ? url : null;
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        String url = tapped(intent);
        if (url != null) web.loadUrl(url);
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    @Override
    public void onBackPressed() {
        if (web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    @Override
    protected void onPause() { super.onPause(); web.onPause(); }

    @Override
    protected void onResume() { super.onResume(); web.onResume(); LiveTick.soon(this); }   // 灵动岛: look now, then every minute while work goes on

    @Override
    protected void onDestroy() { web.destroy(); super.onDestroy(); }

    String home() { return prefs.getString("home", null); }

    /** The computer's addresses this phone is signed in at, the one that worked last first ("homes", one origin per line). */
    java.util.List<String> homes() {
        java.util.List<String> list = new java.util.ArrayList<>();
        String h = home();
        if (h != null) list.add(h);
        for (String x : prefs.getString("homes", "").split("\n")) if (!x.isEmpty() && !list.contains(x)) list.add(x);
        return list;
    }

    /** Every address the computer said it has (where the page may move to), one origin per line. */
    boolean known(String url) {
        String origin = originOf(url);
        if (origin == null) return false;
        for (String x : prefs.getString("known", "").split("\n")) if (origin.equals(x)) return true;
        return homes().contains(origin);
    }

    static String originOf(String url) {
        if (url == null) return null;
        Uri u = Uri.parse(url.trim());
        String scheme = u.getScheme();
        if (!("http".equals(scheme) || "https".equals(scheme)) || u.getHost() == null || u.getHost().isEmpty()) return null;
        return scheme + "://" + u.getHost() + (u.getPort() > 0 ? ":" + u.getPort() : "") + "/";
    }

    /** Which address to try after `failed` did not answer: the next one signed in at, not tried since the last success. */
    java.util.Set<String> triedNow = new java.util.HashSet<>();

    static boolean isAssets(String url) {
        if (url == null) return false;
        Uri u = Uri.parse(url);
        return "https".equals(u.getScheme()) && ASSETS.equals(u.getHost());
    }

    boolean isHome(String url) {
        String origin = originOf(url);
        return origin != null && homes().contains(origin);
    }

    void openSetup(String why) {
        String url = SETUP + (why == null || why.isEmpty() ? "" : "#" + Uri.encode(why));
        web.clearHistory();
        web.loadUrl(url);
    }

    /** What setup.html (and, for 「重新连接」, the computer's page) may ask of the app. Calls arrive off the UI thread. */
    class Shell {
        /** setup.html only: remember this computer and open its page (with the one-time #pair= code, if the QR code had one). */
        @JavascriptInterface
        public void connect(final String address) {
            runOnUiThread(new Runnable() { public void run() {
                if (!isAssets(web.getUrl())) return;
                Uri u = Uri.parse(address == null ? "" : address.trim());
                String scheme = u.getScheme();
                if (!("http".equals(scheme) || "https".equals(scheme)) || u.getHost() == null || u.getHost().isEmpty()) return;
                String home = scheme + "://" + u.getHost() + (u.getPort() > 0 ? ":" + u.getPort() : "") + "/";
                // a new QR code: a new start (another computer, or this one after 断开)
                prefs.edit().putString("home", home).putString("homes", "").putString("known", "").remove("seq").apply();
                String fragment = u.getFragment();
                web.clearHistory();
                web.loadUrl(home + (fragment != null && !fragment.isEmpty() ? "#" + fragment : ""));
            }});
        }

        /** setup.html only: the computer remembered last time, or "" (so the page can offer 「重试」). */
        @JavascriptInterface
        public String saved() {
            String h = home();
            return h == null ? "" : h;
        }

        /** setup.html only: try the remembered computer again. */
        @JavascriptInterface
        public void retry() {
            runOnUiThread(new Runnable() { public void run() {
                String h = home();
                if (isAssets(web.getUrl()) && h != null) web.loadUrl(h);
            }});
        }

        /** The computer's page, when it shows its own 「连上你的电脑」: the phone needs a new QR code, so show the app's scanner. */
        /**
         * The computer's page, once it is signed in here: `here` works for this phone; `list` is every address the computer has
         * (JSON array of origins, the best first). The page may move to one of those; the app opens `here` first next time.
         */
        @JavascriptInterface
        public void remember(final String here, final String list) {
            runOnUiThread(new Runnable() { public void run() {
                String at = originOf(web.getUrl()), origin = originOf(here);
                if (at == null || !at.equals(origin) || !known(at)) return;
                StringBuilder all = new StringBuilder();
                try {
                    org.json.JSONArray a = new org.json.JSONArray(list == null ? "[]" : list);
                    for (int i = 0; i < a.length() && i < 6; i++) {
                        String o = originOf(a.optString(i, ""));
                        if (o != null) all.append(o).append('\n');
                    }
                } catch (org.json.JSONException e) { /* keep what was known */ }
                java.util.List<String> homes = homes();
                homes.remove(at);
                homes.add(0, at);
                StringBuilder h = new StringBuilder();
                for (int i = 1; i < homes.size() && i < 6; i++) h.append(homes.get(i)).append('\n');
                SharedPreferences.Editor e = prefs.edit().putString("home", at).putString("homes", h.toString());
                if (all.length() > 0) e.putString("known", all.toString());
                e.apply();
                triedNow.clear();
            }});
        }

        /**
         * The computer's page: 「有事等你时通知我」 was pressed (or the page checks in again): this address's token, so the app can ask
         * the computer what it told since `seq` (InboxJob). Android 13+ asks for permission to show notifications the first time.
         */
        @JavascriptInterface
        public void notifyOn(final String here, final String token, final long seq) {
            runOnUiThread(new Runnable() { public void run() {
                String at = originOf(web.getUrl());
                if (at == null || !at.equals(originOf(here)) || !isHome(at) || token == null || !token.matches("[A-Za-z0-9_-]{20,100}")) return;
                SharedPreferences.Editor e = prefs.edit().putBoolean("notify", true).putString("token:" + at, token);
                if (!prefs.contains("seq")) e.putLong("seq", Math.max(seq, 0));
                e.apply();
                if (android.os.Build.VERSION.SDK_INT >= 33 && checkSelfPermission("android.permission.POST_NOTIFICATIONS") != PackageManager.PERMISSION_GRANTED)
                    requestPermissions(new String[] { "android.permission.POST_NOTIFICATIONS" }, NOTIFY_ASK);
                InboxJob.schedule(MainActivity.this);
                LiveTick.soon(MainActivity.this);
            }});
        }

        /** Whether the app's notifications are on (the page shows 「有事等你时通知我」 only while they are not). */
        @JavascriptInterface
        public boolean notifying() { return prefs.getBoolean("notify", false); }

        @JavascriptInterface
        public void needPair(final String words) {
            runOnUiThread(new Runnable() { public void run() {
                if (isHome(web.getUrl())) openSetup(words);
            }});
        }
    }

    class Client extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
            Uri u = req.getUrl();
            if (!"https".equals(u.getScheme()) || !ASSETS.equals(u.getHost())) return null;
            String path = u.getPath() == null ? "" : u.getPath().replaceFirst("^/+", "");
            if (path.isEmpty() || path.contains("..")) path = "setup.html";
            try {
                InputStream in = getAssets().open(path);
                return new WebResourceResponse(mime(path), "utf-8", in);
            } catch (IOException e) {
                return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", null, null);
            }
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, String url) {   // the String form: built against API 23
            if (isAssets(url) || isHome(url) || known(url)) return false;   // the page moving to another of the computer's addresses
            // anything else (a link out of the page) opens in the phone's browser
            try { startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url))); } catch (ActivityNotFoundException e) { /* nothing can open it */ }
            return true;
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError error) {
            // the computer is off, asleep or on another network, and the page was never saved on this phone
            if (!req.isForMainFrame() || isAssets(req.getUrl().toString())) return;
            // this address does not answer: the next one this phone is signed in at, then 「连不上你的电脑」
            String failed = originOf(req.getUrl().toString());
            if (failed != null) triedNow.add(failed);
            for (String h : homes()) if (!triedNow.contains(h)) { triedNow.add(h); view.loadUrl(h); return; }
            triedNow.clear();
            openSetup("offline");
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            if (!isHome(url)) return;
            // when the computer's page falls back to 「连上你的电脑」 (this phone was forgotten, or the QR code was old),
            // hand over to the app's scanner with the page's own words
            view.evaluateJavascript(
                "(function(){if(window.__saShell)return;window.__saShell=1;var p=document.getElementById('pair');if(!p)return;" +
                "var t=0;function c(){clearTimeout(t);t=setTimeout(function(){if(!p.hidden&&!p.classList.contains('busy')){" +
                "var w=document.getElementById('pair-words');SuperAgentShell.needPair((w&&w.textContent)||'');}},350);}" +
                "new MutationObserver(c).observe(p,{attributes:true,attributeFilter:['hidden','class']});c();})()", null);
        }
    }

    class Chrome extends WebChromeClient {
        /** 「＋」 in the page's box: photos, recordings and files from the phone, or a picture taken now. The page checks the kinds. */
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> done, FileChooserParams params) {
            if (waitingFiles != null) waitingFiles.onReceiveValue(null);
            waitingFiles = done;
            Intent pick = new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*");
            pick.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
            Intent chooser = Intent.createChooser(pick, null);
            Intent camera = cameraIntent();
            if (camera != null) chooser.putExtra(Intent.EXTRA_INITIAL_INTENTS, new Intent[] { camera });
            try { startActivityForResult(chooser, FILES_ASK); } catch (ActivityNotFoundException e) { givePicked(null); }
            return true;
        }

        @Override
        public void onPermissionRequest(final PermissionRequest req) {
            runOnUiThread(new Runnable() { public void run() {
                boolean camera = Arrays.asList(req.getResources()).contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE);
                if (!camera || !ASSETS.equals(req.getOrigin().getHost())) { req.deny(); return; }
                if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                    req.grant(new String[] { PermissionRequest.RESOURCE_VIDEO_CAPTURE });
                    return;
                }
                waitingCamera = req;
                requestPermissions(new String[] { Manifest.permission.CAMERA }, CAMERA_ASK);
            }});
        }
    }

    /** The phone's camera, writing into the gallery. Android 10+ (no storage permission needed there), once the camera is allowed. */
    Intent cameraIntent() {
        photo = null;
        if (android.os.Build.VERSION.SDK_INT < 29 || checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) return null;
        try {
            ContentValues v = new ContentValues();
            v.put(MediaStore.MediaColumns.DISPLAY_NAME, "photo-" + System.currentTimeMillis() + ".jpg");
            v.put(MediaStore.MediaColumns.MIME_TYPE, "image/jpeg");
            photo = getContentResolver().insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, v);
        } catch (RuntimeException e) { return null; }
        if (photo == null) return null;
        return new Intent(MediaStore.ACTION_IMAGE_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT, photo)
            .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
    }

    void givePicked(Uri[] picked) {
        // no picture was taken: the empty place made for it in the gallery goes again
        if (photo != null && (picked == null || !Arrays.asList(picked).contains(photo))) {
            try { getContentResolver().delete(photo, null, null); } catch (RuntimeException e) { /* it stays, empty */ }
        }
        photo = null;
        if (waitingFiles != null) waitingFiles.onReceiveValue(picked);
        waitingFiles = null;
    }

    @Override
    protected void onActivityResult(int code, int result, Intent data) {
        if (code != FILES_ASK) { super.onActivityResult(code, result, data); return; }
        Uri[] picked = null;
        if (result == RESULT_OK) {
            if (data != null && data.getClipData() != null && data.getClipData().getItemCount() > 0) {
                picked = new Uri[data.getClipData().getItemCount()];
                for (int i = 0; i < picked.length; i++) picked[i] = data.getClipData().getItemAt(i).getUri();
            } else if (data != null && data.getData() != null) picked = new Uri[] { data.getData() };
            else if (photo != null) picked = new Uri[] { photo };
        }
        givePicked(picked);
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        if (code != CAMERA_ASK || waitingCamera == null) return;   // NOTIFY_ASK: nothing to do, Android remembers the answer
        if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED)
            waitingCamera.grant(new String[] { PermissionRequest.RESOURCE_VIDEO_CAPTURE });
        else waitingCamera.deny();
        waitingCamera = null;
    }

    static String mime(String path) {
        if (path.endsWith(".html")) return "text/html";
        if (path.endsWith(".js")) return "text/javascript";
        if (path.endsWith(".css")) return "text/css";
        if (path.endsWith(".svg")) return "image/svg+xml";
        if (path.endsWith(".png")) return "image/png";
        return "application/octet-stream";
    }
}
