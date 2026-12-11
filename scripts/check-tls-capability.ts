import { versions } from 'node:process';
import { createSecureContext } from 'node:tls';

const { node, openssl } = versions;
const [major = 0, minor = 0] = openssl.split('.').map(Number);
const group = 'X25519MLKEM768';

if (!(major > 3 || (major === 3 && minor >= 5))) {
  throw new Error(`Node ${node} reports OpenSSL ${openssl}. OpenSSL 3.5+ is required.`);
}

// ecdhCurve accepts OpenSSL TLS group names.
// https://nodejs.org/download/release/v22.23.5/docs/api/tls.html#tlscreatesecurecontextoptions
createSecureContext({ minVersion: 'TLSv1.3', ecdhCurve: group });
console.log(
  `Node ${node} / OpenSSL ${openssl} accepts ${group} in a TLS 1.3 context (capability only).`,
);
