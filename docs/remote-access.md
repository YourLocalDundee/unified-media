# Remote access

How the server is reached from outside the LAN, and the reasoning behind the current setup.

Everything here is tailnet-only. Nothing in this document exposes anything to the public
internet; the edge story is unchanged — see `CLAUDE.md` §2.

## The shape

The media host is a tailnet member and advertises `<lan-subnet>` as a subnet route. The route is
approved, so any tailnet client that accepts routes reaches LAN addresses directly.

The practical consequence: **LAN addresses keep working from off-network, unchanged.** A client
that used `<lan-ip>` at home uses the same address, the same SSH config and the same
`known_hosts` entry from anywhere. There is no separate "remote" address to remember and no
split configuration to keep in sync.

The client needs `--accept-routes` (`RouteAll` in `tailscale debug prefs`) for this. Without it
the client joins the tailnet fine but the subnet route is ignored and LAN addresses stay dark,
which looks identical to the route not being approved.

## Addresses

Four addresses reach the host:

| Address | Path | Depends on |
| ------- | ---- | ---------- |
| `<lan-ip>` | subnet route | the subnet router being online |
| tailnet IP | direct tailnet | nothing beyond the tailnet |
| MagicDNS short name | MagicDNS | MagicDNS enabled on the client |
| MagicDNS full name | MagicDNS | same |

The tailnet address is the more robust way to reach *the host itself*, since it does not depend
on the subnet route. The LAN address is the more convenient, because it is the one already
written down everywhere else.

## Host keys

All four addresses are one machine and present the same SSH host key. Before trusting the new
names, compare the key at the new address against the one already trusted for the LAN address
rather than accepting blind:

```
ssh-keyscan -t ed25519 <tailnet-ip> | ssh-keygen -lf -
ssh-keygen -F <lan-ip>
```

Matching fingerprints prove it is the same host. `StrictHostKeyChecking=accept-new` would have
skipped that and trusted whatever answered.

Note the host runs Tailscale SSH alongside sshd. A connection to the tailnet address can be
taken by Tailscale SSH and held to its check policy instead of key auth, while the LAN address
always lands on sshd. Worth knowing when a connection that normally works suddenly asks for a
browser check — it is the SSH layer that changed, not the network.

## Key expiry

Node keys on the tailnet machines have expiry **disabled**.

The reason is the failure mode it removes. A node key that lapses while nobody is on-site drops
that machine off the tailnet, and if the machine is the subnet router it takes remote access to
the whole LAN with it — including the access needed to fix it. Expiry on a server whose purpose
is to be reachable is a scheduled outage with no one present to clear it.

The cost is real and worth writing down: those keys never rotate. A lost or compromised device
stays authorized until it is explicitly removed in the admin console. Removal, not expiry, is
the revocation path now. That trade is clearly right for an always-on server and more debatable
for phones, which are the devices that actually go missing.

## The single point of failure

One machine advertises `<lan-subnet>`, and it is the same machine everything else runs on. If it
is powered off, LAN addresses are unreachable from outside — and its tailnet address does not
help, because it is the same machine.

Nothing else on the tailnet covers for it. A second always-on device advertising the same route
would. Until then remote access has exactly one dependency, and it is worth knowing which one.
