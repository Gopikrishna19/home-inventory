import Fastify from 'fastify'

export function createHttpServer() {
  return Fastify({
    logger: {
      serializers: {
        req(request) {
          const url = request.url?.startsWith('/api/google/callback') ? '/api/google/callback' : request.url
          return { method: request.method, url, host: request.host, remoteAddress: request.ip }
        },
      },
    },
    ajv: { customOptions: { removeAdditional: false } },
  })
}
