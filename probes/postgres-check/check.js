function check(ctx) {
  const res = ctx.tcp.connect(ctx.params.host, ctx.params.port || 5432)
  return {
    state: res.ok ? 'OK' : 'ERROR',
    message: res.ok ? 'PostgreSQL accepting connections' : res.message,
    responseMs: res.elapsed,
    streamValues: {
      responseMs: { state: 'OK', value: '' + res.elapsed }
    }
  }
}
