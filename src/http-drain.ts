import type {Server, ServerResponse} from 'node:http'
import type {Socket} from 'node:net'

/** End indefinite display streams and empty browser preconnects, then let HTTP requests finish. */
export class HttpDrain {
  private readonly preconnects = new Set<Socket>()
  private readonly streams = new Set<ServerResponse>()
  private closing?: Promise<void>

  constructor(private readonly server: Server) {
    server.on('connection', socket => {
      this.preconnects.add(socket)
      socket.once('close', () => this.preconnects.delete(socket))
    })
    server.prependListener('request', (req, res) => {
      this.preconnects.delete(req.socket)
      if (this.closing) res.setHeader('connection', 'close')
      // A keep-alive request in progress during server.close() can become idle only later.
      res.once('finish', () => {
        if (this.closing) this.server.closeIdleConnections()
      })
    })
  }

  trackStream(res: ServerResponse) {
    if (this.closing) {
      this.endStream(res)
      return false
    }
    this.streams.add(res)
    res.once('close', () => this.streams.delete(res))
    return true
  }

  private endStream(res: ServerResponse) {
    if (res.writableEnded || res.destroyed) return
    if (!res.headersSent) {
      res.writeHead(200, {'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'close'})
    }
    res.end('event: reconnect\ndata: {}\n\n')
  }

  close() {
    if (this.closing) return this.closing
    this.closing = new Promise<void>((resolve, reject) => {
      this.server.close(error => error ? reject(error) : resolve())
    })
    for (const res of this.streams) this.endStream(res)
    // Node keeps sockets that have never submitted an HTTP request. Preserve partial headers and bodies.
    for (const socket of this.preconnects) {
      if (socket.bytesRead === 0) socket.destroy()
    }
    return this.closing
  }
}
