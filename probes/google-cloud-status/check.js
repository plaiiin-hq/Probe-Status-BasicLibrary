function check(ctx) {
  var res = ctx.http.get(ctx.params.url)
  if (!res.ok) {
    return { state: 'ERROR', message: 'HTTP ' + res.status, responseMs: res.elapsed }
  }

  var incidents = JSON.parse(res.body)
  var active = []

  // Check for ongoing incidents (no end date)
  if (Array.isArray(incidents)) {
    incidents.forEach(function(inc) {
      if (inc.end === undefined || inc.end === null || inc.end === '') {
        active.push(inc)
      }
    })
  }

  var state = active.length > 0 ? 'WARNING' : 'OK'
  var message = active.length > 0
    ? active.length + ' active incident(s): ' + active.slice(0, 3).map(function(i) { return i.service_name || 'unknown' }).join(', ')
    : 'No active incidents'

  return { state: state, message: message, responseMs: res.elapsed }
}
