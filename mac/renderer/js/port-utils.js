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

  function kindOf(p) {
    const path = pathOf(p);
    if (!path) return 'serial';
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
    let out = path + '  —  ' + KIND_LABEL[kind];
    const mn = p && typeof p === 'object' ? (p.manufacturer || '') : '';
    if (mn && kind !== 'debug') out += ' · ' + mn;
    return out;
  }

  // Pick the port to preselect. USB serial wins over a remembered Bluetooth/debug port,
  // because Bluetooth SPP opens successfully even when the laser is off, which looks like "connected".
  function pickPort(ports, prev) {
    const items = (ports || []).map(p => ({ path: pathOf(p), kind: kindOf(p) })).filter(i => i.path);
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
    if (hasUsb(ports)) return '';
    return '未发现 USB 串口。若雕刻机已用 USB 连接，说明 macOS 还没有为它生成串口（通常是 CH340/CH34x 驱动未生效）。列表里的 doiot-SPP 是蓝牙虚拟串口，不是 USB 串口。';
  }

  return { PortUtils: { KIND_LABEL, kindOf, isUsb, hasUsb, labelOf, pickPort, hintFor } };
});
