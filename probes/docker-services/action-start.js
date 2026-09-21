function action(ctx) {
  var container = ctx.params.container
  var sock = ctx.params.docker_socket || '/var/run/docker.sock'
  ctx.log.log('Starting container: ' + container)
  var res = ctx.socket.http(sock, 'POST', '/containers/' + container + '/start', null)
  if (res.ok || res.status === 204 || res.status === 304) {
    ctx.log.log('Container started successfully')
    return { state: 'OK', message: 'Container ' + container + ' started' }
  }
  ctx.log.log('Failed: HTTP ' + res.status)
  return { state: 'ERROR', message: 'Failed to start: ' + (res.message || 'HTTP ' + res.status) }
}
