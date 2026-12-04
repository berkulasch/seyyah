// `npm start`: everything Seyyah needs, in order.
// 1. .env with local database passwords (generated once)  2. Docker running
// 3. MySQL container up and healthy                          4. the web server
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const ENV = path.join(ROOT, '.env');
const say = (m) => console.log(`· ${m}`);
const die = (m) => { console.error(`✗ ${m}`); process.exit(1); };
const run = (cmd, args, opts = {}) => spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', ...opts });

// 1 ─ .env
if (!fs.existsSync(ENV)) {
  const pw = () => crypto.randomBytes(18).toString('base64url');
  fs.writeFileSync(ENV, [
    '# Local settings for Seyyah. Not committed (see .gitignore).',
    'PORT=5317',
    'DB_HOST=127.0.0.1',
    'DB_PORT=3306',
    'DB_NAME=seyyah',
    'DB_USER=seyyah',
    `DB_PASSWORD=${pw()}`,
    `DB_ROOT_PASSWORD=${pw()}`,
    '',
  ].join('\n'));
  say('.env oluşturuldu (yerel veritabanı şifreleri)');
}
for (const line of fs.readFileSync(ENV, 'utf8').split('\n')) {
  const m = /^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
  if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
}

// 2 ─ Docker
const dockerUp = () => run('docker', ['info', '--format', '{{.ServerVersion}}']).status === 0;
if (!dockerUp()) {
  if (process.platform === 'darwin') {
    say('Docker kapalı, açılıyor…');
    if (run('open', ['-a', 'OrbStack']).status !== 0) run('open', ['-a', 'Docker']);
    for (let i = 0; i < 60 && !dockerUp(); i++) spawnSync('sleep', ['1']);
  }
  if (!dockerUp()) die('Docker çalışmıyor. OrbStack ya da Docker Desktop\'ı açıp tekrar dene.');
}

// 3 ─ MySQL
say('MySQL hazırlanıyor (ilk seferde imaj indirilir, biraz sürebilir)…');
const up = run('docker', ['compose', 'up', '-d', '--wait', 'db'], { stdio: ['ignore', 'ignore', 'pipe'] });
if (up.status !== 0) die(`MySQL başlatılamadı:\n${up.stderr}`);
say('MySQL hazır');

// 4 ─ web server
require(path.join(ROOT, 'server.js'));
