package com.starlaser.studio

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.OpenableColumns
import android.provider.Settings
import android.text.InputType
import android.util.Log
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.webkit.JsPromptResult
import android.webkit.JsResult
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.EditText
import android.widget.FrameLayout
import java.io.File
import java.io.IOException

class MainActivity : Activity() {

    companion object {
        private const val TAG = "StarLaser"
        private const val RC_PERMISSIONS = 4001
        private const val RC_DOC_BASE = 4100
    }

    private lateinit var webView: WebView
    private lateinit var rootView: FrameLayout
    lateinit var bridge: JsBridge
        private set

    private var nextRequestCode = RC_DOC_BASE
    private val pendingDocs = HashMap<Int, (Uri?, String?) -> Unit>()
    private val pendingPermissions = ArrayList<(Boolean) -> Unit>()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val bg = Color.parseColor("#1b1d21")
        if (Build.VERSION.SDK_INT >= 30) {
            window.setDecorFitsSystemWindows(false)
            window.statusBarColor = Color.TRANSPARENT
            window.navigationBarColor = Color.TRANSPARENT
            window.isNavigationBarContrastEnforced = false
        } else {
            window.statusBarColor = bg
            window.navigationBarColor = bg
            applyBarsAppearance(false)
        }

        rootView = FrameLayout(this)
        rootView.setBackgroundColor(bg)
        webView = WebView(this)
        webView.setBackgroundColor(bg)
        rootView.addView(webView, FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        setContentView(rootView)

        if (Build.VERSION.SDK_INT >= 30) {
            rootView.post { applyBarsAppearance(false) }
            rootView.setOnApplyWindowInsetsListener { v, insets ->
                val bars = insets.getInsets(
                    WindowInsets.Type.systemBars() or WindowInsets.Type.ime() or WindowInsets.Type.displayCutout()
                )
                v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
                WindowInsets.CONSUMED
            }
            rootView.post { rootView.requestApplyInsets() }
        }

        if (BuildConfig.DEBUG) {
            WebView.setWebContentsDebuggingEnabled(true)
        }

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = true
            allowContentAccess = true
            databaseEnabled = true
            textZoom = 100
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
            javaScriptCanOpenWindowsAutomatically = false
            mediaPlaybackRequiresUserGesture = false
            cacheMode = WebSettings.LOAD_DEFAULT
        }
        webView.overScrollMode = View.OVER_SCROLL_NEVER
        webView.isVerticalScrollBarEnabled = false
        webView.isHorizontalScrollBarEnabled = false

        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val url = request?.url?.toString() ?: return false
                if (url.startsWith("file://") || url.startsWith("about:")) return false
                if (url.startsWith("http://") || url.startsWith("https://")) {
                    try {
                        startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
                    } catch (e: ActivityNotFoundException) {
                        Log.w(TAG, "no browser for $url")
                    }
                }
                return true
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                Log.i(TAG, "page finished: $url")
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onConsoleMessage(consoleMessage: android.webkit.ConsoleMessage?): Boolean {
                val m = consoleMessage ?: return false
                Log.i(TAG, "[js] ${m.message()} (${m.sourceId()}:${m.lineNumber()})")
                return true
            }

            override fun onJsAlert(view: WebView?, url: String?, message: String?, result: JsResult?): Boolean {
                val r = result ?: return false
                try {
                    AlertDialog.Builder(this@MainActivity)
                        .setTitle(getString(R.string.app_name))
                        .setMessage(message ?: "")
                        .setPositiveButton(android.R.string.ok) { _, _ -> r.confirm() }
                        .setOnCancelListener { r.cancel() }
                        .show()
                } catch (t: Throwable) {
                    r.cancel()
                }
                return true
            }

            override fun onJsConfirm(view: WebView?, url: String?, message: String?, result: JsResult?): Boolean {
                val r = result ?: return false
                try {
                    AlertDialog.Builder(this@MainActivity)
                        .setTitle(getString(R.string.app_name))
                        .setMessage(message ?: "")
                        .setPositiveButton(android.R.string.ok) { _, _ -> r.confirm() }
                        .setNegativeButton(android.R.string.cancel) { _, _ -> r.cancel() }
                        .setOnCancelListener { r.cancel() }
                        .show()
                } catch (t: Throwable) {
                    r.cancel()
                }
                return true
            }

            override fun onJsPrompt(
                view: WebView?, url: String?, message: String?, defaultValue: String?, result: JsPromptResult?
            ): Boolean {
                val r = result ?: return false
                try {
                    val density = resources.displayMetrics.density
                    val edit = EditText(this@MainActivity).apply {
                        inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE
                        setText(defaultValue ?: "")
                        setSelection(text.length)
                        setSingleLine(false)
                    }
                    val container = FrameLayout(this@MainActivity)
                    val pad = (16 * density).toInt()
                    container.setPadding(pad, pad / 2, pad, 0)
                    container.addView(edit, FrameLayout.LayoutParams(
                        FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT))
                    AlertDialog.Builder(this@MainActivity)
                        .setTitle(message ?: "")
                        .setView(container)
                        .setPositiveButton(android.R.string.ok) { _, _ -> r.confirm(edit.text?.toString() ?: "") }
                        .setNegativeButton(android.R.string.cancel) { _, _ -> r.cancel() }
                        .setOnCancelListener { r.cancel() }
                        .show()
                } catch (t: Throwable) {
                    r.cancel()
                }
                return true
            }

            override fun onShowFileChooser(
                view: WebView?, filePathCallback: ValueCallback<Array<Uri>>?, fileChooserParams: FileChooserParams?
            ): Boolean {
                val cb = filePathCallback ?: return false
                val accept = fileChooserParams?.acceptTypes?.filter { it.isNotBlank() } ?: emptyList()
                val mimes = if (accept.isNotEmpty() && accept.all { it.contains("/") && !it.startsWith("*") }) {
                    accept.toTypedArray()
                } else {
                    arrayOf("*/*")
                }
                startOpenDocument(mimes) { uri, _ ->
                    cb.onReceiveValue(if (uri != null) arrayOf(uri) else null)
                }
                return true
            }
        }

        val appContext = applicationContext
        val storageDir = filesDir
        bridge = JsBridge(
            this,
            webView,
            FontService(appContext),
            ProjectStore(storageDir),
            SettingsStore(File(storageDir, "settings.json")),
            BluetoothSppService(appContext)
        )
        webView.addJavascriptInterface(bridge, "AndroidNative")
        webView.loadUrl("file:///android_asset/renderer/index.html")
    }

    override fun onDestroy() {
        try {
            bridge.shutdown()
        } catch (t: Throwable) {
            Log.w(TAG, "shutdown failed", t)
        }
        try {
            webView.removeJavascriptInterface("AndroidNative")
            webView.destroy()
        } catch (t: Throwable) {
            Log.w(TAG, "webview destroy failed", t)
        }
        super.onDestroy()
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        // Never finish the activity from Back: an engraving job may be streaming.
        moveTaskToBack(true)
    }

    fun setChrome(colorHex: String) {
        val c = try {
            Color.parseColor(colorHex)
        } catch (_: Throwable) {
            return
        }
        val lum = (0.299 * Color.red(c) + 0.587 * Color.green(c) + 0.114 * Color.blue(c)) / 255.0
        val darkIcons = lum > 0.55
        runOnUiThread {
            try {
                rootView.setBackgroundColor(c)
                webView.setBackgroundColor(c)
                if (Build.VERSION.SDK_INT < 30) {
                    window.statusBarColor = c
                    window.navigationBarColor = c
                }
                applyBarsAppearance(darkIcons)
            } catch (_: Throwable) {
            }
        }
    }

    @Suppress("DEPRECATION")
    private fun applyBarsAppearance(darkIcons: Boolean) {
        if (Build.VERSION.SDK_INT >= 30) {
            rootView.post {
                try {
                    val mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or
                        WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
                    window.decorView.windowInsetsController?.setSystemBarsAppearance(
                        if (darkIcons) mask else 0, mask
                    )
                } catch (_: Throwable) {
                }
            }
        } else {
            try {
                var flags = window.decorView.systemUiVisibility
                flags = if (darkIcons) {
                    flags or View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
                } else {
                    flags and View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR.inv()
                }
                window.decorView.systemUiVisibility = flags
            } catch (_: Throwable) {
            }
        }
    }

    fun setKeepScreenOnUi(on: Boolean) {
        runOnUiThread {
            if (on) {
                window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            } else {
                window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            }
        }
    }

    // ---------------------------------------------------------------- permissions

    fun ensureBluetoothPermission(cb: (Boolean) -> Unit) {
        runOnUiThread {
            if (Build.VERSION.SDK_INT < 31) {
                cb(true)
                return@runOnUiThread
            }
            val perm = Manifest.permission.BLUETOOTH_CONNECT
            if (checkSelfPermission(perm) == PackageManager.PERMISSION_GRANTED) {
                cb(true)
                return@runOnUiThread
            }
            pendingPermissions.add(cb)
            if (pendingPermissions.size == 1) {
                try {
                    requestPermissions(arrayOf(perm), RC_PERMISSIONS)
                } catch (t: Throwable) {
                    val cbs = pendingPermissions.toList()
                    pendingPermissions.clear()
                    cbs.forEach { it(false) }
                }
            }
        }
    }

    override fun onRequestPermissionsResult(
        requestCode: Int, permissions: Array<out String>, grantResults: IntArray
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == RC_PERMISSIONS) {
            val ok = grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED
            val cbs = pendingPermissions.toList()
            pendingPermissions.clear()
            cbs.forEach { it(ok) }
        }
    }

    // ---------------------------------------------------------------- SAF dialogs

    fun startOpenDocument(mimeTypes: Array<String>, cb: (Uri?, String?) -> Unit) {
        runOnUiThread {
            val code = nextRequestCode++
            pendingDocs[code] = cb
            try {
                val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    if (mimeTypes.size == 1) {
                        type = mimeTypes[0]
                    } else {
                        type = "*/*"
                        putExtra(Intent.EXTRA_MIME_TYPES, mimeTypes)
                    }
                }
                startActivityForResult(intent, code)
            } catch (t: Throwable) {
                pendingDocs.remove(code)
                cb(null, "无法打开系统文件选择器：" + (t.message ?: ""))
            }
        }
    }

    fun startCreateDocument(suggestedName: String, mimeType: String, cb: (Uri?, String?) -> Unit) {
        runOnUiThread {
            val code = nextRequestCode++
            pendingDocs[code] = cb
            try {
                val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = mimeType
                    putExtra(Intent.EXTRA_TITLE, suggestedName)
                }
                startActivityForResult(intent, code)
            } catch (t: Throwable) {
                pendingDocs.remove(code)
                cb(null, "无法打开系统文件选择器：" + (t.message ?: ""))
            }
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        val cb = pendingDocs.remove(requestCode) ?: return
        if (resultCode != RESULT_OK) {
            cb(null, null)
            return
        }
        val uri = data?.data
        if (uri == null) {
            cb(null, "未选择文件")
            return
        }
        cb(uri, null)
    }

    // ---------------------------------------------------------------- file helpers

    fun displayNameOf(uri: Uri): String {
        var name: String? = null
        try {
            contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
                if (c.moveToFirst()) {
                    val idx = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    if (idx >= 0) name = c.getString(idx)
                }
            }
        } catch (_: Throwable) {
        }
        if (name.isNullOrBlank()) {
            name = uri.lastPathSegment?.substringAfterLast('/')
        }
        return name?.takeIf { it.isNotBlank() } ?: "file"
    }

    fun mimeTypeOf(uri: Uri): String? = try {
        contentResolver.getType(uri)
    } catch (_: Throwable) {
        null
    }

    fun readBytes(uri: Uri): ByteArray {
        val stream = contentResolver.openInputStream(uri) ?: throw IOException("无法读取所选文件")
        return stream.use { it.readBytes() }
    }

    fun writeBytes(uri: Uri, bytes: ByteArray) {
        var out = try {
            contentResolver.openOutputStream(uri, "wt")
        } catch (_: Throwable) {
            null
        }
        if (out == null) out = contentResolver.openOutputStream(uri, "w")
        if (out == null) throw IOException("无法写入所选文件")
        out.use {
            it.write(bytes)
            it.flush()
        }
    }

    // ---------------------------------------------------------------- misc

    fun openSystemBluetoothSettings() {
        runOnUiThread {
            try {
                startActivity(Intent(Settings.ACTION_BLUETOOTH_SETTINGS))
            } catch (t: Throwable) {
                try {
                    startActivity(Intent(Settings.ACTION_SETTINGS))
                } catch (_: Throwable) {
                }
            }
        }
    }
}
