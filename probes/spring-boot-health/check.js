function check(ctx) {
  const url = 'http://' + ctx.params.host + ':' + (ctx.params.port || 8080) + (ctx.params.path || '/actuator/health')
  const res = ctx.http.get(url)

  if (!res.ok) {
    return { state: 'ERROR', message: 'HTTP ' + res.status, responseMs: res.elapsed }
  }

  var health
  try { health = JSON.parse(res.body) } catch (e) {
    return { state: 'ERROR', message: 'Invalid JSON response', responseMs: res.elapsed }
  }

  var state = health.status === 'UP' ? 'OK' : 'ERROR'
  var sv = {
    responseMs: { state: 'OK', value: '' + res.elapsed },
    status: { state: state, value: health.status || 'UNKNOWN' }
  }

  // Include component details if present
  if (health.components) {
    for (var key in health.components) {
      var comp = health.components[key]
      var compState = comp.status === 'UP' ? 'OK' : 'ERROR'
      sv['components/' + key] = { state: compState, value: comp.status }
      if (compState === 'ERROR' && state !== 'ERROR') state = 'WARNING'
    }
  }

  return {
    state: state,
    message: health.status || 'UNKNOWN',
    responseMs: res.elapsed,
    streamValues: sv
  }
}
