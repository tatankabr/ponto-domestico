'use strict';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ponto-test-'));
process.env.CF_ACCESS_TEAM_DOMAIN = 'exemplo.cloudflareaccess.com';
process.env.CF_ACCESS_AUD = 'aud123';
process.env.ADMIN_EMAILS = 'patrao@example.com';
process.env.ADMIN_PASSWORD = 'senha-de-teste-123';

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256' };
global.fetch = async () => ({ ok: true, json: async () => ({ keys: [jwk] }) });
const { verifyAccessJwt, inCidr } = require('../server');

function jwt(payload, key = privateKey, kid = 'k1') {
  const h = Buffer.from(JSON.stringify({ alg: 'RS256', kid })).toString('base64url');
  const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.sign('RSA-SHA256', Buffer.from(`${h}.${p}`), key).toString('base64url');
  return `${h}.${p}.${sig}`;
}
const now = Math.floor(Date.now() / 1000);
const good = { aud: ['aud123'], exp: now + 600, iss: 'https://exemplo.cloudflareaccess.com', email: 'patrao@example.com' };

test('JWT válido do Access é aceito', async () => { assert.equal((await verifyAccessJwt(jwt(good))).email, 'patrao@example.com'); });
test('JWT com aud, e-mail, validade ou assinatura errados é recusado', async () => {
  await assert.rejects(verifyAccessJwt(jwt({ ...good, aud: ['outro'] })));
  await assert.rejects(verifyAccessJwt(jwt({ ...good, email: 'x@y.com' })));
  await assert.rejects(verifyAccessJwt(jwt({ ...good, exp: now - 5 })));
  await assert.rejects(verifyAccessJwt(jwt({ ...good, iss: 'https://outro.cloudflareaccess.com' })));
  const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  await assert.rejects(verifyAccessJwt(jwt(good, other)));
});
test('CIDR da rede local', () => {
  assert.ok(inCidr('192.168.1.10', '192.168.1.0/24'));
  assert.ok(inCidr('::ffff:192.168.1.10', '192.168.1.0/24'));
  assert.ok(!inCidr('172.18.0.5', '192.168.1.0/24'));
});
