function check(ctx) {
  var res = ctx.http.get(ctx.params.url)
  if (!res.ok) {
    return { state: 'ERROR', message: 'HTTP ' + res.status, responseMs: res.elapsed }
  }

  var data = JSON.parse(res.body)
  var services = []
  var worstState = 'OK'
  var messages = []

  if (data.components) {
    data.components.forEach(function(comp) {
      if (comp.group_id) return // skip sub-components

      var status = 'OK'
      if (comp.status === 'degraded_performance') status = 'WARNING'
      else if (comp.status === 'partial_outage') status = 'WARNING'
      else if (comp.status === 'major_outage') status = 'ERROR'
      else if (comp.status !== 'operational') status = 'WARNING'

      if (status === 'ERROR') worstState = 'ERROR'
      else if (status === 'WARNING' && worstState !== 'ERROR') worstState = 'WARNING'
      if (status !== 'OK') messages.push(comp.name + ': ' + comp.status)

      services.push({
        name: comp.name,
        probes: [{ name: 'Status', status: status, message: comp.status }]
      })
    })
  }

  return {
    state: worstState,
    message: messages.join('; ') || 'All systems operational',
    responseMs: res.elapsed,
    scriptResult: { services: services }
  }
}
