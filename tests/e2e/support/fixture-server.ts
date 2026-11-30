import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

/**
 * A local HTTP server standing in for untrusted websites, so e2e tests never depend on the
 * internet. Routes map a path to an HTML body.
 */
export class FixtureServer {
  private constructor(
    private readonly server: Server,
    readonly origin: string,
  ) {}

  static async start(routes: Readonly<Record<string, string>>): Promise<FixtureServer> {
    const server = createServer((request, response) => {
      const path = new URL(request.url ?? '/', 'http://fixture').pathname
      const body = routes[path]
      if (body === undefined) {
        response.writeHead(404, { 'Content-Type': 'text/plain' }).end('not found')
        return
      }
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(body)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as AddressInfo
    return new FixtureServer(server, `http://127.0.0.1:${port}`)
  }

  url(path: string): string {
    return `${this.origin}${path}`
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.server.close((error) => {
        if (error === undefined) resolve()
        else reject(error)
      })
    })
  }
}
