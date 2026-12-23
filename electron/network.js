// Prefer a private network interface over the default route, which may be a VPN.
const os = require('node:os');

const TUNNEL = /^(utun|ipsec|ppp|tun|tap|wg|nordlynx|tailscale)/i;
const isPrivate = address => /^(192\.168|10|172\.(1[6-9]|2\d|3[01]))\./.test(address);
// The range private networks such as NordVPN's Meshnet hand out.
const isMesh = address => /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(address);

function network(interfaces = os.networkInterfaces()) {
  const all = Object.entries(interfaces).flatMap(([name, list]) => (list || [])
    .filter(({ family, internal }) => family === 'IPv4' && !internal).map(({ address }) => ({ name, address })));
  const local = all.filter(({ name, address }) => !TUNNEL.test(name) && isPrivate(address)).sort((a, b) =>
    /^en/.test(b.name) - /^en/.test(a.name));
  return { address: local[0]?.address || '', vpn: all.some(({ name }) => TUNNEL.test(name)) };
}

module.exports = { network, isPrivate, isMesh };
