import { promises as dns, LookupAddress } from 'dns';
import { Agent } from 'https';
import { BlockList, isIP } from 'net';

const blockedIPv4 = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as Array<[string, number]>) blockedIPv4.addSubnet(address, prefix, 'ipv4');

const globalIPv6 = new BlockList();
globalIPv6.addSubnet('2000::', 3, 'ipv6');
const blockedIPv6 = new BlockList();
for (const [address, prefix] of [
  ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20],
] as Array<[string, number]>) blockedIPv6.addSubnet(address, prefix, 'ipv6');

export function isPublicImageAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !blockedIPv4.check(address, 'ipv4');
  if (family === 6) return globalIPv6.check(address, 'ipv6') && !blockedIPv6.check(address, 'ipv6');
  return false;
}

type ResolveHost = (hostname: string) => Promise<LookupAddress[]>;

/** Only configured HTTPS hosts are allowed; connect to the validated DNS result. */
export async function createImageDownloadAgent(
  rawUrl: unknown,
  allowedHosts: string,
  resolveHost: ResolveHost = (hostname) => dns.lookup(hostname, { all: true, verbatim: true }),
): Promise<Agent> {
  if (typeof rawUrl !== 'string') throw new Error('上游图片下载地址不合法');
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error('上游图片下载地址不合法');
  }
  const hostname = url.hostname.toLowerCase();
  const permitted = new Set(allowedHosts.split(',').map((item) => item.trim().toLowerCase()).filter(Boolean));
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.port ||
      isIP(hostname.replace(/^\[|\]$/g, '')) || hostname.endsWith('.') || !permitted.has(hostname)) {
    throw new Error('上游图片下载地址不在允许列表或不符合 HTTPS 要求');
  }

  const addresses = await resolveHost(hostname);
  if (!addresses.length || addresses.some(({ address }) => !isPublicImageAddress(address))) {
    throw new Error('上游图片下载地址解析结果不安全');
  }
  const pinned = addresses[0];
  return new Agent({
    lookup: (requestedHost, options, callback) => {
      if (requestedHost.toLowerCase() !== hostname) {
        callback(new Error('图片下载主机不匹配'), '', 0);
      } else if (options.all) {
        callback(null, [pinned]);
      } else {
        callback(null, pinned.address, pinned.family);
      }
    },
  });
}
