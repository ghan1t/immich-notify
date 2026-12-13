import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { request } from 'node:http';

const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

// Use node:http: fetch may discard an explicit Host override. The test connects
// to loopback while reproducing the public Host sent by Tunnel/Caddy.
function fetch(url: string, init: RequestInit = {}): Promise<Response> {
  return new Promise((resolve, reject) => {
    const req = request(url, { method: init.method, headers: Object.fromEntries(new Headers(init.headers)) }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve(new Response(Buffer.concat(chunks), {
        status: res.statusCode,
        headers: Object.fromEntries(Object.entries(res.headers).filter(([, value]) => value !== undefined).map(([key, value]) => [key, String(value)]))
      })));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(5000, () => req.destroy(new Error('HTTP request timed out')));
    req.end(init.body);
  });
}

test('release container protects pages, APIs and image; retains private keys across restarts', async () => {
  const name = `immich-smoke-${process.pid}-${Date.now()}`;
  const volume = `${name}-data`;
  let created = false;
  let publicHost = 'immich-notify.example.test';
  const headers = () => ({ Host: publicHost });
  try {
    docker('volume', 'create', volume);
    function launch(localFlags = false) {
      docker('run', '-d', '--name', name, '--read-only', '--tmpfs', '/tmp', '--cap-drop', 'ALL',
        '--security-opt', 'no-new-privileges:true', '-p', '127.0.0.1::3000',
        '--mount', `type=volume,source=${volume},target=/data`,
        '-e', 'CF_ACCESS_TEAM_DOMAIN=https://example-team.cloudflareaccess.com',
        '-e', 'CF_ACCESS_AUD=container-test-audience',
        '-e', 'APP_ADMIN_EMAILS=alice@example.com',
        '-e', 'VAPID_SUBJECT=mailto:tests@example.test',
        '-e', `APP_ORIGIN=https://${publicHost}`,
        ...(localFlags ? ['-e', 'AUTH_MODE=local', '-e', 'LOCAL_PUSH_TEST=true'] : []),
        process.env.CONTAINER_IMAGE || 'immich-notify:0.0.0-dev');
      created = true;
    }
    launch();
    let origin = 'http://' + docker('port', name, '3000/tcp');
    async function wait() {
      for (let attempt = 0; attempt < 100; attempt++) {
        try { const response = await fetch(origin, { headers: headers() }); if (response.status === 401) return; }
        catch { /* Container startup. */ }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error('Container did not start in Access mode: ' + docker('logs', name));
    }
    await wait();
    for (const path of ['/', '/config', '/api/mentions/unknown/thumbnail', '/api/push/subscriptions', '/devices']) {
      const response = await fetch(origin + path, { headers: headers() });
      assert.equal(response.status, 401, path);
      assert.equal(response.headers.get('cache-control'), 'no-store');
    }
    const spoofed = await fetch(origin + '/api/push/subscriptions', {
      method: 'POST', headers: { ...headers(), 'Content-Type': 'application/json', 'cf-access-jwt-assertion': 'not-a-signed-token', 'cf-access-authenticated-user-email': 'alice@example.com' }
    });
    assert.equal(spoofed.status, 401);
    assert.equal((await fetch(origin + '/api/push/subscriptions', {
      method: 'POST', headers: { ...headers(), Origin: `https://${publicHost}`, 'Content-Type': 'text/plain' }, body: 'test'
    })).status, 401, 'Same-origin form reaches authentication instead of failing CSRF');
    assert.equal((await fetch(origin, { headers: { Host: 'attacker.example' } })).status, 403);
    // Kit's own form CSRF checks must still reject foreign browser origins.
    assert.equal((await fetch(origin + '/api/push/subscriptions', {
      method: 'POST', headers: { ...headers(), Origin: 'https://attacker.example', 'Content-Type': 'text/plain' }, body: 'test'
    })).status, 403);
    // Seed a current-format enrollment through the real compiled storage class.
    // No authentication bypass or diagnostic endpoint is added to the image.
    const seed = `import fs from 'node:fs';
      import crypto from 'node:crypto';
      const directory='/app/build/server/chunks/';
      const file=fs.readdirSync(directory).find(file=>file.endsWith('.js') && fs.readFileSync(directory+file,'utf8').includes('CREATE TABLE subscriptions'));
      const module=await import(directory+file);
      const storage=Object.values(module).find(value=>value && typeof value.save==='function' && typeof value.config==='function');
      const config=await storage.config();
      await storage.save({id:'container-device',owner:'container@example.test',origin:'https://${publicHost}',savedAt:new Date().toISOString(),
        subscription:{endpoint:'https://fcm.googleapis.com/fcm/send/container-fixture-never-send',expirationTime:null,keys:{p256dh:config.publicKey,auth:crypto.randomBytes(16).toString('base64url')}}});`;
    docker('exec', name, 'node', '--input-type=module', '-e', seed);
    const check = `const fs = require('fs'); const crypto = require('crypto');
      const manifest=JSON.parse(fs.readFileSync('/app/package.json','utf8'));
      if (manifest.scripts || manifest.devDependencies) throw Error('Development metadata must not ship');
      if (fs.existsSync('/app/build/server/entries/endpoints/api/local/identity')) throw Error('Local identity route must not ship');
      if (process.getuid() === 0) throw Error('Must run as non-root');
      for (const p of ['/app/.env','/app/.data','/app/.git','/app/tests','/app/src','/app/assets/mountain.jpg','/app/scripts/local-container.mjs','/app/build/worker.mjs','/app/scripts/send-test.mjs']) {
        if (fs.existsSync(p)) throw Error('Unexpected image file: ' + p);
      }
      for (const file of fs.readdirSync('/app/build', {recursive:true}).filter(file=>file.endsWith('.js'))) {
        const code=fs.readFileSync('/app/build/'+file,'utf8');
        for (const marker of ['Local test user','local-test-user','sample-mention','mountain.jpg','importLegacy','lastAttemptAt','PUSH_TEST_ADMIN_EMAILS','/api/local/identity']) {
          if (code.includes(marker)) throw Error('Local diagnostic code in runtime artifact: '+marker);
        }
      }
      if (fs.readdirSync('/app/build',{recursive:true}).some(file=>file.endsWith('.map'))) throw Error('Source maps must not ship local-auth source in Docker');
      if ((fs.statSync('/data/push-config.json').mode & 511) !== 384) throw Error('Keys must be mode 0600');
      const {DatabaseSync}=require('node:sqlite');
      const db=new DatabaseSync('/data/immich-notify.sqlite');
      const devices=db.prepare('SELECT record FROM subscriptions').all();
      if (devices.length!==1) throw Error('Enrollment must persist');
      if (db.prepare('PRAGMA user_version').get().user_version!==3) throw Error('Unexpected schema');
      db.close();
      console.log(crypto.createHash('sha256').update(fs.readFileSync('/data/push-config.json')).update(JSON.stringify(devices)).digest('hex'));`;
    const before = docker('exec', name, 'node', '-e', check);
    docker('restart', name);
    // Docker may allocate a different ephemeral host port when restarting.
    origin = 'http://' + docker('port', name, '3000/tcp');
    await wait();
    assert.equal(docker('exec', name, 'node', '-e', check), before);
    docker('rm', '-f', name);
    created = false;
    launch(true);
    // Even a direct container-loopback connection plus runtime opt-in flags
    // cannot restore authentication code excluded at build time.
    let localStatus = '';
    for (let attempt = 0; attempt < 50; attempt++) {
      try {
        localStatus = docker('exec', name, 'node', '-e', 'fetch("http://127.0.0.1:3000",{headers:{Host:"localhost:3000"}}).then(response=>console.log(response.status))');
        break;
      } catch { await new Promise(resolve => setTimeout(resolve, 100)); }
    }
    assert.equal(localStatus, '403', 'local runtime flags cannot bypass Docker authentication');
    // Reuse the identical image and data at another runtime origin, no rebuild.
    docker('rm', '-f', name);
    created = false;
    publicHost = 'notifications.example.org';
    launch();
    origin = 'http://' + docker('port', name, '3000/tcp');
    await wait();
    assert.equal((await fetch(origin + '/api/mentions/unknown/thumbnail', { headers: headers() })).status, 401);
    assert.equal((await fetch(origin, { headers: { Host: 'immich-notify.example.test' } })).status, 403);
    assert.equal(docker('exec', name, 'node', '-e', check), before);
  } finally {
    if (created) docker('rm', '-f', name);
    docker('volume', 'rm', volume);
  }
});
