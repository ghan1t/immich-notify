import { request as httpRequest, type RequestOptions } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { lookup } from 'node:dns';
import { isIP } from 'node:net';

export function privateAddress(address: string): boolean {
  const ip = address.toLowerCase().replace(/^\[|\]$/g, '');
  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  return isIP(ip) === 6 && (ip === '::1' || /^f[cd]/.test(ip) || (ip.startsWith('::ffff:') && privateAddress(ip.slice(7))));
}

// Validate the actual connection address in lookup(), rather than resolving once and
// letting fetch resolve a second time. Browser input never selects the upstream host.
export async function lanGet(url: URL, apiKey: string, limit: number): Promise<Response> {
  return lanRequest(url, apiKey, limit);
}

// The same pinned LAN connection is used for the narrowly allowed comment write.
export async function lanRequest(url: URL, apiKey: string, limit: number, body?: string): Promise<Response> {
  const literal = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(literal) && !privateAddress(literal)) throw Object.assign(new Error('Immich must use a private LAN or loopback address.'), { code: 'IMMICH_PUBLIC_ADDRESS' });
  return new Promise((resolve, reject) => {
    const options: RequestOptions & { autoSelectFamily: boolean } = {
      method: body === undefined ? 'GET' : 'POST', autoSelectFamily: false, headers: { 'x-api-key': apiKey, Accept: 'application/json, image/*',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }) },
      lookup(hostname, _options, callback) {
        lookup(hostname, { all: true }, (error, addresses) => {
          if (error) { callback(error, '', 4); return; }
          if (!addresses.length) {
            callback(Object.assign(new Error('Immich hostname returned no addresses.'), { code: 'ENOTFOUND' }), '', 4); return;
          }
          if (addresses.some(item => !privateAddress(item.address))) {
            callback(Object.assign(new Error('Immich hostname must resolve only to private LAN addresses.'), { code: 'IMMICH_PUBLIC_ADDRESS' }), '', 4); return;
          }
          // A single validated address is pinned for this connection.
          callback(null, addresses[0].address, addresses[0].family);
        });
      }
    };
    const request = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url, options, response => {
      const chunks: Buffer[] = []; let size = 0;
      response.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > limit) {
          const error = Object.assign(new Error('Immich response exceeded the configured safety limit.'), { code: 'IMMICH_RESPONSE_LIMIT' });
          reject(error); response.destroy(); request.destroy(error);
        }
        else chunks.push(chunk);
      });
      response.on('error', reject);
      response.on('end', () => resolve(new Response([204, 304].includes(response.statusCode ?? 0) ? null : Buffer.concat(chunks), { status: response.statusCode ?? 502,
        headers: { 'Content-Type': String(response.headers['content-type'] ?? '') } })));
    });
    const timeout = setTimeout(() => request.destroy(Object.assign(new Error('Immich request timed out.'), { code: 'ETIMEDOUT' })), 15_000);
    request.on('close', () => clearTimeout(timeout));
    request.on('error', reject); request.end(body);
  });
}
