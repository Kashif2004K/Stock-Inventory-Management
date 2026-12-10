import { spawn, spawnSync } from 'node:child_process';

const isWindows = process.platform === 'win32';
const npmCmd = isWindows ? 'npm.cmd' : 'npm';

// Node 20+ refuses to spawn `.cmd`/`.bat` files without a shell (EINVAL), so the
// Windows command needs `shell: true`. Arguments here are static — no user input.
const spawnOptions = { stdio: 'inherit', shell: isWindows };

const commands = [
  ['--workspace=server', 'run', 'dev'],
  ['--workspace=client', 'run', 'dev']
];

const children = commands.map((args) => {
  const child = spawn(npmCmd, args, spawnOptions);

  child.on('error', (error) => {
    console.error(`Failed to start "${npmCmd} ${args.join(' ')}":`, error.message);
    shutdown('SIGTERM');
    process.exitCode = 1;
  });

  return child;
});

function shutdown(signal) {
  for (const child of children) {
    if (child.killed || !child.pid) continue;
    if (isWindows) {
      // The child is a shell wrapper; kill its whole tree so node/Vite don't survive.
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      child.kill(signal);
    }
  }
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

for (const child of children) {
  child.on('exit', (code) => {
    if (code && code !== 0) {
      shutdown('SIGTERM');
      process.exitCode = code;
    }
  });
}
