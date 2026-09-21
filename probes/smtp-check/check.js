function check(ctx) {
  var host = ctx.params.host
  var port = ctx.params.port || 25

  var res = ctx.tcp.connect(host, port)
  if (!res.ok) {
    return {
      state: 'ERROR',
      message: 'SMTP unreachable at ' + host + ':' + port,
      responseMs: res.elapsed,
      streamValues: {
        responseMs: { state: 'OK', value: '' + res.elapsed },
        banner: { state: 'ERROR', value: 'connection failed' }
      }
    }
  }

  // The TCP banner often contains the SMTP greeting
  var banner = (res.banner || '').trim()
  if (!banner) banner = 'connected (no banner)'

  // Check for valid SMTP greeting (220)
  var state = 'OK'
  if (banner && banner.indexOf('220') === -1 && banner !== 'connected (no banner)') {
    state = 'WARNING'
  }

  return {
    state: state,
    message: 'SMTP accepting connections' + (banner ? ': ' + banner.substring(0, 80) : ''),
    responseMs: res.elapsed,
    streamValues: {
      responseMs: { state: 'OK', value: '' + res.elapsed },
      banner: { state: 'OK', value: banner.substring(0, 200) }
    }
  }
}
