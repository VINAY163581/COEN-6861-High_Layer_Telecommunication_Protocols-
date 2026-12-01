'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

function request(port, method, url, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: url, headers }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject); req.end(body);
  });
}
function json(result) { return JSON.parse(result.body.toString()); }
async function portsAvailable() {
  for (const port of [4000, 4100, 4101, 4102, 4201, 4202]) {
    await new Promise((resolve, reject) => {
      const probe = net.createServer();
      probe.once('error', () => reject(new Error(`Port ${port} is in use; stop the application before running tests.`)));
      probe.listen(port, '127.0.0.1', () => probe.close(resolve));
    });
  }
}
async function ready(children, markers) {
  let last;
  for (let i = 0; i < 100; i++) {
    if (children.some(child => child.exitCode !== null || child.signalCode !== null)) throw new Error('A test service exited during startup (possibly a port conflict).');
    try { const r = await request(4000, 'GET', '/api/status'); const s = json(r); if (s.origin.online && s.origin.videos.some(v => v.id === markers.origin) && s.replicas.every(r => r.online && r.videos.includes(markers[r.id]))) return; }
    catch (err) { last = err; }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw last || new Error('Services were not ready');
}
test('local CDN distributes by HTTP/2, routes, streams ranges, and handles failures', async t => {
  await portsAvailable();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cdn-test-'));
  const roles = ['origin', 'controller', 'replica-a', 'replica-b'];
  const token = randomUUID();
  const markers = {};
  for (const role of ['origin', 'replica-a', 'replica-b']) {
    markers[role] = `${role}-${token}.mp4`;
    await fs.mkdir(path.join(dir, role), { recursive: true });
    await fs.writeFile(path.join(dir, role, markers[role]), 'test sentinel');
  }
  const children = roles.map(role => spawn(process.execPath, [path.join(__dirname, '..', 'src', 'service.js'), role], { env: { ...process.env, CDN_DATA_ROOT: dir }, stdio: 'ignore' }));
  t.after(async () => {
    await Promise.all(children.map(child => new Promise(resolve => { if (child.exitCode !== null || child.signalCode !== null) return resolve(); child.once('exit', resolve); child.kill(); })));
    await fs.rm(dir, { recursive: true, force: true });
  });
  await ready(children, markers);
  const bytes = Buffer.from('this is a test byte sequence for video distribution');
  const upload = await request(4000, 'PUT', '/api/videos?name=example.mp4', bytes, { 'content-type': 'video/mp4' });
  assert.equal(upload.status, 201);
  assert.equal((await request(4000, 'PUT', '/api/videos?name=example.mp4', bytes)).status, 409);
  assert.equal((await request(4000, 'PUT', '/api/videos?name=..%2Fescape.mp4', bytes)).status, 400);
  assert.equal((await request(4000, 'GET', '/play/example.mp4')).status, 404, 'cannot play before pre-distribution');
  const push = async replicaIds => request(4000, 'POST', '/api/push', JSON.stringify({ videoId: 'example.mp4', replicaIds }), { 'content-type': 'application/json' });
  assert.equal((await push(['replica-a'])).status, 200);
  let state = json(await request(4000, 'GET', '/api/status'));
  assert.ok(state.replicas[0].videos.includes('example.mp4'));
  assert.ok(!state.replicas[1].videos.includes('example.mp4'));
  assert.ok(state.events.some(e => e.type === 'receive' && e.source === 'replica-a' && e.message.includes('HTTP/2')));
  assert.deepEqual(await fs.readFile(path.join(dir, 'replica-a', 'example.mp4')), bytes);
  let route = await request(4000, 'GET', '/play/example.mp4');
  assert.equal(route.status, 302); assert.match(route.headers.location, /:4101\/video\/example\.mp4$/);
  assert.equal((await push(['replica-b'])).status, 200);
  assert.deepEqual(await fs.readFile(path.join(dir, 'replica-b', 'example.mp4')), bytes);
  route = await request(4000, 'GET', '/play/example.mp4');
  assert.match(route.headers.location, /:4102\//);
  route = await request(4000, 'GET', '/play/example.mp4');
  assert.match(route.headers.location, /:4101\//);
  const range = await request(4101, 'GET', '/video/example.mp4', null, { range: 'bytes=3-12' });
  assert.equal(range.status, 206); assert.equal(range.headers['content-range'], `bytes 3-12/${bytes.length}`); assert.deepEqual(range.body, bytes.subarray(3, 13));
  assert.equal((await request(4101, 'GET', '/video/example.mp4', null, { range: 'bytes=999-' })).status, 416);
  children[3].kill();
  await new Promise(resolve => children[3].once('exit', resolve));
  state = json(await request(4000, 'GET', '/api/status')); assert.equal(state.replicas[1].online, false);
  route = await request(4000, 'GET', '/play/example.mp4'); assert.match(route.headers.location, /:4101\//, 'routes around unavailable replica');
  assert.equal((await push(['replica-b'])).status, 502);
});
