import crypto from 'node:crypto';

/**
 * xbloom App 的请求体加密方式：
 * 表单 JSON → UTF-8 字节 → 按 117 字节分块 → 每块用 1024 位 RSA 公钥做 PKCS#1 v1.5 加密
 * → 拼接密文 → base64。服务端按同样的分块方式解密。
 */
const PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQC4LF40GZ72SdhMyl765K/i4nY5CPcH
z2Q1IKWKZ9S79xmK7G8pUhbVf4EZLvnNF1+9IvOFQUKV5Z7ZNNviqSpnql9tAT+8+J/He
0R7pcirvVSxgdr2i9V/C/gmqAEZ5qVTzRnd3uWdFoKzPdEBxP0IporJ1VBbCv90yBSOhVx
O+QIDAQAB
-----END PUBLIC KEY-----`;

/** 1024 位密钥的密文块是 128 字节，PKCS#1 v1.5 填充占 11 字节 */
const PLAINTEXT_BLOCK_SIZE = 128 - 11;

/** 模拟 Gson 默认行为：值为 null 的字段不参与序列化 */
export function pruneNulls(value) {
  if (Array.isArray(value)) return value.map(pruneNulls);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === null || v === undefined) continue;
      out[k] = pruneNulls(v);
    }
    return out;
  }
  return value;
}

export function encryptForm(form) {
  const plain = Buffer.from(JSON.stringify(pruneNulls(form)), 'utf8');
  const blocks = [];
  for (let offset = 0; offset < plain.length; offset += PLAINTEXT_BLOCK_SIZE) {
    const chunk = plain.subarray(offset, offset + PLAINTEXT_BLOCK_SIZE);
    blocks.push(
      crypto.publicEncrypt({ key: PUBLIC_KEY_PEM, padding: crypto.constants.RSA_PKCS1_PADDING }, chunk),
    );
  }
  return Buffer.concat(blocks).toString('base64');
}
