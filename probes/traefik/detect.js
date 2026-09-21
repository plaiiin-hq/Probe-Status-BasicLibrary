function detect(ctx) {
  try {
    var res = ctx.socket.http('/var/run/docker.sock', '/containers/json')
    if (!res.ok) return { available: false }
    var containers = JSON.parse(res.body)
    for (var i = 0; i < containers.length; i++) {
      if (containers[i].Image && containers[i].Image.indexOf('traefik') !== -1) {
        return { available: true }
      }
    }
    return { available: false }
  } catch (e) {
    return { available: false }
  }
}
