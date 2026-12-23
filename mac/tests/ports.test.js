'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { PortUtils } = require('../renderer/js/port-utils.js');

test('kindOf classifies USB, Bluetooth, debug, mock and generic serial ports', () => {
  assert.equal(PortUtils.kindOf('/dev/cu.wchusbserial1420'), 'usb');
  assert.equal(PortUtils.kindOf('/dev/cu.usbserial-1420'), 'usb');
  assert.equal(PortUtils.kindOf('/dev/cu.usbmodem14201'), 'usb');
  assert.equal(PortUtils.kindOf('/dev/cu.SLAB_USBtoUART'), 'usb');
  assert.equal(PortUtils.kindOf({ path: '/dev/cu.foo', vendorId: '1a86' }), 'usb');
  assert.equal(PortUtils.kindOf('/dev/cu.doiot-SPP'), 'bt');
  assert.equal(PortUtils.kindOf('/dev/cu.Bluetooth-Incoming-Port'), 'bt');
  assert.equal(PortUtils.kindOf('/dev/cu.debug-console'), 'debug');
  assert.equal(PortUtils.kindOf('/dev/cu.wlan-debug'), 'debug');
  assert.equal(PortUtils.kindOf('MOCK'), 'mock');
  assert.equal(PortUtils.kindOf('/dev/cu.other-serial'), 'serial');
});

test('labelOf shows a readable category and manufacturer', () => {
  const usb = PortUtils.labelOf({ path: '/dev/cu.wchusbserial1420', manufacturer: 'WCH' });
  assert.match(usb, /USB 串口/);
  assert.match(usb, /WCH/);
  assert.match(PortUtils.labelOf('/dev/cu.doiot-SPP'), /蓝牙串口/);
  assert.match(PortUtils.labelOf('MOCK'), /模拟 GRBL/);
  const dbg = PortUtils.labelOf({ path: '/dev/cu.debug-console', manufacturer: 'X' });
  assert.match(dbg, /调试串口/);
  assert.doesNotMatch(dbg, /· X/);
});

test('hasUsb and hintFor reflect whether a USB serial port exists', () => {
  const btOnly = [{ path: '/dev/cu.doiot-SPP' }, { path: '/dev/cu.Bluetooth-Incoming-Port' }];
  assert.equal(PortUtils.hasUsb(btOnly), false);
  const hint = PortUtils.hintFor(btOnly);
  assert.match(hint, /未发现 USB 串口/);
  assert.match(hint, /CH34/);
  assert.match(hint, /doiot-SPP/);
  const withUsb = [...btOnly, { path: '/dev/cu.wchusbserial1420' }];
  assert.equal(PortUtils.hasUsb(withUsb), true);
  assert.equal(PortUtils.hintFor(withUsb), '');
});

test('pickPort prefers USB over a saved Bluetooth or debug port', () => {
  const ports = [{ path: '/dev/cu.doiot-SPP' }, { path: '/dev/cu.wchusbserial1420' }, { path: '/dev/cu.debug-console' }];
  assert.equal(PortUtils.pickPort(ports, '/dev/cu.doiot-SPP'), '/dev/cu.wchusbserial1420');
  assert.equal(PortUtils.pickPort(ports, '/dev/cu.debug-console'), '/dev/cu.wchusbserial1420');
  assert.equal(PortUtils.pickPort(ports, '/dev/cu.wchusbserial1420'), '/dev/cu.wchusbserial1420');
  assert.equal(PortUtils.pickPort(ports, ''), '/dev/cu.wchusbserial1420');
});

test('pickPort keeps an explicit MOCK choice and falls back sensibly', () => {
  const ports = [{ path: '/dev/cu.doiot-SPP' }, { path: '/dev/cu.wchusbserial1420' }];
  assert.equal(PortUtils.pickPort(ports, 'MOCK'), 'MOCK');
  assert.equal(PortUtils.pickPort([{ path: '/dev/cu.doiot-SPP' }], ''), '/dev/cu.doiot-SPP');
  assert.equal(PortUtils.pickPort([], ''), 'MOCK');
  assert.equal(PortUtils.pickPort([{ path: '/dev/cu.other' }], '/dev/cu.gone'), '/dev/cu.other');
  assert.equal(PortUtils.pickPort([{ path: '/dev/cu.other' }], '/dev/cu.other'), '/dev/cu.other');
});
