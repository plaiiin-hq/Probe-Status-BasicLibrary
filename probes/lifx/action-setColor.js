function action(ctx) {
  var token = ctx.params.token
  var light = ctx.params.contextLeaf || ctx.params.container
  var hue = ctx.params.hue || 0
  var sat = (ctx.params.saturation || 100) / 100
  var brightness = (ctx.params.brightness || 100) / 100

  var color = 'hue:' + hue + ' saturation:' + sat
  ctx.log.log('Setting ' + light + ' to ' + color + ' brightness:' + brightness)

  var body = { color: color, brightness: brightness, power: 'on' }
  var res = ctx.http.put('https://api.lifx.com/v1/lights/label:' + encodeURIComponent(light) + '/state',
    JSON.stringify(body),
    { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' })

  var raw = (res.body || '').toString()
  ctx.log.log('HTTP ' + res.status + ': ' + raw.slice(0, 240))
  if (!res.ok) {
    return { state: 'ERROR', message: 'Failed: HTTP ' + res.status }
  }
  try {
    var parsed = JSON.parse(raw)
    var status = parsed.results && parsed.results[0] ? parsed.results[0].status : 'unknown'
    if (status === 'ok') {
      return { state: 'OK', message: light + ': hue ' + hue + '°, sat ' + Math.round(sat*100) + '%, bri ' + Math.round(brightness*100) + '%' }
    }
    return { state: 'ERROR', message: light + ': ' + status }
  } catch (e) {
    return { state: 'ERROR', message: 'Invalid response' }
  }
}
