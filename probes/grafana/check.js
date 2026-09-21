function check(ctx) {
  // Health check
  var healthRes = ctx.http.get(ctx.params.url + '/api/health')
  if (!healthRes.ok) {
    return { state: 'ERROR', message: 'Grafana unreachable: HTTP ' + healthRes.status, responseMs: healthRes.elapsed }
  }

  var health
  try { health = JSON.parse(healthRes.body) } catch (e) { health = {} }

  var dbOk = health.database === 'ok'
  var sv = {
    responseMs: { state: 'OK', value: '' + healthRes.elapsed },
    database: { state: dbOk ? 'OK' : 'ERROR', value: health.database || 'unknown' }
  }

  // Check active alerts if credentials available
  var alertCount = 0
  var firingCount = 0
  if (ctx.params.credentials && ctx.params.credentials.token) {
    var headers = { 'Authorization': 'Bearer ' + ctx.params.credentials.token }
    var alertRes = ctx.http.get(ctx.params.url + '/api/alertmanager/grafana/api/v2/alerts?active=true', headers)
    if (alertRes.ok) {
      var alerts = JSON.parse(alertRes.body)
      alertCount = alerts.length
      alerts.forEach(function(a) {
        if (a.status && a.status.state === 'active') firingCount++
      })
      sv['alerts/active'] = { state: firingCount > 0 ? 'WARNING' : 'OK', value: '' + alertCount }
      sv['alerts/firing'] = { state: firingCount > 0 ? 'WARNING' : 'OK', value: '' + firingCount }
    }
  }

  var state = !dbOk ? 'ERROR' : firingCount > 0 ? 'WARNING' : 'OK'
  var message = dbOk ? 'Healthy' : 'Database: ' + (health.database || 'error')
  if (firingCount > 0) message += ', ' + firingCount + ' alert(s) firing'

  return { state: state, message: message, responseMs: healthRes.elapsed, streamValues: sv }
}
