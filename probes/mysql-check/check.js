function check(ctx) {
  var host = ctx.params.host
  var port = ctx.params.port || 3306

  var res = ctx.tcp.connect(host, port)
  if (!res.ok) {
    return {
      state: 'ERROR',
      message: 'MySQL unreachable at ' + host + ':' + port,
      responseMs: res.elapsed,
      streamValues: {
        responseMs: { state: 'OK', value: '' + res.elapsed }
      }
    }
  }

  return {
    state: 'OK',
    message: 'MySQL accepting connections',
    responseMs: res.elapsed,
    streamValues: {
      responseMs: { state: 'OK', value: '' + res.elapsed }
    }
  }
}
