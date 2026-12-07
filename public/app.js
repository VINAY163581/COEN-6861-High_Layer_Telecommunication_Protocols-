'use strict';

const $ = (id) => document.getElementById(id);
const SVG_NS = 'http://www.w3.org/2000/svg';
const state = { data: null, playingVideoId: null, playingSince: 0, busy: false };
let noticeTimer;

function showNotice(message, isError = false) {
  const box = $('notice');
  box.textContent = message;
  box.classList.toggle('error', isError);
  box.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { box.hidden = true; }, 7000);
}

async function request(url, options) {
  const response = await fetch(url, options);
  let payload;
  try { payload = await response.json(); } catch { payload = {}; }
  if (!response.ok) throw new Error(payload.error || payload.message || `Request failed (${response.status}).`);
  return payload;
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function icon(name, className = '') {
  const svg = document.createElementNS(SVG_NS, 'svg');
  const use = document.createElementNS(SVG_NS, 'use');
  svg.setAttribute('class', className ? `icon ${className}` : 'icon');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  use.setAttribute('href', `#icon-${name}`);
  svg.append(use);
  return svg;
}

function iconBadge(name, className) {
  const badge = element('span', className);
  badge.append(icon(name));
  return badge;
}

function serverState(online) {
  return element('span', online ? 'server-state' : 'server-state offline', online ? 'Online' : 'Offline');
}

function formatSize(bytes) {
  if (!Number.isFinite(Number(bytes))) return '';
  const n = Number(bytes);
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function setEmpty(container, message) {
  container.replaceChildren(element('p', 'empty', message));
}

function itemCopy(title, detail) {
  const copy = element('div', 'item-copy');
  copy.append(element('strong', '', title), element('small', '', detail));
  return copy;
}

function videoIsOn(replica, videoId) {
  return Array.isArray(replica.videos) && replica.videos.some((video) => (typeof video === 'string' ? video : video.id) === videoId);
}

function updateStats(data) {
  $('videoCount').textContent = data.videos.length;
  const online = data.replicas.filter((replica) => replica.online).length;
  $('replicaCount').textContent = `${online} / ${data.replicas.length}`;
  $('libraryTotal').textContent = `${data.videos.length} ${data.videos.length === 1 ? 'video' : 'videos'}`;
  const protocol = $('protocolValue');
  if (protocol) protocol.textContent = data.protocol || '—';
}

function renderLibrary(data) {
  const list = $('libraryList');
  if (!data.videos.length) return setEmpty(list, 'No videos yet. Add a file to get started.');
  list.replaceChildren();
  for (const video of data.videos) {
    const row = element('div', 'library-item');
    const copies = data.replicas.filter((replica) => videoIsOn(replica, video.id)).length;
    row.append(iconBadge('video', 'file-icon'), itemCopy(video.name || video.id, `${formatSize(video.size)} · ${copies} ${copies === 1 ? 'replica' : 'replicas'}`));
    list.append(row);
  }
}

function renderPushOptions(data) {
  const select = $('pushVideo');
  const signature = JSON.stringify([data.videos, data.replicas.map(({ id, name, online, videos }) => ({ id, name, online, videos }))]);
  if (select.dataset.signature === signature) return;
  select.dataset.signature = signature;
  const previousVideo = select.value;
  select.replaceChildren(new Option('Select a video', ''));
  for (const video of data.videos) select.add(new Option(video.name || video.id, video.id));
  if (data.videos.some((video) => video.id === previousVideo)) select.value = previousVideo;
  const choices = $('replicaChoices');
  const selected = new Set([...choices.querySelectorAll('input:checked')].map((input) => input.value));
  const initial = !choices.dataset.initialized;
  choices.replaceChildren();
  if (!data.replicas.length) return setEmpty(choices, 'No replicas configured.');
  for (const replica of data.replicas) {
    const label = element('label', 'replica-choice');
    const input = document.createElement('input');
    input.type = 'checkbox'; input.value = replica.id; input.name = 'replica';
    input.checked = initial ? replica.online : selected.has(replica.id);
    input.disabled = !replica.online;
    const info = element('span', 'choice-info');
    info.append(element('strong', '', replica.name || replica.id), element('small', '', `${(replica.videos || []).length} videos stored`));
    const status = serverState(replica.online);
    label.append(input, info, status);
    choices.append(label);
  }
  choices.dataset.initialized = 'true';
  $('pushButton').disabled = state.busy || !data.videos.length || !data.replicas.some((replica) => replica.online);
}

function renderWatch(data) {
  const list = $('watchList');
  const signature = JSON.stringify([data.videos, data.replicas.map(({ id, online, videos }) => ({ id, online, videos }))]);
  if (list.dataset.signature === signature) return;
  list.dataset.signature = signature;
  if (!data.videos.length) return setEmpty(list, 'Add a video to the origin and push it to a replica to watch it here.');
  list.replaceChildren();
  for (const video of data.videos) {
    const onlineCopies = data.replicas.filter((replica) => replica.online && videoIsOn(replica, video.id));
    const row = element('div', 'watch-item');
    const play = element('button', 'watch-button');
    play.append(icon('play'), document.createTextNode('Play'));
    play.type = 'button';
    play.disabled = !onlineCopies.length;
    play.setAttribute('aria-label', `Play ${video.name || video.id}`);
    play.addEventListener('click', () => playVideo(video));
    row.append(iconBadge('video', 'file-icon'), itemCopy(video.name || video.id, onlineCopies.length ? `Available on ${onlineCopies.length} ${onlineCopies.length === 1 ? 'replica' : 'replicas'}` : 'Not available on an online replica'), play);
    list.append(row);
  }
}

function renderServers(data) {
  const list = $('serverList');
  if (!data.replicas.length) return setEmpty(list, 'No replicas configured.');
  list.replaceChildren();
  for (const replica of data.replicas) {
    const row = element('div', 'server-item');
    const status = serverState(replica.online);
    row.append(iconBadge('server', 'file-icon'), itemCopy(replica.name || replica.id, `${(replica.videos || []).length} ${(replica.videos || []).length === 1 ? 'video' : 'videos'} stored`), status);
    list.append(row);
  }
}

function formatTime(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value || '') : date.toLocaleString(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' });
}

const ACTIVITY_ICONS = {
  upload: 'upload',
  push: 'route',
  receive: 'check',
  route: 'route',
  stream: 'play',
  error: 'alert',
  start: 'server',
};

function renderActivity(data) {
  const list = $('activityList');
  const events = (data.events || []).slice(0, 12);
  if (!events.length) return setEmpty(list, 'No activity yet. Distribution and routing events will appear here.');
  list.replaceChildren();
  for (const event of events) {
    const row = element('div', 'activity-item');
    const details = element('div', 'item-copy');
    details.append(element('strong', '', event.message || event.type || 'Network event'), element('small', '', formatTime(event.time)));
    const marker = iconBadge(ACTIVITY_ICONS[event.type] || 'activity', 'activity-marker');
    row.dataset.type = event.type || 'activity';
    row.append(marker, details);
    list.append(row);
  }
}

function render(data) {
  data.videos = Array.isArray(data.videos) ? data.videos : [];
  data.replicas = Array.isArray(data.replicas) ? data.replicas : [];
  state.data = data;
  updateStats(data);
  renderLibrary(data);
  renderPushOptions(data);
  renderWatch(data);
  renderServers(data);
  renderActivity(data);
  updatePlayingReplica(data);
}

async function refresh(silent = false) {
  try { render(await request('/api/status', { cache: 'no-store' })); }
  catch (error) { if (!silent) showNotice(`Could not load network status: ${error.message}`, true); }
}

function updatePlayingReplica(data) {
  if (!state.playingVideoId) return;
  const match = (data.events || []).find((event) => event.type === 'route' && event.videoId === state.playingVideoId && new Date(event.time).getTime() >= state.playingSince);
  if (match) {
    const replica = data.replicas.find((server) => server.id === match.replicaId);
    $('selectedReplica').textContent = `Serving from ${replica?.name || match.replicaId || 'the selected replica'}`;
  }
}

function playVideo(video) {
  state.playingVideoId = video.id;
  state.playingSince = Date.now();
  $('playingTitle').textContent = video.name || video.id;
  $('playbackStatus').textContent = 'Requesting video…';
  $('selectedReplica').textContent = 'Selecting a replica…';
  $('playerPlaceholder').hidden = true;
  const player = $('videoPlayer');
  player.src = `/play/${encodeURIComponent(video.id)}`;
  player.load();
  player.play().catch(() => { $('playbackStatus').textContent = 'Press play'; });
  setTimeout(() => refresh(true), 500);
}

$('videoPlayer').addEventListener('playing', () => { $('playbackStatus').textContent = 'Now playing'; refresh(true); });
$('videoPlayer').addEventListener('pause', () => { if (state.playingVideoId) $('playbackStatus').textContent = 'Paused'; });
$('videoPlayer').addEventListener('error', () => { if (state.playingVideoId) { $('playbackStatus').textContent = 'Playback error'; showNotice('The video could not be played. Check replica availability and the video format.', true); } });
$('videoFile').addEventListener('change', (event) => { $('fileLabel').textContent = event.target.files[0]?.name || 'Choose a video file'; });
$('uploadForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const file = $('videoFile').files[0];
  if (!file) return;
  $('uploadButton').disabled = true;
  $('uploadButton').textContent = 'Adding to origin…';
  try {
    await request(`/api/videos?name=${encodeURIComponent(file.name)}`, { method: 'PUT', headers: { 'Content-Type': file.type || 'application/octet-stream' }, body: file });
    $('uploadForm').reset(); $('fileLabel').textContent = 'Choose a video file';
    showNotice(`${file.name} was added to the origin. Choose replicas to distribute it.`);
    await refresh();
  } catch (error) { showNotice(`Could not add video: ${error.message}`, true); }
  finally { $('uploadButton').disabled = false; $('uploadButton').replaceChildren(icon('upload'), document.createTextNode('Add to origin')); }
});
$('pushForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const videoId = $('pushVideo').value;
  const replicaIds = [...$('replicaChoices').querySelectorAll('input:checked:not(:disabled)')].map((input) => input.value);
  if (!videoId) return showNotice('Select a video to distribute.', true);
  if (!replicaIds.length) return showNotice('Select at least one online replica.', true);
  state.busy = true; $('pushButton').disabled = true; $('pushResult').textContent = 'Sending video to selected replicas…';
  try {
    const result = await request('/api/push', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ videoId, replicaIds }) });
    $('pushResult').textContent = result.message || 'Video sent to the selected replicas.';
    showNotice('Video distributed.');
    await refresh();
  } catch (error) { $('pushResult').textContent = 'Check the activity log for transfer details.'; showNotice(`Distribution failed: ${error.message}`, true); await refresh(true); }
  finally { state.busy = false; $('pushButton').disabled = false; }
});
const navigationLinks = [...document.querySelectorAll('.navigation .nav-link')];
function highlightNavigation() {
  const activeLink = navigationLinks.find(link => link.hash === window.location.hash) || navigationLinks[0];
  for (const link of navigationLinks) {
    link.classList.toggle('active', link === activeLink);
    if (link === activeLink) link.setAttribute('aria-current', 'location');
    else link.removeAttribute('aria-current');
  }
}
window.addEventListener('hashchange', highlightNavigation);
highlightNavigation();

$('refreshButton').addEventListener('click', () => refresh());
refresh();
setInterval(() => refresh(true), 4000);
