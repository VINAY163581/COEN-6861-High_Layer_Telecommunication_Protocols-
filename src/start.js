'use strict';
const { spawn, spawnSync } = require('node:child_process');
const path = require('node:path');

const tlsDir = path.resolve(process.env.CDN_TLS_DIR || path.join(process.env.TMPDIR || '/tmp', 'coen6861-h2-native'));
const tlsInit = path.join(__dirname, '..', 'scripts', 'init-tls.sh');
const setup = spawnSync('sh', [tlsInit, tlsDir], { stdio: 'inherit' });
if (setup.error || setup.status !== 0) {
  if (setup.error) console.error(`Could not initialize TLS: ${setup.error.message}`);
  process.exit(setup.status || 1);
}

const env = { ...process.env, CDN_TLS_DIR: tlsDir };
const children = [];
let stopping = false;

function stop() {
  if (stopping) return;
  stopping = true;
  for (const child of children) if (!child.killed) child.kill('SIGTERM');
}

for (const role of ['origin', 'replica-a', 'replica-b', 'controller']) {
  const child = spawn(process.execPath, [path.join(__dirname, 'service.js'), role], { stdio: 'inherit', env });
  children.push(child);
  child.on('error', error => {
    console.error(`${role} could not start: ${error.message}`);
    process.exitCode = 1;
    stop();
  });
  child.on('exit', (code, signal) => {
    if (!stopping) {
      console.error(`${role} stopped unexpectedly (${signal || code}); stopping the application.`);
      process.exitCode = 1;
      stop();
    }
  });
}

process.on('SIGINT', stop);
process.on('SIGTERM', stop);
