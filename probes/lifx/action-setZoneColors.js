function action(ctx) {
  var token = ctx.params.token
  var light = ctx.params.contextLeaf || ctx.params.container
  var zones = ctx.params.zones || []
  var container = ctx.params.container || ''  // probe-relative parent path, e.g. "Home/Study/strip/Table"

  if (!Array.isArray(zones) || zones.length === 0) {
    return { state: 'ERROR', message: 'No zones provided' }
  }

  ctx.log.log('Painting ' + zones.length + ' zones on ' + light)

  // LIFX HTTP supports per-zone state via a pipe-separated selector (|N or |M-N, %7C encoded).
  function putZone(i, z) {
    var hue = z.hue || 0
    var sat = (z.saturation || 0) / 100
    var bri = (z.brightness || 100) / 100
    var selector = encodeURIComponent('label:' + light) + '%7C' + i
    var colorStr = 'hue:' + hue + ' saturation:' + sat + ' brightness:' + bri
    var res = ctx.http.put('https://api.lifx.com/v1/lights/' + selector + '/state',
      JSON.stringify({ color: colorStr, power: 'on', fast: true }),
      { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' })
    var raw = (res.body || '').toString()
    ctx.log.log('Zone ' + i + ' → HTTP ' + res.status + ' ' + raw.slice(0, 160))
    return res.ok
  }

  if (!putZone(0, zones[0])) {
    return { state: 'ERROR', message: light + ': zone 0 failed — see log' }
  }

  var failed = 0
  for (var i = 1; i < zones.length; i++) {
    if (!putZone(i, zones[i])) failed++
  }

  if (failed > 0) {
    return { state: 'ERROR', message: light + ': ' + failed + ' zones failed' }
  }

  // Optimistic streamValues patch — the server merges these into the probe's cached result
  // so the UI shows the new zone colors instantly, before the next probe cycle confirms it.
  var patch = {}
  zones.forEach(function(z, i) {
    var hue = Math.round(z.hue || 0)
    var sat = Math.round(z.saturation || 0)
    var colorStr = sat < 5 ? ((z.kelvin || 3500) + 'K') : ('H' + hue + ' S' + sat + '%')
    patch[container + '/zones/' + i + '/color'] = { state: 'OK', value: colorStr }
  })

  return {
    state: 'OK',
    message: light + ': ' + zones.length + ' zones painted',
    streamValues: patch
  }
}
