'use strict';

// Browser-facing listeners use HTTP/2 over TLS. Private services use cleartext HTTP/2.
const http2 = require('node:http2');
const fs = require('node:fs');
const fsp = fs.promises;
const os = require('node:os');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { Transform } = require('node:stream');
const { randomUUID } = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');
const LOOPBACK = '127.0.0.1';
const BIND_HOST = process.env.CDN_BIND_HOST || LOOPBACK;
const PUBLIC_HOST = process.env.CDN_PUBLIC_HOST || LOOPBACK;
const TLS_DIR = process.env.CDN_TLS_DIR || path.join(os.tmpdir(), 'coen6861-h2-native');
const MAX_SIZE = 500 * 1024 * 1024;
const SERVICES = {
  origin: { host: process.env.CDN_ORIGIN_HOST || LOOPBACK, port: 4100, name: 'Origin' },
  controller: { port: 4000, name: 'Controller' },
  'replica-a': { host: process.env.CDN_REPLICA_A_HOST || LOOPBACK, port: 4101, h2port: 4201, name: 'Replica A' },
  'replica-b': { host: process.env.CDN_REPLICA_B_HOST || LOOPBACK, port: 4102, h2port: 4202, name: 'Replica B' },
};
const replicaIds = ['replica-a', 'replica-b'];
function playbackBase(id) {
  return `https://${PUBLIC_HOST}:${SERVICES[id].port}`;
}
const role = process.argv[2];
if (!SERVICES[role]) throw new Error('Usage: node src/service.js <origin|controller|replica-a|replica-b>');
const config = SERVICES[role];
const directory = path.join(process.env.CDN_DATA_ROOT || path.join(ROOT, 'data'), role);
const events = [];
const cursors = new Map();
function log(type, message, details = {}) {
  const event = { time: new Date().toISOString(), type, message, source: role, ...details };
  events.push(event);
  if (events.length > 150) events.shift();
  console.log(`[${event.time}] [${role}] ${message}`);
}
function validName(name) {
  return typeof name === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}\.(mp4|webm|ogv|ogg)$/i.test(name) && !name.includes('..');
}
function mime(name) {
  return ({ '.mp4': 'video/mp4', '.webm': 'video/webm', '.ogv': 'video/ogg', '.ogg': 'video/ogg' })[path.extname(name).toLowerCase()] || 'application/octet-stream';
}
function json(res, status, obj) {
  if (res.headersSent || res.stream.destroyed) return;
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body), 'cache-control': 'no-store' });
  res.end(body);
}
function fail(res, status, message) { json(res, status, { error: message }); }
function readJson(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const parts = []; let size = 0;
    req.on('data', chunk => { size += chunk.length; if (size <= limit) parts.push(chunk); });
    req.on('end', () => {
      if (size > limit) return reject(new Error('Request is too large'));
      try { resolve(JSON.parse(Buffer.concat(parts).toString('utf8'))); } catch { reject(new Error('Invalid JSON')); }
    });
    req.on('error', reject);
  });
}
async function files() {
  const entries = await fsp.readdir(directory, { withFileTypes: true });
  const result = [];
  for (const entry of entries) {
    if (!entry.isFile() || !validName(entry.name)) continue;
    const stat = await fsp.stat(path.join(directory, entry.name));
    result.push({ id: entry.name, name: entry.name, size: stat.size });
  }
  return result.sort((a, b) => a.name.localeCompare(b.name));
}
function openServiceRequest({ host, port, h2port }, method, url, headers = {}) {
  const client = http2.connect(`http://${host}:${h2port || port}`);
  const stream = client.request({ ':method': method, ':path': url, ...headers });
  client.on('error', err => stream.destroy(err));
  stream.once('close', () => client.close());
  stream.setTimeout(method === 'GET' ? 5000 : 120000, () => {
    stream.destroy(new Error('Service timed out'));
  });
  return stream;
}
function requestJson(service, method, url, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const headers = data ? { 'content-type': 'application/json', 'content-length': data.length } : {};
    const stream = openServiceRequest(service, method, url, headers);
    const chunks = [];
    let status;
    stream.on('response', headers => { status = headers[':status']; });
    stream.on('data', chunk => chunks.push(chunk));
    stream.on('end', () => {
      if (status === undefined) return reject(new Error('Service closed without a response'));
      let value;
      try { value = JSON.parse(Buffer.concat(chunks).toString()); }
      catch { return reject(new Error('Invalid service response')); }
      if (status >= 400) return reject(new Error(value.error || `Service returned ${status}`));
      resolve(value);
    });
    stream.on('aborted', () => reject(new Error('Service cancelled the request')));
    stream.on('error', reject);
    stream.end(data);
  });
}
async function snapshot(id) {
  try { return { online: true, ...(await requestJson(SERVICES[id], 'GET', '/internal/status')) }; }
  catch { return { online: false, videos: [], events: [] }; }
}
async function receiveFile(readable, name, overwrite) {
  if (!validName(name)) throw new Error('Invalid video filename. Use letters, numbers, dots, underscores or hyphens and an mp4, webm, ogv or ogg extension.');
  const target = path.join(directory, name);
  if (!overwrite) {
    try { await fsp.access(target); throw new Error('A video with this name already exists'); }
    catch (err) { if (err.code !== 'ENOENT') throw err; }
  }
  const tmp = path.join(directory, `.incoming-${randomUUID()}`);
  let count = 0;
  const limiter = new Transform({ transform(chunk, _encoding, callback) { count += chunk.length; callback(count > MAX_SIZE ? new Error('Video exceeds the 500 MB limit') : null, chunk); } });
  try {
    await pipeline(readable, limiter, fs.createWriteStream(tmp, { flags: 'wx' }));
    if (!count) throw new Error('Video is empty');
    if (overwrite) await fsp.rename(tmp, target);
    else { await fsp.link(tmp, target); await fsp.unlink(tmp); }
    return count;
  } catch (err) { await fsp.rm(tmp, { force: true }).catch(() => {}); throw err; }
}
async function pushToReplica(id, video) {
  const replica = SERVICES[id];
  return new Promise((resolve, reject) => {
    let settled = false;
    const client = http2.connect(`http://${replica.host}:${replica.h2port}`);
    const finish = err => { if (settled) return; settled = true; client.close(); if (err) reject(err); else resolve(); };
    client.on('error', finish);
    const request = client.request({ ':method': 'PUT', ':path': `/receive/${encodeURIComponent(video)}`, 'content-type': mime(video) });
    let responseStatus = 0, output = '';
    request.on('response', headers => { responseStatus = headers[':status']; });
    request.setEncoding('utf8'); request.on('data', chunk => { output += chunk; });
    request.on('end', () => { if (responseStatus !== 200) finish(new Error(`Replica rejected transfer (${responseStatus}): ${output}`)); else finish(); });
    request.on('error', finish);
    const input = fs.createReadStream(path.join(directory, video));
    input.on('error', err => { request.close(); finish(err); });
    input.pipe(request);
    const timer = setTimeout(() => { request.close(); finish(new Error('Replica transfer timed out')); }, 120000);
    timer.unref(); request.on('close', () => clearTimeout(timer));
  });
}
async function origin(req, res, url) {
  if (req.method === 'GET' && url.pathname === '/internal/status') return json(res, 200, { videos: await files(), events });
  if (req.method === 'PUT' && url.pathname === '/internal/videos') {
    const name = url.searchParams.get('name');
    if (!validName(name)) return fail(res, 400, 'Invalid filename; use letters, numbers, dots, underscores or hyphens and an mp4, webm, ogv or ogg extension.');
    try { const size = await receiveFile(req, name, false); log('upload', `Added ${name} to the origin (${size} bytes)`); return json(res, 201, { id: name, name, size }); }
    catch (err) { return fail(res, err.code === 'EEXIST' || err.message.includes('already exists') ? 409 : 400, err.message); }
  }
  if (req.method === 'POST' && url.pathname === '/internal/push') {
    let body; try { body = await readJson(req); } catch (err) { return fail(res, 400, err.message); }
    if (!validName(body.videoId) || !Array.isArray(body.replicaIds) || !body.replicaIds.length || !body.replicaIds.every(x => replicaIds.includes(x))) return fail(res, 400, 'Choose a valid video and at least one replica.');
    try { await fsp.access(path.join(directory, body.videoId), fs.constants.R_OK); } catch { return fail(res, 404, 'Video not found at the origin.'); }
    const results = await Promise.all([...new Set(body.replicaIds)].map(async id => {
      try { await pushToReplica(id, body.videoId); log('push', `Pushed ${body.videoId} to ${SERVICES[id].name} using HTTP/2`); return { id, success: true }; }
      catch (err) { log('error', `Could not push ${body.videoId} to ${SERVICES[id].name}: ${err.message}`); return { id, success: false, error: err.message }; }
    }));
    return json(res, results.every(r => r.success) ? 200 : 502, { results, error: results.some(r => !r.success) ? 'One or more transfers failed.' : undefined });
  }
  return fail(res, 404, 'Not found');
}
async function streamVideo(req, res, name) {
  if (!validName(name)) return fail(res, 400, 'Invalid video name');
  let stat; try { stat = await fsp.stat(path.join(directory, name)); } catch { return fail(res, 404, 'Video is not on this replica'); }
  const headers = { 'content-type': mime(name), 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  let start = 0, end = stat.size - 1, status = 200;
  if (req.headers.range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
    if (!match || (!match[1] && !match[2])) { res.writeHead(416, { 'content-range': `bytes */${stat.size}` }); return res.end(); }
    if (!match[1]) { const suffix = Number(match[2]); start = Math.max(stat.size - suffix, 0); }
    else { start = Number(match[1]); if (match[2]) end = Math.min(Number(match[2]), end); }
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= stat.size) { res.writeHead(416, { 'content-range': `bytes */${stat.size}` }); return res.end(); }
    status = 206; headers['content-range'] = `bytes ${start}-${end}/${stat.size}`;
  }
  headers['content-length'] = end - start + 1;
  res.writeHead(status, headers);
  log('stream', `Streaming ${name}${status === 206 ? ` (bytes ${start}-${end})` : ''}`);
  if (req.method === 'HEAD') return res.end();
  const source = fs.createReadStream(path.join(directory, name), { start, end });
  source.on('error', () => res.destroy()); source.pipe(res);
}
async function replicaInternal(req, res, url) {
  if (req.method === 'GET' && url.pathname === '/internal/status') {
    return json(res, 200, { videos: (await files()).map(v => v.id), events });
  }
  if (req.method !== 'PUT' || !url.pathname.startsWith('/receive/')) return fail(res, 404, 'Not found');
  const name = decodeURIComponent(url.pathname.slice('/receive/'.length));
  if (!validName(name)) return fail(res, 400, 'Invalid video name');
  try {
    const bytes = await receiveFile(req, name, true);
    log('receive', `Received ${name} from origin over HTTP/2 (${bytes} bytes)`);
    res.writeHead(200);
    res.end('Stored');
  } catch (err) {
    log('error', `Transfer failed for ${name}: ${err.message}`);
    return fail(res, 400, err.message);
  }
}
async function replica(req, res, url) {
  if ((req.method === 'GET' || req.method === 'HEAD') && url.pathname.startsWith('/video/')) return streamVideo(req, res, decodeURIComponent(url.pathname.slice('/video/'.length)));
  return fail(res, 404, 'Not found');
}
function proxyUpload(req, res, url) {
  const name = url.searchParams.get('name');
  if (!validName(name)) return fail(res, 400, 'Invalid filename; use letters, numbers, dots, underscores or hyphens and an mp4, webm, ogv or ogg extension.');
  if (Number(req.headers['content-length']) > MAX_SIZE) return fail(res, 413, 'Video exceeds the 500 MB limit');
  const headers = { 'content-type': 'application/octet-stream' };
  if (req.headers['content-length']) headers['content-length'] = req.headers['content-length'];
  const upstream = openServiceRequest(SERVICES.origin, 'PUT', `/internal/videos?name=${encodeURIComponent(name)}`, headers);
  upstream.on('response', response => {
    res.writeHead(response[':status'], { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    upstream.pipe(res);
  });
  const unavailable = () => {
    if (res.headersSent) res.destroy();
    else fail(res, 503, 'Origin is unavailable');
  };
  upstream.on('error', unavailable);
  upstream.on('aborted', unavailable);
  req.on('aborted', () => upstream.destroy());
  req.pipe(upstream);
}
async function status() {
  const [o, ...replicaStates] = await Promise.all(['origin', ...replicaIds].map(snapshot));
  const replicas = replicaIds.map((id, i) => ({ id, name: SERVICES[id].name, url: playbackBase(id), ...replicaStates[i] }));
  const allEvents = [...events, ...o.events, ...replicaStates.flatMap(s => s.events)].sort((a, b) => b.time.localeCompare(a.time)).slice(0, 150);
  return { origin: { online: o.online, videos: o.videos }, replicas, videos: o.videos, events: allEvents, protocol: 'HTTP/2' };
}
async function controller(req, res, url) {
  if (req.method === 'GET' && url.pathname === '/api/status') return json(res, 200, await status());
  if (req.method === 'GET' && url.pathname === '/api/events') return json(res, 200, { events: (await status()).events });
  if (req.method === 'PUT' && url.pathname === '/api/videos') return proxyUpload(req, res, url);
  if (req.method === 'POST' && url.pathname === '/api/push') {
    let body; try { body = await readJson(req); } catch (err) { return fail(res, 400, err.message); }
    if (!validName(body.videoId) || !Array.isArray(body.replicaIds) || !body.replicaIds.length || !body.replicaIds.every(x => replicaIds.includes(x))) return fail(res, 400, 'Choose a valid video and at least one replica.');
    try { return json(res, 200, await requestJson(SERVICES.origin, 'POST', '/internal/push', body)); }
    catch (err) { return fail(res, 502, err.message); }
  }
  if (req.method === 'GET' && url.pathname.startsWith('/play/')) {
    const name = decodeURIComponent(url.pathname.slice('/play/'.length));
    if (!validName(name)) return fail(res, 400, 'Invalid video name');
    const states = await Promise.all(replicaIds.map(snapshot));
    const eligible = replicaIds.filter((id, i) => states[i].online && states[i].videos.includes(name));
    if (!eligible.length) { log('error', `No available replica has ${name}`); return fail(res, 404, 'No online replica has this video. Push it to a replica first.'); }
    // Preserve rotation independently for each video, including when a replica goes offline.
    const previous = cursors.get(name);
    const lastIndex = previous ? replicaIds.indexOf(previous) : -1;
    const chosen = [...replicaIds.slice(lastIndex + 1), ...replicaIds.slice(0, lastIndex + 1)].find(id => eligible.includes(id));
    cursors.set(name, chosen);
    const destination = `${playbackBase(chosen)}/video/${encodeURIComponent(name)}`;
    log('route', `Selected ${SERVICES[chosen].name} for ${name}; redirected to ${destination}`, { videoId: name, replicaId: chosen });
    res.writeHead(302, { location: destination, 'cache-control': 'no-store' }); return res.end();
  }
  if (req.method === 'GET' || req.method === 'HEAD') {
    const filenames = { '/': 'index.html', '/index.html': 'index.html', '/styles.css': 'styles.css', '/app.js': 'app.js' };
    const file = filenames[url.pathname];
    if (!file) return fail(res, 404, 'Not found');
    const filepath = path.join(ROOT, 'public', file);
    let stat; try { stat = await fsp.stat(filepath); } catch { return fail(res, 404, 'Frontend file not found'); }
    const contentType = file.endsWith('.html') ? 'text/html; charset=utf-8' : file.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8';
    res.writeHead(200, { 'content-type': contentType, 'content-length': stat.size, 'cache-control': 'no-cache' });
    if (req.method === 'HEAD') return res.end();
    return fs.createReadStream(filepath).pipe(res);
  }
  return fail(res, 404, 'Not found');
}
function serve(handler) {
  return (req, res) => {
    Promise.resolve().then(() => handler(req, res, new URL(req.url, 'http://localhost'))).catch(err => {
      log('error', err.message);
      fail(res, 500, 'Internal server error');
    });
  };
}
async function main() {
  await fsp.mkdir(directory, { recursive: true });
  if (role === 'origin') {
    const server = http2.createServer(serve(origin));
    server.listen(config.port, BIND_HOST, () => log('start', `HTTP/2 internal listener on ${BIND_HOST}:${config.port}`));
    return;
  }

  const [key, cert] = await Promise.all([
    fsp.readFile(path.join(TLS_DIR, 'key.pem')),
    fsp.readFile(path.join(TLS_DIR, 'cert.pem')),
  ]);
  const handler = role === 'controller' ? controller : replica;
  const server = http2.createSecureServer({ key, cert, allowHTTP1: false }, serve(handler));
  server.on('unknownProtocol', socket => socket.destroy());
  server.listen(config.port, BIND_HOST, () => log('start', `HTTP/2 HTTPS listener on ${BIND_HOST}:${config.port}`));

  if (config.h2port) {
    const internal = http2.createServer(serve(replicaInternal));
    internal.listen(config.h2port, BIND_HOST, () => log('start', `HTTP/2 internal listener on ${BIND_HOST}:${config.h2port}`));
  }
}
main().catch(err => { console.error(err); process.exitCode = 1; });
