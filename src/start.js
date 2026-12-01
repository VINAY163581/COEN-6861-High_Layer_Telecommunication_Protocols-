'use strict';
const { spawn } = require('node:child_process');
const path = require('node:path');
const children = ['origin', 'replica-a', 'replica-b', 'controller'].map(role => {
  const child = spawn(process.execPath, [path.join(__dirname, 'service.js'), role], { stdio: 'inherit' });
  child.on('exit', (code, signal) => {
    if (!stopping) {
      console.error(`${role} stopped unexpectedly (${signal || code}); stopping the application.`);
      stop();
      process.exitCode = 1;
    }
  });
  return child;
});
let stopping = false;
function stop() {
  if (stopping) return;
  stopping = true;
  for (const child of children) if (!child.killed) child.kill('SIGTERM');
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
