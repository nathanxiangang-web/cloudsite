import {lookup} from 'node:dns/promises';
import {BlockList} from 'node:net';
import {normalizeDownloadClientIp as normalize} from './download-limiter.mjs';

// https://www.cloudflare.com/ips-v4 and https://www.cloudflare.com/ips-v6
const edges = new BlockList();
for (const cidr of [
  '173.245.48.0/20','103.21.244.0/22','103.22.200.0/22','103.31.4.0/22','141.101.64.0/18',
  '108.162.192.0/18','190.93.240.0/20','188.114.96.0/20','197.234.240.0/22','198.41.128.0/17',
  '162.158.0.0/15','104.16.0.0/13','104.24.0.0/14','172.64.0.0/13','131.0.72.0/22',
  '2400:cb00::/32','2606:4700::/32','2803:f800::/32','2405:b500::/32','2405:8100::/32',
  '2a06:98c0::/29','2c0f:f248::/32'
]) {
  const [address, prefix] = cidr.split('/');
  edges.addSubnet(address, Number(prefix), address.includes(':') ? 'ipv6' : 'ipv4');
}

// Traefik replaces X-Real-IP at the public entry point. Ignore direct requests'
// forwarded headers. Only trust CF-Connecting-IP behind a Cloudflare edge.
export async function traefikClient(req, resolve = lookup) {
  const peer = normalize(req.socket.remoteAddress);
  const addresses = await resolve('traefik', {all:true});
  if (!addresses.some(x => normalize(x.address) === peer)) return peer;
  const upstream = normalize(req.headers['x-real-ip']);
  return edges.check(upstream, upstream.includes(':') ? 'ipv6' : 'ipv4')
    ? normalize(req.headers['cf-connecting-ip']) : upstream;
}
