function check(ctx) {
  const res = ctx.tcp.connect(ctx.params.host, ctx.params.port, ctx.params.timeout || 10)
  return {
    state: res.ok ? 'OK' : 'ERROR',
    message: res.message,
    responseMs: res.elapsed,
    streamValues: {
      responseMs: { state: 'OK', value: '' + res.elapsed }
    }
  }
}
