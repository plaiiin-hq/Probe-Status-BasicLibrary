function check(ctx) {
  var token = ctx.params.token
  var selector = ctx.params.selector || 'all'

  if (!token) {
    return { state: 'ERROR', message: 'LIFX token required' }
  }

  var res = ctx.http.get('https://api.lifx.com/v1/lights/' + encodeURIComponent(selector),
    { 'Authorization': 'Bearer ' + token })

  if (!res.ok) {
    return { state: 'ERROR', message: 'LIFX API: ' + (res.message || 'HTTP ' + res.status) }
  }

  var lights
  try { lights = JSON.parse(res.body) }
  catch (e) { return { state: 'ERROR', message: 'Invalid response' } }

  if (!Array.isArray(lights) || lights.length === 0) {
    return { state: 'WARNING', message: 'No lights found' }
  }

  var sv = {}
  var totalOn = 0
  var totalOff = 0
  var totalOnline = 0
  var totalOffline = 0
  var worstState = 'OK'

  lights.sort(function(a, b) {
    return (a.label || '').localeCompare(b.label || '')
  })

  // Escape '/' in path segments — stream values use '/' as separator
  function esc(s) { return (s || '').replace(/\//g, '\\/') }

  // Classify a lamp by product.capabilities → path type segment.
  // Drives which layout tiles apply to this lamp.
  function classify(light) {
    var caps = (light.product && light.product.capabilities) || {}
    if (caps.has_multizone) return 'strip'
    if (caps.has_matrix || caps.has_chain) return 'matrix'
    if (caps.has_color) return 'color'
    return 'white'
  }

  lights.forEach(function(light) {
    var name = light.label || light.id
    var isOn = light.power === 'on'
    var connected = light.connected
    var locationName = (light.location && light.location.name) || 'No Location'
    var groupName = (light.group && light.group.name) || 'No Group'
    var type = classify(light)

    var prefix = esc(locationName) + '/' + esc(groupName) + '/' + type + '/' + esc(name)

    if (isOn) totalOn++
    else totalOff++
    if (connected) totalOnline++
    else totalOffline++

    sv[prefix + '/power'] = { state: 'OK', value: isOn ? 'on' : 'off' }
    sv[prefix + '/connected'] = { state: 'OK', value: connected ? 'online' : 'offline' }
    sv[prefix + '/brightness'] = { state: 'OK', value: '' + (light.brightness || 0).toFixed(2) }

    // Color info
    var color = light.color || {}
    var hue = Math.round(color.hue || 0)
    var sat = Math.round((color.saturation || 0) * 100)
    var kelvin = color.kelvin || 3500

    // Color tile only for color-capable lamps (strip/matrix colors are per-zone/pixel,
    // handled separately; white lamps have no color channel).
    if (type === 'color') {
      if (sat < 5) {
        sv[prefix + '/color'] = { state: 'OK', value: kelvin + 'K' }
      } else {
        sv[prefix + '/color'] = { state: 'OK', value: 'H' + hue + ' S' + sat + '%' }
      }
    }

    // Strips/matrices: emit zone count and per-zone colors if the API returned them.
    // LIFX /v1/lights returns a `zones` array for multizone products (each with hue/sat/kelvin).
    if (type === 'strip' || type === 'matrix') {
      var zoneArr = (light.zones && light.zones.zones) || []
      var zoneCount = (light.zones && light.zones.count)
        || zoneArr.length
        || (light.product && light.product.capabilities && light.product.capabilities.zones_count)
        || null
      if (zoneCount != null) {
        sv[prefix + '/zoneCount'] = { state: 'OK', value: '' + zoneCount }
      }
      zoneArr.forEach(function(z, i) {
        var zhue = Math.round(z.hue || 0)
        var zsat = Math.round((z.saturation || 0) * 100)
        var zk = z.kelvin || kelvin
        var zval = zsat < 5 ? (zk + 'K') : ('H' + zhue + ' S' + zsat + '%')
        sv[prefix + '/zones/' + i + '/color'] = { state: 'OK', value: zval }
      })
    }

    sv[prefix + '/kelvin'] = { state: 'OK', value: '' + kelvin }

    // Available actions per light — always offer all controls,
    // the LIFX API will report 'offline' if the lamp is unreachable
    if (isOn) {
      ctx.action.add(prefix + '/off')
    } else {
      ctx.action.add(prefix + '/on')
    }
    ctx.action.add(prefix + '/setWhite')
    if (type === 'color' || type === 'strip' || type === 'matrix') {
      ctx.action.add(prefix + '/setColor')
    }
    if (type === 'strip' || type === 'matrix') {
      ctx.action.add(prefix + '/setZoneColors')
    }
  })

  sv.lights = { state: 'OK', value: '' + lights.length }
  sv.on = { state: 'OK', value: '' + totalOn }
  sv.off = { state: 'OK', value: '' + totalOff }
  sv.online = { state: 'OK', value: '' + totalOnline }
  sv.offline = { state: 'OK', value: '' + totalOffline }

  var message = totalOn + ' on, ' + totalOff + ' off — ' + totalOnline + ' online, ' + totalOffline + ' offline'

  return {
    state: worstState,
    message: message,
    streamValues: sv
  }
}
