'use strict';
// Parse and verify OpenSSH SSHSIG blobs (ssh-keygen -Y sign).
// Used by tests and documented for the receiver; the client signs with ssh-keygen.
const crypto = require('crypto');

function u32(buf, off) { return buf.readUInt32BE(off); }
function rdstr(buf, off) {
  const n = u32(buf, off);
  if (n > buf.length - off - 4 || n < 0) throw new Error('bad string');
  return { val: buf.subarray(off + 4, off + 4 + n), next: off + 4 + n };
}
function wrstr(s) {
  const b = Buffer.isBuffer(s) ? s : Buffer.from(s);
  const out = Buffer.alloc(4 + b.length);
  out.writeUInt32BE(b.length, 0);
  b.copy(out, 4);
  return out;
}

function parseArmor(text) {
  const m = String(text).match(/-----BEGIN SSH SIGNATURE-----([\s\S]+?)-----END SSH SIGNATURE-----/);
  if (!m) throw new Error('not an SSH signature');
  return Buffer.from(m[1].replace(/\s+/g, ''), 'base64');
}

function parseSig(buf) {
  if (buf.subarray(0, 6).toString() !== 'SSHSIG') throw new Error('bad magic');
  let off = 6;
  const ver = u32(buf, off); off += 4;
  if (ver !== 1) throw new Error('unsupported SSHSIG version');
  let s = rdstr(buf, off); const publickey = s.val; off = s.next;
  s = rdstr(buf, off); const namespace = s.val.toString(); off = s.next;
  s = rdstr(buf, off); const reserved = s.val; off = s.next;
  s = rdstr(buf, off); const hash_algorithm = s.val.toString(); off = s.next;
  s = rdstr(buf, off); const signature = s.val;
  return { publickey, namespace, reserved, hash_algorithm, signature };
}

function parsePublicKey(buf) {
  let s = rdstr(buf, 0); const typ = s.val.toString();
  if (typ === 'ssh-ed25519') {
    const k = rdstr(buf, s.next);
    return { typ, key: k.val };
  }
  if (typ === 'ssh-rsa') {
    const e = rdstr(buf, s.next);
    const n = rdstr(buf, e.next);
    return { typ, e: e.val, n: n.val };
  }
  return { typ };
}

function parseOpenSSHPublicLine(line) {
  const parts = String(line).trim().split(/\s+/);
  if (parts.length < 2) throw new Error('bad public key');
  const raw = Buffer.from(parts[1], 'base64');
  return { typ: parts[0], raw, parsed: parsePublicKey(raw), comment: parts.slice(2).join(' ') };
}

function signedBlob(namespace, hashAlg, message) {
  const h = crypto.createHash(hashAlg).update(message).digest();
  return Buffer.concat([
    Buffer.from('SSHSIG'),
    wrstr(namespace),
    wrstr(Buffer.alloc(0)),
    wrstr(hashAlg),
    wrstr(h)
  ]);
}

function parseSigAlg(sig) {
  const typ = rdstr(sig, 0);
  const blob = rdstr(sig, typ.next);
  return { typ: typ.val.toString(), blob: blob.val };
}

function rsaKey(e, n) {
  const toB64 = (b) => {
    let s = b[0] & 0x80 ? Buffer.concat([Buffer.from([0]), b]) : b;
    return s.toString('base64');
  };
  return crypto.createPublicKey({
    key: `-----BEGIN RSA PUBLIC KEY-----\n${Buffer.concat([
      // PKCS#1 RSAPublicKey via KeyObject from jwk is easier
    ])}`,
    format: 'pem',
    type: 'pkcs1'
  });
}

function rsaFromParts(e, n) {
  const toInt = (b) => {
    const pad = b[0] & 0x80 ? Buffer.concat([Buffer.from([0]), b]) : b;
    return pad.toString('base64url');
  };
  return crypto.createPublicKey({
    key: { kty: 'RSA', e: toInt(e), n: toInt(n) },
    format: 'jwk'
  });
}

function verify(message, armor, allowedKeys, namespace) {
  const sig = parseSig(Buffer.isBuffer(armor) && armor[0] === 83 && armor[1] === 83 ? armor : parseArmor(armor));
  if (sig.namespace !== namespace) return { ok: false, reason: 'namespace' };
  const pk = parsePublicKey(sig.publickey);
  const allowed = (allowedKeys || []).map(k => (typeof k === 'string' ? parseOpenSSHPublicLine(k) : k));
  const match = allowed.some(k => k.raw.equals(sig.publickey) || (k.parsed && k.parsed.typ === pk.typ && (
    (pk.typ === 'ssh-ed25519' && k.parsed.key && k.parsed.key.equals(pk.key)) ||
    (pk.typ === 'ssh-rsa' && k.parsed.n && k.parsed.n.equals(pk.n))
  )));
  if (!match) return { ok: false, reason: 'key_not_allowed' };
  const data = signedBlob(sig.namespace, sig.hash_algorithm, message);
  const inner = parseSigAlg(sig.signature);
  try {
    if (pk.typ === 'ssh-ed25519' && (inner.typ === 'ssh-ed25519' || inner.typ === 'ed25519')) {
      const key = crypto.createPublicKey({
        key: Buffer.concat([
          // SPKI for Ed25519
          Buffer.from('302a300506032b6570032100', 'hex'),
          pk.key
        ]),
        format: 'der',
        type: 'spki'
      });
      const ok = crypto.verify(null, data, key, inner.blob);
      return ok ? { ok: true, typ: pk.typ } : { ok: false, reason: 'verify' };
    }
    if (pk.typ === 'ssh-rsa' && /^rsa-sha2-(256|512)$/.test(inner.typ)) {
      const key = rsaFromParts(pk.e, pk.n);
      const hash = inner.typ === 'rsa-sha2-512' ? 'sha512' : 'sha256';
      const ok = crypto.verify(hash, data, key, inner.blob);
      return ok ? { ok: true, typ: pk.typ } : { ok: false, reason: 'verify' };
    }
    return { ok: false, reason: 'unsupported_alg' };
  } catch (e) {
    return { ok: false, reason: 'verify_error' };
  }
}

module.exports = { parseArmor, parseSig, parseOpenSSHPublicLine, parsePublicKey, verify, signedBlob };
