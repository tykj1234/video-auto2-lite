package com.videoauto2.mobile;

import android.os.Bundle;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(ApkInstallerPlugin.class);
        registerPlugin(LocalTranscribePlugin.class);
        registerPlugin(KeepAlivePlugin.class);
        registerPlugin(FileOpenPlugin.class);
        registerPlugin(LogExportPlugin.class);
        registerPlugin(SaveImagePlugin.class);
        super.onCreate(savedInstanceState);
        // 系统返回键/侧滑返回优先交给前端处理：二级页返回、Tab 页回首页；
        // 前端返回 false 时再走系统默认（最小化 App）。
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                WebView webView = getBridge() != null ? getBridge().getWebView() : null;
                if (webView == null) {
                    fallbackBack();
                    return;
                }
                webView.evaluateJavascript(
                    "(function(){try{return window.__wolongHandleBack ? window.__wolongHandleBack() : false;}catch(e){return false;}})()",
                    value -> {
                        if ("true".equals(value)) return;
                        fallbackBack();
                    }
                );
            }

            private void fallbackBack() {
                setEnabled(false);
                getOnBackPressedDispatcher().onBackPressed();
                setEnabled(true);
            }
        });
    }
}
