function detect(ctx) {
  try {
    var result = ctx.tcp.connect(ctx.params.hostname || 'localhost', 6379, 2)
    return { available: result.connected, params: { port: 6379 } }
  } catch (e) {
    return { available: false }
  }
}
