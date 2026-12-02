import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
const { NeighborrowApi, ApiError } = await import(pathToFileURL(process.env.API_CLIENT_MODULE));
const user = { id: 1, email: 'one@example.com', first_name: 'One', last_name: '', address: '', phone: '', social_url: '', residential_complex: null, is_resident_verified: false };
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

test('login attaches bearer token and logout relies on the refresh cookie', async () => {
  let current;
  const api = new NeighborrowApi('http://api.test/api/v1', async (url, options) => {
    assert.equal(options.credentials, 'include');
    if (url.endsWith('/auth/login')) { assert.equal(options.headers.Authorization, undefined); return json({ access: 'access-1', user }); }
    assert.equal(options.headers.Authorization, 'Bearer access-1');
    if (url.endsWith('/auth/logout')) {
      assert.deepEqual(JSON.parse(options.body), {});
      assert.equal(options.headers['Content-Type'], 'application/json');
      return new Response(null, { status: 204 });
    }
    return json(user);
  });
  api.subscribe(value => { current = value; });
  await api.login('one@example.com', 'test-password');
  assert.equal(current.id, 1);
  assert.equal((await api.request('/auth/me')).email, user.email);
  await api.logout();
  assert.equal(current, null);
});

test('base URL may be resolved lazily', async () => {
  let base = 'http://first.test/api/v1/', seen = [];
  const api = new NeighborrowApi(() => base, async url => { seen.push(url); return json({}); });
  await api.request('/categories'); base = 'http://second.test/api/v1';
  await api.request('/categories');
  assert.deepEqual(seen, ['http://first.test/api/v1/categories', 'http://second.test/api/v1/categories']);
});

test('residence confirmation updates the current user without a second login', async () => {
  let current;
  const enteredCode = randomBytes(16).toString('hex');
  const verified = { ...user, residential_complex: { id: 7, name: 'North Court' }, is_resident_verified: true };
  const api = new NeighborrowApi('http://api.test/api/v1', async (url, options) => {
    if (url.endsWith('/auth/login')) return json({ access: 'access-1', user });
    assert.equal(options.headers.Authorization, 'Bearer access-1');
    assert.equal(url.endsWith('/auth/residential-complex/verify'), true);
    assert.deepEqual(JSON.parse(options.body), { residential_complex: 7, code: enteredCode });
    return json(verified);
  });
  api.subscribe(value => { current = value; });
  await api.login(user.email, 'test-password');
  await api.verifyResidence(7, enteredCode);
  assert.equal(current.is_resident_verified, true);
  assert.equal(current.residential_complex.name, 'North Court');
});

test('simultaneous 401 responses share one cookie refresh and use the new access token', async () => {
  let refreshes = 0;
  const api = new NeighborrowApi('http://api.test/api/v1', async (url, options) => {
    if (url.endsWith('/auth/login')) return json({ access: 'old', user });
    if (url.endsWith('/auth/refresh')) {
      refreshes++;
      assert.equal(options.credentials, 'include');
      assert.equal(options.headers.Authorization, undefined);
      assert.deepEqual(JSON.parse(options.body), {});
      await new Promise(resolve => setTimeout(resolve, 10)); return json({ access: 'new', user });
    }
    return options.headers.Authorization === 'Bearer old' ? json({ detail: 'expired' }, 401) : json({ ok: true });
  });
  await api.login(user.email, 'test-password');
  const results = await Promise.all([api.request('/auth/me'), api.request('/activity')]);
  assert.equal(refreshes, 1);
  assert(results.every(x => x.ok));
});

test('logout after access expiry refreshes and retries with the new access token', async () => {
  const logoutAuth = [];
  const api = new NeighborrowApi('http://api.test/api/v1', async (url, options) => {
    if (url.endsWith('/auth/login')) return json({ access: 'old', user });
    if (url.endsWith('/auth/refresh')) return json({ access: 'new', user });
    logoutAuth.push(options.headers.Authorization);
    return options.headers.Authorization === 'Bearer old' ? json({ detail: 'expired' }, 401) : new Response(null, { status: 204 });
  });
  let current; api.subscribe(value => { current = value; });
  await api.login(user.email, 'test-password'); await api.logout();
  assert.deepEqual(logoutAuth, ['Bearer old', 'Bearer new']);
  assert.equal(current, null);
});

test('failed refresh clears session instead of looping', async () => {
  let current, refreshes = 0;
  const api = new NeighborrowApi('http://api.test/api/v1', async url => {
    if (url.endsWith('/auth/login')) return json({ access: 'old', user });
    if (url.endsWith('/auth/refresh')) refreshes++;
    return json({ detail: 'Invalid token' }, 401);
  });
  api.subscribe(value => { current = value; });
  await api.login(user.email, 'test-password');
  await assert.rejects(api.request('/auth/me'), e => e instanceof ApiError && e.status === 401);
  assert.equal(current, null); assert.equal(refreshes, 1);
});

test('clearing the session during refresh cannot restore it', async () => {
  let resolveRefresh, notifyRefresh;
  const started = new Promise(resolve => { notifyRefresh = resolve; });
  const api = new NeighborrowApi('http://api.test/api/v1', async url => {
    if (url.endsWith('/auth/login')) return json({ access: 'old', user });
    if (url.endsWith('/auth/refresh')) { notifyRefresh(); return new Promise(resolve => { resolveRefresh = resolve; }); }
    return json({ detail: 'expired' }, 401);
  });
  let current; api.subscribe(value => { current = value; });
  await api.login(user.email, 'test-password');
  const request = api.request('/auth/me');
  await started; api.clearSession(); resolveRefresh(json({ access: 'new', user }));
  await assert.rejects(request, e => e.name === 'AbortError'); assert.equal(current, null);
});

test('restore starts a session from the refresh cookie', async () => {
  const calls = [];
  const api = new NeighborrowApi('http://api.test/api/v1', async (url, options) => {
    calls.push(url);
    if (url.endsWith('/auth/refresh')) {
      assert.equal(options.credentials, 'include'); assert.equal(options.headers['Content-Type'], 'application/json');
      await new Promise(resolve => setTimeout(resolve, 5));
      return json({ access: 'restored', user });
    }
    assert.equal(options.headers.Authorization, 'Bearer restored');
    return json(user);
  });
  const seen = []; api.subscribe(value => { seen.push([value?.id ?? null, api.restoring]); });
  assert.equal(api.restoring, false);
  const first = api.restore(), second = api.restore();
  assert.equal(api.restoring, true);
  assert.equal(first, second);
  assert.equal((await first).id, 1);
  assert.equal(api.restoring, false);
  assert.deepEqual(seen, [[null, false], [1, false]]);
  assert.equal((await api.request('/auth/me')).email, user.email);
  assert.equal(calls.filter(url => url.endsWith('/auth/refresh')).length, 1);
  assert.equal((await api.restore()).id, 1);
  assert.equal(calls.filter(url => url.endsWith('/auth/refresh')).length, 1);
});

test('restore stays signed out quietly without a valid cookie or network', async () => {
  for (const transport of [async () => json({ detail: 'No refresh token provided.' }, 401),
    async () => json({ refresh: ['This field may not be blank.'] }, 400),
    async () => { throw new TypeError('Failed to fetch'); }]) {
    const api = new NeighborrowApi('http://api.test/api/v1', transport);
    let current = 'unset'; api.subscribe(value => { current = value; });
    assert.equal(await api.restore(), null);
    assert.equal(current, null); assert.equal(api.restoring, false);
  }
});

test('a login during restore wins over the restored session', async () => {
  let resolveRefresh;
  const other = { ...user, id: 2, email: 'two@example.com' };
  const api = new NeighborrowApi('http://api.test/api/v1', async url => {
    if (url.endsWith('/auth/refresh')) return new Promise(resolve => { resolveRefresh = resolve; });
    return json({ access: 'login', user: other });
  });
  const restored = api.restore();
  await api.login(other.email, 'test-password');
  resolveRefresh(json({ access: 'restored', user }));
  assert.equal((await restored).id, 2);
});

test('validation errors keep field names and do not retry mutations', async () => {
  let count = 0;
  const api = new NeighborrowApi('http://api.test/api/v1', async () => { count++; return json({ title: ['This field may not be blank.'] }, 400); });
  await assert.rejects(api.request('/listings', { method: 'POST', body: {} }), e => e.status === 400 && e.message.includes('title'));
  assert.equal(count, 1);
});

test('residential complex code errors are visible', async () => {
  const api = new NeighborrowApi('http://api.test/api/v1', async () => json({ code: ['Incorrect code for the selected residential complex.'] }, 400));
  await assert.rejects(api.request('/auth/residential-complex/verify', { method: 'POST', body: { residential_complex: 2, code: 'wrong' } }),
    error => error instanceof ApiError && error.message.includes('Incorrect code'));
});

test('absolute URLs are rejected and abort stops requests', async () => {
  let count = 0;
  const api = new NeighborrowApi('http://api.test/api/v1', async () => { count++; return json({}); });
  await assert.rejects(api.request('https://another.example/'));
  await assert.rejects(api.request('//another.example/'));
  const controller = new AbortController(); controller.abort();
  await assert.rejects(api.request('/listings', { signal: controller.signal }), e => e.name === 'AbortError');
  assert.equal(count, 0);
});
