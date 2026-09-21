function detect(ctx) {
  try {
    var result = ctx.tcp.connect(ctx.params.hostname || 'localhost', 5432, 2)
    return { available: result.connected, params: { port: 5432 } }
  } catch (e) {
    return { available: false }
  }
}
