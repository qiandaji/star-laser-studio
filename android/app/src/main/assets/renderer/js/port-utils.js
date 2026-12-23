(function (root, factory) {
  const mod = factory(root);
  if (typeof module === 'object' && module.exports) { module.exports = mod; }
  else { root.SL = root.SL || {}; Object.assign(root.SL, mod); }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  const KIND_LABEL = {
    mock: '模拟 GRBL（无需硬件）',
    usb: 'USB 串口',
    bt: '蓝牙串口（虚拟）',
    debug: '系统调试串口（请勿选择）',
    serial: '串口'
  };

  function pathOf(p) { return typeof p === 'string' ? p : ((p && p.path) || ''); }

  function isAndroid() { return !!(root.laserAPI && root.laserAPI.android); }

  function kindOf(p) {
    const path = pathOf(p);
    if (!path) return 'serial';
    if (/^bt:/i.test(path)) return 'bt';
    if (path === 'MOCK') return 'mock';
    const base = path.split('/').pop();
    if (/^(cu|tty)\.(debug-console|wlan-debug)$/i.test(base)) return 'debug';
    if (/bluetooth|doiot|spp|rfcomm/i.test(base)) return 'bt';
    if (/(wchusbserial|usbserial|usbmodem|slab_usbtouart|ftdi|ft232)/i.test(base)) return 'usb';
    if (p && typeof p === 'object' && (p.vendorId || p.productId)) return 'usb';
    return 'serial';
  }

  function isUsb(p) { return kindOf(p) === 'usb'; }

  function hasUsb(ports) { return (ports || []).some(isUsb); }

  function labelOf(p) {
    const path = pathOf(p);
    const kind = kindOf(p);
    if (kind === 'mock') return KIND_LABEL.mock;
    if (kind === 'bt') {
      const obj = p && typeof p === 'object' ? p : {};
      const name = obj.name ? String(obj.name) : '';
      const addr = obj.address ? String(obj.address) : '';
      const id = String(path).replace(/^bt:/i, '');
      if (name || /^bt:/i.test(String(path)) || addr) {
        const base = name || ('蓝牙设备 ' + (addr || id || path));
        let out = base + '（蓝牙 SPP）';
        if (addr && addr !== id && addr !== name && out.indexOf(addr) < 0) out += ' · ' + addr;
        return out;
      }
    }
    let out = path + '  —  ' + KIND_LABEL[kind];
    const mn = p && typeof p === 'object' ? (p.manufacturer || '') : '';
    if (mn && kind !== 'debug') out += ' · ' + mn;
    return out;
  }

  // Pick the port to preselect. USB serial wins over a remembered Bluetooth/debug port,
  // because Bluetooth SPP opens successfully even when the laser is off, which looks like "connected".
  function pickPort(ports, prev) {
    const items = (ports || []).map(p => ({ path: pathOf(p), kind: kindOf(p) })).filter(i => i.path);
    if (isAndroid()) {
      const bt = items.find(i => i.kind === 'bt');
      if (bt) {
        if (prev && items.some(i => i.path === prev && i.kind === 'bt')) return prev;
        return bt.path;
      }
      return 'MOCK';
    }
    const has = (v) => v === 'MOCK' || items.some(i => i.path === v);
    const usb = items.find(i => i.kind === 'usb');
    if (prev && has(prev)) {
      const k = kindOf(prev);
      const badWhenUsb = (k === 'bt' || k === 'debug');
      if (!(usb && badWhenUsb)) return prev;
    }
    if (usb) return usb.path;
    const bt = items.find(i => i.kind === 'bt');
    if (bt) return bt.path;
    const ser = items.find(i => i.kind === 'serial');
    if (ser) return ser.path;
    if (prev === 'MOCK' || !items.length) return 'MOCK';
    return items[0].path;
  }

  function hintFor(ports) {
    if (isAndroid()) {
      const hasBt = (ports || []).some(p => kindOf(p) === 'bt');
      const lead = hasBt
        ? '已发现蓝牙 SPP 设备：请确认已在系统蓝牙里配对，再选中它并点「连接」。'
        : '未发现蓝牙 SPP 设备：请先在系统蓝牙设置里配对雕刻机（PIN 常用 1234 或 0000），再返回本软件刷新端口列表。';
      return lead + ' Android 版仅支持蓝牙 SPP 串口，不支持 USB 串口适配器；波特率通常为 115200。没有硬件时可选择「模拟 GRBL（无需硬件）」离线测试。激光功率由 S 值控制（$30），请佩戴护目镜。';
    }
    if (hasUsb(ports)) return '';
    return '未发现 USB 串口。若雕刻机已用 USB 连接，说明 macOS 还没有为它生成串口（通常是 CH340/CH34x 驱动未生效）。列表里的 doiot-SPP 是蓝牙虚拟串口，不是 USB 串口。';
  }

  return { PortUtils: { KIND_LABEL, kindOf, isUsb, hasUsb, labelOf, pickPort, hintFor } };
});
