const assert = require('node:assert/strict');
const vm = require('node:vm');
const { test } = require('node:test');
const bundle = require('./helpers/bundle.cjs');

const source = bundle(`
  import { loginRequest } from './src/auth/login.js';
  globalThis.loginRequest = loginRequest;
`);
const generate = '/x/passport-login/web/qrcode/generate';

function setup(handler) {
  const calls = [];
  const context = vm.createContext({
    unsafeWindow: { navigator: {} },
    URL,
    URLSearchParams,
    DOMException,
    setTimeout,
    clearTimeout,
    queueMicrotask,
    GM_xmlhttpRequest(options) {
      calls.push(options);
      handler(options, calls.length);
      return { abort() {} };
    },
  });
  vm.runInContext(source, context);
  const controller = new AbortController();
  const session = { cookies: { buvid3: 'fixture' }, signal: controller.signal };
  return { calls, controller, request: (...args) => context.loginRequest(session, ...args) };
}

test('QR reads retry once with minimal headers, retaining isolation and request URL', async () => {
  const { calls, request } = setup((options, count) => {
    if (count === 1) options.onerror({ status: 0 });
    else options.onload({ status: 200, responseText: '{"code":0,"data":{"ok":true}}' });
  });
  assert.equal((await request(generate, null, { source: 'main_web' })).ok, true);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].url, calls[0].url);
  assert.equal(calls[1].headers.Origin, undefined);
  assert.equal(calls[1].headers.Referer, undefined);
  assert.equal(calls[1].anonymous, true);
  assert.equal(calls[1].cookie, 'buvid3=fixture');
  assert.equal(calls[1].redirect, 'error');
});

test('explicit denials, HTTP failures and login submissions never retry or leak error details', async () => {
  for (const [error, path, fields, expected] of [
    [{ error: 'permission denied: private' }, generate, null, /连接被拒绝/],
    [{ error: 'net::ERR_BLOCKED_BY_CLIENT' }, generate, null, /拦截/],
    [{ status: 412 }, generate, null, /HTTP 412/],
    [{ status: 0 }, '/x/passport-login/web/sms/send', {}, /无法连接/],
    [{ status: 0 }, '/x/web-interface/nav', null, /api\.bilibili\.com/],
  ]) {
    const { calls, request } = setup((options) => options.onerror(error));
    await assert.rejects(
      request(path, fields),
      (e) => expected.test(e.message) && !e.message.includes('private'),
    );
    assert.equal(calls.length, 1);
  }
});

test('QR retry is bounded and respects cancellation', async () => {
  const { calls, request, controller } = setup((options) => options.onerror({ status: 0 }));
  await assert.rejects(request(generate), /无法连接/);
  assert.equal(calls.length, 2);
  const pending = request(generate);
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(calls.length, 3);
});
