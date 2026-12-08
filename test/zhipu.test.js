import assert from 'node:assert/strict';
import test from 'node:test';

import { PROVIDERS, buildJwt } from '../src/ai/zhipu.js';

test('三种接入方式的端点符合智谱文档', () => {
  assert.equal(PROVIDERS.coding.baseUrl, 'https://open.bigmodel.cn/api/coding/paas/v4');
  assert.equal(PROVIDERS['coding-zai'].baseUrl, 'https://api.z.ai/api/coding/paas/v4');
  assert.equal(PROVIDERS.standard.baseUrl, 'https://open.bigmodel.cn/api/paas/v4');
});

test('Coding Plan 默认模型在套餐支持的范围内', () => {
  for (const key of ['coding', 'coding-zai']) {
    assert.match(PROVIDERS[key].models.parse, /^glm-5\.(3-flash|3|4)$/);
    assert.match(PROVIDERS[key].models.search, /^glm-5\.(3-flash|3|4)$/);
  }
});

test('JWT 用 id.secret 签出来，payload 里只放 id', () => {
  const [header, payload, signature] = buildJwt('myid.mysecret').split('.');

  assert.deepEqual(JSON.parse(Buffer.from(header, 'base64url').toString()), {
    alg: 'HS256',
    sign_type: 'SIGN',
  });

  const claims = JSON.parse(Buffer.from(payload, 'base64url').toString());
  assert.equal(claims.api_key, 'myid');
  assert.equal(typeof claims.exp, 'number');
  assert.equal(typeof claims.timestamp, 'number');
  assert.ok(claims.exp > Date.now(), 'exp 要在未来');
  assert.ok(claims.timestamp <= Date.now(), 'timestamp 不能超前');
  assert.ok(signature.length > 20);

  // 换 secret 签名就变，同 secret 长度一致
  const other = buildJwt('myid.anothersecret').split('.')[2];
  assert.notEqual(other, signature);
});
