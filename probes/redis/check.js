function check(ctx) {
  var host = ctx.params.host
  var port = ctx.params.port || 6379

  // Verify TCP connectivity
  var tcpRes = ctx.tcp.connect(host, port)
  if (!tcpRes.ok) {
    return {
      state: 'ERROR',
      message: 'Cannot connect to Redis at ' + host + ':' + port,
      responseMs: tcpRes.elapsed,
      streamValues: {
        responseMs: { state: 'OK', value: '' + tcpRes.elapsed }
      }
    }
  }

  var sv = {
    responseMs: { state: 'OK', value: '' + tcpRes.elapsed }
  }

  // Try redis-cli for detailed info
  var infoRes = ctx.shell.run('redis-cli -h ' + host + ' -p ' + port + ' INFO 2>/dev/null')
  if (infoRes.ok && infoRes.stdout) {
    var clientsMatch = infoRes.stdout.match(/connected_clients:(\d+)/)
    var memoryMatch = infoRes.stdout.match(/used_memory:(\d+)/)

    if (clientsMatch) {
      sv.connected_clients = { state: 'OK', value: clientsMatch[1] }
    }
    if (memoryMatch) {
      sv.used_memory = { state: 'OK', value: memoryMatch[1] }
    }
  }

  return {
    state: 'OK',
    message: 'Redis accepting connections',
    responseMs: tcpRes.elapsed,
    streamValues: sv
  }
}
