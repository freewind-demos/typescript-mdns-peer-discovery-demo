import http from 'node:http'
import os from 'node:os'
import process from 'node:process'

import Bonjour from 'bonjour-service'

const serviceType = 'freewind-mdns-demo'

type PeerState = {
  name: string
  host: string
  port: number
  txt: Record<string, string>
  lastSeenAt: string
}

type RuntimeConfig = {
  name: string
  port: number
  instanceId: string
}

const publishTimeoutMs = 3_000
const parseArgs = (): RuntimeConfig => {
  const argMap = new Map<string, string>()

  for (let index = 2; index < process.argv.length; index += 1) {
    const current = process.argv[index]
    if (!current.startsWith('--')) {
      continue
    }

    const key = current.slice(2)
    const value = process.argv[index + 1]
    if (!value || value.startsWith('--')) {
      continue
    }

    argMap.set(key, value)
    index += 1
  }

  const port = Number(argMap.get('port') ?? '4101')
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error(`Invalid --port: ${argMap.get('port') ?? ''}`)
  }

  const name = argMap.get('name') ?? os.hostname()
  const instanceId = argMap.get('instance-id') ?? `${name}-${port}`

  return {
    name,
    port,
    instanceId,
  }
}

const config = parseArgs()
const startedAt = new Date().toISOString()
const peers = new Map<string, PeerState>()
const serviceHost = `${config.instanceId}.local`

const log = (message: string, extra?: unknown) => {
  const prefix = `[${config.name}:${config.port}]`
  if (extra === undefined) {
    console.log(`${prefix} ${message}`)
    return
  }

  console.log(`${prefix} ${message}`, extra)
}

const server = http.createServer((req, res) => {
  const payload = JSON.stringify(
    {
      instanceId: config.instanceId,
      name: config.name,
      port: config.port,
      serviceType,
      startedAt,
      seenPeers: Array.from(peers.values()),
      path: req.url ?? '/',
    },
    null,
    2,
  )

  res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
  res.end(payload)
})

await new Promise<void>((resolve) => {
  server.listen(config.port, '0.0.0.0', () => {
    resolve()
  })
})

log('http-ready', {
  url: `http://127.0.0.1:${config.port}/`,
  instanceId: config.instanceId,
})

const bonjour = new Bonjour()
const service = bonjour.publish({
  name: config.name,
  host: serviceHost,
  type: serviceType,
  protocol: 'tcp',
  port: config.port,
  probe: true,
  disableIPv6: true,
  txt: {
    instanceId: config.instanceId,
    name: config.name,
    startedAt,
    path: '/',
  },
})

service.on('up', () => {
  log('mdns-published', {
    fqdn: `${config.name}._${serviceType}._tcp.local`,
    host: serviceHost,
    txt: service.txt,
  })
})

service.on('error', (error) => {
  console.error(`[${config.name}:${config.port}] publish-error`, error)
})

const browser = bonjour.find({ type: serviceType, protocol: 'tcp' }, (foundService) => {
  const instanceId = String(foundService.txt?.instanceId ?? '')
  if (!instanceId || instanceId === config.instanceId) {
    return
  }

  const host = foundService.referer?.address ?? foundService.host ?? 'unknown-host'
  const nextPeer: PeerState = {
    name: foundService.name,
    host,
    port: foundService.port,
    txt: Object.fromEntries(
      Object.entries(foundService.txt ?? {}).map(([key, value]) => [key, String(value)]),
    ),
    lastSeenAt: new Date().toISOString(),
  }

  peers.set(instanceId, nextPeer)
  log('peer-up', nextPeer)
})

browser.on('down', (foundService) => {
  const instanceId = String(foundService.txt?.instanceId ?? '')
  if (!instanceId || !peers.has(instanceId)) {
    return
  }

  const peer = peers.get(instanceId)
  peers.delete(instanceId)
  log('peer-down', peer)
})

browser.on('txt-update', (foundService) => {
  const instanceId = String(foundService.txt?.instanceId ?? '')
  if (!instanceId || instanceId === config.instanceId) {
    return
  }

  const current = peers.get(instanceId)
  if (!current) {
    return
  }

  const updatedPeer: PeerState = {
    ...current,
    txt: Object.fromEntries(
      Object.entries(foundService.txt ?? {}).map(([key, value]) => [key, String(value)]),
    ),
    lastSeenAt: new Date().toISOString(),
  }

  peers.set(instanceId, updatedPeer)
  log('peer-txt-update', updatedPeer)
})

const ensureServicePublished = async () => {
  const startedAtMs = Date.now()

  while (Date.now() - startedAtMs < publishTimeoutMs) {
    if (service.published) {
      return
    }

    await new Promise<void>((resolve) => {
      setTimeout(resolve, 100)
    })
  }

  throw new Error(
    `mDNS publish failed within ${publishTimeoutMs}ms. serviceName=${config.name}, host=${serviceHost}. Possible name/host conflict on LAN.`,
  )
}

try {
  await ensureServicePublished()
} catch (error) {
  browser.stop()
  bonjour.destroy()
  await new Promise<void>((resolve, reject) => {
    server.close((closeError) => {
      if (closeError) {
        reject(closeError)
        return
      }

      resolve()
    })
  })

  throw error
}

const shutdown = async (signal: string) => {
  log(`shutdown:${signal}`)

  browser.stop()

  log('unpublish-sending', {
    fqdn: `${config.name}._${serviceType}._tcp.local`,
    host: serviceHost,
  })

  await new Promise<void>((resolve) => {
    service.stop(() => {
      log('unpublish-done', {
        fqdn: `${config.name}._${serviceType}._tcp.local`,
        host: serviceHost,
      })
      resolve()
    })
  })

  bonjour.destroy()

  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error)
        return
      }

      resolve()
    })
  })
}

let isShuttingDown = false
const handleSignal = async (signal: string) => {
  if (isShuttingDown) {
    return
  }

  isShuttingDown = true
  try {
    await shutdown(signal)
    process.exit(0)
  } catch (error) {
    console.error(`[${config.name}:${config.port}] shutdown-error`, error)
    process.exit(1)
  }
}

process.on('SIGINT', () => {
  void handleSignal('SIGINT')
})

process.on('SIGTERM', () => {
  void handleSignal('SIGTERM')
})

log('browsing-started', {
  serviceType,
  serviceHost,
  commandExamples: [
    `pnpm start -- --name ${config.name} --port ${config.port}`,
    'curl http://127.0.0.1:' + config.port,
  ],
})
