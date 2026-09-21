function action(ctx) {
  var token = ctx.params.token
  var light = ctx.params.contextLeaf || ctx.params.container
  ctx.log.log('Turning on: ' + light)
  var res = ctx.http.put('https://api.lifx.com/v1/lights/label:' + encodeURIComponent(light) + '/state',
    JSON.stringify({ power: 'on' }),
    { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' })

  var raw = (res.body || '').toString()
  ctx.log.log('HTTP ' + res.status + ': ' + raw.slice(0, 240))
  if (!res.ok) {
    return { state: 'ERROR', message: 'Failed: HTTP ' + res.status }
  }

  // Check per-light status in response body — LIFX returns 200 even if the lamp is offline
  try {
    var body = JSON.parse(raw)
    var status = body.results && body.results[0] ? body.results[0].status : 'unknown'
    if (status === 'ok') {
      return { state: 'OK', message: light + ' turned on' }
    }
    return { state: 'ERROR', message: light + ': ' + status }
  } catch (e) {
    return { state: 'ERROR', message: 'Invalid response' }
  }
}
