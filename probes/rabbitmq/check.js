function check(ctx) {
  var headers = {}
  if (ctx.params.credentials) {
    if (ctx.params.credentials.username && ctx.params.credentials.password) {
      var encoded = ctx.util.base64(ctx.params.credentials.username + ':' + ctx.params.credentials.password)
      headers['Authorization'] = 'Basic ' + encoded
    } else if (ctx.params.credentials.headerName) {
      headers[ctx.params.credentials.headerName] = ctx.params.credentials.headerValue
    }
  }

  var res = ctx.http.get(ctx.params.url + '/api/overview', headers)
  if (!res.ok) {
    return {
      state: 'ERROR',
      message: 'RabbitMQ unreachable: HTTP ' + res.status,
      responseMs: res.elapsed,
      streamValues: {
        status: { state: 'ERROR', value: 'unreachable' }
      }
    }
  }

  var overview
  try { overview = JSON.parse(res.body) } catch (e) {
    return { state: 'ERROR', message: 'Invalid JSON response', responseMs: res.elapsed }
  }

  var queues = 0
  var messages = 0
  if (overview.object_totals) {
    queues = overview.object_totals.queues || 0
  }
  if (overview.queue_totals) {
    messages = overview.queue_totals.messages || 0
  }

  var version = overview.rabbitmq_version || 'unknown'
  var clusterName = overview.cluster_name || 'unknown'

  return {
    state: 'OK',
    message: 'RabbitMQ ' + version + ' (' + clusterName + ') — ' + queues + ' queues, ' + messages + ' messages',
    responseMs: res.elapsed,
    streamValues: {
      status: { state: 'OK', value: 'running' },
      queues: { state: 'OK', value: '' + queues },
      messages: { state: 'OK', value: '' + messages }
    }
  }
}
