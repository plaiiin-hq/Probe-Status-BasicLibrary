function action(ctx) {
  var container = ctx.params.container
  var sock = ctx.params.docker_socket || '/var/run/docker.sock'

  ctx.log.log('Stopping container: ' + container)

  // Grab recent logs before stopping
  var logs = ctx.socket.http(sock, 'GET', '/containers/' + container + '/logs?stdout=true&stderr=true&tail=5&timestamps=true', null)
  if (logs.ok && logs.body) {
    var lines = logs.body.replace(/[\x00-\x08]/g, '').split('\n').filter(function(l) { return l.trim() })
    if (lines.length > 0) {
      ctx.log.log('Last output:')
      lines.forEach(function(l) { ctx.log.log('  ' + l.trim()) })
    }
  }

  ctx.log.log('Sending stop signal (timeout 10s)...')
  var res = ctx.socket.http(sock, 'POST', '/containers/' + container + '/stop?t=10', null)

  if (res.ok || res.status === 204 || res.status === 304) {
    ctx.log.log('Container stopped')
    return { state: 'OK', message: 'Container ' + container + ' stopped' }
  }
  ctx.log.log('Failed: HTTP ' + res.status)
  return { state: 'ERROR', message: 'Failed to stop: ' + (res.message || 'HTTP ' + res.status) }
}
