# TypeScript mDNS peer discovery demo

## 重要警告

这个 demo 是**刻意绕开** `bonjour-service` 的危险默认行为来写的。

如果你调用 `bonjour.publish(...)` 时**没有显式传 `host`**，这个库默认会使用**本机 hostname**。
在 macOS 上，这可能与系统 `mDNSResponder` 已经拥有的 hostname 冲突。
后果非常坑，而且影响真实机器状态：

- 你的 Mac 可能会自动修改自己的本地 hostname
- 例如 `9700x.local` 可能突然变成 `9700x-2.local`、`9700x-4.local`
- 之前记住旧 hostname 的人或设备，可能会突然找不到这台机器

这是一个非常坑的默认行为。

因此，这个 demo **绝不会发布系统 hostname**。
每个 peer 都只发布独立的 demo host，例如 `alpha-4101.local`。
如果 publish probe 检测到冲突，进程会直接报错退出，不会继续运行。

This demo shows two TypeScript peers that both:

- publish themselves with mDNS
- browse the same mDNS service type
- detect when another peer comes up or goes down

Both peers also start a small HTTP server so you can verify the discovered port.

## Install

```bash
pnpm install
```

## 在一个终端里同时运行两个 peer

```bash
pnpm start
```

Expected output:

- `mdns-published`: this peer has registered its service
- `peer-up`: another peer was discovered through mDNS
- `unpublish-sending` / `unpublish-done`: this peer is leaving and has completed the mDNS unpublish flow
- `peer-down`: another peer left the network

## Run peers manually in two terminals

Terminal 1:

```bash
pnpm peer:alpha
```

Terminal 2:

```bash
pnpm peer:beta
```

## Verify discovery

After both peers are up, open:

```bash
curl http://127.0.0.1:4101
curl http://127.0.0.1:4102
```

Each response includes `seenPeers`, which proves the peer discovered the other one.

## How it demonstrates mDNS

- registration: `bonjour.publish(...)`
- broadcast/announcement: handled by the mDNS library after publish
- discovery: `bonjour.find(...)`
- leave notification: goodbye packet handled by `service.stop(...)`
