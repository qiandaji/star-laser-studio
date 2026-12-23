(function () {
  'use strict';

  var native = window.AndroidNative;
  if (!native) return;

  try {
    var savedScheme = window.localStorage.getItem('star.scheme') || 'dark';
    if (/^(default|dark|cad|blue-laser|red-laser)$/.test(savedScheme) && document.body) {
      document.body.dataset.scheme = savedScheme;
    }
  } catch (e) {}

  var pending = new Map();
  var seq = 0;

  function call(method, args) {
    return new Promise(function (resolve, reject) {
      var id = 'r' + (++seq) + '_' + Date.now().toString(36);
      pending.set(id, { resolve: resolve, reject: reject });
      try {
        native.invoke(id, method, JSON.stringify(args === undefined ? {} : args));
      } catch (e) {
        pending.delete(id);
        reject(e);
      }
    });
  }

  window.__lnResolve = function (id, jsonStr) {
    var p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    try {
      p.resolve(JSON.parse(jsonStr));
    } catch (e) {
      p.reject(e);
    }
  };

  window.__lnReject = function (id, message) {
    var p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    p.reject(new Error(message || '原生调用失败'));
  };

  var listeners = { data: [], close: [], error: [] };
  var channelKeys = {
    'serial:data': 'data',
    'serial:close': 'close',
    'serial:error': 'error'
  };

  window.__lnEvent = function (channel, payloadStr) {
    var key = channelKeys[channel];
    if (!key) return;
    var payload;
    try {
      payload = JSON.parse(payloadStr);
    } catch (e) {
      payload = null;
    }
    listeners[key].slice().forEach(function (cb) {
      try {
        cb(payload);
      } catch (e) {
        console.error(e);
      }
    });
  };

  function subscribe(key, cb) {
    if (typeof cb !== 'function') throw new TypeError('回调必须为函数');
    listeners[key].push(cb);
    var active = true;
    return function () {
      if (!active) return;
      active = false;
      var i = listeners[key].indexOf(cb);
      if (i >= 0) listeners[key].splice(i, 1);
    };
  }

  window.laserAPI = {
    app: {
      info: function () { return call('app.info', {}); }
    },
    serial: {
      list: function () { return call('serial.list', {}); },
      open: function (args) { return call('serial.open', args || {}); },
      close: function () { return call('serial.close', {}); },
      write: function (payload) { return call('serial.write', payload || {}); },
      onData: function (cb) { return subscribe('data', cb); },
      onClose: function (cb) { return subscribe('close', cb); },
      onError: function (cb) { return subscribe('error', cb); }
    },
    dialog: {
      openImage: function () { return call('dialog.openImage', {}); },
      openGcode: function () { return call('dialog.openGcode', {}); },
      openSvg: function () { return call('dialog.openSvg', {}); },
      saveGcode: function (args) { return call('dialog.saveGcode', args || {}); }
    },
    projects: {
      list: function () { return call('projects.list', {}); },
      get: function (args) { return call('projects.get', args || {}); },
      save: function (args) { return call('projects.save', args || {}); },
      'delete': function (args) { return call('projects.delete', args || {}); },
      setFavorite: function (args) { return call('projects.setFavorite', args || {}); },
      export: function (args) { return call('projects.export', args || {}); },
      import: function () { return call('projects.import', {}); }
    },
    fonts: {
      list: function () { return call('fonts.list', {}); },
      shape: function (args) { return call('fonts.shape', args || {}); },
      importFont: function () { return call('fonts.importFont', {}); },
      removeFont: function (args) { return call('fonts.removeFont', args || {}); }
    },
    settings: {
      get: function () { return call('settings.get', {}); },
      save: function (args) { return call('settings.save', args || {}); }
    },
    android: {
      isAndroid: true,
      openBluetoothSettings: function () { return call('android.openBluetoothSettings', {}); },
      setChrome: function (color) { return call('ui.setChrome', { color: color || '' }); }
    }
  };
})();
