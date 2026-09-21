function check(ctx) {
  var headers = {}
  if (ctx.params.credentials) {
    if (ctx.params.credentials.token) {
      headers['Authorization'] = 'Bearer ' + ctx.params.credentials.token
    } else if (ctx.params.credentials.headerName) {
      headers[ctx.params.credentials.headerName] = ctx.params.credentials.headerValue
    }
  }

  var res = ctx.http.get(ctx.params.url + '/_cluster/health', headers)
  if (!res.ok) {
    return {
      state: 'ERROR',
      message: 'Elasticsearch unreachable: HTTP ' + res.status,
      responseMs: res.elapsed,
      streamValues: {
        status: { state: 'ERROR', value: 'unreachable' }
      }
    }
  }

  var health
  try { health = JSON.parse(res.body) } catch (e) {
    return { state: 'ERROR', message: 'Invalid JSON response', responseMs: res.elapsed }
  }

  var clusterStatus = health.status || 'unknown'
  var state = 'OK'
  if (clusterStatus === 'red') {
    state = 'ERROR'
  } else if (clusterStatus === 'yellow') {
    state = 'WARNING'
  }

  var nodes = health.number_of_nodes || 0
  var shards = health.active_shards || 0

  return {
    state: state,
    message: 'Cluster ' + (health.cluster_name || 'unknown') + ': ' + clusterStatus + ' (' + nodes + ' nodes, ' + shards + ' shards)',
    responseMs: res.elapsed,
    streamValues: {
      status: { state: state, value: clusterStatus },
      nodes: { state: 'OK', value: '' + nodes },
      shards: { state: 'OK', value: '' + shards }
    }
  }
}
