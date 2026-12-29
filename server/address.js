import { BlockList, isIP, isIPv4 } from 'node:net';

const privateV4 = new BlockList();
for (const [network, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24],
  ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
  ['224.0.0.0', 4], ['240.0.0.0', 4],
  ['168.63.129.16', 32], // Azure's host service, reachable from inside any Azure machine
]) privateV4.addSubnet(network, bits, 'ipv4');

/** The eight 16-bit groups of an IPv6 address in any spelling. */
function groupsOf(address) {
  const plain = new URL(`http://[${address.split('%')[0]}]`).hostname.slice(1, -1);
  const [head, tail] = plain.split('::').map((part) => (part ? part.split(':') : []));
  const middle = tail ? Array(8 - head.length - tail.length).fill('0') : [];
  return [...head, ...middle, ...(tail ?? [])].map((group) => parseInt(group, 16));
}

/** What stands for one connection to the internet: an IPv4 address, or the /64 of an IPv6 one. */
export function connectionOf(address) {
  if (isIPv4(address)) return address;
  if (isIP(address) !== 6) return 'unknown';
  const groups = groupsOf(address);
  if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
    const [high, low] = groups.slice(6);
    return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
  }
  return groups.slice(0, 4).map((group) => group.toString(16)).join(':');
}

function isPublicV6(address) {
  const groups = groupsOf(address);
  const startsWith = (...prefix) => prefix.every((group, i) => groups[i] === group);

  const mapped = startsWith(0, 0, 0, 0, 0, 0xffff);
  const nat64 = startsWith(0x64, 0xff9b, 0, 0, 0, 0);
  if (mapped || nat64) {
    const [high, low] = groups.slice(6);
    return isPublicAddress(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
  }

  const globalUnicast = groups[0] >> 13 === 1; // 2000::/3
  const special = groups[0] === 0x2001 && groups[1] < 0x200; // Teredo, ORCHID, benchmarking
  const documentation = startsWith(0x2001, 0xdb8) || groups[0] === 0x3fff;
  const sixToFour = groups[0] === 0x2002; // carries an IPv4 address of anyone's choosing
  return globalUnicast && !special && !documentation && !sixToFour;
}

/** True only for addresses on the open internet. Anything unrecognised counts as private. */
export function isPublicAddress(address) {
  if (isIPv4(address)) return !privateV4.check(address, 'ipv4');
  return isIP(address) === 6 && isPublicV6(address);
}
