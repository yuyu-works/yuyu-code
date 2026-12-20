// The CLI binds the listener and performs the exchange. Only send a callback to a socket
// accepted by this invocation, including a native Codex child started by an npm wrapper.
import { readdir, readFile, readlink } from 'node:fs/promises'
import { Socket } from 'node:net'
import { win32 } from 'node:path'
import { codexCallbackUrl } from '@shared/codex-login'
import { descendantsOf, processControl, runTool } from '../process-tree'

const LOOPBACK = '127.0.0.1'
const VERIFY_MS = 5000

async function ownsConnection(pid: number, port: number, peer: number): Promise<boolean> {
  const local = LOOPBACK + ':' + port
  const remote = LOOPBACK + ':' + peer
  const owners = new Set([pid])
  const processes = await processControl(process.platform).list()
  for (const child of descendantsOf(processes, pid)) owners.add(child.pid)
  if (process.platform === 'darwin') {
    const result = await runTool(
      '/usr/sbin/lsof',
      ['-nP', '-a', '-iTCP@' + local, '-sTCP:ESTABLISHED', '-Fpn'],
      VERIFY_MS,
    )
    let owner = 0
    for (const line of result.split('\n')) {
      if (line.startsWith('p')) owner = Number(line.slice(1))
      if (line === 'n' + local + '->' + remote) return owners.has(owner)
    }
    return false
  }
  if (process.platform === 'win32') {
    const netstat = win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'netstat.exe')
    const result = await runTool(netstat, ['-ano', '-p', 'TCP'], VERIFY_MS)
    return result.split('\n').some((line) => {
      const [protocol, from, to, , owner] = line.trim().split(/\s+/)
      return protocol === 'TCP' && from === local && to === remote && owners.has(Number(owner))
    })
  }
  if (process.platform !== 'linux') return false
  // Linux hosts can be headless and have neither lsof nor ss installed.
  const address = (value: number) => '0100007F:' + value.toString(16).toUpperCase().padStart(4, '0')
  const table = await readFile('/proc/net/tcp', 'utf8')
  const inode = table
    .split('\n')
    .map((row) => row.trim().split(/\s+/))
    .find(
      ([, from, to, state]) => from === address(port) && to === address(peer) && state === '01',
    )?.[9]
  if (!inode || inode === '0') return false
  for (const owner of owners) {
    const dir = '/proc/' + owner + '/fd/'
    for (const file of await readdir(dir).catch(() => [])) {
      if ((await readlink(dir + file).catch(() => '')) === 'socket:[' + inode + ']') return true
    }
  }
  return false
}

export function codexBrowserCallback(
  page: string,
  pid: number,
  signal: AbortSignal,
  running: () => boolean,
) {
  let claimed = false
  const active = () => !signal.aborted && running()
  return async (input: string): Promise<boolean> => {
    if (claimed || !active()) return false
    const callback = codexCallbackUrl(page, input)
    if (!callback) return false
    claimed = true
    const url = new URL(callback)
    const request = (path: string) =>
      new Promise<number>((resolve) => {
        // Some versions put sensitive data in Location. Read only "HTTP/1.x NNN" and
        // never hand the response to a redirect-following client or a header parser.
        let sent = false
        let prefix = ''
        const socket = new Socket({
          onread: {
            buffer: Buffer.alloc(12),
            callback: (size, buffer) => {
              if (!sent) {
                finish(0)
                return false
              }
              prefix += Buffer.from(
                buffer.buffer,
                buffer.byteOffset,
                Math.min(size, 12 - prefix.length),
              ).toString('ascii')
              if (prefix.length < 12) return true
              finish(/^HTTP\/1\.[01] \d{3}$/.test(prefix) ? Number(prefix.slice(-3)) : 0)
              return false
            },
          },
        })
        const abort = () => finish(0)
        function finish(status: number) {
          signal.removeEventListener('abort', abort)
          socket.destroy()
          resolve(status)
        }
        signal.addEventListener('abort', abort, { once: true })
        socket.once('error', abort).once('close', abort)
        socket.setTimeout(30000, abort)
        socket.connect(Number(url.port), LOOPBACK, () => {
          const peer = socket.localPort
          if (!peer || !active()) return abort()
          void ownsConnection(pid, Number(url.port), peer)
            .then((owned) => {
              if (!owned || !active() || socket.destroyed) return abort()
              sent = true
              socket.write(
                'GET ' + path + ' HTTP/1.1\r\nHost: ' + url.host + '\r\nConnection: close\r\n\r\n',
              )
            })
            .catch(abort)
        })
      })
    const status = await request('/auth/callback' + url.search)
    if (status !== 302 || !active()) return false
    // The CLI exits after serving this fixed path. Check ownership again on the new socket.
    return (await request('/success')) === 200
  }
}
