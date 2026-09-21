function action(ctx) {
  var container = ctx.params.container
  var sock = ctx.params.docker_socket || '/var/run/docker.sock'

  ctx.log.log('Restarting container: ' + container)

  // Check current state
  var inspect = ctx.socket.http(sock, 'GET', '/containers/' + container + '/json', null)
  if (inspect.ok) {
    try {
      var info = JSON.parse(inspect.body)
      ctx.log.log('Current state: ' + info.State.Status)
    } catch(e) {}
  }

  ctx.log.log('Sending restart signal (timeout 10s)...')
  var res = ctx.socket.http(sock, 'POST', '/containers/' + container + '/restart?t=10', null)

  if (res.ok || res.status === 204) {
    ctx.log.log('Container restarted successfully')
    return { state: 'OK', message: 'Container ' + container + ' restarted' }
  }
  ctx.log.log('Failed: HTTP ' + res.status)
  return { state: 'ERROR', message: 'Failed to restart: ' + (res.message || 'HTTP ' + res.status) }
}
