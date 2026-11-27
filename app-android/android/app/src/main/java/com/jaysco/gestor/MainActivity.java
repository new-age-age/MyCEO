package com.jaysco.gestor;

import android.Manifest;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.view.WindowManager;
import com.getcapacitor.BridgeActivity;

// Jay's Co.: abre o Gestor (página do PC). Mantém a tela ligada durante a conversa
// e pede a permissão de microfone logo de início (a página usa getUserMedia).
public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{ Manifest.permission.RECORD_AUDIO }, 7);
        }
        // a página do Gestor precisa tocar o áudio de resposta sem novo toque na tela
        getBridge().getWebView().getSettings().setMediaPlaybackRequiresUserGesture(false);
    }
}
