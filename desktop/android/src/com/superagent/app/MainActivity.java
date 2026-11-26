package com.superagent.app;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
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
 * 「用手机连接」, or paste the address. After that it opens the computer's phone page (desktop/src/mobile/) straight away; the page
 * keeps its own token and its last progress, exactly as in a phone browser.
 *
 * Nothing here talks to the computer itself; the shell only remembers which computer (scheme://host:port) to open.
 */
public class MainActivity extends Activity {
    static final String ASSETS = "appassets.androidplatform.net";
    static final String SETUP = "https://" + ASSETS + "/setup.html";
    static final int CAMERA_ASK = 1;

    WebView web;
    SharedPreferences prefs;
    PermissionRequest waitingCamera;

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

        if (saved != null && web.restoreState(saved) != null) return;
        String home = prefs.getString("home", null);
        web.loadUrl(home != null ? home : SETUP);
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
    protected void onResume() { super.onResume(); web.onResume(); }

    @Override
    protected void onDestroy() { web.destroy(); super.onDestroy(); }

    String home() { return prefs.getString("home", null); }

    static boolean isAssets(String url) {
        if (url == null) return false;
        Uri u = Uri.parse(url);
        return "https".equals(u.getScheme()) && ASSETS.equals(u.getHost());
    }

    boolean isHome(String url) {
        String home = home();
        if (url == null || home == null) return false;
        Uri a = Uri.parse(url), b = Uri.parse(home);
        return a.getScheme() != null && a.getScheme().equals(b.getScheme()) && a.getHost() != null && a.getHost().equals(b.getHost())
            && a.getPort() == b.getPort();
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
                prefs.edit().putString("home", home).apply();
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
            if (isAssets(url) || isHome(url)) return false;
            // anything else (a link out of the page) opens in the phone's browser
            try { startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url))); } catch (ActivityNotFoundException e) { /* nothing can open it */ }
            return true;
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError error) {
            // the computer is off, asleep or on another network, and the page was never saved on this phone
            if (req.isForMainFrame() && !isAssets(req.getUrl().toString())) openSetup("offline");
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

    @Override
    public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        if (code != CAMERA_ASK || waitingCamera == null) return;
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
